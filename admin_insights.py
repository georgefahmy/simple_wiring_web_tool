"""Admin Insights v1 Blueprint for Simple Wiring."""

from __future__ import annotations

from collections import defaultdict
import datetime as dt
import glob
import hmac
import json
import os
from pathlib import Path
import re
import sqlite3
from typing import Optional

from flask import Blueprint, abort, jsonify, request

_ACCESS_RE = re.compile(
    r"^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}).*?\[ACCESS\] IP: (\S+) \| User: (.*?) \|"
)

_LOG_FILTERS = {
    "access": re.compile(r"\[ACCESS\]"),
    "auth": re.compile(r"\[AUTH\]"),
    "activity": re.compile(r"\[PROJECT\]|\[CONNECTOR\]"),
    "all": None,
}

VIEWS = [
    {
        "id": "access",
        "label": "Access Logs",
        "type": "logs",
        "default_lines": 100,
        "supports_follow": False,
        "supports_search": True,
    },
    {
        "id": "auth",
        "label": "Auth Logs",
        "type": "logs",
        "default_lines": 100,
        "supports_follow": False,
        "supports_search": True,
    },
    {
        "id": "activity",
        "label": "Activity",
        "type": "logs",
        "default_lines": 100,
        "supports_follow": False,
        "supports_search": True,
    },
    {
        "id": "all",
        "label": "All Logs",
        "type": "logs",
        "default_lines": 100,
        "supports_follow": False,
        "supports_search": True,
    },
    {
        "id": "users",
        "label": "Users",
        "type": "table",
        "detail_view": "user-detail",
        "detail_key": "email",
    },
    {
        "id": "feedback",
        "label": "Feedback",
        "type": "table",
    },
    {
        "id": "user-stats",
        "label": "User Stats",
        "type": "table",
    },
    {
        "id": "ips",
        "label": "IP Stats",
        "type": "table",
    },
]


def _get_proxy_secret() -> str:
    env_val = os.environ.get("PORTAL_PROXY_SECRET", "").strip()
    if env_val:
        return env_val
    for raw_path in (
        os.environ.get("PORTAL_PROXY_SECRET_FILE", "").strip(),
        "/app/.proxy_secret",
        "/app/hub/.proxy_secret",
    ):
        if raw_path and os.path.isfile(raw_path):
            try:
                val = Path(raw_path).read_text(encoding="utf-8").strip()
                if val:
                    return val
            except OSError:
                continue
    return ""


def _fmt_ts(val: object) -> str:
    if not val:
        return "-"
    s = str(val).strip()
    try:
        parsed = dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
        if parsed.tzinfo is not None:
            parsed = parsed.astimezone()
        return parsed.strftime("%Y-%m-%d %H:%M:%S")
    except Exception:
        return s[:19].replace("T", " ")


def _connect_ro(db_path: str) -> Optional[sqlite3.Connection]:
    if not db_path or not os.path.exists(db_path):
        return None
    abs_path = os.path.abspath(db_path)
    try:
        return sqlite3.connect(f"file:{abs_path}?mode=ro", uri=True, timeout=5.0)
    except sqlite3.OperationalError:
        return sqlite3.connect(db_path, timeout=5.0)


def _read_log_lines(
    log_file: str, pattern: Optional[re.Pattern], q: str, limit: int
) -> tuple[list[str], int]:
    if not log_file or not os.path.exists(log_file):
        return [], 0
    needle = q.strip().lower()
    matched: list[str] = []
    with open(log_file, "r", encoding="utf-8", errors="ignore") as fh:
        for raw in fh:
            line = raw.rstrip("\r\n")
            if pattern and not pattern.search(line):
                continue
            if needle and needle not in line.lower():
                continue
            matched.append(line)
    return matched[-limit:], len(matched)


def _all_log_files(log_file: str) -> list[str]:
    if not log_file:
        return []
    return sorted(p for p in glob.glob(log_file + "*") if os.path.isfile(p))


def create_admin_insights_blueprint(db_path: str, log_file: str) -> Blueprint:
    bp = Blueprint("admin_insights", __name__, url_prefix="/api/admin")

    @bp.before_request
    def _require_portal_admin():
        expected = _get_proxy_secret()
        provided = request.headers.get("X-Auth-Proxy-Secret", "")
        role = request.headers.get("X-Auth-User-Role", "")
        if not expected or not hmac.compare_digest(provided, expected) or role != "admin":
            abort(403)

    @bp.get("/views")
    def list_views():
        return jsonify({"views": VIEWS})

    @bp.get("/views/<view_id>")
    def get_view(view_id: str):
        lines = max(1, min(5000, request.args.get("lines", 100, type=int) or 100))
        q = (request.args.get("q") or "").strip()
        target = (request.args.get("target") or "").strip()

        if view_id in _LOG_FILTERS:
            tail, total = _read_log_lines(log_file, _LOG_FILTERS[view_id], q, lines)
            return jsonify({"type": "logs", "lines": tail, "total": total})

        if view_id == "users":
            conn = _connect_ro(db_path)
            if conn is None:
                return jsonify({"type": "table", "columns": [], "rows": [], "summary": "Database not found"})
            try:
                cur = conn.cursor()
                cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='users'")
                if not cur.fetchone():
                    return jsonify({"type": "table", "columns": [], "rows": [], "summary": "0 users"})
                cur.execute(
                    "SELECT id, email, COALESCE(display_name, ''), created_at, COALESCE(last_login_at, '') FROM users"
                )
                user_rows = cur.fetchall()

                projects_by_user: dict[str, dict] = {}
                total_projects = 0
                total_sheets = 0
                total_wires = 0
                cur.execute("SELECT user_id, sheet_count, data_json, updated_at FROM projects")
                for uid, sc, data_json, updated_at in cur.fetchall():
                    total_projects += 1
                    sheets = int(sc or 1)
                    wires = 0
                    try:
                        payload = json.loads(data_json or "{}")
                        pages = payload.get("pages") or []
                        if isinstance(pages, list) and pages:
                            sheets = max(sheets, len(pages))
                            for pg in pages:
                                if isinstance(pg, dict) and isinstance(pg.get("wires"), list):
                                    wires += len(pg["wires"])
                    except Exception:
                        pass
                    total_sheets += sheets
                    total_wires += wires
                    info = projects_by_user.setdefault(
                        uid, {"projs": 0, "sheets": 0, "wires": 0, "latest": ""}
                    )
                    info["projs"] += 1
                    info["sheets"] += sheets
                    info["wires"] += wires
                    if updated_at and updated_at > info["latest"]:
                        info["latest"] = updated_at

                conns_by_user: dict[str, dict] = {}
                total_saved_conns = 0
                cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='connector_presets'")
                if cur.fetchone():
                    cur.execute("SELECT user_id, updated_at FROM connector_presets")
                    for uid, updated_at in cur.fetchall():
                        total_saved_conns += 1
                        info = conns_by_user.setdefault(uid, {"cnt": 0, "latest": ""})
                        info["cnt"] += 1
                        if updated_at and updated_at > info["latest"]:
                            info["latest"] = updated_at

                rows = []
                for uid, email, display_name, created_at, last_login_at in user_rows:
                    p = projects_by_user.get(uid, {"projs": 0, "sheets": 0, "wires": 0, "latest": ""})
                    c = conns_by_user.get(uid, {"cnt": 0, "latest": ""})
                    last_raw = max(
                        [ts for ts in (created_at, last_login_at, p["latest"], c["latest"]) if ts],
                        default="",
                    )
                    rows.append(
                        {
                            "email": email,
                            "name": display_name or "-",
                            "projects": p["projs"],
                            "sheets": p["sheets"],
                            "connectors": c["cnt"],
                            "wires": p["wires"],
                            "signed_up": _fmt_ts(created_at),
                            "last_active": _fmt_ts(last_raw),
                            "_sort": last_raw,
                        }
                    )
                rows.sort(key=lambda r: (r["_sort"], r["email"]), reverse=True)
                for r in rows:
                    r.pop("_sort", None)
            finally:
                conn.close()
            return jsonify(
                {
                    "type": "table",
                    "columns": [
                        {"key": "email", "label": "Email"},
                        {"key": "name", "label": "Name"},
                        {"key": "projects", "label": "Projects"},
                        {"key": "sheets", "label": "Sheets"},
                        {"key": "connectors", "label": "Connectors"},
                        {"key": "wires", "label": "Wires"},
                        {"key": "signed_up", "label": "Signed Up"},
                        {"key": "last_active", "label": "Last Active"},
                    ],
                    "rows": rows,
                    "summary": (
                        f"{len(rows)} user(s) · {total_projects} projects · {total_sheets} sheets · "
                        f"{total_saved_conns} connectors · {total_wires} wires"
                    ),
                    "detail_view": "user-detail",
                    "detail_key": "email",
                }
            )

        if view_id == "user-detail":
            if not target:
                abort(400)
            conn = _connect_ro(db_path)
            if conn is None:
                return jsonify({"type": "report", "title": target, "sections": []})
            try:
                cur = conn.cursor()
                cur.execute(
                    """
                    SELECT id, email, COALESCE(display_name, ''), COALESCE(terms_version, '-'), created_at, COALESCE(last_login_at, '')
                    FROM users
                    WHERE id = ? OR LOWER(email) LIKE LOWER(?) OR LOWER(display_name) LIKE LOWER(?)
                    ORDER BY last_login_at DESC, created_at DESC
                    LIMIT 1
                    """,
                    (target, f"%{target}%", f"%{target}%"),
                )
                row = cur.fetchone()
                if not row:
                    return jsonify(
                        {
                            "type": "report",
                            "title": f"User not found: {target}",
                            "sections": [{"title": "Status", "type": "text", "text": f"No user matching '{target}'."}],
                        }
                    )
                uid, email, display_name, terms_ver, created_at, last_login_at = row
                cur.execute(
                    """
                    SELECT name, sheet_count, data_json, created_at, updated_at
                    FROM projects
                    WHERE user_id = ?
                    ORDER BY updated_at DESC, rowid DESC
                    """,
                    (uid,),
                )
                proj_rows = []
                for pname, sc, data_json, pcr, pupd in cur.fetchall():
                    sheets = int(sc or 1)
                    boxes = 0
                    conns = 0
                    wires = 0
                    try:
                        payload = json.loads(data_json or "{}")
                        pages = payload.get("pages") or []
                        if isinstance(pages, list) and pages:
                            sheets = max(sheets, len(pages))
                            for pg in pages:
                                if not isinstance(pg, dict):
                                    continue
                                b_list = pg.get("boxes") or []
                                if isinstance(b_list, list):
                                    boxes += len(b_list)
                                    for b in b_list:
                                        if isinstance(b, dict) and isinstance(b.get("connectors"), list):
                                            conns += len(b["connectors"])
                                w_list = pg.get("wires") or []
                                if isinstance(w_list, list):
                                    wires += len(w_list)
                    except Exception:
                        pass
                    proj_rows.append(
                        {
                            "name": pname or "Untitled",
                            "sheets": sheets,
                            "boxes": boxes,
                            "conns": conns,
                            "wires": wires,
                            "updated": _fmt_ts(pupd or pcr),
                        }
                    )

                conn_rows = []
                cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='connector_presets'")
                if cur.fetchone():
                    cur.execute(
                        """
                        SELECT name, layout, COALESCE(gender, ''), pin_count, updated_at
                        FROM connector_presets
                        WHERE user_id = ?
                        ORDER BY updated_at DESC, rowid DESC
                        """,
                        (uid,),
                    )
                    for cname, clayout, cgender, cpincnt, cupd in cur.fetchall():
                        conn_rows.append(
                            {
                                "name": cname or "-",
                                "layout": clayout or "single",
                                "gender": cgender or "-",
                                "pins": int(cpincnt or 0),
                                "updated": _fmt_ts(cupd),
                            }
                        )
            finally:
                conn.close()

            log_matches: list[str] = []
            pat = re.compile("|".join(re.escape(t) for t in (uid, email) if t), re.IGNORECASE)
            for lf in reversed(_all_log_files(log_file)):
                with open(lf, "r", encoding="utf-8", errors="ignore") as fh:
                    for ln in fh:
                        if pat.search(ln):
                            log_matches.append(ln.rstrip("\r\n"))

            return jsonify(
                {
                    "type": "report",
                    "title": f"User: {display_name or email}",
                    "sections": [
                        {
                            "title": "Profile",
                            "type": "kv",
                            "items": [
                                {"label": "User ID", "value": uid},
                                {"label": "Email", "value": email},
                                {"label": "Display Name", "value": display_name or "(not set)"},
                                {"label": "Terms Version", "value": terms_ver or "-"},
                                {"label": "Created", "value": _fmt_ts(created_at)},
                                {"label": "Last Login", "value": _fmt_ts(last_login_at)},
                            ],
                        },
                        {
                            "title": f"Saved Projects ({len(proj_rows)})",
                            "type": "table",
                            "columns": [
                                {"key": "name", "label": "Project"},
                                {"key": "sheets", "label": "Sheets"},
                                {"key": "boxes", "label": "Boxes"},
                                {"key": "conns", "label": "Conns"},
                                {"key": "wires", "label": "Wires"},
                                {"key": "updated", "label": "Updated"},
                            ],
                            "rows": proj_rows,
                        },
                        {
                            "title": f"Saved Custom Connectors ({len(conn_rows)})",
                            "type": "table",
                            "columns": [
                                {"key": "name", "label": "Connector"},
                                {"key": "layout", "label": "Layout"},
                                {"key": "gender", "label": "Gender"},
                                {"key": "pins", "label": "Pins"},
                                {"key": "updated", "label": "Updated"},
                            ],
                            "rows": conn_rows,
                        },
                        {
                            "title": "Recent Activity",
                            "type": "logs",
                            "lines": log_matches[-25:],
                        },
                    ],
                }
            )

        if view_id == "feedback":
            limit = max(1, min(500, request.args.get("limit", 100, type=int) or 100))
            conn = _connect_ro(db_path)
            if conn is None:
                return jsonify({"type": "table", "columns": [], "rows": [], "summary": "Database not found"})
            try:
                cur = conn.cursor()
                cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='feedback'")
                if not cur.fetchone():
                    return jsonify(
                        {
                            "type": "table",
                            "columns": [
                                {"key": "created_at", "label": "Timestamp"},
                                {"key": "category", "label": "Category"},
                                {"key": "email", "label": "Email"},
                                {"key": "app_version", "label": "Version"},
                                {"key": "message", "label": "Message"},
                            ],
                            "rows": [],
                            "summary": "0 feedback entries",
                        }
                    )
                cur.execute(
                    """
                    SELECT COALESCE(email, ''), COALESCE(category, 'general'), COALESCE(message, ''),
                           COALESCE(app_version, ''), created_at
                    FROM feedback
                    ORDER BY created_at DESC, rowid DESC
                    LIMIT ?
                    """,
                    (limit,),
                )
                rows = [
                    {
                        "created_at": _fmt_ts(created_at),
                        "category": category,
                        "email": email or "unknown",
                        "app_version": f"v{app_ver}" if app_ver else "-",
                        "message": message,
                    }
                    for email, category, message, app_ver, created_at in cur.fetchall()
                ]
            finally:
                conn.close()
            return jsonify(
                {
                    "type": "table",
                    "columns": [
                        {"key": "created_at", "label": "Timestamp"},
                        {"key": "category", "label": "Category"},
                        {"key": "email", "label": "Email"},
                        {"key": "app_version", "label": "Version"},
                        {"key": "message", "label": "Message"},
                    ],
                    "rows": rows,
                    "summary": f"{len(rows)} feedback entry(ies)",
                }
            )

        if view_id == "user-stats":
            user_requests: dict[str, int] = defaultdict(int)
            user_ips: dict[str, set[str]] = defaultdict(set)
            user_last_seen: dict[str, str] = {}
            for lf in _all_log_files(log_file):
                with open(lf, "r", encoding="utf-8", errors="ignore") as fh:
                    for ln in fh:
                        m = _ACCESS_RE.search(ln)
                        if not m:
                            continue
                        ts, ip_addr, user_lbl = m.groups()
                        user_requests[user_lbl] += 1
                        user_ips[user_lbl].add(ip_addr)
                        if user_lbl not in user_last_seen or ts > user_last_seen[user_lbl]:
                            user_last_seen[user_lbl] = ts
            rows = [
                {
                    "user": u,
                    "requests": cnt,
                    "unique_ips": len(user_ips[u]),
                    "last_seen": user_last_seen.get(u, "-"),
                }
                for u, cnt in sorted(user_requests.items(), key=lambda item: item[1], reverse=True)
            ]
            return jsonify(
                {
                    "type": "table",
                    "columns": [
                        {"key": "user", "label": "User / Session"},
                        {"key": "requests", "label": "Requests"},
                        {"key": "unique_ips", "label": "Unique IPs"},
                        {"key": "last_seen", "label": "Last Seen"},
                    ],
                    "rows": rows,
                    "summary": f"{len(rows)} actor(s) · {sum(user_requests.values())} requests",
                }
            )

        if view_id == "ips":
            ip_counts: dict[str, int] = defaultdict(int)
            for lf in _all_log_files(log_file):
                with open(lf, "r", encoding="utf-8", errors="ignore") as fh:
                    for ln in fh:
                        m = _ACCESS_RE.search(ln)
                        if not m:
                            continue
                        ip_counts[m.group(2)] += 1
            total = sum(ip_counts.values())
            rows = [
                {
                    "ip": ip_addr,
                    "requests": cnt,
                    "share": f"{(cnt * 100.0 / total):.1f}%" if total else "0.0%",
                }
                for ip_addr, cnt in sorted(ip_counts.items(), key=lambda item: item[1], reverse=True)
            ]
            return jsonify(
                {
                    "type": "table",
                    "columns": [
                        {"key": "ip", "label": "IP Address"},
                        {"key": "requests", "label": "Requests"},
                        {"key": "share", "label": "Share"},
                    ],
                    "rows": rows,
                    "summary": f"{len(rows)} unique IP(s) · {total} total requests",
                }
            )

        abort(404)

    return bp
