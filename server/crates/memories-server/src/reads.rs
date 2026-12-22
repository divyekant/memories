//! The read routes (task P2-3): `/memory/{id}`, `/memory/get-batch`,
//! `/memories`, `/memories/count`, `/folders`, `/stats`,
//! `/memory/{id}/links` and `/memory/conflicts`. Each route reads Qdrant with
//! a get, a page, a count or a scroll. No route reads all records into memory.
//! The replies copy the Python server v5.19.0.

// Each handler returns the axum `Response` as its error; a box gives no gain here.
#![allow(clippy::result_large_err)]

use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path as FsPath;
use std::sync::Arc;

use axum::{
    Extension, Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use memories_engine::{
    Engine,
    catalog::Entry,
    rank::PyDateTime,
    records,
    scope::{project_of, source_matches_scope, tool_of},
};
use memories_store::{Condition, Filter, QdrantStore, StoreError};
use memories_types::Record;
use serde_json::{Map, Value, json};

use crate::{
    AppState,
    admin::{last, query_int},
    auth::AuthContext,
    error::{ApiError, JsonBody, int_parsing, item, list_too_short, missing, path_int, py_int},
    search::{Caller, log},
    shell::internal_error,
};

/// The scroll page of `/memory/conflicts`.
const CONFLICT_PAGE: u32 = 256;

// ---- What the routes read --------------------------------------------------------

/// The engine and a copy of its source map: each stored source (Python
/// `str(m.get("source", ""))`) and its number of records.
pub struct Reader<'a> {
    pub engine: &'a Engine,
    pub sources: Vec<(String, u64)>,
}

impl<'a> Reader<'a> {
    fn new(engine: &'a Engine) -> Self {
        let sources = engine
            .catalog()
            .sources()
            .iter()
            .map(|(s, n)| (s.clone(), *n))
            .collect();
        Self { engine, sources }
    }

    fn store(&self) -> &QdrantStore {
        &self.engine.store
    }

    fn total(&self) -> u64 {
        self.engine.count() as u64
    }

    async fn get(&self, id: i64) -> Result<Option<Record>, StoreError> {
        let Ok(id) = u64::try_from(id) else {
            return Ok(None);
        };
        Ok(self.get_many(&[id]).await?.pop())
    }

    /// The records with a pending reinforcement show it, as Python shows its
    /// in-memory value.
    async fn get_many(&self, ids: &[u64]) -> Result<Vec<Record>, StoreError> {
        let mut records = self.store().get_many(ids).await?;
        records.iter_mut().for_each(|r| self.engine.overlay(r));
        Ok(records)
    }

    async fn page(
        &self,
        filter: Option<Filter>,
        offset: u64,
        limit: u64,
    ) -> Result<Vec<Record>, StoreError> {
        let mut records = self.store().page(filter, offset, limit).await?;
        records.iter_mut().for_each(|r| self.engine.overlay(r));
        Ok(records)
    }

    /// The records in the sources that pass `keep`. Python counts the same
    /// set with a scan or with a Qdrant count on these sources. Archived records count.
    fn count_where(&self, keep: impl Fn(&str) -> bool) -> u64 {
        self.sources
            .iter()
            .filter(|(s, _)| keep(s))
            .map(|(_, n)| n)
            .sum()
    }
}

/// `source` is one of `sources`. An empty list matches no record.
fn source_in(sources: Vec<String>) -> Condition {
    if sources.is_empty() {
        // The Python value for "no source": a keyword that no record has.
        return Condition::matches("source", "__no_match__".to_string());
    }
    Condition::matches("source", sources)
}

fn source_of(r: &Record) -> &str {
    r.source.as_deref().unwrap_or("")
}

/// The record as Python `get_memory` returns it, with `confidence`.
// shortcut: the half-life is the default (90 days) because the server has no
// extraction profiles yet; resolve it from the profile of the source when the
// profile routes are ported.
fn with_confidence(r: &Record, now: &PyDateTime) -> Value {
    records::with_confidence(r, None, now)
}

/// Python shows the parsed int, which can be above the range of i64.
fn not_found(raw: &str) -> Response {
    ApiError::new(
        StatusCode::NOT_FOUND,
        format!("Memory ID {} not found", int_text(raw)),
    )
    .into_response()
}

/// `str(int(raw))` for a path value that `py_int` accepts.
fn int_text(raw: &str) -> String {
    let s = raw.trim();
    let (neg, s) = match s.strip_prefix('-') {
        Some(r) => (true, r),
        None => (false, s.strip_prefix('+').unwrap_or(s)),
    };
    let digits: String = s
        .split('.')
        .next()
        .unwrap_or("")
        .chars()
        .filter(char::is_ascii_digit)
        .collect();
    let digits = digits.trim_start_matches('0');
    match (digits.is_empty(), neg) {
        (true, _) => "0".into(),
        (false, true) => format!("-{digits}"),
        (false, false) => digits.into(),
    }
}

/// The JSON 500 of the Python handlers that catch each error.
fn caught_500(e: StoreError) -> Response {
    tracing::error!(error = %e, "read failed");
    ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "Internal server error").into_response()
}

/// The text 500 of an error that no Python handler catches.
fn uncaught_500(e: StoreError) -> Response {
    tracing::error!(error = %e, "read failed");
    internal_error()
}

// ---- Query parameters, with the pydantic 2 error items -----------------------------

/// pydantic 2 `bool` from a string: no spaces, any case.
fn py_bool(raw: &str) -> Option<bool> {
    match raw.to_ascii_lowercase().as_str() {
        "1" | "on" | "t" | "true" | "y" | "yes" => Some(true),
        "0" | "off" | "f" | "false" | "n" | "no" => Some(false),
        _ => None,
    }
}

/// `name: Optional[bool] = Query(None)` (a `bool` with a default reads `None` as that default).
pub(crate) fn query_bool(
    q: &[(String, String)],
    name: &str,
    errors: &mut Vec<Value>,
) -> Option<bool> {
    let raw = last(q, name)?;
    let v = py_bool(raw);
    if v.is_none() {
        errors.push(item(
            "bool_parsing",
            json!(["query", name]),
            "Input should be a valid boolean, unable to interpret input",
            json!(raw),
        ));
    }
    v
}

/// `name: Optional[str] = Query(None, max_length=max)`.
fn query_str(
    q: &[(String, String)],
    name: &str,
    max: usize,
    errors: &mut Vec<Value>,
) -> Option<String> {
    let raw = last(q, name)?;
    if raw.chars().count() > max {
        let mut e = item(
            "string_too_long",
            json!(["query", name]),
            &format!("String should have at most {max} characters"),
            json!(raw),
        );
        e["ctx"] = json!({"max_length": max});
        errors.push(e);
        return None;
    }
    Some(raw.to_string())
}

fn check(errors: Vec<Value>) -> Result<(), Response> {
    if errors.is_empty() {
        Ok(())
    } else {
        Err(ApiError::validation(errors).into_response())
    }
}

/// `ids: List[int] = Field(..., min_length=1, max_length=1000)` of `MemoryGetBatchRequest`.
fn batch_ids(body: &Map<String, Value>) -> Result<Vec<i64>, Vec<Value>> {
    let loc = |i: Option<usize>| match i {
        Some(i) => json!(["body", "ids", i]),
        None => json!(["body", "ids"]),
    };
    let Some(v) = body.get("ids") else {
        return Err(vec![missing(loc(None), Value::Object(body.clone()))]);
    };
    let Some(list) = v.as_array() else {
        return Err(vec![item(
            "list_type",
            loc(None),
            "Input should be a valid list",
            v.clone(),
        )]);
    };
    let mut ids = Vec::with_capacity(list.len());
    let mut errors = Vec::new();
    for (i, x) in list.iter().enumerate() {
        let parsed = match x {
            Value::Bool(b) => Ok(i64::from(*b)),
            // shortcut: an integer above i64::MAX saturates; no record can have it.
            Value::Number(n) => match (n.as_i64(), n.as_u64(), n.as_f64()) {
                (Some(v), _, _) => Ok(v),
                (None, Some(_), _) => Ok(i64::MAX),
                (_, _, Some(f)) if f.fract() == 0.0 => Ok(f as i64),
                _ => Err(item(
                    "int_from_float",
                    loc(Some(i)),
                    "Input should be a valid integer, got a number with a fractional part",
                    x.clone(),
                )),
            },
            Value::String(s) => py_int(s).ok_or_else(|| int_parsing(loc(Some(i)), x.clone())),
            _ => Err(item(
                "int_type",
                loc(Some(i)),
                "Input should be a valid integer",
                x.clone(),
            )),
        };
        match parsed {
            Ok(id) => ids.push(id),
            Err(e) => errors.push(e),
        }
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    if list.is_empty() {
        return Err(vec![list_too_short(loc(None), v.clone(), 1, 0)]);
    }
    if list.len() > 1000 {
        let mut e = item(
            "too_long",
            loc(None),
            &format!(
                "List should have at most 1000 items after validation, not {}",
                list.len()
            ),
            v.clone(),
        );
        e["ctx"] = json!({"field_type": "List", "max_length": 1000, "actual_length": list.len()});
        return Err(vec![e]);
    }
    Ok(ids)
}

// ---- Folders, links and conflicts as Python builds them -----------------------------

/// `GET /folders`: the first part of each readable source, with counts.
fn folders(sources: &[(String, u64)], auth: &AuthContext) -> Value {
    let mut counts: BTreeMap<&str, u64> = BTreeMap::new();
    for (source, n) in sources.iter().map(|(s, n)| (s.as_str(), *n)) {
        if !auth.can_read(source) {
            continue;
        }
        let folder = match source.split_once('/') {
            Some((first, _)) => first,
            None if source.is_empty() => "(ungrouped)",
            None => source,
        };
        *counts.entry(folder).or_default() += n;
    }
    let total: u64 = counts.values().sum();
    let list: Vec<Value> = counts
        .into_iter()
        .map(|(name, count)| json!({"name": name, "count": count}))
        .collect();
    json!({"folders": list, "total": total})
}

/// The entries of the `links` field of a stored record.
fn links_of(r: &Record) -> Vec<Map<String, Value>> {
    match r.field("links") {
        Some(Value::Array(items)) => items
            .into_iter()
            .filter_map(|v| match v {
                Value::Object(m) => Some(m),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn type_matches(link: &Map<String, Value>, wanted: Option<&str>) -> bool {
    match wanted {
        None | Some("") => true,
        Some(t) => link.get("type").and_then(Value::as_str) == Some(t),
    }
}

fn link_entry(mut link: Map<String, Value>, from_id: u64, direction: &str) -> Value {
    link.insert("from_id".into(), from_id.into());
    link.insert("direction".into(), direction.into());
    Value::Object(link)
}

/// `true` for a value that Python reads as true in `if value`.
fn truthy(r: &Record, key: &str) -> bool {
    r.field(key).is_some_and(|v| records::truthy(&v))
}

// ---- Routes ------------------------------------------------------------------------

/// The reader of the engine, or the 503 reply of a server with no store.
fn reader(state: &AppState) -> Result<Reader<'_>, Response> {
    match state.engine.get().map(|e| &**e) {
        Some(engine) => Ok(Reader::new(engine)),
        None => Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "The memory store is not configured: set QDRANT_URL",
        )
        .into_response()),
    }
}

pub async fn get_memory(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    headers: HeaderMap,
    Path(raw): Path<String>,
) -> Result<Json<Value>, Response> {
    let id = path_int("memory_id", &raw).map_err(IntoResponse::into_response)?;
    let rd = reader(&state)?;
    let Some(r) = rd.get(id).await.map_err(caught_500)? else {
        return Err(not_found(&raw));
    };
    // The 404 of a missing ID: a 403 would show that the ID exists.
    if !auth.can_read(source_of(&r)) {
        return Err(not_found(&raw));
    }
    log(&state, Caller::of(&headers).row("get", "", 1));
    Ok(Json(with_confidence(&r, &PyDateTime::now_utc())))
}

pub async fn get_batch(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    headers: HeaderMap,
    JsonBody(body): JsonBody,
) -> Result<Json<Value>, Response> {
    let ids = batch_ids(&body).map_err(|e| ApiError::validation(e).into_response())?;
    let rd = reader(&state)?;
    let wanted: Vec<u64> = ids.iter().filter_map(|&i| u64::try_from(i).ok()).collect();
    let found = rd.get_many(&wanted).await.map_err(caught_500)?;
    let by_id: BTreeMap<u64, &Record> = found.iter().map(|r| (r.id, r)).collect();
    let now = PyDateTime::now_utc();
    let mut memories = Vec::new();
    let mut missing_ids = Vec::new();
    for id in ids {
        match u64::try_from(id).ok().and_then(|i| by_id.get(&i)) {
            Some(r) if auth.can_read(source_of(r)) => memories.push(with_confidence(r, &now)),
            Some(_) => {}
            None => missing_ids.push(id),
        }
    }
    log(
        &state,
        Caller::of(&headers).row("get_batch", "", memories.len() as i64),
    );
    Ok(Json(json!({
        "memories": memories,
        "missing_ids": missing_ids,
        "count": memories.len(),
    })))
}

/// The scope of `/memories` and `/memories/count`: the `source` and
/// `source_boundary` query values.
struct Scope {
    source: Option<String>,
    boundary: bool,
}

impl Scope {
    fn read(q: &[(String, String)], errors: &mut Vec<Value>) -> Self {
        let source = query_str(q, "source", 500, errors);
        let boundary = query_bool(q, "source_boundary", errors).unwrap_or(false);
        Self { source, boundary }
    }

    /// Python `if source and not auth.can_read(source)`.
    fn check_access(&self, auth: &AuthContext) -> Result<(), Response> {
        match self.source.as_deref() {
            Some(s) if !s.is_empty() && !auth.can_read(s) => Err(ApiError::new(
                StatusCode::FORBIDDEN,
                format!("Key does not have read access to source: {s}"),
            )
            .into_response()),
            _ => Ok(()),
        }
    }

    fn prefix(&self) -> Option<&str> {
        self.source.as_deref().filter(|s| !s.is_empty())
    }

    fn matches(&self, source: &str) -> bool {
        self.prefix()
            .is_none_or(|p| source_matches_scope(source, p, self.boundary))
    }
}

pub async fn count(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Query(q): Query<Vec<(String, String)>>,
) -> Result<Json<Value>, Response> {
    let mut errors = Vec::new();
    let scope = Scope::read(&q, &mut errors);
    check(errors)?;
    scope.check_access(&auth)?;
    let rd = reader(&state)?;
    let count = if auth.prefixes.is_some() {
        rd.count_where(|s| scope.matches(s) && auth.can_read(s))
    } else if scope.prefix().is_some() {
        rd.count_where(|s| scope.matches(s))
    } else {
        rd.total()
    };
    Ok(Json(json!({"count": count})))
}

/// The parameters of `GET /memories` that Python does not have (the web UI
/// uses them). With one of them, the server picks the records from the
/// catalog. Without them, the reply is the reply of v5.19.0.
struct Pick {
    /// These records, in this order.
    ids: Option<Vec<u64>>,
    /// The part of the source after the first `/`, and the part before it.
    project: Option<String>,
    tool: Option<String>,
    category: Option<String>,
    archived: Option<bool>,
    order: Order,
    /// Adds `uses` and `last_used` to each record.
    uses: bool,
}

#[derive(PartialEq)]
enum Order {
    New,
    Old,
    Used,
}

impl Pick {
    const NAMES: [&str; 7] = [
        "ids", "project", "tool", "category", "archived", "order", "uses",
    ];

    fn read(q: &[(String, String)], errors: &mut Vec<Value>) -> Option<Self> {
        if !Self::NAMES.iter().any(|n| last(q, n).is_some()) {
            return None;
        }
        let ids = last(q, "ids").map(|raw| {
            let ids: Option<Vec<u64>> = raw
                .split(',')
                .filter(|s| !s.is_empty())
                .map(|s| s.parse().ok())
                .collect();
            ids.filter(|l| l.len() <= 500).unwrap_or_else(|| {
                errors.push(item(
                    "int_parsing",
                    json!(["query", "ids"]),
                    "Input should be 500 memory IDs or less, with a comma between them",
                    json!(raw),
                ));
                Vec::new()
            })
        });
        let order = match last(q, "order") {
            None | Some("new") => Order::New,
            Some("old") => Order::Old,
            Some("used") => Order::Used,
            Some(raw) => {
                errors.push(item(
                    "literal_error",
                    json!(["query", "order"]),
                    "Input should be 'new', 'old' or 'used'",
                    json!(raw),
                ));
                Order::New
            }
        };
        let text = |name: &str| last(q, name).map(str::to_owned);
        Some(Self {
            ids,
            project: text("project"),
            tool: text("tool"),
            category: text("category"),
            archived: query_bool(q, "archived", errors),
            order,
            uses: query_bool(q, "uses", errors).unwrap_or(false),
        })
    }

    /// The IDs that match, in the order of the request.
    fn select(
        &self,
        engine: &Engine,
        scope: &Scope,
        auth: &AuthContext,
        pinned: Option<bool>,
        used: &HashMap<u64, i64>,
    ) -> Vec<u64> {
        let source_fits = |s: &str| {
            scope.matches(s)
                && auth.can_read(s)
                && self.project.as_deref().is_none_or(|p| project_of(s) == p)
                && self.tool.as_deref().is_none_or(|t| tool_of(s) == t)
        };
        let fits = |e: &Entry| {
            self.archived.is_none_or(|a| e.archived == a)
                && pinned.is_none_or(|p| e.pinned == p)
                && self.category.as_deref().is_none_or(|c| e.category() == c)
        };
        let catalog = engine.catalog();
        if let Some(ids) = &self.ids {
            let one = |id: &&u64| {
                catalog
                    .get(**id as i64)
                    .is_some_and(|e| fits(e) && source_fits(&e.source))
            };
            return ids.iter().filter(one).copied().collect();
        }
        // Many records have the same source: test each source one time.
        let sources: HashSet<&str> = catalog
            .sources()
            .keys()
            .map(String::as_str)
            .filter(|s| source_fits(s))
            .collect();
        let mut ids: Vec<u64> = catalog
            .iter()
            .filter(|(_, e)| fits(e) && sources.contains(e.source.as_str()))
            .map(|(id, _)| id)
            .collect();
        match self.order {
            Order::Old => {}
            Order::New => ids.reverse(),
            Order::Used => ids.sort_by_key(|id| Reverse((used.get(id).copied().unwrap_or(0), *id))),
        }
        ids
    }
}

/// `GET /memories` with a parameter of [`Pick`].
async fn list_picked(
    state: &Arc<AppState>,
    auth: &AuthContext,
    pick: Pick,
    scope: Scope,
    pinned: Option<bool>,
    offset: usize,
    limit: usize,
) -> Result<Json<Value>, Response> {
    let rd = reader(state)?;
    let used = match pick.order {
        Order::Used => crate::usage_routes::read(state, |u| u.use_counts()).await?,
        _ => None,
    };
    let ids = pick.select(rd.engine, &scope, auth, pinned, &used.unwrap_or_default());
    let page: Vec<u64> = ids.iter().skip(offset).take(limit).copied().collect();
    let records = rd.get_many(&page).await.map_err(uncaught_500)?;
    let by_id: BTreeMap<u64, &Record> = records.iter().map(|r| (r.id, r)).collect();
    let uses = if pick.uses {
        let page = page.clone();
        crate::usage_routes::read(state, move |u| u.uses(&page)).await?
    } else {
        None
    };
    let now = PyDateTime::now_utc();
    let memories: Vec<Value> = page
        .iter()
        .filter_map(|id| by_id.get(id))
        .map(|r| {
            let mut v = with_confidence(r, &now);
            if let Some((n, at)) = uses.as_ref().and_then(|u| u.get(&r.id)) {
                v["uses"] = json!(n);
                v["last_used"] = json!(Some(at).filter(|t| !t.is_empty()));
            }
            v
        })
        .collect();
    Ok(Json(
        json!({"memories": memories, "total": ids.len(), "offset": offset, "limit": limit}),
    ))
}

pub async fn list(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Query(q): Query<Vec<(String, String)>>,
) -> Result<Json<Value>, Response> {
    let mut errors = Vec::new();
    let offset = query_int(&q, "offset", 0, 0, None, &mut errors);
    let limit = query_int(&q, "limit", 20, 1, Some(5000), &mut errors);
    let scope = Scope::read(&q, &mut errors);
    let pinned = query_bool(&q, "pinned", &mut errors);
    let pick = Pick::read(&q, &mut errors);
    check(errors)?;
    scope.check_access(&auth)?;
    if let Some(p) = pick {
        return list_picked(
            &state,
            &auth,
            p,
            scope,
            pinned,
            offset as usize,
            limit as usize,
        )
        .await;
    }
    let rd = reader(&state)?;
    // The key scope and `pinned` go into the Qdrant filter, so each page is
    // full. Python removed them from the page after the page read.
    let mut conds = Vec::new();
    let mut total = if scope.prefix().is_some() || auth.prefixes.is_some() {
        let picked = rd
            .sources
            .iter()
            .filter(|(s, _)| scope.matches(s) && auth.can_read(s));
        let names: Vec<String> = picked.clone().map(|(s, _)| s.clone()).collect();
        conds.push(source_in(names));
        picked.map(|(_, n)| n).sum()
    } else {
        rd.total()
    };
    if let Some(p) = pinned {
        conds.push(Condition::matches("pinned", p));
        total = rd
            .store()
            .count(Some(Filter::must(conds.clone())))
            .await
            .map_err(uncaught_500)?;
    }
    let filter = (!conds.is_empty()).then(|| Filter::must(conds));
    let page = rd
        .page(filter, offset as u64, limit as u64)
        .await
        .map_err(uncaught_500)?;
    let now = PyDateTime::now_utc();
    let memories: Vec<Value> = page.iter().map(|r| with_confidence(r, &now)).collect();
    Ok(Json(json!({
        "memories": memories,
        "total": total,
        "offset": offset,
        "limit": limit,
    })))
}

pub async fn list_folders(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
) -> Result<Json<Value>, Response> {
    let rd = reader(&state)?;
    Ok(Json(folders(&rd.sources, &auth)))
}

pub async fn stats(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
) -> Result<Json<Value>, Response> {
    auth.require_admin().map_err(IntoResponse::into_response)?;
    let rd = reader(&state)?;
    let total = rd.total();
    let (created_at, last_updated) = store_times(rd.engine, &state.data_dir);
    Ok(Json(json!({
        "total_memories": total,
        "dimension": rd.engine.dim,
        "model": rd.engine.embedder.config().model,
        "created_at": created_at,
        "last_updated": last_updated,
        // The Python value is the size of the embedded Qdrant files; a Qdrant
        // server keeps no files in DATA_DIR, so Python also gives 0 there.
        "index_size_bytes": 0,
        "backup_count": backup_count(&state.data_dir.join("backups")),
    })))
}

/// `created_at` and `last_updated` of `/stats`: from `state.db`, else from
/// the `config.json` of a Python install in DATA_DIR (the migration keeps
/// that file), else null.
fn store_times(engine: &Engine, data_dir: &FsPath) -> (Value, Value) {
    let python: Value = std::fs::read(data_dir.join("config.json"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or(Value::Null);
    let get = |key: &str| match engine.state.get_meta(key) {
        Ok(Some(v)) => Value::String(v),
        _ => python.get(key).cloned().unwrap_or(Value::Null),
    };
    (get("created_at"), get("last_updated"))
}

/// Python `len(list(backup_dir.glob("*_*")))`.
fn backup_count(dir: &FsPath) -> usize {
    std::fs::read_dir(dir).map_or(0, |entries| {
        entries
            .filter_map(Result::ok)
            .filter(|e| {
                let name = e.file_name();
                let name = name.to_string_lossy();
                !name.starts_with('.') && name.contains('_')
            })
            .count()
    })
}

pub async fn links(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Path(raw): Path<String>,
    Query(q): Query<Vec<(String, String)>>,
) -> Result<Json<Value>, Response> {
    let id = path_int("memory_id", &raw);
    let mut errors = id
        .as_ref()
        .err()
        .map(|e| e.detail.clone())
        .map_or_else(Vec::new, |d| d.as_array().cloned().unwrap_or_default());
    let link_type = last(&q, "type").map(str::to_string);
    let incoming = query_bool(&q, "include_incoming", &mut errors).unwrap_or(false);
    check(errors)?;
    let id = id.expect("checked above");
    let rd = reader(&state)?;
    // Python lets a store error here go to the 500 of Starlette.
    let Some(mem) = rd.get(id).await.map_err(uncaught_500)? else {
        return Err(not_found(&raw));
    };
    if !auth.can_read(source_of(&mem)) {
        return Err(not_found(&raw));
    }

    // Outgoing: the links of the record whose target exists, in stored order.
    let outgoing: Vec<Map<String, Value>> = links_of(&mem)
        .into_iter()
        .filter(|l| type_matches(l, link_type.as_deref()))
        .collect();
    let targets: Vec<u64> = outgoing
        .iter()
        .filter_map(|l| l.get("to_id").and_then(Value::as_u64))
        .collect();
    let found = rd.get_many(&targets).await.map_err(uncaught_500)?;
    let readable: BTreeMap<u64, bool> = found
        .iter()
        .map(|r| (r.id, auth.can_read(source_of(r))))
        .collect();
    let mut out = Vec::new();
    for link in outgoing {
        let to = link.get("to_id").and_then(Value::as_u64);
        // A deleted target is left out; a target that the key cannot read too.
        if to.and_then(|t| readable.get(&t)).copied() == Some(true) {
            out.push(link_entry(link, mem.id, "outgoing"));
        }
    }

    // Incoming: the links of the other records to this record, in ID order.
    if incoming {
        let to_me = Filter::must([Condition::matches("links[].to_id", id)]);
        let mut offset = None;
        loop {
            let (page, next) = rd
                .store()
                .scroll(Some(to_me.clone()), offset, CONFLICT_PAGE)
                .await
                .map_err(uncaught_500)?;
            for mut from in page {
                rd.engine.overlay(&mut from);
                if from.id == mem.id || !auth.can_read(source_of(&from)) {
                    continue;
                }
                for link in links_of(&from) {
                    let to_me = link.get("to_id").and_then(Value::as_i64) == Some(id);
                    if to_me && type_matches(&link, link_type.as_deref()) {
                        out.push(link_entry(link, from.id, "incoming"));
                    }
                }
            }
            match next {
                Some(n) => offset = Some(n),
                None => break,
            }
        }
    }
    Ok(Json(json!({"memory_id": id, "links": out})))
}

/// The ID of `conflicts_with`, as Python's dict lookup finds it: `True` and
/// `5.0` equal the int keys 1 and 5.
fn conflict_id(r: &Record) -> Option<u64> {
    match r.field("conflicts_with")? {
        Value::Bool(b) => Some(u64::from(b)),
        Value::Number(n) => n.as_u64().or_else(|| {
            n.as_f64()
                .filter(|f| *f >= 0.0 && f.fract() == 0.0 && *f < 1.8e19)
                .map(|f| f as u64)
        }),
        _ => None,
    }
}

pub async fn conflicts(
    State(state): State<Arc<AppState>>,
    Extension(auth): Extension<AuthContext>,
    Query(q): Query<Vec<(String, String)>>,
) -> Result<Json<Value>, Response> {
    let mut errors = Vec::new();
    let limit = query_int(&q, "limit", 50, i64::MIN, None, &mut errors).clamp(1, 500);
    let offset = query_int(&q, "offset", 0, i64::MIN, None, &mut errors).max(0) as u64;
    // `deferred=true` (Rust only): the conflicts that a person put aside.
    let deferred = query_bool(&q, "deferred", &mut errors).unwrap_or(false);
    check(errors)?;
    let rd = reader(&state)?;
    // `conflicts_with` is present and not null. Archived, deferred and
    // unreadable records are left out here, as Python does in its scan.
    let has_conflict = Filter::must_not([Condition::is_empty("conflicts_with")]);
    let now = PyDateTime::now_utc();
    let mut total = 0u64;
    let mut page = Vec::new();
    let mut cursor = None;
    loop {
        let (batch, next) = rd
            .store()
            .scroll(Some(has_conflict.clone()), cursor, CONFLICT_PAGE)
            .await
            .map_err(uncaught_500)?;
        for mut r in batch {
            rd.engine.overlay(&mut r);
            if r.field("conflicts_with").is_none_or(|v| v.is_null())
                || truthy(&r, "archived")
                || truthy(&r, "deferred") != deferred
                || (auth.prefixes.is_some() && !auth.can_read(source_of(&r)))
            {
                continue;
            }
            if total >= offset && (page.len() as i64) < limit {
                page.push(r);
            }
            total += 1;
        }
        match next {
            Some(n) => cursor = Some(n),
            None => break,
        }
    }
    let wanted: Vec<u64> = page.iter().filter_map(conflict_id).collect();
    let found = rd.get_many(&wanted).await.map_err(uncaught_500)?;
    let by_id: BTreeMap<u64, &Record> = found.iter().map(|o| (o.id, o)).collect();
    let mut entries = Vec::with_capacity(page.len());
    for r in &page {
        let mut entry = r.to_json();
        if let Some(review) = r.field("conflict_review").filter(records::truthy) {
            entry["needs_review"] = review;
        }
        let cw = conflict_id(r);
        entry["conflicting_memory"] = match cw.and_then(|c| by_id.get(&c).map(|o| (c, *o))) {
            Some((_, o)) if auth.can_read(source_of(o)) => with_confidence(o, &now),
            Some((c, _)) => json!({"id": c, "redacted": true}),
            None => Value::Null,
        };
        entries.push(entry);
    }
    let count = entries.len() as u64;
    Ok(Json(json!({
        "conflicts": entries,
        "count": count,
        "total": total,
        "offset": offset,
        "has_more": offset + count < total,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scoped(prefixes: &[&str]) -> AuthContext {
        AuthContext {
            role: "read-only".into(),
            prefixes: Some(prefixes.iter().map(|p| p.to_string()).collect()),
            ..AuthContext::unrestricted()
        }
    }

    #[test]
    fn the_404_shows_the_python_int() {
        for (raw, text) in [
            ("5", "5"),
            (" 5", "5"),
            ("5.0", "5"),
            ("1_0", "10"),
            ("-17", "-17"),
            ("007", "7"),
            ("-0", "0"),
            ("+3", "3"),
            ("99999999999999999999999", "99999999999999999999999"),
        ] {
            assert!(crate::error::py_int(raw).is_some(), "{raw}");
            assert_eq!(int_text(raw), text, "{raw}");
        }
    }

    #[test]
    fn a_conflict_id_matches_as_a_python_dict_key() {
        let r = |v: Value| Record::from_json(json!({"id": 1, "conflicts_with": v})).unwrap();
        assert_eq!(conflict_id(&r(json!(5))), Some(5));
        assert_eq!(conflict_id(&r(json!(5.0))), Some(5));
        assert_eq!(conflict_id(&r(json!(true))), Some(1));
        assert_eq!(conflict_id(&r(json!(5.5))), None);
        assert_eq!(conflict_id(&r(json!("5"))), None);
        assert_eq!(conflict_id(&r(Value::Null)), None);
    }

    #[test]
    fn bool_parsing_follows_pydantic() {
        for (s, v) in [
            ("true", true),
            ("TRUE", true),
            ("1", true),
            ("t", true),
            ("yes", true),
            ("on", true),
            ("f", false),
            ("Off", false),
            ("0", false),
            ("no", false),
        ] {
            assert_eq!(py_bool(s), Some(v), "{s}");
        }
        for s in ["", " true", "on ", "2", "maybe"] {
            assert_eq!(py_bool(s), None, "{s:?}");
        }
        let mut errors = Vec::new();
        let q = vec![("pinned".to_string(), "2".to_string())];
        assert_eq!(query_bool(&q, "pinned", &mut errors), None);
        assert_eq!(
            errors,
            [json!({"type": "bool_parsing", "loc": ["query", "pinned"],
                    "msg": "Input should be a valid boolean, unable to interpret input", "input": "2"})]
        );
    }

    #[test]
    fn source_longer_than_500_characters_is_refused() {
        let mut errors = Vec::new();
        let long = "é".repeat(501);
        let q = vec![("source".to_string(), long.clone())];
        assert_eq!(query_str(&q, "source", 500, &mut errors), None);
        assert_eq!(errors[0]["type"], "string_too_long");
        assert_eq!(errors[0]["ctx"], json!({"max_length": 500}));
        let q = vec![("source".to_string(), "é".repeat(500))];
        assert!(query_str(&q, "source", 500, &mut Vec::new()).is_some());
    }

    // Each value: pydantic 2 `List[int]` with min_length=1, max_length=1000 in the Python server.
    #[test]
    fn batch_ids_follow_pydantic() {
        let ids = |v: Value| batch_ids(json!({"ids": v}).as_object().unwrap());
        assert_eq!(
            ids(json!([1, "2", true, 3.0, " 7 "])).unwrap(),
            [1, 2, 1, 3, 7]
        );
        assert_eq!(ids(json!([3.5])).unwrap_err()[0]["type"], "int_from_float");
        assert_eq!(ids(json!(["x"])).unwrap_err()[0]["type"], "int_parsing");
        assert_eq!(ids(json!([null])).unwrap_err()[0]["type"], "int_type");
        assert_eq!(
            ids(json!([[1]])).unwrap_err()[0]["loc"],
            json!(["body", "ids", 0])
        );
        assert_eq!(ids(json!("abc")).unwrap_err()[0]["type"], "list_type");
        assert_eq!(ids(json!([])).unwrap_err()[0]["type"], "too_short");
        let e = ids(Value::Array((0..1001).map(Value::from).collect())).unwrap_err();
        assert_eq!(
            e[0]["msg"],
            "List should have at most 1000 items after validation, not 1001"
        );
        assert_eq!(batch_ids(&Map::new()).unwrap_err()[0]["type"], "missing");
    }

    #[test]
    fn folders_group_by_first_part_and_follow_the_key() {
        let sources = vec![
            (String::new(), 2),
            ("claude-code/a".to_string(), 3),
            ("claude-code/b/c".to_string(), 2),
            ("codex".to_string(), 1),
            ("wip/x".to_string(), 4),
        ];
        assert_eq!(
            folders(&sources, &AuthContext::unrestricted()),
            json!({"folders": [{"name": "(ungrouped)", "count": 2}, {"name": "claude-code", "count": 5},
                               {"name": "codex", "count": 1}, {"name": "wip", "count": 4}], "total": 12})
        );
        assert_eq!(
            folders(&sources, &scoped(&["claude-code/"])),
            json!({"folders": [{"name": "claude-code", "count": 5}], "total": 5})
        );
    }

    #[test]
    fn backups_are_counted_as_the_python_glob() {
        let dir = std::env::temp_dir().join(format!("reads-backups-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(backup_count(&dir), 0);
        for name in [
            "manual_20261116",
            "pre_delete_1",
            "nounderscore",
            ".hidden_x",
        ] {
            std::fs::create_dir_all(dir.join(name)).unwrap();
        }
        assert_eq!(backup_count(&dir), 2);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
