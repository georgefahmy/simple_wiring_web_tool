# Simple Wiring (`simple_wiring_web_tool`)

<p align="left">
  <img src="static/logo.svg" alt="Simple Wiring logo" width="64" height="64">
</p>

Lightweight, self-hosted browser SVG wiring schematic editor for building pin-to-pin harnesses, multi-connector enclosures, and high-level system block diagrams with user accounts and per-user saved projects.

## Features

- Interactive SVG canvas with pan/zoom, multi-select, undo/redo, light/dark themes, and SVG/JSON export.
- Single-row, 2-row D-Sub, and circular (LEMO) connectors with per-pin labels, AWG sizing, and quick-edit context menus.
- Automatic orthogonal & curved Bezier routing with manual wire segment sliding and corner handles.
- Guest demo mode out of the box plus user registration (`scrypt` hashed passwords, SQLite storage) to save, open, rename, and organize multiple wiring projects per account.

## Local Development

```bash
PORT=5005 python3 app.py
# Open http://127.0.0.1:5005
```

## Tests & Starter Seed

```bash
python3 -m pytest
python3 starter_project.py
```

## Deploying via Docker Compose

1. Copy `.env.example` to `.env` and generate a strong `WIRING_SECRET_KEY`:
   ```bash
   cp .env.example .env
   docker compose up -d --build
   ```
2. Point your reverse proxy or Cloudflare Tunnel (e.g. `https://simple-wiring.com`) to `http://127.0.0.1:5008`.
3. SQLite account and project records are persisted in `./data/simple_wiring.db`.
