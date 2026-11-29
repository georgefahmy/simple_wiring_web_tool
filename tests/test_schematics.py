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

    for b in starter["boxes"]:
        assert len(b["connectors"]) >= 2

    valid_pins = {
        (b["id"], c["id"], p["id"])
        for b in starter["boxes"]
        for c in b["connectors"]
        for p in c["pins"]
    }
    valid_terms = {t["id"] for t in starter["terminations"]}
    for w in starter["wires"]:
        for side_key in ("from", "to"):
            ep = w[side_key]
            if ep["type"] == "pin":
                assert (ep["boxId"], ep["connectorId"], ep["pinId"]) in valid_pins
            else:
                assert ep["type"] == "termination"
                assert ep["terminationId"] in valid_terms

    sys_page = pages["System Overview"]
    assert len(sys_page["boxes"]) == 4
    assert len(sys_page["wires"]) == 4


def test_no_project_branding_leaks():
    skip_dirs = {".git", "__pycache__", ".pytest_cache", "backups"}
    for root, dirs, files in os.walk(PROJECT_DIR):
        dirs[:] = [d for d in dirs if d not in skip_dirs]
        for fname in files:
            if fname.endswith((".pyc", ".png", ".jpg")):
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


def test_flask_routes_logo_and_catalog(tmp_path):
    mod = _load_module("simple_wiring_app", "app.py")
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path), "ADMIN_PASSWORD": ""})
    client = test_app.test_client()

    r_root = client.get("/")
    assert r_root.status_code == 200
    assert b"schematicSvg" in r_root.data
    assert b"Simple Wiring" in r_root.data

    r_logo = client.get("/static/logo.svg")
    assert r_logo.status_code == 200
    assert b"<svg" in r_logo.data

    r_health = client.get("/api/health")
    assert r_health.status_code == 200
    assert r_health.get_json()["status"] == "ok"
    assert r_health.get_json()["service"] == "simple-wiring-web-tool"

    r_cat = client.get("/api/catalog")
    assert r_cat.status_code == 200
    cat = r_cat.get_json()
    pin_counts = {c["pinCount"] for c in cat["connectors"]}
    for required in (1, 4, 5, 6, 8, 9, 10, 12, 14, 15, 25, 37, 44):
        assert required in pin_counts
    by_id = {c["id"]: c for c in cat["connectors"]}
    assert "lemo-6" in by_id
    assert by_id["lemo-6"]["pinCount"] == 6
    assert by_id["lemo-6"]["layout"] == "circular"

    r_proj = client.get("/api/project")
    assert r_proj.status_code == 200
    proj = r_proj.get_json()
    assert proj["pages"][0]["name"] == "Wiring Harness (Starter)"


def test_auth_protection(tmp_path):
    mod = _load_module("simple_wiring_app", "app.py")
    test_app = mod.create_app(
        {
            "TESTING": True,
            "DATA_DIR": str(tmp_path),
            "ADMIN_USER": "admin",
            "ADMIN_PASSWORD": "secret-test-password",
        }
    )
    client = test_app.test_client()

    r_status = client.get("/api/auth/status")
    assert r_status.status_code == 200
    assert r_status.get_json()["authRequired"] is True
    assert r_status.get_json()["authenticated"] is False

    proj = client.get("/api/project").get_json()
    r_unauth = client.put("/api/project", json=proj)
    assert r_unauth.status_code == 401

    r_bad = client.post("/api/auth/login", json={"username": "admin", "password": "wrong"})
    assert r_bad.status_code == 401

    r_ok = client.post(
        "/api/auth/login", json={"username": "admin", "password": "secret-test-password"}
    )
    assert r_ok.status_code == 200
    assert r_ok.get_json()["authenticated"] is True

    r_save = client.put("/api/project", json=proj)
    assert r_save.status_code == 200
    assert r_save.get_json()["ok"] is True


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
    assert "cad-wire-label-expanded" in js
    assert "cad-seg-handle" in js
    assert "midCoord" in js
    assert ".cad-wire-label-expanded" in css
    assert ".cad-seg-handle" in css
