//! The history of the changes (`changes.db`): each write leaves a row with the
//! text before and after it, and `undo` takes one write back.
//!
//! A row is written after its write. If the row fails, the write stays and the
//! server logs a warning.

use std::path::Path;

use memories_embed::TextKind;
use memories_store::NewPoint;
use memories_store::changes::{Change, ChangeLog, StoredChange};
use memories_types::Record;
use serde_json::{Map, Value, json};

use super::bulk::push_link;
use super::{
    NewMemory, Patch, Result, WriteError, Writer, avgdl, doc_len, now, source_of, text_of,
};
use crate::actor;
use crate::keyword::doc_vector;
use crate::policy::{TrustedAuthorship, validate_project_write};
use crate::rank::PyDateTime;

/// A write of more memories than this leaves one row with their number and no texts.
pub const DETAIL_MAX: usize = 1_000;
/// `utc_us` counts from year 1: the milliseconds from there to 1970.
const EPOCH_MS: i64 = 62_135_596_800_000;
/// Records in one page of the first fill.
const PAGE: u32 = 1_000;

fn state_error(e: impl std::fmt::Display) -> WriteError {
    WriteError::Io(std::io::Error::other(format!("changes.db: {e}")))
}

fn joined(records: &[Record]) -> String {
    records
        .iter()
        .filter_map(text_of)
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn field(r: &Record, name: &str) -> Option<String> {
    r.field(name).and_then(|v| v.as_str().map(str::to_owned))
}

/// The source of all `changes`, or the part that they share up to a `/`.
fn common_source(changes: &[Change]) -> String {
    let Some(first) = changes.first() else {
        return String::new();
    };
    let mut parts: Vec<&str> = first.source.split('/').collect();
    for c in changes {
        let same = parts
            .iter()
            .zip(c.source.split('/'))
            .take_while(|(a, b)| **a == *b)
            .count();
        parts.truncate(same);
    }
    parts.join("/")
}

/// The row of a record that the server stored before it kept a history.
fn earlier(r: &Record, cutoff: i64) -> Option<Change> {
    let created = field(r, "created_at")?;
    let ts = PyDateTime::fromisoformat(&created.replace('Z', "+00:00"))?
        .or_utc()
        .utc_us()
        / 1_000
        - EPOCH_MS;
    if ts < cutoff {
        return None;
    }
    let mut c = Change {
        kind: "added",
        ids: vec![r.id as i64],
        source: source_of(r),
        new_text: text_of(r),
        client: field(r, "origin_client").unwrap_or_default(),
        count: 1,
        ts,
        ..Change::default()
    };
    if let (Some(old), Some(text)) = (
        r.field("supersedes").and_then(|v| v.as_i64()),
        field(r, "previous_text"),
    ) {
        c.kind = "replaced";
        c.old_ids = vec![old];
        c.old_text = Some(text);
    }
    Some(c)
}

impl Writer {
    /// Opens `changes.db` in `dir`. The rows stay for `days` days.
    pub fn keep_history(&mut self, dir: &Path, days: u64) -> Result<()> {
        self.history = Some(ChangeLog::open(&dir.join("changes.db"), days).map_err(state_error)?);
        Ok(())
    }

    /// The first start with a history: writes the rows of the records that
    /// the server stored in the last days. Reads all records one time.
    pub async fn fill_history(&self) -> Result<usize> {
        let Some(h) = &self.history else {
            return Ok(0);
        };
        if h.is_filled().map_err(state_error)? {
            return Ok(0);
        }
        let cutoff = h.cutoff();
        let (mut rows, mut offset) = (Vec::new(), None);
        // The records that arrive during the scan have their own rows.
        let end = self.e().state.next_id()?;
        loop {
            let (page, next) = self.e().store.scroll(None, offset, PAGE).await?;
            rows.extend(
                page.iter()
                    .filter(|r| r.id < end)
                    .filter_map(|r| earlier(r, cutoff)),
            );
            match next {
                Some(o) => offset = Some(o),
                None => break,
            }
        }
        h.fill(&rows).map_err(state_error)?;
        Ok(rows.len())
    }

    /// Writes the rows of one operation, with the client and the reason of the
    /// current actor.
    pub(super) fn note(&self, mut changes: Vec<Change>) {
        let Some(h) = &self.history else { return };
        let actor = actor::current();
        if actor.quiet || changes.is_empty() {
            return;
        }
        if changes.len() > DETAIL_MAX {
            changes = vec![Change {
                kind: changes[0].kind,
                source: common_source(&changes),
                reason: changes[0].reason.clone(),
                count: changes.len() as i64,
                ..Change::default()
            }];
        }
        for c in &mut changes {
            c.count = c.count.max(1);
            if c.client.is_empty() {
                c.client = actor.client.clone();
            }
            if c.reason.is_empty() {
                c.reason = actor.reason.clone();
            }
        }
        if let Err(e) = h.record(&changes) {
            tracing::warn!(error = %e, "changes.db: a row of the history is lost");
        }
    }

    /// The caller ran many writes with [`actor::quiet`]: one row for all of them.
    pub fn note_moved(&self, from: &str, to: &str, count: usize) {
        if count > 0 {
            self.note(vec![Change {
                kind: "moved",
                source: to.to_owned(),
                old_value: Some(from.to_owned()),
                new_value: Some(to.to_owned()),
                count: count as i64,
                ..Change::default()
            }]);
        }
    }

    pub(super) fn note_added(&self, items: &[(String, String)], ids: &[u64]) {
        let rows = items.iter().zip(ids).map(|((text, source), &id)| Change {
            kind: "added",
            ids: vec![id as i64],
            source: source.clone(),
            new_text: Some(text.clone()),
            ..Change::default()
        });
        self.note(rows.collect());
    }

    pub(super) fn note_replaced(
        &self,
        old: &[Record],
        new_ids: &[u64],
        source: &str,
        new_text: &str,
        reason: &str,
    ) {
        self.note(vec![Change {
            kind: "replaced",
            ids: new_ids.iter().map(|&i| i as i64).collect(),
            old_ids: old.iter().map(|r| r.id as i64).collect(),
            source: source.to_owned(),
            old_text: Some(joined(old)),
            new_text: Some(new_text.to_owned()),
            reason: reason.to_owned(),
            ..Change::default()
        }]);
    }

    /// The rows of one `update_memory`: one for each thing that changed.
    pub(super) fn note_updated(&self, before: &Record, after: &Record) {
        if self.history.is_none() {
            return;
        }
        let row = |kind| Change {
            kind,
            ids: vec![after.id as i64],
            source: source_of(after),
            new_text: text_of(after),
            ..Change::default()
        };
        let flag = |r: &Record, k: &str| r.field(k).is_some_and(|v| crate::records::truthy(&v));
        let mut rows = Vec::new();
        if text_of(before) != text_of(after) {
            rows.push(Change {
                old_text: text_of(before),
                ..row("edited")
            });
        }
        if source_of(before) != source_of(after) {
            rows.push(Change {
                old_value: Some(source_of(before)),
                new_value: Some(source_of(after)),
                ..row("moved")
            });
        }
        if field(before, "category") != field(after, "category") {
            rows.push(Change {
                old_value: field(before, "category"),
                new_value: field(after, "category"),
                ..row("category")
            });
        }
        for (name, on, off) in [
            ("archived", "archived", "restored"),
            ("pinned", "pinned", "unpinned"),
        ] {
            match (flag(before, name), flag(after, name)) {
                (false, true) => rows.push(row(on)),
                (true, false) => rows.push(row(off)),
                _ => {}
            }
        }
        self.note(rows);
    }

    pub(super) fn note_archived(&self, r: &Record, reason: &str) {
        self.note(vec![Change {
            kind: "archived",
            ids: vec![r.id as i64],
            source: source_of(r),
            new_text: text_of(r),
            reason: reason.to_owned(),
            ..Change::default()
        }]);
    }

    pub(super) fn note_deleted(&self, records: &[Record]) {
        let Some(h) = &self.history else { return };
        let for_good = actor::current().for_good;
        if for_good {
            let ids: Vec<i64> = records.iter().map(|r| r.id as i64).collect();
            if let Err(e) = h.forget(&ids) {
                tracing::error!(error = %e, "changes.db: the texts of a deleted memory stay");
            }
        }
        let rows = records.iter().map(|r| {
            let mut c = Change {
                kind: "deleted",
                ids: vec![r.id as i64],
                source: source_of(r),
                ..Change::default()
            };
            if !for_good {
                c.old_text = text_of(r);
                c.record = Some(Value::Object(r.to_payload()).to_string());
            }
            c
        });
        self.note(rows.collect());
    }

    // ---- undo ------------------------------------------------------------------

    /// Takes one write back. `keep_both`: after a replace, the new memory
    /// stays active too. An error of the kind `Invalid` says why the write
    /// cannot be taken back.
    pub async fn undo(
        &self,
        change: &StoredChange,
        keep_both: bool,
        trusted: Option<&TrustedAuthorship>,
    ) -> Result<Value> {
        let _g = self.lock.lock().await;
        let Some(h) = &self.history else {
            return Err(WriteError::Invalid("the history is off".into()));
        };
        // Read the row again under the lock: two people can undo at one time.
        let now = h.get(change.id).map_err(state_error)?;
        if !now.is_some_and(|c| c.can_undo()) {
            return Err(WriteError::Invalid("This change cannot be undone".into()));
        }
        let ids = actor::quiet(self.undo_steps(change, keep_both, trusted)).await?;
        h.mark_undone(change.id, true).map_err(state_error)?;
        let text = match self.record(ids[0]).await? {
            Some(r) => (source_of(&r), text_of(&r)),
            None => (change.source.clone(), None),
        };
        self.note(vec![Change {
            kind: "restored",
            ids: ids.clone(),
            source: text.0,
            new_text: text.1,
            reason: "undo".into(),
            ..Change::default()
        }]);
        Ok(json!({"id": change.id, "undone": true, "memory_ids": ids}))
    }

    /// Does an undone write again: the Undo of "Put it back". A deleted memory
    /// that came back is not deleted again.
    pub async fn redo(
        &self,
        change: &StoredChange,
        trusted: Option<&TrustedAuthorship>,
    ) -> Result<Value> {
        let _g = self.lock.lock().await;
        let Some(h) = &self.history else {
            return Err(WriteError::Invalid("the history is off".into()));
        };
        let now = h.get(change.id).map_err(state_error)?;
        if !now.is_some_and(|c| c.can_redo()) {
            return Err(WriteError::Invalid(
                "This change cannot be done again".into(),
            ));
        }
        actor::quiet(self.redo_steps(change, trusted)).await?;
        h.mark_undone(change.id, false).map_err(state_error)?;
        self.note(vec![Change {
            kind: "redone",
            ids: change.ids.clone(),
            old_ids: change.old_ids.clone(),
            source: change.source.clone(),
            new_text: change.new_text.clone(),
            ..Change::default()
        }]);
        Ok(json!({"id": change.id, "undone": false, "memory_ids": change.ids}))
    }

    async fn redo_steps(
        &self,
        change: &StoredChange,
        trusted: Option<&TrustedAuthorship>,
    ) -> Result<()> {
        let id = change.ids.first().copied().unwrap_or(-1);
        let again = || WriteError::Invalid("The memory changed again after this change".into());
        let same = |now: Option<String>, then: &Option<String>| now.is_none() || now == *then;
        let patch = match change.kind.as_str() {
            "replaced" => return self.redo_replace(change).await,
            "edited" => {
                let now = self.record(id).await?.as_ref().and_then(text_of);
                if !same(now, &change.old_text) {
                    return Err(again());
                }
                Patch {
                    text: change.new_text.clone(),
                    ..Patch::default()
                }
            }
            "moved" => {
                let now = self.record(id).await?.as_ref().map(source_of);
                if !same(now, &change.old_value) {
                    return Err(again());
                }
                Patch {
                    source: change.new_value.clone(),
                    ..Patch::default()
                }
            }
            _ => Patch {
                archived: Some(true),
                ..Patch::default()
            },
        };
        self.update_locked(id, patch, trusted, false).await?;
        Ok(())
    }

    /// Makes the new memories active again, then archives the old ones.
    async fn redo_replace(&self, change: &StoredChange) -> Result<()> {
        let ids = |v: &[i64]| v.iter().map(|&i| i as u64).collect::<Vec<_>>();
        let new = self.records(&ids(&change.ids)).await?;
        if new.is_empty() {
            return Err(WriteError::Invalid(
                "The newer memory is not stored anymore".into(),
            ));
        }
        for mut r in new {
            // "Keep both" removed these links.
            for &old in &change.old_ids {
                let linked = r
                    .links
                    .iter()
                    .flatten()
                    .any(|l| l.link_type == "supersedes" && l.to_id == old);
                if !linked && self.e().catalog().contains(old) {
                    push_link(&mut r, old, "supersedes")?;
                }
            }
            self.set_active(&r, true).await?;
        }
        for r in self.records(&ids(&change.old_ids)).await? {
            self.set_active(&r, false).await?;
        }
        self.touch()?;
        Ok(())
    }

    async fn undo_steps(
        &self,
        change: &StoredChange,
        keep_both: bool,
        trusted: Option<&TrustedAuthorship>,
    ) -> Result<Vec<i64>> {
        let invalid = |m: &str| WriteError::Invalid(m.to_owned());
        let id = change.ids.first().copied().unwrap_or(-1);
        let patch = match change.kind.as_str() {
            "replaced" => return self.undo_replace(change, keep_both).await,
            "deleted" => return self.undo_delete(change, trusted).await,
            "edited" => {
                let now = self.record(id).await?.as_ref().and_then(text_of);
                if now.is_some() && now != change.new_text {
                    return Err(invalid("The text changed again after this change"));
                }
                Patch {
                    text: change.old_text.clone(),
                    ..Patch::default()
                }
            }
            "moved" => {
                let now = self.record(id).await?.as_ref().map(source_of);
                if now.is_some() && now != change.new_value {
                    return Err(invalid("The memory moved again after this change"));
                }
                Patch {
                    source: change.old_value.clone(),
                    ..Patch::default()
                }
            }
            _ => Patch {
                archived: Some(false),
                ..Patch::default()
            },
        };
        self.update_locked(id, patch, trusted, false).await?;
        Ok(vec![id])
    }

    /// Makes the old memories active again, then archives the new ones.
    async fn undo_replace(&self, change: &StoredChange, keep_both: bool) -> Result<Vec<i64>> {
        let ids = |v: &[i64]| v.iter().map(|&i| i as u64).collect::<Vec<_>>();
        let old = self.records(&ids(&change.old_ids)).await?;
        if old.is_empty() {
            return Err(WriteError::Invalid(
                "The earlier memory is not stored anymore".into(),
            ));
        }
        for r in &old {
            self.set_active(r, true).await?;
        }
        for mut r in self.records(&ids(&change.ids)).await? {
            if !keep_both {
                self.set_active(&r, false).await?;
            } else if let Some(links) = r.links.as_mut() {
                links.retain(|l| {
                    !(l.link_type == "supersedes" && change.old_ids.contains(&l.to_id))
                });
                if links.is_empty() {
                    r.links = None;
                }
                self.e().overlay(&mut r);
                self.e().store.replace_payload(&r).await?;
                self.e().catalog_mut().put(&r);
            }
        }
        self.touch()?;
        Ok(old.iter().map(|r| r.id as i64).collect())
    }

    async fn set_active(&self, r: &Record, active: bool) -> Result<()> {
        let mut r = r.clone();
        self.e().overlay(&mut r);
        let mut p = r.to_payload();
        p.insert("archived".into(), json!(!active));
        if active {
            p.remove("superseded_by");
        }
        if p.contains_key("is_latest") {
            p.insert("is_latest".into(), json!(active));
        }
        p.insert("updated_at".into(), json!(now()));
        let r = Record::from_payload(r.id, p);
        self.e().store.replace_payload(&r).await?;
        self.e().catalog_mut().put(&r);
        self.events.emit(
            "memory.updated",
            json!({"id": r.id, "updated_fields": ["archived"], "source": source_of(&r)}),
        );
        Ok(())
    }

    /// Stores the deleted record again, with its ID and its dates.
    async fn undo_delete(
        &self,
        change: &StoredChange,
        trusted: Option<&TrustedAuthorship>,
    ) -> Result<Vec<i64>> {
        let bad = || WriteError::Invalid("The deleted memory cannot be read".into());
        let id = change.ids.first().copied().ok_or_else(bad)?;
        let payload: Map<String, Value> = change
            .record
            .as_deref()
            .and_then(|t| serde_json::from_str(t).ok())
            .ok_or_else(bad)?;
        if self.e().catalog().contains(id) {
            return Err(WriteError::Invalid("The memory is stored already".into()));
        }
        let mut r = Record::from_payload(id as u64, payload);
        let text = text_of(&r).unwrap_or_default();
        validate_project_write(&text, &source_of(&r), trusted)?;
        if let Some(links) = r.links.as_mut() {
            links.retain(|l| self.e().catalog().contains(l.to_id));
            if links.is_empty() {
                r.links = None;
            }
        }
        let len = doc_len(&text);
        let (sum, count) = self.e().state.doc_lengths()?;
        let dense = self
            .e()
            .embedder
            .embed(vec![text.clone()], TextKind::Document)
            .await?
            .pop()
            .unwrap_or_default();
        let point = NewPoint {
            record: r.clone(),
            dense,
            keyword: doc_vector(&text, avgdl(sum as i64 + len, count as i64 + 1)),
        };
        self.e().store.upsert(vec![point], self.e().dim).await?;
        self.e().catalog_mut().put(&r);
        self.e().state.add_doc_lengths(len, 1)?;
        self.touch()?;
        self.events.emit(
            "memory.added",
            json!({"id": id, "source": source_of(&r), "text": super::chars(&text, 200)}),
        );
        Ok(vec![id])
    }
}

/// The text and the source of each item, for [`Writer::note_added`].
pub(super) fn texts(items: &[NewMemory]) -> Vec<(String, String)> {
    items
        .iter()
        .map(|m| (m.text.clone(), m.source.clone()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_large_write_has_the_shared_part_of_its_sources() {
        let row = |s: &str| Change {
            source: s.into(),
            ..Change::default()
        };
        assert_eq!(common_source(&[row("a/b/c"), row("a/b/d")]), "a/b");
        assert_eq!(common_source(&[row("a/b"), row("a/bc")]), "a");
        assert_eq!(common_source(&[row("a/b"), row("c/b")]), "");
        assert_eq!(common_source(&[row("a/b")]), "a/b");
        assert_eq!(common_source(&[]), "");
    }

    #[test]
    fn an_earlier_record_gives_its_row() {
        let r = |v: Value| Record::from_json(v).unwrap();
        let new = r(json!({"id": 4, "text": "t", "source": "codex/a",
                           "created_at": "2026-12-01T10:00:00+00:00"}));
        let c = earlier(&new, 0).unwrap();
        assert_eq!((c.kind, c.ids[0], c.ts), ("added", 4, 1_796_119_200_000));
        assert!(earlier(&new, c.ts + 1).is_none());
        let c = earlier(
            &r(json!({"id": 5, "text": "n", "source": "a", "supersedes": 4,
                      "previous_text": "t", "created_at": "2026-12-01T10:00:00Z"})),
            0,
        )
        .unwrap();
        assert_eq!((c.kind, c.old_ids[0]), ("replaced", 4));
        assert_eq!(c.old_text.as_deref(), Some("t"));
        assert!(earlier(&r(json!({"id": 6, "text": "x"})), 0).is_none());
    }
}
