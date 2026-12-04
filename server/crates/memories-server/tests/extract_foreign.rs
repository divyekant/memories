//! An extract decision that picks a memory of another source keeps the fact
//! as a new memory (`EXTRACT_FOREIGN_TARGET_ADD`), against a Qdrant server and
//! the real embedder.
//!
//! Run: QDRANT_TEST_URL=http://127.0.0.1:6333 ORT_DYLIB_PATH=.../libonnxruntime.so \
//!   cargo test -p memories-server --test extract_foreign -- --ignored

use std::path::PathBuf;
use std::sync::Arc;

use memories_embed::EmbedConfig;
use memories_engine::Engine;
use memories_engine::policy::TrustedAuthorship;
use memories_engine::rank::GraphParams;
use memories_engine::writes::{NewMemory, Writer};
use memories_server::pipeline::Exec;
use memories_store::QdrantSettings;
use serde_json::{Map, Value, json};

async fn writer(name: &str) -> (Writer, Arc<Engine>, PathBuf) {
    let url =
        std::env::var("QDRANT_TEST_URL").expect("set QDRANT_TEST_URL, e.g. http://127.0.0.1:6333");
    let base = format!("xf_{name}_{}", std::process::id());
    let lookup = |k: &str| match k {
        "QDRANT_URL" => Some(url.clone()),
        "QDRANT_COLLECTION" => Some(base.clone()),
        _ => None,
    };
    let settings = QdrantSettings::from_lookup(lookup).unwrap();
    let dir = std::env::temp_dir().join(&base);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let embed = EmbedConfig {
        cache_dir: std::env::var("MEMORIES_TEST_MODEL_CACHE")
            .ok()
            .map(PathBuf::from),
        ..EmbedConfig::default()
    };
    let engine = Engine::open(&settings, &dir, embed, GraphParams::default())
        .await
        .unwrap();
    let _ = engine.store.delete_collection().await;
    engine.store.ensure_collection(engine.dim).await.unwrap();
    let engine = Arc::new(engine);
    let writer = Writer::open(engine.clone(), dir.clone(), 0.97)
        .await
        .unwrap();
    (writer, engine, dir)
}

async fn add(w: &Writer, text: &str, source: &str) -> i64 {
    let item = NewMemory {
        text: text.into(),
        source: source.into(),
        metadata: None,
    };
    w.add_memories(vec![item], false, None).await.unwrap()[0] as i64
}

fn actions(v: Value) -> Vec<Map<String, Value>> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|a| a.as_object().unwrap().clone())
        .collect()
}

#[tokio::test]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL and ORT_DYLIB_PATH"]
async fn a_foreign_target_keeps_the_fact_as_a_new_memory() {
    let (w, engine, dir) = writer("keep").await;
    let other = add(&w, "The other project deploys on Fridays.", "other/project").await;
    let mine = add(&w, "This project deploys on Mondays.", "eval/mine").await;
    let facts = vec![
        json!({"text": "This project now deploys on Tuesdays.", "category": "decision"}),
        json!({"text": "Deploys need a second reviewer.", "category": "decision"}),
        json!({"text": "Deploys now happen on Wednesdays.", "category": "decision"}),
    ];
    let decisions = actions(json!([
        {"action": "UPDATE", "fact_index": 0, "old_id": other,
         "new_text": "The other project deploys on Fridays. This project deploys on Tuesdays."},
        {"action": "CONFLICT", "fact_index": 1, "old_id": other},
        {"action": "UPDATE", "fact_index": 2, "old_id": mine},
    ]));
    let exec = |foreign_add| Exec {
        writer: &w,
        source: "eval/mine",
        allowed: None,
        trusted: None,
        job_id: None,
        document_at: None,
        gate: false,
        threshold: 0.0,
        foreign_add,
        refused_add: true,
    };

    // Python: each foreign target is an error and the fact is lost.
    let before = engine.catalog().len();
    let r = exec(false).run(&decisions[..2], &facts).await.unwrap();
    let errors: Vec<_> = r["actions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["error"].as_str().unwrap_or_default().to_owned())
        .collect();
    assert_eq!(
        errors,
        [
            format!("old_id not authorized for update: {other}"),
            format!("old_id not authorized for conflict: {other}"),
        ]
    );
    assert_eq!(engine.catalog().len(), before);

    let r = exec(true).run(&decisions, &facts).await.unwrap();
    let acts = r["actions"].as_array().unwrap();
    assert_eq!(acts.len(), 3, "{r}");
    for (a, fact) in acts[..2].iter().zip(&facts) {
        assert_eq!(a["action"], "fallback_add", "{a}");
        assert_eq!(a["foreign_old_id"], other);
        // The fact text, never the merged new_text with the other source's words.
        assert_eq!(a["text"], fact["text"]);
        let rec = w.get(a["id"].as_i64().unwrap()).await.unwrap();
        assert_eq!(rec.source.as_deref(), Some("eval/mine"));
        assert_eq!(rec.text.as_deref(), fact["text"].as_str());
        assert!(rec.field("supersedes").is_none() && rec.field("conflicts_with").is_none());
    }
    assert_eq!(
        acts[2]["action"], "update",
        "a same-source update stays an update"
    );
    assert_eq!(
        (r["stored_count"].clone(), r["fallback_count"].clone()),
        (json!(2), json!(0)),
        "fallback_count stays the count of AUDN failures"
    );
    assert_eq!(r["updated_count"], 1);
    let old = w.get(other).await.unwrap();
    assert_eq!(
        old.text.as_deref(),
        Some("The other project deploys on Fridays.")
    );
    assert!(old.field("archived").is_none_or(|v| v != json!(true)));

    // A project job: the policy check reads the fact text that the fallback
    // writes, not a `new_text` with a credential of the other source.
    let secret = add(&w, "The CI key is AKIAABCDEFGHIJKLMNOP.", "other/ci").await;
    let author = TrustedAuthorship::principal("dk", "claude-code").unwrap();
    let facts = vec![json!({"text": "CI keys rotate each month.", "category": "decision"})];
    let decisions = actions(
        json!([{"action": "UPDATE", "fact_index": 0, "old_id": secret,
        "new_text": "The CI key is AKIAABCDEFGHIJKLMNOP. CI keys rotate each month."}]),
    );
    let project = |foreign_add| Exec {
        source: "project/a/decisions",
        trusted: Some(&author),
        ..exec(foreign_add)
    };
    assert!(project(false).run(&decisions, &facts).await.is_err());
    let r = project(true).run(&decisions, &facts).await.unwrap();
    let a = &r["actions"][0];
    assert_eq!(
        (&a["action"], &a["foreign_old_id"]),
        (&json!("fallback_add"), &json!(secret)),
        "{r}"
    );
    let rec = w.get(a["id"].as_i64().unwrap()).await.unwrap();
    assert_eq!(rec.text.as_deref(), Some("CI keys rotate each month."));
    assert_eq!(rec.source.as_deref(), Some("project/a/decisions"));

    let _ = engine.store.delete_collection().await;
    let _ = std::fs::remove_dir_all(&dir);
}

/// Findings 1 and 10 (2026-11-30), with the novelty gate on. Returns the
/// action of each case and the writer.
async fn gate_cases(name: &str, same_source: bool) -> (Vec<Value>, Writer, i64, i64) {
    let (mut w, _engine, _dir) = writer(name).await;
    w.same_source = same_source;
    let other = add(
        &w,
        "Google Drive backup retention for Memories is 7 days.",
        "other/x",
    )
    .await;
    let pg16 = add(
        &w,
        "The staging database is PostgreSQL 16 on the main droplet.",
        "ex/proj",
    )
    .await;
    add(&w, "Deploys need a second reviewer.", "ex/proj").await;
    let mut out = Vec::new();
    let cases = [
        // The brief's reproduction: the near record is in another project (0.959).
        (
            "ex/proj",
            "Google Drive backup retention for Memories is 1 day.",
            json!({"action": "ADD"}),
        ),
        // UPDATE of a record of another source: fallback add, then the gate.
        (
            "ex/two",
            "Google Drive backup retention for Memories is 3 days.",
            json!({"action": "UPDATE", "old_id": other, "new_text": "7 days, now 3 days"}),
        ),
        // Same source, one value changed (0.992).
        (
            "ex/proj",
            "The staging database is PostgreSQL 17 on the main droplet.",
            json!({"action": "ADD"}),
        ),
        // Same source, same text: a real duplicate.
        (
            "ex/proj",
            "deploys need a second reviewer",
            json!({"action": "ADD"}),
        ),
    ];
    for (source, text, mut d) in cases {
        d["fact_index"] = json!(0);
        let facts = vec![json!({"text": text, "category": "decision"})];
        let exec = Exec {
            writer: &w,
            source,
            allowed: None,
            trusted: None,
            job_id: None,
            document_at: None,
            gate: true,
            threshold: 0.85,
            foreign_add: true,
            refused_add: true,
        };
        let r = exec.run(&actions(json!([d])), &facts).await.unwrap();
        out.push(r["actions"][0].clone());
    }
    (out, w, other, pg16)
}

#[tokio::test]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL and ORT_DYLIB_PATH"]
async fn the_gate_reads_the_job_source_and_supersedes_a_changed_value() {
    // v5 rule (DUPLICATE_SAME_SOURCE=false): each case is a gate noop.
    let (acts, w5, _, _) = gate_cases("gate_v5", false).await;
    let _ = w5.engine.store.delete_collection().await;
    let reasons: Vec<_> = acts
        .iter()
        .map(|a| (a["action"].clone(), a["reason"].clone()))
        .collect();
    assert_eq!(
        reasons,
        vec![(json!("noop"), json!("novelty_gate")); 4],
        "{acts:?}"
    );

    let (acts, w, other, pg16) = gate_cases("gate_src", true).await;
    let names: Vec<_> = acts
        .iter()
        .map(|a| a["action"].as_str().unwrap_or(""))
        .collect();
    assert_eq!(names, ["add", "fallback_add", "update", "noop"], "{acts:?}");
    assert_eq!(
        acts[1]["text"],
        "Google Drive backup retention for Memories is 3 days."
    );
    assert_eq!(
        (&acts[2]["old_id"], &acts[2]["reason"]),
        (&json!(pg16), &json!("novelty_gate"))
    );
    assert!(acts[2]["similarity"].as_f64().unwrap() >= 0.85);
    assert_eq!(acts[3]["reason"], "novelty_gate");
    // The record of the other project stays; the old value is archived.
    assert!(w.get(other).await.unwrap().field("archived").is_none());
    assert_eq!(
        w.get(pg16).await.unwrap().field("archived"),
        Some(json!(true))
    );
    let new = w.get(acts[2]["new_id"].as_i64().unwrap()).await.unwrap();
    assert_eq!(new.field("supersedes"), Some(json!(pg16)));
    assert_eq!(new.source.as_deref(), Some("ex/proj"));
    let _ = w.engine.store.delete_collection().await;
}

/// Finding 4 (2026-11-30): in a job, only store errors on each action end the
/// try. A refused target is the same on each try, so the job completes.
#[tokio::test]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL and ORT_DYLIB_PATH"]
async fn a_job_retries_store_errors_but_not_refused_targets() {
    use memories_server::pipeline::ExecError;

    let (w, engine, dir) = writer("retry").await;
    let other = add(&w, "The other project deploys on Fridays.", "other/project").await;
    let facts = vec![json!({"text": "This project deploys on Tuesdays.", "category": "decision"})];
    let exec = Exec {
        writer: &w,
        source: "eval/mine",
        allowed: None,
        trusted: None,
        job_id: Some("job-1"),
        document_at: None,
        gate: false,
        threshold: 0.0,
        foreign_add: false,
        refused_add: true,
    };
    let refused = actions(json!([{"action": "CONFLICT", "fact_index": 0, "old_id": other}]));
    let r = exec.run(&refused, &facts).await.unwrap();
    assert_eq!(r["actions"][0]["action"], "error", "{r}");

    engine.store.delete_collection().await.unwrap();
    let add_one = actions(json!([{"action": "ADD", "fact_index": 0}]));
    let r = exec.run(&add_one, &facts).await;
    assert!(matches!(r, Err(ExecError::Retry(_))), "{r:?}");
    let _ = std::fs::remove_dir_all(dir);
}

/// Finding 13 (2026-11-30): an UPDATE supersedes the old record (add first,
/// with a journal entry), never stores the text `None`, and keeps the fact of
/// a refused target as a new memory.
#[tokio::test]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL and ORT_DYLIB_PATH"]
async fn an_update_supersedes_and_keeps_the_fact_of_a_refused_target() {
    use memories_engine::writes::Patch;

    let (w, engine, dir) = writer("supersede").await;
    let src = "eval/mine";
    let mine = add(&w, "This project deploys on Mondays.", src).await;
    let blank = add(&w, "Releases are cut by hand.", src).await;
    let pinned = add(&w, "The release owner is dk.", src).await;
    let archived = add(&w, "Builds run on the old runner.", src).await;
    let set = |id, patch| {
        let w = &w;
        async move { w.update_memory(id, patch, None, false).await.unwrap() }
    };
    set(
        pinned,
        Patch {
            pinned: Some(true),
            ..Patch::default()
        },
    )
    .await;
    set(
        archived,
        Patch {
            archived: Some(true),
            ..Patch::default()
        },
    )
    .await;
    let facts = vec![
        json!({"text": "This project deploys on Tuesdays.", "category": "decision"}),
        json!({"text": "Releases are cut by the bot.", "category": "decision"}),
        json!({"text": "The release owner is now Sam.", "category": "decision"}),
        json!({"text": "Builds run on the new runner.", "category": "decision"}),
        json!({"text": "Deploys need a second reviewer.", "category": "decision"}),
    ];
    let decisions = actions(json!([
        {"action": "UPDATE", "fact_index": 0, "old_id": mine, "new_text": null},
        {"action": "UPDATE", "fact_index": 1, "old_id": blank, "new_text": "  "},
        {"action": "UPDATE", "fact_index": 2, "old_id": pinned, "new_text": "x"},
        {"action": "UPDATE", "fact_index": 3, "old_id": archived},
        {"action": "UPDATE", "fact_index": 4, "old_id": mine.to_string()},
    ]));
    let exec = Exec {
        writer: &w,
        source: src,
        allowed: None,
        trusted: None,
        job_id: Some("job-13"),
        document_at: None,
        gate: false,
        threshold: 0.0,
        foreign_add: false,
        refused_add: true,
    };
    // v5 rule (EXTRACT_REFUSED_TARGET_ADD=false): the fact is lost.
    let before = engine.catalog().len();
    let v5 = Exec {
        refused_add: false,
        ..exec
    };
    let r = v5.run(&decisions[2..], &facts).await.unwrap();
    let names: Vec<_> = r["actions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| a["action"].clone())
        .collect();
    assert_eq!(names, ["skipped", "skipped", "error"], "{r}");
    assert_eq!(engine.catalog().len(), before);

    let r = exec.run(&decisions, &facts).await.unwrap();
    let acts = r["actions"].as_array().unwrap();
    let names: Vec<_> = acts.iter().map(|a| a["action"].clone()).collect();
    assert_eq!(
        names,
        [
            "update",
            "update",
            "fallback_add",
            "fallback_add",
            "fallback_add"
        ],
        "{r}"
    );
    for (a, fact) in acts.iter().zip(&facts) {
        assert_eq!(a["text"], fact["text"], "{a}");
        let id = a.get("new_id").or(a.get("id")).unwrap().as_i64().unwrap();
        let rec = w.get(id).await.unwrap();
        assert_eq!(rec.text.as_deref(), fact["text"].as_str());
    }
    for (a, old) in acts[..2].iter().zip([mine, blank]) {
        let new_id = a["new_id"].as_i64().unwrap();
        let new = w.get(new_id).await.unwrap();
        assert_eq!(new.field("supersedes"), Some(json!(old)));
        let old = w.get(old).await.unwrap();
        assert_eq!(old.field("archived"), Some(json!(true)));
        assert_eq!(old.field("superseded_by"), Some(json!(new_id)));
    }
    for (a, old) in acts[2..]
        .iter()
        .zip([json!(pinned), json!(archived), json!(mine.to_string())])
    {
        assert_eq!(a["refused_old_id"], old, "{a}");
    }
    assert!(w.get(pinned).await.unwrap().field("archived").is_none());
    assert_eq!(
        (
            &r["stored_count"],
            &r["updated_count"],
            &r["fallback_count"]
        ),
        (&json!(3), &json!(2), &json!(0))
    );

    let _ = engine.store.delete_collection().await;
    let _ = std::fs::remove_dir_all(&dir);
}

/// Finding 2 (2026-11-30): in a job, a DELETE archives the record and names
/// the job, and a DELETE, UPDATE or CONFLICT target that the AUDN prompt did
/// not show is refused. A refused target does not make the job retry.
#[tokio::test]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL and ORT_DYLIB_PATH"]
async fn a_job_delete_archives_and_a_target_out_of_the_prompt_is_refused() {
    use std::collections::HashSet;

    let (w, engine, dir) = writer("shown").await;
    let src = "eval/mine";
    let shown_rec = add(&w, "The build runs on the old runner.", src).await;
    let unrelated = add(&w, "The office plant needs water on Fridays.", src).await;
    let facts = vec![
        json!({"text": "The old runner is gone.", "category": "decision"}),
        json!({"text": "Builds run on the new runner.", "category": "decision"}),
        json!({"text": "Builds may run on either runner.", "category": "decision"}),
    ];
    let decisions = actions(json!([
        {"action": "DELETE", "fact_index": 0, "old_id": unrelated},
        {"action": "UPDATE", "fact_index": 1, "old_id": unrelated, "new_text": "x"},
        {"action": "CONFLICT", "fact_index": 2, "old_id": unrelated},
        {"action": "DELETE", "fact_index": 0, "old_id": shown_rec},
    ]));
    let exec = Exec {
        writer: &w,
        source: src,
        allowed: None,
        trusted: None,
        job_id: Some("job-2"),
        document_at: None,
        gate: false,
        threshold: 0.0,
        foreign_add: true,
        refused_add: true,
    };
    let shown: HashSet<i64> = [shown_rec].into_iter().collect();
    let r = exec
        .run_shown(&decisions, &facts, Some(&shown))
        .await
        .unwrap();
    let acts = r["actions"].as_array().unwrap();
    let names: Vec<_> = acts.iter().map(|a| a["action"].clone()).collect();
    assert_eq!(
        names,
        ["skipped", "fallback_add", "fallback_add", "delete"],
        "{r}"
    );
    assert_eq!(
        (&acts[0]["reason"], &acts[0]["old_id"]),
        (&json!("not_shown"), &json!(unrelated))
    );
    for a in &acts[1..3] {
        assert_eq!(a["refused_old_id"], unrelated, "{a}");
        let rec = w.get(a["id"].as_i64().unwrap()).await.unwrap();
        assert!(rec.field("conflicts_with").is_none() && rec.field("supersedes").is_none());
    }
    // The unrelated record stays as it was.
    let rec = w.get(unrelated).await.unwrap();
    assert!(rec.field("archived").is_none());
    assert_eq!(
        rec.text.as_deref(),
        Some("The office plant needs water on Fridays.")
    );
    // The shown record is archived, not deleted, and names the job.
    assert_eq!(acts[3]["archived"], true);
    let rec = w.get(shown_rec).await.unwrap();
    assert_eq!(rec.field("archived"), Some(json!(true)));
    assert_eq!(
        rec.field("archived_by_extraction_job"),
        Some(json!("job-2"))
    );
    assert_eq!(r["deleted_count"], 1);

    // With EXTRACT_REFUSED_TARGET_ADD=false each refused target is skipped.
    // Only refused targets: the job completes and does not retry.
    let v5 = Exec {
        refused_add: false,
        ..exec
    };
    let r = v5
        .run_shown(&decisions[..3], &facts, Some(&shown))
        .await
        .unwrap();
    let reasons: Vec<_> = r["actions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| (a["action"].clone(), a["reason"].clone()))
        .collect();
    assert_eq!(
        reasons,
        vec![(json!("skipped"), json!("not_shown")); 3],
        "{r}"
    );

    // The commit route (no job, no prompt check) keeps the v5 delete.
    let commit = Exec {
        job_id: None,
        ..exec
    };
    let r = commit.run(&decisions[..1], &facts).await.unwrap();
    assert_eq!(r["actions"][0]["action"], "delete", "{r}");
    assert!(r["actions"][0].get("archived").is_none());
    assert!(!engine.catalog().contains(unrelated));

    let _ = engine.store.delete_collection().await;
    let _ = std::fs::remove_dir_all(&dir);
}

/// Findings 2 and 21 (2026-11-30): a consolidation keeps the members as
/// archived records and accepts only string items in the LLM reply.
#[tokio::test]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL and ORT_DYLIB_PATH"]
async fn a_consolidation_archives_the_members_and_needs_string_items() {
    use memories_extract::provider::Provider;
    use memories_extract::replay::ReplayServer;
    use memories_server::maintenance::consolidate_cluster;

    let (w, engine, dir) = writer("consolidate").await;
    let src = "claude-code/a/ops";
    let ids = [
        add(&w, "The deploy pipeline runs on GitHub Actions.", src).await,
        add(
            &w,
            "The deploy pipeline runs on GitHub Actions workflows.",
            src,
        )
        .await,
        add(&w, "Our deploy pipeline runs on GitHub Actions.", src).await,
    ];
    add(
        &w,
        "The deploy pipeline runs on GitHub Actions.",
        "codex/b/ops",
    )
    .await;
    let clusters = w.consolidation_clusters("", 90, 1).await.unwrap();
    assert_eq!(clusters.len(), 1, "one source in each cluster");
    let reply = |text: &str| (200, json!({"response": text, "done": true}));
    let server = ReplayServer::start(
        vec![
            reply("[null]"),
            reply("[\"Deploys run on GitHub Actions.\", 4]"),
            reply("[\"Deploys run on GitHub Actions.\"]"),
        ],
        vec![],
    )
    .await;
    let url = server.base_url();
    let env = |k: &str| match k {
        "EXTRACT_PROVIDER" => Some("ollama".to_string()),
        "OLLAMA_URL" => Some(url.clone()),
        _ => None,
    };
    let provider = Provider::from_env(None, None, env).unwrap().unwrap();
    let before = engine.catalog().len();
    for _ in 0..2 {
        let r = consolidate_cluster(&provider, &w, &clusters[0], false)
            .await
            .unwrap();
        assert_eq!(r["error"], "unparseable consolidation response", "{r}");
        assert_eq!(engine.catalog().len(), before, "no None text is stored");
    }
    let r = consolidate_cluster(&provider, &w, &clusters[0], false)
        .await
        .unwrap();
    assert_eq!(r["merged_count"], 3, "{r}");
    for id in ids {
        let rec = w.get(id).await.unwrap();
        assert_eq!(rec.field("archived"), Some(json!(true)), "member {id}");
        assert!(rec.field("superseded_by").is_some());
    }
    assert_eq!(engine.catalog().len(), before + 1);
    let _ = engine.store.delete_collection().await;
    let _ = std::fs::remove_dir_all(&dir);
}
