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


def test_ui_page_is_served_without_api_key_header(client):
    response = client.get("/ui")
    assert response.status_code == 200
    assert "<title>Memories</title>" in response.text
    assert "Dashboard" in response.text


def test_ui_static_assets_are_served(client):
    css_response = client.get("/ui/static/styles.css")
    js_response = client.get("/ui/static/app.js")

    assert css_response.status_code == 200
    assert "--color-primary" in css_response.text

    assert js_response.status_code == 200
    assert "loadMemories" in js_response.text
    assert "syncKeyStatus" in js_response.text
    assert "addEventListener(\"keydown\"" in js_response.text


def test_styles_contain_confidence_and_health_classes(client):
    css_response = client.get("/ui/static/styles.css")
    assert css_response.status_code == 200
    assert ".confidence-bar" in css_response.text
    assert ".feedback-btn" in css_response.text
    assert ".score-tooltip" in css_response.text
    assert ".conflict-card" in css_response.text
    assert ".figures" in css_response.text


def test_health_nav_item_exists(client):
    response = client.get("/ui")
    assert response.status_code == 200
    assert 'data-page="health"' in response.text
    assert "Health" in response.text


def test_app_js_has_health_page_title(client):
    js_response = client.get("/ui/static/app.js")
    assert js_response.status_code == 200
    assert "health:" in js_response.text


def test_dashboard_usage_supports_session_filter_and_keeps_unknown_sources_visible(client):
    js = client.get("/ui/static/app.js").text
    assert 'placeholder: "Session ID (optional)"' in js
    assert 'searchParams.set("session_id", sessionId)' in js
    assert '.filter(([s]) => s !== "(unknown)")' not in js
    assert "Top clients" in js
    assert "Invocation" in js


def test_app_js_has_confidence_and_link_helpers(client):
    js_response = client.get("/ui/static/app.js")
    text = js_response.text
    assert "confidenceColor" in text
    assert "confidenceBar" in text
    assert "linkTypeColor" in text


def test_app_js_has_detail_panel_enhancements(client):
    js_response = client.get("/ui/static/app.js")
    text = js_response.text
    assert "confidenceBar" in text
    assert "loadLinks" in text
    assert "conflict-badge" in text
    assert "/links" in text


def test_app_js_has_search_feedback_and_explain(client):
    js_response = client.get("/ui/static/app.js")
    text = js_response.text
    assert "feedback-btn" in text
    assert "/search/feedback" in text
    assert "/search/explain" in text
    assert "score-tooltip" in text


def test_app_js_has_health_page_renderer(client):
    js_response = client.get("/ui/static/app.js")
    text = js_response.text
    assert 'registerPage("health"' in text
    assert "/memory/conflicts" in text
    assert "/metrics/extraction-quality" in text or "extraction-quality" in text
    assert "/metrics/search-quality" in text or "search-quality" in text
    assert "Failed extractions" in text


def test_app_js_extractions_page_has_quality_badge(client):
    js_response = client.get("/ui/static/app.js")
    text = js_response.text
    assert "/metrics/extraction-quality" in text
    assert "Quality:" in text


# -- Behavioral coverage for v3 features ------------------------------------


def test_conflict_resolution_clears_metadata(client):
    """Keep A/B must PATCH surviving memory to clear conflicts_with after delete."""
    js = client.get("/ui/static/app.js").text
    # Both Keep A and Keep B paths should patch metadata_patch with conflicts_with: null
    assert js.count("metadata_patch") >= 3  # Keep A, Keep B, and Dismiss all clear it


def test_failures_figure_shows_admin_fallback(client):
    """Without an admin key, 'Failed extractions' says so and does not show 0."""
    js = client.get("/ui/static/app.js").text
    page = js[js.index('registerPage("health"'):]
    assert page.count('figure("Failed extractions"') == 2  # with totals, and without
    assert 'figure("Failed extractions", none(), "admin key needed")' in page


def test_links_include_incoming(client):
    """Linked memories should request include_incoming=true."""
    js = client.get("/ui/static/app.js").text
    assert "include_incoming=true" in js


def test_show_toast_accepts_action_param(client):
    """showToast should accept optional action object for undo buttons."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    assert "action" in js[js.index("function showToast"):js.index("function showToast") + 300]


def test_create_memory_button_exists(client):
    """Memories page JS should contain create memory button and modal."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    assert "showCreateMemoryModal" in js or "createMemoryModal" in js
    assert "+ Create" in js or "Create" in js


def test_create_memory_styles(client):
    """CSS should include create button and empty state styles."""
    resp = client.get("/ui/static/styles.css")
    css = resp.text
    assert ".btn-primary" in css
    assert ".empty-state" in css


def test_components_js_exports(client):
    """components.js should export all 7 reusable component functions."""
    resp = client.get("/ui/static/components.js")
    assert resp.status_code == 200
    js = resp.text
    for fn in [
        "editableField", "actionBadge", "approvalToggle",
        "bulkSelectMode", "memoryCard", "timelineEvent", "comparisonPanel",
    ]:
        assert f"export function {fn}" in js, f"Missing export: {fn}"


def test_inline_edit_in_detail_panel(client):
    """Detail panel should support inline editing via editableField."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    assert "editableField" in js
    assert "PATCH" in js


def test_pin_archive_controls(client):
    """Detail panel should have pin toggle and archive button."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    assert "pinned" in js
    assert "archived" in js


def test_enhanced_link_modal_search_results(client):
    """Link modal search results should show source, text preview, and confidence bar."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    # Search results in link modal should include confidence bar
    fn_start = js.index("function showAddLinkModal")
    modal_section = js[fn_start:fn_start + 2500]
    assert "confidenceBar" in modal_section


def test_bidirectional_link_display(client):
    """Linked memories should show direction indicators for outgoing vs incoming links."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    fn_start = js.index("function loadLinks")
    links_section = js[fn_start:fn_start + 4500]
    # Should display direction indicators
    assert "outgoing" in links_section
    assert "incoming" in links_section
    # Should group links and render with direction arrows
    assert "renderLinkGroup" in links_section
    assert "Outgoing" in links_section
    assert "Incoming" in links_section


def test_bulk_select_mode(client):
    """Memories page should support bulk select with action bar."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    assert "bulkSelectMode" in js
    assert "archive-batch" in js
    assert "delete-batch" in js


def test_bulk_select_toggle_button(client):
    """Memories page should have a Select toggle button in the toolbar."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    # Should have a bulk select toggle in the filter bar
    assert "bulkMode" in js or "bulk-select-toggle" in js
    # Should handle toggling between browse and select modes
    assert "deselectAll" in js


def test_bulk_retag_and_resource(client):
    """Bulk actions should include retag (category) and re-source operations."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    assert "Retag" in js or "retag" in js
    assert "Re-source" in js or "resource" in js
    # Should use PATCH for individual updates
    assert "metadata_patch" in js


def test_bulk_action_styles(client):
    """CSS should include bulk action bar styles."""
    resp = client.get("/ui/static/styles.css")
    css = resp.text
    assert ".bulk-action-bar" in css


def test_merge_modal(client):
    """Merge modal should use comparisonPanel and call POST /memory/merge."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    assert "comparisonPanel" in js
    assert "/memory/merge" in js


def test_extraction_trigger_modal(client):
    """Extract button should open modal with dry-run flow."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    assert "showExtractionModal" in js or "extractionModal" in js
    assert "actionBadge" in js
    assert "approvalToggle" in js
    assert "/memory/extract/commit" in js


def test_extraction_result_styles(client):
    """CSS should include extraction result list styles."""
    resp = client.get("/ui/static/styles.css")
    css = resp.text
    assert ".extract-fact" in css or ".extraction-fact" in css


def test_lifecycle_tabbed_panel(client):
    """Detail panel should have tabbed layout: Overview | Lifecycle | Links."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    assert "Overview" in js
    assert "Lifecycle" in js
    assert "timelineEvent" in js


def test_lifecycle_styles(client):
    """CSS should include tab and timeline styles."""
    resp = client.get("/ui/static/styles.css")
    css = resp.text
    assert ".detail-tabs" in css or ".detail-tab" in css
    assert ".timeline-event" in css


def test_lifecycle_origin_block(client):
    """Lifecycle tab should display origin block with method detection."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    assert "lifecycle-origin" in js
    assert "Extraction" in js or "Manual" in js


def test_lifecycle_audit_timeline(client):
    """Lifecycle tab should fetch audit log for timeline display."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    assert "/audit?resource_id=" in js
    assert "memory.created" in js or "memory.updated" in js


def test_lifecycle_tab_switching(client):
    """Tab system should support switching between Overview, Lifecycle, Links."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    assert "detail-tab" in js
    assert "active" in js
    # Should have tab content areas
    assert "tab-content" in js or "tabContent" in js


def test_conflict_resolution_modal(client):
    """Health page should have conflict resolution modal with soft archive."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    assert "showConflictModal" in js
    assert "comparisonPanel" in js
    # Must use PATCH with archived:true, NOT DELETE for conflict resolution
    assert "archived" in js


def test_conflict_resolution_options(client):
    """Conflict modal should offer Keep A, Keep B, Merge, Defer."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    assert "Keep A" in js
    assert "Keep B" in js
    assert "Merge" in js or "merge" in js
    assert "Defer" in js or "defer" in js


def test_conflict_resolution_no_delete(client):
    """Conflict resolution must use soft archive (PATCH), never DELETE."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    # Find the showConflictModal function definition and ensure no DELETE in it
    fn_start = js.index("function showConflictModal")
    # Get a generous chunk of the function body
    modal_section = js[fn_start:fn_start + 5000]
    assert "DELETE" not in modal_section
    assert "archived" in modal_section


def test_conflict_resolve_button(client):
    """Health page conflicts should show a Resolve button that opens modal."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    assert "Resolve" in js
    assert "showConflictModal" in js


def test_feedback_section_in_lifecycle(client):
    resp = client.get("/ui/static/app.js")
    js = resp.text
    assert "feedback/history" in js


def test_conflict_defer_patches_metadata(client):
    """Defer option should PATCH both memories with deferred: true."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    assert "deferred" in js


def test_audit_action_colors_complete(client):
    """All backend audit actions should have UI color mappings."""
    resp = client.get("/ui/static/app.js")
    js = resp.text
    for action in ["memory.deleted", "extract", "snapshot.created", "feedback.retracted",
                    "memory.missed", "memory.consolidated", "memory.pruned"]:
        assert action in js, f"Missing audit action color: {action}"


# -- Visual design rules (docs/decisions/2026-12-22-web-ui-visual-design.md) --


UI_MODULES = ("app.js", "components.js", "utils.js", "icons.js")


def _hex_rgb(value):
    value = value.strip().lstrip("#")
    if len(value) == 3:
        value = "".join(c * 2 for c in value)
    return tuple(int(value[i : i + 2], 16) for i in (0, 2, 4))


def _tokens(css, selector):
    """The custom properties of one theme block, with the values as written."""
    block = re.search(re.escape(selector) + r"\s*\{(.*?)\n\}", css, re.DOTALL).group(1)
    return dict(re.findall(r"(--[\w-]+):\s*([^;]+);", block))


def _resolve(tokens, name):
    """RGB of a token: a hex value, var(--x), or color-mix() with white or black."""
    value = tokens[name]
    if value.startswith("#"):
        return _hex_rgb(value)
    if var := re.fullmatch(r"var\((--[\w-]+)\)", value):
        return _resolve(tokens, var.group(1))
    mix = re.fullmatch(r"color-mix\(in srgb, var\((--[\w-]+)\) (\d+)%, (white|black)\)", value)
    base, share, other = _resolve(tokens, mix.group(1)), int(mix.group(2)) / 100, mix.group(3)
    end = 255 if other == "white" else 0
    return tuple(c * share + end * (1 - share) for c in base)


def _contrast(a, b):
    def luminance(rgb):
        r, g, b = (
            c / 255 / 12.92 if c / 255 <= 0.03928 else ((c / 255 + 0.055) / 1.055) ** 2.4
            for c in rgb
        )
        return 0.2126 * r + 0.7152 * g + 0.0722 * b

    light, dark = sorted((luminance(a), luminance(b)), reverse=True)
    return (light + 0.05) / (dark + 0.05)


@pytest.mark.parametrize("theme", ["dark", "light"])
def test_text_colors_have_enough_contrast(client, theme):
    css = client.get("/ui/static/styles.css").text
    tokens = _tokens(css, ":root")
    if theme == "light":
        tokens |= _tokens(css, '[data-theme="light"]')
    texts = ["--color-text", "--color-text-muted", "--color-text-faint"] + [
        f"--color-{name}-text" for name in ("primary", "success", "warning", "error", "info")
    ]
    for surface in ("--color-bg", "--color-bg-elevated", "--color-bg-surface"):
        for text in texts:
            ratio = _contrast(_resolve(tokens, text), _resolve(tokens, surface))
            assert ratio >= 4.5, f"{theme}: {text} on {surface} is {ratio:.2f}"
    on_gold = _contrast(_resolve(tokens, "--color-on-primary"), _resolve(tokens, "--color-primary"))
    assert on_gold >= 4.5


def test_each_theme_has_at_most_12_colors(client):
    css = client.get("/ui/static/styles.css").text
    dark = _tokens(css, ":root")
    light = dark | _tokens(css, '[data-theme="light"]')
    for tokens in (dark, light):
        colors = {v.lower() for k, v in tokens.items() if v.startswith("#")}
        assert len(colors) <= 12, sorted(colors)


def test_brand_fonts_load(client):
    html = client.get("/ui").text
    link = re.search(r"https://fonts\.googleapis\.com/css2[^\"]+", html).group(0)
    assert "family=Inter" in link
    assert "family=Philosopher" in link
    assert "Philosopher" in client.get("/ui/static/styles.css").text


def test_no_small_text_and_no_capital_labels(client):
    css = client.get("/ui/static/styles.css").text
    assert "text-transform: uppercase" not in css
    sizes = re.findall(r"(?:font-size|--text-[\w-]+):\s*([\d.]+)(px|rem)", css)
    assert sizes
    for value, unit in sizes:
        px = float(value) * (16 if unit == "rem" else 1)
        assert px >= 12.8, f"{value}{unit} is too small"


def test_colors_come_from_the_tokens(client):
    css = client.get("/ui/static/styles.css").text
    rules = css[css.index("/* -- Base") :]
    assert not re.findall(r"#[0-9a-fA-F]{3,8}\b|rgba?\(", rules)


@pytest.mark.parametrize("name", UI_MODULES)
def test_icons_are_drawings_and_not_glyphs(client, name):
    response = client.get(f"/ui/static/{name}")
    assert response.status_code == 200
    # Arrows, symbols, dingbats and emoji, as characters or as \\u escapes.
    glyphs = re.findall(r"[\u2190-\u21ff\u2300-\u27bf\U0001f000-\U0001faff]", response.text)
    escapes = re.findall(r"\\u(?:2[1-7][0-9a-fA-F]{2}|[dD]8[0-9a-fA-F]{2})", response.text)
    assert not glyphs and not escapes


def test_modules_load_with_one_version(client):
    """A proxy can keep an old file. Each import has the same ?v= as the page."""
    html = client.get("/ui").text
    versions = set(re.findall(r"/ui/static/[\w.]+\?v=(\d+)", html))
    for name in UI_MODULES:
        source = client.get(f"/ui/static/{name}").text
        imports = re.findall(r'from "\./([\w.]+)(?:\?v=(\d+))?"', source)
        versions |= {version for _, version in imports}
    assert len(versions) == 1 and "" not in versions


def test_no_browser_dialogs(client):
    js = client.get("/ui/static/app.js").text
    assert not re.search(r"(?<![\w.])(?:confirm|alert|prompt)\(", js)


def test_extraction_poll_does_not_read_the_cache(client):
    """The first job reply is "queued". A cached copy of it would hide the result."""
    js = client.get("/ui/static/app.js").text
    poll = js[js.index("async function pollJob") :][:600]
    assert poll.index("invalidateCache(") < poll.index("await api(")


def test_index_rebuild_is_not_offered(client):
    """POST /index/build does no work in v6, and replaced the whole store in v5."""
    assert "/index/build" not in client.get("/ui/static/app.js").text


@pytest.mark.skipif(shutil.which("node") is None, reason="needs node")
def test_boolean_attributes(tmp_path):
    """h() sets a true attribute as present, and leaves false and null out."""
    utils = Path(__file__).resolve().parent.parent / "webui" / "utils.js"
    module = tmp_path / "utils.mjs"
    module.write_text(utils.read_text())
    script = tmp_path / "check.mjs"
    script.write_text(
        """
        globalThis.Node = class {};
        globalThis.document = { createElement: () => ({ set: {}, setAttribute(k, v) { this.set[k] = v; } }) };
        const { h } = await import("./utils.mjs");
        console.log(JSON.stringify(h("button", { disabled: false, checked: true, title: null, value: 0 }).set));
        """
    )
    out = subprocess.run(["node", str(script)], capture_output=True, text=True, check=True, timeout=30)
    assert json.loads(out.stdout) == {"checked": "", "value": 0}
