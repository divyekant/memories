//! The reads of the web UI (`insight.rs`) and the filters of `GET /memories`
//! against a Qdrant server and the real embedder.
//!
//! Run: QDRANT_TEST_URL=http://127.0.0.1:6333 \
//!   cargo test -p memories-server --test insight -- --ignored

#[allow(dead_code)]
mod common;
#[path = "common/live.rs"]
mod live;

use axum::http::StatusCode;
use live::{ADMIN, T, setup};
use serde_json::{Value, json};

async fn ids(t: &T, query: &str, key: &str) -> Vec<i64> {
    let r = t.get(&format!("/memories?{query}"), key).await;
    let list = r["memories"].as_array().unwrap();
    let ids: Vec<i64> = list.iter().map(|m| m["id"].as_i64().unwrap()).collect();
    assert_eq!(r["total"], ids.len(), "{query}: {r}");
    ids
}

async fn patch(t: &T, id: i64, body: Value) {
    let (s, r) = t.json("PATCH", &format!("/memory/{id}"), ADMIN, body).await;
    assert_eq!(s, StatusCode::OK, "{r}");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL"]
async fn the_list_has_filters_and_an_order() {
    let t = setup("list", 30).await;
    let a = t.add("The shop uses blue buttons.", "codex/shop").await;
    let b = t
        .add("Deploys of the shop run at noon.", "claude-code/shop")
        .await;
    let c = t
        .add("The ledger rounds to two decimals.", "codex/ledger")
        .await;
    let d = t
        .add("Parser errors show the line.", "claude-code/memories")
        .await;
    patch(&t, b, json!({"metadata_patch": {"category": "decision"}})).await;
    patch(&t, c, json!({"archived": true})).await;
    patch(&t, d, json!({"pinned": true})).await;

    assert_eq!(ids(&t, "order=new", ADMIN).await, [d, c, b, a]);
    assert_eq!(ids(&t, "order=old", ADMIN).await, [a, b, c, d]);
    assert_eq!(ids(&t, "project=shop", ADMIN).await, [b, a]);
    assert_eq!(ids(&t, "project=shop&tool=codex", ADMIN).await, [a]);
    assert_eq!(ids(&t, "category=decision", ADMIN).await, [b]);
    assert_eq!(ids(&t, "category=detail", ADMIN).await, [d, c, a]);
    assert_eq!(ids(&t, "archived=true", ADMIN).await, [c]);
    assert_eq!(ids(&t, "archived=false&pinned=true", ADMIN).await, [d]);
    assert_eq!(ids(&t, &format!("ids=99999,{d},{a}"), ADMIN).await, [d, a]);
    assert_eq!(ids(&t, "ids=", ADMIN).await, [0i64; 0]);
    // A key sees only its sources.
    assert_eq!(ids(&t, "order=new", &t.rw).await, [d]);
    assert_eq!(ids(&t, &format!("ids={a},{d}"), &t.rw).await, [d]);
    // The parameters of v5 alone give the reply of v5: ID order, no counts.
    let r = t.get("/memories?limit=2", ADMIN).await;
    assert_eq!(r["total"], 4);
    assert_eq!(r["memories"][0]["id"], a);
    assert!(r["memories"][0].get("uses").is_none());
    let r = t.get("/memories?order=new&limit=1&offset=1", ADMIN).await;
    assert_eq!(
        (&r["total"], &r["memories"][0]["id"]),
        (&json!(4), &json!(c))
    );
    let (s, r) = t
        .json("GET", "/memories?order=x&ids=a", ADMIN, Value::Null)
        .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(r["detail"].as_array().unwrap().len(), 2, "{r}");

    // A search is a use. The most used memory comes first.
    let body = json!({"query": "what color are the shop buttons", "k": 1});
    let (s, r) = t.json("POST", "/search", ADMIN, body).await;
    assert_eq!((s, &r["results"][0]["id"]), (StatusCode::OK, &json!(a)));
    let r = t.get("/memories?order=used&uses=true", ADMIN).await;
    assert_eq!(r["memories"][0]["id"], a);
    assert_eq!(r["memories"][0]["uses"], 1);
    assert!(r["memories"][0]["last_used"].is_string());
    assert_eq!(r["memories"][1]["uses"], 0);
    assert!(r["memories"][1]["last_used"].is_null());

    let r = t.get("/sources", ADMIN).await;
    assert_eq!((&r["total"], &r["archived"]), (&json!(4), &json!(1)));
    assert_eq!(
        r["sources"][2],
        json!({"name": "codex/ledger", "count": 1, "archived": 1})
    );
    let r = t.get("/sources", &t.rw).await;
    assert_eq!(
        r["sources"],
        json!([{"name": "claude-code/memories", "count": 1, "archived": 0}])
    );
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL"]
async fn the_questions_show_what_each_tool_was_told() {
    let t = setup("asks", 30).await;
    let a = t.add("The shop uses blue buttons.", "codex/shop").await;
    let query = "what color are the shop buttons";
    // A hook asks in two scopes: one question.
    let batch = json!({"queries": [
        {"query": query, "source_prefix": "codex/shop"},
        {"query": query, "source_prefix": "claude-code/shop"},
    ]});
    let (s, r) = t.json("POST", "/search/batch", ADMIN, batch).await;
    assert_eq!(s, StatusCode::OK, "{r}");
    let body = json!({"query": "who owns the ledger", "source_prefix": "codex/ledger/"});
    let (s, _) = t.json("POST", "/search/evidence", ADMIN, body).await;
    assert_eq!(s, StatusCode::OK);
    let r = t.get("/questions", ADMIN).await;
    assert_eq!(r["enabled"], true);
    assert_eq!(
        (&r["total"], &r["unanswered"]),
        (&json!(2), &json!(1)),
        "{r}"
    );
    let (none, one) = (&r["questions"][0], &r["questions"][1]);
    assert_eq!(none["query"], "who owns the ledger");
    assert_eq!(
        (&none["project"], &none["count"]),
        (&json!("ledger"), &json!(0))
    );
    assert_eq!((&one["query"], &one["times"]), (&json!(query), &json!(2)));
    assert_eq!(
        (&one["project"], &one["client"]),
        (&json!("shop"), &json!("codex"))
    );
    assert_eq!(one["results"][0]["memory_id"], a);
    let r = t.get("/questions?unanswered=true", ADMIN).await;
    assert_eq!(r["questions"].as_array().unwrap().len(), 1);
    let r = t.get(&format!("/questions?memory_id={a}"), ADMIN).await;
    assert_eq!(
        (&r["total"], &r["questions"][0]["query"]),
        (&json!(1), &json!(query))
    );
    let r = t.get("/questions?project=shop", ADMIN).await;
    assert_eq!(r["total"], 1);
    let r = t.get("/metrics/activity?hours=1&points=6", ADMIN).await;
    assert_eq!(r["found_by"], json!({"direct": 1}), "{r}");
    let (s, _) = t.json("GET", "/questions", &t.ro, Value::Null).await;
    assert_eq!(s, StatusCode::FORBIDDEN);

    // The ratings of all memories, the newest first.
    for signal in ["not_useful", "useful"] {
        let body = json!({"memory_id": a, "query": query, "signal": signal});
        let (s, r) = t.json("POST", "/search/feedback", ADMIN, body).await;
        assert_eq!(s, StatusCode::OK, "{r}");
    }
    let r = t.get("/ratings?hours=1&limit=1", ADMIN).await;
    assert_eq!((&r["enabled"], &r["total"]), (&json!(true), &json!(2)));
    let row = &r["ratings"][0];
    assert_eq!(
        (&row["memory_id"], &row["query"], &row["signal"]),
        (&json!(a), &json!(query), &json!("useful")),
        "{r}"
    );
    let (s, _) = t.json("GET", "/ratings", &t.ro, Value::Null).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL"]
async fn a_duplicate_goes_to_the_archive() {
    let t = setup("dup", 0).await;
    let a = t.add("The gateway timeout is 30 seconds.", "team/a").await;
    let body = json!({"text": "The gateway timeout is 30 seconds!", "source": "team/a",
                      "deduplicate": false});
    let (_, r) = t.json("POST", "/memory/add", ADMIN, body).await;
    let b = r["id"].as_i64().unwrap();
    let (s, r) = t
        .json(
            "POST",
            "/memory/deduplicate",
            ADMIN,
            json!({"dry_run": false, "archive": true}),
        )
        .await;
    assert_eq!(s, StatusCode::OK, "{r}");
    assert_eq!((&r["archived"], &r["removed"]), (&json!(1), &json!(0)));
    assert_eq!(ids(&t, "archived=true", ADMIN).await, [b]);
    assert_eq!(ids(&t, "archived=false", ADMIN).await, [a]);
    // HISTORY_DAYS=0 stores no question.
    let (s, _) = t
        .json("POST", "/search", ADMIN, json!({"query": "gateway"}))
        .await;
    assert_eq!(s, StatusCode::OK);
    let r = t.get("/questions", ADMIN).await;
    assert_eq!((&r["enabled"], &r["total"]), (&json!(false), &json!(0)));
    let r = t.get("/maintenance/status", ADMIN).await;
    assert_eq!(
        (&r["scheduler"], &r["history_days"]),
        (&json!(false), &json!(0))
    );
    let (s, r) = t
        .json(
            "POST",
            "/maintenance/prune?dry_run=true&sample=3",
            ADMIN,
            Value::Null,
        )
        .await;
    assert_eq!((s, &r["sample"]), (StatusCode::OK, &json!([])));
    t.cleanup().await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a Qdrant server and the embedder: set QDRANT_TEST_URL"]
async fn a_conflict_that_waits_has_its_own_list() {
    let t = setup("deferred", 30).await;
    let a = t.add("The shop closes at six.", "codex/shop").await;
    let b = t.add("The shop closes at eight.", "codex/team").await;
    patch(&t, b, json!({"metadata_patch": {"conflicts_with": a}})).await;
    let open = |r: Value| r["conflicts"].as_array().unwrap().len();
    assert_eq!(open(t.get("/memory/conflicts", ADMIN).await), 1);
    assert_eq!(
        open(t.get("/memory/conflicts?deferred=true", ADMIN).await),
        0
    );
    patch(&t, b, json!({"metadata_patch": {"deferred": true}})).await;
    assert_eq!(open(t.get("/memory/conflicts", ADMIN).await), 0);
    let r = t.get("/memory/conflicts?deferred=true", ADMIN).await;
    assert_eq!(r["conflicts"][0]["id"], b, "{r}");
    assert_eq!(r["conflicts"][0]["conflicting_memory"]["id"], a);
    t.cleanup().await;
}
