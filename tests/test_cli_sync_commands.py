"""Tests for sync CLI commands using httpx.MockTransport."""

import json

import httpx
from click.testing import CliRunner

from cli import app
from cli.client import MemoriesClient


def _invoke(args, handler, input=None):
    """Invoke the CLI app with a mock transport backing the client."""
    original_init = MemoriesClient.__init__

    def patched_init(self, url=None, api_key=None, transport=None):
        original_init(self, url=url, api_key=api_key,
                      transport=httpx.MockTransport(handler))

    MemoriesClient.__init__ = patched_init
    try:
        runner = CliRunner()
        result = runner.invoke(app, ["--json"] + args, input=input)
    finally:
        MemoriesClient.__init__ = original_init
    return result


NOT_CONFIGURED = {"detail": "Cloud sync not configured"}


def _not_configured(captured=None):
    def handler(request: httpx.Request):
        if captured is not None:
            captured["params"] = dict(request.url.params)
        return httpx.Response(400, json=NOT_CONFIGURED)
    return handler


class TestSyncStatus:
    def test_status(self):
        def handler(request: httpx.Request):
            return httpx.Response(200, json={
                "enabled": False, "message": "Cloud sync not configured",
            })

        result = _invoke(["sync", "status"], handler)
        assert result.exit_code == 0
        data = json.loads(result.output)
        assert data["data"]["enabled"] is False


class TestSyncUpload:
    def test_upload(self):
        result = _invoke(["sync", "upload"], _not_configured())
        assert result.exit_code == 1
        assert json.loads(result.output)["code"] == "NO_CLOUD_SYNC"


class TestSyncSnapshots:
    def test_snapshots(self):
        result = _invoke(["sync", "snapshots"], _not_configured())
        assert result.exit_code == 1
        assert "no Cloud Sync" in json.loads(result.output)["error"]


class TestSyncDownload:
    def test_download_with_confirm(self):
        captured = {}
        result = _invoke(["sync", "download", "--confirm"], _not_configured(captured))
        assert result.exit_code == 1
        assert captured["params"]["confirm"] == "true"


class TestSyncRestore:
    def test_restore(self):
        captured = {}
        result = _invoke(["sync", "restore", "snap-1", "--confirm"], _not_configured(captured))
        assert result.exit_code == 1
        assert captured["params"]["confirm"] == "true"
