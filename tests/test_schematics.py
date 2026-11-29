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
            if fname.endswith((".pyc", ".png", ".jpg", ".db", ".db-wal", ".db-shm")):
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
    test_app = mod.create_app({"TESTING": True, "DATA_DIR": str(tmp_path)})
    client = test_app.test_client()

    r_root = client.get("/")
    assert r_root.status_code == 200
    assert b"schematicSvg" in r_root.data
    assert b"Simple Wiring" in r_root.data

    assert client.get("/terms").status_code == 200
    assert client.get("/privacy").status_code == 200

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

    # Guest demo returns starter project; guest PUT requires auth
    r_demo = client.get("/api/project")
    assert r_demo.status_code == 200
    demo = r_demo.get_json()
    assert demo["projectId"] is None
    assert demo["pages"][0]["name"] == "Wiring Harness (Starter)"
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
    assert "cad-wire-label-expanded" in js
    assert "cad-seg-handle" in js
    assert "midCoord" in js
    assert ".cad-wire-label-expanded" in css
    assert ".cad-seg-handle" in css
