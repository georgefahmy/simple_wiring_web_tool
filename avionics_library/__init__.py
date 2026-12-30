"""Avionics parts library loader, search, caching, and schema validation."""

from __future__ import annotations

import copy
import hashlib
import json
import logging
import os
import re
import threading
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

logger = logging.getLogger(__name__)

DEFAULT_LIBRARY_DIR = os.path.dirname(os.path.abspath(__file__))

VALID_SYSTEM_CATEGORIES = frozenset({"primary", "supplemental"})
VALID_CONNECTOR_LAYOUTS = frozenset({"single", "dual-dsub", "dual-grid", "triple-dsub", "circular"})
VALID_CONNECTOR_GENDERS = frozenset({"", "male", "female"})
VALID_CONNECTOR_SIDES = frozenset({"left", "right", "top", "bottom"})
HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")

_SYSTEM_DISPLAY_ORDER = {
    # Primary EFIS suites
    "dynon-hdx": 0,
    "garmin-g3x": 1,
    "garmin-axis": 2,
    "grt-avionics": 3,
    "afs-efis": 4,
    "mgl-iefis": 5,
    "kanardia": 6,
    # Supplemental, power & mixed systems
    "garmin-g5": 7,
    "vertical-power": 8,
    "afs-acm": 9,
    "uavionix": 10,
    "trig-avionics": 11,
    "ps-engineering": 12,
    "ifr-navigators": 13,
    "experimental-accessories": 14,
    "ignition-efi": 15,
    "power-trim": 16,
    "elts": 17,
}

_CACHE_LOCK = threading.Lock()
_CACHE: Dict[str, Tuple[Tuple[Tuple[str, int, int], ...], Dict[str, Any]]] = {}


def _directory_signature(library_dir: str) -> Tuple[Tuple[str, int, int], ...]:
    """Return a deterministic (filename, mtime_ns, size) tuple for all *.json files."""
    if not os.path.isdir(library_dir):
        return ()
    entries: List[Tuple[str, int, int]] = []
    try:
        names = sorted(
            f for f in os.listdir(library_dir)
            if f.endswith(".json") and not f.startswith(".")
        )
    except OSError:
        return ()
    for name in names:
        fpath = os.path.join(library_dir, name)
        try:
            st = os.stat(fpath)
            if os.path.isfile(fpath):
                entries.append((name, st.st_mtime_ns, st.st_size))
        except OSError:
            continue
    return tuple(entries)


def _normalize_pin(raw_pin: Dict[str, Any], index: int) -> Dict[str, str]:
    color = str(raw_pin.get("color") or "").strip().lower()
    if color and not HEX_COLOR_RE.match(color):
        color = ""
    stripe = str(raw_pin.get("stripeColor") or "").strip().lower()
    if stripe and not HEX_COLOR_RE.match(stripe):
        stripe = ""
    if not color:
        stripe = ""
    return {
        "number": str(raw_pin.get("number") if raw_pin.get("number") is not None else index).strip() or str(index),
        "label": str(raw_pin.get("label") or "").strip(),
        "awg": str(raw_pin.get("awg") or "").strip(),
        "breaker": str(raw_pin.get("breaker") or "").strip(),
        "color": color,
        "stripeColor": stripe,
        "colorName": str(raw_pin.get("colorName") or "").strip(),
        "notes": str(raw_pin.get("notes") or "").strip(),
    }


def _normalize_connector(raw_conn: Dict[str, Any], index: int) -> Dict[str, Any]:
    raw_pins = raw_conn.get("pins") if isinstance(raw_conn.get("pins"), list) else []
    pins = [
        _normalize_pin(p, idx)
        for idx, p in enumerate(raw_pins, start=1)
        if isinstance(p, dict)
    ]
    layout = str(raw_conn.get("layout") or "single").strip()
    if layout not in VALID_CONNECTOR_LAYOUTS:
        layout = "single"
    gender = str(raw_conn.get("gender") or "").strip().lower()
    if gender not in VALID_CONNECTOR_GENDERS:
        gender = ""
    side = str(raw_conn.get("side") or "left").strip().lower()
    if side not in VALID_CONNECTOR_SIDES:
        side = "left"
    label = str(raw_conn.get("label") or f"Connector {index}").strip()
    short_name = str(raw_conn.get("shortName") or label).strip()
    return {
        "id": str(raw_conn.get("id") or f"conn-{index}").strip(),
        "label": label,
        "shortName": short_name,
        "presetId": str(raw_conn.get("presetId") or "custom").strip() or "custom",
        "layout": layout,
        "gender": gender,
        "side": side,
        "partNumber": str(raw_conn.get("partNumber") or "").strip(),
        "notes": str(raw_conn.get("notes") or "").strip(),
        "pinCount": len(pins),
        "pins": pins,
    }


_NATURAL_CHUNK_RE = re.compile(r"(\d+)")


def _natural_sort_key(text: str) -> Tuple[Tuple[int, Any], ...]:
    parts = _NATURAL_CHUNK_RE.split(str(text or "").lower())
    return tuple((0, int(p)) if p.isdigit() else (1, p) for p in parts if p)


def _build_search_fields(comp: Dict[str, Any], sys_meta: Dict[str, Any]) -> Dict[str, str]:
    name_str = " ".join(
        t for t in (comp.get("name", ""), comp.get("shortName", "")) if t
    ).lower()
    identity_str = " ".join(
        t
        for t in (
            comp.get("name", ""),
            comp.get("shortName", ""),
            comp.get("id", ""),
            comp.get("systemId", ""),
            sys_meta.get("name", ""),
            sys_meta.get("shortName", ""),
            sys_meta.get("manufacturer", ""),
        )
        if t
    ).lower()
    subtitle_str = " ".join(
        t for t in (identity_str, comp.get("subtitle", ""), comp.get("category", "")) if t
    ).lower()

    pin_tokens: List[str] = []
    note_tokens: List[str] = [comp.get("description", ""), comp.get("manualRef", "")]
    for conn in comp.get("connectors", []):
        pin_tokens.extend(
            [
                conn.get("id", ""),
                conn.get("label", ""),
                conn.get("shortName", ""),
                conn.get("presetId", ""),
                conn.get("partNumber", ""),
            ]
        )
        if conn.get("notes"):
            note_tokens.append(conn["notes"])
        for pin in conn.get("pins", []):
            pin_tokens.extend(
                [
                    pin.get("number", ""),
                    pin.get("label", ""),
                    pin.get("awg", ""),
                    pin.get("breaker", ""),
                    pin.get("colorName", ""),
                ]
            )
            if pin.get("notes"):
                note_tokens.append(pin["notes"])

    pins_str = " ".join(t for t in pin_tokens if t).lower()
    notes_str = " ".join(t for t in note_tokens if t).lower()
    all_str = " ".join(t for t in (subtitle_str, pins_str, notes_str) if t)
    return {
        "name": name_str,
        "short": str(comp.get("shortName") or "").lower(),
        "identity": identity_str,
        "subtitle": subtitle_str,
        "pins": pins_str,
        "all": all_str,
    }


def _terms_match_tier1(text: str, terms: Sequence[str]) -> bool:
    for t in terms:
        if len(t) <= 2:
            if not re.search(rf"(?<![a-z0-9]){re.escape(t)}(?![a-z0-9])", text):
                return False
        elif t not in text:
            return False
    return True


def _score_component_query(fields: Dict[str, str], phrase: str, terms: Sequence[str]) -> int:
    if not all(t in fields["all"] for t in terms):
        return 0
    name_str = fields["name"]
    if phrase and phrase in name_str and _terms_match_tier1(name_str, terms):
        score = 1000
        if re.search(rf"(?<![a-z0-9]){re.escape(phrase)}(?![a-z0-9])", name_str):
            score += 100
        if fields["short"] == phrase or fields["short"].startswith(phrase):
            score += 40
        elif phrase in fields["short"]:
            idx = fields["short"].find(phrase)
            score += max(5, 25 - idx)
        return score
    if _terms_match_tier1(name_str, terms):
        return 920
    if _terms_match_tier1(fields["identity"], terms):
        return 850
    if _terms_match_tier1(fields["subtitle"], terms):
        return 700
    if all(t in fields["pins"] for t in terms):
        return 400
    return 150


def _system_sort_key(sys_meta: Dict[str, Any]) -> Tuple[int, int, str]:
    cat_rank = 0 if sys_meta.get("category") == "primary" else 1
    sys_id = sys_meta.get("id", "")
    explicit_rank = _SYSTEM_DISPLAY_ORDER.get(sys_id, 100)
    return (cat_rank, explicit_rank, sys_meta.get("name", "").lower())


def _load_library_uncached(library_dir: str, sig: Tuple[Tuple[str, int, int], ...]) -> Dict[str, Any]:
    systems: List[Dict[str, Any]] = []
    components: List[Dict[str, Any]] = []
    components_by_id: Dict[str, Dict[str, Any]] = {}
    search_index: Dict[str, Dict[str, str]] = {}

    for fname, _, _ in sig:
        fpath = os.path.join(library_dir, fname)
        try:
            with open(fpath, "r", encoding="utf-8") as fh:
                raw = json.load(fh)
        except Exception as exc:
            logger.warning("Failed to load avionics library file %s: %s", fpath, exc)
            continue

        if not isinstance(raw, dict):
            logger.warning("Skipping invalid avionics library root in %s", fpath)
            continue

        raw_sys = raw.get("system")
        raw_comps = raw.get("components")
        if not isinstance(raw_sys, dict) or not isinstance(raw_comps, list):
            logger.warning("Skipping incomplete avionics library file %s", fpath)
            continue

        sys_id = str(raw_sys.get("id") or "").strip()
        if not sys_id:
            logger.warning("Skipping avionics library file %s with empty system.id", fpath)
            continue

        sys_name = str(raw_sys.get("name") or sys_id).strip()
        sys_short = str(raw_sys.get("shortName") or sys_name).strip()
        sys_color = str(raw_sys.get("color") or "#1d4ed8").strip().lower()
        if not HEX_COLOR_RE.match(sys_color):
            sys_color = "#1d4ed8"
        sys_cat = str(raw_sys.get("category") or "primary").strip().lower()
        if sys_cat not in VALID_SYSTEM_CATEGORIES:
            sys_cat = "primary"

        sys_components: List[Dict[str, Any]] = []
        main_count = 0
        connector_count = 0

        for idx, raw_comp in enumerate(raw_comps, start=1):
            if not isinstance(raw_comp, dict):
                continue
            comp_id = str(raw_comp.get("id") or "").strip()
            if not comp_id:
                continue
            raw_conns = raw_comp.get("connectors") if isinstance(raw_comp.get("connectors"), list) else []
            connectors = [
                _normalize_connector(c, c_idx)
                for c_idx, c in enumerate(raw_conns, start=1)
                if isinstance(c, dict)
            ]
            is_main = bool(raw_comp.get("isMain", False))
            if is_main:
                main_count += 1
            connector_count += len(connectors)
            comp_color = str(raw_comp.get("color") or sys_color).strip().lower()
            if not HEX_COLOR_RE.match(comp_color):
                comp_color = sys_color

            comp_name = str(raw_comp.get("name") or comp_id).strip()
            comp_short = str(raw_comp.get("shortName") or comp_name[:28]).strip()
            pin_total = sum(c["pinCount"] for c in connectors)

            comp_obj: Dict[str, Any] = {
                "id": comp_id,
                "systemId": sys_id,
                "systemName": sys_name,
                "systemShortName": sys_short,
                "systemColor": sys_color,
                "name": comp_name,
                "shortName": comp_short,
                "subtitle": str(raw_comp.get("subtitle") or "").strip(),
                "category": str(raw_comp.get("category") or "Sensor / Accessory").strip(),
                "isMain": is_main,
                "color": comp_color,
                "description": str(raw_comp.get("description") or "").strip(),
                "manualRef": str(raw_comp.get("manualRef") or "").strip(),
                "connectorCount": len(connectors),
                "pinCount": pin_total,
                "connectors": connectors,
            }
            sys_components.append(comp_obj)

        sys_meta: Dict[str, Any] = {
            "id": sys_id,
            "name": sys_name,
            "shortName": sys_short,
            "manufacturer": str(raw_sys.get("manufacturer") or "").strip(),
            "description": str(raw_sys.get("description") or "").strip(),
            "color": sys_color,
            "category": sys_cat,
            "manualTitle": str(raw_sys.get("manualTitle") or "").strip(),
            "manualRevision": str(raw_sys.get("manualRevision") or "").strip(),
            "componentCount": len(sys_components),
            "mainComponentCount": main_count,
            "connectorCount": connector_count,
        }
        systems.append(sys_meta)

        for comp_obj in sys_components:
            components.append(comp_obj)
            components_by_id[comp_obj["id"]] = comp_obj
            search_index[comp_obj["id"]] = _build_search_fields(comp_obj, sys_meta)

    systems.sort(key=_system_sort_key)
    sys_order = {s["id"]: idx for idx, s in enumerate(systems)}
    components.sort(
        key=lambda c: (
            sys_order.get(c["systemId"], 999),
            0 if c["isMain"] else 1,
            c["name"].lower(),
        )
    )

    fp_raw = "|".join(f"{name}:{mtime}:{size}" for name, mtime, size in sig)
    fingerprint = hashlib.sha256(fp_raw.encode("utf-8")).hexdigest()[:20]

    return {
        "systems": systems,
        "components": components,
        "componentsById": components_by_id,
        "searchIndex": search_index,
        "fingerprint": fingerprint,
    }


def _get_cached_state(library_dir: Optional[str] = None) -> Dict[str, Any]:
    target_dir = os.path.abspath(library_dir or DEFAULT_LIBRARY_DIR)
    sig = _directory_signature(target_dir)
    with _CACHE_LOCK:
        cached = _CACHE.get(target_dir)
        if cached is not None and cached[0] == sig:
            return cached[1]
    loaded = _load_library_uncached(target_dir, sig)
    with _CACHE_LOCK:
        _CACHE[target_dir] = (sig, loaded)
    return loaded


def reload_library(library_dir: Optional[str] = None) -> Dict[str, Any]:
    """Force reload of cached avionics library JSON files."""
    target_dir = os.path.abspath(library_dir or DEFAULT_LIBRARY_DIR)
    with _CACHE_LOCK:
        _CACHE.pop(target_dir, None)
    return _get_cached_state(target_dir)


def get_library_fingerprint(library_dir: Optional[str] = None) -> str:
    """Return a short content-change fingerprint for ETag generation."""
    return _get_cached_state(library_dir)["fingerprint"]


def list_systems(library_dir: Optional[str] = None) -> List[Dict[str, Any]]:
    """Return lightweight metadata dicts for all available avionics systems."""
    state = _get_cached_state(library_dir)
    return [dict(s) for s in state["systems"]]


def _strip_component_pins(comp: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(comp)
    out["connectors"] = [
        {k: v for k, v in conn.items() if k != "pins"}
        for conn in comp.get("connectors", [])
    ]
    return out


def _parse_system_filter(systems: Optional[Any]) -> Optional[set[str]]:
    if systems is None:
        return None
    if isinstance(systems, str):
        raw_items: Iterable[str] = systems.split(",")
    elif isinstance(systems, Sequence):
        raw_items = [str(item) for item in systems if isinstance(item, str)]
    else:
        return None
    cleaned = {item.strip().lower() for item in raw_items if item and item.strip()}
    return cleaned or None


def get_library(
    systems: Optional[Any] = None,
    query: str = "",
    include_secondary: bool = True,
    summary: bool = False,
    library_dir: Optional[str] = None,
) -> Dict[str, Any]:
    """Return full system metadata list plus filtered avionics components."""
    state = _get_cached_state(library_dir)
    sys_filter = _parse_system_filter(systems)
    raw_query = " ".join(str(query or "").strip().lower().split())
    terms = raw_query.split() if raw_query else []
    search_index = state["searchIndex"]

    if not terms:
        matched: List[Dict[str, Any]] = []
        for comp in state["components"]:
            if sys_filter is not None and comp["systemId"].lower() not in sys_filter:
                continue
            if not include_secondary and not comp["isMain"]:
                continue
            matched.append(_strip_component_pins(comp) if summary else copy.deepcopy(comp))
    else:
        scored: List[Tuple[int, Dict[str, Any]]] = []
        has_direct_match = False
        for comp in state["components"]:
            if sys_filter is not None and comp["systemId"].lower() not in sys_filter:
                continue
            if not include_secondary and not comp["isMain"]:
                continue
            fields = search_index.get(comp["id"])
            if not fields:
                continue
            score = _score_component_query(fields, raw_query, terms)
            if score <= 0:
                continue
            if score >= 700:
                has_direct_match = True
            scored.append((score, comp))
        if has_direct_match:
            scored = [(sc, c) for sc, c in scored if sc >= 500]
        scored.sort(key=lambda item: (-item[0], _natural_sort_key(item[1]["name"])))
        matched = [
            _strip_component_pins(comp) if summary else copy.deepcopy(comp)
            for _, comp in scored
        ]

    return {
        "systems": [dict(s) for s in state["systems"]],
        "components": matched,
    }


def get_component(component_id: str, library_dir: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """Return a single full component dict by ID, or None if not found."""
    clean_id = (component_id or "").strip()
    if not clean_id:
        return None
    state = _get_cached_state(library_dir)
    comp = state["componentsById"].get(clean_id)
    if comp is None:
        return None
    return copy.deepcopy(comp)


def validate_library_data(data: Any) -> List[str]:
    """Validate a parsed avionics library JSON payload against the v3.0 schema.

    Returns a list of human-readable validation error strings (empty list = valid).
    """
    errors: List[str] = []
    if not isinstance(data, dict):
        return ["Top-level library payload must be a JSON object."]

    system = data.get("system")
    if not isinstance(system, dict):
        errors.append("Missing or invalid 'system' object.")
        sys_id = ""
    else:
        for req_key in (
            "id",
            "name",
            "shortName",
            "manufacturer",
            "description",
            "color",
            "category",
            "manualTitle",
            "manualRevision",
        ):
            val = system.get(req_key)
            if not isinstance(val, str) or not val.strip():
                errors.append(f"system.{req_key} must be a non-empty string.")
        sys_id = str(system.get("id") or "").strip()
        sys_color = system.get("color")
        if isinstance(sys_color, str) and sys_color.strip() and not HEX_COLOR_RE.match(sys_color.strip()):
            errors.append(f"system.color '{sys_color}' is not a valid #RRGGBB hex color.")
        sys_cat = system.get("category")
        if isinstance(sys_cat, str) and sys_cat.strip() and sys_cat.strip() not in VALID_SYSTEM_CATEGORIES:
            errors.append(f"system.category '{sys_cat}' must be one of {sorted(VALID_SYSTEM_CATEGORIES)}.")

    components = data.get("components")
    if not isinstance(components, list) or not components:
        errors.append("'components' must be a non-empty array.")
        return errors

    seen_comp_ids: set[str] = set()
    for c_idx, comp in enumerate(components):
        c_prefix = f"components[{c_idx}]"
        if not isinstance(comp, dict):
            errors.append(f"{c_prefix} must be an object.")
            continue

        comp_id = comp.get("id")
        if not isinstance(comp_id, str) or not comp_id.strip():
            errors.append(f"{c_prefix}.id must be a non-empty string.")
        else:
            clean_cid = comp_id.strip()
            c_prefix = f"component '{clean_cid}'"
            if clean_cid in seen_comp_ids:
                errors.append(f"Duplicate component id '{clean_cid}'.")
            seen_comp_ids.add(clean_cid)

        for req_key in ("systemId", "name", "shortName", "subtitle", "category", "color", "description"):
            val = comp.get(req_key)
            if not isinstance(val, str) or not val.strip():
                errors.append(f"{c_prefix}.{req_key} must be a non-empty string.")

        if "manualRef" not in comp or not isinstance(comp.get("manualRef"), str):
            errors.append(f"{c_prefix}.manualRef must be a string.")

        if sys_id and isinstance(comp.get("systemId"), str) and comp["systemId"].strip() != sys_id:
            errors.append(f"{c_prefix}.systemId '{comp['systemId']}' does not match system.id '{sys_id}'.")

        if not isinstance(comp.get("isMain"), bool):
            errors.append(f"{c_prefix}.isMain must be a boolean.")

        comp_color = comp.get("color")
        if isinstance(comp_color, str) and comp_color.strip() and not HEX_COLOR_RE.match(comp_color.strip()):
            errors.append(f"{c_prefix}.color '{comp_color}' is not a valid #RRGGBB hex color.")

        connectors = comp.get("connectors")
        if not isinstance(connectors, list) or not connectors:
            errors.append(f"{c_prefix}.connectors must be a non-empty array.")
            continue

        seen_conn_ids: set[str] = set()
        for k_idx, conn in enumerate(connectors):
            k_prefix = f"{c_prefix}.connectors[{k_idx}]"
            if not isinstance(conn, dict):
                errors.append(f"{k_prefix} must be an object.")
                continue

            conn_id = conn.get("id")
            if not isinstance(conn_id, str) or not conn_id.strip():
                errors.append(f"{k_prefix}.id must be a non-empty string.")
            else:
                clean_kid = conn_id.strip()
                k_prefix = f"{c_prefix}.connector '{clean_kid}'"
                if clean_kid in seen_conn_ids:
                    errors.append(f"Duplicate connector id '{clean_kid}' in {c_prefix}.")
                seen_conn_ids.add(clean_kid)

            for req_key in ("label", "shortName", "presetId", "layout", "side"):
                val = conn.get(req_key)
                if not isinstance(val, str) or not val.strip():
                    errors.append(f"{k_prefix}.{req_key} must be a non-empty string.")

            layout = conn.get("layout")
            if isinstance(layout, str) and layout.strip() and layout.strip() not in VALID_CONNECTOR_LAYOUTS:
                errors.append(
                    f"{k_prefix}.layout '{layout}' must be one of {sorted(VALID_CONNECTOR_LAYOUTS)}."
                )

            gender = conn.get("gender", "")
            if not isinstance(gender, str) or gender.strip().lower() not in VALID_CONNECTOR_GENDERS:
                errors.append(
                    f"{k_prefix}.gender '{gender}' must be one of {sorted(VALID_CONNECTOR_GENDERS)}."
                )

            side = conn.get("side")
            if isinstance(side, str) and side.strip() and side.strip().lower() not in VALID_CONNECTOR_SIDES:
                errors.append(
                    f"{k_prefix}.side '{side}' must be one of {sorted(VALID_CONNECTOR_SIDES)}."
                )

            for opt_str_key in ("partNumber", "notes"):
                if opt_str_key in conn and not isinstance(conn.get(opt_str_key), str):
                    errors.append(f"{k_prefix}.{opt_str_key} must be a string.")

            pins = conn.get("pins")
            if not isinstance(pins, list) or not pins:
                errors.append(f"{k_prefix}.pins must be a non-empty array.")
                continue

            seen_pin_nums: set[str] = set()
            pin_nums: List[str] = []
            for p_idx, pin in enumerate(pins):
                p_prefix = f"{k_prefix}.pins[{p_idx}]"
                if not isinstance(pin, dict):
                    errors.append(f"{p_prefix} must be an object.")
                    continue

                p_num = pin.get("number")
                if not isinstance(p_num, str) or not p_num.strip():
                    errors.append(f"{p_prefix}.number must be a non-empty string.")
                else:
                    clean_pnum = p_num.strip()
                    pin_nums.append(clean_pnum)
                    if clean_pnum in seen_pin_nums:
                        errors.append(f"Duplicate pin number '{clean_pnum}' in {k_prefix}.")
                    seen_pin_nums.add(clean_pnum)

                for str_field in ("label", "awg", "breaker", "color", "stripeColor", "colorName", "notes"):
                    if str_field in pin and not isinstance(pin.get(str_field), str):
                        errors.append(f"{p_prefix}.{str_field} must be a string.")
                if not isinstance(pin.get("label"), str) or not pin.get("label", "").strip():
                    errors.append(f"{p_prefix}.label must be a non-empty string.")

                p_color = pin.get("color", "")
                p_stripe = pin.get("stripeColor", "")
                p_color_name = pin.get("colorName", "")
                if isinstance(p_color, str) and p_color.strip():
                    if not HEX_COLOR_RE.match(p_color.strip()):
                        errors.append(f"{p_prefix}.color '{p_color}' is not a valid #RRGGBB hex color.")
                    if not isinstance(p_color_name, str) or not p_color_name.strip():
                        errors.append(f"{p_prefix}.colorName must be set when color is specified.")
                if isinstance(p_stripe, str) and p_stripe.strip():
                    if not HEX_COLOR_RE.match(p_stripe.strip()):
                        errors.append(f"{p_prefix}.stripeColor '{p_stripe}' is not a valid #RRGGBB hex color.")
                    if not isinstance(p_color, str) or not p_color.strip():
                        errors.append(f"{p_prefix}.stripeColor cannot be set without color.")

            if pin_nums and all(n.isdigit() for n in pin_nums):
                ints = [int(n) for n in pin_nums]
                expected = list(range(1, len(ints) + 1))
                if ints != expected:
                    errors.append(
                        f"{k_prefix} numeric pins are not sequential 1..{len(ints)} (got {ints[:5]}...{ints[-3:] if len(ints) > 5 else ''})."
                    )

    return errors
