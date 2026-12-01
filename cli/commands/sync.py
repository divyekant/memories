"""Sync CLI commands -- status, upload, download, snapshots, restore.

The v6 server has no Cloud Sync: each sync route answers "not configured".
The commands stay, and say so clearly.
"""

import functools

import click

from cli import app, pass_ctx
from cli.client import CliRequestError
from cli.commands.core import handle_errors

NO_CLOUD_SYNC = ("This server has no Cloud Sync. Memories v6 does not include "
                 "Cloud Sync. Use 'memories backup' or 'memories export' for copies.")


def no_cloud_sync(fn):
    """Show NO_CLOUD_SYNC when the server answers 'Cloud sync not configured'."""

    @functools.wraps(fn)
    def wrapper(ctx, *args, **kwargs):
        try:
            return fn(ctx, *args, **kwargs)
        except CliRequestError as exc:
            if exc.status != 400 or "not configured" not in str(exc.detail):
                raise
            ctx.fmt.echo_error(NO_CLOUD_SYNC, "NO_CLOUD_SYNC")
            raise SystemExit(1)

    return wrapper


@app.group()
def sync():
    """Cloud Sync operations (the v6 server has no Cloud Sync)."""


@sync.command("status")
@pass_ctx
@handle_errors
def sync_status(ctx):
    """Show sync status."""
    data = ctx.client.sync_status()

    def human(d):
        if not d.get("enabled", False):
            click.echo(NO_CLOUD_SYNC)
            return
        click.echo("Sync enabled: True")
        for key in ("latest_remote", "latest_local", "remote_count", "local_count"):
            if d.get(key) is not None:
                click.echo(f"{key}: {d[key]}")

    ctx.fmt.echo(data, human)


@sync.command("upload")
@pass_ctx
@handle_errors
@no_cloud_sync
def sync_upload(ctx):
    """Upload local data to remote."""
    data = ctx.client.sync_upload()
    ctx.fmt.echo(data, lambda d: click.secho(d.get("message", "Upload complete"), fg="green"))


@sync.command("download")
@click.option("--backup-name", default=None, help="Specific backup to download")
@click.option("--confirm", is_flag=True, help="Confirm destructive download")
@pass_ctx
@handle_errors
@no_cloud_sync
def sync_download(ctx, backup_name, confirm):
    """Download remote data to local."""
    data = ctx.client.sync_download(backup_name, confirm)
    ctx.fmt.echo(data, lambda d: click.secho(d.get("message", "Download complete"), fg="green"))


@sync.command("snapshots")
@pass_ctx
@handle_errors
@no_cloud_sync
def sync_snapshots(ctx):
    """List remote snapshots."""
    data = ctx.client.sync_snapshots()

    def human(d):
        snapshots = d.get("snapshots", [])
        if not snapshots:
            click.echo("No snapshots found.")
            return
        for s in snapshots:
            click.echo(f"  {s if isinstance(s, str) else s.get('name', '?')}")

    ctx.fmt.echo(data, human)


@sync.command("restore")
@click.argument("name")
@click.option("--confirm", is_flag=True, help="Confirm destructive restore")
@pass_ctx
@handle_errors
@no_cloud_sync
def sync_restore(ctx, name, confirm):
    """Restore from a remote snapshot."""
    data = ctx.client.sync_restore(name, confirm)
    ctx.fmt.echo(data, lambda d: click.secho(d.get("message", "Restore complete"), fg="green"))
