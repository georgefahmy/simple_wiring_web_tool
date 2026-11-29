"""SQLite persistence layer for Simple Wiring user accounts and saved projects."""

from __future__ import annotations

import datetime as dt
import json
import sqlite3
import uuid
from typing import Any, Dict, List, Optional


def _utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def _connect(db_path: str) -> sqlite3.Connection:
    conn = sqlite3.connect(db_path, timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    conn.execute("PRAGMA busy_timeout=5000;")
    return conn


def init_db(db_path: str) -> None:
    """Create tables and indexes if they do not exist."""
    with _connect(db_path) as conn:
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
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_projects_user_updated
                ON projects(user_id, updated_at DESC);
            """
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
    out: Dict[str, Any] = {
        "id": row["id"],
        "userId": row["user_id"],
        "name": row["name"],
        "sheetCount": int(row["sheet_count"] or 1),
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


def list_user_projects(db_path: str, user_id: str) -> List[Dict[str, Any]]:
    with _connect(db_path) as conn:
        rows = conn.execute(
            """
            SELECT id, user_id, name, sheet_count, created_at, updated_at
            FROM projects
            WHERE user_id = ?
            ORDER BY updated_at DESC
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


def get_user_project(db_path: str, user_id: str, project_id: str) -> Optional[Dict[str, Any]]:
    with _connect(db_path) as conn:
        row = conn.execute(
            "SELECT * FROM projects WHERE id = ? AND user_id = ?",
            (project_id, user_id),
        ).fetchone()
    return _row_to_project(row, include_data=True)


def get_latest_user_project(db_path: str, user_id: str) -> Optional[Dict[str, Any]]:
    with _connect(db_path) as conn:
        row = conn.execute(
            """
            SELECT * FROM projects
            WHERE user_id = ?
            ORDER BY updated_at DESC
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
    existing = get_user_project(db_path, user_id, project_id)
    if existing is None:
        return None
    now = _utc_now()
    clean_name = (name or data_dict.get("name") or existing["name"] or "Untitled Wiring Project").strip()[:100]
    payload = dict(data_dict)
    payload["name"] = clean_name
    payload["updatedAt"] = now
    sheet_count = max(1, len(payload.get("pages") or []))
    serialized = json.dumps(payload, ensure_ascii=False)
    with _connect(db_path) as conn:
        conn.execute(
            """
            UPDATE projects
            SET name = ?, data_json = ?, sheet_count = ?, updated_at = ?
            WHERE id = ? AND user_id = ?
            """,
            (clean_name, serialized, sheet_count, now, project_id, user_id),
        )
        row = conn.execute(
            "SELECT * FROM projects WHERE id = ? AND user_id = ?",
            (project_id, user_id),
        ).fetchone()
    return _row_to_project(row, include_data=True)


def delete_user_project(db_path: str, user_id: str, project_id: str) -> bool:
    with _connect(db_path) as conn:
        cur = conn.execute(
            "DELETE FROM projects WHERE id = ? AND user_id = ?",
            (project_id, user_id),
        )
    return cur.rowcount > 0
