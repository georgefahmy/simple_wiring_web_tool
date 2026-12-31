"""Standalone Flask backend for Simple Wiring — SVG Wiring Schematic Editor.

Multi-user SaaS backend with SQLite persistence, scrypt password hashing,
account registration/authentication, per-user saved schematic projects, and
optional guest demo mode on port 5005 (local) / 5008 (container).
"""

from __future__ import annotations

import datetime as dt
import gzip
import hashlib
import json
import logging
from logging.handlers import RotatingFileHandler
import os
import re
import secrets
import threading
import time
import uuid
from typing import Any, Dict, List, Optional, Tuple

from xml.sax.saxutils import escape as xml_escape

from flask import Flask, Response, g, jsonify, render_template, request, send_from_directory, session
from werkzeug.security import check_password_hash, generate_password_hash

import db
from admin_insights import create_admin_insights_blueprint
from avionics_library import (
    get_component as get_library_component,
    get_library as query_avionics_library,
    get_library_fingerprint,
    list_systems as list_avionics_systems,
)
from avionics_library.autowire import build_autowire_plan
from catalog import (
    BOX_HEADER_COLORS,
    CONNECTOR_CATALOG,
    TERMINATION_KINDS,
    WIRE_COLORS,
)
from starter_project import build_starter_project
from guide_content import (
    GUIDE_GROUPS,
    GUIDE_PAGES,
    build_guide_search_index,
    extract_page_subsections,
    get_guide_page,
)

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_DATA_DIR = os.path.join(BASE_DIR, "data")
DB_FILENAME = "simple_wiring.db"
LOG_FILENAME = "simple_wiring.log"
APP_VERSION = "3.2.1"
TERMS_VERSION = "2026-12-13"
MAX_PROJECTS_PER_USER = 50
MAX_CONNECTOR_PRESETS_PER_USER = 100
VALID_CONNECTOR_LAYOUTS = {"single", "dual-dsub", "dual-grid", "triple-dsub", "circular"}
VALID_CONNECTOR_GENDERS = {"", "male", "female"}
VALID_FEEDBACK_CATEGORIES = {"feature", "bug", "general", "support"}
_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

EMAIL_REGEX = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_RATE_LOCK = threading.Lock()
_RATE_BUCKETS: Dict[Tuple[str, str], List[float]] = {}
_RATE_LAST_PRUNE = 0.0
_STATIC_GZIP_LOCK = threading.Lock()
_STATIC_GZIP_CACHE: Dict[Tuple[str, int, int], bytes] = {}
_COMPRESSIBLE_PREFIXES = (
    "application/json",
    "text/html",
    "text/css",
    "text/javascript",
    "application/javascript",
    "image/svg+xml",
    "text/plain",
    "application/xml",
)


def _safe_inline_json(obj: Any) -> str:
    """Serialize JSON safely for embedding inside a <script type='application/json'> tag."""
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")


def _make_etag(raw_token: str) -> str:
    digest = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()[:24]
    return f'W/"{digest}"'


def _etag_matches(etag: str) -> bool:
    inm = request.headers.get("If-None-Match", "")
    if not inm:
        return False
    target = etag.strip()
    for raw in inm.split(","):
        cand = raw.strip()
        if cand == "*" or cand == target:
            return True
        if cand.endswith('-gz"') and cand[:-4] + '"' == target:
            return True
    return False


def _add_vary(response: Response, header_name: str) -> None:
    existing = response.headers.get("Vary", "")
    parts = [p.strip() for p in existing.split(",") if p.strip()]
    if not any(p.lower() == header_name.lower() for p in parts):
        parts.append(header_name)
        response.headers["Vary"] = ", ".join(parts)


def validate_email_address(email: Any) -> Tuple[bool, str]:
    """Validate and normalize an email address."""
    if not email or not isinstance(email, str):
        return False, "Email address is required."
    clean = email.strip()
    if len(clean) > 254:
        return False, "Email address is too long."
    if not EMAIL_REGEX.match(clean):
        return False, "Please enter a valid email address."
    return True, clean.lower()


def validate_password_strength(password: Any) -> Tuple[bool, Optional[str]]:
    """Enforce strong password complexity matching standard requirements."""
    if not password or not isinstance(password, str):
        return False, "Password is required."
    if len(password) < 8:
        return False, "Password must be at least 8 characters long."
    if not re.search(r"[A-Z]", password):
        return False, "Password must contain at least one uppercase letter (A-Z)."
    if not re.search(r"[a-z]", password):
        return False, "Password must contain at least one lowercase letter (a-z)."
    if not re.search(r"[0-9]", password):
        return False, "Password must contain at least one number (0-9)."
    if not re.search(r"[!@#$%^&*()_+\-=\[\]{};':\"\\|,.<>\/?]", password):
        return False, "Password must contain at least one special character (!@#$%^&* etc.)."
    return True, None


def _normalize_system_ids(raw_systems: Any) -> List[str]:
    """Normalize a list of avionics system IDs, ignoring non-strings and empty values."""
    if not isinstance(raw_systems, (list, tuple)):
        return []
    out: List[str] = []
    seen: set[str] = set()
    for item in raw_systems:
        if not isinstance(item, str):
            continue
        clean = item.strip()[:64]
        if not clean or clean in seen:
            continue
        seen.add(clean)
        out.append(clean)
        if len(out) >= 32:
            break
    return out


_DRAWING_STR_LIMITS: Dict[str, int] = {
    "title": 120,
    "drawnBy": 120,
    "revision": 40,
    "drawingNumber": 60,
    "notes": 300,
    "paperSize": 32,
    "style": 32,
    "scope": 32,
}
_DRAWING_BOOL_KEYS = frozenset({
    "showZoneGrid",
    "showTitleBlock",
    "showLegend",
    "showWireSpecs",
    "showSchedule",
    "hideUnconnectedPins",
    "singleColumnConnectors",
})


def _normalize_drawing_settings(raw_drawing: Any) -> Optional[Dict[str, Any]]:
    """Normalize optional settings.drawing dict for engineering drawing export."""
    if not isinstance(raw_drawing, dict):
        return None
    out: Dict[str, Any] = {}
    for key, max_len in _DRAWING_STR_LIMITS.items():
        if key in raw_drawing and isinstance(raw_drawing[key], str):
            out[key] = raw_drawing[key].strip()[:max_len]
    for key in _DRAWING_BOOL_KEYS:
        if key in raw_drawing and isinstance(raw_drawing[key], bool):
            out[key] = raw_drawing[key]
    return out


def _normalize_project_settings(
    payload: Dict[str, Any],
    override_systems: Any = None,
    ensure_present: bool = False,
) -> Dict[str, Any]:
    """Return a shallow copy of project payload with normalized settings.systems and settings.drawing."""
    out = dict(payload)
    has_settings = "settings" in out
    if not has_settings and override_systems is None and not ensure_present:
        return out
    raw_settings = out.get("settings")
    settings: Dict[str, Any] = dict(raw_settings) if isinstance(raw_settings, dict) else {}
    if override_systems is not None:
        settings["systems"] = _normalize_system_ids(override_systems)
    else:
        settings["systems"] = _normalize_system_ids(settings.get("systems"))
    if "drawing" in settings:
        norm_drawing = _normalize_drawing_settings(settings.get("drawing"))
        if norm_drawing is not None:
            settings["drawing"] = norm_drawing
        else:
            settings.pop("drawing", None)
    out["settings"] = settings
    return out


def _build_blank_project(
    name: str = "Untitled Wiring Project",
    systems: Optional[List[str]] = None,
) -> Dict[str, Any]:
    return {
        "version": 1,
        "name": name,
        "settings": {
            "systems": _normalize_system_ids(systems) if systems is not None else [],
        },
        "updatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "pages": [
            {
                "id": f"page-{uuid.uuid4().hex[:8]}",
                "name": "Sheet 1",
                "mode": "detailed",
                "showAllWireLabels": True,
                "showAllPinLabels": True,
                "autoDeconflictWires": True,
                "defaultRouting": "orthogonal",
                "boxes": [],
                "terminations": [],
                "wires": [],
                "notes": [],
            }
        ],
    }


def _validate_project_data(payload: Any) -> Optional[str]:
    if not isinstance(payload, dict) or not isinstance(payload.get("pages"), list) or not payload["pages"]:
        return "Invalid project payload: expected non-empty 'pages' array."
    for page in payload["pages"]:
        if not isinstance(page, dict) or not page.get("id") or not isinstance(page.get("boxes", []), list):
            return "Invalid page structure inside 'pages'."
    return None


def _validate_connector_preset_payload(payload: Any) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    if not isinstance(payload, dict):
        return None, "Invalid connector preset payload."
    raw_name = payload.get("name")
    if not isinstance(raw_name, str) or not raw_name.strip():
        return None, "Connector name is required."
    name = raw_name.strip()[:80]

    raw_short = payload.get("shortName")
    short_name = raw_short.strip()[:32] if isinstance(raw_short, str) and raw_short.strip() else name[:24]

    raw_layout = payload.get("layout")
    layout = str(raw_layout).strip() if raw_layout is not None else "single"
    if layout not in VALID_CONNECTOR_LAYOUTS:
        return None, "Invalid connector layout. Expected 'single', 'dual-dsub', 'dual-grid', 'triple-dsub', or 'circular'."

    raw_gender = payload.get("gender")
    gender = str(raw_gender).strip().lower() if raw_gender is not None else ""
    if gender not in VALID_CONNECTOR_GENDERS:
        return None, "Invalid connector gender. Expected '', 'male', or 'female'."

    raw_desc = payload.get("description")
    description = raw_desc.strip()[:200] if isinstance(raw_desc, str) else ""

    raw_pins = payload.get("pins")
    if not isinstance(raw_pins, list) or not (1 <= len(raw_pins) <= 128):
        return None, "Connector must define between 1 and 128 pins."

    pins: List[Dict[str, str]] = []
    for idx, p in enumerate(raw_pins, start=1):
        if not isinstance(p, dict):
            return None, "Each pin entry must be an object."
        num = str(p.get("number") or idx).strip()[:12] or str(idx)
        raw_color = str(p.get("color") or "").strip()
        if raw_color and not _HEX_COLOR_RE.match(raw_color):
            return None, "Invalid pin color. Expected '#RRGGBB' hex color."
        raw_stripe = str(p.get("stripeColor") or "").strip()
        if raw_stripe and not _HEX_COLOR_RE.match(raw_stripe):
            return None, "Invalid pin stripe color. Expected '#RRGGBB' hex color."
        color = raw_color.lower()
        stripe_color = raw_stripe.lower() if color else ""
        color_name = str(p.get("colorName") or "").strip()[:48] if color else ""
        pins.append(
            {
                "number": num,
                "label": str(p.get("label") or "").strip()[:120],
                "awg": str(p.get("awg") or "").strip()[:16],
                "breaker": str(p.get("breaker") or "").strip()[:24],
                "notes": str(p.get("notes") or "").strip()[:400],
                "color": color,
                "stripeColor": stripe_color,
                "colorName": color_name,
            }
        )

    return {
        "name": name,
        "shortName": short_name,
        "layout": layout,
        "gender": gender,
        "description": description,
        "pins": pins,
    }, None


def _public_user(user: Dict[str, Any] | None) -> Optional[Dict[str, Any]]:
    if not user:
        return None
    return {
        "id": user["id"],
        "email": user["email"],
        "displayName": user.get("displayName") or "",
        "createdAt": user.get("createdAt") or "",
        "lastLoginAt": user.get("lastLoginAt") or "",
        "termsVersion": user.get("termsVersion") or "",
    }


def _summarize_project_counts(data_dict: Any) -> Tuple[int, int, int, int]:
    """Return (sheets, boxes, connectors, wires) counts for a schematic payload."""
    if not isinstance(data_dict, dict):
        return 0, 0, 0, 0
    pages = data_dict.get("pages") or []
    if not isinstance(pages, list):
        return 0, 0, 0, 0
    box_cnt = 0
    conn_cnt = 0
    wire_cnt = 0
    for page in pages:
        if not isinstance(page, dict):
            continue
        boxes = page.get("boxes") or []
        if isinstance(boxes, list):
            box_cnt += len(boxes)
            for box in boxes:
                if isinstance(box, dict) and isinstance(box.get("connectors"), list):
                    conn_cnt += len(box["connectors"])
        wires = page.get("wires") or []
        if isinstance(wires, list):
            wire_cnt += len(wires)
    return len(pages), box_cnt, conn_cnt, wire_cnt


_SCANNER_PROBE_PREFIXES = (
    "/wp-admin",
    "/wp-login",
    "/wp-content",
    "/wp-includes",
    "/.env",
    "/.git",
    "/phpmyadmin",
    "/cgi-bin",
)

_RESERVED_TOP_LEVEL_SLUGS = frozenset(
    {
        "api",
        "static",
        "guide",
        "terms",
        "privacy",
        "view",
        "embed",
        "admin",
        "wp-admin",
        "wp-login",
        "wp-content",
        "wp-includes",
        "phpmyadmin",
        "cgi-bin",
    }
)


def _is_scanner_probe_path(path: str) -> bool:
    """Return True for common automated CMS/exploit scanner paths."""
    norm = (path or "").strip().lower()
    if not norm:
        return False
    return norm.endswith(".php") or any(norm.startswith(prefix) for prefix in _SCANNER_PROBE_PREFIXES)


def _is_valid_sheet_slug_candidate(slug: str) -> bool:
    """Return True if a single-segment path looks like a sheet slug rather than a reserved/file/probe path."""
    raw = (slug or "").strip()
    if not raw or len(raw) > 120:
        return False
    if "." in raw or "/" in raw or "\\" in raw:
        return False
    lower = raw.lower()
    if lower in _RESERVED_TOP_LEVEL_SLUGS:
        return False
    if _is_scanner_probe_path("/" + lower):
        return False
    return any(ch.isalnum() for ch in raw)


def _configure_activity_logger(log_path: str) -> logging.Logger:
    """Create or reuse a rotating file logger bound to the target log path."""
    logger = logging.getLogger(f"simple_wiring.activity.{os.path.abspath(log_path)}")
    logger.setLevel(logging.INFO)
    logger.propagate = False
    abs_target = os.path.abspath(log_path)
    has_handler = any(
        isinstance(h, RotatingFileHandler) and os.path.abspath(getattr(h, "baseFilename", "")) == abs_target
        for h in logger.handlers
    )
    if not has_handler:
        handler = RotatingFileHandler(
            abs_target,
            maxBytes=5 * 1024 * 1024,
            backupCount=3,
            encoding="utf-8",
        )
        handler.setFormatter(
            logging.Formatter("%(asctime)s | %(levelname)s | %(message)s", datefmt="%Y-%m-%d %H:%M:%S")
        )
        logger.addHandler(handler)
    return logger


def create_app(test_config: Dict[str, Any] | None = None) -> Flask:
    app = Flask(
        __name__,
        template_folder=os.path.join(BASE_DIR, "templates"),
        static_folder=os.path.join(BASE_DIR, "static"),
    )

    data_dir = os.environ.get("WIRING_DATA_DIR") or os.environ.get("SCHEMATICS_DATA_DIR") or DEFAULT_DATA_DIR
    secret_key = (
        os.environ.get("WIRING_SECRET_KEY")
        or os.environ.get("SCHEMATICS_SECRET_KEY")
        or secrets.token_hex(32)
    )
    cookie_secure = (os.environ.get("WIRING_COOKIE_SECURE", "").lower() in {"1", "true", "yes"})

    app.config.update(
        SECRET_KEY=secret_key,
        DATA_DIR=data_dir,
        PERMANENT_SESSION_LIFETIME=dt.timedelta(days=30),
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=cookie_secure,
        MAX_CONTENT_LENGTH=16 * 1024 * 1024,
        DISABLE_RATE_LIMIT=False,
        AVIONICS_LIBRARY_DIR=None,
    )
    if test_config:
        app.config.update(test_config)

    os.makedirs(app.config["DATA_DIR"], exist_ok=True)
    db_path = os.path.join(app.config["DATA_DIR"], DB_FILENAME)
    db.init_db(db_path)
    log_path = os.path.join(app.config["DATA_DIR"], LOG_FILENAME)
    activity_log = _configure_activity_logger(log_path)
    app.register_blueprint(create_admin_insights_blueprint(db_path, log_path))

    def get_client_ip() -> str:
        cf_ip = request.headers.get("CF-Connecting-IP", "").strip()
        if cf_ip:
            return cf_ip
        forwarded = request.headers.get("X-Forwarded-For", "")
        if forwarded:
            return forwarded.split(",")[0].strip()
        return request.remote_addr or "unknown"

    def is_rate_limited(bucket: str, key: str, max_requests: int, window_seconds: int) -> bool:
        global _RATE_LAST_PRUNE
        if app.config.get("DISABLE_RATE_LIMIT"):
            return False
        now = time.time()
        bucket_key = (bucket, key)
        with _RATE_LOCK:
            if len(_RATE_BUCKETS) > 1000 and (now - _RATE_LAST_PRUNE) > 300:
                stale_keys = [
                    k for k, vals in _RATE_BUCKETS.items()
                    if not vals or (now - vals[-1]) > 7200
                ]
                for k in stale_keys:
                    _RATE_BUCKETS.pop(k, None)
                _RATE_LAST_PRUNE = now
            recent = [t for t in _RATE_BUCKETS.get(bucket_key, []) if now - t < window_seconds]
            if len(recent) >= max_requests:
                _RATE_BUCKETS[bucket_key] = recent
                return True
            recent.append(now)
            _RATE_BUCKETS[bucket_key] = recent
        return False

    def get_public_base_url() -> str:
        proto = (request.headers.get("X-Forwarded-Proto") or request.scheme or "https").split(",")[0].strip()
        host = (request.headers.get("X-Forwarded-Host") or request.host or "localhost").split(",")[0].strip()
        return f"{proto}://{host}".rstrip("/")

    def current_user() -> Optional[Dict[str, Any]]:
        uid = session.get("user_id")
        if not uid:
            g.log_user_email = "Anonymous"
            g._cached_user_id = None
            g._cached_user = None
            return None
        if getattr(g, "_cached_user_id", None) == uid:
            return getattr(g, "_cached_user", None)
        user = db.get_user_by_id(db_path, uid)
        if not user:
            session.pop("user_id", None)
            g.log_user_email = "Anonymous"
            g._cached_user_id = None
            g._cached_user = None
            return None
        g.log_user_email = user["email"]
        g._cached_user_id = uid
        g._cached_user = user
        return user

    @app.after_request
    def add_security_and_access_logs(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        path = request.path or "/"
        if path.startswith("/embed/"):
            frame_ancestors = (
                os.environ.get("WIRING_EMBED_FRAME_ANCESTORS", "").strip()
                or "https: http://localhost:* http://127.0.0.1:*"
            )
            response.headers["Content-Security-Policy"] = f"frame-ancestors {frame_ancestors}"
            response.headers["X-Robots-Tag"] = "noindex, nofollow"
        elif path.startswith("/view/"):
            response.headers["X-Frame-Options"] = "SAMEORIGIN"
            response.headers["X-Robots-Tag"] = "noindex, nofollow"
        else:
            response.headers["X-Frame-Options"] = "SAMEORIGIN"

        # Smart cache headers: immutable long-lived cache for versioned static assets,
        # private non-shared caching for authenticated HTML/API responses.
        if path.startswith("/static/") and response.status_code == 200:
            if request.args.get("v"):
                response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        elif path == "/guide/search-index.json" and response.status_code == 200:
            response.headers["Cache-Control"] = "public, max-age=300"
        elif getattr(g, "is_editor_html", False) and response.status_code == 200:
            response.headers["Cache-Control"] = "private, no-store"
            _add_vary(response, "Cookie")
        elif (
            path.startswith("/api/")
            and not path.startswith("/api/public/")
            and not path.startswith("/api/library")
            and path != "/api/health"
        ):
            if "Cache-Control" not in response.headers:
                response.headers["Cache-Control"] = "private, no-store"
            _add_vary(response, "Cookie")

        # Server-side gzip compression so large JSON & JS payloads shrink ~5-12x
        # before traversing the tunnel / network.
        accept_enc = request.headers.get("Accept-Encoding", "")
        if (
            response.status_code == 200
            and request.method != "HEAD"
            and "gzip" in accept_enc.lower()
            and "Content-Encoding" not in response.headers
            and (response.mimetype or "").startswith(_COMPRESSIBLE_PREFIXES)
        ):
            gz_bytes: Optional[bytes] = None
            if response.direct_passthrough and path.startswith("/static/"):
                rel = path[len("/static/"):].lstrip("/")
                static_root = os.path.abspath(app.static_folder or os.path.join(BASE_DIR, "static"))
                full_path = os.path.abspath(os.path.join(static_root, rel))
                if full_path.startswith(static_root + os.sep) and os.path.isfile(full_path):
                    try:
                        st = os.stat(full_path)
                        if st.st_size >= 1024:
                            cache_key = (full_path, st.st_mtime_ns, st.st_size)
                            with _STATIC_GZIP_LOCK:
                                gz_bytes = _STATIC_GZIP_CACHE.get(cache_key)
                            if gz_bytes is None:
                                with open(full_path, "rb") as fh:
                                    raw_bytes = fh.read()
                                gz_bytes = gzip.compress(raw_bytes, compresslevel=6)
                                with _STATIC_GZIP_LOCK:
                                    if len(_STATIC_GZIP_CACHE) > 64:
                                        _STATIC_GZIP_CACHE.clear()
                                    _STATIC_GZIP_CACHE[cache_key] = gz_bytes
                            response.direct_passthrough = False
                    except OSError:
                        gz_bytes = None
            elif not response.direct_passthrough:
                raw_bytes = response.get_data()
                if len(raw_bytes) >= 1024:
                    gz_bytes = gzip.compress(raw_bytes, compresslevel=5)

            if gz_bytes is not None:
                response.set_data(gz_bytes)
                response.headers["Content-Encoding"] = "gzip"
                response.headers["Content-Length"] = str(len(gz_bytes))
                _add_vary(response, "Accept-Encoding")
                existing_etag = response.headers.get("ETag")
                if existing_etag and existing_etag.endswith('"') and not existing_etag.endswith('-gz"'):
                    response.headers["ETag"] = existing_etag[:-1] + '-gz"'

        is_scanner_404 = response.status_code == 404 and _is_scanner_probe_path(path)
        if (
            not path.startswith("/static/")
            and not path.startswith("/api/admin/")
            and path != "/api/health"
            and not is_scanner_404
        ):
            actor = getattr(g, "log_user_email", None)
            if actor is None:
                if path.startswith("/api/library"):
                    actor = "Public"
                else:
                    user = current_user() if session.get("user_id") else None
                    actor = user["email"] if user else "Anonymous"
            activity_log.info(
                "[ACCESS] IP: %s | User: %s | %s %s -> %s",
                get_client_ip(),
                actor,
                request.method,
                path,
                response.status_code,
            )
        return response

    @app.context_processor
    def inject_app_meta():
        return {"app_version": APP_VERSION}

    def _render_editor_page(initial_sheet_slug: str = ""):
        g.is_editor_html = True
        user = current_user()
        pub_user = _public_user(user)
        latest_meta = db.get_latest_user_project_meta(db_path, user["id"]) if user else None
        bootstrap = {
            "auth": {
                "authRequired": True,
                "authenticated": user is not None,
                "user": pub_user,
            },
            "activeProjectMeta": {
                "id": latest_meta["id"],
                "name": latest_meta["name"],
                "updatedAt": latest_meta["updatedAt"],
            }
            if latest_meta
            else None,
            "initialSheetSlug": initial_sheet_slug or "",
        }
        return render_template(
            "index.html",
            initial_user=pub_user,
            initial_project_meta=latest_meta,
            initial_sheet_slug=initial_sheet_slug or "",
            initial_bootstrap_json=_safe_inline_json(bootstrap),
        )

    @app.route("/")
    def index():
        return _render_editor_page("")

    def _render_shared_viewer(share_token: str, mode: str, initial_sheet_slug: str = ""):
        proj = db.get_public_shared_project_meta(db_path, share_token)
        if not proj:
            not_found_html = (
                "<!DOCTYPE html><html lang='en'><head><meta charset='UTF-8'>"
                "<meta name='viewport' content='width=device-width, initial-scale=1.0'>"
                "<title>Schematic Not Found — Simple Wiring</title>"
                "<style>body{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;"
                "display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:1.5rem;}"
                ".card{max-width:460px;background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:1.75rem;"
                "box-shadow:0 12px 30px rgba(15,23,42,.08);text-align:center;}h1{margin:0 0 .5rem;font-size:1.25rem;}"
                "p{margin:0 0 1.25rem;color:#475569;font-size:.94rem;line-height:1.5;}"
                "a{display:inline-block;padding:.5rem 1rem;border-radius:8px;background:#0284c7;color:#fff;"
                "text-decoration:none;font-weight:600;font-size:.88rem;}</style></head><body>"
                "<main class='card'><h1>Shared Schematic Unavailable</h1>"
                "<p>Shared schematic not found or sharing has been disabled.</p>"
                "<a href='/'>Open Simple Wiring</a></main></body></html>"
            )
            return Response(not_found_html, status=404, mimetype="text/html; charset=utf-8")
        return render_template(
            "index.html",
            viewer_mode=mode,
            share_token=proj["shareToken"],
            viewer_project_name=proj["name"],
            initial_sheet_slug=initial_sheet_slug or "",
        )

    @app.route("/embed/<share_token>")
    @app.route("/embed/<share_token>/<sheet_slug>")
    def embed_viewer(share_token: str, sheet_slug: str = ""):
        return _render_shared_viewer(share_token, "embed", initial_sheet_slug=sheet_slug)

    @app.route("/view/<share_token>")
    @app.route("/view/<share_token>/<sheet_slug>")
    def public_viewer(share_token: str, sheet_slug: str = ""):
        return _render_shared_viewer(share_token, "view", initial_sheet_slug=sheet_slug)

    @app.route("/guide")
    def guide_overview_page():
        return render_template(
            "guide.html",
            guide_groups=GUIDE_GROUPS,
            guide_pages=GUIDE_PAGES,
            active_page=None,
            prev_page=None,
            next_page=None,
            subsections=[],
            embed_guide=request.args.get("embed") == "1",
        )

    @app.route("/guide/search-index.json")
    def guide_search_index():
        templates_dir = os.path.join(BASE_DIR, "templates")
        entries = build_guide_search_index(templates_dir, APP_VERSION)
        return jsonify({"version": APP_VERSION, "entries": entries})

    @app.route("/guide/<slug>")
    def guide_section_page(slug: str):
        found = get_guide_page(slug)
        if not found:
            return jsonify({"error": "Guide section not found."}), 404
        page, prev_page, next_page = found
        templates_dir = os.path.join(BASE_DIR, "templates")
        subsections = extract_page_subsections(templates_dir, page, APP_VERSION)
        return render_template(
            "guide.html",
            guide_groups=GUIDE_GROUPS,
            guide_pages=GUIDE_PAGES,
            active_page=page,
            prev_page=prev_page,
            next_page=next_page,
            subsections=subsections,
            embed_guide=request.args.get("embed") == "1",
        )

    @app.route("/terms")
    def terms_page():
        return render_template("terms.html")

    @app.route("/privacy")
    def privacy_page():
        return render_template("privacy.html")

    @app.route("/robots.txt")
    def robots_txt():
        base = get_public_base_url()
        body = (
            "User-agent: *\n"
            "Allow: /\n"
            "Disallow: /api/\n"
            "Disallow: /embed/\n"
            "Disallow: /view/\n"
            f"Sitemap: {base}/sitemap.xml\n"
        )
        return Response(body, mimetype="text/plain; charset=utf-8")

    @app.route("/sitemap.xml")
    def sitemap_xml():
        base = get_public_base_url()
        urls = [
            (f"{base}/", "weekly", "1.0"),
            (f"{base}/guide", "monthly", "0.8"),
            *[
                (f"{base}/guide/{p['slug']}", "monthly", "0.7")
                for p in GUIDE_PAGES
            ],
            (f"{base}/terms", "monthly", "0.3"),
            (f"{base}/privacy", "monthly", "0.3"),
        ]
        items = "".join(
            f"<url><loc>{xml_escape(loc)}</loc><changefreq>{freq}</changefreq><priority>{prio}</priority></url>"
            for loc, freq, prio in urls
        )
        xml = (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
            f"{items}</urlset>\n"
        )
        return Response(xml, mimetype="application/xml; charset=utf-8")

    @app.route("/sitemap_index.xml")
    def sitemap_index_xml():
        base = get_public_base_url()
        xml = (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
            f"<sitemap><loc>{xml_escape(f'{base}/sitemap.xml')}</loc></sitemap>"
            "</sitemapindex>\n"
        )
        return Response(xml, mimetype="application/xml; charset=utf-8")

    @app.route("/ads.txt")
    def ads_txt():
        return Response(
            "# Simple Wiring does not sell programmatic advertising.\n",
            mimetype="text/plain; charset=utf-8",
        )

    @app.route("/favicon.ico")
    def favicon():
        return send_from_directory(
            os.path.join(BASE_DIR, "static"),
            "logo.svg",
            mimetype="image/svg+xml",
        )

    @app.route("/api/health")
    def health():
        return jsonify({"status": "ok", "service": "simple-wiring-web-tool", "version": APP_VERSION})

    @app.route("/api/auth/status")
    @app.route("/api/auth/me")
    def auth_status():
        user = current_user()
        return jsonify(
            {
                "authRequired": True,
                "authenticated": user is not None,
                "user": _public_user(user),
            }
        )

    @app.route("/api/auth/register", methods=["POST"])
    def auth_register():
        ip = get_client_ip()
        if is_rate_limited("register", ip, max_requests=10, window_seconds=3600):
            activity_log.warning("[AUTH] RATE_LIMIT | action=register | IP: %s", ip)
            return jsonify({"error": "Too many registration attempts. Please try again later."}), 429

        payload = request.get_json(silent=True) or {}
        ok_email, email_or_err = validate_email_address(payload.get("email"))
        if not ok_email:
            return jsonify({"error": email_or_err}), 400

        ok_pw, pw_err = validate_password_strength(payload.get("password"))
        if not ok_pw:
            return jsonify({"error": pw_err}), 400

        if payload.get("termsAccepted") is not True:
            return jsonify({"error": "You must accept the Terms of Service to create an account."}), 400

        if db.get_user_by_email(db_path, email_or_err):
            return jsonify({"error": "An account with this email already exists. Please sign in."}), 409

        display_name = str(payload.get("displayName") or "").strip()[:80]
        remember_me = bool(payload.get("rememberMe", True))
        pw_hash = generate_password_hash(str(payload["password"]), method="scrypt")
        user = db.create_user(
            db_path,
            email=email_or_err,
            password_hash=pw_hash,
            display_name=display_name,
            terms_version=TERMS_VERSION,
        )

        initial = payload.get("initialProject")
        load_sample = bool(payload.get("loadSampleProject", False))
        has_initial = _validate_project_data(initial) is None

        if has_initial and load_sample:
            init_name = str(initial.get("name") or "My Wiring Project")
            db.create_user_project(db_path, user["id"], init_name, initial)
            sample_data = build_starter_project()
            sample_name = str(sample_data.get("name") or "Sample Wiring Schematic")
            created_proj = db.create_user_project(db_path, user["id"], sample_name, sample_data)
            template_kind = "import+sample"
        elif load_sample:
            sample_data = build_starter_project()
            sample_name = str(sample_data.get("name") or "Sample Wiring Schematic")
            created_proj = db.create_user_project(db_path, user["id"], sample_name, sample_data)
            template_kind = "sample"
        elif has_initial:
            init_name = str(initial.get("name") or "My Wiring Project")
            created_proj = db.create_user_project(db_path, user["id"], init_name, initial)
            template_kind = "import"
        else:
            blank_name = "Untitled Wiring Project"
            blank_data = _build_blank_project(blank_name)
            created_proj = db.create_user_project(db_path, user["id"], blank_name, blank_data)
            template_kind = "blank"

        session.permanent = remember_me
        session["user_id"] = user["id"]
        g.log_user_email = user["email"]
        activity_log.info(
            "[AUTH] REGISTER | IP: %s | User: %s | Name: %s | Template: %s",
            ip,
            user["email"],
            user.get("displayName") or "-",
            template_kind,
        )
        return (
            jsonify(
                {
                    "ok": True,
                    "authenticated": True,
                    "user": _public_user(user),
                    "activeProjectId": created_proj["id"],
                }
            ),
            201,
        )

    @app.route("/api/auth/login", methods=["POST"])
    def auth_login():
        ip = get_client_ip()
        if is_rate_limited("login", ip, max_requests=15, window_seconds=60):
            activity_log.warning("[AUTH] RATE_LIMIT | action=login | IP: %s", ip)
            return jsonify({"error": "Too many login attempts. Please wait a minute and try again."}), 429

        payload = request.get_json(silent=True) or {}
        email = str(payload.get("email") or "").strip().lower()
        password = str(payload.get("password") or "")
        remember_me = bool(payload.get("rememberMe", True))

        if not email or not password:
            return jsonify({"error": "Email and password are required."}), 400

        user = db.get_user_by_email(db_path, email)
        if not user or not check_password_hash(user["passwordHash"], password):
            activity_log.warning("[AUTH] LOGIN_FAILED | IP: %s | Email: %s", ip, email)
            return jsonify({"error": "Invalid email or password."}), 401

        db.touch_user_login(db_path, user["id"])
        session.permanent = remember_me
        session["user_id"] = user["id"]
        g.log_user_email = user["email"]
        activity_log.info("[AUTH] LOGIN | IP: %s | User: %s", ip, user["email"])
        return jsonify({"ok": True, "authenticated": True, "user": _public_user(user)})

    @app.route("/api/auth/logout", methods=["POST"])
    def auth_logout():
        user = current_user()
        if user:
            activity_log.info("[AUTH] LOGOUT | IP: %s | User: %s", get_client_ip(), user["email"])
        session.clear()
        return jsonify({"ok": True, "authenticated": False})

    @app.route("/api/account/profile", methods=["GET", "PATCH"])
    def account_profile():
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required."}), 401

        if request.method == "GET":
            return jsonify(
                {
                    "user": _public_user(user),
                    "stats": {
                        "projectCount": db.count_user_projects(db_path, user["id"]),
                        "maxProjects": MAX_PROJECTS_PER_USER,
                        "connectorCount": db.count_user_connector_presets(db_path, user["id"]),
                        "maxConnectors": MAX_CONNECTOR_PRESETS_PER_USER,
                    },
                }
            )

        payload = request.get_json(silent=True) or {}
        if not isinstance(payload, dict):
            return jsonify({"error": "Invalid profile payload."}), 400
        display_name = str(payload.get("displayName") or "").strip()[:80]
        updated = db.update_user_display_name(db_path, user["id"], display_name)
        if not updated:
            return jsonify({"error": "Account not found."}), 404
        activity_log.info(
            "[ACCOUNT] PROFILE_UPDATED | IP: %s | User: %s | Name: %s",
            get_client_ip(),
            user["email"],
            updated.get("displayName") or "-",
        )
        return jsonify({"ok": True, "user": _public_user(updated)})

    @app.route("/api/account/password", methods=["POST"])
    def account_change_password():
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required."}), 401

        ip = get_client_ip()
        if is_rate_limited("change_pw", f"{user['id']}:{ip}", max_requests=10, window_seconds=3600):
            return jsonify({"error": "Too many password change attempts. Please try again later."}), 429

        payload = request.get_json(silent=True) or {}
        current_pw = str(payload.get("currentPassword") or "")
        new_pw = str(payload.get("newPassword") or "")
        if not current_pw:
            return jsonify({"error": "Current password is required."}), 400
        if not check_password_hash(user["passwordHash"], current_pw):
            return jsonify({"error": "Current password is incorrect."}), 401

        ok_pw, pw_err = validate_password_strength(new_pw)
        if not ok_pw:
            return jsonify({"error": pw_err}), 400

        pw_hash = generate_password_hash(new_pw, method="scrypt")
        db.update_user_password(db_path, user["id"], pw_hash)
        activity_log.info("[AUTH] PASSWORD_CHANGED | IP: %s | User: %s", ip, user["email"])
        return jsonify({"ok": True})

    @app.route("/api/account", methods=["DELETE"])
    def account_delete():
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required."}), 401

        ip = get_client_ip()
        if is_rate_limited("delete_account", f"{user['id']}:{ip}", max_requests=5, window_seconds=3600):
            return jsonify({"error": "Too many account deletion attempts. Please wait a bit."}), 429

        payload = request.get_json(silent=True) or {}
        confirm = str(payload.get("confirm") or "").strip()
        current_pw = str(payload.get("currentPassword") or "")
        if confirm != "DELETE":
            return jsonify({"error": "Type DELETE to confirm permanent account deletion."}), 400
        if not current_pw or not check_password_hash(user["passwordHash"], current_pw):
            return jsonify({"error": "Password is incorrect."}), 401

        user_email = user["email"]
        deleted = db.delete_user_account(db_path, user["id"])
        session.clear()
        if deleted:
            activity_log.info("[AUTH] ACCOUNT_DELETED | IP: %s | User: %s", ip, user_email)
        return jsonify({"ok": True, "authenticated": False})

    @app.route("/api/feedback", methods=["POST"])
    def submit_feedback():
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required."}), 401

        ip = get_client_ip()
        if is_rate_limited("feedback", f"{user['id']}:{ip}", max_requests=10, window_seconds=3600):
            return jsonify({"error": "Too many feedback submissions. Please try again later."}), 429

        payload = request.get_json(silent=True) or {}
        if not isinstance(payload, dict):
            return jsonify({"error": "Invalid feedback payload."}), 400

        raw_cat = payload.get("category")
        category = str(raw_cat).strip().lower() if raw_cat is not None and str(raw_cat).strip() else "general"
        if category not in VALID_FEEDBACK_CATEGORIES:
            return jsonify({"error": "Invalid feedback category."}), 400

        message = str(payload.get("message") or "").strip()
        if not message:
            return jsonify({"error": "Please enter your feedback message."}), 400
        if len(message) > 2000:
            return jsonify({"error": "Feedback message must be 2000 characters or fewer."}), 400

        rec = db.create_feedback(
            db_path,
            user_id=user["id"],
            email=user["email"],
            category=category,
            message=message,
            app_version=APP_VERSION,
        )
        activity_log.info(
            "[FEEDBACK] SUBMITTED | IP: %s | User: %s | category=%s | id=%s",
            ip,
            user["email"],
            category,
            rec.get("id") or "-",
        )
        return jsonify({"ok": True, "id": rec.get("id")}), 201

    @app.route("/api/catalog")
    def get_catalog():
        user = current_user()
        user_connectors = db.list_user_connector_presets(db_path, user["id"]) if user else []
        lib_dir = app.config.get("AVIONICS_LIBRARY_DIR")
        return jsonify(
            {
                "connectors": CONNECTOR_CATALOG,
                "userConnectors": user_connectors,
                "avionicsSystems": list_avionics_systems(library_dir=lib_dir),
                "wireColors": WIRE_COLORS,
                "terminationKinds": TERMINATION_KINDS,
                "boxColors": [
                    {"name": "Slate", "hex": "#1e293b"},
                    {"name": "Cobalt Blue", "hex": "#1d4ed8"},
                    {"name": "Sky Cyan", "hex": "#0284c7"},
                    {"name": "Teal", "hex": "#0f766e"},
                    {"name": "Violet", "hex": "#7c3aed"},
                    {"name": "Crimson", "hex": "#be123c"},
                    {"name": "Amber", "hex": "#b45309"},
                    {"name": "Emerald", "hex": "#047857"},
                ],
                "defaultBoxColors": BOX_HEADER_COLORS,
            }
        )

    @app.route("/api/library")
    def get_avionics_library_route():
        lib_dir = app.config.get("AVIONICS_LIBRARY_DIR")
        systems_param = (request.args.get("systems") or "").strip()
        query_param = (request.args.get("q") or "").strip()
        scope_param = (request.args.get("scope") or "all").strip().lower()
        include_secondary = scope_param != "main"
        summary_raw = (request.args.get("summary") or "").strip().lower()
        summary = summary_raw in {"1", "true", "yes"}

        fp = get_library_fingerprint(library_dir=lib_dir)
        etag = _make_etag(f"lib:{fp}:s={systems_param}:q={query_param}:sc={scope_param}:sum={int(summary)}")
        if _etag_matches(etag):
            resp = Response(status=304)
            resp.headers["ETag"] = etag
            resp.headers["Cache-Control"] = "public, max-age=60"
            return resp

        result = query_avionics_library(
            systems=systems_param or None,
            query=query_param,
            include_secondary=include_secondary,
            summary=summary,
            library_dir=lib_dir,
        )
        resp = jsonify(result)
        resp.headers["ETag"] = etag
        resp.headers["Cache-Control"] = "public, max-age=60"
        return resp

    @app.route("/api/library/components/<component_id>")
    def get_avionics_library_component_route(component_id: str):
        lib_dir = app.config.get("AVIONICS_LIBRARY_DIR")
        comp = get_library_component(component_id, library_dir=lib_dir)
        if comp is None:
            return jsonify({"error": "Library component not found."}), 404

        fp = get_library_fingerprint(library_dir=lib_dir)
        etag = _make_etag(f"libcomp:{fp}:{comp['id']}")
        if _etag_matches(etag):
            resp = Response(status=304)
            resp.headers["ETag"] = etag
            resp.headers["Cache-Control"] = "public, max-age=60"
            return resp

        resp = jsonify(comp)
        resp.headers["ETag"] = etag
        resp.headers["Cache-Control"] = "public, max-age=60"
        return resp

    @app.route("/api/autowire/plan", methods=["POST"])
    def plan_autowire_route():
        ip = get_client_ip()
        if is_rate_limited("autowire", ip, max_requests=120, window_seconds=60):
            return jsonify({"error": "Too many Auto-Wire requests. Please wait a moment."}), 429

        payload = request.get_json(silent=True)
        if not isinstance(payload, dict):
            return jsonify({"error": "Invalid Auto-Wire payload."}), 400
        boxes = payload.get("boxes")
        if not isinstance(boxes, list):
            return jsonify({"error": "Expected 'boxes' array in Auto-Wire payload."}), 400
        wires = payload.get("wires")
        if wires is not None and not isinstance(wires, list):
            return jsonify({"error": "Expected 'wires' to be an array if provided."}), 400
        options = payload.get("options")
        if options is not None and not isinstance(options, dict):
            return jsonify({"error": "Expected 'options' to be an object if provided."}), 400

        lib_dir = app.config.get("AVIONICS_LIBRARY_DIR")
        plan = build_autowire_plan(
            boxes=boxes,
            wires=wires or [],
            options=options or {},
            library_dir=lib_dir,
        )
        return jsonify(plan)

    @app.route("/api/connectors", methods=["GET", "POST"])
    def handle_connector_presets():
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required."}), 401

        if request.method == "GET":
            return jsonify({"connectors": db.list_user_connector_presets(db_path, user["id"])})

        if db.count_user_connector_presets(db_path, user["id"]) >= MAX_CONNECTOR_PRESETS_PER_USER:
            return jsonify({"error": f"Saved connector limit ({MAX_CONNECTOR_PRESETS_PER_USER}) reached."}), 400

        payload = request.get_json(silent=True)
        parsed, err = _validate_connector_preset_payload(payload)
        if err or not parsed:
            return jsonify({"error": err or "Invalid connector payload."}), 400

        created = db.create_user_connector_preset(
            db_path,
            user["id"],
            name=parsed["name"],
            short_name=parsed["shortName"],
            layout=parsed["layout"],
            pins=parsed["pins"],
            description=parsed["description"],
            gender=parsed["gender"],
        )
        activity_log.info(
            '[CONNECTOR] CREATED | IP: %s | User: %s | name="%s" | pins=%s',
            get_client_ip(),
            user["email"],
            created["name"],
            created["pinCount"],
        )
        return jsonify(created), 201

    @app.route("/api/connectors/<preset_id>", methods=["GET", "PUT", "DELETE"])
    def handle_single_connector_preset(preset_id: str):
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required."}), 401

        if request.method == "GET":
            preset = db.get_user_connector_preset(db_path, user["id"], preset_id)
            if not preset:
                return jsonify({"error": "Saved connector not found."}), 404
            return jsonify(preset)

        if request.method == "DELETE":
            if not db.delete_user_connector_preset(db_path, user["id"], preset_id):
                return jsonify({"error": "Saved connector not found."}), 404
            activity_log.info(
                "[CONNECTOR] DELETED | IP: %s | User: %s | id=%s",
                get_client_ip(),
                user["email"],
                preset_id,
            )
            return jsonify({"ok": True})

        payload = request.get_json(silent=True)
        parsed, err = _validate_connector_preset_payload(payload)
        if err or not parsed:
            return jsonify({"error": err or "Invalid connector payload."}), 400

        updated = db.update_user_connector_preset(
            db_path,
            user["id"],
            preset_id,
            name=parsed["name"],
            short_name=parsed["shortName"],
            layout=parsed["layout"],
            pins=parsed["pins"],
            description=parsed["description"],
            gender=parsed["gender"],
        )
        if not updated:
            return jsonify({"error": "Saved connector not found."}), 404
        activity_log.info(
            '[CONNECTOR] UPDATED | IP: %s | User: %s | name="%s" | pins=%s',
            get_client_ip(),
            user["email"],
            updated["name"],
            updated["pinCount"],
        )
        return jsonify(updated)

    @app.route("/api/projects", methods=["GET", "POST"])
    def handle_projects():
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required."}), 401

        if request.method == "GET":
            return jsonify({"projects": db.list_user_projects(db_path, user["id"])})

        if db.count_user_projects(db_path, user["id"]) >= MAX_PROJECTS_PER_USER:
            return jsonify({"error": f"Project limit ({MAX_PROJECTS_PER_USER}) reached."}), 400

        payload = request.get_json(silent=True) or {}
        name = str(payload.get("name") or "").strip()[:100]
        template = str(payload.get("template") or "blank").strip().lower()
        custom_data = payload.get("data")
        has_systems_override = isinstance(payload, dict) and "systems" in payload
        raw_systems = payload.get("systems") if has_systems_override else None

        if custom_data is not None:
            err = _validate_project_data(custom_data)
            if err:
                return jsonify({"error": err}), 400
            data = _normalize_project_settings(
                custom_data,
                override_systems=raw_systems if has_systems_override else None,
                ensure_present=True,
            )
            if not name:
                name = str(data.get("name") or "Imported Wiring Project")
        elif template == "starter":
            data = _normalize_project_settings(
                build_starter_project(),
                override_systems=raw_systems if has_systems_override else None,
                ensure_present=True,
            )
            if not name:
                name = "Sample Wiring Schematic"
        else:
            if not name:
                name = "Untitled Wiring Project"
            data = _build_blank_project(name, systems=raw_systems if has_systems_override else None)

        created = db.create_user_project(db_path, user["id"], name, data)
        sheets, _, _, _ = _summarize_project_counts(data)
        activity_log.info(
            '[PROJECT] CREATED | IP: %s | User: %s | id=%s | name="%s" | sheets=%s',
            get_client_ip(),
            user["email"],
            created["id"],
            created["name"],
            sheets,
        )
        return jsonify(created), 201

    @app.route("/api/projects/<project_id>", methods=["GET", "PUT", "DELETE"])
    def handle_single_project(project_id: str):
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required."}), 401

        if request.method == "GET":
            meta = db.get_user_project_meta(db_path, user["id"], project_id)
            if not meta:
                return jsonify({"error": "Project not found."}), 404
            etag = _make_etag(f"{user['id']}:{meta['id']}:{meta['updatedAt']}")
            if _etag_matches(etag):
                resp = Response(status=304)
                resp.headers["ETag"] = etag
                resp.headers["Cache-Control"] = "private, no-cache"
                return resp
            proj = db.get_user_project(db_path, user["id"], project_id)
            if not proj:
                return jsonify({"error": "Project not found."}), 404
            if isinstance(proj.get("data"), dict):
                proj["data"] = _normalize_project_settings(proj["data"], ensure_present=True)
            resp = jsonify(proj)
            resp.headers["ETag"] = etag
            resp.headers["Cache-Control"] = "private, no-cache"
            return resp

        if request.method == "DELETE":
            if not db.delete_user_project(db_path, user["id"], project_id):
                return jsonify({"error": "Project not found."}), 404
            activity_log.info(
                "[PROJECT] DELETED | IP: %s | User: %s | id=%s",
                get_client_ip(),
                user["email"],
                project_id,
            )
            return jsonify({"ok": True})

        if is_rate_limited("save_project", f"{user['id']}:{get_client_ip()}", max_requests=300, window_seconds=600):
            return jsonify({"error": "Too many saves in a short period. Please wait a moment."}), 429

        payload = request.get_json(silent=True) or {}
        data = payload.get("data") if isinstance(payload, dict) and "data" in payload else payload
        err = _validate_project_data(data)
        if err:
            return jsonify({"error": err}), 400
        data = _normalize_project_settings(data, ensure_present=False)

        raw_name = payload.get("name") if isinstance(payload, dict) else None
        name = str(raw_name).strip()[:100] if isinstance(raw_name, str) and raw_name.strip() else None
        updated = db.update_user_project(db_path, user["id"], project_id, name, data)
        if not updated:
            return jsonify({"error": "Project not found."}), 404
        sheets, boxes, _, wires = _summarize_project_counts(data)
        activity_log.info(
            '[PROJECT] SAVED | IP: %s | User: %s | id=%s | name="%s" | sheets=%s | boxes=%s | wires=%s',
            get_client_ip(),
            user["email"],
            updated["id"],
            updated["name"],
            sheets,
            boxes,
            wires,
        )
        return jsonify(
            {
                "ok": True,
                "id": updated["id"],
                "name": updated["name"],
                "sheetCount": updated["sheetCount"],
                "updatedAt": updated["updatedAt"],
            }
        )

    @app.route("/api/public/projects/<share_token>", methods=["GET"])
    def handle_public_shared_project(share_token: str):
        ip = get_client_ip()
        if is_rate_limited("public_project", ip, max_requests=180, window_seconds=60):
            return jsonify({"error": "Too many requests. Please wait a moment and try again."}), 429
        meta = db.get_public_shared_project_meta(db_path, share_token)
        if not meta:
            return jsonify({"error": "Shared schematic not found or sharing is disabled."}), 404
        etag = _make_etag(f"pub:{meta['id']}:{meta['updatedAt']}")
        if _etag_matches(etag):
            resp = Response(status=304)
            resp.headers["ETag"] = etag
            resp.headers["Cache-Control"] = "public, max-age=15, stale-while-revalidate=60"
            return resp
        proj = db.get_public_shared_project(db_path, share_token)
        if not proj:
            return jsonify({"error": "Shared schematic not found or sharing is disabled."}), 404
        resp = jsonify(
            {
                "readOnly": True,
                "shareToken": proj["shareToken"],
                "name": proj["name"],
                "sheetCount": proj["sheetCount"],
                "updatedAt": proj["updatedAt"],
                "data": proj["data"],
            }
        )
        resp.headers["ETag"] = etag
        resp.headers["Cache-Control"] = "public, max-age=15, stale-while-revalidate=60"
        return resp

    @app.route("/api/projects/<project_id>/share", methods=["POST"])
    def handle_project_share(project_id: str):
        user = current_user()
        if not user:
            return jsonify({"error": "Authentication required."}), 401
        payload = request.get_json(silent=True) or {}
        if not isinstance(payload, dict):
            return jsonify({"error": "Invalid share payload."}), 400
        enabled = bool(payload.get("enabled"))
        regenerate = bool(payload.get("regenerate"))
        updated = db.set_project_sharing(
            db_path,
            user["id"],
            project_id,
            enabled=enabled,
            regenerate_token=regenerate,
        )
        if updated is None:
            return jsonify({"error": "Project not found."}), 404

        token = updated.get("shareToken")
        is_enabled = bool(updated.get("shareEnabled"))
        base = get_public_base_url()
        activity_log.info(
            '[PROJECT] SHARE_UPDATED | IP: %s | User: %s | id=%s | enabled=%s | regen=%s',
            get_client_ip(),
            user["email"],
            updated["id"],
            is_enabled,
            regenerate,
        )
        return jsonify(
            {
                "ok": True,
                "id": updated["id"],
                "shareEnabled": is_enabled,
                "shareToken": token,
                "viewUrl": f"{base}/view/{token}" if is_enabled and token else None,
                "embedUrl": f"{base}/embed/{token}" if is_enabled and token else None,
            }
        )

    @app.route("/api/project", methods=["GET", "PUT"])
    def handle_project():
        user = current_user()
        if request.method == "GET":
            if not user:
                demo = _build_blank_project("Untitled Wiring Project")
                demo["projectId"] = None
                return jsonify(demo)
            latest_meta = db.get_latest_user_project_meta(db_path, user["id"])
            if latest_meta:
                etag = _make_etag(f"{user['id']}:{latest_meta['id']}:{latest_meta['updatedAt']}")
                if _etag_matches(etag):
                    resp = Response(status=304)
                    resp.headers["ETag"] = etag
                    resp.headers["Cache-Control"] = "private, no-cache"
                    return resp
                latest = db.get_user_project(db_path, user["id"], latest_meta["id"])
            else:
                latest = None
            if not latest:
                blank = _build_blank_project("Untitled Wiring Project")
                latest = db.create_user_project(
                    db_path, user["id"], "Untitled Wiring Project", blank
                )
            data = _normalize_project_settings(dict(latest["data"]), ensure_present=True)
            data["projectId"] = latest["id"]
            data["name"] = latest["name"]
            resp = jsonify(data)
            resp.headers["ETag"] = _make_etag(f"{user['id']}:{latest['id']}:{latest['updatedAt']}")
            resp.headers["Cache-Control"] = "private, no-cache"
            return resp

        if not user:
            return jsonify({"error": "Sign in to save your schematics."}), 401

        if is_rate_limited("save_project", f"{user['id']}:{get_client_ip()}", max_requests=300, window_seconds=600):
            return jsonify({"error": "Too many saves in a short period. Please wait a moment."}), 429

        payload = request.get_json(silent=True)
        err = _validate_project_data(payload)
        if err:
            return jsonify({"error": err}), 400
        payload = _normalize_project_settings(payload, ensure_present=False)

        target_id = payload.get("projectId") if isinstance(payload, dict) else None
        saved = None
        if isinstance(target_id, str) and target_id:
            saved = db.update_user_project(db_path, user["id"], target_id, payload.get("name"), payload)
        if not saved:
            latest_meta = db.get_latest_user_project_meta(db_path, user["id"])
            if latest_meta:
                saved = db.update_user_project(db_path, user["id"], latest_meta["id"], payload.get("name"), payload)
            else:
                saved = db.create_user_project(
                    db_path, user["id"], str(payload.get("name") or "My Wiring Project"), payload
                )

        sheets, boxes, _, wires = _summarize_project_counts(payload)
        activity_log.info(
            '[PROJECT] SAVED | IP: %s | User: %s | id=%s | name="%s" | sheets=%s | boxes=%s | wires=%s',
            get_client_ip(),
            user["email"],
            saved["id"],
            saved["name"],
            sheets,
            boxes,
            wires,
        )
        return jsonify({"ok": True, "projectId": saved["id"], "updatedAt": saved["updatedAt"]})

    @app.route("/<sheet_slug>")
    @app.route("/<sheet_slug>/")
    def sheet_permalink(sheet_slug: str):
        if not _is_valid_sheet_slug_candidate(sheet_slug):
            return Response("Not Found", status=404, mimetype="text/plain; charset=utf-8")
        return _render_editor_page(sheet_slug)

    return app


app = create_app()


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5005))
    app.run(host="0.0.0.0", port=port, debug=os.environ.get("FLASK_DEBUG") == "1")
