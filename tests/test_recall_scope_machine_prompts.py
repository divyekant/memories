"""Finding 17, parts 2 and 3 (approved 2026-12-03).

Part 2: a prompt that no person typed (a task notification, a message from
another agent session) gets no pointer frame and no full mandate.
Part 3: the hooks search all projects only when MEMORIES_RECALL_ALL_PROJECTS
is on, or when the hook has no project name.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from tests.test_claude_memory_hooks import CODEX_HOOKS_DIR, HOOKS_DIR, _run_hook

COPIES = [pytest.param(HOOKS_DIR, id="claude-code"), pytest.param(CODEX_HOOKS_DIR, id="codex")]

OTHER = {"id": 9, "source": "claude-code/other-project", "text": "Other project fact about port 7000.", "similarity": 0.9}
OWN = {"id": 7, "source": "claude-code/memories", "text": "Own project fact about the release gate.", "similarity": 0.9}


def _responses() -> list[dict[str, object]]:
    return [
        {"url_suffix": "/search", "source_prefix": "", "response": {"results": [OTHER], "count": 1}},
        {"url_suffix": "/search", "source_prefix": "claude-code/memories", "response": {"results": [OWN], "count": 1}},
    ]


def _ctx(result) -> str:
    assert result.returncode == 0, result.stderr
    if not result.stdout.strip():
        return ""
    return json.loads(result.stdout)["hookSpecificOutput"]["additionalContext"]


TASK_NOTE = (
    "<task-notification>\n<task-id>b1x</task-id>\n<status>completed</status>\n"
    "<summary>Background command \"compare with the previous run of the release gate\" completed</summary>\n"
    "</task-notification>"
)
AGENT_NOTE = (
    "Another Claude session sent a message:\n<agent-message from=\"a1\">\n"
    "  Report: the previous release gate run was blocked by the parity step.\n</agent-message>"
)
PERSON = "What did the previous release gate run show? It was blocked earlier."


@pytest.mark.parametrize("hooks", COPIES)
@pytest.mark.parametrize("prompt", [TASK_NOTE, AGENT_NOTE, "[SYSTEM NOTIFICATION - NOT USER INPUT]\n" + TASK_NOTE])
def test_machine_prompt_gets_no_pointer_frame_or_mandate(hooks: Path, prompt: str, tmp_path: Path) -> None:
    payload = {"cwd": "/Users/example/memories", "prompt": prompt, "session_id": "s1"}
    ctx = _ctx(_run_hook(hooks / "memory-query.sh", tmp_path, payload, _responses())[0])
    assert "MUST call memory_search" not in ctx
    assert "MANDATORY FIRST ACTION" not in ctx
    assert "candidate memory from" not in ctx


@pytest.mark.parametrize("hooks", COPIES)
def test_person_prompt_with_the_same_words_keeps_the_frame(hooks: Path, tmp_path: Path) -> None:
    payload = {"cwd": "/Users/example/memories", "prompt": PERSON, "session_id": "s1"}
    ctx = _ctx(_run_hook(hooks / "memory-query.sh", tmp_path, payload, _responses())[0])
    assert "MUST call memory_search" in ctx
    assert "candidate memory from claude-code/memories" in ctx


@pytest.mark.parametrize("hooks", COPIES)
def test_relay_with_a_person_message_is_a_person_prompt(hooks: Path, tmp_path: Path) -> None:
    prompt = (
        '<relay from="thread" session="x">\n  <cited author="user">' + PERSON + "</cited>\n"
        "  <note>Please pick this up.</note>\n</relay>"
    )
    payload = {"cwd": "/Users/example/memories", "prompt": prompt, "session_id": "s1"}
    ctx = _ctx(_run_hook(hooks / "memory-query.sh", tmp_path, payload, _responses())[0])
    assert "MUST call memory_search" in ctx


PLAIN = "Explain how the parser handles the config file and the cache folder."


@pytest.mark.parametrize("hooks", COPIES)
def test_named_project_gets_no_other_project_results_by_default(hooks: Path, tmp_path: Path) -> None:
    payload = {"cwd": "/Users/example/memories", "prompt": PLAIN, "session_id": "s1"}
    result, calls, _ = _run_hook(hooks / "memory-query.sh", tmp_path, payload, _responses())
    ctx = _ctx(result)
    assert "Other project fact" not in ctx
    assert "Own project fact" in ctx
    assert not [c for c in calls if '"source_prefix":""' in json.dumps(c, separators=(",", ":"))]


@pytest.mark.parametrize("hooks", COPIES)
def test_setting_brings_other_project_results_back(hooks: Path, tmp_path: Path) -> None:
    payload = {"cwd": "/Users/example/memories", "prompt": PLAIN, "session_id": "s1"}
    result, _, _ = _run_hook(
        hooks / "memory-query.sh", tmp_path, payload, _responses(), extra_env={"MEMORIES_RECALL_ALL_PROJECTS": "1"}
    )
    assert "Other project fact" in _ctx(result)


@pytest.mark.parametrize("hooks", COPIES)
def test_no_project_name_keeps_the_search_of_all_projects(hooks: Path, tmp_path: Path) -> None:
    payload = {"cwd": "/", "prompt": PLAIN, "session_id": "s1"}
    result, _, _ = _run_hook(hooks / "memory-query.sh", tmp_path, payload, _responses())
    assert "Other project fact" in _ctx(result)


@pytest.mark.parametrize("hooks", COPIES)
def test_session_start_fallback_stays_in_the_project_by_default(hooks: Path, tmp_path: Path) -> None:
    responses = [{"url_suffix": "/search", "source_prefix": "", "response": {"results": [OTHER], "count": 1}}]
    payload = {"cwd": "/Users/example/memories", "session_id": "s1", "source": "startup"}
    result, _, _ = _run_hook(hooks / "memory-recall.sh", tmp_path, payload, responses)
    out = result.stdout
    assert "claude-code/other-project" not in out
    result, _, _ = _run_hook(
        hooks / "memory-recall.sh", tmp_path / "on", payload, responses, extra_env={"MEMORIES_RECALL_ALL_PROJECTS": "1"}
    )
    assert "claude-code/other-project" in result.stdout
    text = " ".join(json.loads(result.stdout)["hookSpecificOutput"]["additionalContext"].split())
    assert "source prefix of that project" in text
