"""Multi-page User Guide metadata and full-text search index builder for Simple Wiring."""

from __future__ import annotations

import html as html_mod
import os
import re
from typing import Any, Dict, List, Optional, Tuple


GUIDE_GROUPS: List[Dict[str, str]] = [
    {
        "id": "foundations",
        "title": "Foundations",
        "description": "Account access, workspace navigation, projects, saving, multi-sheet schematics, and view controls.",
    },
    {
        "id": "canvas-connectors",
        "title": "Avionics Library, Boxes & Connectors",
        "description": "18 built-in avionics systems & Project Settings, custom enclosures, text notes, connector presets, bulk CSV pin paste, and your reusable library.",
    },
    {
        "id": "wiring-directory",
        "title": "Auto-Wire, Routing, Cables & Directory",
        "description": "Automatic panel wiring (Auto-Wire), manual wire drawing & routing, multi-conductor shields, terminations, Components view, and selection tools.",
    },
    {
        "id": "export-account",
        "title": "Sharing, Account & Reference",
        "description": "Manual-style engineering drawing exports (PDF/SVG/PNG), SVG/JSON/CSV exports, read-only embeds, profile & limits, and complete keyboard & mouse shortcuts.",
    },
]

GUIDE_PAGES: List[Dict[str, Any]] = [
    {
        "num": 1,
        "slug": "getting-started",
        "group": "foundations",
        "icon": "🔑",
        "title": "Getting Started & Account Access",
        "short_title": "Getting Started",
        "summary": "Create an account, sign in with 30-day sessions, jump-start panels with Project Settings & Auto-Wire, and navigate the User Account Menu.",
        "template": "guide/getting-started.html",
    },
    {
        "num": 2,
        "slug": "workspace-tour",
        "group": "foundations",
        "icon": "🖥️",
        "title": "Workspace Tour",
        "short_title": "Workspace Tour",
        "summary": "Overview of the 3-pane CAD layout, Avionics Parts Library & Auto-Wire palette controls, top toolbar, bottom sheet bar, and Light/Dark themes.",
        "template": "guide/workspace-tour.html",
    },
    {
        "num": 3,
        "slug": "projects-saving",
        "group": "foundations",
        "icon": "📁",
        "title": "Managing Projects, Saving & Auto-Save",
        "short_title": "Projects & Auto-Save",
        "summary": "Create Blank or Sample projects with optional avionics systems, manage up to 50 projects, configure Project Settings, toggle Auto-Save, and Undo/Redo.",
        "template": "guide/projects-saving.html",
    },
    {
        "num": 4,
        "slug": "multi-sheet",
        "group": "foundations",
        "icon": "📑",
        "title": "Multi-Sheet Schematics",
        "short_title": "Multi-Sheet Schematics",
        "summary": "Combine Detailed Wiring and System Overview sheets, reorder tabs via drag-and-drop, duplicate/rename sheets, and use Sheet Inspector options.",
        "template": "guide/multi-sheet.html",
    },
    {
        "num": 5,
        "slug": "view-navigation",
        "group": "foundations",
        "icon": "👁",
        "title": "View Controls, Navigation & Search",
        "short_title": "View & Search",
        "summary": "Zoom (18%–350%), pan, Fit & automatic viewport re-fit, View Options (Lock Positions, labels, Hide Unpopulated Pins, Focus Selected, Grid Snap), and search.",
        "template": "guide/view-navigation.html",
    },
    {
        "num": 6,
        "slug": "avionics-library",
        "group": "canvas-connectors",
        "icon": "✈️",
        "title": "Avionics Parts Library & Project Settings",
        "short_title": "Avionics Library",
        "summary": "Select from 18 experimental avionics & airframe systems (422 components, 937 connectors, 12,029 pins), browse pinouts in the pop-out modal, batch-place panels, and use Engine Sensor Packs.",
        "template": "guide/avionics-library.html",
    },
    {
        "num": 7,
        "slug": "boxes-notes",
        "group": "canvas-connectors",
        "icon": "📦",
        "title": "Boxes, Blocks & Text Notes",
        "short_title": "Boxes & Text Notes",
        "summary": "Add custom Avionics Boxes, System Diagram Blocks, freeform Custom Layout Boxes with position locking, and live-editable Text Notes.",
        "template": "guide/boxes-notes.html",
    },
    {
        "num": 8,
        "slug": "connectors-pinouts",
        "group": "canvas-connectors",
        "icon": "🔌",
        "title": "Connectors, Pinouts & Bulk Editing",
        "short_title": "Connectors & Bulk Paste",
        "summary": "All 18 built-in generic connectors, 1–128 custom pins, 5 layouts, mirrored Female pinouts, pin wire-color descriptors, Copy/Multi-Apply, and CSV/Google Sheets bulk paste.",
        "template": "guide/connectors-pinouts.html",
    },
    {
        "num": 9,
        "slug": "connector-library",
        "group": "canvas-connectors",
        "icon": "📚",
        "title": "My Connector Library",
        "short_title": "My Connector Library",
        "summary": "Define, edit, save from canvas, and reuse up to 100 custom connector presets (1–128 pins) with complete pinouts across every project.",
        "template": "guide/connector-library.html",
    },
    {
        "num": 10,
        "slug": "auto-wire",
        "group": "wiring-directory",
        "icon": "⚡",
        "title": "Automatic Panel Wiring (Auto-Wire)",
        "short_title": "Auto-Wire Sheet",
        "summary": "Preview and apply automatic interconnects for Garmin CAN daisy-chains, Dynon SV-NET, AFS ACM, VP-X/PPS, MGL/Kanardia buses, Engine Sensor Packs, lighting, ignition, and ELTs.",
        "template": "guide/auto-wire.html",
    },
    {
        "num": 11,
        "slug": "wiring-routing",
        "group": "wiring-directory",
        "icon": "〰️",
        "title": "Drawing, Styling & Routing Wires",
        "short_title": "Wires & Routing",
        "summary": "Drag-to-wire, click-to-wire, 1-click Auto-Connect, automatic pin wire-color/AWG inheritance, 13 colors & 12 stripes, parallel ribbons, Auto-Deconflict, waypoints, and wire labels.",
        "template": "guide/wiring-routing.html",
    },
    {
        "num": 12,
        "slug": "cables-terminations",
        "group": "wiring-directory",
        "icon": "🛡️",
        "title": "Multi-Conductor Cables, Wire Groups & Terminations",
        "short_title": "Cables & Terminations",
        "summary": "Bundle shielded or twisted cables with 3 drain modes, reposition shield rings, and place all 5 wire termination types.",
        "template": "guide/cables-terminations.html",
    },
    {
        "num": 13,
        "slug": "components-view",
        "group": "wiring-directory",
        "icon": "📋",
        "title": "Components & Pins Directory View",
        "short_title": "Components Directory",
        "summary": "Edit pinouts inline in Grouped List or Pin Table views, wire pins via the Wire Picker popover, locate on canvas, and export filtered CSV/printable tables.",
        "template": "guide/components-view.html",
    },
    {
        "num": 14,
        "slug": "selection-hud",
        "group": "wiring-directory",
        "icon": "🖱️",
        "title": "Selection, Context Menus & Hover HUD",
        "short_title": "Selection & Context Menus",
        "summary": "Shift+Click multi-selection for boxes, terminations, and wires, right-click canvas context menus, and live Hover HUD feedback.",
        "template": "guide/selection-hud.html",
    },
    {
        "num": 15,
        "slug": "export-share",
        "group": "export-account",
        "icon": "🔗",
        "title": "Exporting, Importing & Sharing",
        "short_title": "Exports & Sharing",
        "summary": "Export manual-style engineering drawings (ANSI/ISO PDF packets, vector SVG, high-res PNG with title blocks & legends), download SVG/JSON/CSV, import JSON, and publish live embeds.",
        "template": "guide/export-share.html",
    },
    {
        "num": 16,
        "slug": "profile-limits",
        "group": "export-account",
        "icon": "👤",
        "title": "Profile, Security, Feedback & Account Limits",
        "short_title": "Profile, Feedback & Limits",
        "summary": "Manage display name, password, and account deletion, send feedback from the toolbar, and review quotas and rate limits.",
        "template": "guide/profile-limits.html",
    },
    {
        "num": 17,
        "slug": "shortcuts",
        "group": "export-account",
        "icon": "⌨️",
        "title": "Complete Keyboard Shortcuts & Mouse/Trackpad Reference",
        "short_title": "Shortcuts Reference",
        "summary": "Quick-reference tables for every keyboard shortcut, modifier key, mouse drag, wheel/pinch zoom, double-click, and right-click gesture.",
        "template": "guide/shortcuts.html",
    },
]

_PAGES_BY_SLUG: Dict[str, int] = {p["slug"]: i for i, p in enumerate(GUIDE_PAGES)}
_H3_RE = re.compile(r'<h3\s+id="([^"]+)">(.*?)</h3>', re.S)
_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")
_INDEX_CACHE: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}


def _strip_html(raw: str) -> str:
    text = _TAG_RE.sub(" ", raw)
    text = html_mod.unescape(text)
    return _WS_RE.sub(" ", text).strip()


def _read_page_html(templates_dir: str, template_rel: str, app_version: str) -> str:
    full_path = os.path.join(templates_dir, template_rel)
    with open(full_path, "r", encoding="utf-8") as fh:
        raw = fh.read()
    return raw.replace("{{ app_version }}", app_version)


def get_guide_page(slug: str) -> Optional[Tuple[Dict[str, Any], Optional[Dict[str, Any]], Optional[Dict[str, Any]]]]:
    """Return (page, prev_page, next_page) for a guide slug, or None if unknown."""
    idx = _PAGES_BY_SLUG.get(slug)
    if idx is None:
        return None
    page = GUIDE_PAGES[idx]
    prev_page = GUIDE_PAGES[idx - 1] if idx > 0 else None
    next_page = GUIDE_PAGES[idx + 1] if idx + 1 < len(GUIDE_PAGES) else None
    return page, prev_page, next_page


def extract_page_subsections(templates_dir: str, page: Dict[str, Any], app_version: str) -> List[Dict[str, str]]:
    """Extract ordered <h3> subsections ({id, title}) for a guide page."""
    raw = _read_page_html(templates_dir, page["template"], app_version)
    return [
        {"id": m.group(1), "title": _strip_html(m.group(2))}
        for m in _H3_RE.finditer(raw)
    ]


def build_guide_search_index(templates_dir: str, app_version: str) -> List[Dict[str, Any]]:
    """Build and cache a full-text search index spanning all guide pages and subsections."""
    cache_key = (os.path.abspath(templates_dir), app_version)
    cached = _INDEX_CACHE.get(cache_key)
    if cached is not None:
        return cached

    entries: List[Dict[str, Any]] = []
    for page in GUIDE_PAGES:
        raw = _read_page_html(templates_dir, page["template"], app_version)
        matches = list(_H3_RE.finditer(raw))
        full_text = _strip_html(raw)
        entries.append(
            {
                "slug": page["slug"],
                "num": page["num"],
                "icon": page["icon"],
                "pageTitle": page["title"],
                "sectionId": "",
                "sectionTitle": "",
                "url": f"/guide/{page['slug']}",
                "summary": page["summary"],
                "text": full_text,
            }
        )
        for idx, match in enumerate(matches):
            sec_id = match.group(1)
            sec_title = _strip_html(match.group(2))
            start = match.end()
            end = matches[idx + 1].start() if idx + 1 < len(matches) else len(raw)
            sec_text = _strip_html(raw[start:end])
            entries.append(
                {
                    "slug": page["slug"],
                    "num": page["num"],
                    "icon": page["icon"],
                    "pageTitle": page["title"],
                    "sectionId": sec_id,
                    "sectionTitle": sec_title,
                    "url": f"/guide/{page['slug']}#{sec_id}",
                    "summary": page["summary"],
                    "text": sec_text,
                }
            )

    _INDEX_CACHE[cache_key] = entries
    return entries
