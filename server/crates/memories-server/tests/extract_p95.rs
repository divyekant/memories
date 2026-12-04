//! Exit check of the extract enqueue speed. It has its own test binary, so
//! that the other extract tests do not run in parallel with the measurement.

#[allow(dead_code)]
mod common;

use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use memories_server::{
    AppState, app,
    extract::{Extract, ExtractConfig, Pipeline, PipelineFuture},
    keys::KeyStore,
};
use serde_json::{Value, json};
use tower::ServiceExt;

const ADMIN: &str = "test-admin-key";

struct Noop;

impl Pipeline for Noop {
    fn run(&self, _state: Arc<AppState>, _request: Value) -> PipelineFuture {
        Box::pin(async { Ok(json!({"stored_count": 0})) })
    }
}

/// The enqueue p95 is 50 ms or less (a hook stops the request after 2 s).
#[tokio::test]
async fn enqueue_p95_is_50_ms_or_less() {
    let cfg = common::config(ADMIN, 50);
    let extract = Extract::open(
        &cfg.data_dir,
        ExtractConfig::default(),
        None,
        Some(Arc::new(Noop)),
    )
    .unwrap();
    let keys = KeyStore::open(&cfg.data_dir.join("keys.db")).unwrap();
    let st = AppState::with_extract(&cfg, keys, None, extract, None);
    let mut times = Vec::new();
    for i in 0..200 {
        let body =
            json!({"messages": format!("{i}{}", "x".repeat(20_000)), "source": "claude-code/p95"});
        let req = Request::builder()
            .method("POST")
            .uri("/memory/extract")
            .header(header::HOST, "testserver")
            .header("X-API-Key", ADMIN)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let t = Instant::now();
        let res = app(st.clone()).oneshot(req).await.unwrap();
        times.push(t.elapsed());
        assert_eq!(res.status(), StatusCode::ACCEPTED);
    }
    times.sort();
    let p95 = times[times.len() * 95 / 100];
    eprintln!("enqueue p50 {:?} p95 {:?}", times[times.len() / 2], p95);
    assert!(p95 <= Duration::from_millis(50), "p95 {p95:?}");
}
