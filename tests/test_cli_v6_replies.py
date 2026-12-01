"""The CLI against the real v6 reply shapes (parity/golden, server routes)."""

import json
import os
import stat

import httpx
from click.testing import CliRunner

from cli import app
from cli.client import MemoriesClient
from cli.config import write_config


def _invoke(args, handler, mode="--pretty", input=None):
    original_init = MemoriesClient.__init__

    def patched_init(self, url=None, api_key=None, transport=None):
        original_init(self, url=url, api_key=api_key,
                      transport=httpx.MockTransport(handler))

    MemoriesClient.__init__ = patched_init
    try:
        return CliRunner().invoke(app, [mode] + args, input=input)
    finally:
        MemoriesClient.__init__ = original_init


def _reply(body, status=200, seen=None):
    def handler(request):
        if seen is not None:
            seen.append(request)
        return httpx.Response(status, json=body)
    return handler


def test_delete_by_source_reports_deleted_count():
    r = _invoke(["delete-by", "source", "--yes", "x/"],
                _reply({"success": True, "deleted_count": 5}))
    assert r.exit_code == 0
    assert "Deleted 5 memories" in r.output


def test_delete_by_prefix_reports_deleted_count():
    r = _invoke(["delete-by", "prefix", "--yes", "x/"],
                _reply({"success": True, "deleted_count": 2}))
    assert "Deleted 2 memories" in r.output


def test_backup_create_reports_path_and_sends_prefix_as_query():
    seen = []
    r = _invoke(["backup", "create", "--prefix", "pre"], _reply(
        {"success": True, "backup_path": "/data/backups/pre_20261201",
         "message": "Backup created successfully"}, seen=seen))
    assert "Backup created: /data/backups/pre_20261201" in r.output
    assert seen[0].url.params["prefix"] == "pre"


def test_backup_list_shows_created_time():
    r = _invoke(["backup", "list"], _reply(
        {"backups": [{"name": "manual_1", "created": 1764547200.5}], "count": 1}))
    assert "manual_1" in r.output
    assert "2025-12-01" in r.output


def test_backup_restore_reports_total():
    r = _invoke(["backup", "restore", "manual_1", "--yes"], _reply(
        {"success": True, "restored_from": "manual_1", "total_memories": 265,
         "message": "Restored successfully"}))
    assert "Restored 265 memories from 'manual_1'" in r.output


def test_prune_dry_run_by_default_reports_candidates():
    seen = []
    r = _invoke(["admin", "prune"], _reply(
        {"candidates": 4, "pruned": 0, "dry_run": True}, seen=seen))
    assert seen[0].url.params["dry_run"] == "true"
    assert "4" in r.output and "dry run" in r.output


def test_prune_execute_sends_dry_run_false_and_reports_pruned():
    seen = []
    r = _invoke(["admin", "prune", "--execute"], _reply(
        {"candidates": 4, "pruned": 3, "dry_run": False}, seen=seen))
    assert seen[0].url.params["dry_run"] == "false"
    assert "Pruned 3 memories" in r.output


def test_consolidate_reports_clusters_and_honours_execute():
    seen = []
    r = _invoke(["admin", "consolidate"], _reply(
        {"clusters_found": 2, "dry_run": True, "results": []}, seen=seen))
    assert seen[0].url.params["dry_run"] == "true"
    assert "2 clusters" in r.output and "dry run" in r.output
    seen.clear()
    _invoke(["admin", "consolidate", "--execute"], _reply(
        {"clusters_found": 2, "dry_run": False, "results": []}, seen=seen))
    assert seen[0].url.params["dry_run"] == "false"


def test_deduplicate_reports_pairs_and_removed():
    r = _invoke(["admin", "deduplicate"], _reply(
        {"dry_run": True, "duplicate_pairs": 10, "pairs": [], "would_remove": 7}))
    assert "Found 10 duplicate pairs" in r.output
    r = _invoke(["admin", "deduplicate", "--execute"], _reply(
        {"dry_run": False, "duplicate_pairs": 10, "pairs": [], "removed": 7}))
    assert "Removed 7 duplicates" in r.output


def test_upsert_reports_action():
    r = _invoke(["upsert", "t", "-s", "a/b", "-k", "k"], _reply(
        {"success": True, "id": 253, "action": "updated"}))
    assert "Updated memory #253" in r.output


def test_batch_delete_reports_deleted_count():
    r = _invoke(["batch", "delete", "1", "2", "3"], _reply(
        {"success": True, "deleted_count": 2, "deleted_ids": [1, 2], "missing_ids": [3]}))
    assert "Deleted 2 memories" in r.output


def test_batch_upsert_reports_created_and_updated():
    r = _invoke(["batch", "upsert", "-"], _reply(
        {"success": True, "created": 2, "updated": 1, "errors": 0, "results": []}),
        input='{"text": "a", "source": "s", "key": "k"}\n')
    assert "Upserted 3 memories" in r.output


def test_supersede_and_rename_folder_send_v6_fields():
    seen = []
    c = MemoriesClient("http://x", transport=httpx.MockTransport(_reply({}, seen=seen)))
    c.supersede(5, "new", "a/b")
    c.rename_folder("a/old", "a/new")
    assert json.loads(seen[0].content) == {"old_id": 5, "new_text": "new", "source": "a/b"}
    assert json.loads(seen[1].content) == {"old_name": "a/old", "new_name": "a/new"}


def test_sync_says_the_server_has_no_cloud_sync():
    r = _invoke(["sync", "upload"], _reply({"detail": "Cloud sync not configured"}, 400))
    assert r.exit_code != 0
    assert "no Cloud Sync" in r.output


def test_sync_status_says_the_server_has_no_cloud_sync():
    r = _invoke(["sync", "status"], _reply(
        {"enabled": False, "message": "Cloud sync not configured"}))
    assert "no Cloud Sync" in r.output


def test_sync_download_sends_confirm_as_query():
    seen = []
    _invoke(["sync", "download", "--confirm"],
            _reply({"detail": "Cloud sync not configured"}, 400, seen=seen))
    assert seen[0].url.params["confirm"] == "true"


def test_401_gives_a_clear_message():
    r = _invoke(["count"], _reply({"detail": "Invalid or missing API key"}, 401))
    assert r.exit_code == 4
    assert "refused the API key" in r.output
    assert "MEMORIES_API_KEY" in r.output


def test_config_show_masks_the_key_in_json(monkeypatch, tmp_path):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("MEMORIES_API_KEY", "mem_0123456789abcdef0123")
    r = _invoke(["config", "show"], _reply({}), mode="--json")
    assert "0123456789abcdef0123" not in r.output
    assert json.loads(r.output)["data"]["api_key"].endswith("****")


def test_write_config_is_owner_only(tmp_path):
    f = tmp_path / "config.json"
    f.write_text("{}")
    os.chmod(f, 0o644)
    write_config(config_dir=tmp_path, api_key="secret-value")
    assert stat.S_IMODE(f.stat().st_mode) == 0o600
