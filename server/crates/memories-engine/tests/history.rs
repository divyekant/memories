//! The history of the changes: each write leaves its row, and `undo` takes a
//! write back.
//!
//! Run: QDRANT_TEST_URL=http://127.0.0.1:6333 \
//!   cargo test -p memories-engine --test history -- --ignored

use std::path::PathBuf;
use std::sync::Arc;

use memories_embed::EmbedConfig;
use memories_engine::actor::{self, Actor};
use memories_engine::rank::GraphParams;
use memories_engine::writes::{NewMemory, Patch, WriteError, Writer, text_of};
use memories_engine::{Engine, rank::PyDateTime};
use memories_store::QdrantSettings;
use memories_store::changes::{ChangeFilter, StoredChange};
use serde_json::{Value, json};

struct Setup {
    w: Writer,
    dir: PathBuf,
}

async fn open(name: &str, dir: &std::path::Path) -> Writer {
    let url =
        std::env::var("QDRANT_TEST_URL").expect("set QDRANT_TEST_URL, e.g. http://127.0.0.1:6333");
    let base = format!("history_{name}_{}", std::process::id());
    let settings = QdrantSettings::from_lookup(|k: &str| match k {
        "QDRANT_URL" => Some(url.clone()),
        "QDRANT_COLLECTION" => Some(base.clone()),
        _ => None,
    })
    .unwrap();
    let embed = EmbedConfig {
        cache_dir: std::env::var("MEMORIES_TEST_MODEL_CACHE")
            .ok()
            .map(PathBuf::from),
        ..EmbedConfig::default()
    };
    let engine = Engine::open(&settings, dir, embed, GraphParams::default())
        .await
        .unwrap();
    Writer::open(Arc::new(engine), dir.to_owned(), 0.97)
        .await
        .unwrap()
}

async fn setup(name: &str) -> Setup {
    let dir = std::env::temp_dir().join(format!("history_{name}_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let mut w = open(name, &dir).await;
    w.keep_history(&dir, 30).unwrap();
    Setup { w, dir }
}

impl Setup {
    async fn add(&self, text: &str, source: &str, metadata: Value) -> i64 {
        let item = NewMemory {
            text: text.into(),
            source: source.into(),
            metadata: metadata.as_object().cloned(),
        };
        self.w.add_memories(vec![item], false, None).await.unwrap()[0] as i64
    }

    fn rows(&self) -> Vec<StoredChange> {
        let h = self.w.history.as_ref().unwrap();
        h.list(&ChangeFilter::default(), 100, 0).unwrap().0
    }

    /// The newest row, after a check of its kind.
    fn last(&self, kind: &str) -> StoredChange {
        let row = self.rows().remove(0);
        assert_eq!(row.kind, kind, "{row:?}");
        row
    }

    async fn archived(&self, id: i64) -> bool {
        self.w.get(id).await.unwrap().archived.unwrap_or(false)
    }

    async fn text(&self, id: i64) -> String {
        text_of(&self.w.get(id).await.unwrap()).unwrap()
    }

    async fn cleanup(self) {
        let _ = self.w.engine.store.delete_collection().await;
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn patch(v: Value) -> Patch {
    let s = |k: &str| v[k].as_str().map(str::to_owned);
    Patch {
        text: s("text"),
        source: s("source"),
        metadata_patch: v["meta"].as_object().cloned(),
        pinned: v["pinned"].as_bool(),
        archived: v["archived"].as_bool(),
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs QDRANT_TEST_URL and the model"]
async fn each_write_leaves_one_row_and_undo_takes_it_back() {
    let s = setup("undo").await;
    let codex = Actor {
        client: "codex".into(),
        ..Actor::default()
    };
    let a = actor::run(
        codex,
        s.add(
            "Deploys run at ten.",
            "codex/shop",
            json!({"category": "detail"}),
        ),
    )
    .await;
    let row = s.last("added");
    assert_eq!((row.client.as_str(), row.ids[0]), ("codex", a));
    assert!(!row.can_undo());

    // Replace, then put the old memory back.
    let new =
        s.w.supersede(a, "Deploys run at noon.".into(), "", None, None)
            .await
            .unwrap()["new_id"]
            .as_i64()
            .unwrap();
    let row = s.last("replaced");
    assert_eq!((row.ids[0], row.old_ids[0]), (new, a));
    assert_eq!(row.old_text.as_deref(), Some("Deploys run at ten."));
    assert_eq!(row.new_text.as_deref(), Some("Deploys run at noon."));
    s.w.undo(&row, false, None).await.unwrap();
    assert!(!s.archived(a).await && s.archived(new).await);
    assert_eq!(s.w.get(a).await.unwrap().superseded_by, None);
    let back = s.last("restored");
    assert_eq!((back.reason.as_str(), back.ids[0]), ("undo", a));
    // The same change cannot go back two times.
    let again = s.w.undo(&row, false, None).await;
    assert!(matches!(again, Err(WriteError::Invalid(_))), "{again:?}");

    // Do it again, then take it back again.
    let undone = s.rows().into_iter().find(|r| r.id == row.id).unwrap();
    s.w.redo(&undone, None).await.unwrap();
    assert!(s.archived(a).await && !s.archived(new).await);
    assert_eq!(s.last("redone").ids, vec![new]);
    let twice = s.w.redo(&undone, None).await;
    assert!(matches!(twice, Err(WriteError::Invalid(_))), "{twice:?}");
    s.w.undo(&row, false, None).await.unwrap();
    assert!(!s.archived(a).await && s.archived(new).await);

    // Replace, then keep both.
    let r =
        s.w.supersede(a, "Deploys run at one.".into(), "", None, None)
            .await
            .unwrap();
    let both = r["new_id"].as_i64().unwrap();
    let kept = s.last("replaced");
    s.w.undo(&kept, true, None).await.unwrap();
    assert!(!s.archived(a).await && !s.archived(both).await);
    assert!(s.w.get(both).await.unwrap().links.is_none());
    s.w.redo(&kept, None).await.unwrap();
    assert!(s.archived(a).await && !s.archived(both).await);
    let links = s.w.get(both).await.unwrap().links.unwrap();
    assert_eq!(
        (links[0].to_id, links[0].link_type.as_str()),
        (a, "supersedes")
    );
    s.w.undo(&kept, true, None).await.unwrap();

    // One row for each thing that an update changes.
    s.w.update_memory(
        a,
        patch(
            json!({"text": "Deploys run at two.", "meta": {"category": "decision", "x": 1},
                     "pinned": true}),
        ),
        None,
        false,
    )
    .await
    .unwrap();
    let kinds: Vec<String> = s.rows()[..3].iter().map(|r| r.kind.clone()).collect();
    assert_eq!(kinds, ["pinned", "category", "edited"]);
    s.w.undo(&s.rows()[2], false, None).await.unwrap();
    assert_eq!(s.text(a).await, "Deploys run at ten.");
    // A write that changes no visible thing leaves no row.
    let n = s.rows().len();
    s.w.update_memory(
        a,
        patch(json!({"meta": {"x": 2}, "pinned": true})),
        None,
        false,
    )
    .await
    .unwrap();
    assert_eq!(s.rows().len(), n);

    // An edit after an edit: the first one cannot go back.
    for t in ["one", "two"] {
        s.w.update_memory(both, patch(json!({"text": t})), None, false)
            .await
            .unwrap();
    }
    let first = s.rows().remove(1);
    let r = s.w.undo(&first, false, None).await;
    assert!(matches!(r, Err(WriteError::Invalid(_))), "{r:?}");

    // Move and archive.
    s.w.update_memory(both, patch(json!({"source": "codex/api"})), None, false)
        .await
        .unwrap();
    let row = s.last("moved");
    assert_eq!(row.old_value.as_deref(), Some("codex/shop"));
    s.w.undo(&row, false, None).await.unwrap();
    assert_eq!(
        s.w.get(both).await.unwrap().source.as_deref(),
        Some("codex/shop")
    );
    s.w.update_memory(both, patch(json!({"archived": true})), None, false)
        .await
        .unwrap();
    s.w.undo(&s.last("archived"), false, None).await.unwrap();
    assert!(!s.archived(both).await);
    s.cleanup().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs QDRANT_TEST_URL and the model"]
async fn a_deleted_memory_comes_back_unless_a_person_deleted_it_for_good() {
    let s = setup("delete").await;
    let a = s
        .add(
            "Flags live in YAML.",
            "codex/shop",
            json!({"category": "decision"}),
        )
        .await;
    let b = s.add("Prices are integers.", "codex/shop", json!({})).await;
    s.w.add_link(a, b, "related_to").await.unwrap();
    let before = s.w.get(a).await.unwrap();
    let lengths = s.w.engine.state.doc_lengths().unwrap();
    s.w.delete_memory(a, false).await.unwrap();
    let row = s.last("deleted");
    assert_eq!(row.old_text.as_deref(), Some("Flags live in YAML."));
    s.w.undo(&row, false, None).await.unwrap();
    assert_eq!(s.w.get(a).await.unwrap(), before);
    assert_eq!(s.w.engine.state.doc_lengths().unwrap(), lengths);
    let found =
        s.w.is_novel("Flags live in YAML.", 0.9, None)
            .await
            .unwrap();
    assert_eq!(found.1.unwrap()["id"], json!(a));

    actor::for_good(s.w.delete_memories(&[a, b])).await.unwrap();
    let rows = s.rows();
    assert!(
        rows.iter()
            .take(2)
            .all(|r| r.kind == "deleted" && r.old_text.is_none() && !r.can_undo())
    );
    let texts = format!("{rows:?}");
    assert!(
        !texts.contains("YAML") && !texts.contains("integers"),
        "{texts}"
    );
    s.cleanup().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs QDRANT_TEST_URL and the model"]
async fn jobs_leave_their_reason_and_quiet_writes_leave_none() {
    let s = setup("jobs").await;
    let a = s
        .add("Sessions last 12 hours.", "codex/api", json!({}))
        .await;
    let b = s
        .add(
            "Sessions last 24 hours.",
            "codex/api",
            json!({"conflicts_with": a}),
        )
        .await;
    s.w.resolve_conflicts(false, 0).await.unwrap();
    let row = s.last("replaced");
    assert_eq!(
        (row.reason.as_str(), row.ids[0], row.old_ids[0]),
        ("conflict", b, a)
    );
    s.w.undo(&row, true, None).await.unwrap();
    assert!(!s.archived(a).await && !s.archived(b).await);

    let merged =
        s.w.merge_memories(
            &[a, b],
            "Sessions last 12 hours or 24.".into(),
            "codex/api",
            None,
        )
        .await
        .unwrap();
    let row = s.last("replaced");
    assert_eq!(row.old_ids, vec![a, b]);
    assert_eq!(
        row.old_text.as_deref(),
        Some("Sessions last 12 hours.\n\nSessions last 24 hours.")
    );
    s.w.undo(&row, false, None).await.unwrap();
    assert!(s.archived(merged["id"].as_i64().unwrap()).await);

    let at = PyDateTime::now_utc().isoformat_utc();
    assert!(s.w.archive_pruned(a, &at).await.unwrap());
    assert_eq!(s.last("archived").reason, "prune");

    let cluster: Vec<Value> = vec![s.w.get(b).await.unwrap().to_json()];
    s.w.replace_consolidation_cluster(&cluster, &["Sessions end.".into()], "codex/api", "detail")
        .await
        .unwrap();
    assert_eq!(s.last("replaced").reason, "consolidation");

    let n = s.rows().len();
    actor::quiet(s.add("Not in the list.", "codex/api", json!({}))).await;
    assert_eq!(s.rows().len(), n);
    s.w.note_moved("codex/api", "codex/ledger", 12);
    let row = s.last("moved");
    assert_eq!((row.count, row.source.as_str()), (12, "codex/ledger"));
    assert!(!row.can_undo());
    s.cleanup().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs QDRANT_TEST_URL and the model"]
async fn the_first_start_fills_the_history_one_time() {
    let mut s = setup("fill").await;
    s.w.history = None;
    let a = s
        .add("One.", "codex/api", json!({"origin_client": "codex"}))
        .await;
    let r =
        s.w.supersede(a, "Two.".into(), "", None, None)
            .await
            .unwrap();
    s.w.keep_history(&s.dir.clone(), 30).unwrap();
    assert_eq!(s.w.fill_history().await.unwrap(), 2);
    let rows = s.rows();
    assert_eq!(rows[0].kind, "replaced");
    assert_eq!(json!(rows[0].ids[0]), r["new_id"]);
    assert_eq!(
        (rows[1].kind.as_str(), rows[1].client.as_str()),
        ("added", "codex")
    );
    assert_eq!(s.w.fill_history().await.unwrap(), 0);
    assert_eq!(s.rows().len(), 2);
    s.cleanup().await;
}
