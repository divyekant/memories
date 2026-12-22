//! The history of the changes (`GET /changes`, `POST /changes/{id}/undo`)
//! against a Qdrant server and the real embedder.
//!
//! Run: QDRANT_TEST_URL=http://127.0.0.1:6333 \
//!   cargo test -p memories-server --test changes -- --ignored

#[allow(dead_code)]
mod common;
#[path = "common/live.rs"]
mod live;

use axum::http::StatusCode;
use live::{ADMIN, setup};
use serde_json::{Value, json};

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL"]
async fn a_change_is_listed_and_goes_back() {
    let t = setup("undo", 30).await;
    let id = t
        .add("The shop page loads in two seconds.", "codex/shop")
        .await;
    let path = format!("/memory/{id}");
    let (s, r) = t
        .json(
            "PATCH",
            &path,
            ADMIN,
            json!({"text": "The shop page loads in one second."}),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let r = t.get("/changes", ADMIN).await;
    assert_eq!(r["enabled"], true);
    assert_eq!(r["days"], 30);
    assert_eq!(r["total"], 2, "{r}");
    assert_eq!(r["counts"], json!({"added": 1, "edited": 1}));
    let edit = &r["changes"][0];
    assert_eq!(edit["kind"], "edited");
    assert_eq!(edit["client"], "codex");
    assert_eq!(edit["old_text"], "The shop page loads in two seconds.");
    assert_eq!(edit["new_text"], "The shop page loads in one second.");
    assert_eq!(edit["can_undo"], true);

    let undo = format!("/changes/{}/undo", edit["id"]);
    let (s, v) = t.json("POST", &undo, ADMIN, json!({"keep": "x"})).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (s, v) = t.json("POST", &undo, ADMIN, json!({})).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["memory_ids"], json!([id]));
    let m = t.get(&path, ADMIN).await;
    assert_eq!(m["text"], "The shop page loads in two seconds.");
    // One time only.
    let (s, _) = t.json("POST", &undo, ADMIN, json!({})).await;
    assert_eq!(s, StatusCode::CONFLICT);
    // The Undo of the undo.
    let redo = format!("/changes/{}/redo", edit["id"]);
    let (s, v) = t.json("POST", &redo, ADMIN, json!({})).await;
    assert_eq!((s, &v["undone"]), (StatusCode::OK, &json!(false)), "{v}");
    let m = t.get(&path, ADMIN).await;
    assert_eq!(m["text"], "The shop page loads in one second.");
    let (s, _) = t.json("POST", &redo, ADMIN, json!({})).await;
    assert_eq!(s, StatusCode::CONFLICT);
    let (s, _) = t.json("POST", &undo, ADMIN, json!({})).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = t.json("POST", "/changes/9999/undo", ADMIN, json!({})).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = t.json("POST", "/changes/x/undo", ADMIN, json!({})).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);

    // A deleted memory comes back.
    let (s, _) = t.json("DELETE", &path, ADMIN, Value::Null).await;
    assert_eq!(s, StatusCode::OK);
    let r = t.get("/changes?kind=deleted", ADMIN).await;
    assert_eq!(r["total"], 1);
    let undo = format!("/changes/{}/undo", r["changes"][0]["id"]);
    let (s, v) = t.json("POST", &undo, ADMIN, json!({})).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let back = v["memory_ids"][0].as_i64().unwrap();
    let m = t.get(&format!("/memory/{back}"), ADMIN).await;
    assert_eq!(m["text"], "The shop page loads in two seconds.");
    assert_eq!(m["source"], "codex/shop");
    let r = t.get("/audit?action=memory.change_undone", ADMIN).await;
    assert_eq!(r["entries"].as_array().unwrap().len(), 3, "{r}");
    let r = t.get("/audit?action=memory.change_redone", ADMIN).await;
    assert_eq!(r["entries"].as_array().unwrap().len(), 1, "{r}");
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL"]
async fn the_filters_and_the_projects() {
    let t = setup("filters", 30).await;
    t.add("The shop uses blue buttons.", "codex/shop").await;
    t.add("Deploys of the shop run at noon.", "claude-code/shop")
        .await;
    t.add("The ledger rounds to two decimals.", "codex/ledger/wip")
        .await;
    let r = t.get("/changes/projects?each=1", ADMIN).await;
    let p = r["projects"].as_array().unwrap();
    assert_eq!(p.len(), 2, "{r}");
    assert_eq!(p[0]["project"], "shop");
    assert_eq!(p[0]["count"], 2);
    assert_eq!(p[0]["changes"].as_array().unwrap().len(), 1);
    let r = t.get("/changes?project=ledger/wip", ADMIN).await;
    assert_eq!(r["total"], 1, "{r}");
    let r = t.get("/changes?since=2999-01-01T00:00:00Z", ADMIN).await;
    assert_eq!(r["total"], 0);
    let (s, r) = t
        .json("GET", "/changes?since=monday&limit=0", ADMIN, Value::Null)
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(r["detail"].as_array().unwrap().len(), 2, "{r}");

    // A rename of a folder is one row, not one for each memory.
    let (s, r) = t
        .json(
            "POST",
            "/folders/rename",
            ADMIN,
            json!({"old_name": "codex/shop", "new_name": "codex/store"}),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let r = t.get("/changes?kind=moved", ADMIN).await;
    assert_eq!(r["total"], 1, "{r}");
    assert_eq!(r["changes"][0]["count"], 1);
    assert_eq!(r["changes"][0]["new_value"], "codex/store");
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL"]
async fn a_scoped_key_sees_and_undoes_only_its_sources() {
    let t = setup("scope", 30).await;
    let own = t
        .add("The parser reads one line.", "claude-code/memories")
        .await;
    let other = t.add("The secret is in the safe.", "codex/secret").await;
    for id in [own, other] {
        let path = format!("/memory/{id}");
        t.json("DELETE", &path, ADMIN, Value::Null).await;
    }
    let r = t.get("/changes", &t.rw).await;
    assert_eq!(r["total"], 2, "{r}");
    assert!(!r.to_string().contains("codex/secret"), "{r}");
    let r = t.get("/changes/projects", &t.rw).await;
    assert_eq!(r["projects"].as_array().unwrap().len(), 1, "{r}");
    let r = t.get("/changes", &t.ro).await;
    assert_eq!(r["total"], 0, "{r}");

    let all = t.get("/changes?kind=deleted", ADMIN).await;
    let id = |source: &str| {
        let rows = all["changes"].as_array().unwrap();
        rows.iter().find(|r| r["source"] == source).unwrap()["id"].clone()
    };
    let (theirs, mine) = (id("codex/secret"), id("claude-code/memories"));
    let undo = format!("/changes/{theirs}/undo");
    let (s, _) = t.json("POST", &undo, &t.rw, json!({})).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let undo = format!("/changes/{mine}/undo");
    let (s, _) = t.json("POST", &undo, &t.ro, json!({})).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, r) = t.json("POST", &undo, &t.rw, json!({})).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL"]
async fn a_purge_leaves_no_text() {
    let t = setup("purge", 30).await;
    let a = t.add("The door code is on the note.", "codex/home").await;
    let b = t.add("The safe opens on Friday.", "codex/home").await;
    let path = format!("/memory/{a}?purge=true");
    let (s, r) = t.json("DELETE", &path, ADMIN, Value::Null).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let (s, r) = t
        .json(
            "POST",
            "/memory/delete-batch",
            ADMIN,
            json!({"ids": [b], "purge": true}),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let r = t.get("/changes", ADMIN).await;
    let text = r.to_string();
    assert!(
        !text.contains("door code") && !text.contains("safe opens"),
        "{r}"
    );
    let rows = r["changes"].as_array().unwrap();
    assert_eq!(rows[0]["kind"], "deleted");
    assert!(rows.iter().all(|c| c["can_undo"] == false), "{r}");
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL"]
async fn the_history_can_be_off() {
    let t = setup("off", 0).await;
    let id = t.add("The lamp is green.", "codex/home").await;
    let (s, _) = t
        .json("DELETE", &format!("/memory/{id}"), ADMIN, Value::Null)
        .await;
    assert_eq!(s, StatusCode::OK);
    let r = t.get("/changes", ADMIN).await;
    assert_eq!(r["enabled"], false);
    assert_eq!(r["changes"], json!([]));
    let r = t.get("/changes/projects", ADMIN).await;
    assert_eq!(r, json!({"enabled": false, "projects": []}));
    let (s, _) = t.json("POST", "/changes/1/undo", ADMIN, json!({})).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    t.cleanup().await;
}
