//! The journal of the writes of two steps: `supersede`, `merge_memories` and
//! `delete_memory`. Each write puts an entry in `state.db` before its first
//! step and removes the entry after its last step. If a step fails, the write
//! completes the entry at once (`close`). At start, `repair` completes each
//! entry that a stop left, then removes it:
//!
//! - `supersede`: if the new record is stored, archive the old record with
//!   `superseded_by`. If not, there is nothing to do.
//! - `merge`: if the new record is stored, archive the merged records.
//! - `delete`: remove the links to the record, then the record.
//!
//! Each repair step is safe to do again, so a stop during `repair` is safe.

use serde_json::Value;

use super::{Result, Writer, is_pinned};

impl Writer {
    pub(super) fn begin(&self, op: &Value) -> Result<i64> {
        Ok(self.e().state.begin_op(&op.to_string())?)
    }

    /// Removes the entry after the steps of its write. After a failed step, it
    /// first completes the entry. If the write is then in effect, the result
    /// is `Ok` (finding 27): a client that sees the first error would write
    /// again. If the completion also fails, the entry stays for the repair at
    /// the next start.
    pub(super) async fn close(&self, entry: i64, op: &Value, done: Result<()>) -> Result<()> {
        let mut done = done;
        if done.is_err() {
            match self.complete(op).await {
                Err(e) => {
                    tracing::warn!(error = %e, op = %op, "a failed write stays in the journal");
                    return done;
                }
                Ok(true) => {
                    if let Err(e) = &done {
                        tracing::warn!(error = %e, op = %op, "the journal completed a failed write");
                    }
                    done = Ok(());
                }
                Ok(false) => {}
            }
        }
        self.e().state.end_op(entry)?;
        done
    }

    /// Completes the journal entries that a stop left. Returns their count.
    pub async fn repair(&self) -> Result<usize> {
        let ops = self.e().state.pending_ops()?;
        for (id, op) in &ops {
            let v: Value = serde_json::from_str(op).unwrap_or(Value::Null);
            self.complete(&v).await?;
            self.e().state.end_op(*id)?;
            tracing::info!(op = %op, "completed a write that a stop interrupted");
        }
        Ok(ops.len())
    }

    /// The steps of one entry that are not done yet. Returns true if the
    /// write is in effect after the steps.
    async fn complete(&self, v: &Value) -> Result<bool> {
        let stored = |id: Option<i64>| id.is_some_and(|i| self.e().catalog().contains(i));
        let new = v["new"].as_i64();
        match v["op"].as_str() {
            Some("supersede") if stored(new) && stored(v["old"].as_i64()) => {
                let old = self.records(&[v["old"].as_u64().unwrap_or(0)]).await?;
                // A later supersede of the same record (a higher ID) wins.
                let later = old
                    .iter()
                    .any(|r| r.superseded_by.zip(new).is_some_and(|(s, n)| s > n));
                if !later {
                    self.archive(old, new.map(|n| n as u64)).await?;
                }
            }
            Some("merge") if stored(new) => {
                let ids: Vec<u64> = v["ids"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_u64)
                    .filter(|&i| stored(Some(i as i64)))
                    .collect();
                let records = self.records(&ids).await?;
                self.archive(records, None).await?;
            }
            Some("delete") => {
                let target = v["id"].as_i64().unwrap_or(-1);
                let rec = self.record(target).await?;
                // The delete started on a record with no pin; a later pin wins.
                if rec.as_ref().is_some_and(is_pinned) {
                    return Ok(false);
                }
                self.delete_steps(target, rec.as_ref()).await?;
            }
            Some("supersede" | "merge") => {}
            _ => {
                tracing::warn!(op = %v, "unknown journal entry");
                return Ok(false);
            }
        }
        // A supersede or a merge is in effect when its new record is stored.
        Ok(v["op"] == "delete" || stored(new))
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::Arc;

    use serde_json::json;

    use crate::Engine;
    use crate::rank::GraphParams;
    use crate::writes::{NewMemory, WriteError, Writer};

    async fn writer(name: &str) -> (Writer, PathBuf) {
        let url = std::env::var("QDRANT_TEST_URL").expect("set QDRANT_TEST_URL");
        let base = format!("f27_{name}_{}", std::process::id());
        let lookup = |k: &str| match k {
            "QDRANT_URL" => Some(url.clone()),
            "QDRANT_COLLECTION" => Some(base.clone()),
            _ => None,
        };
        let settings = memories_store::QdrantSettings::from_lookup(lookup).unwrap();
        let dir = std::env::temp_dir().join(&base);
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let embed = memories_embed::EmbedConfig::default();
        let engine = Engine::open(&settings, &dir, embed, GraphParams::default())
            .await
            .unwrap();
        engine.store.delete_collection().await.unwrap();
        engine.store.ensure_collection(engine.dim).await.unwrap();
        engine.load_catalog().await.unwrap();
        let w = Writer::open(Arc::new(engine), dir.clone(), 0.97)
            .await
            .unwrap();
        (w, dir)
    }

    fn item(text: &str) -> NewMemory {
        NewMemory {
            text: text.into(),
            source: "test/journal".into(),
            metadata: None,
        }
    }

    /// Finding 27 (3): when the journal completes a failed supersede, the
    /// write succeeds. A retry would add a second active replacement.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "needs QDRANT_TEST_URL and the embedding model"]
    async fn a_completed_write_returns_ok_not_the_first_error() {
        let (w, dir) = writer("close").await;
        let ids = w
            .add_memories(vec![item("Old fact."), item("New fact.")], false, None)
            .await
            .unwrap();
        let (old, new) = (ids[0] as i64, ids[1] as i64);
        let step_failed = || Err(WriteError::Invalid("a step failed".into()));

        // The new record is stored: the journal archives the old record.
        let op = json!({"op": "supersede", "old": old, "new": new});
        let entry = w.begin(&op).unwrap();
        let done: Result<(), WriteError> = w.close(entry, &op, step_failed()).await;
        assert!(done.is_ok(), "{done:?}");
        let rec = w.record(old).await.unwrap().unwrap();
        assert_eq!(rec.superseded_by, Some(new));
        assert!(w.e().state.pending_ops().unwrap().is_empty());

        // The new record is not stored: the write did not occur.
        let op = json!({"op": "supersede", "old": new, "new": 999_999});
        let entry = w.begin(&op).unwrap();
        let done: Result<(), WriteError> = w.close(entry, &op, step_failed()).await;
        assert!(matches!(done, Err(WriteError::Invalid(_))), "{done:?}");

        let _ = w.engine.store.delete_collection().await;
        let _ = std::fs::remove_dir_all(dir);
    }
}
