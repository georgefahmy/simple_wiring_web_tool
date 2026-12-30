"""Manual-verified Auto-Wire planning engine for Simple Wiring v3.0.

Generates previewable, deterministic wiring plans for avionics components placed
on a schematic sheet across Dynon SkyView HDX, Garmin G3X / G3X Touch, Garmin
AXIS, and Garmin G5 (including mixed panels such as G3X + G5 or HDX + G5).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from avionics_library import get_library
from avionics_library.autowire_extended import (
    plan_afs_efis,
    plan_elts,
    plan_experimental_accessories,
    plan_grt_avionics,
    plan_ignition_efi,
    plan_kanardia,
    plan_mgl_iefis,
    plan_power_trim,
    plan_ps_engineering_and_navigators,
    plan_uavionix_trig,
)

# ---------------------------------------------------------------------------
# Color & wire defaults
# ---------------------------------------------------------------------------
COLOR_DEFAULT = "#334155"
COLOR_RED = "#ef4444"
COLOR_BLACK = "#1e293b"
COLOR_WHITE = "#94a3b8"
COLOR_BLUE = "#2563eb"
COLOR_GREEN = "#16a34a"
COLOR_YELLOW = "#eab308"
COLOR_ORANGE = "#f97316"
COLOR_PURPLE = "#9333ea"
COLOR_BROWN = "#92400e"
COLOR_GRAY = "#64748b"

# ---------------------------------------------------------------------------
# Verified Garmin CAN Bus Specs (G3X + AXIS + G5 unified CAN domain)
# ---------------------------------------------------------------------------
# Each entry:
#   conn: connector id carrying CAN Hi/Lo
#   hi, lo: pin numbers (strings)
#   term: None OR (term_conn_id, pin_a, pin_b) for built-in 120-ohm jumper
#   role: "end_preferred" | "external_term_ok" | "middle_only"
#   awg: default CAN wire gauge
CAN_SPECS: Dict[str, Dict[str, Any]] = {
    # --- Garmin G3X Touch / G3X (190-01115-01 Rev. BA) ---
    "g3x-gdu-460-465": {"conn": "p4602", "hi": "46", "lo": "45", "term": ("p4602", "28", "45"), "role": "end_preferred", "awg": "22"},
    "g3x-gdu-450-455": {"conn": "p4502", "hi": "46", "lo": "45", "term": ("p4502", "28", "45"), "role": "end_preferred", "awg": "22"},
    "g3x-gdu-470": {"conn": "p4702", "hi": "46", "lo": "45", "term": ("p4702", "28", "45"), "role": "end_preferred", "awg": "22"},
    "g3x-gdu-370-375": {"conn": "j3701", "hi": "46", "lo": "45", "term": ("j3701", "28", "45"), "role": "end_preferred", "awg": "22"},
    "g3x-gsu-73": {"conn": "j731", "hi": "7", "lo": "8", "term": ("j731", "29", "8"), "role": "end_preferred", "awg": "22"},
    "g3x-gad-27": {"conn": "j271", "hi": "1", "lo": "2", "term": ("j271", "3", "2"), "role": "end_preferred", "awg": "22"},
    "g3x-gha-15": {"conn": "j2001", "hi": "8", "lo": "7", "term": ("j2001", "18", "7"), "role": "end_preferred", "awg": "22"},
    "g3x-gmc-507": {"conn": "j7001", "hi": "3", "lo": "4", "term": ("j7001", "8", "6"), "role": "end_preferred", "awg": "22"},
    "g3x-gsa-28": {"conn": "j281", "hi": "1", "lo": "2", "term": ("j281", "3", "4"), "role": "end_preferred", "awg": "22"},
    "g3x-gtr-20": {"conn": "j2001", "hi": "7", "lo": "6", "term": ("j2001", "26", "25"), "role": "end_preferred", "awg": "22"},
    "g3x-gtr-200": {"conn": "j2001", "hi": "7", "lo": "6", "term": ("j2001", "26", "25"), "role": "end_preferred", "awg": "22"},
    "g3x-gtr-205x-205xr": {"conn": "j1", "hi": "45", "lo": "44", "term": ("j1", "48", "47"), "role": "end_preferred", "awg": "22"},
    "g3x-gad-29": {"conn": "j291", "hi": "1", "lo": "2", "term": ("j292", "9", "21"), "role": "end_preferred", "awg": "22"},
    "g3x-gsu-25": {"conn": "j251", "hi": "1", "lo": "2", "term": None, "role": "external_term_ok", "awg": "22"},
    "g3x-gea-24": {"conn": "j241", "hi": "1", "lo": "2", "term": None, "role": "external_term_ok", "awg": "22"},
    "g3x-gmu-11": {"conn": "j111", "hi": "1", "lo": "2", "term": None, "role": "external_term_ok", "awg": "22"},
    "g3x-gps-20a": {"conn": "j201", "hi": "1", "lo": "2", "term": None, "role": "external_term_ok", "awg": "22"},
    "g3x-gma-240-245": {"conn": "p2401", "hi": "36", "lo": "37", "term": None, "role": "external_term_ok", "awg": "22"},
    "g3x-gi-260": {"conn": "pigtail", "hi": "3", "lo": "4", "term": None, "role": "middle_only", "awg": "22"},
    # --- Garmin AXIS (190-03123-20 Rev. 5) ---
    "axis-gdu-116nc": {"conn": "j1012", "hi": "46", "lo": "45", "term": ("j1012", "28", "45"), "role": "end_preferred", "awg": "22"},
    "axis-gdu-116c": {"conn": "j1012", "hi": "46", "lo": "45", "term": ("j1012", "28", "45"), "role": "end_preferred", "awg": "22"},
    "axis-gdu-116bx": {"conn": "j1012", "hi": "46", "lo": "45", "term": ("j1012", "28", "45"), "role": "end_preferred", "awg": "22"},
    "axis-gdu-80": {"conn": "j802", "hi": "46", "lo": "45", "term": ("j802", "28", "45"), "role": "end_preferred", "awg": "22"},
    "axis-gad-27": {"conn": "j271", "hi": "1", "lo": "2", "term": ("j271", "3", "2"), "role": "end_preferred", "awg": "22"},
    "axis-gha-15": {"conn": "j2001", "hi": "8", "lo": "7", "term": ("j2001", "18", "7"), "role": "end_preferred", "awg": "22"},
    "axis-gmc-507": {"conn": "j5701", "hi": "3", "lo": "4", "term": ("j5701", "8", "6"), "role": "end_preferred", "awg": "22"},
    "axis-gsa-28": {"conn": "j281", "hi": "1", "lo": "2", "term": ("j281", "3", "4"), "role": "end_preferred", "awg": "22"},
    "axis-gtr-20": {"conn": "j2001", "hi": "7", "lo": "6", "term": ("j2001", "26", "25"), "role": "end_preferred", "awg": "22"},
    "axis-gtr-205r": {"conn": "p1", "hi": "45", "lo": "44", "term": ("p1", "48", "47"), "role": "end_preferred", "awg": "22"},
    "axis-gad-29": {"conn": "j291", "hi": "1", "lo": "2", "term": ("j292", "9", "21"), "role": "end_preferred", "awg": "22"},
    "axis-gsu-25": {"conn": "j251", "hi": "1", "lo": "2", "term": None, "role": "external_term_ok", "awg": "22"},
    "axis-gea-24": {"conn": "j241", "hi": "1", "lo": "2", "term": None, "role": "external_term_ok", "awg": "22"},
    "axis-gmu-11": {"conn": "j111", "hi": "1", "lo": "2", "term": None, "role": "external_term_ok", "awg": "22"},
    "axis-gi-260": {"conn": "pigtail", "hi": "3", "lo": "4", "term": None, "role": "middle_only", "awg": "22"},
    # --- Garmin G5 (190-01112-10 Rev. 28 & 190-02072-01 Rev. 12 Experimental) ---
    "g5-gad29b": {"conn": "j291", "hi": "1", "lo": "2", "term": ("j292", "9", "21"), "role": "end_preferred", "awg": "24"},
    "g5-gmc-507": {"conn": "j7001", "hi": "3", "lo": "4", "term": ("j7001", "8", "6"), "role": "end_preferred", "awg": "22"},
    "g5-gsa-28": {"conn": "j281", "hi": "1", "lo": "2", "term": ("j281", "3", "4"), "role": "end_preferred", "awg": "22"},
    "g5-efi": {"conn": "j51", "hi": "1", "lo": "2", "term": None, "role": "external_term_ok", "awg": "24"},
    "g5-gmu11": {"conn": "j111", "hi": "1", "lo": "2", "term": None, "role": "external_term_ok", "awg": "24"},
    "g5-gad13": {"conn": "j131", "hi": "1", "lo": "2", "term": None, "role": "external_term_ok", "awg": "24"},
    # --- Garmin GI 275 (190-02246-11 Rev. 1) ---
    "nav-gi-275": {"conn": "j2752", "hi": "31", "lo": "12", "term": ("j2752", "51", "70"), "role": "end_preferred", "awg": "22"},
}

# ---------------------------------------------------------------------------
# Verified Dynon SkyView Network (SV-NET) Specs (101320-049 Rev. AX)
# ---------------------------------------------------------------------------
SVNET_HUB_PORTS: Dict[str, List[str]] = {
    "dynon-sv-net-hub": ["port-1", "port-2", "port-3", "port-4", "port-5"],
    "dynon-sv-net-spl": ["in-d9m", "out-a-d9f", "out-b-d9f"],
    "acm-ecb": ["sv-net-1", "sv-net-2", "sv-net-3", "sv-net-4"],
    "acm-fused": ["sv-net-1", "sv-net-2", "sv-net-3", "sv-net-4"],
    "acm-sv-net-spl": ["in-d9m", "out-a-d9f", "out-b-d9f"],
    "afsefis-sv-net-hub": ["port-1", "port-2", "port-3", "port-4", "port-5"],
}

VPX_UNIT_IDS = frozenset({"vp-x-pro", "vp-x-sport"})
ACM_MAIN_IDS = frozenset({"acm-ecb", "acm-fused"})

# Cross-system SkyView twin LRU sets (Dynon HDX <-> AFS EFIS identical hardware)
SV_EMS_220_IDS = frozenset({"dynon-sv-ems-220", "afsefis-sv-ems-220"})
SV_EMS_221_IDS = frozenset({"dynon-sv-ems-221", "afsefis-sv-ems-221"})
SV_EMS_ALL_IDS = SV_EMS_220_IDS | SV_EMS_221_IDS
SV_ADAHRS_IDS = frozenset({"dynon-sv-adahrs-200", "afsefis-sv-adahrs-200"})
SV_MAG_IDS = frozenset({"dynon-sv-mag-236", "afsefis-sv-mag-236"})
SV_AP_PANEL_IDS = frozenset({"dynon-sv-ap-panel", "afsefis-sv-ap-panel"})
SV_COM_PANEL_IDS = frozenset({"dynon-sv-com-panel", "afsefis-sv-com-panel"})
SV_AP_SERVO_IDS = frozenset({"dynon-sv-ap-servo", "afsefis-sv-ap-servo"})
SV_XPNDR_IDS = frozenset({"dynon-sv-xpndr-261-262-263", "afsefis-sv-xpndr-261"})
SV_ADSB_IDS = frozenset({"dynon-sv-adsb-472", "afsefis-sv-adsb-472"})
SV_GPS_PIGTAIL_IDS = frozenset({"dynon-sv-gps-2020", "dynon-sv-gps-250", "afsefis-af-gps"})
SV_INTERCOM_IDS = frozenset({"dynon-sv-intercom-2s", "afsefis-sv-intercom-2s"})
SV_ARINC_IDS = frozenset({"dynon-sv-arinc-429", "afsefis-sv-arinc-429"})

SVNET_LRU_PORTS: Dict[str, Tuple[List[str], Tuple[str, ...]]] = {
    "dynon-sv-hdx1100": (["sv-net-1", "sv-net-2"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "dynon-sv-hdx800": (["sv-net-1", "sv-net-2"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "dynon-sv-hdx1200": (["sv-net-1", "sv-net-2"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "dynon-sv-d1000t": (["sv-net-1", "sv-net-2"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "dynon-sv-d700": (["sv-net-1", "sv-net-2"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "dynon-sv-d900-d600": (["sv-net-1", "sv-net-2"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "dynon-sv-ap-panel": (["sv-net-1", "sv-net-2"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "dynon-sv-knob-panel": (["sv-net-1", "sv-net-2"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "dynon-sv-com-panel": (["sv-net-1", "sv-net-2"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "dynon-sv-adahrs-200": (["sv-net"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "dynon-sv-mag-236": (["sv-net"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "dynon-sv-ems-220": (["sv-net"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "dynon-sv-ems-221": (["sv-net"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "dynon-sv-arinc-429": (["sv-net"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    # CRITICAL: SV-AP-SERVO connects ONLY data pins 1, 4, 6, 8 to SV-NET (never 2,3,5,7,9!)
    "dynon-sv-ap-servo": (["sv-net-servo"], ("1", "4", "6", "8")),
    # AFS Advanced-SV compatible SV-NET LRUs
    "afsefis-sv-ap-panel": (["sv-net-1", "sv-net-2"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "afsefis-sv-com-panel": (["sv-net-1", "sv-net-2"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "afsefis-sv-adahrs-200": (["sv-net"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "afsefis-sv-mag-236": (["sv-net"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "afsefis-sv-ems-220": (["sv-net"], ("1", "2", "3", "4", "6", "7", "8", "9")),
    "afsefis-sv-ems-221": (["sv-net"], ("1", "2", "3", "4", "6", "7", "8", "9")),
    "afsefis-sv-arinc-429": (["sv-net"], ("1", "2", "3", "4", "5", "6", "7", "8", "9")),
    "afsefis-sv-ap-servo": (["sv-net-servo"], ("1", "4", "6", "8")),
}

HDX_DISPLAY_IDS = frozenset({
    "dynon-sv-hdx1100", "dynon-sv-hdx800", "dynon-sv-hdx1200",
    "dynon-sv-d1000t", "dynon-sv-d700", "dynon-sv-d900-d600",
})
G3X_GDU_4XX_CONNS: Dict[str, Tuple[str, str]] = {
    # comp_id -> (main_pX02, rear_pX01)
    "g3x-gdu-460-465": ("p4602", "p4601"),
    "g3x-gdu-450-455": ("p4502", "p4501"),
    "g3x-gdu-470": ("p4702", "p4701"),
}
G3X_GDU_ALL_MAIN_CONNS: Dict[str, str] = {
    "g3x-gdu-460-465": "p4602",
    "g3x-gdu-450-455": "p4502",
    "g3x-gdu-470": "p4702",
    "g3x-gdu-370-375": "j3701",
}
AXIS_GDU_MAIN_CONNS: Dict[str, Tuple[str, str, Optional[str]]] = {
    # comp_id -> (main_j1012/j802, rear_j1011/j801, aux_j1013_or_None)
    "axis-gdu-116nc": ("j1012", "j1011", "j1013"),
    "axis-gdu-116c": ("j1012", "j1011", "j1013"),
    "axis-gdu-116bx": ("j1012", "j1011", None),
    "axis-gdu-80": ("j802", "j801", None),
}

# GDU RS-232 ports: list of (port_name, conn_id, tx_pin, rx_pin, gnd_pin)
G3X_4XX_RS232_PORTS = [
    ("RS-232 1", "48", "47", "27"),
    ("RS-232 2", "30", "14", "34"),
    ("RS-232 3", "13", "29", "35"),
    ("RS-232 4", "40", "23", "36"),
    ("RS-232 5", "41", "24", "37"),
]
G3X_37X_RS232_PORTS = G3X_4XX_RS232_PORTS[:3]
AXIS_MAIN_RS232_PORTS = [
    ("RS-232 1", "48", "47", "34"),
    ("RS-232 2", "30", "14", "35"),
    ("RS-232 3", "13", "29", "36"),
    ("RS-232 4", "40", "23", "37"),
    ("RS-232 5", "41", "24", "44"),
]

# AXIS HSDB ports: list of (port_name, conn_id, tx_a, tx_b, rx_a, rx_b)
AXIS_HSDB_MAIN_PORTS = [
    ("HSDB 1", "3", "2", "20", "19"),
    ("HSDB 2", "5", "4", "7", "6"),
    ("HSDB 3", "22", "21", "39", "38"),
]

# HDX D37 Serial ports 1-4: (port_num, rx_pin, tx_pin)
HDX_SERIAL_1_TO_4 = [
    (1, "3", "4"),
    (2, "5", "6"),
    (3, "7", "8"),
    (4, "9", "10"),
]


# ---------------------------------------------------------------------------
# Data structures
# ---------------------------------------------------------------------------
@dataclass
class ResolvedPin:
    box_id: str
    box_label: str
    conn_id: str
    conn_label: str
    pin_id: str
    number: str
    label: str
    color: str = ""
    stripe_color: str = ""
    awg: str = ""

    @property
    def key(self) -> Tuple[str, str, str]:
        return (self.box_id, self.conn_id, self.pin_id)


@dataclass
class ResolvedConnector:
    conn_id: str
    lib_conn_id: str
    label: str
    pins_by_num: Dict[str, ResolvedPin] = field(default_factory=dict)


@dataclass
class ResolvedBox:
    box_id: str
    label: str
    x: float
    y: float
    comp_id: str
    system_id: str
    connectors: Dict[str, ResolvedConnector] = field(default_factory=dict)

    def pin(self, lib_conn_id: str, pin_num: str) -> Optional[ResolvedPin]:
        rc = self.connectors.get(lib_conn_id)
        if rc is None:
            return None
        return rc.pins_by_num.get(str(pin_num))


def _norm_token(text: Any) -> str:
    return re.sub(r"[^a-z0-9]+", "", str(text or "").lower())


def _extract_wire_endpoint(ep: Any) -> Optional[Tuple[str, str, str]]:
    if not isinstance(ep, dict):
        return None
    kind = str(ep.get("kind") or ep.get("type") or "").strip().lower()
    if kind and kind != "pin":
        return None
    box_id = str(ep.get("boxId") or "").strip()
    conn_id = str(ep.get("connId") or ep.get("connectorId") or "").strip()
    pin_id = str(ep.get("pinId") or "").strip()
    if not (box_id and conn_id and pin_id):
        return None
    return (box_id, conn_id, pin_id)


def _match_library_component(
    box: Dict[str, Any],
    comps_by_id: Dict[str, Dict[str, Any]],
    all_comps: List[Dict[str, Any]],
) -> Optional[Dict[str, Any]]:
    explicit_id = str(box.get("libraryComponentId") or "").strip()
    if explicit_id and explicit_id in comps_by_id:
        return comps_by_id[explicit_id]

    box_label_norm = _norm_token(box.get("label"))
    box_sub_norm = _norm_token(box.get("subtitle"))
    if not box_label_norm:
        return None

    box_conns = box.get("connectors") if isinstance(box.get("connectors"), list) else []
    box_pin_counts = sorted(
        len(c.get("pins") or []) for c in box_conns if isinstance(c, dict)
    )
    box_conn_norms = {
        _norm_token(c.get("shortName") or c.get("label"))
        for c in box_conns
        if isinstance(c, dict)
    }

    best: Optional[Dict[str, Any]] = None
    best_score = 0
    for comp in all_comps:
        score = 0
        c_short = _norm_token(comp.get("shortName"))
        c_name = _norm_token(comp.get("name"))
        c_sub = _norm_token(comp.get("subtitle"))
        if box_label_norm == c_short or box_label_norm == c_name:
            score += 100
        elif c_short and (box_label_norm.startswith(c_short) or c_short.startswith(box_label_norm)):
            if min(len(box_label_norm), len(c_short)) >= 4:
                score += 60
        else:
            continue

        if box_sub_norm and c_sub and box_sub_norm == c_sub:
            score += 20

        lib_conns = comp.get("connectors") or []
        lib_pin_counts = sorted(len(c.get("pins") or []) for c in lib_conns)
        if box_pin_counts and box_pin_counts == lib_pin_counts:
            score += 30
        lib_conn_norms = {_norm_token(c.get("shortName") or c.get("label")) for c in lib_conns}
        overlap = len(box_conn_norms & lib_conn_norms)
        score += overlap * 10

        # Prefer exact system match if box stamped librarySystemId
        box_sys = str(box.get("librarySystemId") or "").strip()
        if box_sys and box_sys == comp.get("systemId"):
            score += 25

        if score > best_score:
            best_score = score
            best = comp

    return best if best_score >= 60 else None


def _resolve_box(box: Dict[str, Any], lib_comp: Dict[str, Any]) -> ResolvedBox:
    box_id = str(box.get("id") or "")
    box_label = str(box.get("label") or lib_comp.get("shortName") or lib_comp.get("name") or box_id)
    try:
        bx = float(box.get("x") or 0)
    except (TypeError, ValueError):
        bx = 0.0
    try:
        by = float(box.get("y") or 0)
    except (TypeError, ValueError):
        by = 0.0

    raw_conns = [c for c in (box.get("connectors") or []) if isinstance(c, dict)]
    lib_conns = [c for c in (lib_comp.get("connectors") or []) if isinstance(c, dict)]
    used_raw_indices: Set[int] = set()
    resolved_conns: Dict[str, ResolvedConnector] = {}

    # Pass 1: exact libraryConnectorId match
    for lconn in lib_conns:
        lcid = str(lconn.get("id") or "")
        for idx, rconn in enumerate(raw_conns):
            if idx in used_raw_indices:
                continue
            if str(rconn.get("libraryConnectorId") or "").strip() == lcid:
                used_raw_indices.add(idx)
                resolved_conns[lcid] = _build_resolved_connector(box_id, box_label, rconn, lconn)
                break

    # Pass 2: label/shortName + pin count match
    for lconn in lib_conns:
        lcid = str(lconn.get("id") or "")
        if lcid in resolved_conns:
            continue
        l_label_norm = _norm_token(lconn.get("label"))
        l_short_norm = _norm_token(lconn.get("shortName"))
        l_id_norm = _norm_token(lcid)
        l_pcount = len(lconn.get("pins") or [])

        best_idx = -1
        best_score = 0
        for idx, rconn in enumerate(raw_conns):
            if idx in used_raw_indices:
                continue
            r_label_norm = _norm_token(rconn.get("label"))
            r_short_norm = _norm_token(rconn.get("shortName"))
            r_pcount = len(rconn.get("pins") or [])
            score = 0
            if r_label_norm and (r_label_norm == l_label_norm or r_label_norm == l_short_norm):
                score += 60
            elif r_short_norm and (r_short_norm == l_short_norm or r_short_norm == l_label_norm):
                score += 55
            elif r_label_norm and l_short_norm and (l_short_norm in r_label_norm or r_label_norm in l_label_norm):
                score += 35
            elif r_label_norm and l_id_norm and l_id_norm in r_label_norm:
                score += 25
            if r_pcount == l_pcount:
                score += 20
            if score > best_score:
                best_score = score
                best_idx = idx
        if best_idx >= 0 and best_score >= 35:
            used_raw_indices.add(best_idx)
            resolved_conns[lcid] = _build_resolved_connector(box_id, box_label, raw_conns[best_idx], lconn)

    # Pass 3: positional fallback for single-connector or identical-count unmatched connectors
    for lconn in lib_conns:
        lcid = str(lconn.get("id") or "")
        if lcid in resolved_conns:
            continue
        l_pcount = len(lconn.get("pins") or [])
        for idx, rconn in enumerate(raw_conns):
            if idx in used_raw_indices:
                continue
            if len(rconn.get("pins") or []) == l_pcount:
                used_raw_indices.add(idx)
                resolved_conns[lcid] = _build_resolved_connector(box_id, box_label, rconn, lconn)
                break

    return ResolvedBox(
        box_id=box_id,
        label=box_label,
        x=bx,
        y=by,
        comp_id=str(lib_comp.get("id") or ""),
        system_id=str(lib_comp.get("systemId") or ""),
        connectors=resolved_conns,
    )


def _build_resolved_connector(
    box_id: str,
    box_label: str,
    rconn: Dict[str, Any],
    lconn: Dict[str, Any],
) -> ResolvedConnector:
    conn_id = str(rconn.get("id") or "")
    conn_label = str(rconn.get("label") or lconn.get("shortName") or lconn.get("label") or conn_id)
    lpins_by_num = {
        str(lp.get("number") or "").strip(): lp
        for lp in (lconn.get("pins") or [])
        if isinstance(lp, dict)
    }
    pins_by_num: Dict[str, ResolvedPin] = {}
    for idx, rpin in enumerate(rconn.get("pins") or [], start=1):
        if not isinstance(rpin, dict):
            continue
        num = str(rpin.get("number") if rpin.get("number") is not None else idx).strip()
        pid = str(rpin.get("id") or "").strip()
        if not pid or not num:
            continue
        lpin = lpins_by_num.get(num, {})
        color = str(rpin.get("color") or lpin.get("color") or "").strip().lower()
        stripe = str(rpin.get("stripeColor") or lpin.get("stripeColor") or "").strip().lower() if color else ""
        awg = str(rpin.get("awg") or lpin.get("awg") or "").strip()
        label = str(rpin.get("label") or lpin.get("label") or f"Pin {num}").strip()
        pins_by_num[num] = ResolvedPin(
            box_id=box_id,
            box_label=box_label,
            conn_id=conn_id,
            conn_label=conn_label,
            pin_id=pid,
            number=num,
            label=label,
            color=color,
            stripe_color=stripe,
            awg=awg,
        )
    return ResolvedConnector(
        conn_id=conn_id,
        lib_conn_id=str(lconn.get("id") or ""),
        label=conn_label,
        pins_by_num=pins_by_num,
    )


# ---------------------------------------------------------------------------
# Plan builder & wire deduplication
# ---------------------------------------------------------------------------
class _PlanBuilder:
    def __init__(
        self,
        existing_wired_pins: Set[Tuple[str, str, str]],
        existing_edges: Set[frozenset[Tuple[str, str, str]]],
        skip_wired_pins: bool,
    ) -> None:
        self.skip_wired_pins = skip_wired_pins
        self.existing_wired_pins: Set[Tuple[str, str, str]] = set(existing_wired_pins)
        self.existing_edges: Set[frozenset[Tuple[str, str, str]]] = set(existing_edges)
        self.occupied_pins: Set[Tuple[str, str, str]] = set(existing_wired_pins)
        self.planned_edges: Set[frozenset[Tuple[str, str, str]]] = set(existing_edges)
        self.groups: List[Dict[str, Any]] = []
        self.topologies: List[Dict[str, Any]] = []
        self.advisories: List[Dict[str, str]] = []
        self._advisory_seen: Set[Tuple[str, str]] = set()
        self.skipped_existing = 0
        self._group_seq = 0

    def add_advisory(self, level: str, message: str) -> None:
        key = (level, message)
        if key in self._advisory_seen:
            return
        self._advisory_seen.add(key)
        self.advisories.append({"level": level, "message": message})

    def is_pin_free(self, pin: Optional[ResolvedPin]) -> bool:
        if pin is None:
            return False
        if not self.skip_wired_pins:
            return True
        return pin.key not in self.occupied_pins

    def add_wire(
        self,
        wires_out: List[Dict[str, Any]],
        src: Optional[ResolvedPin],
        dst: Optional[ResolvedPin],
        *,
        label: str = "",
        color: Optional[str] = None,
        stripe_color: Optional[str] = None,
        awg: str = "",
        shielded: bool = False,
        notes: str = "",
        allow_shared_src: bool = False,
        allow_shared_dst: bool = False,
    ) -> Optional[int]:
        if src is None or dst is None or src.key == dst.key:
            return None
        edge = frozenset((src.key, dst.key))
        if edge in self.planned_edges:
            self.skipped_existing += 1
            return None
        if self.skip_wired_pins:
            if not allow_shared_src and src.key in self.occupied_pins:
                self.skipped_existing += 1
                return None
            if not allow_shared_dst and dst.key in self.occupied_pins:
                self.skipped_existing += 1
                return None

        resolved_color = (color or "").strip().lower()
        resolved_stripe = (stripe_color or "").strip().lower() if resolved_color else ""
        if not resolved_color:
            if src.color:
                resolved_color = src.color
                resolved_stripe = src.stripe_color
            elif dst.color:
                resolved_color = dst.color
                resolved_stripe = dst.stripe_color
            else:
                resolved_color = COLOR_DEFAULT
                resolved_stripe = ""

        resolved_awg = (awg or src.awg or dst.awg or "22").strip()
        resolved_label = (label or src.label or dst.label).strip()

        wire_dict = {
            "fromBoxId": src.box_id,
            "fromConnId": src.conn_id,
            "fromPinId": src.pin_id,
            "fromBoxLabel": src.box_label,
            "fromConnLabel": src.conn_label,
            "fromPinNumber": src.number,
            "fromPinLabel": src.label,
            "toBoxId": dst.box_id,
            "toConnId": dst.conn_id,
            "toPinId": dst.pin_id,
            "toBoxLabel": dst.box_label,
            "toConnLabel": dst.conn_label,
            "toPinNumber": dst.number,
            "toPinLabel": dst.label,
            "label": resolved_label,
            "color": resolved_color,
            "stripeColor": resolved_stripe,
            "awg": resolved_awg,
            "shielded": bool(shielded),
            "notes": notes.strip(),
        }
        idx = len(wires_out)
        wires_out.append(wire_dict)
        self.planned_edges.add(edge)
        self.occupied_pins.add(src.key)
        self.occupied_pins.add(dst.key)
        return idx

    def commit_group(
        self,
        *,
        group_id: Optional[str] = None,
        category: str,
        title: str,
        subtitle: str,
        summary: str = "",
        wires: List[Dict[str, Any]],
        wire_groups: Optional[List[Dict[str, Any]]] = None,
        default_selected: bool = True,
    ) -> bool:
        if not wires:
            return False
        self._group_seq += 1
        gid = group_id or f"grp-{category}-{self._group_seq}"
        clean_wgroups = [
            wg for wg in (wire_groups or []) if isinstance(wg.get("wireIndices"), list) and len(wg["wireIndices"]) >= 2
        ]
        self.groups.append(
            {
                "id": gid,
                "category": category,
                "title": title,
                "subtitle": subtitle,
                "summary": summary or subtitle,
                "defaultSelected": bool(default_selected),
                "wires": wires,
                "wireGroups": clean_wgroups,
            }
        )
        return True


# ---------------------------------------------------------------------------
# Subsystem planners
# ---------------------------------------------------------------------------
def _plan_garmin_can_bus(
    builder: _PlanBuilder,
    rboxes: List[ResolvedBox],
    lpm_by_g5: Dict[str, ResolvedBox],
    gtr205r_using_hsdb: Set[str],
) -> None:
    ext_terminators = [b for b in rboxes if b.comp_id == "g5-can-terminator"]
    used_ext_terms: Set[str] = set()

    # Collect CAN-capable nodes
    nodes: List[Dict[str, Any]] = []
    for box in rboxes:
        if box.comp_id not in CAN_SPECS:
            continue
        if box.comp_id == "axis-gtr-205r" and box.box_id in gtr205r_using_hsdb:
            # Per AXIS Fig B-2.6, GTR 205R uses HSDB OR CAN (not both)
            continue
        spec = CAN_SPECS[box.comp_id]
        # If this g5-efi has an inline LPM, CAN backbone connects to the LPM harness leads!
        if box.comp_id == "g5-efi" and box.box_id in lpm_by_g5:
            lpm = lpm_by_g5[box.box_id]
            hi_pin = lpm.pin("harness-leads", "1")
            lo_pin = lpm.pin("harness-leads", "2")
            conn_label = "LPM Harness"
        else:
            hi_pin = box.pin(spec["conn"], spec["hi"])
            lo_pin = box.pin(spec["conn"], spec["lo"])
            rc = box.connectors.get(spec["conn"])
            conn_label = rc.label if rc else spec["conn"]
        if hi_pin is None or lo_pin is None:
            continue

        term_pins: Optional[Tuple[ResolvedPin, ResolvedPin]] = None
        if spec["term"] is not None:
            t_conn, t_a, t_b = spec["term"]
            pa = box.pin(t_conn, t_a)
            pb = box.pin(t_conn, t_b)
            if pa is not None and pb is not None:
                term_pins = (pa, pb)

        nodes.append(
            {
                "box": box,
                "hi": hi_pin,
                "lo": lo_pin,
                "conn_label": conn_label,
                "role": spec["role"],
                "awg": spec["awg"],
                "term_pins": term_pins,
            }
        )

    if len(nodes) < 2:
        return

    # Sort spatially left-to-right, top-to-bottom
    nodes.sort(key=lambda n: (n["box"].x, n["box"].y, n["box"].label.lower(), n["box"].box_id))

    # Arrange linear daisy chain:
    # - Prefer built-in termination ("end_preferred") nodes at BOTH physical ends.
    # - Never place "middle_only" (GI 260) at an end when >=3 nodes exist.
    end_pref = [n for n in nodes if n["role"] == "end_preferred"]
    ext_ok = [n for n in nodes if n["role"] == "external_term_ok"]

    start_node: Optional[Dict[str, Any]] = None
    end_node: Optional[Dict[str, Any]] = None

    if len(end_pref) >= 2:
        start_node = end_pref[0]
        end_node = end_pref[-1]
    elif len(end_pref) == 1:
        sole_pref = end_pref[0]
        other_candidates = [n for n in ext_ok if n is not sole_pref]
        if other_candidates:
            # Place sole_pref at whichever spatial side it is closer to
            if sole_pref["box"].x <= other_candidates[-1]["box"].x:
                start_node = sole_pref
                end_node = other_candidates[-1]
            else:
                start_node = other_candidates[0]
                end_node = sole_pref
        else:
            start_node = sole_pref
            end_node = [n for n in nodes if n is not sole_pref][-1]
    else:
        if len(ext_ok) >= 2:
            start_node = ext_ok[0]
            end_node = ext_ok[-1]
        elif len(ext_ok) == 1:
            start_node = ext_ok[0]
            end_node = [n for n in nodes if n is not start_node][-1]
        else:
            start_node = nodes[0]
            end_node = nodes[-1]

    middle_nodes = [n for n in nodes if n is not start_node and n is not end_node]
    chain = [start_node, *middle_nodes, end_node]

    wires: List[Dict[str, Any]] = []
    wire_groups: List[Dict[str, Any]] = []

    # 1. Connect linear daisy-chain backbone hops
    for idx in range(len(chain) - 1):
        a = chain[idx]
        b = chain[idx + 1]
        hop_awg = "24" if (a["awg"] == "24" and b["awg"] == "24") else "22"
        w_hi = builder.add_wire(
            wires,
            a["hi"],
            b["hi"],
            label="CAN Hi",
            color=COLOR_WHITE,
            stripe_color=COLOR_BLUE,
            awg=hop_awg,
            shielded=True,
            notes="Garmin CAN Bus backbone (linear daisy-chain, shielded twisted pair)",
            allow_shared_src=True,
            allow_shared_dst=True,
        )
        w_lo = builder.add_wire(
            wires,
            a["lo"],
            b["lo"],
            label="CAN Lo",
            color=COLOR_BLUE,
            stripe_color="",
            awg=hop_awg,
            shielded=True,
            notes="Garmin CAN Bus backbone (linear daisy-chain, shielded twisted pair)",
            allow_shared_src=True,
            allow_shared_dst=True,
        )
        pair = [i for i in (w_hi, w_lo) if i is not None]
        if len(pair) == 2:
            wire_groups.append(
                {
                    "name": f"CAN Bus: {a['box'].label} ↔ {b['box'].label}",
                    "shielded": True,
                    "twisted": True,
                    "drainMode": "gnd",
                    "wireIndices": pair,
                }
            )

    # 2. Apply 120-ohm termination ONLY at chain[0] and chain[-1] (NEVER middle nodes!)
    end_badges: Dict[int, str] = {}
    for end_idx in (0, len(chain) - 1):
        node = chain[end_idx]
        if node["term_pins"] is not None:
            pa, pb = node["term_pins"]
            builder.add_wire(
                wires,
                pa,
                pb,
                label="120Ω CAN Term",
                color=COLOR_YELLOW,
                stripe_color="",
                awg=node["awg"],
                shielded=False,
                notes="Built-in 120Ω CAN bus end termination jumper (physical end node only)",
                allow_shared_src=True,
                allow_shared_dst=True,
            )
            end_badges[end_idx] = "[120Ω TERM]"
        else:
            # Look for an unused external 9-pin CAN terminator box on the sheet
            attached_ext = False
            if node["role"] != "middle_only":
                for term_box in ext_terminators:
                    if term_box.box_id in used_ext_terms:
                        continue
                    t_hi = term_box.pin("term-d9", "1")
                    t_lo = term_box.pin("term-d9", "2")
                    if t_hi is None or t_lo is None:
                        continue
                    used_ext_terms.add(term_box.box_id)
                    wh = builder.add_wire(
                        wires,
                        node["hi"],
                        t_hi,
                        label="CAN Hi (120Ω)",
                        color=COLOR_WHITE,
                        stripe_color=COLOR_BLUE,
                        awg="24",
                        shielded=True,
                        notes="External 120Ω CAN bus end terminator (011-02887-00)",
                        allow_shared_src=True,
                        allow_shared_dst=True,
                    )
                    wl = builder.add_wire(
                        wires,
                        node["lo"],
                        t_lo,
                        label="CAN Lo (120Ω)",
                        color=COLOR_BLUE,
                        stripe_color="",
                        awg="24",
                        shielded=True,
                        notes="External 120Ω CAN bus end terminator (011-02887-00)",
                        allow_shared_src=True,
                        allow_shared_dst=True,
                    )
                    pair = [i for i in (wh, wl) if i is not None]
                    if len(pair) == 2:
                        wire_groups.append(
                            {
                                "name": f"CAN Term: {node['box'].label} ↔ {term_box.label}",
                                "shielded": True,
                                "twisted": True,
                                "drainMode": "gnd",
                                "wireIndices": pair,
                            }
                        )
                    end_badges[end_idx] = "[120Ω EXT TERM]"
                    attached_ext = True
                    break
            if not attached_ext:
                end_badges[end_idx] = "[NEEDS 120Ω TERM]"
                builder.add_advisory(
                    "warning",
                    f"Garmin CAN Bus end node '{node['box'].label}' ({node['conn_label']}) has no built-in 120Ω terminator — install a Garmin 9-pin 120Ω CAN Terminator (011-02887-00) at this end (or place the CAN Terminator from the Garmin G5 library).",
                )

    # Build human-readable topology chain string
    parts: List[str] = []
    for idx, node in enumerate(chain):
        badge = end_badges.get(idx, "")
        parts.append(f"{node['box'].label} {badge}".strip())
    chain_summary = " ⇄ ".join(parts)

    # Check if dual G5 EFI are on the sheet
    g5_efis = [b for b in rboxes if b.comp_id == "g5-efi"]
    if len(g5_efis) >= 2:
        builder.add_advisory(
            "info",
            f"Dual Garmin G5 detected: leave J51 Pin 3 (Unit ID) open on '{g5_efis[0].label}' (ADI #1) and strap J51 Pin 3 to backshell GND on '{g5_efis[1].label}' (HSI/DG #2).",
        )

    if wires:
        builder.topologies.append(
            {
                "category": "can",
                "title": "Garmin CAN Bus Daisy-Chain",
                "summary": chain_summary,
                "nodeCount": len(chain),
            }
        )
        builder.commit_group(
            group_id="grp-can-backbone",
            category="can",
            title=f"Garmin CAN Bus Daisy-Chain ({len(chain)} LRUs)",
            subtitle="22/24 AWG shielded twisted pair · 120Ω termination at both physical ends only",
            summary=chain_summary,
            wires=wires,
            wire_groups=wire_groups,
        )


def _plan_dynon_svnet(builder: _PlanBuilder, rboxes: List[ResolvedBox], *, has_acm: bool = False) -> None:
    hubs = [b for b in rboxes if b.comp_id in SVNET_HUB_PORTS]
    # When ACM is present, SV-AP-SERVOs wire directly to ACM ap-servos (NOT SV-NET hub ports!)
    lrus = [
        b for b in rboxes
        if b.comp_id in SVNET_LRU_PORTS and not (has_acm and b.comp_id in ("dynon-sv-ap-servo", "afsefis-sv-ap-servo"))
    ]
    if len(hubs) + len(lrus) < 2 or not lrus:
        return

    # Sort hubs and LRUs deterministically (ACM integrated hub first, then SV-NET-HUB, then splitters)
    def _hub_priority(b: ResolvedBox) -> Tuple[int, float, float, str]:
        if b.comp_id in ACM_MAIN_IDS:
            return (0, b.x, b.y, b.box_id)
        if b.comp_id in ("dynon-sv-net-hub", "afsefis-sv-net-hub"):
            return (1, b.x, b.y, b.box_id)
        return (2, b.x, b.y, b.box_id)

    hubs.sort(key=_hub_priority)

    def _lru_priority(b: ResolvedBox) -> Tuple[int, float, float, str]:
        if b.comp_id in HDX_DISPLAY_IDS:
            return (0, b.x, b.y, b.box_id)
        ports, pins = SVNET_LRU_PORTS[b.comp_id]
        if len(ports) >= 2:
            return (1, b.x, b.y, b.box_id)
        if b.comp_id in SV_AP_SERVO_IDS:
            return (3, b.x, b.y, b.box_id)
        return (2, b.x, b.y, b.box_id)

    lrus.sort(key=_lru_priority)

    def _port_free(box: ResolvedBox, conn_id: str, pin_nums: Tuple[str, ...]) -> bool:
        rc = box.connectors.get(conn_id)
        if rc is None:
            return False
        # Require all target pins to exist; if skip_wired_pins, require data pins (1,4,6,8) unoccupied
        check_pins = ("1", "4", "6", "8")
        for pnum in pin_nums:
            if rc.pins_by_num.get(pnum) is None:
                return False
        if builder.skip_wired_pins:
            for pnum in check_pins:
                p = rc.pins_by_num.get(pnum)
                if p is not None and p.key in builder.occupied_pins:
                    return False
        return True

    # Build available port lists & detect LRUs already connected to SV-NET before this run
    free_ports: Dict[str, List[str]] = {}
    already_on_svnet: Set[str] = set()
    for h in hubs:
        h_cids = SVNET_HUB_PORTS[h.comp_id]
        free_ports[h.box_id] = [
            cid for cid in h_cids if _port_free(h, cid, ("1", "2", "3", "4", "5", "6", "7", "8", "9"))
        ]
        if builder.skip_wired_pins and len(free_ports[h.box_id]) < len(h_cids):
            already_on_svnet.add(h.box_id)
    for lru in lrus:
        cids, pnums = SVNET_LRU_PORTS[lru.comp_id]
        free_ports[lru.box_id] = [cid for cid in cids if _port_free(lru, cid, pnums)]
        if builder.skip_wired_pins and len(free_ports[lru.box_id]) < len(cids):
            already_on_svnet.add(lru.box_id)

    wires: List[Dict[str, Any]] = []
    wire_groups: List[Dict[str, Any]] = []
    links_summary: List[str] = []
    wired_servo = False

    def _connect_svnet_ports(a: ResolvedBox, a_cid: str, b: ResolvedBox, b_cid: str) -> bool:
        nonlocal wired_servo
        is_servo = a.comp_id in ("dynon-sv-ap-servo", "afsefis-sv-ap-servo") or b.comp_id in ("dynon-sv-ap-servo", "afsefis-sv-ap-servo")
        is_afs_ems = a.comp_id in ("afsefis-sv-ems-220", "afsefis-sv-ems-221") or b.comp_id in ("afsefis-sv-ems-220", "afsefis-sv-ems-221")
        pin_nums = (
            ("1", "4", "6", "8")
            if is_servo
            else (("1", "2", "3", "4", "6", "7", "8", "9") if is_afs_ems else ("1", "2", "3", "4", "5", "6", "7", "8", "9"))
        )
        pair_indices: List[int] = []
        for pnum in pin_nums:
            pa = a.pin(a_cid, pnum)
            pb = b.pin(b_cid, pnum)
            note = (
                "SkyView Network servo data-only link (ONLY pins 1,4,6,8 — never wire power/gnd pins 2/3/5/7/9 to SV-NET)"
                if is_servo
                else "SkyView Network 9-pin straight-through (22 AWG twisted pairs)"
            )
            idx = builder.add_wire(
                wires,
                pa,
                pb,
                label=pa.label if pa else f"SV-NET {pnum}",
                awg="22",
                shielded=False,
                notes=note,
            )
            if idx is not None:
                pair_indices.append(idx)
        if not pair_indices:
            return False
        if is_servo:
            wired_servo = True
        suffix = " (4-pin data only)" if is_servo else ""
        wire_groups.append(
            {
                "name": f"SV-NET: {a.label} ↔ {b.label}{suffix}",
                "shielded": False,
                "twisted": True,
                "drainMode": "none",
                "wireIndices": pair_indices,
            }
        )
        links_summary.append(f"{a.label} ↔ {b.label}{suffix}")
        return True

    def _pop_hub_port() -> Optional[Tuple[ResolvedBox, str]]:
        for h in hubs:
            if free_ports[h.box_id]:
                return (h, free_ports[h.box_id].pop(0))
        return None

    connected_boxes: List[ResolvedBox] = [b for b in lrus if b.box_id in already_on_svnet]

    if hubs:
        # Interconnect multiple hubs/splitters into a single unified network (skip if already linked)
        for idx in range(len(hubs) - 1):
            h_a, h_b = hubs[idx], hubs[idx + 1]
            if h_a.box_id in already_on_svnet and h_b.box_id in already_on_svnet:
                continue
            if free_ports[h_a.box_id] and free_ports[h_b.box_id]:
                cid_a = free_ports[h_a.box_id].pop(0)
                cid_b = free_ports[h_b.box_id].pop(0)
                _connect_svnet_ports(h_a, cid_a, h_b, cid_b)

        # Attach every un-wired LRU to a free hub port, overflowing onto dual-port LRUs if hub fills
        unconnected: List[ResolvedBox] = []
        for lru in lrus:
            if lru.box_id in already_on_svnet:
                builder.skipped_existing += len(SVNET_LRU_PORTS[lru.comp_id][1])
                continue
            if not free_ports[lru.box_id]:
                continue
            hp = _pop_hub_port()
            if hp is not None:
                h_box, h_cid = hp
                l_cid = free_ports[lru.box_id].pop(0)
                if _connect_svnet_ports(h_box, h_cid, lru, l_cid):
                    connected_boxes.append(lru)
            else:
                # Overflow: daisy-chain off an already-connected dual-port LRU
                parent = next((cb for cb in connected_boxes if free_ports[cb.box_id]), None)
                if parent is not None:
                    p_cid = free_ports[parent.box_id].pop(0)
                    l_cid = free_ports[lru.box_id].pop(0)
                    if _connect_svnet_ports(parent, p_cid, lru, l_cid):
                        connected_boxes.append(lru)
                else:
                    unconnected.append(lru)

        for u in unconnected:
            builder.add_advisory(
                "warning",
                f"SkyView Network ran out of free SV-NET ports for '{u.label}' — add another SV-NET-HUB or SV-NET-SPL.",
            )
    else:
        # No hub: build a clean daisy-chain using dual-port LRUs in the interior, up to 2 single-port at the ends
        unwired_lrus = [b for b in lrus if b.box_id not in already_on_svnet]
        if not unwired_lrus:
            builder.skipped_existing += sum(len(SVNET_LRU_PORTS[b.comp_id][1]) for b in lrus)
        else:
            # If some LRUs are already wired with a spare port, attach new LRUs onto them
            chain_seeds = [b for b in lrus if b.box_id in already_on_svnet and free_ports[b.box_id]]
            dual_lrus = [b for b in unwired_lrus if len(free_ports[b.box_id]) >= 2]
            single_lrus = [b for b in unwired_lrus if len(free_ports[b.box_id]) == 1]

            chain: List[ResolvedBox] = []
            if chain_seeds:
                chain.append(chain_seeds[0])
            elif single_lrus:
                chain.append(single_lrus.pop(0))
            chain.extend(dual_lrus)
            if single_lrus:
                chain.append(single_lrus.pop(0))

            for idx in range(len(chain) - 1):
                a, b = chain[idx], chain[idx + 1]
                if free_ports[a.box_id] and free_ports[b.box_id]:
                    cid_a = free_ports[a.box_id].pop(0)
                    cid_b = free_ports[b.box_id].pop(0)
                    _connect_svnet_ports(a, cid_a, b, cid_b)

            for leftover in single_lrus:
                builder.add_advisory(
                    "warning",
                    f"SkyView Network daisy-chain has no remaining port for '{leftover.label}' — add an SV-NET-HUB to connect all single-port Dynon modules.",
                )

    if wired_servo:
        builder.add_advisory(
            "info",
            "Dynon SV-AP-SERVO wired with ONLY data pins 1, 4, 6, 8 to SkyView Network (per manual, never wire servo pins 2/3/5/7/9 to SV-NET; wire pin 7 to 5A breaker and pin 2 to airframe GND).",
        )

    if wires:
        if hubs:
            topo_summary = f"{hubs[0].label} hub → " + ", ".join(b.label for b in connected_boxes)
        else:
            topo_summary = " ⇄ ".join(links_summary)
        builder.topologies.append(
            {
                "category": "svnet",
                "title": "Dynon SkyView Network (SV-NET)",
                "summary": topo_summary,
                "nodeCount": len(hubs) + len(lrus),
            }
        )
        builder.commit_group(
            group_id="grp-dynon-svnet",
            category="svnet",
            title=f"Dynon SkyView Network ({len(links_summary)} cables)",
            subtitle="9-pin straight-through twisted pairs (4 data pins only for AP servos)",
            summary=topo_summary,
            wires=wires,
            wire_groups=wire_groups,
        )


def _plan_dedicated_links(
    builder: _PlanBuilder,
    rboxes: List[ResolvedBox],
    *,
    has_acm: bool = False,
) -> Tuple[Dict[str, ResolvedBox], Set[str]]:
    """Wire all manual-verified dedicated module & sensor interconnects.

    Returns (lpm_by_g5_box_id, axis_gtr205r_hsdb_box_ids_hint).
    """
    wires: List[Dict[str, Any]] = []
    wire_groups: List[Dict[str, Any]] = []
    summary_items: List[str] = []

    hdx_displays = [b for b in rboxes if b.comp_id in HDX_DISPLAY_IDS]
    g3x_gdus = [b for b in rboxes if b.comp_id in G3X_GDU_ALL_MAIN_CONNS]
    axis_gdus = [b for b in rboxes if b.comp_id in AXIS_GDU_MAIN_CONNS]
    garmin_gdus = g3x_gdus + axis_gdus
    g5_efis = [b for b in rboxes if b.comp_id == "g5-efi"]
    vpx_units = [b for b in rboxes if b.comp_id in VPX_UNIT_IDS]
    pps_units = [b for b in rboxes if b.comp_id == "vp-pps"]
    acm_units = [b for b in rboxes if b.comp_id in ACM_MAIN_IDS]

    def _add_bundle(
        name: str,
        pairs: Sequence[Tuple[Optional[ResolvedPin], Optional[ResolvedPin], str, Optional[str], Optional[str], str]],
        *,
        shielded: bool = False,
        twisted: bool = False,
        notes: str = "",
        allow_shared_src: bool = False,
        allow_shared_dst: bool = False,
    ) -> int:
        indices: List[int] = []
        for pa, pb, lbl, col, stripe, awg in pairs:
            idx = builder.add_wire(
                wires,
                pa,
                pb,
                label=lbl,
                color=col,
                stripe_color=stripe,
                awg=awg,
                shielded=shielded,
                notes=notes,
                allow_shared_src=allow_shared_src,
                allow_shared_dst=allow_shared_dst,
            )
            if idx is not None:
                indices.append(idx)
        if len(indices) >= 2:
            wire_groups.append(
                {
                    "name": name,
                    "shielded": shielded,
                    "twisted": twisted,
                    "drainMode": "gnd" if shielded else "none",
                    "wireIndices": indices,
                }
            )
        if indices:
            summary_items.append(name)
        return len(indices)

    # --- 1. Garmin G5 LPM inline with G5 EFI (must run before CAN bus!) ---
    lpm_by_g5: Dict[str, ResolvedBox] = {}
    lpms = [b for b in rboxes if b.comp_id == "g5-lpm"]
    for lpm, g5 in zip(lpms, g5_efis):
        lpm_by_g5[g5.box_id] = lpm
        _add_bundle(
            f"{lpm.label} ↔ {g5.label}",
            [
                (lpm.pin("p51-leads", "1"), g5.pin("j51", "1"), "CAN Hi", COLOR_WHITE, COLOR_PURPLE, "24"),
                (lpm.pin("p51-leads", "2"), g5.pin("j51", "2"), "CAN Lo", COLOR_BLUE, COLOR_WHITE, "24"),
                (lpm.pin("p51-leads", "3"), g5.pin("j51", "7"), "G5 Power", COLOR_RED, "", "22"),
            ],
            shielded=False,
            twisted=True,
            notes="G5 Lightning Protection Module inline to G5 J51 (Fig 5-26)",
        )

    # --- 2. Dynon HDX Dedicated ---
    # 2a. SV-BAT-320 ↔ Display (1 battery per display ONLY; routed via ACM backup-bat when ACM present)
    if not has_acm:
        bats = [b for b in rboxes if b.comp_id == "dynon-sv-bat-320"]
        for bat, disp in zip(bats, hdx_displays):
            _add_bundle(
                f"{bat.label} ↔ {disp.label}",
                [
                    (bat.pin("molex-bat", "3"), disp.pin("d37-main", "2"), "Backup Bat +", COLOR_RED, COLOR_YELLOW, "22"),
                    (bat.pin("molex-bat", "1"), disp.pin("d37-main", "23"), "Backup Bat GND", COLOR_BLACK, "", "22"),
                ],
                notes="Dynon SV-BAT-320 dedicated backup battery (1 per display, max 24 in)",
            )

    # 2b. SV-OAT-340 ↔ SV-ADAHRS-200 (fallback: SV-MAG-236)
    oats = [b for b in rboxes if b.comp_id == "dynon-sv-oat-340"]
    oat_hosts = [b for b in rboxes if b.comp_id in SV_ADAHRS_IDS] + [
        b for b in rboxes if b.comp_id == "dynon-sv-mag-236"
    ]
    for oat, host in zip(oats, oat_hosts):
        _add_bundle(
            f"{oat.label} ↔ {host.label}",
            [
                (oat.pin("oat-plug", "1"), host.pin("oat-2pin", "1"), "OAT Lead A", COLOR_WHITE, COLOR_BLACK, "22"),
                (oat.pin("oat-plug", "2"), host.pin("oat-2pin", "2"), "OAT Lead B", COLOR_WHITE, COLOR_BLACK, "22"),
            ],
            twisted=True,
            notes="Dynon SV-OAT-340 to ADAHRS/MAG OAT input (non-polarized)",
        )

    # 2c. SV-COM-PANEL ↔ Remote COM (760 / T25-T8 / 425)
    com_panels = [b for b in rboxes if b.comp_id in SV_COM_PANEL_IDS]
    dynon_coms = [b for b in rboxes if b.comp_id in ("dynon-sv-com-t25-t8", "dynon-sv-com-760", "dynon-sv-com-425")]
    for panel, radio in zip(com_panels, dynon_coms):
        if radio.comp_id == "dynon-sv-com-425":
            _add_bundle(
                f"{panel.label} ↔ {radio.label}",
                [
                    (panel.pin("d15-com-panel", "1"), radio.pin("d15-com425", "7"), "COM Power", COLOR_RED, "", "20"),
                    (panel.pin("d15-com-panel", "2"), radio.pin("d15-com425", "13"), "COM GND", COLOR_BLACK, "", "20"),
                    (panel.pin("d15-com-panel", "4"), radio.pin("d15-com425", "6"), "COM Panel RX", COLOR_BLUE, "", "22"),
                    (panel.pin("d15-com-panel", "5"), radio.pin("d15-com425", "14"), "COM Panel TX", COLOR_GREEN, "", "22"),
                    (panel.pin("d15-com-panel", "6"), radio.pin("d15-com425", "3"), "COM Enable", COLOR_YELLOW, "", "22"),
                ],
                notes="Dynon SV-COM-PANEL control link to SV-COM-425",
            )
        else:
            rcid = "d25-com760" if radio.comp_id == "dynon-sv-com-760" else "d25-comt"
            _add_bundle(
                f"{panel.label} ↔ {radio.label}",
                [
                    (panel.pin("d15-com-panel", "4"), radio.pin(rcid, "6"), "COM Panel RX", COLOR_BLUE, "", "22"),
                    (panel.pin("d15-com-panel", "5"), radio.pin(rcid, "5"), "COM Panel TX", COLOR_GREEN, "", "22"),
                    (panel.pin("d15-com-panel", "6"), radio.pin(rcid, "13"), "COM Enable", COLOR_YELLOW, "", "22"),
                ],
                notes="Dynon SV-COM-PANEL control link to remote COM transceiver",
            )

    # Dual Dynon 760/T25/T8 TX Interlock cross-link
    dynon_25_coms = [b for b in rboxes if b.comp_id in ("dynon-sv-com-t25-t8", "dynon-sv-com-760")]
    if len(dynon_25_coms) >= 2:
        c1, c2 = dynon_25_coms[0], dynon_25_coms[1]
        cid1 = "d25-com760" if c1.comp_id == "dynon-sv-com-760" else "d25-comt"
        cid2 = "d25-com760" if c2.comp_id == "dynon-sv-com-760" else "d25-comt"
        _add_bundle(
            f"TX Interlock: {c1.label} ↔ {c2.label}",
            [
                (c1.pin(cid1, "15"), c2.pin(cid2, "18"), "COM1→COM2 Intlk", COLOR_ORANGE, "", "22"),
                (c2.pin(cid2, "15"), c1.pin(cid1, "18"), "COM2→COM1 Intlk", COLOR_PURPLE, "", "22"),
            ],
            notes="Dual Dynon COM TX interlock",
            allow_shared_src=True,
        )

    # 2d. SV-XPNDR mandatory harness loopbacks (1↔2, 12↔13)
    for xpndr in [b for b in rboxes if b.comp_id in SV_XPNDR_IDS]:
        _add_bundle(
            f"{xpndr.label} Harness Loopbacks",
            [
                (xpndr.pin("d25-xpndr", "1"), xpndr.pin("d25-xpndr", "2"), "Loopback 1-2", COLOR_WHITE, "", "22"),
                (xpndr.pin("d25-xpndr", "12"), xpndr.pin("d25-xpndr", "13"), "Loopback 12-13", COLOR_WHITE, "", "22"),
            ],
            notes="Mandatory SV-XPNDR-261/262/263 D25 harness loopback jumpers",
        )

    # 2e. SV-BUTTON-LEVEL & backlit buttons (DISC / YD / IDENT)
    if hdx_displays:
        for btn in [b for b in rboxes if b.comp_id == "dynon-sv-button-level"]:
            _add_bundle(
                f"{btn.label} ↔ {hdx_displays[0].label}",
                [
                    (btn.pin("level-4p", "3"), hdx_displays[0].pin("d37-main", "28"), "AP LEVEL", COLOR_ORANGE, COLOR_BLACK, "22"),
                    (btn.pin("level-4p", "2"), hdx_displays[0].pin("d37-main", "26"), "Dim PWM", COLOR_WHITE, "", "22"),
                ],
                notes="SV-BUTTON-LEVEL to HDX D37 (diode-isolate Pin 28 if multi-display)",
                allow_shared_dst=True,
            )
        sv_servos = [b for b in rboxes if b.comp_id in SV_AP_SERVO_IDS]
        for btn in [b for b in rboxes if b.comp_id == "dynon-sv-button-disc"]:
            b_pairs = [(btn.pin("disc-4p", "2"), hdx_displays[0].pin("d37-main", "26"), "Dim PWM", COLOR_WHITE, "", "22")]
            if sv_servos:
                b_pairs.append((btn.pin("disc-4p", "3"), sv_servos[0].pin("sv-net-servo", "3"), "AP Disengage", COLOR_YELLOW, "", "22"))
            _add_bundle(f"{btn.label} ↔ SkyView", b_pairs, notes="SV-BUTTON-DISC backlit AP disengage button", allow_shared_dst=True)
        for btn in [b for b in rboxes if b.comp_id == "dynon-sv-button-yd"]:
            b_pairs = [(btn.pin("yd-4p", "2"), hdx_displays[0].pin("d37-main", "26"), "Dim PWM", COLOR_WHITE, "", "22")]
            if sv_servos:
                b_pairs.append((btn.pin("yd-4p", "3"), sv_servos[-1].pin("sv-net-servo", "3"), "YD Disengage", COLOR_YELLOW, "", "22"))
            _add_bundle(f"{btn.label} ↔ SkyView", b_pairs, notes="SV-BUTTON-YD yaw damper disconnect button", allow_shared_dst=True)
        sv_xpndrs = [b for b in rboxes if b.comp_id in SV_XPNDR_IDS]
        for btn in [b for b in rboxes if b.comp_id == "dynon-sv-button-ident"]:
            b_pairs = [(btn.pin("ident-4p", "2"), hdx_displays[0].pin("d37-main", "26"), "Dim PWM", COLOR_WHITE, "", "22")]
            if sv_xpndrs:
                b_pairs.append((btn.pin("ident-4p", "3"), sv_xpndrs[0].pin("d25-xpndr", "20"), "Ext IDENT", COLOR_GREEN, "", "22"))
            _add_bundle(f"{btn.label} ↔ SkyView", b_pairs, notes="SV-BUTTON-IDENT remote transponder IDENT button", allow_shared_dst=True)

        # 2f. SV-KNOB-DIMMER ↔ ALL HDX displays
        for dimmer in [b for b in rboxes if b.comp_id == "dynon-sv-knob-dimmer"]:
            for disp in hdx_displays:
                _add_bundle(
                    f"{dimmer.label} → {disp.label}",
                    [
                        (dimmer.pin("dimmer-3w", "3"), disp.pin("d37-main", "25"), "Dim Input", COLOR_PURPLE, "", "22"),
                    ],
                    notes="SV-KNOB-DIMMER external dimmer input",
                    allow_shared_src=True,
                )

        # 2g. USB adapters (Wi-Fi / Video) ↔ free HDX display USB ports
        usb_adapters = [b for b in rboxes if b.comp_id in ("dynon-sv-wifi-adapter", "dynon-sv-video-adapter")]
        usb_slots: List[Tuple[ResolvedBox, str]] = [
            (d, ucid) for d in hdx_displays for ucid in ("usb-1", "usb-2")
        ]
        for adapter in usb_adapters:
            for disp, ucid in usb_slots:
                upin = disp.pin(ucid, "1")
                apin = adapter.pin("usb-plug", "1")
                if builder.is_pin_free(upin) and builder.is_pin_free(apin):
                    _add_bundle(
                        f"{adapter.label} ↔ {disp.label} {ucid.upper()}",
                        [(apin, upin, "USB", COLOR_BLACK, "", "24")],
                        notes="Dynon USB accessory port",
                    )
                    break

    # 2h. SV-AP-TRIMAMP ↔ SV-AP-PANEL (+ Display Trim Activity; skipped if ACM handles AP panel directly)
    if not has_acm:
        trimamps = [b for b in rboxes if b.comp_id == "dynon-sv-ap-trimamp"]
        appanels = [b for b in rboxes if b.comp_id in SV_AP_PANEL_IDS]
        for ta, ap in zip(trimamps, appanels):
            ta_pairs = [
                (ta.pin("d15-trimamp", "4"), ap.pin("d15-trim", "7"), "Trim Motor 1A", COLOR_BLUE, "", "20"),
                (ta.pin("d15-trimamp", "3"), ap.pin("d15-trim", "8"), "Trim Motor 1B", COLOR_GREEN, "", "20"),
                (ta.pin("d15-trimamp", "5"), ap.pin("d15-trim", "2"), "Trim GND", COLOR_BLACK, "", "20"),
                (ta.pin("d15-trimamp", "13"), ap.pin("d15-trim", "9"), "Trim +12V", COLOR_RED, "", "20"),
            ]
            if hdx_displays:
                ta_pairs.append(
                    (ta.pin("d15-trimamp", "2"), hdx_displays[0].pin("d37-main", "14"), "Trim Activity", COLOR_ORANGE, "", "22")
                )
            _add_bundle(
                f"{ta.label} ↔ {ap.label}",
                ta_pairs,
                notes="SV-AP-TRIMAMP high-current trim amp to SV-AP-PANEL",
            )

    # 2i. Capacitance-to-Voltage Converter ↔ SV-EMS-220/221
    cap_convs = [b for b in rboxes if b.comp_id == "dynon-cap-fuel-converter"]
    ems_units = [b for b in rboxes if b.comp_id in SV_EMS_ALL_IDS]
    if cap_convs and ems_units:
        ems = ems_units[0]
        gp_pins = ["8", "22", "23", "31"]
        gnd_pins = ["5", "13", "16", "17", "30"]
        for cap in cap_convs:
            free_gp = next((p for p in gp_pins if builder.is_pin_free(ems.pin("d37-ems", p))), None)
            free_gnd = next((p for p in gnd_pins if builder.is_pin_free(ems.pin("d37-ems", p))), "16")
            if free_gp:
                _add_bundle(
                    f"{cap.label} ↔ {ems.label}",
                    [
                        (cap.pin("ems-3w", "1"), ems.pin("d37-ems", "15"), "+12V Aux", COLOR_RED, "", "22"),
                        (cap.pin("ems-3w", "2"), ems.pin("d37-ems", free_gp), "Fuel Cap Signal", COLOR_WHITE, "", "22"),
                        (cap.pin("ems-3w", "3"), ems.pin("d37-ems", free_gnd), "Sensor GND", COLOR_BLACK, "", "22"),
                    ],
                    notes="Dynon Capacitance Fuel Converter to SV-EMS Enhanced GP input",
                    allow_shared_dst=True,
                )

    # 2j. Dynon Heated AOA/Pitot Status -> SV-EMS-220/221 or Classic EMS Contact Input
    for pitot in [b for b in rboxes if b.comp_id == "dynon-heated-aoa-pitot"]:
        if not builder.is_pin_free(pitot.pin("power-status", "3")):
            continue
        if ems_units:
            ems = ems_units[0]
            free_gp = next((p for p in ("9", "10", "11", "12", "4", "20", "21", "7") if builder.is_pin_free(ems.pin("d37-ems", p))), None)
            if free_gp:
                _add_bundle(
                    f"{pitot.label} Status → {ems.label}",
                    [(pitot.pin("power-status", "3"), ems.pin("d37-ems", free_gp), "Pitot Heat Stat", COLOR_WHITE, "", "22")],
                    notes="Dynon Heated AOA/Pitot status line to SV-EMS Contact Input (HDX Sec 15)",
                )
        else:
            classic_ems = next((b for b in rboxes if b.comp_id in ("dynon-ems-d120", "dynon-ems-d10", "dynon-flightdek-d180")), None)
            if classic_ems:
                free_c = next((p for p in ("9", "10") if builder.is_pin_free(classic_ems.pin("d37-ems", p))), None)
                if free_c:
                    _add_bundle(
                        f"{pitot.label} Status → {classic_ems.label}",
                        [(pitot.pin("power-status", "3"), classic_ems.pin("d37-ems", free_c), "Pitot Heat Stat", COLOR_WHITE, "", "22")],
                        notes="Dynon Heated AOA/Pitot status line to Classic EMS Contact Input",
                    )

    # --- 3. Garmin G3X & AXIS Dedicated ---
    def _garmin_pfd_main_conn(gdu: ResolvedBox) -> Optional[str]:
        if gdu.comp_id in G3X_GDU_ALL_MAIN_CONNS:
            return G3X_GDU_ALL_MAIN_CONNS[gdu.comp_id]
        if gdu.comp_id in AXIS_GDU_MAIN_CONNS:
            return AXIS_GDU_MAIN_CONNS[gdu.comp_id][0]
        return None

    # 3a. Config Module ↔ PFD1 (or GSU 73 / GSU 75 fallback)
    cfg_mods = [b for b in rboxes if b.comp_id in ("g3x-config-module", "axis-config-module")]
    for idx, cfg in enumerate(cfg_mods):
        cfg_cid = "j1" if cfg.comp_id == "g3x-config-module" else "harness"
        target_box: Optional[ResolvedBox] = None
        target_pins: Optional[Tuple[str, str, str, str, str]] = None  # (conn_id, gnd, data, clk, pwr)
        if idx < len(garmin_gdus):
            gdu = garmin_gdus[idx]
            mc = _garmin_pfd_main_conn(gdu)
            if mc:
                target_box = gdu
                target_pins = (mc, "49", "33", "50", "17")
        elif garmin_gdus:
            gdu = garmin_gdus[0]
            mc = _garmin_pfd_main_conn(gdu)
            if mc:
                target_box = gdu
                target_pins = (mc, "49", "33", "50", "17")
        else:
            gsu73 = next((b for b in rboxes if b.comp_id == "g3x-gsu-73"), None)
            gsu75 = next((b for b in rboxes if b.comp_id == "axis-gsu-75"), None)
            if gsu73:
                target_box = gsu73
                target_pins = ("j732", "78", "20", "39", "59")
            elif gsu75:
                target_box = gsu75
                target_pins = ("j751", "74", "55", "54", "53")
        if target_box and target_pins:
            tc, p_gnd, p_dat, p_clk, p_pwr = target_pins
            _add_bundle(
                f"{cfg.label} ↔ {target_box.label}",
                [
                    (cfg.pin(cfg_cid, "1"), target_box.pin(tc, p_gnd), "Cfg GND", COLOR_BLACK, "", "28"),
                    (cfg.pin(cfg_cid, "2"), target_box.pin(tc, p_dat), "Cfg DATA", COLOR_WHITE, "", "28"),
                    (cfg.pin(cfg_cid, "3"), target_box.pin(tc, p_clk), "Cfg CLK", COLOR_YELLOW, "", "28"),
                    (cfg.pin(cfg_cid, "4"), target_box.pin(tc, p_pwr), "Cfg PWR", COLOR_RED, "", "28"),
                ],
                notes="Garmin Configuration Module (28 AWG factory harness colors)",
            )

    # 3b. GCO 14 CO Detector ↔ PFD1 Config Bus (parallel with Config Module)
    if garmin_gdus:
        pfd1 = garmin_gdus[0]
        pfd1_mc = _garmin_pfd_main_conn(pfd1)
        if pfd1_mc:
            for gco in [b for b in rboxes if b.comp_id in ("g3x-gco-14", "axis-gco-14")]:
                _add_bundle(
                    f"{gco.label} ↔ {pfd1.label} Config Bus",
                    [
                        (gco.pin("p1000", "1"), pfd1.pin(pfd1_mc, "49"), "CO/Cfg GND", COLOR_BLACK, "", "26"),
                        (gco.pin("p1000", "2"), pfd1.pin(pfd1_mc, "33"), "CO/Cfg DATA", COLOR_WHITE, "", "26"),
                        (gco.pin("p1000", "3"), pfd1.pin(pfd1_mc, "50"), "CO/Cfg CLK", COLOR_YELLOW, "", "26"),
                        (gco.pin("p1000", "4"), pfd1.pin(pfd1_mc, "17"), "CO/Cfg PWR", COLOR_RED, "", "26"),
                    ],
                    notes="GCO 14 CO Detector parallel on PFD1 Config Module bus",
                    allow_shared_dst=True,
                )

    # 3c. GTP 59 OAT ↔ GAD 13 (if G5 GAD 13 present) OR GSU 25 / GSU 73 / GSU 75
    gtp59s = [b for b in rboxes if b.comp_id in ("g3x-gtp-59", "axis-gtp-59", "g5-gtp59")]
    gad13s = [b for b in rboxes if b.comp_id == "g5-gad13"]
    gsu25s = [b for b in rboxes if b.comp_id in ("g3x-gsu-25", "axis-gsu-25")]
    gsu73s = [b for b in rboxes if b.comp_id == "g3x-gsu-73"]
    gsu75s = [b for b in rboxes if b.comp_id == "axis-gsu-75"]
    used_oat_targets: Set[str] = set()

    for gtp in gtp59s:
        candidates: List[Tuple[ResolvedBox, str, str, str, str]] = []  # (box, conn, pwr, hi, lo)
        if gtp.comp_id == "g5-gtp59":
            candidates.extend((b, "j131", "8", "3", "6") for b in gad13s)
            candidates.extend((b, "j252", "1", "2", "3") for b in gsu25s)
            candidates.extend((b, "j732", "16", "15", "35") for b in gsu73s)
            candidates.extend((b, "j751", "6", "5", "4") for b in gsu75s)
        else:
            candidates.extend((b, "j252", "1", "2", "3") for b in gsu25s)
            candidates.extend((b, "j732", "16", "15", "35") for b in gsu73s)
            candidates.extend((b, "j751", "6", "5", "4") for b in gsu75s)
            candidates.extend((b, "j131", "8", "3", "6") for b in gad13s)

        chosen = next((c for c in candidates if c[0].box_id not in used_oat_targets), None)
        if chosen:
            tbox, tc, p_pwr, p_hi, p_lo = chosen
            used_oat_targets.add(tbox.box_id)
            _add_bundle(
                f"{gtp.label} ↔ {tbox.label} OAT",
                [
                    (gtp.pin("pigtail", "1"), tbox.pin(tc, p_pwr), "OAT Power", COLOR_WHITE, "", "22"),
                    (gtp.pin("pigtail", "2"), tbox.pin(tc, p_hi), "OAT Sense Hi", COLOR_BLUE, "", "22"),
                    (gtp.pin("pigtail", "3"), tbox.pin(tc, p_lo), "OAT Low", COLOR_ORANGE, "", "22"),
                ],
                shielded=True,
                twisted=True,
                notes="GTP 59 OAT probe 3-conductor shielded cable (drain shield to backshell)",
            )

    # 3d. Davtron C307PS OAT ↔ GAD 13
    davtrons = [b for b in rboxes if b.comp_id == "g5-davtron-c307ps"]
    for dav, g13 in zip(davtrons, gad13s):
        _add_bundle(
            f"{dav.label} ↔ {g13.label}",
            [
                (dav.pin("probe-leads", "1"), g13.pin("j131", "5"), "Active OAT PWR", COLOR_WHITE, "", "24"),
                (dav.pin("probe-leads", "2"), g13.pin("j131", "4"), "Active OAT In", COLOR_WHITE, COLOR_BLUE, "24"),
            ],
            shielded=True,
            twisted=True,
            notes="Davtron C307PS active OAT probe to GAD 13 (Fig 5-25)",
        )

    # 3e. GMU 22 / GMU 44(B) ↔ ADAHRS (GSU 25 / GSU 73 / GSU 75)
    gmu_legacy = [b for b in rboxes if b.comp_id in ("g3x-gmu-22", "axis-gmu-44b", "axis-gmu-22-44")]
    mag_hosts: List[Tuple[ResolvedBox, str, Tuple[str, str, Optional[str], str, str, str]]] = (
        [(b, "j252", ("12", "13", "14", "15", "6", "7")) for b in gsu25s]
        + [(b, "j731", ("2", "1", "3", "15", "38", "39")) for b in gsu73s]
        + [(b, "j751", ("10", "11", None, "12", "13", "33")) for b in gsu75s]
    )
    for gmu, (host, hcid, (h_a, h_b, h_sgnd, h_rx, h_pwr, h_pgnd)) in zip(gmu_legacy, mag_hosts):
        if gmu.comp_id == "axis-gmu-44b":
            gcid = "j442"
            g_pairs = [
                (gmu.pin(gcid, "3"), host.pin(hcid, h_a), "Mag RS422 A", COLOR_WHITE, COLOR_BLUE, "24"),
                (gmu.pin(gcid, "2"), host.pin(hcid, h_b), "Mag RS422 B", COLOR_BLUE, "", "24"),
                (gmu.pin(gcid, "5"), host.pin(hcid, h_rx), "Mag RS232 RX", COLOR_ORANGE, "", "24"),
                (gmu.pin(gcid, "6"), host.pin(hcid, h_pwr), "Mag +12V", COLOR_RED, "", "22"),
                (gmu.pin(gcid, "4"), host.pin(hcid, h_pgnd), "Mag PGND", COLOR_BLACK, "", "22"),
            ]
        else:
            gcid = "j441"
            g_pairs = [
                (gmu.pin(gcid, "4"), host.pin(hcid, h_a), "Mag RS485 A", COLOR_WHITE, COLOR_BLUE, "22"),
                (gmu.pin(gcid, "2"), host.pin(hcid, h_b), "Mag RS485 B", COLOR_BLUE, "", "22"),
                (gmu.pin(gcid, "8"), host.pin(hcid, h_rx), "Mag RS232 RX", COLOR_ORANGE, "", "22"),
                (gmu.pin(gcid, "9"), host.pin(hcid, h_pwr), "Mag +12V", COLOR_RED, "", "22"),
                (gmu.pin(gcid, "6"), host.pin(hcid, h_pgnd), "Mag PGND", COLOR_BLACK, "", "22"),
            ]
            if h_sgnd is not None:
                g_pairs.insert(2, (gmu.pin(gcid, "1"), host.pin(hcid, h_sgnd), "Mag Sig GND", COLOR_GRAY, "", "22"))
        _add_bundle(
            f"{gmu.label} ↔ {host.label}",
            g_pairs,
            shielded=True,
            twisted=True,
            notes="Magnetometer interface to ADAHRS (shielded)",
        )

    # 3f. GAP 26 (-20) Heater Status Discrete
    for gap in [b for b in rboxes if b.comp_id in ("g3x-gap-26", "axis-gap-26")]:
        gap_pin = gap.pin("ctrl-box-aircraft", "5") if gap.comp_id == "g3x-gap-26" else gap.pin("control-box-aircraft", "3")
        dst_pin: Optional[ResolvedPin] = None
        dst_name = ""
        for b in rboxes:
            if b.comp_id in ("g3x-gea-24", "axis-gea-24"):
                dst_pin = b.pin("j244", "40")
                dst_name = b.label
                break
        if dst_pin is None:
            for b in rboxes:
                if b.comp_id in ("g3x-gad-27", "axis-gad-27"):
                    dst_pin = b.pin("j271", "9")
                    dst_name = b.label
                    break
        if dst_pin is None:
            for b in rboxes:
                if b.comp_id == "g3x-gsu-73":
                    dst_pin = b.pin("j731", "9")
                    dst_name = b.label
                    break
                if b.comp_id in ("axis-gdu-116c", "axis-gdu-116nc"):
                    dst_pin = b.pin("j1013", "12")
                    dst_name = b.label
                    break
        if gap_pin and dst_pin:
            _add_bundle(
                f"{gap.label} Status → {dst_name}",
                [(gap_pin, dst_pin, "Pitot Heat Status", COLOR_BLUE, "", "22")],
                notes="GAP 26 (-20) regulated pitot heat status discrete",
            )

    # 3g. AXIS GSU 75 ↔ GDU 116C/NC (j1013 ARINC + RS-232 ADC/AHRS)
    axis_116_cn = [b for b in rboxes if b.comp_id in ("axis-gdu-116c", "axis-gdu-116nc")]
    if gsu75s and axis_116_cn:
        g75 = gsu75s[0]
        gdu1 = axis_116_cn[0]
        _add_bundle(
            f"{g75.label} ↔ {gdu1.label} (ARINC + RS-232)",
            [
                (g75.pin("j751", "27"), gdu1.pin("j1013", "2"), "A429 AHRS 1A", COLOR_WHITE, "", "24"),
                (g75.pin("j751", "7"), gdu1.pin("j1013", "23"), "A429 AHRS 1B", COLOR_BLUE, "", "24"),
                (g75.pin("j751", "69"), gdu1.pin("j1013", "57"), "ADC RS232 TX→RX7", COLOR_GREEN, "", "24"),
                (g75.pin("j751", "70"), gdu1.pin("j1013", "58"), "ADC RS232 RX←TX7", COLOR_ORANGE, "", "24"),
                (g75.pin("j751", "68"), gdu1.pin("j1013", "59"), "ADC RS232 GND", COLOR_BLACK, "", "24"),
                (g75.pin("j751", "51"), gdu1.pin("j1013", "60"), "AHRS RS232 TX→RX8", COLOR_PURPLE, "", "24"),
                (g75.pin("j751", "52"), gdu1.pin("j1013", "61"), "AHRS RS232 RX←TX8", COLOR_BROWN, "", "24"),
                (g75.pin("j751", "32"), gdu1.pin("j1013", "62"), "AHRS RS232 GND", COLOR_GRAY, "", "24"),
            ],
            shielded=True,
            twisted=True,
            notes="AXIS GSU 75 primary interface to GDU 116C/NC J1013 (Fig B-1.7)",
        )
        if len(axis_116_cn) >= 2:
            gdu2 = axis_116_cn[1]
            _add_bundle(
                f"{g75.label} → {gdu2.label} Cross-Side ARINC",
                [
                    (g75.pin("j751", "49"), gdu2.pin("j1013", "5"), "A429 Cross A", COLOR_WHITE, "", "24"),
                    (g75.pin("j751", "50"), gdu2.pin("j1013", "26"), "A429 Cross B", COLOR_BLUE, "", "24"),
                ],
                shielded=True,
                twisted=True,
                notes="AXIS GSU 75 cross-side ARINC 429 to 2nd GDU 116C/NC",
            )

    # 3h. AXIS GEA 110 ↔ GDU 116C/NC (j1013 RS-485)
    gea110s = [b for b in rboxes if b.comp_id == "axis-gea-110"]
    if gea110s and axis_116_cn:
        g110 = gea110s[0]
        _add_bundle(
            f"{g110.label} ↔ {axis_116_cn[0].label} RS-485",
            [
                (g110.pin("j1101", "5"), axis_116_cn[0].pin("j1013", "31"), "EIS RS485 1A", COLOR_WHITE, COLOR_BLUE, "24"),
                (g110.pin("j1101", "10"), axis_116_cn[0].pin("j1013", "10"), "EIS RS485 1B", COLOR_BLUE, "", "24"),
            ],
            shielded=True,
            twisted=True,
            notes="AXIS GEA 110 RS-485 Port 1 to GDU 116C/NC J1013",
        )
        if len(axis_116_cn) >= 2:
            _add_bundle(
                f"{g110.label} ↔ {axis_116_cn[1].label} RS-485",
                [
                    (g110.pin("j1101", "4"), axis_116_cn[1].pin("j1013", "32"), "EIS RS485 2A", COLOR_WHITE, COLOR_BLUE, "24"),
                    (g110.pin("j1101", "9"), axis_116_cn[1].pin("j1013", "11"), "EIS RS485 2B", COLOR_BLUE, "", "24"),
                ],
                shielded=True,
                twisted=True,
                notes="AXIS GEA 110 RS-485 Port 2 to 2nd GDU 116C/NC J1013",
            )

    # --- 4. Garmin G5 Dedicated ---
    # 4a. G5 GPS Antenna ↔ G5 #1 GPS BNC
    g5_ants = [b for b in rboxes if b.comp_id == "g5-gps-antenna"]
    if g5_ants and g5_efis:
        _add_bundle(
            f"{g5_ants[0].label} ↔ {g5_efis[0].label} GPS",
            [(g5_ants[0].pin("coax-out", "1"), g5_efis[0].pin("gps-bnc", "1"), "GPS RF Coax", COLOR_BLACK, "", "coax")],
            notes="Glare shield GPS antenna coax to G5 #1 (GPS shared to G5 #2 over CAN)",
        )

    # 4b. G5 Standby Battery ↔ G5 Dock (1 per G5)
    g5_bats = [b for b in rboxes if b.comp_id == "g5-battery"]
    for bat, g5 in zip(g5_bats, g5_efis):
        _add_bundle(
            f"{bat.label} ↔ {g5.label}",
            [(bat.pin("g5-dock", "1"), g5.pin("battery-dock", "1"), "Backup Battery", COLOR_RED, "", "20")],
            notes="Garmin G5 rear-mounted standby battery pack",
        )

    # 4c. G5 Portable Interface (3P51) ↔ G5 J51 (straight-through, NOT crossed!)
    port_ifs = [b for b in rboxes if b.comp_id == "g5-portable-interface"]
    for pif, g5 in zip(port_ifs, g5_efis):
        _add_bundle(
            f"{pif.label} ↔ {g5.label} RS-232",
            [
                (g5.pin("j51", "4"), pif.pin("3p51", "4"), "RS232 RX 1", COLOR_BLUE, "", "24"),
                (g5.pin("j51", "5"), pif.pin("3p51", "5"), "RS232 TX 1", COLOR_WHITE, "", "24"),
                (g5.pin("j51", "6"), pif.pin("3p51", "6"), "Signal GND", COLOR_ORANGE, "", "24"),
            ],
            shielded=True,
            twisted=True,
            notes="G5 Portable Interface 3P51 straight-through shielded RS-232 (Fig 5-24)",
        )

    # --- 5. Vertical Power (VP-X Pro / Sport & PPS) Dedicated ---
    if vpx_units or pps_units:
        vpx = vpx_units[0] if vpx_units else None
        pps = pps_units[0] if pps_units else None
        pps_ctrls = [b for b in rboxes if b.comp_id == "vp-pps-controls"]

        # 5a. VP-X ↔ PPS Main Bus Power & Starter Annunciator
        if vpx and pps:
            _add_bundle(
                f"{pps.label} ↔ {vpx.label} Bus & Starter",
                [
                    (pps.pin("power-studs", "BUS"), vpx.pin("pwr-lug", "1"), "Main Bus Out→In", COLOR_RED, "", "8"),
                    (pps.pin("j1", "10"), vpx.pin("j2", "11"), "Starter Annun", COLOR_WHITE, "", "22"),
                ],
                notes="PPS Main Bus Out (80A, 6/8 AWG) to VP-X Power Lug + direct Starter Annunciator (no resistor needed w/ PPS)",
            )
            if pps_ctrls:
                ctrl = pps_ctrls[0]
                _add_bundle(
                    f"{vpx.label} / {ctrl.label} ↔ {pps.label} Starter",
                    [
                        (vpx.pin("j10", "1"), ctrl.pin("switches", "3"), "Starter Pwr (1A)", COLOR_WHITE, "", "18"),
                        (ctrl.pin("switches", "4"), pps.pin("j1", "3"), "Main Start En", COLOR_WHITE, "", "22"),
                    ],
                    notes="VP-X J10-1 (set 1A ECB) through momentary OFF-(ON) Starter Switch to PPS J1-3",
                )
            else:
                builder.add_advisory(
                    "warning",
                    f"Starter Safety: wire '{vpx.label}' J10-1 (set 1A ECB) through a momentary OFF-(ON) Starter Switch to '{pps.label}' J1-3 (MAIN BATT START EN) — NEVER connect J10-1 directly to J1-3 (always ON below 600 RPM).",
                )

        # 5b. PPS Controls ↔ PPS (Master/Batt/Alt switches & Fault LEDs)
        if pps and pps_ctrls:
            ctrl = pps_ctrls[0]
            _add_bundle(
                f"{ctrl.label} ↔ {pps.label} Controls & LEDs",
                [
                    (ctrl.pin("switches", "1"), pps.pin("j1", "7"), "Master Sw In", COLOR_WHITE, "", "22"),
                    (ctrl.pin("switches", "5"), pps.pin("j1", "1"), "Batt Dist En", COLOR_WHITE, "", "22"),
                    (ctrl.pin("switches", "6"), pps.pin("j1", "8"), "Alt Dist En", COLOR_WHITE, "", "22"),
                    (pps.pin("j1", "14"), ctrl.pin("leds", "1"), "Batt Fault LED+", COLOR_YELLOW, "", "22"),
                    (pps.pin("j1", "13"), ctrl.pin("leds", "2"), "Alt Fault LED+", COLOR_ORANGE, "", "22"),
                ],
                notes="PPS Master/Fault reset switches and annunciator LEDs",
            )

        # 5c. PPS ↔ EMS Current Shunts (Alternator & Battery, 1 mV/A @ 7.5V ref, twisted 22 AWG)
        if pps:
            ems_dynon = [b for b in rboxes if b.comp_id in SV_EMS_ALL_IDS]
            gea24s = [b for b in rboxes if b.comp_id in ("g3x-gea-24", "axis-gea-24")]
            gea110s_vp = [b for b in rboxes if b.comp_id == "axis-gea-110"]
            if ems_dynon:
                ems = ems_dynon[0]
                _add_bundle(
                    f"{pps.label} Alt Shunt → {ems.label}",
                    [
                        (pps.pin("j1", "19"), ems.pin("d37-ems", "24"), "Alt Curr +", COLOR_WHITE, COLOR_RED, "22"),
                        (pps.pin("j1", "18"), ems.pin("d37-ems", "25"), "Alt Curr -", COLOR_WHITE, COLOR_BLACK, "22"),
                    ],
                    twisted=True,
                    notes="PPS Alternator Current Shunt (1 mV/A) to Dynon SV-EMS Amps +/-",
                )
            elif gea24s:
                gea = gea24s[0]
                _add_bundle(
                    f"{pps.label} Shunts → {gea.label}",
                    [
                        (pps.pin("j1", "19"), gea.pin("j243", "37"), "Alt Curr +", COLOR_WHITE, COLOR_RED, "22"),
                        (pps.pin("j1", "18"), gea.pin("j243", "36"), "Alt Curr -", COLOR_WHITE, COLOR_BLACK, "22"),
                        (pps.pin("j1", "9"), gea.pin("j243", "35"), "Batt Curr +", COLOR_WHITE, COLOR_BLUE, "22"),
                        (pps.pin("j1", "20"), gea.pin("j243", "34"), "Batt Curr -", COLOR_BLUE, "", "22"),
                    ],
                    twisted=True,
                    notes="PPS Alternator (Shunt 1) & Battery (Shunt 2) current shunts to GEA 24 J243",
                )
            elif gea110s_vp:
                gea = gea110s_vp[0]
                _add_bundle(
                    f"{pps.label} Shunts → {gea.label}",
                    [
                        (pps.pin("j1", "19"), gea.pin("j1102", "35"), "Alt Curr +", COLOR_WHITE, COLOR_RED, "22"),
                        (pps.pin("j1", "18"), gea.pin("j1102", "55"), "Alt Curr -", COLOR_WHITE, COLOR_BLACK, "22"),
                        (pps.pin("j1", "9"), gea.pin("j1102", "36"), "Batt Curr +", COLOR_WHITE, COLOR_BLUE, "22"),
                        (pps.pin("j1", "20"), gea.pin("j1102", "56"), "Batt Curr -", COLOR_BLUE, "", "22"),
                    ],
                    twisted=True,
                    notes="PPS Alternator (Shunt 1) & Battery (Shunt 2) current shunts to GEA 110 J1102",
                )

        # 5d. VP-X Companion Accessories & Primary EFIS Power (J12-9)
        if vpx:
            # Primary EFIS Power (J12-9, 5A ALWAYS ON) to the same EFIS wired to J1-20/21/22
            if not has_acm and hdx_displays:
                p_disp = hdx_displays[0]
                _add_bundle(
                    f"{vpx.label} Primary EFIS Power → {p_disp.label}",
                    [
                        (vpx.pin("j12", "9"), p_disp.pin("d37-main", "1"), "EFIS Power 1", COLOR_WHITE, "", "20"),
                        (vpx.pin("j12", "9"), p_disp.pin("d37-main", "20"), "EFIS Power 2", COLOR_WHITE, "", "20"),
                    ],
                    notes="VP-X J12-9 (5A ALWAYS ON) to primary HDX D37 pins 1 & 20 spliced into single wire (Sec 5.10)",
                    allow_shared_src=True,
                )
            elif garmin_gdus:
                p_gdu = garmin_gdus[0]
                mc = _garmin_pfd_main_conn(p_gdu)
                if mc:
                    _add_bundle(
                        f"{vpx.label} Primary EFIS Power → {p_gdu.label}",
                        [(vpx.pin("j12", "9"), p_gdu.pin(mc, "32"), "EFIS Power 1", COLOR_WHITE, "", "20")],
                        notes="VP-X J12-9 (5A ALWAYS ON) to primary Garmin GDU Power 1 (Sec 5.10)",
                    )

            # Ray Allen POS-12 Flap Position Sensor
            for pos12 in [b for b in rboxes if b.comp_id == "vp-ray-allen-pos12"]:
                _add_bundle(
                    f"{pos12.label} ↔ {vpx.label}",
                    [
                        (pos12.pin("leads", "1"), vpx.pin("j1", "17"), "Flap Pos +5V", COLOR_GREEN, "", "24"),
                        (pos12.pin("leads", "2"), vpx.pin("j1", "18"), "Flap Pos Sig", COLOR_ORANGE, "", "24"),
                        (pos12.pin("leads", "3"), vpx.pin("j1", "19"), "Flap Pos GND", COLOR_BLUE, "", "24"),
                    ],
                    notes="Ray Allen POS-12 flap position sensor to VP-X J1-17/18/19",
                )

            # Ray Allen Trim Servos (1st = Pitch J1-8..12, 2nd = Roll J1-3..7)
            trim_servos = [b for b in rboxes if b.comp_id == "vp-ray-allen-trim"]
            trim_slots = [
                ("Pitch Trim", ("8", "9", "10", "11", "12")),
                ("Roll Trim", ("3", "4", "5", "6", "7")),
            ]
            for servo, (t_lbl, (p1, p2, p3, p4, p5)) in zip(trim_servos, trim_slots):
                _add_bundle(
                    f"{servo.label} ({t_lbl}) ↔ {vpx.label}",
                    [
                        (servo.pin("leads", "1"), vpx.pin("j1", p1), f"{t_lbl} GND", COLOR_BLUE, "", "24"),
                        (servo.pin("leads", "2"), vpx.pin("j1", p2), f"{t_lbl} Pos", COLOR_ORANGE, "", "24"),
                        (servo.pin("leads", "3"), vpx.pin("j1", p3), f"{t_lbl} +5V", COLOR_GREEN, "", "24"),
                        (servo.pin("leads", "4"), vpx.pin("j1", p4), f"{t_lbl} Mtr A", COLOR_WHITE, "", "22"),
                        (servo.pin("leads", "5"), vpx.pin("j1", p5), f"{t_lbl} Mtr B", COLOR_GRAY, "", "22"),
                    ],
                    notes=f"Ray Allen {t_lbl} servo 5-wire interface to VP-X J1",
                )

            # VP-X Panel Switches
            for psw in [b for b in rboxes if b.comp_id == "vp-panel-switches"]:
                sw_pairs = [
                    (psw.pin("trim-flap-sw", str(i)), vpx.pin("j2", str(13 + i)), f"Trim/Flap Sw {i}", COLOR_WHITE, "", "22")
                    for i in range(1, 7)
                ] + [
                    (psw.pin("panel-sw", str(i)), vpx.pin("j2", str(i)), f"Panel Sw {i}", COLOR_WHITE, "", "22")
                    for i in range(1, 11)
                ]
                _add_bundle(
                    f"{psw.label} ↔ {vpx.label} J2",
                    sw_pairs,
                    notes="VP-X panel, trim, and flap switch inputs (switch-to-ground)",
                )

            # Key VP-X & PPS advisories
            builder.add_advisory(
                "info",
                f"VP-X setup: configure EFIS serial port to 57600 bps 'Vertical Power / VP-X', and run two separate 18 AWG Black ground wires from '{vpx.label}' J10-9 and J12-4 to the main ground block.",
            )
            if any(b.comp_id in ("g3x-gsa-28", "axis-gsa-28") for b in rboxes):
                builder.add_advisory(
                    "info",
                    "Garmin GSA 28 auto-trim + VP-X detected: route trim motor White/Gray leads through GSA 28 pins 11–14 and set VP-X variable trim speed = 0 (VP-X Sec 5.19g).",
                )
        if pps:
            builder.add_advisory(
                "info",
                f"PPS grounding: bond '{pps.label}' 10-32 GND stud (≤2.5 mΩ) and ground BOTH J1-26 & J1-27 (≤24 in); tie J1-1 & J1-8 to GND in Basic installs (or via SPST reset switches).",
            )

    # --- 6. Advanced Flight Systems ACM Central Hub Interconnects ---
    if acm_units:
        acm = acm_units[0]

        # 6a. ACM efis-pfd / efis-mfd ↔ Dynon SkyView HDX Displays (Harness P/N 57200)
        efis_slots = ["efis-pfd", "efis-mfd"]
        for disp, slot_cid in zip(hdx_displays, efis_slots):
            hdx_acm_pairs = [
                (acm.pin(slot_cid, "1"), disp.pin("d37-main", "1"), "EFIS Power 1", COLOR_RED, "", "22"),
                (acm.pin(slot_cid, "2"), disp.pin("d37-main", "20"), "EFIS Power 2", COLOR_RED, "", "22"),
                (acm.pin(slot_cid, "14"), disp.pin("d37-main", "21"), "EFIS GND 1", COLOR_BLACK, "", "22"),
                (acm.pin(slot_cid, "15"), disp.pin("d37-main", "22"), "EFIS GND 2", COLOR_BLACK, "", "22"),
                (acm.pin(slot_cid, "13"), disp.pin("d37-main", "2"), "Backup Bat +", COLOR_RED, "", "22"),
                (acm.pin(slot_cid, "25"), disp.pin("d37-main", "23"), "Backup Bat GND", COLOR_BLACK, "", "22"),
                (disp.pin("d37-main", "4"), acm.pin(slot_cid, "5"), "Ser 1 TX (ACM)", COLOR_YELLOW, "", "22"),
                (acm.pin(slot_cid, "18"), disp.pin("d37-main", "3"), "Ser 1 RX (ACM)", COLOR_YELLOW, COLOR_WHITE, "22"),
                (disp.pin("d37-main", "6"), acm.pin(slot_cid, "6"), "Ser 2 TX (ELT)", COLOR_BROWN, COLOR_PURPLE, "22"),
                (acm.pin(slot_cid, "19"), disp.pin("d37-main", "5"), "Ser 2 RX (ELT)", COLOR_BROWN, COLOR_ORANGE, "22"),
                (disp.pin("d37-main", "8"), acm.pin(slot_cid, "7"), "Ser 3 TX (XPDR)", COLOR_GREEN, "", "22"),
                (acm.pin(slot_cid, "20"), disp.pin("d37-main", "7"), "Ser 3 RX (XPDR)", COLOR_GREEN, COLOR_WHITE, "22"),
                (disp.pin("d37-main", "10"), acm.pin(slot_cid, "8"), "Ser 4 TX (ADSB)", COLOR_BLUE, "", "22"),
                (acm.pin(slot_cid, "21"), disp.pin("d37-main", "9"), "Ser 4 RX (ADSB)", COLOR_BLUE, COLOR_GREEN, "22"),
                (disp.pin("d37-main", "12"), acm.pin(slot_cid, "9"), "Ser 5 TX (GPS)", COLOR_ORANGE, "", "22"),
                (acm.pin(slot_cid, "22"), disp.pin("d37-main", "11"), "Ser 5 RX (GPS)", COLOR_ORANGE, COLOR_GRAY, "22"),
                (disp.pin("d37-main", "29"), acm.pin(slot_cid, "12"), "GPS +8V", COLOR_RED, "", "22"),
                (acm.pin(slot_cid, "24"), disp.pin("d37-main", "24"), "GPS GND", COLOR_BLACK, "", "22"),
                (disp.pin("d37-main", "13"), acm.pin(slot_cid, "11"), "Audio Left", COLOR_ORANGE, COLOR_BLUE, "22"),
                (disp.pin("d37-main", "31"), acm.pin(slot_cid, "10"), "Audio Right", COLOR_BLUE, COLOR_ORANGE, "22"),
                (acm.pin(slot_cid, "23"), disp.pin("d37-main", "30"), "Audio GND", COLOR_WHITE, COLOR_BLUE, "22"),
                (disp.pin("d37-main", "26"), acm.pin(slot_cid, "17"), "Dim PWM", COLOR_WHITE, "", "22"),
                (acm.pin(slot_cid, "3"), disp.pin("d37-main", "27"), "Discrete 1", COLOR_WHITE, "", "22"),
                (acm.pin(slot_cid, "16"), disp.pin("d37-main", "14"), "Discrete 2", COLOR_WHITE, "", "22"),
                (acm.pin(slot_cid, "4"), disp.pin("d37-main", "15"), "Discrete 3", COLOR_WHITE, "", "22"),
            ]
            _add_bundle(
                f"{acm.label} ({slot_cid.upper()}) ↔ {disp.label}",
                hdx_acm_pairs,
                notes="AFS ACM Quick Panel EFIS harness P/N 57200 (Power, Bat, Serial 1–5, GPS, Audio, Dim)",
            )

        # 6b. ACM ↔ AF-5000 EFIS (Harness P/N 57100)
        af5000s = [b for b in rboxes if b.comp_id == "acm-af-5000"]
        remaining_efis_slots = efis_slots[len(hdx_displays):]
        for af, slot_cid in zip(af5000s, remaining_efis_slots):
            af_pairs = [
                (af.pin("d25-main", p_af), acm.pin(slot_cid, p_acm), f"AF5K {p_af}↔{p_acm}", None, None, "22")
                for p_af, p_acm in (
                    ("1", "1"), ("15", "2"), ("2", "14"), ("3", "15"), ("17", "3"), ("20", "16"),
                    ("8", "4"), ("14", "17"), ("11", "5"), ("23", "18"), ("10", "6"), ("22", "19"),
                    ("13", "7"), ("25", "20"), ("4", "8"), ("5", "21"), ("18", "11"), ("16", "23"),
                )
            ] + [
                (af.pin("d15-exp", p_af), acm.pin(slot_cid, p_acm), f"AF5K Exp {p_af}↔{p_acm}", None, None, "22")
                for p_af, p_acm in (("2", "9"), ("10", "22"), ("1", "12"), ("9", "24"), ("6", "13"), ("15", "25"))
            ]
            _add_bundle(
                f"{acm.label} ({slot_cid.upper()}) ↔ {af.label}",
                af_pairs,
                notes="AFS ACM to AF-5000 EFIS harness P/N 57100",
            )
            # Also connect AF-5000 d15-exp SV-NET pins to a free sv-net port on ACM
            for sv_cid in ("sv-net-1", "sv-net-2", "sv-net-3", "sv-net-4"):
                if builder.is_pin_free(acm.pin(sv_cid, "1")) and builder.is_pin_free(af.pin("d15-exp", "7")):
                    _add_bundle(
                        f"{acm.label} ({sv_cid.upper()}) ↔ {af.label} SV-NET",
                        [
                            (af.pin("d15-exp", p_af), acm.pin(sv_cid, p_sv), f"SV-NET {p_sv}", None, None, "22")
                            for p_af, p_sv in (("7", "1"), ("3", "2"), ("5", "3"), ("11", "4"), ("14", "6"), ("8", "7"), ("4", "8"), ("12", "9"))
                        ],
                        twisted=True,
                        notes="AF-5000 Expansion D15 SkyView Network link to ACM",
                    )
                    break

        # 6c. ACM xpndr-gps-adsb ↔ SV-XPNDR, SV-GPS / AF-GPS, SV-ADSB (Harness P/N 57500)
        for xpndr in [b for b in rboxes if b.comp_id in SV_XPNDR_IDS]:
            _add_bundle(
                f"{acm.label} ↔ {xpndr.label}",
                [
                    (acm.pin("xpndr-gps-adsb", "1"), xpndr.pin("d25-xpndr", "15"), "XPNDR Power", COLOR_RED, "", "22"),
                    (acm.pin("xpndr-gps-adsb", "9"), xpndr.pin("d25-xpndr", "14"), "XPNDR GND", COLOR_BLACK, "", "22"),
                    (acm.pin("xpndr-gps-adsb", "11"), xpndr.pin("d25-xpndr", "5"), "XPNDR RX", COLOR_WHITE, COLOR_BLUE, "22"),
                    (xpndr.pin("d25-xpndr", "7"), acm.pin("xpndr-gps-adsb", "3"), "XPNDR TX", COLOR_BLUE, COLOR_ORANGE, "22"),
                    (acm.pin("xpndr-gps-adsb", "10"), xpndr.pin("d25-xpndr", "3"), "XPNDR GPS In", COLOR_ORANGE, COLOR_BLUE, "22"),
                ],
                notes="ACM XPNDR-GPS-ADSB harness P/N 57500 to SV-XPNDR",
            )
            break

        acm_gps_candidates = [b for b in rboxes if b.comp_id in (SV_GPS_PIGTAIL_IDS | {"acm-af-gps"})]
        if acm_gps_candidates:
            gps = acm_gps_candidates[0]
            if gps.comp_id == "acm-af-gps":
                _add_bundle(
                    f"{acm.label} ↔ {gps.label}",
                    [
                        (acm.pin("xpndr-gps-adsb", "4"), gps.pin("d9-gps", "1"), "GPS +8V", COLOR_ORANGE, "", "22"),
                        (acm.pin("xpndr-gps-adsb", "12"), gps.pin("d9-gps", "5"), "GPS GND", COLOR_BLACK, "", "22"),
                        (gps.pin("d9-gps", "3"), acm.pin("xpndr-gps-adsb", "5"), "GPS TX", COLOR_PURPLE, COLOR_GRAY, "22"),
                        (acm.pin("xpndr-gps-adsb", "13"), gps.pin("d9-gps", "2"), "GPS RX", COLOR_ORANGE, COLOR_GRAY, "22"),
                    ],
                    notes="ACM XPNDR-GPS-ADSB harness P/N 57500 to AF-GPS",
                )
            else:
                _add_bundle(
                    f"{acm.label} ↔ {gps.label}",
                    [
                        (acm.pin("xpndr-gps-adsb", "4"), gps.pin("pigtail-4w", "1"), "GPS +8V", COLOR_ORANGE, "", "22"),
                        (acm.pin("xpndr-gps-adsb", "12"), gps.pin("pigtail-4w", "2"), "GPS GND", COLOR_BLACK, "", "22"),
                        (gps.pin("pigtail-4w", "3"), acm.pin("xpndr-gps-adsb", "5"), "GPS TX", COLOR_PURPLE, COLOR_GRAY, "22"),
                        (acm.pin("xpndr-gps-adsb", "13"), gps.pin("pigtail-4w", "4"), "GPS RX", COLOR_ORANGE, COLOR_GRAY, "22"),
                    ],
                    notes="ACM XPNDR-GPS-ADSB harness P/N 57500 to SV-GPS-2020/250",
                )

        for adsb in [b for b in rboxes if b.comp_id in SV_ADSB_IDS]:
            _add_bundle(
                f"{acm.label} ↔ {adsb.label}",
                [
                    (acm.pin("xpndr-gps-adsb", "6"), adsb.pin("d9-adsb", "1"), "ADSB Power", COLOR_RED, "", "22"),
                    (acm.pin("xpndr-gps-adsb", "14"), adsb.pin("d9-adsb", "4"), "ADSB GND", COLOR_BLACK, "", "22"),
                    (acm.pin("xpndr-gps-adsb", "15"), adsb.pin("d9-adsb", "2"), "ADSB RX", COLOR_YELLOW, COLOR_WHITE, "22"),
                    (adsb.pin("d9-adsb", "3"), acm.pin("xpndr-gps-adsb", "7"), "ADSB TX", COLOR_YELLOW, "", "22"),
                ],
                notes="ACM XPNDR-GPS-ADSB harness P/N 57500 to SV-ADSB-472",
            )
            break

        # 6d. ACM backup-bat ↔ TCW IBBS or SV-BAT-320 (P/N 57260 / 57265)
        ibbs_units = [b for b in rboxes if b.comp_id in ("acm-tcw-ibbs", "afsefis-tcw-ibbs")]
        sv_bats = [b for b in rboxes if b.comp_id == "dynon-sv-bat-320"]
        if ibbs_units:
            ibbs = ibbs_units[0]
            _add_bundle(
                f"{acm.label} ↔ {ibbs.label}",
                [
                    (ibbs.pin("d15-ibbs", "12"), acm.pin("backup-bat", "1"), "IBBS PFD Out", COLOR_RED, "", "20"),
                    (ibbs.pin("d15-ibbs", "13"), acm.pin("backup-bat", "5"), "IBBS MFD Out", COLOR_RED, "", "20"),
                    (acm.pin("backup-bat", "2"), ibbs.pin("d15-ibbs", "5"), "IBBS Charge", COLOR_ORANGE, "", "20"),
                    (acm.pin("backup-bat", "3"), ibbs.pin("d15-ibbs", "7"), "IBBS Pass 1", COLOR_WHITE, "", "22"),
                    (acm.pin("backup-bat", "4"), ibbs.pin("d15-ibbs", "8"), "IBBS Pass 2", COLOR_WHITE, "", "22"),
                    (acm.pin("backup-bat", "6"), ibbs.pin("d15-ibbs", "9"), "IBBS GND", COLOR_BLACK, "", "20"),
                    (acm.pin("backup-bat", "6"), ibbs.pin("d15-ibbs", "1"), "IBBS Enable", COLOR_BLACK, "", "22"),
                    (acm.pin("backup-bat", "7"), ibbs.pin("d15-ibbs", "10"), "IBBS Warn", COLOR_YELLOW, "", "22"),
                    (acm.pin("backup-bat", "9"), ibbs.pin("d15-ibbs", "11"), "IBBS Test", COLOR_BLUE, "", "22"),
                ],
                notes="ACM BACKUP BAT harness P/N 57260 to TCW IBBS",
                allow_shared_src=True,
            )
        elif sv_bats:
            bat_slots = [("PFD Bat", "1", "6"), ("MFD Bat", "5", "9")]
            for bat, (blbl, p_pos, p_gnd) in zip(sv_bats, bat_slots):
                _add_bundle(
                    f"{acm.label} ({blbl}) ↔ {bat.label}",
                    [
                        (acm.pin("backup-bat", p_pos), bat.pin("molex-bat", "3"), "Backup Bat +", COLOR_RED, "", "22"),
                        (acm.pin("backup-bat", p_gnd), bat.pin("molex-bat", "1"), "Backup Bat GND", COLOR_BLACK, "", "22"),
                    ],
                    notes="ACM BACKUP BAT harness P/N 57265 to SV-BAT-320",
                )

        # 6e. ACM audio-panel ↔ SV-INTERCOM-2S & nav-com-1 ↔ SV-COM-425
        for ic in [b for b in rboxes if b.comp_id in SV_INTERCOM_IDS]:
            _add_bundle(
                f"{acm.label} ↔ {ic.label}",
                [
                    (acm.pin("audio-panel", "1"), ic.pin("d25-intercom", "13"), "Intercom Pwr", COLOR_RED, "", "22"),
                    (acm.pin("audio-panel", "14"), ic.pin("d25-intercom", "1"), "Intercom GND", COLOR_BLACK, "", "22"),
                    (acm.pin("audio-panel", "11"), ic.pin("d25-intercom", "19"), "EFIS Audio L", COLOR_BROWN, "", "22"),
                    (acm.pin("audio-panel", "10"), ic.pin("d25-intercom", "6"), "EFIS Audio R", COLOR_GRAY, "", "22"),
                    (acm.pin("audio-panel", "23"), ic.pin("d25-intercom", "20"), "EFIS Audio Lo", COLOR_BLACK, "", "22"),
                    (acm.pin("audio-panel", "13"), ic.pin("d25-intercom", "5"), "Dim PWM", COLOR_WHITE, "", "22"),
                    (acm.pin("audio-panel", "19"), ic.pin("d25-intercom", "10"), "Pilot PTT", COLOR_ORANGE, "", "22"),
                    (acm.pin("audio-panel", "24"), ic.pin("d25-intercom", "16"), "Copilot PTT", COLOR_ORANGE, "", "22"),
                    (acm.pin("audio-panel", "3"), ic.pin("d25-intercom", "14"), "COM 1 Audio Hi", COLOR_WHITE, "", "22"),
                    (ic.pin("d25-intercom", "25"), acm.pin("audio-panel", "4"), "COM 1 Mic Hi", COLOR_BLUE, "", "22"),
                    (ic.pin("d25-intercom", "12"), acm.pin("audio-panel", "18"), "COM 1 Mic Key", COLOR_YELLOW, "", "22"),
                    (acm.pin("audio-panel", "7"), ic.pin("d25-intercom", "7"), "COM 2 Audio Hi", COLOR_WHITE, "", "22"),
                    (ic.pin("d25-intercom", "15"), acm.pin("audio-panel", "8"), "COM 2 Mic Hi", COLOR_BLUE, "", "22"),
                ],
                shielded=True,
                notes="ACM AUDIO PANEL harness to SV-INTERCOM-2S",
            )
            break

        for com425 in [b for b in rboxes if b.comp_id == "dynon-sv-com-425"]:
            _add_bundle(
                f"{acm.label} NAV-COM 1 ↔ {com425.label}",
                [
                    (acm.pin("nav-com-1", "1"), com425.pin("d15-com425", "8"), "COM 1 Power", COLOR_RED, "", "20"),
                    (acm.pin("nav-com-1", "14"), com425.pin("d15-com425", "12"), "COM 1 GND", COLOR_BLACK, "", "20"),
                    (com425.pin("d15-com425", "10"), acm.pin("nav-com-1", "4"), "COM 1 Audio Hi", COLOR_WHITE, "", "22"),
                    (com425.pin("d15-com425", "9"), acm.pin("nav-com-1", "17"), "COM 1 Audio Lo", COLOR_BLACK, "", "22"),
                    (acm.pin("nav-com-1", "5"), com425.pin("d15-com425", "1"), "COM 1 Mic Hi", COLOR_BLUE, "", "22"),
                    (acm.pin("nav-com-1", "18"), com425.pin("d15-com425", "2"), "COM 1 Mic Lo", COLOR_BLACK, "", "22"),
                    (acm.pin("nav-com-1", "6"), com425.pin("d15-com425", "5"), "COM 1 PTT", COLOR_ORANGE, "", "22"),
                ],
                shielded=True,
                notes="ACM NAV-COM 1 harness P/N 57700 to SV-COM-425",
            )
            break

        # 6f. ACM ap-panel ↔ SV-AP-PANEL (1:1 pins 2..15)
        for ap in [b for b in rboxes if b.comp_id in SV_AP_PANEL_IDS]:
            _add_bundle(
                f"{acm.label} AP PANEL ↔ {ap.label}",
                [
                    (acm.pin("ap-panel", str(p)), ap.pin("d15-trim", str(p)), f"AP Trim {p}", None, None, "20" if p in (2, 7, 8, 9, 14, 15) else "22")
                    for p in range(2, 16)
                ],
                notes="ACM AP PANEL 1:1 harness to SV-AP-PANEL D15 (Pins 2–15)",
            )
            break

        # 6g. ACM ap-servos ↔ SV-AP-SERVO (1st Roll, 2nd Pitch, 3rd Yaw; P/N 57475)
        ap_servos = [b for b in rboxes if b.comp_id in SV_AP_SERVO_IDS]
        servo_maps = [
            ("Roll Servo", [("1", "7"), ("14", "2"), ("2", "1"), ("15", "6"), ("3", "8"), ("16", "4"), ("4", "3")]),
            ("Pitch Servo", [("5", "7"), ("18", "2"), ("6", "1"), ("19", "6"), ("7", "8"), ("20", "4"), ("8", "3")]),
            ("Yaw Servo", [("13", "7"), ("25", "2")]),
        ]
        for servo, (slbl, pin_pairs) in zip(ap_servos, servo_maps):
            _add_bundle(
                f"{acm.label} AP SERVOS ↔ {servo.label} ({slbl})",
                [
                    (acm.pin("ap-servos", p_acm), servo.pin("sv-net-servo", p_srv), f"{slbl} {p_srv}", None, None, "20" if p_srv in ("7", "2") else "22")
                    for p_acm, p_srv in pin_pairs
                ],
                twisted=True,
                notes=f"ACM AP SERVOS harness P/N 57475 ({slbl})",
            )

        # 6h. ACM panel-switches ↔ Master Switch & Lower Switch Modules (P/N 57820)
        for msw in [b for b in rboxes if b.comp_id == "acm-master-switch"]:
            _add_bundle(
                f"{acm.label} ↔ {msw.label}",
                [
                    (msw.pin("d9-panel", p_sw), acm.pin("panel-switches", p_acm), f"Master Sw {p_sw}", None, None, "22")
                    for p_sw, p_acm in (("1", "1"), ("2", "2"), ("3", "3"), ("4", "4"), ("5", "5"), ("6", "14"), ("7", "15"), ("8", "16"), ("9", "17"))
                ],
                notes="ACM PANEL SWITCHES harness P/N 57820 to Master Switch Module",
            )
            break

        for lsw in [b for b in rboxes if b.comp_id == "acm-lower-switch"]:
            _add_bundle(
                f"{acm.label} ↔ {lsw.label}",
                [
                    (lsw.pin("d15-panel", p_sw), acm.pin("panel-switches", p_acm), f"Lower Sw {p_sw}", None, None, "22")
                    for p_sw, p_acm in (
                        ("1", "18"), ("2", "19"), ("3", "20"), ("4", "21"), ("5", "22"),
                        ("6", "23"), ("7", "24"), ("8", "25"), ("9", "6"), ("10", "7"),
                        ("11", "8"), ("12", "9"), ("13", "10"), ("14", "11"), ("15", "12"),
                    )
                ],
                notes="ACM PANEL SWITCHES harness P/N 57820 to Lower Switch Module",
            )
            break

        # 6i. ACM control-sticks ↔ Stick Grips (1st Pilot, 2nd Copilot; P/N 57860)
        grips = [b for b in rboxes if b.comp_id == "acm-stick-grip"]
        grip_maps = [
            ("Pilot Stick", [("1", "3"), ("2", "2"), ("3", "10"), ("4", "9"), ("5", "8"), ("6", "4"), ("7", "12"), ("8", "1"), ("9", "11")]),
            ("Copilot Stick", [("1", "7"), ("2", "6"), ("3", "14"), ("4", "13"), ("5", "8"), ("6", "4"), ("7", "12"), ("8", "5"), ("9", "15")]),
        ]
        for grip, (glbl, gpairs) in zip(grips, grip_maps):
            _add_bundle(
                f"{acm.label} ↔ {grip.label} ({glbl})",
                [
                    (grip.pin("molex-12", p_g), acm.pin("control-sticks", p_a), f"{glbl} {p_g}", None, None, "22")
                    for p_g, p_a in gpairs
                ],
                notes=f"ACM CONTROL STICKS harness P/N 57860 ({glbl})",
                allow_shared_dst=True,
            )

        # 6j. ACM backup-efis ↔ Garmin G5 (P/N 57315) & CO Detector (P/N 57302)
        if g5_efis:
            g5 = g5_efis[0]
            _add_bundle(
                f"{acm.label} BACKUP EFIS ↔ {g5.label}",
                [
                    (acm.pin("backup-efis", "1"), g5.pin("j51", "7"), "G5 Power (5A)", COLOR_RED, "", "22"),
                    (acm.pin("backup-efis", "6"), g5.pin("j51", "9"), "G5 GND", COLOR_BLACK, "", "22"),
                    (acm.pin("backup-efis", "7"), g5.pin("j51", "4"), "MFD TX→G5 RX", COLOR_GREEN, COLOR_WHITE, "22"),
                    (g5.pin("j51", "5"), acm.pin("backup-efis", "2"), "G5 TX→MFD RX", COLOR_GREEN, "", "22"),
                ],
                shielded=True,
                notes="ACM BACKUP EFIS harness P/N 57315 to Garmin G5",
            )

        for co in [b for b in rboxes if b.comp_id == "acm-co-detector"]:
            _add_bundle(
                f"{acm.label} BACKUP EFIS ↔ {co.label}",
                [
                    (acm.pin("backup-efis", "5"), co.pin("d9-co", "1"), "CO Power (5A)", COLOR_RED, "", "22"),
                    (acm.pin("backup-efis", "9"), co.pin("d9-co", "5"), "CO GND", COLOR_BLACK, "", "22"),
                    (co.pin("d9-co", "7"), acm.pin("backup-efis", "3"), "CO TX", COLOR_PURPLE, "", "22"),
                    (acm.pin("backup-efis", "8"), co.pin("d9-co", "8"), "CO RX", COLOR_PURPLE, COLOR_GRAY, "22"),
                ],
                notes="ACM BACKUP EFIS harness P/N 57302 to CO Guardian 353P-201",
            )
            break

        # Key ACM advisories
        builder.add_advisory(
            "info",
            f"ACM setup: set '{acm.label}' rear DIP switches SW1 & SW2 for SkyView or AF-5000 before power-up; configure SkyView Serial 1=ACM-ECB, 2=ELT, 3=Transponder, 4=ADS-B, 5=GPS. Torque copper studs carefully (Red 1/4-20 ≤30 in-lbs, Black 10-32 ≤24 in-lbs) and keep AP switch ON before Master power-up.",
        )

    builder.commit_group(
        group_id="grp-dedicated-links",
        category="dedicated",
        title=f"Dedicated Module & Sensor Interconnects ({len(summary_items)} links)",
        subtitle="Config modules, OAT probes, backup batteries, power/hub harnesses & control panels",
        summary=", ".join(summary_items[:6]) + (f" (+{len(summary_items) - 6} more)" if len(summary_items) > 6 else ""),
        wires=wires,
        wire_groups=wire_groups,
    )

    # Track which axis-gtr-205r boxes should prefer HSDB over CAN (when an AXIS GDU is on the sheet)
    gtr205r_hsdb: Set[str] = set()
    if axis_gdus:
        for b in rboxes:
            if b.comp_id == "axis-gtr-205r":
                gtr205r_hsdb.add(b.box_id)
    return lpm_by_g5, gtr205r_hsdb


def _plan_serial_links(builder: _PlanBuilder, rboxes: List[ResolvedBox], *, has_acm: bool = False) -> None:
    wires: List[Dict[str, Any]] = []
    wire_groups: List[Dict[str, Any]] = []
    summary_items: List[str] = []

    hdx_displays = [b for b in rboxes if b.comp_id in HDX_DISPLAY_IDS]
    g3x_gdus = [b for b in rboxes if b.comp_id in G3X_GDU_ALL_MAIN_CONNS]
    axis_gdus = [b for b in rboxes if b.comp_id in AXIS_GDU_MAIN_CONNS]
    gsu25_g3x = [b for b in rboxes if b.comp_id == "g3x-gsu-25"]
    gsu25_axis = [b for b in rboxes if b.comp_id == "axis-gsu-25"]
    g5_efis = [b for b in rboxes if b.comp_id == "g5-efi"]
    vpx_units = [b for b in rboxes if b.comp_id in VPX_UNIT_IDS]

    def _add_serial_bundle(
        name: str,
        pairs: Sequence[Tuple[Optional[ResolvedPin], Optional[ResolvedPin], str, Optional[str], Optional[str], str]],
        *,
        shielded: bool = True,
        notes: str = "",
        allow_shared_src: bool = False,
        allow_shared_dst: bool = False,
    ) -> int:
        indices: List[int] = []
        for pa, pb, lbl, col, stripe, awg in pairs:
            idx = builder.add_wire(
                wires,
                pa,
                pb,
                label=lbl,
                color=col,
                stripe_color=stripe,
                awg=awg,
                shielded=shielded,
                notes=notes,
                allow_shared_src=allow_shared_src,
                allow_shared_dst=allow_shared_dst,
            )
            if idx is not None:
                indices.append(idx)
        if len(indices) >= 2:
            wire_groups.append(
                {
                    "name": name,
                    "shielded": shielded,
                    "twisted": True,
                    "drainMode": "gnd" if shielded else "none",
                    "wireIndices": indices,
                }
            )
        if indices:
            summary_items.append(name)
        return len(indices)

    # --- 1. Dynon HDX RS-232 Serial Port Allocator (skipped when ACM centralizes HDX Serial 1-5) ---
    if hdx_displays and not has_acm:
        used_hdx_ports: Set[int] = set()

        def _hdx_port_free(port_num: int, rx_pin: str, tx_pin: str) -> bool:
            if port_num in used_hdx_ports:
                return False
            if not builder.skip_wired_pins:
                return True
            return all(
                builder.is_pin_free(d.pin("d37-main", rx_pin)) and builder.is_pin_free(d.pin("d37-main", tx_pin))
                for d in hdx_displays
            )

        def _alloc_hdx_port(preferred_order: Sequence[Tuple[int, str, str]]) -> Optional[Tuple[int, str, str]]:
            for pnum, rxp, txp in preferred_order:
                if _hdx_port_free(pnum, rxp, txp):
                    used_hdx_ports.add(pnum)
                    return (pnum, rxp, txp)
            return None

        # 1a. SV-GPS-2020 (preferred Serial 5) & SV-GPS-250 / AF-GPS (Serial 5 if lone, else Serial 4/3)
        gps_units = sorted(
            [b for b in rboxes if b.comp_id in SV_GPS_PIGTAIL_IDS],
            key=lambda b: (0 if b.comp_id == "dynon-sv-gps-2020" else 1, b.x, b.y),
        )
        for idx, gps in enumerate(gps_units):
            gps_tx_pin = gps.pin("pigtail-4w", "3")
            if builder.skip_wired_pins and gps_tx_pin is not None and gps_tx_pin.key in builder.existing_wired_pins:
                builder.skipped_existing += 4 * len(hdx_displays)
                continue
            order = [(5, "11", "12"), (4, "9", "10"), (3, "7", "8")] if idx == 0 else [(4, "9", "10"), (3, "7", "8"), (2, "5", "6")]
            alloc = _alloc_hdx_port(order)
            if not alloc:
                builder.add_advisory("warning", f"No free HDX serial port available for '{gps.label}'.")
                continue
            pnum, d_rx, d_tx = alloc
            for disp in hdx_displays:
                _add_serial_bundle(
                    f"{gps.label} ↔ {disp.label} Ser {pnum}",
                    [
                        (gps.pin("pigtail-4w", "1"), disp.pin("d37-main", "29"), "GPS +8V", COLOR_ORANGE, "", "22"),
                        (gps.pin("pigtail-4w", "2"), disp.pin("d37-main", "24"), "GPS GND", COLOR_BLACK, "", "22"),
                        (gps.pin("pigtail-4w", "3"), disp.pin("d37-main", d_rx), f"Ser {pnum} RX", COLOR_GRAY, COLOR_PURPLE, "22"),
                        (gps.pin("pigtail-4w", "4"), disp.pin("d37-main", d_tx), f"Ser {pnum} TX", COLOR_GRAY, COLOR_ORANGE, "22"),
                    ],
                    shielded=False,
                    notes=f"Dynon {gps.label} on recommended Serial Port {pnum} (parallel to all HDX displays)",
                    allow_shared_src=True,
                    allow_shared_dst=(idx > 0),  # 2nd GPS splices onto 8V/GND
                )

        # 1b. SV-XPNDR, SV-ADSB-472, SV-AUDIO-6BTR, Encoder Converter on free Serial 1–4
        hdx_serial_periphs: List[Tuple[ResolvedBox, str, str, Optional[str], str]] = []
        for b in rboxes:
            if b.comp_id in SV_XPNDR_IDS:
                hdx_serial_periphs.append((b, "d25-xpndr", "5", "7", "Transponder RS-232"))
            elif b.comp_id in SV_ADSB_IDS:
                hdx_serial_periphs.append((b, "d9-adsb", "2", "3", "ADS-B In RS-232"))
            elif b.comp_id == "dynon-sv-audio-6btr":
                hdx_serial_periphs.append((b, "j1-hd44", "26", "24", "Audio Panel RS-232"))
            elif b.comp_id == "dynon-encoder-gray-converter":
                hdx_serial_periphs.append((b, "skyview-in", "1", None, "Altitude Encoder RS-232"))

        for periph, pcid, p_rx, p_tx, desc in hdx_serial_periphs:
            prx_pin = periph.pin(pcid, p_rx)
            if builder.skip_wired_pins and prx_pin is not None and prx_pin.key in builder.existing_wired_pins:
                builder.skipped_existing += 2 * len(hdx_displays)
                continue
            alloc = _alloc_hdx_port(HDX_SERIAL_1_TO_4)
            if not alloc:
                builder.add_advisory("warning", f"No free HDX serial port (1–4) available for '{periph.label}'.")
                continue
            pnum, d_rx, d_tx = alloc
            for disp in hdx_displays:
                pairs = [
                    (disp.pin("d37-main", d_tx), periph.pin(pcid, p_rx), f"Ser {pnum} TX→RX", COLOR_ORANGE, "", "22"),
                ]
                if p_tx is not None:
                    pairs.append(
                        (periph.pin(pcid, p_tx), disp.pin("d37-main", d_rx), f"Ser {pnum} RX←TX", COLOR_PURPLE, "", "22")
                    )
                else:
                    gnd_p = disp.pin("d37-main", "21") or disp.pin("d37-main", "22")
                    pairs.append((gnd_p, periph.pin(pcid, "2"), "Serial GND", COLOR_BLACK, "", "22"))
                _add_serial_bundle(
                    f"{disp.label} Ser {pnum} ↔ {periph.label}",
                    pairs,
                    shielded=False,
                    notes=f"Dynon {desc} on Serial Port {pnum} (parallel to all HDX displays)",
                    allow_shared_src=True,
                    allow_shared_dst=True,
                )

        # 1c. Vertical Power VP-X ↔ ALL Dynon HDX displays (57600 bps, prefer Serial Port 2 per VP-X Fig p.36)
        if vpx_units:
            vpx = vpx_units[0]
            vpx_tx = vpx.pin("j1", "20")
            if builder.skip_wired_pins and vpx_tx is not None and vpx_tx.key in builder.existing_wired_pins:
                builder.skipped_existing += 3 * len(hdx_displays)
            else:
                vpx_order = [(2, "5", "6"), (1, "3", "4"), (3, "7", "8"), (4, "9", "10")]
                alloc = _alloc_hdx_port(vpx_order)
                if alloc:
                    pnum, d_rx, d_tx = alloc
                    for disp in hdx_displays:
                        _add_serial_bundle(
                            f"{vpx.label} ↔ {disp.label} Ser {pnum}",
                            [
                                (vpx.pin("j1", "20"), disp.pin("d37-main", d_rx), f"VP-X TX→Ser {pnum} RX", COLOR_WHITE, COLOR_GREEN, "24"),
                                (disp.pin("d37-main", d_tx), vpx.pin("j1", "22"), f"Ser {pnum} TX→VP-X RX", COLOR_WHITE, COLOR_BLUE, "24"),
                                (vpx.pin("j1", "21"), disp.pin("d37-main", "21"), "VP-X Serial GND", COLOR_WHITE, COLOR_ORANGE, "24"),
                            ],
                            shielded=True,
                            notes=f"Vertical Power VP-X RS-232 (57600 bps, M27500-24TG3T14 3C shielded; tie shield at VP-X end only) on HDX Serial {pnum}",
                            allow_shared_src=True,
                            allow_shared_dst=True,
                        )
                else:
                    builder.add_advisory("warning", f"No free HDX serial port (1–4) available for '{vpx.label}'.")

    # --- 2. Garmin G3X & AXIS RS-232 ---
    # 2a. Backup RS-232: GSU 25 ↔ PFD1 rear connector
    if gsu25_g3x:
        g3x_4xx = [b for b in g3x_gdus if b.comp_id in G3X_GDU_4XX_CONNS]
        if g3x_4xx:
            gsu, pfd = gsu25_g3x[0], g3x_4xx[0]
            _, rear_cid = G3X_GDU_4XX_CONNS[pfd.comp_id]
            _add_serial_bundle(
                f"{gsu.label} ↔ {pfd.label} Backup RS-232",
                [
                    (pfd.pin(rear_cid, "4"), gsu.pin("j251", "4"), "Backup TX→RX", COLOR_WHITE, "", "22"),
                    (gsu.pin("j251", "5"), pfd.pin(rear_cid, "5"), "Backup RX←TX", COLOR_BLUE, "", "22"),
                    (pfd.pin(rear_cid, "6"), gsu.pin("j251", "6"), "RS232 GND", COLOR_BLACK, "", "22"),
                ],
                notes="GSU 25 #1 to GDU 4XX backup RS-232",
            )

    if gsu25_axis and axis_gdus:
        gsu, pfd = gsu25_axis[0], axis_gdus[0]
        _, rear_cid, _ = AXIS_GDU_MAIN_CONNS[pfd.comp_id]
        _add_serial_bundle(
            f"{gsu.label} ↔ {pfd.label} Backup RS-232",
            [
                (pfd.pin(rear_cid, "4"), gsu.pin("j251", "4"), "Backup TX6→RX1", COLOR_WHITE, "", "24"),
                (gsu.pin("j251", "5"), pfd.pin(rear_cid, "5"), "Backup RX6←TX1", COLOR_BLUE, "", "24"),
                (pfd.pin(rear_cid, "9"), gsu.pin("j251", "9"), "RS232 GND", COLOR_BLACK, "", "24"),
            ],
            notes="AXIS GSU 25 to GDU backup RS-232 Port 6 (Fig B-1.4)",
        )

    # 2b. Transponder ↔ GSU 25 j252 RS-232 #3 (TX3=9, RX3=10, GND=11)
    if gsu25_g3x:
        gsu = gsu25_g3x[0]
        xpdr_specs = [
            ("g3x-gtx-23es", "j2301", "22", "23", "43"),
            ("g3x-gtx-345-45r", "p3251", "31", "9", "52"),
            ("g3x-gtx-335-35r", "p3251", "31", "9", "52"),
            ("g3x-gnx-375", "p3751", "31", "9", "52"),
        ]
        for cid_comp, xconn, x_rx, x_tx, x_gnd in xpdr_specs:
            xp = next((b for b in rboxes if b.comp_id == cid_comp), None)
            if xp is None:
                continue
            if not (builder.is_pin_free(gsu.pin("j252", "9")) and builder.is_pin_free(gsu.pin("j252", "10"))):
                break
            _add_serial_bundle(
                f"{gsu.label} RS-232 #3 ↔ {xp.label}",
                [
                    (gsu.pin("j252", "9"), xp.pin(xconn, x_rx), "XPDR RS232 TX→RX", COLOR_WHITE, "", "22"),
                    (xp.pin(xconn, x_tx), gsu.pin("j252", "10"), "XPDR RS232 RX←TX", COLOR_BLUE, "", "22"),
                    (gsu.pin("j252", "11"), xp.pin(xconn, x_gnd), "RS232 GND", COLOR_BLACK, "", "22"),
                ],
                notes="Transponder control & altitude RS-232 to GSU 25 J252 Port 3",
            )
            # GPS 20A → GTX 23ES ADS-B+ RS-232 #2
            if cid_comp == "g3x-gtx-23es":
                gps20a = next((b for b in rboxes if b.comp_id == "g3x-gps-20a"), None)
                if gps20a:
                    _add_serial_bundle(
                        f"{gps20a.label} → {xp.label} ADS-B+",
                        [
                            (gps20a.pin("j201", "5"), xp.pin("j2301", "24"), "ADS-B+ GPS TX", COLOR_GREEN, "", "22"),
                            (gps20a.pin("j201", "6"), xp.pin("j2301", "50"), "RS232 GND", COLOR_BLACK, "", "22"),
                        ],
                        notes="GPS 20A WAAS ADS-B+ position feed to GTX 23ES RS-232 In 2",
                    )
            break

    # 2c. GDU RS-232 Port Allocator (G3X & AXIS)
    def _alloc_gdu_rs232(gdu: ResolvedBox) -> Optional[Tuple[str, str, str, str, str]]:
        if gdu.comp_id in G3X_GDU_ALL_MAIN_CONNS:
            mc = G3X_GDU_ALL_MAIN_CONNS[gdu.comp_id]
            ports = G3X_37X_RS232_PORTS if gdu.comp_id == "g3x-gdu-370-375" else G3X_4XX_RS232_PORTS
        elif gdu.comp_id in AXIS_GDU_MAIN_CONNS:
            mc = AXIS_GDU_MAIN_CONNS[gdu.comp_id][0]
            ports = AXIS_MAIN_RS232_PORTS
        else:
            return None
        for pname, txp, rxp, gndp in ports:
            if builder.is_pin_free(gdu.pin(mc, txp)) and builder.is_pin_free(gdu.pin(mc, rxp)):
                return (pname, mc, txp, rxp, gndp)
        return None

    garmin_gdus = g3x_gdus + axis_gdus
    if garmin_gdus:
        pfd1 = garmin_gdus[0]
        pfd2 = garmin_gdus[1] if len(garmin_gdus) >= 2 else None

        # GMC 305 / 307 RS-232 Port 1 ↔ PFD1 (+ Port 2 ↔ GSA 28)
        gsa28s = [b for b in rboxes if b.comp_id in ("g3x-gsa-28", "axis-gsa-28")]
        for gmc in [b for b in rboxes if b.comp_id in ("g3x-gmc-305", "g3x-gmc-307")]:
            gcid = "j3051" if gmc.comp_id == "g3x-gmc-305" else "j3071"
            if builder.is_pin_free(gmc.pin(gcid, "1")):
                alloc = _alloc_gdu_rs232(pfd1)
                if alloc:
                    pname, mc, d_tx, d_rx, d_gnd = alloc
                    _add_serial_bundle(
                        f"{gmc.label} ↔ {pfd1.label} {pname}",
                        [
                            (gmc.pin(gcid, "1"), pfd1.pin(mc, d_rx), "GMC TX→RX", COLOR_WHITE, "", "22"),
                            (pfd1.pin(mc, d_tx), gmc.pin(gcid, "2"), "GMC RX←TX", COLOR_BLUE, "", "22"),
                            (gmc.pin(gcid, "6"), pfd1.pin(mc, d_gnd), "RS232 GND", COLOR_BLACK, "", "22"),
                        ],
                        notes=f"{gmc.label} RS-232 Port 1 to {pfd1.label} {pname}",
                    )
            if gsa28s:
                _add_serial_bundle(
                    f"{gmc.label} ↔ {gsa28s[0].label} RS-232",
                    [
                        (gmc.pin(gcid, "3"), gsa28s[0].pin("j281", "8"), "GMC TX2→Servo RX", COLOR_WHITE, "", "22"),
                        (gsa28s[0].pin("j281", "7"), gmc.pin(gcid, "4"), "GMC RX2←Servo TX", COLOR_BLUE, "", "22"),
                        (gmc.pin(gcid, "8"), gsa28s[0].pin("j281", "9"), "RS232 GND", COLOR_BLACK, "", "22"),
                    ],
                    notes=f"{gmc.label} RS-232 Port 2 to Roll GSA 28",
                )

        # GTX 345/45R Connext RS-232 ↔ GDU
        for gtx in [b for b in rboxes if b.comp_id == "g3x-gtx-345-45r"]:
            if not builder.is_pin_free(gtx.pin("p3251", "8")):
                builder.skipped_existing += 3
                continue
            alloc = _alloc_gdu_rs232(pfd1)
            if alloc:
                pname, mc, d_tx, d_rx, d_gnd = alloc
                _add_serial_bundle(
                    f"{gtx.label} Connext ↔ {pfd1.label} {pname}",
                    [
                        (gtx.pin("p3251", "8"), pfd1.pin(mc, d_rx), "Connext TX→RX", COLOR_WHITE, "", "22"),
                        (pfd1.pin(mc, d_tx), gtx.pin("p3251", "30"), "Connext RX←TX", COLOR_BLUE, "", "22"),
                        (gtx.pin("p3251", "51"), pfd1.pin(mc, d_gnd), "RS232 GND", COLOR_BLACK, "", "22"),
                    ],
                    notes="GTX 345/45R Connext ADS-B In RS-232 to GDU",
                )

        # GDL 39/39R ↔ GDU
        for gdl39 in [b for b in rboxes if b.comp_id == "g3x-gdl-39-39r"]:
            if not builder.is_pin_free(gdl39.pin("gdl39r-dsub", "2")):
                builder.skipped_existing += 3
                continue
            alloc = _alloc_gdu_rs232(pfd1)
            if alloc:
                pname, mc, d_tx, d_rx, d_gnd = alloc
                _add_serial_bundle(
                    f"{gdl39.label} ↔ {pfd1.label} {pname}",
                    [
                        (gdl39.pin("gdl39r-dsub", "2"), pfd1.pin(mc, d_rx), "GDL39 TX→RX", COLOR_GREEN, "", "22"),
                        (pfd1.pin(mc, d_tx), gdl39.pin("gdl39r-dsub", "3"), "GDL39 RX←TX", COLOR_WHITE, COLOR_GREEN, "22"),
                        (gdl39.pin("gdl39r-dsub", "5"), pfd1.pin(mc, d_gnd), "RS232 GND", COLOR_BLACK, "", "22"),
                    ],
                    notes="GDL 39R RS-232 to GDU",
                )

        # GDL 50R/51R/52R ↔ GDU #1 (and GDU #2 if present)
        for gdl5 in [b for b in rboxes if b.comp_id in ("g3x-gdl-50r-51r-52r", "axis-gdl-52r")]:
            gcid = "gdl5xr-j1" if gdl5.comp_id == "g3x-gdl-50r-51r-52r" else "j521"
            if builder.is_pin_free(gdl5.pin(gcid, "7")):
                alloc1 = _alloc_gdu_rs232(pfd1)
                if alloc1:
                    pname, mc, d_tx, d_rx, d_gnd = alloc1
                    _add_serial_bundle(
                        f"{gdl5.label} ↔ {pfd1.label} {pname}",
                        [
                            (gdl5.pin(gcid, "7"), pfd1.pin(mc, d_rx), "GDL5x TX1→RX", COLOR_WHITE, "", "22"),
                            (pfd1.pin(mc, d_tx), gdl5.pin(gcid, "8"), "GDL5x RX1←TX", COLOR_BLUE, "", "22"),
                            (gdl5.pin(gcid, "11"), pfd1.pin(mc, d_gnd), "RS232 GND", COLOR_BLACK, "", "22"),
                        ],
                        notes="GDL 50R/51R/52R Port 1 RS-232 to Primary GDU",
                    )
            else:
                builder.skipped_existing += 3
            if pfd2 and builder.is_pin_free(gdl5.pin(gcid, "5")):
                alloc2 = _alloc_gdu_rs232(pfd2)
                if alloc2:
                    pname, mc, d_tx, d_rx, d_gnd = alloc2
                    _add_serial_bundle(
                        f"{gdl5.label} ↔ {pfd2.label} {pname}",
                        [
                            (gdl5.pin(gcid, "5"), pfd2.pin(mc, d_rx), "GDL5x TX2→RX", COLOR_WHITE, "", "22"),
                            (pfd2.pin(mc, d_tx), gdl5.pin(gcid, "6"), "GDL5x RX2←TX", COLOR_BLUE, "", "22"),
                            (gdl5.pin(gcid, "12"), pfd2.pin(mc, d_gnd), "RS232 GND", COLOR_BLACK, "", "22"),
                        ],
                        notes="GDL 50R/51R/52R Port 2 redundant RS-232 to 2nd GDU",
                    )

        # GNX 375 & GNC 355/GPS 175 MapMX & Connext RS-232 ↔ PFD1
        for nav in [b for b in rboxes if b.comp_id == "g3x-gnx-375"]:
            for label_tag, txp, rxp, gndp in (("MapMX", "5", "20", "34"), ("Connext", "6", "21", "35")):
                if not builder.is_pin_free(nav.pin("p3752", txp)):
                    builder.skipped_existing += 3
                    continue
                alloc = _alloc_gdu_rs232(pfd1)
                if alloc:
                    pname, mc, d_tx, d_rx, d_gnd = alloc
                    _add_serial_bundle(
                        f"{nav.label} {label_tag} ↔ {pfd1.label} {pname}",
                        [
                            (nav.pin("p3752", txp), pfd1.pin(mc, d_rx), f"{label_tag} TX→RX", COLOR_WHITE, "", "22"),
                            (pfd1.pin(mc, d_tx), nav.pin("p3752", rxp), f"{label_tag} RX←TX", COLOR_BLUE, "", "22"),
                            (nav.pin("p3752", gndp), pfd1.pin(mc, d_gnd), "RS232 GND", COLOR_BLACK, "", "22"),
                        ],
                        notes=f"GNX 375 {label_tag} RS-232 to {pfd1.label}",
                    )

        for nav in [b for b in rboxes if b.comp_id == "g3x-gnc-355-gps-175"]:
            for label_tag, txp, rxp, gndp in (("MapMX", "9", "31", "52"), ("Connext", "8", "30", "51")):
                if not builder.is_pin_free(nav.pin("p3551-p1751", txp)):
                    builder.skipped_existing += 3
                    continue
                alloc = _alloc_gdu_rs232(pfd1)
                if alloc:
                    pname, mc, d_tx, d_rx, d_gnd = alloc
                    _add_serial_bundle(
                        f"{nav.label} {label_tag} ↔ {pfd1.label} {pname}",
                        [
                            (nav.pin("p3551-p1751", txp), pfd1.pin(mc, d_rx), f"{label_tag} TX→RX", COLOR_WHITE, "", "22"),
                            (pfd1.pin(mc, d_tx), nav.pin("p3551-p1751", rxp), f"{label_tag} RX←TX", COLOR_BLUE, "", "22"),
                            (nav.pin("p3551-p1751", gndp), pfd1.pin(mc, d_gnd), "RS232 GND", COLOR_BLACK, "", "22"),
                        ],
                        notes=f"GNC 355 / GPS 175 {label_tag} RS-232 to {pfd1.label}",
                    )

        # AXIS GEA 24 backup RS-232 ↔ AXIS GDU
        if axis_gdus:
            for gea in [b for b in rboxes if b.comp_id in ("axis-gea-24", "g3x-gea-24")]:
                if not builder.is_pin_free(gea.pin("j241", "4")):
                    builder.skipped_existing += 3
                    continue
                alloc = _alloc_gdu_rs232(axis_gdus[0])
                if alloc:
                    pname, mc, d_tx, d_rx, d_gnd = alloc
                    _add_serial_bundle(
                        f"{gea.label} Backup ↔ {axis_gdus[0].label} {pname}",
                        [
                            (axis_gdus[0].pin(mc, d_tx), gea.pin("j241", "4"), "EIS Backup TX→RX", COLOR_WHITE, "", "24"),
                            (gea.pin("j241", "5"), axis_gdus[0].pin(mc, d_rx), "EIS Backup RX←TX", COLOR_BLUE, "", "24"),
                            (axis_gdus[0].pin(mc, d_gnd), gea.pin("j241", "9"), "RS232 GND", COLOR_BLACK, "", "24"),
                        ],
                        notes="AXIS GEA 24 backup RS-232 to GDU (Fig B-1.8)",
                    )

        # Vertical Power VP-X ↔ ONE Garmin G3X / AXIS GDU RS-232 (57600 bps, 24 AWG 3C shielded)
        if vpx_units and not hdx_displays:
            vpx = vpx_units[0]
            if not builder.is_pin_free(vpx.pin("j1", "20")):
                builder.skipped_existing += 3
            else:
                alloc = _alloc_gdu_rs232(pfd1)
                if alloc:
                    pname, mc, d_tx, d_rx, d_gnd = alloc
                    _add_serial_bundle(
                        f"{vpx.label} ↔ {pfd1.label} {pname}",
                        [
                            (vpx.pin("j1", "20"), pfd1.pin(mc, d_rx), "VP-X TX→GDU RX", COLOR_WHITE, COLOR_GREEN, "24"),
                            (pfd1.pin(mc, d_tx), vpx.pin("j1", "22"), "GDU TX→VP-X RX", COLOR_WHITE, COLOR_BLUE, "24"),
                            (vpx.pin("j1", "21"), pfd1.pin(mc, d_gnd), "VP-X Serial GND", COLOR_WHITE, COLOR_ORANGE, "24"),
                        ],
                        shielded=True,
                        notes=f"Vertical Power VP-X RS-232 (57600 bps, 24 AWG 3C shielded) to {pfd1.label} {pname}",
                    )
                else:
                    builder.add_advisory("warning", f"No free GDU RS-232 port available for '{vpx.label}'.")

    # --- 3. Standalone Garmin G5 RS-232 GPS Aiding (when G5 is paired with a navigator and no Portable Interface took J51-4) ---
    if g5_efis and not garmin_gdus:
        g5 = g5_efis[0]
        if builder.is_pin_free(g5.pin("j51", "4")):
            for nav in rboxes:
                if nav.comp_id == "g3x-gnx-375":
                    _add_serial_bundle(
                        f"{nav.label} → {g5.label} GPS RS-232",
                        [
                            (nav.pin("p3752", "5"), g5.pin("j51", "4"), "MapMX TX→G5 RX", COLOR_WHITE, "", "24"),
                            (nav.pin("p3752", "34"), g5.pin("j51", "6"), "Signal GND", COLOR_BLACK, "", "24"),
                        ],
                        notes="Navigator MapMX RS-232 GPS aiding to Garmin G5",
                        allow_shared_src=True,
                    )
                    break
                if nav.comp_id == "g3x-gnc-355-gps-175":
                    _add_serial_bundle(
                        f"{nav.label} → {g5.label} GPS RS-232",
                        [
                            (nav.pin("p3551-p1751", "9"), g5.pin("j51", "4"), "MapMX TX→G5 RX", COLOR_WHITE, "", "24"),
                            (nav.pin("p3551-p1751", "52"), g5.pin("j51", "6"), "Signal GND", COLOR_BLACK, "", "24"),
                        ],
                        notes="Navigator MapMX RS-232 GPS aiding to Garmin G5",
                        allow_shared_src=True,
                    )
                    break

    builder.commit_group(
        group_id="grp-rs232-serial",
        category="serial",
        title=f"RS-232 Serial Data Links ({len(summary_items)} ports)",
        subtitle="Crossed TX↔RX + Signal GND (GPS, Transponder, ADS-B, Navigators & Backup)",
        summary=", ".join(summary_items[:5]) + (f" (+{len(summary_items) - 5} more)" if len(summary_items) > 5 else ""),
        wires=wires,
        wire_groups=wire_groups,
    )


def _plan_arinc_429(builder: _PlanBuilder, rboxes: List[ResolvedBox]) -> None:
    wires: List[Dict[str, Any]] = []
    wire_groups: List[Dict[str, Any]] = []
    summary_items: List[str] = []

    arinc_adapters = [
        b for b in rboxes if b.comp_id in ("g3x-gad-29", "axis-gad-29", "g5-gad29b", "dynon-sv-arinc-429", "afsefis-sv-arinc-429")
    ]
    navigators = [b for b in rboxes if b.comp_id in ("g3x-gnx-375", "g3x-gnc-355-gps-175")]
    if not arinc_adapters or not navigators:
        return

    adapter = arinc_adapters[0]
    a_cid = "d25-arinc" if adapter.comp_id in SV_ARINC_IDS else "j292"
    # TX slots: (tx_a, tx_b), RX slots: (rx_a, rx_b)
    if adapter.comp_id in SV_ARINC_IDS:
        tx_slots = [("24", "12"), ("25", "13")]
        rx_slots = [("23", "11"), ("22", "10")]
    else:
        tx_slots = [("24", "12"), ("18", "6")]
        rx_slots = [("23", "11"), ("22", "10")]

    for nav, (tx_a, tx_b), (rx_a, rx_b) in zip(navigators, tx_slots, rx_slots):
        if nav.comp_id == "g3x-gnx-375":
            in_cid, in_a, in_b = "p3751", "27", "28"
            out_cid, out_a, out_b = "p3752", "1", "2"
        else:
            # g3x-gnc-355-gps-175: verbatim 190-02207-A2 Tables 5-4 & 5-7: IN1 is 27(A)/28(B), OUT1 is 5(A)/6(B)
            in_cid, in_a, in_b = "p3551-p1751", "27", "28"
            out_cid, out_a, out_b = "p3551-p1751", "5", "6"

        tx_indices: List[int] = []
        for pa, pb, lbl, col in (
            (adapter.pin(a_cid, tx_a), nav.pin(in_cid, in_a), "A429 EFIS→Nav A", COLOR_WHITE),
            (adapter.pin(a_cid, tx_b), nav.pin(in_cid, in_b), "A429 EFIS→Nav B", COLOR_BLUE),
        ):
            idx = builder.add_wire(wires, pa, pb, label=lbl, color=col, awg="22", shielded=True, notes="ARINC 429 EFIS/Air Data out to IFR navigator")
            if idx is not None:
                tx_indices.append(idx)
        if len(tx_indices) == 2:
            wire_groups.append(
                {
                    "name": f"ARINC 429 TX: {adapter.label} → {nav.label}",
                    "shielded": True,
                    "twisted": True,
                    "drainMode": "gnd",
                    "wireIndices": tx_indices,
                }
            )

        rx_indices: List[int] = []
        for pa, pb, lbl, col in (
            (nav.pin(out_cid, out_a), adapter.pin(a_cid, rx_a), "A429 Nav→EFIS A", COLOR_WHITE),
            (nav.pin(out_cid, out_b), adapter.pin(a_cid, rx_b), "A429 Nav→EFIS B", COLOR_BLUE),
        ):
            idx = builder.add_wire(wires, pa, pb, label=lbl, color=col, awg="22", shielded=True, notes="ARINC 429 GPS/LPV guidance to EFIS")
            if idx is not None:
                rx_indices.append(idx)
        if len(rx_indices) == 2:
            wire_groups.append(
                {
                    "name": f"ARINC 429 RX: {nav.label} → {adapter.label}",
                    "shielded": True,
                    "twisted": True,
                    "drainMode": "gnd",
                    "wireIndices": rx_indices,
                }
            )

        if tx_indices or rx_indices:
            summary_items.append(f"{adapter.label} ⇄ {nav.label}")

    builder.commit_group(
        group_id="grp-arinc-429",
        category="arinc",
        title=f"ARINC 429 Navigation Links ({len(summary_items)} pairs)",
        subtitle="Shielded twisted pairs (EFIS/Air Data TX ↔ IFR Navigator RX & GPS/LPV RX)",
        summary=", ".join(summary_items),
        wires=wires,
        wire_groups=wire_groups,
    )


def _plan_audio_links(builder: _PlanBuilder, rboxes: List[ResolvedBox], *, has_acm: bool = False) -> None:
    wires: List[Dict[str, Any]] = []
    wire_groups: List[Dict[str, Any]] = []
    summary_items: List[str] = []

    def _add_audio(
        name: str,
        pairs: Sequence[Tuple[Optional[ResolvedPin], Optional[ResolvedPin], str, Optional[str], str]],
        *,
        notes: str = "",
        allow_shared_src: bool = False,
        allow_shared_dst: bool = False,
    ) -> None:
        indices: List[int] = []
        for pa, pb, lbl, col, awg in pairs:
            idx = builder.add_wire(
                wires,
                pa,
                pb,
                label=lbl,
                color=col,
                awg=awg,
                shielded=True,
                notes=notes,
                allow_shared_src=allow_shared_src,
                allow_shared_dst=allow_shared_dst,
            )
            if idx is not None:
                indices.append(idx)
        if len(indices) >= 2:
            wire_groups.append(
                {
                    "name": name,
                    "shielded": True,
                    "twisted": True,
                    "drainMode": "gnd",
                    "wireIndices": indices,
                }
            )
        if indices:
            summary_items.append(name)

    # --- 1. Dynon HDX Audio ---
    hdx_displays = [b for b in rboxes if b.comp_id in HDX_DISPLAY_IDS]
    intercoms = [b for b in rboxes if b.comp_id in SV_INTERCOM_IDS]
    audio6btrs = [b for b in rboxes if b.comp_id == "dynon-sv-audio-6btr"]
    dynon_coms = [b for b in rboxes if b.comp_id in ("dynon-sv-com-t25-t8", "dynon-sv-com-760", "dynon-sv-com-425")]

    if intercoms and not has_acm:
        ic = intercoms[0]
        for idx, disp in enumerate(hdx_displays):
            pairs = [
                (disp.pin("d37-main", "13"), ic.pin("d25-intercom", "19"), "EFIS Audio L", COLOR_BROWN, "22"),
                (disp.pin("d37-main", "31"), ic.pin("d25-intercom", "6"), "EFIS Audio R", COLOR_GRAY, "22"),
                (disp.pin("d37-main", "30"), ic.pin("d25-intercom", "20"), "EFIS Audio GND", COLOR_BLACK, "22"),
            ]
            if idx == 0:
                pairs.append((disp.pin("d37-main", "26"), ic.pin("d25-intercom", "5"), "Dim PWM", COLOR_WHITE, "22"))
            _add_audio(
                f"{disp.label} Audio → {ic.label}",
                pairs,
                notes="HDX alert audio to SV-INTERCOM-2S (Dim connected from Display #1 only)",
                allow_shared_src=True,
                allow_shared_dst=True,
            )
        for c_idx, radio in enumerate(dynon_coms[:2]):
            if radio.comp_id == "dynon-sv-com-425":
                rcid, p_ph, p_phg, p_mic, p_micg, p_ptt = "d15-com425", "10", "9", "1", "2", "5"
            else:
                rcid = "d25-com760" if radio.comp_id == "dynon-sv-com-760" else "d25-comt"
                p_ph, p_phg, p_mic, p_micg, p_ptt = "2", "1", "23", "9", "15"
            ic_ph = "14" if c_idx == 0 else "7"
            ic_mic = "25" if c_idx == 0 else "15"
            pairs = [
                (radio.pin(rcid, p_ph), ic.pin("d25-intercom", ic_ph), f"COM{c_idx + 1} Audio", COLOR_WHITE, "22"),
                (radio.pin(rcid, p_phg), ic.pin("d25-intercom", "1"), f"COM{c_idx + 1} Audio GND", COLOR_BLACK, "22"),
                (ic.pin("d25-intercom", ic_mic), radio.pin(rcid, p_mic), f"COM{c_idx + 1} Mic", COLOR_BLUE, "22"),
                (radio.pin(rcid, p_micg), ic.pin("d25-intercom", "1"), f"COM{c_idx + 1} Mic GND", COLOR_BLACK, "22"),
            ]
            if c_idx == 0:
                pairs.append((ic.pin("d25-intercom", "12"), radio.pin(rcid, p_ptt), "COM1 PTT", COLOR_ORANGE, "22"))
            else:
                builder.add_advisory(
                    "info",
                    "Dual COM with SV-INTERCOM-2S detected: route Intercom Pin 12 (PTT) through an external SPDT COM1/COM2 selector switch.",
                )
            _add_audio(
                f"{radio.label} ↔ {ic.label} COM {c_idx + 1}",
                pairs,
                notes=f"Dynon COM {c_idx + 1} shielded audio/mic to SV-INTERCOM-2S",
                allow_shared_dst=True,
            )

    elif audio6btrs:
        ap = audio6btrs[0]
        for disp in hdx_displays:
            _add_audio(
                f"{disp.label} Alert Audio → {ap.label}",
                [
                    (disp.pin("d37-main", "13"), ap.pin("j1-hd44", "44"), "EFIS Audio L", COLOR_BROWN, "24"),
                    (disp.pin("d37-main", "31"), ap.pin("j1-hd44", "44"), "EFIS Audio R", COLOR_GRAY, "24"),
                    (disp.pin("d37-main", "30"), ap.pin("j1-hd44", "43"), "EFIS Audio Lo", COLOR_BLACK, "24"),
                ],
                notes="HDX alert audio to SV-AUDIO-6BTR Unswitched Input 2",
                allow_shared_dst=True,
            )
        for c_idx, radio in enumerate(dynon_coms[:2]):
            if radio.comp_id == "dynon-sv-com-425":
                rcid, p_ph, p_phg, p_mic, p_ptt = "d15-com425", "10", "9", "1", "5"
            else:
                rcid = "d25-com760" if radio.comp_id == "dynon-sv-com-760" else "d25-comt"
                p_ph, p_phg, p_mic, p_ptt = "2", "1", "23", "15"
            a_ph, a_lo, a_mic, a_ptt = ("9", "10", "11", "12") if c_idx == 0 else ("13", "14", "15", "30")
            _add_audio(
                f"{radio.label} ↔ {ap.label} COM {c_idx + 1}",
                [
                    (radio.pin(rcid, p_ph), ap.pin("j1-hd44", a_ph), f"COM{c_idx + 1} Audio", COLOR_WHITE, "24"),
                    (radio.pin(rcid, p_phg), ap.pin("j1-hd44", a_lo), f"COM{c_idx + 1} Audio Lo", COLOR_BLACK, "24"),
                    (ap.pin("j1-hd44", a_mic), radio.pin(rcid, p_mic), f"COM{c_idx + 1} Mic", COLOR_BLUE, "24"),
                    (ap.pin("j1-hd44", a_ptt), radio.pin(rcid, p_ptt), f"COM{c_idx + 1} PTT", COLOR_ORANGE, "24"),
                ],
                notes=f"Dynon COM {c_idx + 1} shielded audio/mic/PTT to SV-AUDIO-6BTR",
            )

    # --- 2. Garmin G3X & AXIS Audio ---
    gmas = [b for b in rboxes if b.comp_id in ("g3x-gma-240-245", "g3x-gma-240")]
    g3x_gdus = [b for b in rboxes if b.comp_id in G3X_GDU_ALL_MAIN_CONNS]
    axis_116_cn = [b for b in rboxes if b.comp_id in ("axis-gdu-116c", "axis-gdu-116nc")]
    axis_no_audio = [b for b in rboxes if b.comp_id in ("axis-gdu-116bx", "axis-gdu-80")]
    gtr20s = [b for b in rboxes if b.comp_id in ("g3x-gtr-20", "g3x-gtr-200", "axis-gtr-20")]
    gtr205s = [b for b in rboxes if b.comp_id in ("g3x-gtr-205x-205xr", "axis-gtr-205r")]

    if gmas:
        gma = gmas[0]
        if g3x_gdus:
            pfd1 = g3x_gdus[0]
            mc = G3X_GDU_ALL_MAIN_CONNS[pfd1.comp_id]
            _add_audio(
                f"{pfd1.label} Alert Audio → {gma.label}",
                [
                    (pfd1.pin(mc, "1"), gma.pin("p2401", "31"), "Alert Audio +", COLOR_WHITE, "22"),
                    (pfd1.pin(mc, "18"), gma.pin("p2401", "32"), "Alert Audio -", COLOR_BLACK, "22"),
                ],
                notes="G3X PFD1 mono alert audio to GMA 240/245 Alert 1",
            )
        for c_idx, gtr in enumerate(gtr20s[:2]):
            a_hi, a_lo, a_mic, a_ptt = ("9", "10", "11", "12") if c_idx == 0 else ("13", "14", "15", "30")
            _add_audio(
                f"{gtr.label} ↔ {gma.label} COM {c_idx + 1}",
                [
                    (gtr.pin("j2001", "10"), gma.pin("p2401", a_hi), f"COM{c_idx + 1} RX+", COLOR_WHITE, "22"),
                    (gtr.pin("j2001", "29"), gma.pin("p2401", a_lo), f"COM{c_idx + 1} RX-", COLOR_BLACK, "22"),
                    (gma.pin("p2401", a_mic), gtr.pin("j2001", "17"), f"COM{c_idx + 1} Mic", COLOR_BLUE, "22"),
                    (gma.pin("p2401", a_ptt), gtr.pin("j2001", "35"), f"COM{c_idx + 1} PTT*", COLOR_ORANGE, "22"),
                ],
                notes=f"GTR 20 COM {c_idx + 1} audio/mic/PTT to GMA 240/245",
            )
        for gdl5 in [b for b in rboxes if b.comp_id in ("g3x-gdl-50r-51r-52r", "axis-gdl-52r")]:
            gcid = "gdl5xr-j1" if gdl5.comp_id == "g3x-gdl-50r-51r-52r" else "j521"
            _add_audio(
                f"{gdl5.label} Stereo → {gma.label}",
                [
                    (gdl5.pin(gcid, "13"), gma.pin("p2402", "23"), "Music L", COLOR_WHITE, "22"),
                    (gdl5.pin(gcid, "15"), gma.pin("p2402", "24"), "Music R", COLOR_BLUE, "22"),
                    (gdl5.pin(gcid, "14"), gma.pin("p2402", "25"), "Music Com", COLOR_BLACK, "22"),
                ],
                notes="GDL 5xR SiriusXM stereo audio to GMA 240/245 Music 1",
            )
        for gtx in [b for b in rboxes if b.comp_id == "g3x-gtx-345-45r"]:
            _add_audio(
                f"{gtx.label} Alert Audio → {gma.label}",
                [
                    (gtx.pin("p3251", "47"), gma.pin("p2401", "44"), "XPDR Audio +", COLOR_WHITE, "22"),
                    (gtx.pin("p3251", "46"), gma.pin("p2401", "43"), "XPDR Audio -", COLOR_BLACK, "22"),
                ],
                notes="GTX 345/45R traffic alert audio to GMA 240/245",
            )

    elif axis_116_cn:
        # AXIS GDU 116C/NC integrated audio panel (j1015)
        ap = axis_116_cn[0]
        if gtr20s:
            gtr = gtr20s[0]
            _add_audio(
                f"{gtr.label} ↔ {ap.label} Audio Panel",
                [
                    (gtr.pin("j2001", "10"), ap.pin("j1015", "12"), "COM RX+", COLOR_WHITE, "22"),
                    (gtr.pin("j2001", "29"), ap.pin("j1015", "29"), "COM RX-", COLOR_BLACK, "22"),
                    (ap.pin("j1015", "13"), gtr.pin("j2001", "17"), "COM Mic+", COLOR_BLUE, "22"),
                    (ap.pin("j1015", "30"), gtr.pin("j2001", "36"), "COM Mic-", COLOR_GRAY, "22"),
                    (ap.pin("j1015", "45"), gtr.pin("j2001", "35"), "COM PTT*", COLOR_ORANGE, "22"),
                    (ap.pin("j1015", "46"), gtr.pin("j2001", "5"), "COM Intlk*", COLOR_PURPLE, "22"),
                ],
                notes="External GTR 20 to AXIS GDU 116C/NC integrated audio panel J1015",
            )
        elif gtr205s:
            gtr = gtr205s[0]
            gcid = "p1" if gtr.comp_id == "axis-gtr-205r" else "j1"
            _add_audio(
                f"{gtr.label} ↔ {ap.label} Audio Panel",
                [
                    (gtr.pin(gcid, "16"), ap.pin("j1015", "12"), "COM RX+", COLOR_WHITE, "22"),
                    (gtr.pin(gcid, "37"), ap.pin("j1015", "29"), "COM RX-", COLOR_BLACK, "22"),
                    (ap.pin("j1015", "13"), gtr.pin(gcid, "19"), "COM Mic+", COLOR_BLUE, "22"),
                    (ap.pin("j1015", "30"), gtr.pin(gcid, "40"), "COM Mic-", COLOR_GRAY, "22"),
                    (ap.pin("j1015", "45"), gtr.pin(gcid, "60"), "COM PTT*", COLOR_ORANGE, "22"),
                ],
                notes="External GTR 205R to AXIS GDU 116C/NC integrated audio panel J1015",
            )
        for gdl5 in [b for b in rboxes if b.comp_id in ("axis-gdl-52r", "g3x-gdl-50r-51r-52r")]:
            gcid = "j521" if gdl5.comp_id == "axis-gdl-52r" else "gdl5xr-j1"
            _add_audio(
                f"{gdl5.label} Stereo → {ap.label}",
                [
                    (gdl5.pin(gcid, "13"), ap.pin("j1015", "42"), "Music L", COLOR_WHITE, "22"),
                    (gdl5.pin(gcid, "15"), ap.pin("j1015", "43"), "Music R", COLOR_BLUE, "22"),
                    (gdl5.pin(gcid, "14"), ap.pin("j1015", "44"), "Music Com", COLOR_BLACK, "22"),
                ],
                notes="GDL 52R SiriusXM stereo audio to AXIS GDU 116C/NC J1015",
            )

    else:
        # No dedicated audio panel: route GDU alert audio directly to GTR 20 / GTR 205(X/R) if present
        alert_src = g3x_gdus[0] if g3x_gdus else (axis_no_audio[0] if axis_no_audio else None)
        if alert_src:
            mc = (
                G3X_GDU_ALL_MAIN_CONNS[alert_src.comp_id]
                if alert_src.comp_id in G3X_GDU_ALL_MAIN_CONNS
                else AXIS_GDU_MAIN_CONNS[alert_src.comp_id][0]
            )
            if gtr20s:
                gtr = gtr20s[0]
                _add_audio(
                    f"{alert_src.label} Alert Audio → {gtr.label}",
                    [
                        (alert_src.pin(mc, "1"), gtr.pin("j2001", "32"), "Alert Audio +", COLOR_WHITE, "22"),
                        (alert_src.pin(mc, "18"), gtr.pin("j2001", "31"), "Alert Audio -", COLOR_BLACK, "22"),
                    ],
                    notes="GDU mono alert audio to GTR 20 Aux Audio In",
                )
            elif gtr205s:
                gtr = gtr205s[0]
                gcid = "p1" if gtr.comp_id == "axis-gtr-205r" else "j1"
                _add_audio(
                    f"{alert_src.label} Alert Audio → {gtr.label}",
                    [
                        (alert_src.pin(mc, "1"), gtr.pin(gcid, "13"), "Alert Audio +", COLOR_WHITE, "22"),
                        (alert_src.pin(mc, "18"), gtr.pin(gcid, "34"), "Alert Audio -", COLOR_BLACK, "22"),
                    ],
                    notes="GDU mono alert audio to GTR 205 Aux Audio In",
                )

    builder.commit_group(
        group_id="grp-audio-radio",
        category="audio",
        title=f"Audio & Radio Interconnects ({len(summary_items)} links)",
        subtitle="Shielded EFIS alert audio, COM audio/mic/PTT & stereo music feeds",
        summary=", ".join(summary_items[:5]) + (f" (+{len(summary_items) - 5} more)" if len(summary_items) > 5 else ""),
        wires=wires,
        wire_groups=wire_groups,
    )


def _plan_ethernet_hsdb(builder: _PlanBuilder, rboxes: List[ResolvedBox]) -> None:
    wires: List[Dict[str, Any]] = []
    wire_groups: List[Dict[str, Any]] = []
    summary_items: List[str] = []

    # --- 1. Dynon HDX Dual-Display Ethernet ---
    hdx_displays = [b for b in rboxes if b.comp_id in HDX_DISPLAY_IDS]
    if len(hdx_displays) == 2:
        d1, d2 = hdx_displays[0], hdx_displays[1]
        idx = builder.add_wire(
            wires,
            d1.pin("ethernet", "1"),
            d2.pin("ethernet", "1"),
            label="Ethernet Sync",
            color=COLOR_BLUE,
            awg="24",
            shielded=True,
            notes="Dual HDX display Ethernet cross-link (SV-ETHERNET-3CC)",
        )
        if idx is not None:
            summary_items.append(f"{d1.label} ↔ {d2.label} Ethernet")
    elif len(hdx_displays) >= 3:
        builder.add_advisory(
            "info",
            f"{len(hdx_displays)} Dynon HDX displays detected: connect each display's RJ45 Ethernet port to an external Ethernet switch (direct point-to-point cable supports 2 displays only).",
        )

    # --- 2. Garmin AXIS HSDB (4-wire Ethernet cross-link TX↔RX) ---
    axis_gdus = [b for b in rboxes if b.comp_id in AXIS_GDU_MAIN_CONNS]
    if axis_gdus:
        def _hsdb_slots(gdu: ResolvedBox) -> List[Tuple[str, str, str, str, str, str]]:
            mc, _, auxc = AXIS_GDU_MAIN_CONNS[gdu.comp_id]
            slots = [(name, mc, txa, txb, rxa, rxb) for name, txa, txb, rxa, rxb in AXIS_HSDB_MAIN_PORTS]
            if auxc:
                slots.append(("HSDB 4", auxc, "21", "42", "20", "41"))
            return slots

        def _alloc_hsdb(gdu: ResolvedBox) -> Optional[Tuple[str, str, str, str, str, str]]:
            for slot in _hsdb_slots(gdu):
                _, cid, txa, txb, rxa, rxb = slot
                if all(builder.is_pin_free(gdu.pin(cid, p)) for p in (txa, txb, rxa, rxb)):
                    return slot
            return None

        def _wire_hsdb_pair(
            a_box: ResolvedBox,
            a_cid: str,
            a_txa: str,
            a_txb: str,
            a_rxa: str,
            a_rxb: str,
            b_box: ResolvedBox,
            b_cid: str,
            b_txa: str,
            b_txb: str,
            b_rxa: str,
            b_rxb: str,
            name: str,
        ) -> None:
            indices: List[int] = []
            for pa, pb, lbl, col, stripe in (
                (a_box.pin(a_cid, a_txa), b_box.pin(b_cid, b_rxa), "HSDB TX A→RX A", COLOR_WHITE, COLOR_ORANGE),
                (a_box.pin(a_cid, a_txb), b_box.pin(b_cid, b_rxb), "HSDB TX B→RX B", COLOR_ORANGE, ""),
                (b_box.pin(b_cid, b_txa), a_box.pin(a_cid, a_rxa), "HSDB RX A←TX A", COLOR_WHITE, COLOR_GREEN),
                (b_box.pin(b_cid, b_txb), a_box.pin(a_cid, a_rxb), "HSDB RX B←TX B", COLOR_GREEN, ""),
            ):
                idx = builder.add_wire(
                    wires,
                    pa,
                    pb,
                    label=lbl,
                    color=col,
                    stripe_color=stripe,
                    awg="24",
                    shielded=True,
                    notes="Garmin AXIS HSDB (High-Speed Data Bus Ethernet, 24 AWG Cat5 shielded)",
                )
                if idx is not None:
                    indices.append(idx)
            if len(indices) >= 2:
                wire_groups.append(
                    {
                        "name": name,
                        "shielded": True,
                        "twisted": True,
                        "drainMode": "gnd",
                        "wireIndices": indices,
                    }
                )
            if indices:
                summary_items.append(name)

        pfd1 = axis_gdus[0]

        def _boxes_already_hsdb_linked(a_box: ResolvedBox, b_box: ResolvedBox) -> bool:
            if not builder.skip_wired_pins:
                return False
            a_keys = {
                p.key
                for _, cid, txa, txb, rxa, rxb in _hsdb_slots(a_box)
                for pnum in (txa, txb, rxa, rxb)
                if (p := a_box.pin(cid, pnum)) is not None
            }
            b_keys = {
                p.key
                for _, cid, txa, txb, rxa, rxb in _hsdb_slots(b_box)
                for pnum in (txa, txb, rxa, rxb)
                if (p := b_box.pin(cid, pnum)) is not None
            }
            return any(
                any(k in edge for k in a_keys) and any(k in edge for k in b_keys)
                for edge in builder.existing_edges
            )

        for other in axis_gdus[1:]:
            if _boxes_already_hsdb_linked(pfd1, other):
                builder.skipped_existing += 4
                continue
            s1 = _alloc_hsdb(pfd1)
            s2 = _alloc_hsdb(other)
            if s1 and s2:
                _wire_hsdb_pair(
                    pfd1, s1[1], s1[2], s1[3], s1[4], s1[5],
                    other, s2[1], s2[2], s2[3], s2[4], s2[5],
                    f"HSDB: {pfd1.label} ↔ {other.label}",
                )

        # AXIS GTR 205R(x) preferred HSDB link to AXIS GDU
        for gtr in [b for b in rboxes if b.comp_id == "axis-gtr-205r"]:
            if not builder.is_pin_free(gtr.pin("p1", "4")):
                builder.skipped_existing += 4
                continue
            s1 = _alloc_hsdb(pfd1)
            if s1:
                _wire_hsdb_pair(
                    pfd1, s1[1], s1[2], s1[3], s1[4], s1[5],
                    gtr, "p1", "4", "3", "25", "24",
                    f"HSDB: {pfd1.label} ↔ {gtr.label}",
                )

    builder.commit_group(
        group_id="grp-ethernet-hsdb",
        category="ethernet",
        title=f"Display Ethernet / HSDB Links ({len(summary_items)} links)",
        subtitle="High-speed inter-display sync & HSDB Ethernet cross-links",
        summary=", ".join(summary_items),
        wires=wires,
        wire_groups=wire_groups,
    )


# ---------------------------------------------------------------------------
# Engine Sensor Pack & Individual Sensor Auto-Wire Planner
# ---------------------------------------------------------------------------
_DYNON_EMS_SHARED_DST = frozenset({"3", "5", "13", "15", "16", "17", "18", "30"})
_GSU73_SHARED_DST = frozenset({"55", "56", "75"})
_GEA110_SHARED_DST = frozenset({"14", "17", "29", "34", "49", "54", "69", "74", "76"})

_DYNON_CHT_SLOTS = [("24", "12"), ("22", "10"), ("20", "8"), ("18", "6"), ("16", "4"), ("14", "2")]
_DYNON_EGT_SLOTS = [("25", "13"), ("23", "11"), ("21", "9"), ("19", "7"), ("17", "5"), ("15", "3")]

_GEA24_CHT_SLOTS = [("24", "12"), ("22", "10"), ("20", "8"), ("18", "6"), ("16", "4"), ("14", "2")]
_GEA24_EGT_SLOTS = [("25", "13"), ("23", "11"), ("21", "9"), ("19", "7"), ("17", "5"), ("15", "3")]
_GSU73_CHT_SLOTS = [("61", "41"), ("21", "1"), ("2", "22"), ("60", "40"), ("73", "53"), ("33", "13")]
_GSU73_EGT_SLOTS = [("63", "43"), ("23", "3"), ("24", "4"), ("62", "42"), ("30", "29"), ("31", "11")]
_GEA110_CHT_SLOTS = [("1", "21"), ("2", "22"), ("3", "23"), ("4", "24"), ("5", "25"), ("6", "26")]
_GEA110_EGT_SLOTS = [("40", "60"), ("41", "61"), ("42", "62"), ("43", "63"), ("44", "64"), ("45", "65")]


def _plan_engine_sensors(builder: _PlanBuilder, rboxes: List[ResolvedBox]) -> None:
    wires: List[Dict[str, Any]] = []
    wire_groups: List[Dict[str, Any]] = []
    summary_items: List[str] = []

    def _add_sensor_bundle(
        name: str,
        pairs: Sequence[Tuple[Optional[ResolvedPin], Optional[ResolvedPin], str, bool]],
        *,
        shielded: bool = False,
        twisted: bool = True,
        notes: str = "",
    ) -> int:
        indices: List[int] = []
        for pa, pb, lbl, shared_dst in pairs:
            idx = builder.add_wire(
                wires,
                pa,
                pb,
                label=lbl,
                shielded=shielded,
                notes=notes,
                allow_shared_dst=shared_dst,
            )
            if idx is not None:
                indices.append(idx)
        if len(indices) >= 2:
            wire_groups.append(
                {
                    "name": name,
                    "shielded": shielded,
                    "twisted": twisted,
                    "drainMode": "gnd" if shielded else "none",
                    "wireIndices": indices,
                }
            )
        if indices:
            summary_items.append(name)
        return len(indices)

    # =========================================================================
    # 1. Dynon / AFS SkyView Engine Sensor Packs & Individual Sensors
    # =========================================================================
    ems220 = next((b for b in rboxes if b.comp_id in SV_EMS_220_IDS), None)
    ems221 = next((b for b in rboxes if b.comp_id in SV_EMS_221_IDS), None)
    dynon_ems = ems220 or ems221

    def _wire_dynon_tc_bank(
        sensor_box: ResolvedBox,
        s_cid: str,
        ems: ResolvedBox,
        slots: Sequence[Tuple[str, str]],
        prefix: str,
        count: int,
    ) -> None:
        for cyl in range(count):
            p_plus = str(cyl * 2 + 1)
            p_minus = str(cyl * 2 + 2)
            d_plus, d_minus = slots[cyl]
            _add_sensor_bundle(
                f"{prefix} {cyl + 1} → {ems.label}",
                [
                    (sensor_box.pin(s_cid, p_plus), ems.pin("d25-tc", d_plus), f"{prefix} {cyl + 1}+", False),
                    (sensor_box.pin(s_cid, p_minus), ems.pin("d25-tc", d_minus), f"{prefix} {cyl + 1}-", False),
                ],
                twisted=True,
                notes=f"Dynon {prefix} {cyl + 1} thermocouple to SV-EMS D25",
            )

    def _wire_dynon_pairs(
        name: str,
        sensor_box: ResolvedBox,
        s_cid: str,
        ems: ResolvedBox,
        e_cid: str,
        pin_map: Sequence[Tuple[str, str, str]],
        *,
        notes: str = "",
        twisted: bool = True,
    ) -> None:
        pairs = [
            (
                sensor_box.pin(s_cid, sp),
                ems.pin(e_cid, dp),
                lbl,
                e_cid == "d37-ems" and dp in _DYNON_EMS_SHARED_DST,
            )
            for sp, dp, lbl in pin_map
        ]
        _add_sensor_bundle(name, pairs, twisted=twisted, notes=notes)

    # 1a. Dynon Sensor Packs
    for box in rboxes:
        cid = box.comp_id
        if cid in ("dynon-pack-emskit-l4c", "dynon-pack-emskit-l4f", "dynon-pack-emskit-l6c", "dynon-pack-emskit-l6f"):
            if not dynon_ems:
                continue
            cyls = 6 if cid.endswith(("l6c", "l6f")) else 4
            is_carb = cid.endswith(("l4c", "l6c"))
            _wire_dynon_pairs(
                f"{box.label} Pressures → {dynon_ems.label}",
                box, "pressures", dynon_ems, "d37-ems",
                [
                    ("1", "18", "Oil P +5V"), ("2", "13", "Oil P GND"), ("3", "6", "Oil Press"),
                    ("4", "18", "Fuel P +5V"), ("5", "16", "Fuel P GND"), ("6", "8", "Fuel Press"),
                    ("7", "18", "MAP +5V"), ("8", "17", "MAP GND"), ("9", "26", "MAP Sig"),
                ],
                notes="Dynon EMSKIT Oil/Fuel/MAP pressure sensors to SV-EMS D37",
            )
            if is_carb:
                t_map = [
                    ("1", "7", "Oil Temp"), ("2", "23", "Carb Temp"), ("3", "5", "Carb GND"),
                    ("4", "24", "Amps +"), ("5", "25", "Amps -"),
                    ("6", "32", "Mag RPM L"), ("7", "33", "Mag RPM R"),
                ]
            else:
                t_map = [
                    ("1", "7", "Oil Temp"),
                    ("2", "24", "Amps +"), ("3", "25", "Amps -"),
                    ("4", "32", "Mag RPM L"), ("5", "33", "Mag RPM R"),
                ]
            _wire_dynon_pairs(
                f"{box.label} Temps/Amps/RPM → {dynon_ems.label}",
                box, "temps-shunt-rpm", dynon_ems, "d37-ems", t_map,
                notes="Dynon EMSKIT temps, shunt & RPM to SV-EMS D37 (use 1A inline fuses at shunt)",
            )
            _wire_dynon_tc_bank(box, "cht-probes", dynon_ems, _DYNON_CHT_SLOTS, "CHT", cyls)
            _wire_dynon_tc_bank(box, "egt-probes", dynon_ems, _DYNON_EGT_SLOTS, "EGT", cyls)

        elif cid == "dynon-pack-emskit-rtx":
            if not dynon_ems:
                continue
            _wire_dynon_pairs(
                f"{box.label} Pressures → {dynon_ems.label}",
                box, "pressures", dynon_ems, "d37-ems",
                [
                    ("1", "18", "Fuel P +5V"), ("2", "16", "Fuel P GND"), ("3", "8", "Fuel Press"),
                    ("4", "18", "MAP +5V"), ("5", "17", "MAP GND"), ("6", "26", "MAP Sig"),
                    ("7", "15", "Rotax OP +12V"), ("8", "6", "Rotax Oil P"),
                ],
                notes="Dynon EMSKIT-RTX pressures (Rotax 4-20mA Oil Press on Pin 6 Type B)",
            )
            _wire_dynon_pairs(
                f"{box.label} Temps/Shunt/RPM → {dynon_ems.label}",
                box, "temps-shunt-rpm", dynon_ems, "d37-ems",
                [
                    ("1", "4", "Rotax CHT 1"), ("2", "22", "Rotax CHT 2"), ("3", "7", "Oil Temp"),
                    ("4", "24", "Amps +"), ("5", "25", "Amps -"),
                    ("6", "32", "RPM Trigger+"), ("7", "13", "RPM GND"),
                ],
                notes="Dynon EMSKIT-RTX Rotax 912 ULS sensors to SV-EMS D37",
            )
            _wire_dynon_tc_bank(box, "egt-probes", dynon_ems, _DYNON_EGT_SLOTS, "EGT", 2)

        elif cid == "dynon-pack-emskit-rtxis":
            if ems221:
                _wire_dynon_pairs(
                    f"{box.label} ECU CAN → {ems221.label}",
                    box, "ecu-can", ems221, "d37-ems",
                    [
                        ("1", "36", "ECU CAN Hi"), ("2", "37", "ECU CAN Lo"),
                        ("3", "27", "Prop RPM"), ("4", "28", "Prop GND"),
                    ],
                    notes="Rotax 912 iS / 915 iS FADEC CAN bus to SV-EMS-221 D37",
                )
                _wire_dynon_pairs(
                    f"{box.label} Fuel/Shunt → {ems221.label}",
                    box, "fuel-shunt", ems221, "d37-ems",
                    [
                        ("1", "18", "Fuel P +5V"), ("2", "16", "Fuel P GND"), ("3", "8", "Fuel Press"),
                        ("4", "24", "Amps +"), ("5", "25", "Amps -"),
                    ],
                    notes="Rotax iS Fuel Press & Shunt to SV-EMS-221 D37",
                )
            elif ems220:
                builder.add_advisory(
                    "warning",
                    f"'{box.label}' requires Dynon SV-EMS-221 (CAN bus ECU interface) — SV-EMS-220 does not support Rotax 912 iS / 915 iS CAN.",
                )

        elif cid in ("dynon-pack-emskit-j22", "dynon-pack-emskit-j33"):
            if not dynon_ems:
                continue
            cyls = 6 if cid == "dynon-pack-emskit-j33" else 4
            _wire_dynon_pairs(
                f"{box.label} Sensors → {dynon_ems.label}",
                box, "press-temps-rpm", dynon_ems, "d37-ems",
                [
                    ("1", "18", "Fuel P +5V"), ("2", "16", "Fuel P GND"), ("3", "8", "Fuel Press"),
                    ("4", "6", "Oil Press"), ("5", "7", "Oil Temp"),
                    ("6", "24", "Amps +"), ("7", "25", "Amps -"), ("8", "32", "Alt RPM"),
                ],
                notes="Dynon Jabiru EMSKIT sensors to SV-EMS D37",
            )
            _wire_dynon_tc_bank(box, "cht-probes", dynon_ems, _DYNON_CHT_SLOTS, "CHT", cyls)
            _wire_dynon_tc_bank(box, "egt-probes", dynon_ems, _DYNON_EGT_SLOTS, "EGT", cyls)

    # 1b. Dynon Individual Engine Sensors
    if dynon_ems:
        ff_count = 0
        for box in rboxes:
            cid = box.comp_id
            if cid == "dynon-sensor-oil-press":
                _wire_dynon_pairs(
                    f"{box.label} → {dynon_ems.label}",
                    box, "sensor-3w", dynon_ems, "d37-ems",
                    [("1", "18", "Oil P +5V"), ("2", "13", "Oil P GND"), ("3", "6", "Oil Press")],
                    notes="Dynon Kavlico Oil Pressure sensor to SV-EMS D37",
                )
            elif cid in ("dynon-sensor-fuel-press-carb", "dynon-sensor-fuel-press-fi"):
                _wire_dynon_pairs(
                    f"{box.label} → {dynon_ems.label}",
                    box, "sensor-3w", dynon_ems, "d37-ems",
                    [("1", "18", "Fuel P +5V"), ("2", "16", "Fuel P GND"), ("3", "8", "Fuel Press")],
                    notes="Dynon Fuel Pressure sensor to SV-EMS D37",
                )
            elif cid == "dynon-sensor-map":
                _wire_dynon_pairs(
                    f"{box.label} → {dynon_ems.label}",
                    box, "sensor-3w", dynon_ems, "d37-ems",
                    [("1", "18", "MAP +5V"), ("2", "17", "MAP GND"), ("3", "26", "MAP Sig")],
                    notes="Dynon MAP sensor to SV-EMS D37",
                )
            elif cid == "dynon-sensor-oil-temp":
                _wire_dynon_pairs(
                    f"{box.label} → {dynon_ems.label}",
                    box, "temp-term", dynon_ems, "d37-ems",
                    [("1", "7", "Oil Temp"), ("2", "5", "Oil Temp GND")],
                    notes="Dynon Oil Temperature sensor to SV-EMS D37 Pin 7",
                )
            elif cid == "dynon-sensor-fuel-flow":
                ff_pin = "14" if ff_count == 0 else "19"
                ff_count += 1
                _wire_dynon_pairs(
                    f"{box.label} → {dynon_ems.label}",
                    box, "ft60-3w", dynon_ems, "d37-ems",
                    [("1", "15", "FF +12V"), ("2", "13", "FF GND"), ("3", ff_pin, "Fuel Flow")],
                    notes="FT-60 Red Cube Fuel Flow to SV-EMS D37 (+12V Pin 15, Signal Pin 14/19)",
                )
            elif cid == "dynon-sensor-ammeter-shunt":
                _wire_dynon_pairs(
                    f"{box.label} → {dynon_ems.label}",
                    box, "shunt-sense", dynon_ems, "d37-ems",
                    [("1", "24", "Amps +"), ("2", "25", "Amps -")],
                    notes="Ammeter Shunt sense leads to SV-EMS D37 Pins 24/25 (install 1A inline fuses at shunt)",
                )
                builder.add_advisory(
                    "info",
                    "Ammeter Shunt: install 1A inline fuses (or 26 AWG fusible links) directly at the shunt sense terminals.",
                )
            elif cid == "dynon-sensor-cht-probe":
                if builder.is_pin_free(box.pin("tc-j", "1")):
                    for idx, (dp, dm) in enumerate(_DYNON_CHT_SLOTS, start=1):
                        if builder.is_pin_free(dynon_ems.pin("d25-tc", dp)):
                            _wire_dynon_pairs(
                                f"{box.label} (CHT {idx}) → {dynon_ems.label}",
                                box, "tc-j", dynon_ems, "d25-tc",
                                [("1", dp, f"CHT {idx}+"), ("2", dm, f"CHT {idx}-")],
                                notes=f"Type J CHT thermocouple to SV-EMS D25 CHT {idx}",
                            )
                            break
            elif cid == "dynon-sensor-egt-probe":
                if builder.is_pin_free(box.pin("tc-k", "1")):
                    for idx, (dp, dm) in enumerate(_DYNON_EGT_SLOTS, start=1):
                        if builder.is_pin_free(dynon_ems.pin("d25-tc", dp)):
                            _wire_dynon_pairs(
                                f"{box.label} (EGT {idx}) → {dynon_ems.label}",
                                box, "tc-k", dynon_ems, "d25-tc",
                                [("1", dp, f"EGT {idx}+"), ("2", dm, f"EGT {idx}-")],
                                notes=f"Type K EGT thermocouple to SV-EMS D25 EGT {idx}",
                            )
                            break
            elif cid == "dynon-sensor-carb-temp":
                _wire_dynon_pairs(
                    f"{box.label} → {dynon_ems.label}",
                    box, "carb-2w", dynon_ems, "d37-ems",
                    [("1", "23", "Carb Temp"), ("2", "5", "Carb GND")],
                    notes="Carburetor Air Temp probe to SV-EMS D37 Pin 23",
                )
            elif cid == "dynon-sensor-fuel-level":
                _wire_dynon_pairs(
                    f"{box.label} → {dynon_ems.label}",
                    box, "fuel-qty", dynon_ems, "d37-ems",
                    [("1", "20", "Fuel L"), ("2", "3", "Fuel L GND"), ("3", "21", "Fuel R"), ("4", "5", "Fuel R GND")],
                    notes="Resistive L/R Fuel Level senders to SV-EMS D37 Pins 20/21",
                )
            elif cid == "dynon-sensor-pos-pot":
                if builder.is_pin_free(box.pin("pot-3w", "2")):
                    free_gp = next(
                        (p for p in ("4", "22", "12", "23", "11", "10", "9", "31") if builder.is_pin_free(dynon_ems.pin("d37-ems", p))),
                        None,
                    )
                    if free_gp:
                        _wire_dynon_pairs(
                            f"{box.label} → {dynon_ems.label}",
                            box, "pot-3w", dynon_ems, "d37-ems",
                            [("1", "18", "Pos +5V"), ("2", free_gp, "Pos Sig"), ("3", "3", "Pos GND")],
                            notes="Position potentiometer to SV-EMS D37 Enhanced GP input",
                        )
            elif cid == "dynon-sensor-rpm-plead":
                _wire_dynon_pairs(
                    f"{box.label} → {dynon_ems.label}",
                    box, "rpm-in", dynon_ems, "d37-ems",
                    [("1", "32", "Mag RPM L"), ("2", "33", "Mag RPM R")],
                    notes="Standard Magneto P-lead RPM inputs (install 30kΩ inline resistors at magnetos; do NOT wire LowV pins simultaneously)",
                )
            elif cid == "dynon-sensor-rotax-oil-press":
                _wire_dynon_pairs(
                    f"{box.label} → {dynon_ems.label}",
                    box, "rotax-op", dynon_ems, "d37-ems",
                    [("B", "15", "Rotax OP +12V"), ("C", "6", "Rotax Oil P")],
                    notes="Rotax 4-20mA Oil Pressure to SV-EMS D37 Pin 6 (Type B)",
                )
            elif cid == "dynon-sensor-hall-current":
                if builder.is_pin_free(box.pin("cs-3w", "3")):
                    free_tc = next(
                        (p for p in ("31", "22", "23", "8") if builder.is_pin_free(dynon_ems.pin("d37-ems", p))),
                        None,
                    )
                    if free_tc:
                        _wire_dynon_pairs(
                            f"{box.label} → {dynon_ems.label}",
                            box, "cs-3w", dynon_ems, "d37-ems",
                            [("1", "18", "Hall +5V"), ("2", "30", "Hall GND"), ("3", free_tc, "Hall Curr")],
                            notes="Hall-Effect Current Sensor to SV-EMS D37 Type C GP pin (never 24/25)",
                        )
            elif cid == "dynon-sensor-coolant-temp":
                if builder.is_pin_free(box.pin("clnt-term", "1")):
                    free_gp = next(
                        (p for p in ("10", "11", "12", "4", "9", "31") if builder.is_pin_free(dynon_ems.pin("d37-ems", p))),
                        None,
                    )
                    if free_gp:
                        _wire_dynon_pairs(
                            f"{box.label} → {dynon_ems.label}",
                            box, "clnt-term", dynon_ems, "d37-ems",
                            [("1", free_gp, "Coolant Temp"), ("2", "30", "Coolant GND")],
                            notes="Coolant Temperature sensor to SV-EMS D37 GP input",
                        )
            elif cid == "dynon-sensor-contact-input":
                if builder.is_pin_free(box.pin("contact-2w", "1")):
                    free_gp = next(
                        (p for p in ("9", "10", "11", "12", "31", "4") if builder.is_pin_free(dynon_ems.pin("d37-ems", p))),
                        None,
                    )
                    if free_gp:
                        _wire_dynon_pairs(
                            f"{box.label} → {dynon_ems.label}",
                            box, "contact-2w", dynon_ems, "d37-ems",
                            [("1", free_gp, "Contact In"), ("2", "30", "Contact GND")],
                            notes="Discrete Contact Input to SV-EMS D37 GP input",
                        )

    # =========================================================================
    # 2. Garmin G3X & AXIS Engine Sensor Packs & Individual Sensors
    #    Cross-compatible across g3x-gea-24, axis-gea-24, g3x-gsu-73, axis-gea-110!
    # =========================================================================
    gea24 = next((b for b in rboxes if b.comp_id in ("g3x-gea-24", "axis-gea-24")), None)
    gea110 = next((b for b in rboxes if b.comp_id == "axis-gea-110"), None)
    gsu73 = next((b for b in rboxes if b.comp_id == "g3x-gsu-73"), None)

    def _garmin_eis_for(sensor_comp_id: str) -> Tuple[Optional[ResolvedBox], str]:
        # Returns (box, mode) where mode in {"gea24", "gea110", "gsu73", ""}
        if sensor_comp_id.startswith("axis-"):
            if gea110 and not gea24:
                return (gea110, "gea110")
            if gea24:
                return (gea24, "gea24")
            if gea110:
                return (gea110, "gea110")
            if gsu73:
                return (gsu73, "gsu73")
        else:
            if gea24:
                return (gea24, "gea24")
            if gsu73:
                return (gsu73, "gsu73")
            if gea110:
                return (gea110, "gea110")
        return (None, "")

    def _wire_garmin_pairs(
        name: str,
        sensor_box: ResolvedBox,
        s_cid: str,
        eis_box: ResolvedBox,
        mode: str,
        entries: Sequence[Tuple[str, str, str, str]],  # (s_pin, e_conn, e_pin, lbl)
        *,
        notes: str = "",
        twisted: bool = True,
    ) -> None:
        pairs: List[Tuple[Optional[ResolvedPin], Optional[ResolvedPin], str, bool]] = []
        for sp, ec, ep, lbl in entries:
            shared = (
                (mode == "gsu73" and ep in _GSU73_SHARED_DST)
                or (mode == "gea110" and ep in _GEA110_SHARED_DST)
            )
            pairs.append((sensor_box.pin(s_cid, sp), eis_box.pin(ec, ep), lbl, shared))
        _add_sensor_bundle(name, pairs, twisted=twisted, notes=notes)

    def _wire_garmin_tc_bank(
        sensor_box: ResolvedBox,
        s_cid: str,
        eis_box: ResolvedBox,
        mode: str,
        kind: str,
        count: int,
    ) -> None:
        if mode == "gea24":
            ec = "j242"
            slots = _GEA24_CHT_SLOTS if kind == "CHT" else _GEA24_EGT_SLOTS
        elif mode == "gea110":
            ec = "j1102"
            slots = _GEA110_CHT_SLOTS if kind == "CHT" else _GEA110_EGT_SLOTS
        else:
            ec = "j732"
            slots = _GSU73_CHT_SLOTS if kind == "CHT" else _GSU73_EGT_SLOTS
        for cyl in range(count):
            p_plus = str(cyl * 2 + 1)
            p_minus = str(cyl * 2 + 2)
            dp, dm = slots[cyl]
            _wire_garmin_pairs(
                f"{kind} {cyl + 1} → {eis_box.label}",
                sensor_box, s_cid, eis_box, mode,
                [(p_plus, ec, dp, f"{kind} {cyl + 1}+"), (p_minus, ec, dm, f"{kind} {cyl + 1}-")],
                notes=f"Garmin {kind} {cyl + 1} thermocouple to {eis_box.label}",
            )

    g_ff_count = 0
    g_shunt_count = 0
    g_hall_count = 0
    g_tit_count = 0

    for box in rboxes:
        cid = box.comp_id
        if not cid.startswith(("g3x-pack-", "g3x-sensor-", "axis-pack-", "axis-sensor-")):
            continue
        eis, mode = _garmin_eis_for(cid)

        # --- Rotax iS FADEC Pack (GEA 24 / 24B ONLY) ---
        if cid in ("g3x-pack-rotax-is-fadec", "axis-pack-rotax-is-fadec"):
            if gea24:
                _wire_garmin_pairs(
                    f"{box.label} FADEC CAN → {gea24.label}",
                    box, "fadec-can", gea24, "gea24",
                    [
                        ("1", "j244", "17", "FADEC A Hi"), ("2", "j244", "33", "FADEC A Lo"),
                        ("4", "j244", "48", "FADEC B Hi"), ("5", "j244", "49", "FADEC B Lo"),
                    ],
                    notes="Rotax iS HIC A/B FADEC CAN bus to GEA 24/24B J244 (shielded twisted pairs)",
                )
                _wire_garmin_pairs(
                    f"{box.label} Diff Fuel Press → {gea24.label}",
                    box, "diff-fuel-press", gea24, "gea24",
                    [("1", "j243", "3", "DFP +12V"), ("2", "j243", "2", "DFP Sig"), ("3", "j243", "1", "DFP GND")],
                    notes="UMA 1EU70D Differential Fuel Pressure to GEA 24 J243",
                )
            elif eis:
                builder.add_advisory(
                    "warning",
                    f"'{box.label}' requires GEA 24 / GEA 24B (FADEC CAN pins on J244) — '{eis.label}' does not provide FADEC CAN inputs.",
                )
            continue

        if not eis:
            continue

        # --- 4-Cyl & 6-Cyl Lycoming/Continental Sensor Packs ---
        if cid in ("g3x-pack-4cyl-lyc-cont", "g3x-pack-6cyl-lyc-cont", "axis-pack-4cyl-lyc-cont", "axis-pack-6cyl-lyc-cont"):
            cyls = 6 if "6cyl" in cid else 4
            tc_cht_cid = "cht-1-6" if cyls == 6 else "cht-1-4"
            tc_egt_cid = "egt-1-6" if cyls == 6 else "egt-1-4"
            if mode == "gea24":
                p_map = [
                    ("1", "j243", "19", "Oil P +5V"), ("2", "j243", "17", "Oil Press"), ("3", "j243", "16", "Oil P GND"),
                    ("4", "j243", "4", "Fuel P +5V"), ("5", "j243", "2", "Fuel Press"), ("6", "j243", "1", "Fuel P GND"),
                    ("7", "j243", "15", "MAP +5V"), ("8", "j243", "13", "MAP Sig"), ("9", "j243", "12", "MAP GND"),
                ]
                t_map = [
                    ("1", "j243", "33", "Oil Temp +"), ("2", "j243", "32", "Oil Temp -"),
                    ("3", "j243", "24", "FF +12V"), ("4", "j243", "23", "Fuel Flow"), ("5", "j243", "20", "FF GND"),
                    ("6", "j243", "37", "Shunt 1+"), ("7", "j243", "36", "Shunt 1-"),
                ]
                r_map = [
                    ("1", "j243", "9", "RPM +12V"), ("2", "j243", "8", "RPM 1"), ("3", "j243", "7", "RPM GND"),
                    ("4", "j244", "6", "Fuel Qty L"), ("5", "j244", "7", "Fuel L GND"),
                    ("6", "j244", "9", "Fuel Qty R"), ("7", "j244", "10", "Fuel R GND"),
                ]
            elif mode == "gea110":
                p_map = [
                    ("1", "j1102", "76", "Oil P +5V"), ("2", "j1102", "48", "Oil Press"), ("3", "j1102", "34", "Oil P GND"),
                    ("4", "j1102", "29", "Fuel P +5V"), ("5", "j1102", "10", "Fuel Press"), ("6", "j1102", "34", "Fuel P GND"),
                    ("7", "j1102", "76", "MAP +5V"), ("8", "j1102", "50", "MAP Sig"), ("9", "j1102", "54", "MAP GND"),
                ]
                t_map = [
                    ("1", "j1102", "47", "Oil Temp +"), ("2", "j1102", "67", "Oil Temp -"),
                    ("3", "j1102", "69", "FF +12V"), ("4", "j1102", "15", "Fuel Flow"), ("5", "j1102", "74", "FF GND"),
                    ("6", "j1102", "35", "Shunt 1+"), ("7", "j1102", "55", "Shunt 1-"),
                ]
                r_map = [
                    ("1", "j1102", "17", "RPM +12V"), ("2", "j1102", "18", "RPM 1"), ("3", "j1102", "74", "RPM GND"),
                    ("4", "j1102", "12", "Fuel Qty L"), ("5", "j1102", "32", "Fuel L GND"),
                    ("6", "j1102", "52", "Fuel Qty R"), ("7", "j1102", "72", "Fuel R GND"),
                ]
            else:  # gsu73
                p_map = [
                    ("1", "j732", "75", "Oil P +5V"), ("2", "j732", "69", "Oil Press"), ("3", "j732", "49", "Oil P GND"),
                    ("4", "j732", "75", "Fuel P +5V"), ("5", "j732", "26", "Fuel Press"), ("6", "j732", "45", "Fuel P GND"),
                    ("7", "j732", "75", "MAP +5V"), ("8", "j732", "65", "MAP Sig"), ("9", "j732", "6", "MAP GND"),
                ]
                t_map = [
                    ("1", "j732", "34", "Oil Temp +"), ("2", "j732", "14", "Oil Temp -"),
                    ("3", "j732", "55", "FF +12V"), ("4", "j732", "19", "Fuel Flow"), ("5", "j732", "56", "FF GND"),
                    ("6", "j732", "70", "Shunt 1+"), ("7", "j732", "50", "Shunt 1-"),
                ]
                r_map = [
                    ("1", "j732", "58", "RPM +10V"), ("2", "j732", "17", "RPM 1"), ("3", "j732", "57", "RPM GND"),
                    ("4", "j732", "25", "Fuel Qty L"), ("5", "j732", "5", "Fuel L GND"),
                    ("6", "j732", "64", "Fuel Qty R"), ("7", "j732", "44", "Fuel R GND"),
                ]
            _wire_garmin_pairs(f"{box.label} Pressures → {eis.label}", box, "pressures", eis, mode, p_map, notes="Garmin EIS Oil/Fuel/MAP pressure sensors")
            _wire_garmin_pairs(f"{box.label} Temps/Flow/Shunt → {eis.label}", box, "temps-flow-shunt", eis, mode, t_map, notes="Garmin EIS Oil Temp, FT-60 Fuel Flow & Shunt (install 1A fuses at shunt)")
            _wire_garmin_pairs(f"{box.label} RPM & Fuel Qty → {eis.label}", box, "rpm-fuel-qty", eis, mode, r_map, notes="Garmin EIS RPM & L/R Fuel Quantity senders")
            _wire_garmin_tc_bank(box, tc_cht_cid, eis, mode, "CHT", cyls)
            _wire_garmin_tc_bank(box, tc_egt_cid, eis, mode, "EGT", cyls)

        # --- Rotax 912/914 Sensor Pack ---
        elif cid in ("g3x-pack-rotax-912", "axis-pack-rotax-912"):
            if mode == "gea24":
                p_map = [
                    ("1", "j243", "18", "Oil P +12V"), ("2", "j243", "17", "Oil Press"), ("3", "j243", "16", "Oil P GND"),
                    ("4", "j243", "4", "Fuel P +5V"), ("5", "j243", "2", "Fuel Press"), ("6", "j243", "1", "Fuel P GND"),
                    ("7", "j243", "15", "MAP +5V"), ("8", "j243", "13", "MAP Sig"), ("9", "j243", "12", "MAP GND"),
                ]
                t_map = [
                    ("1", "j243", "33", "Oil Temp +"), ("2", "j243", "32", "Oil Temp -"),
                    ("3", "j243", "8", "RPM Trigger"), ("4", "j243", "7", "RPM GND"),
                    ("5", "j243", "37", "Shunt 1+"), ("6", "j243", "36", "Shunt 1-"),
                ]
                c_map = [
                    ("1", "j242", "16", "CHT 1+"), ("2", "j242", "4", "CHT 1-"),
                    ("3", "j242", "14", "CHT 2+"), ("4", "j242", "2", "CHT 2-"),
                    ("5", "j242", "25", "EGT 1+"), ("6", "j242", "13", "EGT 1-"),
                    ("7", "j242", "23", "EGT 2+"), ("8", "j242", "11", "EGT 2-"),
                ]
            elif mode == "gea110":
                p_map = [
                    ("1", "j1102", "17", "Oil P +12V"), ("2", "j1102", "48", "Oil Press"), ("3", "j1102", "74", "Oil P GND"),
                    ("4", "j1102", "29", "Fuel P +5V"), ("5", "j1102", "10", "Fuel Press"), ("6", "j1102", "34", "Fuel P GND"),
                    ("7", "j1102", "76", "MAP +5V"), ("8", "j1102", "50", "MAP Sig"), ("9", "j1102", "54", "MAP GND"),
                ]
                t_map = [
                    ("1", "j1102", "47", "Oil Temp +"), ("2", "j1102", "67", "Oil Temp -"),
                    ("3", "j1102", "18", "RPM Trigger"), ("4", "j1102", "74", "RPM GND"),
                    ("5", "j1102", "35", "Shunt 1+"), ("6", "j1102", "55", "Shunt 1-"),
                ]
                c_map = [
                    ("1", "j1102", "5", "CHT 1+"), ("2", "j1102", "25", "CHT 1-"),
                    ("3", "j1102", "6", "CHT 2+"), ("4", "j1102", "26", "CHT 2-"),
                    ("5", "j1102", "40", "EGT 1+"), ("6", "j1102", "60", "EGT 1-"),
                    ("7", "j1102", "41", "EGT 2+"), ("8", "j1102", "61", "EGT 2-"),
                ]
            else:
                p_map = [
                    ("1", "j732", "55", "Oil P +12V"), ("2", "j732", "27", "Oil Press"), ("3", "j732", "7", "Oil P GND"),
                    ("4", "j732", "75", "Fuel P +5V"), ("5", "j732", "26", "Fuel Press"), ("6", "j732", "45", "Fuel P GND"),
                    ("7", "j732", "75", "MAP +5V"), ("8", "j732", "65", "MAP Sig"), ("9", "j732", "6", "MAP GND"),
                ]
                t_map = [
                    ("1", "j732", "34", "Oil Temp +"), ("2", "j732", "14", "Oil Temp -"),
                    ("3", "j732", "17", "RPM Trigger"), ("4", "j732", "74", "RPM GND"),
                    ("5", "j732", "70", "Shunt 1+"), ("6", "j732", "50", "Shunt 1-"),
                ]
                c_map = [
                    ("1", "j732", "47", "CHT 1+"), ("2", "j732", "67", "CHT 1-"),
                    ("3", "j732", "28", "CHT 2+"), ("4", "j732", "8", "CHT 2-"),
                    ("5", "j732", "63", "EGT 1+"), ("6", "j732", "43", "EGT 1-"),
                    ("7", "j732", "23", "EGT 2+"), ("8", "j732", "3", "EGT 2-"),
                ]
            _wire_garmin_pairs(f"{box.label} Pressures → {eis.label}", box, "pressures", eis, mode, p_map, notes="Rotax 912/914 EIS pressures")
            _wire_garmin_pairs(f"{box.label} Temps/RPM/Shunt → {eis.label}", box, "temps-rpm-shunt", eis, mode, t_map, notes="Rotax 912/914 Oil Temp, RPM trigger & Shunt")
            _wire_garmin_pairs(f"{box.label} CHT & EGT → {eis.label}", box, "cht-egt", eis, mode, c_map, notes="Rotax 912/914 resistive CHT & Type K EGT probes")

        # --- Jabiru 2200/3300 Sensor Pack (G3X) ---
        elif cid == "g3x-pack-jabiru":
            if mode == "gea24":
                p_map = [
                    ("1", "j243", "17", "Oil Press"), ("2", "j243", "16", "Oil P GND"),
                    ("3", "j243", "4", "Fuel P +5V"), ("4", "j243", "2", "Fuel Press"), ("5", "j243", "1", "Fuel P GND"),
                    ("6", "j243", "15", "MAP +5V"), ("7", "j243", "13", "MAP Sig"), ("8", "j243", "12", "MAP GND"),
                ]
                t_map = [
                    ("1", "j243", "33", "Oil Temp +"), ("2", "j243", "32", "Oil Temp -"),
                    ("3", "j243", "24", "FF +12V"), ("4", "j243", "23", "Fuel Flow"), ("5", "j243", "20", "FF GND"),
                    ("6", "j243", "8", "Alt RPM"),
                    ("7", "j243", "37", "Shunt 1+"), ("8", "j243", "36", "Shunt 1-"),
                ]
            elif mode == "gea110":
                p_map = [
                    ("1", "j1102", "48", "Oil Press"), ("2", "j1102", "34", "Oil P GND"),
                    ("3", "j1102", "29", "Fuel P +5V"), ("4", "j1102", "10", "Fuel Press"), ("5", "j1102", "34", "Fuel P GND"),
                    ("6", "j1102", "76", "MAP +5V"), ("7", "j1102", "50", "MAP Sig"), ("8", "j1102", "54", "MAP GND"),
                ]
                t_map = [
                    ("1", "j1102", "47", "Oil Temp +"), ("2", "j1102", "67", "Oil Temp -"),
                    ("3", "j1102", "69", "FF +12V"), ("4", "j1102", "15", "Fuel Flow"), ("5", "j1102", "74", "FF GND"),
                    ("6", "j1102", "18", "Alt RPM"),
                    ("7", "j1102", "35", "Shunt 1+"), ("8", "j1102", "55", "Shunt 1-"),
                ]
            else:
                p_map = [
                    ("1", "j732", "27", "Oil Press"), ("2", "j732", "7", "Oil P GND"),
                    ("3", "j732", "75", "Fuel P +5V"), ("4", "j732", "26", "Fuel Press"), ("5", "j732", "45", "Fuel P GND"),
                    ("6", "j732", "75", "MAP +5V"), ("7", "j732", "65", "MAP Sig"), ("8", "j732", "6", "MAP GND"),
                ]
                t_map = [
                    ("1", "j732", "34", "Oil Temp +"), ("2", "j732", "14", "Oil Temp -"),
                    ("3", "j732", "55", "FF +12V"), ("4", "j732", "19", "Fuel Flow"), ("5", "j732", "56", "FF GND"),
                    ("6", "j732", "17", "Alt RPM"),
                    ("7", "j732", "70", "Shunt 1+"), ("8", "j732", "50", "Shunt 1-"),
                ]
            _wire_garmin_pairs(f"{box.label} Pressures → {eis.label}", box, "pressures", eis, mode, p_map, notes="Jabiru EIS pressures")
            _wire_garmin_pairs(f"{box.label} Temps/Flow/RPM → {eis.label}", box, "temps-flow-rpm", eis, mode, t_map, notes="Jabiru EIS Oil Temp, Fuel Flow, RPM & Shunt")
            _wire_garmin_tc_bank(box, "cht-1-6", eis, mode, "CHT", 6)
            _wire_garmin_tc_bank(box, "egt-1-6", eis, mode, "EGT", 6)

        # --- Garmin Individual Engine Sensors (G3X & AXIS shared mapping) ---
        elif cid in ("g3x-sensor-oil-press", "axis-sensor-oil-press"):
            m = (
                [("B", "j243", "19", "Oil P +5V"), ("C", "j243", "17", "Oil Press"), ("A", "j243", "16", "Oil P GND")]
                if mode == "gea24"
                else [("B", "j1102", "76", "Oil P +5V"), ("C", "j1102", "48", "Oil Press"), ("A", "j1102", "34", "Oil P GND")]
                if mode == "gea110"
                else [("B", "j732", "75", "Oil P +5V"), ("C", "j732", "69", "Oil Press"), ("A", "j732", "49", "Oil P GND")]
            )
            _wire_garmin_pairs(f"{box.label} → {eis.label}", box, "metripack-3", eis, mode, m, notes="GPT 150G Oil Pressure sensor")

        elif cid in ("g3x-sensor-fuel-press-carb", "g3x-sensor-fuel-press-inj", "axis-sensor-fuel-press-carb", "axis-sensor-fuel-press-inj"):
            m = (
                [("B", "j243", "4", "Fuel P +5V"), ("C", "j243", "2", "Fuel Press"), ("A", "j243", "1", "Fuel P GND")]
                if mode == "gea24"
                else [("B", "j1102", "29", "Fuel P +5V"), ("C", "j1102", "10", "Fuel Press"), ("A", "j1102", "34", "Fuel P GND")]
                if mode == "gea110"
                else [("B", "j732", "75", "Fuel P +5V"), ("C", "j732", "26", "Fuel Press"), ("A", "j732", "45", "Fuel P GND")]
            )
            _wire_garmin_pairs(f"{box.label} → {eis.label}", box, "metripack-3", eis, mode, m, notes="GPT 15G/75G Fuel Pressure sensor")

        elif cid in ("g3x-sensor-map", "axis-sensor-map"):
            m = (
                [("B", "j243", "15", "MAP +5V"), ("C", "j243", "13", "MAP Sig"), ("A", "j243", "12", "MAP GND")]
                if mode == "gea24"
                else [("B", "j1102", "76", "MAP +5V"), ("C", "j1102", "50", "MAP Sig"), ("A", "j1102", "54", "MAP GND")]
                if mode == "gea110"
                else [("B", "j732", "75", "MAP +5V"), ("C", "j732", "65", "MAP Sig"), ("A", "j732", "6", "MAP GND")]
            )
            _wire_garmin_pairs(f"{box.label} → {eis.label}", box, "metripack-3", eis, mode, m, notes="GPT 30A MAP sensor")

        elif cid in ("g3x-sensor-oil-temp", "axis-sensor-oil-temp"):
            m = (
                [("1", "j243", "33", "Oil Temp +"), ("2", "j243", "32", "Oil Temp -")]
                if mode == "gea24"
                else [("1", "j1102", "47", "Oil Temp +"), ("2", "j1102", "67", "Oil Temp -")]
                if mode == "gea110"
                else [("1", "j732", "34", "Oil Temp +"), ("2", "j732", "14", "Oil Temp -")]
            )
            _wire_garmin_pairs(f"{box.label} → {eis.label}", box, "leads", eis, mode, m, notes="UMA 1B3-2.5R Oil Temperature sensor")

        elif cid in ("g3x-sensor-fuel-flow", "axis-sensor-fuel-flow"):
            is_ret = g_ff_count >= 1
            g_ff_count += 1
            if mode == "gea24":
                m = [("1", "j243", "25", "FF2 +12V"), ("2", "j243", "21", "FF2 Sig"), ("3", "j243", "22", "FF2 GND")] if is_ret else [("1", "j243", "24", "FF +12V"), ("2", "j243", "23", "Fuel Flow"), ("3", "j243", "20", "FF GND")]
            elif mode == "gea110":
                m = [("1", "j1102", "17", "FF2 +12V"), ("2", "j1102", "16", "FF2 Sig"), ("3", "j1102", "14", "FF2 GND")] if is_ret else [("1", "j1102", "69", "FF +12V"), ("2", "j1102", "15", "Fuel Flow"), ("3", "j1102", "74", "FF GND")]
            else:
                m = [("1", "j732", "55", "FF2 +12V"), ("2", "j732", "38", "FF2 Sig"), ("3", "j732", "56", "FF2 GND")] if is_ret else [("1", "j732", "55", "FF +12V"), ("2", "j732", "19", "Fuel Flow"), ("3", "j732", "56", "FF GND")]
            _wire_garmin_pairs(f"{box.label} → {eis.label}", box, "leads", eis, mode, m, notes="EI FT-60 Red Cube Fuel Flow transducer")

        elif cid in ("g3x-sensor-shunt", "axis-sensor-shunt"):
            is_2nd = g_shunt_count >= 1
            g_shunt_count += 1
            if mode == "gea24":
                m = [("1", "j243", "35", "Shunt 2+"), ("2", "j243", "34", "Shunt 2-")] if is_2nd else [("1", "j243", "37", "Shunt 1+"), ("2", "j243", "36", "Shunt 1-")]
            elif mode == "gea110":
                m = [("1", "j1102", "36", "Shunt 2+"), ("2", "j1102", "56", "Shunt 2-")] if is_2nd else [("1", "j1102", "35", "Shunt 1+"), ("2", "j1102", "55", "Shunt 1-")]
            else:
                m = [("1", "j732", "48", "Shunt 2+"), ("2", "j732", "68", "Shunt 2-")] if is_2nd else [("1", "j732", "70", "Shunt 1+"), ("2", "j732", "50", "Shunt 1-")]
            _wire_garmin_pairs(f"{box.label} → {eis.label}", box, "sense-leads", eis, mode, m, notes="UMA 1C4 Ammeter Shunt (install 1A fuses at shunt)")

        elif cid in ("g3x-sensor-hall-current", "axis-sensor-hall-current"):
            is_2nd = g_hall_count >= 1
            g_hall_count += 1
            if mode == "gea24":
                m = [("1", "j244", "14", "Hall2 +5V"), ("2", "j244", "15", "Hall2 Out"), ("3", "j244", "16", "Hall2 GND")] if is_2nd else [("1", "j244", "11", "Hall +5V"), ("2", "j244", "12", "Hall Out"), ("3", "j244", "13", "Hall GND")]
            elif mode == "gea110":
                m = [("1", "j1102", "29", "Hall2 +5V"), ("2", "j1102", "8", "Hall2 Out"), ("3", "j1102", "34", "Hall2 GND")] if is_2nd else [("1", "j1102", "29", "Hall +5V"), ("2", "j1102", "7", "Hall Out"), ("3", "j1102", "34", "Hall GND")]
            else:
                m = [("1", "j732", "75", "Hall2 +5V"), ("2", "j732", "66", "Hall2 Out"), ("3", "j732", "46", "Hall2 GND")] if is_2nd else [("1", "j732", "75", "Hall +5V"), ("2", "j732", "27", "Hall Out"), ("3", "j732", "7", "Hall GND")]
            _wire_garmin_pairs(f"{box.label} → {eis.label}", box, "leads", eis, mode, m, notes="Hall-Effect Current Sensor")

        elif cid in ("g3x-sensor-cht-type-k", "g3x-sensor-cht-type-j", "axis-sensor-cht-type-k", "axis-sensor-cht-type-j"):
            if builder.is_pin_free(box.pin("tc-leads", "1")):
                ec = "j242" if mode == "gea24" else ("j1102" if mode == "gea110" else "j732")
                slots = _GEA24_CHT_SLOTS if mode == "gea24" else (_GEA110_CHT_SLOTS if mode == "gea110" else _GSU73_CHT_SLOTS)
                for idx, (dp, dm) in enumerate(slots, start=1):
                    if builder.is_pin_free(eis.pin(ec, dp)):
                        _wire_garmin_pairs(f"{box.label} (CHT {idx}) → {eis.label}", box, "tc-leads", eis, mode, [("1", ec, dp, f"CHT {idx}+"), ("2", ec, dm, f"CHT {idx}-")], notes=f"CHT {idx} thermocouple")
                        break

        elif cid in ("g3x-sensor-egt-type-k", "axis-sensor-egt-type-k"):
            if builder.is_pin_free(box.pin("tc-leads", "1")):
                ec = "j242" if mode == "gea24" else ("j1102" if mode == "gea110" else "j732")
                slots = _GEA24_EGT_SLOTS if mode == "gea24" else (_GEA110_EGT_SLOTS if mode == "gea110" else _GSU73_EGT_SLOTS)
                for idx, (dp, dm) in enumerate(slots, start=1):
                    if builder.is_pin_free(eis.pin(ec, dp)):
                        _wire_garmin_pairs(f"{box.label} (EGT {idx}) → {eis.label}", box, "tc-leads", eis, mode, [("1", ec, dp, f"EGT {idx}+"), ("2", ec, dm, f"EGT {idx}-")], notes=f"EGT {idx} thermocouple")
                        break

        elif cid in ("g3x-sensor-tit-type-k", "axis-sensor-tit-type-k"):
            is_2nd = g_tit_count >= 1
            g_tit_count += 1
            if mode == "gea24":
                m = [("1", "j243", "29", "TIT 2+"), ("2", "j243", "28", "TIT 2-")] if is_2nd else [("1", "j243", "31", "TIT 1+"), ("2", "j243", "30", "TIT 1-")]
            elif mode == "gea110":
                m = [("1", "j1102", "8", "TIT 2+"), ("2", "j1102", "28", "TIT 2-")] if is_2nd else [("1", "j1102", "7", "TIT 1+"), ("2", "j1102", "27", "TIT 1-")]
            else:
                m = [("1", "j732", "28", "TIT 2+"), ("2", "j732", "8", "TIT 2-")] if is_2nd else [("1", "j732", "47", "TIT 1+"), ("2", "j732", "67", "TIT 1-")]
            _wire_garmin_pairs(f"{box.label} → {eis.label}", box, "tc-leads", eis, mode, m, notes="Type K TIT thermocouple")

        elif cid in ("g3x-sensor-carb-temp", "axis-sensor-carb-temp"):
            if mode == "gea24":
                if builder.is_pin_free(eis.pin("j243", "31")):
                    m = [("1", "j243", "31", "Carb Temp +"), ("2", "j243", "30", "Carb Temp -")]
                else:
                    m = [("1", "j243", "29", "Carb Temp +"), ("2", "j243", "28", "Carb Temp -")]
            elif mode == "gea110":
                m = [("1", "j1102", "46", "Carb Temp +"), ("2", "j1102", "66", "Carb Temp -")]
            else:
                m = [("1", "j732", "72", "Carb Temp +"), ("2", "j732", "52", "Carb Temp -")]
            _wire_garmin_pairs(f"{box.label} → {eis.label}", box, "leads", eis, mode, m, notes="UMA 1B10R Carburetor Air Temperature probe")

        elif cid in ("g3x-sensor-fuel-qty", "axis-sensor-fuel-qty"):
            m = (
                [
                    ("1", "j244", "5", "Fuel L +5V"), ("2", "j244", "6", "Fuel Qty L"), ("3", "j244", "7", "Fuel L GND"),
                    ("4", "j244", "8", "Fuel R +5V"), ("5", "j244", "9", "Fuel Qty R"), ("6", "j244", "10", "Fuel R GND"),
                ]
                if mode == "gea24"
                else [
                    ("1", "j1102", "29", "Fuel L +5V"), ("2", "j1102", "12", "Fuel Qty L"), ("3", "j1102", "32", "Fuel L GND"),
                    ("4", "j1102", "29", "Fuel R +5V"), ("5", "j1102", "52", "Fuel Qty R"), ("6", "j1102", "72", "Fuel R GND"),
                ]
                if mode == "gea110"
                else [
                    ("1", "j732", "75", "Fuel L +5V"), ("2", "j732", "25", "Fuel Qty L"), ("3", "j732", "5", "Fuel L GND"),
                    ("4", "j732", "75", "Fuel R +5V"), ("5", "j732", "64", "Fuel Qty R"), ("6", "j732", "44", "Fuel R GND"),
                ]
            )
            _wire_garmin_pairs(f"{box.label} → {eis.label}", box, "senders", eis, mode, m, notes="L/R Fuel Quantity senders")

        elif cid in ("g3x-sensor-rpm-tach", "axis-sensor-rpm-tach"):
            m = (
                [("1", "j243", "9", "RPM +12V"), ("2", "j243", "8", "RPM 1"), ("3", "j243", "7", "RPM GND"), ("4", "j243", "6", "RPM 2")]
                if mode == "gea24"
                else [("1", "j1102", "17", "RPM +12V"), ("2", "j1102", "18", "RPM 1"), ("3", "j1102", "74", "RPM GND"), ("4", "j1102", "19", "RPM 2")]
                if mode == "gea110"
                else [("1", "j732", "58", "RPM +10V"), ("2", "j732", "17", "RPM 1"), ("3", "j732", "57", "RPM GND"), ("4", "j732", "36", "RPM 2")]
            )
            _wire_garmin_pairs(f"{box.label} → {eis.label}", box, "tach-leads", eis, mode, m, notes="RPM / Tachometer pickup")

    builder.commit_group(
        group_id="grp-engine-sensors",
        category="sensors",
        title=f"Engine Sensors & Packs ({len(summary_items)} bundles)",
        subtitle="Pressures, temps, fuel flow, ammeter shunts, RPM, fuel qty & CHT/EGT thermocouples",
        summary=", ".join(summary_items[:6]) + (f" (+{len(summary_items) - 6} more)" if len(summary_items) > 6 else ""),
        wires=wires,
        wire_groups=wire_groups,
    )


# ---------------------------------------------------------------------------
# Public Entry Point
# ---------------------------------------------------------------------------
def build_autowire_plan(
    boxes: Sequence[Dict[str, Any]],
    wires: Sequence[Dict[str, Any]] = (),
    options: Optional[Dict[str, Any]] = None,
    library_dir: Optional[str] = None,
) -> Dict[str, Any]:
    """Compute a manual-accurate Auto-Wire plan for the boxes on a schematic sheet."""
    opts = options if isinstance(options, dict) else {}
    skip_wired_pins = bool(opts.get("skipWiredPins", True))
    include_can = bool(opts.get("includeCan", True))
    include_svnet = bool(opts.get("includeSvNet", True))
    include_dedicated = bool(opts.get("includeDedicated", True))
    include_serial = bool(opts.get("includeSerial", True))
    include_arinc = bool(opts.get("includeArinc", True))
    include_audio = bool(opts.get("includeAudio", True))
    include_ethernet = bool(opts.get("includeEthernet", True))
    include_sensors = bool(opts.get("includeSensors", True))

    lib = get_library(library_dir=library_dir)
    all_comps: List[Dict[str, Any]] = lib.get("components") or []
    comps_by_id: Dict[str, Dict[str, Any]] = {c["id"]: c for c in all_comps if isinstance(c, dict) and c.get("id")}

    valid_boxes = [b for b in (boxes or []) if isinstance(b, dict) and b.get("id")]
    rboxes: List[ResolvedBox] = []
    unmatched_count = 0
    for box in valid_boxes:
        comp = _match_library_component(box, comps_by_id, all_comps)
        if comp is None:
            unmatched_count += 1
            continue
        rboxes.append(_resolve_box(box, comp))

    # Index existing wires on the sheet
    existing_wired_pins: Set[Tuple[str, str, str]] = set()
    existing_edges: Set[frozenset[Tuple[str, str, str]]] = set()
    for w in (wires or []):
        if not isinstance(w, dict):
            continue
        ep_a = _extract_wire_endpoint(w.get("from"))
        ep_b = _extract_wire_endpoint(w.get("to"))
        if ep_a is not None:
            existing_wired_pins.add(ep_a)
        if ep_b is not None:
            existing_wired_pins.add(ep_b)
        if ep_a is not None and ep_b is not None and ep_a != ep_b:
            existing_edges.add(frozenset((ep_a, ep_b)))

    builder = _PlanBuilder(existing_wired_pins, existing_edges, skip_wired_pins=skip_wired_pins)

    # Order matters:
    # 1. Dedicated runs first to detect inline G5 LPM and AXIS GTR 205R HSDB preference
    #    (wait: CAN & SV-NET should appear FIRST in the preview modal for clean UX, so we
    #     pre-compute lpm_by_g5 and gtr205r_hsdb before running CAN/SV-NET, then run
    #     CAN -> SV-NET -> Ethernet/HSDB -> Dedicated -> RS-232 -> ARINC -> Audio!)
    g5_efis = [b for b in rboxes if b.comp_id == "g5-efi"]
    lpms = [b for b in rboxes if b.comp_id == "g5-lpm"]
    lpm_by_g5: Dict[str, ResolvedBox] = {g5.box_id: lpm for lpm, g5 in zip(lpms, g5_efis)}

    axis_gdus = [b for b in rboxes if b.comp_id in AXIS_GDU_MAIN_CONNS]
    gtr205r_hsdb: Set[str] = (
        {b.box_id for b in rboxes if b.comp_id == "axis-gtr-205r"} if (axis_gdus and include_ethernet) else set()
    )

    has_acm = any(b.comp_id in ACM_MAIN_IDS for b in rboxes)

    if include_can:
        _plan_garmin_can_bus(builder, rboxes, lpm_by_g5=lpm_by_g5, gtr205r_using_hsdb=gtr205r_hsdb)
    if include_svnet:
        _plan_dynon_svnet(builder, rboxes, has_acm=has_acm)
    if include_ethernet:
        _plan_ethernet_hsdb(builder, rboxes)
    if include_dedicated:
        _plan_dedicated_links(builder, rboxes, has_acm=has_acm)
    if include_serial:
        _plan_serial_links(builder, rboxes, has_acm=has_acm)
    if include_arinc:
        _plan_arinc_429(builder, rboxes)
    if include_audio:
        _plan_audio_links(builder, rboxes, has_acm=has_acm)
    if include_sensors:
        _plan_engine_sensors(builder, rboxes)

    # Extended planners for GRT, AFS EFIS, MGL iEFIS, Kanardia, uAvionix, Trig,
    # PS Engineering, IFR Navigators, and Experimental Accessories
    plan_grt_avionics(
        builder,
        rboxes,
        include_dedicated=include_dedicated,
        include_serial=include_serial,
        include_ethernet=include_ethernet,
        include_sensors=include_sensors,
    )
    plan_afs_efis(
        builder,
        rboxes,
        has_acm=has_acm,
        include_svnet=include_svnet,
        include_dedicated=include_dedicated,
        include_serial=include_serial,
        include_ethernet=include_ethernet,
        include_sensors=include_sensors,
    )
    plan_mgl_iefis(
        builder,
        rboxes,
        include_can=include_can,
        include_dedicated=include_dedicated,
        include_serial=include_serial,
        include_audio=include_audio,
        include_sensors=include_sensors,
    )
    plan_kanardia(
        builder,
        rboxes,
        include_can=include_can,
        include_dedicated=include_dedicated,
        include_serial=include_serial,
        include_sensors=include_sensors,
    )
    plan_uavionix_trig(
        builder,
        rboxes,
        include_dedicated=include_dedicated,
        include_serial=include_serial,
    )
    plan_ps_engineering_and_navigators(
        builder,
        rboxes,
        include_arinc=include_arinc,
        include_audio=include_audio,
        include_ethernet=include_ethernet,
    )
    plan_experimental_accessories(
        builder,
        rboxes,
        include_dedicated=include_dedicated,
        include_serial=include_serial,
    )
    plan_ignition_efi(
        builder,
        rboxes,
        include_dedicated=include_dedicated,
        include_sensors=include_sensors,
    )
    plan_power_trim(
        builder,
        rboxes,
        include_dedicated=include_dedicated,
    )
    plan_elts(
        builder,
        rboxes,
        include_dedicated=include_dedicated,
        include_serial=include_serial,
    )

    total_wires = sum(len(g["wires"]) for g in builder.groups)
    if unmatched_count > 0:
        noun = "box" if unmatched_count == 1 else "boxes"
        builder.add_advisory(
            "info",
            f"{unmatched_count} custom/non-library {noun} on this sheet were skipped by Auto-Wire.",
        )
    if total_wires > 0:
        builder.add_advisory(
            "info",
            "Power (+12V/28V), circuit breakers, and airframe grounds are intentionally left un-wired for your panel power bus design.",
        )
    elif len(rboxes) < 2:
        builder.add_advisory(
            "info",
            "Place at least 2 components from the Avionics Parts Library on this sheet to generate Auto-Wire connections.",
        )
    elif builder.skipped_existing > 0:
        builder.add_advisory(
            "info",
            f"All {builder.skipped_existing} standard manual interconnects between matched components are already wired on this sheet.",
        )

    return {
        "ok": True,
        "groups": builder.groups,
        "topologies": builder.topologies,
        "advisories": builder.advisories,
        "stats": {
            "totalBoxes": len(valid_boxes),
            "matchedBoxes": len(rboxes),
            "totalGroups": len(builder.groups),
            "totalWires": total_wires,
            "skippedExisting": builder.skipped_existing,
        },
    }
