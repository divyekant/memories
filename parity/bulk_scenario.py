"""The bulk scenario (task P3-2): error replies of the bulk and relation write routes,
then each delete route, with the list of the records that stay after each delete.

The case `inv-N` lists the IDs of each record that is not pinned (a dry run of
`delete-by-source` with "/", which each seed source holds). Thus the diff of two
captures shows each difference in the set of deleted IDs.
"""

from parity import scenario, seed
from parity.scenario import c

SEED1 = "{{seed1.0}}"
SEED2 = "{{seed2.0}}"


def _inventory(n):
    return c(f"inv-{n}", "POST", "/memory/delete-by-source", json={"source_pattern": "/", "dry_run": True})


def _error_cases():
    m = "/memory/{memory_id}"
    return [
        c("missing-source-422", "DELETE", "/memories", query="x=1"),
        c("empty-source-422", "DELETE", "/memories", query="source="),
        c("dbs-422", "POST", "/memory/delete-by-source", json={"source_pattern": "", "dry_run": "maybe"}),
        c("dbp-ro-403", "POST", "/memory/delete-by-prefix", json={"source_prefix": "codex/"}, key="ro"),
        c("supersede-legacy-422", "POST", "/memory/supersede", json={"new_text": 5}),
        c("supersede-legacy-ro-403", "POST", "/memory/supersede", json={"old_id": SEED1, "new_text": "x"}, key="ro"),
        c("supersede-legacy-404", "POST", "/memory/supersede", json={"old_id": 999999, "new_text": "x"}),
        c("supersede-legacy-rw-missing", "POST", "/memory/supersede",
          json={"old_id": 999999, "new_text": "x", "source": "codex/voltis/x"}, key="rw"),
        c("supersede-id-422", "POST", f"{m}/supersede".replace("{memory_id}", "abc"),
          route="POST /memory/{memory_id}/supersede", json={"text": ""}),
        c("supersede-id-ro-403", "POST", f"/memory/{SEED1}/supersede", route="POST /memory/{memory_id}/supersede",
          json={"text": "x"}, key="ro"),
        c("supersede-id-404", "POST", "/memory/999999/supersede", route="POST /memory/{memory_id}/supersede",
          json={"text": "x"}),
        c("supersede-id-rw", "POST", f"/memory/{SEED1}/supersede", route="POST /memory/{memory_id}/supersede",
          json={"text": "x"}, key="rw"),
        c("merge-422", "POST", "/memory/merge", json={"ids": [1], "merged_text": "x", "source": "s"}),
        c("merge-missing-500", "POST", "/memory/merge",
          json={"ids": [SEED1, 999999], "merged_text": "x", "source": "codex/x"}),
        c("merge-dup-400", "POST", "/memory/merge",
          json={"ids": ["{{seed1.3}}", "{{seed1.3}}"], "merged_text": "Parity duplicate merge.",
                "source": "learning/voltis/merged"}),
        # Python v5.19.0 adds the merged record before the 400. This delete removes it, so the
        # two servers hold the same records again (Python then reuses the ID of the record).
        c("merge-dup-cleanup", "POST", "/memory/delete-by-source",
          json={"source_pattern": "learning/voltis/merged", "skip_snapshot": True}),
        c("merge-cross-422", "POST", "/memory/merge",
          json={"ids": ["{{seed1.4}}", "{{seed1.5}}"], "merged_text": "x", "source": "project/p1/notes"}),
        c("link-422", "POST", "/memory/abc/link", route="POST /memory/{memory_id}/link", json={"type": 5}),
        c("link-missing-400", "POST", "/memory/999999/link", route="POST /memory/{memory_id}/link",
          json={"to_id": SEED1, "type": "related_to"}),
        c("link-to-missing-400", "POST", f"/memory/{SEED1}/link", route="POST /memory/{memory_id}/link",
          json={"to_id": 999999, "type": "related_to"}),
        c("link-self-400", "POST", f"/memory/{SEED1}/link", route="POST /memory/{memory_id}/link",
          json={"to_id": SEED1, "type": "related_to"}),
        c("link-rw", "POST", f"/memory/{SEED1}/link", route="POST /memory/{memory_id}/link",
          json={"to_id": SEED2, "type": "related_to"}, key="rw"),
        c("link-add", "POST", f"/memory/{SEED1}/link", route="POST /memory/{memory_id}/link",
          json={"to_id": SEED2, "type": "caused_by"}),
        c("link-dup-400", "POST", f"/memory/{SEED1}/link", route="POST /memory/{memory_id}/link",
          json={"to_id": SEED2, "type": "caused_by"}),
        c("patch-rw-out-of-scope", "PATCH", f"/memory/{SEED1}", route="PATCH /memory/{memory_id}",
          json={"text": "x"}, key="rw"),
        c("keys-update-principal-404", "PATCH", "/api/keys/no-principal_id-key", route="PATCH /api/keys/{key_id}",
          json={"name": "x"}),
        c("search-intent-overflow", "POST", "/search",
          json={"query": "what happened 1000000000 days ago", "source_prefix": "nothing/here/"}),
        c("unlink-422", "DELETE", "/memory/1/link/abc", route="DELETE /memory/{memory_id}/link/{target_id}"),
        c("unlink-missing-500", "DELETE", "/memory/999999/link/1",
          route="DELETE /memory/{memory_id}/link/{target_id}"),
        c("unlink-wrong-type", "DELETE", f"/memory/{SEED1}/link/{SEED2}",
          route="DELETE /memory/{memory_id}/link/{target_id}", query="type=supersedes"),
        c("unlink", "DELETE", f"/memory/{SEED1}/link/{SEED2}",
          route="DELETE /memory/{memory_id}/link/{target_id}", query="type=caused_by"),
        c("unlink-ro-403", "DELETE", f"/memory/{SEED1}/link/{SEED2}",
          route="DELETE /memory/{memory_id}/link/{target_id}", key="ro"),
        c("archive-422", "POST", "/memory/archive-batch", json={"ids": []}),
        c("archive-ro-missing", "POST", "/memory/archive-batch", json={"ids": [999999]}, key="ro"),
        c("archive-ro-403", "POST", "/memory/archive-batch", json={"ids": [SEED1]}, key="ro"),
        c("rename-ro-403", "POST", "/folders/rename", json={"old_name": "a", "new_name": "b"}, key="ro"),
        c("rename-404", "POST", "/folders/rename", json={"old_name": "nothing/here", "new_name": "b"}),
        c("rename-cross-422", "POST", "/folders/rename",
          json={"old_name": "learning/voltis/vendors", "new_name": "project/p1/vendors"}),
        c("rename-422", "POST", "/folders/rename", json={"old_name": ""}),
        c("resolve-422", "POST", "/memory/conflicts/resolve", json={"max": -1}),
        c("resolve-rw-403", "POST", "/memory/conflicts/resolve", json={}, key="rw"),
        c("resolve-ro-403", "POST", "/memory/conflicts/resolve", json={}, key="ro"),
        c("resolve-max-1", "POST", "/memory/conflicts/resolve", json={"max": 1}),
        c("dedup-422", "POST", "/memory/deduplicate", json={"threshold": 0.3}),
        c("dedup-ro-403", "POST", "/memory/deduplicate", json={}, key="ro"),
        c("missed-422", "POST", "/memory/missed", json={"text": "x"}),
        c("missed-ro-403", "POST", "/memory/missed", json={"text": "x", "source": "claude-code/x"}, key="ro"),
        c("missed-1", "POST", "/memory/missed", json={"text": "Parity missed one.", "source": "codex/voltis/missed"},
          key="rw"),
        c("missed-2", "POST", "/memory/missed", json={"text": "Parity missed two.", "source": "codex/voltis/missed",
                                                      "context": ""}),
    ]


def _delete_cases():
    return [
        _inventory(0),
        # A substring that is not a prefix of any source.
        c("dbs-mid-dry", "POST", "/memory/delete-by-source", json={"source_pattern": "voltis/meet", "dry_run": True}),
        c("dbs-mid", "POST", "/memory/delete-by-source", json={"source_pattern": "voltis/meet", "skip_snapshot": True}),
        _inventory(1),
        # A prefix that is not at a "/" boundary. Python matches the three sources
        # "config/a..." below; Rust matches none. See parity/intended.json.
        c("dbp-sibling-dry", "POST", "/memory/delete-by-prefix",
          json={"source_prefix": "eval/graph/synth/config/a", "dry_run": True}),
        # The same three sources, one prefix each, so that the next cases see the same records.
        c("dbp-dry", "POST", "/memory/delete-by-prefix",
          json={"source_prefix": "eval/graph/synth/config/admin-dashboard", "dry_run": True}),
        c("dbp", "POST", "/memory/delete-by-prefix", json={"source_prefix": "eval/graph/synth/config/admin-dashboard"}),
        c("dbp-2", "POST", "/memory/delete-by-prefix",
          json={"source_prefix": "eval/graph/synth/config/analytics-pipeline", "skip_snapshot": True}),
        c("dbp-3", "POST", "/memory/delete-by-prefix",
          json={"source_prefix": "eval/graph/synth/config/auth-service", "skip_snapshot": True}),
        _inventory(2),
        # A substring of sources that is not their prefix deletes nothing.
        c("dbp-none", "POST", "/memory/delete-by-prefix", json={"source_prefix": "voltis", "skip_snapshot": True}),
        # Python names a local snapshot by the second: wait after the snapshot of "dbp".
        c("delete-query", "DELETE", "/memories", query="source=learning/voltis/arch", delay_s=1.1),
        _inventory(3),
        # A scoped key (codex/ and wip/): more than 10 records, so a snapshot first.
        c("dbs-scoped-dry", "POST", "/memory/delete-by-source", json={"source_pattern": "wip/", "dry_run": True},
          key="rw"),
        c("dbs-scoped", "POST", "/memory/delete-by-source", json={"source_pattern": "wip/"}, key="rw",
          delay_s=1.1),
        c("dbs-scoped-none", "POST", "/memory/delete-by-source", json={"source_pattern": "wip/"}, key="rw"),
        _inventory(4),
        c("folder-rename", "POST", "/folders/rename",
          json={"old_name": "claude-code/voltis/arch", "new_name": "claude-code/voltis/design"}),
        c("dbp-renamed-dry", "POST", "/memory/delete-by-prefix",
          json={"source_prefix": "claude-code/voltis/design", "dry_run": True}),
        c("dedup-dry", "POST", "/memory/deduplicate", json={"threshold": 0.95, "dry_run": True}),
        # Python v5.19.0 deletes, then replies 500 (its audit call fails). See parity/intended.json.
        c("dedup", "POST", "/memory/deduplicate", json={"threshold": 0.95, "dry_run": False}),
        _inventory(5),
    ]


def _duplicate_cases():
    """Findings 1 and 10 (2026-11-30): the duplicate check of an add reads only the
    target source, and "identical" needs equal text. See parity/intended.json."""
    text = "Parity: Drive backup retention for the vault is {}."
    return [
        c("dup-seed", "POST", "/memory/add", json={"text": text.format("7 days"), "source": "codex/parity-b"}),
        # Another source: Python archives the codex record or skips the add.
        c("dup-other-source", "POST", "/memory/add",
          json={"text": text.format("1 day"), "source": "claude-code/parity-a", "on_duplicate": "supersede"}),
        # Same source, one value changed (0.99). Python archives the nearest record of any source.
        c("dup-changed-value", "POST", "/memory/add",
          json={"text": text.format("3 days"), "source": "codex/parity-b", "on_duplicate": "supersede"}),
    ]


def _server_field_cases():
    """Finding 33 (2026-12-01): an upsert unarchives its record; a key that is not
    admin cannot set server fields in metadata; `new_text` of a supersede has 1 to
    50,000 characters. Python accepted each of them. See parity/intended.json.
    The two Python-only writes come last, so the IDs stay the same before them."""
    up = {"text": "Parity: the fields cache TTL is {}.", "source": "codex/parity-fields", "key": "ttl"}
    return [
        c("fields-upsert", "POST", "/memory/upsert", json={**up, "text": up["text"].format("5 min")},
          save={"fields_id": "id"}),
        c("fields-archive", "PATCH", "/memory/{{fields_id}}", route="PATCH /memory/{memory_id}",
          json={"archived": True}),
        c("fields-upsert-again", "POST", "/memory/upsert", json={**up, "text": up["text"].format("9 min")}),
        c("fields-upsert-get", "GET", "/memory/{{fields_id}}", route="GET /memory/{memory_id}"),
        c("fields-supersede-empty", "POST", "/memory/supersede", json={"old_id": "{{fields_id}}", "new_text": ""}),
        c("fields-add-rw", "POST", "/memory/add",
          json={"text": "Parity: a fact with a server field.", "source": "codex/parity-fields",
                "metadata": {"archived": True}}, key="rw"),
    ]


def _extract_failure_cases():
    """Finding 4 (2026-11-30): the provider is on a closed port. Python completes the job
    with an error result (rule W7). Rust retries it, then marks it failed. Rust also adds
    `gated` and `failed` to the extraction metrics. See parity/intended.json."""
    return [
        c("quality-new-keys", "GET", "/metrics/extraction-quality", query="period=all"),
        c("extract-fail-202", "POST", "/memory/extract",
          json={"messages": "User: the cache TTL is 5 minutes.\nAssistant: Noted.", "source": "claude-code/parity-a"},
          save={"fail_job": "job_id"}),
        c("extract-fail-job", "GET", "/memory/extract/{{fail_job}}", route="GET /memory/extract/{job_id}",
          until={"path": "status", "in": ["completed", "failed"], "timeout_s": 90}),
    ]


def _dedup_archived_cases():
    """Finding 16 (2026-11-30): a supersede leaves an archived old record and an active
    new record that are near duplicates. Python pairs them, and its dedup removes the
    higher ID, the active record. Rust leaves archived records out of the scan. See
    parity/intended.json."""
    return [
        c("dedup-archived-old", "POST", "/memory/add",
          json={"text": "Parity: the dedup gateway timeout is 30 seconds.", "source": "codex/parity-dedup"},
          save={"dedup_old": "id"}),
        c("dedup-archived-supersede", "POST", "/memory/supersede",
          json={"old_id": "{{dedup_old}}", "new_text": "Parity: the dedup gateway timeout is 45 seconds."}),
        c("dedup-archived-dry", "POST", "/memory/deduplicate", json={"threshold": 0.8, "dry_run": True}),
    ]


def _keyword_punctuation_cases():
    """Finding 15 (2026-11-30): v6 strips punctuation at the ends of each keyword token,
    so the query "61734" matches the stored text "...port 61734.". Python has no keyword
    match. See parity/intended.json."""
    src = "codex/parity-kw"
    return [
        c("kw-punct-add-a", "POST", "/memory/add",
          json={"text": "Parity: the relay listens on port 61734.", "source": src}),
        c("kw-punct-add-b", "POST", "/memory/add",
          json={"text": "Parity: the backup relay listens on port 61999.", "source": src}),
        c("kw-punct-search", "POST", "/search",
          json={"query": "61734", "hybrid": True, "vector_weight": 0.0, "k": 2, "source_prefix": src}),
    ]


def build():
    keys = [x for x in scenario._key_cases() if x["name"] in ("keys-create-ro", "keys-create-rw", "keys-update")]
    return scenario.fill(seed.build() + keys + _error_cases() + _delete_cases() + _duplicate_cases()
                         + _extract_failure_cases() + _dedup_archived_cases()
                         + _keyword_punctuation_cases() + _server_field_cases())
