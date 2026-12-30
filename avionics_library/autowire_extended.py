"""Extended Auto-Wire planners for GRT, AFS EFIS, MGL iEFIS, Kanardia,
uAvionix, Trig, PS Engineering, IFR Navigators, and Experimental Accessories.

Invoked by `avionics_library.autowire.build_autowire_plan()` so every library
system shares the exact same deduplication, wire-group bundling, and idempotency
guarantees.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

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


def _add_bundle(
    builder: Any,
    wires: List[Dict[str, Any]],
    wire_groups: List[Dict[str, Any]],
    summary_items: List[str],
    name: str,
    pairs: Sequence[Tuple[Any, Any, str, Optional[str], Optional[str], str, bool, bool]],
    *,
    shielded: bool = False,
    twisted: bool = False,
    notes: str = "",
) -> int:
    """Helper to add a set of wires + optional multi-conductor wireGroup."""
    indices: List[int] = []
    for pa, pb, lbl, col, stripe, awg, sh_src, sh_dst in pairs:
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
            allow_shared_src=sh_src,
            allow_shared_dst=sh_dst,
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


# =============================================================================
# 1. GRT Avionics (Horizon HXr / 10.1 / Sport EX / Mini G2 / Mini-X / EIS)
# =============================================================================
_GRT_D25_EFIS_IDS = frozenset({"grt-horizon-hxr", "grt-horizon-10-1", "grt-sport-ex", "grt-mini-g2"})
_GRT_ALL_EFIS_IDS = _GRT_D25_EFIS_IDS | {"grt-mini-x"}
_GRT_EIS_IDS = frozenset({"grt-eis-4000", "grt-eis-6000", "grt-remote-eis"})
_GRT_EIS_SHARED = frozenset({"1", "13", "25"})
_GRT_CHT_SLOTS = [("24", "12"), ("22", "10"), ("20", "8"), ("18", "6"), ("16", "4"), ("14", "2")]
_GRT_EGT_SLOTS = [("25", "13"), ("23", "11"), ("21", "9"), ("19", "7"), ("17", "5"), ("15", "3")]


def _grt_serial_slots(du: Any) -> List[Tuple[int, str, str, str]]:
    """Return list of (port_num, conn_id, rx_pin, tx_pin) for a GRT EFIS."""
    if du.comp_id == "grt-mini-x":
        return [(1, "conn-a", "6", "5"), (2, "conn-a", "2", "1")]
    slots = [
        (1, "conn-a", "20", "2"),
        (2, "conn-a", "19", "4"),
        (3, "conn-a", "23", "25"),
        (4, "conn-a", "21", "5"),
        (5, "conn-a", "22", "3"),
        (6, "conn-a", "24", "1"),
    ]
    if du.comp_id in ("grt-horizon-hxr", "grt-horizon-10-1"):
        slots.extend([(7, "conn-b", "23", "22"), (8, "conn-b", "7", "6")])
    if du.comp_id == "grt-horizon-10-1":
        slots.extend([(9, "conn-a", "7", "6"), (10, "conn-a", "9", "8"), (11, "conn-a", "11", "10"), (12, "conn-a", "13", "12")])
    return slots


def _grt_gnd_pin(du: Any) -> Any:
    return du.pin("conn-a", "7" if du.comp_id == "grt-mini-x" else "17")


def plan_grt_avionics(
    builder: Any,
    rboxes: List[Any],
    *,
    include_dedicated: bool,
    include_serial: bool,
    include_ethernet: bool,
    include_sensors: bool,
) -> None:
    dus = [b for b in rboxes if b.comp_id in _GRT_ALL_EFIS_IDS]
    ahrs_list = [b for b in rboxes if b.comp_id == "grt-adaptive-ahrs"]
    eis_list = [b for b in rboxes if b.comp_id in _GRT_EIS_IDS]
    mags = [b for b in rboxes if b.comp_id == "grt-magnetometer"]
    oats = [b for b in rboxes if b.comp_id == "grt-oat-probe"]
    servos = [b for b in rboxes if b.comp_id == "grt-ap-servo"]
    safeflys = [b for b in rboxes if b.comp_id == "grt-safe-fly-gps"]
    arinc_mods = [b for b in rboxes if b.comp_id == "grt-arinc-429"]
    can_adaps = [b for b in rboxes if b.comp_id == "grt-can-adapter"]
    combiners = [b for b in rboxes if b.comp_id == "grt-serial-combiner"]
    rads = [b for b in rboxes if b.comp_id == "grt-remote-air-data"]
    bats = [b for b in rboxes if b.comp_id == "grt-battery-backup"]
    flaps = [b for b in rboxes if b.comp_id == "grt-flap-trim-sensor"]
    vpx_units = [b for b in rboxes if b.comp_id in ("vp-x-pro", "vp-x-sport")]

    if not any([dus, ahrs_list, eis_list, mags, oats, servos, safeflys, arinc_mods, can_adaps, combiners, rads, bats, flaps]):
        return

    du1 = dus[0] if dus else None
    du2 = dus[1] if len(dus) >= 2 else None

    def _alloc_grt_port(du: Any, preferred: Sequence[int]) -> Optional[Tuple[int, str, str, str]]:
        by_num = {s[0]: s for s in _grt_serial_slots(du)}
        order = list(preferred) + [s[0] for s in _grt_serial_slots(du) if s[0] not in preferred]
        for pnum in order:
            slot = by_num.get(pnum)
            if slot is None:
                continue
            _, cid, rxp, txp = slot
            if builder.is_pin_free(du.pin(cid, rxp)) and builder.is_pin_free(du.pin(cid, txp)):
                return slot
        return None

    # --- GRT Dedicated ---
    if include_dedicated:
        ded_w: List[Dict[str, Any]] = []
        ded_g: List[Dict[str, Any]] = []
        ded_s: List[str] = []

        # Magnetometer -> Adaptive AHRS > EFIS w/ internal AHRS
        if mags:
            mag = mags[0]
            if ahrs_list:
                ahrs = ahrs_list[0]
                _add_bundle(
                    builder, ded_w, ded_g, ded_s, f"{mag.label} ↔ {ahrs.label}",
                    [
                        (mag.pin("mag-d9", "1"), ahrs.pin("conn-a", "14"), "Mag GND", COLOR_BLACK, "", "22", False, True),
                        (mag.pin("mag-d9", "5"), ahrs.pin("conn-a", "22"), "Mag +4.3V", COLOR_WHITE, COLOR_RED, "22", False, False),
                        (mag.pin("mag-d9", "9"), ahrs.pin("conn-a", "8"), "Mag Ser Out", COLOR_WHITE, COLOR_BROWN, "22", True, False),
                    ],
                    twisted=True, notes="GRT Digital Magnetometer to Adaptive AHRS",
                )
            else:
                for host in dus:
                    if host.comp_id == "grt-horizon-10-1":
                        pairs = [
                            (mag.pin("mag-d9", "1"), host.pin("conn-b", "13"), "Mag GND", COLOR_BLACK, "", "22", False, True),
                            (mag.pin("mag-d9", "5"), host.pin("conn-b", "12"), "Mag +4.3V", COLOR_WHITE, COLOR_RED, "22", False, False),
                            (mag.pin("mag-d9", "9"), host.pin("conn-b", "10"), "Mag Ser Out", COLOR_WHITE, COLOR_BROWN, "22", True, False),
                        ]
                    elif host.comp_id == "grt-sport-ex":
                        pairs = [
                            (mag.pin("mag-d9", "1"), host.pin("conn-a", "12"), "Mag GND", COLOR_BLACK, "", "22", False, True),
                            (mag.pin("mag-d9", "5"), host.pin("conn-a", "11"), "Mag +4.3V", COLOR_WHITE, COLOR_RED, "22", False, False),
                            (mag.pin("mag-d9", "9"), host.pin("conn-a", "13"), "Mag Ser Out", COLOR_WHITE, COLOR_BROWN, "22", True, False),
                        ]
                    elif host.comp_id == "grt-mini-g2":
                        pairs = [
                            (mag.pin("mag-d9", "1"), host.pin("conn-a", "17"), "Mag GND", COLOR_BLACK, "", "22", False, True),
                            (mag.pin("mag-d9", "5"), host.pin("conn-a", "11"), "Mag +4.3V", COLOR_WHITE, COLOR_RED, "22", False, False),
                            (mag.pin("mag-d9", "9"), host.pin("conn-a", "13"), "Mag Ser Out", COLOR_WHITE, COLOR_BROWN, "22", True, False),
                        ]
                    elif host.comp_id == "grt-mini-x":
                        pairs = [
                            (mag.pin("mag-d9", "1"), host.pin("conn-a", "12"), "Mag GND", COLOR_BLACK, "", "22", False, True),
                            (mag.pin("mag-d9", "5"), host.pin("conn-a", "11"), "Mag +4.3V", COLOR_WHITE, COLOR_RED, "22", False, False),
                            (mag.pin("mag-d9", "8"), host.pin("conn-a", "9"), "Mag Aux", COLOR_WHITE, "", "22", False, False),
                            (mag.pin("mag-d9", "9"), host.pin("conn-a", "10"), "Mag Ser Out", COLOR_WHITE, COLOR_BROWN, "22", True, False),
                        ]
                    else:
                        continue
                    _add_bundle(builder, ded_w, ded_g, ded_s, f"{mag.label} ↔ {host.label}", pairs, twisted=True, notes="GRT Magnetometer to internal AHRS")
                    break
            if rads:
                _add_bundle(
                    builder, ded_w, ded_g, ded_s, f"{mag.label} → {rads[0].label}",
                    [(mag.pin("mag-d9", "9"), rads[0].pin("rad-d9", "8"), "Mag Ser Out", COLOR_PURPLE, "", "22", True, False)],
                    notes="GRT Magnetometer serial pass-through to Remote Air Data",
                )

        # OAT Probe -> Adaptive AHRS > EIS > EFIS
        if oats:
            oat = oats[0]
            oat_target = None
            if ahrs_list:
                oat_target = (ahrs_list[0], "conn-a", "10", "13")
            elif eis_list:
                oat_target = (eis_list[0], "conn-a", "22", "1")
            elif du1:
                if du1.comp_id == "grt-horizon-10-1":
                    oat_target = (du1, "conn-b", "9", "13")
                elif du1.comp_id in ("grt-sport-ex", "grt-mini-g2"):
                    oat_target = (du1, "conn-a", "10", "17")
                elif du1.comp_id == "grt-mini-x":
                    oat_target = (du1, "conn-a", "15", "7")
            if oat_target:
                tb, tc, p_in, p_gnd = oat_target
                _add_bundle(
                    builder, ded_w, ded_g, ded_s, f"{oat.label} ↔ {tb.label}",
                    [
                        (oat.pin("oat-leads", "1"), tb.pin(tc, p_in), "OAT Signal", COLOR_GRAY, "", "22", False, False),
                        (oat.pin("oat-leads", "2"), tb.pin(tc, p_gnd), "OAT GND", COLOR_BLACK, "", "22", False, True),
                    ],
                    twisted=True, notes="GRT OAT probe",
                )

        # Backup Battery
        if bats:
            bat = bats[0]
            if du1 and du1.comp_id in _GRT_D25_EFIS_IDS:
                _add_bundle(
                    builder, ded_w, ded_g, ded_s, f"{bat.label} → {du1.label} Backup Pwr",
                    [
                        (bat.pin("batt-d9", "6"), du1.pin("conn-a", "15"), "Backup Pwr B", COLOR_RED, COLOR_BLUE, "18", True, False),
                        (bat.pin("batt-d9", "5"), _grt_gnd_pin(du1), "Backup GND", COLOR_BLACK, "", "18", True, True),
                    ],
                    notes="GRT Backup Battery to EFIS Secondary Power (install REQUIRED 15A inline fuse on pin 6/7/8!)",
                )
                builder.add_advisory(
                    "info",
                    f"GRT Backup Battery '{bat.label}': install the required 15A inline fuse on output pins 6/7/8 before feeding EFIS Secondary Power.",
                )
            if ahrs_list:
                _add_bundle(
                    builder, ded_w, ded_g, ded_s, f"{bat.label} → {ahrs_list[0].label} Pwr B",
                    [(bat.pin("batt-d9", "6"), ahrs_list[0].pin("conn-a", "24"), "AHRS1 Pwr B", COLOR_RED, COLOR_BLUE, "20", True, False)],
                    notes="GRT Backup Battery to Adaptive AHRS Power B",
                )
            if eis_list:
                _add_bundle(
                    builder, ded_w, ded_g, ded_s, f"{bat.label} Mon → {eis_list[0].label}",
                    [(bat.pin("batt-d9", "4"), eis_list[0].pin("conn-a", "16"), "Charge Monitor", COLOR_YELLOW, "", "22", False, False)],
                    notes="GRT Backup Battery charge monitor to EIS Aux 6",
                )

        # Flap / Trim Position Sensor
        if flaps and du1:
            flap = flaps[0]
            a_conn, a_pin = ("conn-a", "16") if du1.comp_id == "grt-mini-g2" else ("conn-b", "21")
            if du1.pin(a_conn, a_pin) is not None:
                _add_bundle(
                    builder, ded_w, ded_g, ded_s, f"{flap.label} → {du1.label}",
                    [
                        (flap.pin("pos-3w", "1"), du1.pin(a_conn, a_pin), "Pos Sense +", COLOR_GREEN, "", "22", False, True),
                        (flap.pin("pos-3w", "2"), du1.pin(a_conn, a_pin), "Pos Wiper", COLOR_ORANGE, "", "22", False, True),
                        (flap.pin("pos-3w", "3"), _grt_gnd_pin(du1), "Pos GND", COLOR_BLUE, "", "22", False, True),
                    ],
                    notes="GRT Flap/Trim sensor (tie Green+Orange to Analog 1 IN; enable Pull-Up Resistor in EFIS setup)",
                )

        # Mixed VP-X Primary EFIS Power -> Primary GRT EFIS
        if vpx_units and du1 and not any(b.comp_id.startswith(("dynon-sv-hdx", "g3x-gdu-", "axis-gdu-")) for b in rboxes):
            pwr_pin = du1.pin("conn-a", "8" if du1.comp_id == "grt-mini-x" else "14")
            _add_bundle(
                builder, ded_w, ded_g, ded_s, f"{vpx_units[0].label} Primary Pwr → {du1.label}",
                [(vpx_units[0].pin("j12", "9"), pwr_pin, "Primary EFIS Pwr", COLOR_WHITE, "", "20", False, False)],
                notes="VP-X J12-9 (5A ALWAYS ON) to primary GRT EFIS",
            )

        builder.commit_group(
            group_id="grp-grt-dedicated",
            category="dedicated",
            title=f"GRT Dedicated Interconnects ({len(ded_s)} links)",
            subtitle="Magnetometer, OAT probe, backup battery & position sensors",
            summary=", ".join(ded_s[:5]),
            wires=ded_w,
            wire_groups=ded_g,
        )

    # --- GRT Serial ---
    if include_serial and du1:
        ser_w: List[Dict[str, Any]] = []
        ser_g: List[Dict[str, Any]] = []
        ser_s: List[str] = []

        # Adaptive AHRS (Ser 2 default; Dual AHRS / Dual DU supported)
        if ahrs_list:
            ahrs1 = ahrs_list[0]
            if builder.is_pin_free(ahrs1.pin("conn-a", "1")):
                slot = _alloc_grt_port(du1, [2, 1, 6])
                if slot:
                    pnum, cid, rxp, txp = slot
                    _add_bundle(
                        builder, ser_w, ser_g, ser_s, f"{ahrs1.label} ↔ {du1.label} Ser {pnum}",
                        [
                            (ahrs1.pin("conn-a", "1"), du1.pin(cid, rxp), "AHRS1 Out→RX", COLOR_YELLOW, "", "22", False, False),
                            (du1.pin(cid, txp), ahrs1.pin("conn-a", "5"), "EFIS TX→AHRS1", COLOR_BROWN, "", "22", False, False),
                            (ahrs1.pin("conn-a", "13"), _grt_gnd_pin(du1), "Signal GND", COLOR_BLACK, "", "22", True, True),
                        ],
                        twisted=True, notes="GRT Adaptive AHRS 1 to Primary EFIS Serial 2",
                    )
            if du2 and builder.is_pin_free(ahrs1.pin("conn-a", "3")):
                slot2 = _alloc_grt_port(du2, [6, 2] if len(ahrs_list) >= 2 else [2, 6])
                if slot2:
                    pnum2, cid2, rxp2, _ = slot2
                    _add_bundle(
                        builder, ser_w, ser_g, ser_s, f"{ahrs1.label} Out 2 → {du2.label} Ser {pnum2}",
                        [(ahrs1.pin("conn-a", "3"), du2.pin(cid2, rxp2), "AHRS1 Out2→RX", COLOR_YELLOW, COLOR_GRAY, "22", False, False)],
                        notes="GRT Adaptive AHRS 1 secondary output to 2nd Display",
                    )
            if len(ahrs_list) >= 2:
                ahrs2 = ahrs_list[1]
                target_du = du2 or du1
                if builder.is_pin_free(ahrs2.pin("conn-a", "1")):
                    slot_a2 = _alloc_grt_port(target_du, [2, 6] if du2 else [6, 1])
                    if slot_a2:
                        pnum, cid, rxp, txp = slot_a2
                        _add_bundle(
                            builder, ser_w, ser_g, ser_s, f"{ahrs2.label} ↔ {target_du.label} Ser {pnum}",
                            [
                                (ahrs2.pin("conn-a", "1"), target_du.pin(cid, rxp), "AHRS2 Out→RX", COLOR_YELLOW, "", "22", False, False),
                                (target_du.pin(cid, txp), ahrs2.pin("conn-a", "5"), "EFIS TX→AHRS2", COLOR_BROWN, "", "22", False, False),
                            ],
                            twisted=True, notes="GRT Adaptive AHRS 2",
                        )

        # EIS 4000 / 6000 / Remote EIS (Ser 4 default, 9600 baud)
        if eis_list:
            eis = eis_list[0]
            if builder.is_pin_free(eis.pin("conn-a", "11")):
                slot = _alloc_grt_port(du1, [4, 1, 6])
                if slot:
                    pnum, cid, rxp, txp = slot
                    _add_bundle(
                        builder, ser_w, ser_g, ser_s, f"{eis.label} ↔ {du1.label} Ser {pnum}",
                        [
                            (eis.pin("conn-a", "11"), du1.pin(cid, rxp), "EIS Out→RX", COLOR_GREEN, COLOR_BLACK, "22", True, False),
                            (du1.pin(cid, txp), eis.pin("conn-a", "10"), "EFIS TX→EIS In", COLOR_YELLOW, COLOR_WHITE, "22", False, False),
                        ],
                        twisted=True, notes="GRT EIS 9600-baud serial link to EFIS Serial 4",
                    )

        # Safe-Fly 2020 GPS (Ser 5 default, 115200 baud)
        if safeflys:
            gps = safeflys[0]
            if builder.is_pin_free(gps.pin("gps-d25", "10")):
                slot = _alloc_grt_port(du1, [5, 1, 6, 7])
                if slot:
                    pnum, cid, rxp, txp = slot
                    _add_bundle(
                        builder, ser_w, ser_g, ser_s, f"{gps.label} ↔ {du1.label} Ser {pnum}",
                        [
                            (gps.pin("gps-d25", "10"), du1.pin(cid, rxp), "GPS Out→RX", COLOR_WHITE, COLOR_BLUE, "22", False, False),
                            (du1.pin(cid, txp), gps.pin("gps-d25", "11"), "EFIS TX→GPS In", COLOR_WHITE, COLOR_GREEN, "22", False, False),
                            (gps.pin("gps-d25", "13"), _grt_gnd_pin(du1), "GPS GND", COLOR_BLACK, "", "22", True, True),
                        ],
                        shielded=True, twisted=True, notes="Safe-Fly 2020 GPS (115,200 baud 'Safe-Fly GPS and SPC')",
                    )

        # AP Servos multiplexed onto ONE EFIS serial port (Ser 3 default)
        if servos:
            unwired_servos = [s for s in servos if builder.is_pin_free(s.pin("servo-d9", "8"))]
            if unwired_servos:
                slot = _alloc_grt_port(du1, [3, 5, 1, 6, 2])
                if slot:
                    pnum, cid, rxp, txp = slot
                    for idx, srv in enumerate(unwired_servos, start=1):
                        _add_bundle(
                            builder, ser_w, ser_g, ser_s, f"{srv.label} #{idx} ↔ {du1.label} Ser {pnum}",
                            [
                                (srv.pin("servo-d9", "8"), du1.pin(cid, rxp), "AP Mplex Out→RX", COLOR_GREEN, "", "22", False, True),
                                (du1.pin(cid, txp), srv.pin("servo-d9", "2"), "AP TX→Servo In", COLOR_WHITE, "", "22", True, False),
                            ],
                            twisted=True, notes="GRT Autopilot Servo multiplexed serial bus (Pitch & Roll share 1 port)",
                        )
                    builder.add_advisory(
                        "info",
                        "GRT Autopilot Servos: install a required panel AP Power/Disable switch on servo Pin 1 and momentary Engage/Disengage switch on Pin 5.",
                    )

        # External ARINC 429 Module, CAN Adapter, Serial Combiner, Remote Air Data, Mixed VP-X
        for arinc in arinc_mods:
            if builder.is_pin_free(arinc.pin("efis-d9", "4")):
                slot = _alloc_grt_port(du1, [1, 6, 7, 8, 9])
                if slot:
                    pnum, cid, rxp, txp = slot
                    _add_bundle(
                        builder, ser_w, ser_g, ser_s, f"{arinc.label} ↔ {du1.label} Ser {pnum}",
                        [
                            (arinc.pin("efis-d9", "4"), du1.pin(cid, rxp), "ARINC Out→RX", COLOR_BROWN, "", "22", False, False),
                            (du1.pin(cid, txp), arinc.pin("efis-d9", "3"), "EFIS TX→ARINC", COLOR_YELLOW, "", "22", False, False),
                            (arinc.pin("efis-d9", "1"), _grt_gnd_pin(du1), "ARINC GND", COLOR_BLACK, "", "22", True, True),
                        ],
                        twisted=True, notes="GRT External ARINC 429 Module serial link",
                    )

        for can_ad in can_adaps:
            if builder.is_pin_free(can_ad.pin("efis-d9", "4")):
                slot = _alloc_grt_port(du1, [1, 6, 7, 8, 9])
                if slot:
                    pnum, cid, rxp, txp = slot
                    _add_bundle(
                        builder, ser_w, ser_g, ser_s, f"{can_ad.label} ↔ {du1.label} Ser {pnum}",
                        [
                            (can_ad.pin("efis-d9", "4"), du1.pin(cid, rxp), "CAN Adap Out→RX", COLOR_WHITE, "", "22", False, False),
                            (du1.pin(cid, txp), can_ad.pin("efis-d9", "3"), "EFIS TX→CAN", COLOR_BLUE, "", "22", False, False),
                            (can_ad.pin("efis-d9", "1"), _grt_gnd_pin(du1), "Signal GND", COLOR_BLACK, "", "22", True, True),
                        ],
                        twisted=True, notes="GRT CAN Bus Adapter (115,200 baud 'GRT Remote CAN')",
                    )

        for comb in combiners:
            if builder.is_pin_free(comb.pin("comb-d25", "10")):
                slot = _alloc_grt_port(du1, [1, 6, 7, 8, 9])
                if slot:
                    pnum, cid, rxp, txp = slot
                    _add_bundle(
                        builder, ser_w, ser_g, ser_s, f"{comb.label} ↔ {du1.label} Ser {pnum}",
                        [
                            (comb.pin("comb-d25", "10"), du1.pin(cid, rxp), "Comb Out→RX", COLOR_WHITE, "", "22", False, False),
                            (du1.pin(cid, txp), comb.pin("comb-d25", "11"), "EFIS TX→Comb", COLOR_BLUE, "", "22", False, False),
                            (comb.pin("comb-d25", "13"), _grt_gnd_pin(du1), "Signal GND", COLOR_BLACK, "", "22", True, True),
                        ],
                        twisted=True, notes="GRT Serial Combiner (115,200 baud)",
                    )

        for rad in rads:
            if builder.is_pin_free(rad.pin("rad-d9", "9")):
                slot = _alloc_grt_port(du1, [1, 6, 7, 8, 9])
                if slot:
                    pnum, cid, rxp, _ = slot
                    _add_bundle(
                        builder, ser_w, ser_g, ser_s, f"{rad.label} → {du1.label} Ser {pnum}",
                        [
                            (rad.pin("rad-d9", "9"), du1.pin(cid, rxp), "Air Data Out→RX", COLOR_ORANGE, "", "22", False, False),
                            (rad.pin("rad-d9", "1"), _grt_gnd_pin(du1), "Signal GND", COLOR_BLACK, "", "22", True, True),
                        ],
                        twisted=True, notes="GRT Remote Air Data Module (19,200 baud)",
                    )

        # Mixed VP-X RS-232 -> GRT EFIS
        if vpx_units and not any(b.comp_id.startswith(("dynon-sv-hdx", "g3x-gdu-", "axis-gdu-")) for b in rboxes):
            vpx = vpx_units[0]
            if builder.is_pin_free(vpx.pin("j1", "20")):
                slot = _alloc_grt_port(du1, [1, 6, 7, 8, 9])
                if slot:
                    pnum, cid, rxp, txp = slot
                    _add_bundle(
                        builder, ser_w, ser_g, ser_s, f"{vpx.label} ↔ {du1.label} Ser {pnum}",
                        [
                            (vpx.pin("j1", "20"), du1.pin(cid, rxp), "VP-X TX→RX", COLOR_WHITE, COLOR_GREEN, "24", False, False),
                            (du1.pin(cid, txp), vpx.pin("j1", "22"), "EFIS TX→VP-X", COLOR_WHITE, COLOR_BLUE, "24", False, False),
                            (vpx.pin("j1", "21"), _grt_gnd_pin(du1), "VP-X GND", COLOR_WHITE, COLOR_ORANGE, "24", True, True),
                        ],
                        shielded=True, twisted=True, notes="Vertical Power VP-X RS-232 (57,600 bps) to GRT EFIS",
                    )

        # Non-Ethernet Dual-Display Serial Inter-Display Link
        if du2 and not (du1.comp_id in ("grt-horizon-hxr", "grt-horizon-10-1") and du2.comp_id in ("grt-horizon-hxr", "grt-horizon-10-1")):
            already_linked = any(
                any(k[0] == du1.box_id for k in edge) and any(k[0] == du2.box_id for k in edge)
                for edge in builder.existing_edges
            )
            if not already_linked:
                s1 = _alloc_grt_port(du1, [1, 6, 7, 8])
                s2 = _alloc_grt_port(du2, [1, 6, 7, 8])
                if s1 and s2:
                    _add_bundle(
                        builder, ser_w, ser_g, ser_s, f"Inter-Display: {du1.label} ↔ {du2.label}",
                        [
                            (du1.pin(s1[1], s1[3]), du2.pin(s2[1], s2[2]), "DU1 TX→DU2 RX", COLOR_WHITE, "", "22", False, False),
                            (du2.pin(s2[1], s2[3]), du1.pin(s1[1], s1[2]), "DU2 TX→DU1 RX", COLOR_BLUE, "", "22", False, False),
                        ],
                        twisted=True, notes="GRT RS-232 Serial Inter-Display Link (19,200/115,200 baud)",
                    )

        builder.commit_group(
            group_id="grp-grt-serial",
            category="serial",
            title=f"GRT Avionics RS-232 Links ({len(ser_s)} ports)",
            subtitle="AHRS, EIS, Safe-Fly GPS, multiplexed AP Servos & modules",
            summary=", ".join(ser_s[:5]),
            wires=ser_w,
            wire_groups=ser_g,
        )

    # --- GRT Dual-Display Ethernet ---
    if include_ethernet:
        eth_dus = [d for d in dus if d.comp_id in ("grt-horizon-hxr", "grt-horizon-10-1")]
        if len(eth_dus) == 2:
            ew: List[Dict[str, Any]] = []
            idx = builder.add_wire(
                ew,
                eth_dus[0].pin("ethernet", "1"),
                eth_dus[1].pin("ethernet", "1"),
                label="Ethernet Sync",
                color=COLOR_BLUE,
                awg="24",
                shielded=True,
                notes="GRT Horizon RJ-45 Ethernet Inter-Display Link",
            )
            if idx is not None:
                builder.commit_group(
                    group_id="grp-grt-ethernet",
                    category="ethernet",
                    title="GRT Horizon Ethernet Inter-Display Link",
                    subtitle="Direct RJ-45 high-speed display sync",
                    summary=f"{eth_dus[0].label} ↔ {eth_dus[1].label}",
                    wires=ew,
                )
        elif len(eth_dus) >= 3:
            builder.add_advisory("info", f"{len(eth_dus)} GRT Horizon displays detected: connect Ethernet ports via an external Ethernet hub/switch.")

    # --- GRT Engine Sensor Packs & Individual Sensors -> EIS 4000/6000/Remote EIS ---
    if include_sensors and eis_list:
        eis = eis_list[0]
        sw: List[Dict[str, Any]] = []
        sg: List[Dict[str, Any]] = []
        ss: List[str] = []

        def _grt_eis_pairs(name: str, sbox: Any, scid: str, ecid: str, mapping: Sequence[Tuple[str, str, str]], notes: str = "") -> None:
            pairs = [
                (sbox.pin(scid, sp), eis.pin(ecid, dp), lbl, None, None, "22", False, ecid == "conn-a" and dp in _GRT_EIS_SHARED)
                for sp, dp, lbl in mapping
            ]
            _add_bundle(builder, sw, sg, ss, name, pairs, twisted=True, notes=notes)

        def _grt_tc(sbox: Any, scid: str, slots: Sequence[Tuple[str, str]], prefix: str, count: int) -> None:
            for c in range(count):
                dp, dm = slots[c]
                _grt_eis_pairs(
                    f"{prefix} {c + 1} → {eis.label}", sbox, scid, "conn-b",
                    [(str(c * 2 + 1), dp, f"{prefix} {c + 1}+"), (str(c * 2 + 2), dm, f"{prefix} {c + 1}-")],
                    notes=f"GRT {prefix} {c + 1} thermocouple to EIS Conn B",
                )

        for box in rboxes:
            cid = box.comp_id
            if cid in ("grt-pack-4cyl", "grt-pack-6cyl"):
                if cid == "grt-pack-6cyl" and eis.comp_id == "grt-eis-4000":
                    builder.add_advisory("warning", f"'{box.label}' (6-cylinder) requires EIS 6000 — EIS 4000 supports 4 cylinders only.")
                cyls = 6 if cid == "grt-pack-6cyl" else 4
                _grt_eis_pairs(
                    f"{box.label} Pressures & Flow → {eis.label}", box, "pressures-flow", "conn-a",
                    [("1", "18", "Oil Press"), ("2", "1", "Oil P GND"), ("3", "21", "Fuel Press"), ("4", "1", "Fuel P GND"),
                     ("5", "13", "MAP +12V"), ("6", "23", "MAP Sig"), ("7", "1", "MAP GND"),
                     ("8", "13", "FF +12V"), ("9", "14", "Fuel Flow"), ("10", "1", "FF GND")],
                    notes="GRT EIS pressures & fuel flow",
                )
                _grt_eis_pairs(
                    f"{box.label} Temps/Amps/RPM → {eis.label}", box, "temps-amps-rpm", "conn-a",
                    [("1", "15", "Oil Temp"), ("2", "1", "Oil T GND"), ("3", "25", "Hall +4.8V"), ("4", "20", "Amps Sig"),
                     ("5", "1", "Hall GND"), ("6", "12", "Tach 1"), ("7", "24", "Tach 2"),
                     ("8", "9", "Fuel Qty L"), ("9", "17", "Fuel Qty R"), ("10", "25", "Fuel +4.8V"), ("11", "1", "Fuel GND")],
                    notes="GRT EIS temps, Hall current, tach & fuel quantity",
                )
                _grt_tc(box, "cht-probes", _GRT_CHT_SLOTS, "CHT", cyls)
                _grt_tc(box, "egt-probes", _GRT_EGT_SLOTS, "EGT", cyls)
            elif cid == "grt-pack-rotax912":
                _grt_eis_pairs(
                    f"{box.label} Pressures & Flow → {eis.label}", box, "pressures-flow", "conn-a",
                    [("1", "25", "912 OP +4.8V"), ("2", "18", "912 Oil P"), ("3", "21", "Fuel Press"), ("4", "1", "Fuel P GND"),
                     ("5", "13", "MAP +12V"), ("6", "23", "MAP Sig"), ("7", "1", "MAP GND"),
                     ("8", "13", "FF +12V"), ("9", "14", "Fuel Flow"), ("10", "1", "FF GND")],
                    notes="GRT Rotax 912 pressures & flow",
                )
                _grt_eis_pairs(
                    f"{box.label} Temps/Amps/RPM → {eis.label}", box, "temps-amps-rpm", "conn-a",
                    [("1", "15", "Oil Temp"), ("2", "1", "Oil T GND"), ("3", "19", "Coolant T"), ("4", "1", "Clnt GND"),
                     ("5", "25", "Hall +4.8V"), ("6", "20", "Amps Sig"), ("7", "1", "Hall GND"), ("8", "12", "912 Tach"), ("9", "1", "Tach GND")],
                    notes="GRT Rotax 912 temps, Hall current & tach",
                )
                _grt_tc(box, "cht-probes", _GRT_CHT_SLOTS, "CHT", 2)
                _grt_tc(box, "egt-probes", _GRT_EGT_SLOTS, "EGT", 4)
            elif cid == "grt-sensor-oil-press":
                _grt_eis_pairs(f"{box.label} → {eis.label}", box, "oilp-2w", "conn-a", [("1", "18", "Oil Press"), ("2", "1", "GND")])
            elif cid == "grt-sensor-fuel-press":
                _grt_eis_pairs(f"{box.label} → {eis.label}", box, "fuelp-3w", "conn-a", [("1", "25", "+4.8V"), ("2", "21", "Fuel Press"), ("3", "1", "GND")])
            elif cid == "grt-sensor-map":
                _grt_eis_pairs(f"{box.label} → {eis.label}", box, "map-d9", "conn-a", [("1", "13", "MAP +12V"), ("4", "23", "MAP Sig"), ("5", "1", "GND")])
            elif cid == "grt-sensor-oil-temp":
                _grt_eis_pairs(f"{box.label} → {eis.label}", box, "oilt-2w", "conn-a", [("1", "15", "Oil Temp"), ("2", "1", "GND")])
            elif cid == "grt-sensor-fuel-flow":
                _grt_eis_pairs(f"{box.label} → {eis.label}", box, "ff-3w", "conn-a", [("1", "13", "FF +12V"), ("2", "14", "Fuel Flow"), ("3", "1", "GND")])
            elif cid == "grt-sensor-ammeter-shunt":
                _grt_eis_pairs(f"{box.label} → {eis.label}", box, "hall-3w", "conn-a", [("1", "25", "Hall +4.8V"), ("2", "20", "Amps Sig"), ("3", "1", "GND")])
            elif cid == "grt-sensor-carb-temp":
                _grt_eis_pairs(f"{box.label} → {eis.label}", box, "carb-2w", "conn-a", [("1", "6", "Carb Temp"), ("2", "1", "GND")])
            elif cid == "grt-sensor-fuel-level":
                _grt_eis_pairs(f"{box.label} → {eis.label}", box, "fuel-qty", "conn-a", [("1", "9", "Fuel L"), ("2", "17", "Fuel R"), ("3", "25", "+4.8V"), ("4", "1", "GND L"), ("5", "1", "GND R")])
            elif cid == "grt-sensor-tach-pickup":
                _grt_eis_pairs(f"{box.label} → {eis.label}", box, "tach-3w", "conn-a", [("1", "12", "Tach 1"), ("2", "24", "Tach 2"), ("3", "1", "GND")])
            elif cid == "grt-sensor-cht-probe" and builder.is_pin_free(box.pin("tc-j", "1")):
                for idx, (dp, dm) in enumerate(_GRT_CHT_SLOTS, start=1):
                    if builder.is_pin_free(eis.pin("conn-b", dp)):
                        _grt_eis_pairs(f"{box.label} (CHT {idx}) → {eis.label}", box, "tc-j", "conn-b", [("1", dp, f"CHT {idx}+"), ("2", dm, f"CHT {idx}-")])
                        break
            elif cid == "grt-sensor-egt-probe" and builder.is_pin_free(box.pin("tc-k", "1")):
                for idx, (dp, dm) in enumerate(_GRT_EGT_SLOTS, start=1):
                    if builder.is_pin_free(eis.pin("conn-b", dp)):
                        _grt_eis_pairs(f"{box.label} (EGT {idx}) → {eis.label}", box, "tc-k", "conn-b", [("1", dp, f"EGT {idx}+"), ("2", dm, f"EGT {idx}-")])
                        break

        builder.commit_group(
            group_id="grp-grt-sensors",
            category="sensors",
            title=f"GRT EIS Engine Sensors ({len(ss)} bundles)",
            subtitle="Pressures, temps, fuel flow, Hall current, tach & CHT/EGT thermocouples",
            summary=", ".join(ss[:6]),
            wires=sw,
            wire_groups=sg,
        )


# =============================================================================
# 2. Advanced Flight Systems EFIS (AF-6600 / AF-5600 / AF-5000 + SV-NET + Packs)
# =============================================================================
_AFS_EFIS_IDS = frozenset({"afsefis-af6600", "afsefis-af5600-5500-5400", "afsefis-af5000-int-ems"})
_AFS_EMS_SHARED = frozenset({"3", "5", "13", "15", "16", "17", "18", "30"})


def plan_afs_efis(
    builder: Any,
    rboxes: List[Any],
    *,
    has_acm: bool,
    include_svnet: bool,
    include_dedicated: bool,
    include_serial: bool,
    include_ethernet: bool,
    include_sensors: bool,
) -> None:
    afs_dus = [b for b in rboxes if b.comp_id in _AFS_EFIS_IDS]
    acm = next((b for b in rboxes if b.comp_id in ("acm-ecb", "acm-fused")), None)
    ems220 = next((b for b in rboxes if b.comp_id in ("afsefis-sv-ems-220", "dynon-sv-ems-220")), None)
    ems221 = next((b for b in rboxes if b.comp_id in ("afsefis-sv-ems-221", "dynon-sv-ems-221")), None)
    afs_ems220 = next((b for b in rboxes if b.comp_id == "afsefis-sv-ems-220"), None)
    afs_ems221 = next((b for b in rboxes if b.comp_id == "afsefis-sv-ems-221"), None)

    # Mandatory local SV-NET Pin 5 <-> Pin 7 jumper on AFS SV-EMS-220/221
    if include_svnet and (afs_ems220 or afs_ems221):
        jw: List[Dict[str, Any]] = []
        for ems in [e for e in (afs_ems220, afs_ems221) if e is not None]:
            builder.add_wire(
                jw, ems.pin("sv-net", "5"), ems.pin("sv-net", "7"),
                label="EMS Aux +8V Jumper", color=COLOR_ORANGE, awg="22",
                notes="Mandatory AFS SV-EMS local jumper Pin 5 <-> Pin 7 for +8V Fuel Flow / Hall Amp power",
                allow_shared_src=True, allow_shared_dst=True,
            )
        if jw:
            builder.commit_group(
                group_id="grp-afs-ems-jumper",
                category="svnet",
                title="AFS SV-EMS Local +8V Jumper",
                subtitle="Mandatory SV-NET Pin 5 ↔ Pin 7 bridge on AFS SV-EMS-220/221",
                wires=jw,
            )

    # ACM <-> afsefis-af6600 / afsefis-af5600-5500-5400 (Harness P/N 57100)
    if include_dedicated and acm and afs_dus:
        dw: List[Dict[str, Any]] = []
        dg: List[Dict[str, Any]] = []
        ds: List[str] = []
        for af, slot_cid in zip([d for d in afs_dus if d.comp_id != "afsefis-af5000-int-ems"], ("efis-pfd", "efis-mfd")):
            if not builder.is_pin_free(acm.pin(slot_cid, "1")):
                continue
            pairs = [
                (af.pin("d25-main", pa), acm.pin(slot_cid, pb), f"AF {pa}↔{pb}", None, None, "22", False, False)
                for pa, pb in (
                    ("1", "1"), ("15", "2"), ("2", "14"), ("3", "15"), ("17", "3"), ("20", "16"),
                    ("8", "4"), ("14", "17"), ("11", "5"), ("23", "18"), ("10", "6"), ("22", "19"),
                    ("13", "7"), ("25", "20"), ("4", "8"), ("5", "21"), ("18", "11"), ("16", "23"),
                )
            ] + [
                (af.pin("d15-exp", pa), acm.pin(slot_cid, pb), f"AF Exp {pa}↔{pb}", None, None, "22", False, False)
                for pa, pb in (("2", "9"), ("10", "22"), ("1", "12"), ("9", "24"), ("6", "13"), ("15", "25"))
            ]
            _add_bundle(builder, dw, dg, ds, f"{acm.label} ({slot_cid.upper()}) ↔ {af.label}", pairs, notes="AFS ACM to AF-6600/5600 harness P/N 57100")
            for sv_cid in ("sv-net-1", "sv-net-2", "sv-net-3", "sv-net-4"):
                if builder.is_pin_free(acm.pin(sv_cid, "1")) and builder.is_pin_free(af.pin("d15-exp", "7")):
                    _add_bundle(
                        builder, dw, dg, ds, f"{acm.label} ({sv_cid.upper()}) ↔ {af.label} SV-NET",
                        [(af.pin("d15-exp", pa), acm.pin(sv_cid, pb), f"SV-NET {pb}", None, None, "22", False, False)
                         for pa, pb in (("7", "1"), ("3", "2"), ("5", "3"), ("11", "4"), ("14", "6"), ("8", "7"), ("4", "8"), ("12", "9"))],
                        twisted=True, notes="AFS EFIS D15 Expansion SV-NET to ACM",
                    )
                    break
        builder.commit_group(
            group_id="grp-afs-acm-efis",
            category="dedicated",
            title=f"AFS EFIS ↔ ACM Harnesses ({len(ds)} links)",
            subtitle="P/N 57100 main power, serial, audio & SV-NET interconnects",
            summary=", ".join(ds),
            wires=dw,
            wire_groups=dg,
        )

    # Standalone AFS EFIS (non-ACM) D15 SV-NET link + Dedicated/Serial/Audio
    if afs_dus and not has_acm:
        pfd = afs_dus[0]
        mfd = afs_dus[1] if len(afs_dus) >= 2 else None
        exp_cid = "d15-exp-legacy" if pfd.comp_id == "afsefis-af5000-int-ems" else "d15-exp"

        # Link AFS EFIS D15 Expansion to SV-NET Hub (P/N 53625)
        if include_svnet:
            hubs = [b for b in rboxes if b.comp_id in ("afsefis-sv-net-hub", "dynon-sv-net-hub")]
            if hubs:
                hub = hubs[0]
                sw_net: List[Dict[str, Any]] = []
                sg_net: List[Dict[str, Any]] = []
                ss_net: List[str] = []
                for du in afs_dus:
                    dc = "d15-exp-legacy" if du.comp_id == "afsefis-af5000-int-ems" else "d15-exp"
                    if not builder.is_pin_free(du.pin(dc, "7")):
                        continue
                    free_hp = next((p for p in ("port-1", "port-2", "port-3", "port-4", "port-5") if builder.is_pin_free(hub.pin(p, "1"))), None)
                    if free_hp:
                        _add_bundle(
                            builder, sw_net, sg_net, ss_net, f"SV-NET: {du.label} ↔ {hub.label}",
                            [(du.pin(dc, pa), hub.pin(free_hp, pb), f"SV-NET {pb}", None, None, "22", False, False)
                             for pa, pb in (("7", "1"), ("3", "2"), ("5", "3"), ("11", "4"), ("14", "6"), ("8", "7"), ("4", "8"), ("12", "9"))],
                            twisted=True, notes="AFS EFIS D15 Expansion to SV-NET Hub (P/N 53625)",
                        )
                builder.commit_group(
                    group_id="grp-afs-svnet-efis",
                    category="svnet",
                    title=f"AFS EFIS SkyView Network ({len(ss_net)} cables)",
                    subtitle="EFIS D15 Expansion to SV-NET Hub (P/N 53625)",
                    summary=", ".join(ss_net),
                    wires=sw_net,
                    wire_groups=sg_net,
                )

        if include_serial or include_dedicated:
            sw: List[Dict[str, Any]] = []
            sg: List[Dict[str, Any]] = []
            ss: List[str] = []
            # AF-GPS / SV-GPS -> Serial 4 (d15-exp)
            for gps in [b for b in rboxes if b.comp_id in ("afsefis-af-gps", "dynon-sv-gps-2020", "dynon-sv-gps-250")]:
                if builder.is_pin_free(gps.pin("pigtail-4w", "3")):
                    _add_bundle(
                        builder, sw, sg, ss, f"{gps.label} ↔ {pfd.label} Ser 4",
                        [
                            (gps.pin("pigtail-4w", "1"), pfd.pin(exp_cid, "1"), "GPS +8V", COLOR_ORANGE, "", "22", False, False),
                            (gps.pin("pigtail-4w", "2"), pfd.pin(exp_cid, "9"), "GPS GND", COLOR_BLACK, "", "22", False, True),
                            (gps.pin("pigtail-4w", "3"), pfd.pin(exp_cid, "10"), "Ser 4 RX", COLOR_PURPLE, COLOR_GRAY, "22", False, False),
                            (pfd.pin(exp_cid, "2"), gps.pin("pigtail-4w", "4"), "Ser 4 TX", COLOR_ORANGE, COLOR_GRAY, "22", False, False),
                        ],
                        twisted=True, notes="AFS AF-GPS / SV-GPS to EFIS D15 Expansion Serial 4",
                    )
            # SV-XPNDR -> Port 2 + loopbacks
            for xp in [b for b in rboxes if b.comp_id in ("afsefis-sv-xpndr-261", "dynon-sv-xpndr-261-262-263")]:
                _add_bundle(
                    builder, sw, sg, ss, f"{xp.label} ↔ {pfd.label} Port 2",
                    [
                        (pfd.pin("d25-main", "13"), xp.pin("d25-xpndr", "5"), "Port 2 TX→RX", COLOR_ORANGE, "", "22", False, False),
                        (xp.pin("d25-xpndr", "7"), pfd.pin("d25-main", "25"), "Port 2 RX←TX", COLOR_PURPLE, "", "22", False, False),
                        (xp.pin("d25-xpndr", "1"), xp.pin("d25-xpndr", "2"), "Loopback 1-2", COLOR_WHITE, "", "22", False, False),
                        (xp.pin("d25-xpndr", "12"), xp.pin("d25-xpndr", "13"), "Loopback 12-13", COLOR_WHITE, "", "22", False, False),
                    ],
                    notes="AFS SV-XPNDR-261 on PFD Serial Port 2 + mandatory loopbacks",
                )
            # SV-ADSB -> Port 3
            for adsb in [b for b in rboxes if b.comp_id in ("afsefis-sv-adsb-472", "dynon-sv-adsb-472")]:
                _add_bundle(
                    builder, sw, sg, ss, f"{adsb.label} ↔ {pfd.label} Port 3",
                    [
                        (pfd.pin("d25-main", "4"), adsb.pin("d9-adsb", "2"), "Port 3 TX→RX", COLOR_ORANGE, "", "22", False, False),
                        (adsb.pin("d9-adsb", "3"), pfd.pin("d25-main", "5"), "Port 3 RX←TX", COLOR_PURPLE, "", "22", False, False),
                    ],
                    notes="AFS SV-ADSB-472 on PFD Serial Port 3",
                )
            # TCW IBBS backup power
            for ibbs in [b for b in rboxes if b.comp_id in ("afsefis-tcw-ibbs", "acm-tcw-ibbs")]:
                ib_pairs = [
                    (ibbs.pin("d15-ibbs", "12"), pfd.pin(exp_cid, "6"), "PFD Backup Pwr", COLOR_RED, "", "20", False, False),
                    (ibbs.pin("d15-ibbs", "1"), ibbs.pin("d15-ibbs", "9"), "IBBS Enable", COLOR_BLACK, "", "22", False, True),
                ]
                if mfd:
                    m_exp = "d15-exp-legacy" if mfd.comp_id == "afsefis-af5000-int-ems" else "d15-exp"
                    ib_pairs.append((ibbs.pin("d15-ibbs", "13"), mfd.pin(m_exp, "6"), "MFD Backup Pwr", COLOR_RED, "", "20", False, False))
                _add_bundle(builder, sw, sg, ss, f"{ibbs.label} → AFS EFIS Backup", ib_pairs, notes="TCW IBBS backup power to AFS EFIS")
            # AF-Pilot + AF-ARINC
            af_arincs = [b for b in rboxes if b.comp_id == "afsefis-af-arinc"]
            af_pilots = [b for b in rboxes if b.comp_id == "afsefis-af-pilot"]
            if af_arincs:
                ar = af_arincs[0]
                if builder.is_pin_free(ar.pin("d25-arinc", "10")):
                    _add_bundle(
                        builder, sw, sg, ss, f"{ar.label} ↔ {pfd.label} Port 1",
                        [
                            (ar.pin("d25-arinc", "10"), pfd.pin("d25-main", "22"), "AF-ARINC TX→RX1", COLOR_WHITE, "", "22", False, False),
                            (pfd.pin("d25-main", "10"), ar.pin("d25-arinc", "22"), "EFIS TX1→ARINC", COLOR_BLUE, "", "22", False, False),
                            (ar.pin("d25-arinc", "9"), pfd.pin("d25-main", "9"), "Signal GND", COLOR_BLACK, "", "22", True, True),
                        ],
                        twisted=True, notes="AFS AF-ARINC module to EFIS Serial Port 1",
                    )
                if af_pilots:
                    ap = af_pilots[0]
                    _add_bundle(
                        builder, sw, sg, ss, f"{ar.label} ARINC → {ap.label}",
                        [
                            (ar.pin("d25-arinc", "13"), ap.pin("d25-afpilot", "14"), "A429 Out A", COLOR_WHITE, "", "22", True, False),
                            (ar.pin("d25-arinc", "25"), ap.pin("d25-afpilot", "15"), "A429 Out B", COLOR_BLUE, "", "22", True, False),
                        ],
                        shielded=True, twisted=True, notes="AF-ARINC 429 output to AF-Pilot",
                    )
            # SV-Intercom-2S PFD Alert Audio
            for ic in [b for b in rboxes if b.comp_id in ("afsefis-sv-intercom-2s", "dynon-sv-intercom-2s")]:
                _add_bundle(
                    builder, sw, sg, ss, f"{pfd.label} Audio → {ic.label}",
                    [
                        (pfd.pin("d25-main", "18"), ic.pin("d25-intercom", "19"), "EFIS Audio L", COLOR_WHITE, "", "22", True, True),
                        (pfd.pin("d25-main", "18"), ic.pin("d25-intercom", "6"), "EFIS Audio R", COLOR_WHITE, "", "22", True, True),
                        (pfd.pin("d25-main", "16"), ic.pin("d25-intercom", "20"), "Audio GND", COLOR_BLACK, "", "22", True, True),
                    ],
                    shielded=True, notes="AFS Pilot PFD alert audio to SV-INTERCOM-2S",
                )
            builder.commit_group(
                group_id="grp-afs-serial",
                category="serial",
                title=f"AFS EFIS Serial & Module Links ({len(ss)} links)",
                subtitle="GPS, Transponder, ADS-B, AF-ARINC, Backup Battery & Audio",
                summary=", ".join(ss[:5]),
                wires=sw,
                wire_groups=sg,
            )

    # Dual AFS Display Ethernet
    if include_ethernet and len(afs_dus) == 2:
        ew: List[Dict[str, Any]] = []
        idx = builder.add_wire(
            ew, afs_dus[0].pin("ethernet", "1"), afs_dus[1].pin("ethernet", "1"),
            label="Ethernet Sync", color=COLOR_BLUE, awg="24", shielded=True,
            notes="AFS dual-display Cat5 Ethernet link (P/N 53761; PFD IP=175, MFD IP=176)",
        )
        if idx is not None:
            builder.commit_group(
                group_id="grp-afs-ethernet",
                category="ethernet",
                title="AFS Dual-Display Ethernet Sync",
                subtitle="Direct Cat5 inter-display sync (P/N 53761)",
                summary=f"{afs_dus[0].label} ↔ {afs_dus[1].label}",
                wires=ew,
            )
    elif include_ethernet and len(afs_dus) >= 3:
        builder.add_advisory("info", f"{len(afs_dus)} AFS displays detected: connect RJ-45 Ethernet ports via an external Ethernet switch.")

    # AFS Engine Sensor Packs -> SV-EMS-220 / 221
    if include_sensors:
        sw: List[Dict[str, Any]] = []
        sg: List[Dict[str, Any]] = []
        ss: List[str] = []
        for box in rboxes:
            cid = box.comp_id
            if cid in ("afsefis-pack-4cyl-lyc-cont", "afsefis-pack-6cyl-lyc-cont"):
                ems = ems220 or ems221
                if not ems:
                    continue
                cyls = 6 if "6cyl" in cid else 4
                _add_bundle(
                    builder, sw, sg, ss, f"{box.label} Pressures → {ems.label}",
                    [(box.pin("pressures", sp), ems.pin("d37-ems", dp), lbl, None, None, "22", False, dp in _AFS_EMS_SHARED)
                     for sp, dp, lbl in [("1", "18", "Oil P +5V"), ("2", "17", "Oil P GND"), ("3", "6", "Oil Press"),
                                         ("4", "18", "Fuel P +5V"), ("5", "17", "Fuel P GND"), ("6", "8", "Fuel Press"),
                                         ("7", "18", "MAP +5V"), ("8", "17", "MAP GND"), ("9", "26", "MAP Sig")]],
                    twisted=True, notes="AFS Engine Sensor Pack pressures to SV-EMS D37",
                )
                _add_bundle(
                    builder, sw, sg, ss, f"{box.label} Temps/Flow/RPM → {ems.label}",
                    [(box.pin("temps-flow-rpm", sp), ems.pin("d37-ems", dp), lbl, None, None, "22", False, dp in _AFS_EMS_SHARED)
                     for sp, dp, lbl in [("1", "7", "Oil Temp"), ("2", "4", "Carb Temp"), ("3", "15", "FF +12V"),
                                         ("4", "14", "Fuel Flow"), ("5", "13", "FF GND"), ("6", "24", "Amps +"),
                                         ("7", "25", "Amps -"), ("8", "32", "RPM L"), ("9", "33", "RPM R"),
                                         ("10", "20", "Fuel L"), ("11", "21", "Fuel R")]],
                    twisted=True, notes="AFS Engine Sensor Pack temps, flow, shunt & RPM",
                )
                for c in range(cyls):
                    dp, dm = _GRT_CHT_SLOTS[c]
                    _add_bundle(builder, sw, sg, ss, f"CHT {c + 1} → {ems.label}", [
                        (box.pin("cht-probes", str(c * 2 + 1)), ems.pin("d25-tc", dp), f"CHT {c + 1}+", None, None, "22", False, False),
                        (box.pin("cht-probes", str(c * 2 + 2)), ems.pin("d25-tc", dm), f"CHT {c + 1}-", None, None, "22", False, False),
                    ], twisted=True)
                    ep, em = _GRT_EGT_SLOTS[c]
                    _add_bundle(builder, sw, sg, ss, f"EGT {c + 1} → {ems.label}", [
                        (box.pin("egt-probes", str(c * 2 + 1)), ems.pin("d25-tc", ep), f"EGT {c + 1}+", None, None, "22", False, False),
                        (box.pin("egt-probes", str(c * 2 + 2)), ems.pin("d25-tc", em), f"EGT {c + 1}-", None, None, "22", False, False),
                    ], twisted=True)
            elif cid == "afsefis-pack-rotax-912uls":
                ems = ems220 or ems221
                if not ems:
                    continue
                _add_bundle(
                    builder, sw, sg, ss, f"{box.label} Pressures → {ems.label}",
                    [(box.pin("pressures", sp), ems.pin("d37-ems", dp), lbl, None, None, "22", False, dp in _AFS_EMS_SHARED)
                     for sp, dp, lbl in [("1", "15", "Rotax OP +12V"), ("2", "6", "Rotax Oil P"), ("3", "18", "Fuel P +5V"),
                                         ("4", "17", "Fuel P GND"), ("5", "8", "Fuel Press"), ("6", "18", "MAP +5V"),
                                         ("7", "17", "MAP GND"), ("8", "26", "MAP Sig")]],
                    twisted=True,
                )
                _add_bundle(
                    builder, sw, sg, ss, f"{box.label} Temps/Flow/RPM → {ems.label}",
                    [(box.pin("temps-flow-rpm", sp), ems.pin("d37-ems", dp), lbl, None, None, "22", False, dp in _AFS_EMS_SHARED)
                     for sp, dp, lbl in [("1", "7", "Oil Temp"), ("2", "22", "Rotax CHT L"), ("3", "23", "Rotax CHT R"),
                                         ("4", "15", "FF +12V"), ("5", "14", "Fuel Flow"), ("6", "13", "FF GND"),
                                         ("7", "24", "Amps +"), ("8", "25", "Amps -"), ("9", "32", "RPM"),
                                         ("10", "20", "Fuel L"), ("11", "21", "Fuel R")]],
                    twisted=True,
                )
                for c in range(2):
                    ep, em = _GRT_EGT_SLOTS[c]
                    _add_bundle(builder, sw, sg, ss, f"EGT {c + 1} → {ems.label}", [
                        (box.pin("egt-probes", str(c * 2 + 1)), ems.pin("d25-tc", ep), f"EGT {c + 1}+", None, None, "22", False, False),
                        (box.pin("egt-probes", str(c * 2 + 2)), ems.pin("d25-tc", em), f"EGT {c + 1}-", None, None, "22", False, False),
                    ], twisted=True)
            elif cid == "afsefis-pack-rotax-912is-915is":
                if ems221:
                    _add_bundle(
                        builder, sw, sg, ss, f"{box.label} ECU CAN → {ems221.label}",
                        [(box.pin("ecu-can", sp), ems221.pin("d37-ems", dp), lbl, None, None, "22", False, False)
                         for sp, dp, lbl in [("1", "36", "ECU CAN Hi"), ("2", "37", "ECU CAN Lo"), ("3", "27", "Prop RPM"), ("4", "28", "Prop GND")]],
                        twisted=True,
                    )
                    _add_bundle(
                        builder, sw, sg, ss, f"{box.label} Fuel/Shunt → {ems221.label}",
                        [(box.pin("fuel-shunt", sp), ems221.pin("d37-ems", dp), lbl, None, None, "22", False, dp in _AFS_EMS_SHARED)
                         for sp, dp, lbl in [("1", "18", "Fuel P +5V"), ("2", "17", "Fuel P GND"), ("3", "8", "Fuel Press"),
                                             ("4", "24", "Amps +"), ("5", "25", "Amps -"), ("6", "20", "Fuel L"), ("7", "21", "Fuel R")]],
                        twisted=True,
                    )
                elif ems220:
                    builder.add_advisory("warning", f"'{box.label}' requires SV-EMS-221 (Rotax iS CAN bus) — SV-EMS-220 does not support ECU CAN.")

        builder.commit_group(
            group_id="grp-afs-sensors",
            category="sensors",
            title=f"AFS Engine Sensor Packs ({len(ss)} bundles)",
            subtitle="Pressures, temps, fuel flow, shunts & CHT/EGT thermocouples",
            summary=", ".join(ss[:6]),
            wires=sw,
            wire_groups=sg,
        )


# =============================================================================
# 3. MGL Avionics iEFIS (EFIS CAN 1/2, Radio CAN, RDAC Sensor Packs)
# =============================================================================
_MGL_CAN1_NODES: Dict[str, Tuple[str, str, str]] = {
    "mgl-iefis-lite": ("can-rs232-2", "7", "8"),
    "mgl-iefis-mx2-lite": ("main-d25", "24", "23"),
    "mgl-iefis-mx1": ("main-d25", "24", "22"),
    "mgl-xtreme-efis": ("main-d15", "12", "13"),
    "mgl-sp6": ("d9-main", "9", "8"),
    "mgl-sp7": ("d9-main", "9", "8"),
    "mgl-sp9": ("d9-main", "9", "8"),
    "mgl-rdac-xf": ("d9-comm", "6", "7"),
    "mgl-rdac-xg": ("d9-comm", "9", "8"),
    "mgl-rdac-can": ("d9-can", "7", "6"),
}
_MGL_CAN2_NODES: Dict[str, Tuple[str, str, str]] = {
    "mgl-servo": ("d9-main", "9", "8"),
    "mgl-sp10": ("power-can-d9", "7", "6"),
    "mgl-sp12": ("d9-main", "9", "8"),
}
_MGL_RADIO_CAN_NODES: Dict[str, Tuple[str, str, str]] = {
    "mgl-v16": ("d25-main", "3", "4"),
    "mgl-n16": ("d25-main", "3", "4"),
    "mgl-a16": ("d25-power", "3", "4"),
    "mgl-vega": ("d15-main", "7", "8"),
    "mgl-razor": ("d15-main", "7", "8"),
}


def _chain_can_nodes(
    builder: Any,
    nodes: List[Tuple[Any, Any, Any]],  # (box, hi_pin, lo_pin)
    bus_label: str,
    group_id: str,
    hi_color: str,
    lo_color: str,
) -> bool:
    if len(nodes) < 2:
        return False
    nodes.sort(key=lambda t: (t[0].x, t[0].y, t[0].box_id))
    w: List[Dict[str, Any]] = []
    wg: List[Dict[str, Any]] = []
    for idx in range(len(nodes) - 1):
        ba, ha, la = nodes[idx]
        bb, hb, lb = nodes[idx + 1]
        wh = builder.add_wire(w, ha, hb, label="CAN H", color=hi_color, stripe_color=COLOR_RED if hi_color == COLOR_WHITE else "", awg="22", shielded=True, notes=f"{bus_label} daisy-chain (250 kbps, twisted pair)", allow_shared_src=True, allow_shared_dst=True)
        wl = builder.add_wire(w, la, lb, label="CAN L", color=lo_color, stripe_color=COLOR_BLACK if lo_color == COLOR_WHITE else "", awg="22", shielded=True, notes=f"{bus_label} daisy-chain (250 kbps, twisted pair)", allow_shared_src=True, allow_shared_dst=True)
        pair = [i for i in (wh, wl) if i is not None]
        if len(pair) == 2:
            wg.append({"name": f"{bus_label}: {ba.label} ↔ {bb.label}", "shielded": True, "twisted": True, "drainMode": "gnd", "wireIndices": pair})
    if not w:
        return False
    chain_str = " ⇄ ".join(n[0].label for n in nodes) + " [2× 120Ω EXT TERM]"
    builder.topologies.append({"category": "can", "title": bus_label, "summary": chain_str, "nodeCount": len(nodes)})
    builder.commit_group(
        group_id=group_id,
        category="can",
        title=f"{bus_label} ({len(nodes)} nodes)",
        subtitle="250 kbps twisted pair · external 120Ω resistors required at both ends",
        summary=chain_str,
        wires=w,
        wire_groups=wg,
    )
    return True


def plan_mgl_iefis(
    builder: Any,
    rboxes: List[Any],
    *,
    include_can: bool,
    include_dedicated: bool,
    include_serial: bool,
    include_audio: bool,
    include_sensors: bool,
) -> None:
    iboxes = [b for b in rboxes if b.comp_id == "mgl-ibox-v1"]
    ibox = iboxes[0] if iboxes else None
    full_panels = [b for b in rboxes if b.comp_id == "mgl-iefis-full"]
    extenders = [b for b in rboxes if b.comp_id == "mgl-iefis-extender"]

    # --- MGL CAN Buses (EFIS CAN 1, EFIS CAN 2, Radio CAN) ---
    if include_can:
        any_mgl_can = False
        # EFIS CAN 1 (iBOX CAN 1 + sensors + RDACs + Extender if Full iBOX; or all EFIS CAN nodes if no iBOX)
        can1_nodes: List[Tuple[Any, Any, Any]] = []
        if ibox:
            can1_nodes.append((ibox, ibox.pin("can-d9", "1"), ibox.pin("can-d9", "2")))
            for ext in extenders:
                can1_nodes.append((ext, ext.pin("d9-comm", "7"), ext.pin("d9-comm", "6")))
        for b in rboxes:
            if b.comp_id in _MGL_CAN1_NODES:
                cid, hp, lp = _MGL_CAN1_NODES[b.comp_id]
                can1_nodes.append((b, b.pin(cid, hp), b.pin(cid, lp)))
            elif not ibox and b.comp_id in _MGL_CAN2_NODES:
                cid, hp, lp = _MGL_CAN2_NODES[b.comp_id]
                can1_nodes.append((b, b.pin(cid, hp), b.pin(cid, lp)))
        if _chain_can_nodes(builder, can1_nodes, "MGL EFIS CAN 1", "grp-mgl-can1", COLOR_WHITE, COLOR_WHITE):
            any_mgl_can = True

        # iBOX CAN 2 (servos, SP-10, SP-12) — NEVER joined to CAN 1!
        if ibox:
            can2_nodes: List[Tuple[Any, Any, Any]] = [(ibox, ibox.pin("can-d9", "3"), ibox.pin("can-d9", "4"))]
            for b in rboxes:
                if b.comp_id in _MGL_CAN2_NODES:
                    cid, hp, lp = _MGL_CAN2_NODES[b.comp_id]
                    can2_nodes.append((b, b.pin(cid, hp), b.pin(cid, lp)))
            if _chain_can_nodes(builder, can2_nodes, "MGL EFIS CAN 2 (Servos)", "grp-mgl-can2", COLOR_GRAY, COLOR_GRAY):
                any_mgl_can = True

        # Dedicated MGL Radio CAN Bus (V16, N16, A16, Vega, Razor)
        rcan_nodes: List[Tuple[Any, Any, Any]] = []
        for b in rboxes:
            if b.comp_id in _MGL_RADIO_CAN_NODES:
                cid, hp, lp = _MGL_RADIO_CAN_NODES[b.comp_id]
                rcan_nodes.append((b, b.pin(cid, hp), b.pin(cid, lp)))
        if _chain_can_nodes(builder, rcan_nodes, "MGL Radio CAN Bus", "grp-mgl-radio-can", COLOR_ORANGE, COLOR_BLUE):
            any_mgl_can = True

        if any_mgl_can:
            builder.add_advisory(
                "warning",
                "MGL CAN Bus Termination: no MGL LRU has an internal terminator — install external 120Ω (1/4W) resistors across CAN H & CAN L at BOTH ends of each MGL CAN bus (never join iBOX CAN 1 to CAN 2, and keep MGL Radio CAN separate from EFIS CAN).",
            )

    # --- MGL Dedicated (EFIS-LAN coax, iBOX VS sensor power, OAT) ---
    if include_dedicated:
        dw: List[Dict[str, Any]] = []
        dg: List[Dict[str, Any]] = []
        ds: List[str] = []
        if ibox and full_panels:
            _add_bundle(
                builder, dw, dg, ds, f"{ibox.label} EFIS-LAN → {full_panels[0].label}",
                [(ibox.pin("efis-lan", "1"), full_panels[0].pin("primary-lan", "1"), "EFIS-LAN Coax", COLOR_BLACK, "", "coax", False, False)],
                notes="RG174 50Ω coax EFIS-LAN (carries data + Keep-Alive power)",
            )
            for idx in range(len(full_panels) - 1):
                _add_bundle(
                    builder, dw, dg, ds, f"EFIS-LAN: {full_panels[idx].label} → {full_panels[idx + 1].label}",
                    [(full_panels[idx].pin("primary-lan", "2"), full_panels[idx + 1].pin("primary-lan", "1"), "EFIS-LAN Coax", COLOR_BLACK, "", "coax", False, False)],
                    notes="MGL Full iEFIS display daisy-chain coax",
                )
        if ibox:
            vs_pin = ibox.pin("power-d9", "3")
            for sp in [b for b in rboxes if b.comp_id in ("mgl-sp6", "mgl-sp7", "mgl-sp9")]:
                _add_bundle(builder, dw, dg, ds, f"{ibox.label} VS → {sp.label}", [(vs_pin, sp.pin("d9-main", "6"), "VS Sensor Pwr", COLOR_GRAY, COLOR_RED, "22", True, False)], notes="iBOX secured sensor power VS")
        # MGL OAT sensor
        oats = [b for b in rboxes if b.comp_id == "mgl-sensor-oat"]
        if oats:
            oat = oats[0]
            oat_dst = None
            for host_cid, hc, hp, hg in (
                ("mgl-ibox-v1", "power-d9", "9", "4"),
                ("mgl-iefis-mx2-lite", "main-d25", "14", "13"),
                ("mgl-iefis-mx1", "main-d25", "16", "3"),
                ("mgl-iefis-extender", "d25-io", "25", "24"),
                ("mgl-xtreme-efis", "main-d15", "11", "3"),
            ):
                hb = next((b for b in rboxes if b.comp_id == host_cid), None)
                if hb:
                    oat_dst = (hb, hc, hp, hg)
                    break
            if oat_dst:
                hb, hc, hp, hg = oat_dst
                _add_bundle(builder, dw, dg, ds, f"{oat.label} → {hb.label}", [
                    (oat.pin("leads-2w", "1"), hb.pin(hc, hp), "OAT Temp", COLOR_WHITE, "", "22", False, False),
                    (oat.pin("leads-2w", "2"), hb.pin(hc, hg), "OAT GND", COLOR_BLACK, "", "22", False, True),
                ], twisted=True)
        builder.commit_group(
            group_id="grp-mgl-dedicated",
            category="dedicated",
            title=f"MGL iEFIS Dedicated Links ({len(ds)} links)",
            subtitle="EFIS-LAN coax, secured sensor power VS & OAT probe",
            summary=", ".join(ds[:5]),
            wires=dw,
            wire_groups=dg,
        )

    # --- MGL Serial (Extender RS-232 & Radio Remote Tuning) ---
    if include_serial:
        sw: List[Dict[str, Any]] = []
        sg: List[Dict[str, Any]] = []
        ss: List[str] = []
        if extenders and not ibox:
            ext = extenders[0]
            if builder.is_pin_free(ext.pin("d9-comm", "3")):
                for h_cid, hc, htx, hrx in (
                    ("mgl-iefis-lite", "can-rs232-2", "2", "3"),
                    ("mgl-iefis-mx2-lite", "main-d25", "12", "11"),
                    ("mgl-iefis-mx1", "main-d25", "19", "8"),
                ):
                    hb = next((b for b in rboxes if b.comp_id == h_cid), None)
                    if hb:
                        _add_bundle(builder, sw, sg, ss, f"{hb.label} ↔ {ext.label} RS-232", [
                            (hb.pin(hc, htx), ext.pin("d9-comm", "3"), "EFIS TX→Ext RX", COLOR_WHITE, "", "22", False, False),
                            (ext.pin("d9-comm", "4"), hb.pin(hc, hrx), "Ext TX→EFIS RX", COLOR_BLUE, "", "22", False, False),
                        ], twisted=True)
                        break
        if ibox:
            v16 = next((b for b in rboxes if b.comp_id == "mgl-v16"), None)
            n16 = next((b for b in rboxes if b.comp_id == "mgl-n16"), None)
            v6 = next((b for b in rboxes if b.comp_id == "mgl-v6"), None)
            if v16 and builder.is_pin_free(v16.pin("d25-main", "5")):
                _add_bundle(builder, sw, sg, ss, f"{ibox.label} Port 3 ↔ {v16.label}", [
                    (ibox.pin("rs232-d25", "7"), v16.pin("d25-main", "5"), "iBOX TX3→V16 RX", COLOR_WHITE, "", "22", False, False),
                    (v16.pin("d25-main", "6"), ibox.pin("rs232-d25", "8"), "V16 TX→iBOX RX3", COLOR_BLUE, "", "22", False, False),
                ], twisted=True, notes="MGL V16 remote tuning via iBOX RS-232 Port 3")
            elif v6 and builder.is_pin_free(v6.pin("d25-main", "3")):
                _add_bundle(builder, sw, sg, ss, f"{ibox.label} Port 3 ↔ {v6.label}", [
                    (ibox.pin("rs232-d25", "7"), v6.pin("d25-main", "3"), "iBOX TX3→V6 RX", COLOR_WHITE, "", "22", False, False),
                    (v6.pin("d25-main", "16"), ibox.pin("rs232-d25", "8"), "V6 TX→iBOX RX3", COLOR_BLUE, "", "22", False, False),
                ], twisted=True)
            if n16 and not v16 and builder.is_pin_free(n16.pin("d25-main", "5")):
                _add_bundle(builder, sw, sg, ss, f"{ibox.label} Port 4 ↔ {n16.label}", [
                    (ibox.pin("rs232-d25", "10"), n16.pin("d25-main", "5"), "iBOX TX4→N16 RX", COLOR_WHITE, "", "22", False, False),
                    (n16.pin("d25-main", "6"), ibox.pin("rs232-d25", "11"), "N16 TX→iBOX RX4", COLOR_BLUE, "", "22", False, False),
                ], twisted=True)
        builder.commit_group(
            group_id="grp-mgl-serial",
            category="serial",
            title=f"MGL RS-232 Links ({len(ss)} ports)",
            subtitle="Extender & radio remote tuning crossover links",
            summary=", ".join(ss),
            wires=sw,
            wire_groups=sg,
        )

    # --- MGL Audio (A16 <-> V16/N16 & EFIS Alert Audio) ---
    if include_audio:
        aw: List[Dict[str, Any]] = []
        ag: List[Dict[str, Any]] = []
        asum: List[str] = []
        a16 = next((b for b in rboxes if b.comp_id == "mgl-a16"), None)
        v16 = next((b for b in rboxes if b.comp_id == "mgl-v16"), None)
        n16 = next((b for b in rboxes if b.comp_id == "mgl-n16"), None)
        if a16 and v16:
            _add_bundle(builder, aw, ag, asum, f"{v16.label} ↔ {a16.label} COM1", [
                (v16.pin("d25-main", "1"), a16.pin("d25-audio", "7"), "COM1 Audio+", COLOR_WHITE, "", "22", False, False),
                (v16.pin("d25-main", "2"), a16.pin("d25-audio", "19"), "COM1 Audio-", COLOR_BLACK, "", "22", False, False),
                (a16.pin("d25-audio", "21"), v16.pin("d25-main", "10"), "COM1 Mic", COLOR_BLUE, "", "22", False, False),
                (a16.pin("d25-power", "18"), v16.pin("d25-main", "14"), "COM1 PTT", COLOR_ORANGE, "", "22", False, False),
            ], shielded=True, notes="MGL V16 COM1 audio/mic/PTT to A16 audio panel")
        if a16 and n16:
            _add_bundle(builder, aw, ag, asum, f"{n16.label} → {a16.label} NAV1", [
                (n16.pin("d25-main", "1"), a16.pin("d25-audio", "9"), "NAV1 Audio+", COLOR_WHITE, "", "22", False, False),
                (n16.pin("d25-main", "2"), a16.pin("d25-audio", "20"), "NAV1 Audio-", COLOR_BLACK, "", "22", False, False),
            ], shielded=True)
        if ibox and a16:
            _add_bundle(builder, aw, ag, asum, f"{ibox.label} Alerts → {a16.label}", [
                (ibox.pin("encoder-misc-d25", "14"), a16.pin("d25-audio", "15"), "EFIS Audio", COLOR_WHITE, "", "22", True, False),
                (ibox.pin("power-d9", "4"), a16.pin("d25-audio", "16"), "Audio GND", COLOR_BLACK, "", "22", True, True),
            ], shielded=True)
        builder.commit_group(
            group_id="grp-mgl-audio",
            category="audio",
            title=f"MGL Audio & Radio Links ({len(asum)} links)",
            subtitle="A16 audio panel, V16 COM, N16 NAV & EFIS alert audio",
            summary=", ".join(asum),
            wires=aw,
            wire_groups=ag,
        )

    # --- MGL RDAC Engine Sensor Packs & Probes ---
    if include_sensors:
        rdac_xf = next((b for b in rboxes if b.comp_id == "mgl-rdac-xf"), None)
        rdac_xg = next((b for b in rboxes if b.comp_id == "mgl-rdac-xg"), None)
        rdac_vd = next((b for b in rboxes if b.comp_id == "mgl-rdac-vd"), None)
        rdac = rdac_xf or rdac_xg or rdac_vd
        if rdac:
            sw = []
            sg = []
            ss = []
            mode = "xf" if rdac is rdac_xf else ("xg" if rdac is rdac_xg else "vd")
            xg_egt = [("13", "12"), ("11", "10"), ("9", "8"), ("7", "6")]
            xg_cht = [("5", "4"), ("3", "2"), ("1", "25"), ("24", "23")]

            def _mgl_s_pairs(name: str, sbox: Any, scid: str, entries: Sequence[Tuple[str, str, str, str, bool]]) -> None:
                _add_bundle(builder, sw, sg, ss, name, [
                    (sbox.pin(scid, sp), rdac.pin(ec, ep), lbl, None, None, "22", False, sh)
                    for sp, ec, ep, lbl, sh in entries
                ], twisted=True, notes=f"MGL RDAC ({rdac.label}) engine sensor wiring")

            for box in rboxes:
                cid = box.comp_id
                if cid in ("mgl-pack-4cyl", "mgl-pack-6cyl"):
                    if cid == "mgl-pack-6cyl" and mode != "xf":
                        builder.add_advisory("warning", f"'{box.label}' (6-cylinder, 12 TCs) requires RDAC XF (12 TC inputs) — '{rdac.label}' only has 8 TC inputs.")
                        continue
                    cyls = 6 if cid == "mgl-pack-6cyl" else 4
                    egt_cid = "probes-egt-1-6" if cyls == 6 else "probes-egt-1-4"
                    cht_cid = "probes-cht-1-6" if cyls == 6 else "probes-cht-1-4"
                    if mode == "xf":
                        for c in range(cyls):
                            _mgl_s_pairs(f"EGT {c + 1} → {rdac.label}", box, egt_cid, [(str(c * 2 + 1), "tb-tc", str(c * 2 + 1), f"EGT {c + 1}+", False), (str(c * 2 + 2), "tb-tc", str(c * 2 + 2), f"EGT {c + 1}-", False)])
                        for c in range(cyls):
                            if cyls == 4:
                                tc_p, tc_m, ec = str(9 + c * 2), str(10 + c * 2), "tb-tc"
                            elif c < 4:
                                tc_p, tc_m, ec = str(13 + c * 2), str(14 + c * 2), "tb-tc"
                            elif c == 4:
                                tc_p, tc_m, ec = "19", "20", "tb-sensors"
                            else:
                                tc_p, tc_m, ec = "17", "18", "tb-sensors"
                            _mgl_s_pairs(f"CHT {c + 1} → {rdac.label}", box, cht_cid, [(str(c * 2 + 1), ec, tc_p, f"CHT {c + 1}+", False), (str(c * 2 + 2), ec, tc_m, f"CHT {c + 1}-", False)])
                        s_entries = [
                            ("1", "tb-sensors", "14", "Oil Press", False), ("2", "tb-sensors", "13", "Oil Temp", False),
                            ("3", "tb-sensors", "12", "Fuel Press", False), ("4", "tb-sensors", "3", "+5V Out", True),
                            ("5", "tb-sensors", "2", "Fuel Flow", False), ("6", "tb-sensors", "15", "GND", True),
                            ("7", "d9-comm", "8", "+12V", True), ("8", "tb-sensors", "10", "Current", False),
                            ("9", "tb-sensors", "16", "GND", True), ("10", "tb-sensors", "5", "RPM 1", False),
                        ]
                        if cyls == 6:
                            s_entries.append(("11", "tb-sensors", "4", "RPM 2", False))
                        _mgl_s_pairs(f"{box.label} Senders → {rdac.label}", box, "senders-press-temp", s_entries)
                    elif mode == "xg":
                        for c in range(4):
                            ep, em = xg_egt[c]
                            cp, cm = xg_cht[c]
                            _mgl_s_pairs(f"EGT {c + 1} → {rdac.label}", box, egt_cid, [(str(c * 2 + 1), "d25-sensors", ep, f"EGT {c + 1}+", False), (str(c * 2 + 2), "d25-sensors", em, f"EGT {c + 1}-", False)])
                            _mgl_s_pairs(f"CHT {c + 1} → {rdac.label}", box, cht_cid, [(str(c * 2 + 1), "d25-sensors", cp, f"CHT {c + 1}+", False), (str(c * 2 + 2), "d25-sensors", cm, f"CHT {c + 1}-", False)])
                        _mgl_s_pairs(f"{box.label} Senders → {rdac.label}", box, "senders-press-temp", [
                            ("1", "d25-sensors", "16", "Oil Press", False), ("2", "d25-sensors", "17", "Oil Temp", False),
                            ("3", "d25-sensors", "15", "Fuel Press", False), ("4", "d9-comm", "1", "+5V Out", True),
                            ("5", "d9-comm", "2", "Fuel Flow", False), ("6", "d9-comm", "6", "GND", True),
                            ("7", "d9-comm", "7", "+12V", True), ("8", "d25-sensors", "14", "Current", False),
                            ("9", "d9-comm", "6", "GND", True), ("10", "d9-comm", "5", "RPM 1", False),
                        ])
                elif cid == "mgl-pack-rotax912":
                    if mode == "xf":
                        _mgl_s_pairs(f"{box.label} EGT → {rdac.label}", box, "probes-egt-1-2", [("1", "tb-tc", "1", "EGT 1+", False), ("2", "tb-tc", "2", "EGT 1-", False), ("3", "tb-tc", "3", "EGT 2+", False), ("4", "tb-tc", "4", "EGT 2-", False)])
                        _mgl_s_pairs(f"{box.label} Senders → {rdac.label}", box, "senders-rotax", [
                            ("1", "tb-sensors", "7", "CHT 1", False), ("2", "tb-sensors", "6", "CHT 2", False),
                            ("3", "tb-sensors", "13", "Oil Temp", False), ("4", "d9-comm", "8", "OP +12V", True),
                            ("5", "tb-sensors", "14", "Oil Press", False), ("6", "tb-sensors", "12", "Fuel Press", False),
                            ("7", "tb-sensors", "3", "FF +5V", True), ("8", "tb-sensors", "2", "Fuel Flow", False),
                            ("9", "tb-sensors", "15", "GND", True), ("10", "tb-sensors", "10", "Current", False),
                            ("11", "tb-sensors", "5", "RPM 1", False), ("12", "tb-sensors", "16", "GND", True),
                        ])
                    elif mode == "xg":
                        _mgl_s_pairs(f"{box.label} EGT → {rdac.label}", box, "probes-egt-1-2", [("1", "d25-sensors", "13", "EGT 1+", False), ("2", "d25-sensors", "12", "EGT 1-", False), ("3", "d25-sensors", "11", "EGT 2+", False), ("4", "d25-sensors", "10", "EGT 2-", False)])
                        _mgl_s_pairs(f"{box.label} Senders → {rdac.label}", box, "senders-rotax", [
                            ("1", "d25-sensors", "20", "CHT 1", False), ("2", "d25-sensors", "19", "CHT 2", False),
                            ("3", "d25-sensors", "17", "Oil Temp", False), ("4", "d9-comm", "7", "OP +12V", True),
                            ("5", "d25-sensors", "16", "Oil Press", False), ("6", "d25-sensors", "15", "Fuel Press", False),
                            ("7", "d9-comm", "1", "FF +5V", True), ("8", "d9-comm", "2", "Fuel Flow", False),
                            ("9", "d9-comm", "6", "GND", True), ("10", "d25-sensors", "14", "Current", False),
                            ("11", "d9-comm", "5", "RPM 1", False), ("12", "d9-comm", "6", "GND", True),
                        ])
                elif cid == "mgl-sensor-fuel-flow" and mode in ("xf", "xg"):
                    m = [("1", "tb-sensors", "3", "+5V", True), ("2", "tb-sensors", "2", "Fuel Flow", False), ("3", "tb-sensors", "15", "GND", True)] if mode == "xf" else [("1", "d9-comm", "1", "+5V", True), ("2", "d9-comm", "2", "Fuel Flow", False), ("3", "d9-comm", "6", "GND", True)]
                    _mgl_s_pairs(f"{box.label} → {rdac.label}", box, "leads-3w", m)
                elif cid == "mgl-sensor-current" and mode in ("xf", "xg"):
                    m = [("1", "d9-comm", "8", "+12V", True), ("2", "tb-sensors", "10", "Current", False), ("3", "tb-sensors", "16", "GND", True)] if mode == "xf" else [("1", "d9-comm", "7", "+12V", True), ("2", "d25-sensors", "14", "Current", False), ("3", "d9-comm", "6", "GND", True)]
                    _mgl_s_pairs(f"{box.label} → {rdac.label}", box, "leads-3w", m)
                elif cid == "mgl-sensor-rotax-oil-press" and mode in ("xf", "xg"):
                    m = [("1", "d9-comm", "8", "+12V", True), ("2", "tb-sensors", "14", "Oil Press", False)] if mode == "xf" else [("1", "d9-comm", "7", "+12V", True), ("2", "d25-sensors", "16", "Oil Press", False)]
                    _mgl_s_pairs(f"{box.label} → {rdac.label}", box, "leads-3w", m)

            builder.commit_group(
                group_id="grp-mgl-sensors",
                category="sensors",
                title=f"MGL RDAC Engine Sensors ({len(ss)} bundles)",
                subtitle="RDAC XF/XG pressures, temps, fuel flow, current & thermocouples",
                summary=", ".join(ss[:6]),
                wires=sw,
                wire_groups=sg,
            )


# =============================================================================
# 4. Kanardia (CANaerospace Bus, Boxi/Joyu, S-OAT, UPS-L, Daqu Sensor Packs)
# =============================================================================
_KANARDIA_DUAL_RJ45 = frozenset({
    "kanardia-nesis-iii", "kanardia-horis", "kanardia-emsis", "kanardia-digi",
    "kanardia-indu-combo", "kanardia-seru-v2", "kanardia-amigo", "kanardia-boxi-ii",
})
_KANARDIA_TERM_ENDS = frozenset({"kanardia-daqu", "kanardia-minidaqu", "kanardia-magu", "kanardia-can-terminator"})


def plan_kanardia(
    builder: Any,
    rboxes: List[Any],
    *,
    include_can: bool,
    include_dedicated: bool,
    include_serial: bool,
    include_sensors: bool,
) -> None:
    dual_nodes = [b for b in rboxes if b.comp_id in _KANARDIA_DUAL_RJ45]
    term_ends = [b for b in rboxes if b.comp_id in _KANARDIA_TERM_ENDS]
    joyu_mods = [b for b in rboxes if b.comp_id == "kanardia-joyu-module"]
    boxis = [b for b in rboxes if b.comp_id == "kanardia-boxi-ii"]

    # --- Kanardia CANaerospace Bus (500 kbps RJ45 daisy-chain) ---
    if include_can and len(dual_nodes) + len(term_ends) + len(joyu_mods) >= 2:
        dual_nodes.sort(key=lambda b: (b.x, b.y, b.box_id))
        term_ends.sort(key=lambda b: (b.x, b.y, b.box_id))
        chain: List[Any] = []
        end_term_count = 0
        if term_ends:
            chain.append(term_ends[0])
            end_term_count += 1
        chain.extend(dual_nodes)
        if len(term_ends) >= 2:
            chain.append(term_ends[1])
            end_term_count += 1
        elif joyu_mods and not boxis:
            chain.append(joyu_mods[0])

        cw: List[Dict[str, Any]] = []
        cg: List[Dict[str, Any]] = []

        def _kan_port_pins(box: Any, port_idx: int) -> Tuple[str, Optional[str], Optional[str], str, str]:
            # returns (conn_id, pwr_pin, gnd_pin, lo_pin, hi_pin)
            if box.comp_id == "kanardia-daqu":
                return ("can", "1", "2", "3", "4")
            if box.comp_id == "kanardia-minidaqu":
                return ("can", "1", "3", "2", "7")
            if box.comp_id == "kanardia-can-terminator":
                return ("rj45", None, None, "4", "5")
            if box.comp_id in ("kanardia-magu", "kanardia-joyu-module"):
                return ("can", "1", "6", "4", "5")
            return ("can-1" if port_idx == 0 else "can-2", "1", "6", "4", "5")

        # Track port usage on dual-port nodes (0 = can-1, 1 = can-2)
        next_port: Dict[str, int] = {}
        for idx in range(len(chain) - 1):
            a, b = chain[idx], chain[idx + 1]
            pa_idx = next_port.get(a.box_id, 0)
            pb_idx = next_port.get(b.box_id, 0)
            ac, a_pwr, a_gnd, a_lo, a_hi = _kan_port_pins(a, pa_idx)
            bc, b_pwr, b_gnd, b_lo, b_hi = _kan_port_pins(b, pb_idx)
            next_port[a.box_id] = pa_idx + 1
            next_port[b.box_id] = pb_idx + 1
            hop_idx: List[int] = []
            # CAN Low (4) & CAN High (5) + Power/GND unless terminator plug
            hop_pairs = [
                (a.pin(ac, a_hi), b.pin(bc, b_hi), "CAN High", COLOR_BLUE, COLOR_WHITE),
                (a.pin(ac, a_lo), b.pin(bc, b_lo), "CAN Low", COLOR_BLUE, ""),
            ]
            if a_pwr and b_pwr:
                hop_pairs.append((a.pin(ac, a_pwr), b.pin(bc, b_pwr), "+12V CAN", COLOR_ORANGE, ""))
            if a_gnd and b_gnd:
                hop_pairs.append((a.pin(ac, a_gnd), b.pin(bc, b_gnd), "CAN GND", COLOR_GREEN, ""))
            for p1, p2, lbl, col, stp in hop_pairs:
                wi = builder.add_wire(cw, p1, p2, label=lbl, color=col, stripe_color=stp, awg="24", shielded=False, notes="Kanardia CANaerospace 500 kbit/s bus (strictly separate from Garmin/MGL CAN)")
                if wi is not None:
                    hop_idx.append(wi)
            if len(hop_idx) >= 2:
                cg.append({"name": f"Kanardia CAN: {a.label} ↔ {b.label}", "shielded": False, "twisted": True, "drainMode": "none", "wireIndices": hop_idx})

        if cw:
            parts = []
            for idx, node in enumerate(chain):
                badge = " [120Ω TERM]" if node.comp_id in _KANARDIA_TERM_ENDS else ""
                parts.append(f"{node.label}{badge}")
            summary = " ⇄ ".join(parts)
            builder.topologies.append({"category": "can", "title": "Kanardia CANaerospace Bus", "summary": summary, "nodeCount": len(chain)})
            builder.commit_group(
                group_id="grp-kanardia-can",
                category="can",
                title=f"Kanardia CANaerospace Bus ({len(chain)} nodes)",
                subtitle="500 kbit/s RJ45 daisy-chain · 120Ω termination at both physical ends",
                summary=summary,
                wires=cw,
                wire_groups=cg,
            )
            if end_term_count < 2:
                builder.add_advisory(
                    "warning",
                    f"Kanardia CAN Bus has {end_term_count}/2 terminated end-nodes — add {2 - end_term_count} Kanardia 120Ω CAN Terminator plug(s) for buses longer than 4 m.",
                )

    # --- Kanardia Dedicated (Boxi/Joyu, S-OAT, UPS-L) ---
    if include_dedicated:
        dw: List[Dict[str, Any]] = []
        dg: List[Dict[str, Any]] = []
        ds: List[str] = []
        joyus = [b for b in rboxes if b.comp_id == "kanardia-joyu"]
        if boxis and joyus:
            for joyu, jcid in zip(joyus, ("joyu-1", "joyu-2")):
                _add_bundle(builder, dw, dg, ds, f"{boxis[0].label} ({jcid.upper()}) ↔ {joyu.label}", [
                    (boxis[0].pin(jcid, str(p)), joyu.pin("can-rj11", str(p)), f"Joyu {p}", None, None, "24", False, False)
                    for p in (1, 2, 3, 4)
                ], twisted=True, notes="Kanardia Boxi II to Joyu stick 4-wire RJ11")
        # S-OAT probe
        soats = [b for b in rboxes if b.comp_id == "kanardia-s-oat"]
        if soats:
            soat = soats[0]
            nesis = next((b for b in rboxes if b.comp_id == "kanardia-nesis-iii"), None)
            emsis = next((b for b in rboxes if b.comp_id == "kanardia-emsis"), None)
            horis = next((b for b in rboxes if b.comp_id == "kanardia-horis"), None)
            if nesis or emsis:
                tgt = nesis or emsis
                _add_bundle(builder, dw, dg, ds, f"{soat.label} ↔ {tgt.label}", [
                    (soat.pin("rj10", "2"), tgt.pin("oat", "2"), "OAT GND", COLOR_BLACK, "", "24", False, False),
                    (soat.pin("rj10", "3"), tgt.pin("oat", "3"), "OAT +3.3V", COLOR_RED, "", "24", False, False),
                    (soat.pin("rj10", "4"), tgt.pin("oat", "4"), "OAT Data", COLOR_YELLOW, "", "24", False, False),
                ], notes="Kanardia S-OAT 1-Wire probe")
            elif horis:
                # Horis Table 6 reversed silkscreen!
                _add_bundle(builder, dw, dg, ds, f"{soat.label} ↔ {horis.label}", [
                    (soat.pin("rj10", "3"), horis.pin("oat", "1"), "OAT +3.3V", COLOR_RED, "", "24", False, False),
                    (soat.pin("rj10", "4"), horis.pin("oat", "2"), "OAT Data", COLOR_YELLOW, "", "24", False, False),
                    (soat.pin("rj10", "2"), horis.pin("oat", "3"), "OAT GND", COLOR_BLACK, "", "24", False, False),
                ], notes="Kanardia S-OAT to Horis (reversed Table 6 pinout)")
        # UPS-L backup power (Horis / EMSIS / Digi / Combo ONLY — NOT Nesis/Seru!)
        upsls = [b for b in rboxes if b.comp_id == "kanardia-upsl"]
        if upsls:
            ups = upsls[0]
            ok_targets = [b for b in rboxes if b.comp_id in ("kanardia-horis", "kanardia-emsis", "kanardia-digi", "kanardia-indu-combo")]
            if ok_targets:
                tgt = ok_targets[0]
                _add_bundle(builder, dw, dg, ds, f"{ups.label} → {tgt.label}", [
                    (ups.pin("pwr-out", "1"), tgt.pin("pwr", "1"), "Backup +12V", COLOR_RED, "", "20", False, False),
                    (ups.pin("pwr-out", "2"), tgt.pin("pwr", "2"), "Backup GND", COLOR_BLUE, "", "20", False, False),
                ], notes="Kanardia UPS-L backup power")
            elif any(b.comp_id in ("kanardia-nesis-iii", "kanardia-seru-v2") for b in rboxes):
                builder.add_advisory("warning", "Kanardia UPS-L is NOT rated for Nesis or Seru servos — use UPS-L only for Horis, EMSIS, Digi, or Combo.")
        builder.commit_group(
            group_id="grp-kanardia-dedicated",
            category="dedicated",
            title=f"Kanardia Dedicated Links ({len(ds)} links)",
            subtitle="Boxi II/Joyu stick, S-OAT probe & UPS-L backup power",
            summary=", ".join(ds),
            wires=dw,
            wire_groups=dg,
        )

    # --- Kanardia Nesis RS-232 -> echoUAT / Trig TC90 / Trig TT22 ---
    if include_serial:
        nesis = next((b for b in rboxes if b.comp_id == "kanardia-nesis-iii"), None)
        if nesis:
            sw: List[Dict[str, Any]] = []
            sg: List[Dict[str, Any]] = []
            ss: List[str] = []
            echo = next((b for b in rboxes if b.comp_id == "uavionix-echouat"), None)
            tc90 = next((b for b in rboxes if b.comp_id == "trig-tc90"), None)
            tt22 = next((b for b in rboxes if b.comp_id == "trig-tt21-tt22"), None)
            if echo and builder.is_pin_free(echo.pin("j1", "5")):
                _add_bundle(builder, sw, sg, ss, f"{echo.label} → {nesis.label} Port 2", [
                    (echo.pin("j1", "5"), nesis.pin("rs232-port2", "4"), "GDL90 TX→RX2", COLOR_WHITE, "", "22", False, False),
                    (echo.pin("j1", "1"), nesis.pin("rs232-port2", "6"), "Signal GND", COLOR_BLACK, "", "22", True, True),
                ], twisted=True)
            if tc90 and builder.is_pin_free(tc90.pin("j1", "6")):
                _add_bundle(builder, sw, sg, ss, f"{nesis.label} Port 3 ↔ {tc90.label}", [
                    (nesis.pin("rs232-port3", "5"), tc90.pin("j1", "6"), "Radio TX3→RX", COLOR_WHITE, "", "22", False, False),
                    (tc90.pin("j1", "5"), nesis.pin("rs232-port3", "4"), "Radio RX3←TX", COLOR_BLUE, "", "22", False, False),
                    (nesis.pin("rs232-port3", "6"), tc90.pin("j1", "4"), "Signal GND", COLOR_BLACK, "", "22", True, True),
                ], twisted=True)
            if tt22 and builder.is_pin_free(tt22.pin("j1", "5")):
                _add_bundle(builder, sw, sg, ss, f"{nesis.label} Port 4 → {tt22.label}", [
                    (nesis.pin("rs232-port4", "5"), tt22.pin("j1", "5"), "GPS Pos TX4→TT22", COLOR_WHITE, "", "22", False, False),
                    (nesis.pin("rs232-port4", "6"), tt22.pin("j1", "4"), "Signal GND", COLOR_BLACK, "", "22", True, True),
                ], twisted=True)
            builder.commit_group(
                group_id="grp-kanardia-serial",
                category="serial",
                title=f"Kanardia Nesis RS-232 Links ({len(ss)} ports)",
                subtitle="Nesis RS-232 ports to ADS-B, Trig Radio & Transponder",
                summary=", ".join(ss),
                wires=sw,
                wire_groups=sg,
            )

    # --- Kanardia Daqu / miniDaqu Engine Sensor Packs ---
    if include_sensors:
        daqu = next((b for b in rboxes if b.comp_id == "kanardia-daqu"), None)
        minidaqu = next((b for b in rboxes if b.comp_id == "kanardia-minidaqu"), None)
        sw = []
        sg = []
        ss = []
        for box in rboxes:
            cid = box.comp_id
            if cid == "kanardia-pack-rotax-912" and daqu:
                _add_bundle(builder, sw, sg, ss, f"{box.label} CHT/Airbox → {daqu.label}", [
                    (box.pin("cht-airbox-trim", sp), daqu.pin(ec, dp), f"CHT/Air {sp}", None, None, "22", False, ec == "block-rpm" and dp == "4")
                    for sp, ec, dp in [("1", "block-cht", "1"), ("2", "block-cht", "2"), ("3", "block-cht", "3"), ("4", "block-cht", "4"),
                                       ("5", "block-cht", "9"), ("6", "block-cht", "10"), ("7", "block-rpm", "4"), ("8", "block-cht", "11"), ("9", "block-cht", "12")]
                ], twisted=True)
                _add_bundle(builder, sw, sg, ss, f"{box.label} EGT 1-4 → {daqu.label}", [
                    (box.pin("egt-1-4", str(i)), daqu.pin("block-egt", str(i)), f"EGT {i}", None, None, "22", False, False) for i in range(1, 9)
                ], twisted=True)
                _add_bundle(builder, sw, sg, ss, f"{box.label} RPM/Flow/Curr → {daqu.label}", [
                    (box.pin("rpm-flow-curr-fl", sp), daqu.pin("block-rpm", dp), f"RPM/FF {sp}", None, None, "22", False, dp in ("3", "4"))
                    for sp, dp in [("1", "1"), ("2", "2"), ("3", "3"), ("4", "4"), ("5", "6"), ("6", "3"), ("7", "10"), ("8", "8"), ("9", "9"), ("10", "12"), ("11", "11")]
                ], twisted=True)
                _add_bundle(builder, sw, sg, ss, f"{box.label} Oil/Fuel/VBat → {daqu.label}", [
                    (box.pin("oil-fuel-vbat", sp), daqu.pin("block-oil", dp), f"Oil/Fuel {sp}", None, None, "22", False, dp in ("7", "8"))
                    for sp, dp in [("1", "2"), ("2", "10"), ("3", "1"), ("4", "8"), ("5", "9"), ("6", "7"), ("7", "6"), ("8", "5"), ("9", "4"), ("10", "3"), ("11", "12"), ("12", "11")]
                ], twisted=True)
            elif cid == "kanardia-pack-lycoming-4cyl" and daqu:
                _add_bundle(builder, sw, sg, ss, f"{box.label} CHT/Carb → {daqu.label}", [
                    (box.pin("cht-carb", str(i)), daqu.pin("block-cht", str(i)), f"CHT/Carb {i}", None, None, "22", False, False) for i in range(1, 11)
                ], twisted=True)
                _add_bundle(builder, sw, sg, ss, f"{box.label} EGT 1-4 → {daqu.label}", [
                    (box.pin("egt-1-4", str(i)), daqu.pin("block-egt", str(i)), f"EGT {i}", None, None, "22", False, False) for i in range(1, 9)
                ], twisted=True)
                _add_bundle(builder, sw, sg, ss, f"{box.label} RPM/Flow/Curr → {daqu.label}", [
                    (box.pin("rpm-flow-curr-fl", sp), daqu.pin("block-rpm", dp), f"RPM/FF {sp}", None, None, "22", False, dp in ("3", "4"))
                    for sp, dp in [("1", "1"), ("2", "2"), ("3", "3"), ("4", "4"), ("5", "6"), ("6", "3"), ("7", "10"), ("8", "8"), ("9", "9"), ("10", "12"), ("11", "11")]
                ], twisted=True)
                _add_bundle(builder, sw, sg, ss, f"{box.label} Oil/Fuel/VBat → {daqu.label}", [
                    (box.pin("oil-fuel-vbat", sp), daqu.pin("block-oil", dp), f"Oil/Fuel {sp}", None, None, "22", False, dp in ("7", "8"))
                    for sp, dp in [("1", "8"), ("2", "10"), ("3", "7"), ("4", "8"), ("5", "9"), ("6", "7"), ("7", "6"), ("8", "5"), ("9", "12"), ("10", "11")]
                ], twisted=True)
            elif cid == "kanardia-pack-rotax-is":
                if minidaqu:
                    _add_bundle(builder, sw, sg, ss, f"{box.label} ECU HIC → {minidaqu.label}", [
                        (box.pin("ecu-hic", sp), minidaqu.pin("ecu", dp), lbl, None, None, "22", False, False)
                        for sp, dp, lbl in [("1", "6", "HIC A Lo"), ("2", "7", "HIC A Hi"), ("3", "4", "HIC B Hi"), ("4", "8", "HIC B Lo")]
                    ], twisted=True)
                    _add_bundle(builder, sw, sg, ss, f"{box.label} Aux Sensors → {minidaqu.label}", [
                        (box.pin("aux-sensors", sp), minidaqu.pin("sensors", dp), f"Aux {sp}", None, None, "22", False, dp in ("3", "4"))
                        for sp, dp in [("1", "4"), ("2", "5"), ("3", "3"), ("4", "4"), ("5", "6"), ("6", "3"), ("7", "7"), ("8", "9"), ("9", "8"), ("10", "12"), ("11", "10"), ("12", "11")]
                    ], twisted=True)
                elif daqu:
                    _add_bundle(builder, sw, sg, ss, f"{box.label} ECU HIC → {daqu.label}", [
                        (box.pin("ecu-hic", str(i)), daqu.pin("ecu-can", str(i)), f"ECU CAN {i}", None, None, "22", False, False) for i in range(1, 5)
                    ], twisted=True)
        builder.commit_group(
            group_id="grp-kanardia-sensors",
            category="sensors",
            title=f"Kanardia Daqu Engine Sensors ({len(ss)} bundles)",
            subtitle="Rotax 912 / Lycoming / Rotax iS engine sensor wiring to Daqu",
            summary=", ".join(ss[:5]),
            wires=sw,
            wire_groups=sg,
        )


# =============================================================================
# 5. uAvionix & Trig Avionics Dedicated / Serial Interconnects
# =============================================================================
def plan_uavionix_trig(
    builder: Any,
    rboxes: List[Any],
    *,
    include_dedicated: bool,
    include_serial: bool,
) -> None:
    av30s = [b for b in rboxes if b.comp_id == "uavionix-av-30-e"]
    av20s = [b for b in rboxes if b.comp_id == "uavionix-av-20-e"]
    avmags = [b for b in rboxes if b.comp_id == "uavionix-av-mag"]
    avlinks = [b for b in rboxes if b.comp_id == "uavionix-av-link"]
    echos = [b for b in rboxes if b.comp_id == "uavionix-echouat"]
    skyfyxs = [b for b in rboxes if b.comp_id == "uavionix-skyfyx"]
    tbxs = [b for b in rboxes if b.comp_id == "uavionix-tailbeaconx"]

    ty91s = [b for b in rboxes if b.comp_id == "trig-ty91-ty92"]
    tc90s = [b for b in rboxes if b.comp_id == "trig-tc90"]
    tt22s = [b for b in rboxes if b.comp_id == "trig-tt21-tt22"]
    tc20s = [b for b in rboxes if b.comp_id == "trig-tc20"]
    tn72s = [b for b in rboxes if b.comp_id == "trig-tn72"]

    if include_dedicated:
        dw: List[Dict[str, Any]] = []
        dg: List[Dict[str, Any]] = []
        ds: List[str] = []

        # AV-30-E <-> AV-Mag
        if av30s and avmags:
            av1, mag = av30s[0], avmags[0]
            _add_bundle(builder, dw, dg, ds, f"{av1.label} ↔ {mag.label}", [
                (av1.pin("j1", "13"), mag.pin("pigtail", "1"), "AV-Mag +7V", COLOR_RED, "", "22", False, False),
                (av1.pin("j1", "10"), mag.pin("pigtail", "2"), "AV-Mag GND", COLOR_BLACK, "", "22", False, True),
                (mag.pin("pigtail", "3"), av1.pin("j1", "6"), "AV-Mag TX→In", COLOR_BROWN, "", "22", True, False),
            ], twisted=True, notes="uAvionix AV-Mag to AV-30-E (config SERIAL 4 = AVMAG)")
            if len(av30s) >= 2:
                av2 = av30s[1]
                _add_bundle(builder, dw, dg, ds, f"{mag.label} → {av2.label} (Data Only)", [
                    (mag.pin("pigtail", "3"), av2.pin("j1", "6"), "AV-Mag Data", COLOR_BROWN, "", "22", True, False),
                    (av2.pin("j1", "10"), mag.pin("pigtail", "2"), "AV-Mag GND", COLOR_BLACK, "", "22", False, True),
                ], notes="2nd AV-30-E shares AV-Mag data only (NEVER connect Pin 13 +7V from 2nd AV-30-E!)")

        # AV-30-E <-> AV-Link inline pass-through
        for av, lnk in zip(av30s, avlinks):
            _add_bundle(builder, dw, dg, ds, f"{av.label} ↔ {lnk.label}", [
                (av.pin("j1", str(p)), lnk.pin("j1-av30", str(p)), f"AV-Link P{p}", None, None, "22", False, False)
                for p in range(1, 16)
            ], notes="AV-Link inline pass-through adapter mounted on AV-30-E rear DB-15")

        # Trig TY91/TY92 <-> TC90
        for ty, tc in zip(ty91s, tc90s):
            _add_bundle(builder, dw, dg, ds, f"{ty.label} ↔ {tc.label}", [
                (ty.pin("j1", "3"), tc.pin("j1", "2"), "TMAP A", COLOR_WHITE, "", "22", False, False),
                (ty.pin("j1", "4"), tc.pin("j1", "3"), "TMAP B", COLOR_BLUE, "", "22", False, False),
                (ty.pin("j1", "12"), tc.pin("j1", "9"), "TC90 +12V", COLOR_RED, "", "22", False, False),
                (tc.pin("j1", "8"), ty.pin("j1", "13"), "Remote ON", COLOR_YELLOW, "", "22", False, False),
                (ty.pin("j1", "9"), tc.pin("j1", "1"), "TC90 GND", COLOR_BLACK, "", "22", True, False),
                (ty.pin("j1", "9"), tc.pin("j1", "10"), "TC90 Pwr GND", COLOR_BLACK, "", "22", True, False),
            ], twisted=True, notes="Trig TY91/92 to TC90 control head (NEVER connect TC90 pin 9 directly to aircraft power!)")

        # Trig TT21/TT22 <-> TC20
        for tt, tc in zip(tt22s, tc20s):
            _add_bundle(builder, dw, dg, ds, f"{tt.label} ↔ {tc.label}", [
                (tt.pin("j1", "8"), tc.pin("j1", "2"), "TMAP A", COLOR_WHITE, "", "22", False, False),
                (tt.pin("j1", "9"), tc.pin("j1", "3"), "TMAP B", COLOR_BLUE, "", "22", False, False),
                (tt.pin("j1", "11"), tc.pin("j1", "8"), "TC20 +6.5V", COLOR_RED, "", "22", False, False),
                (tc.pin("j1", "7"), tt.pin("j1", "13"), "Remote ON", COLOR_YELLOW, "", "22", False, False),
                (tt.pin("j1", "10"), tc.pin("j1", "1"), "TC20 GND", COLOR_BLACK, "", "22", False, False),
                (tt.pin("j1", "12"), tc.pin("j1", "9"), "TC20 GND 2", COLOR_BLACK, "", "22", False, False),
            ], twisted=True, notes="Trig TT21/22 to TC20 control head (6.5V regulated supply from TT21/22)")

        builder.commit_group(
            group_id="grp-uavionix-trig-dedicated",
            category="dedicated",
            title=f"uAvionix & Trig Dedicated Links ({len(ds)} links)",
            subtitle="AV-Mag, AV-Link, Trig TC90 & TC20 control head interconnects",
            summary=", ".join(ds),
            wires=dw,
            wire_groups=dg,
        )

    if include_serial:
        sw: List[Dict[str, Any]] = []
        sg: List[Dict[str, Any]] = []
        ss: List[str] = []

        # AV-30-E / AV-20-E <-> tailBeaconX
        if tbxs:
            tbx = tbxs[0]
            if av30s:
                _add_bundle(builder, sw, sg, ss, f"{av30s[0].label} ↔ {tbx.label}", [
                    (av30s[0].pin("j1", "5"), tbx.pin("pigtail", "3"), "UCP TX→RXD", COLOR_ORANGE, "", "22", False, False),
                    (tbx.pin("pigtail", "4"), av30s[0].pin("j1", "4"), "UCP TXD→RX", COLOR_GRAY, "", "22", True, False),
                ], twisted=True, notes="AV-30-E control of tailBeaconX (2400 bps UCP; SERIAL 2 = BEACON X)")
                if len(av30s) >= 2:
                    _add_bundle(builder, sw, sg, ss, f"{tbx.label} GPS → {av30s[1].label}", [
                        (tbx.pin("pigtail", "4"), av30s[1].pin("j1", "2"), "BCNX GPS In", COLOR_GRAY, "", "22", True, False),
                    ], notes="2nd AV-30-E receives tailBeaconX GPS (SERIAL 1 = BCNX GPS)")
            elif av20s:
                _add_bundle(builder, sw, sg, ss, f"{av20s[0].label} ↔ {tbx.label}", [
                    (av20s[0].pin("j1", "4"), tbx.pin("pigtail", "3"), "UCP TX→RXD", COLOR_ORANGE, "", "22", False, False),
                    (tbx.pin("pigtail", "4"), av20s[0].pin("j1", "3"), "UCP TXD→RX", COLOR_GRAY, "", "22", True, False),
                ], twisted=True, notes="AV-20-E control of tailBeaconX (2400 bps UCP)")

        # echoUAT <-> skyFYX GPS & Trig TMAP & AV-20-E GDL90
        if echos:
            echo = echos[0]
            if skyfyxs:
                sf = skyfyxs[0]
                _add_bundle(builder, sw, sg, ss, f"{sf.label} → {echo.label} GPS", [
                    (sf.pin("j1", "3"), echo.pin("j1", "6"), "WAAS GPS TX→RX", COLOR_WHITE, "", "22", False, False),
                    (sf.pin("j1", "1"), echo.pin("j1", "1"), "Signal GND", COLOR_BLACK, "", "22", True, True),
                ], twisted=True, notes="uAvionix skyFYX WAAS GPS to echoUAT COM2 (115200 NMEA)")
            if tc20s:
                _add_bundle(builder, sw, sg, ss, f"{echo.label} ↔ {tc20s[0].label} TMAP", [
                    (echo.pin("j1", "3"), tc20s[0].pin("j1", "2"), "TMAP A", COLOR_WHITE, "", "22", False, True),
                    (echo.pin("j1", "4"), tc20s[0].pin("j1", "3"), "TMAP B", COLOR_BLUE, "", "22", False, True),
                ], twisted=True, notes="echoUAT COM1 TMAP squawk/ident sync with Trig TC20")
            elif tt22s:
                _add_bundle(builder, sw, sg, ss, f"{echo.label} ↔ {tt22s[0].label} TMAP", [
                    (echo.pin("j1", "3"), tt22s[0].pin("j1", "2"), "TMAP A", COLOR_WHITE, "", "22", False, True),
                    (echo.pin("j1", "4"), tt22s[0].pin("j1", "3"), "TMAP B", COLOR_BLUE, "", "22", False, True),
                ], twisted=True, notes="echoUAT COM1 TMAP sync with Trig TT21/22")
            if av20s:
                _add_bundle(builder, sw, sg, ss, f"{echo.label} → {av20s[0].label} GDL90", [
                    (echo.pin("j1", "5"), av20s[0].pin("j1", "2"), "GDL90 TX→In", COLOR_WHITE, "", "22", True, False),
                ], notes="echoUAT GDL90 traffic/weather to AV-20-E")

        # Trig TN72 -> TT21/TT22 GPS Position In
        if tt22s and tn72s:
            _add_bundle(builder, sw, sg, ss, f"{tn72s[0].label} → {tt22s[0].label} GPS", [
                (tn72s[0].pin("j1", "7"), tt22s[0].pin("j1", "5"), "WAAS Pos Out→In", COLOR_WHITE, "", "22", False, False),
                (tn72s[0].pin("j1", "5"), tt22s[0].pin("j1", "4"), "Signal GND", COLOR_BLACK, "", "22", True, True),
            ], shielded=True, twisted=True, notes="Trig TN72 WAAS GPS position feed to TT21/TT22 (9600 bps)")

        builder.commit_group(
            group_id="grp-uavionix-trig-serial",
            category="serial",
            title=f"uAvionix & Trig Serial Links ({len(ss)} links)",
            subtitle="tailBeaconX UCP, echoUAT/skyFYX/TMAP & TN72 WAAS GPS",
            summary=", ".join(ss),
            wires=sw,
            wire_groups=sg,
        )


# =============================================================================
# 6. PS Engineering, Trig Audio Panels & IFR Navigators (Universal Cross-Wire)
# =============================================================================
_GMA340_PANEL_IDS = frozenset({
    "pse-pda360ex", "pse-pma450b", "pse-pma450c", "pse-pma8000g", "pse-pac15ex", "trig-tma45",
})

# COM transceiver specs: comp_id -> (conn_id, audio_hi, audio_lo, mic_hi, ptt_key)
_COM_RADIO_SPECS: Dict[str, Tuple[str, str, str, str, str]] = {
    "nav-gtn-650": ("p1003", "7", "18", "5", "11"),
    "nav-gnc-355": ("j3552", "7", "18", "5", "11"),
    "nav-gns-430w": ("p4002", "7", "19", "6", "4"),
    "nav-gns-530w": ("p5002", "7", "19", "6", "4"),
    "nav-gnc-255": ("p2001", "7", "18", "5", "11"),
    "nav-sl30": ("p1-com", "14", "13", "8", "4"),
    "nav-ifd540": ("p1002", "7", "19", "6", "4"),
    "nav-ifd440": ("p1002", "7", "19", "6", "4"),
    "trig-ty91-ty92": ("j1", "11", "10", "23", "15"),
    "trig-tx56-tx57": ("com-d25", "7", "17", "18", "23"),
    "acc-icom-a220": ("d25-main", "20", "22", "10", "16"),
    "g3x-gtr-20": ("j2001", "10", "29", "17", "35"),
    "g3x-gtr-200": ("j2001", "10", "29", "17", "35"),
    "g3x-gnc-255": ("j2001", "7", "18", "5", "11"),
    "g3x-gtr-225": ("j2001", "7", "18", "5", "11"),
    "g3x-gnc-355-gps-175": ("p3552", "7", "18", "5", "11"),
    "axis-gtr-20": ("j2001", "10", "29", "17", "35"),
    "dynon-sv-com-t25-t8": ("d25-comt", "2", "1", "23", "15"),
    "dynon-sv-com-760": ("d25-com760", "2", "1", "23", "15"),
    "dynon-sv-com-425": ("d15-com425", "10", "9", "1", "5"),
}

# NAV receiver audio specs: comp_id -> (conn_id, audio_hi, audio_lo)
_NAV_AUDIO_SPECS: Dict[str, Tuple[str, str, str]] = {
    "nav-gtn-650": ("p1004", "16", "17"),
    "nav-gns-430w": ("p4006", "16", "17"),
    "nav-gns-530w": ("p5006", "16", "17"),
    "nav-gnc-255": ("p2002", "16", "17"),
    "nav-sl30": ("p2-nav", "23", "20"),
    "nav-ifd540": ("p1006", "16", "17"),
    "nav-ifd440": ("p1006", "16", "17"),
    "g3x-gnc-255": ("j2002", "16", "17"),
    "trig-tx56-tx57": ("nav-hd44", "4", "5"),
}

# Alert audio sources: comp_id -> (conn_id, hi_pin, lo_pin)
_ALERT_AUDIO_SOURCES: Dict[str, Tuple[str, str, str]] = {
    "dynon-sv-hdx1100": ("d37-main", "13", "30"),
    "dynon-sv-hdx800": ("d37-main", "13", "30"),
    "dynon-sv-hdx1200": ("d37-main", "13", "30"),
    "g3x-gdu-460-465": ("p4602", "1", "18"),
    "g3x-gdu-450-455": ("p4502", "1", "18"),
    "g3x-gdu-470": ("p4702", "1", "18"),
    "axis-gdu-116bx": ("j1012", "1", "18"),
    "axis-gdu-80": ("j802", "1", "18"),
    "afsefis-af6600": ("d25-main", "18", "16"),
    "afsefis-af5600-5500-5400": ("d25-main", "18", "16"),
    "kanardia-nesis-iii": ("audio", "1", "2"),
    "uavionix-av-30-e": ("j1", "11", "12"),
    "uavionix-av-20-e": ("j1", "7", "8"),
    "nav-gtn-650": ("p1001", "4", "23"),
    "nav-gns-430w": ("p4001", "37", "38"),
    "nav-gns-530w": ("p5001", "37", "38"),
    "nav-ifd540": ("p1001", "37", "38"),
    "nav-ifd440": ("p1001", "37", "38"),
    "nav-gnx-375": ("j3751", "46", "47"),
    "nav-gi-275": ("j2751", "30", "48"),
    "g5-gmc-507": ("j7001", "13", "14"),
    "acc-ei-mvp50p": ("j1-d25", "23", "24"),
}

# IFR Navigator ARINC 429 specs: comp_id -> (gps_tx_conn, gps_tx_a, gps_tx_b, nav_tx_conn_or_None, nav_a, nav_b, rx_conn, rx_a, rx_b)
_IFR_NAV_ARINC: Dict[str, Tuple[str, str, str, Optional[str], str, str, str, str, str]] = {
    "nav-gtn-650": ("p1001", "10", "29", "p1004", "24", "23", "p1001", "48", "67"),
    "nav-gns-430w": ("p4001", "46", "47", "p4006", "24", "23", "p4001", "48", "49"),
    "nav-gns-530w": ("p5001", "46", "47", "p5006", "24", "23", "p5001", "48", "49"),
    "nav-ifd540": ("p1001", "46", "47", "p1006", "24", "23", "p1001", "48", "49"),
    "nav-ifd440": ("p1001", "46", "47", "p1006", "24", "23", "p1001", "48", "49"),
    "nav-gps-175": ("j1751", "5", "6", None, "", "", "j1751", "27", "28"),
    "nav-gnc-355": ("j3551", "5", "6", None, "", "", "j3551", "27", "28"),
    "nav-gnx-375": ("j3752", "1", "2", None, "", "", "j3751", "27", "28"),
}

# ARINC 429 Adapter specs: comp_id -> (conn_id, rx1_a, rx1_b, rx2_a, rx2_b, tx1_a, tx1_b)
_ARINC_ADAPTERS: Dict[str, Tuple[str, str, str, str, str, str, str]] = {
    "g3x-gad-29": ("j292", "23", "11", "22", "10", "24", "12"),
    "axis-gad-29": ("j292", "23", "11", "22", "10", "24", "12"),
    "g5-gad29b": ("j292", "23", "11", "22", "10", "24", "12"),
    "dynon-sv-arinc-429": ("d25-arinc", "23", "11", "22", "10", "24", "12"),
    "dynon-hs34": ("d25-nav", "23", "11", "22", "10", "24", "12"),
    "afsefis-sv-arinc-429": ("d25-arinc", "23", "11", "22", "10", "24", "12"),
    "grt-arinc-429": ("arinc-d9", "1", "2", "3", "4", "5", "9"),
    "grt-horizon-hxr": ("conn-c", "1", "2", "3", "4", "5", "9"),
    "nav-gi-275": ("j2751", "52", "33", "72", "14", "16", "55"),
}


def plan_ps_engineering_and_navigators(
    builder: Any,
    rboxes: List[Any],
    *,
    include_arinc: bool,
    include_audio: bool,
    include_ethernet: bool,
) -> None:
    # --- 1. PS Engineering & Trig Audio Panels ---
    if include_audio:
        aw: List[Dict[str, Any]] = []
        ag: List[Dict[str, Any]] = []
        asum: List[str] = []

        gma340_panel = next((b for b in rboxes if b.comp_id in _GMA340_PANEL_IDS), None)
        gma_garmin = next((b for b in rboxes if b.comp_id in ("g3x-gma-240-245", "g3x-gma-240")), None)
        tma44 = next((b for b in rboxes if b.comp_id == "trig-tma44"), None)
        pm3000 = next((b for b in rboxes if b.comp_id in ("pse-pm3000", "pse-pri30ex")), None)
        coms = [b for b in rboxes if b.comp_id in _COM_RADIO_SPECS]
        navs = [b for b in rboxes if b.comp_id in _NAV_AUDIO_SPECS]
        alerts = [b for b in rboxes if b.comp_id in _ALERT_AUDIO_SOURCES]

        if gma340_panel or gma_garmin:
            ap = gma340_panel or gma_garmin
            ap_cid = "j1" if gma340_panel else "p2401"
            com_slots = [("COM 1", "9", "10", "11", "12"), ("COM 2", "13", "14", "15", "30")]
            for radio, (clbl, p_hi, p_lo, p_mic, p_ptt) in zip(coms, com_slots):
                rc, r_hi, r_lo, r_mic, r_ptt = _COM_RADIO_SPECS[radio.comp_id]
                _add_bundle(builder, aw, ag, asum, f"{radio.label} ↔ {ap.label} {clbl}", [
                    (radio.pin(rc, r_hi), ap.pin(ap_cid, p_hi), f"{clbl} Audio+", COLOR_WHITE, "", "22", False, False),
                    (radio.pin(rc, r_lo), ap.pin(ap_cid, p_lo), f"{clbl} Audio-", COLOR_BLACK, "", "22", False, False),
                    (ap.pin(ap_cid, p_mic), radio.pin(rc, r_mic), f"{clbl} Mic", COLOR_BLUE, "", "22", False, False),
                    (ap.pin(ap_cid, p_ptt), radio.pin(rc, r_ptt), f"{clbl} PTT*", COLOR_ORANGE, "", "22", False, False),
                ], shielded=True, notes=f"{clbl} shielded audio/mic/PTT to {ap.label}")
            nav_slots = [("NAV 1", "17", "18"), ("NAV 2", "19", "20")]
            for nr, (nlbl, p_hi, p_lo) in zip(navs, nav_slots):
                nc, n_hi, n_lo = _NAV_AUDIO_SPECS[nr.comp_id]
                _add_bundle(builder, aw, ag, asum, f"{nr.label} → {ap.label} {nlbl}", [
                    (nr.pin(nc, n_hi), ap.pin(ap_cid, p_hi), f"{nlbl} Audio+", COLOR_WHITE, "", "22", False, False),
                    (nr.pin(nc, n_lo), ap.pin(ap_cid, p_lo), f"{nlbl} Audio-", COLOR_BLACK, "", "22", False, False),
                ], shielded=True)
            unsw_slots = [("Unsw 1", "31", "32"), ("Unsw 2", "44", "43"), ("Unsw 3", "29", "32")]
            for src, (ulbl, p_hi, p_lo) in zip(alerts, unsw_slots):
                sc, s_hi, s_lo = _ALERT_AUDIO_SOURCES[src.comp_id]
                _add_bundle(builder, aw, ag, asum, f"{src.label} Alerts → {ap.label} {ulbl}", [
                    (src.pin(sc, s_hi), ap.pin(ap_cid, p_hi), f"{ulbl} Audio+", COLOR_WHITE, "", "22", True, False),
                    (src.pin(sc, s_lo), ap.pin(ap_cid, p_lo), f"{ulbl} Audio-", COLOR_BLACK, "", "22", True, True),
                ], shielded=True, notes=f"Alert audio to {ap.label} {ulbl}")
            # GDL 69A SiriusXM stereo audio -> GMA 240/245 Music 1
            if gma_garmin:
                gdl69 = next((b for b in rboxes if b.comp_id == "g3x-gdl-69-69a"), None)
                if gdl69:
                    _add_bundle(builder, aw, ag, asum, f"{gdl69.label} SXM → {gma_garmin.label}", [
                        (gdl69.pin("p691", "19"), gma_garmin.pin("p2402", "23"), "SXM Audio L", COLOR_WHITE, "", "22", False, False),
                        (gdl69.pin("p691", "18"), gma_garmin.pin("p2402", "24"), "SXM Audio R", COLOR_BLUE, "", "22", False, False),
                        (gdl69.pin("p691", "17"), gma_garmin.pin("p2402", "25"), "SXM Audio Lo", COLOR_BLACK, "", "22", False, False),
                    ], shielded=True, notes="GDL 69A SiriusXM audio to GMA Music 1")

        elif tma44:
            ap = tma44
            com_slots = [("COM 1", "6", "20", "4", "5"), ("COM 2", "36", "35", "34", "21")]
            for radio, (clbl, p_hi, p_lo, p_mic, p_ptt) in zip(coms, com_slots):
                rc, r_hi, r_lo, r_mic, r_ptt = _COM_RADIO_SPECS[radio.comp_id]
                _add_bundle(builder, aw, ag, asum, f"{radio.label} ↔ {ap.label} {clbl}", [
                    (radio.pin(rc, r_hi), ap.pin("j1", p_hi), f"{clbl} Audio+", COLOR_WHITE, "", "22", False, False),
                    (radio.pin(rc, r_lo), ap.pin("j1", p_lo), f"{clbl} Audio-", COLOR_BLACK, "", "22", False, False),
                    (ap.pin("j1", p_mic), radio.pin(rc, r_mic), f"{clbl} Mic", COLOR_BLUE, "", "22", False, False),
                    (ap.pin("j1", p_ptt), radio.pin(rc, r_ptt), f"{clbl} PTT*", COLOR_ORANGE, "", "22", False, False),
                ], shielded=True)
            for src, (ulbl, p_hi) in zip(alerts, (("Unsw 1", "7"), ("Unsw 2", "22"))):
                sc, s_hi, s_lo = _ALERT_AUDIO_SOURCES[src.comp_id]
                _add_bundle(builder, aw, ag, asum, f"{src.label} Alerts → {ap.label} {ulbl}", [
                    (src.pin(sc, s_hi), ap.pin("j1", p_hi), f"{ulbl} Audio+", COLOR_WHITE, "", "22", True, False),
                    (src.pin(sc, s_lo), ap.pin("j1", "24"), "Audio GND", COLOR_BLACK, "", "22", True, True),
                ], shielded=True)

        elif pm3000:
            ap = pm3000
            if coms:
                rc, r_hi, _, r_mic, r_ptt = _COM_RADIO_SPECS[coms[0].comp_id]
                _add_bundle(builder, aw, ag, asum, f"{coms[0].label} ↔ {ap.label}", [
                    (coms[0].pin(rc, r_hi), ap.pin("j1", "14"), "Radio Audio", COLOR_WHITE, "", "22", False, False),
                    (ap.pin("j1", "25"), coms[0].pin(rc, r_mic), "Radio Mic", COLOR_BLUE, "", "22", False, False),
                    (ap.pin("j1", "12"), coms[0].pin(rc, r_ptt), "Radio PTT*", COLOR_ORANGE, "", "22", False, False),
                ], shielded=True)
            for src, (ulbl, p_hi) in zip(alerts, (("Unsw 1", "17"), ("Unsw 2", "4"))):
                sc, s_hi, _ = _ALERT_AUDIO_SOURCES[src.comp_id]
                _add_bundle(builder, aw, ag, asum, f"{src.label} Alerts → {ap.label} {ulbl}", [
                    (src.pin(sc, s_hi), ap.pin("j1", p_hi), f"{ulbl} Audio", COLOR_WHITE, "", "22", True, False),
                ], shielded=True)

        builder.commit_group(
            group_id="grp-ps-trig-audio",
            category="audio",
            title=f"Audio Panel Interconnects ({len(asum)} links)",
            subtitle="COM1/COM2, NAV1/NAV2 & unswitched EFIS/navigator alert audio",
            summary=", ".join(asum[:5]),
            wires=aw,
            wire_groups=ag,
        )

    # --- 2. IFR Navigators <-> ARINC 429 Adapters & Standby Instruments ---
    if include_arinc:
        arw: List[Dict[str, Any]] = []
        arg: List[Dict[str, Any]] = []
        ars: List[str] = []

        ifr_navs = [b for b in rboxes if b.comp_id in _IFR_NAV_ARINC]
        adapters = [b for b in rboxes if b.comp_id in _ARINC_ADAPTERS]
        md302s = [b for b in rboxes if b.comp_id == "nav-md302-sam"]

        if ifr_navs and adapters:
            nav = ifr_navs[0]
            g_cid, g_a, g_b, n_cid, n_a, n_b, r_cid, r_a, r_b = _IFR_NAV_ARINC[nav.comp_id]
            for adap in adapters:
                ac, rx1_a, rx1_b, rx2_a, rx2_b, tx1_a, tx1_b = _ARINC_ADAPTERS[adap.comp_id]
                _add_bundle(builder, arw, arg, ars, f"ARINC GPS: {nav.label} → {adap.label}", [
                    (nav.pin(g_cid, g_a), adap.pin(ac, rx1_a), "A429 GPS A", COLOR_WHITE, "", "22", True, False),
                    (nav.pin(g_cid, g_b), adap.pin(ac, rx1_b), "A429 GPS B", COLOR_BLUE, "", "22", True, False),
                ], shielded=True, twisted=True, notes="IFR Navigator GPS ARINC 429 TX to EFIS/Adapter RX 1")
                if n_cid:
                    _add_bundle(builder, arw, arg, ars, f"ARINC NAV: {nav.label} → {adap.label}", [
                        (nav.pin(n_cid, n_a), adap.pin(ac, rx2_a), "A429 NAV A", COLOR_WHITE, "", "22", True, False),
                        (nav.pin(n_cid, n_b), adap.pin(ac, rx2_b), "A429 NAV B", COLOR_BLUE, "", "22", True, False),
                    ], shielded=True, twisted=True, notes="IFR Navigator VOR/ILS ARINC 429 TX to EFIS/Adapter RX 2")
                _add_bundle(builder, arw, arg, ars, f"ARINC EFIS: {adap.label} → {nav.label}", [
                    (adap.pin(ac, tx1_a), nav.pin(r_cid, r_a), "A429 EFIS A", COLOR_WHITE, "", "22", True, False),
                    (adap.pin(ac, tx1_b), nav.pin(r_cid, r_b), "A429 EFIS B", COLOR_BLUE, "", "22", True, False),
                ], shielded=True, twisted=True, notes="EFIS/Air Data ARINC 429 TX to IFR Navigator RX 1")
                break  # Primary adapter feeds Nav RX 1 cleanly

        # GNC 255 VOR/ILS ARINC 429 Out -> Adapter NAV RX 2 A/B
        gnc255s = [b for b in rboxes if b.comp_id in ("nav-gnc-255", "g3x-gnc-255")]
        if gnc255s and adapters:
            gnc = gnc255s[0]
            ncid = "p2002" if gnc.comp_id == "nav-gnc-255" else "j2002"
            adap = adapters[0]
            ac, _, _, rx2_a, rx2_b, _, _ = _ARINC_ADAPTERS[adap.comp_id]
            _add_bundle(builder, arw, arg, ars, f"ARINC NAV: {gnc.label} → {adap.label}", [
                (gnc.pin(ncid, "24"), adap.pin(ac, rx2_a), "VOR/ILS A", COLOR_WHITE, "", "22", True, False),
                (gnc.pin(ncid, "23"), adap.pin(ac, rx2_b), "VOR/ILS B", COLOR_BLUE, "", "22", True, False),
            ], shielded=True, twisted=True, notes="GNC 255 VOR/ILS ARINC 429 output to EFIS/Adapter NAV RX")

        if md302s:
            md = md302s[0]
            builder.add_advisory("info", "Mid-Continent MD302 SAM: confirm MCIA Config Module PCB (9017184-1) is installed inside the J1 15-pin backshell.")
            if adapters:
                adap = adapters[0]
                ac, _, _, rx2_a, rx2_b, tx1_a, tx1_b = _ARINC_ADAPTERS[adap.comp_id]
                _add_bundle(builder, arw, arg, ars, f"ARINC: {md.label} ↔ {adap.label}", [
                    (md.pin("j1", "8"), adap.pin(ac, rx2_a), "SAM Out A", COLOR_WHITE, "", "22", False, False),
                    (md.pin("j1", "3"), adap.pin(ac, rx2_b), "SAM Out B", COLOR_BLUE, "", "22", False, False),
                    (adap.pin(ac, tx1_a), md.pin("j1", "12"), "EFIS→SAM A", COLOR_WHITE, "", "22", True, False),
                    (adap.pin(ac, tx1_b), md.pin("j1", "13"), "EFIS→SAM B", COLOR_BLUE, "", "22", True, False),
                ], shielded=True, twisted=True, notes="MD302 SAM ARINC 429 heading/baro link")

        # Dual Avidyne IFD CrossSync
        ifds = [b for b in rboxes if b.comp_id in ("nav-ifd540", "nav-ifd440")]
        if len(ifds) >= 2:
            _add_bundle(builder, arw, arg, ars, f"IFD CrossSync: {ifds[0].label} ↔ {ifds[1].label}", [
                (ifds[0].pin("p1001", "41"), ifds[1].pin("p1001", "42"), "CrossSync 1→2", COLOR_WHITE, "", "22", False, False),
                (ifds[1].pin("p1001", "41"), ifds[0].pin("p1001", "42"), "CrossSync 2→1", COLOR_BLUE, "", "22", False, False),
            ], twisted=True, notes="Dual Avidyne IFD CrossSync (max 8 ft wire)")

        builder.commit_group(
            group_id="grp-ifr-arinc",
            category="arinc",
            title=f"IFR Navigator ARINC 429 Links ({len(ars)} pairs)",
            subtitle="GPS, VOR/ILS & EFIS/Air Data ARINC 429 shielded twisted pairs",
            summary=", ".join(ars[:5]),
            wires=arw,
            wire_groups=arg,
        )

    # --- 3. GI 275 <-> GTN 650 HSDB Ethernet ---
    if include_ethernet:
        gi275 = next((b for b in rboxes if b.comp_id == "nav-gi-275"), None)
        gtn650 = next((b for b in rboxes if b.comp_id == "nav-gtn-650"), None)
        if gi275 and gtn650:
            ew: List[Dict[str, Any]] = []
            eg: List[Dict[str, Any]] = []
            es: List[str] = []
            _add_bundle(builder, ew, eg, es, f"HSDB: {gi275.label} ↔ {gtn650.label}", [
                (gi275.pin("j2751", "46"), gtn650.pin("p1002", "6"), "HSDB Out A→In A", COLOR_WHITE, COLOR_ORANGE, "24", False, False),
                (gi275.pin("j2751", "47"), gtn650.pin("p1002", "7"), "HSDB Out B→In B", COLOR_ORANGE, "", "24", False, False),
                (gtn650.pin("p1002", "8"), gi275.pin("j2751", "65"), "HSDB In A←Out A", COLOR_WHITE, COLOR_GREEN, "24", False, False),
                (gtn650.pin("p1002", "9"), gi275.pin("j2751", "66"), "HSDB In B←Out B", COLOR_GREEN, "", "24", False, False),
            ], shielded=True, twisted=True, notes="Garmin GI 275 to GTN 650 HSDB Ethernet")
            builder.commit_group(
                group_id="grp-gi275-hsdb",
                category="ethernet",
                title="GI 275 ↔ GTN 650 HSDB Ethernet",
                subtitle="4-wire shielded aircraft Cat5 HSDB cross-link",
                summary=", ".join(es),
                wires=ew,
                wire_groups=eg,
            )


# =============================================================================
# 7. Experimental Accessories (TCW IBBS, AeroCruze 100, EI, Icom, B&C, AeroLEDs)
# =============================================================================
def plan_experimental_accessories(
    builder: Any,
    rboxes: List[Any],
    *,
    include_dedicated: bool,
    include_serial: bool,
) -> None:
    if include_dedicated:
        dw: List[Dict[str, Any]] = []
        dg: List[Dict[str, Any]] = []
        ds: List[str] = []

        # 1. TCW IBBS -> ACM / G3X / AFS / GRT
        ibbs = next((b for b in rboxes if b.comp_id == "acc-tcw-ibbs"), None)
        if ibbs:
            acm = next((b for b in rboxes if b.comp_id in ("acm-ecb", "acm-fused")), None)
            if acm and builder.is_pin_free(acm.pin("backup-bat", "1")):
                _add_bundle(builder, dw, dg, ds, f"{ibbs.label} ↔ {acm.label}", [
                    (ibbs.pin("d15-main", "12"), acm.pin("backup-bat", "1"), "PFD Backup", COLOR_RED, "", "20", False, False),
                    (ibbs.pin("d15-main", "13"), acm.pin("backup-bat", "5"), "MFD Backup", COLOR_RED, "", "20", False, False),
                    (acm.pin("backup-bat", "2"), ibbs.pin("d15-main", "5"), "Charge Pwr", COLOR_ORANGE, "", "20", False, False),
                    (acm.pin("backup-bat", "3"), ibbs.pin("d15-main", "7"), "Pass-Thru 2", COLOR_WHITE, "", "22", False, False),
                    (acm.pin("backup-bat", "4"), ibbs.pin("d15-main", "8"), "Pass-Thru 3", COLOR_WHITE, "", "22", False, False),
                    (acm.pin("backup-bat", "6"), ibbs.pin("d15-main", "9"), "IBBS GND 1", COLOR_BLACK, "", "20", True, False),
                    (acm.pin("backup-bat", "6"), ibbs.pin("d15-main", "1"), "Backup En", COLOR_BLACK, "", "22", True, False),
                    (acm.pin("backup-bat", "7"), ibbs.pin("d15-main", "10"), "IBBS GND 2", COLOR_BLACK, "", "22", False, False),
                    (acm.pin("backup-bat", "9"), ibbs.pin("d15-main", "11"), "IBBS GND 3", COLOR_BLACK, "", "22", False, False),
                ], notes="TCW IBBS to AFS ACM BACKUP BAT (P/N 57260)")
            else:
                # Garmin G3X Power 2 backup distribution
                g3x_targets = [
                    (b, "p4602" if b.comp_id == "g3x-gdu-460-465" else ("p4502" if b.comp_id == "g3x-gdu-450-455" else "p4702"), "31")
                    for b in rboxes if b.comp_id in ("g3x-gdu-460-465", "g3x-gdu-450-455", "g3x-gdu-470")
                ] + [(b, "j251", "8") for b in rboxes if b.comp_id in ("g3x-gsu-25", "axis-gsu-25")] + [(b, "j241", "8") for b in rboxes if b.comp_id in ("g3x-gea-24", "axis-gea-24")]
                if g3x_targets:
                    ib_pairs = [
                        (ibbs.pin("d15-main", out_p), tb.pin(tc, tp), f"{tb.label} Pwr 2", COLOR_RED, "", "20", False, False)
                        for (tb, tc, tp), out_p in zip(g3x_targets, ("15", "14", "13", "12"))
                    ]
                    gea24 = next((b for b in rboxes if b.comp_id in ("g3x-gea-24", "axis-gea-24")), None)
                    if gea24:
                        ib_pairs.append((ibbs.pin("d15-main", "2"), gea24.pin("j244", "28"), "IBBS Volts 2", COLOR_YELLOW, "", "22", False, False))
                    _add_bundle(builder, dw, dg, ds, f"{ibbs.label} → Garmin G3X Backup", ib_pairs, notes="TCW IBBS backup Power 2 to G3X LRUs")

        # 2. AeroCruze 100 <-> Pitch & Roll Servos
        ac100 = next((b for b in rboxes if b.comp_id == "acc-aerocruze-100"), None)
        if ac100:
            psrv = next((b for b in rboxes if b.comp_id == "acc-aerocruze-pitch-servo"), None)
            rsrv = next((b for b in rboxes if b.comp_id == "acc-aerocruze-roll-servo"), None)
            if psrv:
                _add_bundle(builder, dw, dg, ds, f"{ac100.label} ↔ {psrv.label}", [
                    (ac100.pin("p101", "4"), psrv.pin("j301", "6"), "Pitch Torque", COLOR_WHITE, "", "22", False, False),
                    (psrv.pin("j301", "7"), ac100.pin("p101", "5"), "Trim Sense", COLOR_YELLOW, "", "22", False, False),
                    (ac100.pin("p101", "8"), psrv.pin("j301", "5"), "Pitch Ctrl 1", COLOR_BLUE, "", "22", False, False),
                    (ac100.pin("p101", "9"), psrv.pin("j301", "4"), "Pitch Ctrl 2", COLOR_GREEN, "", "22", False, False),
                    (ac100.pin("p101", "10"), psrv.pin("j301", "3"), "Pitch Ctrl 3", COLOR_ORANGE, "", "22", False, False),
                    (ac100.pin("p101", "11"), psrv.pin("j301", "2"), "Pitch Ctrl 4", COLOR_PURPLE, "", "22", False, False),
                ], twisted=True, notes="AeroCruze 100 to Pitch Servo (8300-086)")
            if rsrv:
                _add_bundle(builder, dw, dg, ds, f"{ac100.label} ↔ {rsrv.label}", [
                    (ac100.pin("p101", "16"), rsrv.pin("j201", "6"), "Roll Torque", COLOR_WHITE, "", "22", False, False),
                    (ac100.pin("p101", "20"), rsrv.pin("j201", "4"), "Roll Ctrl 1", COLOR_BLUE, "", "22", False, False),
                    (ac100.pin("p101", "21"), rsrv.pin("j201", "5"), "Roll Ctrl 2", COLOR_GREEN, "", "22", False, False),
                    (ac100.pin("p101", "22"), rsrv.pin("j201", "3"), "Roll Ctrl 3", COLOR_ORANGE, "", "22", False, False),
                    (ac100.pin("p101", "23"), rsrv.pin("j201", "2"), "Roll Ctrl 4", COLOR_PURPLE, "", "22", False, False),
                ], twisted=True, notes="AeroCruze 100 to Roll Servo (swap J201 4/5 to reverse direction)")

        # 3. AeroLEDs Pulsar Strobe Sync, SunSpot WigWag & Aveo Engineering ZipTips Sync
        pulsars = [b for b in rboxes if b.comp_id == "acc-aeroleds-pulsar"]
        if len(pulsars) >= 2:
            for idx in range(len(pulsars) - 1):
                _add_bundle(builder, dw, dg, ds, f"Strobe Sync: {pulsars[idx].label} ↔ {pulsars[idx + 1].label}", [
                    (pulsars[idx].pin("pigtail-5", "4"), pulsars[idx + 1].pin("pigtail-5", "4"), "Strobe Sync", COLOR_GREEN, "", "20", True, True),
                ], notes="AeroLEDs Pulsar NSP strobe sync (NEVER connect Yellow wire to Xenon pack!)")
        sunspots = [b for b in rboxes if b.comp_id == "acc-aeroleds-sunspot"]
        if len(sunspots) >= 2:
            _add_bundle(builder, dw, dg, ds, f"WigWag: {sunspots[0].label} ↔ {sunspots[1].label}", [
                (sunspots[0].pin("terms-5", "4"), sunspots[1].pin("terms-5", "3"), "WigWag Sync", COLOR_BLUE, "", "20", False, False),
            ], notes="AeroLEDs SunSpot alternating WigWag (Slave -> Master)")

        # Aveo ZipTips Premiere (Gen 2)
        zt_prem = [b for b in rboxes if b.comp_id == "acc-aveo-ziptips-premiere"]
        if len(zt_prem) >= 2:
            for idx in range(len(zt_prem) - 1):
                a, b = zt_prem[idx], zt_prem[idx + 1]
                _add_bundle(builder, dw, dg, ds, f"ZipTips Premiere Sync: {a.label} ↔ {b.label}", [
                    (a.pin("cpc-16", "16"), b.pin("cpc-16", "16"), "Strobe Synchro", "#0284c7", "", "18", True, True),
                    (a.pin("cpc-16", "6"), b.pin("cpc-16", "6"), "Wig-Wag Synchro", COLOR_PURPLE, "", "18", False, False),
                    (a.pin("cpc-16", "14"), b.pin("cpc-16", "14"), "Wig-Wag Ctrl", COLOR_GREEN, "", "18", True, True),
                ], shielded=True, twisted=True, notes="Aveo ZipTips Premiere (Gen 2) Left ↔ Right Strobe/Wig-Wag sync & control")

        # Aveo ZipTips III (Gen 3)
        zt_g3 = [b for b in rboxes if b.comp_id == "acc-aveo-ziptips-gen3"]
        if len(zt_g3) >= 2:
            for tip in zt_g3:
                _add_bundle(builder, dw, dg, ds, f"{tip.label} Rear-Main Sync", [
                    (tip.pin("cpc-16", "13"), tip.pin("cpc-16", "16"), "Rear-Main Sync", COLOR_BLUE, "", "20", True, True),
                ], notes="Aveo ZipTips III local Rear Strobe Sync (Pin 13) ↔ Main Strobe Synchro (Pin 16)")
            for idx in range(len(zt_g3) - 1):
                a, b = zt_g3[idx], zt_g3[idx + 1]
                _add_bundle(builder, dw, dg, ds, f"ZipTips III Sync: {a.label} ↔ {b.label}", [
                    (a.pin("cpc-16", "16"), b.pin("cpc-16", "16"), "Strobe Synchro", COLOR_BLUE, "", "20", True, True),
                    (a.pin("cpc-16", "6"), b.pin("cpc-16", "6"), "Wig-Wag Synchro", COLOR_PURPLE, "", "20", False, False),
                    (a.pin("cpc-16", "14"), b.pin("cpc-16", "14"), "Wig-Wag Ctrl", COLOR_GREEN, "", "20", True, True),
                ], shielded=True, twisted=True, notes="Aveo ZipTips III (Gen 3) Left ↔ Right Strobe/Wig-Wag sync & control")
            builder.add_advisory(
                "warning",
                "Aveo ZipTips III (Gen 3) Master/Slave: ground Left Wingtip CPC-16 Pin 7 (M/S, White) to airframe GND and leave Right Wingtip Pin 7 NOT CONNECTED; tie Rear & Main feeds per tip (Pins 4+11 Nav, 5+15 Strobe, 9+12 Return).",
            )

        # Aveo ZipTips Vegas (Gen 4)
        zt_vegas = [b for b in rboxes if b.comp_id == "acc-aveo-ziptips-vegas"]
        if len(zt_vegas) >= 2:
            for idx in range(len(zt_vegas) - 1):
                a, b = zt_vegas[idx], zt_vegas[idx + 1]
                _add_bundle(builder, dw, dg, ds, f"ZipTips Vegas Sync: {a.label} ↔ {b.label}", [
                    (a.pin("molex-12", "10"), b.pin("molex-12", "10"), "Strobe/WW Sync", COLOR_BLUE, COLOR_WHITE, "20", True, True),
                    (a.pin("molex-12", "9"), b.pin("molex-12", "9"), "Wig-Wag Ctrl", COLOR_GREEN, "", "22", True, True),
                    (a.pin("molex-12", "8"), b.pin("molex-12", "8"), "Dimming Ctrl", COLOR_WHITE, "", "18", True, True),
                ], shielded=True, twisted=True, notes="Aveo ZipTips Vegas (Gen 4) Left ↔ Right Strobe/Wig-Wag/Dimming sync")

        # Shared Aveo ZipTips advisories (VP-X / GAD 27 Wig-Wag + RFI shielding)
        if zt_prem or zt_g3 or zt_vegas:
            if any(b.comp_id in ("vp-x-pro", "vp-x-sport", "g3x-gad-27", "axis-gad-27") for b in rboxes):
                builder.add_advisory(
                    "warning",
                    "Aveo ZipTips + VP-X / GAD 27: use Aveo's built-in Wig-Wag control & sync wires rather than externally power-cycling Landing/Taxi power pins via VP-X or a flasher (prevents LED driver delay and sync drift).",
                )
            builder.add_advisory(
                "info",
                "Aveo ZipTips wiring: run dedicated 16 AWG ground return wires back to the central fuselage ground bus and use shielded cable for Nav/Strobe/Sync lines to prevent COM/VOR RFI.",
            )

        # 4. TCW Safety-Trim <-> Ray Allen Trim Servos (when not driven by VP-X)
        st = next((b for b in rboxes if b.comp_id == "acc-tcw-safety-trim"), None)
        if st and not any(b.comp_id in ("vp-x-pro", "vp-x-sport") for b in rboxes):
            trims = [b for b in rboxes if b.comp_id == "vp-ray-allen-trim"]
            for srv, (lbl, pa, pb) in zip(trims, (("Elev Trim", "3", "4"), ("Ail Trim", "11", "12"))):
                _add_bundle(builder, dw, dg, ds, f"{st.label} → {srv.label} ({lbl})", [
                    (st.pin("d15-main", pa), srv.pin("leads", "4"), f"{lbl} Mtr A", COLOR_YELLOW, "", "22", False, False),
                    (st.pin("d15-main", pb), srv.pin("leads", "5"), f"{lbl} Mtr B", COLOR_ORANGE, "", "22", False, False),
                ], notes="TCW Safety-Trim motor output to Ray Allen trim servo")

        # 5. B&C LR3C + VP-PPS safety advisory
        if any(b.comp_id == "acc-bc-lr3c" for b in rboxes) and any(b.comp_id == "vp-pps" for b in rboxes):
            builder.add_advisory(
                "warning",
                "B&C LR3C/LR3D + VP-PPS safety: Field Supply (TB-7 Pin 6) MUST use a 5A mechanical CB (never PTC/solid-state), and Bus Sense (Pin 3, 1A/2A fuse) MUST go directly to the PPS ALT B-lead stud.",
            )

        # 6. Classic Dynon D10/D100 DSAB & EDC-D10A Compass
        edc = next((b for b in rboxes if b.comp_id == "dynon-edc-d10a"), None)
        classic_efis = [b for b in rboxes if b.comp_id in ("dynon-efis-d10a", "dynon-efis-d100", "dynon-flightdek-d180", "dynon-efis-d6")]
        if edc and classic_efis:
            ef = classic_efis[0]
            _add_bundle(builder, dw, dg, ds, f"{edc.label} ↔ {ef.label}", [
                (edc.pin("d9-edc", "1"), ef.pin("d25-efis", "24"), "EDC GND", COLOR_BLACK, "", "22", False, True),
                (edc.pin("d9-edc", "5"), ef.pin("d25-efis", "11"), "EDC Data B", COLOR_BLUE, "", "22", False, False),
                (edc.pin("d9-edc", "6"), ef.pin("d25-efis", "12"), "EDC +12V", COLOR_RED, "", "22", False, False),
                (edc.pin("d9-edc", "9"), ef.pin("d25-efis", "23"), "EDC Data A", COLOR_GREEN, "", "22", False, False),
            ], twisted=True, notes="Dynon EDC-D10A remote compass to Classic EFIS")
        dsab_nodes: List[Tuple[Any, str, str, str]] = []
        for b in rboxes:
            if b.comp_id in ("dynon-efis-d10a", "dynon-efis-d100", "dynon-flightdek-d180", "dynon-efis-d6"):
                dsab_nodes.append((b, "d25-efis", "4", "5"))
            elif b.comp_id in ("dynon-ems-d120", "dynon-ems-d10"):
                dsab_nodes.append((b, "d37-ems", "35", "34"))
            elif b.comp_id == "dynon-hs34":
                dsab_nodes.append((b, "d25-ctrl", "3", "16"))
            elif b.comp_id == "dynon-ap74":
                dsab_nodes.append((b, "d25-ap74", "3", "16"))
        if len(dsab_nodes) >= 2:
            for idx in range(len(dsab_nodes) - 1):
                ba, ca, aa, ba_p = dsab_nodes[idx]
                bb, cb, ab, bb_p = dsab_nodes[idx + 1]
                _add_bundle(builder, dw, dg, ds, f"DSAB: {ba.label} ↔ {bb.label}", [
                    (ba.pin(ca, aa), bb.pin(cb, ab), "DSAB A", COLOR_GREEN, "", "22", True, True),
                    (ba.pin(ca, ba_p), bb.pin(cb, bb_p), "DSAB B", COLOR_BLUE, "", "22", True, True),
                ], twisted=True, notes="Dynon Smart Avionics Bus (DSAB) A/B")

        # 7. Garmin GDL 82 <-> GA 35/36 WAAS GPS Antenna Coax
        gdl82 = next((b for b in rboxes if b.comp_id == "g3x-gdl-82"), None)
        ga35 = next((b for b in rboxes if b.comp_id == "g3x-ga-35-36"), None)
        if gdl82 and ga35:
            _add_bundle(builder, dw, dg, ds, f"{ga35.label} → {gdl82.label} GPS", [
                (ga35.pin("gps-tnc", "1"), gdl82.pin("gps-ant", "1"), "WAAS GPS Coax", COLOR_BLACK, "", "coax", False, False),
            ], notes="GA 35/36 WAAS GPS antenna coax to GDL 82")

        builder.commit_group(
            group_id="grp-exp-acc-dedicated",
            category="dedicated",
            title=f"Experimental Accessory Interconnects ({len(ds)} links)",
            subtitle="TCW IBBS, AeroCruze 100 servos, Safety-Trim & AeroLEDs sync",
            summary=", ".join(ds[:5]),
            wires=dw,
            wire_groups=dg,
        )

    # EI EDC-33P -> CGR-30P / MVP-50P Serial
    if include_serial:
        sw: List[Dict[str, Any]] = []
        sg: List[Dict[str, Any]] = []
        ss: List[str] = []
        edc = next((b for b in rboxes if b.comp_id == "acc-ei-edc33p"), None)
        cgr = next((b for b in rboxes if b.comp_id == "acc-ei-cgr30p"), None)
        mvp = next((b for b in rboxes if b.comp_id == "acc-ei-mvp50p"), None)
        if edc and cgr:
            _add_bundle(builder, sw, sg, ss, f"{edc.label} → {cgr.label}", [
                (edc.pin("top-d37", "18"), cgr.pin("j1-d25", "6"), "EDC 5V Serial", COLOR_WHITE, COLOR_GREEN, "22", False, False),
            ], notes="EI EDC-33P data link to CGR-30P")
        if edc and mvp:
            _add_bundle(builder, sw, sg, ss, f"{edc.label} → {mvp.label} RS-422", [
                (edc.pin("top-d37", "36"), mvp.pin("j1-d25", "12"), "EDC RS422+", COLOR_WHITE, "", "22", False, False),
                (edc.pin("top-d37", "18"), mvp.pin("j1-d25", "13"), "EDC RS422-", COLOR_WHITE, COLOR_GREEN, "22", False, False),
            ], twisted=True, notes="EI EDC-33P RS-422 data link to MVP-50P")
        builder.commit_group(
            group_id="grp-exp-acc-serial",
            category="serial",
            title=f"Accessory Serial Data Links ({len(ss)} links)",
            subtitle="Electronics International EDC-33P to CGR-30P / MVP-50P",
            summary=", ".join(ss),
            wires=sw,
            wire_groups=sg,
        )


# =============================================================================
# 8. Electronic Ignition & EFI (P-Mag / SDS / SureFly / Light Speed / Electroair)
# =============================================================================
_IGN_TACH_SPECS: Dict[str, Tuple[str, str, Optional[str], str, str, str, bool]] = {
    # comp_id -> (conn_id, tach_pin, gnd_pin_or_None, label, color, awg, warn_24v)
    "ign-emag-p114": ("ctrl-6p", "6", None, "Tach Out", COLOR_WHITE, "22", False),
    "ign-sds-cpi2": ("molex-14p-main", "3", None, "Tach Out 12V", COLOR_GREEN, "20", False),
    "ign-sds-em6-ecu": ("db25-main", "22", None, "Tach Out 12V", COLOR_YELLOW, "20", False),
    "ign-lse-plasma3": ("d15-input", "6", "13", "Tach Sig", COLOR_WHITE, "22", False),
    "ign-electroair-eis41000": ("c1-23p", "22", None, "Tach Out", COLOR_BLACK, "22", True),
}

_EMS_RPM_SLOTS: Dict[str, List[Tuple[str, str, Optional[str], str]]] = {
    # comp_id -> list of (conn_id, rpm_pin, gnd_pin_or_None, slot_label)
    "dynon-sv-ems-220": [("d37-ems", "32", None, "RPM Left"), ("d37-ems", "33", None, "RPM Right")],
    "dynon-sv-ems-221": [("d37-ems", "32", None, "RPM Left")],
    "afsefis-sv-ems-220": [("d37-ems", "32", None, "RPM Left"), ("d37-ems", "33", None, "RPM Right")],
    "afsefis-sv-ems-221": [("d37-ems", "32", None, "RPM Left")],
    "afsefis-af5000-int-ems": [("d37-int-ems", "33", None, "Elec RPM")],
    "g3x-gea-24": [("j243", "8", "7", "RPM 1"), ("j243", "6", "5", "RPM 2")],
    "axis-gea-24": [("j243", "8", "7", "RPM 1"), ("j243", "6", "5", "RPM 2")],
    "g3x-gsu-73": [("j732", "17", "18", "RPM 1"), ("j732", "36", "37", "RPM 2")],
    "axis-gea-110": [("j1102", "18", "37", "RPM 1"), ("j1102", "19", "38", "RPM 2")],
    "grt-eis-4000": [("conn-a", "12", None, "Tach 1"), ("conn-a", "24", None, "Tach 2")],
    "grt-eis-6000": [("conn-a", "12", None, "Tach 1"), ("conn-a", "24", None, "Tach 2")],
    "grt-remote-eis": [("conn-a", "12", None, "Tach 1"), ("conn-a", "24", None, "Tach 2")],
    "mgl-rdac-xf": [("tb-sensors", "5", None, "RPM 1"), ("tb-sensors", "4", None, "RPM 2")],
    "mgl-rdac-xg": [("d9-comm", "5", None, "RPM 1")],
    "mgl-rdac-vd": [("tb-sensors", "18", None, "RPM")],
    "kanardia-daqu": [("block-rpm", "12", "11", "Eng RPM")],
    "acc-ei-edc33p": [("bot-d37", "26", None, "RPM Ch1"), ("bot-d37", "25", None, "RPM Ch2")],
}

_EMS_FUEL_FLOW_PINS: Dict[str, Tuple[str, str, bool]] = {
    # comp_id -> (conn_id, pin_num, warn_pullup)
    "dynon-sv-ems-220": ("d37-ems", "14", False),
    "dynon-sv-ems-221": ("d37-ems", "14", False),
    "afsefis-sv-ems-220": ("d37-ems", "14", False),
    "afsefis-sv-ems-221": ("d37-ems", "14", False),
    "afsefis-af5000-int-ems": ("d37-int-ems", "14", False),
    "g3x-gea-24": ("j243", "23", False),
    "axis-gea-24": ("j243", "23", False),
    "g3x-gsu-73": ("j732", "19", False),
    "axis-gea-110": ("j1102", "15", False),
    "grt-eis-4000": ("conn-a", "14", True),
    "grt-eis-6000": ("conn-a", "14", True),
    "grt-remote-eis": ("conn-a", "14", True),
    "mgl-rdac-xf": ("tb-sensors", "2", True),
    "mgl-rdac-xg": ("d9-comm", "2", True),
}


def plan_ignition_efi(
    builder: Any,
    rboxes: List[Any],
    *,
    include_dedicated: bool,
    include_sensors: bool,
) -> None:
    emags = [b for b in rboxes if b.comp_id == "ign-emag-p114"]
    cpi2s = [b for b in rboxes if b.comp_id == "ign-sds-cpi2"]
    em6s = [b for b in rboxes if b.comp_id == "ign-sds-em6-ecu"]
    sds_ecus = cpi2s + em6s
    sds_progs = [b for b in rboxes if b.comp_id == "ign-sds-programmer"]
    sureflys = [b for b in rboxes if b.comp_id == "ign-surefly-sim"]
    plasmas = [b for b in rboxes if b.comp_id == "ign-lse-plasma3"]
    lse_halls = [b for b in rboxes if b.comp_id == "ign-lse-hall-sensor"]
    electroairs = [b for b in rboxes if b.comp_id == "ign-electroair-eis41000"]
    ea_coils = [b for b in rboxes if b.comp_id == "ign-electroair-ea2000-coil"]
    ea_maps = [b for b in rboxes if b.comp_id == "ign-electroair-ea5000-map"]
    ea_mths = [b for b in rboxes if b.comp_id == "ign-electroair-ea3000-mth"]
    ems_units = [b for b in rboxes if b.comp_id in _EMS_RPM_SLOTS]

    if not (emags or sds_ecus or sureflys or plasmas or electroairs):
        return

    # Safety advisories
    if emags or sureflys or electroairs or plasmas:
        builder.add_advisory(
            "warning",
            "Electronic ignition P-leads (P-Mag Pin 4, SureFly Term 3, Electroair C1 Pin 2, Plasma III Out Pin 1) are ground-to-kill ONLY — remove shower-of-sparks/vibrator starting aids and key-switch starting ground jumpers.",
        )
    if sureflys:
        if ems_units:
            builder.add_advisory(
                "info",
                "SureFly SIM has no dedicated square-wave tach pin — take RPM from Term 3 (P-Lead Kill) through your EFIS P-lead resistor/isolator or optional external SureFly TACH2.",
            )
        builder.add_advisory(
            "info",
            "SureFly SIM requires constant 8.5–30V via min 14 AWG + 10A CB (Term 1) and disconnecting temporary TIMING (Term 2) power after TDC sync.",
        )
    if sds_ecus:
        if any(b.comp_id in ("vp-x-pro", "vp-x-sport") for b in rboxes):
            builder.add_advisory(
                "warning",
                "SDS CPI-2 / EM-6 + VP-X safety: Do NOT feed SDS high-current coil or injector power (CPI-2 12P Pin 12, 10–15A) through VP-X electronic breakers — millisecond spikes can nuisance-trip in flight; use thermal breakers/fuses.",
            )
        builder.add_advisory(
            "warning",
            "SDS ECUs MUST ground to the airframe grounding bus (NEVER engine block; never switch any ground wire).",
        )
    if emags:
        builder.add_advisory(
            "info",
            "E-MAG / P-MAG requires 18 AWG engine-case ground (Pin 1), 3–5A switchable CB/power test switch (Pin 5), and blast-tube cooling.",
        )
    if plasmas:
        builder.add_advisory(
            "warning",
            "Light Speed Plasma III power (Input Pins 7/8 & 14/15, 5A 4-cyl / 7.5A 6-cyl pullable CB) MUST wire directly to Battery + / Battery - with mandatory alternator overvoltage protection.",
        )

    # --- 1. Electronic Ignition Tachometer & EM-6 Fuel Flow -> EMS / GEA / EIS ---
    if include_sensors and ems_units:
        sw: List[Dict[str, Any]] = []
        sg: List[Dict[str, Any]] = []
        ss: List[str] = []
        ems = ems_units[0]
        rpm_slots = _EMS_RPM_SLOTS[ems.comp_id]
        tach_sources = sorted(
            [b for b in rboxes if b.comp_id in _IGN_TACH_SPECS],
            key=lambda b: (b.x, b.y, b.box_id),
        )
        wired_dynon_std = False
        wired_ea_24v = False

        for src in tach_sources:
            scid, sp_sig, sp_gnd, slbl, scol, sawg, warn_24v = _IGN_TACH_SPECS[src.comp_id]
            p_sig = src.pin(scid, sp_sig)
            if p_sig is None:
                continue
            if not builder.is_pin_free(p_sig):
                builder.skipped_existing += 1
                continue
            chosen = None
            for ecid, ep_rpm, ep_gnd, elbl in rpm_slots:
                p_erpm = ems.pin(ecid, ep_rpm)
                if p_erpm is not None and builder.is_pin_free(p_erpm):
                    chosen = (ecid, ep_rpm, ep_gnd, elbl)
                    break
            if chosen is None:
                continue
            ecid, ep_rpm, ep_gnd, elbl = chosen
            pairs: List[Tuple[Any, Any, str, Optional[str], Optional[str], str, bool, bool]] = [
                (p_sig, ems.pin(ecid, ep_rpm), f"{slbl} → {elbl}", scol, "", sawg, False, False),
            ]
            shielded = False
            if sp_gnd and ep_gnd:
                pairs.append(
                    (src.pin(scid, sp_gnd), ems.pin(ecid, ep_gnd), "Tach Shield/GND", COLOR_BLACK, "", sawg, True, True)
                )
                shielded = True
            if _add_bundle(
                builder, sw, sg, ss, f"{src.label} Tach → {ems.label} {elbl}", pairs,
                shielded=shielded, twisted=shielded,
                notes="Electronic ignition square-wave tach output to EMS/GEA/EIS RPM input",
            ):
                if ems.comp_id in ("dynon-sv-ems-220", "dynon-sv-ems-221", "afsefis-sv-ems-220", "afsefis-sv-ems-221"):
                    wired_dynon_std = True
                if warn_24v:
                    wired_ea_24v = True

        if wired_dynon_std:
            builder.add_advisory(
                "warning",
                "Dynon/AFS SV-EMS RPM Std pins (32/33): remove external 30k ohm magneto resistors when wiring 10–16V square-wave electronic ignition tach outputs.",
            )
        if wired_ea_24v:
            builder.add_advisory(
                "warning",
                "Electroair EIS-41000 Tach Out (C1 Pin 22) outputs system voltage (12V or 24V) — verify EMS RPM input 24V tolerance on 28V aircraft.",
            )

        # Optional SDS EM-6 Fuel Flow Out -> EMS Fuel Flow In
        if em6s and ems.comp_id in _EMS_FUEL_FLOW_PINS:
            em6 = em6s[0]
            ff_src = em6.pin("molex-16p-inj", "2")
            ecid, ep_ff, warn_pullup = _EMS_FUEL_FLOW_PINS[ems.comp_id]
            ff_dst = ems.pin(ecid, ep_ff)
            if ff_src is not None and ff_dst is not None:
                if not builder.is_pin_free(ff_src):
                    builder.skipped_existing += 1
                elif builder.is_pin_free(ff_dst):
                    if _add_bundle(
                        builder, sw, sg, ss, f"{em6.label} Fuel Flow → {ems.label}",
                        [(ff_src, ff_dst, "Fuel Flow Out", COLOR_BROWN, "", "20", False, False)],
                        notes="SDS EM-6 injector fuel flow pulse output to EMS Fuel Flow In",
                    ) and warn_pullup:
                        builder.add_advisory(
                            "info",
                            f"SDS EM-6 Fuel Flow Out to {ems.label} may require a pull-up resistor per SDS/EFIS installation manual.",
                        )

        builder.commit_group(
            group_id="grp-ignition-tach",
            category="sensors",
            title=f"Ignition Tachometer & EFI Feeds ({len(ss)} links)",
            subtitle="Electronic ignition RPM outputs & SDS EM-6 fuel flow to EMS/GEA/EIS",
            summary=", ".join(ss[:5]),
            wires=sw,
            wire_groups=sg,
        )

    # --- 2. Dedicated Ignition Sub-Assembly Interconnects ---
    if include_dedicated:
        dw: List[Dict[str, Any]] = []
        dg: List[Dict[str, Any]] = []
        ds: List[str] = []

        # 2a. SDS ECU <-> SDS Aero Programmer (straight-through DB-9)
        for ecu, prog in zip(sds_ecus, sds_progs):
            if _add_bundle(
                builder, dw, dg, ds, f"{ecu.label} ↔ {prog.label}",
                [
                    (ecu.pin("db9-prog", str(p)), prog.pin("db9-ecu", str(p)), f"Prog Data {p}", COLOR_WHITE, "", "22", False, False)
                    for p in range(1, 10)
                ],
                shielded=True,
                notes="SDS ECU to Aero Programmer straight-through DB-9 data cable",
            ):
                builder.add_advisory(
                    "info",
                    "SDS Aero Programmer: plug programmer into DB-9 BEFORE powering ECU ON, and route cable away from spark plug/coil wires.",
                )

        # 2b. Light Speed Plasma III <-> Hall Sensor (PL2INPUT.DRW Rev F)
        for plasma, hall in zip(plasmas, lse_halls):
            _add_bundle(
                builder, dw, dg, ds, f"{plasma.label} ↔ {hall.label}",
                [
                    (plasma.pin("d15-input", "1"), hall.pin("d9-sensor", "2"), "Hall Ch A (+)", COLOR_WHITE, "", "22", False, False),
                    (plasma.pin("d15-input", "9"), hall.pin("d9-sensor", "3"), "Hall Ch A (-)", COLOR_BLUE, "", "22", False, False),
                    (plasma.pin("d15-input", "2"), hall.pin("d9-sensor", "6"), "Hall Ch B (+)", COLOR_WHITE, "", "22", False, False),
                    (plasma.pin("d15-input", "10"), hall.pin("d9-sensor", "7"), "Hall Ch B (-)", COLOR_BLUE, "", "22", False, False),
                    (plasma.pin("d15-input", "3"), hall.pin("d9-sensor", "9"), "Hall Ch C (+)", COLOR_WHITE, "", "22", False, False),
                    (plasma.pin("d15-input", "11"), hall.pin("d9-sensor", "4"), "Hall Ch C (-)", COLOR_BLUE, "", "22", False, False),
                    (plasma.pin("d15-input", "4"), hall.pin("d9-sensor", "1"), "Ch A Shield", COLOR_BLACK, "", "22", True, False),
                    (plasma.pin("d15-input", "4"), hall.pin("d9-sensor", "5"), "Ch C Shield", COLOR_BLACK, "", "22", True, False),
                    (plasma.pin("d15-input", "5"), hall.pin("d9-sensor", "8"), "Ch B Shield", COLOR_BLACK, "", "22", False, False),
                ],
                shielded=True, twisted=True,
                notes="Light Speed Plasma III to Hall/Direct Crank Sensor (PL2INPUT.DRW Rev F)",
            )

        # 2c. Dual Light Speed Plasma III timing interconnect (PL2PLUS.DRW Rev C)
        if len(plasmas) >= 2:
            p1, p2 = plasmas[0], plasmas[1]
            _add_bundle(
                builder, dw, dg, ds, f"Dual Timing Sync: {p1.label} ↔ {p2.label}",
                [
                    (p1.pin("d15-output", "8"), p2.pin("d15-output", "7"), "Dual Sync B→A", COLOR_WHITE, "", "22", False, False),
                    (p1.pin("d15-output", "7"), p2.pin("d15-output", "8"), "Dual Sync A→B", COLOR_BLUE, "", "22", False, False),
                    (p1.pin("d15-output", "15"), p2.pin("d15-output", "15"), "Dual Sync Shld", COLOR_BLACK, "", "22", False, False),
                ],
                shielded=True, twisted=True,
                notes="Dual Light Speed Plasma III cross-timing sync (PL2PLUS.DRW Rev C)",
            )
            builder.add_advisory(
                "info",
                "Dual Light Speed Plasma III indicator: wire optional 5100H1LC antiparallel dual-LED between Ign 1 & Ign 2 Output DB15 Pin 14 (+5V).",
            )

        # 2d. Electroair EIS-41000 <-> EA-2000 Coil, EA-5000 MAP, EA-3000 MTH
        for ea, coil in zip(electroairs, ea_coils):
            if _add_bundle(
                builder, dw, dg, ds, f"{ea.label} → {coil.label}",
                [
                    (ea.pin("c1-23p", "5"), coil.pin("c2-4p", "1"), "Coil Trig 1", COLOR_WHITE, "", "20", False, False),
                    (ea.pin("c1-23p", "6"), coil.pin("c2-4p", "2"), "Coil Trig 2", COLOR_WHITE, COLOR_BLUE, "20", False, False),
                    (ea.pin("c1-23p", "7"), coil.pin("c2-4p", "3"), "Coil Trig 3", COLOR_WHITE, COLOR_ORANGE, "20", False, False),
                ],
                twisted=True,
                notes="Electroair EIS-41000 C1 to EA-2000 Coil Pack C2 (IM EIS-41000 Fig. 16)",
            ):
                builder.add_advisory(
                    "warning",
                    "Electroair EA-2000 Coil Pack: wire C2 Pin 4 (Red) via a separate 10A CB to the Essential Bus; do not sharply bend capacitor heat-shrink.",
                )
        for ea, emap in zip(electroairs, ea_maps):
            if _add_bundle(
                builder, dw, dg, ds, f"{ea.label} ↔ {emap.label}",
                [
                    (ea.pin("c1-23p", "18"), emap.pin("c3-3p", "1"), "MAP Pin 1", COLOR_WHITE, "", "22", False, False),
                    (ea.pin("c1-23p", "20"), emap.pin("c3-3p", "2"), "MAP Pin 2", COLOR_WHITE, COLOR_ORANGE, "22", False, False),
                    (ea.pin("c1-23p", "19"), emap.pin("c3-3p", "3"), "MAP Pin 3", COLOR_WHITE, COLOR_BLUE, "22", False, False),
                ],
                shielded=True, twisted=True,
                notes="Electroair EIS-41000 C1 to EA-5000 MAP Sensor C3",
            ):
                builder.add_advisory(
                    "info",
                    "Electroair EA-5000 MAP Sensor: terminate C3 Pin 4 (White/Black shield) to MAP case ground.",
                )
        for ea, mth in zip(electroairs, ea_mths):
            if _add_bundle(
                builder, dw, dg, ds, f"{ea.label} ↔ {mth.label}",
                [
                    (ea.pin("c1-23p", "3"), mth.pin("c4-3p", "1"), "MTH Timing +", COLOR_WHITE, "", "22", False, False),
                    (ea.pin("c1-23p", "4"), mth.pin("c4-3p", "2"), "MTH Timing -", COLOR_WHITE, COLOR_BLUE, "22", False, False),
                ],
                shielded=True, twisted=True,
                notes="Electroair EIS-41000 C1 to EA-3000 Mag Timing Housing C4",
            ):
                builder.add_advisory(
                    "info",
                    "Electroair EA-3000 MTH: terminate C4 Pin 3 (White/Black) shield to ground.",
                )

        builder.commit_group(
            group_id="grp-ignition-dedicated",
            category="dedicated",
            title=f"Ignition & EFI Sub-Assemblies ({len(ds)} links)",
            subtitle="SDS Programmer, Plasma III Hall/Dual-Sync & Electroair Coil/MAP/MTH",
            summary=", ".join(ds[:5]),
            wires=dw,
            wire_groups=dg,
        )


# =============================================================================
# 9. Batteries, Alternators & Trim (EarthX / Plane-Power / B&C / Ray Allen)
# =============================================================================
_DYNON_GP_ORDER = ("9", "10", "11", "12", "4", "20", "21", "22", "23", "31", "6", "7", "8")
_GEA24_DISC_ORDER = ("40", "41", "42", "43")
_GEA110_DISC_ORDER = ("11", "31", "51", "71")


def _has_existing_edge_to_any(builder: Any, src_pin: Any, target_box: Any, conn_id: str, pin_nums: Sequence[str]) -> bool:
    if src_pin is None:
        return False
    for pn in pin_nums:
        tp = target_box.pin(conn_id, pn)
        if tp is not None and frozenset((src_pin.key, tp.key)) in builder.existing_edges:
            return True
    return False


def plan_power_trim(
    builder: Any,
    rboxes: List[Any],
    *,
    include_dedicated: bool,
) -> None:
    if not include_dedicated:
        return

    dw: List[Dict[str, Any]] = []
    dg: List[Dict[str, Any]] = []
    ds: List[str] = []

    # --- 1. EarthX Lithium Battery BMS Fault Monitoring ---
    earthx_batts = [b for b in rboxes if b.comp_id in ("pt-earthx-etx", "pt-earthx-etx900-vnt")]
    earthx_leds = [b for b in rboxes if b.comp_id == "pt-earthx-fault-led"]
    if earthx_batts:
        builder.add_advisory(
            "warning",
            "EarthX lithium batteries require independent crowbar overvoltage protection (OVP ≤ 16V, e.g. B&C LR3C/LR3D or OVM-14).",
        )
        if any(b.comp_id == "pt-earthx-etx900-vnt" for b in earthx_batts):
            builder.add_advisory(
                "info",
                "EarthX ETX900-VNT requires dual 1/4\" ID Teflon vent tubes routed overboard.",
            )

        for batt, led in zip(earthx_batts, earthx_leds):
            if _add_bundle(
                builder, dw, dg, ds, f"{batt.label} BMS → {led.label}",
                [(batt.pin("bms-fault", "1"), led.pin("leads-2", "2"), "BMS Fault*", COLOR_BLACK, "", "22", True, False)],
                notes="EarthX active-low BMS fault monitor to Remote Fault LED cathode",
            ):
                builder.add_advisory(
                    "info",
                    "EarthX Remote Fault LED: wire Pin 1 (Red Anode) to switched +12V bus via 0.25A–3A CB — NEVER use an incandescent bulb.",
                )

        # EarthX BMS Fault -> Dynon/AFS SV-EMS GP In or Garmin GEA 24/110 Discrete In
        dynon_ems = next((b for b in rboxes if b.comp_id in ("dynon-sv-ems-220", "dynon-sv-ems-221", "afsefis-sv-ems-220", "afsefis-sv-ems-221")), None)
        gea24 = next((b for b in rboxes if b.comp_id in ("g3x-gea-24", "axis-gea-24")), None)
        gea110 = next((b for b in rboxes if b.comp_id == "axis-gea-110"), None)
        for batt in earthx_batts:
            src_pin = batt.pin("bms-fault", "1")
            if src_pin is None:
                continue
            if dynon_ems:
                if _has_existing_edge_to_any(builder, src_pin, dynon_ems, "d37-ems", _DYNON_GP_ORDER):
                    builder.skipped_existing += 1
                else:
                    gp = next((p for p in _DYNON_GP_ORDER if dynon_ems.pin("d37-ems", p) and builder.is_pin_free(dynon_ems.pin("d37-ems", p))), None)
                    if gp:
                        _add_bundle(
                            builder, dw, dg, ds, f"{batt.label} BMS → {dynon_ems.label} GP",
                            [(src_pin, dynon_ems.pin("d37-ems", gp), "BMS Fault*", COLOR_BLACK, "", "22", True, False)],
                            notes="EarthX active-low BMS fault output to SV-EMS GP input (configure as Contact)",
                        )
            elif gea24:
                if _has_existing_edge_to_any(builder, src_pin, gea24, "j244", _GEA24_DISC_ORDER):
                    builder.skipped_existing += 1
                else:
                    dp = next((p for p in _GEA24_DISC_ORDER if gea24.pin("j244", p) and builder.is_pin_free(gea24.pin("j244", p))), None)
                    if dp:
                        _add_bundle(
                            builder, dw, dg, ds, f"{batt.label} BMS → {gea24.label} Disc",
                            [(src_pin, gea24.pin("j244", dp), "BMS Fault*", COLOR_BLACK, "", "22", True, False)],
                            notes="EarthX active-low BMS fault output to GEA 24 Discrete In",
                        )
            elif gea110:
                if _has_existing_edge_to_any(builder, src_pin, gea110, "j1102", _GEA110_DISC_ORDER):
                    builder.skipped_existing += 1
                else:
                    dp = next((p for p in _GEA110_DISC_ORDER if gea110.pin("j1102", p) and builder.is_pin_free(gea110.pin("j1102", p))), None)
                    if dp:
                        _add_bundle(
                            builder, dw, dg, ds, f"{batt.label} BMS → {gea110.label} Disc",
                            [(src_pin, gea110.pin("j1102", dp), "BMS Fault*", COLOR_BLACK, "", "22", True, False)],
                            notes="EarthX active-low BMS fault output to GEA 110 Discrete In",
                        )

    # --- 2. Ray Allen Trim Servos, REL-2, RP4/RP3, RS2, POS-12, Stick Grips ---
    ra_servos = sorted([b for b in rboxes if b.comp_id == "pt-ra-t2-t3-servo"], key=lambda b: (b.x, b.y, b.box_id))
    ra_rel2s = sorted([b for b in rboxes if b.comp_id == "pt-ra-rel2"], key=lambda b: (b.x, b.y, b.box_id))
    ra_inds = sorted([b for b in rboxes if b.comp_id in ("pt-ra-rp4", "pt-ra-rp3")], key=lambda b: (b.x, b.y, b.box_id))
    ra_rs2s = [b for b in rboxes if b.comp_id == "pt-ra-rs2"]
    ra_pos12s = [b for b in rboxes if b.comp_id == "pt-ra-pos12"]
    ra_g405s = [b for b in rboxes if b.comp_id == "pt-ra-g405-g407"]
    ra_g205s = [b for b in rboxes if b.comp_id == "pt-ra-g205-g207"]
    vpxs = [b for b in rboxes if b.comp_id in ("vp-x-pro", "vp-x-sport")]
    ap_panels = [b for b in rboxes if b.comp_id in ("dynon-sv-ap-panel", "afsefis-sv-ap-panel")]
    safety_trims = [b for b in rboxes if b.comp_id == "acc-tcw-safety-trim"]

    if ra_servos or ra_pos12s or ra_inds:
        builder.add_advisory(
            "warning",
            "Ray Allen position sensor safety: NEVER apply +12V to the Orange (+5V/+2.5V reference) wire — it permanently destroys the internal trim/flap potentiometer.",
        )

    # 2a. Motor & Stick Grip Control (REL-2 > VP-X > Dynon SV-AP-PANEL > TCW Safety-Trim > RS2)
    if ra_rel2s:
        for rel, srv in zip(ra_rel2s, ra_servos):
            _add_bundle(
                builder, dw, dg, ds, f"{rel.label} → {srv.label}",
                [
                    (rel.pin("leads-7", "6"), srv.pin("leads-5", "1"), "Trim Mtr 1", COLOR_WHITE, "", "22", False, False),
                    (rel.pin("leads-7", "7"), srv.pin("leads-5", "2"), "Trim Mtr 2", COLOR_GRAY, "", "22", False, False),
                ],
                twisted=True,
                notes="Ray Allen REL-2 relay deck motor output to T2/T3 trim servo",
            )
        builder.add_advisory(
            "info",
            "Ray Allen REL-2: jumper Pin 2 (Blue Servo Pwr) to Pin 1 (Red Relay Pwr +12V via 1A CB) if no SPD-1 speed controller is installed.",
        )
        if ra_g405s:
            grip = ra_g405s[0]
            _add_bundle(
                builder, dw, dg, ds, f"{grip.label} Pitch → {ra_rel2s[0].label}",
                [
                    (grip.pin("leads-8", "3"), ra_rel2s[0].pin("leads-7", "4"), "Trim Dn*", COLOR_RED, "", "22", False, False),
                    (grip.pin("leads-8", "5"), ra_rel2s[0].pin("leads-7", "5"), "Trim Up*", COLOR_GREEN, "", "22", False, False),
                ],
                notes="Ray Allen G405/G407 pitch trim switches to REL-2",
            )
            if len(ra_rel2s) >= 2:
                _add_bundle(
                    builder, dw, dg, ds, f"{grip.label} Roll → {ra_rel2s[1].label}",
                    [
                        (grip.pin("leads-8", "4"), ra_rel2s[1].pin("leads-7", "4"), "Trim Rt*", COLOR_ORANGE, "", "22", False, False),
                        (grip.pin("leads-8", "6"), ra_rel2s[1].pin("leads-7", "5"), "Trim Lt*", COLOR_BLUE, "", "22", False, False),
                    ],
                    notes="Ray Allen G405/G407 roll trim switches to 2nd REL-2",
                )
        elif ra_g205s:
            grip = ra_g205s[0]
            _add_bundle(
                builder, dw, dg, ds, f"{grip.label} Pitch → {ra_rel2s[0].label}",
                [
                    (grip.pin("grip-leads", "1"), ra_rel2s[0].pin("leads-7", "4"), "Trim Dn*", COLOR_WHITE, "", "22", False, False),
                    (grip.pin("grip-leads", "2"), ra_rel2s[0].pin("leads-7", "5"), "Trim Up*", COLOR_WHITE, "", "22", False, False),
                ],
                notes="Ray Allen G205/G207 pitch trim switches to REL-2",
            )
            if len(ra_rel2s) >= 2:
                _add_bundle(
                    builder, dw, dg, ds, f"{grip.label} Roll → {ra_rel2s[1].label}",
                    [
                        (grip.pin("grip-leads", "3"), ra_rel2s[1].pin("leads-7", "4"), "Trim Rt*", COLOR_WHITE, "", "22", False, False),
                        (grip.pin("grip-leads", "4"), ra_rel2s[1].pin("leads-7", "5"), "Trim Lt*", COLOR_WHITE, "", "22", False, False),
                    ],
                    notes="Ray Allen G205/G207 roll trim switches to 2nd REL-2",
                )
    elif vpxs:
        vpx = vpxs[0]
        vpx_servo_slots = [
            ("Pitch Trim", "11", "12", "8", "9", "10"),
            ("Roll Trim", "6", "7", "3", "4", "5"),
        ]
        for srv, (albl, pm1, pm2, pref, pgnd, psig) in zip(ra_servos, vpx_servo_slots):
            _add_bundle(
                builder, dw, dg, ds, f"{vpx.label} ↔ {srv.label} ({albl})",
                [
                    (vpx.pin("j1", pm1), srv.pin("leads-5", "1"), f"{albl} Mtr 1", COLOR_WHITE, "", "22", False, False),
                    (vpx.pin("j1", pm2), srv.pin("leads-5", "2"), f"{albl} Mtr 2", COLOR_GRAY, "", "22", False, False),
                    (vpx.pin("j1", pref), srv.pin("leads-5", "3"), f"{albl} +2.5V", COLOR_ORANGE, "", "22", False, False),
                    (vpx.pin("j1", pgnd), srv.pin("leads-5", "4"), f"{albl} GND", COLOR_BLUE, "", "22", False, False),
                    (srv.pin("leads-5", "5"), vpx.pin("j1", psig), f"{albl} Pos", COLOR_GREEN, "", "22", False, False),
                ],
                twisted=True,
                notes=f"VP-X J1 direct {albl.lower()} drive & position feedback to Ray Allen servo",
            )
        if ra_pos12s:
            pos = ra_pos12s[0]
            _add_bundle(
                builder, dw, dg, ds, f"{pos.label} → {vpx.label} Flap Pos",
                [
                    (vpx.pin("j1", "19"), pos.pin("leads-3", "1"), "Flap +2.5V", COLOR_ORANGE, "", "22", False, False),
                    (pos.pin("leads-3", "2"), vpx.pin("j1", "17"), "Flap Pos Sig", COLOR_GREEN, "", "22", False, False),
                    (vpx.pin("j1", "18"), pos.pin("leads-3", "3"), "Flap GND", COLOR_BLUE, "", "22", False, False),
                ],
                twisted=True,
                notes="Ray Allen POS-12 flap position sensor to VP-X J1",
            )
        if ra_g405s:
            grip = ra_g405s[0]
            _add_bundle(
                builder, dw, dg, ds, f"{grip.label} → {vpx.label} J2 Trim",
                [
                    (grip.pin("leads-8", "5"), vpx.pin("j2", "18"), "Pitch Up*", COLOR_GREEN, "", "22", False, False),
                    (grip.pin("leads-8", "3"), vpx.pin("j2", "19"), "Pitch Dn*", COLOR_RED, "", "22", False, False),
                    (grip.pin("leads-8", "6"), vpx.pin("j2", "16"), "Roll Lt*", COLOR_BLUE, "", "22", False, False),
                    (grip.pin("leads-8", "4"), vpx.pin("j2", "17"), "Roll Rt*", COLOR_ORANGE, "", "22", False, False),
                ],
                notes="Ray Allen G405/G407 trim switches to VP-X J2",
            )
        elif ra_g205s:
            grip = ra_g205s[0]
            _add_bundle(
                builder, dw, dg, ds, f"{grip.label} → {vpx.label} J2 Trim",
                [
                    (grip.pin("grip-leads", "2"), vpx.pin("j2", "18"), "Pitch Up*", COLOR_WHITE, "", "22", False, False),
                    (grip.pin("grip-leads", "1"), vpx.pin("j2", "19"), "Pitch Dn*", COLOR_WHITE, "", "22", False, False),
                    (grip.pin("grip-leads", "4"), vpx.pin("j2", "16"), "Roll Lt*", COLOR_WHITE, "", "22", False, False),
                    (grip.pin("grip-leads", "3"), vpx.pin("j2", "17"), "Roll Rt*", COLOR_WHITE, "", "22", False, False),
                ],
                notes="Ray Allen G205/G207 trim switches to VP-X J2",
            )
    elif ap_panels:
        app = ap_panels[0]
        for srv, (albl, pm1, pm2) in zip(ra_servos, (("Motor 1", "7", "8"), ("Motor 2", "14", "15"))):
            _add_bundle(
                builder, dw, dg, ds, f"{app.label} → {srv.label} ({albl})",
                [
                    (app.pin("d15-trim", pm1), srv.pin("leads-5", "1"), f"{albl} W1", COLOR_WHITE, "", "22", False, False),
                    (app.pin("d15-trim", pm2), srv.pin("leads-5", "2"), f"{albl} W2", COLOR_GRAY, "", "22", False, False),
                ],
                twisted=True,
                notes="Dynon SV-AP-PANEL built-in trim controller to Ray Allen servo",
            )
        if ra_g405s:
            grip = ra_g405s[0]
            _add_bundle(
                builder, dw, dg, ds, f"{grip.label} → {app.label} Trim",
                [
                    (grip.pin("leads-8", "5"), app.pin("d15-trim", "3"), "Pilot Trim Up", COLOR_GREEN, "", "22", False, False),
                    (grip.pin("leads-8", "3"), app.pin("d15-trim", "4"), "Pilot Trim Dn", COLOR_RED, "", "22", False, False),
                    (grip.pin("leads-8", "4"), app.pin("d15-trim", "10"), "Pilot Trim R", COLOR_ORANGE, "", "22", False, False),
                    (grip.pin("leads-8", "6"), app.pin("d15-trim", "11"), "Pilot Trim L", COLOR_BLUE, "", "22", False, False),
                ],
                notes="Ray Allen G405/G407 trim switches to Dynon SV-AP-PANEL",
            )
        elif ra_g205s:
            grip = ra_g205s[0]
            _add_bundle(
                builder, dw, dg, ds, f"{grip.label} → {app.label} Trim",
                [
                    (grip.pin("grip-leads", "2"), app.pin("d15-trim", "3"), "Pilot Trim Up", COLOR_WHITE, "", "22", False, False),
                    (grip.pin("grip-leads", "1"), app.pin("d15-trim", "4"), "Pilot Trim Dn", COLOR_WHITE, "", "22", False, False),
                    (grip.pin("grip-leads", "3"), app.pin("d15-trim", "10"), "Pilot Trim R", COLOR_WHITE, "", "22", False, False),
                    (grip.pin("grip-leads", "4"), app.pin("d15-trim", "11"), "Pilot Trim L", COLOR_WHITE, "", "22", False, False),
                ],
                notes="Ray Allen G205/G207 trim switches to Dynon SV-AP-PANEL",
            )
    elif safety_trims:
        st = safety_trims[0]
        for srv, (albl, pm1, pm2) in zip(ra_servos, (("Elev Trim", "3", "4"), ("Ail Trim", "11", "12"))):
            _add_bundle(
                builder, dw, dg, ds, f"{st.label} → {srv.label} ({albl})",
                [
                    (st.pin("d15-main", pm1), srv.pin("leads-5", "1"), f"{albl} Mtr A", COLOR_WHITE, "", "22", False, False),
                    (st.pin("d15-main", pm2), srv.pin("leads-5", "2"), f"{albl} Mtr B", COLOR_GRAY, "", "22", False, False),
                ],
                twisted=True,
                notes="TCW Safety-Trim motor output to Ray Allen trim servo",
            )
        if ra_g405s:
            grip = ra_g405s[0]
            _add_bundle(
                builder, dw, dg, ds, f"{grip.label} → {st.label}",
                [
                    (grip.pin("leads-8", "5"), st.pin("d15-main", "5"), "Elev Up SW", COLOR_GREEN, "", "22", False, False),
                    (grip.pin("leads-8", "3"), st.pin("d15-main", "6"), "Elev Dn SW", COLOR_RED, "", "22", False, False),
                    (grip.pin("leads-8", "6"), st.pin("d15-main", "13"), "Ail Left SW", COLOR_BLUE, "", "22", False, False),
                    (grip.pin("leads-8", "4"), st.pin("d15-main", "14"), "Ail Right SW", COLOR_ORANGE, "", "22", False, False),
                    (grip.pin("leads-8", "2"), st.pin("d15-main", "7"), "Switch GND", COLOR_BLACK, "", "22", True, True),
                ],
                notes="Ray Allen G405/G407 trim switches to TCW Safety-Trim",
            )
        elif ra_g205s:
            grip = ra_g205s[0]
            _add_bundle(
                builder, dw, dg, ds, f"{grip.label} → {st.label}",
                [
                    (grip.pin("grip-leads", "2"), st.pin("d15-main", "5"), "Elev Up SW", COLOR_WHITE, "", "22", False, False),
                    (grip.pin("grip-leads", "1"), st.pin("d15-main", "6"), "Elev Dn SW", COLOR_WHITE, "", "22", False, False),
                    (grip.pin("grip-leads", "4"), st.pin("d15-main", "13"), "Ail Left SW", COLOR_WHITE, "", "22", False, False),
                    (grip.pin("grip-leads", "3"), st.pin("d15-main", "14"), "Ail Right SW", COLOR_WHITE, "", "22", False, False),
                    (grip.pin("grip-leads", "6"), st.pin("d15-main", "7"), "Switch GND", COLOR_BLACK, "", "22", True, True),
                ],
                notes="Ray Allen G205/G207 trim switches to TCW Safety-Trim",
            )
        for ind in ra_inds:
            _add_bundle(
                builder, dw, dg, ds, f"{st.label} Pwr → {ind.label}",
                [(st.pin("d15-main", "2"), ind.pin("leads-6", "1"), "Ind Power +", COLOR_RED, "", "22", True, False)],
                notes="TCW Safety-Trim indicator power output to Ray Allen RP4/RP3",
            )
    elif ra_rs2s:
        for rs2, srv in zip(ra_rs2s, ra_servos):
            _add_bundle(
                builder, dw, dg, ds, f"{rs2.label} → {srv.label}",
                [
                    (rs2.pin("leads-4", "3"), srv.pin("leads-5", "1"), "Trim Mtr 1", COLOR_WHITE, "", "22", False, False),
                    (rs2.pin("leads-4", "4"), srv.pin("leads-5", "2"), "Trim Mtr 2", COLOR_GRAY, "", "22", False, False),
                ],
                twisted=True,
                notes="Ray Allen RS2 rocker switch direct motor drive to T2/T3 servo",
            )

    # 2b. Ray Allen RP4 / RP3 Position Indicator <-> Servo or POS-12 (if sensor pins not already claimed by VP-X)
    if ra_inds:
        pos_sources: List[Tuple[Any, str, str, str, str]] = [
            (s, "leads-5", "3", "4", "5") for s in ra_servos
        ] + [
            (p, "leads-3", "1", "3", "2") for p in ra_pos12s
        ]
        used_ind_idx = 0
        for src_box, scid, p_ref, p_gnd, p_sig in pos_sources:
            if used_ind_idx >= len(ra_inds):
                break
            ps_ref = src_box.pin(scid, p_ref)
            ps_gnd = src_box.pin(scid, p_gnd)
            ps_sig = src_box.pin(scid, p_sig)
            if not (ps_ref and ps_gnd and ps_sig):
                continue
            ind = ra_inds[used_ind_idx]
            pi_ref = ind.pin("leads-6", "3")
            pi_gnd = ind.pin("leads-6", "4")
            pi_sig = ind.pin("leads-6", "5")
            # Skip cleanly if already wired (e.g., to VP-X or prior Auto-Wire run)
            if not (builder.is_pin_free(ps_ref) and builder.is_pin_free(ps_sig)):
                if pi_ref and frozenset((ps_ref.key, pi_ref.key)) in builder.existing_edges:
                    builder.skipped_existing += 3
                    used_ind_idx += 1
                continue
            if _add_bundle(
                builder, dw, dg, ds, f"{src_box.label} Pos ↔ {ind.label}",
                [
                    (pi_ref, ps_ref, "Pos Ref (+5V)", COLOR_ORANGE, "", "22", False, False),
                    (pi_gnd, ps_gnd, "Pos GND", COLOR_BLUE, "", "22", False, False),
                    (ps_sig, pi_sig, "Pos Signal", COLOR_GREEN, "", "22", False, False),
                ],
                twisted=True,
                notes="Ray Allen 3-wire position sensor to RP4/RP3 LED indicator",
            ):
                used_ind_idx += 1

    # --- 3. Alternators, Voltage Regulators & VP-PPS ---
    bc_mains = [b for b in rboxes if b.comp_id == "pt-bc-l40-lx60"]
    bc_stbys = [b for b in rboxes if b.comp_id == "pt-bc-bc410h-sd20"]
    bc_lr3s = [b for b in rboxes if b.comp_id == "pt-bc-lr3c-lr3d"]
    bc_sb1s = [b for b in rboxes if b.comp_id == "pt-bc-sb1b-14"]
    bc_sd8s = [b for b in rboxes if b.comp_id == "pt-bc-sd8"]
    pp_c60s = [b for b in rboxes if b.comp_id == "pt-pp-al12-c60-p70"]
    pp_r1224s = [b for b in rboxes if b.comp_id == "pt-pp-r1224"]
    pps_units = [b for b in rboxes if b.comp_id == "vp-pps"]

    bc_reg_wired = False
    for alt, reg in zip(bc_mains, bc_lr3s):
        if _add_bundle(
            builder, dw, dg, ds, f"{reg.label} FLD → {alt.label}",
            [(reg.pin("tb-7", "4"), alt.pin("field-plug", "F1"), "Field (FLD)", COLOR_WHITE, "", "20", False, False)],
            notes="B&C LR3C/LR3D Field Out (TB-7 Pin 4) to B&C alternator F1",
        ):
            bc_reg_wired = True
    for alt, reg in zip(bc_stbys, bc_sb1s or bc_lr3s[len(bc_mains):]):
        if _add_bundle(
            builder, dw, dg, ds, f"{reg.label} FLD → {alt.label}",
            [(reg.pin("tb-7", "4"), alt.pin("field-plug", "F1"), "Stby Field", COLOR_WHITE, "", "20", False, False)],
            notes="B&C Standby Regulator Field Out (TB-7 Pin 4) to standby alternator F1",
        ):
            bc_reg_wired = True
    if bc_reg_wired or (bc_lr3s and (bc_mains or bc_stbys)) or (bc_sb1s and bc_stbys):
        builder.add_advisory(
            "warning",
            "B&C Alternator + Regulator: jumper F1–F2 on the field plug, feed TB-7 Pin 6 via a 5A mechanical CB (never PTC), feed Pin 3 Sense via a 2A CB/fuse, and ground BOTH TB-7 Pin 7 and the case ground stud.",
        )

    for sd8 in bc_sd8s:
        _add_bundle(
            builder, dw, dg, ds, f"{sd8.label} Stator → PM Reg",
            [
                (sd8.pin("sd8-ac", "1"), sd8.pin("pm-reg", "3"), "AC Stator 1", COLOR_BLUE, "", "16", False, False),
                (sd8.pin("sd8-ac", "2"), sd8.pin("pm-reg", "4"), "AC Stator 2", COLOR_BLUE, "", "16", False, False),
            ],
            twisted=True,
            notes="B&C SD-8 AC stator leads to PM regulator AC inputs",
        )
        builder.add_advisory(
            "info",
            "B&C SD-8 Standby Alternator: install a 15A fuse/CB on PM Reg DC Out (Red) and pair with a B&C OVM-14 crowbar overvoltage module.",
        )

    if pp_c60s:
        for alt, reg in zip(pp_c60s, pp_r1224s):
            _add_bundle(
                builder, dw, dg, ds, f"{reg.label} → {alt.label}",
                [
                    (reg.pin("tb-8", "2"), alt.pin("field-terms", "F1"), "Field (FLD)", COLOR_WHITE, "", "20", False, False),
                    (reg.pin("tb-8", "4"), alt.pin("field-terms", "AUX"), "Aux (Alt Out)", COLOR_YELLOW, "", "20", False, False),
                ],
                notes="Plane-Power R1224 regulator Field & Aux to AL12-C60/P70 alternator",
            )
        if not pp_r1224s:
            for alt in pp_c60s:
                free_lr3 = next((r for r in bc_lr3s if r.pin("tb-7", "4") and builder.is_pin_free(r.pin("tb-7", "4"))), None)
                if free_lr3:
                    _add_bundle(
                        builder, dw, dg, ds, f"{free_lr3.label} FLD → {alt.label}",
                        [(free_lr3.pin("tb-7", "4"), alt.pin("field-terms", "F1"), "Field (FLD)", COLOR_WHITE, "", "20", False, False)],
                        notes="B&C LR3C/LR3D Field Out to Plane-Power AL12-C60/P70 F1",
                    )

    # VP-PPS + EarthX Battery & Alternator B-Lead high-current feeds
    if pps_units:
        pps = pps_units[0]
        if earthx_batts:
            _add_bundle(
                builder, dw, dg, ds, f"{earthx_batts[0].label} + → {pps.label} BATT",
                [(earthx_batts[0].pin("batt-posts", "+"), pps.pin("power-studs", "BATT"), "Main Batt +", COLOR_RED, "", "4", False, False)],
                notes="EarthX main battery positive cable to Vertical Power PPS BATT stud",
            )
        alt_b_specs = [
            ("pt-bc-l40-lx60", "b-stud", "B", "8"),
            ("pt-bc-bc410h-sd20", "b-stud", "B", "10"),
            ("pt-pp-al12-ei60", "power-studs", "B+", "8"),
            ("pt-pp-al12-c60-p70", "power-studs", "B+", "8"),
            ("pt-pp-fs1-14", "power-stud", "B+", "10"),
        ]
        pps_alt_wired = False
        for cid, cnid, pnum, awg in alt_b_specs:
            for alt in [b for b in rboxes if b.comp_id == cid]:
                if _add_bundle(
                    builder, dw, dg, ds, f"{alt.label} B-Lead → {pps.label} ALT",
                    [(alt.pin(cnid, pnum), pps.pin("power-studs", "ALT"), "Alt B-Lead", COLOR_RED, "", awg, False, True)],
                    notes="Alternator B-lead output to Vertical Power PPS ALT stud",
                ):
                    pps_alt_wired = True
        if pps_alt_wired:
            builder.add_advisory(
                "warning",
                "VP-PPS Alternator B-Lead: wire alternator Voltage Sense directly to the PPS ALT stud (1A/2A fuse) and confirm independent overvoltage protection.",
            )

    builder.commit_group(
        group_id="grp-power-trim",
        category="dedicated",
        title=f"Power, Alternator & Trim Interconnects ({len(ds)} links)",
        subtitle="EarthX BMS fault, Ray Allen trim/flap & B&C / Plane-Power / VP-PPS",
        summary=", ".join(ds[:5]),
        wires=dw,
        wire_groups=dg,
    )


# =============================================================================
# 10. Emergency Locator Transmitters (ACK E-04 / Artex 345 & ME406 / Kannad)
# =============================================================================
def _find_free_elt_nmea_source(builder: Any, rboxes: List[Any]) -> Optional[Tuple[Any, Any, Any, Optional[Any], str]]:
    """Find an open RS-232 NMEA 0183 TX source + GND (and optional ACM power pin)."""
    # 1. Advanced ACM dedicated ELT pins
    for b in rboxes:
        if b.comp_id in ("acm-ecb", "acm-fused"):
            tx = b.pin("aircraft-rear", "4")
            gnd = b.pin("aircraft-rear", "5")
            pwr = b.pin("aircraft-rear", "17")
            if tx and gnd and builder.is_pin_free(tx):
                return (b, tx, gnd, pwr, "ACM ELT GPS")

    # 2. GRT Safe-Fly GPS dedicated NMEA outputs
    for b in rboxes:
        if b.comp_id == "grt-safe-fly-gps":
            gnd = b.pin("gps-d25", "13")
            for p_tx in ("3", "19"):
                tx = b.pin("gps-d25", p_tx)
                if tx and gnd and builder.is_pin_free(tx):
                    return (b, tx, gnd, None, f"Safe-Fly TX {p_tx}")

    # 3. Garmin GPS 20A RS-232 TX 2
    for b in rboxes:
        if b.comp_id == "g3x-gps-20a":
            tx = b.pin("j201", "3")
            gnd = b.pin("j201", "6")
            if tx and gnd and builder.is_pin_free(tx):
                return (b, tx, gnd, None, "GPS 20A TX2")

    # 4. Dynon SkyView HDX open Serial TX (prefer Ser 2 Pin 6)
    for b in rboxes:
        if b.comp_id in ("dynon-sv-hdx1100", "dynon-sv-hdx800", "dynon-sv-hdx1200"):
            gnd = b.pin("d37-main", "21")
            for p_tx, lbl in (("6", "Ser 2 TX"), ("4", "Ser 1 TX"), ("8", "Ser 3 TX"), ("10", "Ser 4 TX"), ("12", "Ser 5 TX")):
                tx = b.pin("d37-main", p_tx)
                if tx and gnd and builder.is_pin_free(tx):
                    return (b, tx, gnd, None, lbl)

    # 5. Garmin G3X / AXIS GDU open RS-232 Out
    gdu_conn_map = {
        "g3x-gdu-460-465": "p4602",
        "g3x-gdu-450-455": "p4502",
        "g3x-gdu-470": "p4702",
        "g3x-gdu-370-375": "j3701",
        "axis-gdu-116nc": "j1012",
        "axis-gdu-116c": "j1012",
        "axis-gdu-116bx": "j1012",
        "axis-gdu-80": "j802",
    }
    for b in rboxes:
        cnid = gdu_conn_map.get(b.comp_id)
        if not cnid:
            continue
        for p_tx, p_gnd, lbl in (
            ("48", "34", "RS232 Out 1"),
            ("30", "35", "RS232 Out 2"),
            ("13", "36", "RS232 Out 3"),
            ("40", "27", "RS232 Out 4"),
            ("41", "27", "RS232 Out 5"),
        ):
            tx = b.pin(cnid, p_tx)
            gnd = b.pin(cnid, p_gnd)
            if tx and gnd and builder.is_pin_free(tx):
                return (b, tx, gnd, None, lbl)

    # 6. AFS EFIS open Serial TX (prefer Ser 1 Pin 10)
    for b in rboxes:
        if b.comp_id in ("afsefis-af6600", "afsefis-af5600-5500-5400", "afsefis-af5000-int-ems"):
            for p_tx, p_gnd, lbl in (("10", "9", "Ser 1 TX"), ("4", "21", "Ser 3 TX"), ("13", "21", "Ser 2 TX"), ("11", "24", "Ser 0 TX")):
                tx = b.pin("d25-main", p_tx)
                gnd = b.pin("d25-main", p_gnd)
                if tx and gnd and builder.is_pin_free(tx):
                    return (b, tx, gnd, None, lbl)

    # 7. GRT EFIS open Serial Out
    for b in rboxes:
        if b.comp_id in _GRT_ALL_EFIS_IDS:
            gnd = b.pin("conn-a", "7" if b.comp_id == "grt-mini-x" else "17")
            tx_list = ("5", "1") if b.comp_id == "grt-mini-x" else ("2", "4", "25", "5", "3", "1")
            for p_tx in tx_list:
                tx = b.pin("conn-a", p_tx)
                if tx and gnd and builder.is_pin_free(tx):
                    return (b, tx, gnd, None, f"Ser Out P{p_tx}")

    # 8. MGL iEFIS (iBOX NMEA TX6, Lite, MX2)
    for b in rboxes:
        if b.comp_id == "mgl-ibox-v1":
            tx = b.pin("rs232-d25", "16")
            gnd = b.pin("rs232-d25", "18")
            if tx and gnd and builder.is_pin_free(tx):
                return (b, tx, gnd, None, "NMEA TX6")
        elif b.comp_id == "mgl-iefis-lite":
            for cnid, p_tx, p_gnd, lbl in (("power-rs232-1", "2", "6", "RS232 TX1"), ("can-rs232-2", "2", "5", "RS232 TX2")):
                tx = b.pin(cnid, p_tx)
                gnd = b.pin(cnid, p_gnd)
                if tx and gnd and builder.is_pin_free(tx):
                    return (b, tx, gnd, None, lbl)
        elif b.comp_id == "mgl-iefis-mx2-lite":
            gnd = b.pin("main-d25", "17")
            for p_tx, lbl in (("6", "TX1"), ("8", "TX2"), ("10", "TX3"), ("12", "TX4")):
                tx = b.pin("main-d25", p_tx)
                if tx and gnd and builder.is_pin_free(tx):
                    return (b, tx, gnd, None, f"RS232 {lbl}")

    # 9. Kanardia Horis / Nesis III
    for b in rboxes:
        if b.comp_id == "kanardia-horis":
            tx = b.pin("dsub9", "7")
            gnd = b.pin("dsub9", "5")
            if tx and gnd and builder.is_pin_free(tx):
                return (b, tx, gnd, None, "Horis TX1")
        elif b.comp_id == "kanardia-nesis-iii":
            for cnid, lbl in (("rs232-port2", "Port 2 TX"), ("rs232-port3", "Port 3 TX"), ("rs232-port4", "Port 4 TX")):
                tx = b.pin(cnid, "5")
                gnd = b.pin(cnid, "6")
                if tx and gnd and builder.is_pin_free(tx):
                    return (b, tx, gnd, None, lbl)

    # 10. Garmin GPS 175 / GNX 375 open RS-232 TX
    for b in rboxes:
        if b.comp_id in ("nav-gps-175", "nav-gnx-375"):
            cnid = "j1751" if b.comp_id == "nav-gps-175" else "j3751"
            for p_tx, p_gnd, lbl in (("7", "50", "RS232 TX"), ("8", "51", "RS232 TX"), ("9", "52", "RS232 TX")):
                tx = b.pin(cnid, p_tx)
                gnd = b.pin(cnid, p_gnd)
                if tx and gnd and builder.is_pin_free(tx):
                    return (b, tx, gnd, None, lbl)

    return None


def plan_elts(
    builder: Any,
    rboxes: List[Any],
    *,
    include_dedicated: bool,
    include_serial: bool,
) -> None:
    ack_elts = [b for b in rboxes if b.comp_id == "elt-ack-e04"]
    ack_rcpis = [b for b in rboxes if b.comp_id == "elt-ack-e04-rcpi"]
    ack_audios = [b for b in rboxes if b.comp_id == "elt-ack-e04-audio"]
    artex_345s = [b for b in rboxes if b.comp_id == "elt-artex-345"]
    artex_345_sws = [b for b in rboxes if b.comp_id == "elt-artex-345-switch"]
    artex_me406s = [b for b in rboxes if b.comp_id == "elt-artex-me406"]
    artex_me406_sws = [b for b in rboxes if b.comp_id == "elt-artex-me406-switch"]
    artex_buzzers = [b for b in rboxes if b.comp_id == "elt-artex-buzzer"]
    kannad_compacts = [b for b in rboxes if b.comp_id == "elt-kannad-af-compact"]
    kannad_integras = [b for b in rboxes if b.comp_id == "elt-kannad-integra"]
    kannad_dongles = [b for b in rboxes if b.comp_id == "elt-kannad-gps-dongle"]
    kannad_rc102s = [b for b in rboxes if b.comp_id == "elt-kannad-rc102"]
    kannad_rc200s = [b for b in rboxes if b.comp_id == "elt-kannad-rc200"]
    kannad_rc100s = [b for b in rboxes if b.comp_id == "elt-kannad-rc100"]
    kannad_rc300s = [b for b in rboxes if b.comp_id == "elt-kannad-rc300"]
    kannad_buzzers = [b for b in rboxes if b.comp_id == "elt-kannad-buzzer"]

    # --- 1. Dedicated ELT <-> Remote Switch / Audio Alert / Buzzer / GPS Dongle ---
    if include_dedicated:
        dw: List[Dict[str, Any]] = []
        dg: List[Dict[str, Any]] = []
        ds: List[str] = []

        # 1a. ACK E-04 <-> E-04.7 Audio Alert <-> E-04.5 RCPI
        for elt in ack_elts:
            builder.add_advisory(
                "warning",
                "ACK E-04 RJ-11 harness MUST be 4-conductor straight-through (NEVER a crossover telephone cord); install PX28L 6V lithium battery in RCPI and CR-2 3V lithium battery in E-04.7 Audio Alert.",
            )
            if ack_audios:
                aud = ack_audios[0]
                _add_bundle(
                    builder, dw, dg, ds, f"{elt.label} ↔ {aud.label}",
                    [(elt.pin("rj11-remote", str(p)), aud.pin("j1-elt", str(p)), f"RJ-11 L{p}", COLOR_WHITE, "", "26", False, False) for p in range(1, 5)],
                    notes="ACK E-04 straight-through 4-wire RJ-11 to E-04.7 Audio Alert J1",
                )
                if ack_rcpis:
                    rcpi = ack_rcpis[0]
                    _add_bundle(
                        builder, dw, dg, ds, f"{aud.label} ↔ {rcpi.label}",
                        [(aud.pin("j3-rcpi", str(p)), rcpi.pin("rj11-rcpi", str(p)), f"RJ-11 L{p}", COLOR_WHITE, "", "26", False, False) for p in range(1, 5)],
                        notes="ACK E-04.7 Audio Alert J3 straight-through 4-wire RJ-11 to E-04.5 RCPI",
                    )
            elif ack_rcpis:
                rcpi = ack_rcpis[0]
                _add_bundle(
                    builder, dw, dg, ds, f"{elt.label} ↔ {rcpi.label}",
                    [(elt.pin("rj11-remote", str(p)), rcpi.pin("rj11-rcpi", str(p)), f"RJ-11 L{p}", COLOR_WHITE, "", "26", False, False) for p in range(1, 5)],
                    notes="ACK E-04 straight-through 4-wire RJ-11 to E-04.5 RCPI",
                )
                builder.add_advisory(
                    "info",
                    "ACK E-04: add inline ACK E-04.7 Audio Alert Indicator between ELT and RCPI for cockpit audible activation alert.",
                )

        # 1b. Artex ELT 345 <-> 2-Wire Remote Switch & Buzzer
        for elt in artex_345s:
            builder.add_advisory(
                "warning",
                "Artex ELT 345 mandatory G-Switch loop: install a <1 ohm jumper between D15 Main pins 5 and 12 inside the backshell.",
            )
            if artex_345_sws:
                sw = artex_345_sws[0]
                _add_bundle(
                    builder, dw, dg, ds, f"{elt.label} ↔ {sw.label}",
                    [
                        (elt.pin("d15-main", "3"), sw.pin("molex-9", "8"), "2-Wire Rmt SW", COLOR_WHITE, "", "22", False, False),
                        (elt.pin("d15-main", "14"), sw.pin("molex-9", "7"), "External ON", COLOR_BLUE, "", "22", False, False),
                    ],
                    shielded=True, twisted=True,
                    notes="Artex ELT 345 2-wire shielded remote switch harness",
                )
            if artex_buzzers:
                bz = artex_buzzers[0]
                if builder.is_pin_free(bz.pin("pigtail-2w", "1")):
                    _add_bundle(
                        builder, dw, dg, ds, f"{elt.label} → {bz.label}",
                        [
                            (elt.pin("d15-main", "8"), bz.pin("pigtail-2w", "1"), "Buzzer +", COLOR_RED, "", "22", False, False),
                            (elt.pin("d15-main", "7"), bz.pin("pigtail-2w", "2"), "Buzzer GND", COLOR_BLACK, "", "22", True, False),
                        ],
                        notes="Artex ELT 345 external buzzer",
                    )

        # 1c. Artex ME406 <-> Remote Switch & Buzzer
        for elt in artex_me406s:
            builder.add_advisory(
                "warning",
                "Artex ME406 mandatory G-Switch loop: install a <1 ohm jumper between D15 Main pins 5 and 12; feed remote switch LED via unswitched +14V (Pin 1) or +28V (Pin 3) through a 0.25A Slo-Blo fuse.",
            )
            builder.add_advisory(
                "info",
                "Artex ME406 has no external GPS serial input (uses 406 MHz satellite Doppler positioning only).",
            )
            if artex_me406_sws:
                sw = artex_me406_sws[0]
                _add_bundle(
                    builder, dw, dg, ds, f"{elt.label} ↔ {sw.label}",
                    [
                        (elt.pin("d15-main", "2"), sw.pin("molex-9", "8"), "Light", COLOR_YELLOW, "", "22", False, False),
                        (elt.pin("d15-main", "6"), sw.pin("molex-9", "5"), "Reset 1", COLOR_WHITE, "", "22", False, False),
                        (elt.pin("d15-main", "13"), sw.pin("molex-9", "2"), "Reset 2", COLOR_BLUE, "", "22", False, False),
                        (elt.pin("d15-main", "14"), sw.pin("molex-9", "7"), "External ON", COLOR_ORANGE, "", "22", False, False),
                        (elt.pin("d15-main", "7"), sw.pin("molex-9", "6"), "Ground/Shield", COLOR_BLACK, "", "22", True, False),
                    ],
                    shielded=True, twisted=True,
                    notes="Artex ME406 remote switch harness",
                )
            if artex_buzzers:
                bz = artex_buzzers[0]
                if builder.is_pin_free(bz.pin("pigtail-2w", "1")):
                    _add_bundle(
                        builder, dw, dg, ds, f"{elt.label} → {bz.label}",
                        [
                            (elt.pin("d15-main", "8"), bz.pin("pigtail-2w", "1"), "Horn Pwr +", COLOR_RED, "", "22", False, False),
                            (elt.pin("d15-main", "7"), bz.pin("pigtail-2w", "2"), "Horn GND", COLOR_BLACK, "", "22", True, False),
                        ],
                        notes="Artex ME406 external buzzer",
                    )

        # 1d. Kannad 406 AF-Compact / AF Integra <-> GPS Dongle, RCPs & Buzzer
        kannad_host: Optional[Tuple[Any, str, bool]] = None
        if kannad_integras:
            integra = kannad_integras[0]
            if kannad_dongles:
                dng = kannad_dongles[0]
                _add_bundle(
                    builder, dw, dg, ds, f"{integra.label} ↔ {dng.label}",
                    [
                        (integra.pin("j1-din12", p), dng.pin("p1-elt", p), f"DIN-12 {p}", COLOR_WHITE, "", "24", False, False)
                        for p in ("A", "B", "C", "D", "E", "F", "G", "H", "J", "K", "L", "M")
                    ],
                    notes="Kannad AF Integra J1 inline to Dongle IF GPS RS-232 P1",
                )
                kannad_host = (dng, "p2-gps-rcp", True)
            else:
                kannad_host = (integra, "j1-din12", True)
        elif kannad_compacts:
            kannad_host = (kannad_compacts[0], "j1-din12", False)

        if kannad_host:
            kh_box, kh_cid, is_integra = kannad_host
            if kannad_rc102s:
                rc = kannad_rc102s[0]
                _add_bundle(
                    builder, dw, dg, ds, f"{kh_box.label} ↔ {rc.label}",
                    [
                        (kh_box.pin(kh_cid, "K"), rc.pin("pcb-2w", "K"), "RCP ON (2W)", COLOR_WHITE, "", "22", False, False),
                        (kh_box.pin(kh_cid, "M"), rc.pin("pcb-2w", "M"), "Common (2W)", COLOR_BLACK, "", "22", False, False),
                    ],
                    twisted=True,
                    notes="Kannad RC102 2-wire remote control panel",
                )
            elif kannad_rc200s:
                rc = kannad_rc200s[0]
                pairs = [
                    (kh_box.pin(kh_cid, "A"), rc.pin("p1-d9", "4"), "RCP Reset", COLOR_WHITE, "", "22", False, False),
                    (kh_box.pin(kh_cid, "G"), rc.pin("p1-d9", "8"), "RCP Common", COLOR_BLACK, "", "22", False, False),
                    (kh_box.pin(kh_cid, "J"), rc.pin("p1-d9", "9"), "RCP LED", COLOR_YELLOW, "", "22", False, False),
                ]
                if is_integra:
                    pairs.append((kh_box.pin(kh_cid, "H"), rc.pin("p1-d9", "2"), "RCP Buzzer", COLOR_ORANGE, "", "22", False, False))
                _add_bundle(builder, dw, dg, ds, f"{kh_box.label} ↔ {rc.label}", pairs, twisted=True, notes="Kannad RC200 remote control panel")
                builder.add_advisory("info", "Kannad RC200: install local strap between P1 pins 4 (RCP Reset) and 5 (RCP ON).")
                if kannad_buzzers:
                    bz = kannad_buzzers[0]
                    _add_bundle(
                        builder, dw, dg, ds, f"{rc.label} → {bz.label}",
                        [
                            (rc.pin("p1-d9", "7"), bz.pin("faston-2p", "+"), "Buzzer +", COLOR_RED, "", "22", False, False),
                            (rc.pin("p1-d9", "3"), bz.pin("faston-2p", "-"), "Buzzer -", COLOR_BLACK, "", "22", False, False),
                        ],
                        notes="Kannad RC200 to Outside Buzzer Kit",
                    )
            elif kannad_rc100s:
                rc = kannad_rc100s[0]
                _add_bundle(
                    builder, dw, dg, ds, f"{kh_box.label} ↔ {rc.label}",
                    [
                        (kh_box.pin(kh_cid, "A"), rc.pin("solder-3w", "1"), "RCP Reset/ON", COLOR_WHITE, "", "22", False, False),
                        (kh_box.pin(kh_cid, "G"), rc.pin("solder-3w", "2"), "RCP Common", COLOR_BLACK, "", "22", True, False),
                        (kh_box.pin(kh_cid, "J"), rc.pin("solder-3w", "3"), "RCP LED", COLOR_YELLOW, "", "22", False, False),
                    ],
                    twisted=True,
                    notes="Kannad RC100 3-wire remote control panel",
                )
                if kannad_buzzers and is_integra:
                    bz = kannad_buzzers[0]
                    _add_bundle(
                        builder, dw, dg, ds, f"{kh_box.label} → {bz.label}",
                        [
                            (kh_box.pin(kh_cid, "H"), bz.pin("faston-2p", "+"), "Buzzer +", COLOR_RED, "", "22", False, False),
                            (kh_box.pin(kh_cid, "G"), bz.pin("faston-2p", "-"), "Buzzer -", COLOR_BLACK, "", "22", True, False),
                        ],
                        notes="Kannad AF Integra direct to Outside Buzzer Kit",
                    )
            elif kannad_rc300s:
                rc = kannad_rc300s[0]
                pairs = [
                    (kh_box.pin(kh_cid, "A"), rc.pin("p1-d9", "7"), "RCP Reset", COLOR_WHITE, "", "22", False, False),
                    (kh_box.pin(kh_cid, "G"), rc.pin("p1-d9", "9"), "RCP Common", COLOR_BLACK, "", "22", False, False),
                    (kh_box.pin(kh_cid, "J"), rc.pin("p1-d9", "1"), "RCP LED", COLOR_YELLOW, "", "22", False, False),
                ]
                if is_integra:
                    pairs.append((kh_box.pin(kh_cid, "H"), rc.pin("p1-d9", "2"), "RCP Buzzer", COLOR_ORANGE, "", "22", False, False))
                _add_bundle(builder, dw, dg, ds, f"{kh_box.label} ↔ {rc.label}", pairs, twisted=True, notes="Kannad RC300 remote control panel")
                builder.add_advisory("info", "Kannad RC300: install local strap between P1 pins 6 (RCP ON) and 7 (RCP Reset).")
                if kannad_buzzers:
                    bz = kannad_buzzers[0]
                    _add_bundle(
                        builder, dw, dg, ds, f"{rc.label} → {bz.label}",
                        [
                            (rc.pin("p1-d9", "3"), bz.pin("faston-2p", "+"), "Buzzer +", COLOR_RED, "", "22", False, False),
                            (rc.pin("p1-d9", "8"), bz.pin("faston-2p", "-"), "Buzzer -", COLOR_BLACK, "", "22", False, False),
                        ],
                        notes="Kannad RC300 to Outside Buzzer Kit",
                    )

        builder.commit_group(
            group_id="grp-elt-dedicated",
            category="dedicated",
            title=f"ELT Remote Panel & Buzzer Harness ({len(ds)} links)",
            subtitle="ACK E-04 RJ-11, Artex 345/ME406 switches & Kannad RCP / GPS Dongle",
            summary=", ".join(ds[:5]),
            wires=dw,
            wire_groups=dg,
        )

    # --- 2. EFIS / ACM / GPS NMEA 0183 RS-232 TX -> ELT GPS Position Input ---
    if include_serial:
        elt_gps_targets: List[Tuple[Any, str, str, str, Optional[str]]] = []
        for b in ack_elts:
            elt_gps_targets.append((b, "din4-gps", "4", "3", "1"))
        for b in artex_345s:
            elt_gps_targets.append((b, "d15-main", "9", "7", None))
        for b in kannad_dongles:
            elt_gps_targets.append((b, "p2-gps-rcp", "C", "L", None))

        if elt_gps_targets:
            sw: List[Dict[str, Any]] = []
            sg: List[Dict[str, Any]] = []
            ss: List[str] = []
            for elt, ecid, ep_rx, ep_gnd, ep_pwr in elt_gps_targets:
                p_rx = elt.pin(ecid, ep_rx)
                p_gnd = elt.pin(ecid, ep_gnd)
                if p_rx is None or p_gnd is None:
                    continue
                if not builder.is_pin_free(p_rx):
                    builder.skipped_existing += 2
                    continue
                src_info = _find_free_elt_nmea_source(builder, rboxes)
                if src_info is None:
                    continue
                src_box, p_tx, p_sgnd, p_acm_pwr, slbl = src_info
                pairs: List[Tuple[Any, Any, str, Optional[str], Optional[str], str, bool, bool]] = [
                    (p_tx, p_rx, f"NMEA GPS ({slbl})", COLOR_WHITE, "", "22", False, False),
                    (p_sgnd, p_gnd, "GPS Signal GND", COLOR_BLACK, "", "22", True, True),
                ]
                if p_acm_pwr is not None and ep_pwr is not None:
                    p_epwr = elt.pin(ecid, ep_pwr)
                    if p_epwr is not None and builder.is_pin_free(p_acm_pwr) and builder.is_pin_free(p_epwr):
                        pairs.append((p_acm_pwr, p_epwr, "ELT Power +12V", COLOR_RED, "", "22", False, False))
                _add_bundle(
                    builder, sw, sg, ss, f"{src_box.label} → {elt.label} NMEA GPS", pairs,
                    shielded=True, twisted=True,
                    notes="RS-232 NMEA 0183 GPS position feed to 406 MHz ELT",
                )
            if sw:
                builder.add_advisory(
                    "info",
                    "ELT GPS NMEA 0183: configure EFIS/GPS RS-232 output to NMEA 0183 (9600 bps for ACK E-04/Artex 345, or 4800 bps for Kannad/legacy NMEA); verify GPS lock LED on ELT.",
                )
                builder.commit_group(
                    group_id="grp-elt-gps",
                    category="serial",
                    title=f"ELT GPS NMEA 0183 Links ({len(ss)} links)",
                    subtitle="EFIS / ACM / WAAS GPS RS-232 NMEA position feeds to 406 MHz ELTs",
                    summary=", ".join(ss[:5]),
                    wires=sw,
                    wire_groups=sg,
                )
