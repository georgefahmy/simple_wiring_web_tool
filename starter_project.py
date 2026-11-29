#!/usr/bin/env python3
"""Clean, uncluttered starter project for the Simple Wiring SVG Schematic Editor.

Demonstrates core editor capabilities (multi-connector boxes, single & dual-row
connectors, many-to-many fan-out/merge, solid + striped + shielded wires,
open terminations, hidden labels on repeating bus ports, and a high-level
System Overview sheet) without overwhelming the canvas.
"""

from __future__ import annotations

import datetime as dt
import json
import os
from typing import Any, Dict, List


def _make_pins(conn_id: str, count: int, labels: Dict[int, str], awgs: Dict[int, str] | None = None) -> List[Dict[str, Any]]:
    awgs = awgs or {}
    pins: List[Dict[str, Any]] = []
    for idx in range(1, count + 1):
        pins.append(
            {
                "id": f"{conn_id}-p{idx}",
                "number": str(idx),
                "label": labels.get(idx, ""),
                "awg": awgs.get(idx, ""),
                "breaker": "",
                "notes": "",
            }
        )
    return pins


def build_starter_project() -> Dict[str, Any]:
    """Return a clean 2-sheet starter schematic project."""
    vpx_box = {
        "id": "box-vpx",
        "label": "VPX Pro",
        "subtitle": "Vertical Power X-Pro",
        "x": 120,
        "y": 120,
        "width": 230,
        "height": 340,
        "color": "#0f766e",
        "connectors": [
            {
                "id": "conn-vpx-j8",
                "label": "J8",
                "presetId": "vpx-j8",
                "side": "right",
                "offset": 0.30,
                "layout": "single",
                "hideWireLabels": False,
                "pins": _make_pins(
                    "conn-vpx-j8",
                    8,
                    {
                        1: "Boost Pump Power",
                        2: "Avionics / Trim Power",
                        3: "Intercom Power",
                        4: "Garmin G5 Power",
                        5: "P-Mag 1 Power",
                        6: "P-Mag 2 Power",
                        7: "Taxi Light L",
                        8: "Taxi Light R",
                    },
                    {1: "18", 2: "20", 3: "20", 4: "20", 5: "20", 6: "20", 7: "18", 8: "18"},
                ),
            },
            {
                "id": "conn-vpx-j1",
                "label": "J1",
                "presetId": "dsub-9",
                "side": "right",
                "offset": 0.78,
                "layout": "single",
                "hideWireLabels": False,
                "pins": _make_pins(
                    "conn-vpx-j1",
                    9,
                    {
                        1: "Serial Tx",
                        2: "Serial Rx",
                        3: "Serial GND",
                    },
                    {1: "22", 2: "22", 3: "22"},
                ),
            },
        ],
    }

    hdx_box = {
        "id": "box-hdx-pfd",
        "label": "HDX1100 PFD",
        "subtitle": "Primary Flight Display",
        "x": 580,
        "y": 110,
        "width": 290,
        "height": 240,
        "color": "#1d4ed8",
        "connectors": [
            {
                "id": "conn-hdx-d15",
                "label": "D15 Main",
                "presetId": "dsub-15",
                "side": "left",
                "offset": 0.50,
                "layout": "dual-dsub",
                "hideWireLabels": False,
                "pins": _make_pins(
                    "conn-hdx-d15",
                    15,
                    {
                        1: "+12V Power",
                        2: "Ground",
                        3: "Serial 1 Rx",
                        4: "Serial 1 Tx",
                        5: "Audio Out",
                    },
                    {1: "20", 2: "20", 3: "22", 4: "22", 5: "22"},
                ),
            },
            {
                "id": "conn-hdx-svnet",
                "label": "SV-Net",
                "presetId": "dsub-9",
                "side": "bottom",
                "offset": 0.50,
                "layout": "dual-dsub",
                "hideWireLabels": True,
                "pins": _make_pins(
                    "conn-hdx-svnet",
                    9,
                    {
                        1: "Data 1A",
                        2: "Data 1B",
                        3: "Data 2A",
                        4: "Data 2B",
                        5: "GND",
                        6: "+12V",
                        7: "Power",
                        8: "GND",
                        9: "Shield",
                    },
                ),
            },
        ],
    }

    svhub_box = {
        "id": "box-svhub",
        "label": "SV NET Hub",
        "subtitle": "SkyView Network Distribution",
        "x": 580,
        "y": 430,
        "width": 290,
        "height": 150,
        "color": "#0284c7",
        "connectors": [
            {
                "id": "conn-svhub-p1",
                "label": "SV-Net Port 1",
                "presetId": "dsub-9",
                "side": "top",
                "offset": 0.50,
                "layout": "dual-dsub",
                "hideWireLabels": True,
                "pins": _make_pins(
                    "conn-svhub-p1",
                    9,
                    {1: "Data 1A", 2: "Data 1B", 3: "Data 2A", 4: "Data 2B", 5: "GND", 6: "+12V"},
                ),
            },
            {
                "id": "conn-svhub-p2",
                "label": "SV-Net Port 2",
                "presetId": "dsub-9",
                "side": "right",
                "offset": 0.50,
                "layout": "dual-dsub",
                "hideWireLabels": True,
                "pins": _make_pins(
                    "conn-svhub-p2",
                    9,
                    {1: "Data 1A", 2: "Data 1B", 3: "Data 2A", 4: "Data 2B", 5: "GND", 6: "+12V"},
                ),
            },
        ],
    }

    com_box = {
        "id": "box-com",
        "label": "COM-T25",
        "subtitle": "VHF Comm Transceiver",
        "x": 1040,
        "y": 150,
        "width": 230,
        "height": 210,
        "color": "#be123c",
        "connectors": [
            {
                "id": "conn-com-d9",
                "label": "D9 Control",
                "presetId": "dsub-9",
                "side": "left",
                "offset": 0.50,
                "layout": "dual-dsub",
                "hideWireLabels": False,
                "pins": _make_pins(
                    "conn-com-d9",
                    9,
                    {1: "+12V", 2: "GND", 3: "Audio In", 4: "PTT", 5: "Mic Hi"},
                    {1: "20", 2: "20", 3: "22", 4: "22"},
                ),
            },
            {
                "id": "conn-com-ant",
                "label": "ANT",
                "presetId": "port-1",
                "side": "right",
                "offset": 0.50,
                "layout": "single",
                "hideWireLabels": False,
                "pins": _make_pins("conn-com-ant", 1, {1: "VHF Coax"}, {1: "coax"}),
            },
        ],
    }

    terminations = [
        {"id": "term-gnd", "kind": "gnd", "label": "GND", "x": 450, "y": 480},
        {"id": "term-boost", "kind": "external", "label": "To Boost Pump", "x": 440, "y": 110},
        {"id": "term-ant", "kind": "external", "label": "To VHF Antenna", "x": 1370, "y": 255},
    ]

    wires = [
        {
            "id": "wire-1",
            "from": {"type": "pin", "boxId": "box-vpx", "connectorId": "conn-vpx-j8", "pinId": "conn-vpx-j8-p1"},
            "to": {"type": "termination", "terminationId": "term-boost"},
            "color": "#ef4444",
            "stripeColor": "",
            "shielded": False,
            "dashed": False,
            "awg": "18",
            "routing": "orthogonal",
            "waypoints": [],
            "showLabel": None,
            "customLabel": "",
        },
        {
            "id": "wire-2",
            "from": {"type": "pin", "boxId": "box-vpx", "connectorId": "conn-vpx-j8", "pinId": "conn-vpx-j8-p2"},
            "to": {"type": "pin", "boxId": "box-hdx-pfd", "connectorId": "conn-hdx-d15", "pinId": "conn-hdx-d15-p1"},
            "color": "#ef4444",
            "stripeColor": "",
            "shielded": False,
            "dashed": False,
            "awg": "20",
            "routing": "orthogonal",
            "waypoints": [],
            "showLabel": None,
            "customLabel": "",
        },
        {
            "id": "wire-3",
            "from": {"type": "pin", "boxId": "box-vpx", "connectorId": "conn-vpx-j8", "pinId": "conn-vpx-j8-p2"},
            "to": {"type": "pin", "boxId": "box-com", "connectorId": "conn-com-d9", "pinId": "conn-com-d9-p1"},
            "color": "#ef4444",
            "stripeColor": "",
            "shielded": False,
            "dashed": False,
            "awg": "20",
            "routing": "orthogonal",
            "waypoints": [],
            "showLabel": None,
            "customLabel": "",
        },
        {
            "id": "wire-4",
            "from": {"type": "pin", "boxId": "box-vpx", "connectorId": "conn-vpx-j1", "pinId": "conn-vpx-j1-p1"},
            "to": {"type": "pin", "boxId": "box-hdx-pfd", "connectorId": "conn-hdx-d15", "pinId": "conn-hdx-d15-p3"},
            "color": "#2563eb",
            "stripeColor": "#94a3b8",
            "shielded": False,
            "dashed": False,
            "awg": "22",
            "routing": "orthogonal",
            "waypoints": [],
            "showLabel": None,
            "customLabel": "",
        },
        {
            "id": "wire-5",
            "from": {"type": "pin", "boxId": "box-vpx", "connectorId": "conn-vpx-j1", "pinId": "conn-vpx-j1-p2"},
            "to": {"type": "pin", "boxId": "box-hdx-pfd", "connectorId": "conn-hdx-d15", "pinId": "conn-hdx-d15-p4"},
            "color": "#16a34a",
            "stripeColor": "",
            "shielded": False,
            "dashed": False,
            "awg": "22",
            "routing": "orthogonal",
            "waypoints": [],
            "showLabel": None,
            "customLabel": "",
        },
        {
            "id": "wire-6",
            "from": {"type": "pin", "boxId": "box-hdx-pfd", "connectorId": "conn-hdx-d15", "pinId": "conn-hdx-d15-p5"},
            "to": {"type": "pin", "boxId": "box-com", "connectorId": "conn-com-d9", "pinId": "conn-com-d9-p3"},
            "color": "#9333ea",
            "stripeColor": "",
            "shielded": True,
            "dashed": False,
            "awg": "22",
            "routing": "orthogonal",
            "waypoints": [],
            "showLabel": None,
            "customLabel": "",
        },
        {
            "id": "wire-7",
            "from": {"type": "pin", "boxId": "box-hdx-pfd", "connectorId": "conn-hdx-d15", "pinId": "conn-hdx-d15-p2"},
            "to": {"type": "termination", "terminationId": "term-gnd"},
            "color": "#1e293b",
            "stripeColor": "",
            "shielded": False,
            "dashed": False,
            "awg": "20",
            "routing": "orthogonal",
            "waypoints": [],
            "showLabel": None,
            "customLabel": "",
        },
        {
            "id": "wire-8",
            "from": {"type": "pin", "boxId": "box-vpx", "connectorId": "conn-vpx-j1", "pinId": "conn-vpx-j1-p3"},
            "to": {"type": "termination", "terminationId": "term-gnd"},
            "color": "#1e293b",
            "stripeColor": "",
            "shielded": False,
            "dashed": False,
            "awg": "22",
            "routing": "orthogonal",
            "waypoints": [],
            "showLabel": None,
            "customLabel": "",
        },
        {
            "id": "wire-9",
            "from": {"type": "pin", "boxId": "box-hdx-pfd", "connectorId": "conn-hdx-svnet", "pinId": "conn-hdx-svnet-p1"},
            "to": {"type": "pin", "boxId": "box-svhub", "connectorId": "conn-svhub-p1", "pinId": "conn-svhub-p1-p1"},
            "color": "#0284c7",
            "stripeColor": "",
            "shielded": False,
            "dashed": False,
            "awg": "22",
            "routing": "orthogonal",
            "waypoints": [],
            "showLabel": None,
            "customLabel": "",
        },
        {
            "id": "wire-10",
            "from": {"type": "pin", "boxId": "box-hdx-pfd", "connectorId": "conn-hdx-svnet", "pinId": "conn-hdx-svnet-p2"},
            "to": {"type": "pin", "boxId": "box-svhub", "connectorId": "conn-svhub-p1", "pinId": "conn-svhub-p1-p2"},
            "color": "#f97316",
            "stripeColor": "",
            "shielded": False,
            "dashed": False,
            "awg": "22",
            "routing": "orthogonal",
            "waypoints": [],
            "showLabel": None,
            "customLabel": "",
        },
        {
            "id": "wire-11",
            "from": {"type": "pin", "boxId": "box-com", "connectorId": "conn-com-ant", "pinId": "conn-com-ant-p1"},
            "to": {"type": "termination", "terminationId": "term-ant"},
            "color": "#334155",
            "stripeColor": "",
            "shielded": True,
            "dashed": False,
            "awg": "coax",
            "routing": "orthogonal",
            "waypoints": [],
            "showLabel": None,
            "customLabel": "",
        },
    ]

    starter_sheet = {
        "id": "page-wiring-starter",
        "name": "Wiring Harness (Starter)",
        "mode": "detailed",
        "showAllWireLabels": True,
        "showAllPinLabels": True,
        "defaultRouting": "orthogonal",
        "boxes": [vpx_box, hdx_box, svhub_box, com_box],
        "terminations": terminations,
        "wires": wires,
        "notes": [
            {
                "id": "note-starter",
                "x": 120,
                "y": 40,
                "text": "Simple Wiring — Drag pins to connect, drop on open canvas to terminate, or add boxes/connectors from the left palette.",
            }
        ],
    }

    system_sheet = {
        "id": "page-system-overview",
        "name": "System Overview",
        "mode": "system",
        "showAllWireLabels": True,
        "showAllPinLabels": True,
        "defaultRouting": "orthogonal",
        "boxes": [
            {
                "id": "sys-vpx",
                "label": "VPX Pro",
                "subtitle": "Power Distribution",
                "x": 140,
                "y": 180,
                "width": 170,
                "height": 110,
                "color": "#0f766e",
                "connectors": [
                    {
                        "id": "sys-vpx-pwr",
                        "label": "12V Bus",
                        "presetId": "system-port",
                        "side": "right",
                        "offset": 0.35,
                        "layout": "single",
                        "hideWireLabels": False,
                        "pins": _make_pins("sys-vpx-pwr", 1, {1: "Main 12V"}),
                    },
                    {
                        "id": "sys-vpx-ser",
                        "label": "Serial",
                        "presetId": "system-port",
                        "side": "right",
                        "offset": 0.72,
                        "layout": "single",
                        "hideWireLabels": False,
                        "pins": _make_pins("sys-vpx-ser", 1, {1: "RS-232"}),
                    },
                ],
            },
            {
                "id": "sys-hdx",
                "label": "HDX1100 PFD",
                "subtitle": "Primary Display",
                "x": 470,
                "y": 140,
                "width": 190,
                "height": 140,
                "color": "#1d4ed8",
                "connectors": [
                    {
                        "id": "sys-hdx-pwr",
                        "label": "Power",
                        "presetId": "system-port",
                        "side": "left",
                        "offset": 0.35,
                        "layout": "single",
                        "hideWireLabels": False,
                        "pins": _make_pins("sys-hdx-pwr", 1, {1: "12V In"}),
                    },
                    {
                        "id": "sys-hdx-ser",
                        "label": "Serial",
                        "presetId": "system-port",
                        "side": "left",
                        "offset": 0.72,
                        "layout": "single",
                        "hideWireLabels": False,
                        "pins": _make_pins("sys-hdx-ser", 1, {1: "RS-232"}),
                    },
                    {
                        "id": "sys-hdx-net",
                        "label": "SV-NET",
                        "presetId": "system-port",
                        "side": "right",
                        "offset": 0.50,
                        "layout": "single",
                        "hideWireLabels": False,
                        "pins": _make_pins("sys-hdx-net", 1, {1: "SkyView Net"}),
                    },
                ],
            },
            {
                "id": "sys-ems",
                "label": "EMS-220",
                "subtitle": "Engine Monitor",
                "x": 810,
                "y": 110,
                "width": 170,
                "height": 100,
                "color": "#7c3aed",
                "connectors": [
                    {
                        "id": "sys-ems-net",
                        "label": "SV-NET",
                        "presetId": "system-port",
                        "side": "left",
                        "offset": 0.50,
                        "layout": "single",
                        "hideWireLabels": False,
                        "pins": _make_pins("sys-ems-net", 1, {1: "SkyView Net"}),
                    }
                ],
            },
            {
                "id": "sys-adahrs",
                "label": "ADAHRS",
                "subtitle": "Attitude & Air Data",
                "x": 810,
                "y": 260,
                "width": 170,
                "height": 100,
                "color": "#0284c7",
                "connectors": [
                    {
                        "id": "sys-adahrs-net",
                        "label": "SV-NET",
                        "presetId": "system-port",
                        "side": "left",
                        "offset": 0.50,
                        "layout": "single",
                        "hideWireLabels": False,
                        "pins": _make_pins("sys-adahrs-net", 1, {1: "SkyView Net"}),
                    }
                ],
            },
        ],
        "terminations": [],
        "wires": [
            {
                "id": "syswire-1",
                "from": {"type": "pin", "boxId": "sys-vpx", "connectorId": "sys-vpx-pwr", "pinId": "sys-vpx-pwr-p1"},
                "to": {"type": "pin", "boxId": "sys-hdx", "connectorId": "sys-hdx-pwr", "pinId": "sys-hdx-pwr-p1"},
                "color": "#ef4444",
                "stripeColor": "",
                "shielded": False,
                "dashed": False,
                "awg": "",
                "routing": "orthogonal",
                "waypoints": [],
                "showLabel": None,
                "customLabel": "",
            },
            {
                "id": "syswire-2",
                "from": {"type": "pin", "boxId": "sys-vpx", "connectorId": "sys-vpx-ser", "pinId": "sys-vpx-ser-p1"},
                "to": {"type": "pin", "boxId": "sys-hdx", "connectorId": "sys-hdx-ser", "pinId": "sys-hdx-ser-p1"},
                "color": "#2563eb",
                "stripeColor": "",
                "shielded": False,
                "dashed": False,
                "awg": "",
                "routing": "orthogonal",
                "waypoints": [],
                "showLabel": None,
                "customLabel": "",
            },
            {
                "id": "syswire-3",
                "from": {"type": "pin", "boxId": "sys-hdx", "connectorId": "sys-hdx-net", "pinId": "sys-hdx-net-p1"},
                "to": {"type": "pin", "boxId": "sys-ems", "connectorId": "sys-ems-net", "pinId": "sys-ems-net-p1"},
                "color": "#0284c7",
                "stripeColor": "",
                "shielded": False,
                "dashed": False,
                "awg": "",
                "routing": "orthogonal",
                "waypoints": [],
                "showLabel": None,
                "customLabel": "",
            },
            {
                "id": "syswire-4",
                "from": {"type": "pin", "boxId": "sys-hdx", "connectorId": "sys-hdx-net", "pinId": "sys-hdx-net-p1"},
                "to": {"type": "pin", "boxId": "sys-adahrs", "connectorId": "sys-adahrs-net", "pinId": "sys-adahrs-net-p1"},
                "color": "#0284c7",
                "stripeColor": "",
                "shielded": False,
                "dashed": False,
                "awg": "",
                "routing": "orthogonal",
                "waypoints": [],
                "showLabel": None,
                "customLabel": "",
            },
        ],
        "notes": [],
    }

    return {
        "version": 1,
        "name": "Sample Wiring Schematic",
        "updatedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
        "pages": [starter_sheet, system_sheet],
    }


def main() -> int:
    out_path = os.path.join(os.path.dirname(__file__), "data", "wiring_project.json")
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    proj = build_starter_project()
    with open(out_path, "w", encoding="utf-8") as fh:
        json.dump(proj, fh, indent=2, ensure_ascii=False)
    print(f"Wrote clean starter project to {out_path} ({len(proj['pages'])} sheets)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
