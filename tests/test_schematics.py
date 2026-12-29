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
    skip_dirs = {".git", "__pycache__", ".pytest_cache", "backups"}
    for root, dirs, files in os.walk(PROJECT_DIR):
        dirs[:] = [d for d in dirs if d not in skip_dirs]
        for fname in files:
            if fname.endswith((".pyc", ".png", ".jpg", ".db", ".db-wal", ".db-shm", ".log")):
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
    assert mod.APP_VERSION == "2.8.0"
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path)})
    client = test_app.test_client()

    r_root = client.get("/")
    assert r_root.status_code == 200
    assert r_root.headers.get("X-Frame-Options") == "SAMEORIGIN"
    assert b"schematicSvg" in r_root.data
    assert b"Simple Wiring" in r_root.data
    assert b"v2.8.0" in r_root.data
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
    assert b"lockPositionsBtn" in r_root.data
    assert b"toggleHideUnpopulatedPinsBtn" in r_root.data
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
    assert b"v2.8.0" in r_guide.data
    assert b"Simple Wiring \xe2\x80\x94 User Guide" in r_guide.data
    assert b"/guide/getting-started" in r_guide.data
    assert b"/guide/shortcuts" in r_guide.data
    assert b"guideSearchInput" in r_guide.data

    r_guide_idx = client.get("/guide/search-index.json")
    assert r_guide_idx.status_code == 200
    idx_payload = r_guide_idx.get_json()
    assert idx_payload["version"] == "2.8.0"
    idx_entries = idx_payload["entries"]
    idx_slugs = {e["slug"] for e in idx_entries}
    assert len(idx_slugs) == 15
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
    assert b"v2.8.0" in r_terms.data
    assert b"CSV" in r_terms.data

    r_privacy = client.get("/privacy")
    assert r_privacy.status_code == 200
    assert b"v2.8.0" in r_privacy.data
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
    assert r_health.get_json()["version"] == "2.8.0"

    r_cat = client.get("/api/catalog")
    assert r_cat.status_code == 200
    cat = r_cat.get_json()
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
        "name": "Too Many", "layout": "single", "pins": [{"number": str(i)} for i in range(1, 82)]
    }).status_code == 400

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




