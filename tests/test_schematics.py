"""Tests for Simple Wiring (simple_wiring_web_tool)."""

import importlib.util
import json
import os
import sys


PROJECT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
FORBIDDEN_BRAND_TOKENS = ("n890gf", "rv-7", "rv7", "george")


def _load_module(mod_name, filename):
    if PROJECT_DIR not in sys.path:
        sys.path.insert(0, PROJECT_DIR)
    spec = importlib.util.spec_from_file_location(
        mod_name, os.path.join(PROJECT_DIR, filename)
    )
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_starter_wiring_json_structure():
    json_path = os.path.join(PROJECT_DIR, "data", "wiring_project.json")
    assert os.path.exists(json_path)

    with open(json_path, "r", encoding="utf-8") as fh:
        raw_text = fh.read()

    lower_raw = raw_text.lower()
    for token in FORBIDDEN_BRAND_TOKENS:
        assert token not in lower_raw

    data = json.loads(raw_text)
    assert data["name"] == "Sample Wiring Schematic"
    assert "aircraft" not in data

    pages = {p["name"]: p for p in data["pages"]}
    assert "Wiring Harness (Starter)" in pages
    assert "System Overview" in pages

    starter = pages["Wiring Harness (Starter)"]
    assert len(starter["boxes"]) == 4
    assert len(starter["wires"]) >= 10
    assert len(starter["terminations"]) == 3


def test_no_project_branding_leaks():
    skip_dirs = {".git", "__pycache__", ".pytest_cache", "backups", "installation_manuals"}
    for root, dirs, files in os.walk(PROJECT_DIR):
        dirs[:] = [d for d in dirs if d not in skip_dirs]
        for fname in files:
            if fname.endswith((".pyc", ".png", ".jpg", ".pdf", ".db", ".db-wal", ".db-shm", ".log")):
                continue
            fpath = os.path.join(root, fname)
            if os.path.abspath(fpath) == os.path.abspath(__file__):
                continue
            with open(fpath, "r", encoding="utf-8", errors="ignore") as fh:
                content = fh.read().lower()
            for token in FORBIDDEN_BRAND_TOKENS:
                assert token not in content, f"Found {token!r} in {fpath}"


def test_svg_layer_ordering_wires_above_boxes_pins_above_wires():
    html_path = os.path.join(PROJECT_DIR, "templates", "index.html")
    with open(html_path, "r", encoding="utf-8") as fh:
        html = fh.read()
    idx_boxes = html.index('id="boxesLayer"')
    idx_wires = html.index('id="wiresLayer"')
    idx_pins = html.index('id="pinsLayer"')
    idx_labels = html.index('id="wireLabelsLayer"')
    idx_overlay = html.index('id="overlayLayer"')
    assert idx_boxes < idx_wires < idx_pins < idx_labels < idx_overlay


def test_flask_routes_logo_legal_and_catalog(tmp_path):
    mod = _load_module("simple_wiring_app", "app.py")
    assert mod.APP_VERSION == "3.2.0"
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path)})
    client = test_app.test_client()

    r_root = client.get("/")
    assert r_root.status_code == 200
    assert r_root.headers.get("X-Frame-Options") == "SAMEORIGIN"
    assert b"schematicSvg" in r_root.data
    assert b"Simple Wiring" in r_root.data
    assert b"v3.2.0" in r_root.data
    assert b"authRegLoadSample" in r_root.data
    assert b"userConnectorList" in r_root.data
    assert b"connectorLibraryModal" in r_root.data
    assert b"applyPinsModal" in r_root.data
    assert b"bulkPinPasteModal" in r_root.data
    assert b"wireGroupsLayer" in r_root.data
    assert b"wireGroupModal" in r_root.data
    assert b"wireGroupShowLabelCheck" in r_root.data
    assert b"toggleDimWiresBtn" in r_root.data
    assert b"toggleLockPositionsBtn" in r_root.data
    assert b'id="lockPositionsBtn"' not in r_root.data
    assert b'id="autoWireBtn"' not in r_root.data
    assert b'id="paletteAutoWireBtn"' in r_root.data
    assert b"toggleHideUnpopulatedPinsBtn" in r_root.data
    assert b"toggleSchematicPinListBtn" in r_root.data
    assert b"viewOptionsMenuBtn" in r_root.data
    assert b"viewOptionsMenu" in r_root.data
    assert b"gridSnapSizeGroup" in r_root.data
    assert b'data-grid-snap="25"' in r_root.data
    assert b'data-grid-snap="10"' in r_root.data
    assert b'data-grid-snap="5"' in r_root.data
    assert b"sheetsListMenuBtn" in r_root.data
    assert b"sheetActionsMenuBtn" in r_root.data
    assert b"componentsView" in r_root.data
    assert b"compWirePickerPopover" in r_root.data
    assert b"workspaceViewSwitch" in r_root.data
    assert b"cad-expand-strip-wrap" in r_root.data
    assert b"viewModeSchematicBtn" in r_root.data
    assert b"viewModeComponentsBtn" in r_root.data
    assert b"addCustomBoxBtn" in r_root.data
    assert b"triple-dsub" in r_root.data
    assert b"dual-grid" in r_root.data
    assert b'id="userAccountMenu" class="cad-user-menu" role="menu" hidden' in r_root.data
    assert b"profileModal" in r_root.data
    assert b"userMenuProfileBtn" in r_root.data
    assert b"userMenuFeedbackBtn" in r_root.data
    assert b'id="topFeedbackBtn"' in r_root.data
    assert b'id="topGuideLink"' in r_root.data
    assert b'id="userMenuGuideLink"' in r_root.data
    assert b'id="guideModal"' in r_root.data
    assert b'href="/guide"' in r_root.data
    assert b'href="/privacy"' in r_root.data
    assert b'href="/terms"' in r_root.data
    assert b"exportDrawingBtn" in r_root.data
    assert b"sheetExportDrawingBtn" in r_root.data
    assert b"drawingExportModal" in r_root.data
    assert b"dwgOptHideUnconnected" in r_root.data
    assert b"dwgOptSingleColConnectors" in r_root.data
    assert b"exportSvgBtn" in r_root.data
    assert b"exportJsonBtn" in r_root.data
    assert b"exportCsvBtn" in r_root.data
    assert b"userMenuProjectsBtn" in r_root.data
    assert b"userMenuShareBtn" in r_root.data
    assert b"shareProjectModal" in r_root.data
    assert b"viewerInspectorToggleBtn" in r_root.data
    assert b"userMenuSignOutBtn" in r_root.data
    assert b'id="autoSaveBtn"' in r_root.data
    assert b'role="switch"' in r_root.data
    assert b">Auto-Save<" in r_root.data
    assert b'id="saveBtn" class="cad-btn cad-btn-primary" title="Save to server (Cmd/Ctrl+S)" hidden' in r_root.data
    assert b"toggleRouteModeBtn" not in r_root.data
    assert b"newSheetRouting" not in r_root.data

    r_guide = client.get("/guide")
    assert r_guide.status_code == 200
    assert b"v3.2.0" in r_guide.data
    assert b"Simple Wiring \xe2\x80\x94 User Guide" in r_guide.data
    assert b"/guide/getting-started" in r_guide.data
    assert b"/guide/avionics-library" in r_guide.data
    assert b"/guide/auto-wire" in r_guide.data
    assert b"/guide/shortcuts" in r_guide.data
    assert b"guideSearchInput" in r_guide.data

    r_guide_idx = client.get("/guide/search-index.json")
    assert r_guide_idx.status_code == 200
    idx_payload = r_guide_idx.get_json()
    assert idx_payload["version"] == "3.2.0"
    idx_entries = idx_payload["entries"]
    idx_slugs = {e["slug"] for e in idx_entries}
    assert len(idx_slugs) == 17
    assert {"avionics-library", "auto-wire"}.issubset(idx_slugs)
    assert any(e["sectionId"] == "manual-save-vs-auto-save" for e in idx_entries)
    assert any("Auto-Save" in e["text"] and e["slug"] == "projects-saving" for e in idx_entries)

    for slug in sorted(idx_slugs):
        r_sec = client.get(f"/guide/{slug}")
        assert r_sec.status_code == 200, f"/guide/{slug} failed"
        assert b"guideSearchInput" in r_sec.data
        assert b"guide-pager" in r_sec.data

    assert client.get("/guide/nonexistent-section").status_code == 404

    r_guide_embed = client.get("/guide?embed=1")
    assert r_guide_embed.status_code == 200
    assert b"Back to Editor" not in r_guide_embed.data
    assert b"guideModalCloseInnerBtn" in r_guide_embed.data
    assert b"/guide/getting-started?embed=1" in r_guide_embed.data

    r_terms = client.get("/terms")
    assert r_terms.status_code == 200
    assert b"v3.2.0" in r_terms.data
    assert b"CSV" in r_terms.data

    r_privacy = client.get("/privacy")
    assert r_privacy.status_code == 200
    assert b"v3.2.0" in r_privacy.data
    assert b"CSV" in r_privacy.data

    r_logo = client.get("/static/logo.svg")
    assert r_logo.status_code == 200
    assert b"<svg" in r_logo.data

    r_robots = client.get("/robots.txt")
    assert r_robots.status_code == 200
    assert "text/plain" in r_robots.content_type
    assert b"Disallow: /api/" in r_robots.data
    assert b"Disallow: /embed/" in r_robots.data
    assert b"Disallow: /view/" in r_robots.data
    assert b"/sitemap.xml" in r_robots.data

    r_sitemap = client.get("/sitemap.xml")
    assert r_sitemap.status_code == 200
    assert "application/xml" in r_sitemap.content_type
    assert b"/guide" in r_sitemap.data
    assert b"/guide/shortcuts" in r_sitemap.data
    assert b"/terms" in r_sitemap.data
    assert b"/privacy" in r_sitemap.data

    r_sitemap_idx = client.get("/sitemap_index.xml")
    assert r_sitemap_idx.status_code == 200
    assert "application/xml" in r_sitemap_idx.content_type
    assert b"/sitemap.xml" in r_sitemap_idx.data

    r_ads = client.get("/ads.txt")
    assert r_ads.status_code == 200
    assert "text/plain" in r_ads.content_type

    r_fav = client.get("/favicon.ico")
    assert r_fav.status_code == 200
    assert b"<svg" in r_fav.data

    r_health = client.get("/api/health")
    assert r_health.status_code == 200
    assert r_health.get_json()["status"] == "ok"
    assert r_health.get_json()["service"] == "simple-wiring-web-tool"
    assert r_health.get_json()["version"] == "3.2.0"

    r_cat = client.get("/api/catalog")
    assert r_cat.status_code == 200
    cat = r_cat.get_json()
    assert isinstance(cat["avionicsSystems"], list)
    wire_hexes = {c["hex"].lower() for c in cat["wireColors"]}
    assert "#64748b" in wire_hexes
    assert "#d97706" in wire_hexes
    pin_counts = {c["pinCount"] for c in cat["connectors"]}
    for required in (1, 4, 5, 6, 8, 9, 10, 12, 14, 15, 25, 26, 37, 44):
        assert required in pin_counts
    by_id = {c["id"]: c for c in cat["connectors"]}
    assert "lemo-6" in by_id
    assert by_id["lemo-6"]["pinCount"] == 6
    assert by_id["lemo-6"]["layout"] == "circular"
    assert "dpdt-2x3" in by_id
    assert by_id["dpdt-2x3"]["pinCount"] == 6
    assert by_id["dpdt-2x3"]["layout"] == "dual-grid"
    assert by_id["dpdt-2x3"]["orientation"] == "vertical"
    for hd_id, hd_pins in (("hdsub-15", 15), ("hdsub-26", 26), ("hdsub-44", 44)):
        assert hd_id in by_id
        assert by_id[hd_id]["pinCount"] == hd_pins
        assert by_id[hd_id]["layout"] == "triple-dsub"
    assert cat["userConnectors"] == []

    # Unauthenticated /api/connectors requires auth
    assert client.get("/api/connectors").status_code == 401
    assert client.post("/api/connectors", json={}).status_code == 401

    # Guest demo returns blank project; guest PUT requires auth
    r_demo = client.get("/api/project")
    assert r_demo.status_code == 200
    demo = r_demo.get_json()
    assert demo["projectId"] is None
    assert demo["name"] == "Untitled Wiring Project"
    assert demo["settings"] == {"systems": []}
    assert len(demo["pages"]) == 1
    assert demo["pages"][0]["boxes"] == []
    assert demo["pages"][0]["wires"] == []
    assert demo["pages"][0]["terminations"] == []
    assert client.put("/api/project", json=demo).status_code == 401


def test_registration_login_and_per_user_project_isolation(tmp_path):
    mod = _load_module("simple_wiring_app", "app.py")
    test_app = mod.create_app(
        {"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True}
    )

    alice = test_app.test_client()
    bob = test_app.test_client()

    # Password strength & Terms validation
    assert alice.post("/api/auth/register", json={
        "email": "alice@example.com", "password": "weak", "termsAccepted": True
    }).status_code == 400
    assert alice.post("/api/auth/register", json={
        "email": "alice@example.com", "password": "StrongPassword!1", "termsAccepted": False
    }).status_code == 400

    # Valid registration seeds initial project
    reg_a = alice.post("/api/auth/register", json={
        "email": "alice@example.com",
        "password": "StrongPassword!1",
        "displayName": "Alice",
        "termsAccepted": True,
    })
    assert reg_a.status_code == 201
    assert reg_a.get_json()["authenticated"] is True
    alice_proj_id = reg_a.get_json()["activeProjectId"]
    assert alice_proj_id

    # Duplicate email blocked
    assert alice.post("/api/auth/register", json={
        "email": "alice@example.com", "password": "StrongPassword!1", "termsAccepted": True
    }).status_code == 409

    # Create a second blank project for Alice and update it
    r_create = alice.post("/api/projects", json={"name": "Bench Harness", "template": "blank"})
    assert r_create.status_code == 201
    created = r_create.get_json()
    assert created["name"] == "Bench Harness"

    updated_data = dict(created["data"])
    updated_data["pages"][0]["name"] = "Bench Main Sheet"
    r_upd = alice.put(
        f"/api/projects/{created['id']}",
        json={"name": "Bench Harness v2", "data": updated_data},
    )
    assert r_upd.status_code == 200
    assert r_upd.get_json()["name"] == "Bench Harness v2"

    # Register Bob and verify Bob cannot access/modify/delete Alice's projects
    reg_b = bob.post("/api/auth/register", json={
        "email": "bob@example.com",
        "password": "AnotherStrong!1",
        "termsAccepted": True,
    })
    assert reg_b.status_code == 201
    bob_list = bob.get("/api/projects").get_json()["projects"]
    assert all(p["id"] != created["id"] for p in bob_list)

    assert bob.get(f"/api/projects/{created['id']}").status_code == 404
    assert bob.put(f"/api/projects/{created['id']}", json={"data": updated_data}).status_code == 404
    assert bob.delete(f"/api/projects/{created['id']}").status_code == 404

    # Logout and re-login works
    assert alice.post("/api/auth/logout").status_code == 200
    assert alice.get("/api/auth/status").get_json()["authenticated"] is False
    assert alice.post("/api/auth/login", json={
        "email": "alice@example.com", "password": "WrongPassword!1"
    }).status_code == 401
    assert alice.post("/api/auth/login", json={
        "email": "alice@example.com", "password": "StrongPassword!1"
    }).status_code == 200
    assert alice.get(f"/api/projects/{created['id']}").get_json()["data"]["pages"][0]["name"] == "Bench Main Sheet"


def test_wire_label_formatting_and_hover_expansion_present():
    js_path = os.path.join(PROJECT_DIR, "static", "editor.js")
    css_path = os.path.join(PROJECT_DIR, "static", "editor.css")
    with open(js_path, "r", encoding="utf-8") as fh:
        js = fh.read()
    with open(css_path, "r", encoding="utf-8") as fh:
        css = fh.read()
    assert " ↔ " in js
    assert "computeCompactWireLabel" in js
    assert "resolveEffectiveSide" in js
    assert "expandedWireLabel" not in js
    assert "cad-wire-label-expanded" not in js
    assert "hoverHud" in js
    assert "setHoveredWire" in js
    assert "cad-seg-handle" in js
    assert "midCoord" in js
    assert ".cad-hover-hud" in css
    assert ".cad-pin-color-popover" in css
    assert ".cad-seg-handle" in css
    for symbol in (
        "copyConnectorPins",
        "pasteConnectorPins",
        "openApplyPinsModal",
        "openConnectorLibraryModal",
        "renderUserConnectorLibrary",
        "getBoxEdgeAlign",
        "setBoxEdgeAlign",
        "reorderConnectorOnSide",
        "buildEdgeAlignButtons",
        "pin-mask-",
        "findNonOverlappingBoxPosition",
        "buildConnectorGenderButtons",
        "formatConnectorDisplayLabel",
        "cad-pin-female",
        "isConnectorHorizontal",
        "buildConnectorOrientationButtons",
        "openPinColorPopover",
        "resolveWireStyleFromStartEp",
        "wireAutoLaneCoord",
        "wireAutoRoutePts",
        "findHitConnectorObstacles",
        "detourPolylineAroundConnectors",
        "minStubFor",
        "deconflictAllWiresOnPage",
        "resolveGeometricWireOverlaps",
        "sortBucketForMinCrossings",
        "pairCrossingsIfFirstCloser",
        "autoConnectConnectors",
        "computeMatchingPinPairs",
        "startAutoConnectMode",
        "parseBulkPinsText",
        "openBulkPinPasteModal",
        "parseColorSpec",
        "normalizePinNumberToken",
        "cad-pin-num-input",
        "renderWireGroupsLayer",
        "computeWireGroupVisual",
        "openWireGroupModal",
        "createWireGroupFromIds",
        "openWireMenu",
        "wireGroups",
        "computeFocusedWireIds",
        "dimUnselectedWires",
        "triple-dsub",
        "dual-grid",
        "isFreeformBox",
        "isFreeformConnectorsLocked",
        "lockConnectors",
        "findFreeConnectorSlot",
        "freeform-conn",
        "buildConnectorLabelPosButtons",
        "Sign In to Save",
        "toggleUserAccountMenu",
        "closeUserAccountMenu",
        "performSignOut",
        "openProfileModal",
        "switchProfileTab",
        "refreshProfileData",
        "reorderProjectPages",
        "movePageByDelta",
        "drag-over-left",
        "drag-over-right",
        "endpointOuterEdge",
        "header::",
        "updateSingleWireFast",
        "detectFullyConnectedCableBundles",
        "buildCableSpinePolyline",
        "offsetSpineIntoRibbon",
        "collectComponentsPinData",
        "renderComponentsView",
        "focusComponentOnCanvas",
        "exportComponentsCsv",
        "openComponentsInNewTab",
        "openComponentInComponentsView",
        "openCompWirePicker",
        "closeCompWirePicker",
        "connectPinFromComponentsView",
        "disconnectWireFromComponentsView",
        "pickerHideSelf",
        "sw_comp_picker_hide_self",
        "buildPinFieldCells",
        "skipComponentsView",
        "selectComponentFromComponentsView",
        "buildInspectorComponentSwitcher",
        "scrollContainerToElement",
        "hasPolylineSelfIntersection",
        "syncExpandStripSizers",
        "setupExpandableStrips",
        "openGuideModal",
        "closeGuideModal",
        "collectRepeatingConnectorGroups",
        "normalizeRepeatingConnectorGroup",
        "slugifySheetName",
        "computeProjectSheetSlugs",
        "resolveSheetBySlug",
        "syncSheetUrl",
        "setLockPositions",
    ):
        assert symbol in js
    assert "Save / Sign In" not in js
    assert "Smooth Bezier Curve" not in js
    note_insp_idx = js.index('else if (state.selection.type === "note")')
    note_insp_slice = js[note_insp_idx:note_insp_idx + 500]
    assert "body.replaceChildren(" in note_insp_slice
    assert "host.replaceChildren(" not in note_insp_slice
    assert ".cad-pin-num-input" in css
    assert ".cad-wire-group-ring" in css
    assert ".cad-wire-group.dimmed" in css
    assert ".cad-box-group.freeform-box:not(.connectors-locked)" in css
    assert ".cad-user-menu" in css
    assert ".cad-danger-box" in css
    assert ".cad-profile-stats" in css
    assert ".cad-page-tab.drag-over-left" in css
    assert ".cad-page-tab.drag-over-right" in css
    assert "paint-order: stroke;" in css
    assert ".cad-components-view" in css
    assert ".cad-comp-table" in css
    assert ".cad-comp-wire-picker" in css
    assert ".cad-comp-connect-btn" in css
    assert ".cad-comp-cell-input" in css
    assert ".focused-conn-block" in css
    assert ".cad-view-switch" in css
    assert ".cad-tool-strip" in css
    assert ".cad-footer-version" in css
    assert ".cad-conn-body.cad-conn-female" not in css
    assert ".cad-pin-circle.cad-pin-female" not in css
    assert "cad-conn-female{stroke-dasharray" not in js
    assert "cad-pin-female{stroke-dasharray" not in js
    assert "cad-ctx-slider" not in js


def test_registration_blank_vs_sample_project_option(tmp_path):
    mod = _load_module("simple_wiring_app", "app.py")
    test_app = mod.create_app(
        {"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True}
    )

    # 1. Default sign-up (loadSampleProject omitted/False, no initialProject) -> blank project
    c1 = test_app.test_client()
    r1 = c1.post("/api/auth/register", json={
        "email": "blank_default@example.com",
        "password": "StrongPassword!1",
        "termsAccepted": True,
    })
    assert r1.status_code == 201
    p1 = c1.get("/api/project").get_json()
    assert p1["projectId"] == r1.get_json()["activeProjectId"]
    assert p1["name"] == "Untitled Wiring Project"
    assert p1["pages"][0]["boxes"] == []
    assert p1["pages"][0]["wires"] == []

    # 2. Sign-up with loadSampleProject=True (no initialProject) -> sample project
    c2 = test_app.test_client()
    r2 = c2.post("/api/auth/register", json={
        "email": "sample_opt@example.com",
        "password": "StrongPassword!1",
        "termsAccepted": True,
        "loadSampleProject": True,
    })
    assert r2.status_code == 201
    p2 = c2.get("/api/project").get_json()
    assert p2["projectId"] == r2.get_json()["activeProjectId"]
    assert p2["name"] == "Sample Wiring Schematic"
    assert p2["pages"][0]["name"] == "Wiring Harness (Starter)"
    assert len(p2["pages"][0]["boxes"]) == 4
    assert len(p2["pages"][0]["wires"]) >= 10

    # 3. Sign-up with both initialProject and loadSampleProject=True -> keeps both, activates sample
    c3 = test_app.test_client()
    custom_proj = {
        "version": 1,
        "name": "My Unsaved Draft",
        "pages": [{"id": "page-1", "name": "Draft Sheet", "boxes": [], "wires": [], "terminations": [], "notes": []}],
    }
    r3 = c3.post("/api/auth/register", json={
        "email": "both@example.com",
        "password": "StrongPassword!1",
        "termsAccepted": True,
        "loadSampleProject": True,
        "initialProject": custom_proj,
    })
    assert r3.status_code == 201
    p3_list = c3.get("/api/projects").get_json()["projects"]
    assert len(p3_list) == 2
    assert {p["name"] for p in p3_list} == {"My Unsaved Draft", "Sample Wiring Schematic"}
    p3_active = c3.get("/api/project").get_json()
    assert p3_active["projectId"] == r3.get_json()["activeProjectId"]
    assert p3_active["name"] == "Sample Wiring Schematic"

    # 4. Sign-up with initialProject and loadSampleProject=False -> saves and activates initialProject only
    c4 = test_app.test_client()
    r4 = c4.post("/api/auth/register", json={
        "email": "draft_only@example.com",
        "password": "StrongPassword!1",
        "termsAccepted": True,
        "loadSampleProject": False,
        "initialProject": custom_proj,
    })
    assert r4.status_code == 201
    p4_list = c4.get("/api/projects").get_json()["projects"]
    assert len(p4_list) == 1
    assert p4_list[0]["name"] == "My Unsaved Draft"
    p4_active = c4.get("/api/project").get_json()
    assert p4_active["projectId"] == r4.get_json()["activeProjectId"]
    assert p4_active["name"] == "My Unsaved Draft"


def test_per_user_connector_library_crud_and_isolation(tmp_path):
    mod = _load_module("simple_wiring_app", "app.py")
    test_app = mod.create_app(
        {"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True}
    )

    alice = test_app.test_client()
    bob = test_app.test_client()

    assert alice.post("/api/auth/register", json={
        "email": "alice_lib@example.com", "password": "StrongPassword!1", "termsAccepted": True
    }).status_code == 201
    assert bob.post("/api/auth/register", json={
        "email": "bob_lib@example.com", "password": "AnotherStrong!1", "termsAccepted": True
    }).status_code == 201

    # Validation checks
    assert alice.post("/api/connectors", json={"name": "", "layout": "single", "pins": [{"number": "1"}]}).status_code == 400
    assert alice.post("/api/connectors", json={"name": "Bad Layout", "layout": "hex", "pins": [{"number": "1"}]}).status_code == 400
    assert alice.post("/api/connectors", json={"name": "Bad Gender", "layout": "single", "gender": "invalid", "pins": [{"number": "1"}]}).status_code == 400
    assert alice.post("/api/connectors", json={"name": "Bad Color", "layout": "single", "pins": [{"number": "1", "color": "red"}]}).status_code == 400
    assert alice.post("/api/connectors", json={"name": "Bad Stripe", "layout": "single", "pins": [{"number": "1", "color": "#2563eb", "stripeColor": "#12345"}]}).status_code == 400
    assert alice.post("/api/connectors", json={"name": "No Pins", "layout": "single", "pins": []}).status_code == 400
    assert alice.post("/api/connectors", json={
        "name": "Too Many", "layout": "single", "pins": [{"number": str(i)} for i in range(1, 130)]
    }).status_code == 400

    # High-pin-count avionics connector (e.g. 78-pin HD D-Sub) is accepted up to 128 pins
    r_hd78 = alice.post("/api/connectors", json={
        "name": "HD78 Avionics Plug",
        "shortName": "HD78",
        "layout": "triple-dsub",
        "gender": "male",
        "pins": [
            {"number": str(i), "label": f"Pin {i}", "color": "#ef4444", "colorName": "Red"}
            for i in range(1, 79)
        ],
    })
    assert r_hd78.status_code == 201
    hd78 = r_hd78.get_json()
    assert hd78["pinCount"] == 78
    assert hd78["pins"][0]["colorName"] == "Red"
    assert alice.delete(f"/api/connectors/{hd78['id']}").status_code == 200

    # Alice saves a custom connector with pin definitions & colors
    svnet_pins = [
        {"number": "1", "label": "Data 1A", "awg": "22", "breaker": "", "notes": "Green", "color": "#16A34A", "stripeColor": ""},
        {"number": "2", "label": "Data 1B", "awg": "22", "breaker": "", "notes": "Blue", "color": "#2563EB", "stripeColor": "#EAB308"},
        {"number": "3", "label": "GND", "awg": "20", "breaker": "", "notes": "Black", "color": "", "stripeColor": "#EF4444"},
        {"number": "4", "label": "+12V", "awg": "20", "breaker": "5A", "notes": "Red", "color": "#EF4444"},
    ]
    r_create = alice.post("/api/connectors", json={
        "name": "SV-NET Bus 4p",
        "shortName": "SV-Net",
        "layout": "single",
        "gender": "male",
        "description": "Custom SkyView bus plug",
        "pins": svnet_pins,
    })
    assert r_create.status_code == 201
    created = r_create.get_json()
    preset_id = created["id"]
    assert created["name"] == "SV-NET Bus 4p"
    assert created["shortName"] == "SV-Net"
    assert created["gender"] == "male"
    assert created["pinCount"] == 4
    assert created["isCustom"] is True
    assert created["pins"][0]["label"] == "Data 1A"
    assert created["pins"][0]["color"] == "#16a34a"
    assert created["pins"][0]["stripeColor"] == ""
    assert created["pins"][1]["color"] == "#2563eb"
    assert created["pins"][1]["stripeColor"] == "#eab308"
    assert created["pins"][2]["color"] == ""
    assert created["pins"][2]["stripeColor"] == ""
    assert created["pins"][3]["color"] == "#ef4444"
    assert created["pins"][3]["stripeColor"] == ""
    assert created["pins"][3]["breaker"] == "5A"

    # Appears in Alice's /api/connectors and /api/catalog
    alice_list = alice.get("/api/connectors").get_json()["connectors"]
    assert len(alice_list) == 1
    assert alice_list[0]["id"] == preset_id
    alice_cat = alice.get("/api/catalog").get_json()
    assert len(alice_cat["userConnectors"]) == 1
    assert alice_cat["userConnectors"][0]["id"] == preset_id

    # Alice updates the saved connector
    updated_pins = list(svnet_pins) + [{"number": "5", "label": "Shield", "awg": "22", "breaker": "", "notes": "Drain", "color": "#94A3B8"}]
    r_upd = alice.put(f"/api/connectors/{preset_id}", json={
        "name": "SV-NET Bus 5p",
        "shortName": "SV-Net5",
        "layout": "triple-dsub",
        "gender": "female",
        "description": "Updated with shield",
        "pins": updated_pins,
    })
    assert r_upd.status_code == 200
    upd = r_upd.get_json()
    assert upd["name"] == "SV-NET Bus 5p"
    assert upd["pinCount"] == 5
    assert upd["layout"] == "triple-dsub"
    assert upd["gender"] == "female"
    assert upd["pins"][4]["label"] == "Shield"
    assert upd["pins"][4]["color"] == "#94a3b8"

    # Bob cannot see or mutate Alice's saved connector
    assert bob.get("/api/connectors").get_json()["connectors"] == []
    assert bob.get("/api/catalog").get_json()["userConnectors"] == []
    assert bob.get(f"/api/connectors/{preset_id}").status_code == 404
    assert bob.put(f"/api/connectors/{preset_id}", json={
        "name": "Hijacked", "layout": "single", "pins": svnet_pins
    }).status_code == 404
    assert bob.delete(f"/api/connectors/{preset_id}").status_code == 404

    # Alice deletes her saved connector
    assert alice.delete(f"/api/connectors/{preset_id}").status_code == 200
    assert alice.get("/api/connectors").get_json()["connectors"] == []
    assert alice.get(f"/api/connectors/{preset_id}").status_code == 404


def test_activity_logging_and_view_server_logs_script(tmp_path):
    import subprocess

    mod = _load_module("simple_wiring_app", "app.py")
    test_app = mod.create_app(
        {"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True}
    )
    client = test_app.test_client()
    cf_headers = {"CF-Connecting-IP": "203.0.113.42"}

    # Register a user
    reg = client.post(
        "/api/auth/register",
        json={
            "email": "pilot.tester@example.com",
            "password": "ValidPassword!123",
            "displayName": "Alex Tester",
            "termsAccepted": True,
        },
        headers=cf_headers,
    )
    assert reg.status_code == 201
    proj_id = reg.get_json()["activeProjectId"]

    # Failed login attempt
    bad = client.post(
        "/api/auth/login",
        json={"email": "pilot.tester@example.com", "password": "WrongPassword!1"},
        headers=cf_headers,
    )
    assert bad.status_code == 401

    # Valid login
    good = client.post(
        "/api/auth/login",
        json={"email": "pilot.tester@example.com", "password": "ValidPassword!123"},
        headers=cf_headers,
    )
    assert good.status_code == 200

    # Save a project containing a box and wire
    save_resp = client.put(
        f"/api/projects/{proj_id}",
        json={
            "name": "Panel Bus Harness",
            "data": {
                "version": 1,
                "name": "Panel Bus Harness",
                "pages": [
                    {
                        "id": "p1",
                        "name": "Main Bus",
                        "boxes": [{"id": "b1", "label": "EFIS", "connectors": [{"id": "c1", "pins": []}]}],
                        "wires": [{"id": "w1", "from": {}, "to": {}}],
                    }
                ],
            },
        },
        headers=cf_headers,
    )
    assert save_resp.status_code == 200

    # Create a custom connector preset
    conn_resp = client.post(
        "/api/connectors",
        json={
            "name": "Molex 4p",
            "layout": "single",
            "pins": [{"number": "1", "label": "+12V"}],
        },
        headers=cf_headers,
    )
    assert conn_resp.status_code == 201

    # Noisy CMS/PHP scanner 404 probes stay 404 but do not pollute [ACCESS] logs
    assert client.get("/wp-admin/install.php", headers=cf_headers).status_code == 404

    log_path = os.path.join(str(tmp_path), "simple_wiring.log")
    db_path = os.path.join(str(tmp_path), "simple_wiring.db")
    assert os.path.exists(log_path)
    with open(log_path, "r", encoding="utf-8") as fh:
        log_text = fh.read()
    assert "/wp-admin/install.php" not in log_text

    for expected in (
        "[AUTH] REGISTER",
        "[AUTH] LOGIN_FAILED",
        "[AUTH] LOGIN",
        "[PROJECT] SAVED",
        "[CONNECTOR] CREATED",
        "[ACCESS] IP: 203.0.113.42",
        "pilot.tester@example.com",
    ):
        assert expected in log_text

    import subprocess

    script_path = os.path.join(PROJECT_DIR, "view_server_logs.sh")
    assert os.path.exists(script_path)
    subprocess.run(["bash", "-n", script_path], check=True)

    env = dict(os.environ)
    env["LOCAL_DB"] = db_path
    env["LOCAL_LOG"] = log_path
    env["DEPLOY_ENV_FILE"] = os.path.join(str(tmp_path), "nonexistent_deploy.env")

    res_u = subprocess.run(
        [script_path, "--local", "-U"],
        capture_output=True,
        text=True,
        env=env,
        check=True,
    )
    assert "Simple Wiring Registered Users & Activity (1 Users | 1 Projects | 1 Sheets | 1 Saved Connectors | 1 Wires)" in res_u.stdout
    assert "pilot.tester@example.com" in res_u.stdout

    res_user = subprocess.run(
        [script_path, "--local", "--user", "pilot.tester"],
        capture_output=True,
        text=True,
        env=env,
        check=True,
    )
    assert "Panel Bus Harness" in res_user.stdout
    assert "Molex 4p" in res_user.stdout

    res_stats = subprocess.run(
        [script_path, "--local", "--user-stats"],
        capture_output=True,
        text=True,
        env=env,
        check=True,
    )
    assert "pilot.tester@example.com" in res_stats.stdout
    assert "Signed-In Users Observed:" in res_stats.stdout

    res_ips = subprocess.run(
        [script_path, "--local", "-u"],
        capture_output=True,
        text=True,
        env=env,
        check=True,
    )
    assert "203.0.113.42" in res_ips.stdout


def test_profile_password_feedback_and_account_deletion(tmp_path):
    mod = _load_module("simple_wiring_app", "app.py")
    db_mod = _load_module("simple_wiring_db", "db.py")
    test_app = mod.create_app(
        {"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True}
    )

    anon = test_app.test_client()
    assert anon.get("/api/account/profile").status_code == 401
    assert anon.patch("/api/account/profile", json={"displayName": "Anon"}).status_code == 401
    assert anon.post("/api/account/password", json={}).status_code == 401
    assert anon.delete("/api/account", json={}).status_code == 401
    assert anon.post("/api/feedback", json={"message": "hello"}).status_code == 401

    client = test_app.test_client()
    r_reg = client.post("/api/auth/register", json={
        "email": "profile.tester@example.com",
        "password": "StartPass!123",
        "displayName": "Profile Tester",
        "termsAccepted": True,
    })
    assert r_reg.status_code == 201
    user_id = r_reg.get_json()["user"]["id"]

    # Create an extra project and a saved connector preset to verify stats & cascade deletion
    assert client.post("/api/projects", json={"name": "Secondary Project"}).status_code == 201
    assert client.post("/api/connectors", json={
        "name": "Aux 4p",
        "shortName": "J-Aux",
        "layout": "single",
        "pins": [{"number": "1", "label": "VCC"}, {"number": "2", "label": "GND"}],
    }).status_code == 201

    r_prof = client.get("/api/account/profile")
    assert r_prof.status_code == 200
    prof = r_prof.get_json()
    assert prof["user"]["email"] == "profile.tester@example.com"
    assert prof["user"]["displayName"] == "Profile Tester"
    assert prof["user"]["createdAt"]
    assert prof["user"]["lastLoginAt"]
    assert prof["stats"]["projectCount"] == 2
    assert prof["stats"]["connectorCount"] == 1

    # Update display name
    r_patch = client.patch("/api/account/profile", json={"displayName": "Updated Pilot"})
    assert r_patch.status_code == 200
    assert r_patch.get_json()["user"]["displayName"] == "Updated Pilot"
    assert client.get("/api/auth/me").get_json()["user"]["displayName"] == "Updated Pilot"

    # Change password validation & flow
    assert client.post("/api/account/password", json={
        "currentPassword": "WrongPass!123",
        "newPassword": "NextPass!456",
    }).status_code == 401
    assert client.post("/api/account/password", json={
        "currentPassword": "StartPass!123",
        "newPassword": "short",
    }).status_code == 400
    assert client.post("/api/account/password", json={
        "currentPassword": "StartPass!123",
        "newPassword": "NextPass!456",
    }).status_code == 200

    assert client.post("/api/auth/logout").status_code == 200
    assert client.post("/api/auth/login", json={
        "email": "profile.tester@example.com",
        "password": "StartPass!123",
    }).status_code == 401
    assert client.post("/api/auth/login", json={
        "email": "profile.tester@example.com",
        "password": "NextPass!456",
    }).status_code == 200

    # Feedback validation & persistence
    assert client.post("/api/feedback", json={"category": "feature", "message": "   "}).status_code == 400
    assert client.post("/api/feedback", json={"category": "invalid", "message": "hi"}).status_code == 400
    r_fb = client.post("/api/feedback", json={"category": "feature", "message": "Love the freeform box!"})
    assert r_fb.status_code == 201
    db_path = os.path.join(str(tmp_path), "simple_wiring.db")
    fb_rows = db_mod.list_feedback(db_path)
    assert len(fb_rows) == 1
    assert fb_rows[0]["email"] == "profile.tester@example.com"
    assert fb_rows[0]["category"] == "feature"

    import subprocess

    script_path = os.path.join(PROJECT_DIR, "view_server_logs.sh")
    subprocess.run(["bash", "-n", script_path], check=True)
    fb_env = dict(os.environ)
    fb_env["LOCAL_DB"] = db_path
    fb_env["DEPLOY_ENV_FILE"] = os.path.join(str(tmp_path), "nonexistent_deploy.env")
    res_fb = subprocess.run(
        [script_path, "--local", "-F"],
        capture_output=True,
        text=True,
        env=fb_env,
        check=True,
    )
    assert "Simple Wiring User Feedback" in res_fb.stdout
    assert "profile.tester@example.com" in res_fb.stdout
    assert "feature" in res_fb.stdout
    assert "Love the freeform box!" in res_fb.stdout

    # Delete account validation & cascade cleanup
    assert client.delete("/api/account", json={
        "currentPassword": "NextPass!456",
        "confirm": "NOPE",
    }).status_code == 400
    assert client.delete("/api/account", json={
        "currentPassword": "WrongPass!123",
        "confirm": "DELETE",
    }).status_code == 401
    r_del = client.delete("/api/account", json={
        "currentPassword": "NextPass!456",
        "confirm": "DELETE",
    })
    assert r_del.status_code == 200
    assert r_del.get_json()["authenticated"] is False

    assert client.get("/api/auth/me").get_json()["authenticated"] is False
    assert db_mod.get_user_by_id(db_path, user_id) is None
    assert db_mod.list_user_projects(db_path, user_id) == []
    assert db_mod.list_user_connector_presets(db_path, user_id) == []
    assert len(db_mod.list_feedback(db_path)) == 1


def test_public_project_sharing_and_embed_viewer(tmp_path):
    mod = _load_module("simple_wiring_app", "app.py")
    test_app = mod.create_app(
        {"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True}
    )

    owner = test_app.test_client()
    other = test_app.test_client()
    anon = test_app.test_client()

    reg_owner = owner.post("/api/auth/register", json={
        "email": "owner@example.com",
        "password": "StrongPassword!1",
        "displayName": "Owner",
        "termsAccepted": True,
        "loadSampleProject": True,
    })
    assert reg_owner.status_code == 201
    proj_id = reg_owner.get_json()["activeProjectId"]

    assert other.post("/api/auth/register", json={
        "email": "other@example.com",
        "password": "OtherPassword!1",
        "termsAccepted": True,
    }).status_code == 201

    # Unauthenticated and non-owner users cannot change sharing
    assert anon.post(f"/api/projects/{proj_id}/share", json={"enabled": True}).status_code == 401
    assert other.post(f"/api/projects/{proj_id}/share", json={"enabled": True}).status_code == 404

    # Owner enables sharing
    r_share = owner.post(f"/api/projects/{proj_id}/share", json={"enabled": True})
    assert r_share.status_code == 200
    share_data = r_share.get_json()
    assert share_data["ok"] is True
    assert share_data["shareEnabled"] is True
    token = share_data["shareToken"]
    assert token
    assert share_data["viewUrl"].endswith(f"/view/{token}")
    assert share_data["embedUrl"].endswith(f"/embed/{token}")

    # List projects reflects share status
    owner_projects = owner.get("/api/projects").get_json()["projects"]
    active_meta = next(p for p in owner_projects if p["id"] == proj_id)
    assert active_meta["shareEnabled"] is True
    assert active_meta["shareToken"] == token

    # Anonymous visitor can fetch read-only public project JSON without PII
    r_pub = anon.get(f"/api/public/projects/{token}")
    assert r_pub.status_code == 200
    pub_json = r_pub.get_json()
    assert pub_json["readOnly"] is True
    assert pub_json["shareToken"] == token
    assert pub_json["name"] == "Sample Wiring Schematic"
    assert isinstance(pub_json["data"]["pages"], list) and len(pub_json["data"]["pages"]) >= 1
    assert "userId" not in pub_json
    assert "email" not in pub_json

    # /embed/<token> allows framing via CSP frame-ancestors and omits X-Frame-Options
    r_embed = anon.get(f"/embed/{token}")
    assert r_embed.status_code == 200
    assert "X-Frame-Options" not in r_embed.headers
    assert "frame-ancestors" in (r_embed.headers.get("Content-Security-Policy") or "")
    assert r_embed.headers.get("X-Robots-Tag") == "noindex, nofollow"
    assert b'data-viewer-mode="embed"' in r_embed.data
    assert f'data-share-token="{token}"'.encode("utf-8") in r_embed.data

    # /view/<token> keeps SAMEORIGIN and sets view mode
    r_view = anon.get(f"/view/{token}")
    assert r_view.status_code == 200
    assert r_view.headers.get("X-Frame-Options") == "SAMEORIGIN"
    assert r_view.headers.get("X-Robots-Tag") == "noindex, nofollow"
    assert b'data-viewer-mode="view"' in r_view.data
    assert f'data-share-token="{token}"'.encode("utf-8") in r_view.data

    # Shared viewer & embed deep-link to a specific sheet slug (including spaces)
    r_view_sheet = anon.get(f"/view/{token}/system-overview")
    assert r_view_sheet.status_code == 200
    assert b'data-initial-sheet="system-overview"' in r_view_sheet.data
    r_embed_sheet = anon.get(f"/embed/{token}/System%20Overview")
    assert r_embed_sheet.status_code == 200
    assert b'data-initial-sheet="System Overview"' in r_embed_sheet.data

    # Regenerating token invalidates old token and activates new token
    r_regen = owner.post(f"/api/projects/{proj_id}/share", json={"enabled": True, "regenerate": True})
    assert r_regen.status_code == 200
    new_token = r_regen.get_json()["shareToken"]
    assert new_token and new_token != token
    assert anon.get(f"/api/public/projects/{token}").status_code == 404
    assert anon.get(f"/embed/{token}").status_code == 404
    assert anon.get(f"/view/{token}").status_code == 404
    assert anon.get(f"/api/public/projects/{new_token}").status_code == 200
    assert anon.get(f"/embed/{new_token}").status_code == 200

    # Disabling sharing revokes public access immediately
    r_disable = owner.post(f"/api/projects/{proj_id}/share", json={"enabled": False})
    assert r_disable.status_code == 200
    assert r_disable.get_json()["shareEnabled"] is False
    assert r_disable.get_json()["embedUrl"] is None
    assert r_disable.get_json()["viewUrl"] is None
    assert anon.get(f"/api/public/projects/{new_token}").status_code == 404
    assert anon.get(f"/embed/{new_token}").status_code == 404
    assert anon.get(f"/view/{new_token}").status_code == 404


def test_performance_gzip_etag_caching_and_ssr_auth(tmp_path):
    import gzip

    mod = _load_module("simple_wiring_app_perf", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path)})
    client = test_app.test_client()

    # Versioned static assets get immutable cache + gzip compression
    r_js = client.get("/static/editor.js?v=72", headers={"Accept-Encoding": "gzip"})
    assert r_js.status_code == 200
    assert r_js.headers.get("Content-Encoding") == "gzip"
    assert "immutable" in (r_js.headers.get("Cache-Control") or "")
    assert "max-age=31536000" in (r_js.headers.get("Cache-Control") or "")
    decompressed_js = gzip.decompress(r_js.data)
    assert len(r_js.data) < len(decompressed_js) // 3
    assert b"initialBootstrap" in decompressed_js

    # Register & verify SSR logged-in state on GET /
    reg = client.post(
        "/api/auth/register",
        json={
            "displayName": "Alex Builder",
            "email": "perf@example.com",
            "password": "StrongPassword!99",
            "termsAccepted": True,
            "loadSampleProject": True,
        },
    )
    assert reg.status_code == 201
    proj_id = reg.get_json()["activeProjectId"]

    r_home = client.get("/", headers={"Accept-Encoding": "gzip"})
    assert r_home.status_code == 200
    assert r_home.headers.get("Content-Encoding") == "gzip"
    assert "no-store" in (r_home.headers.get("Cache-Control") or "")
    home_html = gzip.decompress(r_home.data).decode("utf-8")
    assert "Alex Builder" in home_html
    assert "Sample Wiring Schematic" in home_html
    assert "Loading…" in home_html
    assert 'id="initialBootstrap"' in home_html
    assert 'id="canvasLoadingOverlay"' in home_html

    # GET /api/project returns gzipped JSON + ETag, and 304 on matching If-None-Match
    r_proj = client.get("/api/project", headers={"Accept-Encoding": "gzip"})
    assert r_proj.status_code == 200
    assert r_proj.headers.get("Content-Encoding") == "gzip"
    etag = r_proj.headers.get("ETag")
    assert etag
    proj_data = json.loads(gzip.decompress(r_proj.data).decode("utf-8"))
    assert proj_data["projectId"] == proj_id

    r_proj_304 = client.get("/api/project", headers={"If-None-Match": etag, "Accept-Encoding": "gzip"})
    assert r_proj_304.status_code == 304
    assert not r_proj_304.data

    # Saving updates updatedAt and invalidates the ETag
    proj_data["name"] = "Updated Fast Schematic"
    r_save = client.put(f"/api/projects/{proj_id}", json={"name": proj_data["name"], "data": proj_data})
    assert r_save.status_code == 200
    r_proj_after = client.get("/api/project", headers={"If-None-Match": etag})
    assert r_proj_after.status_code == 200
    assert r_proj_after.get_json()["name"] == "Updated Fast Schematic"
    assert r_proj_after.headers.get("ETag") != etag


def test_sheet_permalink_routes_and_probe_safety(tmp_path):
    mod = _load_module("simple_wiring_app_sheet_urls", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path)})
    client = test_app.test_client()

    # Single-segment sheet slugs (hyphenated, URL-encoded spaces, trailing slash) render editor HTML
    for path, expected_attr in (
        ("/full-harness", b'data-initial-sheet="full-harness"'),
        ("/full-harness/", b'data-initial-sheet="full-harness"'),
        ("/Full%20Harness", b'data-initial-sheet="Full Harness"'),
    ):
        resp = client.get(path)
        assert resp.status_code == 200, f"Expected 200 for {path}"
        assert expected_attr in resp.data
        assert "no-store" in (resp.headers.get("Cache-Control") or "")

    # Scanner probes, dotted files, reserved paths, and unknown nested routes must still 404
    for bad_path in (
        "/wp-login.php",
        "/wp-admin",
        "/wp-admin/",
        "/.env",
        "/.git",
        "/phpmyadmin",
        "/unknown.txt",
        "/foo/bar",
        "/api/nonexistent",
    ):
        assert client.get(bad_path).status_code == 404, f"Expected 404 for {bad_path}"






def _sample_avionics_system_hdx():
    return {
        "system": {
            "id": "dynon-hdx",
            "name": "Dynon SkyView HDX",
            "shortName": "Dynon HDX",
            "manufacturer": "Dynon Avionics",
            "description": "SkyView HDX EFIS and network modules.",
            "color": "#1d4ed8",
            "category": "primary",
            "manualTitle": "SkyView System Installation Guide",
            "manualRevision": "Rev AM",
        },
        "components": [
            {
                "id": "dynon-hdx1100",
                "systemId": "dynon-hdx",
                "name": "SV-HDX1100 10-inch Display",
                "shortName": "SV-HDX1100",
                "subtitle": "10-inch Primary Flight Display",
                "category": "Display",
                "isMain": True,
                "color": "#1d4ed8",
                "description": "Primary 10-inch touch EFIS display.",
                "manualRef": "Section 4, Table 12",
                "connectors": [
                    {
                        "id": "d37-main",
                        "label": "D37 Main Harness",
                        "shortName": "D37",
                        "presetId": "dsub-37",
                        "layout": "dual-dsub",
                        "gender": "male",
                        "side": "left",
                        "partNumber": "SV-HARNESS-D37",
                        "notes": "Main display power, serial, audio harness",
                        "pins": [
                            {
                                "number": "1",
                                "label": "Primary Power Input (+12V)",
                                "awg": "20",
                                "breaker": "5A",
                                "color": "#ef4444",
                                "stripeColor": "",
                                "colorName": "Red",
                                "notes": "Master bus power",
                            },
                            {
                                "number": "2",
                                "label": "Backup Battery Charge",
                                "awg": "20",
                                "breaker": "",
                                "color": "#94a3b8",
                                "stripeColor": "#2563eb",
                                "colorName": "White/Blue",
                                "notes": "To SV-BAT-320",
                            },
                            {
                                "number": "3",
                                "label": "Power Ground",
                                "awg": "20",
                                "breaker": "",
                                "color": "#1e293b",
                                "stripeColor": "",
                                "colorName": "Black",
                                "notes": "Aircraft ground",
                            },
                        ],
                    }
                ],
            },
            {
                "id": "dynon-sv-oat-340",
                "systemId": "dynon-hdx",
                "name": "SV-OAT-340 OAT Probe",
                "shortName": "SV-OAT-340",
                "subtitle": "Outside Air Temperature Sensor",
                "category": "Sensor / Accessory",
                "isMain": False,
                "color": "#7c3aed",
                "description": "Remote OAT probe for ADAHRS.",
                "manualRef": "Section 5",
                "connectors": [
                    {
                        "id": "oat-pigtail",
                        "label": "OAT 2-Wire Pigtail",
                        "shortName": "OAT",
                        "presetId": "custom",
                        "layout": "single",
                        "gender": "",
                        "side": "right",
                        "partNumber": "100433-003",
                        "notes": "Connects to ADAHRS",
                        "pins": [
                            {
                                "number": "1",
                                "label": "OAT Signal (+)",
                                "awg": "22",
                                "breaker": "",
                                "color": "#eab308",
                                "stripeColor": "",
                                "colorName": "Yellow",
                                "notes": "",
                            },
                            {
                                "number": "2",
                                "label": "OAT Return (-)",
                                "awg": "22",
                                "breaker": "",
                                "color": "#2563eb",
                                "stripeColor": "",
                                "colorName": "Blue",
                                "notes": "",
                            },
                        ],
                    }
                ],
            },
        ],
    }


def _sample_avionics_system_g5():
    return {
        "system": {
            "id": "garmin-g5",
            "name": "Garmin G5",
            "shortName": "Garmin G5",
            "manufacturer": "Garmin",
            "description": "Garmin G5 Electronic Flight Instrument.",
            "color": "#7c3aed",
            "category": "supplemental",
            "manualTitle": "G5 Electronic Flight Instrument Installation Manual",
            "manualRevision": "Rev 31",
        },
        "components": [
            {
                "id": "g5-efi",
                "systemId": "garmin-g5",
                "name": "Garmin G5 Electronic Flight Instrument",
                "shortName": "Garmin G5",
                "subtitle": "Backup Attitude / HSI Indicator",
                "category": "Display",
                "isMain": True,
                "color": "#7c3aed",
                "description": "Compact standby EFIS with CAN bus.",
                "manualRef": "Section 5.3",
                "connectors": [
                    {
                        "id": "p1-d9",
                        "label": "P1 Main (DE-9)",
                        "shortName": "P1",
                        "presetId": "dsub-9",
                        "layout": "dual-dsub",
                        "gender": "male",
                        "side": "left",
                        "partNumber": "DE-9P",
                        "notes": "Main G5 connector",
                        "pins": [
                            {
                                "number": "1",
                                "label": "CAN-H",
                                "awg": "22",
                                "breaker": "",
                                "color": "",
                                "stripeColor": "",
                                "colorName": "",
                                "notes": "Twisted shielded pair",
                            },
                            {
                                "number": "2",
                                "label": "CAN-L",
                                "awg": "22",
                                "breaker": "",
                                "color": "",
                                "stripeColor": "",
                                "colorName": "",
                                "notes": "Twisted shielded pair",
                            },
                        ],
                    }
                ],
            }
        ],
    }


def test_avionics_library_loader_validation_and_caching(tmp_path):
    if PROJECT_DIR not in sys.path:
        sys.path.insert(0, PROJECT_DIR)
    import avionics_library as avlib

    hdx = _sample_avionics_system_hdx()
    g5 = _sample_avionics_system_g5()
    assert avlib.validate_library_data(hdx) == []
    assert avlib.validate_library_data(g5) == []

    # Invalid payloads caught by validate_library_data
    bad_payload = json.loads(json.dumps(hdx))
    bad_payload["system"]["color"] = "not-a-hex"
    bad_payload["components"][0]["connectors"][0]["layout"] = "hex-grid"
    bad_payload["components"][0]["connectors"][0]["gender"] = "unknown"
    bad_payload["components"][0]["connectors"][0]["pins"][0]["stripeColor"] = "#bad"
    bad_payload["components"][0]["connectors"][0]["pins"][1]["number"] = "5"
    bad_payload["components"][0]["connectors"][0]["pins"][2]["colorName"] = ""
    errs = avlib.validate_library_data(bad_payload)
    assert any("system.color" in e for e in errs)
    assert any("layout" in e for e in errs)
    assert any("gender" in e for e in errs)
    assert any("stripeColor" in e for e in errs)
    assert any("not sequential" in e for e in errs)
    assert any("colorName" in e for e in errs)

    # Stripe without primary color is rejected
    bad_stripe = json.loads(json.dumps(g5))
    bad_stripe["components"][0]["connectors"][0]["pins"][0]["stripeColor"] = "#ef4444"
    errs_stripe = avlib.validate_library_data(bad_stripe)
    assert any("without color" in e for e in errs_stripe)

    # Empty library dir returns empty cleanly
    lib_dir = tmp_path / "lib"
    lib_dir.mkdir()
    assert avlib.list_systems(library_dir=str(lib_dir)) == []

    # Write first JSON file and verify automatic detection
    (lib_dir / "dynon_hdx.json").write_text(json.dumps(hdx), encoding="utf-8")
    sys_list_1 = avlib.list_systems(library_dir=str(lib_dir))
    assert len(sys_list_1) == 1
    assert sys_list_1[0]["id"] == "dynon-hdx"
    assert sys_list_1[0]["componentCount"] == 2
    assert sys_list_1[0]["mainComponentCount"] == 1
    assert sys_list_1[0]["connectorCount"] == 2
    fp1 = avlib.get_library_fingerprint(library_dir=str(lib_dir))

    # Add second JSON file and confirm mtime/stat-aware cache automatically picks it up
    (lib_dir / "garmin_g5.json").write_text(json.dumps(g5), encoding="utf-8")
    sys_list_2 = avlib.list_systems(library_dir=str(lib_dir))
    assert [s["id"] for s in sys_list_2] == ["dynon-hdx", "garmin-g5"]
    fp2 = avlib.get_library_fingerprint(library_dir=str(lib_dir))
    assert fp2 != fp1


def test_avionics_library_api_endpoints_and_etag(tmp_path):
    import gzip

    lib_dir = tmp_path / "avionics_lib"
    lib_dir.mkdir()
    (lib_dir / "dynon_hdx.json").write_text(json.dumps(_sample_avionics_system_hdx()), encoding="utf-8")
    (lib_dir / "garmin_g5.json").write_text(json.dumps(_sample_avionics_system_g5()), encoding="utf-8")

    mod = _load_module("simple_wiring_app_avlib", "app.py")
    test_app = mod.create_app(
        {
            "TESTING": True,
            "DATA_DIR": str(tmp_path / "data"),
            "AVIONICS_LIBRARY_DIR": str(lib_dir),
            "DISABLE_RATE_LIMIT": True,
        }
    )
    client = test_app.test_client()

    # /api/catalog includes avionicsSystems metadata
    r_cat = client.get("/api/catalog")
    assert r_cat.status_code == 200
    av_sys = r_cat.get_json()["avionicsSystems"]
    assert [s["id"] for s in av_sys] == ["dynon-hdx", "garmin-g5"]
    assert av_sys[0]["componentCount"] == 2
    assert av_sys[0]["mainComponentCount"] == 1
    assert av_sys[0]["connectorCount"] == 2
    assert av_sys[1]["category"] == "supplemental"

    # /api/library returns all systems + components with ETag & public cache headers
    r_all = client.get("/api/library", headers={"Accept-Encoding": "gzip"})
    assert r_all.status_code == 200
    assert r_all.headers.get("Cache-Control") == "public, max-age=60"
    assert "Cookie" not in (r_all.headers.get("Vary") or "")
    etag_all = r_all.headers.get("ETag")
    assert etag_all
    raw_all = gzip.decompress(r_all.data) if r_all.headers.get("Content-Encoding") == "gzip" else r_all.data
    body_all = json.loads(raw_all.decode("utf-8"))
    assert len(body_all["systems"]) == 2
    assert len(body_all["components"]) == 3
    hdx_comp = next(c for c in body_all["components"] if c["id"] == "dynon-hdx1100")
    assert hdx_comp["systemName"] == "Dynon SkyView HDX"
    assert hdx_comp["connectorCount"] == 1
    assert hdx_comp["pinCount"] == 3
    assert len(hdx_comp["connectors"][0]["pins"]) == 3

    # ETag 304 check
    r_304 = client.get("/api/library", headers={"If-None-Match": etag_all, "Accept-Encoding": "gzip"})
    assert r_304.status_code == 304
    assert not r_304.data

    # System filtering keeps full systems list while filtering components; ignores unknown IDs
    r_hdx = client.get("/api/library?systems=dynon-hdx,nonexistent-system")
    assert r_hdx.status_code == 200
    body_hdx = r_hdx.get_json()
    assert len(body_hdx["systems"]) == 2
    assert {c["id"] for c in body_hdx["components"]} == {"dynon-hdx1100", "dynon-sv-oat-340"}

    # scope=main excludes secondary components
    r_main = client.get("/api/library?systems=dynon-hdx&scope=main")
    assert r_main.status_code == 200
    assert [c["id"] for c in r_main.get_json()["components"]] == ["dynon-hdx1100"]

    # summary=1 omits pins array while preserving pinCount
    r_sum = client.get("/api/library?summary=1")
    assert r_sum.status_code == 200
    for comp in r_sum.get_json()["components"]:
        for conn in comp["connectors"]:
            assert "pins" not in conn
            assert conn["pinCount"] >= 1

    # Full-text search across unselected systems matches pin labels, colorNames, and connector partNumbers
    r_q_color = client.get("/api/library?q=white/blue")
    assert [c["id"] for c in r_q_color.get_json()["components"]] == ["dynon-hdx1100"]

    r_q_part = client.get("/api/library?q=DE-9P")
    assert [c["id"] for c in r_q_part.get_json()["components"]] == ["g5-efi"]

    r_q_pin = client.get("/api/library?q=CAN-H")
    assert [c["id"] for c in r_q_pin.get_json()["components"]] == ["g5-efi"]

    r_q_multi = client.get("/api/library?q=dynon+oat+yellow")
    assert [c["id"] for c in r_q_multi.get_json()["components"]] == ["dynon-sv-oat-340"]

    # Component detail endpoint + ETag 304 + 404
    r_comp = client.get("/api/library/components/dynon-hdx1100")
    assert r_comp.status_code == 200
    assert r_comp.headers.get("Cache-Control") == "public, max-age=60"
    comp_etag = r_comp.headers.get("ETag")
    assert comp_etag
    comp_json = r_comp.get_json()
    assert comp_json["id"] == "dynon-hdx1100"
    assert comp_json["connectors"][0]["pins"][1]["colorName"] == "White/Blue"

    r_comp_304 = client.get("/api/library/components/dynon-hdx1100", headers={"If-None-Match": comp_etag})
    assert r_comp_304.status_code == 304

    assert client.get("/api/library/components/does-not-exist").status_code == 404


def test_project_settings_systems_persistence(tmp_path):
    mod = _load_module("simple_wiring_app_settings", "app.py")
    test_app = mod.create_app(
        {"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True}
    )
    client = test_app.test_client()

    reg = client.post(
        "/api/auth/register",
        json={
            "email": "settings.tester@example.com",
            "password": "StrongPassword!1",
            "termsAccepted": True,
        },
    )
    assert reg.status_code == 201

    # Default blank project includes settings.systems = []
    default_proj = client.get("/api/project").get_json()
    assert default_proj["settings"] == {"systems": []}

    # POST /api/projects with systems array sanitizes duplicates/empties/non-strings
    r_create = client.post(
        "/api/projects",
        json={
            "name": "Mixed Avionics Panel",
            "template": "blank",
            "systems": ["dynon-hdx", "  garmin-g5 ", "", "dynon-hdx", 42, None],
        },
    )
    assert r_create.status_code == 201
    created = r_create.get_json()
    assert created["data"]["settings"] == {"systems": ["dynon-hdx", "garmin-g5"]}

    # POST /api/projects starter template with systems also persists settings.systems
    r_starter = client.post(
        "/api/projects",
        json={
            "name": "G3X Starter",
            "template": "starter",
            "systems": ["garmin-g3x"],
        },
    )
    assert r_starter.status_code == 201
    assert r_starter.get_json()["data"]["settings"] == {"systems": ["garmin-g3x"]}

    # PUT /api/projects/<id> updates and persists settings.systems and settings.drawing
    updated_data = dict(created["data"])
    updated_data["settings"] = {
        "systems": ["garmin-g3x", "garmin-g5", ""],
        "drawing": {
            "title": "  Main Avionics Bus Schematic ",
            "drawnBy": "Alex Builder",
            "revision": "Rev B",
            "drawingNumber": "SW-101",
            "notes": "Garmin G3X Touch + G5 Standby",
            "paperSize": "ansi-b",
            "style": "manual-color",
            "showZoneGrid": True,
            "showTitleBlock": True,
            "showLegend": True,
            "showWireSpecs": True,
            "showSchedule": False,
            "hideUnconnectedPins": True,
            "singleColumnConnectors": True,
            "ignoredExtra": 12345,
        },
    }
    r_put = client.put(
        f"/api/projects/{created['id']}",
        json={"name": "Mixed Avionics Panel", "data": updated_data},
    )
    assert r_put.status_code == 200
    reloaded = client.get(f"/api/projects/{created['id']}").get_json()
    assert reloaded["data"]["settings"] == {
        "systems": ["garmin-g3x", "garmin-g5"],
        "drawing": {
            "title": "Main Avionics Bus Schematic",
            "drawnBy": "Alex Builder",
            "revision": "Rev B",
            "drawingNumber": "SW-101",
            "notes": "Garmin G3X Touch + G5 Standby",
            "paperSize": "ansi-b",
            "style": "manual-color",
            "showZoneGrid": True,
            "showTitleBlock": True,
            "showLegend": True,
            "showWireSpecs": True,
            "showSchedule": False,
            "hideUnconnectedPins": True,
            "singleColumnConnectors": True,
        },
    }

    # PUT /api/project also preserves settings.drawing cleanly
    updated_data2 = dict(reloaded["data"])
    updated_data2["settings"]["drawing"]["revision"] = "Rev C"
    r_put_active = client.put("/api/project", json=updated_data2)
    assert r_put_active.status_code == 200
    reloaded_active = client.get("/api/project").get_json()
    assert reloaded_active["settings"]["drawing"]["revision"] == "Rev C"
    assert reloaded_active["settings"]["systems"] == ["garmin-g3x", "garmin-g5"]

    # Backward-compatible v1 project without settings loads cleanly with empty systems list
    legacy_payload = {
        "version": 1,
        "name": "Legacy Schematic",
        "pages": [{"id": "p1", "name": "Sheet 1", "boxes": [], "wires": [], "terminations": [], "notes": []}],
    }
    assert client.put(
        f"/api/projects/{created['id']}",
        json={"name": "Legacy Schematic", "data": legacy_payload},
    ).status_code == 200
    reloaded_legacy = client.get(f"/api/projects/{created['id']}").get_json()
    assert reloaded_legacy["data"]["version"] == 1
    assert reloaded_legacy["data"]["settings"] == {"systems": []}


def test_repo_avionics_library_json_files_valid(tmp_path):
    if PROJECT_DIR not in sys.path:
        sys.path.insert(0, PROJECT_DIR)
    import avionics_library as avlib

    lib_dir = os.path.join(PROJECT_DIR, "avionics_library")
    json_files = sorted(
        f for f in os.listdir(lib_dir) if f.endswith(".json") and not f.startswith(".")
    )

    seen_system_ids = set()
    seen_component_ids = set()
    total_components = 0

    canonical_categories = {
        "Display",
        "AHRS / Air Data",
        "Engine Monitor",
        "Engine Sensor",
        "Navigation",
        "Radio / Audio",
        "Transponder / ADS-B",
        "Autopilot",
        "Power / Distribution",
        "Interface / Adapter",
        "Ignition / EFI",
        "Lighting",
        "Safety / ELT",
        "Switch / Control",
        "Sensor / Accessory",
    }

    for fname in json_files:
        fpath = os.path.join(lib_dir, fname)
        with open(fpath, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        errors = avlib.validate_library_data(data)
        assert errors == [], f"Schema validation errors in {fname}: {errors[:10]}"

        sys_id = data["system"]["id"]
        assert sys_id not in seen_system_ids, f"Duplicate system id {sys_id!r} in {fname}"
        seen_system_ids.add(sys_id)

        for comp in data["components"]:
            cid = comp["id"]
            assert cid not in seen_component_ids, f"Duplicate global component id {cid!r} in {fname}"
            seen_component_ids.add(cid)
            assert comp["category"] in canonical_categories, (
                f"Non-canonical category {comp['category']!r} in {fname} {cid}"
            )
            total_components += 1
            assert len(comp["connectors"]) >= 1
            for conn in comp["connectors"]:
                assert len(conn["pins"]) >= 1
                assert "(M)" not in conn["label"] and "(F)" not in conn["label"], (
                    f"Redundant gender suffix in {fname} {cid}.{conn['id']}: {conn['label']}"
                )
                for pin in conn["pins"]:
                    assert len(pin["label"]) <= 18, (
                        f"Pin label > 18 chars in {fname} {cid}.{conn['id']}.{pin['number']}: {pin['label']!r}"
                    )

    expected_order = [
        "dynon-hdx",
        "garmin-g3x",
        "garmin-axis",
        "grt-avionics",
        "afs-efis",
        "mgl-iefis",
        "kanardia",
        "garmin-g5",
        "vertical-power",
        "afs-acm",
        "uavionix",
        "trig-avionics",
        "ps-engineering",
        "ifr-navigators",
        "experimental-accessories",
        "ignition-efi",
        "power-trim",
        "elts",
    ]
    assert len(expected_order) == 18
    assert set(expected_order).issubset(seen_system_ids)

    # Verify live app /api/catalog & /api/library serve all 18 JSON files cleanly
    mod = _load_module("simple_wiring_app_repo_lib", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path)})
    client = test_app.test_client()
    r_cat = client.get("/api/catalog")
    assert r_cat.status_code == 200
    cat_sys_ids = [s["id"] for s in r_cat.get_json()["avionicsSystems"]]
    assert cat_sys_ids == expected_order
    r_lib = client.get("/api/library")
    assert r_lib.status_code == 200
    payload = r_lib.get_json()
    assert len(payload["systems"]) == len(json_files)
    assert len(payload["components"]) == total_components

    # Relevance-tiered search: direct identity matches rank #1 and suppress cross-ref noise
    r_hdx = client.get("/api/library?q=HDX1100")
    assert r_hdx.status_code == 200
    hdx_ids = [c["id"] for c in r_hdx.get_json()["components"]]
    assert hdx_ids[0] == "dynon-sv-hdx1100"
    assert "dynon-sv-hdx800" not in hdx_ids

    r_gps175 = client.get("/api/library?q=gps+175")
    assert r_gps175.status_code == 200
    gps175_ids = [c["id"] for c in r_gps175.get_json()["components"]]
    assert gps175_ids[0] == "nav-gps-175"
    assert "afsefis-af5600-5500-5400" not in gps175_ids
    assert "g5-efi" not in gps175_ids

    # Pinout / wire-signal searches without Tier 1 identity match still return matching components
    r_can = client.get("/api/library?q=CAN+Hi")
    assert r_can.status_code == 200
    can_ids = {c["id"] for c in r_can.get_json()["components"]}
    assert "g3x-gdu-460-465" in can_ids and "g5-efi" in can_ids


def _build_canvas_box_from_lib(comp_id: str, box_id: str, x: float, y: float, stamp_ids: bool = True):
    if PROJECT_DIR not in sys.path:
        sys.path.insert(0, PROJECT_DIR)
    import avionics_library as avlib

    comp = avlib.get_component(comp_id)
    assert comp is not None, f"Missing library component {comp_id}"
    conns = []
    for c_idx, lc in enumerate(comp["connectors"], start=1):
        cid = f"{box_id}-c{c_idx}"
        pins = []
        for p_idx, lp in enumerate(lc["pins"], start=1):
            pins.append(
                {
                    "id": f"{cid}-p{p_idx}",
                    "number": lp["number"],
                    "label": lp["label"],
                    "awg": lp["awg"],
                    "color": lp["color"],
                    "stripeColor": lp["stripeColor"],
                    "colorName": lp["colorName"],
                }
            )
        cobj = {
            "id": cid,
            "label": lc["label"],
            "shortName": lc["shortName"],
            "presetId": lc["presetId"],
            "pins": pins,
        }
        if stamp_ids:
            cobj["libraryConnectorId"] = lc["id"]
        conns.append(cobj)

    box = {
        "id": box_id,
        "label": comp["shortName"],
        "subtitle": comp["subtitle"],
        "x": x,
        "y": y,
        "width": 240,
        "height": 220,
        "connectors": conns,
    }
    if stamp_ids:
        box["libraryComponentId"] = comp["id"]
        box["librarySystemId"] = comp["systemId"]
    return box


def _plan_to_existing_sheet_wires(plan):
    sheet_wires = []
    seq = 0
    for grp in plan["groups"]:
        for w in grp["wires"]:
            seq += 1
            sheet_wires.append(
                {
                    "id": f"w-{seq}",
                    "from": {
                        "kind": "pin",
                        "boxId": w["fromBoxId"],
                        "connectorId": w["fromConnId"],
                        "pinId": w["fromPinId"],
                    },
                    "to": {
                        "kind": "pin",
                        "boxId": w["toBoxId"],
                        "connectorId": w["toConnId"],
                        "pinId": w["toPinId"],
                    },
                }
            )
    return sheet_wires


def test_autowire_garmin_g3x_and_g5_can_termination_and_idempotency(tmp_path):
    mod = _load_module("simple_wiring_app_aw_g3x", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    # Validation checks
    assert client.post("/api/autowire/plan", json={"wires": []}).status_code == 400
    assert client.post("/api/autowire/plan", json={"boxes": "bad"}).status_code == 400

    boxes = [
        _build_canvas_box_from_lib("g3x-gdu-460-465", "b-gdu", 100, 100),
        _build_canvas_box_from_lib("g3x-gsu-25", "b-gsu25", 350, 100),
        _build_canvas_box_from_lib("g3x-gea-24", "b-gea24", 600, 100),
        _build_canvas_box_from_lib("g3x-gmu-11", "b-gmu11", 850, 100),
        _build_canvas_box_from_lib("g3x-gi-260", "b-gi260", 1100, 100),
        _build_canvas_box_from_lib("g3x-gmc-507", "b-gmc507", 1350, 100),
        _build_canvas_box_from_lib("g3x-gsa-28", "b-gsa28", 1600, 100),
        _build_canvas_box_from_lib("g3x-gad-29", "b-gad29", 1850, 100),
        _build_canvas_box_from_lib("g5-efi", "b-g5", 2100, 100),
        _build_canvas_box_from_lib("g3x-gtp-59", "b-gtp59", 350, 400),
        _build_canvas_box_from_lib("g3x-config-module", "b-cfg", 100, 400),
        _build_canvas_box_from_lib("g3x-gnx-375", "b-gnx375", 1850, 400),
        _build_canvas_box_from_lib("g3x-gma-240-245", "b-gma", 600, 400),
        _build_canvas_box_from_lib("g3x-gtr-20", "b-gtr20", 850, 400),
    ]

    resp = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": [], "options": {"skipWiredPins": True}})
    assert resp.status_code == 200
    plan = resp.get_json()
    assert plan["ok"] is True
    assert plan["stats"]["matchedBoxes"] == len(boxes)
    assert plan["stats"]["totalWires"] > 40

    by_cat = {g["category"]: g for g in plan["groups"]}
    assert {"can", "dedicated", "serial", "arinc", "audio"}.issubset(by_cat.keys())

    # CAN bus joins G3X + G5 (10 CAN-capable nodes total), with EXACTLY 2 end-node 120-ohm jumpers!
    can_grp = by_cat["can"]
    assert "120Ω TERM" in can_grp["summary"]
    term_wires = [w for w in can_grp["wires"] if "120Ω" in w["label"]]
    assert len(term_wires) == 2
    # Both end nodes must be distinct end-preferred boxes (NEVER middle nodes and NEVER GI 260!)
    term_boxes = {w["fromBoxId"] for w in term_wires}
    assert len(term_boxes) == 2
    assert "b-gi260" not in term_boxes
    assert all(w["fromBoxId"] == w["toBoxId"] for w in term_wires)
    # 11 CAN nodes (incl. GMA 245R p2401 36/37) = 10 hops * 2 wires (20) + 2 termination jumpers = 22 CAN wires
    assert len(can_grp["wires"]) == 22
    assert len(can_grp["wireGroups"]) == 10

    # Dedicated links include Config Module <-> GDU 460 (4 wires) and GTP 59 <-> GSU 25 (3 wires)
    ded_wires = by_cat["dedicated"]["wires"]
    cfg_wires = [w for w in ded_wires if w["fromBoxId"] == "b-cfg" and w["toBoxId"] == "b-gdu"]
    assert len(cfg_wires) == 4
    assert {(w["fromPinNumber"], w["toPinNumber"]) for w in cfg_wires} == {
        ("1", "49"), ("2", "33"), ("3", "50"), ("4", "17")
    }
    oat_wires = [w for w in ded_wires if w["fromBoxId"] == "b-gtp59" and w["toBoxId"] == "b-gsu25"]
    assert len(oat_wires) == 3
    assert {(w["fromPinNumber"], w["toPinNumber"]) for w in oat_wires} == {("1", "1"), ("2", "2"), ("3", "3")}

    # ARINC 429 GAD 29 <-> GNX 375 (4 wires: 2 TX, 2 RX)
    assert len(by_cat["arinc"]["wires"]) == 4

    # Idempotency: re-running Auto-Wire with the applied wires returns 0 duplicate wires!
    existing = _plan_to_existing_sheet_wires(plan)
    resp2 = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": existing, "options": {"skipWiredPins": True}})
    assert resp2.status_code == 200
    plan2 = resp2.get_json()
    assert plan2["stats"]["totalWires"] == 0
    assert plan2["stats"]["skippedExisting"] > 0


def test_autowire_dynon_hdx_full_panel_and_mixed_g5(tmp_path):
    mod = _load_module("simple_wiring_app_aw_hdx", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    boxes = [
        _build_canvas_box_from_lib("dynon-sv-hdx1100", "b-hdx1", 100, 100),
        _build_canvas_box_from_lib("dynon-sv-hdx1100", "b-hdx2", 400, 100),
        _build_canvas_box_from_lib("dynon-sv-net-hub", "b-hub", 700, 100),
        _build_canvas_box_from_lib("dynon-sv-adahrs-200", "b-adahrs", 1000, 100),
        _build_canvas_box_from_lib("dynon-sv-ems-220", "b-ems", 1300, 100),
        _build_canvas_box_from_lib("dynon-sv-ap-servo", "b-servo", 1600, 100),
        _build_canvas_box_from_lib("dynon-sv-oat-340", "b-oat", 1000, 380),
        _build_canvas_box_from_lib("dynon-sv-bat-320", "b-bat", 100, 380),
        _build_canvas_box_from_lib("dynon-sv-gps-2020", "b-gps", 400, 380),
        _build_canvas_box_from_lib("dynon-sv-xpndr-261-262-263", "b-xpndr", 700, 380),
        _build_canvas_box_from_lib("dynon-sv-adsb-472", "b-adsb", 1300, 380),
        _build_canvas_box_from_lib("dynon-sv-com-panel", "b-companel", 100, 660),
        _build_canvas_box_from_lib("dynon-sv-com-t25-t8", "b-com", 400, 660),
        _build_canvas_box_from_lib("dynon-sv-intercom-2s", "b-intercom", 700, 660),
        # Mixed Garmin G5 backup island (should form its own independent CAN bus!)
        _build_canvas_box_from_lib("g5-efi", "b-g5", 1000, 660),
        _build_canvas_box_from_lib("g5-gmu11", "b-gmu11", 1300, 660),
        _build_canvas_box_from_lib("g5-can-terminator", "b-term", 1600, 660),
    ]

    resp = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": []})
    assert resp.status_code == 200
    plan = resp.get_json()
    by_cat = {g["category"]: g for g in plan["groups"]}
    assert {"can", "svnet", "ethernet", "dedicated", "serial", "audio"}.issubset(by_cat.keys())

    # CRITICAL SAFETY CHECK: SV-AP-SERVO only connects data pins 1, 4, 6, 8 on SV-NET!
    svnet_wires = by_cat["svnet"]["wires"]
    servo_wires = [w for w in svnet_wires if "b-servo" in (w["fromBoxId"], w["toBoxId"])]
    assert len(servo_wires) == 4
    servo_pins = {w["toPinNumber"] if w["toBoxId"] == "b-servo" else w["fromPinNumber"] for w in servo_wires}
    assert servo_pins == {"1", "4", "6", "8"}

    # SV-GPS-2020 must get Serial Port 5 (pins 11, 12) on BOTH HDX displays and NOT connect to XPNDR!
    serial_wires = by_cat["serial"]["wires"]
    gps_wires = [w for w in serial_wires if w["fromBoxId"] == "b-gps"]
    assert len(gps_wires) == 8  # 4 wires x 2 displays
    assert all(w["toBoxId"] in ("b-hdx1", "b-hdx2") for w in gps_wires)
    gps_disp_pins = {w["toPinNumber"] for w in gps_wires}
    assert gps_disp_pins == {"29", "24", "11", "12"}

    # SV-XPNDR has mandatory harness loopbacks (1<->2, 12<->13)
    ded_wires = by_cat["dedicated"]["wires"]
    xpdr_loops = [w for w in ded_wires if w["fromBoxId"] == "b-xpndr" and w["toBoxId"] == "b-xpndr"]
    assert len(xpdr_loops) == 2

    # Dual HDX displays get Ethernet Sync cross-link
    eth_wires = by_cat["ethernet"]["wires"]
    assert len(eth_wires) == 1
    assert {eth_wires[0]["fromBoxId"], eth_wires[0]["toBoxId"]} == {"b-hdx1", "b-hdx2"}

    # Mixed G5 + GMU 11 CAN bus stays strictly separate from Dynon SV-NET, attaches g5-can-terminator,
    # and warns about the other end needing a 120-ohm terminator!
    can_wires = by_cat["can"]["wires"]
    can_box_ids = {w["fromBoxId"] for w in can_wires} | {w["toBoxId"] for w in can_wires}
    assert can_box_ids == {"b-g5", "b-gmu11", "b-term"}
    assert any(a["level"] == "warning" and "120Ω" in a["message"] for a in plan["advisories"])

    # Idempotency check
    existing = _plan_to_existing_sheet_wires(plan)
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": existing}).get_json()
    assert plan2["stats"]["totalWires"] == 0
    assert plan2["stats"]["skippedExisting"] > 0


def test_autowire_garmin_axis_panel_and_fallback_matching(tmp_path):
    mod = _load_module("simple_wiring_app_aw_axis", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    # Mix stamped boxes + unstamped fallback boxes + 1 custom box
    boxes = [
        _build_canvas_box_from_lib("axis-gdu-116c", "b-116c-1", 100, 100, stamp_ids=False),
        _build_canvas_box_from_lib("axis-gdu-116c", "b-116c-2", 400, 100, stamp_ids=True),
        _build_canvas_box_from_lib("axis-gsu-75", "b-gsu75", 700, 100, stamp_ids=True),
        _build_canvas_box_from_lib("axis-gea-110", "b-gea110", 1000, 100, stamp_ids=True),
        _build_canvas_box_from_lib("axis-gtr-205r", "b-gtr205r", 1300, 100, stamp_ids=True),
        _build_canvas_box_from_lib("axis-gtp-59", "b-gtp59", 700, 400, stamp_ids=True),
        _build_canvas_box_from_lib("axis-gmu-44b", "b-gmu44b", 1000, 400, stamp_ids=True),
        _build_canvas_box_from_lib("axis-config-module", "b-cfg", 100, 400, stamp_ids=True),
        {"id": "b-custom", "label": "Custom Relay Box", "x": 1600, "y": 100, "connectors": []},
    ]

    plan = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": []}).get_json()
    assert plan["stats"]["totalBoxes"] == 9
    assert plan["stats"]["matchedBoxes"] == 8  # includes unstamped b-116c-1!
    assert any("custom/non-library" in a["message"] for a in plan["advisories"])

    by_cat = {g["category"]: g for g in plan["groups"]}
    assert {"can", "ethernet", "dedicated", "audio"}.issubset(by_cat.keys())

    # GTR 205R uses HSDB (NOT CAN) when paired with AXIS GDU per Fig B-2.6!
    can_boxes = {w["fromBoxId"] for w in by_cat["can"]["wires"]} | {w["toBoxId"] for w in by_cat["can"]["wires"]}
    assert can_boxes == {"b-116c-1", "b-116c-2"}
    eth_boxes = {w["fromBoxId"] for w in by_cat["ethernet"]["wires"]} | {w["toBoxId"] for w in by_cat["ethernet"]["wires"]}
    assert eth_boxes == {"b-116c-1", "b-116c-2", "b-gtr205r"}
    assert len(by_cat["ethernet"]["wires"]) == 8  # 4 wires GDU1<->GDU2 + 4 wires GDU1<->GTR205R

    # Idempotency check
    existing = _plan_to_existing_sheet_wires(plan)
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": existing}).get_json()
    assert plan2["stats"]["totalWires"] == 0


def test_autowire_vpx_pps_with_dynon_hdx(tmp_path):
    mod = _load_module("simple_wiring_app_aw_vpx_hdx", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    boxes = [
        _build_canvas_box_from_lib("vp-pps", "b-pps", 100, 100),
        _build_canvas_box_from_lib("vp-x-pro", "b-vpx", 400, 100),
        _build_canvas_box_from_lib("vp-pps-controls", "b-ctrl", 100, 400),
        _build_canvas_box_from_lib("dynon-sv-hdx1100", "b-hdx1", 700, 100),
        _build_canvas_box_from_lib("dynon-sv-hdx1100", "b-hdx2", 1000, 100),
        _build_canvas_box_from_lib("dynon-sv-ems-220", "b-ems", 700, 400),
        _build_canvas_box_from_lib("vp-ray-allen-trim", "b-trim", 400, 400),
        _build_canvas_box_from_lib("vp-ray-allen-pos12", "b-flap", 400, 680),
    ]

    plan = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": []}).get_json()
    assert plan["ok"] is True
    assert plan["stats"]["matchedBoxes"] == len(boxes)

    by_cat = {g["category"]: g for g in plan["groups"]}
    assert {"dedicated", "serial", "svnet", "ethernet"}.issubset(by_cat.keys())

    ded_wires = by_cat["dedicated"]["wires"]
    # PPS BUS -> VP-X Power Lug + PPS J1-10 -> VP-X J2-11
    pps_vpx = [w for w in ded_wires if w["fromBoxId"] == "b-pps" and w["toBoxId"] == "b-vpx"]
    assert {(w["fromPinNumber"], w["toPinNumber"]) for w in pps_vpx} == {("BUS", "1"), ("10", "11")}
    # Starter goes through vp-pps-controls (NEVER directly J10-1 -> PPS J1-3)
    assert any(w["fromBoxId"] == "b-vpx" and w["fromPinNumber"] == "1" and w["toBoxId"] == "b-ctrl" for w in ded_wires)
    assert any(w["fromBoxId"] == "b-ctrl" and w["toBoxId"] == "b-pps" and w["toPinNumber"] == "3" for w in ded_wires)
    assert not any(w["fromBoxId"] == "b-vpx" and w["toBoxId"] == "b-pps" and w["toPinNumber"] == "3" for w in ded_wires)
    # PPS Alternator Shunt (J1-19/18) -> SV-EMS-220 (d37-ems 24/25)
    shunt_wires = [w for w in ded_wires if w["fromBoxId"] == "b-pps" and w["toBoxId"] == "b-ems"]
    assert {(w["fromPinNumber"], w["toPinNumber"]) for w in shunt_wires} == {("19", "24"), ("18", "25")}
    # VP-X Primary EFIS Power (J12-9) -> HDX #1 pins 1 & 20
    efis_pwr = [w for w in ded_wires if w["fromBoxId"] == "b-vpx" and w["toBoxId"] == "b-hdx1"]
    assert {(w["fromPinNumber"], w["toPinNumber"]) for w in efis_pwr} == {("9", "1"), ("9", "20")}

    # VP-X RS-232 (J1-20/21/22) parallel to BOTH HDX displays on Serial Port 2 (pins 5/6)
    ser_wires = by_cat["serial"]["wires"]
    vpx_ser = [w for w in ser_wires if "b-vpx" in (w["fromBoxId"], w["toBoxId"])]
    assert len(vpx_ser) == 6  # 3 wires x 2 displays

    # Idempotency check
    existing = _plan_to_existing_sheet_wires(plan)
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": existing}).get_json()
    assert plan2["stats"]["totalWires"] == 0
    assert plan2["stats"]["skippedExisting"] > 0


def test_autowire_vpx_pps_with_garmin_g3x(tmp_path):
    mod = _load_module("simple_wiring_app_aw_vpx_g3x", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    boxes = [
        _build_canvas_box_from_lib("vp-pps", "b-pps", 100, 100),
        _build_canvas_box_from_lib("vp-x-sport", "b-vpx", 400, 100),
        _build_canvas_box_from_lib("g3x-gdu-460-465", "b-gdu", 700, 100),
        _build_canvas_box_from_lib("g3x-gsu-25", "b-gsu", 1000, 100),
        _build_canvas_box_from_lib("g3x-gea-24", "b-gea", 700, 400),
        _build_canvas_box_from_lib("g3x-gsa-28", "b-gsa", 1000, 400),
    ]

    plan = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": []}).get_json()
    assert plan["ok"] is True
    by_cat = {g["category"]: g for g in plan["groups"]}
    assert {"can", "dedicated", "serial"}.issubset(by_cat.keys())

    # Without vp-pps-controls, starter safety warning MUST be emitted (never direct J10-1 -> J1-3)
    assert any(a["level"] == "warning" and "J10-1" in a["message"] and "J1-3" in a["message"] for a in plan["advisories"])
    # GSA 28 + VP-X auto-trim advisory emitted
    assert any("GSA 28" in a["message"] for a in plan["advisories"])

    # PPS Alt & Batt current shunts -> GEA 24 J243 (37/36, 35/34)
    ded_wires = by_cat["dedicated"]["wires"]
    gea_shunts = [w for w in ded_wires if w["fromBoxId"] == "b-pps" and w["toBoxId"] == "b-gea"]
    assert {(w["fromPinNumber"], w["toPinNumber"]) for w in gea_shunts} == {
        ("19", "37"), ("18", "36"), ("9", "35"), ("20", "34")
    }
    # VP-X Primary EFIS Power J12-9 -> GDU 460 Power 1 (pin 32)
    assert any(w["fromBoxId"] == "b-vpx" and w["fromPinNumber"] == "9" and w["toBoxId"] == "b-gdu" and w["toPinNumber"] == "32" for w in ded_wires)

    # VP-X RS-232 J1-20/22/21 -> GDU 460 RS-232
    ser_wires = by_cat["serial"]["wires"]
    vpx_ser = [w for w in ser_wires if "b-vpx" in (w["fromBoxId"], w["toBoxId"])]
    assert len(vpx_ser) == 3

    # Idempotency check
    existing = _plan_to_existing_sheet_wires(plan)
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": existing}).get_json()
    assert plan2["stats"]["totalWires"] == 0


def test_autowire_advanced_acm_with_dynon_hdx(tmp_path):
    mod = _load_module("simple_wiring_app_aw_acm", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    boxes = [
        _build_canvas_box_from_lib("acm-ecb", "b-acm", 400, 100),
        _build_canvas_box_from_lib("dynon-sv-hdx1100", "b-hdx1", 100, 100),
        _build_canvas_box_from_lib("dynon-sv-adahrs-200", "b-adahrs", 700, 100),
        _build_canvas_box_from_lib("dynon-sv-ems-220", "b-ems", 1000, 100),
        _build_canvas_box_from_lib("dynon-sv-gps-2020", "b-gps", 100, 420),
        _build_canvas_box_from_lib("dynon-sv-xpndr-261-262-263", "b-xpndr", 400, 420),
        _build_canvas_box_from_lib("dynon-sv-adsb-472", "b-adsb", 700, 420),
        _build_canvas_box_from_lib("dynon-sv-bat-320", "b-bat", 1000, 420),
        _build_canvas_box_from_lib("dynon-sv-intercom-2s", "b-ic", 100, 740),
        _build_canvas_box_from_lib("dynon-sv-com-425", "b-com", 400, 740),
        _build_canvas_box_from_lib("dynon-sv-ap-panel", "b-ap", 700, 740),
        _build_canvas_box_from_lib("dynon-sv-ap-servo", "b-srv-roll", 1000, 740),
        _build_canvas_box_from_lib("dynon-sv-ap-servo", "b-srv-pitch", 1300, 740),
        _build_canvas_box_from_lib("acm-master-switch", "b-msw", 1300, 100),
        _build_canvas_box_from_lib("acm-lower-switch", "b-lsw", 1300, 420),
        _build_canvas_box_from_lib("g5-efi", "b-g5", 1600, 100),
    ]

    plan = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": []}).get_json()
    assert plan["ok"] is True
    assert plan["stats"]["matchedBoxes"] == len(boxes)

    by_cat = {g["category"]: g for g in plan["groups"]}
    assert {"svnet", "dedicated"}.issubset(by_cat.keys())

    # SV-NET uses ACM integrated 4-port hub (hdx1, adahrs, ems, ap-panel), and NEVER wires ap-servos to sv-net!
    svnet_wires = by_cat["svnet"]["wires"]
    assert all("b-srv-roll" not in (w["fromBoxId"], w["toBoxId"]) for w in svnet_wires)
    assert all("b-srv-pitch" not in (w["fromBoxId"], w["toBoxId"]) for w in svnet_wires)
    assert any("b-acm" in (w["fromBoxId"], w["toBoxId"]) for w in svnet_wires)

    ded_wires = by_cat["dedicated"]["wires"]
    # ACM efis-pfd <-> HDX1100 d37-main (all 25 P/N 57200 wires)
    acm_hdx = [w for w in ded_wires if {w["fromBoxId"], w["toBoxId"]} == {"b-acm", "b-hdx1"}]
    assert len(acm_hdx) == 25
    # Both Roll & Pitch servos wired directly to ACM ap-servos (7 wires each = 14)
    acm_srv = [w for w in ded_wires if w["fromBoxId"] == "b-acm" and w["toBoxId"] in ("b-srv-roll", "b-srv-pitch")]
    assert len(acm_srv) == 14
    # XPNDR, GPS, ADSB, BAT, Intercom, COM-425, AP Panel, Master/Lower switches, and G5 Backup EFIS wired to ACM
    for target in ("b-xpndr", "b-gps", "b-adsb", "b-bat", "b-ic", "b-com", "b-ap", "b-msw", "b-lsw", "b-g5"):
        assert any(target in (w["fromBoxId"], w["toBoxId"]) and "b-acm" in (w["fromBoxId"], w["toBoxId"]) for w in ded_wires), (
            f"Expected ACM link to {target}"
        )
    # Direct HDX-to-GPS/XPNDR/ADSB serial wiring must NOT collide when ACM is hubbing them
    assert "serial" not in by_cat

    # Idempotency check
    existing = _plan_to_existing_sheet_wires(plan)
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": existing}).get_json()
    assert plan2["stats"]["totalWires"] == 0
    assert plan2["stats"]["skippedExisting"] > 0


def test_autowire_dynon_engine_sensor_pack_and_individual_sensors(tmp_path):
    mod = _load_module("simple_wiring_app_aw_sens_hdx", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    boxes = [
        _build_canvas_box_from_lib("dynon-sv-ems-220", "b-ems", 100, 100),
        _build_canvas_box_from_lib("dynon-pack-emskit-l4c", "b-pack", 450, 100),
        _build_canvas_box_from_lib("dynon-sensor-fuel-flow", "b-ff", 450, 500),
        _build_canvas_box_from_lib("dynon-sensor-fuel-level", "b-fqty", 800, 500),
    ]

    plan = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": []}).get_json()
    assert plan["ok"] is True
    assert plan["stats"]["matchedBoxes"] == 4
    by_cat = {g["category"]: g for g in plan["groups"]}
    assert "sensors" in by_cat

    s_grp = by_cat["sensors"]
    # 32 wires from EMSKIT-L4C + 3 from FT-60 + 4 from L/R Fuel Level = 39 wires
    assert len(s_grp["wires"]) == 39
    # Verify key pin mappings & sensor wire colors
    assert any(
        w["fromBoxId"] == "b-pack" and w["fromPinNumber"] == "3" and w["toBoxId"] == "b-ems" and w["toPinNumber"] == "6"
        and w["color"] == "#16a34a"
        for w in s_grp["wires"]
    )
    assert any(
        w["fromBoxId"] == "b-ff" and w["fromPinNumber"] == "3" and w["toBoxId"] == "b-ems" and w["toPinNumber"] == "14"
        for w in s_grp["wires"]
    )
    assert any(
        w["fromBoxId"] == "b-fqty" and w["fromPinNumber"] == "1" and w["toBoxId"] == "b-ems" and w["toPinNumber"] == "20"
        for w in s_grp["wires"]
    )
    # All 8 thermocouple pairs (4 CHT + 4 EGT) + sensor bundles grouped cleanly
    assert len(s_grp["wireGroups"]) >= 12

    # Idempotency on re-run
    existing = _plan_to_existing_sheet_wires(plan)
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": existing}).get_json()
    assert plan2["stats"]["totalWires"] == 0
    assert plan2["stats"]["skippedExisting"] >= 39

    # Rotax iS pack warns on SV-EMS-220 and wires cleanly to SV-EMS-221
    rtx_warn_plan = client.post(
        "/api/autowire/plan",
        json={
            "boxes": [
                _build_canvas_box_from_lib("dynon-sv-ems-220", "b-ems220", 100, 100),
                _build_canvas_box_from_lib("dynon-pack-emskit-rtxis", "b-rtxis", 400, 100),
            ],
            "wires": [],
        },
    ).get_json()
    assert any(a["level"] == "warning" and "SV-EMS-221" in a["message"] for a in rtx_warn_plan["advisories"])

    rtx_ok_plan = client.post(
        "/api/autowire/plan",
        json={
            "boxes": [
                _build_canvas_box_from_lib("dynon-sv-ems-221", "b-ems221", 100, 100),
                _build_canvas_box_from_lib("dynon-pack-emskit-rtxis", "b-rtxis", 400, 100),
            ],
            "wires": [],
        },
    ).get_json()
    assert rtx_ok_plan["stats"]["totalWires"] == 9


def test_autowire_garmin_g3x_engine_sensor_pack_and_idempotency(tmp_path):
    mod = _load_module("simple_wiring_app_aw_sens_g3x", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    boxes = [
        _build_canvas_box_from_lib("g3x-gea-24", "b-gea24", 100, 100),
        _build_canvas_box_from_lib("g3x-pack-4cyl-lyc-cont", "b-pack4", 500, 100),
    ]

    plan = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": []}).get_json()
    assert plan["ok"] is True
    by_cat = {g["category"]: g for g in plan["groups"]}
    assert "sensors" in by_cat
    s_grp = by_cat["sensors"]
    # 9 pressures + 7 temps/flow/shunt + 7 rpm/fuel qty + 8 CHT + 8 EGT = 39 wires
    assert len(s_grp["wires"]) == 39
    assert len(s_grp["wireGroups"]) == 11  # 3 multi-wire bundles + 4 CHT + 4 EGT pairs

    # Check Type K thermocouple colors preserved
    cht1_plus = next(w for w in s_grp["wires"] if w["label"] == "CHT 1+")
    assert cht1_plus["color"] == "#eab308"
    assert cht1_plus["toPinNumber"] == "24"

    # Idempotency on re-run
    existing = _plan_to_existing_sheet_wires(plan)
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": existing}).get_json()
    assert plan2["stats"]["totalWires"] == 0
    assert plan2["stats"]["skippedExisting"] >= 39


def test_autowire_garmin_axis_gea110_engine_sensor_pack_and_idempotency(tmp_path):
    mod = _load_module("simple_wiring_app_aw_sens_axis", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    boxes = [
        _build_canvas_box_from_lib("axis-gea-110", "b-gea110", 100, 100),
        _build_canvas_box_from_lib("axis-pack-4cyl-lyc-cont", "b-pack4", 500, 100),
    ]

    plan = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": []}).get_json()
    assert plan["ok"] is True
    by_cat = {g["category"]: g for g in plan["groups"]}
    assert "sensors" in by_cat
    s_grp = by_cat["sensors"]
    assert len(s_grp["wires"]) == 39
    # Verify GEA 110 CHT 1 (1/21) and EGT 1 (40/60) pin mapping
    assert any(w["label"] == "CHT 1+" and w["toPinNumber"] == "1" for w in s_grp["wires"])
    assert any(w["label"] == "EGT 1+" and w["toPinNumber"] == "40" for w in s_grp["wires"])

    # Idempotency on re-run
    existing = _plan_to_existing_sheet_wires(plan)
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": existing}).get_json()
    assert plan2["stats"]["totalWires"] == 0
    assert plan2["stats"]["skippedExisting"] >= 39

    # Rotax iS FADEC pack warns when paired with GEA 110 (requires GEA 24/24B)
    fadec_warn = client.post(
        "/api/autowire/plan",
        json={
            "boxes": [
                _build_canvas_box_from_lib("axis-gea-110", "b-gea110", 100, 100),
                _build_canvas_box_from_lib("axis-pack-rotax-is-fadec", "b-fadec", 500, 100),
            ],
            "wires": [],
        },
    ).get_json()
    assert any(a["level"] == "warning" and "GEA 24" in a["message"] for a in fadec_warn["advisories"])


def test_autowire_grt_full_panel_and_eis_sensor_pack(tmp_path):
    mod = _load_module("simple_wiring_app_aw_grt", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    boxes = [
        _build_canvas_box_from_lib("grt-horizon-10-1", "b-h10", 100, 100),
        _build_canvas_box_from_lib("grt-adaptive-ahrs", "b-ahrs", 450, 100),
        _build_canvas_box_from_lib("grt-magnetometer", "b-mag", 800, 100),
        _build_canvas_box_from_lib("grt-oat-probe", "b-oat", 800, 350),
        _build_canvas_box_from_lib("grt-eis-4000", "b-eis", 100, 450),
        _build_canvas_box_from_lib("grt-pack-4cyl", "b-pack", 450, 450),
        _build_canvas_box_from_lib("grt-ap-servo", "b-srv1", 100, 800),
        _build_canvas_box_from_lib("grt-ap-servo", "b-srv2", 450, 800),
        _build_canvas_box_from_lib("grt-safe-fly-gps", "b-gps", 800, 650),
        _build_canvas_box_from_lib("grt-battery-backup", "b-bat", 1100, 100),
    ]

    plan = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": []}).get_json()
    assert plan["ok"] is True
    assert plan["stats"]["matchedBoxes"] == len(boxes)

    by_cat = {g["category"]: g for g in plan["groups"]}
    assert {"dedicated", "serial", "sensors"}.issubset(by_cat.keys())
    # 37 EIS 4-Cyl sensor pack wires
    assert len(by_cat["sensors"]["wires"]) == 37
    # Both AP servos multiplex onto Horizon 10.1 Ser 3 (pins 23/25)
    ser_wires = by_cat["serial"]["wires"]
    assert any(w["fromBoxId"] == "b-srv1" and w["toPinNumber"] == "23" for w in ser_wires)
    assert any(w["fromBoxId"] == "b-srv2" and w["toPinNumber"] == "23" for w in ser_wires)
    assert any(w["fromBoxId"] == "b-ahrs" and w["toPinNumber"] == "19" for w in ser_wires)
    assert any(w["fromBoxId"] == "b-eis" and w["toPinNumber"] == "21" for w in ser_wires)
    assert any(w["fromBoxId"] == "b-gps" and w["toPinNumber"] == "22" for w in ser_wires)

    # Idempotency check
    existing = _plan_to_existing_sheet_wires(plan)
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": existing}).get_json()
    assert plan2["stats"]["totalWires"] == 0


def test_autowire_afs_efis_and_sensor_pack(tmp_path):
    mod = _load_module("simple_wiring_app_aw_afs", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    boxes = [
        _build_canvas_box_from_lib("afsefis-af6600", "b-af66", 100, 100),
        _build_canvas_box_from_lib("afsefis-sv-net-hub", "b-hub", 450, 100),
        _build_canvas_box_from_lib("afsefis-sv-ems-220", "b-ems", 800, 100),
        _build_canvas_box_from_lib("afsefis-pack-4cyl-lyc-cont", "b-pack", 1150, 100),
        _build_canvas_box_from_lib("afsefis-sv-ap-servo", "b-srv", 800, 450),
    ]

    plan = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": []}).get_json()
    assert plan["ok"] is True
    assert plan["stats"]["matchedBoxes"] == len(boxes)

    all_wires = [w for g in plan["groups"] for w in g["wires"]]
    # Mandatory AFS SV-EMS local pin 5 <-> pin 7 jumper
    assert any(
        w["fromBoxId"] == "b-ems" and w["toBoxId"] == "b-ems"
        and {w["fromPinNumber"], w["toPinNumber"]} == {"5", "7"}
        for w in all_wires
    )
    # AFS SV-AP-SERVO wires ONLY data pins 1,4,6,8 on SV-NET
    srv_wires = [w for w in all_wires if "b-srv" in (w["fromBoxId"], w["toBoxId"])]
    assert len(srv_wires) == 4
    assert {w["toPinNumber"] if w["toBoxId"] == "b-srv" else w["fromPinNumber"] for w in srv_wires} == {"1", "4", "6", "8"}

    by_cat = {g["category"]: g for g in plan["groups"]}
    assert len(by_cat["sensors"]["wires"]) == 36

    existing = _plan_to_existing_sheet_wires(plan)
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": existing}).get_json()
    assert plan2["stats"]["totalWires"] == 0


def test_autowire_mgl_iefis_can_and_rdac_pack(tmp_path):
    mod = _load_module("simple_wiring_app_aw_mgl", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    boxes = [
        _build_canvas_box_from_lib("mgl-ibox-v1", "b-ibox", 100, 100),
        _build_canvas_box_from_lib("mgl-iefis-full", "b-efis", 450, 100),
        _build_canvas_box_from_lib("mgl-sp6", "b-sp6", 800, 100),
        _build_canvas_box_from_lib("mgl-sp7", "b-sp7", 1100, 100),
        _build_canvas_box_from_lib("mgl-servo", "b-srv", 100, 450),
        _build_canvas_box_from_lib("mgl-rdac-xf", "b-rdac", 450, 450),
        _build_canvas_box_from_lib("mgl-pack-4cyl", "b-pack", 800, 450),
        _build_canvas_box_from_lib("mgl-v16", "b-v16", 100, 800),
        _build_canvas_box_from_lib("mgl-a16", "b-a16", 450, 800),
        _build_canvas_box_from_lib("mgl-vega", "b-vega", 800, 800),
    ]

    plan = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": []}).get_json()
    assert plan["ok"] is True
    assert plan["stats"]["matchedBoxes"] == len(boxes)

    can_groups = [g for g in plan["groups"] if g["category"] == "can"]
    # 3 strictly independent MGL CAN buses: EFIS CAN 1, EFIS CAN 2 (Servo), Radio CAN!
    assert len(can_groups) == 3
    assert any(a["level"] == "warning" and "120Ω" in a["message"] for a in plan["advisories"])

    by_id = {g["id"]: g for g in plan["groups"]}
    assert len(by_id["grp-mgl-sensors"]["wires"]) == 26
    assert "grp-mgl-audio" in by_id
    assert "grp-mgl-dedicated" in by_id

    existing = _plan_to_existing_sheet_wires(plan)
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": existing}).get_json()
    assert plan2["stats"]["totalWires"] == 0


def test_autowire_kanardia_canaerospace_and_daqu_pack(tmp_path):
    mod = _load_module("simple_wiring_app_aw_kan", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    boxes = [
        _build_canvas_box_from_lib("kanardia-nesis-iii", "b-nesis", 400, 100),
        _build_canvas_box_from_lib("kanardia-horis", "b-horis", 700, 100),
        _build_canvas_box_from_lib("kanardia-daqu", "b-daqu", 100, 100),
        _build_canvas_box_from_lib("kanardia-magu", "b-magu", 1000, 100),
        _build_canvas_box_from_lib("kanardia-boxi-ii", "b-boxi", 400, 450),
        _build_canvas_box_from_lib("kanardia-joyu", "b-joyu", 700, 450),
        _build_canvas_box_from_lib("kanardia-s-oat", "b-oat", 1000, 450),
        _build_canvas_box_from_lib("kanardia-pack-lycoming-4cyl", "b-pack", 100, 450),
    ]

    plan = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": []}).get_json()
    assert plan["ok"] is True
    assert plan["stats"]["matchedBoxes"] == len(boxes)

    by_id = {g["id"]: g for g in plan["groups"]}
    assert "grp-kanardia-can" in by_id
    # Both ends have built-in 120-ohm termination (Daqu & Magu) -> 0 CAN terminator warnings!
    assert by_id["grp-kanardia-can"]["summary"].count("[120Ω TERM]") == 2
    assert len(by_id["grp-kanardia-sensors"]["wires"]) == 39

    existing = _plan_to_existing_sheet_wires(plan)
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": existing}).get_json()
    assert plan2["stats"]["totalWires"] == 0


def test_autowire_mixed_uavionix_trig_ps_nav_and_accessories(tmp_path):
    mod = _load_module("simple_wiring_app_aw_mixed", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    boxes = [
        _build_canvas_box_from_lib("uavionix-av-30-e", "b-av30", 100, 100),
        _build_canvas_box_from_lib("uavionix-av-mag", "b-avmag", 400, 100),
        _build_canvas_box_from_lib("uavionix-tailbeaconx", "b-tbx", 700, 100),
        _build_canvas_box_from_lib("uavionix-echouat", "b-echo", 1000, 100),
        _build_canvas_box_from_lib("uavionix-skyfyx", "b-skyfyx", 1300, 100),
        _build_canvas_box_from_lib("trig-ty91-ty92", "b-ty91", 100, 400),
        _build_canvas_box_from_lib("trig-tc90", "b-tc90", 400, 400),
        _build_canvas_box_from_lib("trig-tt21-tt22", "b-tt22", 700, 400),
        _build_canvas_box_from_lib("trig-tc20", "b-tc20", 1000, 400),
        _build_canvas_box_from_lib("trig-tn72", "b-tn72", 1300, 400),
        _build_canvas_box_from_lib("pse-pda360ex", "b-pse", 100, 750),
        _build_canvas_box_from_lib("nav-gtn-650", "b-gtn", 450, 750),
        _build_canvas_box_from_lib("nav-gi-275", "b-gi275", 800, 750),
        _build_canvas_box_from_lib("g3x-gad-29", "b-gad29", 1150, 750),
        _build_canvas_box_from_lib("acc-aerocruze-100", "b-ac100", 100, 1100),
        _build_canvas_box_from_lib("acc-aerocruze-pitch-servo", "b-psrv", 450, 1100),
        _build_canvas_box_from_lib("acc-aerocruze-roll-servo", "b-rsrv", 800, 1100),
        _build_canvas_box_from_lib("acc-aeroleds-pulsar", "b-led1", 1150, 1100),
        _build_canvas_box_from_lib("acc-aeroleds-pulsar", "b-led2", 1450, 1100),
    ]

    plan = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": []}).get_json()
    assert plan["ok"] is True
    assert plan["stats"]["matchedBoxes"] == len(boxes)

    by_id = {g["id"]: g for g in plan["groups"]}
    for expected_grp in (
        "grp-can-backbone",         # GI 275 <-> GAD 29 unified Garmin CAN bus w/ 2 end terminators!
        "grp-uavionix-trig-dedicated",
        "grp-uavionix-trig-serial",
        "grp-ps-trig-audio",        # PDA360EX <-> GTN 650 COM1/NAV1 + TY91 COM2 + AV-30/GTN/GI275 alerts!
        "grp-ifr-arinc",            # GTN 650 <-> GAD 29 ARINC 429
        "grp-gi275-hsdb",           # GI 275 <-> GTN 650 HSDB Ethernet
        "grp-exp-acc-dedicated",    # AeroCruze 100 <-> Pitch/Roll Servos + AeroLEDs Strobe Sync
    ):
        assert expected_grp in by_id, f"Expected group {expected_grp} in {list(by_id)}"

    existing = _plan_to_existing_sheet_wires(plan)
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": existing}).get_json()
    assert plan2["stats"]["totalWires"] == 0
    assert plan2["stats"]["skippedExisting"] > 0


def test_autowire_audit_additions_gns430w_sl30_g5ap_and_dynon_pitot(tmp_path):
    mod = _load_module("simple_wiring_app_aw_audit", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    # Search checks for newly added/upgraded major components
    for q, expected_id in (
        ("D30", "dynon-d30"),
        ("GNS+430W", "nav-gns-430w"),
        ("GPS+175", "nav-gps-175"),
        ("GNX+355", "nav-gnc-355"),
        ("GNX+375", "nav-gnx-375"),
        ("SL30", "nav-sl30"),
        ("GTR+200", "g3x-gtr-200"),
    ):
        r = client.get(f"/api/library?q={q}")
        assert r.status_code == 200
        ids = {c["id"] for c in r.get_json()["components"]}
        assert expected_id in ids, f"Expected {expected_id} in search results for q={q}, got {ids}"

    # Verify 0 "See Manual" stubs remain in audited Garmin/Dynon/Navigator libraries
    for fname in ("dynon_hdx.json", "garmin_g3x.json", "garmin_axis.json", "garmin_g5.json", "ifr_navigators.json"):
        raw = open(os.path.join(PROJECT_DIR, "avionics_library", fname), encoding="utf-8").read()
        assert "See Manual" not in raw, f"Unexpected 'See Manual' stub in {fname}"

    # 1. Mixed GNS 430W + SL30 + PDA360EX + Dynon HDX/EMS/ARINC/Heated Pitot/DISC button
    boxes = [
        _build_canvas_box_from_lib("dynon-sv-hdx1100", "b-hdx", 100, 100),
        _build_canvas_box_from_lib("dynon-sv-ems-220", "b-ems", 450, 100),
        _build_canvas_box_from_lib("dynon-sv-arinc-429", "b-arinc", 800, 100),
        _build_canvas_box_from_lib("dynon-heated-aoa-pitot", "b-pitot", 450, 450),
        _build_canvas_box_from_lib("dynon-sv-button-disc", "b-disc", 100, 450),
        _build_canvas_box_from_lib("dynon-sv-ap-servo", "b-srv", 100, 750),
        _build_canvas_box_from_lib("nav-gns-430w", "b-430w", 800, 450),
        _build_canvas_box_from_lib("nav-sl30", "b-sl30", 1150, 450),
        _build_canvas_box_from_lib("pse-pda360ex", "b-pse", 1150, 100),
    ]
    plan = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": []}).get_json()
    assert plan["ok"] is True
    assert plan["stats"]["matchedBoxes"] == len(boxes)
    by_id = {g["id"]: g for g in plan["groups"]}
    assert "grp-ifr-arinc" in by_id  # GNS 430W <-> SV-ARINC-429 (GPS + NAV + EFIS = 6 wires)
    assert len(by_id["grp-ifr-arinc"]["wires"]) == 6
    assert "grp-ps-trig-audio" in by_id  # PDA360EX <-> GNS 430W COM1/NAV1 + SL30 COM2/NAV2 + Alerts
    all_w = [w for g in plan["groups"] for w in g["wires"]]
    assert any(w["fromBoxId"] == "b-pitot" and w["toBoxId"] == "b-ems" for w in all_w)
    assert any(w["fromBoxId"] == "b-disc" and w["toBoxId"] == "b-srv" for w in all_w)

    # Idempotency check
    existing = _plan_to_existing_sheet_wires(plan)
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes, "wires": existing}).get_json()
    assert plan2["stats"]["totalWires"] == 0

    # 2. Garmin G5 Experimental Autopilot (G5 + GMC 507 + GSA 28 -> CAN bus w/ 2 built-in 120-ohm end terminators)
    g5_boxes = [
        _build_canvas_box_from_lib("g5-gmc-507", "b-gmc", 100, 100),
        _build_canvas_box_from_lib("g5-efi", "b-g5", 400, 100),
        _build_canvas_box_from_lib("g5-gsa-28", "b-gsa", 700, 100),
    ]
    g5_plan = client.post("/api/autowire/plan", json={"boxes": g5_boxes, "wires": []}).get_json()
    can_grp = next(g for g in g5_plan["groups"] if g["category"] == "can")
    assert can_grp["summary"].count("[120Ω TERM]") == 2
    assert len(can_grp["wires"]) == 6  # 2 hops x 2 + 2 end terminators


def test_autowire_aveo_ziptips_generations_sync_and_idempotency(tmp_path):
    mod = _load_module("simple_wiring_app_aw_aveo", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    # Search for ZipTips returns all 3 verified generations
    r = client.get("/api/library?q=ZipTips")
    assert r.status_code == 200
    found_ids = {c["id"] for c in r.get_json()["components"]}
    assert {
        "acc-aveo-ziptips-premiere",
        "acc-aveo-ziptips-gen3",
        "acc-aveo-ziptips-vegas",
    }.issubset(found_ids)

    # Gen 3 Left + Right ZipTips III + VP-X Pro: 2 local rear-main jumpers + 3 tip-to-tip sync wires = 5 wires + M/S & VP-X warnings
    boxes_g3 = [
        _build_canvas_box_from_lib("acc-aveo-ziptips-gen3", "b-zt-l", 100, 100),
        _build_canvas_box_from_lib("acc-aveo-ziptips-gen3", "b-zt-r", 500, 100),
        _build_canvas_box_from_lib("vp-x-pro", "b-vpx", 300, 450),
    ]
    plan_g3 = client.post("/api/autowire/plan", json={"boxes": boxes_g3, "wires": []}).get_json()
    assert plan_g3["ok"] is True
    ded = next(g for g in plan_g3["groups"] if g["id"] == "grp-exp-acc-dedicated")
    assert len(ded["wires"]) == 5
    assert any(a["level"] == "warning" and "Pin 7" in a["message"] for a in plan_g3["advisories"])
    assert any(a["level"] == "warning" and "VP-X" in a["message"] for a in plan_g3["advisories"])

    # Idempotency check
    existing_g3 = _plan_to_existing_sheet_wires(plan_g3)
    plan_g3_rerun = client.post("/api/autowire/plan", json={"boxes": boxes_g3, "wires": existing_g3}).get_json()
    assert plan_g3_rerun["stats"]["totalWires"] == 0

    # Gen 4 Vegas Left + Right: 3 sync/control wires (Pins 10, 9, 8) + idempotency
    boxes_v = [
        _build_canvas_box_from_lib("acc-aveo-ziptips-vegas", "b-vg-l", 100, 100),
        _build_canvas_box_from_lib("acc-aveo-ziptips-vegas", "b-vg-r", 500, 100),
    ]
    plan_v = client.post("/api/autowire/plan", json={"boxes": boxes_v, "wires": []}).get_json()
    assert plan_v["stats"]["totalWires"] == 3
    existing_v = _plan_to_existing_sheet_wires(plan_v)
    assert client.post("/api/autowire/plan", json={"boxes": boxes_v, "wires": existing_v}).get_json()["stats"]["totalWires"] == 0


def test_autowire_ignition_efi_tach_subassemblies_and_idempotency(tmp_path):
    mod = _load_module("simple_wiring_app_aw_ign", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    # 1. P-Mag + SureFly + SDS EM-6 + SDS Programmer + Dynon SV-EMS-220 + VP-X Pro
    boxes1 = [
        _build_canvas_box_from_lib("ign-emag-p114", "b-pmag", 100, 100),
        _build_canvas_box_from_lib("ign-sds-em6-ecu", "b-em6", 450, 100),
        _build_canvas_box_from_lib("ign-sds-programmer", "b-prog", 800, 100),
        _build_canvas_box_from_lib("ign-surefly-sim", "b-sf", 100, 450),
        _build_canvas_box_from_lib("dynon-sv-ems-220", "b-ems", 450, 450),
        _build_canvas_box_from_lib("vp-x-pro", "b-vpx", 800, 450),
    ]
    plan1 = client.post("/api/autowire/plan", json={"boxes": boxes1, "wires": []}).get_json()
    assert plan1["ok"] is True
    assert plan1["stats"]["matchedBoxes"] == len(boxes1)
    by_id1 = {g["id"]: g for g in plan1["groups"]}
    # Tach (P-Mag -> 32, EM-6 -> 33) + EM-6 Fuel Flow -> 14 = 3 wires
    assert len(by_id1["grp-ignition-tach"]["wires"]) == 3
    # EM-6 <-> SDS Programmer straight-through DB-9 = 9 wires
    assert len(by_id1["grp-ignition-dedicated"]["wires"]) == 9
    adv_msgs = " ".join(a["message"] for a in plan1["advisories"])
    assert "VP-X" in adv_msgs and "30k ohm" in adv_msgs and "TACH2" in adv_msgs

    # Idempotency check
    existing1 = _plan_to_existing_sheet_wires(plan1)
    plan1_rerun = client.post("/api/autowire/plan", json={"boxes": boxes1, "wires": existing1}).get_json()
    assert plan1_rerun["stats"]["totalWires"] == 0

    # 2. Dual Plasma III + Hall Sensor + Electroair EIS-41000 + Coil/MAP/MTH + Garmin GEA 24
    boxes2 = [
        _build_canvas_box_from_lib("ign-lse-plasma3", "b-pl1", 100, 100),
        _build_canvas_box_from_lib("ign-lse-plasma3", "b-pl2", 450, 100),
        _build_canvas_box_from_lib("ign-lse-hall-sensor", "b-hall", 100, 450),
        _build_canvas_box_from_lib("ign-electroair-eis41000", "b-ea", 800, 100),
        _build_canvas_box_from_lib("ign-electroair-ea2000-coil", "b-coil", 1150, 100),
        _build_canvas_box_from_lib("ign-electroair-ea5000-map", "b-map", 1150, 350),
        _build_canvas_box_from_lib("ign-electroair-ea3000-mth", "b-mth", 1150, 600),
        _build_canvas_box_from_lib("g3x-gea-24", "b-gea", 450, 450),
    ]
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes2, "wires": []}).get_json()
    assert plan2["ok"] is True
    by_id2 = {g["id"]: g for g in plan2["groups"]}
    # Plasma 1 Tach+Shield -> GEA RPM1 (2) + Plasma 2 Tach+Shield -> GEA RPM2 (2) = 4 wires
    assert len(by_id2["grp-ignition-tach"]["wires"]) == 4
    # Hall (9) + Dual Sync (3) + Coil (3) + MAP (3) + MTH (2) = 20 wires
    assert len(by_id2["grp-ignition-dedicated"]["wires"]) == 20
    existing2 = _plan_to_existing_sheet_wires(plan2)
    plan2_rerun = client.post("/api/autowire/plan", json={"boxes": boxes2, "wires": existing2}).get_json()
    assert plan2_rerun["stats"]["totalWires"] == 0


def test_autowire_power_trim_earthx_ray_allen_bc_and_idempotency(tmp_path):
    mod = _load_module("simple_wiring_app_aw_pt", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    # 1. EarthX + LED + Dynon EMS + Ray Allen Servo/REL-2/RP4/G405 + B&C L-40/LR3C + VP-PPS
    boxes1 = [
        _build_canvas_box_from_lib("pt-earthx-etx", "b-ex", 100, 100),
        _build_canvas_box_from_lib("pt-earthx-fault-led", "b-led", 400, 100),
        _build_canvas_box_from_lib("dynon-sv-ems-220", "b-ems", 700, 100),
        _build_canvas_box_from_lib("pt-bc-l40-lx60", "b-alt", 100, 400),
        _build_canvas_box_from_lib("pt-bc-lr3c-lr3d", "b-reg", 400, 400),
        _build_canvas_box_from_lib("vp-pps", "b-pps", 700, 400),
        _build_canvas_box_from_lib("pt-ra-t2-t3-servo", "b-srv", 100, 750),
        _build_canvas_box_from_lib("pt-ra-rel2", "b-rel2", 400, 750),
        _build_canvas_box_from_lib("pt-ra-rp4", "b-rp4", 700, 750),
        _build_canvas_box_from_lib("pt-ra-g405-g407", "b-grip", 1000, 750),
    ]
    plan1 = client.post("/api/autowire/plan", json={"boxes": boxes1, "wires": []}).get_json()
    assert plan1["ok"] is True
    assert plan1["stats"]["matchedBoxes"] == len(boxes1)
    pt_grp = next(g for g in plan1["groups"] if g["id"] == "grp-power-trim")
    # EarthX->LED (1) + EarthX->EMS GP (1) + REL2->Servo (2) + Grip->REL2 (2) + Servo->RP4 (3) + LR3C->Alt (1) + EarthX->PPS (1) + Alt->PPS (1) = 12 wires
    assert len(pt_grp["wires"]) == 12
    adv_msgs = " ".join(a["message"] for a in plan1["advisories"])
    assert "crowbar overvoltage" in adv_msgs
    assert "Orange" in adv_msgs and "+12V" in adv_msgs
    assert "5A mechanical CB" in adv_msgs

    existing1 = _plan_to_existing_sheet_wires(plan1)
    plan1_rerun = client.post("/api/autowire/plan", json={"boxes": boxes1, "wires": existing1}).get_json()
    assert plan1_rerun["stats"]["totalWires"] == 0

    # 2. Ray Allen Servo + POS-12 + G405 directly to VP-X Pro
    boxes2 = [
        _build_canvas_box_from_lib("vp-x-pro", "b-vpx", 100, 100),
        _build_canvas_box_from_lib("pt-ra-t2-t3-servo", "b-srv", 450, 100),
        _build_canvas_box_from_lib("pt-ra-pos12", "b-pos", 450, 400),
        _build_canvas_box_from_lib("pt-ra-g405-g407", "b-grip", 800, 100),
    ]
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes2, "wires": []}).get_json()
    pt_grp2 = next(g for g in plan2["groups"] if g["id"] == "grp-power-trim")
    # Servo 5-wire + POS-12 3-wire + G405 4-wire = 12 wires
    assert len(pt_grp2["wires"]) == 12
    existing2 = _plan_to_existing_sheet_wires(plan2)
    assert client.post("/api/autowire/plan", json={"boxes": boxes2, "wires": existing2}).get_json()["stats"]["totalWires"] == 0


def test_autowire_elts_ack_artex_kannad_and_efis_gps_idempotency(tmp_path):
    mod = _load_module("simple_wiring_app_aw_elt", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    # 1. ACK E-04 + E-04.7 Audio Alert + E-04.5 RCPI + Advanced ACM (GPS + Power)
    boxes1 = [
        _build_canvas_box_from_lib("elt-ack-e04", "b-ack", 100, 100),
        _build_canvas_box_from_lib("elt-ack-e04-audio", "b-aud", 400, 100),
        _build_canvas_box_from_lib("elt-ack-e04-rcpi", "b-rcpi", 700, 100),
        _build_canvas_box_from_lib("acm-ecb", "b-acm", 400, 450),
    ]
    plan1 = client.post("/api/autowire/plan", json={"boxes": boxes1, "wires": []}).get_json()
    by_id1 = {g["id"]: g for g in plan1["groups"]}
    # RJ-11 4+4 = 8 wires
    assert len(by_id1["grp-elt-dedicated"]["wires"]) == 8
    # ACM GPS TX + GND + ELT Power = 3 wires
    assert len(by_id1["grp-elt-gps"]["wires"]) == 3
    assert any("straight-through" in a["message"] for a in plan1["advisories"])
    existing1 = _plan_to_existing_sheet_wires(plan1)
    assert client.post("/api/autowire/plan", json={"boxes": boxes1, "wires": existing1}).get_json()["stats"]["totalWires"] == 0

    # 2. Artex ELT 345 + Switch + Buzzer + Dynon HDX1100 GPS NMEA
    boxes2 = [
        _build_canvas_box_from_lib("elt-artex-345", "b-a345", 100, 100),
        _build_canvas_box_from_lib("elt-artex-345-switch", "b-sw", 400, 100),
        _build_canvas_box_from_lib("elt-artex-buzzer", "b-bz", 700, 100),
        _build_canvas_box_from_lib("dynon-sv-hdx1100", "b-hdx", 400, 450),
    ]
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes2, "wires": []}).get_json()
    by_id2 = {g["id"]: g for g in plan2["groups"]}
    # Switch (2) + Buzzer (2) = 4 wires
    assert len(by_id2["grp-elt-dedicated"]["wires"]) == 4
    # HDX Ser 2 TX + GND -> ELT 345 Pin 9/7 = 2 wires
    assert len(by_id2["grp-elt-gps"]["wires"]) == 2
    assert any("pins 5 and 12" in a["message"] for a in plan2["advisories"])
    existing2 = _plan_to_existing_sheet_wires(plan2)
    assert client.post("/api/autowire/plan", json={"boxes": boxes2, "wires": existing2}).get_json()["stats"]["totalWires"] == 0

    # 3. Kannad AF Integra + GPS Dongle + RC200 + Buzzer + Garmin G3X GDU 460
    boxes3 = [
        _build_canvas_box_from_lib("elt-kannad-integra", "b-kint", 100, 100),
        _build_canvas_box_from_lib("elt-kannad-gps-dongle", "b-kdng", 400, 100),
        _build_canvas_box_from_lib("elt-kannad-rc200", "b-krc", 700, 100),
        _build_canvas_box_from_lib("elt-kannad-buzzer", "b-kbz", 1000, 100),
        _build_canvas_box_from_lib("g3x-gdu-460-465", "b-gdu", 400, 450),
    ]
    plan3 = client.post("/api/autowire/plan", json={"boxes": boxes3, "wires": []}).get_json()
    by_id3 = {g["id"]: g for g in plan3["groups"]}
    # Integra<->Dongle (12) + Dongle<->RC200 (4) + RC200->Buzzer (2) = 18 wires
    assert len(by_id3["grp-elt-dedicated"]["wires"]) == 18
    # GDU 460 RS232 Out 1 + GND -> Dongle Pin C/L = 2 wires
    assert len(by_id3["grp-elt-gps"]["wires"]) == 2
    existing3 = _plan_to_existing_sheet_wires(plan3)
    assert client.post("/api/autowire/plan", json={"boxes": boxes3, "wires": existing3}).get_json()["stats"]["totalWires"] == 0


def test_autowire_cross_system_twin_lrus_and_ems_sensor_packs(tmp_path):
    mod = _load_module("simple_wiring_app_aw_twins", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "DISABLE_RATE_LIMIT": True})
    client = test_app.test_client()

    # Naming clarity checks on twin SkyView & Garmin LRUs
    afs_ems = client.get("/api/library/components/afsefis-sv-ems-220").get_json()
    dyn_ems = client.get("/api/library/components/dynon-sv-ems-220").get_json()
    g3x_gea = client.get("/api/library/components/g3x-gea-24").get_json()
    axis_gea = client.get("/api/library/components/axis-gea-24").get_json()
    assert afs_ems["shortName"].startswith("AFS SV-EMS-220")
    assert "Dynon SkyView" in dyn_ems["subtitle"]
    assert "Garmin G3X" in g3x_gea["subtitle"]
    assert "Garmin AXIS" in axis_gea["subtitle"]

    # 1. Exact user-reported pair: AFS SV-EMS-220 + Dynon EMSKIT-L4F (4-Cyl FI)
    boxes1 = [
        _build_canvas_box_from_lib("afsefis-sv-ems-220", "b-afs-ems", 100, 100),
        _build_canvas_box_from_lib("dynon-pack-emskit-l4f", "b-l4f", 500, 100),
    ]
    plan1 = client.post("/api/autowire/plan", json={"boxes": boxes1, "wires": []}).get_json()
    assert plan1["ok"] is True
    by_cat1 = {g["category"]: g for g in plan1["groups"]}
    assert "sensors" in by_cat1
    # Pressures (9) + Temps/Shunt/RPM (5) + CHT 1-4 (8) + EGT 1-4 (8) = 30 sensor wires
    assert len(by_cat1["sensors"]["wires"]) == 30
    existing1 = _plan_to_existing_sheet_wires(plan1)
    assert client.post("/api/autowire/plan", json={"boxes": boxes1, "wires": existing1}).get_json()["stats"]["totalWires"] == 0

    # 2. Reverse cross-wiring: Dynon SV-EMS-220 + AFS 4-Cyl Lycoming/Cont Pack
    boxes2 = [
        _build_canvas_box_from_lib("dynon-sv-ems-220", "b-dyn-ems", 100, 100),
        _build_canvas_box_from_lib("afsefis-pack-4cyl-lyc-cont", "b-afs-pack", 500, 100),
    ]
    plan2 = client.post("/api/autowire/plan", json={"boxes": boxes2, "wires": []}).get_json()
    by_cat2 = {g["category"]: g for g in plan2["groups"]}
    assert len(by_cat2["sensors"]["wires"]) == 36
    existing2 = _plan_to_existing_sheet_wires(plan2)
    assert client.post("/api/autowire/plan", json={"boxes": boxes2, "wires": existing2}).get_json()["stats"]["totalWires"] == 0

    # 3. Mixed Dynon HDX + AFS SkyView twin modules (SV-NET Hub, ADAHRS + OAT, EMS + Heated Pitot, XPNDR)
    boxes3 = [
        _build_canvas_box_from_lib("dynon-sv-hdx1100", "b-hdx", 100, 100),
        _build_canvas_box_from_lib("afsefis-sv-net-hub", "b-hub", 450, 100),
        _build_canvas_box_from_lib("afsefis-sv-ems-220", "b-ems", 800, 100),
        _build_canvas_box_from_lib("afsefis-sv-adahrs-200", "b-adahrs", 800, 450),
        _build_canvas_box_from_lib("dynon-sv-oat-340", "b-oat", 1150, 450),
        _build_canvas_box_from_lib("dynon-heated-aoa-pitot", "b-pitot", 1150, 100),
        _build_canvas_box_from_lib("afsefis-sv-xpndr-261", "b-xpndr", 450, 450),
    ]
    plan3 = client.post("/api/autowire/plan", json={"boxes": boxes3, "wires": []}).get_json()
    all_w3 = [w for g in plan3["groups"] for w in g["wires"]]
    assert any(w["fromBoxId"] == "b-oat" and w["toBoxId"] == "b-adahrs" for w in all_w3)
    assert any(w["fromBoxId"] == "b-pitot" and w["toBoxId"] == "b-ems" for w in all_w3)
    assert any(w["fromBoxId"] == "b-hdx" and w["toBoxId"] == "b-xpndr" for w in all_w3)
    existing3 = _plan_to_existing_sheet_wires(plan3)
    assert client.post("/api/autowire/plan", json={"boxes": boxes3, "wires": existing3}).get_json()["stats"]["totalWires"] == 0

    # 4. Mixed Garmin AXIS + G3X + G5 twin modules (AXIS GEA 24 + G3X 4-Cyl Pack + G3X GSU 25 + G5 GTP 59)
    boxes4 = [
        _build_canvas_box_from_lib("axis-gdu-116bx", "b-gdu", 100, 100),
        _build_canvas_box_from_lib("axis-gea-24", "b-gea", 450, 100),
        _build_canvas_box_from_lib("g3x-pack-4cyl-lyc-cont", "b-g3x-pack", 800, 100),
        _build_canvas_box_from_lib("g3x-gsu-25", "b-gsu", 450, 450),
        _build_canvas_box_from_lib("g5-gtp59", "b-gtp", 800, 450),
    ]
    plan4 = client.post("/api/autowire/plan", json={"boxes": boxes4, "wires": []}).get_json()
    by_cat4 = {g["category"]: g for g in plan4["groups"]}
    assert "sensors" in by_cat4 and len(by_cat4["sensors"]["wires"]) >= 30
    all_w4 = [w for g in plan4["groups"] for w in g["wires"]]
    assert any(w["fromBoxId"] == "b-gtp" and w["toBoxId"] == "b-gsu" for w in all_w4)
    existing4 = _plan_to_existing_sheet_wires(plan4)
    assert client.post("/api/autowire/plan", json={"boxes": boxes4, "wires": existing4}).get_json()["stats"]["totalWires"] == 0
