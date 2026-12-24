"""SQLite persistence layer for Simple Wiring user accounts and saved projects."""

from __future__ import annotations

import contextlib
import datetime as dt
import json
import secrets
import sqlite3
import uuid
from typing import Any, Dict, Iterator, List, Optional


def _utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


@contextlib.contextmanager
def _connect(db_path: str) -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(db_path, timeout=15.0)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA foreign_keys=ON;")
        conn.execute("PRAGMA busy_timeout=10000;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.execute("PRAGMA temp_store=MEMORY;")
        conn.execute("PRAGMA cache_size=-16000;")
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db(db_path: str) -> None:
    """Create tables and indexes if they do not exist."""
    with _connect(db_path) as conn:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                email TEXT UNIQUE NOT NULL,
                display_name TEXT NOT NULL DEFAULT '',
                password_hash TEXT NOT NULL,
                terms_accepted_at TEXT,
                terms_version TEXT,
                created_at TEXT NOT NULL,
                last_login_at TEXT
            );

            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                data_json TEXT NOT NULL,
                sheet_count INTEGER NOT NULL DEFAULT 1,
                share_enabled INTEGER NOT NULL DEFAULT 0,
                share_token TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_projects_user_updated
                ON projects(user_id, updated_at DESC);

            CREATE TABLE IF NOT EXISTS connector_presets (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                short_name TEXT NOT NULL DEFAULT '',
                layout TEXT NOT NULL DEFAULT 'single',
                gender TEXT NOT NULL DEFAULT '',
                pin_count INTEGER NOT NULL DEFAULT 1,
                description TEXT NOT NULL DEFAULT '',
                pins_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_connector_presets_user_updated
                ON connector_presets(user_id, updated_at DESC);

            CREATE TABLE IF NOT EXISTS feedback (
                id TEXT PRIMARY KEY,
                user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
                email TEXT NOT NULL DEFAULT '',
                category TEXT NOT NULL DEFAULT 'general',
                message TEXT NOT NULL,
                app_version TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_feedback_created
                ON feedback(created_at DESC);
            """
        )
        cols = {r["name"] for r in conn.execute("PRAGMA table_info(connector_presets)").fetchall()}
        if "gender" not in cols:
            conn.execute("ALTER TABLE connector_presets ADD COLUMN gender TEXT NOT NULL DEFAULT ''")
        proj_cols = {r["name"] for r in conn.execute("PRAGMA table_info(projects)").fetchall()}
        if "share_enabled" not in proj_cols:
            conn.execute("ALTER TABLE projects ADD COLUMN share_enabled INTEGER NOT NULL DEFAULT 0")
        if "share_token" not in proj_cols:
            conn.execute("ALTER TABLE projects ADD COLUMN share_token TEXT")
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_share_token ON projects(share_token) WHERE share_token IS NOT NULL"
        )


def _row_to_user(row: sqlite3.Row | None) -> Optional[Dict[str, Any]]:
    if row is None:
        return None
    return {
        "id": row["id"],
        "email": row["email"],
        "displayName": row["display_name"] or "",
        "passwordHash": row["password_hash"],
        "termsAcceptedAt": row["terms_accepted_at"],
        "termsVersion": row["terms_version"],
        "createdAt": row["created_at"],
        "lastLoginAt": row["last_login_at"],
    }


def _row_to_project(row: sqlite3.Row | None, include_data: bool = True) -> Optional[Dict[str, Any]]:
    if row is None:
        return None
    keys = set(row.keys())
    out: Dict[str, Any] = {
        "id": row["id"],
        "userId": row["user_id"],
        "name": row["name"],
        "sheetCount": int(row["sheet_count"] or 1),
        "shareEnabled": bool(row["share_enabled"]) if "share_enabled" in keys else False,
        "shareToken": (row["share_token"] or None) if "share_token" in keys else None,
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }
    if include_data:
        try:
            out["data"] = json.loads(row["data_json"])
        except Exception:
            out["data"] = {"version": 1, "name": row["name"], "pages": []}
    return out


def create_user(
    db_path: str,
    email: str,
    password_hash: str,
    display_name: str = "",
    terms_version: str = "",
) -> Dict[str, Any]:
    """Insert a new user record and return its dictionary representation."""
    now = _utc_now()
    user_id = str(uuid.uuid4())
    clean_email = email.strip().lower()
    clean_name = display_name.strip()[:80]
    with _connect(db_path) as conn:
        conn.execute(
            """
            INSERT INTO users (
                id, email, display_name, password_hash,
                terms_accepted_at, terms_version, created_at, last_login_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (user_id, clean_email, clean_name, password_hash, now, terms_version, now, now),
        )
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    return _row_to_user(row) or {}


def get_user_by_email(db_path: str, email: str) -> Optional[Dict[str, Any]]:
    clean_email = (email or "").strip().lower()
    if not clean_email:
        return None
    with _connect(db_path) as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (clean_email,)).fetchone()
    return _row_to_user(row)


def get_user_by_id(db_path: str, user_id: str) -> Optional[Dict[str, Any]]:
    if not user_id:
        return None
    with _connect(db_path) as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    return _row_to_user(row)


def touch_user_login(db_path: str, user_id: str) -> None:
    now = _utc_now()
    with _connect(db_path) as conn:
        conn.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (now, user_id))


def update_user_display_name(
    db_path: str, user_id: str, display_name: str
) -> Optional[Dict[str, Any]]:
    clean_name = (display_name or "").strip()[:80]
    with _connect(db_path) as conn:
        cur = conn.execute(
            "UPDATE users SET display_name = ? WHERE id = ?", (clean_name, user_id)
        )
        if cur.rowcount == 0:
            return None
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    return _row_to_user(row)


def update_user_password(db_path: str, user_id: str, password_hash: str) -> bool:
    with _connect(db_path) as conn:
        cur = conn.execute(
            "UPDATE users SET password_hash = ? WHERE id = ?", (password_hash, user_id)
        )
    return cur.rowcount > 0


def delete_user_account(db_path: str, user_id: str) -> bool:
    with _connect(db_path) as conn:
        cur = conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
    return cur.rowcount > 0


def list_user_projects(db_path: str, user_id: str) -> List[Dict[str, Any]]:
    with _connect(db_path) as conn:
        rows = conn.execute(
            """
            SELECT id, user_id, name, sheet_count, share_enabled, share_token, created_at, updated_at
            FROM projects
            WHERE user_id = ?
            ORDER BY updated_at DESC, rowid DESC
            """,
            (user_id,),
        ).fetchall()
    return [p for r in rows if (p := _row_to_project(r, include_data=False)) is not None]


def count_user_projects(db_path: str, user_id: str) -> int:
    with _connect(db_path) as conn:
        row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM projects WHERE user_id = ?", (user_id,)
        ).fetchone()
    return int(row["cnt"]) if row else 0


def get_user_project_meta(db_path: str, user_id: str, project_id: str) -> Optional[Dict[str, Any]]:
    with _connect(db_path) as conn:
        row = conn.execute(
            """
            SELECT id, user_id, name, sheet_count, share_enabled, share_token, created_at, updated_at
            FROM projects
            WHERE id = ? AND user_id = ?
            """,
            (project_id, user_id),
        ).fetchone()
    return _row_to_project(row, include_data=False)


def get_user_project(db_path: str, user_id: str, project_id: str) -> Optional[Dict[str, Any]]:
    with _connect(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM projects WHERE id = ? AND user_id = ?",
            (project_id, user_id),
        ).fetchone()
    return _row_to_project(row, include_data=True)


def get_latest_user_project_meta(db_path: str, user_id: str) -> Optional[Dict[str, Any]]:
    with _connect(db_path) as conn:
        row = conn.execute(
            """
            SELECT id, user_id, name, sheet_count, share_enabled, share_token, created_at, updated_at
            FROM projects
            WHERE user_id = ?
            ORDER BY updated_at DESC, rowid DESC
            LIMIT 1
            """,
            (user_id,),
        ).fetchone()
    return _row_to_project(row, include_data=False)


def get_latest_user_project(db_path: str, user_id: str) -> Optional[Dict[str, Any]]:
    with _connect(db_path) as conn:
        row = conn.execute(
            """
            SELECT * FROM projects
            WHERE user_id = ?
            ORDER BY updated_at DESC, rowid DESC
            LIMIT 1
            """,
            (user_id,),
        ).fetchone()
    return _row_to_project(row, include_data=True)


def create_user_project(
    db_path: str, user_id: str, name: str, data_dict: Dict[str, Any]
) -> Dict[str, Any]:
    now = _utc_now()
    project_id = f"proj-{uuid.uuid4().hex[:12]}"
    clean_name = (name or data_dict.get("name") or "Untitled Wiring Project").strip()[:100]
    payload = dict(data_dict)
    payload["name"] = clean_name
    payload["updatedAt"] = now
    sheet_count = max(1, len(payload.get("pages") or []))
    serialized = json.dumps(payload, ensure_ascii=False)
    with _connect(db_path) as conn:
        conn.execute(
            """
            INSERT INTO projects (id, user_id, name, data_json, sheet_count, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (project_id, user_id, clean_name, serialized, sheet_count, now, now),
        )
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    return _row_to_project(row, include_data=True) or {}


def update_user_project(
    db_path: str, user_id: str, project_id: str, name: Optional[str], data_dict: Dict[str, Any]
) -> Optional[Dict[str, Any]]:
    now = _utc_now()
    with _connect(db_path) as conn:
        existing = conn.execute(
            """
            SELECT id, user_id, name, share_enabled, share_token, created_at
            FROM projects
            WHERE id = ? AND user_id = ?
            """,
            (project_id, user_id),
        ).fetchone()
        if existing is None:
            return None
        clean_name = (name or data_dict.get("name") or existing["name"] or "Untitled Wiring Project").strip()[:100]
        payload = dict(data_dict)
        payload["name"] = clean_name
        payload["updatedAt"] = now
        sheet_count = max(1, len(payload.get("pages") or []))
        serialized = json.dumps(payload, ensure_ascii=False)
        conn.execute(
            """
            UPDATE projects
            SET name = ?, data_json = ?, sheet_count = ?, updated_at = ?
            WHERE id = ? AND user_id = ?
            """,
            (clean_name, serialized, sheet_count, now, project_id, user_id),
        )
    return {
        "id": existing["id"],
        "userId": existing["user_id"],
        "name": clean_name,
        "sheetCount": sheet_count,
        "shareEnabled": bool(existing["share_enabled"]),
        "shareToken": existing["share_token"] or None,
        "createdAt": existing["created_at"],
        "updatedAt": now,
        "data": payload,
    }


def delete_user_project(db_path: str, user_id: str, project_id: str) -> bool:
    with _connect(db_path) as conn:
        cur = conn.execute(
            "DELETE FROM projects WHERE id = ? AND user_id = ?",
            (project_id, user_id),
        )
    return cur.rowcount > 0


def set_project_sharing(
    db_path: str,
    user_id: str,
    project_id: str,
    enabled: bool,
    regenerate_token: bool = False,
) -> Optional[Dict[str, Any]]:
    with _connect(db_path) as conn:
        row = conn.execute(
            "SELECT id, user_id, name, sheet_count, share_enabled, share_token, created_at, updated_at FROM projects WHERE id = ? AND user_id = ?",
            (project_id, user_id),
        ).fetchone()
        if row is None:
            return None
        existing_token = row["share_token"]
        if enabled:
            token = secrets.token_urlsafe(16) if (regenerate_token or not existing_token) else existing_token
        else:
            token = None if regenerate_token else existing_token
        conn.execute(
            "UPDATE projects SET share_enabled = ?, share_token = ? WHERE id = ? AND user_id = ?",
            (1 if enabled else 0, token, project_id, user_id),
        )
        updated = conn.execute(
            "SELECT id, user_id, name, sheet_count, share_enabled, share_token, created_at, updated_at FROM projects WHERE id = ? AND user_id = ?",
            (project_id, user_id),
        ).fetchone()
    return _row_to_project(updated, include_data=False)


def get_public_shared_project_meta(db_path: str, share_token: str) -> Optional[Dict[str, Any]]:
    clean_token = (share_token or "").strip()
    if not clean_token or len(clean_token) > 128:
        return None
    with _connect(db_path) as conn:
        row = conn.execute(
            """
            SELECT id, name, sheet_count, created_at, updated_at, share_token
            FROM projects
            WHERE share_token = ? AND share_enabled = 1
            """,
            (clean_token,),
        ).fetchone()
    if row is None:
        return None
    return {
        "id": row["id"],
        "name": row["name"],
        "sheetCount": int(row["sheet_count"] or 1),
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "shareToken": row["share_token"],
    }


def get_public_shared_project(db_path: str, share_token: str) -> Optional[Dict[str, Any]]:
    clean_token = (share_token or "").strip()
    if not clean_token or len(clean_token) > 128:
        return None
    with _connect(db_path) as conn:
        row = conn.execute(
            """
            SELECT id, name, data_json, sheet_count, created_at, updated_at, share_token
            FROM projects
            WHERE share_token = ? AND share_enabled = 1
            """,
            (clean_token,),
        ).fetchone()
    if row is None:
        return None
    try:
        parsed_data = json.loads(row["data_json"])
        if not isinstance(parsed_data, dict):
            parsed_data = {"version": 1, "name": row["name"], "pages": []}
    except Exception:
        parsed_data = {"version": 1, "name": row["name"], "pages": []}
    if not parsed_data.get("name"):
        parsed_data["name"] = row["name"]
    return {
        "id": row["id"],
        "name": row["name"],
        "sheetCount": int(row["sheet_count"] or 1),
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "shareToken": row["share_token"],
        "data": parsed_data,
    }


def _row_to_connector_preset(row: sqlite3.Row | None) -> Optional[Dict[str, Any]]:
    if row is None:
        return None
    try:
        pins = json.loads(row["pins_json"])
        if not isinstance(pins, list):
            pins = []
    except Exception:
        pins = []
    return {
        "id": row["id"],
        "userId": row["user_id"],
        "name": row["name"],
        "shortName": row["short_name"] or row["name"],
        "layout": row["layout"] or "single",
        "gender": row["gender"] or "",
        "pinCount": int(row["pin_count"] or len(pins) or 1),
        "description": row["description"] or "",
        "pins": pins,
        "isCustom": True,
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def list_user_connector_presets(db_path: str, user_id: str) -> List[Dict[str, Any]]:
    with _connect(db_path) as conn:
        rows = conn.execute(
            """
            SELECT * FROM connector_presets
            WHERE user_id = ?
            ORDER BY updated_at DESC, rowid DESC
            """,
            (user_id,),
        ).fetchall()
    return [p for r in rows if (p := _row_to_connector_preset(r)) is not None]


def count_user_connector_presets(db_path: str, user_id: str) -> int:
    with _connect(db_path) as conn:
        row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM connector_presets WHERE user_id = ?",
            (user_id,),
        ).fetchone()
    return int(row["cnt"]) if row else 0


def get_user_connector_preset(db_path: str, user_id: str, preset_id: str) -> Optional[Dict[str, Any]]:
    with _connect(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM connector_presets WHERE id = ? AND user_id = ?",
            (preset_id, user_id),
        ).fetchone()
    return _row_to_connector_preset(row)


def create_user_connector_preset(
    db_path: str,
    user_id: str,
    name: str,
    short_name: str,
    layout: str,
    pins: List[Dict[str, Any]],
    description: str = "",
    gender: str = "",
) -> Dict[str, Any]:
    now = _utc_now()
    preset_id = f"uconn-{uuid.uuid4().hex[:12]}"
    clean_name = name.strip()[:80]
    clean_short = (short_name or clean_name).strip()[:32]
    clean_desc = (description or "").strip()[:200]
    clean_gender = gender if gender in ("male", "female") else ""
    pin_count = len(pins)
    serialized = json.dumps(pins, ensure_ascii=False)
    with _connect(db_path) as conn:
        conn.execute(
            """
            INSERT INTO connector_presets (
                id, user_id, name, short_name, layout, gender, pin_count,
                description, pins_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (preset_id, user_id, clean_name, clean_short, layout, clean_gender, pin_count, clean_desc, serialized, now, now),
        )
        row = conn.execute("SELECT * FROM connector_presets WHERE id = ?", (preset_id,)).fetchone()
    return _row_to_connector_preset(row) or {}


def update_user_connector_preset(
    db_path: str,
    user_id: str,
    preset_id: str,
    name: str,
    short_name: str,
    layout: str,
    pins: List[Dict[str, Any]],
    description: str = "",
    gender: str = "",
) -> Optional[Dict[str, Any]]:
    existing = get_user_connector_preset(db_path, user_id, preset_id)
    if existing is None:
        return None
    now = _utc_now()
    clean_name = name.strip()[:80]
    clean_short = (short_name or clean_name).strip()[:32]
    clean_desc = (description or "").strip()[:200]
    clean_gender = gender if gender in ("male", "female") else ""
    pin_count = len(pins)
    serialized = json.dumps(pins, ensure_ascii=False)
    with _connect(db_path) as conn:
        conn.execute(
            """
            UPDATE connector_presets
            SET name = ?, short_name = ?, layout = ?, gender = ?, pin_count = ?,
                description = ?, pins_json = ?, updated_at = ?
            WHERE id = ? AND user_id = ?
            """,
            (clean_name, clean_short, layout, clean_gender, pin_count, clean_desc, serialized, now, preset_id, user_id),
        )
        row = conn.execute(
            "SELECT * FROM connector_presets WHERE id = ? AND user_id = ?",
            (preset_id, user_id),
        ).fetchone()
    return _row_to_connector_preset(row)


def delete_user_connector_preset(db_path: str, user_id: str, preset_id: str) -> bool:
    with _connect(db_path) as conn:
        cur = conn.execute(
            "DELETE FROM connector_presets WHERE id = ? AND user_id = ?",
            (preset_id, user_id),
        )
    return cur.rowcount > 0


def create_feedback(
    db_path: str,
    user_id: Optional[str],
    email: str,
    category: str,
    message: str,
    app_version: str = "",
) -> Dict[str, Any]:
    now = _utc_now()
    fb_id = f"fb-{uuid.uuid4().hex[:12]}"
    clean_email = (email or "").strip().lower()[:160]
    clean_cat = (category or "general").strip()[:32]
    clean_msg = (message or "").strip()[:2000]
    clean_ver = (app_version or "").strip()[:32]
    with _connect(db_path) as conn:
        conn.execute(
            """
            INSERT INTO feedback (id, user_id, email, category, message, app_version, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (fb_id, user_id, clean_email, clean_cat, clean_msg, clean_ver, now),
        )
        row = conn.execute("SELECT * FROM feedback WHERE id = ?", (fb_id,)).fetchone()
    if row is None:
        return {}
    return {
        "id": row["id"],
        "userId": row["user_id"],
        "email": row["email"],
        "category": row["category"],
        "message": row["message"],
        "appVersion": row["app_version"],
        "createdAt": row["created_at"],
    }


def list_feedback(db_path: str, limit: int = 50) -> List[Dict[str, Any]]:
    capped = max(1, min(200, int(limit or 50)))
    with _connect(db_path) as conn:
        rows = conn.execute(
            """
            SELECT * FROM feedback
            ORDER BY created_at DESC, rowid DESC
            LIMIT ?
            """,
            (capped,),
        ).fetchall()
    return [
        {
            "id": r["id"],
            "userId": r["user_id"],
            "email": r["email"],
            "category": r["category"],
            "message": r["message"],
            "appVersion": r["app_version"],
            "createdAt": r["created_at"],
        }
        for r in rows
    ]
