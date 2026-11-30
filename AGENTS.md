# Project Workflow Rules (`simple_wiring_web_tool`)

Any code, template, or static asset change in this repository must follow this four-stage workflow and semantic versioning convention in order.

## Semantic Versioning (`MAJOR.MINOR.PATCH`)

- **Patch (`x.x.+1`)**: bug fixes, visual polish, or non-breaking tweaks.
- **Minor (`x.+1.0`)**: new backwards-compatible features or enhancements.
- **Major (`+1.0.0`)**: breaking changes or major architectural/milestone releases.
- Bump `APP_VERSION` in `app.py` and the matching version assertions in `tests/test_schematics.py` before deploying each release (keep the project file JSON schema integer `"version": 1` unchanged unless the JSON schema itself changes).

## Stage 1 — Test & Local Laptop Server First (Mandatory Gate)

1. Bump `APP_VERSION` per the Semantic Versioning rules above when preparing a release, and run the automated checks locally before serving or deploying:
   - `/Library/Frameworks/Python.framework/Versions/3.12/bin/uv run --offline --with flask --with pytest pytest`
   - `node --check static/editor.js`
2. Whenever `static/editor.js` or `static/editor.css` is modified, bump its `?v=...` cache-buster query string in `templates/index.html`, `templates/terms.html`, and `templates/privacy.html`.
3. Start (or restart if already running) the local Flask development server on `http://127.0.0.1:5005` so the user can test the changes directly on their laptop:
   - `PORT=5005 FLASK_DEBUG=1 /Library/Frameworks/Python.framework/Versions/3.12/bin/uv run --offline --with flask python app.py`
4. Verify `http://127.0.0.1:5005/api/health` and the updated page/static assets respond cleanly.
5. **Pause for user verification**: share `http://127.0.0.1:5005` and a concise summary of what changed, then wait for the user's explicit go-ahead before committing, pushing, or deploying live (unless the user explicitly asks to deploy immediately).

## Stage 2 — Commit & Push to GitHub

1. Stage only intended project files (never commit `.env`, SQLite databases, backups, or personal data).
2. Commit with a clear descriptive message and push to `origin main`.

## Stage 3 — Sync & Deploy Live on the Linux Server

1. Read the machine-local deployment targets from `~/.config/simple-wiring/deploy.env` (`DEPLOY_SSH_TARGET`, `DEPLOY_REMOTE_DIR`, `DEPLOY_CONTAINER`, `DEPLOY_PORT`, `DEPLOY_PUBLIC_URL`). Never copy private hostnames, usernames, LAN IPs, or local mount paths into repository files.
2. Over SSH (`ssh -o BatchMode=yes -o ConnectTimeout=10 "$DEPLOY_SSH_TARGET" ...`), verify `$DEPLOY_REMOTE_DIR` is a clean `main` checkout and run `git pull --ff-only origin main`.
3. Rebuild and restart the Docker service with `docker compose up -d --build` (skip the Docker rebuild only when no files copied by `Dockerfile` were modified, e.g. docs/tests/rules-only commits).

## Stage 4 — Verify Live Deployment

1. Over SSH on the server, confirm:
   - `docker ps --filter name="$DEPLOY_CONTAINER"` shows `Up` / `healthy`.
   - `docker logs --tail 30 "$DEPLOY_CONTAINER"` shows a clean startup with no SQLite or migration errors.
   - `http://127.0.0.1:$DEPLOY_PORT/api/health` returns `"status": "ok"` and the expected `"version"`.
   - `/` and modified `/static/...` assets on `http://127.0.0.1:$DEPLOY_PORT` contain the deployed changes.
2. When `DEPLOY_PUBLIC_URL` is configured, verify `$DEPLOY_PUBLIC_URL/api/health` externally to confirm the reverse proxy / tunnel is serving the updated build.
3. Remind the user to hard-refresh (`Cmd+Shift+R`) if static assets or templates changed.

## Repository Hygiene

- Keep `tests/test_schematics.py` (`test_no_project_branding_leaks`) passing at all times: never place personal names, aircraft identifiers, private LAN IPs, or secrets in any repository file.
