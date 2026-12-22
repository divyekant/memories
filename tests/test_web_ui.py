"""Tests for browser UI routes and static assets."""

import json
import os
import re
import shutil
import subprocess
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
WEBUI = ROOT / "webui"
UI_MODULES = sorted(p.name for p in WEBUI.glob("*.js"))

needs_node = pytest.mark.skipif(shutil.which("node") is None, reason="needs node")


@pytest.fixture
def client():
    with patch.dict(os.environ, {"API_KEY": "test-key", "EXTRACT_PROVIDER": ""}):
        import importlib
        import app as app_module

        importlib.reload(app_module)

        mock_engine = MagicMock()
        mock_engine.stats_light.return_value = {"total_memories": 5}
        mock_engine.stats.return_value = {"total_memories": 5}
        app_module.memory = mock_engine

        yield TestClient(app_module.app)


def _source(*names):
    return "\n".join((WEBUI / name).read_text() for name in names or UI_MODULES)


def _node(tmp_path, code):
    """Runs `code` with the UI modules in the same folder, and reads its JSON."""
    for name in UI_MODULES:
        # Node ignores ?v=, and .mjs needs no package.json.
        (tmp_path / name).write_text((WEBUI / name).read_text())
    (tmp_path / "package.json").write_text('{"type": "module"}')
    (tmp_path / "check.js").write_text(code)
    out = subprocess.run(
        ["node", "check.js"], cwd=tmp_path, capture_output=True, text=True, timeout=30
    )
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)


# -- The server gives the files ---------------------------------------------


def test_ui_page_is_served_without_api_key_header(client):
    response = client.get("/ui")
    assert response.status_code == 200
    assert "<title>Memories</title>" in response.text
    assert 'id="main"' in response.text


@pytest.mark.parametrize("name", [*UI_MODULES, "styles.css", "favicon.svg"])
def test_ui_static_assets_are_served(client, name):
    response = client.get(f"/ui/static/{name}")
    assert response.status_code == 200
    assert response.text == (WEBUI / name).read_text()


def test_modules_load_with_one_version(client):
    """A proxy can keep an old file. Each import has the same ?v= as the page."""
    versions = set(re.findall(r"/ui/static/[\w.]+\?v=(\d+)", client.get("/ui").text))
    imports = re.findall(r'from "\./([\w.]+)(?:\?v=(\d+))?"', _source())
    assert {name for name, _ in imports} <= set(UI_MODULES)
    versions |= {version for _, version in imports}
    assert len(versions) == 1 and "" not in versions


# -- Each option of the UI (docs/decisions/2026-12-22-web-ui-pages.md) -------


@pytest.mark.parametrize("name, text", [
    ("today", "Since yesterday"), ("memories", "Search"), ("monitor", "The server works"),
    ("maintain", "Nothing needs you now"), ("settings", "Access keys"),
])
def test_each_page_registers(name, text):
    source = _source(f"{name}.js")
    assert f'register("{name}"' in source
    assert text in source


@pytest.mark.parametrize("old", ["dashboard", "extractions", "performance", "health", "keys"])
def test_an_address_of_the_old_ui_opens_a_page(old):
    assert re.search(rf"\b{old}\b", _source("frame.js"))


OPTIONS = {
    "today.js": ["/changes", "/changes/projects", "/questions", "/undo", "/redo"],
    "memories.js": ["/memories", "/search", "archive", "pinned", "category", "order"],
    "memory.js": [
        "/memory/add", "/memory/merge", "/memory/extract", "/memory/extract/commit", "/memory/archive-batch",
        "/memory/delete-batch", "/link", "/links?include_incoming=true", "/search/explain", "/search/feedback",
        "/search/feedback/history", "/audit?resource_id=", "pinned", "archived", "metadata_patch",
    ],
    "monitor.js": [
        "/usage", "/metrics/history", "/metrics/activity", "/metrics/clients", "extraction-quality",
        "search-quality", "graph-search", "temporal-search", "/ratings",
    ],
    "maintain.js": [
        "/memory/deduplicate", "/maintenance/prune", "/metrics/stale-memories", "/metrics/problem-queries",
        "/backup", "/backups", "/restore", "/export",
    ],
    "settings.js": ["/api/keys", "/extract/status", "/health", "/stats"],
}  # fmt: skip


@pytest.mark.parametrize("module", OPTIONS)
def test_no_option_is_lost(module):
    """The UI for a person has all that the pages before it had, and more."""
    missing = [part for part in OPTIONS[module] if part not in _source(module)]
    if module == "monitor.js":
        missing = [part for part in missing if part.rsplit("/")[-1] not in _source(module)]
    assert not missing


def test_each_route_is_in_the_api_documentation():
    """A path that the UI calls has a row in docs/api.md."""

    def shape(path):
        path = re.sub(r"\$\{[^}]*\}+|\{[^}]*\}", "{}", path.split("?")[0])
        return path.rstrip("/")

    documented = {
        shape(m) for m in re.findall(r"(?:GET|POST|PATCH|DELETE|PUT) (/[\w/{}.-]*)", (ROOT / "docs/api.md").read_text())
    }
    called = {shape(m) for m in re.findall(r"[\"`](/[a-z][^\"`\s]*)[\"`]", _source())}
    called.discard("/metrics/{}")  # the names are in OPTIONS
    assert called and not sorted(called - documented)


def test_a_conflict_never_deletes():
    """The memory that loses goes to the archive, so a person can bring it back."""
    source = _source("maintain.js")
    assert not re.search(r"import \{[^}]*\bremove\b[^}]*\} from \"\./api", source)
    assert "delete-batch" not in source


def test_a_delete_of_a_person_also_removes_the_kept_text():
    """The history keeps texts for some days. "Delete" in the UI leaves nothing."""
    assert "purge" in _source("memory.js")


def test_index_rebuild_is_not_offered():
    """POST /index/build does no work in v6, and replaced the whole store in v5."""
    assert "/index/build" not in _source()


@pytest.mark.parametrize("name", UI_MODULES)
def test_no_browser_dialogs(name):
    assert not re.search(r"(?<![\w.])(?:confirm|alert|prompt)\(", _source(name))


# -- Text of a memory is data ---------------------------------------------------


def test_only_the_partial_redraw_writes_html():
    """morph.js takes `Html`. No other module writes a string into the page."""
    for name in UI_MODULES:
        if name != "morph.js":
            assert not re.search(r"\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write", _source(name)), name


@needs_node
def test_templates_escape_each_value(tmp_path):
    out = _node(tmp_path, """
        import { html, rich, attrs, raw } from "./utils.js";
        const bad = `<img src=x onerror="a('b')">`;
        console.log(JSON.stringify([
          String(html`<p title="${bad}">${bad}${[bad]}${null}${false}</p>`), String(rich(`${bad} \\`<b>\\``)),
          String(attrs({ disabled: false, checked: true, title: null, value: 0, alt: bad })), String(html`${raw("<i>")}`),
        ]));
    """)
    safe = "&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;"
    assert out == [
        f'<p title="{safe}">{safe}{safe}</p>',
        f"{safe} <code>&lt;b&gt;</code>",
        f' checked value="0" alt="{safe}"',
        "<i>",
    ]


@needs_node
def test_the_difference_of_two_texts(tmp_path):
    out = _node(tmp_path, """
        import { diff } from "./utils.js";
        console.log(JSON.stringify([
          diff("The port is 8900 now", "The port is 9000 now"), diff("Red lamp", "The kitchen door is open"), diff(null, "New"),
        ]));
    """)
    assert out == [
        [{"same": "The port is "}, {"old": "8900 ", "now": "9000 "}, {"same": "now"}],
        [{"old": "Red lamp", "now": "The kitchen door is open"}],
        [{"old": "", "now": "New"}],
    ]


@needs_node
def test_numbers_and_sources_in_words(tmp_path):
    out = _node(tmp_path, """
        import { some, percent, millis, megabytes, duration, thousands } from "./utils.js";
        import { projectOf, toolOf, toolName } from "./parts.js";
        console.log(JSON.stringify([
          some(1, "memory", "memories"), some(104233, "memory", "memories"), percent(1, 3), percent(1, 0), millis(8.25), millis(1840),
          megabytes(2048), duration(7300), thousands(1234567), projectOf("claude-code/shop/web"), projectOf("notes"), toolOf("codex/api"), toolName("claude-code"),
        ]));
    """)
    assert out == [
        "1 memory", "104,233 memories", "33%", "0%", "8.3 ms", "1.8 s",
        "2 MB", "2 hours", "1.2M", "shop/web", "notes", "codex", "Claude Code",
    ]  # fmt: skip


# -- Visual design rules (docs/decisions/2026-12-22-web-ui-pages.md) ----------


def _css():
    return (WEBUI / "styles.css").read_text()


def _tokens():
    block = re.search(r":root\s*\{(.*?)\n\}", _css(), re.DOTALL).group(1)
    return dict(re.findall(r"(--[\w-]+):\s*([^;]+);", block))


def _arguments(text):
    """The arguments of a CSS function, split at the commas of the first level."""
    out, depth = [""], 0
    for c in text:
        depth += (c == "(") - (c == ")")
        if c == "," and not depth:
            out.append("")
        else:
            out[-1] += c
    return [a.strip() for a in out]


def _color(value, theme, tokens):
    """RGB of a hex value, var(), light-dark() or color-mix(in srgb, a p%, b)."""
    value = " ".join(value.split())
    if value == "white":
        return (255, 255, 255)
    if value.startswith("#"):
        return tuple(int(value[i : i + 2], 16) for i in (1, 3, 5))
    name, inner = re.fullmatch(r"([\w-]+)\((.*)\)", value).groups()
    if name == "var":
        return _color(tokens[inner], theme, tokens)
    if name == "light-dark":
        return _color(_arguments(inner)[theme == "dark"], theme, tokens)
    assert name == "color-mix", value
    space, first, second = _arguments(inner)
    assert space == "in srgb"
    first, share = re.fullmatch(r"(.+) (\d+)%", first).groups()
    p = int(share) / 100
    a, b = _color(first, theme, tokens), _color(second, theme, tokens)
    return tuple(x * p + y * (1 - p) for x, y in zip(a, b))


def _contrast(a, b):
    def luminance(rgb):
        r, g, b = (
            c / 255 / 12.92 if c / 255 <= 0.03928 else ((c / 255 + 0.055) / 1.055) ** 2.4
            for c in rgb
        )
        return 0.2126 * r + 0.7152 * g + 0.0722 * b

    light, dark = sorted((luminance(a), luminance(b)), reverse=True)
    return (light + 0.05) / (dark + 0.05)


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_text_colors_have_enough_contrast(theme):
    tokens = _tokens()
    low = []
    pairs = [(t, s) for t in ("--ink", "--soft", "--press", "--bad") for s in ("--paper", "--raise", "--hover", "--tint")]
    for text, surface in [*pairs, ("--ink", "--mark"), ("--on-dark", "--dark")]:
        ratio = _contrast(*(_color(f"var({name})", theme, tokens) for name in (text, surface)))
        if ratio < 4.5:
            low.append(f"{text} on {surface} is {ratio:.2f}")
    assert not low


def test_at_most_12_colors_and_all_in_the_tokens():
    css = _css()
    end = css.index("\n}", css.index(":root"))
    assert len(set(re.findall(r"#[0-9a-f]{6}\b", css[:end]))) <= 12
    assert not re.findall(r"#[0-9a-fA-F]{3,8}\b(?=[^{}]*;)|(?:rgb|hsl)a?\(", css[end:])


def test_brand_fonts_load(client):
    link = re.search(r"https://fonts\.googleapis\.com/css2[^\"]+", client.get("/ui").text).group(0)
    assert re.findall(r"family=(\w+)", link) == ["Inter", "Philosopher"]
    assert "--say: Philosopher" in _css() and "--text: Inter" in _css()


def test_no_small_text_and_no_capital_labels():
    css = _css()
    assert "text-transform: uppercase" not in css
    sizes = re.findall(r"font(?:-size)?:[^;]*?([\d.]+)px", css)
    assert len(sizes) > 10
    assert min(map(float, sizes)) >= 13


@pytest.mark.parametrize("name", UI_MODULES)
def test_icons_are_drawings_and_not_glyphs(name):
    # Arrows, symbols, dingbats and emoji, as characters or as \\u escapes.
    source = _source(name)
    glyphs = re.findall(r"[\u2190-\u21ff\u2300-\u27bf\U0001f000-\U0001faff]", source)
    escapes = re.findall(r"\\u(?:2[1-7][0-9a-fA-F]{2}|[dD]8[0-9a-fA-F]{2})", source)
    assert not glyphs and not escapes


def test_a_person_can_ask_for_less_motion():
    assert "prefers-reduced-motion" in _css()
