"""Worktree-aware project resolution in hook _lib.sh.

Git worktree sessions (e.g. Claude Code's .claude/worktrees/<name>) must
resolve PROJECT to the main repo's directory name, not the worktree dir —
otherwise every worktree session scopes recall/capture to a throwaway name
like `infallible-elion-cdc047` and is memory-blind.
"""

import subprocess
import json
import os
import re
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
LIBS = [
    REPO_ROOT / "mcp-server" / "assets" / "claude-code" / "hooks" / "_lib.sh",
    REPO_ROOT / "mcp-server" / "assets" / "codex" / "hooks" / "_lib.sh",
]


def _resolve(lib: Path, cwd: str) -> str:
    out = subprocess.run(
        ["bash", "-c", f'source "{lib}" 2>/dev/null; _memories_resolve_project "$1"', "_", cwd],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert out.returncode == 0, out.stderr
    return out.stdout.strip()


def _project_context(lib: Path, cwd: str, *, env: dict[str, str] | None = None) -> dict[str, object]:
    full_env = {**os.environ, **(env or {})}
    out = subprocess.run(
        ["bash", "-c", f'source "{lib}" 2>/dev/null; _memories_project_context "$1"', "_", cwd],
        capture_output=True,
        text=True,
        env=full_env,
        timeout=30,
    )
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


def _fake_curl(bin_dir: Path) -> None:
    script = bin_dir / "curl"
    script.write_text(
        "#!/usr/bin/env bash\n"
        "if [ -n \"${FAKE_CURL_MARKER:-}\" ]; then : > \"$FAKE_CURL_MARKER\"; fi\n"
        "printf '%s\\n200' \"$FAKE_ME_RESPONSE\"\n"
    )
    script.chmod(0o755)


@pytest.fixture()
def project_declarations() -> dict[str, str]:
    return {
        "valid": "project_id: shared-demo\nshared_memory: true\n",
        "shadow": "project_id: shared-demo\nshared_memory: true\npromotion:\n  mode: shadow\n",
        "missing": "project_id: shared-demo\n",
        "malformed": "project_id: [shared-demo\nshared_memory: true\n",
        "unknown": "project_id: shared-demo\nshared_memory: true\npromotion: true\n",
        "unknown_nested": "project_id: shared-demo\nshared_memory: true\npromotion:\n  mode: shadow\n  future: true\n",
        "unsupported_mode": "project_id: shared-demo\nshared_memory: true\npromotion:\n  mode: someday\n",
        "false": "project_id: shared-demo\nshared_memory: false\n",
        "invalid_slug": "project_id: Shared Demo\nshared_memory: true\n",
        "hash_without_comment_separator": "project_id: shared-demo#suffix\nshared_memory: true\n",
    }


def _git(args: list[str], cwd: Path) -> None:
    subprocess.run(
        ["git", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
        env={
            "PATH": "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin",
            "HOME": str(cwd),
            "GIT_AUTHOR_NAME": "t",
            "GIT_AUTHOR_EMAIL": "t@t",
            "GIT_COMMITTER_NAME": "t",
            "GIT_COMMITTER_EMAIL": "t@t",
        },
    )


@pytest.fixture(autouse=True)
def trusted_test_projects(tmp_path: Path) -> None:
    """Act as a user who trusts the project folders of the fixtures."""
    config = tmp_path / "home" / ".config" / "memories"
    config.mkdir(parents=True)
    repo = tmp_path / "myproj"
    (config / "trusted-projects").write_text(f"{repo}\n{repo / '.claude' / 'worktrees' / 'whimsical-name-abc123'}\n")


@pytest.fixture()
def repo_with_worktree(tmp_path: Path) -> dict:
    repo = tmp_path / "myproj"
    repo.mkdir()
    _git(["init", "-q"], repo)
    (repo / "f.txt").write_text("x")
    _git(["add", "f.txt"], repo)
    _git(["commit", "-qm", "init"], repo)
    wt = repo / ".claude" / "worktrees" / "whimsical-name-abc123"
    wt.parent.mkdir(parents=True)
    _git(["worktree", "add", "-q", "-b", "wt-branch", str(wt)], repo)
    sub = repo / "subdir"
    sub.mkdir()
    plain = tmp_path / "plaindir"
    plain.mkdir()
    return {"repo": repo, "worktree": wt, "subdir": sub, "plain": plain}


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
def test_worktree_resolves_to_main_repo_name(lib: Path, repo_with_worktree: dict) -> None:
    assert _resolve(lib, str(repo_with_worktree["worktree"])) == "myproj"


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
def test_repo_root_resolves_to_own_name(lib: Path, repo_with_worktree: dict) -> None:
    assert _resolve(lib, str(repo_with_worktree["repo"])) == "myproj"


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
def test_repo_subdir_resolves_to_repo_name(lib: Path, repo_with_worktree: dict) -> None:
    assert _resolve(lib, str(repo_with_worktree["subdir"])) == "myproj"


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
def test_non_git_dir_resolves_to_basename(lib: Path, repo_with_worktree: dict) -> None:
    assert _resolve(lib, str(repo_with_worktree["plain"])) == "plaindir"


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
def test_empty_cwd_is_unscoped(lib: Path) -> None:
    assert _resolve(lib, "") == "_unscoped"


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
@pytest.mark.parametrize("fixture_name", ["valid", "shadow", "missing", "malformed", "unknown", "unknown_nested", "unsupported_mode", "false", "invalid_slug", "hash_without_comment_separator"])
def test_project_declaration_fixtures_are_strict(
    lib: Path,
    fixture_name: str,
    project_declarations: dict[str, str],
    repo_with_worktree: dict,
) -> None:
    memories_dir = repo_with_worktree["repo"] / ".memories"
    memories_dir.mkdir(exist_ok=True)
    (memories_dir / "project.yaml").write_text(project_declarations[fixture_name])
    context = _project_context(
        lib,
        str(repo_with_worktree["repo"]),
        env={"MEMORIES_URL": "", "MEMORIES_API_KEY": ""},
    )
    assert context["active"] is False
    if fixture_name in {"valid", "shadow"}:
        # A valid declaration still fails closed without an authenticated
        # managed principal; the declaration itself must not grant access.
        assert context["reason"] in {"no_backends", "missing_principal", "principal_unreachable"}
    elif fixture_name == "hash_without_comment_separator":
        assert context["reason"] == "invalid_project_id"
    else:
        assert context["reason"] in {
            "missing_field",
            "malformed",
            "unknown_field",
            "promotion_not_mapping",
            "unsupported_promotion_mode",
            "shared_memory_not_true",
            "invalid_project_id",
        }


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
def test_project_declaration_in_worktree_uses_main_repository_boundary(
    lib: Path,
    repo_with_worktree: dict,
    tmp_path: Path,
) -> None:
    memories_dir = repo_with_worktree["repo"] / ".memories"
    memories_dir.mkdir(exist_ok=True)
    (memories_dir / "project.yaml").write_text(
        "project_id: shared-demo\nshared_memory: true\npromotion:\n  mode: shadow\n"
    )
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    _fake_curl(bin_dir)
    context = _project_context(
        lib,
        str(repo_with_worktree["worktree"]),
        env={
            "MEMORIES_URL": "http://backend.test",
            "MEMORIES_API_KEY": "secret",
            "FAKE_ME_RESPONSE": json.dumps({"type": "managed", "principal_id": "alice"}),
            "PATH": f"{bin_dir}:{os.environ.get('PATH', '')}",
        },
    )
    assert context["active"] is True
    assert context["reason"] == "active"
    assert context["project_id"] == "shared-demo"
    assert context["principal_id"] == "alice"
    assert context["promotion_mode"] == "shadow"
    assert re.fullmatch(r"[0-9a-f]{64}", str(context["declaration_fingerprint"]))


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
def test_project_context_binds_to_the_same_worktree_backend_as_normal_routing(
    lib: Path,
    repo_with_worktree: dict,
    tmp_path: Path,
) -> None:
    """A worktree-specific backend must be used for both /me and searches.

    The declaration remains authoritative at the main repository boundary,
    while backend selection follows the hook's real cwd routing.  A strict
    project preflight that probes the main-root URL would authenticate one
    host and then issue memory requests to another host.
    """
    repo = repo_with_worktree["repo"]
    worktree = repo_with_worktree["worktree"]
    memories_dir = repo / ".memories"
    memories_dir.mkdir(exist_ok=True)
    (memories_dir / "project.yaml").write_text(
        "project_id: shared-demo\nshared_memory: true\n"
    )
    (memories_dir / "backends.yaml").write_text(
        "backends:\n"
        "  main:\n"
        "    url: http://main-backend.test\n"
        "    api_key: main-secret\n"
    )
    worktree_memories = worktree / ".memories"
    worktree_memories.mkdir(exist_ok=True)
    (worktree_memories / "backends.yaml").write_text(
        "backends:\n"
        "  worktree:\n"
        "    url: http://worktree-backend.test\n"
        "    api_key: worktree-secret\n"
    )

    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    curl_log = tmp_path / "curl.log"
    curl = bin_dir / "curl"
    curl.write_text(
        "#!/usr/bin/env bash\n"
        "printf '%s\\n' \"$*\" >> \"$FAKE_CURL_LOG\"\n"
        "printf '%s\\n200' '{\"type\":\"managed\",\"principal_id\":\"alice\",\"prefixes\":[\"project/shared-demo\"]}'\n"
    )
    curl.chmod(0o755)
    env = {
        **os.environ,
        "HOME": str(tmp_path / "home"),
        "MEMORIES_URL": "",
        "MEMORIES_API_KEY": "",
        "MEMORIES_BACKENDS_FILE": "",
        "CLAUDE_PROJECT_DIR": "",
        "FAKE_CURL_LOG": str(curl_log),
        "PATH": f"{bin_dir}:{os.environ.get('PATH', '')}",
    }
    command = (
        'source "$1" 2>/dev/null; '
        'CWD="$2"; '
        'context=$(_memories_project_context "$CWD"); '
        'normal=$(_get_backends_for_op search); '
        'jq -nc --argjson context "$context" --argjson normal "$normal" '
        "'{context:$context,normal:$normal}'"
    )
    result = subprocess.run(
        ["bash", "-c", command, "_", str(lib), str(worktree)],
        capture_output=True,
        text=True,
        env=env,
        timeout=30,
    )
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    context = payload["context"]
    assert context["active"] is True
    assert context["backend_url"] == "http://worktree-backend.test"
    assert context["config_origin"] == str(worktree_memories / "backends.yaml")
    assert len(payload["normal"]) == 1
    assert {
        key: payload["normal"][0][key]
        for key in ("name", "url", "api_key", "scenario")
    } == {
        "name": "worktree",
        "url": "http://worktree-backend.test",
        "api_key": "worktree-secret",
        "scenario": "",
    }
    assert "http://worktree-backend.test/api/keys/me" in curl_log.read_text()
    assert "http://main-backend.test/api/keys/me" not in curl_log.read_text()


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
def test_project_context_accepts_quoted_and_commented_backend_scalars(
    lib: Path,
    repo_with_worktree: dict,
    tmp_path: Path,
) -> None:
    repo = repo_with_worktree["repo"]
    memories_dir = repo / ".memories"
    memories_dir.mkdir(exist_ok=True)
    (memories_dir / "project.yaml").write_text(
        "project_id: shared-demo\nshared_memory: true\n"
    )
    (memories_dir / "backends.yaml").write_text(
        "backends:\n"
        "  shared:\n"
        '    url: "http://backend.test" # shared host\n'
        "    api_key: 'secret' # managed key\n"
    )

    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    curl_log = tmp_path / "curl.log"
    curl = bin_dir / "curl"
    curl.write_text(
        "#!/usr/bin/env bash\n"
        'printf \'%s\\n\' "$*" >> "$FAKE_CURL_LOG"\n'
        "printf '%s\\n200' '{\"type\":\"managed\",\"principal_id\":\"alice\"}'\n"
    )
    curl.chmod(0o755)
    context = _project_context(
        lib,
        str(repo),
        env={
            "HOME": str(tmp_path / "home"),
            "MEMORIES_URL": "",
            "MEMORIES_API_KEY": "",
            "MEMORIES_BACKENDS_FILE": "",
            "FAKE_CURL_LOG": str(curl_log),
            "PATH": f"{bin_dir}:{os.environ.get('PATH', '')}",
        },
    )

    assert context["active"] is True
    assert context["backend_url"] == "http://backend.test"
    call = curl_log.read_text()
    assert "http://backend.test/api/keys/me" in call
    assert '"http://backend.test"' not in call
    assert "# shared host" not in call


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
@pytest.mark.parametrize(
    ("identity", "reason"),
    [
        ({}, "invalid_principal_type"),
        ({"type": "unknown", "principal_id": "alice"}, "invalid_principal_type"),
        ({"type": "env"}, "env_principal"),
        ({"type": "none"}, "env_principal"),
    ],
)
def test_project_context_requires_managed_principal(
    lib: Path,
    identity: dict[str, str],
    reason: str,
    repo_with_worktree: dict,
    tmp_path: Path,
) -> None:
    memories_dir = repo_with_worktree["repo"] / ".memories"
    memories_dir.mkdir(exist_ok=True)
    (memories_dir / "project.yaml").write_text("project_id: shared-demo\nshared_memory: true\n")
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    _fake_curl(bin_dir)
    context = _project_context(
        lib,
        str(repo_with_worktree["repo"]),
        env={
            "HOME": str(tmp_path / "home"),
            "MEMORIES_URL": "http://backend.test",
            "MEMORIES_API_KEY": "secret",
            "FAKE_ME_RESPONSE": json.dumps(identity),
            "PATH": f"{bin_dir}:{os.environ.get('PATH', '')}",
        },
    )
    assert context["active"] is False
    assert context["reason"] == reason


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
@pytest.mark.parametrize(
    ("name", "backend_yaml", "reason"),
    [
        ("missing", None, "no_backends"),
        ("malformed", "backends: [\n", "backend_config_invalid"),
        ("non_object", "true\n", "backend_config_invalid"),
        (
            "sequence_after_backend",
            "backends:\n  shared:\n    url: http://backend.test\n  - invalid\n",
            "backend_config_invalid",
        ),
    ],
)
def test_project_context_rejects_missing_or_invalid_backend_config(
    lib: Path,
    name: str,
    backend_yaml: str | None,
    reason: str,
    repo_with_worktree: dict,
    tmp_path: Path,
) -> None:
    memories_dir = repo_with_worktree["repo"] / ".memories"
    memories_dir.mkdir(exist_ok=True)
    (memories_dir / "project.yaml").write_text("project_id: shared-demo\nshared_memory: true\n")
    if backend_yaml is not None:
        (memories_dir / "backends.yaml").write_text(backend_yaml)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    _fake_curl(bin_dir)
    marker = tmp_path / "curl-called"
    context = _project_context(
        lib,
        str(repo_with_worktree["repo"]),
        env={
            "HOME": str(tmp_path / "home"),
            "MEMORIES_URL": "",
            "MEMORIES_API_KEY": "",
            "MEMORIES_BACKENDS_FILE": "",
            "FAKE_ME_RESPONSE": json.dumps({"type": "managed", "principal_id": "alice"}),
            "FAKE_CURL_MARKER": str(marker),
            "PATH": f"{bin_dir}:{os.environ.get('PATH', '')}",
        },
    )
    assert context["active"] is False, name
    assert context["reason"] == reason, name
    assert not marker.exists(), name


# --- Finding 6: generic folder names and folders that hold repositories ---


def _resolve_with(lib: Path, cwd: str, transcript: str = "", fn: str = "_memories_resolve_project", env: dict[str, str] | None = None) -> str:
    out = subprocess.run(
        ["bash", "-c", f'source "{lib}" 2>/dev/null; {fn} "$1" "$2"', "_", cwd, transcript],
        capture_output=True,
        text=True,
        env={**{k: v for k, v in os.environ.items() if k != "MEMORIES_PROJECT"}, **(env or {})},
        timeout=30,
    )
    assert out.returncode == 0, out.stderr
    return out.stdout.strip()


def _init_repo(path: Path) -> Path:
    path.mkdir(parents=True)
    _git(["init", "-q"], path)
    return path


def _transcript(tmp_path: Path, paths: list[str]) -> str:
    lines = [json.dumps({"type": "user", "message": {"role": "user", "content": "fix it"}})]
    for p in paths:
        lines.append(json.dumps({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "tool_use", "name": "Edit", "input": {"file_path": p}}]}}))
    t = tmp_path / "t.jsonl"
    t.write_text("\n".join(lines) + "\n")
    return str(t)


@pytest.fixture()
def cloud_home(tmp_path: Path) -> Path:
    home = tmp_path / "user"
    home.mkdir()
    for name in ["memories", "projectstarter", "claude-cloud-setup", "memories-site", "dk-marketplace"]:
        _init_repo(home / name)
    return home


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
def test_explicit_env_wins(lib: Path, cloud_home: Path) -> None:
    assert _resolve_with(lib, str(cloud_home), env={"MEMORIES_PROJECT": "chosen"}) == "chosen"


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
def test_cloud_folder_with_one_repo(lib: Path, tmp_path: Path) -> None:
    home = tmp_path / "user"
    _init_repo(home / "memories")
    (home / "notes").mkdir()
    assert _resolve_with(lib, str(home)) == "memories"


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
def test_cloud_folder_with_five_repos_uses_touched_repo(lib: Path, tmp_path: Path, cloud_home: Path) -> None:
    t = _transcript(tmp_path, [f"{cloud_home}/memories-site/src/a.ts", f"{cloud_home}/memories/app.py",
                               f"{cloud_home}/memories-site/src/b.ts"])
    assert _resolve_with(lib, str(cloud_home), t) == "memories-site"


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
def test_cloud_folder_with_five_repos_and_no_hint_is_unscoped(lib: Path, tmp_path: Path, cloud_home: Path) -> None:
    assert _resolve_with(lib, str(cloud_home)) == "_unscoped"
    assert _resolve_with(lib, str(cloud_home), _transcript(tmp_path, ["/etc/hosts"])) == "_unscoped"


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
def test_cloud_folder_with_five_repos_recalls_all(lib: Path, cloud_home: Path) -> None:
    out = _resolve_with(lib, str(cloud_home), fn="_memories_resolve_projects").split("\n")
    assert sorted(out) == sorted(["memories", "projectstarter", "claude-cloud-setup", "memories-site", "dk-marketplace"])


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
def test_recall_list_is_the_single_project_when_known(lib: Path, repo_with_worktree: dict) -> None:
    assert _resolve_with(lib, str(repo_with_worktree["worktree"]), fn="_memories_resolve_projects") == "myproj"


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
def test_projects_folder_uses_touched_repo(lib: Path, tmp_path: Path) -> None:
    projects = tmp_path / "projects"
    for name in ["fplguru", "memories", "iris"]:
        _init_repo(projects / name)
    assert _resolve_with(lib, str(projects)) == "_unscoped"
    assert _resolve_with(lib, str(projects), _transcript(tmp_path, [f"{projects}/iris/x.py"])) == "iris"


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
@pytest.mark.parametrize("name", ["user", "projects", "home", "root", "tmp", "src", "LOGIN"])
def test_generic_names_are_refused(lib: Path, tmp_path: Path, name: str) -> None:
    if name == "LOGIN":
        name = subprocess.run(["id", "-un"], capture_output=True, text=True).stdout.strip()
    d = tmp_path / "g" / name
    d.mkdir(parents=True)
    assert _resolve_with(lib, str(d)) == "_unscoped"


@pytest.mark.parametrize("lib", LIBS, ids=["claude-code-lib", "codex-lib"])
def test_removed_worktree_resolves_to_repo_from_path(lib: Path, tmp_path: Path) -> None:
    gone = tmp_path / "myproj" / ".claude" / "worktrees" / "agitated-greider-f59d06" / "sub"
    assert _resolve_with(lib, str(gone)) == "myproj"


def test_every_hook_uses_the_resolver() -> None:
    hooks = [p for lib in LIBS for p in lib.parent.glob("memory-*.sh")]
    for hook in hooks:
        text = hook.read_text()
        for line in text.splitlines():
            if line.startswith("PROJECT="):
                assert "_memories_resolve_project" in line, f"{hook.name}: {line}"
                assert "|| basename" not in line, f"{hook.name}: {line}"
