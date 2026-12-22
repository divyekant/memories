//! The bulk writes and relation writes of `MemoryEngine` v5.19.0:
//! `delete_by_source`, `delete_by_prefix`, `merge_memories`, `add_link`,
//! `remove_link`, `resolve_conflicts` and `deduplicate`.
//!
//! As in Python, the bulk deletes do not remove the links to the deleted
//! records, and they emit no event.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};

use memories_store::{Condition, Filter};
use memories_types::{Link, Record};
use serde_json::{Map, Value, json};

use super::{
    NewMemory, Patch, Result, WriteError, Writer, chars, is_pinned, now, source_of, text_of,
};
use crate::actor;
use crate::catalog::Entry;
use crate::policy::{
    TrustedAuthorship, is_project_source, validate_namespace_preserving_replacement,
    validate_project_write,
};
use crate::rank::PyDateTime;
use crate::rank::scores::py_round;
use crate::records::{py_str, truthy};
use crate::scope::source_matches_scope;

/// `VALID_LINK_TYPES`, sorted as Python prints it.
const LINK_TYPES: [&str; 5] = [
    "blocked_by",
    "caused_by",
    "reinforces",
    "related_to",
    "supersedes",
];
/// IDs in one store read.
const PAGE: usize = 1_000;
/// Neighbors of each record in `find_duplicates` (`search_k`).
const DUP_NEIGHBORS: usize = 5;

fn invalid(msg: impl Into<String>) -> WriteError {
    WriteError::Invalid(msg.into())
}

/// Adds the link to `from` with the checks of `add_link` that need no store.
pub(super) fn push_link(from: &mut Record, to_id: i64, link_type: &str) -> Result<String> {
    let links = from.links.get_or_insert_with(Vec::new);
    if links
        .iter()
        .any(|l| l.to_id == to_id && l.link_type == link_type)
    {
        return Err(invalid(format!(
            "Link {} --{link_type}--> {to_id} already exists",
            from.id
        )));
    }
    let created_at = now();
    links.push(Link {
        to_id,
        link_type: link_type.to_owned(),
        created_at: Some(created_at.clone()),
    });
    Ok(created_at)
}

fn check_link(from_id: i64, to_id: i64, link_type: &str) -> Result<()> {
    if !LINK_TYPES.contains(&link_type) {
        return Err(invalid(format!(
            "Invalid link type: {link_type}. Valid types: ['blocked_by', 'caused_by', 'reinforces', 'related_to', 'supersedes']"
        )));
    }
    if from_id == to_id {
        return Err(invalid("A memory cannot link to itself"));
    }
    Ok(())
}

fn set_field(r: &mut Record, key: &str, v: Value) {
    let mut p = r.to_payload();
    p.insert(key.to_owned(), v);
    *r = Record::from_payload(r.id, p);
}

fn pop_field(r: &mut Record, key: &str) {
    let mut p = r.to_payload();
    if p.remove(key).is_some() {
        *r = Record::from_payload(r.id, p);
    }
}

/// `_when` of `resolve_conflicts`: the first date of `document_at`,
/// `created_at` and `timestamp` that parses. A date with no zone is UTC.
fn when(r: &Record) -> Option<PyDateTime> {
    ["document_at", "created_at", "timestamp"]
        .iter()
        .filter_map(|k| r.field(k).filter(truthy))
        .find_map(|v| {
            let text = match &v {
                Value::String(s) => s.clone(),
                other => py_str(other),
            };
            PyDateTime::fromisoformat(&text.replace('Z', "+00:00")).map(PyDateTime::or_utc)
        })
}

/// Rows that one thread compares at a time: they fit in the cache of the CPU.
const SCAN_ROWS: usize = 64;

/// The dot product, in lanes that the compiler can put in SIMD registers.
fn dot(a: &[f32], b: &[f32]) -> f32 {
    const LANES: usize = 16;
    let (a, b) = (a.chunks_exact(LANES), b.chunks_exact(LANES));
    let rest: f32 = a
        .remainder()
        .iter()
        .zip(b.remainder())
        .map(|(x, y)| x * y)
        .sum();
    let mut sums = [0f32; LANES];
    for (x, y) in a.zip(b) {
        for i in 0..LANES {
            sums[i] += x[i] * y[i];
        }
    }
    rest + sums.iter().sum::<f32>()
}

/// For each member, its `k` most similar other members at `threshold` or more.
/// Uses half of the CPU cores, so that the server continues to answer.
fn near_rows(
    members: &[usize],
    vectors: &[Option<Vec<f32>>],
    threshold: f64,
    k: usize,
) -> Vec<(usize, Vec<(usize, f32)>)> {
    let row = |i: usize| vectors[i].as_deref().unwrap_or_default();
    // np.argsort(row)[::-1]: high first; a tie puts the higher index first.
    let order =
        |a: &(usize, f32), b: &(usize, f32)| b.1.total_cmp(&a.1).then_with(|| b.0.cmp(&a.0));
    let next = AtomicUsize::new(0);
    let work = || {
        let mut out = Vec::new();
        while let Some(block) = members
            .chunks(SCAN_ROWS)
            .nth(next.fetch_add(1, Ordering::Relaxed))
        {
            let mut best: Vec<Vec<(usize, f32)>> = vec![Vec::new(); block.len()];
            for &j in members {
                let vj = row(j);
                for (&i, best) in block.iter().zip(&mut best) {
                    let sim = dot(row(i), vj);
                    if i == j || f64::from(sim) < threshold {
                        continue;
                    }
                    let hit = (j, sim);
                    let at = best.partition_point(|x| order(x, &hit).is_lt());
                    if at < k {
                        best.truncate(k - 1);
                        best.insert(at, hit);
                    }
                }
            }
            out.extend(block.iter().copied().zip(best));
        }
        out
    };
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
    let threads = (cores / 2).clamp(1, members.len().div_ceil(SCAN_ROWS));
    std::thread::scope(|s| {
        let running: Vec<_> = (0..threads).map(|_| s.spawn(&work)).collect();
        running
            .into_iter()
            .flat_map(|t| t.join().expect("the scan does not panic"))
            .collect()
    })
}

/// The near-duplicate pairs of `find_duplicates`, from the dense vectors in
/// record order. Each record compares only with records of the same source;
/// its `k` most similar records give pairs at `threshold` or more.
/// Returns `(i, j, similarity)` in the order that Python finds them.
pub fn duplicate_pairs(
    sources: &[String],
    vectors: &[Option<Vec<f32>>],
    threshold: f64,
    k: usize,
) -> Vec<(usize, usize, f32)> {
    let mut groups: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, s) in sources.iter().enumerate() {
        if vectors[i].is_some() {
            groups.entry(s.as_str()).or_default().push(i);
        }
    }
    let mut neighbors: Vec<Vec<(usize, f32)>> = vec![Vec::new(); sources.len()];
    for members in groups.values() {
        for (i, row) in near_rows(members, vectors, threshold, k) {
            neighbors[i] = row;
        }
    }
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for (i, row) in neighbors.iter().enumerate() {
        for &(j, sim) in row {
            let key = (i.min(j), i.max(j));
            if f64::from(sim) >= threshold && seen.insert(key) {
                out.push((key.0, key.1, sim));
            }
        }
    }
    out
}

impl Writer {
    /// The records of `ids` from the store, in pages.
    pub(super) async fn records(&self, ids: &[u64]) -> Result<Vec<Record>> {
        let mut out = Vec::with_capacity(ids.len());
        for page in ids.chunks(PAGE) {
            out.extend(self.e().store.get_many(page).await?);
        }
        Ok(out)
    }

    /// The records whose source matches, in ID order. Pinned records stay.
    async fn delete_matching(
        &self,
        matches: impl Fn(&str) -> bool,
        skip_snapshot: bool,
        dry_run: bool,
        reason: &str,
    ) -> Result<Value> {
        let _g = self.lock.lock().await;
        if self.e().catalog().iter().any(|(_, e)| !e.source_is_str) {
            // Python: `pattern in None` raises, so nothing is deleted (HTTP 500).
            return Err(invalid("a record has a source that is not a string"));
        }
        let candidates: Vec<u64> = self
            .e()
            .catalog()
            .iter()
            .filter(|(_, e)| matches(&e.source))
            .map(|(id, _)| id)
            .collect();
        let matching: Vec<Record> = self
            .records(&candidates)
            .await?
            .into_iter()
            .filter(|r| !is_pinned(r))
            .collect();
        let ids: Vec<u64> = matching.iter().map(|r| r.id).collect();
        if dry_run {
            return Ok(json!({"count": ids.len(), "would_delete": ids}));
        }
        if ids.is_empty() {
            return Ok(json!({"deleted_count": 0}));
        }
        if !skip_snapshot {
            self.snapshot(reason).await?;
        }
        self.remove(&matching).await?;
        Ok(json!({"deleted_count": ids.len()}))
    }

    /// `delete_by_source`: each record with `pattern` in its source (a
    /// substring match).
    pub async fn delete_by_source(
        &self,
        pattern: &str,
        skip_snapshot: bool,
        dry_run: bool,
    ) -> Result<Value> {
        self.delete_matching(
            |s| s.contains(pattern),
            skip_snapshot,
            dry_run,
            "pre_delete_source",
        )
        .await
    }

    /// `delete_by_prefix`: each record whose source is `prefix` or is below
    /// it at a "/" boundary. v5 used a plain `startswith` (decision
    /// 2026-11-30-prefix-delete-boundary).
    pub async fn delete_by_prefix(
        &self,
        prefix: &str,
        skip_snapshot: bool,
        dry_run: bool,
    ) -> Result<Value> {
        self.delete_by_prefix_where(prefix, skip_snapshot, dry_run, |_| true)
            .await
    }

    /// `delete_by_prefix` of the records whose source also passes `keep`
    /// (the write check of a scoped key).
    pub async fn delete_by_prefix_where(
        &self,
        prefix: &str,
        skip_snapshot: bool,
        dry_run: bool,
        keep: impl Fn(&str) -> bool,
    ) -> Result<Value> {
        self.delete_matching(
            |s| under_prefix(s, prefix) && keep(s),
            skip_snapshot,
            dry_run,
            "pre_delete_prefix",
        )
        .await
    }

    // ---- links -----------------------------------------------------------------

    /// `add_link`: a typed link from `from_id` to `to_id`.
    pub async fn add_link(&self, from_id: i64, to_id: i64, link_type: &str) -> Result<Value> {
        let _g = self.lock.lock().await;
        self.add_link_locked(from_id, to_id, link_type).await
    }

    async fn add_link_locked(&self, from_id: i64, to_id: i64, link_type: &str) -> Result<Value> {
        check_link(from_id, to_id, link_type)?;
        let Some(mut from) = self.record(from_id).await? else {
            return Err(invalid(format!("Source memory {from_id} not found")));
        };
        if !self.e().catalog().contains(to_id) {
            return Err(invalid(format!("Target memory {to_id} not found")));
        }
        let created_at = push_link(&mut from, to_id, link_type)?;
        self.e().store.replace_payload(&from).await?;
        self.e().catalog_mut().put(&from);
        self.linked(from_id, to_id, link_type, &source_of(&from));
        Ok(json!({"from_id": from_id, "to_id": to_id, "type": link_type, "created_at": created_at}))
    }

    pub(super) fn linked(&self, from_id: i64, to_id: i64, link_type: &str, source: &str) {
        self.events.emit(
            "memory.linked",
            json!({"from_id": from_id, "to_id": to_id, "type": link_type, "source": source}),
        );
    }

    /// `remove_link`. A call that removes nothing writes nothing (Python
    /// v5.19.0 gave a record with no links an empty `links` list).
    pub async fn remove_link(&self, from_id: i64, to_id: i64, link_type: &str) -> Result<Value> {
        let _g = self.lock.lock().await;
        let Some(mut from) = self.record(from_id).await? else {
            return Ok(json!({"removed": false}));
        };
        let links = from.links.get_or_insert_with(Vec::new);
        let before = links.len();
        links.retain(|l| !(l.to_id == to_id && l.link_type == link_type));
        let removed = links.len() < before;
        if removed && links.is_empty() {
            from.links = None;
        }
        if removed {
            self.e().store.replace_payload(&from).await?;
            self.e().catalog_mut().put(&from);
        }
        Ok(json!({"removed": removed}))
    }

    // ---- merge -----------------------------------------------------------------

    /// `merge_memories`: add the merged text with a `supersedes` link to each
    /// record, then archive the records.
    pub async fn merge_memories(
        &self,
        ids: &[i64],
        merged_text: String,
        source: &str,
        trusted: Option<&TrustedAuthorship>,
    ) -> Result<Value> {
        if ids.len() < 2 {
            return Err(invalid("merge_memories requires at least 2 IDs"));
        }
        // Python v5.19.0 added the merged record, then failed on the repeated link.
        if let Some(i) = ids
            .iter()
            .enumerate()
            .find_map(|(n, i)| ids[..n].contains(i).then_some(i))
        {
            return Err(invalid(format!("Memory {i} is listed more than once")));
        }
        let _g = self.lock.lock().await;
        let sources: Vec<String> = {
            let c = self.e().catalog();
            let mut out = Vec::with_capacity(ids.len());
            for &mid in ids {
                match c.get(mid) {
                    Some(e) => out.push(e.source.clone()),
                    None => return Err(WriteError::NotFound(format!("Memory {mid} not found"))),
                }
            }
            out
        };
        let refs: Vec<&str> = sources.iter().map(String::as_str).collect();
        validate_namespace_preserving_replacement(&refs, source, "merge")?;
        for s in &sources {
            if is_project_source(s) {
                validate_project_write(&merged_text, s, trusted)?;
            }
        }
        validate_project_write(&merged_text, source, trusted)?;
        // Python adds the record, then adds each link. This server writes the
        // links with the new point.
        let mut holder = Record::default();
        for &mid in ids {
            push_link(&mut holder, mid, "supersedes")?;
        }
        let links = holder.links.unwrap_or_default();
        let mut extra = Map::new();
        extra.insert(
            "links".into(),
            serde_json::to_value(&links).unwrap_or_default(),
        );
        let item = NewMemory {
            text: merged_text.clone(),
            source: source.to_owned(),
            metadata: None,
        };
        let mut before = Vec::new();
        let unique: Vec<u64> = ids.iter().map(|&i| i as u64).collect();
        let reserved = self.e().state.reserve_ids(1)?;
        let new_id = reserved.start as i64;
        let op = json!({"op": "merge", "ids": unique, "new": new_id});
        let entry = self.begin(&op)?;
        let steps = async {
            self.put_new(vec![item], trusted, vec![extra], reserved)
                .await?;
            for l in &links {
                self.linked(new_id, l.to_id, "supersedes", source);
            }
            let records = self.records(&unique).await?;
            before.clone_from(&records);
            self.archive(records, None).await
        };
        let done = steps.await;
        self.close(entry, &op, done).await?;
        self.note_replaced(&before, &[new_id as u64], source, &merged_text, "merge");
        Ok(json!({"id": new_id, "archived": ids}))
    }

    // ---- conflicts -------------------------------------------------------------

    /// `resolve_conflicts` with the `newest_wins` policy. `max` 0 has no limit.
    pub async fn resolve_conflicts(&self, dry_run: bool, max: usize) -> Result<Value> {
        self.resolve_conflicts_older(dry_run, max, 0).await
    }

    /// [`Self::resolve_conflicts`] for the conflicts that were flagged
    /// `min_age_days` days ago or more (by `created_at` of the flagging
    /// record). A newer conflict, or one with no date, stays in
    /// `GET /memory/conflicts` for review (finding 21). `waiting_count` is
    /// the count of conflicts left for this reason.
    pub async fn resolve_conflicts_older(
        &self,
        dry_run: bool,
        max: usize,
        min_age_days: i64,
    ) -> Result<Value> {
        let _g = self.lock.lock().await;
        let cutoff = PyDateTime::now_utc().utc_us() - min_age_days * 86_400_000_000;
        let mut waiting = 0;
        let policy = "newest_wins";
        let now_iso = now();
        // The flagging records, in ID order. Python reads all records; only a
        // record with a `conflicts_with` value can start a resolution.
        let mut cache: BTreeMap<u64, Record> = BTreeMap::new();
        let filter = Filter {
            must_not: vec![Condition::is_empty("conflicts_with")],
            ..Default::default()
        };
        let mut offset = None;
        loop {
            let (page, next) = self
                .e()
                .store
                .scroll(Some(filter.clone()), offset, PAGE as u32)
                .await?;
            for mut r in page {
                self.e().overlay(&mut r);
                cache.insert(r.id, r);
            }
            match next {
                Some(o) => offset = Some(o),
                None => break,
            }
        }
        let order: Vec<u64> = cache.keys().copied().collect();
        let (mut resolved, mut review, mut orphaned) = (Vec::new(), Vec::new(), Vec::new());
        let mut dirty = BTreeSet::new();
        let mut settled = Vec::new();
        for mid in order {
            let (skip, cw) = {
                let m = &cache[&mid];
                let skip = Entry::of(m).archived || m.field("deferred").is_some_and(|v| truthy(&v));
                (skip, m.field("conflicts_with").filter(|v| !v.is_null()))
            };
            let (true, Some(cw)) = (!skip, cw) else {
                continue;
            };
            if min_age_days > 0 {
                let flagged = cache[&mid]
                    .field("created_at")
                    .and_then(|v| v.as_str().map(|t| t.replace('Z', "+00:00")))
                    .and_then(|t| PyDateTime::fromisoformat(&t))
                    .map(|t| t.or_utc().utc_us());
                if flagged.is_none_or(|t| t > cutoff) {
                    waiting += 1;
                    continue;
                }
            }
            if max > 0 && resolved.len() + orphaned.len() >= max {
                break;
            }
            // `12.0 in _id_map` is true in Python.
            let as_id = cw
                .as_i64()
                .or_else(|| cw.as_f64().filter(|f| f.fract() == 0.0).map(|f| f as i64));
            let other_id = as_id
                .filter(|&id| self.e().catalog().contains(id))
                .map(|id| id as u64);
            if let Some(o) = other_id
                && !cache.contains_key(&o)
                && let Some(r) = self.record(o as i64).await?
            {
                cache.insert(o, r);
            }
            let m = &cache[&mid];
            let other = other_id.and_then(|o| cache.get(&o));
            let orphan = match other {
                None => Some("missing"),
                Some(o) if Entry::of(o).archived => Some("already_archived"),
                Some(_) => None,
            };
            if let Some(reason) = orphan {
                orphaned.push(json!({"id": mid, "conflicts_with": cw, "reason": reason}));
                if !dry_run {
                    let m = cache.get_mut(&mid).expect("in cache");
                    let outcome = format!("orphaned_{reason}");
                    set_field(
                        m,
                        "conflict_resolution",
                        json!({"policy": policy, "outcome": outcome, "other": cw, "at": now_iso}),
                    );
                    pop_field(m, "conflicts_with");
                    dirty.insert(mid);
                }
                continue;
            }
            let other = other.expect("not an orphan");
            let mut pair = None;
            let review_reason = if m.field("source") != other.field("source") {
                Some("cross_source")
            } else if let (Some(tm), Some(to)) = (when(m), when(other)) {
                // A tie goes to the flagging record: it was stored later.
                let m_wins = !tm.lt(&to).unwrap_or(false);
                let (winner, loser) = if m_wins { (m, other) } else { (other, m) };
                if is_pinned(loser) {
                    Some("pinned_loser")
                } else {
                    pair = Some((winner.id, loser.id));
                    None
                }
            } else {
                Some("undated")
            };
            let Some((winner_id, loser_id)) = pair else {
                let reason = review_reason.expect("set when there is no pair");
                review.push(json!({"id": mid, "conflicts_with": cw, "reason": reason}));
                let m = cache.get_mut(&mid).expect("in cache");
                if !dry_run && m.field("conflict_review") != Some(json!(reason)) {
                    set_field(m, "conflict_review", json!(reason));
                    dirty.insert(mid);
                }
                continue;
            };
            if !dry_run {
                let mut loser = cache.remove(&loser_id).expect("in cache");
                settled.push((loser.clone(), winner_id));
                loser.archived = Some(true);
                loser.extra.remove("archived");
                loser.superseded_by = Some(winner_id as i64);
                loser.extra.remove("superseded_by");
                cache.insert(loser_id, loser);
                dirty.insert(loser_id);
                let winner = cache.get_mut(&winner_id).expect("in cache");
                let link = check_link(winner_id as i64, loser_id as i64, "supersedes")
                    .and_then(|_| push_link(winner, loser_id as i64, "supersedes"));
                if let Err(e) = link {
                    // Python archives the loser before `add_link` fails, and keeps the
                    // earlier changes: store them, so that the next call goes on.
                    self.store_all(&cache, &dirty).await?;
                    return Err(e);
                }
                let winner = cache.get_mut(&winner_id).expect("in cache");
                let source = source_of(winner);
                set_field(
                    winner,
                    "conflict_resolution",
                    json!({"policy": policy, "outcome": "won", "archived": loser_id, "at": now_iso}),
                );
                self.linked(winner_id as i64, loser_id as i64, "supersedes", &source);
                let m = cache.get_mut(&mid).expect("in cache");
                pop_field(m, "conflicts_with");
                pop_field(m, "conflict_review");
                dirty.extend([mid, winner_id, loser_id]);
            }
            resolved.push(json!({"kept": winner_id, "archived": loser_id, "flagger": mid}));
        }
        self.store_all(&cache, &dirty).await?;
        for (loser, winner) in &settled {
            let w = &cache[winner];
            let text = text_of(w).unwrap_or_default();
            let old = std::slice::from_ref(loser);
            self.note_replaced(old, &[*winner], &source_of(w), &text, "conflict");
        }
        let mut out = json!({
            "dry_run": dry_run, "policy": policy,
            "resolved": resolved, "needs_review": review, "orphaned": orphaned,
            "resolved_count": resolved.len(), "needs_review_count": review.len(),
            "orphaned_count": orphaned.len(),
        });
        // The route reply stays the v5 reply (no age limit).
        if min_age_days > 0 {
            out["waiting_count"] = json!(waiting);
        }
        Ok(out)
    }

    /// Writes the changed records of `resolve_conflicts`.
    async fn store_all(&self, cache: &BTreeMap<u64, Record>, dirty: &BTreeSet<u64>) -> Result<()> {
        for id in dirty {
            let r = &cache[id];
            self.e().store.replace_payload(r).await?;
            self.e().catalog_mut().put(r);
        }
        Ok(())
    }

    // ---- deduplicate -----------------------------------------------------------

    /// `find_duplicates` from the stored dense vectors.
    pub(super) async fn find_duplicates(&self, threshold: f64) -> Result<Vec<Value>> {
        Ok(self.scan_duplicates(threshold, false).await?.0)
    }

    /// The pairs of `find_duplicates`, and the text and `updated_at` of each
    /// scanned record. `active` leaves out the archived records.
    async fn scan_duplicates(&self, threshold: f64, active: bool) -> Result<(Vec<Value>, Scanned)> {
        if self.e().count() < 2 {
            return Ok(Default::default());
        }
        let mut records = Vec::new();
        let mut offset = None;
        loop {
            let (page, next) = self.e().store.scroll(None, offset, PAGE as u32).await?;
            records.extend(page);
            match next {
                Some(o) => offset = Some(o),
                None => break,
            }
        }
        if active {
            records.retain(|r| !Entry::of(r).archived);
        }
        let scanned: Scanned = records.iter().map(|r| (r.id, version(r))).collect();
        let ids: Vec<u64> = records.iter().map(|r| r.id).collect();
        let mut dense = HashMap::with_capacity(ids.len());
        for page in ids.chunks(PAGE) {
            for (id, v) in self.e().store.vectors(page).await? {
                dense.insert(id, v.dense);
            }
        }
        let sources: Vec<String> = records.iter().map(source_of).collect();
        let vectors: Vec<Option<Vec<f32>>> =
            ids.iter().map(|id| dense.remove(id).flatten()).collect();
        let k = DUP_NEIGHBORS.min(records.len());
        // shortcut: compares each pair of one source (Python compares all
        // pairs): 25,000 active records of one source take about 10 seconds. Use a
        // filtered Qdrant search for each record if that becomes a problem.
        let pairs = {
            let sources = sources.clone();
            tokio::task::spawn_blocking(move || duplicate_pairs(&sources, &vectors, threshold, k))
                .await
                .map_err(std::io::Error::other)?
        };
        let text = |i: usize| chars(&text_of(&records[i]).unwrap_or_default(), 120);
        let mut out: Vec<(f64, Value)> = pairs
            .into_iter()
            .map(|(i, j, sim)| {
                let s = py_round(f64::from(sim), 4);
                let v = json!({"id_a": ids[i], "id_b": ids[j], "source": sources[i],
                               "similarity": s, "text_a": text(i), "text_b": text(j)});
                (s, v)
            })
            .collect();
        // Python sorts the rounded values, high first, with a stable sort.
        out.sort_by(|a, b| b.0.total_cmp(&a.0));
        Ok((out.into_iter().map(|(_, v)| v).collect(), scanned))
    }

    /// `deduplicate`: remove the later record of each same-source pair.
    /// Archived records are not in the scan (finding 16): the old record of a
    /// supersede must not remove its active replacement. With `archive`, the
    /// later record goes to the archive (Rust only).
    pub async fn deduplicate(&self, threshold: f64, dry_run: bool, archive: bool) -> Result<Value> {
        let (pairs, scanned) = self.scan_duplicates(threshold, true).await?;
        if pairs.is_empty() {
            return Ok(json!({"duplicate_pairs": 0, "removed": 0, "dry_run": dry_run}));
        }
        let pair_ids = |p: &Value| {
            (
                p["id_a"].as_i64().unwrap_or(-1),
                p["id_b"].as_i64().unwrap_or(-1),
            )
        };
        if dry_run {
            let remove: HashSet<i64> = pairs
                .iter()
                .map(|p| {
                    let (x, y) = pair_ids(p);
                    x.max(y)
                })
                .collect();
            let shown: Vec<&Value> = pairs.iter().take(20).collect();
            return Ok(
                json!({"duplicate_pairs": pairs.len(), "would_remove": remove.len(),
                             "dry_run": true, "pairs": shown}),
            );
        }
        let _g = self.lock.lock().await;
        // The scan ran with no lock: check each pair again against the store.
        // A record that changed or was archived after the scan stays.
        let ids: BTreeSet<u64> = pairs
            .iter()
            .map(pair_ids)
            .flat_map(|(a, b)| [a as u64, b as u64])
            .collect();
        let ids: Vec<u64> = ids.into_iter().collect();
        let now: HashMap<u64, Record> = self
            .records(&ids)
            .await?
            .into_iter()
            .map(|r| (r.id, r))
            .collect();
        let same = |id: i64| {
            now.get(&(id as u64))
                .filter(|r| !Entry::of(r).archived && scanned.get(&r.id) == Some(&version(r)))
        };
        let pairs: Vec<(i64, i64)> = pairs
            .iter()
            .map(pair_ids)
            .filter(|&(a, b)| match (same(a), same(b)) {
                (Some(x), Some(y)) => source_of(x) == source_of(y),
                _ => false,
            })
            .collect();
        let remove: BTreeSet<u64> = pairs.iter().map(|&(a, b)| a.max(b) as u64).collect();
        if remove.is_empty() {
            return Ok(json!({"duplicate_pairs": 0, "removed": 0,
                             "remaining": self.e().count(), "dry_run": false}));
        }
        let ids: Vec<u64> = remove.into_iter().collect();
        if archive {
            let archived = Patch {
                archived: Some(true),
                ..Patch::default()
            };
            let mut done = 0;
            for &id in &ids {
                let write = self.update_locked(id as i64, archived.clone(), None, false);
                match actor::because("duplicate", write).await {
                    Ok(_) => done += 1,
                    // The source accepts no write without an author.
                    Err(WriteError::Policy(_)) => {}
                    Err(e) => return Err(e),
                }
            }
            return Ok(json!({"duplicate_pairs": pairs.len(), "removed": 0,
                             "archived": done, "remaining": self.e().count(),
                             "dry_run": false}));
        }
        // Python writes `_backup("pre_dedup")` first; a snapshot is the recovery point here.
        self.snapshot("pre_dedup").await?;
        let records = self.records(&ids).await?;
        actor::because("duplicate", self.remove(&records)).await?;
        Ok(json!({"duplicate_pairs": pairs.len(), "removed": ids.len(),
                  "remaining": self.e().count(), "dry_run": false}))
    }
}

/// The text and `updated_at` of each record of a duplicate scan.
type Scanned = HashMap<u64, (Option<String>, Option<String>)>;

fn version(r: &Record) -> (Option<String>, Option<String>) {
    (text_of(r), r.updated_at.clone())
}

/// A trailing "/" of `prefix` does not change the match.
fn under_prefix(source: &str, prefix: &str) -> bool {
    source_matches_scope(source, prefix.trim_end_matches('/'), true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duplicate_pairs_stay_inside_a_source_and_keep_python_order() {
        let v = |x: f32, y: f32| {
            let n = (x * x + y * y).sqrt();
            Some(vec![x / n, y / n])
        };
        let sources: Vec<String> = ["a", "a", "b", "a", "a"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let vectors = vec![
            v(1.0, 0.0),
            v(1.0, 0.01),
            v(1.0, 0.0),
            v(0.0, 1.0),
            v(1.0, 0.05),
        ];
        let pairs = duplicate_pairs(&sources, &vectors, 0.9, 5);
        let ids: Vec<(usize, usize)> = pairs.iter().map(|p| (p.0, p.1)).collect();
        // Record 0 finds 1, then 4; record 1 finds 4. Source "b" is alone.
        assert_eq!(ids, vec![(0, 1), (0, 4), (1, 4)]);
        assert!(pairs.iter().all(|p| p.2 >= 0.9));
        // Only the k most similar of each record count.
        let near = duplicate_pairs(&sources, &vectors, 0.9, 1);
        assert_eq!(
            near.iter().map(|p| (p.0, p.1)).collect::<Vec<_>>(),
            vec![(0, 1), (1, 4)]
        );
    }

    #[test]
    fn near_rows_finds_what_a_plain_comparison_finds() {
        // 150 records in 30 groups of near copies, in 20 dimensions.
        let mut seed = 7u32;
        let mut next = || {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 16) as f32 / 65_536.0 - 0.5
        };
        let base: Vec<Vec<f32>> = (0..30).map(|_| (0..20).map(|_| next()).collect()).collect();
        let vectors: Vec<Option<Vec<f32>>> = (0..150)
            .map(|i| {
                let v: Vec<f32> = base[i % 30].iter().map(|x| x + next() * 0.3).collect();
                let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
                Some(v.iter().map(|x| x / n).collect())
            })
            .collect();
        let members: Vec<usize> = (0..150).filter(|i| i % 7 != 0).collect();
        let (threshold, k) = (0.9, 3);
        let mut found = near_rows(&members, &vectors, threshold, k);
        found.sort_by_key(|r| r.0);
        assert_eq!(found.iter().map(|r| r.0).collect::<Vec<_>>(), members);
        assert!(found.iter().any(|r| r.1.len() == k));
        for (i, row) in found {
            let v = |i: usize| vectors[i].as_deref().unwrap();
            let mut all: Vec<(usize, f32)> = members
                .iter()
                .filter(|&&j| j != i)
                .map(|&j| (j, dot(v(i), v(j))))
                .filter(|h| f64::from(h.1) >= threshold)
                .collect();
            all.sort_by(|a, b| b.1.total_cmp(&a.1).then(b.0.cmp(&a.0)));
            all.truncate(k);
            assert_eq!(row, all, "record {i}");
        }
    }

    #[test]
    fn prefix_delete_stops_at_a_slash() {
        for p in ["team/alpha", "team/alpha/"] {
            assert!(under_prefix("team/alpha", p), "{p}");
            assert!(under_prefix("team/alpha/sub", p), "{p}");
            assert!(!under_prefix("team/alphabet", p), "{p}");
            assert!(!under_prefix("x/team/alpha", p), "{p}");
        }
    }

    #[test]
    fn when_reads_python_dates() {
        let r = |v: Value| Record::from_json(v).unwrap();
        let a = when(&r(json!({"id": 1, "document_at": "2025-01-01T00:00:00Z"}))).unwrap();
        let b = when(&r(
            json!({"id": 1, "document_at": "", "created_at": "2025-01-01T00:00:00"}),
        ))
        .unwrap();
        assert_eq!(a.lt(&b), Some(false));
        assert!(
            when(&r(
                json!({"id": 1, "document_at": "bad", "timestamp": "2024-01-01"})
            ))
            .is_some()
        );
        assert!(when(&r(json!({"id": 1, "document_at": "bad"}))).is_none());
    }

    #[test]
    fn link_checks_use_python_messages() {
        let mut from = Record::from_json(json!({"id": 3})).unwrap();
        assert_eq!(
            push_link(&mut from, 4, "related_to").map(|_| ()).ok(),
            Some(())
        );
        match push_link(&mut from, 4, "related_to") {
            Err(WriteError::Invalid(m)) => assert_eq!(m, "Link 3 --related_to--> 4 already exists"),
            other => panic!("{other:?}"),
        }
        assert!(matches!(
            check_link(1, 1, "related_to"),
            Err(WriteError::Invalid(_))
        ));
        assert!(check_link(1, 2, "supersedes").is_ok());
    }
}
