//! A server with a Qdrant store and the real embedder, for the route tests
//! that need stored memories. Needs QDRANT_TEST_URL.
#![allow(dead_code)]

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

pub const ADMIN: &str = "test-admin-key";

pub struct T {
    pub state: Arc<AppState>,
    pub dir: PathBuf,
    /// read-only, `wip/x/*`
    pub ro: String,
    /// read-write, `claude-code/memories`
    pub rw: String,
}

pub async fn setup(name: &str, days: u64) -> T {
    let url =
        std::env::var("QDRANT_TEST_URL").expect("set QDRANT_TEST_URL, e.g. http://127.0.0.1:6333");
    let base = format!("live_{name}_{}", std::process::id());
    let lookup = |k: &str| match k {
        "QDRANT_URL" => Some(url.clone()),
        "QDRANT_COLLECTION" => Some(base.clone()),
        _ => None,
    };
    let settings = QdrantSettings::from_lookup(lookup).unwrap();
    let mut cfg = super::common::config(ADMIN, 1000);
    cfg.usage_tracking = true;
    cfg.history_days = days;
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
    let mut writer = Writer::open(engine.clone(), dir.clone(), 0.97)
        .await
        .unwrap();
    if days > 0 {
        writer.keep_history(&dir, days).unwrap();
    }
    let keys = KeyStore::open(&dir.join("keys.db")).unwrap();
    let key = |n: &str, role: &str, p: &[&str]| {
        let p = p.iter().map(|s| s.to_string()).collect();
        keys.create(n, role, p, None).unwrap().key
    };
    let ro = key("ro", "read-only", &["wip/x/*"]);
    let rw = key("rw", "read-write", &["claude-code/memories"]);
    let audit = AuditLog::open(&dir.join("audit.db")).unwrap();
    let extract = Extract::open(&dir, Default::default(), None, None).unwrap();
    let state = AppState::with_extract(&cfg, keys, Some(audit), extract, Some(engine));
    let _ = state.writer.set(Arc::new(writer));
    T { state, dir, ro, rw }
}

impl T {
    pub async fn json(
        &self,
        method: &str,
        path: &str,
        key: &str,
        body: Value,
    ) -> (StatusCode, Value) {
        let body = if body.is_null() {
            Body::empty()
        } else {
            Body::from(body.to_string())
        };
        let req = Request::builder()
            .method(method)
            .uri(path)
            .header("X-API-Key", key)
            .header("X-Memories-Client", "codex")
            .header("Content-Type", "application/json")
            .body(body)
            .unwrap();
        let res = app(self.state.clone()).oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    pub async fn get(&self, path: &str, key: &str) -> Value {
        let (s, v) = self.json("GET", path, key, Value::Null).await;
        assert_eq!(s, StatusCode::OK, "{path}: {v}");
        v
    }

    pub async fn add(&self, text: &str, source: &str) -> i64 {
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

    pub async fn cleanup(self) {
        let w = self.state.writer.get().unwrap();
        let _ = w.engine.store.delete_collection().await;
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}
