//! The reads that only the web UI needs (Rust only): what each tool asked,
//! the numbers of a period in equal steps, the tools that save nothing, the
//! sources with their counts, and the state of the scheduled jobs.
//! `docs/decisions/2026-12-22-web-ui-server-reads.md`.

#![allow(clippy::result_large_err)]

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use axum::{
    Extension, Json, Router,
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
};
use rusqlite::{ToSql, params, params_from_iter};
use serde_json::{Map, Value, json};

use crate::{
    AppState,
    admin::{last, query_int},
    auth::AuthContext,
    changes::query_time,
    error::ApiError,
    search::WEB_UI,
    usage::{Usage, model_cost},
    usage_routes::{HOURS_MAX, checked, disabled, query_str, read},
};

pub fn routes(r: Router<Arc<AppState>>) -> Router<Arc<AppState>> {
    r.route("/questions", get(questions))
        .route("/ratings", get(ratings))
        .route("/metrics/activity", get(activity))
        .route("/metrics/clients", get(clients))
        .route("/sources", get(sources))
        .route("/maintenance/status", get(maintenance_status))
}

type Q = Query<Vec<(String, String)>>;
type Reply = Result<Json<Value>, Response>;

fn admin(auth: &AuthContext) -> Result<(), Response> {
    auth.require_admin().map_err(IntoResponse::into_response)
}

/// The operations that save a memory, and the ones that ask for memories.
const SAVES: &str = "('extract', 'add', 'supersede')";
const SEARCHES: &str = "('search', 'search_batch', 'search_evidence')";
/// The time format of `usage.db`.
const TS: &str = "%Y-%m-%dT%H:%M:%SZ";
/// The memories of one answer that `GET /questions` shows.
const ANSWER_MAX: usize = 20;

// ---- The reads of usage.db -------------------------------------------------------

#[derive(Default)]
struct AskFilter {
    /// Milliseconds since 1970.
    since: i64,
    memory_id: Option<i64>,
    project: Option<String>,
    unanswered: bool,
    limit: i64,
    offset: i64,
}

impl Usage {
    /// The questions, the newest first. A hook asks the same question in many
    /// scopes at the same time: these rows are one question.
    fn questions(&self, f: &AskFilter) -> rusqlite::Result<Value> {
        let mut conds = vec![format!("ts >= strftime('{TS}', ? / 1000, 'unixepoch')")];
        let mut p: Vec<&dyn ToSql> = vec![&f.since];
        if let Some(id) = &f.memory_id {
            conds.push("id IN (SELECT ask_id FROM ask_results WHERE memory_id = ?)".into());
            p.push(id);
        }
        if let Some(project) = &f.project {
            conds.push("project = ?".into());
            p.push(project);
        }
        let groups = format!(
            "SELECT MAX(id) AS id, MAX(ts) AS ts, query, MAX(project) AS project, client, \
             session_id, COUNT(*) AS times, SUM(results) AS results, GROUP_CONCAT(id) AS ids \
             FROM asks WHERE {} GROUP BY query, client, session_id, substr(ts, 1, 13)",
            conds.join(" AND ")
        );
        let c = self.conn();
        let (total, unanswered): (i64, i64) = c.query_row(
            &format!("SELECT COUNT(*), COALESCE(SUM(results = 0), 0) FROM ({groups})"),
            params_from_iter(p.iter()),
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        p.extend([&f.limit as &dyn ToSql, &f.offset]);
        let only = if f.unanswered {
            "WHERE results = 0"
        } else {
            ""
        };
        let mut st = c.prepare(&format!(
            "SELECT * FROM ({groups}) {only} ORDER BY id DESC LIMIT ? OFFSET ?"
        ))?;
        let rows = st.query_map(params_from_iter(p), |r| {
            let ids: String = r.get(8)?;
            let text = |i: usize| r.get::<_, String>(i);
            let row = json!({"id": r.get::<_, i64>(0)?, "ts": text(1)?, "query": text(2)?,
                   "project": text(3)?, "client": text(4)?, "session_id": text(5)?,
                   "times": r.get::<_, i64>(6)?});
            Ok((row, ids))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (mut row, ids) = row?;
            // `ids` has only the IDs of `asks`.
            let mut st = c.prepare(&format!(
                "SELECT memory_id, match_type, MIN(rank) FROM ask_results WHERE ask_id IN ({ids}) \
                 GROUP BY memory_id ORDER BY MIN(rank), memory_id"
            ))?;
            let results: Vec<Value> = st
                .query_map([], |r| {
                    Ok(json!({"memory_id": r.get::<_, i64>(0)?, "match_type": r.get::<_, String>(1)?}))
                })?
                .collect::<rusqlite::Result<_>>()?;
            row["count"] = json!(results.len());
            row["results"] = json!(&results[..results.len().min(ANSWER_MAX)]);
            out.push(row);
        }
        Ok(
            json!({"enabled": true, "days": self.history_days(), "questions": out,
                  "total": total, "unanswered": unanswered, "limit": f.limit, "offset": f.offset}),
        )
    }

    /// The ratings of the results, the newest first.
    fn ratings(&self, hours: i64, limit: i64) -> rusqlite::Result<Value> {
        let c = self.conn();
        let window = format!("WHERE ts > strftime('{TS}', 'now', ?1)");
        let since = format!("-{hours} hours");
        let total: i64 = c.query_row(
            &format!("SELECT COUNT(*) FROM search_feedback {window}"),
            [&since],
            |r| r.get(0),
        )?;
        let mut st = c.prepare(&format!(
            "SELECT id, ts, memory_id, query, signal FROM search_feedback {window} \
             ORDER BY id DESC LIMIT ?2"
        ))?;
        let rows = st.query_map(params![since, limit], |r| {
            Ok(
                json!({"id": r.get::<_, i64>(0)?, "ts": r.get::<_, String>(1)?,
                      "memory_id": r.get::<_, i64>(2)?, "query": r.get::<_, String>(3)?,
                      "signal": r.get::<_, String>(4)?}),
            )
        })?;
        let rows: Vec<Value> = rows.collect::<rusqlite::Result<_>>()?;
        Ok(json!({"enabled": true, "hours": hours, "ratings": rows, "total": total}))
    }

    /// The numbers of the last `hours`, in `points` equal steps.
    fn activity(&self, hours: i64, points: i64, session: &str) -> rusqlite::Result<Value> {
        let c = self.conn();
        let step = (hours * 3_600 / points).max(1);
        let start: i64 = c.query_row(
            "SELECT CAST(strftime('%s', 'now') AS INTEGER) - ?",
            [points * step],
            |r| r.get(0),
        )?;
        let zero = || vec![json!(0); points as usize];
        let slot = |x: i64| x.clamp(0, points - 1) as usize;
        let window = format!(
            "(CAST(strftime('%s', ts) AS INTEGER) - {start} - 1) / {step} AS slot, * \
             FROM {{}} WHERE ts > strftime('{TS}', {start}, 'unixepoch')"
        );
        let of = |table: &str| format!("SELECT {}", window.replace("{}", table));
        let mut series: BTreeMap<&str, Vec<Value>> = BTreeMap::new();
        let mut totals: BTreeMap<&str, i64> = BTreeMap::new();
        for name in ["searches", "conversations", "by_hand", "requests"] {
            series.insert(name, zero());
            totals.insert(name, 0);
        }
        let mut st = c.prepare(&format!(
            "SELECT slot, CASE WHEN operation IN {SEARCHES} THEN 'searches' \
             WHEN operation = 'extract' THEN 'conversations' \
             WHEN operation IN {SAVES} THEN 'by_hand' ELSE 'requests' END AS name, SUM(count) \
             FROM ({}) WHERE ?1 = '' OR session_id = ?1 GROUP BY slot, name",
            of("api_events")
        ))?;
        let mut rows = st.query([session])?;
        while let Some(r) = rows.next()? {
            let (at, name, n): (i64, String, i64) = (r.get(0)?, r.get(1)?, r.get(2)?);
            let (name, list) = series
                .iter_mut()
                .find(|(k, _)| **k == name)
                .expect("a name of the CASE");
            list[slot(at)] = json!(n);
            *totals.entry(name).or_default() += n;
        }
        // Rows of other operations are not in the reply.
        series.remove("requests");
        totals.remove("requests");
        let mut out = Map::new();
        for (name, list) in series {
            out.insert(name.into(), Value::Array(list));
        }
        let mut st = c.prepare(&format!(
            "SELECT slot, SUM(stored), SUM(error != '') FROM ({}) GROUP BY slot",
            of("extraction_outcomes")
        ))?;
        let (mut stored, mut failed) = (zero(), zero());
        let mut rows = st.query([])?;
        while let Some(r) = rows.next()? {
            let at = slot(r.get(0)?);
            stored[at] = json!(r.get::<_, i64>(1)?);
            failed[at] = json!(r.get::<_, i64>(2)?);
        }
        let mut st = c.prepare(&format!(
            "SELECT slot, model, SUM(input_tokens), SUM(output_tokens) FROM ({}) GROUP BY slot, model",
            of("extraction_tokens")
        ))?;
        let mut cost = vec![0.0; points as usize];
        let mut rows = st.query([])?;
        while let Some(r) = rows.next()? {
            let model: String = r.get(1)?;
            cost[slot(r.get(0)?)] += model_cost(&model, r.get(2)?, r.get(3)?);
        }
        let mut found = Map::new();
        let mut st = c.prepare(&format!(
            "SELECT match_type, COUNT(*) FROM ask_results WHERE ask_id IN \
             (SELECT id FROM ({}) WHERE ?1 = '' OR session_id = ?1) GROUP BY match_type",
            of("asks")
        ))?;
        let mut rows = st.query([session])?;
        while let Some(r) = rows.next()? {
            found.insert(r.get(0)?, json!(r.get::<_, i64>(1)?));
        }
        out.insert("stored".into(), json!(stored));
        out.insert("failed".into(), json!(failed));
        out.insert("cost_usd".into(), json!(cost));
        Ok(
            json!({"enabled": true, "hours": hours, "points": points, "step_sec": step,
                  "start": start, "series": out, "totals": totals, "found_by": found}),
        )
    }

    /// Each tool of the last 90 days, with its use in the last `hours`.
    ///
    /// A tool is silent when it saved on 3 of the last 14 days or more, saved
    /// nothing for 48 hours, and the server had requests on 2 days or more
    /// after that. The last test keeps a free weekend out.
    fn clients(&self, hours: i64) -> rusqlite::Result<Value> {
        let c = self.conn();
        let mut st = c.prepare(&format!(
            "SELECT client, MAX(ts), \
             SUM(CASE WHEN ts >= strftime('{TS}', 'now', ?1) AND operation IN {SEARCHES} THEN count ELSE 0 END), \
             SUM(CASE WHEN ts >= strftime('{TS}', 'now', ?1) AND operation = 'extract' THEN count ELSE 0 END), \
             SUM(CASE WHEN ts >= strftime('{TS}', 'now', ?1) AND operation IN {SAVES} AND operation != 'extract' THEN count ELSE 0 END), \
             MAX(CASE WHEN operation IN {SAVES} THEN ts END), \
             COUNT(DISTINCT CASE WHEN operation IN {SAVES} AND ts >= strftime('{TS}', 'now', '-14 days') THEN substr(ts, 1, 10) END), \
             MAX(CASE WHEN operation IN {SAVES} THEN ts END) < strftime('{TS}', 'now', '-48 hours') \
             FROM api_events WHERE ts >= strftime('{TS}', 'now', '-90 days') \
             AND client NOT IN ('', ?2) GROUP BY client ORDER BY MAX(ts) DESC"
        ))?;
        let rows: Vec<(Value, bool)> = st
            .query_map(params![format!("-{hours} hours"), WEB_UI], |r| {
                let days: i64 = r.get(6)?;
                let late = r.get::<_, Option<bool>>(7)?.unwrap_or(false);
                Ok((
                    json!({"client": r.get::<_, String>(0)?, "last_seen": r.get::<_, String>(1)?,
                           "searches": r.get::<_, i64>(2)?, "conversations": r.get::<_, i64>(3)?,
                           "by_hand": r.get::<_, i64>(4)?,
                           "last_saved": r.get::<_, Option<String>>(5)?, "days_saved": days}),
                    days >= 3 && late,
                ))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mut out = Vec::with_capacity(rows.len());
        for (mut row, late) in rows {
            let silent = late && {
                let last = row["last_saved"].as_str().unwrap_or_default();
                let days: i64 = c.query_row(
                    "SELECT COUNT(DISTINCT substr(ts, 1, 10)) FROM api_events \
                     WHERE ts > ? AND substr(ts, 1, 10) > substr(?1, 1, 10) AND client != ?",
                    params![last, WEB_UI],
                    |r| r.get(0),
                )?;
                days >= 2
            };
            row["silent"] = json!(silent);
            out.push(row);
        }
        Ok(json!({"enabled": true, "hours": hours, "clients": out}))
    }

    /// The count of the answers that had each memory, and the last time.
    pub(crate) fn uses(&self, ids: &[u64]) -> rusqlite::Result<HashMap<u64, (i64, String)>> {
        let c = self.conn();
        let mut st =
            c.prepare_cached("SELECT COUNT(*), MAX(ts) FROM retrieval_log WHERE memory_id = ?")?;
        let mut out = HashMap::new();
        for &id in ids {
            let (n, ts): (i64, Option<String>) =
                st.query_row([id as i64], |r| Ok((r.get(0)?, r.get(1)?)))?;
            out.insert(id, (n, ts.unwrap_or_default()));
        }
        Ok(out)
    }

    /// The count of the answers that had each memory, for the order "used".
    pub(crate) fn use_counts(&self) -> rusqlite::Result<HashMap<u64, i64>> {
        let c = self.conn();
        let mut st =
            c.prepare_cached("SELECT memory_id, COUNT(*) FROM retrieval_log GROUP BY memory_id")?;
        let rows = st.query_map([], |r| {
            Ok((r.get::<_, i64>(0)?.max(0) as u64, r.get::<_, i64>(1)?))
        })?;
        rows.collect()
    }
}

// ---- Routes ----------------------------------------------------------------------

/// `GET /questions?since=&memory_id=&project=&unanswered=&limit=&offset=`
/// (admin): what the tools asked in the last 24 hours or after `since`. With
/// `memory_id`: each stored question whose answer had this memory.
async fn questions(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Query(q): Q,
) -> Reply {
    let mut errors = Vec::new();
    let memory_id =
        last(&q, "memory_id").map(|_| query_int(&q, "memory_id", 0, 0, None, &mut errors));
    let day_ago = || memories_store::changes::now_ms() - 86_400_000;
    let f = AskFilter {
        since: query_time(&q, "since", &mut errors)
            .unwrap_or_else(|| if memory_id.is_some() { 0 } else { day_ago() }),
        memory_id,
        project: last(&q, "project").map(str::to_owned),
        unanswered: crate::reads::query_bool(&q, "unanswered", &mut errors).unwrap_or(false),
        limit: query_int(&q, "limit", 20, 1, Some(200), &mut errors),
        offset: query_int(&q, "offset", 0, 0, None, &mut errors),
    };
    checked(errors)?;
    admin(&auth)?;
    let out = match &state.usage {
        Some(u) if u.history_days() > 0 => read(&state, move |u| u.questions(&f)).await?,
        _ => None,
    };
    Ok(Json(out.unwrap_or_else(
        || json!({"enabled": false, "questions": [], "total": 0, "unanswered": 0}),
    )))
}

/// `GET /ratings?hours=168&limit=20` (admin): what the tools and the person
/// said about the results of a search.
async fn ratings(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Query(q): Q,
) -> Reply {
    let mut errors = Vec::new();
    let hours = query_int(&q, "hours", 168, 1, Some(HOURS_MAX), &mut errors);
    let limit = query_int(&q, "limit", 20, 1, Some(200), &mut errors);
    checked(errors)?;
    admin(&auth)?;
    let out = read(&state, move |u| u.ratings(hours, limit)).await?;
    Ok(Json(out.unwrap_or_else(disabled)))
}

/// `GET /metrics/activity?hours=24&points=48&session_id=` (admin).
async fn activity(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Query(q): Q,
) -> Reply {
    let mut errors = Vec::new();
    let hours = query_int(&q, "hours", 24, 1, Some(HOURS_MAX), &mut errors);
    let points = query_int(&q, "points", 48, 2, Some(200), &mut errors);
    let session = query_str(&q, "session_id", "", None, Some(200), &mut errors);
    checked(errors)?;
    admin(&auth)?;
    let out = read(&state, move |u| u.activity(hours, points, &session)).await?;
    Ok(Json(out.unwrap_or_else(disabled)))
}

/// `GET /metrics/clients?hours=24` (admin).
async fn clients(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Query(q): Q,
) -> Reply {
    let mut errors = Vec::new();
    let hours = query_int(&q, "hours", 24, 1, Some(HOURS_MAX), &mut errors);
    checked(errors)?;
    admin(&auth)?;
    let out = read(&state, move |u| u.clients(hours)).await?;
    Ok(Json(out.unwrap_or_else(disabled)))
}

/// `GET /sources`: each source that the key can read, with its counts.
async fn sources(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
) -> Reply {
    let Some(engine) = state.engine.get() else {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "The memory store is not configured: set QDRANT_URL",
        )
        .into_response());
    };
    let mut counts: BTreeMap<String, (u64, u64)> = BTreeMap::new();
    {
        let catalog = engine.catalog();
        for (_, e) in catalog.iter() {
            if !counts.contains_key(&e.source) {
                counts.insert(e.source.clone(), (0, 0));
            }
            let n = counts.get_mut(&e.source).expect("inserted above");
            n.0 += 1;
            n.1 += u64::from(e.archived);
        }
    }
    counts.retain(|s, _| auth.can_read(s));
    let total: u64 = counts.values().map(|n| n.0).sum();
    let archived: u64 = counts.values().map(|n| n.1).sum();
    let list: Vec<Value> = counts
        .into_iter()
        .map(
            |(name, (count, archived))| json!({"name": name, "count": count, "archived": archived}),
        )
        .collect();
    Ok(Json(
        json!({"sources": list, "total": total, "archived": archived}),
    ))
}

/// `GET /maintenance/status` (admin): the scheduled jobs that run.
async fn maintenance_status(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
) -> Reply {
    admin(&auth)?;
    let cfg = state.scheduler.get();
    let jobs: Vec<&str> = cfg
        .map(|c| c.jobs().iter().map(|j| j.name).collect())
        .unwrap_or_default();
    Ok(Json(json!({
        "scheduler": cfg.is_some(),
        "jobs": jobs,
        "conflict_min_age_days": cfg.map(|c| c.conflict_min_age_days),
        "max_backups": state.max_backups,
        "history_days": state.history_days,
    })))
}
