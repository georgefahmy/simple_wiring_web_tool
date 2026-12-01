#!/usr/bin/env bash
# ==============================================================================
# view_server_logs.sh - View Simple Wiring registered users, activity & logs
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_ENV_FILE="${DEPLOY_ENV_FILE:-$HOME/.config/simple-wiring/deploy.env}"

if [[ -f "$DEPLOY_ENV_FILE" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "$DEPLOY_ENV_FILE"
  set +a
fi

DEFAULT_LAN_SERVER="${DEPLOY_SSH_TARGET:-}"
DEFAULT_TUNNEL_SERVER="${DEPLOY_TUNNEL_TARGET:-}"
SERVER="${SERVER:-}"
SERVER_OVERRIDE=""
FORCE_REMOTE=false
FORCE_LAN=false

REMOTE_DIR="${DEPLOY_REMOTE_DIR:-.}"
REMOTE_DATA_DIR="${DEPLOY_DATA_DIR:-${REMOTE_DIR}/data}"
REMOTE_LOG="${REMOTE_LOG:-${REMOTE_DATA_DIR}/simple_wiring.log}"
REMOTE_DB="${REMOTE_DB:-${REMOTE_DATA_DIR}/simple_wiring.db}"
LOCAL_LOG="${LOCAL_LOG:-${SCRIPT_DIR}/data/simple_wiring.log}"
LOCAL_DB="${LOCAL_DB:-${SCRIPT_DIR}/data/simple_wiring.db}"
REMOTE_CONTAINER="${DEPLOY_CONTAINER:-simple-wiring-web-tool}"

USAGE="Usage: $(basename "$0") [options]

User & Account Monitoring Views:
  -U, --users, --accounts   List all registered users, saved projects, connectors & activity
  --user <EMAIL|NAME|ID>    Detailed report, projects, saved connectors & log history for a user
  --user-stats              Top active users/sessions ranked by requests, unique IPs & last seen
  -F, --feedback            Read submitted user feedback entries (newest first; use -n N for limit)

Application Log Options:
  -u, --ips, --stats        List unique IP addresses and request counts
  --auth, --logins          Filter logs for authentication events (register, login, logout)
  --activity                Filter logs for schematic & connector save/create/delete events
  --access                  Filter logs for web access/IP logs
  -f, --follow              Follow/tail live log output
  -n, --lines N             Show last N lines (default: 50)
  --docker, --container     Read from Docker container logs ($REMOTE_CONTAINER)
  --local                   Inspect local database & logs ($LOCAL_DB) instead of SSH
  -r, --remote, --tunnel    Connect via tunnel target (DEPLOY_TUNNEL_TARGET)
  --lan, --home             Connect via LAN target (DEPLOY_SSH_TARGET)
  -s, --server HOST         Override SSH server target (user@host)
  -h, --help                Show this help message

Configuration:
  SSH connection targets are loaded from ${DEPLOY_ENV_FILE}.

Examples:
  ./$(basename "$0") -U                    # List all registered users & activity counts
  ./$(basename "$0") -F                    # Read submitted user feedback from server database
  ./$(basename "$0") --user alice@example  # Full project & connector breakdown for a user
  ./$(basename "$0") --user-stats          # Top active users and sessions from access logs
  ./$(basename "$0") -u                    # List unique visitor IPs and request shares
  ./$(basename "$0") --auth                # View logins, registrations & failed attempts
  ./$(basename "$0") --activity            # View project & connector save/create/delete logs
  ./$(basename "$0") -f                    # Live tail server activity log
  ./$(basename "$0") --local -U            # Inspect local SQLite database
"

FOLLOW=false
LINES=50
FILTER=""
USE_DOCKER_LOGS=false
SHOW_IPS=false
USE_LOCAL=false
USER_ACTION=""
TARGET_USER=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    -U|--users|--accounts)
      USER_ACTION="list"
      shift
      ;;
    --user)
      USER_ACTION="inspect"
      if [[ $# -ge 2 && -n "$2" && ! "$2" =~ ^- ]]; then
        TARGET_USER="$2"
        shift 2
      else
        echo "Error: --user requires an email, display name, or user ID." >&2
        exit 1
      fi
      ;;
    --user-stats)
      USER_ACTION="stats"
      shift
      ;;
    -F|--feedback)
      USER_ACTION="feedback"
      shift
      ;;
    --auth|--logins)
      FILTER="\[AUTH\]"
      shift
      ;;
    --activity)
      FILTER="\[PROJECT\]|\[CONNECTOR\]"
      shift
      ;;
    --access)
      FILTER="\[ACCESS\]"
      shift
      ;;
    -u|--ips|--unique-ips|--stats)
      SHOW_IPS=true
      shift
      ;;
    -f|--follow)
      FOLLOW=true
      shift
      ;;
    -n|--lines)
      if [[ $# -ge 2 && "$2" =~ ^[0-9]+$ ]]; then
        LINES="$2"
        shift 2
      else
        echo "Error: --lines requires a numeric value." >&2
        exit 1
      fi
      ;;
    --local)
      USE_LOCAL=true
      shift
      ;;
    -r|--remote|--wan|--tunnel)
      FORCE_REMOTE=true
      shift
      ;;
    --lan|--home)
      FORCE_LAN=true
      shift
      ;;
    -s|--server)
      if [[ $# -ge 2 && -n "$2" ]]; then
        SERVER_OVERRIDE="$2"
        shift 2
      else
        echo "Error: --server requires a target host." >&2
        exit 1
      fi
      ;;
    --docker|--container|--journal)
      USE_DOCKER_LOGS=true
      shift
      ;;
    -h|--help)
      echo "$USAGE"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      echo "$USAGE" >&2
      exit 1
      ;;
  esac
done

resolve_target_server() {
  if [[ "$USE_LOCAL" = true ]]; then
    return 0
  fi
  if [[ -n "$SERVER_OVERRIDE" ]]; then
    SERVER="$SERVER_OVERRIDE"
    echo "📡 Target Server: $SERVER (explicit override)"
    return 0
  fi
  if [[ -n "$SERVER" ]]; then
    echo "📡 Target Server: $SERVER (environment variable)"
    return 0
  fi
  if [[ "$FORCE_REMOTE" = true ]]; then
    if [[ -z "$DEFAULT_TUNNEL_SERVER" ]]; then
      echo "❌ DEPLOY_TUNNEL_TARGET is not configured in $DEPLOY_ENV_FILE." >&2
      exit 1
    fi
    SERVER="$DEFAULT_TUNNEL_SERVER"
    echo "📡 Target Server: $SERVER (Tunnel SSH forced)"
    return 0
  fi
  if [[ "$FORCE_LAN" = true ]]; then
    if [[ -z "$DEFAULT_LAN_SERVER" ]]; then
      echo "❌ DEPLOY_SSH_TARGET is not configured in $DEPLOY_ENV_FILE." >&2
      exit 1
    fi
    SERVER="$DEFAULT_LAN_SERVER"
    echo "📡 Target Server: $SERVER (Local LAN forced)"
    return 0
  fi

  if [[ -n "$DEFAULT_LAN_SERVER" && -n "$DEFAULT_TUNNEL_SERVER" ]]; then
    if ssh -o ConnectTimeout=2 -o BatchMode=yes "$DEFAULT_LAN_SERVER" true 2>/dev/null; then
      SERVER="$DEFAULT_LAN_SERVER"
      echo "📡 Target Server: $SERVER (Local LAN auto-detected)"
    else
      SERVER="$DEFAULT_TUNNEL_SERVER"
      echo "📡 Target Server: $SERVER (Tunnel SSH auto-detected)"
    fi
    return 0
  fi

  if [[ -n "$DEFAULT_LAN_SERVER" ]]; then
    SERVER="$DEFAULT_LAN_SERVER"
    echo "📡 Target Server: $SERVER (from $DEPLOY_ENV_FILE)"
    return 0
  fi

  if [[ -n "$DEFAULT_TUNNEL_SERVER" ]]; then
    SERVER="$DEFAULT_TUNNEL_SERVER"
    echo "📡 Target Server: $SERVER (from $DEPLOY_ENV_FILE)"
    return 0
  fi

  echo "❌ No SSH server target configured." >&2
  echo "   Set DEPLOY_SSH_TARGET in $DEPLOY_ENV_FILE, pass -s user@host, or use --local." >&2
  exit 1
}

resolve_target_server

encode_b64() {
  printf '%s' "$1" | base64 | tr -d '\n'
}

# --- User & Account Views ---
if [[ -n "$USER_ACTION" ]]; then
  case "$USER_ACTION" in
    list)
      read -r -d '' PY_LIST <<'EOF' || true
import datetime as dt
import json
import os
import sqlite3
import sys

db_path = sys.argv[1]
if not os.path.exists(db_path):
    print("Database not found at:", db_path)
    sys.exit(1)

def fmt_ts(val):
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

def trunc(val, width):
    s = str(val or "").strip() or "-"
    if len(s) > width:
        return s[: max(1, width - 2)] + ".."
    return s

conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
cur = conn.cursor()
cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='users'")
if not cur.fetchone():
    print("Table users does not exist yet.")
    sys.exit(0)

cur.execute("""
    SELECT id, email, COALESCE(display_name, ''), created_at, COALESCE(last_login_at, '')
    FROM users
""")
user_rows = cur.fetchall()

projects_by_user = {}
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
    info = projects_by_user.setdefault(uid, {"projs": 0, "sheets": 0, "wires": 0, "latest": ""})
    info["projs"] += 1
    info["sheets"] += sheets
    info["wires"] += wires
    if updated_at and updated_at > info["latest"]:
        info["latest"] = updated_at

conns_by_user = {}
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

rows_out = []
for uid, email, display_name, created_at, last_login_at in user_rows:
    p = projects_by_user.get(uid, {"projs": 0, "sheets": 0, "wires": 0, "latest": ""})
    c = conns_by_user.get(uid, {"cnt": 0, "latest": ""})
    last_raw = max(
        [ts for ts in (created_at, last_login_at, p["latest"], c["latest"]) if ts],
        default="",
    )
    rows_out.append({
        "email": email,
        "name": display_name,
        "projs": p["projs"],
        "sheets": p["sheets"],
        "conns": c["cnt"],
        "wires": p["wires"],
        "signed_up": fmt_ts(created_at),
        "last_raw": last_raw,
        "last_active": fmt_ts(last_raw),
    })

rows_out.sort(key=lambda r: (r["last_raw"], r["email"]), reverse=True)

print("=" * 124)
print(
    f"  Simple Wiring Registered Users & Activity "
    f"({len(rows_out)} Users | {total_projects} Projects | {total_sheets} Sheets | "
    f"{total_saved_conns} Saved Connectors | {total_wires} Wires)"
)
print("=" * 124)
if not rows_out:
    print("  No registered users found in database.")
else:
    print("  {:<28} {:<16} {:>5} {:>6} {:>5} {:>6}  {:<19}  {:<19}".format(
        "EMAIL", "NAME", "PROJS", "SHEETS", "CONNS", "WIRES", "SIGNED UP", "LAST ACTIVE"
    ))
    print("  " + "-" * 120)
    for r in rows_out:
        print("  {:<28} {:<16} {:>5} {:>6} {:>5} {:>6}  {:<19}  {:<19}".format(
            trunc(r["email"], 28),
            trunc(r["name"], 16),
            r["projs"],
            r["sheets"],
            r["conns"],
            r["wires"],
            r["signed_up"],
            r["last_active"],
        ))
print("=" * 124)
EOF
      if [[ "$USE_LOCAL" = true ]]; then
        echo "👤 Inspecting registered user accounts from local database ($LOCAL_DB)..."
        python3 -c "$PY_LIST" "$LOCAL_DB"
      else
        echo "📡 Querying registered user accounts from server ($SERVER)..."
        ENCODED_PY="$(encode_b64 "$PY_LIST")"
        ssh "$SERVER" "python3 -c \"import base64; exec(base64.b64decode('$ENCODED_PY').decode())\" '$REMOTE_DB'"
      fi
      exit 0
      ;;

    inspect)
      read -r -d '' PY_INSPECT <<'EOF' || true
import base64
import datetime as dt
import glob
import json
import os
import re
import sqlite3
import sys

db_path = sys.argv[1]
log_path = sys.argv[2]
target = base64.b64decode(sys.argv[3]).decode("utf-8", errors="replace").strip()

if not os.path.exists(db_path):
    print("Database not found at:", db_path)
    sys.exit(1)

def fmt_ts(val):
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

conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
cur = conn.cursor()
cur.execute("""
    SELECT id, email, COALESCE(display_name, ''), COALESCE(terms_version, '-'), created_at, COALESCE(last_login_at, '')
    FROM users
    WHERE id = ? OR LOWER(email) LIKE LOWER(?) OR LOWER(display_name) LIKE LOWER(?)
    ORDER BY last_login_at DESC, created_at DESC
    LIMIT 1
""", (target, f"%{target}%", f"%{target}%"))
row = cur.fetchone()
if not row:
    print(f"User matching '{target}' not found in database.")
    sys.exit(1)

uid, email, display_name, terms_ver, created_at, last_login_at = row

cur.execute("""
    SELECT id, name, sheet_count, data_json, created_at, updated_at
    FROM projects
    WHERE user_id = ?
    ORDER BY updated_at DESC, rowid DESC
""", (uid,))
proj_rows = cur.fetchall()

conn_rows = []
cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='connector_presets'")
if cur.fetchone():
    cur.execute("""
        SELECT id, name, layout, COALESCE(gender, ''), pin_count, updated_at
        FROM connector_presets
        WHERE user_id = ?
        ORDER BY updated_at DESC, rowid DESC
    """, (uid,))
    conn_rows = cur.fetchall()

latest_act = max(
    [ts for ts in ([created_at, last_login_at] + [r[5] for r in proj_rows] + [r[5] for r in conn_rows]) if ts],
    default="",
)

print("=" * 96)
print("  User Profile Audit: " + (display_name or email))
print("=" * 96)
print("  User ID:          " + str(uid))
print("  Email:            " + str(email))
print("  Display Name:     " + (display_name or "(not set)"))
print("  Terms Version:    " + str(terms_ver or "-"))
print("  Account Created:  " + fmt_ts(created_at))
print("  Last Login:       " + fmt_ts(last_login_at))
print("  Last Activity:    " + fmt_ts(latest_act))

print(f"\n  Saved Wiring Projects ({len(proj_rows)}):")
print("  " + "-" * 92)
if not proj_rows:
    print("  No projects saved on account.")
else:
    print("  {:<34} {:>6} {:>6} {:>6} {:>6}  {:<19}".format(
        "PROJECT NAME", "SHEETS", "BOXES", "CONNS", "WIRES", "UPDATED"
    ))
    for pid, pname, sc, data_json, pcr, pupd in proj_rows:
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
        print("  {:<34} {:>6} {:>6} {:>6} {:>6}  {:<19}".format(
            (pname or "Untitled")[:34], sheets, boxes, conns, wires, fmt_ts(pupd or pcr)
        ))

print(f"\n  Saved Custom Connectors ({len(conn_rows)}):")
print("  " + "-" * 92)
if not conn_rows:
    print("  No custom connectors saved on account.")
else:
    print("  {:<34} {:<12} {:<8} {:>5}  {:<19}".format(
        "CONNECTOR NAME", "LAYOUT", "GENDER", "PINS", "UPDATED"
    ))
    for cid, cname, clayout, cgender, cpincnt, cupd in conn_rows:
        print("  {:<34} {:<12} {:<8} {:>5}  {:<19}".format(
            (cname or "-")[:34], str(clayout or "single")[:12], (cgender or "-")[:8], int(cpincnt or 0), fmt_ts(cupd)
        ))

print(f"\n  Recent Log Events for {email}:")
print("  " + "-" * 92)
matches = []
log_files = sorted(glob.glob(log_path + "*"), reverse=True)
if log_files:
    pattern = re.compile("|".join(re.escape(t) for t in (uid, email) if t), re.IGNORECASE)
    for lf in log_files:
        try:
            with open(lf, "r", encoding="utf-8", errors="ignore") as f:
                for line in f:
                    if pattern.search(line):
                        matches.append(line.strip())
        except Exception:
            pass

if not matches:
    print("  No recent events found in application log.")
else:
    for entry in matches[-15:]:
        print("  " + entry)

print("=" * 96)
EOF
      ENCODED_TARGET="$(encode_b64 "$TARGET_USER")"
      if [[ "$USE_LOCAL" = true ]]; then
        echo "👤 Inspecting user '$TARGET_USER' from local database ($LOCAL_DB)..."
        python3 -c "$PY_INSPECT" "$LOCAL_DB" "$LOCAL_LOG" "$ENCODED_TARGET"
      else
        echo "📡 Inspecting user '$TARGET_USER' on server ($SERVER)..."
        ENCODED_PY="$(encode_b64 "$PY_INSPECT")"
        ssh "$SERVER" "python3 -c \"import base64; exec(base64.b64decode('$ENCODED_PY').decode())\" '$REMOTE_DB' '$REMOTE_LOG' '$ENCODED_TARGET'"
      fi
      exit 0
      ;;

    stats)
      read -r -d '' PY_STATS <<'EOF' || true
from collections import defaultdict
import glob
import re
import sys

log_path = sys.argv[1]
files = sorted(glob.glob(log_path + "*"), reverse=True)
if not files:
    print("Log file not found at:", log_path)
    sys.exit(1)

user_requests = defaultdict(int)
user_ips = defaultdict(set)
user_last_seen = {}

pattern = re.compile(r"^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}).*?\[ACCESS\] IP: (\S+) \| User: (.*?) \|")
for lf in files:
    with open(lf, "r", encoding="utf-8", errors="ignore") as f:
        for line in f:
            m = pattern.search(line)
            if m:
                ts, ip, user = m.groups()
                user_requests[user] += 1
                user_ips[user].add(ip)
                if user not in user_last_seen or ts > user_last_seen[user]:
                    user_last_seen[user] = ts

print("=" * 88)
print("  Simple Wiring Active User & Visitor Statistics")
print("=" * 88)
if not user_requests:
    print("  No [ACCESS] records found in log.")
else:
    print("  {:<44} {:>10} {:>12}  {:<19}".format("USER / SESSION", "REQUESTS", "UNIQUE IPS", "LAST SEEN"))
    print("  " + "-" * 84)
    total_reqs = sum(user_requests.values())
    for user, count in sorted(user_requests.items(), key=lambda x: x[1], reverse=True)[:40]:
        u_str = (user[:41] + "..") if len(user) > 43 else user
        print("  {:<44} {:>10} {:>12}  {:<19}".format(
            u_str, count, len(user_ips[user]), user_last_seen.get(user, "-")
        ))
    print("-" * 88)
    signed_in = sum(1 for u in user_requests if u != "Anonymous")
    print(f"  Signed-In Users Observed:     {signed_in}")
    print(f"  Total Actors (incl. Anon):    {len(user_requests)}")
    print(f"  Total Requests Analyzed:      {total_reqs}")
print("=" * 88)
EOF
      if [[ "$USE_LOCAL" = true ]]; then
        echo "📊 Analyzing user traffic from local log ($LOCAL_LOG)..."
        python3 -c "$PY_STATS" "$LOCAL_LOG"
      else
        echo "📡 Analyzing user traffic on server ($SERVER)..."
        ENCODED_PY="$(encode_b64 "$PY_STATS")"
        ssh "$SERVER" "python3 -c \"import base64; exec(base64.b64decode('$ENCODED_PY').decode())\" '$REMOTE_LOG'"
      fi
      exit 0
      ;;
    feedback)
      read -r -d '' PY_FEEDBACK <<'EOF' || true
import datetime as dt
import os
import sqlite3
import sys

db_path = sys.argv[1]
limit = max(1, min(500, int(sys.argv[2] or 50)))

if not os.path.exists(db_path):
    print("Database not found at:", db_path)
    sys.exit(1)

def fmt_ts(val):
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

conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
cur = conn.cursor()
cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='feedback'")
if not cur.fetchone():
    print("=" * 96)
    print("  Simple Wiring User Feedback (0 Total)")
    print("=" * 96)
    print("  No feedback table exists yet.")
    print("=" * 96)
    sys.exit(0)

cur.execute("SELECT COUNT(*) FROM feedback")
total = int((cur.fetchone() or [0])[0] or 0)
cur.execute(
    """
    SELECT id, COALESCE(email, ''), COALESCE(category, 'general'), COALESCE(message, ''),
           COALESCE(app_version, ''), created_at
    FROM feedback
    ORDER BY created_at DESC, rowid DESC
    LIMIT ?
    """,
    (limit,),
)
rows = cur.fetchall()

print("=" * 96)
print(f"  Simple Wiring User Feedback ({len(rows)} shown / {total} total)")
print("=" * 96)
if not rows:
    print("  No user feedback submitted yet.")
else:
    for idx, (fb_id, email, category, message, app_ver, created_at) in enumerate(rows):
        if idx > 0:
            print("  " + "-" * 92)
        ver_str = f"v{app_ver}" if app_ver else "-"
        who = email or "unknown"
        print(f"  {fmt_ts(created_at)}  [{category}]  {who}  ({ver_str})  [{fb_id}]")
        for line in (message or "").splitlines() or [""]:
            print(f"    {line}")
print("=" * 96)
EOF
      if [[ "$USE_LOCAL" = true ]]; then
        echo "💬 Reading user feedback from local database ($LOCAL_DB)..."
        python3 -c "$PY_FEEDBACK" "$LOCAL_DB" "$LINES"
      else
        echo "📡 Querying user feedback from server ($SERVER)..."
        ENCODED_PY="$(encode_b64 "$PY_FEEDBACK")"
        ssh "$SERVER" "python3 -c \"import base64; exec(base64.b64decode('$ENCODED_PY').decode())\" '$REMOTE_DB' '$LINES'"
      fi
      exit 0
      ;;
  esac
fi

# --- Unique IP Statistics ---
if [[ "$SHOW_IPS" = true ]]; then
  IP_SUMMARY_AWK='
BEGIN {
    print "==========================================================";
    printf "  %-12s %-28s %-12s\n", "REQUESTS", "IP ADDRESS", "SHARE";
    print "==========================================================";
    lines = 0;
    total = 0;
}
{
    counts[NR] = $1;
    ips[NR] = $2;
    total += $1;
    lines++;
}
END {
    if (lines == 0) {
        print "  No [ACCESS] IP records found in log.";
    } else {
        for (i = 1; i <= lines; i++) {
            pct = (total > 0) ? (counts[i] * 100.0 / total) : 0;
            printf "  %-12d %-28s %6.1f%%\n", counts[i], ips[i], pct;
        }
    }
    print "----------------------------------------------------------";
    printf "  Total Unique IPs: %d\n", lines;
    printf "  Total Requests:   %d\n", total;
    print "==========================================================";
}'

  if [[ "$USE_LOCAL" = true ]]; then
    echo "📊 Analyzing IP requests from local log ($LOCAL_LOG)..."
    if [[ -f "$LOCAL_LOG" ]]; then
      cat "${LOCAL_LOG}"* 2>/dev/null | awk -F 'IP: ' '/\[ACCESS\] IP: /{split($2, a, " "); if (a[1] != "") print a[1]}' | sort | uniq -c | sort -nr | awk "$IP_SUMMARY_AWK"
    else
      echo "❌ Local log file $LOCAL_LOG not found." >&2
      exit 1
    fi
  else
    echo "📡 Connecting to server ($SERVER) for IP statistics..."
    if [[ "$USE_DOCKER_LOGS" = true ]]; then
      READ_CMD="docker logs '$REMOTE_CONTAINER' 2>&1"
    else
      READ_CMD="if ls '${REMOTE_LOG}'* >/dev/null 2>&1; then cat '${REMOTE_LOG}'*; fi"
    fi
    REMOTE_SCRIPT="$READ_CMD | awk -F 'IP: ' '/\\[ACCESS\\] IP: /{split(\$2, a, \" \"); if (a[1] != \"\") print a[1]}' | sort | uniq -c | sort -nr | awk '
BEGIN {
    print \"==========================================================\";
    printf \"  %-12s %-28s %-12s\\n\", \"REQUESTS\", \"IP ADDRESS\", \"SHARE\";
    print \"==========================================================\";
    lines = 0;
    total = 0;
}
{
    counts[NR] = \$1;
    ips[NR] = \$2;
    total += \$1;
    lines++;
}
END {
    if (lines == 0) {
        print \"  No [ACCESS] IP records found in log.\";
    } else {
        for (i = 1; i <= lines; i++) {
            pct = (total > 0) ? (counts[i] * 100.0 / total) : 0;
            printf \"  %-12d %-28s %6.1f%%\\n\", counts[i], ips[i], pct;
        }
    }
    print \"----------------------------------------------------------\";
    printf \"  Total Unique IPs: %d\\n\", lines;
    printf \"  Total Requests:   %d\\n\", total;
    print \"==========================================================\";
}'"
    ssh "$SERVER" "$REMOTE_SCRIPT"
  fi
  exit 0
fi

# --- Standard Log Viewing / Tailing ---
if [[ "$USE_LOCAL" = true ]]; then
  echo "📄 Reading local log ($LOCAL_LOG)..."
  if [[ ! -f "$LOCAL_LOG" ]]; then
    echo "❌ Local log file $LOCAL_LOG not found." >&2
    exit 1
  fi
  if [[ "$FOLLOW" = true ]]; then
    if [[ -n "$FILTER" ]]; then
      tail -n "$LINES" -f "$LOCAL_LOG" | grep -E --line-buffered "$FILTER"
    else
      tail -n "$LINES" -f "$LOCAL_LOG"
    fi
  else
    if [[ -n "$FILTER" ]]; then
      tail -n "$LINES" "$LOCAL_LOG" | grep -E "$FILTER" || echo "  (No matching entries found for filter: $FILTER)"
    else
      tail -n "$LINES" "$LOCAL_LOG"
    fi
  fi
  exit 0
fi

echo "📡 Connecting to server ($SERVER)..."
if [[ "$USE_DOCKER_LOGS" = true ]]; then
  DOCKER_CMD="docker logs --tail $LINES"
  if [[ "$FOLLOW" = true ]]; then
    DOCKER_CMD="$DOCKER_CMD -f"
  fi
  CMD="$DOCKER_CMD '$REMOTE_CONTAINER' 2>&1"
  if [[ -n "$FILTER" ]]; then
    if [[ "$FOLLOW" = true ]]; then
      CMD="{ $CMD; } | grep -E --line-buffered '$FILTER'"
    else
      CMD="{ $CMD; } | grep -E '$FILTER' || echo '  (No matching entries found for filter: $FILTER)'"
    fi
  fi
else
  CMD="if [ -f '$REMOTE_LOG' ]; then tail -n $LINES"
  if [[ "$FOLLOW" = true ]]; then
    CMD="$CMD -f"
  fi
  CMD="$CMD '$REMOTE_LOG'"
  if [[ -n "$FILTER" ]]; then
    if [[ "$FOLLOW" = true ]]; then
      CMD="$CMD | grep -E --line-buffered '$FILTER'"
    else
      CMD="$CMD | grep -E '$FILTER' || echo '  (No matching entries found for filter: $FILTER)'"
    fi
  fi
  CMD="$CMD; else echo 'Log file $REMOTE_LOG not found yet on server. (Make sure container $REMOTE_CONTAINER has run)'; fi"
fi

ssh "$SERVER" "$CMD"
