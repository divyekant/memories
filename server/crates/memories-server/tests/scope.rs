//! Findings 9, 38, 43 and 33 against a Qdrant server and the real embedder:
//! a scoped key stays in its scope, a managed admin key reads all sources,
//! and a public add cannot set the server fields.
//!
//! Run: QDRANT_TEST_URL=http://127.0.0.1:6333 ORT_DYLIB_PATH=.../libonnxruntime.so \
//!   cargo test -p memories-server --test scope -- --ignored

#[allow(dead_code)]
mod common;

use std::path::PathBuf;
use std::sync::Arc;

use axum::{
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use memories_embed::EmbedConfig;
use memories_engine::Engine;
use memories_engine::rank::GraphParams;
use memories_engine::writes::Writer;
use memories_server::{AppState, app, audit::AuditLog, extract::Extract, keys::KeyStore};
use memories_store::QdrantSettings;
use serde_json::{Value, json};
use tower::ServiceExt;

const ADMIN: &str = "test-admin-key";

struct T {
    state: Arc<AppState>,
    dir: PathBuf,
    /// read-only, `wip/x/*`
    ro: String,
    /// read-write, `claude-code/memories`
    rw: String,
    /// managed, role admin, no prefixes
    admin: String,
}

async fn setup(name: &str) -> T {
    let url =
        std::env::var("QDRANT_TEST_URL").expect("set QDRANT_TEST_URL, e.g. http://127.0.0.1:6333");
    let base = format!("scope_{name}_{}", std::process::id());
    let lookup = |k: &str| match k {
        "QDRANT_URL" => Some(url.clone()),
        "QDRANT_COLLECTION" => Some(base.clone()),
        _ => None,
    };
    let settings = QdrantSettings::from_lookup(lookup).unwrap();
    let cfg = common::config(ADMIN, 1000);
    let dir = cfg.data_dir.clone();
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
    let keys = KeyStore::open(&dir.join("keys.db")).unwrap();
    let key = |n: &str, role: &str, p: &[&str]| {
        let p = p.iter().map(|s| s.to_string()).collect();
        keys.create(n, role, p, None).unwrap().key
    };
    let ro = key("ro", "read-only", &["wip/x/*"]);
    let rw = key("rw", "read-write", &["claude-code/memories"]);
    let admin = key("adm", "admin", &[]);
    let audit = AuditLog::open(&dir.join("audit.db")).unwrap();
    let extract = Extract::open(&dir, Default::default(), None, None).unwrap();
    let state = AppState::with_extract(&cfg, keys, Some(audit), extract, Some(engine));
    let _ = state.writer.set(Arc::new(writer));
    T {
        state,
        dir,
        ro,
        rw,
        admin,
    }
}

impl T {
    async fn call(&self, method: &str, path: &str, key: &str, body: Value) -> (StatusCode, String) {
        let body = if body.is_null() {
            Body::empty()
        } else {
            Body::from(body.to_string())
        };
        let req = Request::builder()
            .method(method)
            .uri(path)
            .header("X-API-Key", key)
            .header("Content-Type", "application/json")
            .body(body)
            .unwrap();
        let res = app(self.state.clone()).oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (status, String::from_utf8(bytes.to_vec()).unwrap())
    }

    async fn json(&self, method: &str, path: &str, key: &str, body: Value) -> (StatusCode, Value) {
        let (s, text) = self.call(method, path, key, body).await;
        (s, serde_json::from_str(&text).unwrap_or(Value::Null))
    }

    async fn add(&self, text: &str, source: &str) -> i64 {
        let (s, r) = self
            .json(
                "POST",
                "/memory/add",
                ADMIN,
                json!({"text": text, "source": source}),
            )
            .await;
        assert_eq!(s, StatusCode::OK, "{r}");
        r["id"].as_i64().unwrap()
    }

    async fn cleanup(self) {
        let w = self.state.writer.get().unwrap();
        let _ = w.engine.store.delete_collection().await;
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

const SECRET: &str = "The production database password rotates every Tuesday at noon.";

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL and ORT_DYLIB_PATH"]
async fn is_novel_reads_only_the_sources_of_the_key() {
    let t = setup("novel").await;
    t.add(SECRET, "codex/secret").await;
    t.add("The wip notes use short lines.", "wip/x/notes").await;
    let (s, r) = t
        .json(
            "POST",
            "/memory/is-novel",
            &t.ro,
            json!({"text": SECRET, "threshold": 0.5}),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_ne!(r["most_similar"]["source"], "codex/secret", "{r}");
    assert!(!r.to_string().contains("password"), "{r}");
    // The admin key still sees the record.
    let (_, r) = t
        .json("POST", "/memory/is-novel", ADMIN, json!({"text": SECRET}))
        .await;
    assert_eq!(r["is_novel"], false);
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL and ORT_DYLIB_PATH"]
async fn prefix_deletes_keep_records_that_the_key_cannot_write() {
    let t = setup("dbp").await;
    let own = t.add("A memories fact.", "claude-code/memories").await;
    let site = t.add("A site fact.", "claude-code/memories-site").await;
    // Below the prefix at a "/" boundary, but outside the key scope.
    let up = t
        .add("An escaped fact.", "claude-code/memories/../memories-site")
        .await;
    let (s, r) = t
        .json(
            "POST",
            "/memory/delete-by-prefix",
            &t.rw,
            json!({"source_prefix": "claude-code/memories", "dry_run": true}),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(r["would_delete"], json!([own]), "{r}");
    let (s, r) = t
        .json(
            "DELETE",
            "/memories?source=claude-code/memories",
            &t.rw,
            Value::Null,
        )
        .await;
    assert_eq!((s, r), (StatusCode::OK, json!({"count": 1})));
    for id in [site, up] {
        let (s, _) = t
            .json("GET", &format!("/memory/{id}"), ADMIN, Value::Null)
            .await;
        assert_eq!(s, StatusCode::OK, "{id}");
    }
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL and ORT_DYLIB_PATH"]
async fn a_scoped_search_cuts_the_top_k_inside_the_key_scope() {
    let t = setup("topk").await;
    // Five records of other sources match the query better than the one in scope.
    for i in 0..5 {
        t.add(&format!("{SECRET} Copy {i}."), &format!("codex/s{i}"))
            .await;
    }
    let mine = t
        .add("The wip database password note.", "wip/x/notes")
        .await;
    let (s, r) = t
        .json(
            "POST",
            "/search",
            &t.ro,
            json!({"query": SECRET, "k": 3, "hybrid": false}),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(r["count"], 1, "{r}");
    assert_eq!(r["results"][0]["id"], mine);
    let (_, r) = t
        .json(
            "POST",
            "/search",
            &t.ro,
            json!({"query": SECRET, "k": 3, "hybrid": true}),
        )
        .await;
    assert_eq!(r["count"], 1, "{r}");
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL and ORT_DYLIB_PATH"]
async fn a_managed_admin_key_reads_each_source() {
    let t = setup("admin").await;
    let a = t.add(SECRET, "codex/secret").await;
    t.add("A wip fact.", "wip/x/notes").await;
    let (s, r) = t
        .json("POST", "/search", &t.admin, json!({"query": SECRET}))
        .await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(r["results"][0]["id"], a, "{r}");
    let (_, r) = t
        .json("GET", "/memories?limit=10", &t.admin, Value::Null)
        .await;
    assert_eq!(r["memories"].as_array().unwrap().len(), 2, "{r}");
    let (_, r) = t
        .json("POST", "/memory/get-batch", &t.admin, json!({"ids": [a]}))
        .await;
    assert_eq!(r["count"], 1, "{r}");
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL and ORT_DYLIB_PATH"]
async fn small_leaks_are_closed() {
    let t = setup("leaks").await;
    let secret = t.add(SECRET, "codex/secret").await;
    let mine = t.add("A wip fact.", "wip/x/notes").await;
    // 404 for an ID that the key cannot read, as for a missing ID.
    for path in [
        format!("/memory/{secret}"),
        format!("/memory/{secret}/links"),
    ] {
        let (s, r) = t.json("GET", &path, &t.ro, Value::Null).await;
        assert_eq!(s, StatusCode::NOT_FOUND, "{path}");
        assert_eq!(
            r,
            json!({"detail": format!("Memory ID {secret} not found")})
        );
    }
    // The export header counts the lines that the key gets.
    let (_, text) = t.call("GET", "/export", &t.ro, Value::Null).await;
    let lines: Vec<Value> = text
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!((lines[0]["count"].clone(), lines.len()), (json!(1), 2));
    // A read-only key cannot start an import (and its backup).
    let (s, _) = t.call("POST", "/import", &t.ro, Value::Null).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    assert!(!t.dir.join("backups").exists());
    // `pinned` filters in Qdrant: a pinned record after a full page shows.
    for i in 0..5 {
        t.add(&format!("Filler fact {i}."), "wip/x/notes").await;
    }
    let (s, _) = t
        .json(
            "PATCH",
            &format!("/memory/{mine}"),
            ADMIN,
            json!({"pinned": true}),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    let last = t.add("The last fact.", "wip/x/notes").await;
    t.json(
        "PATCH",
        &format!("/memory/{last}"),
        ADMIN,
        json!({"pinned": true}),
    )
    .await;
    let (_, r) = t
        .json("GET", "/memories?pinned=true&limit=2", &t.ro, Value::Null)
        .await;
    let ids: Vec<i64> = r["memories"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["id"].as_i64().unwrap())
        .collect();
    assert_eq!(ids, vec![mine, last], "{r}");
    assert_eq!(r["total"], 2);
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL and ORT_DYLIB_PATH"]
async fn a_public_add_cannot_set_server_fields() {
    let t = setup("fields").await;
    let refused = "metadata field is set by the server: ";
    let src = "claude-code/memories";
    for field in [
        "archived",
        "pinned",
        "superseded_by",
        "entity_key",
        "author",
    ] {
        let meta = json!({field: true, "category": "x"});
        for (path, body) in [
            (
                "/memory/add",
                json!({"text": "A fact.", "source": src, "metadata": meta}),
            ),
            (
                "/memory/add-batch",
                json!({"memories": [{"text": "A fact.", "source": src, "metadata": meta}]}),
            ),
            (
                "/memory/upsert",
                json!({"text": "A fact.", "source": src, "key": "k", "metadata": meta}),
            ),
            (
                "/memory/upsert-batch",
                json!({"memories": [{"text": "A fact.", "source": src, "key": "k", "metadata": meta}]}),
            ),
        ] {
            let (s, r) = t.json("POST", path, &t.rw, body).await;
            assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{path} {field}");
            assert_eq!(r["detail"], format!("{refused}{field}"), "{path}");
        }
    }
    assert_eq!(t.state.writer.get().unwrap().engine.count(), 0);
    // An admin key can set them, as with PATCH and /import.
    let (s, _) = t
        .json(
            "POST",
            "/memory/add",
            ADMIN,
            json!({"text": "An admin fact.", "source": src, "metadata": {"pinned": true}}),
        )
        .await;
    assert_eq!(s, StatusCode::OK);
    // Caller fields that are not server fields stay.
    let (s, r) = t
        .json(
            "POST",
            "/memory/add",
            &t.rw,
            json!({"text": "A fact.", "source": src,
                   "metadata": {"category": "x", "document_at": "2026-01-01", "origin_client": "codex"}}),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let id = r["id"].as_i64().unwrap();
    let (s, r) = t
        .json(
            "POST",
            &format!("/memory/{id}/supersede"),
            &t.rw,
            json!({"text": "B fact.", "metadata": {"pinned": true}}),
        )
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{r}");

    // POST /memory/supersede: new_text has 1 to 50,000 characters.
    for text in [String::new(), "x".repeat(50_001)] {
        let (s, _) = t
            .json(
                "POST",
                "/memory/supersede",
                ADMIN,
                json!({"old_id": id, "new_text": text}),
            )
            .await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    }
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL and ORT_DYLIB_PATH"]
async fn an_upsert_unarchives_its_record() {
    let t = setup("upsert").await;
    let body = json!({"text": "The cache TTL is 5 minutes.", "source": "wip/x/a", "key": "ttl"});
    let (_, r) = t.json("POST", "/memory/upsert", ADMIN, body).await;
    let id = r["id"].as_i64().unwrap();
    t.json(
        "PATCH",
        &format!("/memory/{id}"),
        ADMIN,
        json!({"archived": true}),
    )
    .await;
    let body = json!({"text": "The cache TTL is 9 minutes.", "source": "wip/x/a", "key": "ttl"});
    let (s, r) = t.json("POST", "/memory/upsert", ADMIN, body).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(r, json!({"id": id, "action": "updated", "success": true}));
    let (_, m) = t
        .json("GET", &format!("/memory/{id}"), ADMIN, Value::Null)
        .await;
    assert_eq!(m["archived"], false, "{m}");
    assert_eq!(m["text"], "The cache TTL is 9 minutes.");
    t.cleanup().await;
}
