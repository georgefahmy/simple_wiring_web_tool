"""Standalone Flask backend for Simple Wiring — SVG Wiring Schematic Editor.

Designed to run independently (e.g., via Docker Compose behind a reverse
proxy on port 5005) with JSON project persistence, rolling backups, and
optional password authentication for public deployments.
"""

from __future__ import annotations

import datetime as dt
import hmac
import json
import os
import secrets
import threading
import time
from typing import Any, Dict, List

from flask import Flask, jsonify, render_template, request, session

from catalog import (
    BOX_HEADER_COLORS,
    CONNECTOR_CATALOG,
    TERMINATION_KINDS,
    WIRE_COLORS,
)
from starter_project import build_starter_project

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_DATA_DIR = os.path.join(BASE_DIR, "data")
PROJECT_FILENAME = "wiring_project.json"

MAX_AUTH_ATTEMPTS = 5
AUTH_WINDOW_SECONDS = 300
_AUTH_LOCK = threading.Lock()
_AUTH_FAILURES: Dict[str, List[float]] = {}


def create_app(test_config: Dict[str, Any] | None = None) -> Flask:
    app = Flask(
        __name__,
        template_folder=os.path.join(BASE_DIR, "templates"),
        static_folder=os.path.join(BASE_DIR, "static"),
    )

    data_dir = os.environ.get("WIRING_DATA_DIR") or os.environ.get("SCHEMATICS_DATA_DIR", DEFAULT_DATA_DIR)
    admin_user = os.environ.get("WIRING_ADMIN_USER") or os.environ.get("SCHEMATICS_ADMIN_USER", "admin")
    admin_password = os.environ.get("WIRING_ADMIN_PASSWORD") or os.environ.get("SCHEMATICS_ADMIN_PASSWORD", "")
    secret_key = (
        os.environ.get("WIRING_SECRET_KEY")
        or os.environ.get("SCHEMATICS_SECRET_KEY")
        or secrets.token_hex(32)
    )

    app.config.update(
        SECRET_KEY=secret_key,
        DATA_DIR=data_dir,
        ADMIN_USER=admin_user,
        ADMIN_PASSWORD=admin_password,
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        MAX_CONTENT_LENGTH=16 * 1024 * 1024,
    )
    if test_config:
        app.config.update(test_config)

    os.makedirs(app.config["DATA_DIR"], exist_ok=True)
    os.makedirs(os.path.join(app.config["DATA_DIR"], "backups"), exist_ok=True)

    def project_path() -> str:
        return os.path.join(app.config["DATA_DIR"], PROJECT_FILENAME)

    def auth_required() -> bool:
        return bool(app.config.get("ADMIN_PASSWORD"))

    def is_authenticated() -> bool:
        if not auth_required():
            return True
        return bool(session.get("schematics_authenticated"))

    def load_or_seed_project() -> Dict[str, Any]:
        path = project_path()
        if os.path.exists(path):
            with open(path, "r", encoding="utf-8") as fh:
                return json.load(fh)

        seed_path = os.path.join(DEFAULT_DATA_DIR, PROJECT_FILENAME)
        if os.path.exists(seed_path) and os.path.abspath(seed_path) != os.path.abspath(path):
            with open(seed_path, "r", encoding="utf-8") as fh:
                data = json.load(fh)
            save_project_atomic(data, create_backup=False)
            return data

        data = build_starter_project()
        save_project_atomic(data, create_backup=False)
        return data

    def save_project_atomic(data: Dict[str, Any], create_backup: bool = True) -> str:
        path = project_path()
        if create_backup and os.path.exists(path):
            backups_dir = os.path.join(app.config["DATA_DIR"], "backups")
            os.makedirs(backups_dir, exist_ok=True)
            stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%d_%H%M%S_%f")
            backup_file = os.path.join(backups_dir, f"wiring_project_{stamp}.json")
            with open(path, "rb") as src_fh, open(backup_file, "wb") as dst_fh:
                dst_fh.write(src_fh.read())
            existing = sorted(f for f in os.listdir(backups_dir) if f.endswith(".json"))
            for old_name in existing[:-10]:
                try:
                    os.remove(os.path.join(backups_dir, old_name))
                except OSError:
                    pass

        updated_at = dt.datetime.now(dt.timezone.utc).isoformat()
        data["updatedAt"] = updated_at
        tmp_path = f"{path}.tmp.{os.getpid()}"
        with open(tmp_path, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2, ensure_ascii=False)
        os.replace(tmp_path, path)
        return updated_at

    @app.route("/")
    def index():
        return render_template("index.html")

    @app.route("/api/health")
    def health():
        return jsonify({"status": "ok", "service": "simple-wiring-web-tool"})

    @app.route("/api/auth/status")
    def auth_status():
        return jsonify(
            {
                "authRequired": auth_required(),
                "authenticated": is_authenticated(),
                "username": session.get("schematics_user") if is_authenticated() else None,
            }
        )

    @app.route("/api/auth/login", methods=["POST"])
    def auth_login():
        if not auth_required():
            return jsonify({"ok": True, "authenticated": True, "authRequired": False})

        ip = request.headers.get("X-Forwarded-For", request.remote_addr or "unknown").split(",")[0].strip()
        now = time.time()
        with _AUTH_LOCK:
            recent = [t for t in _AUTH_FAILURES.get(ip, []) if now - t < AUTH_WINDOW_SECONDS]
            _AUTH_FAILURES[ip] = recent
            if len(recent) >= MAX_AUTH_ATTEMPTS:
                return jsonify({"error": "Too many failed login attempts. Try again later."}), 429

        payload = request.get_json(silent=True) or {}
        username = str(payload.get("username", ""))
        password = str(payload.get("password", ""))
        expected_user = str(app.config["ADMIN_USER"])
        expected_pw = str(app.config["ADMIN_PASSWORD"])

        user_ok = hmac.compare_digest(username.encode("utf-8"), expected_user.encode("utf-8"))
        pw_ok = hmac.compare_digest(password.encode("utf-8"), expected_pw.encode("utf-8"))
        if not (user_ok and pw_ok):
            with _AUTH_LOCK:
                _AUTH_FAILURES.setdefault(ip, []).append(now)
            return jsonify({"error": "Invalid username or password."}), 401

        with _AUTH_LOCK:
            _AUTH_FAILURES.pop(ip, None)
        session["schematics_authenticated"] = True
        session["schematics_user"] = expected_user
        return jsonify({"ok": True, "authenticated": True, "username": expected_user})

    @app.route("/api/auth/logout", methods=["POST"])
    def auth_logout():
        session.pop("schematics_authenticated", None)
        session.pop("schematics_user", None)
        return jsonify({"ok": True, "authenticated": not auth_required()})

    @app.route("/api/catalog")
    def get_catalog():
        return jsonify(
            {
                "connectors": CONNECTOR_CATALOG,
                "wireColors": WIRE_COLORS,
                "terminationKinds": TERMINATION_KINDS,
                "boxColors": [
                    {"name": "Slate", "hex": "#1e293b"},
                    {"name": "Avionics Blue", "hex": "#1d4ed8"},
                    {"name": "SkyView Cyan", "hex": "#0284c7"},
                    {"name": "Power Teal", "hex": "#0f766e"},
                    {"name": "Engine Violet", "hex": "#7c3aed"},
                    {"name": "COM Crimson", "hex": "#be123c"},
                    {"name": "PPS Amber", "hex": "#b45309"},
                    {"name": "XPDR Emerald", "hex": "#047857"},
                ],
                "defaultBoxColors": BOX_HEADER_COLORS,
            }
        )

    @app.route("/api/project", methods=["GET", "PUT"])
    def handle_project():
        if request.method == "GET":
            return jsonify(load_or_seed_project())

        if not is_authenticated():
            return jsonify({"error": "Authentication required to save schematic edits."}), 401

        payload = request.get_json(silent=True)
        if not isinstance(payload, dict) or not isinstance(payload.get("pages"), list) or not payload["pages"]:
            return jsonify({"error": "Invalid project payload: expected non-empty 'pages' array."}), 400

        for page in payload["pages"]:
            if not isinstance(page, dict) or not page.get("id") or not isinstance(page.get("boxes", []), list):
                return jsonify({"error": "Invalid page structure inside 'pages'."}), 400

        updated_at = save_project_atomic(payload, create_backup=True)
        return jsonify({"ok": True, "updatedAt": updated_at})

    @app.route("/api/project/reset", methods=["POST"])
    def reset_project():
        if not is_authenticated():
            return jsonify({"error": "Authentication required to reset schematics."}), 401
        data = build_starter_project()
        updated_at = save_project_atomic(data, create_backup=True)
        return jsonify({"ok": True, "updatedAt": updated_at, "project": data})

    return app


app = create_app()


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5005))
    app.run(host="0.0.0.0", port=port, debug=os.environ.get("FLASK_DEBUG") == "1")
