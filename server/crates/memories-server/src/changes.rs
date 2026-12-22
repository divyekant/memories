//! The history of the changes (Rust only): what the tools learned, changed and
//! removed, and `undo`. The rows are in `changes.db`
//! (`memories_engine::writes::history`). `HISTORY_DAYS=0` turns the
//! history off: the reads then answer `{"enabled": false}`.

#![allow(clippy::result_large_err)]

use std::sync::Arc;

use axum::{
    Extension, Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use memories_engine::rank::PyDateTime;
use memories_engine::writes::{WriteError, Writer, source_of};
use memories_store::changes::{ChangeFilter, ChangeLog, StoredChange};
use serde_json::{Map, Value, json};

use crate::{
    AppState,
    admin::{last, query_int},
    auth::AuthContext,
    error::{ApiError, JsonBody, item, path_int},
    shell::{Client, internal_error},
    writes::{audit, err, failed, require_write, server_error, trusted, writer},
};

pub fn routes(r: Router<Arc<AppState>>) -> Router<Arc<AppState>> {
    r.route("/changes", get(list))
        .route("/changes/projects", get(projects))
        .route("/changes/{change_id}/undo", post(undo))
        .route("/changes/{change_id}/redo", post(redo))
}

type Q = Query<Vec<(String, String)>>;
type Reply = Result<Json<Value>, Response>;

/// Milliseconds from year 1 (the base of `utc_us`) to 1970.
const EPOCH_MS: i64 = 62_135_596_800_000;

/// `name`: an ISO 8601 time as Unix milliseconds. A time with no zone is UTC.
pub(crate) fn query_time(
    q: &[(String, String)],
    name: &str,
    errors: &mut Vec<Value>,
) -> Option<i64> {
    let raw = last(q, name).filter(|s| !s.is_empty())?;
    let t = PyDateTime::fromisoformat(&raw.replace('Z', "+00:00"));
    if t.is_none() {
        errors.push(item(
            "datetime_from_date_parsing",
            json!(["query", name]),
            "Input should be a valid datetime",
            json!(raw),
        ));
    }
    t.map(|t| t.or_utc().utc_us() / 1_000 - EPOCH_MS)
}

/// A list in one parameter (`a,b`).
fn query_list(q: &[(String, String)], name: &str) -> Vec<String> {
    last(q, name)
        .unwrap_or("")
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect()
}

/// Runs `f` on the history, off the async threads. `None`: the history is off.
async fn read<T: Send + 'static>(
    state: &Arc<AppState>,
    f: impl FnOnce(&ChangeLog) -> rusqlite::Result<T> + Send + 'static,
) -> Result<Option<T>, Response> {
    let w: Arc<Writer> = writer(state)?;
    match tokio::task::spawn_blocking(move || w.history.as_ref().map(f)).await {
        Ok(None) => Ok(None),
        Ok(Some(Ok(v))) => Ok(Some(v)),
        Ok(Some(Err(e))) => {
            tracing::error!(error = %e, "changes.db: read failed");
            Err(server_error())
        }
        Err(e) => {
            tracing::error!(error = %e, "changes.db: read stopped");
            Err(internal_error())
        }
    }
}

/// The filter of a request, and the sources that a scoped key can read.
fn filter(q: &[(String, String)], errors: &mut Vec<Value>) -> ChangeFilter {
    let memory_id = last(q, "memory_id")
        .map(|_| query_int(q, "memory_id", 0, 0, None, errors))
        .filter(|_| errors.is_empty());
    let since = query_time(q, "since", errors);
    let day_ago = || memories_store::changes::now_ms() - 86_400_000;
    ChangeFilter {
        // All changes of one memory, or the last 24 hours.
        since: since.unwrap_or_else(|| if memory_id.is_some() { 0 } else { day_ago() }),
        kinds: query_list(q, "kind"),
        memory_id,
        sources: None,
        project: last(q, "project").map(str::to_owned),
    }
}

/// Limits the filter to the sources that the key can read.
fn scope(h: &ChangeLog, auth: &AuthContext, f: &mut ChangeFilter) -> rusqlite::Result<()> {
    if auth.read_prefixes().is_some() {
        let mut readable = h.sources(f.since)?;
        readable.retain(|s| auth.can_read(s));
        f.sources = Some(readable);
    }
    Ok(())
}

fn checked(errors: Vec<Value>) -> Result<(), Response> {
    if errors.is_empty() {
        Ok(())
    } else {
        Err(ApiError::validation(errors).into_response())
    }
}

/// `GET /changes?since=&kind=&memory_id=&project=&limit=&offset=`: the rows,
/// newest first. `counts` has each kind of the same time, with no `kind` limit.
async fn list(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Query(q): Q,
) -> Reply {
    let mut errors = Vec::new();
    let mut f = filter(&q, &mut errors);
    let limit = query_int(&q, "limit", 50, 1, Some(500), &mut errors);
    let offset = query_int(&q, "offset", 0, 0, None, &mut errors);
    checked(errors)?;
    let out = read(&state, move |h| {
        scope(h, &auth, &mut f)?;
        let (rows, total) = h.list(&f, limit, offset)?;
        f.kinds.clear();
        let counts: Map<String, Value> = h
            .counts(&f)?
            .into_iter()
            .map(|(k, n)| (k, json!(n)))
            .collect();
        let rows: Vec<Value> = rows.iter().map(|r| r.to_json()).collect();
        Ok(
            json!({"enabled": true, "days": h.days(), "changes": rows, "total": total,
                  "limit": limit, "offset": offset, "counts": counts}),
        )
    })
    .await?;
    Ok(Json(out.unwrap_or_else(|| {
        json!({"enabled": false, "days": 0, "changes": [], "total": 0,
               "limit": limit, "offset": offset, "counts": {}})
    })))
}

/// `GET /changes/projects?since=&kind=&each=3`: the rows in groups of one
/// project, the largest first.
async fn projects(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Query(q): Q,
) -> Reply {
    let mut errors = Vec::new();
    let mut f = filter(&q, &mut errors);
    let each = query_int(&q, "each", 3, 1, Some(50), &mut errors);
    checked(errors)?;
    let out = read(&state, move |h| {
        scope(h, &auth, &mut f)?;
        let groups: Vec<Value> = h
            .by_project(&f, each)?
            .iter()
            .map(|g| {
                let rows: Vec<Value> = g.newest.iter().map(|r| r.to_json()).collect();
                json!({"project": g.project, "count": g.count, "changes": rows})
            })
            .collect();
        Ok(json!({"enabled": true, "projects": groups}))
    })
    .await?;
    Ok(Json(out.unwrap_or_else(
        || json!({"enabled": false, "projects": []}),
    )))
}

/// `POST /changes/{id}/undo`: takes one write back. `{"keep": "both"}` after
/// a replace keeps the new memory too. 409: the change cannot go back.
async fn undo(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    client: Option<Extension<Client>>,
    headers: HeaderMap,
    Path(raw): Path<String>,
    JsonBody(map): JsonBody,
) -> Reply {
    let id = path_int("change_id", &raw).map_err(IntoResponse::into_response)?;
    let mut errors = Vec::new();
    let both = match map.get("keep") {
        None | Some(Value::Null) => false,
        Some(Value::String(s)) if s == "old" => false,
        Some(Value::String(s)) if s == "both" => true,
        Some(v) => {
            errors.push(item(
                "literal_error",
                json!(["body", "keep"]),
                "Input should be 'old' or 'both'",
                v.clone(),
            ));
            false
        }
    };
    checked(errors)?;
    let (w, change) = writable(&state, &auth, id).await?;
    let trusted = trusted(&auth, &headers);
    let out = w.undo(&change, both, trusted.as_ref()).await;
    answer(&state, &auth, &client, &change, "memory.change_undone", out).await
}

/// `POST /changes/{id}/redo`: does an undone write again.
async fn redo(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    client: Option<Extension<Client>>,
    headers: HeaderMap,
    Path(raw): Path<String>,
) -> Reply {
    let id = path_int("change_id", &raw).map_err(IntoResponse::into_response)?;
    let (w, change) = writable(&state, &auth, id).await?;
    let trusted = trusted(&auth, &headers);
    let out = w.redo(&change, trusted.as_ref()).await;
    answer(&state, &auth, &client, &change, "memory.change_redone", out).await
}

/// The change, if the key can write each source that it had or has now.
async fn writable(
    state: &Arc<AppState>,
    auth: &AuthContext,
    id: i64,
) -> Result<(Arc<Writer>, StoredChange), Response> {
    let change = read(state, move |h| h.get(id))
        .await?
        .flatten()
        .filter(|c| auth.can_read(&c.source))
        .ok_or_else(|| err(StatusCode::NOT_FOUND, format!("Change {id} not found")))?;
    require_write(auth, &change.source)?;
    let w = writer(state)?;
    for &m in change.ids.iter().chain(&change.old_ids) {
        // The memory can have another source now.
        match w.get(m).await {
            Ok(r) => require_write(auth, &source_of(&r))?,
            Err(WriteError::NotFound(_)) => {}
            Err(e) => return Err(failed(e, false)),
        }
    }
    if change.kind == "moved" {
        for s in [&change.old_value, &change.new_value].into_iter().flatten() {
            require_write(auth, s)?;
        }
    }
    Ok((w, change))
}

async fn answer(
    state: &Arc<AppState>,
    auth: &AuthContext,
    client: &Option<Extension<Client>>,
    change: &StoredChange,
    action: &str,
    out: Result<Value, WriteError>,
) -> Reply {
    let mut out = out.map_err(|e| match e {
        WriteError::Invalid(m) => err(StatusCode::CONFLICT, m),
        e => failed(e, true),
    })?;
    let resource = out["memory_ids"][0].to_string();
    audit(state, auth, client, action, resource, &change.source).await;
    out["success"] = json!(true);
    Ok(Json(out))
}
