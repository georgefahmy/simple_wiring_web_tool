# Simple Wiring (`simple_wiring_web_tool`)

<p align="left">
  <img src="static/logo.svg" alt="Simple Wiring logo" width="64" height="64">
</p>

Lightweight, self-hosted browser SVG wiring schematic editor for building pin-to-pin harnesses, multi-connector enclosures, and high-level system block diagrams.

## Features

- Interactive SVG canvas with pan/zoom, multi-select, undo/redo, light/dark themes, and SVG/JSON export.
- Single-row, 2-row D-Sub, and circular (LEMO) connectors with per-pin labels, AWG sizing, and quick-edit context menus.
- Automatic orthogonal & curved Bezier routing with manual wire segment sliding and corner handles.
- Editable canvas text notes, multi-sheet projects, and optional password-protected editing with automatic rolling JSON backups.

## Local Development

```bash
python3 app.py
# Open http://127.0.0.1:5005
```

When `WIRING_ADMIN_PASSWORD` is unset, local editing and saving to `data/wiring_project.json` are unlocked automatically.

## Tests & Starter Seed

```bash
python3 -m pytest
python3 starter_project.py
```

## Deploying via Docker Compose

1. Copy `.env.example` to `.env` and configure `WIRING_ADMIN_USER`, `WIRING_ADMIN_PASSWORD`, and `WIRING_SECRET_KEY`:
   ```bash
   cp .env.example .env
   docker compose up -d --build
   ```
2. Point your Cloudflare Tunnel or reverse proxy (for example `wiring.example.com`) to `http://127.0.0.1:5005`.
3. Public visitors can view, pan/zoom, search, and inspect schematics read-only; signing in via **🔒 Sign In** unlocks editing and server-side persistence (with rolling backups in `data/backups/`).
