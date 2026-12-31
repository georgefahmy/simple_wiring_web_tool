(function () {
    "use strict";

    const SVG_NS = "http://www.w3.org/2000/svg";
    const GRID_SIZE = 10;
    const VALID_GRID_SNAP_SIZES = [25, 10, 5];
    const PIN_SPACING = 16;
    const HEADER_H = 30;
    const AUTO_SAVE_DEBOUNCE_MS = 800;
    let autoSaveTimer = null;

    const VIEWER_MODE = (document.body?.dataset?.viewerMode || "").trim();
    const SHARE_TOKEN = (document.body?.dataset?.shareToken || "").trim();
    const INITIAL_SHEET_SLUG = (
        document.body?.dataset?.initialSheet ||
        new URLSearchParams(window.location.search).get("sheet") ||
        ""
    ).trim();
    const IS_READ_ONLY_VIEWER = Boolean((VIEWER_MODE === "embed" || VIEWER_MODE === "view") && SHARE_TOKEN);
    const IS_EMBED_MODE = VIEWER_MODE === "embed" && Boolean(SHARE_TOKEN);
    const APP_VERSION = (document.body?.dataset?.appVersion || "3.0.0").trim();
    const WHATS_NEW_RELEASE_ID = "3.x";
    const WHATS_NEW_STORAGE_KEY = "simple_wiring_seen_release";
    const RESERVED_SHEET_SLUGS = new Set([
        "api", "static", "guide", "terms", "privacy", "view", "embed",
        "admin", "wp-admin", "wp-login", "wp-content", "wp-includes",
        "phpmyadmin", "cgi-bin",
    ]);

    function slugifySheetName(name) {
        const slug = String(name || "")
            .normalize("NFKD")
            .replace(/[\u0300-\u036f]/g, "")
            .toLowerCase()
            .replace(/&/g, " and ")
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "");
        return slug || "sheet";
    }

    function computeProjectSheetSlugs(project) {
        const pages = project?.pages || [];
        const byId = new Map();
        const used = new Set();
        for (const p of pages) {
            let base = slugifySheetName(p?.name || p?.id || "sheet");
            if (RESERVED_SHEET_SLUGS.has(base)) base = `sheet-${base}`;
            let candidate = base;
            let suffix = 2;
            while (used.has(candidate)) {
                candidate = `${base}-${suffix}`;
                suffix += 1;
            }
            used.add(candidate);
            byId.set(p.id, candidate);
        }
        return byId;
    }

    function resolveSheetBySlug(project, rawSlug) {
        const pages = project?.pages || [];
        if (!rawSlug || !pages.length) return null;
        let decoded = String(rawSlug);
        try {
            decoded = decodeURIComponent(decoded);
        } catch (_) {}
        decoded = decoded.replace(/^\/+|\/+$/g, "").trim();
        if (!decoded) return null;
        const lowerRaw = decoded.toLowerCase();
        const normSlug = slugifySheetName(decoded);
        const slugMap = computeProjectSheetSlugs(project);

        // 1. Exact match against deterministic project sheet slugs (handles duplicates & reserved prefixes)
        for (const p of pages) {
            const s = slugMap.get(p.id);
            if (s === lowerRaw || s === normSlug) return p;
        }
        // 2. Exact case-insensitive match against raw sheet name (handles spaces directly)
        for (const p of pages) {
            if (String(p.name || "").trim().toLowerCase() === lowerRaw) return p;
        }
        // 3. Slugified match against individual sheet names or page IDs
        for (const p of pages) {
            if (slugifySheetName(p.name) === normSlug || p.id === decoded) return p;
        }
        return null;
    }

    function extractSheetSlugFromLocation() {
        const path = (window.location.pathname || "/").replace(/\/+$/, "") || "/";
        if (IS_READ_ONLY_VIEWER) {
            const prefix = `/${VIEWER_MODE}/${SHARE_TOKEN}`;
            if (path.startsWith(prefix + "/")) {
                return path.slice(prefix.length + 1);
            }
            return new URLSearchParams(window.location.search).get("sheet") || "";
        }
        if (path === "/") {
            return new URLSearchParams(window.location.search).get("sheet") || "";
        }
        const seg = path.slice(1);
        if (!seg || seg.includes("/")) return "";
        return seg;
    }

    function syncSheetUrl(options = {}) {
        const { replace = true } = options || {};
        if (IS_EMBED_MODE || !state.project || !state.activePageId || !window.history?.replaceState) return;
        const slugMap = computeProjectSheetSlugs(state.project);
        const slug = slugMap.get(state.activePageId);
        if (!slug) return;
        const basePath = IS_READ_ONLY_VIEWER ? `/${VIEWER_MODE}/${encodeURIComponent(SHARE_TOKEN)}` : "";
        const targetPath = `${basePath}/${slug}`;
        const params = new URLSearchParams(window.location.search);
        params.delete("sheet");
        const qs = params.toString();
        const targetUrl = `${targetPath}${qs ? `?${qs}` : ""}${window.location.hash || ""}`;
        const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash || ""}`;
        if (currentUrl === targetUrl) return;
        try {
            if (replace) {
                window.history.replaceState({ pageId: state.activePageId, slug }, "", targetUrl);
            } else {
                window.history.pushState({ pageId: state.activePageId, slug }, "", targetUrl);
            }
        } catch (_) {}
    }

    const state = {
        project: null,
        catalog: null,
        userConnectors: [],
        copiedPinout: null,
        libraryModalState: { editingId: null, pins: [] },
        applyPinsSource: null,
        bulkPinTarget: null,
        wireGroupModalState: null,
        shareModalProject: null,
        avionicsLibrary: {
            systems: [],
            allComponents: null,
            componentsById: new Map(),
            loading: false,
            loaded: false,
            error: "",
            searchQuery: "",
            showSecondary: false,
            paletteGroupBy: "brand",
            settingsDraft: null,
            settingsFilter: "",
            browserModal: {
                brandFilter: "all",
                categoryFilter: "all",
                query: "",
                selectedComponentId: null,
                mainOnly: false,
                groupBy: "brand",
                selectedForBatch: new Set(),
            },
        },
        autoWire: {
            plan: null,
            loading: false,
            error: "",
            selectedGroupIds: new Set(),
            expandedGroupIds: new Set(),
        },
        drawingExport: {
            previewSheetIdx: 0,
            lastResult: null,
            debounceTimer: null,
            zoom: 1,
            baseFitW: 0,
            baseFitH: 0,
            lastPaperSize: "",
        },
        _drawingRenderOpts: null,
        roLastSelectionKey: "",
        pendingInitialSheetSlug: INITIAL_SHEET_SLUG,
        auth: { authRequired: true, authenticated: false, user: null },
        activeProjectId: null,
        projects: [],
        pendingSaveAfterAuth: false,
        pendingFeedbackAfterAuth: false,
        activePageId: null,
        tool: "select", // select | pan | wire | term
        pendingTermKind: "gnd",
        gridSnap: (() => {
            try { return localStorage.getItem("sw_grid_snap_enabled") !== "0"; } catch (_) { return true; }
        })(),
        gridSnapSize: (() => {
            try {
                const raw = parseInt(localStorage.getItem("sw_grid_snap_size") || "10", 10);
                return VALID_GRID_SNAP_SIZES.includes(raw) ? raw : 10;
            } catch (_) {
                return 10;
            }
        })(),
        dirty: false,
        saving: false,
        editRevision: 0,
        pendingAutoSave: false,
        lastSaveError: "",
        autoSave: (() => {
            try { return localStorage.getItem("sw_autosave_enabled") === "1"; } catch (_) { return false; }
        })(),
        view: { x: 0, y: 0, zoom: 0.9 },
        selection: null, // { type: 'box'|'wire'|'term', id: string }
        hoveredWireId: null,
        multiSelectedIds: new Set(), // additional box/term/wire IDs via Shift+Click
        searchHits: new Set(),
        expandedConnectorId: null,
        selectedConnector: null, // { boxId, connId }
        pendingAutoConnect: null, // { boxId, connId }
        draggingPageId: null,
        componentsView: {
            open: false,
            scope: "sheet", // "sheet" | "project"
            layout: "grouped", // "grouped" | "table"
            pinFilter: "all", // "all" | "wired" | "unwired"
            query: "",
            sortBy: "component", // "component" | "connector" | "pin" | "label" | "connected"
            sortDir: "asc",
            focusedBoxId: null,
            focusedConnId: null,
            collapsedKeys: new Set(),
            pickerUnwiredOnly: (() => {
                try { return localStorage.getItem("sw_comp_picker_unwired_only") !== "0"; } catch (_) { return true; }
            })(),
            pickerHideSelf: (() => {
                try { return localStorage.getItem("sw_comp_picker_hide_self") !== "0"; } catch (_) { return true; }
            })(),
            lastTargetConnKey: null,
        },
        dimUnselectedWires: (() => {
            try { return localStorage.getItem("sw_dim_unselected_wires") !== "0"; } catch (_) { return true; }
        })(),
        lockPositions: (() => {
            try { return localStorage.getItem("sw_lock_positions") === "1"; } catch (_) { return false; }
        })(),
        hideUnpopulatedPins: (() => {
            try { return localStorage.getItem("sw_hide_unpopulated_pins") === "1"; } catch (_) { return false; }
        })(),
        wireStyle: {
            color: "#334155",
            stripeColor: "",
            shielded: false,
            awg: "20",
        },
        undoStack: [],
        redoStack: [],
        drag: null, // active pointer interaction or click-to-wire session
        pinPositions: new Map(), // pinKey -> { x, y, side, box, conn, pin }
        pinWireCounts: new Map(), // pinKey -> count
        wireStubSlots: new Map(), // wireId -> { slotA, slotB }
        wireAutoLaneCoord: new Map(), // wireId -> exact grid-aligned lane coordinate (px)
        wireAutoRoutePts: new Map(), // wireId -> Array<{x,y}> optional auto-detour polyline
        wireRouteCacheByPage: new Map(), // pageId -> { sig, routes: Map } (LRU up to 24 sheets)
        wireDomMap: new Map(), // wireId -> { group, hit, base, stripe, halo, braid, labelGroup }
        boxDomMap: new Map(), // boxId -> SVGGElement
        pinBoxDomMap: new Map(), // boxId -> SVGGElement in pinsLayer
        termDomMap: new Map(), // termId -> SVGGElement
        noteDomMap: new Map(), // noteId -> SVGGElement
    };

    // =========================================================================
    // UTILITIES
    // =========================================================================
    function svgEl(tag, attrs, children) {
        const node = document.createElementNS(SVG_NS, tag);
        if (attrs) {
            for (const [k, v] of Object.entries(attrs)) {
                if (v !== undefined && v !== null) node.setAttribute(k, String(v));
            }
        }
        if (children) {
            for (const ch of Array.isArray(children) ? children : [children]) {
                if (ch) node.appendChild(ch);
            }
        }
        return node;
    }

    function domEl(tag, attrs, children) {
        const node = document.createElement(tag);
        if (attrs) {
            for (const [k, v] of Object.entries(attrs)) {
                if (v === undefined || v === null) continue;
                if (k === "className") node.className = v;
                else if (k === "textContent") node.textContent = v;
                else if (k === "style" && typeof v === "object") Object.assign(node.style, v);
                else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
                else if (k === "checked" || k === "disabled" || k === "hidden" || k === "selected") node[k] = Boolean(v);
                else if (k === "value" && tag === "textarea") node.value = String(v);
                else node.setAttribute(k, String(v));
            }
        }
        if (children !== undefined && children !== null) {
            for (const ch of Array.isArray(children) ? children : [children]) {
                if (ch === null || ch === undefined || ch === false) continue;
                node.appendChild(typeof ch === "string" || typeof ch === "number" ? document.createTextNode(String(ch)) : ch);
            }
        }
        return node;
    }

    function uid(prefix) {
        return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    }

    function snap(v) {
        const step = VALID_GRID_SNAP_SIZES.includes(state.gridSnapSize) ? state.gridSnapSize : GRID_SIZE;
        return state.gridSnap ? Math.round(v / step) * step : Math.round(v);
    }

    function snapRouting(v) {
        return Math.round(v / GRID_SIZE) * GRID_SIZE;
    }

    function clone(obj) {
        return JSON.parse(JSON.stringify(obj));
    }

    function canEdit() {
        return !IS_READ_ONLY_VIEWER;
    }

    function setMobileDrawer(side) {
        if (IS_READ_ONLY_VIEWER) return;
        const leftOpen = side === "left";
        const rightOpen = side === "right";
        document.body.classList.toggle("mobile-left-open", leftOpen);
        document.body.classList.toggle("mobile-right-open", rightOpen);
        const libBtn = document.getElementById("mobileLibraryToggleBtn");
        const inspBtn = document.getElementById("mobileInspectorToggleBtn");
        const backdrop = document.getElementById("mobileDrawerBackdrop");
        if (libBtn) libBtn.setAttribute("aria-expanded", leftOpen ? "true" : "false");
        if (inspBtn) inspBtn.setAttribute("aria-expanded", rightOpen ? "true" : "false");
        if (backdrop) backdrop.hidden = !(leftOpen || rightOpen);
    }

    function closeMobileDrawers() {
        setMobileDrawer(null);
    }

    function setViewerInspectorOpen(open) {
        if (!IS_READ_ONLY_VIEWER) return;
        const isOpen = Boolean(open);
        document.body.classList.toggle("viewer-inspector-open", isOpen);
        const btn = document.getElementById("viewerInspectorToggleBtn");
        if (btn) {
            btn.classList.toggle("active", isOpen);
            btn.setAttribute("aria-pressed", isOpen ? "true" : "false");
        }
    }

    function emitEmbedMessage(payload) {
        if (!IS_EMBED_MODE) return;
        try {
            if (window.parent && window.parent !== window) {
                window.parent.postMessage(payload, "*");
            }
        } catch (_) {}
    }

    function activePage() {
        if (!state.project || !state.project.pages) return null;
        return state.project.pages.find((p) => p.id === state.activePageId) || state.project.pages[0];
    }

    function pinKey(boxId, connId, pinId) {
        return `${boxId}::${connId}::${pinId}`;
    }

    function endpointKey(ep) {
        if (!ep) return "";
        return ep.type === "pin" ? pinKey(ep.boxId, ep.connectorId, ep.pinId) : `term::${ep.terminationId}`;
    }

    function screenToWorld(clientX, clientY) {
        const svg = document.getElementById("schematicSvg");
        const rect = svg.getBoundingClientRect();
        return {
            x: (clientX - rect.left - state.view.x) / state.view.zoom,
            y: (clientY - rect.top - state.view.y) / state.view.zoom,
        };
    }

    function applyViewportTransform() {
        const vp = document.getElementById("viewportGroup");
        if (vp) {
            vp.setAttribute("transform", `translate(${state.view.x.toFixed(1)}, ${state.view.y.toFixed(1)}) scale(${state.view.zoom.toFixed(4)})`);
        }
        const svg = document.getElementById("schematicSvg");
        if (svg) {
            const wasZoomFar = svg.classList.contains("zoom-far");
            const isZoomFar = state.view.zoom < 0.30;
            svg.classList.toggle("zoom-far", isZoomFar);
            if (wasZoomFar && !isZoomFar && !state.drag) {
                const page = activePage();
                if (page) renderWiresLayer(page);
            }
        }
        const pctBtn = document.getElementById("zoomPctBtn");
        if (pctBtn) pctBtn.textContent = `${Math.round(state.view.zoom * 100)}%`;
    }

    // =========================================================================
    // HISTORY / DIRTY STATE
    // =========================================================================
    function pushUndo() {
        if (!state.project) return;
        state.undoStack.push(JSON.stringify({ project: state.project, activePageId: state.activePageId }));
        if (state.undoStack.length > 40) state.undoStack.shift();
        state.redoStack = [];
        markDirty(true);
        updateUndoButtons();
    }

    function undo() {
        if (state.undoStack.length === 0) return;
        state.redoStack.push(JSON.stringify({ project: state.project, activePageId: state.activePageId }));
        const prev = JSON.parse(state.undoStack.pop());
        state.project = prev.project;
        state.activePageId = prev.activePageId;
        state.selection = null;
        state.multiSelectedIds.clear();
        markDirty(true);
        updateUndoButtons();
        syncProjectSettingsBadge();
        renderAvionicsLibraryPalette();
        renderAll();
    }

    function redo() {
        if (state.redoStack.length === 0) return;
        state.undoStack.push(JSON.stringify({ project: state.project, activePageId: state.activePageId }));
        const nxt = JSON.parse(state.redoStack.pop());
        state.project = nxt.project;
        state.activePageId = nxt.activePageId;
        state.selection = null;
        state.multiSelectedIds.clear();
        markDirty(true);
        updateUndoButtons();
        syncProjectSettingsBadge();
        renderAvionicsLibraryPalette();
        renderAll();
    }

    function updateUndoButtons() {
        const u = document.getElementById("undoBtn");
        const r = document.getElementById("redoBtn");
        if (u) u.disabled = state.undoStack.length === 0 || !canEdit();
        if (r) r.disabled = state.redoStack.length === 0 || !canEdit();
    }

    function syncSignedOutAuthBtn() {
        const btn = document.getElementById("authBtn");
        if (!btn || (state.auth.authenticated && state.auth.user)) return;
        btn.classList.add("cad-btn-primary");
        if (state.dirty) {
            btn.textContent = "💾 Sign In to Save";
            btn.title = "Sign in or create an account to save your changes and download schematics";
        } else {
            btn.textContent = "Sign In";
            btn.title = "Sign in or create an account to save and export your schematics";
        }
    }

    function cancelPendingAutoSave() {
        if (autoSaveTimer) {
            clearTimeout(autoSaveTimer);
            autoSaveTimer = null;
        }
        state.pendingAutoSave = false;
    }

    function syncAutoSaveUi() {
        const btn = document.getElementById("autoSaveBtn");
        if (!btn) return;
        const on = Boolean(state.autoSave);
        btn.classList.toggle("active", on);
        btn.setAttribute("aria-checked", on ? "true" : "false");
        btn.title = on
            ? "Auto-Save is ON — edits save automatically (click to turn off)"
            : "Auto-Save is OFF — click to automatically save every edit";
    }

    function updateSaveStatusPill() {
        const pill = document.getElementById("saveStatusPill");
        if (!pill) return;
        if (IS_READ_ONLY_VIEWER) {
            pill.className = "cad-pill cad-pill-ok";
            pill.textContent = "Read-Only";
            pill.title = "Read-only interactive schematic viewer";
            return;
        }
        if (!state.auth.authenticated) {
            if (state.dirty) {
                pill.className = "cad-pill cad-pill-warn";
                pill.textContent = "Unsaved";
                pill.title = "Unsaved changes — sign in to save";
            } else {
                pill.className = "cad-pill cad-pill-ok";
                pill.textContent = "Demo Mode";
                pill.title = "Demo Mode — sign in to save your schematics";
            }
            return;
        }
        if (!state.project) {
            pill.className = "cad-pill cad-pill-saving";
            pill.textContent = "Loading…";
            pill.title = "Loading your wiring schematic…";
            return;
        }
        if (state.saving) {
            pill.className = "cad-pill cad-pill-saving";
            pill.textContent = "Saving…";
            pill.title = "Saving changes to server…";
        } else if (state.lastSaveError && state.dirty) {
            pill.className = "cad-pill cad-pill-err";
            pill.textContent = "Save err";
            pill.title = `Save failed: ${state.lastSaveError}`;
        } else if (state.dirty) {
            pill.className = "cad-pill cad-pill-warn";
            pill.textContent = "Unsaved";
            pill.title = state.autoSave
                ? "Unsaved changes — autosave pending"
                : "Unsaved changes — press Cmd/Ctrl+S to save";
        } else {
            pill.className = "cad-pill cad-pill-ok";
            pill.textContent = "Saved";
            pill.title = state.autoSave
                ? "All changes saved (Autosave ON)"
                : "All changes saved";
        }
    }

    function scheduleAutoSave(delayMs = AUTO_SAVE_DEBOUNCE_MS) {
        if (autoSaveTimer) {
            clearTimeout(autoSaveTimer);
            autoSaveTimer = null;
        }
        if (!state.autoSave || !state.dirty || !state.auth.authenticated || !state.project) return;
        autoSaveTimer = setTimeout(() => {
            autoSaveTimer = null;
            if (!state.autoSave || !state.dirty || !state.auth.authenticated || !state.project) return;
            if (state.drag) {
                scheduleAutoSave(500);
                return;
            }
            if (state.saving) {
                state.pendingAutoSave = true;
                return;
            }
            saveProjectToServer({ silent: true });
        }, delayMs);
    }

    function setAutoSaveEnabled(enabled) {
        state.autoSave = Boolean(enabled);
        try {
            localStorage.setItem("sw_autosave_enabled", state.autoSave ? "1" : "0");
        } catch (_) {}
        syncAutoSaveUi();
        updateSaveStatusPill();
        if (state.autoSave) {
            if (state.dirty && state.auth.authenticated && !state.drag) {
                saveProjectToServer({ silent: true });
            }
        } else {
            cancelPendingAutoSave();
        }
    }

    function markDirty(isDirty) {
        state.dirty = Boolean(isDirty);
        if (state.dirty) {
            state.editRevision += 1;
            state.lastSaveError = "";
            if (state.autoSave && state.auth.authenticated) {
                scheduleAutoSave();
            }
        } else {
            state.lastSaveError = "";
            cancelPendingAutoSave();
        }
        updateSaveStatusPill();
        syncSignedOutAuthBtn();
    }

    // =========================================================================
    // CONNECTOR & PIN GEOMETRY + AUTO-FIT
    // =========================================================================
    const FREEFORM_PAD_X = 12;
    const FREEFORM_PAD_TOP = HEADER_H + 12;
    const FREEFORM_PAD_BOTTOM = 12;
    const FREEFORM_LABEL_H = 18;

    function isFreeformBox(box) {
        return box?.layoutMode === "freeform";
    }

    function isFreeformConnectorsLocked(box) {
        return isFreeformBox(box) && Boolean(box.lockConnectors);
    }

    function normalizeConnLabelPos(pos) {
        return pos === "top" ? "top" : "bottom";
    }

    function getFreeformConnBounds(box, conn, dims) {
        const lblPos = normalizeConnLabelPos(conn?.labelPos);
        const minRx = FREEFORM_PAD_X;
        const maxRx = Math.max(minRx, (box?.width || 160) - dims.cw - FREEFORM_PAD_X);
        const minRy = lblPos === "top" ? HEADER_H + FREEFORM_LABEL_H + 6 : FREEFORM_PAD_TOP;
        const botClear = lblPos === "bottom" ? FREEFORM_LABEL_H + 6 : FREEFORM_PAD_BOTTOM;
        const maxRy = Math.max(minRy, (box?.height || 120) - dims.ch - botClear);
        return { minRx, maxRx, minRy, maxRy };
    }

    function findFreeConnectorSlot(box, dims, excludeConnId = null) {
        const existing = (box?.connectors || []).filter((c) => c.id !== excludeConnId);
        const gapX = 16;
        const gapY = 14;
        const occupied = existing.map((c) => {
            const d = measureConnector(c);
            const rx = Number.isFinite(c.rx) ? c.rx : FREEFORM_PAD_X;
            const ry = Number.isFinite(c.ry) ? c.ry : FREEFORM_PAD_TOP;
            const lblPos = normalizeConnLabelPos(c.labelPos);
            const topPad = lblPos === "top" ? FREEFORM_LABEL_H : 0;
            const botPad = lblPos === "bottom" ? FREEFORM_LABEL_H : 0;
            return {
                x1: rx - gapX / 2,
                y1: ry - topPad - gapY / 2,
                x2: rx + d.cw + gapX / 2,
                y2: ry + d.ch + botPad + gapY / 2,
            };
        });
        const boxW = Math.max(box?.width || 420, dims.cw + FREEFORM_PAD_X * 2);
        const boxH = Math.max(box?.height || 320, FREEFORM_PAD_TOP + dims.ch + FREEFORM_LABEL_H + 6);
        const maxTryX = Math.max(FREEFORM_PAD_X, boxW - dims.cw - FREEFORM_PAD_X);
        const maxTryY = Math.max(FREEFORM_PAD_TOP, boxH - dims.ch - FREEFORM_LABEL_H - 6);
        for (let ry = FREEFORM_PAD_TOP; ry <= maxTryY; ry += GRID_SIZE) {
            for (let rx = FREEFORM_PAD_X; rx <= maxTryX; rx += GRID_SIZE) {
                const sRx = Math.max(FREEFORM_PAD_X, Math.min(maxTryX, snap(rx)));
                const sRy = Math.max(FREEFORM_PAD_TOP, Math.min(maxTryY, snap(ry)));
                const cand = {
                    x1: sRx - gapX / 2,
                    y1: sRy - gapY / 2,
                    x2: sRx + dims.cw + gapX / 2,
                    y2: sRy + dims.ch + FREEFORM_LABEL_H + gapY / 2,
                };
                const hits = occupied.some(
                    (r) => cand.x1 < r.x2 && cand.x2 > r.x1 && cand.y1 < r.y2 && cand.y2 > r.y1
                );
                if (!hits) return { rx: sRx, ry: sRy };
            }
        }
        const maxBottom = occupied.reduce((m, r) => Math.max(m, r.y2), FREEFORM_PAD_TOP);
        return {
            rx: FREEFORM_PAD_X,
            ry: Math.max(FREEFORM_PAD_TOP, snap(maxBottom + 6)),
        };
    }

    const VALID_CONNECTOR_ORIENTATIONS = new Set(["", "horizontal", "vertical"]);

    function normalizeConnOrientation(o) {
        const val = String(o || "").trim().toLowerCase();
        return VALID_CONNECTOR_ORIENTATIONS.has(val) ? val : "";
    }

    function isConnectorHorizontal(conn) {
        const orient = normalizeConnOrientation(conn?.orientation);
        if (orient === "horizontal") return true;
        if (orient === "vertical") return false;
        if (conn?.layout === "circular" && !isSchematicPinListActive()) return true;
        return conn?.side === "top" || conn?.side === "bottom";
    }

    function isSchematicPinListActive(page = null) {
        if (state._drawingRenderOpts && typeof state._drawingRenderOpts.singleColumnConnectors === "boolean") {
            return state._drawingRenderOpts.singleColumnConnectors;
        }
        const p = page || activePage();
        return Boolean(p && p.schematicPinList);
    }

    function getEffectivePinsForConnector(conn, box = null) {
        const pins = conn?.pins || [];
        if (!isSchematicPinListActive() || !box || !shouldHideUnpopulatedPinsForBox(box)) {
            return pins;
        }
        return pins.filter((p) => (state.pinWireCounts.get(pinKey(box.id, conn.id, p.id)) || 0) > 0);
    }

    function measureConnector(conn, box = null) {
        const horizontal = isConnectorHorizontal(conn);
        if (isSchematicPinListActive()) {
            const visiblePins = getEffectivePinsForConnector(conn, box);
            const n = visiblePins.length;
            const pinSpan = n <= 1 ? 0 : (n - 1) * PIN_SPACING;
            const mainLen = Math.max(26, Math.ceil(pinSpan + 22));
            const crossLen = 22;
            return {
                isDual: false,
                isDualGrid: false,
                isTriple: false,
                isCircular: false,
                isSchematicSingleCol: true,
                effectivePins: visiblePins,
                horizontal,
                pinSpan,
                stagger: 0,
                cw: horizontal ? mainLen : crossLen,
                ch: horizontal ? crossLen : mainLen,
            };
        }

        const pins = conn.pins || [];
        const n = pins.length;
        if (conn.layout === "circular") {
            const ringR = n <= 1 ? 0 : Math.max(18, (n * 15) / (2 * Math.PI));
            const size = Math.ceil((ringR + 13) * 2);
            return {
                isDual: false,
                isDualGrid: false,
                isTriple: false,
                isCircular: true,
                isSchematicSingleCol: false,
                effectivePins: pins,
                ringR,
                horizontal,
                cw: size,
                ch: size,
            };
        }
        const isTriple = conn.layout === "triple-dsub" && n >= 3;
        const isDualGrid = !isTriple && conn.layout === "dual-grid" && n >= 2;
        const isDual = !isTriple && !isDualGrid && conn.layout === "dual-dsub" && n > 6;
        let pinSpan = 0;
        let stagger = 0;
        let crossLen = 22;
        if (isTriple) {
            const row1Count = Math.ceil(n / 3);
            const rem = n - row1Count;
            const row2Count = Math.ceil(rem / 2);
            stagger = PIN_SPACING * 0.5;
            pinSpan = Math.max(
                (row1Count - 1) * PIN_SPACING,
                row2Count > 0 ? (row2Count - 1) * PIN_SPACING + stagger : 0
            );
            crossLen = 48;
        } else {
            const twoRow = isDual || isDualGrid;
            const row1Count = twoRow ? Math.ceil(n / 2) : Math.max(1, n);
            const row2Count = twoRow ? n - row1Count : 0;
            stagger = isDual ? PIN_SPACING * 0.5 : 0;
            const evenDual = isDual && row2Count === row1Count;
            pinSpan = n <= 1 ? 0 : (row1Count - 1) * PIN_SPACING + (evenDual ? stagger : 0);
            crossLen = twoRow ? 34 : 22;
        }
        const pad = 11;
        const mainLen = Math.max(26, Math.ceil(pinSpan + pad * 2));
        if (horizontal) {
            return {
                isDual,
                isDualGrid,
                isTriple,
                isCircular: false,
                isSchematicSingleCol: false,
                effectivePins: pins,
                horizontal,
                pinSpan,
                stagger,
                cw: mainLen,
                ch: crossLen,
            };
        }
        return {
            isDual,
            isDualGrid,
            isTriple,
            isCircular: false,
            isSchematicSingleCol: false,
            effectivePins: pins,
            horizontal,
            pinSpan,
            stagger,
            cw: crossLen,
            ch: mainLen,
        };
    }

    const SIDE_LABEL_HEADROOM = 18;

    function connectorHasPinLabels(conn) {
        return Boolean((conn.pins || []).some((p) => p.label && p.label.trim()));
    }

    function measureConnectorLabelSlotW(conn, dims) {
        const lbl = formatConnectorDisplayLabel(conn);
        const lblW = lbl ? Math.ceil(lbl.length * 5.8 + 8) : 0;
        return Math.max(dims.cw, lblW);
    }

    function measureSidePinLabelsWidth(items) {
        let maxLen = 0;
        for (const d of items || []) {
            if (d.dims.horizontal || d.dims.isCircular) continue;
            const isMulti = d.dims.isDual || d.dims.isDualGrid || d.dims.isTriple;
            for (const p of d.conn.pins || []) {
                const raw = (p.label || "").trim();
                if (!raw) continue;
                const fullLen = isMulti ? (String(p.number || "").length + 2 + raw.length) : raw.length;
                if (fullLen > maxLen) maxLen = fullLen;
            }
        }
        if (maxLen === 0) return 0;
        const clampedChars = Math.min(24, Math.max(16, maxLen));
        return Math.ceil(clampedChars * 4.9 + 16);
    }

    function ensureBoxFitsConnectors(box, options = {}) {
        const shrinkToFit = Boolean(options && options.shrinkToFit);
        if (isFreeformBox(box)) {
            const conns = box.connectors || [];
            if (conns.length === 0) {
                box.width = Math.max(box.width || 420, 160);
                box.height = Math.max(box.height || 320, 120);
                return;
            }
            let maxRight = 160;
            let maxBottom = 120;
            for (const c of conns) {
                const dims = measureConnector(c, box);
                const lblPos = normalizeConnLabelPos(c.labelPos);
                const topClear = lblPos === "top" ? HEADER_H + FREEFORM_LABEL_H + 6 : FREEFORM_PAD_TOP;
                const botClear = lblPos === "bottom" ? FREEFORM_LABEL_H + 6 : FREEFORM_PAD_BOTTOM;
                if (!Number.isFinite(c.rx) || !Number.isFinite(c.ry)) {
                    const slot = findFreeConnectorSlot(box, dims, c.id);
                    c.rx = slot.rx;
                    c.ry = slot.ry;
                }
                c.rx = Math.max(FREEFORM_PAD_X, c.rx);
                c.ry = Math.max(topClear, c.ry);
                maxRight = Math.max(maxRight, c.rx + dims.cw + FREEFORM_PAD_X);
                maxBottom = Math.max(maxBottom, c.ry + dims.ch + botClear);
            }
            box.width = Math.max(box.width || 420, 160, Math.ceil(maxRight));
            box.height = Math.max(box.height || 320, 120, Math.ceil(maxBottom));
            return;
        }
        const conns = box.connectors || [];
        if (conns.length === 0) return;

        const bySide = { top: [], bottom: [], left: [], right: [] };
        for (const c of conns) {
            const side = bySide[c.side] ? c.side : "bottom";
            const dims = measureConnector(c, box);
            bySide[side].push({ conn: c, dims, slotW: measureConnectorLabelSlotW(c, dims) });
        }

        const gap = 12;
        const sideGap = 12 + SIDE_LABEL_HEADROOM;
        const topW = bySide.top.reduce((s, d) => s + d.slotW, 0) + Math.max(0, bySide.top.length - 1) * gap + 16;
        const botW = bySide.bottom.reduce((s, d) => s + d.slotW, 0) + Math.max(0, bySide.bottom.length - 1) * gap + 16;
        const leftW = bySide.left.reduce((m, d) => Math.max(m, d.dims.cw), 0);
        const rightW = bySide.right.reduce((m, d) => Math.max(m, d.dims.cw), 0);
        const leftLblW = measureSidePinLabelsWidth(bySide.left);
        const rightLblW = measureSidePinLabelsWidth(bySide.right);
        const leftReserve = leftW ? (leftW + leftLblW + 16) : 10;
        const rightReserve = rightW ? (rightW + rightLblW + 16) : 10;

        const subtitleMinW = box.subtitle ? Math.min(340, Math.ceil(box.subtitle.length * 5.4 + 24)) : 0;
        const titleMinW = Math.min(340, Math.max(140, (box.label || "").length * 7.6 + 28, subtitleMinW));
        const reqW = Math.max(
            titleMinW,
            topW + leftReserve + rightReserve,
            botW + leftReserve + rightReserve,
            leftReserve + rightReserve + 20
        );

        const topH = bySide.top.reduce((m, d) => Math.max(m, d.dims.ch + 20), 0);
        const botH = bySide.bottom.reduce((m, d) => Math.max(m, d.dims.ch + 20), 0);
        const sideItemH = (d) => {
            if (!d.dims.horizontal && !d.dims.isCircular && connectorHasPinLabels(d.conn)) {
                const effPins = d.dims.effectivePins || d.conn.pins || [];
                const labeledCount = effPins.filter((p) => p.label && p.label.trim()).length;
                if (labeledCount > 0 && labeledCount <= 40) {
                    return Math.max(d.dims.ch, Math.ceil(labeledCount * 9.8) + 12);
                }
            }
            return d.dims.ch;
        };
        const leftH = bySide.left.reduce((s, d) => s + sideItemH(d), 0) + Math.max(0, bySide.left.length - 1) * sideGap;
        const rightH = bySide.right.reduce((s, d) => s + sideItemH(d), 0) + Math.max(0, bySide.right.length - 1) * sideGap;
        const topOff = Math.max(SIDE_LABEL_HEADROOM + 6, topH);
        const botOff = botH > 0 ? botH + 10 : 8;
        const reqH = Math.max(
            90,
            HEADER_H + topOff + Math.max(leftH, rightH) + botOff,
            HEADER_H + topH + botH + 20
        );

        box.width = Math.max(box.width || 140, Math.ceil(reqW));
        box.height = shrinkToFit ? Math.ceil(reqH) : Math.max(box.height || 90, Math.ceil(reqH));
    }

    const VALID_CONNECTOR_GENDERS = new Set(["", "male", "female"]);

    function normalizeConnGender(g) {
        const val = String(g || "").trim().toLowerCase();
        return VALID_CONNECTOR_GENDERS.has(val) ? val : "";
    }

    function formatConnectorDisplayLabel(conn) {
        const base = (conn?.label || "").trim();
        const gender = normalizeConnGender(conn?.gender);
        if (!base) return gender === "male" ? "(M)" : gender === "female" ? "(F)" : "";
        const hasMaleSuffix =
            /\((?:[^)]*\dM|\s*M|Male)\)\s*$/i.test(base) ||
            /(?:^|[\s(-])(?:D|DE|DA|DB|DC|DD|HD)\s*-?\d+M\b/i.test(base);
        const hasFemaleSuffix =
            /\((?:[^)]*\dF|\s*F|Female)\)\s*$/i.test(base) ||
            /(?:^|[\s(-])(?:D|DE|DA|DB|DC|DD|HD)\s*-?\d+F\b/i.test(base);
        if (gender === "male" && !hasMaleSuffix) return `${base} (M)`;
        if (gender === "female" && !hasFemaleSuffix) return `${base} (F)`;
        return base;
    }

    function buildConnectorGenderButtons(box, conn, disabled, onChanged) {
        const current = normalizeConnGender(conn.gender);
        const options = [
            { value: "", label: "Standard" },
            { value: "male", label: "Male (M)" },
            { value: "female", label: "Female (F)" },
        ];
        return domEl(
            "div",
            { className: "cad-ctx-gender-grid" },
            options.map((opt) =>
                domEl("button", {
                    type: "button",
                    className: `cad-ctx-side-btn${current === opt.value ? " active" : ""}`,
                    textContent: opt.label,
                    disabled,
                    onClick: () => {
                        if (!canEdit() || normalizeConnGender(conn.gender) === opt.value) return;
                        pushUndo();
                        conn.gender = opt.value;
                        const page = activePage();
                        if (page) recomputePagePinIndex(page);
                        renderAll();
                        onChanged?.();
                    },
                })
            )
        );
    }

    function buildConnectorOrientationButtons(box, conn, disabled, onChanged) {
        const isHoriz = isConnectorHorizontal(conn);
        const options = [
            { value: "horizontal", label: "↔ Horizontal", active: isHoriz },
            { value: "vertical", label: "↕ Vertical (90°)", active: !isHoriz },
        ];
        return domEl(
            "div",
            { className: "cad-ctx-order-grid" },
            options.map((opt) =>
                domEl("button", {
                    type: "button",
                    className: `cad-ctx-side-btn${opt.active ? " active" : ""}`,
                    textContent: opt.label,
                    disabled,
                    onClick: () => {
                        if (!canEdit()) return;
                        const wantHoriz = opt.value === "horizontal";
                        if (isConnectorHorizontal(conn) === wantHoriz) return;
                        pushUndo();
                        conn.orientation = opt.value;
                        ensureBoxFitsConnectors(box);
                        const page = activePage();
                        if (page) recomputePagePinIndex(page);
                        renderAll();
                        onChanged?.();
                    },
                })
            )
        );
    }

    function buildConnectorLabelPosButtons(box, conn, disabled, onChanged) {
        const current = normalizeConnLabelPos(conn.labelPos);
        const options = [
            { value: "bottom", label: "Below" },
            { value: "top", label: "Above" },
        ];
        return domEl(
            "div",
            { className: "cad-ctx-order-grid" },
            options.map((opt) =>
                domEl("button", {
                    type: "button",
                    className: `cad-ctx-side-btn${current === opt.value ? " active" : ""}`,
                    textContent: opt.label,
                    disabled,
                    onClick: () => {
                        if (!canEdit() || normalizeConnLabelPos(conn.labelPos) === opt.value) return;
                        pushUndo();
                        conn.labelPos = opt.value;
                        ensureBoxFitsConnectors(box);
                        const page = activePage();
                        if (page) recomputePagePinIndex(page);
                        renderAll();
                        onChanged?.();
                    },
                })
            )
        );
    }

    const VALID_EDGE_ALIGNS = new Set(["start", "center", "spread", "end"]);

    function getBoxEdgeAlign(box, side) {
        const val = box?.edgeAlign?.[side];
        return VALID_EDGE_ALIGNS.has(val) ? val : "center";
    }

    function setBoxEdgeAlign(box, side, align) {
        if (!VALID_EDGE_ALIGNS.has(align)) return;
        if (!box.edgeAlign || typeof box.edgeAlign !== "object") {
            box.edgeAlign = {};
        }
        box.edgeAlign[side] = align;
    }

    function getOrderedConnectorsOnSide(box, side) {
        return (box.connectors || [])
            .filter((c) => (c.side || "bottom") === side)
            .sort((a, b) => (a.offset ?? 0.5) - (b.offset ?? 0.5));
    }

    function reorderConnectorOnSide(box, conn, delta) {
        const side = conn.side || "bottom";
        const ordered = getOrderedConnectorsOnSide(box, side);
        const idx = ordered.findIndex((c) => c.id === conn.id);
        const targetIdx = idx + delta;
        if (idx < 0 || targetIdx < 0 || targetIdx >= ordered.length) return false;
        [ordered[idx], ordered[targetIdx]] = [ordered[targetIdx], ordered[idx]];
        ordered.forEach((c, i) => {
            c.offset = Number(((i + 1) / (ordered.length + 1)).toFixed(3));
        });
        return true;
    }

    function buildEdgeAlignButtons(box, side, disabled, onChanged) {
        const isHoriz = side === "top" || side === "bottom";
        const current = getBoxEdgeAlign(box, side);
        const options = isHoriz
            ? [
                  { value: "start", label: "Left" },
                  { value: "center", label: "Center" },
                  { value: "spread", label: "Spread" },
                  { value: "end", label: "Right" },
              ]
            : [
                  { value: "start", label: "Top" },
                  { value: "center", label: "Center" },
                  { value: "spread", label: "Spread" },
                  { value: "end", label: "Bottom" },
              ];
        return domEl(
            "div",
            { className: "cad-ctx-side-grid" },
            options.map((opt) =>
                domEl("button", {
                    type: "button",
                    className: `cad-ctx-side-btn${current === opt.value ? " active" : ""}`,
                    textContent: opt.label,
                    disabled,
                    onClick: () => {
                        if (!canEdit() || getBoxEdgeAlign(box, side) === opt.value) return;
                        pushUndo();
                        setBoxEdgeAlign(box, side, opt.value);
                        renderAll();
                        onChanged?.();
                    },
                })
            )
        );
    }

    function buildEdgeOrderButtons(box, conn, disabled, onChanged, compactLabels = false) {
        const side = conn.side || "bottom";
        const ordered = getOrderedConnectorsOnSide(box, side);
        if (ordered.length <= 1) return null;
        const idx = ordered.findIndex((c) => c.id === conn.id);
        const isHoriz = side === "top" || side === "bottom";
        const prevLabel = isHoriz ? (compactLabels ? "◀ Left" : "◀ Move Left") : (compactLabels ? "▲ Up" : "▲ Move Up");
        const nextLabel = isHoriz ? (compactLabels ? "Right ▶" : "Move Right ▶") : (compactLabels ? "Down ▼" : "Move Down ▼");
        return domEl("div", { className: "cad-ctx-order-grid" }, [
            domEl("button", {
                type: "button",
                className: "cad-ctx-side-btn",
                textContent: prevLabel,
                disabled: disabled || idx <= 0,
                onClick: () => {
                    if (!canEdit()) return;
                    pushUndo();
                    if (reorderConnectorOnSide(box, conn, -1)) {
                        renderAll();
                        onChanged?.();
                    }
                },
            }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-side-btn",
                textContent: nextLabel,
                disabled: disabled || idx < 0 || idx >= ordered.length - 1,
                onClick: () => {
                    if (!canEdit()) return;
                    pushUndo();
                    if (reorderConnectorOnSide(box, conn, 1)) {
                        renderAll();
                        onChanged?.();
                    }
                },
            }),
        ]);
    }

    function computeBoxConnectorsLayout(box) {
        if (isFreeformBox(box)) {
            const results = new Map();
            for (const conn of box.connectors || []) {
                const dims = measureConnector(conn, box);
                const rx = Number.isFinite(conn.rx) ? conn.rx : FREEFORM_PAD_X;
                const ry = Number.isFinite(conn.ry) ? conn.ry : FREEFORM_PAD_TOP;
                results.set(conn.id, buildPinCoords(conn, box.x + rx, box.y + ry, dims));
            }
            return results;
        }
        const bySide = { top: [], bottom: [], left: [], right: [] };
        for (const conn of box.connectors || []) {
            const side = bySide[conn.side] ? conn.side : "bottom";
            const dims = measureConnector(conn, box);
            bySide[side].push({ conn, dims, slotW: measureConnectorLabelSlotW(conn, dims) });
        }

        const leftW = bySide.left.reduce((m, it) => Math.max(m, it.dims.cw), 0);
        const rightW = bySide.right.reduce((m, it) => Math.max(m, it.dims.cw), 0);
        const leftLblW = measureSidePinLabelsWidth(bySide.left);
        const rightLblW = measureSidePinLabelsWidth(bySide.right);
        const leftReserve = leftW ? (leftW + leftLblW + 16) : 10;
        const rightReserve = rightW ? (rightW + rightLblW + 16) : 10;
        const topH = bySide.top.reduce((m, it) => Math.max(m, it.dims.ch + 20), 0);
        const botH = bySide.bottom.reduce((m, it) => Math.max(m, it.dims.ch + 20), 0);

        const results = new Map();
        for (const [side, items] of Object.entries(bySide)) {
            if (items.length === 0) continue;
            items.sort((a, b) => (a.conn.offset ?? 0.5) - (b.conn.offset ?? 0.5));
            const align = getBoxEdgeAlign(box, side);

            if (side === "top" || side === "bottom") {
                const gap = 12;
                const minX = box.x + leftReserve;
                const maxX = box.x + box.width - rightReserve;
                const availW = Math.max(0, maxX - minX);
                const sumW = items.reduce((s, it) => s + it.slotW, 0);
                const totalW = sumW + Math.max(0, items.length - 1) * gap;

                if (align === "spread" && items.length > 1 && availW > sumW) {
                    const spreadGap = (availW - sumW) / (items.length + 1);
                    let cursor = minX + spreadGap;
                    items.forEach((it) => {
                        const itemCy = side === "top" ? box.y + HEADER_H + 5 : box.y + box.height - it.dims.ch - 5;
                        const itemCx = cursor + (it.slotW - it.dims.cw) / 2;
                        results.set(it.conn.id, buildPinCoords(it.conn, itemCx, itemCy, it.dims));
                        cursor += it.slotW + spreadGap;
                    });
                } else {
                    let startX;
                    if (align === "start") {
                        startX = minX;
                    } else if (align === "end") {
                        startX = Math.max(minX, maxX - totalW);
                    } else {
                        startX = Math.max(minX, Math.min(maxX - totalW, box.x + box.width / 2 - totalW / 2));
                    }
                    let cursor = startX;
                    items.forEach((it) => {
                        const itemCy = side === "top" ? box.y + HEADER_H + 5 : box.y + box.height - it.dims.ch - 5;
                        const itemCx = cursor + (it.slotW - it.dims.cw) / 2;
                        results.set(it.conn.id, buildPinCoords(it.conn, itemCx, itemCy, it.dims));
                        cursor += it.slotW + gap;
                    });
                }
            } else {
                const gap = 12 + SIDE_LABEL_HEADROOM;
                const minY = box.y + HEADER_H + Math.max(SIDE_LABEL_HEADROOM + 6, topH);
                const maxY = box.y + box.height - (botH > 0 ? botH + 10 : 8);
                const availH = Math.max(0, maxY - minY);
                const sumH = items.reduce((s, it) => s + it.dims.ch, 0);
                const totalH = sumH + Math.max(0, items.length - 1) * gap;

                if (align === "spread" && items.length > 1 && availH > sumH) {
                    const spreadGap = (availH - sumH) / (items.length + 1);
                    let cursor = minY + spreadGap;
                    items.forEach((it) => {
                        const itemCx = side === "left" ? box.x + 5 : box.x + box.width - it.dims.cw - 5;
                        results.set(it.conn.id, buildPinCoords(it.conn, itemCx, cursor, it.dims));
                        cursor += it.dims.ch + spreadGap;
                    });
                } else {
                    let startY;
                    if (align === "start") {
                        startY = minY;
                    } else if (align === "end") {
                        startY = Math.max(minY, maxY - totalH);
                    } else {
                        startY = Math.max(
                            minY,
                            Math.min(maxY - totalH, minY + Math.max(0, availH - totalH) / 2)
                        );
                    }
                    let cursor = startY;
                    items.forEach((it) => {
                        const itemCx = side === "left" ? box.x + 5 : box.x + box.width - it.dims.cw - 5;
                        results.set(it.conn.id, buildPinCoords(it.conn, itemCx, cursor, it.dims));
                        cursor += it.dims.ch + gap;
                    });
                }
            }
        }
        return results;
    }

    function buildPinCoords(conn, cx, cy, dims) {
        const pins = dims.effectivePins || conn.pins || [];
        const n = pins.length;
        const {
            cw, ch, horizontal, isDual, isDualGrid, isTriple, isCircular,
            isSchematicSingleCol = false, ringR, pinSpan = 0, stagger = PIN_SPACING * 0.5,
        } = dims;
        const isFemale = !isSchematicSingleCol && normalizeConnGender(conn.gender) === "female";
        const effLayout = isSchematicSingleCol ? "single" : (conn.layout || "single");
        const rowCount = isTriple ? 3 : ((isDual || isDualGrid) ? 2 : 1);

        const pinCoords = pins.map((pin, idx) => {
            let px, py;
            let rowIdx = 0;
            if (isCircular) {
                const centerX = cx + cw / 2;
                const centerY = cy + ch / 2;
                if (n === 1) {
                    px = centerX;
                    py = centerY;
                } else {
                    const baseAngle = horizontal ? -Math.PI / 2 : 0;
                    const angle = isFemale
                        ? baseAngle - Math.PI / n - (2 * Math.PI * idx) / n
                        : baseAngle + Math.PI / n + (2 * Math.PI * idx) / n;
                    px = centerX + ringR * Math.cos(angle);
                    py = centerY + ringR * Math.sin(angle);
                }
            } else if (isTriple) {
                const row1Count = Math.ceil(n / 3);
                const rem = n - row1Count;
                const row2Count = Math.ceil(rem / 2);
                let row, col;
                if (idx < row1Count) {
                    row = 0;
                    col = idx;
                } else if (idx < row1Count + row2Count) {
                    row = 1;
                    col = idx - row1Count;
                } else {
                    row = 2;
                    col = idx - row1Count - row2Count;
                }
                rowIdx = row;
                const rowShift = row === 1 ? stagger : 0;
                const offsetAlong = col * PIN_SPACING + rowShift;
                if (horizontal) {
                    const startX = cx + (cw - pinSpan) / 2;
                    px = isFemale ? startX + pinSpan - offsetAlong : startX + offsetAlong;
                    const row0OnTop = conn.side !== "bottom";
                    const outerY = row0OnTop ? cy + 9 : cy + ch - 9;
                    const midY = cy + ch / 2;
                    const innerY = row0OnTop ? cy + ch - 9 : cy + 9;
                    py = [outerY, midY, innerY][row];
                } else {
                    const startY = cy + (ch - pinSpan) / 2;
                    py = isFemale ? startY + pinSpan - offsetAlong : startY + offsetAlong;
                    const row0OnLeft = conn.side !== "right";
                    const outerX = row0OnLeft ? cx + 9 : cx + cw - 9;
                    const midX = cx + cw / 2;
                    const innerX = row0OnLeft ? cx + cw - 9 : cx + 9;
                    px = [outerX, midX, innerX][row];
                }
            } else if (isDual || isDualGrid) {
                const row1Count = Math.ceil(n / 2);
                const row = idx < row1Count ? 0 : 1;
                const col = row === 0 ? idx : idx - row1Count;
                rowIdx = row;
                const rowShift = row === 1 ? stagger : 0;
                const offsetAlong = col * PIN_SPACING + rowShift;
                if (horizontal) {
                    const startX = cx + (cw - pinSpan) / 2;
                    px = isFemale ? startX + pinSpan - offsetAlong : startX + offsetAlong;
                    const row0OnTop = conn.side !== "bottom";
                    const outerY = row0OnTop ? cy + 9 : cy + ch - 9;
                    const innerY = row0OnTop ? cy + ch - 9 : cy + 9;
                    py = row === 0 ? outerY : innerY;
                } else {
                    const startY = cy + (ch - pinSpan) / 2;
                    py = isFemale ? startY + pinSpan - offsetAlong : startY + offsetAlong;
                    const row0OnLeft = conn.side !== "right";
                    const outerX = row0OnLeft ? cx + 9 : cx + cw - 9;
                    const innerX = row0OnLeft ? cx + cw - 9 : cx + 9;
                    px = row === 0 ? outerX : innerX;
                }
            } else {
                const offsetAlong = idx * PIN_SPACING;
                if (horizontal) {
                    const startX = cx + (cw - pinSpan) / 2;
                    px = n <= 1 ? cx + cw / 2 : (isFemale ? startX + pinSpan - offsetAlong : startX + offsetAlong);
                    py = cy + ch / 2;
                } else {
                    const startY = cy + (ch - pinSpan) / 2;
                    py = n <= 1 ? cy + ch / 2 : (isFemale ? startY + pinSpan - offsetAlong : startY + offsetAlong);
                    px = cx + cw / 2;
                }
            }
            return { pin, x: px, y: py, rowIdx, rowCount, connLayout: effLayout };
        });

        return {
            cx, cy, cw, ch, horizontal,
            isCircular: Boolean(isCircular),
            isMultiRow: Boolean(isDual || isDualGrid || isTriple),
            isSchematicSingleCol: Boolean(isSchematicSingleCol),
            pinCoords,
        };
    }

    function resolvePinExitSide(box, conn, layout, pinX, pinY) {
        const side = conn.side || "bottom";
        if (isFreeformBox(box)) return side;
        if (layout.isCircular) return side;
        if (layout.horizontal) {
            if (side === "top" || side === "bottom") return side;
            const midY = box.y + HEADER_H + (box.height - HEADER_H) / 2;
            return pinY < midY ? "top" : "bottom";
        }
        if (side === "left" || side === "right") return side;
        const midX = box.x + box.width / 2;
        return pinX < midX ? "left" : "right";
    }

    function pairCrossingsIfFirstCloser(u, v, isSameSide) {
        const eps = 0.5;
        if (isSameSide) {
            return (u.pMin + eps < v.pMin && v.pMin < u.pMax - eps ? 1 : 0) +
                (u.pMin + eps < v.pMax && v.pMax < u.pMax - eps ? 1 : 0);
        }
        return (u.lo + eps < v.c1 && v.c1 < u.hi - eps ? 1 : 0) +
            (v.lo + eps < u.c2 && u.c2 < v.hi - eps ? 1 : 0);
    }

    function sortBucketForMinCrossings(items, isSameSide) {
        if (items.length <= 1) return;
        if (isSameSide) {
            items.sort(
                (u, v) =>
                    u.span - v.span ||
                    v.pMin - u.pMin ||
                    String(u.wire.id).localeCompare(String(v.wire.id))
            );
        } else {
            const avgSlope = items.reduce((s, it) => s + it.slope, 0) / items.length;
            items.sort((u, v) => {
                const diff = avgSlope >= 0 ? (v.sortSum - u.sortSum) : (u.sortSum - v.sortSum);
                return diff || String(u.wire.id).localeCompare(String(v.wire.id));
            });
        }
        if (items.length > 80) return;

        // Adjacent-swap pass (strict improvement only, preserving monotonic ties)
        let improved = true;
        for (let pass = 0; pass < items.length && improved; pass++) {
            improved = false;
            for (let i = 0; i < items.length - 1; i++) {
                const keep = pairCrossingsIfFirstCloser(items[i], items[i + 1], isSameSide);
                const flipped = pairCrossingsIfFirstCloser(items[i + 1], items[i], isSameSide);
                if (flipped < keep) {
                    const tmp = items[i];
                    items[i] = items[i + 1];
                    items[i + 1] = tmp;
                    improved = true;
                }
            }
        }

        // Single-wire reinsertion refinement to escape swap local minima
        const countAllCrossings = (arr) => {
            let total = 0;
            for (let i = 0; i < arr.length - 1; i++) {
                for (let j = i + 1; j < arr.length; j++) {
                    total += pairCrossingsIfFirstCloser(arr[i], arr[j], isSameSide);
                }
            }
            return total;
        };
        let curTotal = countAllCrossings(items);
        let moved = true;
        for (let pass = 0; pass < 6 && moved && curTotal > 0; pass++) {
            moved = false;
            for (let i = 0; i < items.length; i++) {
                const candItem = items[i];
                let bestJ = i;
                let bestScore = curTotal;
                for (let j = 0; j < items.length; j++) {
                    if (j === i) continue;
                    const trial = items.slice();
                    trial.splice(i, 1);
                    trial.splice(j, 0, candItem);
                    const score = countAllCrossings(trial);
                    if (score < bestScore) {
                        bestScore = score;
                        bestJ = j;
                    }
                }
                if (bestJ !== i) {
                    items.splice(i, 1);
                    items.splice(bestJ, 0, candItem);
                    curTotal = bestScore;
                    moved = true;
                    break;
                }
            }
        }
    }

    function clusterLinearEntries(entries, keyFn, gapThreshold = 48) {
        if (!entries || entries.length === 0) return [];
        const sorted = entries.slice().sort((u, v) => keyFn(u) - keyFn(v));
        const clusters = [[sorted[0]]];
        for (let i = 1; i < sorted.length; i++) {
            const prev = sorted[i - 1];
            const cur = sorted[i];
            if (keyFn(cur) - keyFn(prev) > gapThreshold) {
                clusters.push([cur]);
            } else {
                clusters[clusters.length - 1].push(cur);
            }
        }
        return clusters;
    }

    function recomputePagePinIndex(page) {
        state.pinPositions.clear();
        state.pinWireCounts.clear();
        state.wireStubSlots.clear();

        const epSlots = new Map();
        for (const w of page.wires || []) {
            const k1 = endpointKey(w.from);
            const k2 = endpointKey(w.to);
            const slotA = epSlots.get(k1) || 0;
            if (k1) {
                epSlots.set(k1, slotA + 1);
                state.pinWireCounts.set(k1, slotA + 1);
            }
            const slotB = epSlots.get(k2) || 0;
            if (k2) {
                epSlots.set(k2, slotB + 1);
                state.pinWireCounts.set(k2, slotB + 1);
            }
            state.wireStubSlots.set(w.id, { slotA, slotB });
        }

        const connObstacles = [];
        const CONN_PAD = 8;
        const LABEL_PAD = 14;
        for (const box of page.boxes || []) {
            ensureBoxFitsConnectors(box);
            const connLayouts = computeBoxConnectorsLayout(box);
            for (const conn of box.connectors || []) {
                const layout = connLayouts.get(conn.id);
                if (!layout) continue;
                const connKey = `${box.id}::${conn.id}`;
                const connSide = conn.side || "bottom";
                const freeform = isFreeformBox(box);
                const lblPos = freeform ? normalizeConnLabelPos(conn.labelPos) : null;
                const connRect = {
                    key: connKey,
                    x1: layout.cx,
                    y1: layout.cy,
                    x2: layout.cx + layout.cw,
                    y2: layout.cy + layout.ch,
                    side: connSide,
                    boxId: box.id,
                    connId: conn.id,
                };
                const obsX1 = layout.cx - CONN_PAD;
                const obsY1 = layout.cy - (freeform ? (lblPos === "top" ? LABEL_PAD : CONN_PAD) : (connSide === "top" ? CONN_PAD : LABEL_PAD));
                const obsX2 = layout.cx + layout.cw + CONN_PAD;
                const obsY2 = layout.cy + layout.ch + (freeform ? (lblPos === "bottom" ? LABEL_PAD : CONN_PAD) : (connSide === "top" ? LABEL_PAD : CONN_PAD));
                connObstacles.push({
                    key: connKey,
                    boxId: box.id,
                    connId: conn.id,
                    side: connSide,
                    rawX1: layout.cx,
                    rawY1: layout.cy,
                    rawX2: layout.cx + layout.cw,
                    rawY2: layout.cy + layout.ch,
                    x1: obsX1,
                    y1: obsY1,
                    x2: obsX2,
                    y2: obsY2,
                    boxX1: freeform ? obsX1 : box.x - 8,
                    boxY1: freeform ? obsY1 : box.y - 8,
                    boxX2: freeform ? obsX2 : box.x + box.width + 8,
                    boxY2: freeform ? obsY2 : box.y + box.height + 8,
                });
                for (const item of layout.pinCoords) {
                    state.pinPositions.set(pinKey(box.id, conn.id, item.pin.id), {
                        x: item.x,
                        y: item.y,
                        side: resolvePinExitSide(box, conn, layout, item.x, item.y),
                        box,
                        conn,
                        connRect,
                        connPinCoords: layout.pinCoords,
                        pin: item.pin,
                        rowIdx: item.rowIdx || 0,
                        rowCount: item.rowCount || 1,
                        connLayout: item.connLayout || (conn.layout || "single"),
                    });
                }
            }
            connObstacles.push({
                key: `header::${box.id}`,
                boxId: box.id,
                connId: null,
                isHeader: true,
                side: "top",
                rawX1: box.x,
                rawY1: box.y,
                rawX2: box.x + box.width,
                rawY2: box.y + HEADER_H,
                x1: box.x - 4,
                y1: box.y - 4,
                x2: box.x + box.width + 4,
                y2: box.y + HEADER_H + 4,
                boxX1: box.x - 8,
                boxY1: box.y - 8,
                boxX2: box.x + box.width + 8,
                boxY2: box.y + box.height + 8,
            });
        }

        // Box-avoiding orthogonal channel-grid (Hanan Grid) A* auto-router:
        // Guarantees automatic orthogonal wires NEVER overlap any box on the sheet.
        state.wireAutoLaneCoord.clear();
        state.wireAutoRoutePts.clear();
        routeAutoWiresAvoidingBoxes(page, connObstacles);
    }

    // =========================================================================
    // BOX-AVOIDING ORTHOGONAL CHANNEL-GRID (HANAN GRID) A* WIRE ROUTER (v3.1)
    // =========================================================================
    function buildPageRoutingSignature(page) {
        const parts = [
            page.id || "",
            page.autoDeconflictWires !== false ? "1" : "0",
            isSchematicPinListActive(page) ? "S1" : "S0",
            state.hideUnpopulatedPins ? "H1" : "H0",
        ];
        for (const b of page.boxes || []) {
            parts.push(`B:${b.id},${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.width)},${Math.round(b.height)},${b.layout || ""},${b.hideUnpopulatedPins ? 1 : 0}`);
            for (const c of b.connectors || []) {
                parts.push(`C:${c.id},${c.side || ""},${c.offset ?? ""},${c.x ?? ""},${c.y ?? ""},${c.layout || ""},${(c.pins || []).length}`);
            }
        }
        for (const t of page.terminations || []) {
            parts.push(`T:${t.id},${Math.round(t.x)},${Math.round(t.y)}`);
        }
        for (const w of page.wires || []) {
            const wps = w.waypoints && w.waypoints.length > 0
                ? w.waypoints.map((p) => `${Math.round(p.x)}:${Math.round(p.y)}`).join(",")
                : "";
            parts.push(`W:${w.id},${endpointKey(w.from)},${endpointKey(w.to)},${w.routing || ""},${wps},${w.midCoord ?? ""}`);
        }
        return parts.join("|");
    }

    function buildBoxObstacleData(page) {
        const HARD_PAD = 2;
        const SOFT_PAD = 18;
        const rawList = [];

        for (const box of page.boxes || []) {
            let bx1 = box.x;
            let by1 = box.y;
            let bx2 = box.x + box.width;
            let by2 = box.y + box.height;
            const connLayouts = computeBoxConnectorsLayout(box);
            for (const conn of box.connectors || []) {
                const l = connLayouts.get(conn.id);
                if (!l) continue;
                if (l.cx < bx1) bx1 = l.cx;
                if (l.cy < by1) by1 = l.cy;
                if (l.cx + l.cw > bx2) bx2 = l.cx + l.cw;
                if (l.cy + l.ch > by2) by2 = l.cy + l.ch;
            }
            rawList.push({
                id: box.id,
                box,
                freeform: isFreeformBox(box),
                raw: { x1: box.x, y1: box.y, x2: box.x + box.width, y2: box.y + box.height },
                body: { x1: bx1, y1: by1, x2: bx2, y2: by2 },
                hard: { x1: bx1 - HARD_PAD, y1: by1 - HARD_PAD, x2: bx2 + HARD_PAD, y2: by2 + HARD_PAD },
                padded: { x1: bx1 - SOFT_PAD, y1: by1 - SOFT_PAD, x2: bx2 + SOFT_PAD, y2: by2 + SOFT_PAD },
            });
        }

        // Adaptively clamp padding on faces where two boxes sit close together
        // so a valid centered corridor track remains open strictly outside both raw boxes.
        for (let i = 0; i < rawList.length; i++) {
            const a = rawList[i];
            for (let j = i + 1; j < rawList.length; j++) {
                const b = rawList[j];
                const yOverlap = a.body.y2 + SOFT_PAD > b.body.y1 && b.body.y2 + SOFT_PAD > a.body.y1;
                if (yOverlap) {
                    if (b.body.x1 >= a.body.x2) {
                        const gap = b.body.x1 - a.body.x2;
                        if (gap < 2 * HARD_PAD) {
                            const hPad = Math.max(0, gap * 0.4);
                            a.hard.x2 = Math.min(a.hard.x2, a.body.x2 + hPad);
                            b.hard.x1 = Math.max(b.hard.x1, b.body.x1 - hPad);
                        }
                        if (gap < 2 * SOFT_PAD) {
                            const sPad = Math.max(0.5, Math.min(SOFT_PAD, gap * 0.5 - 1));
                            a.padded.x2 = Math.min(a.padded.x2, a.body.x2 + sPad);
                            b.padded.x1 = Math.max(b.padded.x1, b.body.x1 - sPad);
                        }
                    } else if (a.body.x1 >= b.body.x2) {
                        const gap = a.body.x1 - b.body.x2;
                        if (gap < 2 * HARD_PAD) {
                            const hPad = Math.max(0, gap * 0.4);
                            b.hard.x2 = Math.min(b.hard.x2, b.body.x2 + hPad);
                            a.hard.x1 = Math.max(a.hard.x1, a.body.x1 - hPad);
                        }
                        if (gap < 2 * SOFT_PAD) {
                            const sPad = Math.max(0.5, Math.min(SOFT_PAD, gap * 0.5 - 1));
                            b.padded.x2 = Math.min(b.padded.x2, b.body.x2 + sPad);
                            a.padded.x1 = Math.max(a.padded.x1, a.body.x1 - sPad);
                        }
                    }
                }
                const xOverlap = a.body.x2 + SOFT_PAD > b.body.x1 && b.body.x2 + SOFT_PAD > a.body.x1;
                if (xOverlap) {
                    if (b.body.y1 >= a.body.y2) {
                        const gap = b.body.y1 - a.body.y2;
                        if (gap < 2 * HARD_PAD) {
                            const hPad = Math.max(0, gap * 0.4);
                            a.hard.y2 = Math.min(a.hard.y2, a.body.y2 + hPad);
                            b.hard.y1 = Math.max(b.hard.y1, b.body.y1 - hPad);
                        }
                        if (gap < 2 * SOFT_PAD) {
                            const sPad = Math.max(0.5, Math.min(SOFT_PAD, gap * 0.5 - 1));
                            a.padded.y2 = Math.min(a.padded.y2, a.body.y2 + sPad);
                            b.padded.y1 = Math.max(b.padded.y1, b.body.y1 - sPad);
                        }
                    } else if (a.body.y1 >= b.body.y2) {
                        const gap = a.body.y1 - b.body.y2;
                        if (gap < 2 * HARD_PAD) {
                            const hPad = Math.max(0, gap * 0.4);
                            b.hard.y2 = Math.min(b.hard.y2, b.body.y2 + hPad);
                            a.hard.y1 = Math.max(a.hard.y1, a.body.y1 - hPad);
                        }
                        if (gap < 2 * SOFT_PAD) {
                            const sPad = Math.max(0.5, Math.min(SOFT_PAD, gap * 0.5 - 1));
                            b.padded.y2 = Math.min(b.padded.y2, b.body.y2 + sPad);
                            a.padded.y1 = Math.max(a.padded.y1, a.body.y1 - sPad);
                        }
                    }
                }
            }
        }
        return rawList;
    }

    function dedupeSortedCoords(coords, eps = 1.0) {
        if (!coords || coords.length === 0) return [];
        const sorted = coords.filter(Number.isFinite).sort((a, b) => a - b);
        const out = [sorted[0]];
        for (let i = 1; i < sorted.length; i++) {
            if (sorted[i] - out[out.length - 1] >= eps) {
                out.push(sorted[i]);
            }
        }
        return out;
    }

    function insertCoordsSorted(base, extras) {
        const merged = base.slice();
        for (const v of extras) {
            if (!Number.isFinite(v)) continue;
            let lo = 0;
            let hi = merged.length;
            while (lo < hi) {
                const mid = (lo + hi) >> 1;
                if (merged[mid] < v) lo = mid + 1;
                else hi = mid;
            }
            if ((lo > 0 && Math.abs(merged[lo - 1] - v) < 0.25) || (lo < merged.length && Math.abs(merged[lo] - v) < 0.25)) {
                continue;
            }
            merged.splice(lo, 0, v);
        }
        return merged;
    }

    function findClosestCoordIndex(arr, val) {
        let lo = 0;
        let hi = arr.length - 1;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (arr[mid] < val) lo = mid + 1;
            else hi = mid;
        }
        if (lo > 0 && Math.abs(arr[lo - 1] - val) < Math.abs(arr[lo] - val)) return lo - 1;
        return lo;
    }

    function buildCompactAxisCoords(rawCoords, perimeterCoords, maxInterior = 38, minEps = 8) {
        let eps = minEps;
        let interior = dedupeSortedCoords(rawCoords, eps);
        while (interior.length > maxInterior && eps < 48) {
            eps = Math.round(eps * 1.45);
            interior = dedupeSortedCoords(rawCoords, eps);
        }
        return dedupeSortedCoords([...interior, ...perimeterCoords], 2.0);
    }

    function collectAdjacentGapMidpoints(intervals) {
        if (!intervals || intervals.length < 2) return [];
        const sorted = intervals.slice().sort((a, b) => a[0] - b[0]);
        const merged = [sorted[0].slice()];
        for (let i = 1; i < sorted.length; i++) {
            const cur = sorted[i];
            const last = merged[merged.length - 1];
            if (cur[0] <= last[1] + 2) {
                if (cur[1] > last[1]) last[1] = cur[1];
            } else {
                merged.push(cur.slice());
            }
        }
        const mids = [];
        for (let i = 0; i < merged.length - 1; i++) {
            mids.push((merged[i][1] + merged[i + 1][0]) / 2);
        }
        return mids;
    }

    function buildBaseHananGrid(obstacles, terminations) {
        const xs = [];
        const ys = [];
        const xIntervals = [];
        const yIntervals = [];
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;

        for (const ob of obstacles) {
            xs.push(ob.padded.x1, ob.padded.x2);
            ys.push(ob.padded.y1, ob.padded.y2);
            xIntervals.push([ob.hard.x1, ob.hard.x2]);
            yIntervals.push([ob.hard.y1, ob.hard.y2]);
            if (ob.padded.x1 < minX) minX = ob.padded.x1;
            if (ob.padded.y1 < minY) minY = ob.padded.y1;
            if (ob.padded.x2 > maxX) maxX = ob.padded.x2;
            if (ob.padded.y2 > maxY) maxY = ob.padded.y2;
        }
        for (const t of terminations || []) {
            if (Number.isFinite(t.x) && Number.isFinite(t.y)) {
                if (t.x < minX) minX = t.x;
                if (t.y < minY) minY = t.y;
                if (t.x > maxX) maxX = t.x;
                if (t.y > maxY) maxY = t.y;
            }
        }

        // O(B log B) centered corridor midpoints between adjacent disjoint obstacle intervals
        for (const mx of collectAdjacentGapMidpoints(xIntervals)) xs.push(mx);
        for (const my of collectAdjacentGapMidpoints(yIntervals)) ys.push(my);

        const perimXs = Number.isFinite(minX) ? [minX - 96, minX - 42, maxX + 42, maxX + 96] : [];
        const perimYs = Number.isFinite(minY) ? [minY - 96, minY - 42, maxY + 42, maxY + 96] : [];

        return {
            baseXs: buildCompactAxisCoords(xs, perimXs, 40, 8),
            baseYs: buildCompactAxisCoords(ys, perimYs, 40, 8),
        };
    }

    function buildPrecomputedWalkGrid(xs, ys, obstacles) {
        const Nx = xs.length;
        const Ny = ys.length;
        const hHard = new Uint8Array(Ny * Math.max(0, Nx - 1));
        const hPad = new Uint8Array(Ny * Math.max(0, Nx - 1));
        const vHard = new Uint8Array(Math.max(0, Ny - 1) * Nx);
        const vPad = new Uint8Array(Math.max(0, Ny - 1) * Nx);
        const hOcc = new Uint16Array(Ny * Math.max(0, Nx - 1));
        const vOcc = new Uint16Array(Math.max(0, Ny - 1) * Nx);

        const lowerBound = (arr, v) => {
            let lo = 0;
            let hi = arr.length;
            while (lo < hi) {
                const m = (lo + hi) >> 1;
                if (arr[m] < v) lo = m + 1;
                else hi = m;
            }
            return lo;
        };

        const markRect = (r, hArr, vArr) => {
            // Horizontal edges at ys[iy] where r.y1 < ys[iy] < r.y2
            const iyStart = lowerBound(ys, r.y1 + 0.01);
            const ixStartH = Math.max(0, lowerBound(xs, r.x1 + 0.01) - 1);
            for (let iy = iyStart; iy < Ny && ys[iy] < r.y2 - 0.01; iy++) {
                const rowOff = iy * (Nx - 1);
                for (let ix = ixStartH; ix < Nx - 1 && xs[ix] < r.x2 - 0.01; ix++) {
                    if (xs[ix + 1] > r.x1 + 0.01) {
                        hArr[rowOff + ix] = 1;
                    }
                }
            }
            // Vertical edges at xs[ix] where r.x1 < xs[ix] < r.x2
            const ixStart = lowerBound(xs, r.x1 + 0.01);
            const iyStartV = Math.max(0, lowerBound(ys, r.y1 + 0.01) - 1);
            for (let ix = ixStart; ix < Nx && xs[ix] < r.x2 - 0.01; ix++) {
                for (let iy = iyStartV; iy < Ny - 1 && ys[iy] < r.y2 - 0.01; iy++) {
                    if (ys[iy + 1] > r.y1 + 0.01) {
                        vArr[iy * Nx + ix] = 1;
                    }
                }
            }
        };

        for (const ob of obstacles) {
            markRect(ob.hard, hHard, vHard);
            markRect(ob.padded, hPad, vPad);
        }

        return { xs, ys, Nx, Ny, hHard, hPad, vHard, vPad, hOcc, vOcc };
    }

    function markGridOccupancyForPath(walkGrid, gridPath, weight = 1) {
        if (!walkGrid || !gridPath || gridPath.length < 2) return;
        const { xs, ys, Nx, Ny, hOcc, vOcc } = walkGrid;
        for (let k = 0; k < gridPath.length - 1; k++) {
            const p0 = gridPath[k];
            const p1 = gridPath[k + 1];
            if (Math.abs(p0.y - p1.y) < 0.5) {
                const iy = findClosestCoordIndex(ys, p0.y);
                if (Math.abs(ys[iy] - p0.y) > 2) continue;
                const ix0 = findClosestCoordIndex(xs, Math.min(p0.x, p1.x));
                const ix1 = findClosestCoordIndex(xs, Math.max(p0.x, p1.x));
                const rowOff = iy * (Nx - 1);
                for (let ix = ix0; ix < Math.min(ix1, Nx - 1); ix++) {
                    hOcc[rowOff + ix] = Math.min(65000, hOcc[rowOff + ix] + weight);
                }
            } else if (Math.abs(p0.x - p1.x) < 0.5) {
                const ix = findClosestCoordIndex(xs, p0.x);
                if (Math.abs(xs[ix] - p0.x) > 2) continue;
                const iy0 = findClosestCoordIndex(ys, Math.min(p0.y, p1.y));
                const iy1 = findClosestCoordIndex(ys, Math.max(p0.y, p1.y));
                for (let iy = iy0; iy < Math.min(iy1, Ny - 1); iy++) {
                    vOcc[iy * Nx + ix] = Math.min(65000, vOcc[iy * Nx + ix] + weight);
                }
            }
        }
    }

    const ASTAR_SCRATCH = {
        cap: 0,
        gScore: new Float64Array(0),
        parent: new Int32Array(0),
        seenStamp: new Int32Array(0),
        closedStamp: new Int32Array(0),
        curStamp: 0,
        heapSt: new Int32Array(4096),
        heapF: new Float64Array(4096),
    };

    function ensureAStarScratch(totalStates) {
        if (ASTAR_SCRATCH.cap < totalStates) {
            const nextCap = Math.max(totalStates, 4096);
            ASTAR_SCRATCH.cap = nextCap;
            ASTAR_SCRATCH.gScore = new Float64Array(nextCap);
            ASTAR_SCRATCH.parent = new Int32Array(nextCap);
            ASTAR_SCRATCH.seenStamp = new Int32Array(nextCap);
            ASTAR_SCRATCH.closedStamp = new Int32Array(nextCap);
            ASTAR_SCRATCH.curStamp = 0;
        }
        if (ASTAR_SCRATCH.heapSt.length < totalStates * 2) {
            const hCap = Math.max(totalStates * 2, 4096);
            ASTAR_SCRATCH.heapSt = new Int32Array(hCap);
            ASTAR_SCRATCH.heapF = new Float64Array(hCap);
        }
        ASTAR_SCRATCH.curStamp += 1;
        if (ASTAR_SCRATCH.curStamp >= 0x3fffffff) {
            ASTAR_SCRATCH.seenStamp.fill(0);
            ASTAR_SCRATCH.closedStamp.fill(0);
            ASTAR_SCRATCH.curStamp = 1;
        }
        return ASTAR_SCRATCH;
    }

    function tryDirectOrthogonalFastPath(portA, portB, sideA, sideB, obstacles, allowedHardIds) {
        const candidates = [];
        const dx = Math.abs(portA.x - portB.x);
        const dy = Math.abs(portA.y - portB.y);

        if (dx < 0.5 || dy < 0.5) {
            candidates.push({ pts: [portA, portB], bends: 0 });
        } else {
            candidates.push({ pts: [portA, { x: portB.x, y: portA.y }, portB], bends: 1 });
            candidates.push({ pts: [portA, { x: portA.x, y: portB.y }, portB], bends: 1 });
            if (dx >= 16) {
                const midX = (portA.x + portB.x) / 2;
                candidates.push({ pts: [portA, { x: midX, y: portA.y }, { x: midX, y: portB.y }, portB], bends: 2 });
            }
            if (dy >= 16) {
                const midY = (portA.y + portB.y) / 2;
                candidates.push({ pts: [portA, { x: portA.x, y: midY }, { x: portB.x, y: midY }, portB], bends: 2 });
            }
        }

        const prefStartH = sideA === "left" || sideA === "right";
        const prefStartV = sideA === "top" || sideA === "bottom";
        const prefEndH = sideB === "left" || sideB === "right";
        const prefEndV = sideB === "top" || sideB === "bottom";

        let best = null;
        let bestScore = Infinity;

        for (const cand of candidates) {
            const pts = cand.pts;
            let hardHit = false;
            let padHits = 0;
            for (let k = 0; k < pts.length - 1; k++) {
                if (segmentHitsAnyHardObstacle(pts[k], pts[k + 1], obstacles, allowedHardIds)) {
                    hardHit = true;
                    break;
                }
                if (segmentHitsAnyPaddedObstacle(pts[k], pts[k + 1], obstacles)) {
                    padHits += 1;
                }
            }
            if (hardHit) continue;
            // Only accept fast-path immediately if completely clear of padded boxes too
            if (padHits > 0) continue;

            let alignPen = 0;
            if (pts.length >= 2) {
                const firstH = Math.abs(pts[1].y - pts[0].y) < 0.5;
                const lastH = Math.abs(pts[pts.length - 1].y - pts[pts.length - 2].y) < 0.5;
                if ((prefStartH && !firstH) || (prefStartV && firstH)) alignPen += 24;
                if ((prefEndH && !lastH) || (prefEndV && lastH)) alignPen += 24;
            }
            const score = cand.bends * 165 + alignPen;
            if (score < bestScore) {
                bestScore = score;
                best = pts;
            }
        }
        return best;
    }

    function snapPortToWalkGrid(port, side, walkGrid, obstacles, allowedHardIds) {
        const { xs, ys, Nx, Ny } = walkGrid;
        const ix0 = findClosestCoordIndex(xs, port.x);
        const iy0 = findClosestCoordIndex(ys, port.y);
        const candIx = [ix0];
        if (ix0 + 1 < Nx) candIx.push(ix0 + 1);
        if (ix0 - 1 >= 0) candIx.push(ix0 - 1);
        const candIy = [iy0];
        if (iy0 + 1 < Ny) candIy.push(iy0 + 1);
        if (iy0 - 1 >= 0) candIy.push(iy0 - 1);

        let best = null;
        let bestDist = Infinity;
        const horizPref = side === "left" || side === "right";

        for (const ix of candIx) {
            for (const iy of candIy) {
                const gx = xs[ix];
                const gy = ys[iy];
                // Prefer outward side when snapping so we don't step back toward the box
                if (side === "right" && gx < port.x - 1) continue;
                if (side === "left" && gx > port.x + 1) continue;
                if (side === "bottom" && gy < port.y - 1) continue;
                if (side === "top" && gy > port.y + 1) continue;

                const gPt = { x: gx, y: gy };
                const d = Math.abs(gx - port.x) + Math.abs(gy - port.y);
                if (d >= bestDist) continue;

                // Test orthogonal 1-bend bridge port -> gPt
                const mid1 = horizPref ? { x: gx, y: port.y } : { x: port.x, y: gy };
                const mid2 = horizPref ? { x: port.x, y: gy } : { x: gx, y: port.y };
                if (
                    !segmentHitsAnyHardObstacle(port, mid1, obstacles, allowedHardIds) &&
                    !segmentHitsAnyHardObstacle(mid1, gPt, obstacles, allowedHardIds)
                ) {
                    bestDist = d;
                    best = { ix, iy, bridge: [port, mid1, gPt] };
                } else if (
                    !segmentHitsAnyHardObstacle(port, mid2, obstacles, allowedHardIds) &&
                    !segmentHitsAnyHardObstacle(mid2, gPt, obstacles, allowedHardIds)
                ) {
                    bestDist = d;
                    best = { ix, iy, bridge: [port, mid2, gPt] };
                }
            }
        }
        if (best) return best;

        // Relax outward preference if tightly constrained
        for (const ix of candIx) {
            for (const iy of candIy) {
                const gPt = { x: xs[ix], y: ys[iy] };
                const mid = { x: gPt.x, y: port.y };
                if (
                    !segmentHitsAnyHardObstacle(port, mid, obstacles, allowedHardIds) &&
                    !segmentHitsAnyHardObstacle(mid, gPt, obstacles, allowedHardIds)
                ) {
                    return { ix, iy, bridge: [port, mid, gPt] };
                }
            }
        }
        return { ix: ix0, iy: iy0, bridge: [port, { x: xs[ix0], y: port.y }, { x: xs[ix0], y: ys[iy0] }] };
    }

    function buildGuaranteedPerimeterFallback(portA, portB, walkGrid, obstacles, allowedHardIds) {
        const { xs, ys } = walkGrid;
        const topY = ys[0];
        const botY = ys[ys.length - 1];
        const leftX = xs[0];
        const rightX = xs[xs.length - 1];

        const tries = [
            [portA, { x: portA.x, y: topY }, { x: portB.x, y: topY }, portB],
            [portA, { x: portA.x, y: botY }, { x: portB.x, y: botY }, portB],
            [portA, { x: leftX, y: portA.y }, { x: leftX, y: portB.y }, portB],
            [portA, { x: rightX, y: portA.y }, { x: rightX, y: portB.y }, portB],
        ];
        for (const poly of tries) {
            let blocked = false;
            for (let k = 0; k < poly.length - 1; k++) {
                if (segmentHitsAnyHardObstacle(poly[k], poly[k + 1], obstacles, allowedHardIds)) {
                    blocked = true;
                    break;
                }
            }
            if (!blocked) return poly;
        }
        return tries[0];
    }

    function hasVisibleBlockingPinOnExit(ep, side) {
        if (!ep || !ep.box || !ep.conn || !ep.pin) return true;
        const exitSide = side || ep.side;
        if (!exitSide) return false;
        const pinCoords = ep.connPinCoords;
        if (!Array.isArray(pinCoords) || pinCoords.length === 0) return true;
        const hideUnpop = shouldHideUnpopulatedPinsForBox(ep.box);
        for (const other of pinCoords) {
            if (!other || !other.pin || other.pin.id === ep.pin.id) continue;
            if (hideUnpop && (state.pinWireCounts.get(pinKey(ep.box.id, ep.conn.id, other.pin.id)) || 0) === 0) {
                continue;
            }
            if (exitSide === "left" && other.x < ep.x - 2 && Math.abs(other.y - ep.y) < 12) return true;
            if (exitSide === "right" && other.x > ep.x + 2 && Math.abs(other.y - ep.y) < 12) return true;
            if (exitSide === "top" && other.y < ep.y - 2 && Math.abs(other.x - ep.x) < 12) return true;
            if (exitSide === "bottom" && other.y > ep.y + 2 && Math.abs(other.x - ep.x) < 12) return true;
        }
        return false;
    }

    function getInnerColumnEscapeOffset(ep, side = null) {
        if (!ep || !ep.box || isSchematicPinListActive()) return 0;
        const rowIdx = ep.rowIdx || 0;
        if (rowIdx <= 0) return 0;
        if (!hasVisibleBlockingPinOnExit(ep, side)) return 0;
        if (ep.connLayout === "dual-grid") return 8;
        if (ep.connLayout === "triple-dsub" && rowIdx === 2) return -6.5;
        return 0;
    }

    function getPinChannelAnchor(ep, side) {
        const esc = getInnerColumnEscapeOffset(ep, side);
        if (!esc || !side) return { x: ep.x, y: ep.y, escaped: false };
        if (side === "left" || side === "right") {
            return { x: ep.x, y: ep.y + esc, escaped: true };
        }
        return { x: ep.x + esc, y: ep.y, escaped: true };
    }

    function computeEndpointExitPort(ep, side, slot, obstacles, obById) {
        if (!ep || !ep.box || !side) {
            return { x: ep.x, y: ep.y };
        }
        const anch = getPinChannelAnchor(ep, side);
        const own = obById.get(ep.box.id);
        if (!own) return stubPoint(anch, side, 18 + slot * 8);

        const extraSlot = slot * 8;
        if (side === "right") {
            let ex = Math.max(own.padded.x2, own.body.x2 + 16, anch.x + 16) + extraSlot;
            let nearest = Infinity;
            for (const ob of obstacles) {
                if (ob.id === own.id) continue;
                if (anch.y > ob.hard.y1 && anch.y < ob.hard.y2 && ob.hard.x1 >= own.body.x2 - 2) {
                    if (ob.hard.x1 < nearest) nearest = ob.hard.x1;
                }
            }
            if (ex >= nearest - 1) {
                const gap = nearest - own.body.x2;
                ex = gap >= 2 ? own.body.x2 + gap * 0.5 : own.body.x2 + 2;
            }
            return { x: ex, y: anch.y };
        }
        if (side === "left") {
            let ex = Math.min(own.padded.x1, own.body.x1 - 16, anch.x - 16) - extraSlot;
            let nearest = -Infinity;
            for (const ob of obstacles) {
                if (ob.id === own.id) continue;
                if (anch.y > ob.hard.y1 && anch.y < ob.hard.y2 && ob.hard.x2 <= own.body.x1 + 2) {
                    if (ob.hard.x2 > nearest) nearest = ob.hard.x2;
                }
            }
            if (ex <= nearest + 1) {
                const gap = own.body.x1 - nearest;
                ex = gap >= 2 ? own.body.x1 - gap * 0.5 : own.body.x1 - 2;
            }
            return { x: ex, y: anch.y };
        }
        if (side === "bottom") {
            let ey = Math.max(own.padded.y2, own.body.y2 + 16, anch.y + 16) + extraSlot;
            let nearest = Infinity;
            for (const ob of obstacles) {
                if (ob.id === own.id) continue;
                if (anch.x > ob.hard.x1 && anch.x < ob.hard.x2 && ob.hard.y1 >= own.body.y2 - 2) {
                    if (ob.hard.y1 < nearest) nearest = ob.hard.y1;
                }
            }
            if (ey >= nearest - 1) {
                const gap = nearest - own.body.y2;
                ey = gap >= 2 ? own.body.y2 + gap * 0.5 : own.body.y2 + 2;
            }
            return { x: anch.x, y: ey };
        }
        if (side === "top") {
            let ey = Math.min(own.padded.y1, own.body.y1 - 16, anch.y - 16) - extraSlot;
            let nearest = -Infinity;
            for (const ob of obstacles) {
                if (ob.id === own.id) continue;
                if (anch.x > ob.hard.x1 && anch.x < ob.hard.x2 && ob.hard.y2 <= own.body.y1 + 2) {
                    if (ob.hard.y2 > nearest) nearest = ob.hard.y2;
                }
            }
            if (ey <= nearest + 1) {
                const gap = own.body.y1 - nearest;
                ey = gap >= 2 ? own.body.y1 - gap * 0.5 : own.body.y1 - 2;
            }
            return { x: anch.x, y: ey };
        }
        return { x: anch.x, y: anch.y };
    }

    function horizSegHitsRect(y, xLo, xHi, r) {
        return y > r.y1 + 0.01 && y < r.y2 - 0.01 && xHi > r.x1 + 0.01 && xLo < r.x2 - 0.01;
    }

    function vertSegHitsRect(x, yLo, yHi, r) {
        return x > r.x1 + 0.01 && x < r.x2 - 0.01 && yHi > r.y1 + 0.01 && yLo < r.y2 - 0.01;
    }

    function pointStrictlyInRect(pt, r) {
        return pt.x > r.x1 + 0.01 && pt.x < r.x2 - 0.01 && pt.y > r.y1 + 0.01 && pt.y < r.y2 - 0.01;
    }

    function segmentHitsAnyHardObstacle(p0, p1, obstacles, allowedHardIds) {
        const dx = Math.abs(p1.x - p0.x);
        const dy = Math.abs(p1.y - p0.y);
        if (dx < 0.05 && dy < 0.05) return false;
        if (dy <= dx) {
            const y = (p0.y + p1.y) / 2;
            const lo = Math.min(p0.x, p1.x);
            const hi = Math.max(p0.x, p1.x);
            for (const ob of obstacles) {
                if (allowedHardIds && allowedHardIds.has(ob.id)) continue;
                if (horizSegHitsRect(y, lo, hi, ob.hard)) return true;
            }
        } else {
            const x = (p0.x + p1.x) / 2;
            const lo = Math.min(p0.y, p1.y);
            const hi = Math.max(p0.y, p1.y);
            for (const ob of obstacles) {
                if (allowedHardIds && allowedHardIds.has(ob.id)) continue;
                if (vertSegHitsRect(x, lo, hi, ob.hard)) return true;
            }
        }
        return false;
    }

    function segmentHitsAnyPaddedObstacle(p0, p1, obstacles) {
        const dx = Math.abs(p1.x - p0.x);
        const dy = Math.abs(p1.y - p0.y);
        if (dx < 0.05 && dy < 0.05) return false;
        if (dy <= dx) {
            const y = (p0.y + p1.y) / 2;
            const lo = Math.min(p0.x, p1.x);
            const hi = Math.max(p0.x, p1.x);
            for (const ob of obstacles) {
                if (horizSegHitsRect(y, lo, hi, ob.padded)) return true;
            }
        } else {
            const x = (p0.x + p1.x) / 2;
            const lo = Math.min(p0.y, p1.y);
            const hi = Math.max(p0.y, p1.y);
            for (const ob of obstacles) {
                if (vertSegHitsRect(x, lo, hi, ob.padded)) return true;
            }
        }
        return false;
    }

    function simplifyOrthogonalPts(pts) {
        if (!pts || pts.length < 2) return pts || [];
        const clean = [{ x: pts[0].x, y: pts[0].y }];
        for (let i = 1; i < pts.length; i++) {
            const prev = clean[clean.length - 1];
            if (Math.hypot(pts[i].x - prev.x, pts[i].y - prev.y) > 0.35) {
                clean.push({ x: pts[i].x, y: pts[i].y });
            }
        }
        let changed = true;
        while (changed && clean.length >= 3) {
            changed = false;
            for (let i = 1; i < clean.length - 1; i++) {
                const p0 = clean[i - 1];
                const p1 = clean[i];
                const p2 = clean[i + 1];
                if (
                    (Math.abs(p0.x - p1.x) < 0.35 && Math.abs(p1.x - p2.x) < 0.35) ||
                    (Math.abs(p0.y - p1.y) < 0.35 && Math.abs(p1.y - p2.y) < 0.35)
                ) {
                    clean.splice(i, 1);
                    changed = true;
                    break;
                }
            }
        }
        return clean;
    }

    function routeSingleWireAStar(portA, portB, sideA, sideB, walkGrid, obstacles, useCongestion, costOpts = null) {
        const allowedHardIds = new Set();
        for (const ob of obstacles) {
            if (pointStrictlyInRect(portA, ob.hard) || pointStrictlyInRect(portB, ob.hard)) {
                allowedHardIds.add(ob.id);
            }
        }

        // O(1) fast-path: skip A* completely when a clean unobstructed L or Z path exists
        if (!costOpts?.skipFastPath) {
            const direct = tryDirectOrthogonalFastPath(portA, portB, sideA, sideB, obstacles, allowedHardIds);
            if (direct) return direct;
        }

        const { xs, ys, Nx, Ny, hHard, hPad, vHard, vPad, hOcc, vOcc } = walkGrid;
        if (Nx < 2 || Ny < 2) return [portA, portB];

        const snapA = snapPortToWalkGrid(portA, sideA, walkGrid, obstacles, allowedHardIds);
        const snapB = snapPortToWalkGrid(portB, sideB, walkGrid, obstacles, allowedHardIds);
        const sx = snapA.ix;
        const sy = snapA.iy;
        const gx = snapB.ix;
        const gy = snapB.iy;

        if (sx === gx && sy === gy) {
            return simplifyOrthogonalPts([...snapA.bridge, ...snapB.bridge.slice().reverse()]);
        }

        const gxCoord = xs[gx];
        const gyCoord = ys[gy];
        const totalStates = Nx * Ny * 2;
        const scratch = ensureAStarScratch(totalStates);
        const { gScore, parent, seenStamp, closedStamp, curStamp, heapSt, heapF } = scratch;

        let heapLen = 0;
        const heapPush = (st, f) => {
            let i = heapLen++;
            while (i > 0) {
                const p = (i - 1) >> 1;
                if (heapF[p] <= f) break;
                heapSt[i] = heapSt[p];
                heapF[i] = heapF[p];
                i = p;
            }
            heapSt[i] = st;
            heapF[i] = f;
        };
        const heapPop = () => {
            const top = heapSt[0];
            heapLen -= 1;
            const lastSt = heapSt[heapLen];
            const lastF = heapF[heapLen];
            if (heapLen > 0) {
                let i = 0;
                while (true) {
                    const l = (i << 1) + 1;
                    const r = l + 1;
                    let sm = i;
                    if (l < heapLen && heapF[l] < lastF) sm = l;
                    if (r < heapLen && heapF[r] < (sm === i ? lastF : heapF[l])) sm = r;
                    if (sm === i) break;
                    heapSt[i] = heapSt[sm];
                    heapF[i] = heapF[sm];
                    i = sm;
                }
                heapSt[i] = lastSt;
                heapF[i] = lastF;
            }
            return top;
        };

        const BEND_PENALTY = costOpts?.bendPenalty ?? 165;
        const PADDED_PENALTY = costOpts?.paddedPenalty ?? 220;
        const OCC_PENALTY = useCongestion ? (costOpts?.occPenalty ?? 8) : 0;
        const hasAllowedHard = allowedHardIds.size > 0;
        const MAX_POPS = 1500;

        const prefStartDir = (sideA === "left" || sideA === "right") ? 0 : ((sideA === "top" || sideA === "bottom") ? 1 : -1);
        const prefEndDir = (sideB === "left" || sideB === "right") ? 0 : ((sideB === "top" || sideB === "bottom") ? 1 : -1);
        const h0 = Math.abs(xs[sx] - gxCoord) + Math.abs(ys[sy] - gyCoord);
        for (let d = 0; d < 2; d++) {
            const st = (sy * Nx + sx) * 2 + d;
            const startCost = (prefStartDir !== -1 && d !== prefStartDir) ? 18 : 0;
            seenStamp[st] = curStamp;
            gScore[st] = startCost;
            parent[st] = -1;
            heapPush(st, startCost + h0);
        }

        const DIRS = [
            [1, 0, 0],
            [-1, 0, 0],
            [0, 1, 1],
            [0, -1, 1],
        ];
        const rowStrideH = Nx - 1;
        let goalState = -1;
        let pops = 0;

        while (heapLen > 0) {
            const cur = heapPop();
            if (closedStamp[cur] === curStamp) continue;
            closedStamp[cur] = curStamp;

            const curDir = cur & 1;
            const cell = cur >> 1;
            const ix = cell % Nx;
            const iy = (cell - ix) / Nx;
            if (ix === gx && iy === gy) {
                goalState = cur;
                break;
            }
            if (++pops > MAX_POPS) break;

            const curG = gScore[cur];
            const cx = xs[ix];
            const cy = ys[iy];

            for (let k = 0; k < 4; k++) {
                const nix = ix + DIRS[k][0];
                const niy = iy + DIRS[k][1];
                if (nix < 0 || nix >= Nx || niy < 0 || niy >= Ny) continue;
                const ndir = DIRS[k][2];
                const nextSt = (niy * Nx + nix) * 2 + ndir;
                if (closedStamp[nextSt] === curStamp) continue;

                const nx = xs[nix];
                const ny = ys[niy];
                let dist;
                let extra = 0;

                if (ndir === 0) {
                    const eIdx = iy * rowStrideH + (ix < nix ? ix : nix);
                    if (hHard[eIdx]) {
                        if (!hasAllowedHard) continue;
                        if (segmentHitsAnyHardObstacle({ x: cx, y: cy }, { x: nx, y: ny }, obstacles, allowedHardIds)) continue;
                    }
                    dist = Math.abs(nx - cx);
                    if (hPad[eIdx]) extra += PADDED_PENALTY;
                    if (OCC_PENALTY > 0 && hOcc[eIdx] > 0) extra += OCC_PENALTY * Math.min(3, hOcc[eIdx]);
                } else {
                    const eIdx = (iy < niy ? iy : niy) * Nx + ix;
                    if (vHard[eIdx]) {
                        if (!hasAllowedHard) continue;
                        if (segmentHitsAnyHardObstacle({ x: cx, y: cy }, { x: nx, y: ny }, obstacles, allowedHardIds)) continue;
                    }
                    dist = Math.abs(ny - cy);
                    if (vPad[eIdx]) extra += PADDED_PENALTY;
                    if (OCC_PENALTY > 0 && vOcc[eIdx] > 0) extra += OCC_PENALTY * Math.min(3, vOcc[eIdx]);
                }

                if (dist < 0.01) continue;
                let stepCost = dist + extra + (ndir !== curDir ? BEND_PENALTY : 0);
                if (nix === gx && niy === gy && prefEndDir !== -1 && ndir !== prefEndDir) {
                    stepCost += 18;
                }

                const candG = curG + stepCost;
                if (seenStamp[nextSt] !== curStamp || candG < gScore[nextSt]) {
                    seenStamp[nextSt] = curStamp;
                    gScore[nextSt] = candG;
                    parent[nextSt] = cur;
                    const h = Math.abs(nx - gxCoord) + Math.abs(ny - gyCoord);
                    heapPush(nextSt, candG + h);
                }
            }
        }

        if (goalState === -1) {
            return buildGuaranteedPerimeterFallback(portA, portB, walkGrid, obstacles, allowedHardIds);
        }

        const rev = [];
        let cur = goalState;
        while (cur !== -1) {
            const cell = cur >> 1;
            const ix = cell % Nx;
            const iy = (cell - ix) / Nx;
            rev.push({ x: xs[ix], y: ys[iy] });
            cur = parent[cur];
        }
        rev.reverse();
        if (useCongestion) {
            markGridOccupancyForPath(walkGrid, rev, costOpts?.occWeight ?? 1);
        }
        return simplifyOrthogonalPts([...snapA.bridge, ...rev, ...snapB.bridge.slice().reverse()]);
    }

    function isStubOutwardClear(pinEp, nextPt, side) {
        if (!pinEp || !pinEp.box || !side) return true;
        const b = pinEp.box;
        if (side === "right") return Math.abs(nextPt.y - pinEp.y) < 0.5 && nextPt.x >= Math.max(pinEp.x, b.x + b.width) + 1;
        if (side === "left") return Math.abs(nextPt.y - pinEp.y) < 0.5 && nextPt.x <= Math.min(pinEp.x, b.x) - 1;
        if (side === "bottom") return Math.abs(nextPt.x - pinEp.x) < 0.5 && nextPt.y >= Math.max(pinEp.y, b.y + b.height) + 1;
        if (side === "top") return Math.abs(nextPt.x - pinEp.x) < 0.5 && nextPt.y <= Math.min(pinEp.y, b.y) - 1;
        return true;
    }

    function isWireStrictlyClearOfBoxes(poly, a, b, sideA, sideB, obstacles, allowedHardIds = null) {
        if (!poly || poly.length < 2) return false;
        const anchA = a ? getPinChannelAnchor(a, sideA) : null;
        const anchB = b ? getPinChannelAnchor(b, sideB) : null;
        const hasEscA = Boolean(
            anchA && anchA.escaped && poly.length >= 3 &&
            Math.hypot(poly[1].x - anchA.x, poly[1].y - anchA.y) < 0.6
        );
        const hasEscB = Boolean(
            anchB && anchB.escaped && poly.length >= 3 &&
            Math.hypot(poly[poly.length - 2].x - anchB.x, poly[poly.length - 2].y - anchB.y) < 0.6
        );
        const checkStartEp = hasEscA ? { ...a, x: anchA.x, y: anchA.y } : a;
        const checkStartNext = hasEscA ? poly[2] : poly[1];
        const checkEndEp = hasEscB ? { ...b, x: anchB.x, y: anchB.y } : b;
        const checkEndPrev = hasEscB ? poly[poly.length - 3] : poly[poly.length - 2];

        if (!isStubOutwardClear(checkStartEp, checkStartNext, sideA)) return false;
        if (!isStubOutwardClear(checkEndEp, checkEndPrev, sideB)) return false;

        const allowBase = allowedHardIds ? new Set(allowedHardIds) : new Set();
        const allowFirst = new Set(allowBase);
        if (a && a.box) allowFirst.add(a.box.id);
        const allowLast = new Set(allowBase);
        if (b && b.box) allowLast.add(b.box.id);

        const firstEndIdx = hasEscA ? 1 : 0;
        const lastStartIdx = hasEscB ? poly.length - 3 : poly.length - 2;
        for (let k = 0; k < poly.length - 1; k++) {
            const allow = k <= firstEndIdx
                ? allowFirst
                : (k >= lastStartIdx ? allowLast : allowBase);
            if (segmentHitsAnyHardObstacle(poly[k], poly[k + 1], obstacles, allow)) return false;
        }
        return !hasPolylineSelfIntersection(poly);
    }

    function inflateObstaclesForBundle(baseObstacles, extraMargin) {
        const inflated = baseObstacles.map((ob) => ({
            id: ob.id,
            box: ob.box,
            freeform: ob.freeform,
            raw: ob.raw,
            body: ob.body,
            hard: {
                x1: ob.hard.x1 - extraMargin,
                y1: ob.hard.y1 - extraMargin,
                x2: ob.hard.x2 + extraMargin,
                y2: ob.hard.y2 + extraMargin,
            },
            padded: {
                x1: ob.padded.x1 - extraMargin,
                y1: ob.padded.y1 - extraMargin,
                x2: ob.padded.x2 + extraMargin,
                y2: ob.padded.y2 + extraMargin,
            },
        }));
        return inflated;
    }

    function buildBundleHananGrid(inflatedObs, baseObstacles, terminations, extraMargin) {
        const xs = [];
        const ys = [];
        const xIntervals = [];
        const yIntervals = [];
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;

        for (const ob of inflatedObs) {
            xs.push(ob.hard.x1 - 4, ob.hard.x2 + 4);
            ys.push(ob.hard.y1 - 4, ob.hard.y2 + 4);
            if (ob.padded.x1 < minX) minX = ob.padded.x1;
            if (ob.padded.y1 < minY) minY = ob.padded.y1;
            if (ob.padded.x2 > maxX) maxX = ob.padded.x2;
            if (ob.padded.y2 > maxY) maxY = ob.padded.y2;
        }
        for (const ob of baseObstacles) {
            xIntervals.push([ob.hard.x1, ob.hard.x2]);
            yIntervals.push([ob.hard.y1, ob.hard.y2]);
        }
        for (const t of terminations || []) {
            if (Number.isFinite(t.x) && Number.isFinite(t.y)) {
                if (t.x < minX) minX = t.x;
                if (t.y < minY) minY = t.y;
                if (t.x > maxX) maxX = t.x;
                if (t.y > maxY) maxY = t.y;
            }
        }
        for (const mx of collectAdjacentGapMidpoints(xIntervals)) xs.push(mx);
        for (const my of collectAdjacentGapMidpoints(yIntervals)) ys.push(my);

        const r1 = 28 + extraMargin;
        const r2 = 82 + extraMargin;
        const perimXs = Number.isFinite(minX) ? [minX - r2, minX - r1, maxX + r1, maxX + r2] : [];
        const perimYs = Number.isFinite(minY) ? [minY - r2, minY - r1, maxY + r1, maxY + r2] : [];
        return {
            baseXs: buildCompactAxisCoords(xs, perimXs, 36, 10),
            baseYs: buildCompactAxisCoords(ys, perimYs, 36, 10),
        };
    }

    function computeBundleCenterExitPort(items, isStart, side, bundleHalfW, baseObstacles, obById) {
        const eps = items.map((it) => (isStart ? it.a : it.b));
        const avgX = eps.reduce((s, p) => s + p.x, 0) / eps.length;
        const avgY = eps.reduce((s, p) => s + p.y, 0) / eps.length;
        const firstEp = eps[0];
        if (!firstEp || !firstEp.box || !side) return { x: avgX, y: avgY };
        const own = obById.get(firstEp.box.id);
        if (!own) return stubPoint({ x: avgX, y: avgY }, side, 18 + bundleHalfW);

        const padClear = Math.max(14, 12 + bundleHalfW);
        const minPerp = (side === "left" || side === "right")
            ? Math.min(...eps.map((p) => p.y))
            : Math.min(...eps.map((p) => p.x));
        const maxPerp = (side === "left" || side === "right")
            ? Math.max(...eps.map((p) => p.y))
            : Math.max(...eps.map((p) => p.x));

        if (side === "right") {
            let ex = own.body.x2 + padClear;
            let nearest = Infinity;
            for (const ob of baseObstacles) {
                if (ob.id === own.id) continue;
                if (maxPerp > ob.hard.y1 && minPerp < ob.hard.y2 && ob.hard.x1 >= own.body.x2 - 2) {
                    if (ob.hard.x1 < nearest) nearest = ob.hard.x1;
                }
            }
            if (ex + bundleHalfW >= nearest - 2) {
                const gap = nearest - own.body.x2;
                ex = gap >= 4 ? own.body.x2 + gap * 0.5 : own.body.x2 + 2;
            }
            return { x: ex, y: avgY };
        }
        if (side === "left") {
            let ex = own.body.x1 - padClear;
            let nearest = -Infinity;
            for (const ob of baseObstacles) {
                if (ob.id === own.id) continue;
                if (maxPerp > ob.hard.y1 && minPerp < ob.hard.y2 && ob.hard.x2 <= own.body.x1 + 2) {
                    if (ob.hard.x2 > nearest) nearest = ob.hard.x2;
                }
            }
            if (ex - bundleHalfW <= nearest + 2) {
                const gap = own.body.x1 - nearest;
                ex = gap >= 4 ? own.body.x1 - gap * 0.5 : own.body.x1 - 2;
            }
            return { x: ex, y: avgY };
        }
        if (side === "bottom") {
            let ey = own.body.y2 + padClear;
            let nearest = Infinity;
            for (const ob of baseObstacles) {
                if (ob.id === own.id) continue;
                if (maxPerp > ob.hard.x1 && minPerp < ob.hard.x2 && ob.hard.y1 >= own.body.y2 - 2) {
                    if (ob.hard.y1 < nearest) nearest = ob.hard.y1;
                }
            }
            if (ey + bundleHalfW >= nearest - 2) {
                const gap = nearest - own.body.y2;
                ey = gap >= 4 ? own.body.y2 + gap * 0.5 : own.body.y2 + 2;
            }
            return { x: avgX, y: ey };
        }
        if (side === "top") {
            let ey = own.body.y1 - padClear;
            let nearest = -Infinity;
            for (const ob of baseObstacles) {
                if (ob.id === own.id) continue;
                if (maxPerp > ob.hard.x1 && minPerp < ob.hard.x2 && ob.hard.y2 <= own.body.y1 + 2) {
                    if (ob.hard.y2 > nearest) nearest = ob.hard.y2;
                }
            }
            if (ey - bundleHalfW <= nearest + 2) {
                const gap = own.body.y1 - nearest;
                ey = gap >= 4 ? own.body.y1 - gap * 0.5 : own.body.y1 - 2;
            }
            return { x: avgX, y: ey };
        }
        return { x: avgX, y: avgY };
    }

    function countOrthoPolylinePairCrossings(polyA, polyB) {
        let count = 0;
        for (let i = 0; i < polyA.length - 1; i++) {
            const a0 = polyA[i];
            const a1 = polyA[i + 1];
            const aHoriz = Math.abs(a1.y - a0.y) <= 0.5 && Math.abs(a1.x - a0.x) > 1;
            const aVert = Math.abs(a1.x - a0.x) <= 0.5 && Math.abs(a1.y - a0.y) > 1;
            if (!aHoriz && !aVert) continue;
            for (let j = 0; j < polyB.length - 1; j++) {
                const b0 = polyB[j];
                const b1 = polyB[j + 1];
                const bHoriz = Math.abs(b1.y - b0.y) <= 0.5 && Math.abs(b1.x - b0.x) > 1;
                const bVert = Math.abs(b1.x - b0.x) <= 0.5 && Math.abs(b1.y - b0.y) > 1;
                if (aHoriz && bVert) {
                    const y = a0.y;
                    const x = b0.x;
                    if (
                        x > Math.min(a0.x, a1.x) + 0.5 && x < Math.max(a0.x, a1.x) - 0.5 &&
                        y > Math.min(b0.y, b1.y) + 0.5 && y < Math.max(b0.y, b1.y) - 0.5
                    ) {
                        count += 1;
                    }
                } else if (aVert && bHoriz) {
                    const x = a0.x;
                    const y = b0.y;
                    if (
                        x > Math.min(b0.x, b1.x) + 0.5 && x < Math.max(b0.x, b1.x) - 0.5 &&
                        y > Math.min(a0.y, a1.y) + 0.5 && y < Math.max(a0.y, a1.y) - 0.5
                    ) {
                        count += 1;
                    }
                }
            }
        }
        return count;
    }

    function buildParallelRibbonForPolarity(items, centerline, sideA, sideB, laneGap, polarity) {
        const cleanC = simplifyOrthogonalPts(centerline);
        const M = cleanC.length - 1;
        const K = items.length;
        const horizA = sideA === "left" || sideA === "right";
        const horizB = sideB === "left" || sideB === "right";

        // Precompute segment orientation & consistent left-hand unit normals (-ty, tx)
        const segs = [];
        for (let s = 0; s < M; s++) {
            const p0 = cleanC[s];
            const p1 = cleanC[s + 1];
            const dx = p1.x - p0.x;
            const dy = p1.y - p0.y;
            const isHoriz = Math.abs(dy) <= Math.abs(dx);
            const tx = isHoriz ? (dx >= 0 ? 1 : -1) : 0;
            const ty = isHoriz ? 0 : (dy >= 0 ? 1 : -1);
            // Left-hand 90° normal (-ty, tx)
            const nx = -ty;
            const ny = tx;
            segs.push({
                isHoriz,
                baseCoord: isHoriz ? p0.y : p0.x,
                normalSign: isHoriz ? ny : nx,
                p0,
                p1,
            });
        }

        const results = [];
        for (let i = 0; i < K; i++) {
            const item = items[i];
            const rawA = item.a;
            const rawB = item.b;
            const anchA = getPinChannelAnchor(rawA, sideA);
            const anchB = getPinChannelAnchor(rawB, sideB);
            const a = anchA;
            const b = anchB;
            const d = polarity * (i - (K - 1) / 2) * laneGap;
            let pts;

            if (M <= 1) {
                if (horizA && horizB) {
                    if (Math.abs(a.y - b.y) < 0.5) {
                        pts = [{ x: a.x, y: a.y }, { x: b.x, y: b.y }];
                    } else {
                        const midX = (M === 1 ? (cleanC[0].x + cleanC[1].x) / 2 : (a.x + b.x) / 2) + d;
                        pts = [{ x: a.x, y: a.y }, { x: midX, y: a.y }, { x: midX, y: b.y }, { x: b.x, y: b.y }];
                    }
                } else if (!horizA && !horizB) {
                    if (Math.abs(a.x - b.x) < 0.5) {
                        pts = [{ x: a.x, y: a.y }, { x: b.x, y: b.y }];
                    } else {
                        const midY = (M === 1 ? (cleanC[0].y + cleanC[1].y) / 2 : (a.y + b.y) / 2) + d;
                        pts = [{ x: a.x, y: a.y }, { x: a.x, y: midY }, { x: b.x, y: midY }, { x: b.x, y: b.y }];
                    }
                } else {
                    pts = horizA
                        ? [{ x: a.x, y: a.y }, { x: b.x, y: a.y }, { x: b.x, y: b.y }]
                        : [{ x: a.x, y: a.y }, { x: a.x, y: b.y }, { x: b.x, y: b.y }];
                }
            } else {
                const firstSeg = segs[0];
                const lastSeg = segs[M - 1];
                const lineCoord = (sIdx) => segs[sIdx].baseCoord + d * segs[sIdx].normalSign;

                if (M === 2 && horizA === firstSeg.isHoriz && horizB === lastSeg.isHoriz) {
                    pts = horizA
                        ? [{ x: a.x, y: a.y }, { x: b.x, y: a.y }, { x: b.x, y: b.y }]
                        : [{ x: a.x, y: a.y }, { x: a.x, y: b.y }, { x: b.x, y: b.y }];
                } else {
                    const startSegIdx = horizA === firstSeg.isHoriz ? 1 : 0;
                    const endSegIdx = horizB === lastSeg.isHoriz ? M - 2 : M - 1;

                    if (startSegIdx > endSegIdx) {
                        const midX = (a.x + b.x) / 2 + d;
                        const midY = (a.y + b.y) / 2 + d;
                        pts = horizA
                            ? [{ x: a.x, y: a.y }, { x: midX, y: a.y }, { x: midX, y: b.y }, { x: b.x, y: b.y }]
                            : [{ x: a.x, y: a.y }, { x: a.x, y: midY }, { x: b.x, y: midY }, { x: b.x, y: b.y }];
                    } else {
                        pts = [{ x: a.x, y: a.y }];
                        const cStart = lineCoord(startSegIdx);
                        pts.push(
                            segs[startSegIdx].isHoriz
                                ? { x: a.x, y: cStart }
                                : { x: cStart, y: a.y }
                        );
                        for (let s = startSegIdx; s < endSegIdx; s++) {
                            const c0 = lineCoord(s);
                            const c1 = lineCoord(s + 1);
                            pts.push(
                                segs[s].isHoriz
                                    ? { x: c1, y: c0 }
                                    : { x: c0, y: c1 }
                            );
                        }
                        const cEnd = lineCoord(endSegIdx);
                        pts.push(
                            segs[endSegIdx].isHoriz
                                ? { x: b.x, y: cEnd }
                                : { x: cEnd, y: b.y }
                        );
                        pts.push({ x: b.x, y: b.y });
                    }
                }
            }
            if (anchA.escaped) pts.unshift({ x: rawA.x, y: rawA.y });
            if (anchB.escaped) pts.push({ x: rawB.x, y: rawB.y });
            results.push(simplifyOrthogonalPts(pts));
        }
        return results;
    }

    function routeHarnessBundle(bundle, baseObstacles, obById, terminations, sharedWalkGrid, useDeconflict) {
        const { items, sideA, sideB } = bundle;
        const K = items.length;
        const horizA = sideA === "left" || sideA === "right";
        // Sort wires strictly by physical exit coordinate on connA for monotonic non-crossing ribbon order
        const sorted = items.slice().sort((u, v) => {
            const pU = horizA ? u.a.y : u.a.x;
            const pV = horizA ? v.a.y : v.a.x;
            if (Math.abs(pU - pV) > 0.5) return pU - pV;
            const qU = horizA ? u.b.y : u.b.x;
            const qV = horizA ? v.b.y : v.b.x;
            return (qU - qV) || String(u.wire.id).localeCompare(String(v.wire.id));
        });

        const preferredGap = K >= 5 ? 8 : 10;
        const candidateGaps = preferredGap === 8 ? [8, 6, 5] : [10, 8, 5];
        let bestSolution = null;

        // Sample up to 16 wires for polarity crossing comparison so huge 50+ wire bundles stay O(1)
        const sampleStep = K > 16 ? Math.ceil(K / 16) : 1;

        const evaluateCenterlineCandidate = (centerline, laneGap, bundleHalfW) => {
            for (const polarity of [1, -1]) {
                const polys = buildParallelRibbonForPolarity(sorted, centerline, sideA, sideB, laneGap, polarity);
                let boxHits = 0;
                let totalLen = 0;
                for (let i = 0; i < K; i++) {
                    const it = sorted[i];
                    if (!isWireStrictlyClearOfBoxes(polys[i], it.a, it.b, sideA, sideB, baseObstacles)) {
                        boxHits += 1;
                    }
                    for (let p = 0; p < polys[i].length - 1; p++) {
                        totalLen += Math.abs(polys[i][p + 1].x - polys[i][p].x) + Math.abs(polys[i][p + 1].y - polys[i][p].y);
                    }
                }
                let crossings = 0;
                for (let i = 0; i < K; i += sampleStep) {
                    for (let j = i + sampleStep; j < K; j += sampleStep) {
                        crossings += countOrthoPolylinePairCrossings(polys[i], polys[j]);
                    }
                }
                const cand = { sorted, polys, centerline, bundleHalfW, boxHits, crossings, totalLen };
                if (
                    !bestSolution ||
                    cand.boxHits < bestSolution.boxHits ||
                    (cand.boxHits === bestSolution.boxHits && cand.crossings < bestSolution.crossings) ||
                    (cand.boxHits === bestSolution.boxHits && cand.crossings === bestSolution.crossings && cand.totalLen < bestSolution.totalLen)
                ) {
                    bestSolution = cand;
                }
            }
        };

        // Direct facing-connector check: if connA and connB directly face each other across a clean gap
        // with no blocking box in between, test a direct centered parallel ribbon before detouring outside.
        const boxA = sorted[0]?.a?.box ? obById.get(sorted[0].a.box.id) : null;
        const boxB = sorted[0]?.b?.box ? obById.get(sorted[0].b.box.id) : null;
        if (boxA && boxB && boxA.id !== boxB.id) {
            const avgYA = sorted.reduce((s, it) => s + it.a.y, 0) / K;
            const avgYB = sorted.reduce((s, it) => s + it.b.y, 0) / K;
            const avgXA = sorted.reduce((s, it) => s + it.a.x, 0) / K;
            const avgXB = sorted.reduce((s, it) => s + it.b.x, 0) / K;
            if ((sideA === "right" && sideB === "left" && boxB.body.x1 > boxA.body.x2 + 16) ||
                (sideA === "left" && sideB === "right" && boxA.body.x1 > boxB.body.x2 + 16)) {
                const gap = sideA === "right" ? (boxB.body.x1 - boxA.body.x2) : (boxA.body.x1 - boxB.body.x2);
                const directGap = Math.max(5, Math.min(preferredGap, Math.floor((gap - 12) / Math.max(1, K - 1))));
                const midX = sideA === "right" ? (boxA.body.x2 + boxB.body.x1) / 2 : (boxB.body.x2 + boxA.body.x1) / 2;
                const directCL = Math.abs(avgYA - avgYB) < 1
                    ? [{ x: sideA === "right" ? boxA.body.x2 + 4 : boxA.body.x1 - 4, y: avgYA }, { x: sideB === "left" ? boxB.body.x1 - 4 : boxB.body.x2 + 4, y: avgYB }]
                    : [{ x: sideA === "right" ? boxA.body.x2 + 4 : boxA.body.x1 - 4, y: avgYA }, { x: midX, y: avgYA }, { x: midX, y: avgYB }, { x: sideB === "left" ? boxB.body.x1 - 4 : boxB.body.x2 + 4, y: avgYB }];
                evaluateCenterlineCandidate(directCL, directGap, ((K - 1) * directGap) / 2);
            } else if ((sideA === "bottom" && sideB === "top" && boxB.body.y1 > boxA.body.y2 + 16) ||
                       (sideA === "top" && sideB === "bottom" && boxA.body.y1 > boxB.body.y2 + 16)) {
                const gap = sideA === "bottom" ? (boxB.body.y1 - boxA.body.y2) : (boxA.body.y1 - boxB.body.y2);
                const directGap = Math.max(5, Math.min(preferredGap, Math.floor((gap - 12) / Math.max(1, K - 1))));
                const midY = sideA === "bottom" ? (boxA.body.y2 + boxB.body.y1) / 2 : (boxB.body.y2 + boxA.body.y1) / 2;
                const directCL = Math.abs(avgXA - avgXB) < 1
                    ? [{ x: avgXA, y: sideA === "bottom" ? boxA.body.y2 + 4 : boxA.body.y1 - 4 }, { x: avgXB, y: sideB === "top" ? boxB.body.y1 - 4 : boxB.body.y2 + 4 }]
                    : [{ x: avgXA, y: sideA === "bottom" ? boxA.body.y2 + 4 : boxA.body.y1 - 4 }, { x: avgXA, y: midY }, { x: avgXB, y: midY }, { x: avgXB, y: sideB === "top" ? boxB.body.y1 - 4 : boxB.body.y2 + 4 }];
                evaluateCenterlineCandidate(directCL, directGap, ((K - 1) * directGap) / 2);
            }
        }

        if (!bestSolution || bestSolution.boxHits > 0) {
            for (const laneGap of candidateGaps) {
                const bundleHalfW = ((K - 1) * laneGap) / 2;
                const inflateMargin = bundleHalfW + 4;
                const inflatedObs = inflateObstaclesForBundle(baseObstacles, inflateMargin);
                const centerPortA = computeBundleCenterExitPort(sorted, true, sideA, bundleHalfW, baseObstacles, obById);
                const centerPortB = computeBundleCenterExitPort(sorted, false, sideB, bundleHalfW, baseObstacles, obById);

                // Try O(1) direct L/Z fast-path on inflated obstacles BEFORE building bundle walkGrid
                const allowedInf = new Set();
                for (const ob of inflatedObs) {
                    if (pointStrictlyInRect(centerPortA, ob.hard) || pointStrictlyInRect(centerPortB, ob.hard)) {
                        allowedInf.add(ob.id);
                    }
                }
                let centerline = tryDirectOrthogonalFastPath(centerPortA, centerPortB, sideA, sideB, inflatedObs, allowedInf);
                if (!centerline) {
                    const bundleGrid = buildBundleHananGrid(inflatedObs, baseObstacles, terminations, inflateMargin);
                    const bundleWalk = buildPrecomputedWalkGrid(bundleGrid.baseXs, bundleGrid.baseYs, inflatedObs);
                    centerline = routeSingleWireAStar(
                        centerPortA,
                        centerPortB,
                        sideA,
                        sideB,
                        bundleWalk,
                        inflatedObs,
                        useDeconflict,
                        {
                            skipFastPath: true,
                            bendPenalty: 165,
                            paddedPenalty: 180,
                            occPenalty: 60,
                            occWeight: 3,
                        }
                    );
                }

                evaluateCenterlineCandidate(centerline, laneGap, bundleHalfW);
                if (bestSolution && bestSolution.boxHits === 0) break;
            }
        }

        if (bestSolution && bestSolution.centerline && useDeconflict) {
            markGridOccupancyForPath(sharedWalkGrid, bestSolution.centerline, Math.min(8, Math.max(2, Math.ceil(K / 2))));
        }

        return bestSolution;
    }

    function packSharedCorridorTracks(singleRouted, obstacles, fixedOccVert, fixedOccHoriz) {
        if (!singleRouted || singleRouted.length < 2) return;

        // Collect all interior segments of single wires
        const segEntries = [];
        for (const entry of singleRouted) {
            const poly = entry.pts;
            if (!poly || poly.length < 4) continue;
            for (let i = 1; i < poly.length - 2; i++) {
                const p0 = poly[i];
                const p1 = poly[i + 1];
                const isHoriz = Math.abs(p1.y - p0.y) <= 0.5 && Math.abs(p1.x - p0.x) > 4;
                const isVert = Math.abs(p1.x - p0.x) <= 0.5 && Math.abs(p1.y - p0.y) > 4;
                if (!isHoriz && !isVert) continue;
                const axis = isHoriz ? "H" : "V";
                const coord = isHoriz ? p0.y : p0.x;
                const min = isHoriz ? Math.min(p0.x, p1.x) : Math.min(p0.y, p1.y);
                const max = isHoriz ? Math.max(p0.x, p1.x) : Math.max(p0.y, p1.y);
                const sortKey = isHoriz
                    ? (entry.a.x + entry.b.x) * 0.5
                    : (entry.a.y + entry.b.y) * 0.5;
                segEntries.push({ entry, segIdx: i, axis, coord, min, max, sortKey });
            }
        }

        for (const axis of ["H", "V"]) {
            const list = segEntries.filter((e) => e.axis === axis).sort((u, v) => u.coord - v.coord);
            const used = new Array(list.length).fill(false);

            for (let i = 0; i < list.length; i++) {
                if (used[i]) continue;
                const cluster = [list[i]];
                used[i] = true;
                for (let j = i + 1; j < list.length; j++) {
                    if (used[j]) continue;
                    const ref = cluster[cluster.length - 1];
                    if (Math.abs(list[j].coord - ref.coord) <= 6) {
                        const overlapsAny = cluster.some((c) => list[j].max > c.min + 2 && list[j].min < c.max - 2);
                        if (overlapsAny) {
                            cluster.push(list[j]);
                            used[j] = true;
                        }
                    }
                }
                if (cluster.length <= 1) continue;

                // Sort deterministically by perpendicular coordinate to minimize crossings
                cluster.sort((u, v) => (u.sortKey - v.sortKey) || String(u.entry.wire.id).localeCompare(String(v.entry.wire.id)));

                const spanMin = Math.min(...cluster.map((c) => c.min));
                const spanMax = Math.max(...cluster.map((c) => c.max));
                const centerCoord = cluster.reduce((s, c) => s + c.coord, 0) / cluster.length;

                // Determine safe free gutter strictly outside all box hard obstacles
                let gutterMin = -Infinity;
                let gutterMax = Infinity;
                for (const ob of obstacles) {
                    if (axis === "H") {
                        if (ob.hard.x2 > spanMin + 1 && ob.hard.x1 < spanMax - 1) {
                            if (ob.hard.y2 <= centerCoord + 1 && ob.hard.y2 > gutterMin) gutterMin = ob.hard.y2;
                            if (ob.hard.y1 >= centerCoord - 1 && ob.hard.y1 < gutterMax) gutterMax = ob.hard.y1;
                        }
                    } else {
                        if (ob.hard.y2 > spanMin + 1 && ob.hard.y1 < spanMax - 1) {
                            if (ob.hard.x2 <= centerCoord + 1 && ob.hard.x2 > gutterMin) gutterMin = ob.hard.x2;
                            if (ob.hard.x1 >= centerCoord - 1 && ob.hard.x1 < gutterMax) gutterMax = ob.hard.x1;
                        }
                    }
                }

                const M = cluster.length;
                let gap = M >= 5 ? 8 : 10;
                const availW = (Number.isFinite(gutterMin) && Number.isFinite(gutterMax))
                    ? Math.max(0, (gutterMax - gutterMin) - 8)
                    : Infinity;
                if (Number.isFinite(availW) && (M - 1) * gap > availW) {
                    gap = Math.max(4, Math.floor(availW / Math.max(1, M - 1)));
                }
                const halfSpan = ((M - 1) * gap) / 2;
                let baseCenter = centerCoord;
                if (Number.isFinite(gutterMin) && baseCenter - halfSpan < gutterMin + 4) {
                    baseCenter = gutterMin + 4 + halfSpan;
                }
                if (Number.isFinite(gutterMax) && baseCenter + halfSpan > gutterMax - 4) {
                    baseCenter = gutterMax - 4 - halfSpan;
                }

                const fixedOcc = axis === "H" ? fixedOccHoriz : fixedOccVert;

                cluster.forEach((item, idx) => {
                    const targetCoord = baseCenter + (idx - (M - 1) / 2) * gap;
                    if (Math.abs(targetCoord - item.coord) < 0.5) return;
                    if (hasSegmentOverlap(fixedOcc, targetCoord, item.min, item.max)) return;
                    const e = item.entry;
                    const cand = e.pts.map((p) => ({ x: p.x, y: p.y }));
                    if (item.segIdx >= cand.length - 2) return;
                    if (axis === "H") {
                        cand[item.segIdx].y = targetCoord;
                        cand[item.segIdx + 1].y = targetCoord;
                    } else {
                        cand[item.segIdx].x = targetCoord;
                        cand[item.segIdx + 1].x = targetCoord;
                    }
                    if (isWireStrictlyClearOfBoxes(cand, e.a, e.b, e.sideA, e.sideB, obstacles, e.allowedHardIds)) {
                        e.pts = cand;
                    }
                });
            }
        }
    }

    function getCachedPageRoutes(pageId, sig) {
        if (!pageId || !state.wireRouteCacheByPage) return null;
        const entry = state.wireRouteCacheByPage.get(pageId);
        if (!entry || entry.sig !== sig) return null;
        // Refresh LRU order
        state.wireRouteCacheByPage.delete(pageId);
        state.wireRouteCacheByPage.set(pageId, entry);
        return entry.routes;
    }

    function setCachedPageRoutes(pageId, sig, routes) {
        if (!pageId || !state.wireRouteCacheByPage) return;
        state.wireRouteCacheByPage.delete(pageId);
        state.wireRouteCacheByPage.set(pageId, { sig, routes });
        if (state.wireRouteCacheByPage.size > 24) {
            const oldestKey = state.wireRouteCacheByPage.keys().next().value;
            if (oldestKey !== undefined) state.wireRouteCacheByPage.delete(oldestKey);
        }
    }

    function invalidatePageRouteCache(pageId = null) {
        if (!state.wireRouteCacheByPage) return;
        if (pageId) state.wireRouteCacheByPage.delete(pageId);
        else state.wireRouteCacheByPage.clear();
    }

    function routeAutoWiresAvoidingBoxes(page, _connObstacles = []) {
        const wires = page.wires || [];
        const pageKey = page.id || "__default__";
        if (wires.length === 0) {
            invalidatePageRouteCache(pageKey);
            return;
        }

        const sig = buildPageRoutingSignature(page);
        const cachedRoutes = getCachedPageRoutes(pageKey, sig);
        if (cachedRoutes) {
            for (const [wid, pts] of cachedRoutes.entries()) {
                state.wireAutoRoutePts.set(wid, pts);
            }
            return;
        }

        const obstacles = buildBoxObstacleData(page);
        const obById = new Map(obstacles.map((ob) => [ob.id, ob]));
        const terminations = page.terminations || [];
        const baseGrid = buildBaseHananGrid(obstacles, terminations);
        const sharedWalkGrid = buildPrecomputedWalkGrid(baseGrid.baseXs, baseGrid.baseYs, obstacles);
        const useDeconflict = page.autoDeconflictWires !== false;
        const occVert = [];
        const occHoriz = [];

        const registerPts = (pts) => {
            for (const s of extractCleanSegments(pts)) {
                if (s.axis === "V") occVert.push(s);
                else occHoriz.push(s);
            }
        };

        // Partition auto wires into Connector-Pair Harness Bundles (>= 2 wires) and Single/Fan-Out wires
        const pairMap = new Map();
        const singleItems = [];

        for (const w of wires) {
            if (w.routing === "straight" || w.routing === "curved") continue;
            const a = resolveEndpointGeom(page, w.from);
            const b = resolveEndpointGeom(page, w.to);
            if (!a || !b) continue;
            const isManual = Boolean(
                (w.waypoints && w.waypoints.length > 0) ||
                (typeof w.midCoord === "number" && Number.isFinite(w.midCoord))
            );
            if (isManual) {
                const geom = computeWireGeometry(page, w);
                if (geom && geom.cleanPts) registerPts(geom.cleanPts);
                continue;
            }

            const isPinA = w.from && w.from.type === "pin" && a.box && a.conn;
            const isPinB = w.to && w.to.type === "pin" && b.box && b.conn;
            const ckA = isPinA ? `${w.from.boxId}::${w.from.connectorId}` : "";
            const ckB = isPinB ? `${w.to.boxId}::${w.to.connectorId}` : "";

            if (isPinA && isPinB && ckA !== ckB) {
                const flip = ckA > ckB;
                const pairKey = flip ? `${ckB}<>${ckA}` : `${ckA}<>${ckB}`;
                const ep1 = flip ? b : a;
                const ep2 = flip ? a : b;
                const side1 = resolveEffectiveSide(ep1, ep2, false);
                const side2 = resolveEffectiveSide(ep2, ep1, false);
                if (!pairMap.has(pairKey)) {
                    pairMap.set(pairKey, { pairKey, sideA: side1, sideB: side2, items: [] });
                }
                pairMap.get(pairKey).items.push({
                    wire: w,
                    a: ep1,
                    b: ep2,
                    sideA: side1,
                    sideB: side2,
                    reversed: flip,
                });
            } else {
                const sideA = resolveEffectiveSide(a, b, false);
                const sideB = resolveEffectiveSide(b, a, false);
                singleItems.push({ wire: w, a, b, sideA, sideB });
            }
        }

        const bundles = [];
        for (const grp of pairMap.values()) {
            if (grp.items.length >= 2) {
                const avgDist = grp.items.reduce(
                    (s, it) => s + Math.abs(it.a.x - it.b.x) + Math.abs(it.a.y - it.b.y),
                    0
                ) / grp.items.length;
                bundles.push({ ...grp, avgDist });
            } else {
                const only = grp.items[0];
                singleItems.push({
                    wire: only.wire,
                    a: only.reversed ? only.b : only.a,
                    b: only.reversed ? only.a : only.b,
                    sideA: only.reversed ? only.sideB : only.sideA,
                    sideB: only.reversed ? only.sideA : only.sideB,
                });
            }
        }

        // Route larger/shorter harness bundles first so primary buses claim clean direct corridors
        bundles.sort((u, v) =>
            (v.items.length - u.items.length) ||
            (u.avgDist - v.avgDist) ||
            u.pairKey.localeCompare(v.pairKey)
        );

        const nextCache = new Map();

        const routeSingleWireFallback = (wire, a, b, sideA, sideB) => {
            const slots = state.wireStubSlots.get(wire.id) || { slotA: 0, slotB: 0 };
            const anchA = getPinChannelAnchor(a, sideA);
            const anchB = getPinChannelAnchor(b, sideB);
            const portA = computeEndpointExitPort(a, sideA, slots.slotA, obstacles, obById);
            const portB = computeEndpointExitPort(b, sideB, slots.slotB, obstacles, obById);
            const hasStubA = Boolean(a.box && sideA && Math.hypot(portA.x - anchA.x, portA.y - anchA.y) > 0.35);
            const hasStubB = Boolean(b.box && sideB && Math.hypot(portB.x - anchB.x, portB.y - anchB.y) > 0.35);
            const gridPts = routeSingleWireAStar(
                portA,
                portB,
                sideA,
                sideB,
                sharedWalkGrid,
                obstacles,
                useDeconflict,
                { bendPenalty: 165, paddedPenalty: 220, occPenalty: 8 }
            );
            const rawFull = [];
            if (hasStubA || anchA.escaped) rawFull.push({ x: a.x, y: a.y });
            if (anchA.escaped) rawFull.push({ x: anchA.x, y: anchA.y });
            for (const p of gridPts) rawFull.push(p);
            if (anchB.escaped) rawFull.push({ x: anchB.x, y: anchB.y });
            if (hasStubB || anchB.escaped) rawFull.push({ x: b.x, y: b.y });
            const allowedHardIds = new Set();
            for (const ob of obstacles) {
                if (pointStrictlyInRect(portA, ob.hard) || pointStrictlyInRect(portB, ob.hard)) {
                    allowedHardIds.add(ob.id);
                }
            }
            return { pts: simplifyOrthogonalPts(rawFull), allowedHardIds };
        };

        // 1. Bundle-First Parallel Ribbon Routing
        for (const bundle of bundles) {
            const sol = routeHarnessBundle(
                bundle,
                obstacles,
                obById,
                terminations,
                sharedWalkGrid,
                useDeconflict
            );
            if (!sol) continue;
            for (let i = 0; i < sol.sorted.length; i++) {
                const it = sol.sorted[i];
                let pts = sol.polys[i];
                if (!isWireStrictlyClearOfBoxes(pts, it.a, it.b, bundle.sideA, bundle.sideB, obstacles)) {
                    pts = routeSingleWireFallback(it.wire, it.a, it.b, bundle.sideA, bundle.sideB).pts;
                }
                if (it.reversed) pts = pts.slice().reverse();
                state.wireAutoRoutePts.set(it.wire.id, pts);
                nextCache.set(it.wire.id, pts);
                registerPts(pts);
            }
        }

        // 2. Clean Minimum-Bend Routing for Remaining Single / Fan-Out Wires
        singleItems.sort((u, v) => {
            const dU = Math.abs(u.a.x - u.b.x) + Math.abs(u.a.y - u.b.y);
            const dV = Math.abs(v.a.x - v.b.x) + Math.abs(v.a.y - v.b.y);
            return (dU - dV) || (Math.min(u.a.y, u.b.y) - Math.min(v.a.y, v.b.y)) || String(u.wire.id).localeCompare(String(v.wire.id));
        });

        const fixedOccVert = occVert.slice();
        const fixedOccHoriz = occHoriz.slice();
        const singleRouted = [];
        for (const item of singleItems) {
            const { wire, a, b, sideA, sideB } = item;
            const res = routeSingleWireFallback(wire, a, b, sideA, sideB);
            singleRouted.push({ wire, a, b, sideA, sideB, pts: res.pts, allowedHardIds: res.allowedHardIds });
        }

        // 3. Deterministic Corridor-Track Packer for shared single-wire corridors
        if (useDeconflict && singleRouted.length >= 2) {
            packSharedCorridorTracks(singleRouted, obstacles, fixedOccVert, fixedOccHoriz);
        }

        for (const entry of singleRouted) {
            const finalPts = simplifyOrthogonalPts(entry.pts);
            state.wireAutoRoutePts.set(entry.wire.id, finalPts);
            nextCache.set(entry.wire.id, finalPts);
            registerPts(finalPts);
        }

        setCachedPageRoutes(pageKey, sig, nextCache);
    }

    function extractCleanSegments(cleanPts) {
        const segs = [];
        if (!cleanPts || cleanPts.length < 2) return segs;
        for (let i = 0; i < cleanPts.length - 1; i++) {
            const p0 = cleanPts[i];
            const p1 = cleanPts[i + 1];
            const dx = Math.abs(p1.x - p0.x);
            const dy = Math.abs(p1.y - p0.y);
            if (dx <= 1 && dy > 4) {
                segs.push({
                    axis: "V",
                    coord: (p0.x + p1.x) / 2,
                    min: Math.min(p0.y, p1.y),
                    max: Math.max(p0.y, p1.y),
                });
            } else if (dy <= 1 && dx > 4) {
                segs.push({
                    axis: "H",
                    coord: (p0.y + p1.y) / 2,
                    min: Math.min(p0.x, p1.x),
                    max: Math.max(p0.x, p1.x),
                });
            }
        }
        return segs;
    }

    function hasSegmentOverlap(occList, coord, minSpan, maxSpan) {
        return occList.some(
            (seg) =>
                Math.abs(seg.coord - coord) < 6 &&
                Math.min(seg.max, maxSpan) - Math.max(seg.min, minSpan) > 4
        );
    }

    function findHitConnectorObstacles(axis, coord, minSpan, maxSpan, connObstacles, excludeKeys = null) {
        const hits = [];
        if (!connObstacles || connObstacles.length === 0) return hits;
        for (const ob of connObstacles) {
            if (excludeKeys && excludeKeys.has(ob.key)) continue;
            if (axis === "H") {
                if (coord > ob.y1 && coord < ob.y2 && maxSpan > ob.x1 && minSpan < ob.x2) {
                    hits.push(ob);
                }
            } else {
                if (coord > ob.x1 && coord < ob.x2 && maxSpan > ob.y1 && minSpan < ob.y2) {
                    hits.push(ob);
                }
            }
        }
        return hits;
    }

    function segmentHitsConnectorObstacle(axis, coord, minSpan, maxSpan, connObstacles, excludeKeys = null) {
        return findHitConnectorObstacles(axis, coord, minSpan, maxSpan, connObstacles, excludeKeys).length > 0;
    }

    function isSegmentOutwardFromEp(pFrom, pTo, ep) {
        if (!ep || !ep.side || !pFrom || !pTo) return false;
        const dx = pTo.x - pFrom.x;
        const dy = pTo.y - pFrom.y;
        if (ep.side === "bottom") return Math.abs(dx) <= 1 && dy >= -0.5;
        if (ep.side === "top") return Math.abs(dx) <= 1 && dy <= 0.5;
        if (ep.side === "right") return Math.abs(dy) <= 1 && dx >= -0.5;
        if (ep.side === "left") return Math.abs(dy) <= 1 && dx <= 0.5;
        return false;
    }

    function pickBestDetourCoord(axis, coord, minSpan, maxSpan, obsMin, obsMax, boxMin, boxMax, connObstacles, occPerp, excludeKeys) {
        const startHi = Math.ceil((obsMax + 4) / GRID_SIZE) * GRID_SIZE;
        const startLo = Math.floor((obsMin - 4) / GRID_SIZE) * GRID_SIZE;
        let bestCand = null;
        let bestScore = Infinity;
        for (let step = 0; step < 40; step++) {
            for (const cand of [startHi + step * GRID_SIZE, startLo - step * GRID_SIZE]) {
                if (segmentHitsConnectorObstacle(axis, cand, minSpan, maxSpan, connObstacles, excludeKeys)) continue;
                if (hasSegmentOverlap(occPerp, cand, minSpan, maxSpan)) continue;
                const inBox = cand > boxMin && cand < boxMax ? 80 : 0;
                const score = Math.abs(cand - coord) + inBox;
                if (score < bestScore) {
                    bestScore = score;
                    bestCand = cand;
                }
            }
            if (bestCand !== null && step >= 6) break;
        }
        return bestCand;
    }

    function nudgeEdgeOutsideObstacles(axis, startEdge, stepDir, perpMin, perpMax, limitAlong, occAlong, connObstacles, excludeKeys, allowLimitEndpoint) {
        let edge = startEdge;
        const checkMin = Math.min(perpMin, perpMax);
        const checkMax = Math.max(perpMin, perpMax);
        for (let s = 0; s < 12; s++) {
            const nextVal = edge + s * stepDir * GRID_SIZE;
            if (stepDir < 0) {
                if (allowLimitEndpoint ? nextVal < limitAlong - 0.5 : nextVal <= limitAlong + 2) break;
            } else {
                if (allowLimitEndpoint ? nextVal > limitAlong + 0.5 : nextVal >= limitAlong - 2) break;
            }
            if (
                !hasSegmentOverlap(occAlong, nextVal, checkMin, checkMax) &&
                !segmentHitsConnectorObstacle(axis === "H" ? "V" : "H", nextVal, checkMin, checkMax, connObstacles, excludeKeys)
            ) {
                return nextVal;
            }
        }
        return startEdge;
    }

    function polylineLength(pts) {
        if (!pts || pts.length < 2) return 0;
        let len = 0;
        for (let i = 0; i < pts.length - 1; i++) {
            len += Math.abs(pts[i + 1].x - pts[i].x) + Math.abs(pts[i + 1].y - pts[i].y);
        }
        return len;
    }

    function hasPolylineSelfIntersection(pts) {
        if (!pts || pts.length < 3) return false;
        const segs = [];
        for (let i = 0; i < pts.length - 1; i++) {
            const dx = pts[i + 1].x - pts[i].x;
            const dy = pts[i + 1].y - pts[i].y;
            if (Math.hypot(dx, dy) <= 0.5) continue;
            segs.push({ x0: pts[i].x, y0: pts[i].y, x1: pts[i + 1].x, y1: pts[i + 1].y, dx, dy });
        }
        if (segs.length < 2) return false;
        const eps = 0.5;
        for (let i = 0; i < segs.length; i++) {
            const s1 = segs[i];
            if (i + 1 < segs.length) {
                const s2 = segs[i + 1];
                if (s1.dx * s2.dx < -0.5 || s1.dy * s2.dy < -0.5) return true;
            }
            const h1 = Math.abs(s1.dy) <= 1;
            const v1 = Math.abs(s1.dx) <= 1;
            const minX1 = Math.min(s1.x0, s1.x1);
            const maxX1 = Math.max(s1.x0, s1.x1);
            const minY1 = Math.min(s1.y0, s1.y1);
            const maxY1 = Math.max(s1.y0, s1.y1);
            for (let j = i + 2; j < segs.length; j++) {
                const s2 = segs[j];
                const h2 = Math.abs(s2.dy) <= 1;
                const v2 = Math.abs(s2.dx) <= 1;
                const minX2 = Math.min(s2.x0, s2.x1);
                const maxX2 = Math.max(s2.x0, s2.x1);
                const minY2 = Math.min(s2.y0, s2.y1);
                const maxY2 = Math.max(s2.y0, s2.y1);
                if (maxX1 < minX2 - eps || maxX2 < minX1 - eps || maxY1 < minY2 - eps || maxY2 < minY1 - eps) {
                    continue;
                }
                if (h1 && v2) {
                    const y = (s1.y0 + s1.y1) / 2;
                    const x = (s2.x0 + s2.x1) / 2;
                    if (x >= minX1 - eps && x <= maxX1 + eps && y >= minY2 - eps && y <= maxY2 + eps) return true;
                } else if (v1 && h2) {
                    const x = (s1.x0 + s1.x1) / 2;
                    const y = (s2.y0 + s2.y1) / 2;
                    if (x >= minX2 - eps && x <= maxX2 + eps && y >= minY1 - eps && y <= maxY1 + eps) return true;
                } else if (h1 && h2) {
                    const y1 = (s1.y0 + s1.y1) / 2;
                    const y2 = (s2.y0 + s2.y1) / 2;
                    if (Math.abs(y1 - y2) <= 2 && Math.min(maxX1, maxX2) - Math.max(minX1, minX2) > eps) return true;
                } else if (v1 && v2) {
                    const x1 = (s1.x0 + s1.x1) / 2;
                    const x2 = (s2.x0 + s2.x1) / 2;
                    if (Math.abs(x1 - x2) <= 2 && Math.min(maxY1, maxY2) - Math.max(minY1, minY2) > eps) return true;
                } else {
                    return true;
                }
            }
        }
        return false;
    }

    function detourPolylineAroundConnectors(pts, a, b, connObstacles, occVert, occHoriz) {
        if (!pts || pts.length < 2) return null;
        let cur = pts.map((p) => ({ x: p.x, y: p.y }));
        const origLen = polylineLength(cur);
        let modified = false;

        for (let pass = 0; pass < 2; pass++) {
            let changed = false;
            for (let i = 0; i < cur.length - 1; i++) {
                const p0 = cur[i];
                const p1 = cur[i + 1];
                const dx = Math.abs(p1.x - p0.x);
                const dy = Math.abs(p1.y - p0.y);
                if ((dx <= 1 && dy <= 1) || (dx > 1 && dy > 1)) continue;

                const axis = dy <= 1 ? "H" : "V";
                const coord = axis === "H" ? (p0.y + p1.y) / 2 : (p0.x + p1.x) / 2;
                const minSpan = axis === "H" ? Math.min(p0.x, p1.x) : Math.min(p0.y, p1.y);
                const maxSpan = axis === "H" ? Math.max(p0.x, p1.x) : Math.max(p0.y, p1.y);

                const excludeKeys = new Set();
                if (i === 0 && a && a.connRect && isSegmentOutwardFromEp(p0, p1, a)) {
                    excludeKeys.add(a.connRect.key);
                    if (axis === "V" && a.side === "top" && a.box) {
                        excludeKeys.add(`header::${a.box.id}`);
                    }
                }
                if (i === cur.length - 2 && b && b.connRect && isSegmentOutwardFromEp(p1, p0, b)) {
                    excludeKeys.add(b.connRect.key);
                    if (axis === "V" && b.side === "top" && b.box) {
                        excludeKeys.add(`header::${b.box.id}`);
                    }
                }

                const hits = findHitConnectorObstacles(axis, coord, minSpan, maxSpan, connObstacles, excludeKeys);
                if (hits.length === 0) continue;

                const obsPerpMin = Math.min(...hits.map((h) => (axis === "H" ? h.y1 : h.x1)));
                const obsPerpMax = Math.max(...hits.map((h) => (axis === "H" ? h.y2 : h.x2)));
                const obsAlongMin = Math.min(...hits.map((h) => (axis === "H" ? h.x1 : h.y1)));
                const obsAlongMax = Math.max(...hits.map((h) => (axis === "H" ? h.x2 : h.y2)));
                const boxPerpMin = Math.min(...hits.map((h) => (axis === "H" ? h.boxY1 : h.boxX1)));
                const boxPerpMax = Math.max(...hits.map((h) => (axis === "H" ? h.boxY2 : h.boxX2)));
                const boxAlongMin = Math.min(...hits.map((h) => (axis === "H" ? h.boxX1 : h.boxY1)));
                const boxAlongMax = Math.max(...hits.map((h) => (axis === "H" ? h.boxX2 : h.boxY2)));

                const occPerp = axis === "H" ? occHoriz : occVert;
                const occAlong = axis === "H" ? occVert : occHoriz;
                const checkMin = Math.min(minSpan, obsAlongMin);
                const checkMax = Math.max(maxSpan, obsAlongMax);

                const bestCand = pickBestDetourCoord(
                    axis, coord, checkMin, checkMax,
                    obsPerpMin, obsPerpMax, boxPerpMin, boxPerpMax,
                    connObstacles, occPerp, excludeKeys
                );
                if (bestCand === null) continue;

                // Try clean in-place shift first for interior orthogonal segments
                let canShift = i > 0 && i < cur.length - 2;
                if (canShift) {
                    const prevPt = cur[i - 1];
                    const nextPt = cur[i + 2];
                    const perpPrev = axis === "H" ? Math.abs(prevPt.x - p0.x) <= 1 : Math.abs(prevPt.y - p0.y) <= 1;
                    const perpNext = axis === "H" ? Math.abs(nextPt.x - p1.x) <= 1 : Math.abs(nextPt.y - p1.y) <= 1;
                    if (!perpPrev || !perpNext) canShift = false;
                }
                if (canShift && i === 1 && a && a.connRect) {
                    const candPtA = axis === "H" ? { x: p0.x, y: bestCand } : { x: bestCand, y: p0.y };
                    if (!isSegmentOutwardFromEp(a, candPtA, a)) canShift = false;
                    const clearCheck = minStubFor(a, a.side, 0) - 4;
                    const distA = axis === "H" ? Math.abs(bestCand - a.y) : Math.abs(bestCand - a.x);
                    if (distA < clearCheck) canShift = false;
                }
                if (canShift && i + 1 === cur.length - 2 && b && b.connRect) {
                    const candPtB = axis === "H" ? { x: p1.x, y: bestCand } : { x: bestCand, y: p1.y };
                    if (!isSegmentOutwardFromEp(b, candPtB, b)) canShift = false;
                    const clearCheck = minStubFor(b, b.side, 0) - 4;
                    const distB = axis === "H" ? Math.abs(bestCand - b.y) : Math.abs(bestCand - b.x);
                    if (distB < clearCheck) canShift = false;
                }
                if (canShift) {
                    const prevCoord = axis === "H" ? cur[i - 1].y : cur[i - 1].x;
                    const nextCoord = axis === "H" ? cur[i + 2].y : cur[i + 2].x;
                    const perpAxis = axis === "H" ? "V" : "H";
                    const p0Along = axis === "H" ? p0.x : p0.y;
                    const p1Along = axis === "H" ? p1.x : p1.y;
                    const exPrev = new Set(
                        i - 1 === 0 && a && a.connRect
                            ? (perpAxis === "V" && a.side === "top" && a.box ? [a.connRect.key, `header::${a.box.id}`] : [a.connRect.key])
                            : []
                    );
                    const exNext = new Set(
                        i + 1 === cur.length - 2 && b && b.connRect
                            ? (perpAxis === "V" && b.side === "top" && b.box ? [b.connRect.key, `header::${b.box.id}`] : [b.connRect.key])
                            : []
                    );
                    if (
                        segmentHitsConnectorObstacle(perpAxis, p0Along, Math.min(prevCoord, bestCand), Math.max(prevCoord, bestCand), connObstacles, exPrev) ||
                        segmentHitsConnectorObstacle(perpAxis, p1Along, Math.min(nextCoord, bestCand), Math.max(nextCoord, bestCand), connObstacles, exNext)
                    ) {
                        canShift = false;
                    }
                }

                if (canShift) {
                    const candPts = cur.map((pt) => ({ x: pt.x, y: pt.y }));
                    if (axis === "H") {
                        candPts[i] = { x: p0.x, y: bestCand };
                        candPts[i + 1] = { x: p1.x, y: bestCand };
                    } else {
                        candPts[i] = { x: bestCand, y: p0.y };
                        candPts[i + 1] = { x: bestCand, y: p1.y };
                    }
                    const nextCur = buildRoundedOrthogonalPath(candPts).cleanPts || candPts;
                    if (!hasPolylineSelfIntersection(nextCur)) {
                        cur = nextCur;
                        modified = true;
                        changed = true;
                        break;
                    }
                    canShift = false;
                }

                // Only splice a clean single jog onto simple routes; never nest jogs into loops
                if (cur.length > 5) continue;

                // Insert an orthogonal jog around the obstacle(s)
                const forward = axis === "H" ? p1.x >= p0.x : p1.y >= p0.y;
                const spansBothSides = minSpan < obsAlongMin - 2 && maxSpan > obsAlongMax + 2;
                const pStartIsPin = i === 0;
                const pEndIsPin = i + 1 === cur.length - 1;
                const allowMinEndpoint = forward ? !pStartIsPin : !pEndIsPin;
                const allowMaxEndpoint = forward ? !pEndIsPin : !pStartIsPin;
                let edgeMin = null;
                let edgeMax = null;
                if (spansBothSides) {
                    const rawMin = Math.floor((minSpan < boxAlongMin ? boxAlongMin : obsAlongMin) / GRID_SIZE) * GRID_SIZE;
                    const rawMax = Math.ceil((maxSpan > boxAlongMax ? boxAlongMax : obsAlongMax) / GRID_SIZE) * GRID_SIZE;
                    edgeMin = nudgeEdgeOutsideObstacles(axis, rawMin, -1, coord, bestCand, minSpan, occAlong, connObstacles, excludeKeys, allowMinEndpoint);
                    edgeMax = nudgeEdgeOutsideObstacles(axis, rawMax, 1, coord, bestCand, maxSpan, occAlong, connObstacles, excludeKeys, allowMaxEndpoint);
                    const minBound = allowMinEndpoint && edgeMin <= minSpan + 2 ? minSpan : minSpan + 2;
                    const maxBound = allowMaxEndpoint && edgeMax >= maxSpan - 2 ? maxSpan : maxSpan - 2;
                    edgeMin = Math.max(minBound, Math.min(maxBound - 2, edgeMin));
                    edgeMax = Math.min(maxBound, Math.max(edgeMin + 2, edgeMax));
                } else if (minSpan < obsAlongMin - 2 && maxSpan >= obsAlongMin - 2) {
                    const rawMin = Math.floor((minSpan < boxAlongMin ? boxAlongMin : obsAlongMin) / GRID_SIZE) * GRID_SIZE;
                    edgeMin = nudgeEdgeOutsideObstacles(axis, rawMin, -1, coord, bestCand, minSpan, occAlong, connObstacles, excludeKeys, allowMinEndpoint);
                    const minBound = allowMinEndpoint && edgeMin <= minSpan + 2 ? minSpan : minSpan + 2;
                    edgeMin = Math.max(minBound, edgeMin);
                    edgeMax = maxSpan;
                } else if (maxSpan > obsAlongMax + 2 && minSpan <= obsAlongMax + 2) {
                    const rawMax = Math.ceil((maxSpan > boxAlongMax ? boxAlongMax : obsAlongMax) / GRID_SIZE) * GRID_SIZE;
                    edgeMin = minSpan;
                    edgeMax = nudgeEdgeOutsideObstacles(axis, rawMax, 1, coord, bestCand, maxSpan, occAlong, connObstacles, excludeKeys, allowMaxEndpoint);
                    const maxBound = allowMaxEndpoint && edgeMax >= maxSpan - 2 ? maxSpan : maxSpan - 2;
                    edgeMax = Math.min(maxBound, edgeMax);
                }

                if (edgeMin === null || edgeMax === null || edgeMax - edgeMin < 2) continue;

                const firstEdge = forward ? edgeMin : edgeMax;
                const secondEdge = forward ? edgeMax : edgeMin;
                const jog = axis === "H"
                    ? [
                        { x: firstEdge, y: coord },
                        { x: firstEdge, y: bestCand },
                        { x: secondEdge, y: bestCand },
                        { x: secondEdge, y: coord },
                    ]
                    : [
                        { x: coord, y: firstEdge },
                        { x: bestCand, y: firstEdge },
                        { x: bestCand, y: secondEdge },
                        { x: coord, y: secondEdge },
                    ];
                const candSplice = cur.map((pt) => ({ x: pt.x, y: pt.y }));
                candSplice.splice(i + 1, 0, ...jog);
                const nextCur = buildRoundedOrthogonalPath(candSplice).cleanPts || candSplice;
                if (hasPolylineSelfIntersection(nextCur) || (origLen > 0 && polylineLength(nextCur) > origLen * 1.65)) {
                    continue;
                }
                cur = nextCur;
                modified = true;
                changed = true;
                break;
            }
            if (!changed) break;
        }
        return modified ? cur : null;
    }

    function nudgeInteriorSegmentsFromWires(pts, a, b, connObstacles, occVert, occHoriz) {
        if (!pts || pts.length < 4) return null;
        let cur = pts.map((p) => ({ x: p.x, y: p.y }));
        let modified = false;
        for (let i = 1; i < cur.length - 2; i++) {
            const p0 = cur[i];
            const p1 = cur[i + 1];
            const dx = Math.abs(p1.x - p0.x);
            const dy = Math.abs(p1.y - p0.y);
            if ((dx <= 1 && dy <= 1) || (dx > 1 && dy > 1)) continue;
            const axis = dy <= 1 ? "H" : "V";
            const coord = axis === "H" ? (p0.y + p1.y) / 2 : (p0.x + p1.x) / 2;
            const minSpan = axis === "H" ? Math.min(p0.x, p1.x) : Math.min(p0.y, p1.y);
            const maxSpan = axis === "H" ? Math.max(p0.x, p1.x) : Math.max(p0.y, p1.y);
            if (maxSpan - minSpan <= 4) continue;
            const occPerp = axis === "H" ? occHoriz : occVert;
            if (!hasSegmentOverlap(occPerp, coord, minSpan, maxSpan)) continue;

            const prevPt = cur[i - 1];
            const nextPt = cur[i + 2];
            const perpPrev = axis === "H" ? Math.abs(prevPt.x - p0.x) <= 1 : Math.abs(prevPt.y - p0.y) <= 1;
            const perpNext = axis === "H" ? Math.abs(nextPt.x - p1.x) <= 1 : Math.abs(nextPt.y - p1.y) <= 1;
            if (!perpPrev || !perpNext) continue;

            const baseSnap = Math.round(coord / GRID_SIZE) * GRID_SIZE;
            let bestPicked = null;
            let bestScore = Infinity;
            for (let step = 1; step <= 25; step++) {
                for (const cand of [baseSnap + step * GRID_SIZE, baseSnap - step * GRID_SIZE]) {
                    if (hasSegmentOverlap(occPerp, cand, minSpan, maxSpan)) continue;
                    if (segmentHitsConnectorObstacle(axis, cand, minSpan, maxSpan, connObstacles)) continue;
                    if (i === 1 && a && a.connRect) {
                        const candPtA = axis === "H" ? { x: p0.x, y: cand } : { x: cand, y: p0.y };
                        if (!isSegmentOutwardFromEp(a, candPtA, a)) continue;
                        if ((axis === "H" ? Math.abs(cand - a.y) : Math.abs(cand - a.x)) < minStubFor(a, a.side, 0) - 4) continue;
                    }
                    if (i + 1 === cur.length - 2 && b && b.connRect) {
                        const candPtB = axis === "H" ? { x: p1.x, y: cand } : { x: cand, y: p1.y };
                        if (!isSegmentOutwardFromEp(b, candPtB, b)) continue;
                        if ((axis === "H" ? Math.abs(cand - b.y) : Math.abs(cand - b.x)) < minStubFor(b, b.side, 0) - 4) continue;
                    }
                    let inBox = 0;
                    for (const ob of connObstacles || []) {
                        if (axis === "V" && cand > ob.boxX1 && cand < ob.boxX2 && maxSpan > ob.boxY1 && minSpan < ob.boxY2) {
                            inBox = 80;
                            break;
                        }
                        if (axis === "H" && cand > ob.boxY1 && cand < ob.boxY2 && maxSpan > ob.boxX1 && minSpan < ob.boxX2) {
                            inBox = 80;
                            break;
                        }
                    }
                    const score = Math.abs(cand - coord) + inBox;
                    if (score < bestScore) {
                        bestScore = score;
                        bestPicked = cand;
                    }
                }
                if (bestPicked !== null && step >= 4) break;
            }
            if (bestPicked !== null) {
                const candPts = cur.map((pt) => ({ x: pt.x, y: pt.y }));
                if (axis === "H") {
                    candPts[i] = { x: p0.x, y: bestPicked };
                    candPts[i + 1] = { x: p1.x, y: bestPicked };
                } else {
                    candPts[i] = { x: bestPicked, y: p0.y };
                    candPts[i + 1] = { x: bestPicked, y: p1.y };
                }
                const nextCur = buildRoundedOrthogonalPath(candPts).cleanPts || candPts;
                if (!hasPolylineSelfIntersection(nextCur)) {
                    cur = nextCur;
                    modified = true;
                }
            }
        }
        return modified ? cur : null;
    }

    function detectFullyConnectedCableBundles(page) {
        const connMeta = new Map();
        for (const box of page.boxes || []) {
            for (const conn of box.connectors || []) {
                const key = `${box.id}::${conn.id}`;
                connMeta.set(key, { box, conn, pinCount: (conn.pins || []).length });
            }
        }
        const connWireCount = new Map();
        const pairMap = new Map();

        for (const w of page.wires || []) {
            const kA = w.from && w.from.type === "pin" ? `${w.from.boxId}::${w.from.connectorId}` : null;
            const kB = w.to && w.to.type === "pin" ? `${w.to.boxId}::${w.to.connectorId}` : null;
            if (kA) connWireCount.set(kA, (connWireCount.get(kA) || 0) + 1);
            if (kB) connWireCount.set(kB, (connWireCount.get(kB) || 0) + 1);
            if (!kA || !kB || kA === kB) continue;

            const ordered = kA < kB ? [kA, kB, w.from, w.to] : [kB, kA, w.to, w.from];
            const pairKey = `${ordered[0]}<->${ordered[1]}`;
            if (!pairMap.has(pairKey)) {
                pairMap.set(pairKey, {
                    keyA: ordered[0],
                    keyB: ordered[1],
                    wires: [],
                    pinsA: new Set(),
                    pinsB: new Set(),
                });
            }
            const entry = pairMap.get(pairKey);
            entry.wires.push({ wire: w, epA: ordered[2], epB: ordered[3] });
            entry.pinsA.add(ordered[2].pinId);
            entry.pinsB.add(ordered[3].pinId);
        }

        const bundles = [];
        for (const entry of pairMap.values()) {
            const metaA = connMeta.get(entry.keyA);
            const metaB = connMeta.get(entry.keyB);
            if (!metaA || !metaB) continue;
            const n = metaA.pinCount;
            if (n < 2 || metaB.pinCount !== n) continue;
            if (entry.wires.length !== n) continue;
            if (connWireCount.get(entry.keyA) !== n || connWireCount.get(entry.keyB) !== n) continue;
            if (entry.pinsA.size !== n || entry.pinsB.size !== n) continue;

            const autoWires = [];
            for (const item of entry.wires) {
                const w = item.wire;
                const isManual = Boolean(
                    (w.waypoints && w.waypoints.length > 0) ||
                    (typeof w.midCoord === "number" && Number.isFinite(w.midCoord))
                );
                if (isManual) continue;
                const a = resolveEndpointGeom(page, item.epA);
                const b = resolveEndpointGeom(page, item.epB);
                if (!a || !b) continue;
                autoWires.push({ wire: w, a, b });
            }
            if (autoWires.length < 2) continue;
            bundles.push({
                keyA: entry.keyA,
                keyB: entry.keyB,
                metaA,
                metaB,
                autoWires,
            });
        }
        return bundles;
    }

    function segTangentAndNormal(p0, p1) {
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        const len = Math.hypot(dx, dy);
        if (len < 0.5) return null;
        const tx = Math.abs(dx) >= Math.abs(dy) ? Math.sign(dx) : 0;
        const ty = Math.abs(dy) > Math.abs(dx) ? Math.sign(dy) : 0;
        // Left-hand screen normal of unit tangent (tx, ty)
        return { tx, ty, nx: ty, ny: -tx, isHoriz: tx !== 0 };
    }

    function sideUnitVector(side) {
        if (side === "top") return { tx: 0, ty: -1, nx: -1, ny: 0, isHoriz: false };
        if (side === "bottom") return { tx: 0, ty: 1, nx: 1, ny: 0, isHoriz: false };
        if (side === "left") return { tx: -1, ty: 0, nx: 0, ny: 1, isHoriz: true };
        return { tx: 1, ty: 0, nx: 0, ny: -1, isHoriz: true };
    }

    function buildRibbonBandConflictChecker(inflatedObs, occVert, occHoriz, halfW, excludeKeys) {
        const bandMargin = halfW + 5;
        return (axis, coord, minSpan, maxSpan) => {
            if (segmentHitsConnectorObstacle(axis, coord, minSpan, maxSpan, inflatedObs, excludeKeys)) {
                return true;
            }
            const occ = axis === "H" ? occHoriz : occVert;
            return occ.some(
                (seg) =>
                    Math.abs(seg.coord - coord) <= bandMargin &&
                    Math.min(seg.max, maxSpan) - Math.max(seg.min, minSpan) > -bandMargin
            );
        };
    }

    function buildCableSpinePolyline(bundle, connObstacles, occVert, occHoriz) {
        const { keyA, keyB, metaA, metaB, autoWires } = bundle;
        const n = autoWires.length;
        const halfW = ((n - 1) * GRID_SIZE) / 2;
        const exitPad = Math.ceil((16 + halfW + 10) / GRID_SIZE) * GRID_SIZE;

        const avgX = (arr, pick) => arr.reduce((s, it) => s + pick(it).x, 0) / arr.length;
        const avgY = (arr, pick) => arr.reduce((s, it) => s + pick(it).y, 0) / arr.length;
        const repA = autoWires[0].a;
        const repB = autoWires[0].b;
        const anchorA = { x: snapRouting(avgX(autoWires, (it) => it.a)), y: snapRouting(avgY(autoWires, (it) => it.a)) };
        const anchorB = { x: snapRouting(avgX(autoWires, (it) => it.b)), y: snapRouting(avgY(autoWires, (it) => it.b)) };

        const sA = resolveEffectiveSide(repA, anchorB, false) || (metaA.conn.side || "bottom");
        const sB = resolveEffectiveSide(repB, anchorA, false) || (metaB.conn.side || "top");
        const horizA = sA === "left" || sA === "right";
        const horizB = sB === "left" || sB === "right";

        const outerA = endpointOuterEdge(repA, sA);
        const outerB = endpointOuterEdge(repB, sB);
        const stubCoord = (outer, side) =>
            (side === "bottom" || side === "right")
                ? Math.ceil((outer + exitPad) / GRID_SIZE) * GRID_SIZE
                : Math.floor((outer - exitPad) / GRID_SIZE) * GRID_SIZE;

        const stubAVal = stubCoord(outerA, sA);
        const stubBVal = stubCoord(outerB, sB);
        const stubA = horizA ? { x: stubAVal, y: anchorA.y } : { x: anchorA.x, y: stubAVal };
        const stubB = horizB ? { x: stubBVal, y: anchorB.y } : { x: anchorB.x, y: stubBVal };

        // Inflate obstacles from OTHER boxes so endpoint stubs and adjacent box headers aren't swallowed into loops.
        const inflatedObs = [];
        for (const ob of connObstacles || []) {
            if (ob.key === keyA || ob.key === keyB) continue;
            if (ob.boxId && (ob.boxId === metaA.box.id || ob.boxId === metaB.box.id)) continue;
            inflatedObs.push({
                ...ob,
                x1: ob.x1 - halfW,
                y1: ob.y1 - halfW,
                x2: ob.x2 + halfW,
                y2: ob.y2 + halfW,
                boxX1: ob.boxX1 - halfW,
                boxY1: ob.boxY1 - halfW,
                boxX2: ob.boxX2 + halfW,
                boxY2: ob.boxY2 + halfW,
            });
        }

        const spineRepA = { ...repA, x: anchorA.x, y: anchorA.y, side: sA };
        const spineRepB = { ...repB, x: anchorB.x, y: anchorB.y, side: sB };
        const hasBandConflict = buildRibbonBandConflictChecker(inflatedObs, occVert, occHoriz, halfW, new Set());

        const pickClearLane = (axis, preferred, spanMin, spanMax, preferDir = 0, outwardOnly = false) => {
            const base = snapRouting(preferred);
            for (let step = 0; step <= 80; step++) {
                const cands = step === 0
                    ? [base]
                    : outwardOnly
                        ? [base + step * (preferDir >= 0 ? 1 : -1) * GRID_SIZE]
                        : preferDir > 0
                            ? [base + step * GRID_SIZE, base - step * GRID_SIZE]
                            : [base - step * GRID_SIZE, base + step * GRID_SIZE];
                for (const cand of cands) {
                    if (!hasBandConflict(axis, cand, spanMin, spanMax)) return cand;
                }
            }
            return base;
        };

        let spinePts;
        if (horizA === horizB) {
            const midAxis = horizA ? "V" : "H";
            const spanMin = horizA ? Math.min(anchorA.y, anchorB.y) : Math.min(anchorA.x, anchorB.x);
            const spanMax = horizA ? Math.max(anchorA.y, anchorB.y) : Math.max(anchorA.x, anchorB.x);
            if (sA === sB) {
                const extreme = (sA === "bottom" || sA === "right")
                    ? Math.max(stubAVal, stubBVal)
                    : Math.min(stubAVal, stubBVal);
                const dir = (sA === "bottom" || sA === "right") ? 1 : -1;
                const lane = pickClearLane(midAxis, extreme, spanMin, spanMax, dir, true);
                spinePts = horizA
                    ? [anchorA, { x: lane, y: anchorA.y }, { x: lane, y: anchorB.y }, anchorB]
                    : [anchorA, { x: anchorA.x, y: lane }, { x: anchorB.x, y: lane }, anchorB];
            } else {
                const facingClean =
                    (sA === "right" && sB === "left" && stubAVal <= stubBVal) ||
                    (sA === "left" && sB === "right" && stubBVal <= stubAVal) ||
                    (sA === "bottom" && sB === "top" && stubAVal <= stubBVal) ||
                    (sA === "top" && sB === "bottom" && stubBVal <= stubAVal);
                if (facingClean) {
                    const midRaw = (stubAVal + stubBVal) / 2;
                    const lane = pickClearLane(midAxis, midRaw, spanMin, spanMax, 1);
                    spinePts = horizA
                        ? [anchorA, { x: lane, y: anchorA.y }, { x: lane, y: anchorB.y }, anchorB]
                        : [anchorA, { x: anchorA.x, y: lane }, { x: anchorB.x, y: lane }, anchorB];
                } else {
                    // Reversed facing (e.g. bottom exit going up to a top entry): route cleanly around boxA side
                    const perpAxis = horizA ? "H" : "V";
                    const boxA = metaA.box;
                    const boxB = metaB.box;
                    let prefPerp;
                    let prefDir;
                    if (horizA) {
                        const goDown = anchorB.y >= anchorA.y;
                        prefDir = goDown ? 1 : -1;
                        prefPerp = goDown
                            ? Math.max(boxA.y + boxA.height, Math.min(boxB.y, anchorB.y)) + exitPad
                            : Math.min(boxA.y, Math.max(boxB.y + boxB.height, anchorB.y)) - exitPad;
                        if (anchorB.y >= boxA.y + boxA.height + exitPad * 2) {
                            prefPerp = (boxA.y + boxA.height + boxB.y) / 2;
                        } else if (anchorB.y <= boxA.y - exitPad * 2) {
                            prefPerp = (boxA.y + boxB.y + boxB.height) / 2;
                        }
                    } else {
                        const goRight = anchorB.x >= anchorA.x;
                        prefDir = goRight ? 1 : -1;
                        if (boxB.x >= boxA.x + boxA.width + exitPad * 2) {
                            prefPerp = (boxA.x + boxA.width + boxB.x) / 2;
                        } else if (boxB.x + boxB.width <= boxA.x - exitPad * 2) {
                            prefPerp = (boxB.x + boxB.width + boxA.x) / 2;
                        } else {
                            prefPerp = goRight
                                ? boxA.x + boxA.width + exitPad
                                : boxA.x - exitPad;
                        }
                    }
                    const pSpanMin = Math.min(stubAVal, stubBVal);
                    const pSpanMax = Math.max(stubAVal, stubBVal);
                    const midPerp = pickClearLane(perpAxis, prefPerp, pSpanMin, pSpanMax, prefDir);
                    spinePts = horizA
                        ? [anchorA, stubA, { x: stubA.x, y: midPerp }, { x: stubB.x, y: midPerp }, stubB, anchorB]
                        : [anchorA, stubA, { x: midPerp, y: stubA.y }, { x: midPerp, y: stubB.y }, stubB, anchorB];
                }
            }
        } else if (horizA) {
            if (isOutwardCoord(sA, anchorB.x, stubA.x) && isOutwardCoord(sB, anchorA.y, stubB.y)) {
                spinePts = [anchorA, { x: anchorB.x, y: anchorA.y }, anchorB];
            } else {
                const turnY = pickClearLane("H", stubBVal, Math.min(stubAVal, anchorB.x), Math.max(stubAVal, anchorB.x), sB === "bottom" ? 1 : -1, true);
                const turnX = pickClearLane("V", stubAVal, Math.min(anchorA.y, turnY), Math.max(anchorA.y, turnY), sA === "right" ? 1 : -1, true);
                spinePts = [anchorA, { x: turnX, y: anchorA.y }, { x: turnX, y: turnY }, { x: anchorB.x, y: turnY }, anchorB];
            }
        } else {
            if (isOutwardCoord(sA, anchorB.y, stubA.y) && isOutwardCoord(sB, anchorA.x, stubB.x)) {
                spinePts = [anchorA, { x: anchorA.x, y: anchorB.y }, anchorB];
            } else {
                const turnX = pickClearLane("V", stubBVal, Math.min(stubAVal, anchorB.y), Math.max(stubAVal, anchorB.y), sB === "right" ? 1 : -1, true);
                const turnY = pickClearLane("H", stubAVal, Math.min(anchorA.x, turnX), Math.max(anchorA.x, turnX), sA === "bottom" ? 1 : -1, true);
                spinePts = [anchorA, { x: anchorA.x, y: turnY }, { x: turnX, y: turnY }, { x: turnX, y: anchorB.y }, anchorB];
            }
        }

        let clean = buildRoundedOrthogonalPath(spinePts).cleanPts || spinePts;
        const nudged = nudgeInteriorSegmentsFromWires(clean, spineRepA, spineRepB, inflatedObs, occVert, occHoriz);
        if (nudged && !hasPolylineSelfIntersection(nudged)) clean = nudged;
        return { spinePts: clean, sA, sB, outerA, outerB };
    }

    function offsetSpineIntoRibbon(bundle, spineInfo, occVert, occHoriz) {
        const { autoWires } = bundle;
        const { spinePts, sA, sB, outerA, outerB } = spineInfo;
        const cleanSpine = buildRoundedOrthogonalPath(spinePts).cleanPts || spinePts;
        const n = autoWires.length;
        const exitVec = sideUnitVector(sA);
        const sorted = autoWires.slice().sort((u, v) => {
            const pU = u.a.x * exitVec.nx + u.a.y * exitVec.ny;
            const pV = v.a.x * exitVec.nx + v.a.y * exitVec.ny;
            if (Math.abs(pU - pV) > 0.5) return pU - pV;
            const tU = u.a.x * exitVec.tx + u.a.y * exitVec.ty;
            const tV = v.a.x * exitVec.tx + v.a.y * exitVec.ty;
            return tU - tV || String(u.wire.id).localeCompare(String(v.wire.id));
        });

        const segCount = cleanSpine.length - 1;
        const segDirs = [];
        for (let j = 0; j < segCount; j++) {
            segDirs.push(segTangentAndNormal(cleanSpine[j], cleanSpine[j + 1]));
        }

        const registerPts = (wireId, pts, fallbackA, fallbackB) => {
            let clean = buildRoundedOrthogonalPath(pts).cleanPts || pts;
            if (hasPolylineSelfIntersection(clean) && fallbackA && fallbackB) {
                clean = computeRouteFromEndpoints(fallbackA, fallbackB, "orthogonal", [], null).cleanPts || pts;
            }
            state.wireAutoRoutePts.set(wireId, clean);
            for (const s of extractCleanSegments(clean)) {
                if (s.axis === "V") occVert.push(s);
                else occHoriz.push(s);
            }
        };

        const horizA = sA === "left" || sA === "right";
        const horizB = sB === "left" || sB === "right";

        sorted.forEach((item, idx) => {
            const { wire, a, b } = item;
            const off = (idx - (n - 1) / 2) * GRID_SIZE;
            let pts;

            if (segCount <= 1) {
                const alongDiff = horizA ? Math.abs(a.y - b.y) : Math.abs(a.x - b.x);
                if (alongDiff <= 1) {
                    pts = [a, b];
                } else {
                    const mid = snapRouting((outerA + outerB) / 2) + off;
                    pts = horizA
                        ? [a, { x: mid, y: a.y }, { x: mid, y: b.y }, b]
                        : [a, { x: a.x, y: mid }, { x: b.x, y: mid }, b];
                }
            } else if (segCount === 2 && horizA !== horizB) {
                pts = horizA ? [a, { x: b.x, y: a.y }, b] : [a, { x: a.x, y: b.y }, b];
            } else {
                const shiftedInterior = [];
                for (let j = 1; j < segCount - 1; j++) {
                    const dir = segDirs[j];
                    if (!dir) continue;
                    const baseCoord = dir.isHoriz ? cleanSpine[j].y : cleanSpine[j].x;
                    const normalSign = dir.isHoriz ? dir.ny : dir.nx;
                    shiftedInterior.push({
                        isHoriz: dir.isHoriz,
                        coord: baseCoord + off * normalSign,
                    });
                }

                if (shiftedInterior.length === 0) {
                    pts = horizA ? [a, { x: b.x, y: a.y }, b] : [a, { x: a.x, y: b.y }, b];
                } else {
                    pts = [{ x: a.x, y: a.y }];
                    const firstInt = shiftedInterior[0];
                    if (horizA && !firstInt.isHoriz) {
                        pts.push({ x: firstInt.coord, y: a.y });
                    } else if (!horizA && firstInt.isHoriz) {
                        pts.push({ x: a.x, y: firstInt.coord });
                    } else {
                        const stubA = stubPoint(a, sA, minStubFor(a, sA, 0));
                        pts.push(stubA);
                        pts.push(firstInt.isHoriz ? { x: stubA.x, y: firstInt.coord } : { x: firstInt.coord, y: stubA.y });
                    }

                    for (let k = 0; k < shiftedInterior.length - 1; k++) {
                        const sCur = shiftedInterior[k];
                        const sNxt = shiftedInterior[k + 1];
                        if (sCur.isHoriz !== sNxt.isHoriz) {
                            pts.push(sCur.isHoriz ? { x: sNxt.coord, y: sCur.coord } : { x: sCur.coord, y: sNxt.coord });
                        }
                    }

                    const lastInt = shiftedInterior[shiftedInterior.length - 1];
                    if (horizB && !lastInt.isHoriz) {
                        pts.push({ x: lastInt.coord, y: b.y });
                    } else if (!horizB && lastInt.isHoriz) {
                        pts.push({ x: b.x, y: lastInt.coord });
                    } else {
                        const stubB = stubPoint(b, sB, minStubFor(b, sB, 0));
                        pts.push(lastInt.isHoriz ? { x: stubB.x, y: lastInt.coord } : { x: lastInt.coord, y: stubB.y });
                        pts.push(stubB);
                    }
                    pts.push({ x: b.x, y: b.y });
                }
            }

            registerPts(wire.id, pts, a, b);
        });
    }

    function resolveGeometricWireOverlaps(page, connObstacles = [], cableBundles = [], bundledWireIds = null) {
        const occVert = [];
        const occHoriz = [];
        const registerWire = (wire) => {
            const geom = computeWireGeometry(page, wire);
            if (!geom || !geom.cleanPts) return;
            for (const s of extractCleanSegments(geom.cleanPts)) {
                if (s.axis === "V") occVert.push(s);
                else occHoriz.push(s);
            }
        };

        const parallelAuto = [];
        const cornerAuto = [];
        for (const w of page.wires || []) {
            const a = resolveEndpointGeom(page, w.from);
            const b = resolveEndpointGeom(page, w.to);
            if (!a || !b) continue;
            const sA = resolveEffectiveSide(a, b, false);
            const sB = resolveEffectiveSide(b, a, false);
            const horizA = sA === "left" || sA === "right";
            const horizB = sB === "left" || sB === "right";
            const isManual = Boolean(
                (w.waypoints && w.waypoints.length > 0) ||
                (typeof w.midCoord === "number" && Number.isFinite(w.midCoord))
            );
            if (isManual) {
                registerWire(w);
            } else if (bundledWireIds && bundledWireIds.has(w.id)) {
                continue;
            } else if (horizA === horizB) {
                parallelAuto.push({ wire: w, a, b, sA, sB, horizA, sameSide: sA === sB });
            } else {
                cornerAuto.push({ wire: w, a, b, sA, sB, horizA });
            }
        }

        for (const bundle of cableBundles || []) {
            const spineInfo = buildCableSpinePolyline(bundle, connObstacles, occVert, occHoriz);
            offsetSpineIntoRibbon(bundle, spineInfo, occVert, occHoriz);
        }

        const candidateBoxPenalty = (midAxis, cand, spanMin, spanMax, hitObsList) => {
            for (const ob of hitObsList) {
                if (midAxis === "V") {
                    if (cand > ob.boxX1 && cand < ob.boxX2 && spanMax > ob.boxY1 && spanMin < ob.boxY2) return 80;
                } else {
                    if (cand > ob.boxY1 && cand < ob.boxY2 && spanMax > ob.boxX1 && spanMin < ob.boxX2) return 80;
                }
            }
            return 0;
        };

        for (const item of parallelAuto) {
            const { wire, a, b, sA, horizA, sameSide } = item;
            const spanMin = horizA ? Math.min(a.y, b.y) : Math.min(a.x, b.x);
            const spanMax = horizA ? Math.max(a.y, b.y) : Math.max(a.x, b.x);
            const endMin = horizA ? Math.min(a.x, b.x) : Math.min(a.y, b.y);
            const endMax = horizA ? Math.max(a.x, b.x) : Math.max(a.y, b.y);
            const curCoord = state.wireAutoLaneCoord.has(wire.id)
                ? state.wireAutoLaneCoord.get(wire.id)
                : Math.round(((endMin + endMax) / 2) / GRID_SIZE) * GRID_SIZE;
            const occList = horizA ? occVert : occHoriz;
            const midAxis = horizA ? "V" : "H";
            const initObsHits = findHitConnectorObstacles(midAxis, curCoord, spanMin, spanMax, connObstacles);

            if (
                spanMax - spanMin > 4 &&
                (hasSegmentOverlap(occList, curCoord, spanMin, spanMax) || initObsHits.length > 0)
            ) {
                const hasConflict = (cand) =>
                    hasSegmentOverlap(occList, cand, spanMin, spanMax) ||
                    segmentHitsConnectorObstacle(midAxis, cand, spanMin, spanMax, connObstacles);

                let bestCand = null;
                let bestScore = Infinity;
                if (sameSide) {
                    const dir = (sA === "bottom" || sA === "right") ? 1 : -1;
                    for (let step = 1; step <= 50; step++) {
                        const cand = curCoord + dir * step * GRID_SIZE;
                        if (!hasConflict(cand)) {
                            const score = step * GRID_SIZE + candidateBoxPenalty(midAxis, cand, spanMin, spanMax, initObsHits);
                            if (score < bestScore) {
                                bestScore = score;
                                bestCand = cand;
                            }
                        }
                    }
                } else {
                    for (let step = 1; step <= 50; step++) {
                        for (const cand of [curCoord - step * GRID_SIZE, curCoord + step * GRID_SIZE]) {
                            if (hasConflict(cand)) continue;
                            const isInside = cand >= endMin + 8 && cand <= endMax - 8;
                            const score =
                                (isInside ? 0 : 120) +
                                step * GRID_SIZE +
                                candidateBoxPenalty(midAxis, cand, spanMin, spanMax, initObsHits);
                            if (score < bestScore) {
                                bestScore = score;
                                bestCand = cand;
                            }
                        }
                    }
                }
                if (bestCand !== null) {
                    state.wireAutoLaneCoord.set(wire.id, bestCand);
                }
            }

            const geom = computeWireGeometry(page, wire);
            if (geom && geom.cleanPts) {
                let pts = geom.cleanPts;
                const detoured = detourPolylineAroundConnectors(pts, a, b, connObstacles, occVert, occHoriz);
                if (detoured) pts = detoured;
                const nudged = nudgeInteriorSegmentsFromWires(pts, a, b, connObstacles, occVert, occHoriz);
                if (nudged) pts = nudged;
                if (detoured || nudged) state.wireAutoRoutePts.set(wire.id, pts);
            }
            registerWire(wire);
        }

        for (const item of cornerAuto) {
            const { wire, a, b } = item;
            const geom = computeWireGeometry(page, wire);
            if (geom && geom.cleanPts) {
                let pts = geom.cleanPts;
                const detoured = detourPolylineAroundConnectors(pts, a, b, connObstacles, occVert, occHoriz);
                if (detoured) pts = detoured;
                const nudged = nudgeInteriorSegmentsFromWires(pts, a, b, connObstacles, occVert, occHoriz);
                if (nudged) pts = nudged;
                if (detoured || nudged) state.wireAutoRoutePts.set(wire.id, pts);
            }
            registerWire(wire);
        }
    }

    function resolveEndpointGeom(page, ep) {
        if (!ep) return null;
        if (ep.type === "pin") {
            return state.pinPositions.get(pinKey(ep.boxId, ep.connectorId, ep.pinId)) || null;
        }
        if (ep.type === "termination") {
            const t = (page.terminations || []).find((x) => x.id === ep.terminationId);
            if (!t) return null;
            return { x: t.x, y: t.y, side: null, term: t };
        }
        return null;
    }

    // =========================================================================
    // WIRE ROUTING & AUTO-LABELS
    // =========================================================================
    function formatEndpointLabel(epGeom, compact = false) {
        if (!epGeom) return "?";
        if (epGeom.term) {
            const lbl = epGeom.term.label || epGeom.term.kind.toUpperCase();
            if (compact && lbl.length > 12) return `${lbl.slice(0, 11).trimEnd()}…`;
            return lbl;
        }
        const { box, conn, pin } = epGeom;
        const bName = box.label || "Box";
        const cName = conn.label || "";
        const pinNum = pin.number || "1";
        if (compact) {
            const shortB = bName.length > 8 ? `${bName.slice(0, 7).trimEnd()}…` : bName;
            const tok = cName.split(/\s+/)[0] || "";
            const shortC = !cName ? "" : (tok.length <= 6 ? tok : `${cName.slice(0, 5).trimEnd()}…`);
            if (!shortC || shortC === shortB || shortC === "I/O" || shortC === "PWR") {
                return `${shortB}.${pinNum}`;
            }
            return `${shortB} ${shortC}.${pinNum}`;
        }
        if (!cName || cName === bName || cName === "I/O" || cName === "PWR") {
            return `${bName}.${pinNum}`;
        }
        return `${bName} ${cName}.${pinNum}`;
    }

    function computeAutoWireLabel(page, wire) {
        if (wire.customLabel && wire.customLabel.trim()) return wire.customLabel.trim();
        const epA = resolveEndpointGeom(page, wire.from);
        const epB = resolveEndpointGeom(page, wire.to);
        return `${formatEndpointLabel(epA, false)} ↔ ${formatEndpointLabel(epB, false)}`;
    }

    function computeCompactWireLabel(page, wire, maxChars) {
        if (state._drawingRenderOpts && state._drawingRenderOpts.showWireSpecs) {
            const spec = formatAviationWireSpec(wire);
            const custom = wire.customLabel && wire.customLabel.trim() ? wire.customLabel.trim() : "";
            let combined = "";
            if (spec && custom) {
                const upCustom = custom.toUpperCase();
                const upSpec = spec.toUpperCase();
                combined = upCustom.includes(upSpec) ? custom : `${spec} · ${custom}`;
            } else if (spec) {
                combined = spec;
            } else if (custom) {
                combined = custom;
            } else {
                const epA = resolveEndpointGeom(page, wire.from);
                const epB = resolveEndpointGeom(page, wire.to);
                combined = `${formatEndpointLabel(epA, true)} ↔ ${formatEndpointLabel(epB, true)}`;
            }
            const effectiveMax = Math.max(maxChars, 22);
            if (combined.length > effectiveMax) {
                return `${combined.slice(0, Math.max(2, effectiveMax - 1)).trimEnd()}…`;
            }
            return combined;
        }
        const text = wire.customLabel && wire.customLabel.trim()
            ? wire.customLabel.trim()
            : (() => {
                const epA = resolveEndpointGeom(page, wire.from);
                const epB = resolveEndpointGeom(page, wire.to);
                return `${formatEndpointLabel(epA, true)} ↔ ${formatEndpointLabel(epB, true)}`;
            })();
        if (text.length > maxChars) {
            return `${text.slice(0, Math.max(2, maxChars - 1)).trimEnd()}…`;
        }
        return text;
    }

    function computeWireHoverDetail(page, wire) {
        const epA = resolveEndpointGeom(page, wire.from);
        const epB = resolveEndpointGeom(page, wire.to);
        const lblA = epA && epA.pin && epA.pin.label ? epA.pin.label.trim() : "";
        const lblB = epB && epB.pin && epB.pin.label ? epB.pin.label.trim() : "";
        let sig = "";
        if (lblA && lblB) sig = `${lblA} ↔ ${lblB}`;
        else if (lblA || lblB) sig = lblA || lblB;
        const awg = wire.awg ? `${wire.awg} AWG` : "";
        if (sig && awg) return `${sig} · ${awg}`;
        return sig || awg;
    }

    function isWireLabelVisible(page, wire) {
        if (state._drawingRenderOpts) {
            if (state._drawingRenderOpts.showWireSpecs) {
                return wire.showLabel !== false;
            }
            return Boolean(page.showAllWireLabels) && wire.showLabel !== false;
        }
        if (!page.showAllWireLabels) return false;
        if (wire.showLabel === false) return false;
        if (wire.showLabel === true) return true;
        const epA = resolveEndpointGeom(page, wire.from);
        const epB = resolveEndpointGeom(page, wire.to);
        if (epA && epA.conn && epA.conn.hideWireLabels) return false;
        if (epB && epB.conn && epB.conn.hideWireLabels) return false;
        return true;
    }

    function stubPoint(pt, side, dist) {
        if (side === "top") return { x: pt.x, y: pt.y - dist };
        if (side === "bottom") return { x: pt.x, y: pt.y + dist };
        if (side === "left") return { x: pt.x - dist, y: pt.y };
        if (side === "right") return { x: pt.x + dist, y: pt.y };
        return { x: pt.x, y: pt.y };
    }

    function appendOrthoBridge(pts, fromPt, toPt, horizontalFirst) {
        if (Math.abs(fromPt.x - toPt.x) < 0.5 || Math.abs(fromPt.y - toPt.y) < 0.5) {
            pts.push(toPt);
            return;
        }
        if (horizontalFirst) {
            pts.push({ x: toPt.x, y: fromPt.y }, toPt);
        } else {
            pts.push({ x: fromPt.x, y: toPt.y }, toPt);
        }
    }

    function samplePolylineAtFraction(clean, fraction) {
        if (!clean || clean.length < 2) {
            const p = (clean && clean[0]) || { x: 0, y: 0 };
            return { x: p.x, y: p.y, vertical: false, totalLen: 0 };
        }
        const segs = [];
        let totalLen = 0;
        for (let i = 0; i < clean.length - 1; i++) {
            const dx = clean[i + 1].x - clean[i].x;
            const dy = clean[i + 1].y - clean[i].y;
            const len = Math.hypot(dx, dy);
            segs.push({ p0: clean[i], p1: clean[i + 1], dx, dy, len });
            totalLen += len;
        }
        if (totalLen < 0.5) {
            return { x: clean[0].x, y: clean[0].y, vertical: false, totalLen: 0 };
        }
        const target = Math.max(0, Math.min(totalLen, totalLen * fraction));
        let acc = 0;
        let segIdx = segs.length - 1;
        let localDist = segs[segIdx].len;
        for (let i = 0; i < segs.length; i++) {
            if (acc + segs[i].len >= target) {
                segIdx = i;
                localDist = target - acc;
                break;
            }
            acc += segs[i].len;
        }

        // If point lands very near an interior bend vertex, nudge onto the longer adjacent segment
        if (localDist < 8 && segIdx > 0 && segs[segIdx - 1].len > segs[segIdx].len) {
            segIdx = segIdx - 1;
            localDist = Math.max(segs[segIdx].len * 0.5, segs[segIdx].len - 8);
        } else if (segs[segIdx].len - localDist < 8 && segIdx < segs.length - 1 && segs[segIdx + 1].len > segs[segIdx].len) {
            segIdx = segIdx + 1;
            localDist = Math.min(segs[segIdx].len * 0.5, 8);
        }

        const seg = segs[segIdx];
        const t = seg.len > 0 ? Math.max(0, Math.min(1, localDist / seg.len)) : 0;
        return {
            x: seg.p0.x + seg.dx * t,
            y: seg.p0.y + seg.dy * t,
            vertical: Math.abs(seg.dy) > Math.abs(seg.dx),
            totalLen,
        };
    }

    function buildRoundedOrthogonalPath(pts) {
        if (pts.length < 2) return { d: "", mid: { x: (pts[0] || {}).x || 0, y: (pts[0] || {}).y || 0, vertical: false }, cleanPts: pts, totalLen: 0 };
        const clean = [pts[0]];
        for (let i = 1; i < pts.length; i++) {
            const prev = clean[clean.length - 1];
            if (Math.hypot(pts[i].x - prev.x, pts[i].y - prev.y) > 0.5) {
                clean.push(pts[i]);
            }
        }
        let simplified = true;
        while (simplified && clean.length >= 3) {
            simplified = false;
            for (let i = 1; i < clean.length - 1; i++) {
                const p0 = clean[i - 1];
                const p1 = clean[i];
                const p2 = clean[i + 1];
                if (
                    (Math.abs(p0.x - p1.x) < 0.5 && Math.abs(p1.x - p2.x) < 0.5) ||
                    (Math.abs(p0.y - p1.y) < 0.5 && Math.abs(p1.y - p2.y) < 0.5)
                ) {
                    clean.splice(i, 1);
                    simplified = true;
                    break;
                }
            }
        }
        if (clean.length < 2) return { d: "", mid: { x: clean[0].x, y: clean[0].y, vertical: false }, cleanPts: clean, totalLen: 0 };

        let d = `M ${clean[0].x.toFixed(1)} ${clean[0].y.toFixed(1)}`;
        const rMax = 8;
        for (let i = 1; i < clean.length - 1; i++) {
            const p0 = clean[i - 1];
            const p1 = clean[i];
            const p2 = clean[i + 1];
            const d1 = Math.hypot(p1.x - p0.x, p1.y - p0.y);
            const d2 = Math.hypot(p2.x - p1.x, p2.y - p1.y);
            const r = Math.min(rMax, d1 / 2, d2 / 2);
            if (r < 1) {
                d += ` L ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
                continue;
            }
            const ux1 = (p1.x - p0.x) / d1;
            const uy1 = (p1.y - p0.y) / d1;
            const ux2 = (p2.x - p1.x) / d2;
            const uy2 = (p2.y - p1.y) / d2;
            const ax = p1.x - ux1 * r;
            const ay = p1.y - uy1 * r;
            const bx = p1.x + ux2 * r;
            const by = p1.y + uy2 * r;
            d += ` L ${ax.toFixed(1)} ${ay.toFixed(1)} Q ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)}`;
        }
        const last = clean[clean.length - 1];
        d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;

        const mid = samplePolylineAtFraction(clean, 0.5);
        return { d, mid, cleanPts: clean, totalLen: mid.totalLen };
    }

    function resolveEffectiveSide(pt, otherPt, allowFlip = false) {
        if (!pt || !pt.side || !otherPt) return pt ? pt.side : null;
        if (!allowFlip && pt.connRect) return pt.side;
        if (pt.side === "left" && otherPt.x > pt.x + 16) return "right";
        if (pt.side === "right" && otherPt.x < pt.x - 16) return "left";
        if (pt.side === "top" && otherPt.y > pt.y + 16) return "bottom";
        if (pt.side === "bottom" && otherPt.y < pt.y - 16) return "top";
        return pt.side;
    }

    function isOutwardCoord(side, coord, clearCoord) {
        if (!side) return true;
        if (side === "right" || side === "bottom") return coord >= clearCoord - 0.5;
        if (side === "left" || side === "top") return coord <= clearCoord + 0.5;
        return true;
    }

    function snapOutwardGrid(side, val) {
        if (side === "right" || side === "bottom") return Math.ceil(val / GRID_SIZE) * GRID_SIZE;
        if (side === "left" || side === "top") return Math.floor(val / GRID_SIZE) * GRID_SIZE;
        return Math.round(val / GRID_SIZE) * GRID_SIZE;
    }

    function endpointOuterEdge(ep, side) {
        if (!ep) return 0;
        const useBox = Boolean(ep.box && !isFreeformBox(ep.box));
        if (side === "right") {
            const c = ep.connRect ? ep.connRect.x2 : ep.x;
            return useBox ? Math.max(c, ep.box.x + ep.box.width) : c;
        }
        if (side === "left") {
            const c = ep.connRect ? ep.connRect.x1 : ep.x;
            return useBox ? Math.min(c, ep.box.x) : c;
        }
        if (side === "bottom") {
            const c = ep.connRect ? ep.connRect.y2 : ep.y;
            return useBox ? Math.max(c, ep.box.y + ep.box.height) : c;
        }
        if (side === "top") {
            const c = ep.connRect ? ep.connRect.y1 : ep.y;
            return useBox ? Math.min(c, ep.box.y) : c;
        }
        return 0;
    }

    function minStubFor(ep, side, slot) {
        const base = 20 + slot * 10;
        if (!ep || !ep.connRect || !side) return base;
        const pad = 12 + slot * 10;
        const edge = endpointOuterEdge(ep, side);
        if (side === "right") return Math.max(base, (edge - ep.x) + pad);
        if (side === "left") return Math.max(base, (ep.x - edge) + pad);
        if (side === "bottom") return Math.max(base, (edge - ep.y) + pad);
        if (side === "top") return Math.max(base, (ep.y - edge) + pad);
        return base;
    }

    function nextHorizFirst(pts, fallback) {
        if (!pts || pts.length < 2) return fallback;
        const pPrev = pts[pts.length - 2];
        const pCur = pts[pts.length - 1];
        const dx = Math.abs(pCur.x - pPrev.x);
        const dy = Math.abs(pCur.y - pPrev.y);
        if (dy < 0.5 && dx > 0.5) return false;
        if (dx < 0.5 && dy > 0.5) return true;
        return fallback;
    }

    function computeRouteFromEndpoints(a, b, routing, wps, wireId, midCoord) {
        const hasManualWps = Boolean(wps && wps.length > 0);
        const hasManualMid = typeof midCoord === "number" && Number.isFinite(midCoord);
        const targetForA = hasManualWps ? wps[0] : b;
        const targetForB = hasManualWps ? wps[wps.length - 1] : a;
        const effSideA = resolveEffectiveSide(a, targetForA, hasManualWps);
        const effSideB = resolveEffectiveSide(b, targetForB, hasManualWps);

        if (!hasManualWps && !hasManualMid && wireId && state.wireAutoRoutePts.has(wireId)) {
            const autoPts = state.wireAutoRoutePts.get(wireId);
            if (autoPts && autoPts.length >= 2) {
                return { ...buildRoundedOrthogonalPath(autoPts), pts: autoPts };
            }
        }

        const slots = wireId ? (state.wireStubSlots.get(wireId) || { slotA: 0, slotB: 0 }) : { slotA: 0, slotB: 0 };
        const autoLaneCoord = wireId ? state.wireAutoLaneCoord.get(wireId) : undefined;

        const stubA = minStubFor(a, effSideA, slots.slotA);
        const stubB = minStubFor(b, effSideB, slots.slotB);
        const sA = effSideA ? stubPoint(a, effSideA, stubA) : { x: a.x, y: a.y };
        const sB = effSideB ? stubPoint(b, effSideB, stubB) : { x: b.x, y: b.y };

        const horizA = effSideA === "left" || effSideA === "right";
        const horizB = effSideB === "left" || effSideB === "right";

        let pts;
        if (hasManualWps) {
            const useStubA = !(Math.abs(wps[0].x - a.x) < 0.5 || Math.abs(wps[0].y - a.y) < 0.5);
            const lastWp = wps[wps.length - 1];
            const useStubB = !(Math.abs(lastWp.x - b.x) < 0.5 || Math.abs(lastWp.y - b.y) < 0.5);
            const startPt = useStubA ? sA : a;
            const endPt = useStubB ? sB : b;
            pts = useStubA ? [a, sA] : [a];
            let prev = startPt;
            const initHorizFirst = useStubA
                ? !horizA
                : Math.abs(wps[0].x - a.x) >= Math.abs(wps[0].y - a.y);
            for (const wp of wps) {
                if (Math.hypot(wp.x - prev.x, wp.y - prev.y) < 0.5) continue;
                appendOrthoBridge(pts, prev, wp, nextHorizFirst(pts, initHorizFirst));
                prev = wp;
            }
            appendOrthoBridge(pts, prev, endPt, nextHorizFirst(pts, initHorizFirst));
            if (useStubB) pts.push(b);
        } else if (horizA === horizB) {
            const targetMid = hasManualMid ? midCoord : autoLaneCoord;
            if (typeof targetMid === "number" && Number.isFinite(targetMid)) {
                if (horizA) {
                    const cleanBetween =
                        effSideA !== effSideB &&
                        ((effSideA === "right" && effSideB === "left" && a.x < b.x && targetMid >= sA.x - 4 && targetMid <= sB.x + 4) ||
                         (effSideA === "left" && effSideB === "right" && b.x < a.x && targetMid >= sB.x - 4 && targetMid <= sA.x + 4));
                    const cleanOutward =
                        effSideA === effSideB &&
                        ((effSideA === "right" && targetMid >= Math.max(sA.x, sB.x) - 4) ||
                         (effSideA === "left" && targetMid <= Math.min(sA.x, sB.x) + 4));
                    if (cleanBetween || cleanOutward) {
                        pts = [a, { x: targetMid, y: a.y }, { x: targetMid, y: b.y }, b];
                    } else {
                        pts = [a, sA, { x: targetMid, y: sA.y }, { x: targetMid, y: sB.y }, sB, b];
                    }
                } else {
                    const cleanBetween =
                        effSideA !== effSideB &&
                        ((effSideA === "bottom" && effSideB === "top" && a.y < b.y && targetMid >= sA.y - 4 && targetMid <= sB.y + 4) ||
                         (effSideA === "top" && effSideB === "bottom" && b.y < a.y && targetMid >= sB.y - 4 && targetMid <= sA.y + 4));
                    const cleanOutward =
                        effSideA === effSideB &&
                        ((effSideA === "bottom" && targetMid >= Math.max(sA.y, sB.y) - 4) ||
                         (effSideA === "top" && targetMid <= Math.min(sA.y, sB.y) + 4));
                    if (cleanBetween || cleanOutward) {
                        pts = [a, { x: a.x, y: targetMid }, { x: b.x, y: targetMid }, b];
                    } else {
                        pts = [a, sA, { x: sA.x, y: targetMid }, { x: sB.x, y: targetMid }, sB, b];
                    }
                }
            } else if (horizA) {
                const mx = Math.round(((sA.x + sB.x) / 2) / GRID_SIZE) * GRID_SIZE;
                pts = [a, sA, { x: mx, y: sA.y }, { x: mx, y: sB.y }, sB, b];
            } else {
                const my = Math.round(((sA.y + sB.y) / 2) / GRID_SIZE) * GRID_SIZE;
                pts = [a, sA, { x: sA.x, y: my }, { x: sB.x, y: my }, sB, b];
            }
        } else if (horizA) {
            if (isOutwardCoord(effSideA, b.x, sA.x) && isOutwardCoord(effSideB, a.y, sB.y)) {
                pts = [a, { x: b.x, y: a.y }, b];
            } else {
                const outAX = snapOutwardGrid(effSideA, sA.x);
                const outSA = { x: outAX, y: a.y };
                let turnY = effSideB ? snapOutwardGrid(effSideB, sB.y) : b.y;
                if (b.connRect && turnY > b.connRect.y1 - 8 && turnY < b.connRect.y2 + 8) {
                    turnY = Math.abs(turnY - b.connRect.y1) <= Math.abs(turnY - b.connRect.y2)
                        ? Math.floor((b.connRect.y1 - 12) / GRID_SIZE) * GRID_SIZE
                        : Math.ceil((b.connRect.y2 + 12) / GRID_SIZE) * GRID_SIZE;
                }
                if (b.box && !isFreeformBox(b.box) && turnY > b.box.y - 8 && turnY < b.box.y + HEADER_H + 8) {
                    turnY = Math.abs(turnY - b.box.y) <= Math.abs(turnY - (b.box.y + HEADER_H))
                        ? Math.floor((b.box.y - 12) / GRID_SIZE) * GRID_SIZE
                        : Math.ceil((b.box.y + HEADER_H + 12) / GRID_SIZE) * GRID_SIZE;
                }
                pts = [a, outSA, { x: outSA.x, y: turnY }, { x: b.x, y: turnY }, b];
            }
        } else {
            if (isOutwardCoord(effSideA, b.y, sA.y) && isOutwardCoord(effSideB, a.x, sB.x)) {
                pts = [a, { x: a.x, y: b.y }, b];
            } else {
                const outAY = snapOutwardGrid(effSideA, sA.y);
                const outSA = { x: a.x, y: outAY };
                let turnX = effSideB ? snapOutwardGrid(effSideB, sB.x) : b.x;
                if (a.connRect && turnX > a.connRect.x1 - 8 && turnX < a.connRect.x2 + 8) {
                    turnX = Math.abs(turnX - a.connRect.x1) <= Math.abs(turnX - a.connRect.x2)
                        ? Math.floor((a.connRect.x1 - 12) / GRID_SIZE) * GRID_SIZE
                        : Math.ceil((a.connRect.x2 + 12) / GRID_SIZE) * GRID_SIZE;
                }
                pts = [a, outSA, { x: turnX, y: outSA.y }, { x: turnX, y: b.y }, b];
            }
        }
        return { ...buildRoundedOrthogonalPath(pts), pts };
    }

    function computeWireGeometry(page, wire) {
        const a = resolveEndpointGeom(page, wire.from);
        const b = resolveEndpointGeom(page, wire.to);
        if (!a || !b) return null;
        return computeRouteFromEndpoints(a, b, "orthogonal", wire.waypoints || [], wire.id, wire.midCoord);
    }

    function syncWireWaypointsToCleanPts(page, wire) {
        if (!wire || !Array.isArray(wire.waypoints) || wire.waypoints.length === 0) return;
        const geom = computeWireGeometry(page, wire);
        if (!geom || !geom.cleanPts || geom.cleanPts.length <= 2) {
            wire.waypoints = [];
            return;
        }
        wire.waypoints = geom.cleanPts.slice(1, -1).map((p) => ({
            x: Math.round(p.x),
            y: Math.round(p.y),
        }));
    }

    function findClosestWireSegment(cleanPts, pt) {
        if (!cleanPts || cleanPts.length < 2) return null;
        let best = null;
        let bestDist = Infinity;
        for (let i = 0; i < cleanPts.length - 1; i++) {
            const p0 = cleanPts[i];
            const p1 = cleanPts[i + 1];
            const dx = p1.x - p0.x;
            const dy = p1.y - p0.y;
            const lenSq = dx * dx + dy * dy;
            if (lenSq < 64) continue;
            const t = Math.max(0, Math.min(1, ((pt.x - p0.x) * dx + (pt.y - p0.y) * dy) / lenSq));
            const px = p0.x + t * dx;
            const py = p0.y + t * dy;
            const dist = Math.hypot(pt.x - px, pt.y - py);
            if (dist < bestDist) {
                bestDist = dist;
                best = { segIdx: i, isVertical: Math.abs(dy) > Math.abs(dx), p0, p1 };
            }
        }
        return best;
    }

    function rectsOverlap(a, b) {
        return !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
    }

    function rectOverlapArea(a, b) {
        const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        if (ox <= 0) return 0;
        const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        return oy > 0 ? ox * oy : 0;
    }

    function computeWireLabelPlacement(geom, desiredW, pillH, placedRects, boxRects, shieldRects = null) {
        const boxes = boxRects || [];
        const shields = shieldRects || [];
        const hardObs = shields.length > 0 ? [...boxes, ...shields] : boxes;
        const placed = placedRects || [];
        const T_FRACS = [0.50, 0.36, 0.64, 0.24, 0.76, 0.43, 0.57, 0.16, 0.84, 0.30, 0.70, 0.12, 0.88];
        const V_FRACS = [0.50, 0.32, 0.68, 0.18, 0.82, 0.42, 0.58];

        const makeRect = (lx, ly, rw) => ({
            left: lx - rw / 2 - 3,
            right: lx + rw / 2 + 3,
            top: ly - pillH / 2 - 3,
            bottom: ly + pillH / 2 + 3,
        });

        const horizSegs = [];
        const vertSegs = [];
        if (geom.cleanPts && geom.cleanPts.length >= 2) {
            for (let i = 0; i < geom.cleanPts.length - 1; i++) {
                const p0 = geom.cleanPts[i];
                const p1 = geom.cleanPts[i + 1];
                const dx = Math.abs(p1.x - p0.x);
                const dy = Math.abs(p1.y - p0.y);
                const len = Math.hypot(dx, dy);
                if (len < 20) continue;
                if (dx >= dy) {
                    horizSegs.push({
                        p0, p1, len,
                        y: (p0.y + p1.y) / 2,
                        minX: Math.min(p0.x, p1.x),
                        maxX: Math.max(p0.x, p1.x),
                    });
                } else {
                    vertSegs.push({
                        p0, p1, len,
                        x: (p0.x + p1.x) / 2,
                        minY: Math.min(p0.y, p1.y),
                        maxY: Math.max(p0.y, p1.y),
                    });
                }
            }
            horizSegs.sort((u, v) => v.len - u.len);
            vertSegs.sort((u, v) => v.len - u.len);
        }

        // Build ordered candidate list:
        // Tier A: centered right on horizontal wire (offset 0) across staggered t — cascades cleanly on parallel bundles!
        // Tier B: above/below horizontal wire (±9px) across staggered t
        // Tier C: centered & side-offset on vertical segments
        const tested = [];
        const addCand = (x, y, segMinX, segMaxX) => {
            tested.push({ x, y, segMinX, segMaxX, rect: makeRect(x, y, desiredW) });
        };

        for (const dy of [0, -9, 9.5, -16, 16.5, -23, 23.5]) {
            for (const s of horizSegs) {
                const edgeInset = Math.min(s.len * 0.16, Math.max(6, desiredW * 0.35));
                const xLo = s.minX + edgeInset;
                const xHi = s.maxX - edgeInset;
                for (const t of T_FRACS) {
                    const rawX = s.minX + s.len * t;
                    const cx = xHi >= xLo ? Math.max(xLo, Math.min(xHi, rawX)) : (s.minX + s.maxX) / 2;
                    addCand(cx, s.y + dy, s.minX, s.maxX);
                }
            }
        }

        for (const s of vertSegs) {
            for (const dx of [0, desiredW / 2 + 6, -(desiredW / 2 + 6)]) {
                for (const t of V_FRACS) {
                    const cy = s.minY + s.len * t;
                    addCand(s.x + dx, cy, -Infinity, Infinity);
                }
            }
        }

        if (tested.length === 0) {
            const mid = geom.mid || { x: 0, y: 0 };
            addCand(mid.x, mid.y, -Infinity, Infinity);
            addCand(mid.x, mid.y - 9, -Infinity, Infinity);
            addCand(mid.x, mid.y + 9.5, -Infinity, Infinity);
        }

        const hitsAny = (rect, list) => {
            for (let i = 0; i < list.length; i++) {
                if (rectsOverlap(rect, list[i])) return true;
            }
            return false;
        };

        // Pass 1: full desiredW with ZERO overlap against placed labels, boxes, and shield ovals
        for (let i = 0; i < tested.length; i++) {
            const cand = tested[i];
            if (!hitsAny(cand.rect, placed) && !hitsAny(cand.rect, hardObs)) {
                return { x: cand.x, y: cand.y, rotate: 0, width: desiredW, rect: cand.rect, truncated: false, hidden: false };
            }
        }

        // Helper: fit/shrink pill cleanly inside obstacle-free horizontal corridor at pos.y
        const fitCandidate = (pos, obstacles) => {
            const bandTop = pos.y - pillH / 2 - 3;
            const bandBot = pos.y + pillH / 2 + 3;
            let leftBound = -Infinity;
            let rightBound = Infinity;
            for (let i = 0; i < obstacles.length; i++) {
                const r = obstacles[i];
                if (r.bottom < bandTop || r.top > bandBot) continue;
                if (pos.x >= r.left && pos.x <= r.right) return null;
                if (r.right <= pos.x && r.right > leftBound) leftBound = r.right;
                if (r.left >= pos.x && r.left < rightBound) rightBound = r.left;
            }
            const corridorL = leftBound === -Infinity
                ? (Number.isFinite(pos.segMinX) ? pos.segMinX - 8 : pos.x - desiredW / 2 - 4)
                : leftBound + 3;
            const corridorR = rightBound === Infinity
                ? (Number.isFinite(pos.segMaxX) ? pos.segMaxX + 8 : pos.x + desiredW / 2 + 4)
                : rightBound - 3;
            const availW = Math.min(desiredW, Math.floor(corridorR - corridorL));
            if (availW < 26) return null;

            const cx = Math.max(corridorL + availW / 2, Math.min(corridorR - availW / 2, pos.x));
            const rect = makeRect(cx, pos.y, availW);
            if (hitsAny(rect, obstacles)) return null;
            return { x: cx, y: pos.y, rotate: 0, width: availW, rect, truncated: availW < desiredW, hidden: false };
        };

        // Pass 2: shrink/shift avoiding placed labels, boxes, AND shield ovals (ZERO overlaps)
        const allObs = [...hardObs, ...placed];
        let bestZero = null;
        const maxFitCands = Math.min(tested.length, 72);
        for (let ci = 0; ci < maxFitCands; ci++) {
            const fit = fitCandidate(tested[ci], allObs);
            if (fit && (!bestZero || fit.width > bestZero.width)) {
                bestZero = fit;
                if (bestZero.width >= desiredW - 2) break;
            }
        }
        if (bestZero) return bestZero;

        // Pass 3: if wire runs completely through a shield badge area, relax ONLY shield margin
        // while still strictly guaranteeing ZERO label-on-label and ZERO label-on-box overlap
        if (shields.length > 0) {
            for (let i = 0; i < tested.length; i++) {
                const cand = tested[i];
                if (!hitsAny(cand.rect, placed) && !hitsAny(cand.rect, boxes)) {
                    return { x: cand.x, y: cand.y, rotate: 0, width: desiredW, rect: cand.rect, truncated: false, hidden: false };
                }
            }
            const boxesAndPlaced = [...boxes, ...placed];
            let bestNoShield = null;
            for (let ci = 0; ci < maxFitCands; ci++) {
                const fit = fitCandidate(tested[ci], boxesAndPlaced);
                if (fit && (!bestNoShield || fit.width > bestNoShield.width)) {
                    bestNoShield = fit;
                    if (bestNoShield.width >= desiredW - 2) break;
                }
            }
            if (bestNoShield) return bestNoShield;
        }

        // Pass 4: zero non-overlapping room along this tight corridor — suppress resting label cleanly
        // rather than painting one label on top of another (hover/select still reveals full wire info).
        const fallback = tested[0] || { x: 0, y: 0 };
        return { x: fallback.x, y: fallback.y, rotate: 0, width: 0, rect: null, truncated: true, hidden: true };
    }

    function formatLabelTransform(placement) {
        return `translate(${placement.x.toFixed(1)}, ${placement.y.toFixed(1)})`;
    }

    let postLayoutRefreshToken = 0;
    let postLayoutSettleTimer = null;
    function forceSvgRepaint() {
        const svg = document.getElementById("schematicSvg");
        if (!svg) return;
        // Force macOS Chrome/Skia to flush any partially rasterized SVG text tiles
        svg.style.opacity = "0.999";
        void svg.getBoundingClientRect();
        requestAnimationFrame(() => {
            svg.style.opacity = "";
        });
    }
    function schedulePostLayoutSvgRefresh(refit = false) {
        const token = ++postLayoutRefreshToken;
        if (postLayoutSettleTimer) {
            clearTimeout(postLayoutSettleTimer);
            postLayoutSettleTimer = null;
        }
        const runPass = (doRefit) => {
            if (token !== postLayoutRefreshToken) return;
            const page = activePage();
            if (!page || state.drag || state.componentsView.open) return;
            if (doRefit) {
                fitViewToContent();
                renderAll({ skipInspector: true, skipComponentsView: true });
            }
            forceSvgRepaint();
        };
        const scheduleFrames = () => {
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    runPass(refit);
                    if (refit) {
                        postLayoutSettleTimer = setTimeout(() => {
                            postLayoutSettleTimer = null;
                            runPass(false);
                        }, 160);
                    }
                });
            });
        };
        if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === "function") {
            document.fonts.ready.then(scheduleFrames).catch(scheduleFrames);
        } else {
            scheduleFrames();
        }
    }

    // =========================================================================
    // RENDERING
    // =========================================================================
    function renderAll(options = {}) {
        const page = activePage();
        if (!page) return;
        state.hoveredWireId = null;
        pruneWireGroups(page);
        if (!options.skipPinIndex) {
            recomputePagePinIndex(page);
        }
        renderNotesLayer(page);
        renderBoxesLayer(page);
        renderWiresLayer(page);
        renderWireGroupsLayer(page);
        renderPinsLayer(page);
        renderTerminationsLayer(page);
        renderOverlayLayer(page);
        renderPageTabs();
        renderFooterStats(page);
        if (!options.skipInspector) {
            renderInspector();
        }
        updateToolbarButtons(page);
        updateConnectorTargetHint();
        syncAutoWireButtons(page);
        if (!options.skipComponentsView) {
            syncComponentsViewVisibility();
        }
    }

    function renderNotesLayer(page) {
        const layer = document.getElementById("notesLayer");
        if (!layer) return;
        state.noteDomMap.clear();
        const nodes = (page.notes || []).map((n) => {
            if (!n.id) n.id = uid("note");
            const isSel = state.selection && state.selection.type === "note" && state.selection.id === n.id;
            const g = svgEl("g", {
                class: `cad-note-group ${isSel ? "selected" : ""}`,
                "data-note-id": n.id,
                transform: `translate(${n.x}, ${n.y})`,
            });
            const lines = String(n.text || "").split(/\r?\n/);
            const maxLen = Math.max(10, ...lines.map((l) => l.length));
            const w = Math.min(900, Math.max(140, Math.round(maxLen * 6.5 + 24)));
            const h = Math.max(32, lines.length * 16 + 16);
            g.appendChild(svgEl("rect", {
                class: "cad-note-body",
                x: 0, y: 0, width: w, height: h, rx: 8,
            }));
            lines.forEach((line, idx) => {
                g.appendChild(svgEl("text", {
                    class: "cad-note-text",
                    x: 12,
                    y: 20 + idx * 16,
                }, [document.createTextNode(line || " ")]));
            });
            state.noteDomMap.set(n.id, g);
            return g;
        });
        layer.replaceChildren(...nodes);
    }

    function renderBoxesLayer(page) {
        const layer = document.getElementById("boxesLayer");
        if (!layer) return;
        state.boxDomMap.clear();

        const nodes = (page.boxes || []).map((box) => {
            const isSel = state.selection && state.selection.type === "box" && state.selection.id === box.id;
            const isMulti = state.multiSelectedIds.has(box.id);
            const isHit = state.searchHits.has(box.id);
            const connsLocked = isFreeformConnectorsLocked(box);
            const g = svgEl("g", {
                class: `cad-box-group ${isFreeformBox(box) ? "freeform-box " : ""}${connsLocked ? "connectors-locked " : ""}${isSel ? "selected" : ""} ${isMulti ? "multi-selected" : ""} ${isHit ? "search-hit" : ""}`,
                "data-box-id": box.id,
            });

            g.appendChild(svgEl("rect", {
                class: "cad-box-body",
                x: box.x, y: box.y, width: box.width, height: box.height, rx: 8,
            }));
            g.appendChild(svgEl("path", {
                d: `M ${box.x} ${box.y + HEADER_H} L ${box.x} ${box.y + 8} Q ${box.x} ${box.y} ${box.x + 8} ${box.y} L ${box.x + box.width - 8} ${box.y} Q ${box.x + box.width} ${box.y} ${box.x + box.width} ${box.y + 8} L ${box.x + box.width} ${box.y + HEADER_H} Z`,
                fill: box.color || "#1e293b",
                "data-box-header": box.id,
            }));

            const connLayouts = computeBoxConnectorsLayout(box);
            for (const conn of box.connectors || []) {
                const layout = connLayouts.get(conn.id);
                if (!layout) continue;
                const isConnActive =
                    (isSel && state.expandedConnectorId === conn.id) ||
                    (state.pendingAutoConnect && state.pendingAutoConnect.connId === conn.id);
                const gender = normalizeConnGender(conn.gender);
                const genderCls = gender ? ` cad-conn-${gender}` : "";
                if (layout.isCircular) {
                    const circR = Math.min(layout.cw, layout.ch) / 2;
                    const keyDist = Math.max(0, circR - 3.5);
                    const keyAngle = layout.horizontal ? -Math.PI / 2 : 0;
                    g.appendChild(svgEl("circle", {
                        class: `cad-conn-body${genderCls} ${isConnActive ? "active-conn" : ""}`,
                        cx: layout.cx + layout.cw / 2,
                        cy: layout.cy + layout.ch / 2,
                        r: circR,
                        "data-conn-id": conn.id,
                        "data-conn-box-id": box.id,
                    }));
                    g.appendChild(svgEl("circle", {
                        cx: layout.cx + layout.cw / 2 + keyDist * Math.cos(keyAngle),
                        cy: layout.cy + layout.ch / 2 + keyDist * Math.sin(keyAngle),
                        r: 2,
                        fill: "#ef4444",
                        "data-conn-id": conn.id,
                        "data-conn-box-id": box.id,
                    }));
                } else {
                    g.appendChild(svgEl("rect", {
                        class: `cad-conn-body${genderCls} ${isConnActive ? "active-conn" : ""}`,
                        x: layout.cx, y: layout.cy, width: layout.cw, height: layout.ch, rx: 5,
                        "data-conn-id": conn.id,
                        "data-conn-box-id": box.id,
                    }));
                }
            }

            if (isSel && canEdit()) {
                g.appendChild(svgEl("rect", {
                    class: "cad-resize-handle",
                    "data-resize-box": box.id,
                    x: box.x + box.width - 10,
                    y: box.y + box.height - 10,
                    width: 10, height: 10, rx: 2,
                }));
            }

            state.boxDomMap.set(box.id, g);
            return g;
        });

        layer.replaceChildren(...nodes);
    }

    function computeBalancedLabelYs(targets, minGap, minY, maxY) {
        const n = targets.length;
        if (n === 0) return [];
        const loBound = Math.min(minY, maxY);
        const hiBound = Math.max(minY, maxY);
        if (n === 1) {
            return [Math.max(loBound, Math.min(hiBound, targets[0]))];
        }
        const availSpan = Math.max(0, hiBound - loBound);
        const step = Math.min(minGap, Math.max(8.5, availSpan / (n - 1)));
        const blocks = [];
        for (let i = 0; i < n; i++) {
            blocks.push({ sum: targets[i] - i * step, count: 1 });
            while (blocks.length >= 2) {
                const b = blocks[blocks.length - 1];
                const a = blocks[blocks.length - 2];
                if (a.sum / a.count > b.sum / b.count) {
                    a.sum += b.sum;
                    a.count += b.count;
                    blocks.pop();
                } else {
                    break;
                }
            }
        }
        const ys = new Array(n);
        let idx = 0;
        for (const blk of blocks) {
            const avg = blk.sum / blk.count;
            for (let k = 0; k < blk.count; k++) {
                ys[idx] = avg + idx * step;
                idx++;
            }
        }
        for (let i = 0; i < n; i++) {
            if (i === 0) ys[i] = Math.max(loBound, ys[i]);
            else ys[i] = Math.max(ys[i - 1] + step, ys[i]);
        }
        for (let i = n - 1; i >= 0; i--) {
            if (i === n - 1) ys[i] = Math.min(hiBound, ys[i]);
            else ys[i] = Math.min(ys[i + 1] - step, ys[i]);
        }
        for (let i = 0; i < n; i++) {
            ys[i] = Math.max(loBound, Math.min(hiBound, ys[i]));
        }
        return ys;
    }

    function renderPinsLayer(page) {
        const layer = document.getElementById("pinsLayer");
        if (!layer) return;
        state.pinBoxDomMap.clear();

        const horizWireSegs = [];
        for (const wire of page.wires || []) {
            const dom = state.wireDomMap.get(wire.id);
            const cleanPts = (dom && dom.cleanPts) || (computeWireGeometry(page, wire)?.cleanPts) || [];
            const halfThick = wire.shielded ? 4 : 2;
            for (let i = 0; i < cleanPts.length - 1; i++) {
                const p0 = cleanPts[i];
                const p1 = cleanPts[i + 1];
                if (Math.abs(p1.y - p0.y) <= 1 && Math.abs(p1.x - p0.x) >= 6) {
                    horizWireSegs.push({
                        minX: Math.min(p0.x, p1.x),
                        maxX: Math.max(p0.x, p1.x),
                        y: (p0.y + p1.y) / 2,
                        halfThick,
                    });
                }
            }
        }

        const boxes = page.boxes || [];
        const maskDefs = svgEl("defs");

        const nodes = boxes.map((box, boxIdx) => {
            const occluders = [];
            for (let j = boxIdx + 1; j < boxes.length; j++) {
                const o = boxes[j];
                if (
                    o.x < box.x + box.width + 16 &&
                    o.x + o.width > box.x - 16 &&
                    o.y < box.y + box.height + 16 &&
                    o.y + o.height > box.y - 16
                ) {
                    occluders.push(o);
                }
            }
            const isPointOccluded = (px, py) =>
                occluders.some((o) => px >= o.x && px <= o.x + o.width && py >= o.y && py <= o.y + o.height);

            const g = svgEl("g", { "data-pins-box-id": box.id });
            const headerColor = box.color || "#1e293b";
            const headerTextMaxW = Math.max(60, box.width - (isFreeformConnectorsLocked(box) ? 30 : 20));
            const maxTitleChars = Math.max(10, Math.floor(headerTextMaxW / 6.8));
            const dispTitle = box.label && box.label.length > maxTitleChars
                ? `${box.label.slice(0, maxTitleChars - 1).trimEnd()}…`
                : (box.label || "");
            g.appendChild(svgEl("text", {
                class: "cad-box-title",
                x: box.x + 10,
                y: box.y + (box.subtitle ? 14 : 19),
                stroke: headerColor,
            }, [document.createTextNode(dispTitle)]));
            if (box.subtitle) {
                const maxSubChars = Math.max(12, Math.floor(headerTextMaxW / 5.1));
                const dispSub = box.subtitle.length > maxSubChars
                    ? `${box.subtitle.slice(0, maxSubChars - 1).trimEnd()}…`
                    : box.subtitle;
                g.appendChild(svgEl("text", {
                    class: "cad-box-subtitle",
                    x: box.x + 10,
                    y: box.y + 25,
                    stroke: headerColor,
                }, [document.createTextNode(dispSub)]));
            }
            if (isFreeformConnectorsLocked(box)) {
                g.appendChild(svgEl("text", {
                    x: box.x + box.width - 10,
                    y: box.y + 19,
                    "text-anchor": "end",
                    style: "font-size:11px;pointer-events:none;",
                }, [document.createTextNode("🔒")]));
            }
            const connLayouts = computeBoxConnectorsLayout(box);
            for (const conn of box.connectors || []) {
                const layout = connLayouts.get(conn.id);
                if (!layout) continue;
                const freeform = isFreeformBox(box);
                let lblX, lblY, lblAnchor;
                if (freeform) {
                    const lblPos = normalizeConnLabelPos(conn.labelPos);
                    lblX = layout.cx + layout.cw / 2;
                    lblY = lblPos === "top" ? layout.cy - 5 : layout.cy + layout.ch + 12;
                    lblAnchor = "middle";
                } else {
                    const isTopOrBot = conn.side === "top" || conn.side === "bottom";
                    lblX = isTopOrBot
                        ? layout.cx + layout.cw / 2
                        : (conn.side === "right" ? layout.cx + layout.cw : layout.cx);
                    lblY = conn.side === "top" ? layout.cy + layout.ch + 12 : layout.cy - 5;
                    lblAnchor = isTopOrBot ? "middle" : (conn.side === "right" ? "end" : "start");
                }
                g.appendChild(svgEl("text", {
                    class: "cad-conn-label",
                    x: lblX, y: lblY, "text-anchor": lblAnchor,
                    "data-conn-id": conn.id,
                    "data-conn-box-id": box.id,
                }, [document.createTextNode(formatConnectorDisplayLabel(conn))]));
                const isFemaleConn = normalizeConnGender(conn.gender) === "female";
                const hideUnpopForBox = shouldHideUnpopulatedPinsForBox(box);
                for (const item of layout.pinCoords) {
                    const key = pinKey(box.id, conn.id, item.pin.id);
                    const wireCount = state.pinWireCounts.get(key) || 0;
                    if (hideUnpopForBox && wireCount === 0) continue;
                    const pinGroup = svgEl("g", { class: "cad-pin-item" });

                    pinGroup.appendChild(svgEl("circle", {
                        class: `cad-pin-circle${isFemaleConn ? " cad-pin-female" : ""} ${wireCount > 0 ? "has-wire" : ""}`,
                        cx: item.x, cy: item.y, r: 5.4,
                    }));
                    const pinColor = normalizeHexColor(item.pin.color);
                    if (pinColor) {
                        pinGroup.appendChild(svgEl("circle", {
                            class: "cad-pin-color-ring",
                            cx: item.x, cy: item.y, r: 6.4,
                            fill: "none",
                            stroke: pinColor,
                            "stroke-width": 1.8,
                        }));
                        const pinStripe = normalizeHexColor(item.pin.stripeColor);
                        if (pinStripe) {
                            pinGroup.appendChild(svgEl("circle", {
                                class: "cad-pin-color-ring",
                                cx: item.x, cy: item.y, r: 6.4,
                                fill: "none",
                                stroke: pinStripe,
                                "stroke-width": 1.8,
                                "stroke-dasharray": "4 4",
                            }));
                        }
                        pinGroup.appendChild(svgEl("circle", {
                            class: "cad-pin-outer-outline",
                            cx: item.x, cy: item.y, r: 7.3,
                        }));
                    } else {
                        pinGroup.appendChild(svgEl("circle", {
                            class: "cad-pin-outer-outline cad-pin-outer-plain",
                            cx: item.x, cy: item.y, r: 6.15,
                        }));
                    }
                    const pinNumText = String(item.pin.number ?? "");
                    const pinFontSize = pinNumText.length >= 3 ? "6px" : null;
                    pinGroup.appendChild(svgEl("text", {
                        class: "cad-pin-num",
                        x: item.x, y: item.y + (pinNumText.length >= 4 ? 1.9 : 2.6), "text-anchor": "middle",
                        ...(pinFontSize ? { style: `font-size:${pinFontSize}` } : {}),
                    }, [document.createTextNode(pinNumText)]));
                    if (!isPointOccluded(item.x, item.y)) {
                        pinGroup.appendChild(svgEl("circle", {
                            class: "cad-pin-hit",
                            cx: item.x, cy: item.y, r: 8.5,
                            "data-box-id": box.id,
                            "data-conn-id": conn.id,
                            "data-pin-id": item.pin.id,
                        }));
                    }
                    g.appendChild(pinGroup);
                }

                if (page.showAllPinLabels && (conn.side === "left" || conn.side === "right") && !layout.horizontal && !layout.isCircular) {
                    const hasOtherSideConns = box.connectors.some((oc) => oc.side === (conn.side === "left" ? "right" : "left"));
                    const isMultiRow = Boolean(layout.isMultiRow);
                    const labeled = layout.pinCoords
                        .filter((it) => {
                            if (!it.pin.label || !it.pin.label.trim()) return false;
                            if (hideUnpopForBox) {
                                const pKey = pinKey(box.id, conn.id, it.pin.id);
                                if ((state.pinWireCounts.get(pKey) || 0) === 0) return false;
                            }
                            return true;
                        })
                        .slice()
                        .sort((a, b) => (a.y - b.y) || (conn.side === "left" ? a.x - b.x : b.x - a.x));
                    if (labeled.length > 0) {
                        const boxBotReserve = (box.connectors || [])
                            .filter((oc) => (oc.side || "bottom") === "bottom")
                            .reduce((m, oc) => Math.max(m, measureConnector(oc, box).ch + 20), 0);
                        let minLabelY = box.y + HEADER_H + 10;
                        let maxLabelY = box.y + box.height - (boxBotReserve > 0 ? boxBotReserve + 10 : 8);
                        if (conn.side !== "top") {
                            minLabelY = Math.max(minLabelY, layout.cy + 7);
                        }
                        for (const otherConn of box.connectors || []) {
                            if (otherConn.id === conn.id || otherConn.side !== conn.side) continue;
                            const otherLayout = connLayouts.get(otherConn.id);
                            if (!otherLayout || otherLayout.horizontal) continue;
                            if (otherLayout.cy + otherLayout.ch <= layout.cy + 1) {
                                minLabelY = Math.max(minLabelY, otherLayout.cy + otherLayout.ch + 8);
                            } else if (otherLayout.cy >= layout.cy + layout.ch - 1) {
                                maxLabelY = Math.min(maxLabelY, otherLayout.cy - 14);
                            }
                        }
                        if (maxLabelY < minLabelY) {
                            minLabelY = box.y + HEADER_H + 10;
                            maxLabelY = box.y + box.height - 6;
                        }

                        const availSpanY = Math.max(0, maxLabelY - minLabelY);
                        const maxFitLabels = Math.max(1, Math.floor(availSpanY / 8.5) + 1);
                        let visibleLabeled = labeled;
                        let omittedDenseLabels = false;
                        if (labeled.length > maxFitLabels) {
                            omittedDenseLabels = true;
                            const wiredOnly = labeled.filter((it) => {
                                const pKey = pinKey(box.id, conn.id, it.pin.id);
                                return (state.pinWireCounts.get(pKey) || 0) > 0;
                            });
                            visibleLabeled = wiredOnly.slice(0, Math.max(0, maxFitLabels - 1));
                        }

                        const targets = visibleLabeled.map((it) => it.y + 2.5);
                        const ys = computeBalancedLabelYs(targets, 11, minLabelY, omittedDenseLabels ? Math.max(minLabelY, maxLabelY - 12) : maxLabelY);
                        const anyShifted = visibleLabeled.some((it, i) => Math.abs((ys[i] - 2.5) - it.y) > 1.5);
                        const showLeaders = isMultiRow || anyShifted;
                        const dir = conn.side === "left" ? 1 : -1;
                        const edgeX = conn.side === "left" ? layout.cx + layout.cw : layout.cx;
                        const gutter = showLeaders ? 16 : 8;
                        const tx = edgeX + dir * gutter;
                        const availW = hasOtherSideConns
                            ? Math.max(60, box.width / 2 - layout.cw - gutter - 8)
                            : Math.max(70, box.width - layout.cw - gutter - 16);
                        const maxChars = Math.max(12, Math.min(32, Math.floor(availW / 4.7)));

                        for (let idx = 0; idx < visibleLabeled.length; idx++) {
                            const item = visibleLabeled[idx];
                            const pinNum = String(item.pin.number ?? "");
                            const rawSignal = item.pin.label.trim();
                            const rawLbl = isMultiRow ? `${pinNum}: ${rawSignal}` : rawSignal;
                            const shortLbl = rawLbl.length > maxChars ? `${rawLbl.slice(0, maxChars - 1).trimEnd()}…` : rawLbl;
                            const estW = shortLbl.length * 4.7;
                            const lblMinX = conn.side === "left" ? tx - 2 : tx - estW - 2;
                            const lblMaxX = conn.side === "left" ? tx + estW + 2 : tx + 2;
                            const findCrossingWire = (yBaseline) =>
                                horizWireSegs.find(
                                    (seg) =>
                                        seg.maxX >= lblMinX &&
                                        seg.minX <= lblMaxX &&
                                        Math.abs(seg.y - (yBaseline - 2.5)) < seg.halfThick + 4.5
                                );
                            const prevBound = idx > 0 ? ys[idx - 1] + 9.5 : minLabelY;
                            const nextBound = idx < ys.length - 1 ? ys[idx + 1] - 9.5 : maxLabelY;
                            let actualY = ys[idx];
                            const hit = findCrossingWire(actualY);
                            if (hit) {
                                const aboveY = hit.y - hit.halfThick - 2.5;
                                const belowY = hit.y + hit.halfThick + 7.5;
                                const canBelow =
                                    belowY <= nextBound &&
                                    belowY >= prevBound &&
                                    !findCrossingWire(belowY);
                                const canAbove =
                                    aboveY >= prevBound &&
                                    aboveY <= nextBound &&
                                    !findCrossingWire(aboveY);
                                if (canBelow) actualY = belowY;
                                else if (canAbove) actualY = aboveY;
                            }
                            ys[idx] = actualY;

                            if (showLeaders) {
                                const pKey = pinKey(box.id, conn.id, item.pin.id);
                                const hasWire = (state.pinWireCounts.get(pKey) || 0) > 0;
                                const wireCls = hasWire ? " has-wire" : "";
                                const pinColor = normalizeHexColor(item.pin.color);
                                // Separate leader anchor dots for same-Y multi-column pins (e.g. dual-grid Pin 1 & Pin 6)
                                let anchorY = item.y;
                                const sameYPrev = idx > 0 && Math.abs(visibleLabeled[idx - 1].y - item.y) < 1.0;
                                const sameYNext = idx < visibleLabeled.length - 1 && Math.abs(visibleLabeled[idx + 1].y - item.y) < 1.0;
                                if (sameYNext && !sameYPrev) anchorY = item.y - 3.8;
                                else if (sameYPrev && !sameYNext) anchorY = item.y + 3.8;
                                else if (sameYPrev && sameYNext) anchorY = item.y;
                                const labelMidY = actualY - 2.5;
                                g.appendChild(svgEl("circle", {
                                    class: `cad-pin-leader-dot${wireCls}`,
                                    cx: edgeX.toFixed(1),
                                    cy: anchorY.toFixed(1),
                                    r: 1.9,
                                    ...(pinColor ? { fill: pinColor, opacity: "0.95" } : {}),
                                }));
                                g.appendChild(svgEl("path", {
                                    class: `cad-pin-leader${wireCls}`,
                                    d: `M ${edgeX.toFixed(1)} ${anchorY.toFixed(1)} L ${(edgeX + dir * 4.5).toFixed(1)} ${anchorY.toFixed(1)} L ${(tx - dir * 5).toFixed(1)} ${labelMidY.toFixed(1)} L ${(tx - dir * 2).toFixed(1)} ${labelMidY.toFixed(1)}`,
                                }));
                            }

                            if (isMultiRow) {
                                const prefix = `${pinNum}: `;
                                const maxSigChars = Math.max(4, maxChars - prefix.length);
                                const shortSignal = rawSignal.length > maxSigChars
                                    ? `${rawSignal.slice(0, maxSigChars - 1).trimEnd()}…`
                                    : rawSignal;
                                g.appendChild(svgEl("text", {
                                    class: "cad-pin-inline-lbl",
                                    x: tx,
                                    y: actualY.toFixed(1),
                                    "text-anchor": conn.side === "left" ? "start" : "end",
                                }, [
                                    svgEl("tspan", { class: "cad-pin-inline-num" }, [document.createTextNode(prefix)]),
                                    svgEl("tspan", null, [document.createTextNode(shortSignal)]),
                                ]));
                            } else {
                                g.appendChild(svgEl("text", {
                                    class: "cad-pin-inline-lbl",
                                    x: tx,
                                    y: actualY.toFixed(1),
                                    "text-anchor": conn.side === "left" ? "start" : "end",
                                }, [document.createTextNode(shortLbl)]));
                            }
                        }
                        if (omittedDenseLabels) {
                            const summaryY = visibleLabeled.length > 0 ? maxLabelY : Math.min(maxLabelY, layout.cy + layout.ch / 2 + 3);
                            g.appendChild(svgEl("text", {
                                class: "cad-pin-inline-lbl",
                                x: tx,
                                y: summaryY.toFixed(1),
                                "text-anchor": conn.side === "left" ? "start" : "end",
                                opacity: "0.75",
                            }, [document.createTextNode(`${labeled.length} pins · hover/inspect`)]));
                        }
                    }
                }
            }
            state.pinBoxDomMap.set(box.id, g);
            if (occluders.length > 0) {
                const safeId = String(box.id).replace(/[^a-zA-Z0-9_-]/g, "_");
                const maskId = `pin-mask-${safeId}`;
                const mask = svgEl("mask", {
                    id: maskId,
                    maskUnits: "userSpaceOnUse",
                    x: box.x - 2000,
                    y: box.y - 2000,
                    width: box.width + 4000,
                    height: box.height + 4000,
                });
                mask.appendChild(svgEl("rect", {
                    x: box.x - 2000,
                    y: box.y - 2000,
                    width: box.width + 4000,
                    height: box.height + 4000,
                    fill: "white",
                }));
                for (const o of occluders) {
                    mask.appendChild(svgEl("rect", {
                        x: o.x,
                        y: o.y,
                        width: o.width,
                        height: o.height,
                        rx: 8,
                        fill: "black",
                    }));
                }
                maskDefs.appendChild(mask);
                return svgEl("g", { mask: `url(#${maskId})` }, g);
            }
            return g;
        });

        layer.replaceChildren(...(maskDefs.childNodes.length ? [maskDefs] : []), ...nodes);
    }

    function renderTerminationsLayer(page) {
        const layer = document.getElementById("terminationsLayer");
        if (!layer) return;
        state.termDomMap.clear();

        const nodes = (page.terminations || []).map((t) => {
            const isSel = (state.selection && state.selection.type === "term" && state.selection.id === t.id) || state.multiSelectedIds.has(t.id);
            const g = svgEl("g", {
                class: `cad-term-group ${isSel ? "selected" : ""}`,
                "data-term-id": t.id,
                transform: `translate(${t.x}, ${t.y})`,
            });

            if (t.kind === "gnd") {
                g.appendChild(svgEl("circle", { cx: 0, cy: 0, r: 13, fill: "transparent", "data-term-id": t.id }));
                g.appendChild(svgEl("path", {
                    class: "cad-term-shape",
                    d: "M 0 -8 L 0 2 M -10 2 L 10 2 M -6 6 L 6 6 M -3 10 L 3 10",
                    stroke: "#334155", "stroke-width": 2, fill: "none", "stroke-linecap": "round",
                }));
                g.appendChild(svgEl("text", { class: "cad-term-label", x: 0, y: 22, "text-anchor": "middle" }, [document.createTextNode(t.label || "GND")]));
            } else if (t.kind === "splice") {
                g.appendChild(svgEl("circle", {
                    class: "cad-term-shape",
                    cx: 0, cy: 0, r: 6.5,
                    fill: "#f59e0b", stroke: "#0f172a", "stroke-width": 1.6,
                    "data-term-id": t.id,
                }));
                if (t.label && t.label !== "Splice") {
                    g.appendChild(svgEl("text", { class: "cad-term-label", x: 0, y: -11, "text-anchor": "middle" }, [document.createTextNode(t.label)]));
                }
            } else {
                const badgeColor = t.kind === "power" ? "#ef4444" : (t.kind === "nc" ? "#64748b" : "#0284c7");
                const txt = t.label || (t.kind === "nc" ? "NC" : "External");
                const w = Math.max(52, Math.min(140, txt.length * 6.4 + 16));
                g.appendChild(svgEl("rect", {
                    class: "cad-term-shape",
                    x: -w / 2, y: -11, width: w, height: 22, rx: 11,
                    fill: "var(--surface)", stroke: badgeColor, "stroke-width": 1.8,
                    "data-term-id": t.id,
                }));
                g.appendChild(svgEl("text", {
                    class: "cad-term-label",
                    x: 0, y: 3.5, "text-anchor": "middle",
                }, [document.createTextNode(txt.length > 20 ? `${txt.slice(0, 19)}…` : txt)]));
            }

            state.termDomMap.set(t.id, g);
            return g;
        });

        layer.replaceChildren(...nodes);
    }

    function setDimUnselectedWires(enabled) {
        state.dimUnselectedWires = Boolean(enabled);
        try {
            localStorage.setItem("sw_dim_unselected_wires", state.dimUnselectedWires ? "1" : "0");
        } catch (_) {}
        renderAll();
    }

    function shouldHideUnpopulatedPinsForBox(box) {
        return Boolean(state.hideUnpopulatedPins || (box && box.hideUnpopulatedPins));
    }

    function setHideUnpopulatedPins(enabled) {
        state.hideUnpopulatedPins = Boolean(enabled);
        try {
            localStorage.setItem("sw_hide_unpopulated_pins", state.hideUnpopulatedPins ? "1" : "0");
        } catch (_) {}
        const page = activePage();
        if (page && page.schematicPinList) {
            recomputePagePinIndex(page);
            for (const box of page.boxes || []) {
                if (!Number.isFinite(box._preSchematicH)) box._preSchematicH = box.height;
                ensureBoxFitsConnectors(box, { shrinkToFit: Boolean(state.hideUnpopulatedPins || box.hideUnpopulatedPins) });
            }
            invalidatePageRouteCache(page.id);
        }
        renderAll();
    }

    function toggleSchematicPinList(page) {
        if (!page || !canEdit()) return;
        pushUndo();
        const next = !Boolean(page.schematicPinList);
        page.schematicPinList = next;
        recomputePagePinIndex(page);
        for (const box of page.boxes || []) {
            if (next) {
                if (!Number.isFinite(box._preSchematicW)) box._preSchematicW = box.width;
                if (!Number.isFinite(box._preSchematicH)) box._preSchematicH = box.height;
                ensureBoxFitsConnectors(box, { shrinkToFit: shouldHideUnpopulatedPinsForBox(box) });
            } else {
                if (Number.isFinite(box._preSchematicW)) {
                    box.width = box._preSchematicW;
                    delete box._preSchematicW;
                }
                if (Number.isFinite(box._preSchematicH)) {
                    box.height = box._preSchematicH;
                    delete box._preSchematicH;
                }
                ensureBoxFitsConnectors(box);
            }
        }
        invalidatePageRouteCache(page.id);
        markDirty(true);
        renderAll();
    }

    function computeFocusedWireIds(page) {
        if (!state.dimUnselectedWires || !page || !state.selection) return null;
        const wires = page.wires || [];
        if (state.selection.type === "wire") {
            const validIds = new Set(wires.map((w) => w.id));
            const focused = new Set();
            if (validIds.has(state.selection.id)) focused.add(state.selection.id);
            for (const wid of state.multiSelectedIds) {
                if (validIds.has(wid)) focused.add(wid);
            }
            return focused.size > 0 ? focused : null;
        }
        if (state.selection.type === "wireGroup") {
            const grp = (page.wireGroups || []).find((g) => g.id === state.selection.id);
            if (!grp || !Array.isArray(grp.wireIds) || grp.wireIds.length === 0) return null;
            return new Set(grp.wireIds);
        }
        if (
            state.selection.type === "box" &&
            state.selectedConnector &&
            state.selectedConnector.boxId === state.selection.id
        ) {
            const connWires = getWiresConnectedToConnector(
                page,
                state.selectedConnector.boxId,
                state.selectedConnector.connId
            );
            return new Set(connWires.map((item) => item.wire.id));
        }
        return null;
    }

    function createWireElement(page, wire, placedRects, boxRects, focusedWireIds = null, shieldRects = null) {
        const geom = computeWireGeometry(page, wire);
        if (!geom) return null;
        const isPrimarySel = state.selection && state.selection.type === "wire" && state.selection.id === wire.id;
        const isMultiSel = state.selection && state.selection.type === "wire" && state.multiSelectedIds.has(wire.id);
        const isSel = Boolean(isPrimarySel || isMultiSel);
        const selGroup = state.selection && state.selection.type === "wireGroup"
            ? (page.wireGroups || []).find((grp) => grp.id === state.selection.id)
            : null;
        const isGroupHighlight = Boolean(selGroup && Array.isArray(selGroup.wireIds) && selGroup.wireIds.includes(wire.id));
        const isDimmed = Boolean(focusedWireIds && !focusedWireIds.has(wire.id));
        const g = svgEl("g", {
            class: `cad-wire-group ${isSel ? "selected" : ""} ${isGroupHighlight ? "group-highlight" : ""} ${isDimmed ? "dimmed" : ""}`,
            "data-wire-id": wire.id,
        });

        const wireW = isSel ? 3 : 2.1;
        const wireColor = wire.color || "#334155";

        const halo = svgEl("path", { class: "cad-wire-halo", d: geom.d, fill: "none" });
        g.appendChild(halo);

        let braid = null;
        if (wire.shielded) {
            braid = svgEl("path", {
                class: "cad-wire-path",
                d: geom.d,
                fill: "none",
                stroke: "#94a3b8",
                "stroke-width": 6.5,
                "stroke-opacity": 0.38,
            });
            g.appendChild(braid);
        }

        const sepHalo = svgEl("path", {
            class: "cad-wire-sep-halo",
            d: geom.d,
            fill: "none",
            "stroke-width": (wireW + 2.2).toFixed(1),
        });
        g.appendChild(sepHalo);

        let casing = null;
        if (isLightWireColor(wireColor)) {
            casing = svgEl("path", {
                class: "cad-wire-casing",
                d: geom.d,
                fill: "none",
                "stroke-width": (wireW + 0.9).toFixed(1),
            });
            g.appendChild(casing);
        }

        const base = svgEl("path", {
            class: "cad-wire-path",
            d: geom.d,
            fill: "none",
            stroke: wireColor,
            "stroke-width": wireW,
        });
        if (wire.dashed && !wire.stripeColor) {
            base.setAttribute("stroke-dasharray", "6 4");
        }
        g.appendChild(base);

        let stripe = null;
        if (wire.stripeColor) {
            stripe = svgEl("path", {
                class: "cad-wire-path",
                d: geom.d,
                fill: "none",
                stroke: wire.stripeColor,
                "stroke-width": isSel ? 2.6 : 1.9,
                "stroke-dasharray": "7 7",
            });
            g.appendChild(stripe);
        }

        const hit = svgEl("path", {
            class: "cad-wire-hit",
            d: geom.d,
            fill: "none",
            "data-wire-id": wire.id,
        });
        g.appendChild(hit);

        const charPx = state._drawingRenderOpts ? 6.0 : 5.7;
        const availPx = Math.max(46, Math.min(180, (geom.totalLen || 120) * 0.72));
        const maxChars = Math.max(10, Math.floor((availPx - 12) / charPx));
        const fullText = computeAutoWireLabel(page, wire);
        let displayText = computeCompactWireLabel(page, wire, maxChars);
        const detailText = computeWireHoverDetail(page, wire);
        const desiredW = Math.max(38, Math.ceil(displayText.length * charPx + 12));
        let lw = desiredW;
        const lh = 14;
        const labelVisible = isWireLabelVisible(page, wire);
        const placement = labelVisible
            ? computeWireLabelPlacement(geom, desiredW, lh, placedRects, boxRects, shieldRects)
            : { x: geom.mid?.x || 0, y: geom.mid?.y || 0, rotate: 0, width: 0, rect: null, hidden: true };

        let labelNode = null;
        let labelRect = null;
        let labelText = null;
        if (labelVisible && !placement.hidden) {
            if (placement.width < desiredW) {
                const fitChars = Math.max(3, Math.floor((placement.width - 10) / charPx));
                displayText = computeCompactWireLabel(page, wire, fitChars);
                lw = Math.min(placement.width, Math.max(24, Math.ceil(displayText.length * charPx + 10)));
            }
            if (placedRects && placement.rect) {
                placedRects.push({
                    left: placement.x - lw / 2 - 3,
                    right: placement.x + lw / 2 + 3,
                    top: placement.y - lh / 2 - 3,
                    bottom: placement.y + lh / 2 + 3,
                });
            }
            const labelFill = state._drawingRenderOpts
                ? "#0f172a"
                : (document.body.classList.contains("dark-mode") ? "#f1f5f9" : "#0f172a");
            labelNode = svgEl("g", {
                class: `cad-wire-label-group ${isSel ? "selected" : ""} ${isDimmed ? "dimmed" : ""}`,
                "data-wire-id": wire.id,
            });
            labelRect = svgEl("rect", {
                class: "cad-wire-label-bg",
                x: (placement.x - lw / 2).toFixed(1),
                y: (placement.y - lh / 2).toFixed(1),
                width: lw,
                height: lh,
                rx: 3,
                "data-wire-id": wire.id,
            });
            labelText = svgEl("text", {
                class: "cad-wire-label-txt",
                x: placement.x.toFixed(1),
                y: (placement.y + 3).toFixed(1),
                "text-anchor": "middle",
                "font-size": "9",
                "font-family": '"Helvetica Neue", Helvetica, Arial, sans-serif',
                fill: labelFill,
            }, [document.createTextNode(displayText)]);
            labelNode.appendChild(labelRect);
            labelNode.appendChild(labelText);
        }

        let segGroup = null;
        let wpGroup = null;
        if (isSel && canEdit()) {
            if (geom.cleanPts) {
                segGroup = svgEl("g");
                populateWireSegHandles(segGroup, wire, geom.cleanPts);
                g.appendChild(segGroup);
            }
            if (wire.waypoints && wire.waypoints.length > 0) {
                wpGroup = svgEl("g");
                populateWireWaypointHandles(wpGroup, wire, geom.cleanPts);
                g.appendChild(wpGroup);
            }
        }

        state.wireDomMap.set(wire.id, {
            group: g,
            hit,
            base,
            stripe,
            halo,
            sepHalo,
            casing,
            braid,
            segGroup,
            wpGroup,
            labelGroup: labelNode,
            labelRect,
            labelText,
            labelPos: { x: placement.x, y: placement.y },
            pillW: desiredW,
            pillH: lh,
            fullText,
            detailText,
            wireColor: wire.color || "#334155",
            cleanPts: geom.cleanPts || null,
            shielded: Boolean(wire.shielded),
        });
        return { wireNode: g, labelNode };
    }

    function renderWiresLayer(page) {
        const layer = document.getElementById("wiresLayer");
        const labelsLayer = document.getElementById("wireLabelsLayer");
        if (!layer) return;
        state.wireDomMap.clear();
        const placedRects = [];
        const boxRects = (page.boxes || []).map((b) => ({
            left: b.x - 4,
            right: b.x + b.width + 4,
            top: b.y - 4,
            bottom: b.y + b.height + 4,
        }));
        const shieldRects = [];
        for (const group of page.wireGroups || []) {
            const vis = computeWireGroupVisual(page, group);
            if (!vis) continue;
            const drainExtraB = (group.shielded && vis.axis === "H") ? 22 : 6;
            const drainExtraR = (group.shielded && vis.axis !== "H") ? 22 : 6;
            const badgeExtraT = group.label ? 18 : 4;
            shieldRects.push({
                left: vis.x - 4,
                right: vis.x + vis.width + drainExtraR,
                top: vis.y - badgeExtraT,
                bottom: vis.y + vis.height + drainExtraB,
            });
        }
        const focusedWireIds = computeFocusedWireIds(page);
        const wireNodes = [];
        const labelNodes = [];
        for (const wire of page.wires || []) {
            const built = createWireElement(page, wire, placedRects, boxRects, focusedWireIds, shieldRects);
            if (!built) continue;
            wireNodes.push(built.wireNode);
            if (built.labelNode) labelNodes.push(built.labelNode);
        }
        layer.replaceChildren(...wireNodes);
        if (labelsLayer) labelsLayer.replaceChildren(...labelNodes);
    }

    function ensurePageWireGroups(page) {
        if (!page) return [];
        if (!Array.isArray(page.wireGroups)) page.wireGroups = [];
        return page.wireGroups;
    }

    function pruneWireGroups(page) {
        if (!page || !Array.isArray(page.wireGroups)) return;
        const validWireIds = new Set((page.wires || []).map((w) => w.id));
        const nextGroups = [];
        for (const grp of page.wireGroups) {
            if (!grp || !Array.isArray(grp.wireIds)) continue;
            const seen = new Set();
            const cleanIds = [];
            for (const wid of grp.wireIds) {
                if (validWireIds.has(wid) && !seen.has(wid)) {
                    seen.add(wid);
                    cleanIds.push(wid);
                }
            }
            if (cleanIds.length > 0) {
                grp.wireIds = cleanIds;
                nextGroups.push(grp);
            }
        }
        page.wireGroups = nextGroups;
        if (state.selection && state.selection.type === "wireGroup") {
            const exists = page.wireGroups.some((g) => g.id === state.selection.id);
            if (!exists) state.selection = null;
        }
    }

    function getWireGroupForWire(page, wireId) {
        if (!page || !wireId || !Array.isArray(page.wireGroups)) return null;
        return page.wireGroups.find((g) => Array.isArray(g.wireIds) && g.wireIds.includes(wireId)) || null;
    }

    function getWiresConnectedToConnector(page, boxId, connId) {
        if (!page || !boxId || !connId) return [];
        const items = [];
        for (const wire of page.wires || []) {
            let localEp = null;
            let remoteEp = null;
            if (wire.from && wire.from.type === "pin" && wire.from.boxId === boxId && wire.from.connectorId === connId) {
                localEp = wire.from;
                remoteEp = wire.to;
            } else if (wire.to && wire.to.type === "pin" && wire.to.boxId === boxId && wire.to.connectorId === connId) {
                localEp = wire.to;
                remoteEp = wire.from;
            }
            if (!localEp) continue;
            const localGeom = resolveEndpointGeom(page, localEp);
            const remoteGeom = resolveEndpointGeom(page, remoteEp);
            const pinNum = localGeom?.pin?.number || "?";
            const pinLabel = localGeom?.pin?.label ? localGeom.pin.label.trim() : "";
            const remoteLabel = formatEndpointLabel(remoteGeom, false);
            items.push({
                wire,
                pinNum,
                pinLabel,
                remoteLabel,
                sortNum: /^\d+$/.test(pinNum) ? parseInt(pinNum, 10) : Number.MAX_SAFE_INTEGER,
            });
        }
        items.sort((a, b) => a.sortNum - b.sortNum || String(a.pinNum).localeCompare(String(b.pinNum)));
        return items;
    }

    function getWireGroupsForConnector(page, boxId, connId) {
        const wires = getWiresConnectedToConnector(page, boxId, connId);
        if (wires.length === 0) return [];
        const attachedIds = new Set(wires.map((x) => x.wire.id));
        return (page.wireGroups || []).filter(
            (grp) => Array.isArray(grp.wireIds) && grp.wireIds.some((id) => attachedIds.has(id))
        );
    }

    function formatWireGroupDefaultName(group) {
        if (group.name && group.name.trim()) return group.name.trim();
        const count = (group.wireIds || []).length;
        return group.shielded ? `${count}-Cond Shielded` : `${count}-Cond Cable`;
    }

    function createWireGroupFromIds(page, wireIds, opts = {}) {
        if (!page || !canEdit()) return null;
        const uniqueIds = Array.from(new Set(wireIds || [])).filter(Boolean);
        if (uniqueIds.length === 0) return null;
        pushUndo();
        const groups = ensurePageWireGroups(page);
        const memberSet = new Set(uniqueIds);
        for (const grp of groups) {
            if (Array.isArray(grp.wireIds)) {
                grp.wireIds = grp.wireIds.filter((id) => !memberSet.has(id));
            }
        }
        page.wireGroups = groups.filter((grp) => Array.isArray(grp.wireIds) && grp.wireIds.length > 0);
        const created = {
            id: uid("wgrp"),
            name: String(opts.name || "").trim().slice(0, 80),
            wireIds: uniqueIds,
            shielded: opts.shielded !== undefined ? Boolean(opts.shielded) : true,
            twisted: Boolean(opts.twisted),
            showLabel: Boolean(opts.showLabel),
            drainMode: ["gnd", "none", "label"].includes(opts.drainMode) ? opts.drainMode : "gnd",
            drainNote: String(opts.drainNote || "").trim().slice(0, 40),
            sourceConnectorId: opts.sourceConnectorId || null,
            anchor: null,
        };
        page.wireGroups.push(created);
        state.selection = { type: "wireGroup", id: created.id };
        state.multiSelectedIds.clear();
        renderAll();
        return created;
    }

    function nearestPointOnSegments(pts, target) {
        if (!pts || pts.length === 0) return null;
        if (pts.length === 1) return { x: pts[0].x, y: pts[0].y };
        let best = { x: pts[0].x, y: pts[0].y };
        let bestDist = Infinity;
        for (let i = 0; i < pts.length - 1; i++) {
            const a = pts[i];
            const b = pts[i + 1];
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const lenSq = dx * dx + dy * dy;
            const t = lenSq > 0 ? Math.max(0, Math.min(1, ((target.x - a.x) * dx + (target.y - a.y) * dy) / lenSq)) : 0;
            const px = a.x + t * dx;
            const py = a.y + t * dy;
            const dist = Math.hypot(target.x - px, target.y - py);
            if (dist < bestDist) {
                bestDist = dist;
                best = { x: px, y: py };
            }
        }
        return best;
    }

    function computeWireGroupVisual(page, group) {
        if (!page || !group || !Array.isArray(group.wireIds) || group.wireIds.length === 0) return null;
        const memberPolys = [];
        const wireById = new Map((page.wires || []).map((w) => [w.id, w]));
        for (const wid of group.wireIds) {
            const w = wireById.get(wid);
            if (!w) continue;
            const geom = computeWireGeometry(page, w);
            if (!geom) continue;
            const pts = (geom.cleanPts && geom.cleanPts.length >= 2) ? geom.cleanPts : geom.pts;
            if (pts && pts.length >= 2) {
                memberPolys.push({ wire: w, geom, pts });
            }
        }
        if (memberPolys.length === 0) return null;

        const boxRects = (page.boxes || []).map((b) => ({
            left: b.x - 4,
            right: b.x + b.width + 4,
            top: b.y - 4,
            bottom: b.y + b.height + 4,
        }));
        const isOutsideBoxes = (x, y) =>
            !boxRects.some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);

        const horizSegs = [];
        const vertSegs = [];
        for (const mp of memberPolys) {
            const pts = mp.pts;
            for (let i = 0; i < pts.length - 1; i++) {
                const p0 = pts[i];
                const p1 = pts[i + 1];
                const dx = Math.abs(p1.x - p0.x);
                const dy = Math.abs(p1.y - p0.y);
                if (dy <= 1.5 && dx >= 6) {
                    horizSegs.push({
                        wireId: mp.wire.id,
                        min: Math.min(p0.x, p1.x),
                        max: Math.max(p0.x, p1.x),
                        coord: (p0.y + p1.y) / 2,
                    });
                } else if (dx <= 1.5 && dy >= 6) {
                    vertSegs.push({
                        wireId: mp.wire.id,
                        min: Math.min(p0.y, p1.y),
                        max: Math.max(p0.y, p1.y),
                        coord: (p0.x + p1.x) / 2,
                    });
                }
            }
        }

        const hasAnchor = Boolean(
            group.anchor &&
            typeof group.anchor.x === "number" && Number.isFinite(group.anchor.x) &&
            typeof group.anchor.y === "number" && Number.isFinite(group.anchor.y)
        );

        const evalSlice = (axis, pos, segs) => {
            const perWire = new Map();
            const targetPerp = hasAnchor ? (axis === "H" ? group.anchor.y : group.anchor.x) : null;
            let overlapScore = 0;
            for (const s of segs) {
                if (pos >= s.min - 1 && pos <= s.max + 1) {
                    const edgeMargin = Math.min(pos - s.min, s.max - pos);
                    const prev = perWire.get(s.wireId);
                    if (prev === undefined) {
                        perWire.set(s.wireId, s.coord);
                    } else if (targetPerp !== null) {
                        if (Math.abs(s.coord - targetPerp) < Math.abs(prev - targetPerp)) {
                            perWire.set(s.wireId, s.coord);
                        }
                    }
                    overlapScore += Math.max(0, edgeMargin);
                }
            }
            const coords = Array.from(perWire.values());
            if (coords.length === 0) return null;
            const minP = Math.min(...coords);
            const maxP = Math.max(...coords);
            const spread = maxP - minP;
            const midP = (minP + maxP) / 2;
            const cx = axis === "H" ? pos : midP;
            const cy = axis === "H" ? midP : pos;
            const outside = isOutsideBoxes(cx, cy) ? 1 : 0;
            const distAnchor = hasAnchor ? Math.hypot(cx - group.anchor.x, cy - group.anchor.y) : 0;
            return {
                axis,
                cx,
                cy,
                minPerp: minP,
                maxPerp: maxP,
                count: coords.length,
                spread,
                score: coords.length * 10000 - spread * 4 + outside * 500 + Math.min(80, overlapScore * 0.5) - distAnchor * 12,
            };
        };

        let bestSlice = null;
        if (hasAnchor) {
            const hAnchorSlice = evalSlice("H", group.anchor.y === undefined ? group.anchor.x : group.anchor.x, horizSegs);
            const vAnchorSlice = evalSlice("V", group.anchor.y, vertSegs);
            const minReq = memberPolys.length >= 2 ? 2 : 1;
            const cands = [hAnchorSlice, vAnchorSlice].filter((s) => s && s.count >= minReq);
            if (cands.length > 0) {
                cands.sort((u, v) => v.score - u.score);
                bestSlice = cands[0];
            }
        }

        if (!bestSlice && !hasAnchor) {
            const tryAxis = (axis, segs) => {
                const candPositions = new Set();
                for (let i = 0; i < segs.length; i++) {
                    const s1 = segs[i];
                    candPositions.add((s1.min + s1.max) / 2);
                    for (let j = i + 1; j < segs.length; j++) {
                        const s2 = segs[j];
                        if (s1.wireId === s2.wireId) continue;
                        const lo = Math.max(s1.min, s2.min);
                        const hi = Math.min(s1.max, s2.max);
                        if (hi - lo >= 6) candPositions.add((lo + hi) / 2);
                    }
                }
                for (const pos of candPositions) {
                    const sl = evalSlice(axis, pos, segs);
                    if (sl && (!bestSlice || sl.score > bestSlice.score)) {
                        bestSlice = sl;
                    }
                }
            };
            tryAxis("H", horizSegs);
            tryAxis("V", vertSegs);
        }

        const minSliceCount = memberPolys.length >= 2 ? 2 : 1;
        if (bestSlice && bestSlice.count >= minSliceCount && bestSlice.spread <= 260) {
            if (bestSlice.axis === "H") {
                const pad = 6;
                const w = 14;
                const h = Math.max(18, (bestSlice.maxPerp - bestSlice.minPerp) + pad * 2);
                return {
                    axis: "H",
                    cx: bestSlice.cx,
                    cy: bestSlice.cy,
                    x: bestSlice.cx - w / 2,
                    y: bestSlice.minPerp - pad,
                    width: w,
                    height: h,
                    rx: w / 2,
                    memberCount: memberPolys.length,
                };
            }
            const pad = 6;
            const h = 14;
            const w = Math.max(18, (bestSlice.maxPerp - bestSlice.minPerp) + pad * 2);
            return {
                axis: "V",
                cx: bestSlice.cx,
                cy: bestSlice.cy,
                x: bestSlice.minPerp - pad,
                y: bestSlice.cy - h / 2,
                width: w,
                height: h,
                rx: h / 2,
                memberCount: memberPolys.length,
            };
        }

        // Fallback: bound sample/closest points across all member wires
        const pts = memberPolys.map((mp) =>
            hasAnchor ? nearestPointOnSegments(mp.pts, group.anchor) : (mp.geom.mid || mp.pts[Math.floor(mp.pts.length / 2)])
        ).filter(Boolean);
        if (pts.length === 0) return null;
        const minX = Math.min(...pts.map((p) => p.x));
        const maxX = Math.max(...pts.map((p) => p.x));
        const minY = Math.min(...pts.map((p) => p.y));
        const maxY = Math.max(...pts.map((p) => p.y));
        const pad = 7;
        const w = Math.max(18, (maxX - minX) + pad * 2);
        const h = Math.max(18, (maxY - minY) + pad * 2);
        return {
            axis: w >= h ? "V" : "H",
            cx: (minX + maxX) / 2,
            cy: (minY + maxY) / 2,
            x: minX - pad,
            y: minY - pad,
            width: w,
            height: h,
            rx: Math.min(10, w / 2, h / 2),
            memberCount: memberPolys.length,
        };
    }

    function renderWireGroupsLayer(page) {
        const layer = document.getElementById("wireGroupsLayer");
        if (!layer) return;
        const groups = (page && Array.isArray(page.wireGroups)) ? page.wireGroups : [];
        if (groups.length === 0) {
            layer.replaceChildren();
            return;
        }
        const focusedWireIds = computeFocusedWireIds(page);
        const nodes = [];
        for (const group of groups) {
            const vis = computeWireGroupVisual(page, group);
            if (!vis) continue;
            const isSel = state.selection && state.selection.type === "wireGroup" && state.selection.id === group.id;
            const hasFocusedMember = Boolean(
                focusedWireIds && Array.isArray(group.wireIds) && group.wireIds.some((wid) => focusedWireIds.has(wid))
            );
            const isGroupDimmed = Boolean(focusedWireIds && !isSel && !hasFocusedMember);
            const g = svgEl("g", {
                class: `cad-wire-group-item ${isSel ? "selected" : ""} ${isGroupDimmed ? "dimmed" : ""}`,
                "data-wire-group-id": group.id,
            });

            g.appendChild(svgEl("rect", {
                x: (vis.x - 4).toFixed(1),
                y: (vis.y - 4).toFixed(1),
                width: (vis.width + 8).toFixed(1),
                height: (vis.height + 8).toFixed(1),
                rx: (vis.rx + 4).toFixed(1),
                fill: "transparent",
                stroke: "none",
                style: "pointer-events: all;",
            }));

            g.appendChild(svgEl("rect", {
                class: `cad-wire-group-ring${group.shielded ? " shielded" : ""}`,
                x: vis.x.toFixed(1),
                y: vis.y.toFixed(1),
                width: vis.width.toFixed(1),
                height: vis.height.toFixed(1),
                rx: vis.rx.toFixed(1),
                ry: vis.rx.toFixed(1),
                style: "pointer-events: all;",
            }));

            if (group.shielded && group.drainMode === "gnd") {
                const startX = vis.axis === "H" ? vis.cx : vis.x + vis.width;
                const startY = vis.axis === "H" ? vis.y + vis.height : vis.cy;
                const endX = vis.axis === "H" ? startX : startX + 16;
                const endY = vis.axis === "H" ? startY + 14 : startY;
                g.appendChild(svgEl("line", {
                    class: "cad-wire-group-drain",
                    x1: startX.toFixed(1), y1: startY.toFixed(1),
                    x2: endX.toFixed(1), y2: endY.toFixed(1),
                }));
                if (vis.axis !== "H") {
                    g.appendChild(svgEl("line", {
                        class: "cad-wire-group-drain",
                        x1: endX.toFixed(1), y1: endY.toFixed(1),
                        x2: endX.toFixed(1), y2: (endY + 10).toFixed(1),
                    }));
                }
                const gx = endX;
                const gy = vis.axis === "H" ? endY : endY + 10;
                g.appendChild(svgEl("line", { class: "cad-wire-group-gnd", x1: (gx - 7).toFixed(1), y1: gy.toFixed(1), x2: (gx + 7).toFixed(1), y2: gy.toFixed(1) }));
                g.appendChild(svgEl("line", { class: "cad-wire-group-gnd", x1: (gx - 4.5).toFixed(1), y1: (gy + 3.2).toFixed(1), x2: (gx + 4.5).toFixed(1), y2: (gy + 3.2).toFixed(1) }));
                g.appendChild(svgEl("line", { class: "cad-wire-group-gnd", x1: (gx - 2).toFixed(1), y1: (gy + 6.4).toFixed(1), x2: (gx + 2).toFixed(1), y2: (gy + 6.4).toFixed(1) }));
            } else if (group.shielded && group.drainMode === "label" && group.drainNote) {
                const sx = vis.axis === "H" ? vis.cx : vis.x + vis.width;
                const sy = vis.axis === "H" ? vis.y + vis.height : vis.cy;
                const ex = vis.axis === "H" ? sx : sx + 14;
                const ey = vis.axis === "H" ? sy + 12 : sy;
                g.appendChild(svgEl("line", {
                    class: "cad-wire-group-drain",
                    x1: sx.toFixed(1), y1: sy.toFixed(1),
                    x2: ex.toFixed(1), y2: ey.toFixed(1),
                }));
                const txt = group.drainNote.slice(0, 26);
                const bw = Math.max(36, txt.length * 5.0 + 10);
                const bx = vis.axis === "H" ? ex - bw / 2 : ex;
                const by = vis.axis === "H" ? ey : ey - 7;
                g.appendChild(svgEl("rect", {
                    class: "cad-wire-group-badge-bg",
                    x: bx.toFixed(1), y: by.toFixed(1), width: bw.toFixed(1), height: 14, rx: 3,
                }));
                g.appendChild(svgEl("text", {
                    class: "cad-wire-group-badge-txt",
                    x: (bx + bw / 2).toFixed(1), y: (by + 10).toFixed(1), "text-anchor": "middle",
                }, [document.createTextNode(txt)]));
            }

            if (group.showLabel === true) {
                const baseLbl = formatWireGroupDefaultName(group);
                const prefix = group.shielded ? "🛡 " : "";
                const suffix = group.twisted ? " · TP" : "";
                const badgeText = `${prefix}${baseLbl}${suffix}`;
                const badgeW = Math.max(44, badgeText.length * 5.1 + 12);
                const badgeH = 14;
                const badgeX = vis.cx - badgeW / 2;
                const badgeY = vis.y - badgeH - 4;
                g.appendChild(svgEl("rect", {
                    class: "cad-wire-group-badge-bg",
                    x: badgeX.toFixed(1),
                    y: badgeY.toFixed(1),
                    width: badgeW.toFixed(1),
                    height: badgeH,
                    rx: 3.5,
                }));
                g.appendChild(svgEl("text", {
                    class: "cad-wire-group-badge-txt",
                    x: vis.cx.toFixed(1),
                    y: (badgeY + 10).toFixed(1),
                    "text-anchor": "middle",
                }, [document.createTextNode(badgeText)]));
            }

            nodes.push(g);
        }
        layer.replaceChildren(...nodes);
    }

    function populateWireSegHandles(segGroup, wire, cleanPts) {
        if (!segGroup) return;
        const nodes = [];
        if (cleanPts) {
            for (let i = 0; i < cleanPts.length - 1; i++) {
                const p0 = cleanPts[i];
                const p1 = cleanPts[i + 1];
                if (Math.hypot(p1.x - p0.x, p1.y - p0.y) < 18) continue;
                const mx = (p0.x + p1.x) / 2;
                const my = (p0.y + p1.y) / 2;
                const isVert = Math.abs(p1.y - p0.y) > Math.abs(p1.x - p0.x);
                const hw = isVert ? 8 : 18;
                const hh = isVert ? 18 : 8;
                nodes.push(svgEl("rect", {
                    class: `cad-seg-handle ${isVert ? "seg-v" : "seg-h"}`,
                    x: (mx - hw / 2).toFixed(1),
                    y: (my - hh / 2).toFixed(1),
                    width: hw,
                    height: hh,
                    rx: 4,
                    "data-seg-wire-id": wire.id,
                    "data-seg-idx": i,
                    "data-seg-vertical": isVert ? "1" : "0",
                    title: "Drag to reposition wire segment",
                }));
            }
        }
        segGroup.replaceChildren(...nodes);
    }

    function populateWireWaypointHandles(wpGroup, wire, cleanPts) {
        if (!wpGroup) return;
        const cornerPts = cleanPts && cleanPts.length > 2 ? cleanPts.slice(1, -1) : [];
        const nodes = cornerPts.map((wp, idx) =>
            svgEl("circle", {
                class: "cad-waypoint-handle",
                cx: wp.x, cy: wp.y, r: 5.5,
                "data-wire-id": wire.id,
                "data-wp-idx": idx,
                title: "Drag to adjust bend · Right-click to remove",
            })
        );
        wpGroup.replaceChildren(...nodes);
    }

    function computeBoxLabelRects(page) {
        return (page.boxes || []).map((b) => ({
            left: b.x - 4,
            right: b.x + b.width + 4,
            top: b.y - 4,
            bottom: b.y + b.height + 4,
        }));
    }

    function applyWireGeomToDom(page, wire, dom, geom, boxRects) {
        dom.hit.setAttribute("d", geom.d);
        dom.base.setAttribute("d", geom.d);
        dom.halo.setAttribute("d", geom.d);
        if (dom.sepHalo) dom.sepHalo.setAttribute("d", geom.d);
        if (dom.casing) dom.casing.setAttribute("d", geom.d);
        if (dom.stripe) dom.stripe.setAttribute("d", geom.d);
        if (dom.braid) dom.braid.setAttribute("d", geom.d);
        dom.cleanPts = geom.cleanPts || null;
        const desiredW = dom.pillW || 60;
        const ph = dom.pillH || 14;
        const placement = computeWireLabelPlacement(geom, desiredW, ph, null, boxRects);
        dom.labelPos = { x: placement.x, y: placement.y };
        if (dom.labelGroup) {
            dom.labelGroup.style.visibility = placement.hidden ? "hidden" : "";
            dom.labelGroup.style.pointerEvents = placement.hidden ? "none" : "";
        }
        if (!placement.hidden && dom.labelRect && dom.labelText) {
            let lw = desiredW;
            let txt = computeCompactWireLabel(page, wire, Math.max(10, Math.floor((desiredW - 12) / 5.5)));
            if (placement.width < desiredW) {
                const fitChars = Math.max(3, Math.floor((placement.width - 10) / 5.5));
                txt = computeCompactWireLabel(page, wire, fitChars);
                lw = Math.min(placement.width, Math.max(24, txt.length * 5.5 + 10));
            }
            dom.labelText.textContent = txt;
            dom.labelRect.setAttribute("width", lw);
            dom.labelRect.setAttribute("x", (placement.x - lw / 2).toFixed(1));
            dom.labelRect.setAttribute("y", (placement.y - ph / 2).toFixed(1));
            dom.labelText.setAttribute("x", placement.x.toFixed(1));
            dom.labelText.setAttribute("y", (placement.y + 3).toFixed(1));
        }
    }

    function updateSingleWireFast(page, wire, cachedBoxRects = null) {
        if (!page || !wire) return;
        const dom = state.wireDomMap.get(wire.id);
        const geom = computeWireGeometry(page, wire);
        if (!dom || !geom) return;
        const boxRects = cachedBoxRects || computeBoxLabelRects(page);
        applyWireGeomToDom(page, wire, dom, geom, boxRects);

        if (dom.group && state.selection?.type === "wire" && state.selection.id === wire.id && canEdit()) {
            if (geom.cleanPts) {
                if (!dom.segGroup) {
                    dom.segGroup = svgEl("g");
                    dom.group.appendChild(dom.segGroup);
                }
                populateWireSegHandles(dom.segGroup, wire, geom.cleanPts);
            } else if (dom.segGroup) {
                dom.segGroup.replaceChildren();
            }
            if (wire.waypoints && wire.waypoints.length > 0) {
                if (!dom.wpGroup) {
                    dom.wpGroup = svgEl("g");
                    dom.group.appendChild(dom.wpGroup);
                }
                populateWireWaypointHandles(dom.wpGroup, wire, geom.cleanPts);
            } else if (dom.wpGroup) {
                dom.wpGroup.replaceChildren();
            }
        }
        if (getWireGroupForWire(page, wire.id)) {
            renderWireGroupsLayer(page);
        }
    }

    function updateConnectedWiresFast(page, filterFn) {
        recomputePagePinIndex(page);
        const boxRects = computeBoxLabelRects(page);
        for (const wire of page.wires || []) {
            const dom = state.wireDomMap.get(wire.id);
            const geom = computeWireGeometry(page, wire);
            if (!dom || !geom) continue;
            if (!filterFn(wire) && dom.base && dom.base.getAttribute("d") === geom.d) continue;
            applyWireGeomToDom(page, wire, dom, geom, boxRects);
        }
        if ((page.wireGroups || []).length > 0) {
            renderWireGroupsLayer(page);
        }
    }

    function renderOverlayLayer() {
        const layer = document.getElementById("overlayLayer");
        if (!layer) return;
        layer.replaceChildren();
    }

    // =========================================================================
    // AVIONICS PARTS LIBRARY & PROJECT SETTINGS (v3.0)
    // =========================================================================
    function getAvailableAvionicsSystems() {
        if (Array.isArray(state.avionicsLibrary.systems) && state.avionicsLibrary.systems.length > 0) {
            return state.avionicsLibrary.systems;
        }
        return Array.isArray(state.catalog?.avionicsSystems) ? state.catalog.avionicsSystems : [];
    }

    function getProjectSystems() {
        const raw = state.project?.settings?.systems;
        if (!Array.isArray(raw)) return [];
        const seen = new Set();
        const out = [];
        for (const item of raw) {
            const id = String(item || "").trim();
            if (id && !seen.has(id)) {
                seen.add(id);
                out.push(id);
            }
        }
        return out;
    }

    function ensureProjectSettings() {
        if (!state.project) return { systems: [] };
        if (!state.project.settings || typeof state.project.settings !== "object") {
            state.project.settings = { systems: [] };
        }
        if (!Array.isArray(state.project.settings.systems)) {
            state.project.settings.systems = [];
        }
        return state.project.settings;
    }

    function syncProjectSettingsBadge() {
        const btn = document.getElementById("projectSettingsBtn");
        const badge = document.getElementById("projectSettingsBadge");
        const activeIds = getProjectSystems();
        const allSys = getAvailableAvionicsSystems();
        const byId = new Map(allSys.map((s) => [s.id, s]));
        if (btn) {
            btn.classList.toggle("has-systems", activeIds.length > 0);
            if (activeIds.length > 0) {
                const names = activeIds.map((id) => byId.get(id)?.shortName || byId.get(id)?.name || id);
                btn.title = `Project Settings — Active Systems: ${names.join(", ")}`;
            } else {
                btn.title = "Project Settings — Select Avionics Systems";
            }
        }
        if (badge) {
            badge.textContent = String(activeIds.length);
            badge.hidden = activeIds.length === 0;
        }
    }

    let avionicsLibraryFetchPromise = null;

    async function fetchAvionicsLibrary({ force = false } = {}) {
        if (state.avionicsLibrary.loaded && !force) {
            return state.avionicsLibrary;
        }
        if (avionicsLibraryFetchPromise && !force) {
            return avionicsLibraryFetchPromise;
        }
        state.avionicsLibrary.loading = true;
        state.avionicsLibrary.error = "";
        avionicsLibraryFetchPromise = (async () => {
            try {
                const resp = await fetch("/api/library");
                if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                const data = await resp.json();
                state.avionicsLibrary.systems = Array.isArray(data.systems) ? data.systems : getAvailableAvionicsSystems();
                const comps = Array.isArray(data.components) ? data.components : [];
                state.avionicsLibrary.allComponents = comps;
                state.avionicsLibrary.componentsById.clear();
                for (const c of comps) {
                    if (c && c.id) state.avionicsLibrary.componentsById.set(c.id, c);
                }
                state.avionicsLibrary.loaded = true;
                state.avionicsLibrary.error = "";
            } catch (err) {
                console.error("Failed to load avionics library:", err);
                state.avionicsLibrary.error = err?.message || "Failed to load avionics library";
            } finally {
                state.avionicsLibrary.loading = false;
                avionicsLibraryFetchPromise = null;
                syncProjectSettingsBadge();
                renderAvionicsLibraryPalette();
                renderNewProjectSystemsChips();
                const settingsModal = document.getElementById("projectSettingsModal");
                if (settingsModal && !settingsModal.hidden) renderProjectSettingsModalBody();
                const browserModal = document.getElementById("avionicsBrowserModal");
                if (browserModal && !browserModal.hidden) renderAvionicsBrowserModal();
            }
            return state.avionicsLibrary;
        })();
        return avionicsLibraryFetchPromise;
    }

    function makeColorSwatchBackground(colorHex, stripeHex) {
        const c = normalizeHexColor(colorHex);
        if (!c) return "";
        const s = normalizeHexColor(stripeHex);
        return s ? `repeating-linear-gradient(135deg, ${c} 0 4px, ${s} 4px 7px)` : c;
    }

    function buildColorDescriptorNode(pin, { emptyText = "—" } = {}) {
        const color = normalizeHexColor(pin?.color);
        if (!color) {
            return domEl("span", { className: "cad-comp-color-none", textContent: emptyText });
        }
        const stripe = normalizeHexColor(pin?.stripeColor);
        const label = formatPinColorSummary(pin) || color;
        return domEl("span", { className: "cad-color-descriptor", title: label }, [
            domEl("span", {
                className: "cad-color-swatch-chip",
                style: { background: makeColorSwatchBackground(color, stripe) },
            }),
            domEl("span", { textContent: label }),
        ]);
    }

    function scoreAvionicsComponentQuery(comp, sys, query) {
        const rawQuery = String(query || "").trim().toLowerCase();
        if (!rawQuery) return 0;
        const terms = rawQuery.split(/\s+/).filter(Boolean);
        if (terms.length === 0) return 0;

        const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const wordBoundaryRe = new RegExp(`(^|[^a-z0-9])${escapeRe(rawQuery)}($|[^a-z0-9])`, "i");
        const tokenMatchesIdentity = (str, tok) => {
            if (tok.length <= 2) {
                return new RegExp(`(^|[^a-z0-9])${escapeRe(tok)}($|[^a-z0-9])`, "i").test(str);
            }
            return str.includes(tok);
        };

        const nameStr = `${comp.name || ""} ${comp.shortName || ""}`.toLowerCase();
        if (nameStr.includes(rawQuery)) {
            return wordBoundaryRe.test(nameStr) ? 1100 : 1000;
        }

        const brandStr = getComponentBrand(comp, sys).toLowerCase();
        const idBrandStr = `${nameStr} ${brandStr} ${comp.id || ""}`.toLowerCase();
        if (terms.every((t) => tokenMatchesIdentity(idBrandStr, t))) {
            return wordBoundaryRe.test(idBrandStr) ? 950 : 850;
        }

        const identityStr = `${idBrandStr} ${comp.subtitle || ""} ${comp.category || ""} ${comp.systemName || ""} ${comp.systemShortName || ""}`.toLowerCase();
        if (terms.every((t) => tokenMatchesIdentity(identityStr, t))) {
            return 700;
        }

        const connPinParts = [];
        const notesParts = [comp.description, comp.manualRef];
        for (const conn of comp.connectors || []) {
            connPinParts.push(conn.label, conn.shortName, conn.partNumber);
            if (conn.notes) notesParts.push(conn.notes);
            for (const pin of conn.pins || []) {
                connPinParts.push(pin.number, pin.label, pin.colorName);
                if (pin.notes) notesParts.push(pin.notes);
            }
        }
        const connPinStr = connPinParts.filter(Boolean).join(" ").toLowerCase();
        if (terms.every((t) => connPinStr.includes(t))) {
            return 400;
        }

        const fullHaystack = `${identityStr} ${connPinStr} ${notesParts.filter(Boolean).join(" ").toLowerCase()}`;
        if (terms.every((t) => fullHaystack.includes(t))) {
            return 150;
        }
        return 0;
    }

    function filterAvionicsComponents({ query = "", systemIds = null, brand = null, sysById = null, includeSecondary = true, category = "all", scoresOut = null } = {}) {
        const all = state.avionicsLibrary.allComponents || [];
        const sysSet = Array.isArray(systemIds) ? new Set(systemIds) : null;
        const brandFilter = brand && brand !== "all" && brand !== "active" ? brand : null;
        const rawQuery = String(query || "").trim();

        const prefiltered = all.filter((comp) => {
            if (sysSet && !sysSet.has(comp.systemId)) return false;
            if (brandFilter) {
                const sys = sysById ? sysById.get(comp.systemId) : null;
                if (getComponentBrand(comp, sys) !== brandFilter) return false;
            }
            if (!includeSecondary && !comp.isMain) return false;
            if (category && category !== "all" && comp.category !== category) return false;
            return true;
        });

        if (!rawQuery) return prefiltered;

        const scored = [];
        let hasDirectMatch = false;
        for (const comp of prefiltered) {
            const sys = sysById ? sysById.get(comp.systemId) : null;
            const score = scoreAvionicsComponentQuery(comp, sys, rawQuery);
            if (score > 0) {
                if (score >= 700) hasDirectMatch = true;
                scored.push({ comp, score });
            }
        }

        const finalItems = hasDirectMatch
            ? scored.filter((item) => item.score >= 500)
            : scored;

        finalItems.sort((a, b) => (b.score - a.score) || naturalCompare(a.comp.name, b.comp.name));
        if (scoresOut instanceof Map) {
            for (const item of finalItems) scoresOut.set(item.comp.id, item.score);
        }
        return finalItems.map((item) => item.comp);
    }

    function componentHasWireColors(comp) {
        return (comp?.connectors || []).some((cn) =>
            (cn.pins || []).some((p) => Boolean(normalizeHexColor(p.color)))
        );
    }

    function buildAvionicsPaletteItemRow(comp, { showSystemBadge = false } = {}) {
        const connCount = comp.connectorCount ?? (comp.connectors?.length || 0);
        const pinCount = comp.pinCount ?? (comp.connectors || []).reduce((s, c) => s + (c.pins?.length || 0), 0);
        const hasColors = componentHasWireColors(comp);
        const sysLabel = comp.systemName || comp.systemShortName || comp.systemId || "";
        const tooltipParts = [
            comp.name,
            sysLabel ? `System: ${sysLabel}` : "",
            comp.subtitle || "",
            `${connCount} connector${connCount === 1 ? "" : "s"} · ${pinCount} pins`,
            hasColors ? "Includes wire harness colors" : "",
            "Click to place complete box on canvas",
        ].filter(Boolean);

        return domEl("div", { className: "cad-avionics-item-row" }, [
            domEl(
                "button",
                {
                    type: "button",
                    className: "cad-avionics-item-btn",
                    style: { borderLeftColor: normalizeHexColor(comp.color) || normalizeHexColor(comp.systemColor) || "#0284c7" },
                    title: tooltipParts.join("\n"),
                    onClick: () => placeAvionicsComponentOnCanvas(comp),
                },
                [
                    domEl("div", { className: "cad-avionics-item-top" }, [
                        domEl("span", { className: "cad-avionics-item-name", textContent: comp.shortName || comp.name }),
                        domEl("span", { className: "cad-conn-pins-pill", textContent: `${connCount}c · ${pinCount}p` }),
                    ]),
                    domEl("div", { className: "cad-avionics-item-sub" }, [
                        showSystemBadge
                            ? domEl("span", { className: "cad-sys-pill-tag" }, [
                                  domEl("span", {
                                      className: "cad-sys-pill-dot",
                                      style: { backgroundColor: normalizeHexColor(comp.systemColor) || "#0284c7" },
                                  }),
                                  domEl("span", { textContent: comp.systemShortName || comp.systemName || comp.systemId }),
                              ])
                            : null,
                        domEl("span", {
                            className: "cad-avionics-item-sub-text",
                            textContent: comp.subtitle || comp.category || "",
                        }),
                    ].filter(Boolean)),
                ]
            ),
            domEl("button", {
                type: "button",
                className: "cad-avionics-preview-btn",
                title: `Inspect ${comp.name} connectors & pinout`,
                "aria-label": `Inspect ${comp.name} pinout`,
                textContent: "👁",
                onClick: (e) => {
                    e.stopPropagation();
                    openAvionicsBrowserModal({ componentId: comp.id });
                },
            }),
        ]);
    }

    const SINGLE_BRAND_SYSTEM_NAMES = {
        "dynon-hdx": "Dynon Avionics",
        "garmin-g3x": "Garmin",
        "garmin-axis": "Garmin",
        "garmin-g5": "Garmin",
        "grt-avionics": "GRT Avionics",
        "afs-efis": "Advanced Flight Systems",
        "afs-acm": "Advanced Flight Systems",
        "mgl-iefis": "MGL Avionics",
        "kanardia": "Kanardia",
        "vertical-power": "Vertical Power",
        "uavionix": "uAvionix",
        "trig-avionics": "Trig Avionics",
        "ps-engineering": "PS Engineering",
    };

    function getComponentBrand(comp, sys = null) {
        const id = String(comp?.id || "").toLowerCase();
        const sysId = String(comp?.systemId || "").toLowerCase();
        // Multi-brand & cross-brand prefix rules first
        if (id.startsWith("acc-tcw-")) return "TCW Technologies";
        if (id.startsWith("acc-aerocruze-")) return "BendixKing / TruTrak";
        if (id.startsWith("acc-ei-")) return "Electronics International";
        if (id.startsWith("acc-icom-")) return "Icom";
        if (id.startsWith("acc-bc-") || id.startsWith("pt-bc-")) return "B&C Specialty Products";
        if (id.startsWith("acc-aeroleds-")) return "AeroLEDs";
        if (id.startsWith("acc-aveo-")) return "Aveo Engineering";
        if (id.startsWith("nav-ifd")) return "Avidyne";
        if (id.startsWith("nav-md302-")) return "Mid-Continent";
        if (id.startsWith("nav-")) return "Garmin";
        if (id.startsWith("ign-emag-")) return "E-MAG Air";
        if (id.startsWith("ign-sds-")) return "Simple Digital Systems (SDS)";
        if (id.startsWith("ign-surefly-")) return "SureFly";
        if (id.startsWith("ign-lse-")) return "Light Speed Engineering";
        if (id.startsWith("ign-electroair-")) return "Electroair";
        if (id.startsWith("pt-earthx-")) return "EarthX";
        if (id.startsWith("pt-pp-")) return "Plane-Power";
        if (id.startsWith("pt-ra-") || id.startsWith("vp-ray-allen-")) return "Ray Allen Company";
        if (id.startsWith("elt-ack-")) return "ACK Technologies";
        if (id.startsWith("elt-artex-")) return "Artex (ACR)";
        if (id.startsWith("elt-kannad-")) return "Kannad (Orolia)";
        if (SINGLE_BRAND_SYSTEM_NAMES[sysId]) return SINGLE_BRAND_SYSTEM_NAMES[sysId];
        return sys?.manufacturer || comp?.systemShortName || comp?.systemName || comp?.systemId || "Other";
    }

    function naturalCompare(a, b) {
        return String(a || "").localeCompare(String(b || ""), undefined, {
            numeric: true,
            sensitivity: "base",
        });
    }

    function compareCategoryLabels(a, b) {
        const oa = BATCH_CATEGORY_ORDER[a] ?? 50;
        const ob = BATCH_CATEGORY_ORDER[b] ?? 50;
        if (oa !== ob) return oa - ob;
        return naturalCompare(a, b);
    }

    function groupAvionicsComponents(comps, mode, sysById, { sortBy = "name", scores = null } = {}) {
        const map = new Map();
        for (const comp of comps || []) {
            const key = mode === "category"
                ? (comp.category || "Other")
                : getComponentBrand(comp, sysById.get(comp.systemId));
            if (!map.has(key)) map.set(key, []);
            map.get(key).push(comp);
        }
        const useScores = scores instanceof Map && scores.size > 0;
        const baseItemCompare = sortBy === "shortName"
            ? (a, b) => naturalCompare(a.shortName || a.name, b.shortName || b.name) || naturalCompare(a.name, b.name) || naturalCompare(a.id, b.id)
            : (a, b) => naturalCompare(a.name, b.name) || naturalCompare(a.id, b.id);
        const itemCompare = useScores
            ? (a, b) => ((scores.get(b.id) || 0) - (scores.get(a.id) || 0)) || baseItemCompare(a, b)
            : baseItemCompare;

        const maxScoreForGroup = (key) => {
            let best = 0;
            for (const c of map.get(key) || []) {
                const sc = scores.get(c.id) || 0;
                if (sc > best) best = sc;
            }
            return best;
        };

        const baseKeyCompare = (a, b) =>
            mode === "category" ? compareCategoryLabels(a, b) : naturalCompare(a, b);
        const keys = Array.from(map.keys()).sort((a, b) =>
            useScores
                ? (maxScoreForGroup(b) - maxScoreForGroup(a)) || baseKeyCompare(a, b)
                : baseKeyCompare(a, b)
        );
        return keys.map((title) => ({
            title,
            comps: map.get(title).slice().sort(itemCompare),
        }));
    }

    function syncGroupToggleButtons(containerId, attrName, activeValue) {
        const wrap = document.getElementById(containerId);
        if (!wrap) return;
        wrap.querySelectorAll("button").forEach((btn) => {
            const val = btn.getAttribute(attrName);
            const isAct = val === activeValue;
            btn.classList.toggle("active", isAct);
            btn.setAttribute("aria-pressed", String(isAct));
        });
    }

    function renderAvionicsLibraryPalette() {
        const listEl = document.getElementById("avionicsLibraryList");
        const badgesEl = document.getElementById("activeSystemsBadges");
        const groupBarEl = document.getElementById("paletteGroupBar");
        if (!listEl) return;

        syncProjectSettingsBadge();
        const paletteGroupMode = state.avionicsLibrary.paletteGroupBy === "category" ? "category" : "brand";
        syncGroupToggleButtons("paletteGroupByToggle", "data-palette-group", paletteGroupMode);

        const activeIds = getProjectSystems();
        const allSystems = getAvailableAvionicsSystems();
        const sysById = new Map(allSystems.map((s) => [s.id, s]));

        if (badgesEl) {
            if (activeIds.length > 0) {
                badgesEl.hidden = false;
                badgesEl.replaceChildren(
                    ...activeIds.map((id) => {
                        const sys = sysById.get(id);
                        return domEl(
                            "span",
                            {
                                className: "cad-sys-pill",
                                title: sys ? `${sys.name} (${sys.manufacturer})` : id,
                            },
                            [
                                domEl("span", {
                                    className: "cad-sys-pill-dot",
                                    style: { backgroundColor: normalizeHexColor(sys?.color) || "#0284c7" },
                                }),
                                domEl("span", { textContent: sys?.shortName || sys?.name || id }),
                            ]
                        );
                    })
                );
            } else {
                badgesEl.hidden = true;
                badgesEl.replaceChildren();
            }
        }

        const query = (state.avionicsLibrary.searchQuery || "").trim();

        if (!state.avionicsLibrary.loaded) {
            if (groupBarEl) groupBarEl.hidden = true;
            if (state.avionicsLibrary.loading) {
                listEl.replaceChildren(
                    domEl("p", { className: "cad-micro-note", style: { margin: 0 }, textContent: "Loading avionics parts library…" })
                );
                return;
            }
            if (state.avionicsLibrary.error) {
                listEl.replaceChildren(
                    domEl("div", { className: "cad-library-empty-card" }, [
                        domEl("div", { className: "cad-library-empty-title", textContent: "Could not load avionics library." }),
                        domEl("button", {
                            type: "button",
                            className: "cad-btn cad-btn-sm",
                            textContent: "↻ Retry",
                            onClick: () => fetchAvionicsLibrary({ force: true }),
                        }),
                    ])
                );
                return;
            }
        }

        // Case 1: User typed a search query — search across ALL systems (selected + unselected, main + secondary)
        if (query) {
            const searchScores = new Map();
            const matches = filterAvionicsComponents({ query, systemIds: null, includeSecondary: true, sysById, scoresOut: searchScores });
            if (groupBarEl) groupBarEl.hidden = matches.length === 0;
            if (matches.length === 0) {
                listEl.replaceChildren(
                    domEl("p", {
                        className: "cad-micro-note",
                        style: { margin: "0.25rem 0" },
                        textContent: `No avionics components match "${query}".`,
                    })
                );
                return;
            }
            const activeSet = new Set(activeIds);
            const sorted = matches.slice().sort((a, b) => {
                const sd = (searchScores.get(b.id) || 0) - (searchScores.get(a.id) || 0);
                if (sd !== 0) return sd;
                const aIn = activeSet.has(a.systemId) ? 0 : 1;
                const bIn = activeSet.has(b.systemId) ? 0 : 1;
                if (aIn !== bIn) return aIn - bIn;
                return naturalCompare(a.shortName || a.name, b.shortName || b.name);
            });
            const grouped = groupAvionicsComponents(sorted.slice(0, 80), paletteGroupMode, sysById, { sortBy: "shortName", scores: searchScores });
            const searchNodes = [];
            for (const grp of grouped) {
                searchNodes.push(
                    domEl("div", { className: "cad-avionics-group-hdr" }, [
                        domEl("span", { textContent: grp.title }),
                        domEl("span", { textContent: String(grp.comps.length) }),
                    ])
                );
                for (const comp of grp.comps) {
                    searchNodes.push(buildAvionicsPaletteItemRow(comp, { showSystemBadge: true }));
                }
            }
            listEl.replaceChildren(...searchNodes);
            return;
        }

        // Case 2: No active systems selected — show clean prompt card
        if (activeIds.length === 0) {
            if (groupBarEl) groupBarEl.hidden = true;
            listEl.replaceChildren(
                domEl("div", { className: "cad-library-empty-card" }, [
                    domEl("div", {
                        className: "cad-library-empty-title",
                        textContent: "Select your avionics system(s) in Project Settings to load pre-built boxes & pinouts.",
                    }),
                    domEl("button", {
                        type: "button",
                        className: "cad-btn cad-btn-sm cad-btn-primary",
                        textContent: "⚙️ Choose Avionics Systems",
                        onClick: openProjectSettingsModal,
                    }),
                    domEl("p", {
                        className: "cad-micro-note",
                        style: { margin: 0 },
                        textContent: "Or type above to search across all systems anytime.",
                    }),
                ])
            );
            return;
        }

        // Case 3: Systems selected — show Main components, plus toggle for secondary components
        const allInSelected = filterAvionicsComponents({ systemIds: activeIds, includeSecondary: true });
        const mainComponents = allInSelected.filter((c) => c.isMain);
        const secondaryComponents = allInSelected.filter((c) => !c.isMain);
        const visibleComponents = state.avionicsLibrary.showSecondary ? allInSelected : mainComponents;

        if (allInSelected.length === 0) {
            if (groupBarEl) groupBarEl.hidden = true;
            listEl.replaceChildren(
                domEl("p", {
                    className: "cad-micro-note",
                    style: { margin: 0 },
                    textContent: "No components found for the selected system(s).",
                })
            );
            return;
        }

        if (groupBarEl) groupBarEl.hidden = false;
        const nodes = [];
        const grouped = groupAvionicsComponents(visibleComponents, paletteGroupMode, sysById, { sortBy: "shortName" });
        for (const grp of grouped) {
            nodes.push(
                domEl("div", { className: "cad-avionics-group-hdr" }, [
                    domEl("span", { textContent: grp.title }),
                    domEl("span", { textContent: String(grp.comps.length) }),
                ])
            );
            for (const comp of grp.comps) {
                nodes.push(buildAvionicsPaletteItemRow(comp, { showSystemBadge: activeIds.length > 1 }));
            }
        }

        if (secondaryComponents.length > 0) {
            nodes.push(
                domEl("button", {
                    type: "button",
                    id: "toggleSecondaryComponentsBtn",
                    className: "cad-btn cad-btn-sm cad-library-toggle-btn",
                    textContent: state.avionicsLibrary.showSecondary
                        ? `▾ Hide ${secondaryComponents.length} secondary accessories`
                        : `▸ Show all ${allInSelected.length} components (+${secondaryComponents.length} more)`,
                    onClick: () => {
                        state.avionicsLibrary.showSecondary = !state.avionicsLibrary.showSecondary;
                        renderAvionicsLibraryPalette();
                    },
                })
            );
        }

        listEl.replaceChildren(...nodes);
    }

    function buildCanvasConnectorFromLibrary(libConn, offset = 0.5) {
        const validSides = new Set(["top", "bottom", "left", "right"]);
        const validLayouts = new Set(["single", "dual-dsub", "dual-grid", "triple-dsub", "circular"]);
        const side = validSides.has(libConn?.side) ? libConn.side : "bottom";
        const layout = validLayouts.has(libConn?.layout) ? libConn.layout : "single";
        const pins = (libConn?.pins || []).map((p, idx) => {
            const color = normalizeHexColor(p.color);
            const stripeColor = color ? normalizeHexColor(p.stripeColor) : "";
            const colorName = (p.colorName || "").trim() || (color ? formatPinColorSummary({ color, stripeColor }) : "");
            return {
                id: uid("pin"),
                number: String(p.number ?? idx + 1),
                label: p.label || "",
                awg: p.awg || "",
                breaker: p.breaker || "",
                notes: p.notes || "",
                color,
                stripeColor,
                colorName,
            };
        });
        return {
            id: uid("conn"),
            libraryConnectorId: libConn?.id || "",
            label: libConn?.label || libConn?.shortName || "Connector",
            presetId: libConn?.presetId || "custom",
            side,
            offset,
            layout,
            orientation: normalizeConnOrientation(libConn?.orientation),
            gender: normalizeConnGender(libConn?.gender),
            partNumber: libConn?.partNumber || "",
            notes: libConn?.notes || "",
            hideWireLabels: false,
            pins: pins.length > 0 ? pins : makePinsArray(1),
        };
    }

    function buildAvionicsBoxFromLibrary(comp) {
        const rawConns = Array.isArray(comp?.connectors) ? comp.connectors : [];
        const sideBuckets = { top: [], bottom: [], left: [], right: [] };
        rawConns.forEach((c, idx) => {
            const s = sideBuckets[c?.side] ? c.side : "bottom";
            sideBuckets[s].push({ c, idx });
        });

        const builtConns = new Array(rawConns.length);
        for (const items of Object.values(sideBuckets)) {
            items.forEach(({ c, idx }, sideIdx) => {
                const offset = Number(((sideIdx + 1) / (items.length + 1)).toFixed(3));
                builtConns[idx] = buildCanvasConnectorFromLibrary(c, offset);
            });
        }

        const box = {
            id: uid("box"),
            label: comp.shortName || comp.name || "Avionics Unit",
            subtitle: comp.subtitle || "",
            x: 80,
            y: 80,
            width: 220,
            height: 120,
            color: normalizeHexColor(comp.color) || normalizeHexColor(comp.systemColor) || "#1d4ed8",
            libraryComponentId: comp.id,
            librarySystemId: comp.systemId || "",
            connectors: builtConns.filter(Boolean),
        };
        ensureBoxFitsConnectors(box);
        return box;
    }

    function findCleanGridBoxPosition(page, box) {
        const boxes = page?.boxes || [];
        const margin = 44;
        const gapX = 110;
        const gapY = 90;
        const overlapsAny = (cx, cy) =>
            boxes.some(
                (other) =>
                    cx < other.x + other.width + margin &&
                    cx + box.width + margin > other.x &&
                    cy < other.y + other.height + margin &&
                    cy + box.height + margin > other.y
            );

        const c = centerWorldCoords();
        const centeredX = snap(c.x - box.width / 2);
        const centeredY = snap(c.y - box.height / 2);
        if (boxes.length === 0 || !overlapsAny(centeredX, centeredY)) {
            return { x: centeredX, y: centeredY };
        }

        // Build clean row-major placement alongside existing boxes
        const originX = snap(Math.min(...boxes.map((b) => b.x)));
        const originY = snap(Math.min(...boxes.map((b) => b.y)));
        const maxRowW = Math.max(1550, box.width * 3 + gapX * 2);

        // Cluster existing boxes into horizontal bands (rows) sorted top-to-bottom
        const sortedByY = boxes.slice().sort((a, b) => (a.y - b.y) || (a.x - b.x));
        const rows = [];
        for (const b of sortedByY) {
            const lastRow = rows[rows.length - 1];
            if (lastRow && b.y < lastRow.maxBottom - 20) {
                lastRow.boxes.push(b);
                lastRow.maxRight = Math.max(lastRow.maxRight, b.x + b.width);
                lastRow.maxBottom = Math.max(lastRow.maxBottom, b.y + b.height);
            } else {
                rows.push({
                    topY: b.y,
                    maxRight: b.x + b.width,
                    maxBottom: b.y + b.height,
                    boxes: [b],
                });
            }
        }

        // Try placing to the right of existing rows (preferring the last row first so rapid clicks build left-to-right!)
        for (let rIdx = rows.length - 1; rIdx >= 0; rIdx--) {
            const row = rows[rIdx];
            const candX = snap(row.maxRight + gapX);
            const candY = snap(row.topY);
            if (candX - originX + box.width <= maxRowW && !overlapsAny(candX, candY)) {
                return { x: candX, y: candY };
            }
        }

        // Otherwise start a fresh row cleanly below the lowest box
        const maxBottom = Math.max(...boxes.map((b) => b.y + b.height));
        const nextRowY = snap(maxBottom + gapY);
        if (!overlapsAny(originX, nextRowY)) {
            return { x: originX, y: nextRowY };
        }
        return findNonOverlappingBoxPosition(page, { ...box, x: originX, y: nextRowY });
    }

    function placeAvionicsComponentOnCanvas(comp) {
        if (!comp) return;
        if (!canEdit()) return openAuthModal();
        const page = activePage();
        if (!page) return;
        pushUndo();

        const box = buildAvionicsBoxFromLibrary(comp);
        const pos = findCleanGridBoxPosition(page, box);
        box.x = pos.x;
        box.y = pos.y;

        page.boxes.push(box);
        state.selection = { type: "box", id: box.id };
        state.multiSelectedIds.clear();
        state.expandedConnectorId = box.connectors[0]?.id || null;
        state.selectedConnector = box.connectors[0] ? { boxId: box.id, connId: box.connectors[0].id } : null;
        if (state.componentsView.open) {
            toggleComponentsView(false);
        }
        recomputePagePinIndex(page);
        renderAll();
        closeMobileDrawers();
        fitViewToContent({ maxZoom: 1.0 });
        const totalPins = box.connectors.reduce((s, cn) => s + (cn.pins?.length || 0), 0);
        const hud = document.getElementById("hoverHud");
        if (hud) {
            hud.textContent = `✈️ Placed ${box.label} (${box.connectors.length} connector${box.connectors.length === 1 ? "" : "s"}, ${totalPins} pins)`;
            hud.hidden = false;
        }
    }

    const BATCH_CATEGORY_ORDER = {
        "Display": 0,
        "Power / Distribution": 1,
        "Interface / Adapter": 2,
        "AHRS / Air Data": 3,
        "Engine Monitor": 4,
        "Engine Sensor": 5,
        "Navigation": 6,
        "Radio / Audio": 7,
        "Transponder / ADS-B": 8,
        "Autopilot": 9,
        "Ignition / EFI": 10,
        "Lighting": 11,
        "Switch / Control": 12,
        "Safety / ELT": 13,
        "Sensor / Accessory": 14,
    };

    function placeMultipleAvionicsComponentsOnCanvas(comps) {
        if (!Array.isArray(comps) || comps.length === 0) return;
        if (!canEdit()) return openAuthModal();
        const page = activePage();
        if (!page) return;
        if (comps.length === 1) {
            placeAvionicsComponentOnCanvas(comps[0]);
            return;
        }

        pushUndo();
        const ordered = comps.slice().sort((a, b) => {
            const ca = BATCH_CATEGORY_ORDER[a.category] ?? 50;
            const cb = BATCH_CATEGORY_ORDER[b.category] ?? 50;
            if (ca !== cb) return ca - cb;
            return (a.shortName || a.name || "").localeCompare(b.shortName || b.name || "");
        });

        const builtBoxes = ordered.map((comp) => buildAvionicsBoxFromLibrary(comp));
        const existing = page.boxes || [];
        const startX = existing.length > 0 ? snap(Math.min(...existing.map((b) => b.x))) : 80;
        const startY = existing.length > 0
            ? snap(Math.max(...existing.map((b) => b.y + b.height)) + 100)
            : 80;

        const cols = builtBoxes.length <= 3 ? builtBoxes.length : builtBoxes.length <= 6 ? 3 : 4;
        const gapX = 110;
        const gapY = 90;

        let curY = startY;
        for (let rStart = 0; rStart < builtBoxes.length; rStart += cols) {
            const rowBoxes = builtBoxes.slice(rStart, rStart + cols);
            let curX = startX;
            let rowMaxH = 0;
            for (const bx of rowBoxes) {
                bx.x = snap(curX);
                bx.y = snap(curY);
                curX += bx.width + gapX;
                rowMaxH = Math.max(rowMaxH, bx.height);
            }
            curY += rowMaxH + gapY;
        }

        for (const bx of builtBoxes) {
            page.boxes.push(bx);
        }
        state.selection = { type: "box", id: builtBoxes[0].id };
        state.multiSelectedIds.clear();
        state.expandedConnectorId = builtBoxes[0].connectors[0]?.id || null;
        state.selectedConnector = builtBoxes[0].connectors[0]
            ? { boxId: builtBoxes[0].id, connId: builtBoxes[0].connectors[0].id }
            : null;
        if (state.componentsView.open) {
            toggleComponentsView(false);
        }
        recomputePagePinIndex(page);
        renderAll();
        closeMobileDrawers();
        fitViewToContent({ maxZoom: 1.0 });
        const hud = document.getElementById("hoverHud");
        if (hud) {
            hud.textContent = `✈️ Placed ${builtBoxes.length} avionics components — click ⚡ Auto-Wire to connect!`;
            hud.hidden = false;
        }
    }

    function attachLibraryConnectorToSelectedBox(comp, libConn) {
        if (!libConn) return;
        if (!canEdit()) return openAuthModal();
        const page = activePage();
        if (!page) return;
        const selectedBox = state.selection && state.selection.type === "box"
            ? (page.boxes || []).find((b) => b.id === state.selection.id)
            : null;
        pushUndo();
        const newConn = buildCanvasConnectorFromLibrary(libConn, 0.5);
        if (selectedBox) {
            if (isFreeformBox(selectedBox)) {
                const slot = findFreeConnectorSlot(selectedBox, measureConnector(newConn));
                newConn.rx = slot.rx;
                newConn.ry = slot.ry;
                newConn.labelPos = "bottom";
            } else {
                const sameSide = (selectedBox.connectors || []).filter((cn) => (cn.side || "bottom") === newConn.side);
                newConn.offset = Number(((sameSide.length + 1) / (sameSide.length + 2)).toFixed(3));
            }
            selectedBox.connectors.push(newConn);
            ensureBoxFitsConnectors(selectedBox);
            state.expandedConnectorId = newConn.id;
            state.selectedConnector = { boxId: selectedBox.id, connId: newConn.id };
            recomputePagePinIndex(page);
            renderAll();
            const hud = document.getElementById("hoverHud");
            if (hud) {
                hud.textContent = `🔌 Attached ${newConn.label} (${newConn.pins.length} pins) to ${selectedBox.label}`;
                hud.hidden = false;
            }
            return;
        }
        const box = {
            id: uid("box"),
            label: comp ? `${comp.shortName || comp.name} · ${newConn.label}` : newConn.label,
            subtitle: comp?.subtitle || `${newConn.pins.length}-Pin Connector`,
            x: 80,
            y: 80,
            width: 190,
            height: 110,
            color: normalizeHexColor(comp?.color) || "#1e293b",
            connectors: [newConn],
        };
        ensureBoxFitsConnectors(box);
        const pos = findCleanGridBoxPosition(page, box);
        box.x = pos.x;
        box.y = pos.y;
        page.boxes.push(box);
        state.selection = { type: "box", id: box.id };
        state.expandedConnectorId = newConn.id;
        if (state.componentsView.open) {
            toggleComponentsView(false);
        }
        recomputePagePinIndex(page);
        renderAll();
        fitViewToContent({ maxZoom: 1.0 });
    }

    // --- Project Settings Modal ---
    function getProjectSettingsDraftSet() {
        if (!(state.avionicsLibrary.settingsDraft instanceof Set)) {
            state.avionicsLibrary.settingsDraft = new Set(getProjectSystems());
        }
        return state.avionicsLibrary.settingsDraft;
    }

    function updateProjectSettingsSummary() {
        const sumEl = document.getElementById("projectSettingsSelectionSummary");
        if (!sumEl) return;
        const draft = getProjectSettingsDraftSet();
        if (draft.size === 0) {
            sumEl.textContent = "Custom-Only Mode — no pre-built avionics system selected (you can still search all systems anytime).";
            return;
        }
        const sysById = new Map(getAvailableAvionicsSystems().map((s) => [s.id, s]));
        const names = Array.from(draft).map((id) => sysById.get(id)?.shortName || sysById.get(id)?.name || id);
        sumEl.textContent = `Active Avionics Systems (${draft.size}): ${names.join(" + ")}`;
    }

    function renderProjectSettingsModalBody() {
        const host = document.getElementById("projectSettingsSystemsHost");
        if (!host) return;
        const systems = getAvailableAvionicsSystems();
        const draftSet = getProjectSettingsDraftSet();

        if (systems.length === 0) {
            host.replaceChildren(
                domEl("p", {
                    className: "cad-micro-note",
                    textContent: state.avionicsLibrary.loading
                        ? "Loading available avionics systems…"
                        : "No avionics systems are currently available.",
                })
            );
            updateProjectSettingsSummary();
            return;
        }

        const q = (state.avionicsLibrary.settingsFilter || "").trim().toLowerCase();
        const matchesFilter = (sys) => {
            if (!q) return true;
            return [sys.name, sys.shortName, sys.manufacturer, sys.description, sys.id]
                .filter(Boolean)
                .join(" ")
                .toLowerCase()
                .includes(q);
        };

        const visibleSystems = systems.filter(matchesFilter);
        const primary = visibleSystems.filter((s) => s.category !== "supplemental");
        const supplemental = visibleSystems.filter((s) => s.category === "supplemental");

        const renderCard = (sys) =>
            domEl(
                "label",
                {
                    className: "cad-settings-sys-card",
                    style: { borderLeftColor: normalizeHexColor(sys.color) || "#0284c7" },
                    title: sys.manualTitle ? `${sys.manualTitle}${sys.manualRevision ? " · " + sys.manualRevision : ""}` : sys.name,
                },
                [
                    domEl("input", {
                        type: "checkbox",
                        className: "cad-settings-sys-cb",
                        value: sys.id,
                        "data-sys-name": sys.shortName || sys.name,
                        checked: draftSet.has(sys.id),
                        onChange: (e) => {
                            if (e.target.checked) draftSet.add(sys.id);
                            else draftSet.delete(sys.id);
                            updateProjectSettingsSummary();
                        },
                    }),
                    domEl("div", { className: "cad-settings-sys-info" }, [
                        domEl("div", { className: "cad-settings-sys-head" }, [
                            domEl("span", { className: "cad-settings-sys-name", textContent: sys.name }),
                            domEl("span", { className: "cad-settings-sys-mfg", textContent: sys.manufacturer || "" }),
                        ]),
                        domEl("div", { className: "cad-settings-sys-desc", textContent: sys.description || "" }),
                        domEl("div", { className: "cad-settings-sys-counts" }, [
                            domEl("span", {
                                className: "cad-comp-badge",
                                textContent: `${sys.mainComponentCount ?? 0} main · ${sys.componentCount ?? 0} total`,
                            }),
                            domEl("span", {
                                className: "cad-comp-badge",
                                textContent: `${sys.connectorCount ?? 0} conns`,
                            }),
                        ]),
                    ]),
                ]
            );

        const sections = [];
        if (primary.length > 0) {
            sections.push(
                domEl("div", {}, [
                    domEl("div", { className: "cad-settings-group-title", textContent: `Primary EFIS Systems (${primary.length})` }),
                    domEl("div", { className: "cad-settings-sys-grid" }, primary.map(renderCard)),
                ])
            );
        }
        if (supplemental.length > 0) {
            sections.push(
                domEl("div", {}, [
                    domEl("div", { className: "cad-settings-group-title", textContent: `Supplemental, Power & Mixed Systems (${supplemental.length})` }),
                    domEl("div", { className: "cad-settings-sys-grid" }, supplemental.map(renderCard)),
                ])
            );
        }
        if (sections.length === 0) {
            sections.push(
                domEl("p", {
                    className: "cad-micro-note",
                    style: { margin: "0.5rem 0" },
                    textContent: `No avionics systems match "${state.avionicsLibrary.settingsFilter}".`,
                })
            );
        }
        host.replaceChildren(...sections);
        updateProjectSettingsSummary();
    }

    function openProjectSettingsModal() {
        if (IS_READ_ONLY_VIEWER) return;
        const modal = document.getElementById("projectSettingsModal");
        if (!modal) return;
        state.avionicsLibrary.settingsDraft = new Set(getProjectSystems());
        state.avionicsLibrary.settingsFilter = "";
        const searchEl = document.getElementById("projectSettingsSearchInput");
        if (searchEl) searchEl.value = "";
        if (!state.avionicsLibrary.loaded && !state.avionicsLibrary.loading) {
            fetchAvionicsLibrary();
        }
        renderProjectSettingsModalBody();
        modal.hidden = false;
    }

    function closeProjectSettingsModal() {
        const modal = document.getElementById("projectSettingsModal");
        if (modal) modal.hidden = true;
        state.avionicsLibrary.settingsDraft = null;
        state.avionicsLibrary.settingsFilter = "";
    }

    function saveProjectSettingsFromModal() {
        if (!canEdit()) return openAuthModal();
        const availableOrder = getAvailableAvionicsSystems().map((s) => s.id);
        const draftSet = getProjectSettingsDraftSet();
        const selectedIds = [
            ...availableOrder.filter((id) => draftSet.has(id)),
            ...Array.from(draftSet).filter((id) => !availableOrder.includes(id)),
        ];
        pushUndo();
        const settings = ensureProjectSettings();
        settings.systems = selectedIds;
        state.avionicsLibrary.showSecondary = false;
        closeProjectSettingsModal();
        syncProjectSettingsBadge();
        renderAvionicsLibraryPalette();
        if (!state.avionicsLibrary.loaded && !state.avionicsLibrary.loading) {
            fetchAvionicsLibrary();
        }
        const hud = document.getElementById("hoverHud");
        if (hud) {
            hud.textContent = selectedIds.length > 0
                ? `⚙️ Updated project avionics systems (${selectedIds.length} active)`
                : "⚙️ Set project to Custom-Only mode";
            hud.hidden = false;
        }
    }

    // --- New Project Quick Systems Picker (in Projects Modal) ---
    function renderNewProjectSystemsChips() {
        const wrap = document.getElementById("newProjectSystemsWrap");
        const host = document.getElementById("newProjectSystemsChips");
        if (!wrap || !host) return;
        const systems = getAvailableAvionicsSystems();
        if (systems.length === 0) {
            wrap.hidden = true;
            host.replaceChildren();
            return;
        }
        wrap.hidden = false;
        const prevChecked = new Set(
            Array.from(host.querySelectorAll("input[type='checkbox']:checked")).map((cb) => cb.value)
        );
        host.replaceChildren(
            ...systems.map((sys) =>
                domEl("label", { className: "cad-sys-chip", title: sys.description || sys.name }, [
                    domEl("input", {
                        type: "checkbox",
                        className: "cad-new-proj-sys-cb",
                        value: sys.id,
                        checked: prevChecked.has(sys.id),
                    }),
                    domEl("span", {
                        className: "cad-sys-pill-dot",
                        style: { backgroundColor: normalizeHexColor(sys.color) || "#0284c7" },
                    }),
                    domEl("span", { textContent: sys.shortName || sys.name }),
                ])
            )
        );
    }

    function getSelectedNewProjectSystems() {
        return Array.from(document.querySelectorAll("#newProjectSystemsChips .cad-new-proj-sys-cb:checked"))
            .map((cb) => cb.value)
            .filter(Boolean);
    }

    function clearSelectedNewProjectSystems() {
        document.querySelectorAll("#newProjectSystemsChips .cad-new-proj-sys-cb").forEach((cb) => {
            cb.checked = false;
        });
    }

    // --- Avionics Library Browser & Pinout Inspector Modal ---
    function openAvionicsBrowserModal({ componentId = null, initialQuery = null, defaultToActive = false } = {}) {
        if (IS_READ_ONLY_VIEWER) return;
        const modal = document.getElementById("avionicsBrowserModal");
        if (!modal) return;
        const bm = state.avionicsLibrary.browserModal;
        const activeSys = getProjectSystems();
        if (typeof initialQuery === "string") bm.query = initialQuery;
        if (componentId) {
            bm.selectedComponentId = componentId;
            bm.brandFilter = "all";
            bm.categoryFilter = "all";
            bm.mainOnly = false;
            bm.query = "";
        } else if (defaultToActive) {
            const hasQuery = Boolean((bm.query || "").trim());
            bm.brandFilter = !hasQuery && activeSys.length > 0 ? "active" : "all";
            bm.categoryFilter = "all";
        }
        const searchEl = document.getElementById("browserSearchInput");
        const mainCheck = document.getElementById("browserMainOnlyCheck");
        if (searchEl) searchEl.value = bm.query || "";
        if (mainCheck) mainCheck.checked = Boolean(bm.mainOnly);
        modal.hidden = false;
        if (!state.avionicsLibrary.loaded && !state.avionicsLibrary.loading) {
            fetchAvionicsLibrary();
        }
        renderAvionicsBrowserModal();
        requestAnimationFrame(() => {
            if (!componentId) searchEl?.focus();
        });
    }

    function closeAvionicsBrowserModal() {
        const modal = document.getElementById("avionicsBrowserModal");
        if (modal) modal.hidden = true;
    }

    function renderAvionicsBrowserModal() {
        const tabsEl = document.getElementById("browserSystemTabs");
        const sysSel = document.getElementById("browserSystemSelect");
        const catSel = document.getElementById("browserCategorySelect");
        const listEl = document.getElementById("browserComponentList");
        const detailEl = document.getElementById("browserDetailPane");
        if (!tabsEl || !listEl || !detailEl) return;

        const bm = state.avionicsLibrary.browserModal;
        const groupMode = bm.groupBy === "category" ? "category" : "brand";
        syncGroupToggleButtons("browserGroupByToggle", "data-group-by", groupMode);
        const systems = getAvailableAvionicsSystems();
        const sysById = new Map(systems.map((s) => [s.id, s]));
        const activeProjectSys = getProjectSystems();
        const allComps = state.avionicsLibrary.allComponents || [];

        const brandColors = new Map();
        const brandSet = new Set();
        const catSet = new Set();
        for (const comp of allComps) {
            const brand = getComponentBrand(comp, sysById.get(comp.systemId));
            brandSet.add(brand);
            if (!brandColors.has(brand)) {
                brandColors.set(brand, normalizeHexColor(comp.color) || normalizeHexColor(comp.systemColor) || "#0284c7");
            }
            if (comp.category) catSet.add(comp.category);
        }
        const allBrands = Array.from(brandSet).sort(naturalCompare);
        const allCategories = Array.from(catSet).sort(compareCategoryLabels);

        // Normalize filters against available options
        if (bm.brandFilter === "active" && activeProjectSys.length === 0) {
            bm.brandFilter = "all";
        } else if (bm.brandFilter !== "all" && bm.brandFilter !== "active" && !brandSet.has(bm.brandFilter)) {
            bm.brandFilter = activeProjectSys.length > 0 ? "active" : "all";
        }
        if (bm.categoryFilter !== "all" && !catSet.has(bm.categoryFilter)) {
            bm.categoryFilter = "all";
        }

        // Cross-scoped live counts:
        // - Brand counts reflect current search, mainOnly, and category filter
        // - Category counts reflect current search, mainOnly, and brand/active-systems filter
        const compsForBrandCounts = filterAvionicsComponents({
            query: bm.query,
            systemIds: null,
            brand: null,
            sysById,
            includeSecondary: !bm.mainOnly,
            category: bm.categoryFilter,
        });
        const brandCounts = new Map();
        for (const comp of compsForBrandCounts) {
            const b = getComponentBrand(comp, sysById.get(comp.systemId));
            brandCounts.set(b, (brandCounts.get(b) || 0) + 1);
        }

        const filterSysIds = bm.brandFilter === "active" ? activeProjectSys : null;
        const filterBrandName = bm.brandFilter !== "all" && bm.brandFilter !== "active" ? bm.brandFilter : null;

        const compsForCategoryCounts = filterAvionicsComponents({
            query: bm.query,
            systemIds: filterSysIds,
            brand: filterBrandName,
            sysById,
            includeSecondary: !bm.mainOnly,
            category: "all",
        });
        const catCounts = new Map();
        for (const comp of compsForCategoryCounts) {
            if (comp.category) catCounts.set(comp.category, (catCounts.get(comp.category) || 0) + 1);
        }

        // Dropdown 1: Pure Brands (+ My Active Systems when project has active systems)
        if (sysSel) {
            sysSel.replaceChildren(...[
                activeProjectSys.length > 0
                    ? domEl("option", {
                          value: "active",
                          textContent: `My Active Systems (${activeProjectSys.length})`,
                          selected: bm.brandFilter === "active",
                      })
                    : null,
                domEl("option", {
                    value: "all",
                    textContent: `All Brands (${allBrands.length})`,
                    selected: bm.brandFilter === "all",
                }),
                ...allBrands.map((brand) =>
                    domEl("option", {
                        value: brand,
                        textContent: `${brand} (${brandCounts.get(brand) || 0})`,
                        selected: bm.brandFilter === brand,
                    })
                ),
            ].filter(Boolean));
            sysSel.value = bm.brandFilter;
        }

        // Dropdown 2: Pure Categories (canonical order with live counts)
        if (catSel) {
            catSel.replaceChildren(
                domEl("option", {
                    value: "all",
                    textContent: `All Categories (${compsForCategoryCounts.length})`,
                    selected: bm.categoryFilter === "all",
                }),
                ...allCategories.map((cat) =>
                    domEl("option", {
                        value: cat,
                        textContent: `${cat} (${catCounts.get(cat) || 0})`,
                        selected: bm.categoryFilter === cat,
                    })
                )
            );
            catSel.value = bm.categoryFilter;
        }

        // Dynamic Pill Strip synced with active Group by mode (Brand vs Category)
        if (groupMode === "category") {
            tabsEl.setAttribute("aria-label", "Filter by category");
            const catTabDefs = [
                { id: "all", label: `All Categories (${compsForCategoryCounts.length})`, count: compsForCategoryCounts.length },
                ...allCategories.map((cat) => {
                    const cnt = catCounts.get(cat) || 0;
                    return { id: cat, label: `${cat} (${cnt})`, count: cnt };
                }),
            ];
            tabsEl.replaceChildren(
                ...catTabDefs.map((t) => {
                    const isAct = bm.categoryFilter === t.id;
                    const isEmpty = t.id !== "all" && t.count === 0;
                    return domEl(
                        "button",
                        {
                            type: "button",
                            className: `cad-browser-sys-tab${isAct ? " active" : ""}${isEmpty ? " is-empty" : ""}`,
                            role: "tab",
                            "aria-selected": String(isAct),
                            onClick: () => {
                                bm.categoryFilter = t.id;
                                renderAvionicsBrowserModal();
                            },
                        },
                        [domEl("span", { textContent: t.label })]
                    );
                })
            );
        } else {
            tabsEl.setAttribute("aria-label", "Filter by brand");
            const brandTabDefs = [];
            if (activeProjectSys.length > 0) {
                brandTabDefs.push({
                    id: "active",
                    label: `My Active Systems (${activeProjectSys.length})`,
                    color: "",
                    count: activeProjectSys.length,
                });
            }
            brandTabDefs.push({
                id: "all",
                label: `All Brands (${allBrands.length})`,
                color: "",
                count: compsForBrandCounts.length,
            });
            for (const brand of allBrands) {
                const cnt = brandCounts.get(brand) || 0;
                if (cnt === 0 && bm.brandFilter !== brand && (bm.categoryFilter !== "all" || bm.query.trim() || bm.mainOnly)) {
                    continue;
                }
                brandTabDefs.push({
                    id: brand,
                    label: `${brand} (${cnt})`,
                    color: brandColors.get(brand) || "",
                    count: cnt,
                });
            }
            tabsEl.replaceChildren(
                ...brandTabDefs.map((t) => {
                    const isAct = bm.brandFilter === t.id;
                    const isEmpty = t.id !== "all" && t.id !== "active" && t.count === 0;
                    return domEl(
                        "button",
                        {
                            type: "button",
                            className: `cad-browser-sys-tab${isAct ? " active" : ""}${isEmpty ? " is-empty" : ""}`,
                            role: "tab",
                            "aria-selected": String(isAct),
                            onClick: () => {
                                bm.brandFilter = t.id;
                                renderAvionicsBrowserModal();
                            },
                        },
                        [
                            t.color
                                ? domEl("span", { className: "cad-sys-pill-dot", style: { backgroundColor: t.color } })
                                : null,
                            domEl("span", { textContent: t.label }),
                        ].filter(Boolean)
                    );
                })
            );
        }

        if (!state.avionicsLibrary.loaded && state.avionicsLibrary.loading) {
            listEl.replaceChildren(domEl("p", { className: "cad-micro-note", textContent: "Loading avionics library…" }));
            detailEl.replaceChildren();
            return;
        }

        const browserScores = new Map();
        const filtered = filterAvionicsComponents({
            query: bm.query,
            systemIds: filterSysIds,
            brand: filterBrandName,
            sysById,
            includeSecondary: !bm.mainOnly,
            category: bm.categoryFilter,
            scoresOut: browserScores,
        });

        if (filtered.length === 0) {
            listEl.replaceChildren(
                domEl("p", { className: "cad-micro-note", style: { padding: "0.5rem" }, textContent: "No matching components found." })
            );
            detailEl.replaceChildren(
                domEl("div", { className: "cad-comp-empty", textContent: "Adjust your search, brand, or category filter to inspect components." })
            );
            updateBrowserBatchFooter();
            return;
        }

        const prevListScroll = listEl.scrollTop;
        const hasQuery = Boolean((bm.query || "").trim());
        const groupedSections = groupAvionicsComponents(filtered, groupMode, sysById, {
            sortBy: "name",
            scores: hasQuery ? browserScores : null,
        });
        const selectedComp = filtered.find((c) => c.id === bm.selectedComponentId) || groupedSections[0]?.comps[0] || filtered[0];
        bm.selectedComponentId = selectedComp.id;

        const buildBrowserRow = (comp) => {
            const isAct = comp.id === selectedComp.id;
            const isChecked = bm.selectedForBatch.has(comp.id);
            const connCount = comp.connectorCount ?? (comp.connectors?.length || 0);
            const pinCount = comp.pinCount ?? (comp.connectors || []).reduce((s, c) => s + (c.pins?.length || 0), 0);
            return domEl("div", { className: "cad-browser-comp-row" }, [
                domEl(
                    "label",
                    {
                        className: "cad-browser-batch-label",
                        title: `Select ${comp.shortName || comp.name} for batch placement`,
                    },
                    [
                        domEl("input", {
                            type: "checkbox",
                            className: "cad-browser-batch-cb",
                            checked: isChecked,
                            "aria-label": `Select ${comp.name} for batch placement`,
                            onChange: (e) => {
                                if (e.target.checked) bm.selectedForBatch.add(comp.id);
                                else bm.selectedForBatch.delete(comp.id);
                                updateBrowserBatchFooter();
                            },
                        }),
                    ]
                ),
                domEl(
                    "button",
                    {
                        type: "button",
                        className: `cad-browser-comp-card${isAct ? " active" : ""}`,
                        style: { borderLeftColor: normalizeHexColor(comp.color) || normalizeHexColor(comp.systemColor) || "#0284c7" },
                        onClick: () => {
                            bm.selectedComponentId = comp.id;
                            renderAvionicsBrowserModal();
                        },
                    },
                    [
                        domEl("div", { className: "cad-avionics-item-top" }, [
                            domEl("span", { className: "cad-avionics-item-name", textContent: comp.name }),
                            domEl("span", { className: "cad-conn-pins-pill", textContent: `${connCount}c · ${pinCount}p` }),
                        ]),
                        comp.subtitle
                            ? domEl("div", { className: "cad-browser-comp-sub", textContent: comp.subtitle })
                            : null,
                        domEl("div", { className: "cad-browser-comp-meta" }, [
                            domEl("span", { className: "cad-sys-pill-tag" }, [
                                domEl("span", {
                                    className: "cad-sys-pill-dot",
                                    style: { backgroundColor: normalizeHexColor(comp.systemColor) || "#0284c7" },
                                }),
                                domEl("span", { textContent: comp.systemShortName || comp.systemName || comp.systemId }),
                            ]),
                            comp.category
                                ? domEl("span", { className: "cad-comp-badge", textContent: comp.category })
                                : null,
                        ].filter(Boolean)),
                    ].filter(Boolean)
                ),
                domEl("button", {
                    type: "button",
                    className: "cad-browser-quick-add-btn",
                    title: `Place ${comp.shortName || comp.name} onto canvas immediately`,
                    "aria-label": `Place ${comp.name} on canvas`,
                    textContent: "+",
                    onClick: (e) => {
                        e.stopPropagation();
                        const btn = e.currentTarget;
                        placeAvionicsComponentOnCanvas(comp);
                        btn.textContent = "✓";
                        btn.classList.add("added");
                        setTimeout(() => {
                            btn.textContent = "+";
                            btn.classList.remove("added");
                        }, 900);
                    },
                }),
            ]);
        };

        const listNodes = [];
        for (const grp of groupedSections) {
            listNodes.push(
                domEl("div", { className: "cad-browser-group-hdr" }, [
                    domEl("span", { textContent: grp.title }),
                    domEl("span", { textContent: String(grp.comps.length) }),
                ])
            );
            for (const comp of grp.comps) {
                listNodes.push(buildBrowserRow(comp));
            }
        }
        listEl.replaceChildren(...listNodes);
        listEl.scrollTop = prevListScroll;
        updateBrowserBatchFooter();

        const page = activePage();
        const selectedCanvasBox = state.selection && state.selection.type === "box"
            ? (page?.boxes || []).find((b) => b.id === state.selection.id)
            : null;
        const totalPins = (selectedComp.connectors || []).reduce((s, c) => s + (c.pins?.length || 0), 0);

        const hero = domEl(
            "div",
            {
                className: "cad-browser-detail-hero",
                style: { borderLeftColor: normalizeHexColor(selectedComp.color) || "#0284c7" },
            },
            [
                domEl("div", { className: "cad-browser-hero-top" }, [
                    domEl("div", {}, [
                        domEl("h3", { className: "cad-browser-hero-title", textContent: selectedComp.name }),
                        selectedComp.subtitle
                            ? domEl("div", { className: "cad-browser-hero-sub", textContent: selectedComp.subtitle })
                            : null,
                    ].filter(Boolean)),
                    domEl("button", {
                        type: "button",
                        className: "cad-btn cad-btn-primary",
                        textContent: "+ Place Complete Box on Canvas",
                        onClick: () => {
                            placeAvionicsComponentOnCanvas(selectedComp);
                            closeAvionicsBrowserModal();
                        },
                    }),
                ]),
                domEl("div", { className: "cad-browser-hero-badges" }, [
                    domEl("span", { className: "cad-sys-pill" }, [
                        domEl("span", {
                            className: "cad-sys-pill-dot",
                            style: { backgroundColor: normalizeHexColor(selectedComp.systemColor) || "#0284c7" },
                        }),
                        domEl("span", { textContent: selectedComp.systemName || selectedComp.systemId }),
                    ]),
                    selectedComp.category
                        ? domEl("span", { className: "cad-comp-badge", textContent: selectedComp.category })
                        : null,
                    domEl("span", {
                        className: "cad-comp-badge",
                        textContent: `${(selectedComp.connectors || []).length} connectors · ${totalPins} pins`,
                    }),
                    selectedComp.isMain
                        ? domEl("span", { className: "cad-comp-badge wired", textContent: "Main Component" })
                        : domEl("span", { className: "cad-comp-badge", textContent: "Accessory / Optional" }),
                    selectedComp.manualRef
                        ? domEl("span", { className: "cad-comp-badge", textContent: selectedComp.manualRef })
                        : null,
                ].filter(Boolean)),
                selectedComp.description
                    ? domEl("p", { className: "cad-micro-note", style: { margin: 0 }, textContent: selectedComp.description })
                    : null,
            ].filter(Boolean)
        );

        const connCards = (selectedComp.connectors || []).map((cn) => {
            const pins = cn.pins || [];
            const genderTag = cn.gender === "male" ? "Male (M)" : cn.gender === "female" ? "Female (F)" : "";
            const metaParts = [
                `${pins.length} pins`,
                cn.layout || "single",
                genderTag,
                cn.side ? `side: ${cn.side}` : "",
                cn.partNumber ? `P/N: ${cn.partNumber}` : "",
            ].filter(Boolean);

            return domEl("div", { className: "cad-browser-conn-card" }, [
                domEl("div", { className: "cad-browser-conn-hdr" }, [
                    domEl("div", {}, [
                        domEl("div", { className: "cad-browser-conn-title", textContent: cn.label || cn.shortName || "Connector" }),
                        domEl("div", { className: "cad-micro-note", style: { margin: 0 }, textContent: metaParts.join(" · ") }),
                    ]),
                    domEl("button", {
                        type: "button",
                        className: "cad-btn cad-btn-sm",
                        textContent: selectedCanvasBox
                            ? `+ Attach to ${selectedCanvasBox.label}`
                            : "+ Place Connector as Box",
                        onClick: () => {
                            attachLibraryConnectorToSelectedBox(selectedComp, cn);
                            closeAvionicsBrowserModal();
                        },
                    }),
                ]),
                cn.notes ? domEl("div", { className: "cad-browser-conn-notes", textContent: cn.notes }) : null,
                domEl("table", { className: "cad-browser-pin-table" }, [
                    domEl("thead", {}, [
                        domEl("tr", {}, [
                            domEl("th", { textContent: "Pin" }),
                            domEl("th", { textContent: "Wire Color" }),
                            domEl("th", { textContent: "Signal / Function" }),
                            domEl("th", { textContent: "AWG" }),
                            domEl("th", { textContent: "CB" }),
                            domEl("th", { textContent: "Notes" }),
                        ]),
                    ]),
                    domEl(
                        "tbody",
                        {},
                        pins.map((p, idx) =>
                            domEl("tr", {}, [
                                domEl("td", { className: "cad-comp-pin-num", textContent: String(p.number ?? idx + 1) }),
                                domEl("td", {}, [buildColorDescriptorNode(p)]),
                                domEl("td", { textContent: p.label || "—" }),
                                domEl("td", { textContent: p.awg || "—" }),
                                domEl("td", { textContent: p.breaker || "—" }),
                                domEl("td", { style: { color: "var(--muted)", fontSize: "0.71rem" }, textContent: p.notes || "" }),
                            ])
                        )
                    ),
                ]),
            ].filter(Boolean));
        });

        detailEl.replaceChildren(hero, ...connCards);
    }

    function updateBrowserBatchFooter() {
        const bm = state.avionicsLibrary.browserModal;
        const summaryEl = document.getElementById("browserBatchSummary");
        const clearBtn = document.getElementById("browserClearBatchBtn");
        const placeBtn = document.getElementById("browserPlaceBatchBtn");
        const selectedComps = Array.from(bm.selectedForBatch)
            .map((id) => state.avionicsLibrary.componentsById.get(id))
            .filter(Boolean);
        const count = selectedComps.length;

        if (summaryEl) {
            summaryEl.classList.toggle("has-selection", count > 0);
            if (count === 0) {
                summaryEl.textContent = "Tip: check multiple components to place a full panel at once";
            } else {
                const names = selectedComps.slice(0, 5).map((c) => c.shortName || c.name);
                const extra = count > 5 ? ` +${count - 5} more` : "";
                summaryEl.textContent = `Selected (${count}): ${names.join(", ")}${extra}`;
            }
        }
        if (clearBtn) clearBtn.disabled = count === 0;
        if (placeBtn) {
            placeBtn.disabled = count === 0;
            placeBtn.textContent = `+ Place Selected (${count})`;
        }
    }

    // =========================================================================
    // AUTO-WIRE PREVIEW & APPLY ENGINE (v3.0)
    // =========================================================================
    const AUTOWIRE_CATEGORY_LABELS = {
        can: "CAN Bus",
        svnet: "SV-NET",
        power: "Power",
        sensors: "Engine Sensors",
        dedicated: "Dedicated",
        serial: "RS-232",
        arinc: "ARINC 429",
        audio: "Audio",
        ethernet: "Ethernet",
    };

    function syncAutoWireButtons(page) {
        const p = page || activePage();
        const boxCount = (p?.boxes || []).length;
        const palBtn = document.getElementById("paletteAutoWireBtn");
        if (palBtn) {
            palBtn.hidden = IS_READ_ONLY_VIEWER;
            palBtn.title = boxCount < 2
                ? "Place at least 2 avionics boxes on this sheet to auto-wire their interconnects"
                : "Preview & apply automatic interconnects between avionics boxes on this sheet";
        }
    }

    function normalizeWireForAutoWirePlan(wire) {
        const normEp = (ep) => {
            if (!ep || typeof ep !== "object") return null;
            const kind = ep.type || ep.kind || "";
            if (kind === "pin") {
                const cid = ep.connectorId || ep.connId || "";
                return {
                    type: "pin",
                    kind: "pin",
                    boxId: ep.boxId || "",
                    connectorId: cid,
                    connId: cid,
                    pinId: ep.pinId || "",
                };
            }
            return {
                type: kind,
                kind,
                terminationId: ep.terminationId || "",
            };
        };
        return {
            id: wire.id || "",
            from: normEp(wire.from),
            to: normEp(wire.to),
            label: wire.customLabel || "",
        };
    }

    function updateAutoWireApplyButton() {
        const btn = document.getElementById("applyAutoWireBtn");
        if (!btn) return;
        const plan = state.autoWire.plan;
        if (!plan || !Array.isArray(plan.groups)) {
            btn.disabled = true;
            btn.textContent = "⚡ Apply Auto-Wire (0 wires)";
            return;
        }
        let wireTotal = 0;
        for (const grp of plan.groups) {
            if (state.autoWire.selectedGroupIds.has(grp.id)) {
                wireTotal += (grp.wires || []).length;
            }
        }
        btn.disabled = wireTotal === 0 || state.autoWire.loading;
        btn.textContent = `⚡ Apply Auto-Wire (${wireTotal} wire${wireTotal === 1 ? "" : "s"})`;
    }

    function renderAutoWireModal() {
        const body = document.getElementById("autoWireBody");
        if (!body) return;

        if (state.autoWire.loading) {
            body.replaceChildren(
                domEl("div", { className: "cad-autowire-loading" }, [
                    domEl("span", { className: "cad-loading-spinner", "aria-hidden": "true" }),
                    domEl("span", { textContent: "Analyzing sheet avionics & computing interconnect plan…" }),
                ])
            );
            updateAutoWireApplyButton();
            return;
        }

        if (state.autoWire.error) {
            body.replaceChildren(
                domEl("div", { className: "cad-autowire-advisory warning" }, [
                    domEl("span", { textContent: "⚠️" }),
                    domEl("span", { textContent: state.autoWire.error }),
                ])
            );
            updateAutoWireApplyButton();
            return;
        }

        const plan = state.autoWire.plan;
        if (!plan) {
            body.replaceChildren();
            updateAutoWireApplyButton();
            return;
        }

        const groups = Array.isArray(plan.groups) ? plan.groups : [];
        const advisories = Array.isArray(plan.advisories) ? plan.advisories : [];
        const stats = plan.stats || {};
        const nodes = [];

        // 1. Summary Bar
        const matched = stats.matchedBoxes ?? 0;
        const totalBoxes = stats.totalBoxes ?? (activePage()?.boxes?.length || 0);
        const totalWires = stats.totalWires ?? groups.reduce((s, g) => s + (g.wires?.length || 0), 0);
        const skipped = stats.skippedExisting ?? 0;
        nodes.push(
            domEl("div", { className: "cad-autowire-summary-bar" }, [
                domEl("span", {
                    textContent: `Matched ${matched} of ${totalBoxes} component${totalBoxes === 1 ? "" : "s"} · ${totalWires} proposed wire${totalWires === 1 ? "" : "s"} across ${groups.length} group${groups.length === 1 ? "" : "s"}`,
                }),
                skipped > 0
                    ? domEl("span", {
                          className: "cad-comp-badge",
                          textContent: `${skipped} already wired skipped`,
                      })
                    : null,
            ].filter(Boolean))
        );

        // 2. Bus Topology Banners
        const topologies = Array.isArray(plan.topologies) && plan.topologies.length > 0
            ? plan.topologies
            : groups
                  .filter((g) => (g.category === "can" || g.category === "svnet") && g.summary)
                  .map((g) => ({ category: g.category, title: g.title, summary: g.summary }));
        for (const topo of topologies) {
            if (!topo || !topo.summary) continue;
            nodes.push(
                domEl("div", { className: `cad-autowire-topology ${topo.category === "svnet" ? "svnet" : "can"}` }, [
                    domEl("div", { className: "cad-autowire-topology-title", textContent: `🔗 ${topo.title || "Bus Topology"}` }),
                    domEl("div", { className: "cad-autowire-topology-chain", textContent: topo.summary }),
                ])
            );
        }

        // 3. Advisories
        if (advisories.length > 0) {
            nodes.push(
                domEl(
                    "div",
                    { className: "cad-autowire-advisories" },
                    advisories.map((adv) => {
                        const lvl = adv.level === "warning" ? "warning" : "info";
                        return domEl("div", { className: `cad-autowire-advisory ${lvl}` }, [
                            domEl("span", { textContent: lvl === "warning" ? "⚠️" : "ℹ️" }),
                            domEl("span", { textContent: adv.message || "" }),
                        ]);
                    })
                )
            );
        }

        // 4. Connection Groups
        if (groups.length === 0) {
            nodes.push(
                domEl("div", {
                    className: "cad-comp-empty",
                    textContent:
                        totalBoxes < 2
                            ? "Place at least 2 compatible avionics library components on this sheet to auto-wire their interconnects."
                            : "No new interconnects to wire — all recognized connections on this sheet are already wired (or uncheck 'Skip pins that already have wires' to review).",
                })
            );
        } else {
            const groupCards = groups.map((grp) => {
                const isChecked = state.autoWire.selectedGroupIds.has(grp.id);
                const isExpanded = state.autoWire.expandedGroupIds.has(grp.id);
                const wires = Array.isArray(grp.wires) ? grp.wires : [];
                const wGroups = Array.isArray(grp.wireGroups) ? grp.wireGroups : [];
                const hasShielded = wGroups.some((wg) => wg.shielded) || wires.some((w) => w.shielded);
                const catKey = String(grp.category || "dedicated").toLowerCase();
                const catLabel = AUTOWIRE_CATEGORY_LABELS[catKey] || catKey;

                return domEl("div", { className: `cad-autowire-group-card${isChecked ? "" : " unchecked"}` }, [
                    domEl("div", { className: "cad-autowire-group-hdr" }, [
                        domEl("label", { className: "cad-autowire-group-left" }, [
                            domEl("input", {
                                type: "checkbox",
                                checked: isChecked,
                                onChange: (e) => {
                                    if (e.target.checked) state.autoWire.selectedGroupIds.add(grp.id);
                                    else state.autoWire.selectedGroupIds.delete(grp.id);
                                    renderAutoWireModal();
                                },
                            }),
                            domEl("div", { className: "cad-autowire-group-titles" }, [
                                domEl("div", { className: "cad-autowire-group-title-row" }, [
                                    domEl("span", { className: `cad-autowire-cat-badge cat-${catKey}`, textContent: catLabel }),
                                    domEl("span", { className: "cad-autowire-group-name", textContent: grp.title || "Connection Group" }),
                                ]),
                                grp.subtitle
                                    ? domEl("div", { className: "cad-autowire-group-sub", textContent: grp.subtitle })
                                    : null,
                            ].filter(Boolean)),
                        ]),
                        domEl("div", { className: "cad-row-inline" }, [
                            hasShielded ? domEl("span", { className: "cad-comp-badge", textContent: "🛡️ Shielded" }) : null,
                            domEl("span", { className: "cad-conn-pins-pill", textContent: `${wires.length}w` }),
                            domEl("button", {
                                type: "button",
                                className: "cad-btn cad-btn-sm",
                                textContent: isExpanded ? "▾ Hide" : "▸ Preview",
                                onClick: () => {
                                    if (isExpanded) state.autoWire.expandedGroupIds.delete(grp.id);
                                    else state.autoWire.expandedGroupIds.add(grp.id);
                                    renderAutoWireModal();
                                },
                            }),
                        ].filter(Boolean)),
                    ]),
                    isExpanded && wires.length > 0
                        ? domEl("div", { className: "cad-autowire-group-wires" }, [
                              domEl("table", { className: "cad-autowire-wire-table" }, [
                                  domEl("thead", {}, [
                                      domEl("tr", {}, [
                                          domEl("th", { textContent: "From" }),
                                          domEl("th", { textContent: "To" }),
                                          domEl("th", { textContent: "Signal / Label" }),
                                          domEl("th", { textContent: "Wire" }),
                                      ]),
                                  ]),
                                  domEl(
                                      "tbody",
                                      {},
                                      wires.map((w) => {
                                          const fromStr = `${w.fromBoxLabel || "Box"} · ${w.fromConnLabel || ""} #${w.fromPinNumber || "?"}${w.fromPinLabel ? ` (${w.fromPinLabel})` : ""}`;
                                          const toStr = `${w.toBoxLabel || "Box"} · ${w.toConnLabel || ""} #${w.toPinNumber || "?"}${w.toPinLabel ? ` (${w.toPinLabel})` : ""}`;
                                          const wColor = normalizeHexColor(w.color);
                                          const wStripe = wColor ? normalizeHexColor(w.stripeColor) : "";
                                          const colorDesc = formatPinColorSummary({ color: wColor, stripeColor: wStripe });
                                          return domEl("tr", {}, [
                                              domEl("td", { textContent: fromStr }),
                                              domEl("td", { textContent: toStr }),
                                              domEl("td", { textContent: w.label || "—" }),
                                              domEl("td", {}, [
                                                  domEl("span", { className: "cad-color-descriptor" }, [
                                                      wColor
                                                          ? domEl("span", {
                                                                className: "cad-color-swatch-chip",
                                                                style: { background: makeColorSwatchBackground(wColor, wStripe) },
                                                            })
                                                          : null,
                                                      domEl("span", {
                                                          textContent: [colorDesc, w.awg ? `${w.awg} AWG` : ""].filter(Boolean).join(" · ") || "—",
                                                      }),
                                                  ].filter(Boolean)),
                                              ]),
                                          ]);
                                      })
                                  ),
                              ]),
                          ])
                        : null,
                ].filter(Boolean));
            });
            nodes.push(domEl("div", { className: "cad-autowire-groups" }, groupCards));
        }

        body.replaceChildren(...nodes);
        updateAutoWireApplyButton();
    }

    async function fetchAutoWirePlan() {
        const page = activePage();
        if (!page) return;
        const skipWiredPins = Boolean(document.getElementById("autoWireSkipWiredCheck")?.checked ?? true);
        state.autoWire.loading = true;
        state.autoWire.error = "";
        renderAutoWireModal();

        try {
            const resp = await fetch("/api/autowire/plan", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    boxes: page.boxes || [],
                    wires: (page.wires || []).map(normalizeWireForAutoWirePlan),
                    options: {
                        skipWiredPins,
                        includeCan: true,
                        includeSvNet: true,
                        includeDedicated: true,
                        includeSerial: true,
                        includeArinc: true,
                        includeAudio: true,
                        includeEthernet: true,
                        includeSensors: true,
                    },
                }),
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) {
                throw new Error(data.error || `HTTP ${resp.status}`);
            }
            state.autoWire.plan = data;
            state.autoWire.selectedGroupIds = new Set(
                (data.groups || []).filter((g) => g.defaultSelected !== false).map((g) => g.id)
            );
            state.autoWire.expandedGroupIds = new Set();
        } catch (err) {
            state.autoWire.plan = null;
            state.autoWire.error = `Could not compute auto-wire plan: ${err?.message || "Unknown error"}`;
        } finally {
            state.autoWire.loading = false;
            renderAutoWireModal();
        }
    }

    function openAutoWireModal() {
        if (IS_READ_ONLY_VIEWER) return;
        if (!canEdit()) return openAuthModal();
        const modal = document.getElementById("autoWireModal");
        if (!modal) return;
        modal.hidden = false;
        fetchAutoWirePlan();
    }

    function closeAutoWireModal() {
        const modal = document.getElementById("autoWireModal");
        if (modal) modal.hidden = true;
    }

    function openDisclaimerModal() {
        const modal = document.getElementById("disclaimerModal");
        if (!modal) return;
        modal.hidden = false;
        requestAnimationFrame(() => {
            document.getElementById("closeDisclaimerFooterBtn")?.focus();
        });
    }

    function closeDisclaimerModal() {
        const modal = document.getElementById("disclaimerModal");
        if (modal) modal.hidden = true;
    }

    function hasSeenWhatsNew() {
        if (!WHATS_NEW_RELEASE_ID) return true;
        try {
            const stored = (localStorage.getItem(WHATS_NEW_STORAGE_KEY) || "").trim();
            if (!stored) return false;
            return stored === WHATS_NEW_RELEASE_ID || /^3\./.test(stored);
        } catch (_) {
            return true;
        }
    }

    function markWhatsNewSeen() {
        if (!WHATS_NEW_RELEASE_ID) return;
        try {
            localStorage.setItem(WHATS_NEW_STORAGE_KEY, WHATS_NEW_RELEASE_ID);
        } catch (_) {}
    }

    function openWhatsNewModal({ force = false } = {}) {
        if (IS_READ_ONLY_VIEWER) return;
        const modal = document.getElementById("whatsNewModal");
        if (!modal) return;
        if (!force) {
            if (hasSeenWhatsNew()) return;
            const authModal = document.getElementById("authModal");
            if (authModal && !authModal.hidden) return;
        }
        modal.hidden = false;
        requestAnimationFrame(() => {
            document.getElementById("whatsNewStartBtn")?.focus();
        });
    }

    function closeWhatsNewModal({ markSeen = true } = {}) {
        const modal = document.getElementById("whatsNewModal");
        if (modal) modal.hidden = true;
        if (markSeen) markWhatsNewSeen();
    }

    function maybeShowWhatsNewModal() {
        if (IS_READ_ONLY_VIEWER || hasSeenWhatsNew()) return;
        requestAnimationFrame(() => {
            openWhatsNewModal({ force: false });
        });
    }

    function applyAutoWirePlan() {
        if (!canEdit()) return openAuthModal();
        const page = activePage();
        const plan = state.autoWire.plan;
        if (!page || !plan || !Array.isArray(plan.groups)) return;

        const chosenGroups = plan.groups.filter((g) => state.autoWire.selectedGroupIds.has(g.id));
        if (chosenGroups.length === 0) {
            closeAutoWireModal();
            return;
        }

        // Index valid pin IDs on the sheet so we never create dangling wires
        const validPins = new Set();
        for (const bx of page.boxes || []) {
            for (const cn of bx.connectors || []) {
                for (const pn of cn.pins || []) {
                    validPins.add(pinKey(bx.id, cn.id, pn.id));
                }
            }
        }

        const shouldDeconflict = Boolean(document.getElementById("autoWireDeconflictCheck")?.checked ?? true);
        pushUndo();
        page.wires = page.wires || [];
        const wireGroupsList = ensurePageWireGroups(page);

        let addedWireCount = 0;
        let addedGroupCount = 0;

        for (const grp of chosenGroups) {
            const grpWires = Array.isArray(grp.wires) ? grp.wires : [];
            const shieldedGroupWireIndices = new Set();
            for (const wg of grp.wireGroups || []) {
                if (wg && wg.shielded !== false && Array.isArray(wg.wireIndices) && wg.wireIndices.length >= 2) {
                    wg.wireIndices.forEach((i) => shieldedGroupWireIndices.add(i));
                }
            }
            const createdIdsByIdx = new Map();
            grpWires.forEach((pw, idx) => {
                const fromKey = pinKey(pw.fromBoxId, pw.fromConnId, pw.fromPinId);
                const toKey = pinKey(pw.toBoxId, pw.toConnId, pw.toPinId);
                if (!validPins.has(fromKey) || !validPins.has(toKey) || fromKey === toKey) return;
                const color = normalizeHexColor(pw.color) || "#334155";
                const stripeColor = normalizeHexColor(pw.stripeColor);
                const inMultiShieldGroup = shieldedGroupWireIndices.has(idx);
                const wire = {
                    id: uid("wire"),
                    from: { type: "pin", boxId: pw.fromBoxId, connectorId: pw.fromConnId, pinId: pw.fromPinId },
                    to: { type: "pin", boxId: pw.toBoxId, connectorId: pw.toConnId, pinId: pw.toPinId },
                    color,
                    stripeColor,
                    shielded: inMultiShieldGroup ? false : Boolean(pw.shielded),
                    dashed: false,
                    awg: String(pw.awg || ""),
                    routing: "orthogonal",
                    waypoints: [],
                    midCoord: null,
                    showLabel: null,
                    customLabel: String(pw.label || "").trim(),
                };
                page.wires.push(wire);
                createdIdsByIdx.set(idx, wire.id);
                addedWireCount += 1;
            });

            for (const wg of grp.wireGroups || []) {
                const memberIds = (wg.wireIndices || [])
                    .map((i) => createdIdsByIdx.get(i))
                    .filter(Boolean);
                if (memberIds.length === 0) continue;
                wireGroupsList.push({
                    id: uid("wgrp"),
                    name: String(wg.name || grp.title || "").trim().slice(0, 80),
                    wireIds: Array.from(new Set(memberIds)),
                    shielded: wg.shielded !== undefined ? Boolean(wg.shielded) : true,
                    twisted: Boolean(wg.twisted),
                    showLabel: false,
                    drainMode: ["gnd", "none", "label"].includes(wg.drainMode) ? wg.drainMode : "gnd",
                    drainNote: String(wg.drainNote || "").trim().slice(0, 40),
                    sourceConnectorId: null,
                    anchor: null,
                });
                addedGroupCount += 1;
            }
        }

        if (shouldDeconflict) {
            page.autoDeconflictWires = true;
        }
        closeAutoWireModal();
        recomputePagePinIndex(page);
        renderAll();

        const hud = document.getElementById("hoverHud");
        if (hud) {
            const grpTxt = addedGroupCount > 0 ? ` (${addedGroupCount} cable group${addedGroupCount === 1 ? "" : "s"})` : "";
            hud.textContent = `⚡ Auto-wired ${addedWireCount} connection${addedWireCount === 1 ? "" : "s"}${grpTxt} — press Cmd/Ctrl+Z to undo`;
            hud.hidden = false;
        }
    }

    // =========================================================================
    // PALETTE, PAGE TABS, INSPECTOR
    // =========================================================================
    function renderCatalogPalette() {
        if (!state.catalog) return;
        if (Array.isArray(state.catalog.avionicsSystems) && state.avionicsLibrary.systems.length === 0) {
            state.avionicsLibrary.systems = state.catalog.avionicsSystems;
        }
        renderAvionicsLibraryPalette();
        renderNewProjectSystemsChips();
        renderUserConnectorLibrary();
        const list = document.getElementById("connectorCatalogList");
        if (list) {
            list.replaceChildren(
                ...state.catalog.connectors.map((c) =>
                    domEl("button", {
                        type: "button",
                        className: "cad-conn-preset-btn",
                        title: c.description,
                        onClick: () => handleAddConnectorPreset(c),
                    }, [
                        domEl("span", { textContent: c.name }),
                        domEl("span", { className: "cad-conn-pins-pill", textContent: `${c.pinCount}p` }),
                    ])
                )
            );
        }

        const termList = document.getElementById("terminationPaletteList");
        if (termList) {
            termList.replaceChildren(
                ...state.catalog.terminationKinds.map((t) =>
                    domEl("button", {
                        type: "button",
                        className: "cad-palette-btn",
                        onClick: () => {
                            state.pendingTermKind = t.id;
                            setTool("term");
                        },
                    }, [domEl("span", { textContent: t.symbol }), domEl("span", { textContent: t.label })])
                )
            );
        }

        renderWireColorSwatches();
    }

    function summarizePresetTooltip(preset) {
        const labeled = (preset.pins || []).filter((p) => (p.label || "").trim());
        const base = preset.description ? `${preset.description}\n` : "";
        if (labeled.length === 0) return `${base}${preset.pinCount} pins (click to add)`;
        const preview = labeled.slice(0, 6).map((p) => `${p.number}:${p.label}`).join(", ");
        const suffix = labeled.length > 6 ? `, +${labeled.length - 6} more` : "";
        return `${base}${preset.pinCount} pins — ${preview}${suffix}`;
    }

    function renderUserConnectorLibrary() {
        const list = document.getElementById("userConnectorList");
        const hint = document.getElementById("userConnectorEmptyHint");
        const presets = state.userConnectors || [];
        if (hint) {
            if (!state.auth.authenticated) {
                hint.textContent = "Sign in to save reusable connectors with pre-defined pinouts.";
                hint.hidden = false;
            } else if (presets.length === 0) {
                hint.textContent = "No saved connectors yet. Click + Define, right-click a connector, or click 💾 Save to Library in the right inspector.";
                hint.hidden = false;
            } else {
                hint.hidden = true;
            }
        }
        if (!list) return;
        list.replaceChildren(
            ...presets.map((c) =>
                domEl("div", { className: "cad-user-conn-row" }, [
                    domEl("button", {
                        type: "button",
                        className: "cad-conn-preset-btn",
                        title: summarizePresetTooltip(c),
                        onClick: () => handleAddConnectorPreset(c),
                    }, [
                        domEl("span", { textContent: c.name }),
                        domEl("span", {
                            className: "cad-conn-pins-pill",
                            textContent: `${c.pinCount}p${c.gender === "male" ? " · M" : c.gender === "female" ? " · F" : ""}`,
                        }),
                    ]),
                    domEl("button", {
                        type: "button",
                        className: "cad-conn-mini-btn",
                        title: `Edit ${c.name}`,
                        textContent: "✎",
                        onClick: () => openConnectorLibraryModal({ editingPreset: c }),
                    }),
                    domEl("button", {
                        type: "button",
                        className: "cad-conn-mini-btn danger",
                        title: `Delete ${c.name}`,
                        textContent: "✕",
                        onClick: async () => {
                            if (!confirm(`Delete saved connector "${c.name}" from your library?`)) return;
                            const resp = await fetch(`/api/connectors/${encodeURIComponent(c.id)}`, { method: "DELETE" });
                            if (resp.ok) {
                                await refreshUserConnectors();
                            }
                        },
                    }),
                ])
            )
        );
    }

    async function refreshUserConnectors() {
        if (!state.auth.authenticated) {
            state.userConnectors = [];
            renderUserConnectorLibrary();
            renderInspector();
            return;
        }
        try {
            const resp = await fetch("/api/connectors");
            if (resp.ok) {
                const payload = await resp.json();
                state.userConnectors = payload.connectors || [];
            }
        } catch (err) {
            console.error("Failed to load user connector library:", err);
        }
        renderUserConnectorLibrary();
        renderInspector();
    }

    function normalizeHexColor(c) {
        const val = String(c || "").trim().toLowerCase();
        return /^#[0-9a-f]{6}$/.test(val) ? val : "";
    }

    function findWireColorName(hex) {
        const norm = normalizeHexColor(hex);
        if (!norm) return "";
        const found = (state.catalog?.wireColors || []).find((c) => normalizeHexColor(c.hex) === norm);
        return found ? found.name : norm;
    }

    function formatPinColorSummary(pin) {
        const color = normalizeHexColor(pin?.color);
        if (!color) return "";
        const explicitName = String(pin?.colorName || "").trim();
        if (explicitName) return explicitName;
        const baseName = findWireColorName(color);
        const stripe = normalizeHexColor(pin?.stripeColor);
        return stripe ? `${baseName}/${findWireColorName(stripe)}` : baseName;
    }

    function computeWireColorName(colorHex, stripeHex) {
        const color = normalizeHexColor(colorHex);
        if (!color) return "";
        const baseName = findWireColorName(color);
        const stripe = normalizeHexColor(stripeHex);
        return stripe ? `${baseName}/${findWireColorName(stripe)}` : baseName;
    }

    function stylePinColorButton(btn, pin) {
        if (!btn) return;
        const color = normalizeHexColor(pin?.color);
        const stripe = color ? normalizeHexColor(pin?.stripeColor) : "";
        if (!color) {
            btn.classList.add("cad-pin-color-default");
            btn.style.background = "";
            btn.title = "Wire color: Default (uses active toolbar color) — click to set";
        } else {
            btn.classList.remove("cad-pin-color-default");
            btn.style.background = stripe
                ? `repeating-linear-gradient(135deg, ${color} 0 4px, ${stripe} 4px 7px)`
                : color;
            btn.title = `Wire color: ${formatPinColorSummary(pin)} — click to change`;
        }
    }

    let pinColorPopoverAnchor = null;

    function closePinColorPopover() {
        const pop = document.getElementById("pinColorPopover");
        if (pop) {
            pop.hidden = true;
            pop.replaceChildren();
        }
        pinColorPopoverAnchor = null;
    }

    function openPinColorPopover(anchorBtn, pin, onChange) {
        const pop = document.getElementById("pinColorPopover");
        if (!pop || !anchorBtn) return;
        if (pinColorPopoverAnchor === anchorBtn && !pop.hidden) {
            closePinColorPopover();
            return;
        }
        pinColorPopoverAnchor = anchorBtn;

        const renderPopover = () => {
            const curColor = normalizeHexColor(pin?.color);
            const curStripe = curColor ? normalizeHexColor(pin?.stripeColor) : "";
            const colors = state.catalog?.wireColors || [];
            pop.replaceChildren(
                domEl("div", { className: "cad-pin-color-pop-hdr" }, [
                    domEl("span", { textContent: `Pin ${pin?.number || ""} Wire Color` }),
                    domEl("button", {
                        type: "button",
                        className: "cad-btn cad-btn-sm",
                        textContent: "✕",
                        title: "Close",
                        onClick: closePinColorPopover,
                    }),
                ]),
                domEl("div", { className: "cad-label-sm", textContent: "Wire Color" }),
                domEl("div", { className: "cad-swatch-grid" }, [
                    domEl("button", {
                        type: "button",
                        className: `cad-swatch cad-swatch-none ${!curColor ? "active" : ""}`,
                        title: "Default (use active toolbar wire color)",
                        onClick: () => {
                            onChange("", "");
                            stylePinColorButton(anchorBtn, pin);
                            closePinColorPopover();
                        },
                    }),
                    ...colors.map((c) => {
                        const hex = normalizeHexColor(c.hex);
                        return domEl("button", {
                            type: "button",
                            className: `cad-swatch ${curColor === hex ? "active" : ""}`,
                            style: { backgroundColor: hex },
                            title: c.name,
                            onClick: () => {
                                onChange(hex, curStripe);
                                stylePinColorButton(anchorBtn, pin);
                                renderPopover();
                            },
                        });
                    }),
                ]),
                domEl("div", { className: "cad-label-sm", style: { marginTop: "0.2rem" }, textContent: "Stripe Color" }),
                domEl("div", { className: "cad-swatch-grid" }, [
                    domEl("button", {
                        type: "button",
                        className: `cad-swatch cad-swatch-none ${!curStripe ? "active" : ""}`,
                        title: "Solid (no stripe)",
                        disabled: !curColor,
                        onClick: () => {
                            if (!curColor) return;
                            onChange(curColor, "");
                            stylePinColorButton(anchorBtn, pin);
                            renderPopover();
                        },
                    }),
                    ...colors.slice(1).map((c) => {
                        const hex = normalizeHexColor(c.hex);
                        return domEl("button", {
                            type: "button",
                            className: `cad-swatch ${curStripe === hex ? "active" : ""}`,
                            style: { backgroundColor: hex },
                            title: `Stripe: ${c.name}`,
                            disabled: !curColor,
                            onClick: () => {
                                if (!curColor) return;
                                onChange(curColor, hex);
                                stylePinColorButton(anchorBtn, pin);
                                renderPopover();
                            },
                        });
                    }),
                ])
            );
        };

        renderPopover();
        pop.hidden = false;
        const rect = anchorBtn.getBoundingClientRect();
        const popW = pop.offsetWidth || 236;
        const popH = pop.offsetHeight || 195;
        const left = Math.max(8, Math.min(window.innerWidth - popW - 8, rect.left));
        const top = rect.bottom + 6 + popH > window.innerHeight - 8
            ? Math.max(8, rect.top - popH - 6)
            : rect.bottom + 6;
        pop.style.left = `${left}px`;
        pop.style.top = `${top}px`;
    }

    function makePinColorButton(pin, disabled, onChange) {
        const btn = domEl("button", {
            type: "button",
            className: "cad-pin-color-btn",
            disabled,
        });
        stylePinColorButton(btn, pin);
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            if (disabled) return;
            openPinColorPopover(btn, pin, onChange);
        });
        return btn;
    }

    function renderWireColorSwatches() {
        if (!state.catalog) return;
        const solidHost = document.getElementById("wireColorPalette");
        const stripeHost = document.getElementById("wireStripePalette");
        if (solidHost) {
            solidHost.replaceChildren(
                ...state.catalog.wireColors.map((c) =>
                    domEl("button", {
                        type: "button",
                        className: `cad-swatch ${state.wireStyle.color === c.hex ? "active" : ""}`,
                        style: { backgroundColor: c.hex },
                        title: c.name,
                        onClick: () => {
                            state.wireStyle.color = c.hex;
                            renderWireColorSwatches();
                        },
                    })
                )
            );
        }
        if (stripeHost) {
            stripeHost.replaceChildren(
                domEl("button", {
                    type: "button",
                    className: `cad-swatch cad-swatch-none ${!state.wireStyle.stripeColor ? "active" : ""}`,
                    title: "Solid (no stripe)",
                    onClick: () => {
                        state.wireStyle.stripeColor = "";
                        renderWireColorSwatches();
                    },
                }),
                ...state.catalog.wireColors.slice(1).map((c) =>
                    domEl("button", {
                        type: "button",
                        className: `cad-swatch ${state.wireStyle.stripeColor === c.hex ? "active" : ""}`,
                        style: { backgroundColor: c.hex },
                        title: `Stripe: ${c.name}`,
                        onClick: () => {
                            state.wireStyle.stripeColor = c.hex;
                            renderWireColorSwatches();
                        },
                    })
                )
            );
        }
    }

    function updateConnectorTargetHint() {
        const hint = document.getElementById("connectorTargetHint");
        if (!hint) return;
        if (state.selection && state.selection.type === "box") {
            const box = (activePage()?.boxes || []).find((b) => b.id === state.selection.id);
            hint.textContent = box ? `Attach to ${box.label}` : "New Box";
        } else {
            hint.textContent = "New Box";
        }
    }

    function findNonOverlappingBoxPosition(page, box) {
        const margin = 20;
        const gap = 40;
        const boxes = page.boxes || [];
        const overlapsAny = (cx, cy) =>
            boxes.some(
                (other) =>
                    cx < other.x + other.width + margin &&
                    cx + box.width + margin > other.x &&
                    cy < other.y + other.height + margin &&
                    cy + box.height + margin > other.y
            );

        const preferHorizontal = box.height > box.width * 1.3;
        const dxStep = snap(box.width + gap);
        const dyStep = snap(box.height + gap);

        for (let step = 1; step <= 20; step++) {
            const cx = preferHorizontal ? snap(box.x + step * dxStep) : snap(box.x);
            const cy = preferHorizontal ? snap(box.y) : snap(box.y + step * dyStep);
            if (!overlapsAny(cx, cy)) return { x: cx, y: cy };
        }
        for (let step = 1; step <= 20; step++) {
            const cx = snap(box.x + step * dxStep);
            const cy = snap(box.y + step * dyStep);
            if (!overlapsAny(cx, cy)) return { x: cx, y: cy };
        }
        return { x: snap(box.x + dxStep), y: snap(box.y + dyStep) };
    }

    function makePinsArray(count, startNum = 1) {
        const arr = [];
        for (let i = 0; i < count; i++) {
            arr.push({ id: uid("pin"), number: String(startNum + i), label: "", awg: "", breaker: "", notes: "", color: "", stripeColor: "", colorName: "" });
        }
        return arr;
    }

    function makePinsFromPreset(preset) {
        if (Array.isArray(preset.pins) && preset.pins.length > 0) {
            return preset.pins.map((p, idx) => {
                const color = normalizeHexColor(p.color);
                const stripeColor = color ? normalizeHexColor(p.stripeColor) : "";
                const colorName = color ? (String(p.colorName || "").trim() || computeWireColorName(color, stripeColor)) : "";
                return {
                    id: uid("pin"),
                    number: String(p.number || idx + 1),
                    label: p.label || "",
                    awg: p.awg || "",
                    breaker: p.breaker || "",
                    notes: p.notes || "",
                    color,
                    stripeColor,
                    colorName,
                };
            });
        }
        return makePinsArray(preset.pinCount || 1);
    }

    function centerWorldCoords() {
        const svg = document.getElementById("schematicSvg");
        const rect = svg.getBoundingClientRect();
        return screenToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
    }

    function handleAddConnectorPreset(preset) {
        if (!canEdit()) return openAuthModal();
        const page = activePage();
        if (!page) return;
        pushUndo();

        const selectedBox = state.selection && state.selection.type === "box"
            ? page.boxes.find((b) => b.id === state.selection.id)
            : null;

        if (selectedBox) {
            const newConn = {
                id: uid("conn"),
                label: preset.shortName || preset.name,
                presetId: preset.id,
                side: "bottom",
                offset: 0.5,
                layout: preset.layout || "single",
                orientation: normalizeConnOrientation(preset.orientation),
                gender: normalizeConnGender(preset.gender),
                hideWireLabels: false,
                pins: makePinsFromPreset(preset),
            };
            if (isFreeformBox(selectedBox)) {
                const slot = findFreeConnectorSlot(selectedBox, measureConnector(newConn));
                newConn.rx = slot.rx;
                newConn.ry = slot.ry;
                newConn.labelPos = "bottom";
            }
            selectedBox.connectors.push(newConn);
            ensureBoxFitsConnectors(selectedBox);
            state.expandedConnectorId = newConn.id;
            renderAll();
            return;
        }

        const pins = makePinsFromPreset(preset);
        const box = {
            id: uid("box"),
            label: preset.name,
            subtitle: preset.description || `${pins.length}-Pin Connector`,
            x: 80,
            y: 80,
            width: 170,
            height: 110,
            color: "#1e293b",
            connectors: [
                {
                    id: uid("conn"),
                    label: preset.shortName || preset.name,
                    presetId: preset.id,
                    side: "bottom",
                    offset: 0.5,
                    layout: preset.layout || "single",
                    orientation: normalizeConnOrientation(preset.orientation),
                    gender: normalizeConnGender(preset.gender),
                    hideWireLabels: false,
                    pins,
                },
            ],
        };
        ensureBoxFitsConnectors(box);
        const pos = findCleanGridBoxPosition(page, box);
        box.x = pos.x;
        box.y = pos.y;
        page.boxes.push(box);
        state.selection = { type: "box", id: box.id };
        state.expandedConnectorId = box.connectors[0].id;
        if (state.componentsView.open) {
            toggleComponentsView(false);
        }
        renderAll();
        closeMobileDrawers();
        fitViewToContent({ maxZoom: 1.0 });
    }

    // =========================================================================
    // PIN COPY / MULTI-APPLY & SAVED CONNECTOR LIBRARY MODALS
    // =========================================================================
    function copyConnectorPins(box, conn) {
        const snapPins = (conn.pins || []).map((p, idx) => {
            const color = normalizeHexColor(p.color);
            const stripeColor = color ? normalizeHexColor(p.stripeColor) : "";
            return {
                number: String(p.number || idx + 1),
                label: p.label || "",
                awg: p.awg || "",
                breaker: p.breaker || "",
                notes: p.notes || "",
                color,
                stripeColor,
                colorName: color ? (String(p.colorName || "").trim() || computeWireColorName(color, stripeColor)) : "",
            };
        });
        const copied = {
            sourceLabel: `${box.label} · ${conn.label || "Connector"}`,
            layout: conn.layout || "single",
            pins: snapPins,
        };
        state.copiedPinout = copied;
        try {
            sessionStorage.setItem("sw_copied_pinout", JSON.stringify(copied));
        } catch (_) {}
        renderInspector();
    }

    function applyPinDefinitionsToConnector(box, targetConn, sourcePins) {
        if (!Array.isArray(targetConn.pins)) targetConn.pins = [];
        for (let i = 0; i < sourcePins.length; i++) {
            const src = sourcePins[i];
            const color = normalizeHexColor(src.color);
            const stripeColor = color ? normalizeHexColor(src.stripeColor) : "";
            const colorName = color ? (String(src.colorName || "").trim() || computeWireColorName(color, stripeColor)) : "";
            if (i < targetConn.pins.length) {
                if (src.number) targetConn.pins[i].number = normalizePinNumberToken(src.number) || targetConn.pins[i].number;
                targetConn.pins[i].label = src.label || "";
                targetConn.pins[i].awg = src.awg || "";
                targetConn.pins[i].breaker = src.breaker || "";
                targetConn.pins[i].notes = src.notes || "";
                targetConn.pins[i].color = color;
                targetConn.pins[i].stripeColor = stripeColor;
                targetConn.pins[i].colorName = colorName;
            } else {
                targetConn.pins.push({
                    id: uid("pin"),
                    number: String(src.number || i + 1),
                    label: src.label || "",
                    awg: src.awg || "",
                    breaker: src.breaker || "",
                    notes: src.notes || "",
                    color,
                    stripeColor,
                    colorName,
                });
            }
        }
        ensureBoxFitsConnectors(box);
    }

    function pasteConnectorPins(box, targetConn) {
        if (!canEdit() || !state.copiedPinout || !Array.isArray(state.copiedPinout.pins)) return;
        pushUndo();
        applyPinDefinitionsToConnector(box, targetConn, state.copiedPinout.pins);
        const page = activePage();
        if (page) recomputePagePinIndex(page);
        renderAll();
    }

    function closeApplyPinsModal() {
        const modal = document.getElementById("applyPinsModal");
        if (modal) modal.hidden = true;
        state.applyPinsSource = null;
    }

    function openApplyPinsModal(sourcePage, sourceBox, sourceConn) {
        if (!canEdit()) return openAuthModal();
        const modal = document.getElementById("applyPinsModal");
        const summary = document.getElementById("applyPinsSourceSummary");
        const list = document.getElementById("applyPinsTargetList");
        const errEl = document.getElementById("applyPinsErrorMsg");
        if (!modal || !list || !state.project) return;
        if (errEl) errEl.hidden = true;

        const srcPins = (sourceConn.pins || []).map((p, idx) => {
            const color = normalizeHexColor(p.color);
            const stripeColor = color ? normalizeHexColor(p.stripeColor) : "";
            return {
                number: String(p.number || idx + 1),
                label: p.label || "",
                awg: p.awg || "",
                breaker: p.breaker || "",
                notes: p.notes || "",
                color,
                stripeColor,
                colorName: color ? (String(p.colorName || "").trim() || computeWireColorName(color, stripeColor)) : "",
            };
        });
        state.applyPinsSource = {
            pageId: sourcePage.id,
            boxId: sourceBox.id,
            connId: sourceConn.id,
            label: `${sourceBox.label} · ${sourceConn.label || "Connector"}`,
            pins: srcPins,
        };

        if (summary) {
            const labeledCount = srcPins.filter((p) => p.label.trim()).length;
            summary.textContent = `Source: ${state.applyPinsSource.label} (${srcPins.length} pins, ${labeledCount} labeled)`;
        }

        const orderedPages = [
            sourcePage,
            ...(state.project.pages || []).filter((p) => p.id !== sourcePage.id),
        ];
        const children = [];
        for (const pg of orderedPages) {
            const targets = [];
            for (const bx of pg.boxes || []) {
                for (const cn of bx.connectors || []) {
                    if (pg.id === sourcePage.id && cn.id === sourceConn.id) continue;
                    targets.push({ pg, bx, cn });
                }
            }
            if (targets.length === 0) continue;
            children.push(domEl("div", { className: "cad-apply-sheet-hdr", textContent: pg.name }));
            for (const { bx, cn } of targets) {
                const pinLen = (cn.pins || []).length;
                children.push(
                    domEl("label", { className: "cad-apply-target-row" }, [
                        domEl("span", { className: "cad-apply-target-left" }, [
                            domEl("input", {
                                type: "checkbox",
                                className: "apply-pin-target-cb",
                                "data-page-id": pg.id,
                                "data-box-id": bx.id,
                                "data-conn-id": cn.id,
                                "data-pin-count": String(pinLen),
                            }),
                            domEl("span", { textContent: `${bx.label} · ${cn.label || "Connector"}` }),
                        ]),
                        domEl("span", { className: "cad-conn-pins-pill", textContent: `${pinLen}p` }),
                    ])
                );
            }
        }

        if (children.length === 0) {
            list.replaceChildren(
                domEl("div", { className: "cad-micro-note", textContent: "No other connectors exist in this project yet." })
            );
        } else {
            list.replaceChildren(...children);
        }
        modal.hidden = false;
    }

    function closeConnectorLibraryModal() {
        closePinColorPopover();
        closeBulkPinPasteModal();
        const modal = document.getElementById("connectorLibraryModal");
        if (modal) modal.hidden = true;
        state.libraryModalState = { editingId: null, pins: [] };
    }

    // =========================================================================
    // BULK PIN PASTE (CSV / GOOGLE SHEETS)
    // =========================================================================
    const WIRE_COLOR_NAME_MAP = {
        red: "#ef4444",
        blk: "#1e293b",
        black: "#1e293b",
        wht: "#94a3b8",
        white: "#94a3b8",
        blu: "#2563eb",
        blue: "#2563eb",
        sky: "#0284c7",
        "light blue": "#0284c7",
        "lt blue": "#0284c7",
        grn: "#16a34a",
        green: "#16a34a",
        yel: "#eab308",
        yellow: "#eab308",
        org: "#f97316",
        orn: "#f97316",
        orange: "#f97316",
        pur: "#9333ea",
        purp: "#9333ea",
        purple: "#9333ea",
        violet: "#9333ea",
        vio: "#9333ea",
        brn: "#92400e",
        brown: "#92400e",
        pnk: "#ec4899",
        pink: "#ec4899",
        cyn: "#06b6d4",
        cyan: "#06b6d4",
        gray: "#64748b",
        grey: "#64748b",
        slate: "#334155",
        tan: "#d97706",
        gold: "#d97706",
    };

    function splitDelimitedLine(line, delim) {
        if (delim === "\t") return line.split("\t");
        const out = [];
        let cur = "";
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (inQuotes) {
                if (ch === '"' && line[i + 1] === '"') {
                    cur += '"';
                    i += 1;
                } else if (ch === '"') {
                    inQuotes = false;
                } else {
                    cur += ch;
                }
            } else if (ch === '"') {
                inQuotes = true;
            } else if (ch === delim) {
                out.push(cur);
                cur = "";
            } else {
                cur += ch;
            }
        }
        out.push(cur);
        return out;
    }

    function resolveSingleColorToken(token) {
        const clean = String(token || "").trim().toLowerCase();
        if (!clean) return "";
        const hex = normalizeHexColor(clean);
        if (hex) return hex;
        if (WIRE_COLOR_NAME_MAP[clean]) return WIRE_COLOR_NAME_MAP[clean];
        for (const c of state.catalog?.wireColors || []) {
            if (String(c.name || "").trim().toLowerCase() === clean) {
                return normalizeHexColor(c.hex);
            }
        }
        return "";
    }

    function parseColorSpec(raw) {
        const s = String(raw || "").trim();
        if (!s) return null;
        const direct = resolveSingleColorToken(s);
        if (direct) return { color: direct, stripeColor: "" };
        const sepMatch = s.match(/^\s*([^/-]+?)\s*[/\-]\s*([^/-]+?)\s*$/);
        if (sepMatch) {
            const c1 = resolveSingleColorToken(sepMatch[1]);
            const c2 = resolveSingleColorToken(sepMatch[2]);
            if (c1 && c2) {
                return { color: c1, stripeColor: c2 === c1 ? "" : c2 };
            }
        }
        return null;
    }

    function normalizePinNumberToken(raw) {
        let s = String(raw || "").trim();
        s = s.replace(/^(?:pin\s*|#)\s*/i, "").trim();
        return s.slice(0, 12);
    }

    function nextPinNumber(pins) {
        let maxNum = 0;
        for (const p of pins || []) {
            if (p && /^\d+$/.test(String(p.number || "").trim())) {
                maxNum = Math.max(maxNum, parseInt(String(p.number).trim(), 10));
            }
        }
        return String(Math.max(maxNum + 1, (pins ? pins.length : 0) + 1));
    }

    function looksLikePinNumberToken(val) {
        const s = String(val || "").trim();
        if (!s) return false;
        if (/^(?:pin\s*)?\d{1,3}$/i.test(s)) return true;
        if (/^[A-Za-z]$/.test(s)) return true;
        return false;
    }

    function looksLikeAwgToken(val) {
        const s = String(val || "").trim();
        return /^(?:#?\d{1,2}\s*awg|awg\s*#?\d{1,2}|(?:1[0-9]|2[0-8]|30|[2468]))$/i.test(s);
    }

    function extractAwgValue(val) {
        const m = String(val || "").match(/\b(\d{1,2})\b/);
        return m ? m[1] : String(val || "").trim().slice(0, 16);
    }

    function looksLikeBreakerToken(val) {
        const s = String(val || "").trim();
        return /^(?:\d+(?:\.\d+)?\s*A|cb\s*[:#-]?\s*\S+)$/i.test(s);
    }

    function parseBulkPinsText(rawText) {
        const normalized = String(rawText || "").replace(/\r\n?/g, "\n");
        const lines = normalized.split("\n");
        while (lines.length > 0 && !lines[0].trim()) lines.shift();
        while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
        if (lines.length === 0) return { pins: [], detectedFields: [] };

        let rows;
        if (lines.length === 1) {
            const single = lines[0];
            if (single.includes("\t")) {
                rows = splitDelimitedLine(single, "\t").map((cell) => [cell.trim()]);
            } else if (single.includes(",")) {
                rows = splitDelimitedLine(single, ",").map((cell) => [cell.trim()]);
            } else {
                rows = [[single.trim()]];
            }
        } else {
            const hasTabs = lines.some((l) => l.includes("\t"));
            if (hasTabs) {
                rows = lines.map((l) => splitDelimitedLine(l, "\t").map((c) => c.trim()));
            } else {
                const commaRows = lines.map((l) => splitDelimitedLine(l, ","));
                const multiCommaLines = commaRows.filter((r) => r.length >= 2 && r.some((c) => c.trim())).length;
                if (multiCommaLines >= 2) {
                    rows = commaRows.map((r) => r.map((c) => c.trim()));
                } else {
                    rows = lines.map((l) => [l.trim()]);
                }
            }
        }

        // Check for header row
        const headerRoles = {
            pin: ["pin", "pin #", "pin#", "#", "num", "number", "no"],
            label: ["label", "pin label", "name", "signal", "function", "description", "wire", "circuit"],
            awg: ["awg", "gauge", "wire gauge", "size"],
            color: ["color", "wire color", "colour"],
            stripe: ["stripe", "stripe color", "tracer"],
            breaker: ["breaker", "cb", "fuse"],
            notes: ["notes", "note", "comment", "comments"],
        };
        const colRoleMap = new Map();
        const firstRow = rows[0] || [];
        let headerHits = 0;
        if (rows.length >= 2) {
            firstRow.forEach((cell, idx) => {
                const lc = cell.trim().toLowerCase();
                for (const [role, aliases] of Object.entries(headerRoles)) {
                    if (aliases.includes(lc) && !Array.from(colRoleMap.values()).includes(role)) {
                        colRoleMap.set(idx, role);
                        headerHits += 1;
                        break;
                    }
                }
            });
        }
        const hasHeader = headerHits >= 2 || (firstRow.length === 1 && colRoleMap.get(0) === "label");
        const dataRows = hasHeader ? rows.slice(1) : rows;
        const maxCols = Math.max(1, ...dataRows.map((r) => r.length));

        const fieldsSet = new Set(["labels"]);
        const parsed = [];

        if (hasHeader) {
            for (const row of dataRows) {
                if (parsed.length >= 128) break;
                const entry = { number: "", label: "", awg: "", color: "", stripeColor: "", breaker: "", notes: "" };
                row.forEach((cell, cIdx) => {
                    const role = colRoleMap.get(cIdx);
                    if (!cell) return;
                    if (role === "pin") {
                        entry.number = normalizePinNumberToken(cell);
                        if (entry.number) fieldsSet.add("pin #s");
                    } else if (role === "label") entry.label = cell.slice(0, 120);
                    else if (role === "awg") {
                        entry.awg = extractAwgValue(cell);
                        if (entry.awg) fieldsSet.add("AWG");
                    } else if (role === "color") {
                        const cSpec = parseColorSpec(cell);
                        if (cSpec) {
                            entry.color = cSpec.color;
                            if (cSpec.stripeColor) entry.stripeColor = cSpec.stripeColor;
                            fieldsSet.add("colors");
                        }
                    } else if (role === "stripe") {
                        const cSpec = parseColorSpec(cell);
                        if (cSpec && cSpec.color) {
                            entry.stripeColor = cSpec.color;
                            fieldsSet.add("colors");
                        }
                    } else if (role === "breaker") {
                        entry.breaker = cell.slice(0, 24);
                        if (entry.breaker) fieldsSet.add("breaker");
                    } else if (role === "notes") {
                        entry.notes = cell.slice(0, 400);
                        if (entry.notes) fieldsSet.add("notes");
                    }
                });
                parsed.push(entry);
            }
        } else {
            const nonEmptyRows = dataRows.filter((r) => r.some((c) => c));
            const leadPinCol = maxCols >= 2 && nonEmptyRows.length > 0 &&
                nonEmptyRows.filter((r) => looksLikePinNumberToken(r[0])).length >= Math.ceil(nonEmptyRows.length * 0.7);
            const labelCol = leadPinCol ? 1 : 0;

            for (const row of dataRows) {
                if (parsed.length >= 128) break;
                const pinNum = leadPinCol ? normalizePinNumberToken(row[0]) : "";
                if (pinNum) fieldsSet.add("pin #s");
                const entry = {
                    number: pinNum,
                    label: String(row[labelCol] || "").slice(0, 120),
                    awg: "",
                    color: "",
                    stripeColor: "",
                    breaker: "",
                    notes: "",
                };
                for (let cIdx = labelCol + 1; cIdx < row.length; cIdx++) {
                    const cell = String(row[cIdx] || "").trim();
                    if (!cell) continue;
                    const cSpec = !entry.color ? parseColorSpec(cell) : null;
                    if (cSpec) {
                        entry.color = cSpec.color;
                        entry.stripeColor = cSpec.stripeColor;
                        fieldsSet.add("colors");
                    } else if (!entry.awg && looksLikeAwgToken(cell)) {
                        entry.awg = extractAwgValue(cell);
                        fieldsSet.add("AWG");
                    } else if (!entry.breaker && looksLikeBreakerToken(cell)) {
                        entry.breaker = cell.slice(0, 24);
                        fieldsSet.add("breaker");
                    } else if (!entry.notes) {
                        entry.notes = cell.slice(0, 400);
                        fieldsSet.add("notes");
                    } else {
                        entry.notes = `${entry.notes} · ${cell}`.slice(0, 400);
                    }
                }
                parsed.push(entry);
            }
        }

        return { pins: parsed, detectedFields: Array.from(fieldsSet) };
    }

    function applyParsedPinsToPinArray(targetPins, parsedPins, startIdx, expand, makeNewPin) {
        if (!Array.isArray(targetPins) || !Array.isArray(parsedPins) || parsedPins.length === 0) return 0;
        let updated = 0;
        for (let i = 0; i < parsedPins.length; i++) {
            const idx = startIdx + i;
            if (idx >= 128) break;
            if (idx >= targetPins.length) {
                if (!expand) break;
                while (targetPins.length <= idx && targetPins.length < 128) {
                    targetPins.push(makeNewPin(String(targetPins.length + 1)));
                }
            }
            const dst = targetPins[idx];
            const src = parsedPins[i];
            if (!dst || !src) continue;
            if (src.number) dst.number = src.number;
            if (src.label !== undefined) dst.label = src.label;
            if (src.awg) dst.awg = src.awg;
            if (src.color) {
                dst.color = src.color;
                dst.stripeColor = src.stripeColor || "";
                dst.colorName = computeWireColorName(dst.color, dst.stripeColor);
            }
            if (src.breaker) dst.breaker = src.breaker;
            if (src.notes) dst.notes = src.notes;
            updated += 1;
        }
        return updated;
    }

    function closeBulkPinPasteModal() {
        const modal = document.getElementById("bulkPinPasteModal");
        if (modal) modal.hidden = true;
        state.bulkPinTarget = null;
    }

    function updateBulkPinPreview() {
        const textarea = document.getElementById("bulkPinTextarea");
        const preview = document.getElementById("bulkPinPreview");
        const startEl = document.getElementById("bulkPinStartIndex");
        if (!textarea || !preview) return;
        const startNum = Math.max(1, Math.min(128, parseInt(startEl?.value || "1", 10) || 1));
        const { pins, detectedFields } = parseBulkPinsText(textarea.value);
        if (pins.length === 0) {
            preview.replaceChildren(
                domEl("span", { textContent: "Paste pin names above to preview what will be applied." })
            );
            return;
        }
        const summary = `Detected ${pins.length} pin${pins.length === 1 ? "" : "s"} (${detectedFields.join(", ")}) starting at Pin #${startNum}:`;
        const chips = pins.slice(0, 10).map((p, idx) =>
            domEl("span", { className: "cad-bulk-chip", title: p.label || "(blank)" }, [
                p.color
                    ? domEl("span", {
                          className: "cad-bulk-chip-dot",
                          style: {
                              background: p.stripeColor
                                  ? `repeating-linear-gradient(135deg, ${p.color} 0 3px, ${p.stripeColor} 3px 5px)`
                                  : p.color,
                          },
                      })
                    : null,
                domEl("span", { textContent: `${p.number || (startNum + idx)}: ${p.label || "(blank)"}` }),
            ])
        );
        if (pins.length > 10) {
            chips.push(domEl("span", { className: "cad-bulk-chip", textContent: `+${pins.length - 10} more…` }));
        }
        preview.replaceChildren(
            domEl("div", { textContent: summary }),
            domEl("div", { className: "cad-bulk-preview-chips" }, chips)
        );
    }

    function openBulkPinPasteModal(target) {
        if (!target) return;
        if (target.mode === "connector" && !canEdit()) return openAuthModal();
        const modal = document.getElementById("bulkPinPasteModal");
        const summary = document.getElementById("bulkPinTargetSummary");
        const textarea = document.getElementById("bulkPinTextarea");
        const startEl = document.getElementById("bulkPinStartIndex");
        const expandEl = document.getElementById("bulkPinExpandCheck");
        const errEl = document.getElementById("bulkPinErrorMsg");
        if (!modal || !textarea) return;

        state.bulkPinTarget = target;
        if (summary) {
            if (target.mode === "library") {
                const count = (state.libraryModalState.pins || []).length;
                summary.textContent = `Target: Library Connector (${count} pins currently defined)`;
            } else {
                const count = (target.conn?.pins || []).length;
                summary.textContent = `Target: ${target.box.label} · ${target.conn.label || "Connector"} (${count} pins)`;
            }
        }
        textarea.value = "";
        if (startEl) startEl.value = "1";
        if (expandEl) expandEl.checked = true;
        if (errEl) errEl.hidden = true;
        updateBulkPinPreview();
        modal.hidden = false;
        requestAnimationFrame(() => textarea.focus());
    }

    function closeWireGroupModal() {
        const modal = document.getElementById("wireGroupModal");
        if (modal) modal.hidden = true;
        state.wireGroupModalState = null;
    }

    function syncWireGroupModalDrainUi() {
        const shieldedCheck = document.getElementById("wireGroupShieldedCheck");
        const drainRow = document.getElementById("wireGroupDrainRow");
        const drainMode = document.getElementById("wireGroupDrainMode");
        const drainNoteWrap = document.getElementById("wireGroupDrainNoteWrap");
        const isShielded = Boolean(shieldedCheck && shieldedCheck.checked);
        if (drainRow) drainRow.hidden = !isShielded;
        if (drainNoteWrap) {
            drainNoteWrap.hidden = !isShielded || !drainMode || drainMode.value !== "label";
        }
    }

    function openWireGroupModal(opts = {}) {
        const page = activePage();
        if (!page || !canEdit()) {
            if (!canEdit()) openAuthModal();
            return;
        }
        const modal = document.getElementById("wireGroupModal");
        const titleEl = document.getElementById("wireGroupModalTitle");
        const summaryEl = document.getElementById("wireGroupContextSummary");
        const nameEl = document.getElementById("wireGroupNameInput");
        const shieldedEl = document.getElementById("wireGroupShieldedCheck");
        const twistedEl = document.getElementById("wireGroupTwistedCheck");
        const showLabelEl = document.getElementById("wireGroupShowLabelCheck");
        const drainEl = document.getElementById("wireGroupDrainMode");
        const drainNoteEl = document.getElementById("wireGroupDrainNoteInput");
        const checklistEl = document.getElementById("wireGroupChecklist");
        const errEl = document.getElementById("wireGroupErrorMsg");
        const submitBtn = document.getElementById("saveWireGroupBtn");
        if (!modal || !checklistEl) return;
        if (errEl) errEl.hidden = true;

        let editingGroup = null;
        if (opts.editingGroupId) {
            editingGroup = (page.wireGroups || []).find((g) => g.id === opts.editingGroupId) || null;
        }

        const boxId = opts.boxId || null;
        const connId = opts.connId || (editingGroup ? editingGroup.sourceConnectorId : null);
        let targetBox = boxId ? (page.boxes || []).find((b) => b.id === boxId) : null;
        let targetConn = targetBox && connId ? (targetBox.connectors || []).find((c) => c.id === connId) : null;
        if (!targetConn && connId) {
            for (const b of page.boxes || []) {
                const found = (b.connectors || []).find((c) => c.id === connId);
                if (found) {
                    targetBox = b;
                    targetConn = found;
                    break;
                }
            }
        }

        const candidateItems = [];
        const seenWireIds = new Set();
        const addCandidate = (w, labelPrefix = "") => {
            if (!w || seenWireIds.has(w.id)) return;
            seenWireIds.add(w.id);
            const epA = resolveEndpointGeom(page, w.from);
            const epB = resolveEndpointGeom(page, w.to);
            const existingGroup = getWireGroupForWire(page, w.id);
            candidateItems.push({
                wire: w,
                title: labelPrefix ? `${labelPrefix} — ${computeAutoWireLabel(page, w)}` : computeAutoWireLabel(page, w),
                sub: `${formatEndpointLabel(epA)} ↔ ${formatEndpointLabel(epB)}`,
                existingGroup,
            });
        };

        if (targetBox && targetConn) {
            for (const item of getWiresConnectedToConnector(page, targetBox.id, targetConn.id)) {
                const pinDesc = item.pinLabel ? `Pin ${item.pinNum} (${item.pinLabel})` : `Pin ${item.pinNum}`;
                addCandidate(item.wire, pinDesc);
            }
        }
        if (editingGroup) {
            for (const wid of editingGroup.wireIds || []) {
                const w = (page.wires || []).find((x) => x.id === wid);
                if (w) addCandidate(w, "");
            }
        }
        if (Array.isArray(opts.wireIds) && opts.wireIds.length > 0) {
            for (const wid of opts.wireIds) {
                const w = (page.wires || []).find((x) => x.id === wid);
                if (w) addCandidate(w, "");
            }
        }
        if (candidateItems.length === 0) {
            for (const w of page.wires || []) {
                addCandidate(w, "");
            }
        }

        const precheckedSet = new Set();
        if (editingGroup) {
            (editingGroup.wireIds || []).forEach((id) => precheckedSet.add(id));
        } else if (Array.isArray(opts.precheckWireIds) && opts.precheckWireIds.length > 0) {
            opts.precheckWireIds.forEach((id) => precheckedSet.add(id));
        } else if (Array.isArray(opts.wireIds) && opts.wireIds.length > 0) {
            opts.wireIds.forEach((id) => precheckedSet.add(id));
        } else {
            candidateItems.forEach((it) => precheckedSet.add(it.wire.id));
        }

        state.wireGroupModalState = {
            editingGroupId: editingGroup ? editingGroup.id : null,
            boxId: targetBox ? targetBox.id : null,
            connId: targetConn ? targetConn.id : null,
        };

        if (titleEl) {
            titleEl.textContent = editingGroup ? "Edit Wire Group / Cable" : "Group Wires / Multi-Conductor Cable";
        }
        if (submitBtn) {
            submitBtn.textContent = editingGroup ? "Save Group" : "Create Group";
        }
        if (summaryEl) {
            if (targetBox && targetConn) {
                summaryEl.textContent = `Connector: ${targetBox.label} · ${targetConn.label || "Connector"} (${candidateItems.length} connected wire${candidateItems.length === 1 ? "" : "s"})`;
            } else {
                summaryEl.textContent = `${candidateItems.length} wire${candidateItems.length === 1 ? "" : "s"} available`;
            }
        }

        if (nameEl) nameEl.value = editingGroup ? (editingGroup.name || "") : (opts.name || "");
        if (shieldedEl) shieldedEl.checked = editingGroup ? Boolean(editingGroup.shielded) : (opts.shielded !== undefined ? Boolean(opts.shielded) : true);
        if (twistedEl) twistedEl.checked = editingGroup ? Boolean(editingGroup.twisted) : Boolean(opts.twisted);
        if (showLabelEl) showLabelEl.checked = editingGroup ? Boolean(editingGroup.showLabel) : Boolean(opts.showLabel);
        if (drainEl) drainEl.value = editingGroup ? (editingGroup.drainMode || "gnd") : (opts.drainMode || "gnd");
        if (drainNoteEl) drainNoteEl.value = editingGroup ? (editingGroup.drainNote || "") : (opts.drainNote || "");
        syncWireGroupModalDrainUi();

        if (candidateItems.length === 0) {
            checklistEl.replaceChildren(
                domEl("div", { className: "cad-micro-note", textContent: "No wires available to group." })
            );
        } else {
            checklistEl.replaceChildren(
                ...candidateItems.map((it) => {
                    const cb = domEl("input", {
                        type: "checkbox",
                        className: "cad-wire-group-member-cb",
                        value: it.wire.id,
                        checked: precheckedSet.has(it.wire.id),
                    });
                    const colorStyle = it.wire.stripeColor
                        ? `repeating-linear-gradient(135deg, ${it.wire.color || "#334155"} 0 3px, ${it.wire.stripeColor} 3px 6px)`
                        : (it.wire.color || "#334155");
                    return domEl("label", { className: "cad-wire-group-check-row" }, [
                        cb,
                        domEl("span", { className: "cad-wire-group-color-dot", style: { background: colorStyle } }),
                        domEl("span", {
                            style: { flex: 1, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
                            textContent: it.title,
                            title: it.sub,
                        }),
                        it.existingGroup && (!editingGroup || it.existingGroup.id !== editingGroup.id)
                            ? domEl("span", {
                                  className: "cad-micro-note",
                                  textContent: `(${formatWireGroupDefaultName(it.existingGroup)})`,
                              })
                            : null,
                    ]);
                })
            );
        }

        modal.hidden = false;
        requestAnimationFrame(() => nameEl?.focus());
    }

    function renderLibConnPinsList() {
        const list = document.getElementById("libConnPinsList");
        const countInput = document.getElementById("libConnPinCountInput");
        if (!list) return;
        const prevScroll = list.scrollTop;
        const pins = state.libraryModalState.pins || [];
        if (countInput) countInput.value = String(pins.length);

        list.replaceChildren(
            ...pins.map((p, idx) =>
                domEl("div", { className: "cad-lib-pin-row" }, [
                    domEl("input", {
                        type: "text",
                        className: "cad-pin-num-input",
                        value: String(p.number || idx + 1),
                        maxlength: "12",
                        "aria-label": `Library pin ${idx + 1} number`,
                        title: "Edit pin number (e.g. skip unpopulated pins)",
                        onInput: (e) => {
                            p.number = normalizePinNumberToken(e.target.value);
                        },
                        onBlur: (e) => {
                            const nextNum = normalizePinNumberToken(e.target.value) || String(idx + 1);
                            p.number = nextNum;
                            e.target.value = nextNum;
                        },
                    }),
                    makePinColorButton(p, false, (color, stripeColor) => {
                        p.color = color;
                        p.stripeColor = stripeColor;
                        p.colorName = computeWireColorName(color, stripeColor);
                    }),
                    domEl("input", {
                        type: "text",
                        className: "cad-input cad-input-sm",
                        placeholder: "Pin label...",
                        value: p.label || "",
                        maxlength: "120",
                        onInput: (e) => { p.label = e.target.value; },
                        onPaste: (e) => {
                            const txt = e.clipboardData?.getData("text/plain") || "";
                            if (!txt.includes("\n") && !txt.includes("\t")) return;
                            const { pins: parsedPins } = parseBulkPinsText(txt);
                            if (parsedPins.length <= 1 && !txt.includes("\t")) return;
                            e.preventDefault();
                            applyParsedPinsToPinArray(
                                state.libraryModalState.pins,
                                parsedPins,
                                idx,
                                true,
                                (num) => ({ number: num, label: "", awg: "", breaker: "", notes: "", color: "", stripeColor: "" })
                            );
                            renderLibConnPinsList();
                        },
                    }),
                    domEl("input", {
                        type: "text",
                        className: "cad-input cad-input-sm",
                        placeholder: "AWG",
                        value: p.awg || "",
                        maxlength: "16",
                        onInput: (e) => { p.awg = e.target.value; },
                    }),
                    domEl("input", {
                        type: "text",
                        className: "cad-input cad-input-sm",
                        placeholder: "CB",
                        value: p.breaker || "",
                        maxlength: "24",
                        onInput: (e) => { p.breaker = e.target.value; },
                    }),
                    domEl("input", {
                        type: "text",
                        className: "cad-input cad-input-sm",
                        placeholder: "Notes...",
                        value: p.notes || "",
                        maxlength: "400",
                        onInput: (e) => { p.notes = e.target.value; },
                    }),
                ])
            )
        );
        list.scrollTop = prevScroll;
    }

    function openConnectorLibraryModal({ editingPreset = null, fromConnector = null, fromBox = null } = {}) {
        if (!state.auth.authenticated) {
            openAuthModal("login");
            return;
        }
        const modal = document.getElementById("connectorLibraryModal");
        const titleEl = document.getElementById("connectorLibraryModalTitle");
        const nameEl = document.getElementById("libConnName");
        const shortEl = document.getElementById("libConnShortName");
        const layoutEl = document.getElementById("libConnLayout");
        const genderEl = document.getElementById("libConnGender");
        const descEl = document.getElementById("libConnDesc");
        const errEl = document.getElementById("libConnErrorMsg");
        const submitBtn = document.getElementById("libConnSubmitBtn");
        if (!modal) return;
        if (errEl) errEl.hidden = true;

        let pins = [];
        if (editingPreset) {
            state.libraryModalState.editingId = editingPreset.id;
            if (titleEl) titleEl.textContent = "Edit Saved Connector";
            if (submitBtn) submitBtn.textContent = "Save Changes";
            if (nameEl) nameEl.value = editingPreset.name || "";
            if (shortEl) shortEl.value = editingPreset.shortName || "";
            if (layoutEl) layoutEl.value = editingPreset.layout || "single";
            if (genderEl) genderEl.value = normalizeConnGender(editingPreset.gender);
            if (descEl) descEl.value = editingPreset.description || "";
            pins = (editingPreset.pins || []).map((p, idx) => {
                const color = normalizeHexColor(p.color);
                const stripeColor = color ? normalizeHexColor(p.stripeColor) : "";
                return {
                    number: String(p.number || idx + 1),
                    label: p.label || "",
                    awg: p.awg || "",
                    breaker: p.breaker || "",
                    notes: p.notes || "",
                    color,
                    stripeColor,
                    colorName: color ? (String(p.colorName || "").trim() || computeWireColorName(color, stripeColor)) : "",
                };
            });
        } else if (fromConnector) {
            state.libraryModalState.editingId = null;
            if (titleEl) titleEl.textContent = "Save Connector to Library";
            if (submitBtn) submitBtn.textContent = "Save to Library";
            const connLbl = (fromConnector.label || "").trim();
            const boxLbl = (fromBox?.label || "").trim();
            const defaultName = boxLbl && connLbl ? `${boxLbl} ${connLbl}` : (connLbl || boxLbl || "Custom Connector");
            if (nameEl) nameEl.value = defaultName.slice(0, 80);
            if (shortEl) shortEl.value = (connLbl || defaultName).slice(0, 32);
            if (layoutEl) layoutEl.value = fromConnector.layout || "single";
            if (genderEl) genderEl.value = normalizeConnGender(fromConnector.gender);
            if (descEl) descEl.value = "";
            pins = (fromConnector.pins || []).map((p, idx) => {
                const color = normalizeHexColor(p.color);
                const stripeColor = color ? normalizeHexColor(p.stripeColor) : "";
                return {
                    number: String(p.number || idx + 1),
                    label: p.label || "",
                    awg: p.awg || "",
                    breaker: p.breaker || "",
                    notes: p.notes || "",
                    color,
                    stripeColor,
                    colorName: color ? (String(p.colorName || "").trim() || computeWireColorName(color, stripeColor)) : "",
                };
            });
        } else {
            state.libraryModalState.editingId = null;
            if (titleEl) titleEl.textContent = "Define Saved Connector";
            if (submitBtn) submitBtn.textContent = "Save to Library";
            if (nameEl) nameEl.value = "";
            if (shortEl) shortEl.value = "";
            if (layoutEl) layoutEl.value = "dual-dsub";
            if (genderEl) genderEl.value = "";
            if (descEl) descEl.value = "";
            for (let i = 1; i <= 9; i++) {
                pins.push({ number: String(i), label: "", awg: "", breaker: "", notes: "", color: "", stripeColor: "", colorName: "" });
            }
        }
        if (pins.length === 0) {
            pins.push({ number: "1", label: "", awg: "", breaker: "", notes: "", color: "", stripeColor: "", colorName: "" });
        }
        state.libraryModalState.pins = pins;
        renderLibConnPinsList();
        modal.hidden = false;
        requestAnimationFrame(() => nameEl?.focus());
    }

    function addBlankBox(mode = false) {
        if (!canEdit()) return openAuthModal();
        const page = activePage();
        if (!page) return;
        pushUndo();
        const isSystemBlock = mode === true || mode === "system";
        const isFreeform = mode === "freeform";
        const w = isFreeform ? 420 : 190;
        const h = isFreeform ? 320 : 110;
        const box = {
            id: uid("box"),
            label: isFreeform ? "Custom Interface Board" : (isSystemBlock ? "Avionics System" : "New Avionics Box"),
            subtitle: isFreeform ? "Freeform Layout" : (isSystemBlock ? "System Block" : ""),
            x: 80,
            y: 80,
            width: w,
            height: h,
            color: isFreeform ? "#334155" : (isSystemBlock ? "#0284c7" : "#1e293b"),
            ...(isFreeform ? { layoutMode: "freeform" } : {}),
            connectors: isSystemBlock
                ? [
                      {
                          id: uid("conn"),
                          label: "SV-NET",
                          presetId: "system-port",
                          side: "bottom",
                          offset: 0.5,
                          layout: "single",
                          hideWireLabels: false,
                          pins: makePinsArray(1),
                      },
                  ]
                : [],
        };
        const pos = findCleanGridBoxPosition(page, box);
        box.x = pos.x;
        box.y = pos.y;
        page.boxes.push(box);
        state.selection = { type: "box", id: box.id };
        if (state.componentsView.open) {
            toggleComponentsView(false);
        }
        renderAll();
        closeMobileDrawers();
        fitViewToContent({ maxZoom: 1.0 });
    }

    function addTextNote() {
        if (!canEdit()) return openAuthModal();
        const page = activePage();
        if (!page) return;
        pushUndo();
        const c = centerWorldCoords();
        page.notes = page.notes || [];
        const note = {
            id: uid("note"),
            x: snap(c.x - 140),
            y: snap(c.y - 16),
            text: "New schematic note",
        };
        page.notes.push(note);
        state.selection = { type: "note", id: note.id };
        state.multiSelectedIds.clear();
        renderAll();
        requestAnimationFrame(() => {
            const ta = document.querySelector(`[data-inspector-note-text="${note.id}"]`);
            if (ta) {
                ta.focus();
                ta.select();
            }
        });
    }

    function reorderProjectPages(fromIndex, toIndex) {
        const pages = state.project?.pages;
        if (!Array.isArray(pages) || pages.length < 2) return false;
        if (fromIndex < 0 || fromIndex >= pages.length || toIndex < 0 || toIndex >= pages.length) return false;
        if (fromIndex === toIndex) return false;
        pushUndo();
        const [moved] = pages.splice(fromIndex, 1);
        pages.splice(toIndex, 0, moved);
        renderPageTabs();
        renderInspector();
        return true;
    }

    function movePageByDelta(pageId, delta) {
        const pages = state.project?.pages;
        if (!Array.isArray(pages) || !canEdit()) return false;
        const idx = pages.findIndex((p) => p.id === pageId);
        if (idx < 0) return false;
        return reorderProjectPages(idx, idx + delta);
    }

    function switchToSheet(pageId, options = {}) {
        const { skipHistory = false, replaceUrl = false } = options || {};
        if (!pageId || !state.project) return;
        const page = (state.project.pages || []).find((p) => p.id === pageId);
        if (!page) return;
        state.activePageId = page.id;
        state.pendingInitialSheetSlug = "";
        state.selection = null;
        state.selectedConnector = null;
        state.pendingAutoConnect = null;
        state.multiSelectedIds.clear();
        state.componentsView.focusedBoxId = null;
        state.componentsView.focusedConnId = null;
        if (state.componentsView.open) {
            state.componentsView.scope = "sheet";
            closeCompWirePicker();
        }
        if (!state.componentsView.open) {
            recomputePagePinIndex(page);
            fitViewToContent();
        }
        if (!skipHistory) {
            syncSheetUrl({ replace: Boolean(replaceUrl) });
        }
        renderAll({ skipPinIndex: !state.componentsView.open });
        if (!state.componentsView.open) {
            schedulePostLayoutSvgRefresh(false);
        }
        const sheetIndex = (state.project.pages || []).findIndex((p) => p.id === page.id);
        emitEmbedMessage({
            type: "simple-wiring:sheet-change",
            sheetIndex,
            sheetName: page.name,
        });
    }

    function promptRenameSheet(page) {
        if (!page || !canEdit()) return;
        const nextName = prompt("Rename schematic sheet:", page.name);
        if (nextName && nextName.trim()) {
            pushUndo();
            page.name = nextName.trim();
            renderPageTabs();
            if (state.componentsView.open) renderComponentsView();
        }
    }

    function renderPageTabs() {
        const host = document.getElementById("pageTabsList");
        if (!host || !state.project) return;
        const pages = state.project.pages || [];
        const canDrag = canEdit() && pages.length > 1;
        const clearDropClasses = () => {
            host.querySelectorAll(".cad-page-tab").forEach((el) => {
                el.classList.remove("dragging", "drag-over-left", "drag-over-right");
            });
        };
        const allSheetsMode = state.componentsView.open && state.componentsView.scope === "project";
        host.replaceChildren(
            ...pages.map((p) => {
                const isActiveSheet = p.id === state.activePageId;
                const tabCls = isActiveSheet
                    ? (allSheetsMode ? "cad-page-tab sheet-context" : "cad-page-tab active")
                    : "cad-page-tab";
                return domEl("button", {
                    type: "button",
                    className: tabCls,
                    "data-page-id": p.id,
                    draggable: canDrag ? "true" : undefined,
                    textContent: `${p.mode === "system" ? "🧩" : "🔌"} ${p.name}`,
                    title: canDrag
                        ? "Click to switch sheet · Double-click to rename · Drag to reorder"
                        : canEdit()
                            ? "Click to switch sheet · Double-click to rename"
                            : "Click to switch sheet",
                    onClick: () => switchToSheet(p.id),
                    onDblclick: () => promptRenameSheet(p),
                    onDragstart: canDrag
                        ? (e) => {
                              state.draggingPageId = p.id;
                              e.currentTarget.classList.add("dragging");
                              if (e.dataTransfer) {
                                  e.dataTransfer.effectAllowed = "move";
                                  e.dataTransfer.setData("text/plain", p.id);
                              }
                          }
                        : null,
                    onDragover: canDrag
                        ? (e) => {
                              const dragId = state.draggingPageId || e.dataTransfer?.getData("text/plain");
                              if (!dragId || dragId === p.id) return;
                              e.preventDefault();
                              if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                              const rect = e.currentTarget.getBoundingClientRect();
                              const placeAfter = e.clientX > rect.left + rect.width / 2;
                              e.currentTarget.classList.toggle("drag-over-right", placeAfter);
                              e.currentTarget.classList.toggle("drag-over-left", !placeAfter);
                          }
                        : null,
                    onDragleave: canDrag
                        ? (e) => {
                              e.currentTarget.classList.remove("drag-over-left", "drag-over-right");
                          }
                        : null,
                    onDrop: canDrag
                        ? (e) => {
                              e.preventDefault();
                              const dragId = state.draggingPageId || e.dataTransfer?.getData("text/plain");
                              const rect = e.currentTarget.getBoundingClientRect();
                              const placeAfter = e.clientX > rect.left + rect.width / 2;
                              clearDropClasses();
                              state.draggingPageId = null;
                              if (!dragId || dragId === p.id) return;
                              const curPages = state.project?.pages || [];
                              const fromIdx = curPages.findIndex((x) => x.id === dragId);
                              const targetIdx = curPages.findIndex((x) => x.id === p.id);
                              if (fromIdx < 0 || targetIdx < 0) return;
                              let insertIdx = placeAfter ? targetIdx + 1 : targetIdx;
                              if (fromIdx < insertIdx) insertIdx -= 1;
                              reorderProjectPages(fromIdx, insertIdx);
                          }
                        : null,
                    onDragend: canDrag
                        ? () => {
                              clearDropClasses();
                              state.draggingPageId = null;
                          }
                        : null,
                });
            })
        );
        const activeTab = host.querySelector(`[data-page-id="${state.activePageId}"]`);
        if (activeTab && host.scrollWidth > host.clientWidth) {
            const tabLeft = activeTab.offsetLeft;
            const tabRight = tabLeft + activeTab.offsetWidth;
            const viewLeft = host.scrollLeft;
            const viewRight = viewLeft + host.clientWidth;
            if (tabLeft < viewLeft + 8) {
                host.scrollTo({ left: Math.max(0, tabLeft - 12), behavior: "smooth" });
            } else if (tabRight > viewRight - 8) {
                host.scrollTo({ left: tabRight - host.clientWidth + 12, behavior: "smooth" });
            }
        }
        if (!state.pendingInitialSheetSlug) {
            syncSheetUrl({ replace: true });
        }
    }

    function renderFooterStats(page) {
        const stats = document.getElementById("footerStats");
        if (!stats) return;
        const conns = (page.boxes || []).reduce((acc, b) => acc + (b.connectors?.length || 0), 0);
        const pins = (page.boxes || []).reduce((acc, b) => acc + (b.connectors || []).reduce((a, c) => a + (c.pins?.length || 0), 0), 0);
        stats.textContent = `${page.boxes.length} boxes · ${conns} connectors · ${pins} pins · ${page.wires.length} wires · ${page.terminations.length} terminations`;
    }

    function deconflictAllWiresOnPage(page) {
        if (!page || !canEdit()) return;
        pushUndo();
        page.autoDeconflictWires = true;
        for (const w of page.wires || []) {
            w.midCoord = null;
            w.waypoints = [];
        }
        invalidatePageRouteCache(page.id);
        renderAll();
        const hud = document.getElementById("hoverHud");
        if (hud) {
            hud.textContent = "✨ Auto-deconflicted wires on this sheet";
            hud.hidden = false;
        }
    }

    function setGridSnapEnabled(enabled) {
        state.gridSnap = Boolean(enabled);
        try {
            localStorage.setItem("sw_grid_snap_enabled", state.gridSnap ? "1" : "0");
        } catch (_) {}
        const p = activePage();
        if (p) updateToolbarButtons(p);
    }

    function setLockPositions(enabled) {
        state.lockPositions = Boolean(enabled);
        try {
            localStorage.setItem("sw_lock_positions", state.lockPositions ? "1" : "0");
        } catch (_) {}
        document.body.classList.toggle("positions-locked", state.lockPositions && !IS_READ_ONLY_VIEWER);
        const p = activePage();
        if (p) updateToolbarButtons(p);
    }

    function setGridSnapSize(size) {
        const parsed = parseInt(size, 10);
        if (!VALID_GRID_SNAP_SIZES.includes(parsed)) return;
        state.gridSnapSize = parsed;
        state.gridSnap = true;
        try {
            localStorage.setItem("sw_grid_snap_size", String(parsed));
            localStorage.setItem("sw_grid_snap_enabled", "1");
        } catch (_) {}
        const p = activePage();
        if (p) updateToolbarButtons(p);
    }

    function syncExpandStripSizers() {
        document.querySelectorAll(".cad-expand-strip-wrap").forEach((wrap) => {
            const sizer = wrap.querySelector(".cad-expand-strip-sizer");
            const activeBtn = wrap.querySelector(".cad-expand-strip > button.active");
            if (sizer && activeBtn) {
                sizer.textContent = activeBtn.textContent;
            }
        });
    }

    function setupExpandableStrips() {
        const wraps = Array.from(document.querySelectorAll(".cad-expand-strip-wrap"));
        wraps.forEach((wrap) => {
            let lastPointerType = "";
            wrap.addEventListener("mouseleave", () => {
                wrap.classList.remove("just-collapsed");
            });
            wrap.addEventListener("pointerdown", (e) => {
                lastPointerType = e.pointerType || "";
            }, true);
            wrap.addEventListener("click", (e) => {
                const btn = e.target?.closest?.(".cad-expand-strip > button");
                if (!btn) return;
                if (lastPointerType === "touch" && btn.classList.contains("active") && !wrap.classList.contains("touch-open")) {
                    e.stopPropagation();
                    wraps.forEach((w) => {
                        if (w !== wrap) w.classList.remove("touch-open");
                    });
                    wrap.classList.add("touch-open");
                    return;
                }
                wrap.classList.remove("touch-open");
                if (lastPointerType === "mouse" || lastPointerType === "pen") {
                    wrap.classList.add("just-collapsed");
                    btn.blur();
                }
            }, true);
        });
        document.addEventListener("pointerdown", (e) => {
            wraps.forEach((wrap) => {
                if (wrap.classList.contains("touch-open") && !wrap.contains(e.target)) {
                    wrap.classList.remove("touch-open");
                }
            });
        });
        syncExpandStripSizers();
    }

    function updateToolbarButtons(page) {
        document.querySelectorAll(".tool-btn").forEach((b) => b.classList.toggle("active", b.dataset.tool === state.tool));
        const wl = document.getElementById("toggleWireLabelsBtn");
        const pl = document.getElementById("togglePinLabelsBtn");
        const hup = document.getElementById("toggleHideUnpopulatedPinsBtn");
        const spl = document.getElementById("toggleSchematicPinListBtn");
        const dw = document.getElementById("toggleDimWiresBtn");
        const lpMenu = document.getElementById("toggleLockPositionsBtn");
        const lpBtn = document.getElementById("lockPositionsBtn");
        const lpIcon = document.getElementById("lockPositionsIcon");
        const lpText = document.getElementById("lockPositionsText");
        const gs = document.getElementById("toggleGridSnapBtn");
        const gsLbl = document.getElementById("gridSnapLabel");
        const gsGroup = document.getElementById("gridSnapSizeGroup");
        const vmSchem = document.getElementById("viewModeSchematicBtn");
        const vmComp = document.getElementById("viewModeComponentsBtn");
        const delBtn = document.getElementById("delPageBtn");
        const isCompOpen = Boolean(state.componentsView.open);
        const syncCheckBtn = (btn, active) => {
            if (!btn) return;
            btn.classList.toggle("active", Boolean(active));
            btn.setAttribute("aria-checked", active ? "true" : "false");
        };
        syncCheckBtn(wl, Boolean(page.showAllWireLabels));
        syncCheckBtn(pl, Boolean(page.showAllPinLabels));
        syncCheckBtn(hup, Boolean(state.hideUnpopulatedPins));
        syncCheckBtn(spl, Boolean(page.schematicPinList));
        syncCheckBtn(dw, Boolean(state.dimUnselectedWires));
        syncCheckBtn(lpMenu, Boolean(state.lockPositions));
        document.body.classList.toggle("positions-locked", Boolean(state.lockPositions) && !IS_READ_ONLY_VIEWER);
        if (lpBtn) {
            const locked = Boolean(state.lockPositions);
            lpBtn.classList.toggle("active", locked);
            lpBtn.setAttribute("aria-pressed", locked ? "true" : "false");
            lpBtn.title = locked
                ? "Component positions are LOCKED — dragging over boxes pans the canvas (click or press L to unlock)"
                : "Lock component positions so dragging over boxes pans the canvas (L)";
            if (lpIcon) lpIcon.textContent = locked ? "🔒" : "🔓";
            if (lpText) lpText.textContent = locked ? "Locked" : "Lock";
        }
        syncCheckBtn(gs, state.gridSnap);
        if (gsLbl) {
            gsLbl.textContent = state.gridSnap ? `⊞ Grid Snap (${state.gridSnapSize}px)` : "⊞ Grid Snap (Off)";
        }
        if (gsGroup) {
            gsGroup.classList.toggle("disabled", !state.gridSnap);
            gsGroup.querySelectorAll("[data-grid-snap]").forEach((btn) => {
                const active = Boolean(state.gridSnap && Number(btn.dataset.gridSnap) === state.gridSnapSize);
                btn.classList.toggle("active", active);
                btn.setAttribute("aria-pressed", active ? "true" : "false");
            });
        }
        if (vmSchem) vmSchem.classList.toggle("active", !isCompOpen);
        if (vmComp) vmComp.classList.toggle("active", isCompOpen);
        if (delBtn) delBtn.disabled = (state.project?.pages?.length || 0) <= 1 || !canEdit();
        syncExpandStripSizers();
    }

    // =========================================================================
    // COMPONENTS & PINS DIRECTORY TAB
    // =========================================================================
    function formatWireEndpointOnPage(page, ep) {
        if (!ep) return "?";
        if (ep.type === "termination") {
            const t = (page.terminations || []).find((x) => x.id === ep.terminationId);
            if (!t) return "Termination";
            const base = (t.label || "").trim();
            if (base) return base;
            return (t.kind || "external").toUpperCase();
        }
        if (ep.type === "pin") {
            const b = (page.boxes || []).find((x) => x.id === ep.boxId);
            const c = b ? (b.connectors || []).find((x) => x.id === ep.connectorId) : null;
            const p = c ? (c.pins || []).find((x) => x.id === ep.pinId) : null;
            const bName = b?.label || "Box";
            const cName = c ? formatConnectorDisplayLabel(c) : "";
            const pNum = p?.number || "?";
            const pLbl = p?.label ? ` (${p.label.trim()})` : "";
            if (!cName || cName === bName || cName === "I/O" || cName === "PWR") {
                return `${bName}.${pNum}${pLbl}`;
            }
            return `${bName} ${cName}.${pNum}${pLbl}`;
        }
        return "?";
    }

    function collectComponentsPinData(scope = "sheet") {
        const targetPages = scope === "project"
            ? (state.project?.pages || [])
            : [activePage()].filter(Boolean);

        const components = [];
        const flatRows = [];
        let connectorCount = 0;
        let totalPins = 0;
        let wiredPins = 0;

        for (const pg of targetPages) {
            const pinWireMap = new Map();
            for (const w of pg.wires || []) {
                if (w.from && w.from.type === "pin") {
                    const k = pinKey(w.from.boxId, w.from.connectorId, w.from.pinId);
                    if (!pinWireMap.has(k)) pinWireMap.set(k, []);
                    pinWireMap.get(k).push({ wire: w, destText: formatWireEndpointOnPage(pg, w.to) });
                }
                if (w.to && w.to.type === "pin") {
                    const k = pinKey(w.to.boxId, w.to.connectorId, w.to.pinId);
                    if (!pinWireMap.has(k)) pinWireMap.set(k, []);
                    pinWireMap.get(k).push({ wire: w, destText: formatWireEndpointOnPage(pg, w.from) });
                }
            }

            // Strictly iterate page.boxes (never page.notes / text boxes)
            for (const box of pg.boxes || []) {
                const connectors = [];
                for (const conn of box.connectors || []) {
                    connectorCount += 1;
                    const displayName = formatConnectorDisplayLabel(conn) || "Connector";
                    const pins = [];
                    let connWired = 0;
                    for (let pIdx = 0; pIdx < (conn.pins || []).length; pIdx++) {
                        const pin = conn.pins[pIdx];
                        totalPins += 1;
                        const k = pinKey(box.id, conn.id, pin.id);
                        const connections = pinWireMap.get(k) || [];
                        const isWired = connections.length > 0;
                        if (isWired) {
                            wiredPins += 1;
                            connWired += 1;
                        }
                        const connectedSummary = connections.map((c) => c.destText).join(", ");
                        const wireLabelsSummary = connections
                            .map((c) => (c.wire.customLabel || "").trim())
                            .filter(Boolean)
                            .join(", ");
                        const pinEntry = {
                            pageId: pg.id,
                            pageName: pg.name,
                            box,
                            conn,
                            displayName,
                            pinIndex: pIdx,
                            pin,
                            connections,
                            isWired,
                            connectedSummary,
                            wireLabelsSummary,
                        };
                        pins.push(pinEntry);
                        flatRows.push(pinEntry);
                    }
                    connectors.push({
                        key: `${pg.id}::${box.id}::${conn.id}`,
                        conn,
                        displayName,
                        wiredCount: connWired,
                        totalPinCount: pins.length,
                        pins,
                    });
                }
                const totalBoxPins = connectors.reduce((s, c) => s + c.totalPinCount, 0);
                const wiredBoxPins = connectors.reduce((s, c) => s + c.wiredCount, 0);
                components.push({
                    pageId: pg.id,
                    pageName: pg.name,
                    box,
                    connectors,
                    totalBoxPins,
                    wiredBoxPins,
                });
            }
        }

        return {
            components,
            flatRows,
            totals: {
                componentCount: components.length,
                connectorCount,
                totalPins,
                wiredPins,
            },
        };
    }

    function focusComponentOnCanvas(pageId, boxId, connId = null) {
        closeCompWirePicker();
        state.componentsView.open = false;
        if (pageId && state.activePageId !== pageId) {
            state.activePageId = pageId;
        }
        const page = activePage();
        const box = page ? (page.boxes || []).find((b) => b.id === boxId) : null;
        state.selection = box ? { type: "box", id: box.id } : null;
        state.multiSelectedIds.clear();
        state.expandedConnectorId = connId || null;
        state.selectedConnector = box && connId ? { boxId: box.id, connId } : null;
        renderAll();
        if (box) {
            const svg = document.getElementById("schematicSvg");
            const rect = svg ? svg.getBoundingClientRect() : null;
            if (rect && rect.width && rect.height) {
                const cx = box.x + box.width / 2;
                const cy = box.y + box.height / 2;
                state.view.zoom = Math.max(0.85, state.view.zoom);
                state.view.x = rect.width / 2 - cx * state.view.zoom;
                state.view.y = rect.height / 2 - cy * state.view.zoom;
                applyViewportTransform();
            }
        }
    }

    function filterComponentsPinData(data) {
        const { pinFilter, query } = state.componentsView;
        const q = (query || "").trim().toLowerCase();

        const pinMatches = (row, box, pageName, connDisplay) => {
            if (pinFilter === "wired" && !row.isWired) return false;
            if (pinFilter === "unwired" && row.isWired) return false;
            if (!q) return true;
            const hay = [
                pageName,
                box.label,
                box.subtitle || "",
                connDisplay,
                row.pin.number,
                row.pin.label || "",
                formatPinColorSummary(row.pin),
                row.pin.awg || "",
                row.pin.breaker || "",
                row.pin.notes || "",
                row.connectedSummary,
                row.wireLabelsSummary,
            ]
                .join(" ")
                .toLowerCase();
            return hay.includes(q);
        };

        const filteredComponents = [];
        const filteredRows = [];
        let connectorCount = 0;
        let totalPins = 0;
        let wiredPins = 0;

        for (const comp of data.components) {
            const boxMatchesQuery =
                !q ||
                [comp.pageName, comp.box.label, comp.box.subtitle || ""]
                    .join(" ")
                    .toLowerCase()
                    .includes(q);

            const nextConns = [];
            for (const cEntry of comp.connectors) {
                const matchedPins = cEntry.pins.filter((pRow) =>
                    pinMatches(pRow, comp.box, comp.pageName, cEntry.displayName)
                );
                if (matchedPins.length > 0 || (cEntry.pins.length === 0 && pinFilter === "all" && boxMatchesQuery)) {
                    connectorCount += 1;
                    for (const pRow of matchedPins) {
                        totalPins += 1;
                        if (pRow.isWired) wiredPins += 1;
                        filteredRows.push({
                            pageId: comp.pageId,
                            pageName: comp.pageName,
                            box: comp.box,
                            conn: cEntry.conn,
                            displayName: cEntry.displayName,
                            ...pRow,
                        });
                    }
                    nextConns.push({
                        ...cEntry,
                        pins: matchedPins,
                    });
                }
            }
            if (nextConns.length > 0 || (comp.connectors.length === 0 && pinFilter === "all" && boxMatchesQuery)) {
                filteredComponents.push({
                    ...comp,
                    connectors: nextConns,
                });
            }
        }

        return {
            components: filteredComponents,
            flatRows: filteredRows,
            totals: {
                componentCount: filteredComponents.length,
                connectorCount,
                totalPins,
                wiredPins,
            },
        };
    }

    function buildPinoutCsv(rows) {
        const csvCell = (val) => {
            const s = String(val ?? "");
            if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
            return s;
        };
        const headers = [
            "Sheet",
            "Component",
            "Subtitle",
            "Connector",
            "Pin #",
            "Pin Label",
            "AWG",
            "Wire Color",
            "Shielded",
            "Breaker",
            "Connected To",
            "Wire Label",
            "Notes",
        ];
        const pagesById = new Map((state.project?.pages || []).map((p) => [p.id, p]));
        const lines = [headers.map(csvCell).join(",")];
        for (const row of rows || []) {
            const pg = pagesById.get(row.pageId) || activePage();
            const conns = row.connections || [];
            const awg = row.pin.awg || conns.map((c) => c.wire?.awg).filter(Boolean)[0] || "";
            const colorList = [];
            for (const c of conns) {
                const clr = formatPinColorSummary(c.wire);
                if (clr && !colorList.includes(clr)) colorList.push(clr);
            }
            const wireColor = colorList.length > 0 ? colorList.join(", ") : formatPinColorSummary(row.pin);
            const isShielded = conns.some((c) => {
                if (!c.wire) return false;
                if (c.wire.shielded) return true;
                return (pg?.wireGroups || []).some(
                    (g) => g.shielded && Array.isArray(g.wireIds) && g.wireIds.includes(c.wire.id)
                );
            });
            lines.push(
                [
                    row.pageName,
                    row.box.label,
                    row.box.subtitle || "",
                    row.displayName,
                    row.pin.number,
                    row.pin.label || "",
                    awg,
                    wireColor,
                    isShielded ? "Yes" : "",
                    row.pin.breaker || "",
                    row.connectedSummary || "Unwired",
                    row.wireLabelsSummary || "",
                    row.pin.notes || "",
                ]
                    .map(csvCell)
                    .join(",")
            );
        }
        return lines.join("\n");
    }

    function exportComponentsCsv(filtered) {
        const csv = buildPinoutCsv(filtered?.flatRows || []);
        const projName = (state.project?.name || "wiring_project").replace(/[^a-zA-Z0-9_-]+/g, "_");
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = domEl("a", { href: url, download: `${projName}_components_pins.csv` });
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }

    function openComponentsInNewTab(filtered) {
        const esc = (s) =>
            String(s ?? "")
                .replace(/&/g, "&amp;")
                .replace(/</g, "&lt;")
                .replace(/>/g, "&gt;")
                .replace(/"/g, "&quot;");
        const projName = esc(state.project?.name || "Wiring Project");
        const scopeLabel = state.componentsView.scope === "project"
            ? "All Sheets"
            : esc(activePage()?.name || "Current Sheet");

        const rowsHtml = filtered.flatRows
            .map((r) => {
                const connStr = r.connectedSummary
                    ? esc(r.connectedSummary)
                    : '<span style="color:#64748b;font-style:italic;">Unwired</span>';
                const pinClr = formatPinColorSummary(r.pin);
                return `<tr>
                    <td>${esc(r.pageName)}</td>
                    <td><strong>${esc(r.box.label)}</strong>${r.box.subtitle ? `<div style="font-size:11px;color:#64748b;">${esc(r.box.subtitle)}</div>` : ""}</td>
                    <td>${esc(r.displayName)}</td>
                    <td style="font-family:monospace;font-weight:700;">${esc(r.pin.number)}</td>
                    <td>${esc(pinClr || "—")}</td>
                    <td>${esc(r.pin.label || "—")}</td>
                    <td>${esc(r.pin.awg || "—")}</td>
                    <td>${esc(r.pin.breaker || "—")}</td>
                    <td>${connStr}</td>
                </tr>`;
            })
            .join("\n");

        const htmlDoc = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>${projName} — Components &amp; Pins (${scopeLabel})</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 24px; color: #0f172a; background: #ffffff; }
  .head { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 16px; border-bottom: 2px solid #e2e8f0; padding-bottom: 12px; }
  h1 { margin: 0; font-size: 20px; }
  .meta { color: #475569; font-size: 13px; margin-top: 4px; }
  .btn { border: 1px solid #cbd5e1; background: #f8fafc; color: #0f172a; border-radius: 6px; padding: 6px 12px; font-weight: 600; cursor: pointer; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th { text-align: left; background: #f1f5f9; border-bottom: 2px solid #cbd5e1; padding: 7px 9px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; position: sticky; top: 0; }
  td { border-bottom: 1px solid #e2e8f0; padding: 6px 9px; vertical-align: top; }
  tr:hover td { background: #f8fafc; }
  @media print { .btn { display: none; } body { margin: 10px; } }
</style>
</head>
<body>
  <div class="head">
    <div>
      <h1>${projName} — Components &amp; Pins</h1>
      <div class="meta">Scope: ${scopeLabel} · ${filtered.totals.componentCount} components · ${filtered.totals.connectorCount} connectors · ${filtered.totals.wiredPins}/${filtered.totals.totalPins} pins wired</div>
    </div>
    <button class="btn" onclick="window.print()">🖨 Print / Save PDF</button>
  </div>
  <table>
    <thead>
      <tr><th>Sheet</th><th>Component</th><th>Connector</th><th>Pin</th><th>Wire Color</th><th>Signal / Label</th><th>AWG</th><th>Breaker</th><th>Connected To</th></tr>
    </thead>
    <tbody>${rowsHtml || '<tr><td colspan="9" style="text-align:center;color:#64748b;padding:20px;">No matching pins.</td></tr>'}</tbody>
  </table>
</body>
</html>`;

        const win = window.open("", "_blank");
        if (win) {
            win.document.open();
            win.document.write(htmlDoc);
            win.document.close();
        }
    }

    let compWirePickerAnchor = null;

    function closeCompWirePicker() {
        const pop = document.getElementById("compWirePickerPopover");
        if (pop) {
            pop.hidden = true;
            pop.replaceChildren();
        }
        compWirePickerAnchor = null;
    }

    function findPinOnPage(page, ep) {
        if (!page || !ep || ep.type !== "pin") return null;
        const box = (page.boxes || []).find((b) => b.id === ep.boxId);
        if (!box) return null;
        const conn = (box.connectors || []).find((c) => c.id === ep.connectorId);
        if (!conn) return null;
        const pin = (conn.pins || []).find((p) => p.id === ep.pinId);
        if (!pin) return null;
        return { box, conn, pin };
    }

    function resolveWireStyleBetweenEndpoints(page, fromEp, toEp) {
        const fromPin = findPinOnPage(page, fromEp)?.pin || null;
        const toPin = findPinOnPage(page, toEp)?.pin || null;
        const awg = fromPin?.awg || toPin?.awg || state.wireStyle.awg;
        const fromColor = normalizeHexColor(fromPin?.color);
        if (fromColor) {
            return { color: fromColor, stripeColor: normalizeHexColor(fromPin?.stripeColor), awg };
        }
        const toColor = normalizeHexColor(toPin?.color);
        if (toColor) {
            return { color: toColor, stripeColor: normalizeHexColor(toPin?.stripeColor), awg };
        }
        return {
            color: state.wireStyle.color,
            stripeColor: state.wireStyle.stripeColor,
            awg,
        };
    }

    function connectPinFromComponentsView(pageId, fromEp, toEp, targetConnKey = null) {
        if (!canEdit()) return;
        const page = (state.project?.pages || []).find((p) => p.id === pageId) || activePage();
        if (!page || !fromEp || !toEp) return;
        const fromK = endpointKey(fromEp);
        const toK = endpointKey(toEp);
        if (!fromK || !toK || fromK === toK) return;

        const alreadyConnected = (page.wires || []).some(
            (w) =>
                w.from &&
                w.to &&
                ((endpointKey(w.from) === fromK && endpointKey(w.to) === toK) ||
                    (endpointKey(w.from) === toK && endpointKey(w.to) === fromK))
        );
        if (alreadyConnected) {
            closeCompWirePicker();
            return;
        }

        pushUndo();
        page.wires = page.wires || [];
        const wireStyle = resolveWireStyleBetweenEndpoints(page, fromEp, toEp);
        page.wires.push({
            id: uid("wire"),
            from: fromEp,
            to: toEp,
            color: wireStyle.color,
            stripeColor: wireStyle.stripeColor,
            shielded: state.wireStyle.shielded,
            dashed: false,
            awg: wireStyle.awg,
            routing: "orthogonal",
            waypoints: [],
            midCoord: null,
            showLabel: null,
            customLabel: "",
        });
        if (targetConnKey) {
            state.componentsView.lastTargetConnKey = targetConnKey;
        }
        closeCompWirePicker();
        renderAll();
    }

    function createTerminationAndConnectFromComponentsView(pageId, boxId, connId, pinId, kind, defaultLabel) {
        if (!canEdit()) return;
        const page = (state.project?.pages || []).find((p) => p.id === pageId) || activePage();
        if (!page) return;
        const box = (page.boxes || []).find((b) => b.id === boxId);
        const conn = box ? (box.connectors || []).find((c) => c.id === connId) : null;
        const pin = conn ? (conn.pins || []).find((p) => p.id === pinId) : null;
        if (!box || !conn || !pin) return;

        let label = defaultLabel || (kind === "gnd" ? "GND" : "External");
        if (kind === "external") {
            const entered = prompt("External termination label:", label);
            if (entered === null) return;
            label = entered.trim() || "External";
        }

        let px = box.x + box.width / 2;
        let py = box.y + box.height / 2;
        const layouts = computeBoxConnectorsLayout(box);
        const connLayout = layouts.get(conn.id);
        if (connLayout) {
            const foundPin = connLayout.pinCoords.find((pc) => pc.pin.id === pin.id);
            if (foundPin) {
                px = foundPin.x;
                py = foundPin.y;
            }
        }
        const side = conn.side || "bottom";
        const offset = 60;
        let tx = px + (side === "left" ? -offset : side === "right" ? offset : 0);
        let ty = py + (side === "top" ? -offset : side === "bottom" ? offset : 0);
        tx = snap(tx);
        ty = snap(ty);

        const existingTerms = page.terminations || [];
        let attempts = 0;
        while (attempts < 12 && existingTerms.some((t) => Math.hypot(t.x - tx, t.y - ty) < 18)) {
            if (side === "left" || side === "right") ty = snap(ty + 24);
            else tx = snap(tx + 24);
            attempts += 1;
        }

        pushUndo();
        page.terminations = page.terminations || [];
        page.wires = page.wires || [];
        const term = {
            id: uid("term"),
            kind: kind || "external",
            label,
            x: tx,
            y: ty,
        };
        page.terminations.push(term);

        const fromEp = { type: "pin", boxId: box.id, connectorId: conn.id, pinId: pin.id };
        const toEp = { type: "termination", terminationId: term.id };
        const wireStyle = resolveWireStyleBetweenEndpoints(page, fromEp, toEp);
        page.wires.push({
            id: uid("wire"),
            from: fromEp,
            to: toEp,
            color: wireStyle.color,
            stripeColor: wireStyle.stripeColor,
            shielded: state.wireStyle.shielded,
            dashed: false,
            awg: wireStyle.awg,
            routing: "orthogonal",
            waypoints: [],
            midCoord: null,
            showLabel: null,
            customLabel: "",
        });
        closeCompWirePicker();
        renderAll();
    }

    function disconnectWireFromComponentsView(pageId, wireId) {
        if (!canEdit()) return;
        const page = (state.project?.pages || []).find((p) => p.id === pageId) || activePage();
        if (!page || !wireId) return;
        const idx = (page.wires || []).findIndex((w) => w.id === wireId);
        if (idx === -1) return;

        pushUndo();
        page.wires = page.wires.filter((w) => w.id !== wireId);
        pruneWireGroups(page);
        if (state.selection && state.selection.type === "wire" && state.selection.id === wireId) {
            state.selection = null;
        }
        state.multiSelectedIds.delete(wireId);
        closeCompWirePicker();
        renderAll();
    }

    function openCompWirePicker(anchorBtn, pinRow) {
        const pop = document.getElementById("compWirePickerPopover");
        if (!pop || !anchorBtn || !pinRow || !canEdit()) return;
        if (compWirePickerAnchor === anchorBtn && !pop.hidden) {
            closeCompWirePicker();
            return;
        }
        compWirePickerAnchor = anchorBtn;

        const page = (state.project?.pages || []).find((p) => p.id === pinRow.pageId) || activePage();
        if (!page) return;

        const sourceEp = {
            type: "pin",
            boxId: pinRow.box.id,
            connectorId: pinRow.conn.id,
            pinId: pinRow.pin.id,
        };
        const sourceKey = endpointKey(sourceEp);

        const pinWireCounts = new Map();
        const connectedToSource = new Set();
        for (const w of page.wires || []) {
            if (!w.from || !w.to) continue;
            const fk = endpointKey(w.from);
            const tk = endpointKey(w.to);
            if (w.from.type === "pin") pinWireCounts.set(fk, (pinWireCounts.get(fk) || 0) + 1);
            if (w.to.type === "pin") pinWireCounts.set(tk, (pinWireCounts.get(tk) || 0) + 1);
            if (fk === sourceKey) connectedToSource.add(tk);
            if (tk === sourceKey) connectedToSource.add(fk);
        }

        const searchInput = domEl("input", {
            type: "search",
            className: "cad-input cad-input-sm cad-comp-picker-search",
            placeholder: "Search component, connector, pin...",
        });
        const unwiredCheckbox = domEl("input", {
            type: "checkbox",
            checked: state.componentsView.pickerUnwiredOnly !== false,
        });
        const hideSelfCheckbox = domEl("input", {
            type: "checkbox",
            checked: state.componentsView.pickerHideSelf !== false,
        });
        const listEl = domEl("div", { className: "cad-comp-picker-list" });

        const renderPickerList = () => {
            const q = (searchInput.value || "").trim().toLowerCase();
            const unwiredOnly = unwiredCheckbox.checked;
            const hideSelf = hideSelfCheckbox.checked;
            const groups = [];

            for (const box of page.boxes || []) {
                if (hideSelf && box.id === pinRow.box.id) continue;
                for (const conn of box.connectors || []) {
                    const connDisplay = formatConnectorDisplayLabel(conn) || "Connector";
                    const connKey = `${page.id}::${box.id}::${conn.id}`;
                    const items = [];
                    let totalUnwired = 0;

                    for (const p of conn.pins || []) {
                        const targetEp = {
                            type: "pin",
                            boxId: box.id,
                            connectorId: conn.id,
                            pinId: p.id,
                        };
                        const tk = endpointKey(targetEp);
                        if (tk === sourceKey || connectedToSource.has(tk)) continue;
                        const wCount = pinWireCounts.get(tk) || 0;
                        if (wCount === 0) totalUnwired += 1;
                        if (unwiredOnly && wCount > 0) continue;

                        if (q) {
                            const hay = [
                                box.label,
                                box.subtitle || "",
                                connDisplay,
                                p.number,
                                p.label || "",
                                p.awg || "",
                                p.breaker || "",
                            ]
                                .join(" ")
                                .toLowerCase();
                            if (!hay.includes(q)) continue;
                        }
                        items.push({ targetEp, pin: p, wireCount: wCount });
                    }

                    if (items.length > 0) {
                        groups.push({
                            connKey,
                            title: `${box.label} · ${connDisplay}`,
                            isRecent: state.componentsView.lastTargetConnKey === connKey,
                            totalUnwired,
                            items,
                        });
                    }
                }
            }

            groups.sort((a, b) => (a.isRecent === b.isRecent ? 0 : a.isRecent ? -1 : 1));

            const termItems = [];
            for (const term of page.terminations || []) {
                const targetEp = { type: "termination", terminationId: term.id };
                const tk = endpointKey(targetEp);
                if (connectedToSource.has(tk)) continue;
                const termLabel = (term.label || "").trim() || (term.kind || "external").toUpperCase();
                if (q) {
                    const hay = `${termLabel} ${term.kind || ""} termination`.toLowerCase();
                    if (!hay.includes(q)) continue;
                }
                termItems.push({ targetEp, term, label: termLabel });
            }

            const nodes = [];
            for (const grp of groups) {
                nodes.push(
                    domEl("div", { className: "cad-comp-picker-group-hdr" }, [
                        domEl("span", { textContent: grp.title }),
                        domEl("span", { className: "cad-comp-picker-group-badges" }, [
                            grp.isRecent ? domEl("span", { className: "cad-comp-badge wired", textContent: "Recent" }) : null,
                            domEl("span", {
                                className: `cad-comp-badge ${grp.totalUnwired > 0 ? "unwired" : ""}`,
                                textContent: unwiredOnly
                                    ? `${grp.items.length} unwired`
                                    : `${grp.totalUnwired} unwired · ${grp.items.length} shown`,
                            }),
                        ]),
                    ])
                );
                for (const item of grp.items) {
                    nodes.push(
                        domEl(
                            "button",
                            {
                                type: "button",
                                className: "cad-comp-picker-pin-btn",
                                onClick: () =>
                                    connectPinFromComponentsView(page.id, sourceEp, item.targetEp, grp.connKey),
                            },
                            [
                                domEl("span", { className: "cad-comp-picker-pin-left" }, [
                                    domEl("span", { className: "cad-comp-picker-pin-num", textContent: String(item.pin.number || "?") }),
                                    domEl("span", {
                                        className: "cad-comp-picker-pin-lbl",
                                        textContent: item.pin.label ? item.pin.label : "(Unlabeled pin)",
                                    }),
                                ]),
                                domEl("span", { className: "cad-comp-picker-pin-meta" }, [
                                    item.pin.awg
                                        ? domEl("span", { className: "cad-comp-badge", textContent: `${item.pin.awg} AWG` })
                                        : null,
                                    item.wireCount > 0
                                        ? domEl("span", { className: "cad-comp-badge wired", textContent: `${item.wireCount}w` })
                                        : null,
                                ]),
                            ]
                        )
                    );
                }
            }

            if (termItems.length > 0) {
                nodes.push(
                    domEl("div", { className: "cad-comp-picker-group-hdr" }, [
                        domEl("span", { textContent: "Existing Terminations" }),
                        domEl("span", { className: "cad-comp-badge", textContent: String(termItems.length) }),
                    ])
                );
                for (const tItem of termItems) {
                    nodes.push(
                        domEl(
                            "button",
                            {
                                type: "button",
                                className: "cad-comp-picker-pin-btn",
                                onClick: () => connectPinFromComponentsView(page.id, sourceEp, tItem.targetEp, null),
                            },
                            [
                                domEl("span", { className: "cad-comp-picker-pin-left" }, [
                                    domEl("span", {
                                        className: "cad-comp-picker-pin-num",
                                        textContent: (tItem.term.kind || "TERM").toUpperCase(),
                                    }),
                                    domEl("span", { className: "cad-comp-picker-pin-lbl", textContent: tItem.label }),
                                ]),
                            ]
                        )
                    );
                }
            }

            if (nodes.length === 0) {
                nodes.push(
                    domEl("div", { className: "cad-comp-picker-empty" }, [
                        domEl("span", {
                            textContent: unwiredOnly
                                ? "No matching unwired pins on this sheet."
                                : "No matching pins or terminations on this sheet.",
                        }),
                        unwiredOnly
                            ? domEl("button", {
                                  type: "button",
                                  className: "cad-btn cad-btn-sm",
                                  textContent: "Show already-wired pins too",
                                  onClick: () => {
                                      unwiredCheckbox.checked = false;
                                      state.componentsView.pickerUnwiredOnly = false;
                                      try { localStorage.setItem("sw_comp_picker_unwired_only", "0"); } catch (_) {}
                                      renderPickerList();
                                  },
                              })
                            : null,
                        hideSelf
                            ? domEl("button", {
                                  type: "button",
                                  className: "cad-btn cad-btn-sm",
                                  textContent: "Include same component",
                                  onClick: () => {
                                      hideSelfCheckbox.checked = false;
                                      state.componentsView.pickerHideSelf = false;
                                      try { localStorage.setItem("sw_comp_picker_hide_self", "0"); } catch (_) {}
                                      renderPickerList();
                                  },
                              })
                            : null,
                    ])
                );
            }

            listEl.replaceChildren(...nodes);
        };

        searchInput.addEventListener("input", renderPickerList);
        unwiredCheckbox.addEventListener("change", () => {
            state.componentsView.pickerUnwiredOnly = unwiredCheckbox.checked;
            try { localStorage.setItem("sw_comp_picker_unwired_only", unwiredCheckbox.checked ? "1" : "0"); } catch (_) {}
            renderPickerList();
        });
        hideSelfCheckbox.addEventListener("change", () => {
            state.componentsView.pickerHideSelf = hideSelfCheckbox.checked;
            try { localStorage.setItem("sw_comp_picker_hide_self", hideSelfCheckbox.checked ? "1" : "0"); } catch (_) {}
            renderPickerList();
        });

        const hdrTitle = `Connect ${pinRow.box.label} · ${pinRow.displayName} · Pin ${pinRow.pin.number}${pinRow.pin.label ? " (" + pinRow.pin.label + ")" : ""}`;
        pop.replaceChildren(
            domEl("div", { className: "cad-comp-picker-hdr" }, [
                domEl("span", { title: hdrTitle, textContent: hdrTitle }),
                domEl("button", {
                    type: "button",
                    className: "cad-btn cad-btn-sm",
                    textContent: "✕",
                    title: "Close",
                    onClick: closeCompWirePicker,
                }),
            ]),
            domEl("div", { className: "cad-comp-picker-controls" }, [
                searchInput,
                domEl("div", { className: "cad-comp-picker-toggles" }, [
                    domEl("label", { className: "cad-comp-picker-toggle" }, [
                        unwiredCheckbox,
                        domEl("span", { textContent: "Unwired only" }),
                    ]),
                    domEl("label", {
                        className: "cad-comp-picker-toggle",
                        title: "Exclude pins on the same component (uncheck for loopbacks/same-component jumpers)",
                    }, [
                        hideSelfCheckbox,
                        domEl("span", { textContent: "Hide same component" }),
                    ]),
                ]),
            ]),
            domEl("div", { className: "cad-comp-picker-quick" }, [
                domEl("button", {
                    type: "button",
                    className: "cad-btn cad-btn-sm",
                    textContent: "⏚ + New GND",
                    onClick: () =>
                        createTerminationAndConnectFromComponentsView(
                            page.id,
                            pinRow.box.id,
                            pinRow.conn.id,
                            pinRow.pin.id,
                            "gnd",
                            "GND"
                        ),
                }),
                domEl("button", {
                    type: "button",
                    className: "cad-btn cad-btn-sm",
                    textContent: "⬦ + New External…",
                    onClick: () =>
                        createTerminationAndConnectFromComponentsView(
                            page.id,
                            pinRow.box.id,
                            pinRow.conn.id,
                            pinRow.pin.id,
                            "external",
                            "External"
                        ),
                }),
            ]),
            listEl
        );

        renderPickerList();
        pop.hidden = false;

        const rect = anchorBtn.getBoundingClientRect();
        const popW = pop.offsetWidth || 340;
        const popH = Math.min(pop.offsetHeight || 420, 460);
        const left = Math.max(8, Math.min(window.innerWidth - popW - 8, rect.left));
        const fitsBelow = rect.bottom + 6 + popH <= window.innerHeight - 8;
        const top = fitsBelow
            ? rect.bottom + 6
            : Math.max(8, rect.top - popH - 6);
        pop.style.left = `${left}px`;
        pop.style.top = `${top}px`;

        requestAnimationFrame(() => searchInput.focus());
    }

    function renderWireBadgesForPin(pinRow) {
        const editable = canEdit();
        if (!pinRow.isWired && !editable) {
            return domEl("span", { className: "cad-comp-unwired", textContent: "Unwired" });
        }

        const chips = pinRow.connections.map((connItem) => {
            const bg = connItem.wire.stripeColor
                ? `linear-gradient(135deg, ${connItem.wire.color || "#334155"} 50%, ${connItem.wire.stripeColor} 50%)`
                : (connItem.wire.color || "#334155");
            const lbl = connItem.wire.customLabel ? ` [${connItem.wire.customLabel}]` : "";
            return domEl("span", { className: "cad-comp-wire-chip" }, [
                domEl("span", { className: "cad-comp-wire-dot", style: { background: bg } }),
                domEl("span", { textContent: `${connItem.destText}${lbl}` }),
                editable
                    ? domEl("button", {
                          type: "button",
                          className: "cad-comp-wire-del",
                          title: "Disconnect wire",
                          "aria-label": "Disconnect wire",
                          textContent: "×",
                          onClick: (e) => {
                              e.stopPropagation();
                              disconnectWireFromComponentsView(pinRow.pageId, connItem.wire.id);
                          },
                      })
                    : null,
            ]);
        });

        const triggerBtn = editable
            ? (!pinRow.isWired
                  ? domEl("button", {
                        type: "button",
                        className: "cad-comp-connect-btn",
                        textContent: "Unwired · Connect ▾",
                        title: "Choose a pin or termination to connect",
                        onClick: (e) => {
                            e.stopPropagation();
                            openCompWirePicker(e.currentTarget, pinRow);
                        },
                    })
                  : domEl("button", {
                        type: "button",
                        className: "cad-comp-add-wire-btn",
                        textContent: "+",
                        title: "Add another connection (splice)",
                        "aria-label": "Add another connection",
                        onClick: (e) => {
                            e.stopPropagation();
                            openCompWirePicker(e.currentTarget, pinRow);
                        },
                    }))
            : null;

        return domEl("div", { className: "cad-comp-conn-cell" }, [...chips, triggerBtn]);
    }

    function buildPinFieldCells(pinRow) {
        const pin = pinRow.pin;
        if (!canEdit()) {
            return [
                domEl("td", { className: "cad-comp-pin-num", textContent: pin.number }),
                domEl("td", {}, [buildColorDescriptorNode(pin)]),
                domEl("td", { textContent: pin.label || "—" }),
                domEl("td", { textContent: pin.awg || "—" }),
                domEl("td", { textContent: pin.breaker || "—" }),
            ];
        }

        const handleCellKeyDown = (fieldKey) => (e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            const tr = e.currentTarget.closest("tr");
            const nextTr = tr ? tr.nextElementSibling : null;
            const nextInput = nextTr ? nextTr.querySelector(`input[data-comp-field="${fieldKey}"]`) : null;
            if (nextInput) {
                nextInput.focus();
                nextInput.select();
            } else {
                e.currentTarget.blur();
            }
        };

        const numInput = domEl("input", {
            type: "text",
            className: "cad-comp-cell-input pin-num",
            "data-comp-field": "number",
            value: String(pin.number ?? ""),
            maxlength: "12",
            "aria-label": `Pin ${(pinRow.pinIndex ?? 0) + 1} number`,
            onKeyDown: handleCellKeyDown("number"),
            onChange: (e) => {
                const nextNum = normalizePinNumberToken(e.target.value) || String((pinRow.pinIndex ?? 0) + 1);
                e.target.value = nextNum;
                if (nextNum === String(pin.number || "")) return;
                pushUndo();
                pin.number = nextNum;
                renderAll({ skipComponentsView: true });
            },
        });

        const colorNameSpan = domEl("span", {
            className: normalizeHexColor(pin.color) ? "cad-comp-color-name" : "cad-comp-color-none",
            textContent: formatPinColorSummary(pin) || "—",
        });
        const colorBtn = makePinColorButton(pin, false, (color, stripeColor) => {
            pushUndo();
            pin.color = color;
            pin.stripeColor = stripeColor;
            pin.colorName = computeWireColorName(color, stripeColor);
            const summary = formatPinColorSummary(pin);
            colorNameSpan.textContent = summary || "—";
            colorNameSpan.className = summary ? "cad-comp-color-name" : "cad-comp-color-none";
            renderAll({ skipComponentsView: true });
        });
        const colorCell = domEl("td", {}, [
            domEl("div", { className: "cad-comp-color-cell" }, [colorBtn, colorNameSpan]),
        ]);

        const labelInput = domEl("input", {
            type: "text",
            className: "cad-comp-cell-input pin-label",
            "data-comp-field": "label",
            placeholder: "—",
            value: pin.label || "",
            maxlength: "120",
            "aria-label": `Pin ${pin.number} signal label`,
            onKeyDown: handleCellKeyDown("label"),
            onChange: (e) => {
                const nextVal = e.target.value;
                if (nextVal === (pin.label || "")) return;
                pushUndo();
                pin.label = nextVal;
                renderAll({ skipComponentsView: true });
            },
            onPaste: (e) => {
                const txt = e.clipboardData?.getData("text/plain") || "";
                if (!txt.includes("\n") && !txt.includes("\t")) return;
                const { pins: parsedPins } = parseBulkPinsText(txt);
                if (parsedPins.length <= 1 && !txt.includes("\t")) return;
                e.preventDefault();
                pushUndo();
                applyParsedPinsToPinArray(
                    pinRow.conn.pins,
                    parsedPins,
                    pinRow.pinIndex ?? 0,
                    true,
                    (num) => ({ id: uid("pin"), number: num, label: "", awg: "", breaker: "", notes: "", color: "", stripeColor: "", colorName: "" })
                );
                ensureBoxFitsConnectors(pinRow.box);
                renderAll();
            },
        });

        const awgInput = domEl("input", {
            type: "text",
            className: "cad-comp-cell-input pin-awg",
            "data-comp-field": "awg",
            placeholder: "—",
            value: pin.awg || "",
            maxlength: "16",
            "aria-label": `Pin ${pin.number} AWG`,
            onKeyDown: handleCellKeyDown("awg"),
            onChange: (e) => {
                const nextVal = e.target.value;
                if (nextVal === (pin.awg || "")) return;
                pushUndo();
                pin.awg = nextVal;
                renderAll({ skipComponentsView: true });
            },
        });

        const breakerInput = domEl("input", {
            type: "text",
            className: "cad-comp-cell-input pin-breaker",
            "data-comp-field": "breaker",
            placeholder: "—",
            value: pin.breaker || "",
            maxlength: "24",
            "aria-label": `Pin ${pin.number} breaker`,
            onKeyDown: handleCellKeyDown("breaker"),
            onChange: (e) => {
                const nextVal = e.target.value;
                if (nextVal === (pin.breaker || "")) return;
                pushUndo();
                pin.breaker = nextVal;
                renderAll({ skipComponentsView: true });
            },
        });

        return [
            domEl("td", { className: "cad-comp-pin-num" }, [numInput]),
            colorCell,
            domEl("td", {}, [labelInput]),
            domEl("td", {}, [awgInput]),
            domEl("td", {}, [breakerInput]),
        ];
    }

    function renderComponentsViewBody(bodyEl, filtered) {
        const { layout, scope, sortBy, sortDir, collapsedKeys } = state.componentsView;
        if (filtered.components.length === 0 && filtered.flatRows.length === 0) {
            bodyEl.replaceChildren(
                domEl("div", {
                    className: "cad-comp-empty",
                    textContent: "No components or pins match your current filter.",
                })
            );
            return;
        }

        if (layout === "table") {
            const compareVal = (row) => {
                if (sortBy === "connector") return row.displayName.toLowerCase();
                if (sortBy === "pin") {
                    const num = parseInt(row.pin.number, 10);
                    return Number.isFinite(num) ? [0, num, row.pin.number] : [1, 0, String(row.pin.number)];
                }
                if (sortBy === "label") return (row.pin.label || "").toLowerCase();
                if (sortBy === "connected") return (row.connectedSummary || "\uffff").toLowerCase();
                return `${row.box.label}::${row.displayName}`.toLowerCase();
            };
            const sortedRows = filtered.flatRows.slice().sort((a, b) => {
                const va = compareVal(a);
                const vb = compareVal(b);
                let cmp = 0;
                if (Array.isArray(va) && Array.isArray(vb)) {
                    cmp = va[0] - vb[0] || va[1] - vb[1] || va[2].localeCompare(vb[2]);
                } else {
                    cmp = String(va).localeCompare(String(vb));
                }
                if (cmp === 0) {
                    const na = parseInt(a.pin.number, 10);
                    const nb = parseInt(b.pin.number, 10);
                    cmp = (Number.isFinite(na) && Number.isFinite(nb))
                        ? na - nb
                        : String(a.pin.number).localeCompare(String(b.pin.number));
                }
                return sortDir === "desc" ? -cmp : cmp;
            });

            const makeSortTh = (colKey, text) => {
                const isAct = sortBy === colKey;
                const arrow = isAct ? (sortDir === "asc" ? " ▲" : " ▼") : "";
                return domEl("th", {
                    className: "sortable",
                    textContent: `${text}${arrow}`,
                    onClick: () => {
                        if (state.componentsView.sortBy === colKey) {
                            state.componentsView.sortDir = state.componentsView.sortDir === "asc" ? "desc" : "asc";
                        } else {
                            state.componentsView.sortBy = colKey;
                            state.componentsView.sortDir = "asc";
                        }
                        renderComponentsView();
                    },
                });
            };

            const table = domEl("table", { className: "cad-comp-table" }, [
                domEl("thead", {}, [
                    domEl("tr", {}, [
                        scope === "project" ? domEl("th", { textContent: "Sheet" }) : null,
                        makeSortTh("component", "Component"),
                        makeSortTh("connector", "Connector"),
                        makeSortTh("pin", "Pin #"),
                        domEl("th", { textContent: "Wire Color" }),
                        makeSortTh("label", "Signal / Label"),
                        domEl("th", { textContent: "AWG" }),
                        domEl("th", { textContent: "Breaker" }),
                        makeSortTh("connected", "Connected To"),
                    ]),
                ]),
                domEl(
                    "tbody",
                    {},
                    sortedRows.map((row) =>
                        domEl(
                            "tr",
                            {
                                onPointerDown: (e) => {
                                    const tbody = e.currentTarget.parentElement;
                                    if (tbody) tbody.querySelectorAll("tr.focused-pin-row").forEach((r) => r.classList.remove("focused-pin-row"));
                                    e.currentTarget.classList.add("focused-pin-row");
                                    selectComponentFromComponentsView(row.pageId, row.box.id, row.conn.id, { scrollSidebar: false });
                                },
                                onFocusIn: (e) => {
                                    const tbody = e.currentTarget.parentElement;
                                    if (tbody) tbody.querySelectorAll("tr.focused-pin-row").forEach((r) => r.classList.remove("focused-pin-row"));
                                    e.currentTarget.classList.add("focused-pin-row");
                                    selectComponentFromComponentsView(row.pageId, row.box.id, row.conn.id, { scrollSidebar: false });
                                },
                            },
                            [
                                scope === "project" ? domEl("td", { textContent: row.pageName }) : null,
                                domEl("td", {}, [
                                    domEl("button", {
                                        type: "button",
                                        className: "cad-comp-link-btn",
                                        textContent: row.box.label,
                                        title: "Locate component on schematic",
                                        onClick: () => focusComponentOnCanvas(row.pageId, row.box.id),
                                    }),
                                ]),
                                domEl("td", {}, [
                                    domEl("button", {
                                        type: "button",
                                        className: "cad-comp-link-btn",
                                        textContent: row.displayName,
                                        title: "Locate connector on schematic",
                                        onClick: () => focusComponentOnCanvas(row.pageId, row.box.id, row.conn.id),
                                    }),
                                ]),
                                ...buildPinFieldCells(row),
                                domEl("td", {}, [renderWireBadgesForPin(row)]),
                            ]
                        )
                    )
                ),
            ]);
            bodyEl.replaceChildren(domEl("div", { className: "cad-comp-table-wrap" }, [table]));
            return;
        }

        // Grouped List view: one card per component box -> collapsible connector blocks -> pin tables
        const cards = filtered.components.map((comp) => {
            const box = comp.box;
            const totalBoxPins = comp.totalBoxPins ?? comp.connectors.reduce((s, c) => s + (c.totalPinCount ?? c.pins.length), 0);
            const wiredBoxPins = comp.wiredBoxPins ?? comp.connectors.reduce((s, c) => s + c.wiredCount, 0);

            const connBlocks = comp.connectors.length > 0
                ? comp.connectors.map((cEntry) => {
                      const isCollapsed = collapsedKeys.has(cEntry.key);
                      const totalConnPins = cEntry.totalPinCount ?? cEntry.pins.length;
                      const unwiredConnPins = Math.max(0, totalConnPins - cEntry.wiredCount);
                      const head = domEl("div", {
                          className: "cad-comp-conn-head",
                          onClick: () => {
                              if (collapsedKeys.has(cEntry.key)) collapsedKeys.delete(cEntry.key);
                              else collapsedKeys.add(cEntry.key);
                              selectComponentFromComponentsView(comp.pageId, box.id, cEntry.conn.id, { scrollSidebar: true });
                              renderComponentsView();
                          },
                      }, [
                          domEl("div", { className: "cad-comp-conn-left" }, [
                              domEl("span", { textContent: isCollapsed ? "▸" : "▾" }),
                              domEl("span", { className: "cad-comp-conn-name", textContent: cEntry.displayName }),
                              domEl("span", {
                                  className: "cad-comp-badge",
                                  textContent: `${cEntry.conn.layout || "single"} · ${cEntry.conn.side || "bottom"}`,
                              }),
                              domEl("span", {
                                  className: `cad-comp-badge ${cEntry.wiredCount > 0 ? "wired" : ""}`,
                                  textContent: `${cEntry.wiredCount}/${totalConnPins} wired`,
                              }),
                              unwiredConnPins > 0
                                  ? domEl("span", {
                                        className: "cad-comp-badge unwired",
                                        textContent: `${unwiredConnPins} unwired`,
                                    })
                                  : null,
                          ]),
                          domEl("button", {
                              type: "button",
                              className: "cad-btn cad-btn-sm",
                              textContent: "🎯 Locate",
                              onClick: (e) => {
                                  e.stopPropagation();
                                  focusComponentOnCanvas(comp.pageId, box.id, cEntry.conn.id);
                              },
                          }),
                      ]);

                      const children = [head];
                      if (!isCollapsed && cEntry.pins.length > 0) {
                          const pinTable = domEl(
                              "table",
                              {
                                  className: "cad-comp-table",
                                  onPointerDown: () =>
                                      selectComponentFromComponentsView(comp.pageId, box.id, cEntry.conn.id, { scrollSidebar: false }),
                                  onFocusIn: () =>
                                      selectComponentFromComponentsView(comp.pageId, box.id, cEntry.conn.id, { scrollSidebar: false }),
                              },
                              [
                                  domEl("thead", {}, [
                                      domEl("tr", {}, [
                                          domEl("th", { textContent: "Pin #" }),
                                          domEl("th", { textContent: "Wire Color" }),
                                          domEl("th", { textContent: "Signal / Label" }),
                                          domEl("th", { textContent: "AWG" }),
                                          domEl("th", { textContent: "Breaker" }),
                                          domEl("th", { textContent: "Connected To" }),
                                      ]),
                                  ]),
                                  domEl(
                                      "tbody",
                                      {},
                                      cEntry.pins.map((pRow) =>
                                          domEl("tr", {}, [
                                              ...buildPinFieldCells(pRow),
                                              domEl("td", {}, [renderWireBadgesForPin(pRow)]),
                                          ])
                                      )
                                  ),
                              ]
                          );
                          children.push(pinTable);
                      }
                      const isFocusedConn = state.componentsView.focusedConnId === cEntry.conn.id;
                      return domEl(
                          "div",
                          {
                              className: `cad-comp-conn-block${isFocusedConn ? " focused-conn-block" : ""}`,
                              "data-comp-conn-id": cEntry.conn.id,
                          },
                          children
                      );
                  })
                : [domEl("p", { className: "cad-micro-note", style: { margin: 0 }, textContent: "No connectors on this component." })];

            return domEl(
                "article",
                {
                    className: `cad-comp-card${state.componentsView.focusedBoxId === box.id ? " focused-comp-card" : ""}`,
                    "data-comp-box-id": box.id,
                    style: { borderLeftColor: box.color || "#334155" },
                },
                [
                    domEl(
                        "div",
                        {
                            className: "cad-comp-card-header",
                            onClick: (e) => {
                                if (e.target && e.target.closest && e.target.closest("button")) return;
                                selectComponentFromComponentsView(comp.pageId, box.id, null, { scrollSidebar: false });
                            },
                        },
                        [
                            domEl("div", { className: "cad-comp-card-title-wrap" }, [
                                domEl("span", { className: "cad-comp-card-name", textContent: box.label }),
                                box.subtitle ? domEl("span", { className: "cad-comp-card-sub", textContent: box.subtitle }) : null,
                                scope === "project" ? domEl("span", { className: "cad-comp-badge", textContent: comp.pageName }) : null,
                            ]),
                            domEl("div", { className: "cad-comp-card-meta" }, [
                                domEl("span", { className: "cad-comp-badge", textContent: `${comp.connectors.length} conn · ${wiredBoxPins}/${totalBoxPins} wired` }),
                                domEl("button", {
                                    type: "button",
                                    className: "cad-btn cad-btn-sm",
                                    textContent: "🎯 Locate",
                                    onClick: () => focusComponentOnCanvas(comp.pageId, box.id),
                                }),
                            ]),
                        ]
                    ),
                    domEl("div", { className: "cad-comp-conn-list" }, connBlocks),
                ]
            );
        });

        bodyEl.replaceChildren(...cards);
    }

    function renderComponentsView() {
        const container = document.getElementById("componentsView");
        if (!container || !state.componentsView.open) return;

        const rawData = collectComponentsPinData(state.componentsView.scope);
        const filtered = filterComponentsPinData(rawData);
        const { scope, layout, pinFilter, query } = state.componentsView;

        let toolbarEl = container.querySelector(".cad-comp-toolbar");
        let bodyEl = container.querySelector("#componentsViewBody");

        if (!toolbarEl || !bodyEl) {
            const searchInput = domEl("input", {
                type: "search",
                id: "componentsSearchInput",
                className: "cad-input cad-comp-search",
                placeholder: "Filter components, connectors, pins...",
                value: query,
                onInput: (e) => {
                    state.componentsView.query = e.target.value;
                    renderComponentsView();
                },
            });

            toolbarEl = domEl("div", { className: "cad-comp-toolbar" }, [
                domEl("div", { className: "cad-comp-toolbar-left" }, [
                    domEl("span", { className: "cad-comp-title", textContent: "Components & Pins" }),
                    domEl("div", { id: "componentsStatsPills", className: "cad-comp-stats" }),
                ]),
                domEl("div", { className: "cad-comp-toolbar-right" }, [
                    domEl("div", { className: "cad-seg-group", "data-seg": "scope" }, [
                        domEl("button", {
                            type: "button",
                            className: "cad-seg-btn cad-scope-sheet-btn",
                            "data-val": "sheet",
                            textContent: "Current Sheet",
                            onClick: () => {
                                state.componentsView.scope = "sheet";
                                renderComponentsView();
                                renderPageTabs();
                            },
                        }),
                        domEl("button", {
                            type: "button",
                            className: "cad-seg-btn",
                            "data-val": "project",
                            textContent: "All Sheets",
                            onClick: () => {
                                state.componentsView.scope = "project";
                                renderComponentsView();
                                renderPageTabs();
                            },
                        }),
                    ]),
                    domEl("div", { className: "cad-seg-group", "data-seg": "layout" }, [
                        domEl("button", {
                            type: "button",
                            className: "cad-seg-btn",
                            "data-val": "grouped",
                            textContent: "Grouped List",
                            onClick: () => {
                                state.componentsView.layout = "grouped";
                                renderComponentsView();
                            },
                        }),
                        domEl("button", {
                            type: "button",
                            className: "cad-seg-btn",
                            "data-val": "table",
                            textContent: "Pin Table",
                            onClick: () => {
                                state.componentsView.layout = "table";
                                renderComponentsView();
                            },
                        }),
                    ]),
                    domEl("div", { className: "cad-seg-group", "data-seg": "pinFilter" }, [
                        domEl("button", {
                            type: "button",
                            className: "cad-seg-btn",
                            "data-val": "all",
                            textContent: "All",
                            onClick: () => {
                                state.componentsView.pinFilter = "all";
                                renderComponentsView();
                            },
                        }),
                        domEl("button", {
                            type: "button",
                            className: "cad-seg-btn",
                            "data-val": "wired",
                            textContent: "Wired",
                            onClick: () => {
                                state.componentsView.pinFilter = "wired";
                                renderComponentsView();
                            },
                        }),
                        domEl("button", {
                            type: "button",
                            className: "cad-seg-btn",
                            "data-val": "unwired",
                            textContent: "Unwired",
                            onClick: () => {
                                state.componentsView.pinFilter = "unwired";
                                renderComponentsView();
                            },
                        }),
                    ]),
                    searchInput,
                    domEl("button", {
                        type: "button",
                        id: "componentsCollapseToggleBtn",
                        className: "cad-btn cad-btn-sm",
                        textContent: "Collapse All",
                        onClick: () => {
                            const cur = filterComponentsPinData(collectComponentsPinData(state.componentsView.scope));
                            const allKeys = cur.components.flatMap((c) => c.connectors.map((cn) => cn.key));
                            const allCollapsed = allKeys.length > 0 && allKeys.every((k) => state.componentsView.collapsedKeys.has(k));
                            if (allCollapsed) {
                                state.componentsView.collapsedKeys.clear();
                            } else {
                                allKeys.forEach((k) => state.componentsView.collapsedKeys.add(k));
                            }
                            renderComponentsView();
                        },
                    }),
                    domEl("button", {
                        type: "button",
                        className: "cad-btn cad-btn-sm",
                        textContent: "⬇ CSV",
                        title: "Download components & pins table as CSV",
                        onClick: () => exportComponentsCsv(filterComponentsPinData(collectComponentsPinData(state.componentsView.scope))),
                    }),
                    domEl("button", {
                        type: "button",
                        className: "cad-btn cad-btn-sm",
                        textContent: "↗ New Tab",
                        title: "Open printable table in a new browser tab",
                        onClick: () => openComponentsInNewTab(filterComponentsPinData(collectComponentsPinData(state.componentsView.scope))),
                    }),
                    domEl("button", {
                        type: "button",
                        className: "cad-btn cad-btn-sm",
                        textContent: "🗺 Schematic",
                        title: "Return to schematic canvas",
                        onClick: () => toggleComponentsView(false),
                    }),
                ]),
            ]);

            bodyEl = domEl("div", { id: "componentsViewBody", className: "cad-comp-scroll" });
            container.replaceChildren(toolbarEl, bodyEl);
        }

        const statsEl = toolbarEl.querySelector("#componentsStatsPills");
        if (statsEl) {
            statsEl.replaceChildren(
                domEl("span", { className: "cad-comp-stat-pill", textContent: `${filtered.totals.componentCount} components` }),
                domEl("span", { className: "cad-comp-stat-pill", textContent: `${filtered.totals.connectorCount} connectors` }),
                domEl("span", { className: "cad-comp-stat-pill", textContent: `${filtered.totals.wiredPins}/${filtered.totals.totalPins} pins wired` })
            );
        }
        const curSheetName = activePage()?.name || "Current Sheet";
        const totalSheetCount = (state.project?.pages || []).length;
        toolbarEl.querySelectorAll('.cad-seg-group[data-seg="scope"] .cad-seg-btn').forEach((b) => {
            b.classList.toggle("active", b.dataset.val === scope);
            if (b.dataset.val === "sheet") {
                b.textContent = `📄 ${curSheetName}`;
                b.title = `Show components only on active sheet: ${curSheetName}`;
            } else if (b.dataset.val === "project") {
                b.textContent = `All Sheets (${totalSheetCount})`;
                b.title = `Show components across all ${totalSheetCount} sheets in project`;
            }
        });
        toolbarEl.querySelectorAll('.cad-seg-group[data-seg="layout"] .cad-seg-btn').forEach((b) => {
            b.classList.toggle("active", b.dataset.val === layout);
        });
        toolbarEl.querySelectorAll('.cad-seg-group[data-seg="pinFilter"] .cad-seg-btn').forEach((b) => {
            b.classList.toggle("active", b.dataset.val === pinFilter);
        });
        const searchEl = toolbarEl.querySelector("#componentsSearchInput");
        if (searchEl && document.activeElement !== searchEl) {
            searchEl.value = query || "";
        }
        const collapseBtn = toolbarEl.querySelector("#componentsCollapseToggleBtn");
        if (collapseBtn) {
            collapseBtn.hidden = layout !== "grouped";
            const allKeys = filtered.components.flatMap((c) => c.connectors.map((cn) => cn.key));
            const allCollapsed = allKeys.length > 0 && allKeys.every((k) => state.componentsView.collapsedKeys.has(k));
            collapseBtn.textContent = allCollapsed ? "Expand All" : "Collapse All";
        }

        const prevBodyScrollTop = bodyEl.scrollTop;
        const prevTableWrap = bodyEl.querySelector(".cad-comp-table-wrap");
        const prevTableTop = prevTableWrap ? prevTableWrap.scrollTop : 0;
        const prevTableLeft = prevTableWrap ? prevTableWrap.scrollLeft : 0;

        renderComponentsViewBody(bodyEl, filtered);

        bodyEl.scrollTop = prevBodyScrollTop;
        const nextTableWrap = bodyEl.querySelector(".cad-comp-table-wrap");
        if (nextTableWrap) {
            nextTableWrap.scrollTop = prevTableTop;
            nextTableWrap.scrollLeft = prevTableLeft;
        }
    }

    function syncComponentsViewVisibility() {
        const container = document.getElementById("componentsView");
        if (!container) return;
        const isOpen = Boolean(state.componentsView.open);
        container.hidden = !isOpen;
        if (isOpen) {
            renderComponentsView();
        }
    }

    function scrollContainerToElement(container, el, pad = 12) {
        if (!container || !el) return;
        const cRect = container.getBoundingClientRect();
        const elRect = el.getBoundingClientRect();
        if (!cRect.height) return;
        const targetTop = Math.max(0, container.scrollTop + (elRect.top - cRect.top) - pad);
        container.scrollTo({ top: targetTop, behavior: "smooth" });
    }

    function scrollComponentsViewToTarget(boxId, connId = null) {
        const bodyEl = document.getElementById("componentsViewBody");
        if (!bodyEl) return;
        let targetEl = null;
        if (connId) {
            for (const el of bodyEl.querySelectorAll("[data-comp-conn-id]")) {
                if (el.getAttribute("data-comp-conn-id") === connId) {
                    targetEl = el;
                    break;
                }
            }
        }
        if (!targetEl && boxId) {
            for (const el of bodyEl.querySelectorAll("[data-comp-box-id]")) {
                if (el.getAttribute("data-comp-box-id") === boxId) {
                    targetEl = el;
                    break;
                }
            }
        }
        scrollContainerToElement(bodyEl, targetEl, 12);
    }

    function scrollInspectorToConnector(connId) {
        if (!connId) return;
        const inspectorAside = document.getElementById("rightInspector");
        if (!inspectorAside) return;
        for (const card of inspectorAside.querySelectorAll("[data-inspector-conn-id]")) {
            if (card.getAttribute("data-inspector-conn-id") === connId) {
                scrollContainerToElement(inspectorAside, card, 12);
                break;
            }
        }
    }

    function selectComponentFromComponentsView(pageId, boxId, connId = null, { scrollSidebar = true } = {}) {
        if (!boxId) return;
        const targetPageId = pageId || state.activePageId;
        const pageChanged = Boolean(targetPageId && state.activePageId !== targetPageId);
        if (pageChanged) {
            state.activePageId = targetPageId;
        }
        const page = activePage();
        const box = page ? (page.boxes || []).find((b) => b.id === boxId) : null;
        if (!box) return;

        const nextConnId = connId || null;
        const nextSelConn = nextConnId
            ? { boxId: box.id, connId: nextConnId }
            : ((box.connectors || []).length === 1 ? { boxId: box.id, connId: box.connectors[0].id } : null);

        const alreadySynced =
            !pageChanged &&
            state.selection &&
            state.selection.type === "box" &&
            state.selection.id === box.id &&
            state.multiSelectedIds.size === 0 &&
            state.componentsView.focusedBoxId === box.id &&
            (state.componentsView.focusedConnId || null) === nextConnId &&
            (state.selectedConnector?.connId || null) === (nextSelConn?.connId || null);

        state.selection = { type: "box", id: box.id };
        state.multiSelectedIds.clear();
        state.selectedConnector = nextSelConn;
        state.componentsView.focusedBoxId = box.id;
        state.componentsView.focusedConnId = nextConnId;

        const bodyEl = document.getElementById("componentsViewBody");
        if (bodyEl) {
            bodyEl.querySelectorAll("[data-comp-box-id]").forEach((card) => {
                card.classList.toggle("focused-comp-card", card.getAttribute("data-comp-box-id") === box.id);
            });
            bodyEl.querySelectorAll("[data-comp-conn-id]").forEach((blk) => {
                blk.classList.toggle("focused-conn-block", Boolean(nextConnId && blk.getAttribute("data-comp-conn-id") === nextConnId));
            });
        }

        if (!alreadySynced) {
            renderAll({ skipComponentsView: true });
        }
        if (nextConnId && scrollSidebar) {
            requestAnimationFrame(() => scrollInspectorToConnector(nextConnId));
        }
    }

    function toggleComponentsView(forceOpen = null) {
        const next = forceOpen === null ? !state.componentsView.open : Boolean(forceOpen);
        state.componentsView.open = next;
        if (!next) {
            state.componentsView.focusedBoxId = null;
            state.componentsView.focusedConnId = null;
            closeCompWirePicker();
        } else if (state.selection && state.selection.type === "box") {
            state.componentsView.focusedBoxId = state.selection.id;
            state.componentsView.focusedConnId = state.selectedConnector?.connId || null;
        }
        renderPageTabs();
        const page = activePage();
        if (page) updateToolbarButtons(page);
        syncComponentsViewVisibility();
        renderInspector();
    }

    function openComponentInComponentsView(pageId, boxId) {
        if (!boxId) return;
        const targetPageId = pageId || state.activePageId;
        if (targetPageId && state.activePageId !== targetPageId) {
            state.activePageId = targetPageId;
        }
        const page = activePage();
        const box = page ? (page.boxes || []).find((b) => b.id === boxId) : null;
        if (box) {
            state.selection = { type: "box", id: box.id };
            state.multiSelectedIds.clear();
            state.selectedConnector = (box.connectors || []).length === 1
                ? { boxId: box.id, connId: box.connectors[0].id }
                : null;
        }
        state.componentsView.open = true;
        state.componentsView.scope = "sheet";
        state.componentsView.layout = "grouped";
        state.componentsView.pinFilter = "all";
        state.componentsView.query = "";
        state.componentsView.focusedBoxId = boxId;
        state.componentsView.focusedConnId = null;
        if (box) {
            for (const c of box.connectors || []) {
                state.componentsView.collapsedKeys.delete(`${page.id}::${box.id}::${c.id}`);
            }
        }
        renderPageTabs();
        if (page) updateToolbarButtons(page);
        syncComponentsViewVisibility();
        renderInspector();
        requestAnimationFrame(() => scrollComponentsViewToTarget(boxId));
    }

    // =========================================================================
    // RIGHT INSPECTOR
    // =========================================================================
    function buildInspectorComponentSwitcher(page) {
        if (!state.componentsView.open || !page || !(page.boxes || []).length) return null;
        const curBoxId = state.selection && state.selection.type === "box" ? state.selection.id : "";
        const selectEl = domEl(
            "select",
            {
                id: "inspectorCompSwitcher",
                className: "cad-select cad-select-sm",
                "aria-label": "Inspect component",
                onChange: (e) => {
                    const nextId = e.target.value;
                    if (!nextId) return;
                    const nextBox = (page.boxes || []).find((b) => b.id === nextId);
                    if (!nextBox) return;
                    state.selection = { type: "box", id: nextBox.id };
                    state.multiSelectedIds.clear();
                    state.selectedConnector =
                        (nextBox.connectors || []).length === 1
                            ? { boxId: nextBox.id, connId: nextBox.connectors[0].id }
                            : null;
                    state.componentsView.focusedBoxId = nextBox.id;
                    state.componentsView.focusedConnId = null;
                    renderAll();
                    requestAnimationFrame(() => scrollComponentsViewToTarget(nextBox.id));
                },
            },
            [
                !curBoxId
                    ? domEl("option", { value: "", textContent: "Select component to inspect…" })
                    : null,
                ...(page.boxes || []).map((b) =>
                    domEl("option", {
                        value: b.id,
                        selected: b.id === curBoxId,
                        textContent: `${b.label || "Component"} (${(b.connectors || []).length} conn)`,
                    })
                ),
            ]
        );
        return domEl("div", { className: "cad-insp-card cad-insp-comp-switcher" }, [
            domEl("label", { className: "cad-field-label" }, [
                domEl("span", { textContent: "Inspect Component" }),
                selectEl,
            ]),
        ]);
    }

    function renderReadOnlyInspector(body, page) {
        const selectionKey = state.selection
            ? `${state.selection.type}:${state.selection.id}`
            : "";
        if (selectionKey && selectionKey !== state.roLastSelectionKey) {
            setViewerInspectorOpen(true);
        }
        state.roLastSelectionKey = selectionKey;

        const roHeader = (title) =>
            domEl("div", { className: "cad-ro-header" }, [
                domEl("div", { className: "cad-section-title", style: { marginBottom: 0 }, textContent: title }),
                domEl("button", {
                    type: "button",
                    className: "cad-btn cad-btn-sm",
                    title: "Hide details panel",
                    textContent: "✕",
                    onClick: () => setViewerInspectorOpen(false),
                }),
            ]);

        if (!state.selection) {
            const conns = (page.boxes || []).reduce((acc, b) => acc + (b.connectors?.length || 0), 0);
            const pins = (page.boxes || []).reduce((acc, b) => acc + (b.connectors || []).reduce((a, c) => a + (c.pins?.length || 0), 0), 0);
            body.replaceChildren(
                roHeader("Sheet Overview"),
                buildInspectorComponentSwitcher(page),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("div", { className: "cad-ro-kv" }, [
                        domEl("span", { textContent: "Sheet" }),
                        domEl("span", { className: "cad-ro-val", textContent: page.name || "Sheet" }),
                    ]),
                    domEl("div", { className: "cad-ro-kv" }, [
                        domEl("span", { textContent: "Mode" }),
                        domEl("span", { className: "cad-ro-val", textContent: page.mode === "system" ? "High-Level System Diagram" : "Detailed Wiring Schematic" }),
                    ]),
                    domEl("div", { className: "cad-ro-kv" }, [
                        domEl("span", { textContent: "Contents" }),
                        domEl("span", { className: "cad-ro-val", textContent: `${(page.boxes || []).length} boxes · ${conns} conn · ${pins} pins · ${(page.wires || []).length} wires` }),
                    ]),
                    domEl("label", { className: "cad-check-label" }, [
                        domEl("input", {
                            type: "checkbox",
                            checked: Boolean(state.dimUnselectedWires),
                            onChange: (e) => setDimUnselectedWires(e.target.checked),
                        }),
                        domEl("span", { textContent: "Dim unselected wires on selection" }),
                    ]),
                ]),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("div", { className: "cad-section-title", style: { marginBottom: 0 }, textContent: "Browsing Tips" }),
                    domEl("p", { className: "cad-micro-note", textContent: "• Click any box, connector, or wire to inspect pinouts and signal details." }),
                    domEl("p", { className: "cad-micro-note", textContent: "• Drag empty space (or use Pan mode) to move around; scroll to zoom." }),
                    domEl("p", { className: "cad-micro-note", textContent: "• Use Search above or switch to 📋 Components for full pin tables." }),
                ])
            );
            return;
        }

        if (state.selection.type === "box") {
            const box = (page.boxes || []).find((b) => b.id === state.selection.id);
            if (!box) return;
            const connCards = (box.connectors || []).map((conn) => {
                const isExp = state.expandedConnectorId === conn.id || (box.connectors || []).length === 1;
                const connGroups = getWireGroupsForConnector(page, box.id, conn.id);
                return domEl("div", {
                    className: isExp ? "cad-insp-card active-conn-card" : "cad-insp-card",
                    "data-inspector-conn-id": conn.id,
                }, [
                    domEl("div", { className: "cad-row-between" }, [
                        domEl("strong", { style: { fontSize: "0.82rem" }, textContent: formatConnectorDisplayLabel(conn) || "Connector" }),
                        domEl("span", { className: "cad-comp-badge", textContent: `${conn.layout || "single"} · ${conn.side || "bottom"}` }),
                    ]),
                    connGroups.length > 0
                        ? domEl(
                              "div",
                              { className: "cad-group-pill-list" },
                              connGroups.map((grp) =>
                                  domEl("button", {
                                      type: "button",
                                      className: "cad-group-pill",
                                      textContent: `${grp.shielded ? "🛡️ " : "🔗 "}${formatWireGroupDefaultName(grp)} (${grp.wireIds.length}w)`,
                                      onClick: () => {
                                          state.selection = { type: "wireGroup", id: grp.id };
                                          state.multiSelectedIds.clear();
                                          renderAll();
                                      },
                                  })
                              )
                          )
                        : null,
                    domEl("div", { className: "cad-row-between" }, [
                        domEl("span", { className: "cad-micro-note", style: { margin: 0 }, textContent: `${(conn.pins || []).length} pins` }),
                        domEl("button", {
                            type: "button",
                            className: "cad-btn cad-btn-sm",
                            textContent: isExp ? "Hide Pins" : `Show Pins (${(conn.pins || []).length})`,
                            onClick: () => {
                                state.expandedConnectorId = state.expandedConnectorId === conn.id ? null : conn.id;
                                state.selectedConnector = { boxId: box.id, connId: conn.id };
                                renderAll();
                            },
                        }),
                    ]),
                    isExp
                        ? domEl("table", { className: "cad-ro-pin-table" }, [
                              domEl("thead", {}, [
                                  domEl("tr", {}, [
                                      domEl("th", { textContent: "#" }),
                                      domEl("th", { textContent: "Color" }),
                                      domEl("th", { textContent: "Signal" }),
                                      domEl("th", { textContent: "AWG" }),
                                      domEl("th", { textContent: "CB" }),
                                  ]),
                              ]),
                              domEl(
                                  "tbody",
                                  {},
                                  (conn.pins || []).map((p, idx) =>
                                      domEl("tr", { "data-inspector-pin-id": p.id }, [
                                          domEl("td", { className: "cad-ro-pin-num", textContent: String(p.number || idx + 1) }),
                                          domEl("td", {}, [buildColorDescriptorNode(p)]),
                                          domEl("td", { textContent: p.label || "—" }),
                                          domEl("td", { textContent: p.awg || "—" }),
                                          domEl("td", { textContent: p.breaker || "—" }),
                                      ])
                                  )
                              ),
                          ])
                        : null,
                ].filter(Boolean));
            });

            body.replaceChildren(
                roHeader("Component"),
                buildInspectorComponentSwitcher(page),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("div", { className: "cad-ro-kv" }, [
                        domEl("span", { textContent: "Label" }),
                        domEl("span", { className: "cad-ro-val", textContent: box.label || "Box" }),
                    ]),
                    box.subtitle
                        ? domEl("div", { className: "cad-ro-kv" }, [
                              domEl("span", { textContent: "Subtitle" }),
                              domEl("span", { className: "cad-ro-val", textContent: box.subtitle }),
                          ])
                        : null,
                    domEl("button", {
                        type: "button",
                        className: "cad-btn cad-btn-sm",
                        textContent: "📋 View in Components",
                        onClick: () => openComponentInComponentsView(page.id, box.id),
                    }),
                ].filter(Boolean)),
                ...connCards
            );
            return;
        }

        if (state.selection.type === "wire") {
            const wire = (page.wires || []).find((w) => w.id === state.selection.id);
            if (!wire) return;
            const grp = getWireGroupForWire(page, wire.id);
            const colorHex = normalizeHexColor(wire.color) || wire.color || "#334155";
            const stripeHex = normalizeHexColor(wire.stripeColor);
            const colorText = findWireColorName(colorHex) || colorHex;
            const stripeText = stripeHex ? ` / ${findWireColorName(stripeHex) || stripeHex}` : "";
            const swatch = stripeHex
                ? `repeating-linear-gradient(135deg, ${colorHex} 0 3px, ${stripeHex} 3px 6px)`
                : colorHex;

            body.replaceChildren(
                roHeader("Wire Details"),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("div", { className: "cad-ro-kv" }, [
                        domEl("span", { textContent: "From" }),
                        domEl("span", { className: "cad-ro-val", textContent: formatWireEndpointOnPage(page, wire.from) }),
                    ]),
                    domEl("div", { className: "cad-ro-kv" }, [
                        domEl("span", { textContent: "To" }),
                        domEl("span", { className: "cad-ro-val", textContent: formatWireEndpointOnPage(page, wire.to) }),
                    ]),
                    domEl("div", { className: "cad-ro-kv" }, [
                        domEl("span", { textContent: "Gauge" }),
                        domEl("span", { className: "cad-ro-val", textContent: wire.awg ? `${wire.awg} AWG` : "—" }),
                    ]),
                    domEl("div", { className: "cad-ro-kv" }, [
                        domEl("span", { textContent: "Color" }),
                        domEl("span", { className: "cad-ro-val" }, [
                            domEl("span", { className: "cad-ro-pin-dot", style: { background: swatch } }),
                            `${colorText}${stripeText}`,
                        ]),
                    ]),
                    domEl("div", { className: "cad-ro-kv" }, [
                        domEl("span", { textContent: "Shielded" }),
                        domEl("span", { className: "cad-ro-val", textContent: wire.shielded ? "Yes" : "No" }),
                    ]),
                    wire.customLabel
                        ? domEl("div", { className: "cad-ro-kv" }, [
                              domEl("span", { textContent: "Label" }),
                              domEl("span", { className: "cad-ro-val", textContent: wire.customLabel }),
                          ])
                        : null,
                    grp
                        ? domEl("button", {
                              type: "button",
                              className: "cad-group-pill",
                              textContent: `${grp.shielded ? "🛡️ " : "🔗 "}${formatWireGroupDefaultName(grp)}`,
                              onClick: () => {
                                  state.selection = { type: "wireGroup", id: grp.id };
                                  state.multiSelectedIds.clear();
                                  renderAll();
                              },
                          })
                        : null,
                ].filter(Boolean))
            );
            return;
        }

        if (state.selection.type === "wireGroup") {
            const grp = (page.wireGroups || []).find((g) => g.id === state.selection.id);
            if (!grp) return;
            const memberWires = (grp.wireIds || []).map((wid) => page.wires.find((w) => w.id === wid)).filter(Boolean);
            const drainDesc = !grp.shielded
                ? "—"
                : grp.drainMode === "none"
                    ? "Shield Ring Only"
                    : grp.drainMode === "label"
                        ? (grp.drainNote || "Custom Drain Note")
                        : "Ground (GND)";
            body.replaceChildren(
                roHeader("Cable / Wire Group"),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("div", { className: "cad-ro-kv" }, [
                        domEl("span", { textContent: "Name" }),
                        domEl("span", { className: "cad-ro-val", textContent: formatWireGroupDefaultName(grp) }),
                    ]),
                    domEl("div", { className: "cad-ro-kv" }, [
                        domEl("span", { textContent: "Shielded" }),
                        domEl("span", { className: "cad-ro-val", textContent: grp.shielded ? "Yes" : "No" }),
                    ]),
                    grp.shielded
                        ? domEl("div", { className: "cad-ro-kv" }, [
                              domEl("span", { textContent: "Drain" }),
                              domEl("span", { className: "cad-ro-val", textContent: drainDesc }),
                          ])
                        : null,
                    domEl("div", { className: "cad-ro-kv" }, [
                        domEl("span", { textContent: "Twisted" }),
                        domEl("span", { className: "cad-ro-val", textContent: grp.twisted ? "Yes" : "No" }),
                    ]),
                ].filter(Boolean)),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("div", { className: "cad-label-sm", textContent: `Conductors (${memberWires.length})` }),
                    ...memberWires.map((w) => {
                        const swatch = w.stripeColor
                            ? `repeating-linear-gradient(135deg, ${w.color || "#334155"} 0 3px, ${w.stripeColor} 3px 6px)`
                            : (w.color || "#334155");
                        return domEl("div", { className: "cad-row-inline", style: { fontSize: "0.74rem" } }, [
                            domEl("span", { className: "cad-wire-group-color-dot", style: { background: swatch } }),
                            domEl("button", {
                                type: "button",
                                className: "cad-btn cad-btn-sm",
                                style: { flex: 1, textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
                                textContent: computeAutoWireLabel(page, w),
                                onClick: () => {
                                    state.selection = { type: "wire", id: w.id };
                                    state.multiSelectedIds.clear();
                                    renderAll();
                                },
                            }),
                        ]);
                    }),
                ])
            );
            return;
        }

        if (state.selection.type === "term") {
            const term = (page.terminations || []).find((t) => t.id === state.selection.id);
            if (!term) return;
            const kindObj = (state.catalog?.terminationKinds || []).find((k) => k.id === term.kind);
            const connected = (page.wires || []).filter(
                (w) =>
                    (w.from?.type === "termination" && w.from.terminationId === term.id) ||
                    (w.to?.type === "termination" && w.to.terminationId === term.id)
            );
            body.replaceChildren(
                roHeader("Termination"),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("div", { className: "cad-ro-kv" }, [
                        domEl("span", { textContent: "Label" }),
                        domEl("span", { className: "cad-ro-val", textContent: term.label || "—" }),
                    ]),
                    domEl("div", { className: "cad-ro-kv" }, [
                        domEl("span", { textContent: "Type" }),
                        domEl("span", { className: "cad-ro-val", textContent: kindObj?.label || term.kind || "Termination" }),
                    ]),
                ]),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("div", { className: "cad-label-sm", textContent: `Connected Wires (${connected.length})` }),
                    ...(connected.length > 0
                        ? connected.map((w) =>
                              domEl("button", {
                                  type: "button",
                                  className: "cad-btn cad-btn-sm",
                                  style: { width: "100%", textAlign: "left", overflow: "hidden", textOverflow: "ellipsis" },
                                  textContent: computeAutoWireLabel(page, w),
                                  onClick: () => {
                                      state.selection = { type: "wire", id: w.id };
                                      state.multiSelectedIds.clear();
                                      renderAll();
                                  },
                              })
                          )
                        : [domEl("span", { className: "cad-micro-note", style: { margin: 0 }, textContent: "No connected wires." })]),
                ])
            );
            return;
        }

        if (state.selection.type === "note") {
            const note = (page.notes || []).find((n) => n.id === state.selection.id);
            if (!note) return;
            body.replaceChildren(
                roHeader("Text Note"),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("p", { style: { margin: 0, whiteSpace: "pre-wrap", fontSize: "0.8rem", lineHeight: "1.45" }, textContent: note.text || "" }),
                ])
            );
        }
    }

    function normalizeRepeatingConnectorGroup(conn) {
        const raw = String(conn?.label || "").trim().replace(/\s+/g, " ");
        if (!raw) return null;
        let base = raw.replace(/\s*\((?:M|F)\)\s*$/i, "").trim();
        const stripped = base
            .replace(/\s+(?:port|ch|channel|bus)\s*#?\s*(?:\d+|[A-Z])$/i, "")
            .replace(/\s*#\s*\d+$/i, "")
            .replace(/\s+(?:\d+|[A-Z])$/i, "")
            .trim();
        const letterCount = (stripped.match(/[a-z]/gi) || []).length;
        if (stripped && letterCount >= 3) {
            base = stripped;
        }
        const key = base.toLowerCase().replace(/[-_\s]+/g, " ").trim();
        if (!key) return null;
        return { key, display: base };
    }

    function collectRepeatingConnectorGroups(page) {
        if (!page) return [];
        const byKey = new Map();
        const connToGroup = new Map();
        for (const b of page.boxes || []) {
            for (const c of b.connectors || []) {
                const norm = normalizeRepeatingConnectorGroup(c);
                if (!norm) continue;
                let entry = byKey.get(norm.key);
                if (!entry) {
                    entry = {
                        key: norm.key,
                        label: norm.display,
                        conns: [],
                        connectionPairs: new Set(),
                        hiddenCount: 0,
                    };
                    byKey.set(norm.key, entry);
                } else if (norm.display.length < entry.label.length) {
                    entry.label = norm.display;
                }
                entry.conns.push(c);
                if (c.hideWireLabels) entry.hiddenCount += 1;
                connToGroup.set(`${b.id}:${c.id}`, entry);
            }
        }
        const endpointKey = (ep) => {
            if (!ep) return "";
            if (ep.type === "pin" && ep.boxId && ep.connectorId) return `c:${ep.boxId}:${ep.connectorId}`;
            if (ep.type === "termination" && ep.terminationId) return `t:${ep.terminationId}`;
            return "";
        };
        for (const w of page.wires || []) {
            const kA = endpointKey(w?.from);
            const kB = endpointKey(w?.to);
            if (!kA || !kB) continue;
            const pairKey = kA < kB ? `${kA}|${kB}` : `${kB}|${kA}`;
            const gA = w?.from?.type === "pin" ? connToGroup.get(`${w.from.boxId}:${w.from.connectorId}`) : null;
            const gB = w?.to?.type === "pin" ? connToGroup.get(`${w.to.boxId}:${w.to.connectorId}`) : null;
            if (gA) gA.connectionPairs.add(pairKey);
            if (gB && gB !== gA) gB.connectionPairs.add(pairKey);
        }
        return Array.from(byKey.values())
            .filter((g) => g.conns.length >= 2 && g.connectionPairs.size >= 2)
            .sort((a, b) => b.conns.length - a.conns.length || a.label.localeCompare(b.label));
    }

    function renderInspector() {
        const body = document.getElementById("inspectorBody");
        const page = activePage();
        if (!body || !page) return;
        if (IS_READ_ONLY_VIEWER) {
            renderReadOnlyInspector(body, page);
            return;
        }
        const disabled = !canEdit();
        const selectionKey = state.selection
            ? `${state.selection.type}:${state.selection.id}`
            : `sheet:${page.id}`;
        const sameSelection = body.dataset.selectionKey === selectionKey;
        const inspectorAside = document.getElementById("rightInspector");
        const prevAsideScroll = sameSelection && inspectorAside ? inspectorAside.scrollTop : 0;
        const prevPinList = sameSelection ? body.querySelector(".cad-pin-editor-list") : null;
        const prevPinListConnId = prevPinList ? prevPinList.dataset.pinListConnId : null;
        const prevPinListScroll = prevPinList ? prevPinList.scrollTop : 0;
        const restoreInspectorScroll = () => {
            body.dataset.selectionKey = selectionKey;
            if (sameSelection && inspectorAside) {
                inspectorAside.scrollTop = prevAsideScroll;
            }
            if (sameSelection && prevPinListConnId) {
                const nextPinList = body.querySelector(".cad-pin-editor-list");
                if (nextPinList && nextPinList.dataset.pinListConnId === prevPinListConnId) {
                    nextPinList.scrollTop = prevPinListScroll;
                }
            }
        };

        if (!state.selection) {
            const repeatingGroups = page.showAllWireLabels
                ? collectRepeatingConnectorGroups(page)
                : [];

            const pages = state.project?.pages || [];
            const pageIdx = pages.findIndex((p) => p.id === page.id);
            const sheetCards = [
                domEl("div", { className: "cad-section-title", textContent: `Sheet: ${page.name}` }),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("label", { className: "cad-field-label" }, [
                        domEl("span", { textContent: "Sheet Name" }),
                        domEl("input", {
                            type: "text",
                            className: "cad-input",
                            value: page.name,
                            disabled,
                            onChange: (e) => {
                                pushUndo();
                                page.name = e.target.value.trim() || page.name;
                                renderPageTabs();
                            },
                        }),
                    ]),
                    domEl("label", { className: "cad-field-label" }, [
                        domEl("span", { textContent: "Diagram Mode" }),
                        domEl("select", {
                            className: "cad-select",
                            disabled,
                            onChange: (e) => {
                                pushUndo();
                                page.mode = e.target.value;
                                renderPageTabs();
                            },
                        }, [
                            domEl("option", { value: "detailed", textContent: "Detailed Wiring Schematic", selected: page.mode === "detailed" }),
                            domEl("option", { value: "system", textContent: "High-Level System Diagram", selected: page.mode === "system" }),
                        ]),
                    ]),
                    pages.length > 1 && pageIdx >= 0
                        ? domEl("div", { className: "cad-field-label" }, [
                              domEl("span", { textContent: `Sheet Order (${pageIdx + 1} of ${pages.length})` }),
                              domEl("div", { className: "cad-ctx-order-grid" }, [
                                  domEl("button", {
                                      type: "button",
                                      className: "cad-ctx-side-btn",
                                      textContent: "◀ Move Left",
                                      disabled: disabled || pageIdx <= 0,
                                      onClick: () => movePageByDelta(page.id, -1),
                                  }),
                                  domEl("button", {
                                      type: "button",
                                      className: "cad-ctx-side-btn",
                                      textContent: "Move Right ▶",
                                      disabled: disabled || pageIdx >= pages.length - 1,
                                      onClick: () => movePageByDelta(page.id, 1),
                                  }),
                              ]),
                          ])
                        : null,
                ]),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("div", { className: "cad-section-title", style: { marginBottom: 0 }, textContent: "Wire Routing & Spacing" }),
                    domEl("label", { className: "cad-check-label" }, [
                        domEl("input", {
                            type: "checkbox",
                            checked: page.autoDeconflictWires !== false,
                            disabled,
                            onChange: (e) => {
                                pushUndo();
                                page.autoDeconflictWires = e.target.checked;
                                renderAll();
                            },
                        }),
                        domEl("span", { textContent: "Auto-deconflict parallel wires" }),
                    ]),
                    domEl("label", { className: "cad-check-label" }, [
                        domEl("input", {
                            type: "checkbox",
                            checked: Boolean(state.dimUnselectedWires),
                            onChange: (e) => setDimUnselectedWires(e.target.checked),
                        }),
                        domEl("span", { textContent: "Dim unselected wires on selection" }),
                    ]),
                    domEl("button", {
                        type: "button",
                        className: "cad-btn cad-btn-sm",
                        disabled,
                        textContent: "✨ Auto-Deconflict All Wires",
                        title: "Reset manual wire positions on this sheet and route all parallel wires into non-overlapping grid lanes",
                        onClick: () => deconflictAllWiresOnPage(page),
                    }),
                ]),
                repeatingGroups.length > 0
                    ? domEl("div", { className: "cad-insp-card" }, [
                          domEl("div", { className: "cad-section-title", style: { marginBottom: 0 }, textContent: "Repeating Connectors" }),
                          domEl("p", {
                              className: "cad-micro-note",
                              textContent: "Hide wire labels on repeating bus connectors while keeping other wire labels visible.",
                          }),
                          ...repeatingGroups.slice(0, 6).map((grp) => {
                              const allHidden = grp.hiddenCount === grp.conns.length;
                              const noneHidden = grp.hiddenCount === 0;
                              return domEl("div", { className: "cad-repeat-conn-row" }, [
                                  domEl("div", { className: "cad-repeat-conn-meta" }, [
                                      domEl("strong", { textContent: grp.label }),
                                      domEl("span", {
                                          className: "cad-micro-note",
                                          textContent: `${grp.conns.length} connectors (${grp.hiddenCount} hidden)`,
                                      }),
                                  ]),
                                  domEl("div", { className: "cad-row-inline" }, [
                                      domEl("button", {
                                          type: "button",
                                          className: "cad-btn cad-btn-sm",
                                          disabled: disabled || allHidden,
                                          textContent: "Hide Labels",
                                          title: `Hide wire labels on all ${grp.label} connectors`,
                                          onClick: () => {
                                              pushUndo();
                                              grp.conns.forEach((c) => { c.hideWireLabels = true; });
                                              renderAll();
                                          },
                                      }),
                                      domEl("button", {
                                          type: "button",
                                          className: "cad-btn cad-btn-sm",
                                          disabled: disabled || noneHidden,
                                          textContent: "Show Labels",
                                          title: `Show wire labels on all ${grp.label} connectors`,
                                          onClick: () => {
                                              pushUndo();
                                              grp.conns.forEach((c) => { c.hideWireLabels = false; });
                                              renderAll();
                                          },
                                      }),
                                  ]),
                              ]);
                          }),
                      ])
                    : null,
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("div", { className: "cad-section-title", style: { marginBottom: 0 }, textContent: "Quick Tips" }),
                    domEl("p", { className: "cad-micro-note", textContent: "• Drag any pin → pin (many-to-many) or use Wire mode to click-connect." }),
                    domEl("p", { className: "cad-micro-note", textContent: "• Drag a pin onto empty canvas to drop a Termination node." }),
                    domEl("p", { className: "cad-micro-note", textContent: "• Double-click a box header, pin, or termination to quick-rename." }),
                    domEl("p", { className: "cad-micro-note", textContent: "• Double-click a wire to add a bend; right-click bend to remove." }),
                    domEl("p", { className: "cad-micro-note", textContent: "• Shift+Click multiple boxes/terminations to drag them together." }),
                ]),
            ];
            body.replaceChildren(...[buildInspectorComponentSwitcher(page), ...sheetCards].filter(Boolean));
            restoreInspectorScroll();
            return;
        }

        if (state.selection.type === "box") {
            const box = page.boxes.find((b) => b.id === state.selection.id);
            if (!box) return;

            const userPresets = state.userConnectors || [];
            const stdPresets = state.catalog?.connectors || [];
            const addConnSelect = domEl("select", { className: "cad-select cad-select-sm", disabled }, [
                domEl("option", { value: "", textContent: "+ Add connector preset..." }),
                userPresets.length > 0
                    ? domEl(
                          "optgroup",
                          { label: "My Saved Connectors" },
                          userPresets.map((c) => domEl("option", { value: c.id, textContent: `${c.name} (${c.pinCount}p)` }))
                      )
                    : null,
                userPresets.length > 0
                    ? domEl(
                          "optgroup",
                          { label: "Standard Connectors" },
                          stdPresets.map((c) => domEl("option", { value: c.id, textContent: `${c.name} (${c.pinCount}p)` }))
                      )
                    : null,
                ...(userPresets.length === 0
                    ? stdPresets.map((c) => domEl("option", { value: c.id, textContent: `${c.name} (${c.pinCount}p)` }))
                    : []),
            ]);
            addConnSelect.addEventListener("change", () => {
                const preset = [...userPresets, ...stdPresets].find((c) => c.id === addConnSelect.value);
                if (preset) handleAddConnectorPreset(preset);
                addConnSelect.value = "";
            });

            const isFreeform = isFreeformBox(box);
            const connectorsLocked = isFreeformConnectorsLocked(box);
            const connCards = (box.connectors || []).map((conn) => {
                const isExp = state.expandedConnectorId === conn.id;
                const isSelConn = Boolean(
                    state.selectedConnector &&
                    state.selectedConnector.boxId === box.id &&
                    state.selectedConnector.connId === conn.id
                );
                return domEl("div", {
                    className: (isExp || isSelConn) ? "cad-insp-card active-conn-card" : "cad-insp-card",
                    "data-inspector-conn-id": conn.id,
                    onPointerDown: () => {
                        state.selectedConnector = { boxId: box.id, connId: conn.id };
                        state.componentsView.focusedBoxId = box.id;
                        state.componentsView.focusedConnId = conn.id;
                        body.querySelectorAll("[data-inspector-conn-id]").forEach((cardEl) => {
                            cardEl.classList.toggle(
                                "active-conn-card",
                                cardEl.getAttribute("data-inspector-conn-id") === conn.id
                            );
                        });
                        if (state.componentsView.open) {
                            const collapseKey = `${page.id}::${box.id}::${conn.id}`;
                            if (state.componentsView.collapsedKeys.has(collapseKey)) {
                                state.componentsView.collapsedKeys.delete(collapseKey);
                                renderComponentsView();
                            } else {
                                const viewBody = document.getElementById("componentsViewBody");
                                if (viewBody) {
                                    viewBody.querySelectorAll("[data-comp-box-id]").forEach((c) => {
                                        c.classList.toggle("focused-comp-card", c.getAttribute("data-comp-box-id") === box.id);
                                    });
                                    viewBody.querySelectorAll("[data-comp-conn-id]").forEach((b) => {
                                        b.classList.toggle("focused-conn-block", b.getAttribute("data-comp-conn-id") === conn.id);
                                    });
                                }
                            }
                            requestAnimationFrame(() => scrollComponentsViewToTarget(box.id, conn.id));
                        }
                    },
                }, [
                    domEl("div", { className: "cad-row-inline" }, [
                        domEl("input", {
                            type: "text",
                            className: "cad-input cad-input-sm",
                            value: conn.label,
                            "data-inspector-conn-label": conn.id,
                            disabled,
                            onChange: (e) => {
                                pushUndo();
                                conn.label = e.target.value;
                                renderAll({ skipInspector: true });
                            },
                        }),
                        domEl("select", {
                            className: "cad-select cad-select-sm",
                            style: { width: "86px" },
                            disabled,
                            title: isFreeform ? "Wire exit / facing direction" : "Box edge",
                            onChange: (e) => {
                                pushUndo();
                                conn.side = e.target.value;
                                ensureBoxFitsConnectors(box);
                                renderAll();
                            },
                        }, ["top", "bottom", "left", "right"].map((s) => domEl("option", { value: s, textContent: s, selected: conn.side === s }))),
                    ]),
                    domEl("div", { className: "cad-row-inline" }, [
                        domEl("select", {
                            className: "cad-select cad-select-sm",
                            style: { width: "120px" },
                            disabled,
                            onChange: (e) => {
                                pushUndo();
                                conn.layout = e.target.value;
                                ensureBoxFitsConnectors(box);
                                renderAll();
                            },
                        }, [
                            domEl("option", { value: "single", textContent: "Single Row", selected: conn.layout !== "dual-dsub" && conn.layout !== "dual-grid" && conn.layout !== "triple-dsub" && conn.layout !== "circular" }),
                            domEl("option", { value: "dual-dsub", textContent: "2-Row D-Sub", selected: conn.layout === "dual-dsub" }),
                            domEl("option", { value: "dual-grid", textContent: "2-Row Grid (2×N)", selected: conn.layout === "dual-grid" }),
                            domEl("option", { value: "triple-dsub", textContent: "3-Row HD D-Sub", selected: conn.layout === "triple-dsub" }),
                            domEl("option", { value: "circular", textContent: "Circular (LEMO)", selected: conn.layout === "circular" }),
                        ]),
                        domEl("div", { className: "cad-row-inline" }, [
                            domEl("button", {
                                type: "button",
                                className: "cad-btn cad-btn-sm",
                                disabled,
                                title: "Add 1 pin to connector",
                                textContent: "+Pin",
                                onClick: () => {
                                    pushUndo();
                                    const nextNum = nextPinNumber(conn.pins);
                                    conn.pins.push({ id: uid("pin"), number: String(nextNum), label: "", awg: "", breaker: "", notes: "", color: "", stripeColor: "", colorName: "" });
                                    ensureBoxFitsConnectors(box);
                                    renderAll();
                                },
                            }),
                            domEl("button", {
                                type: "button",
                                className: "cad-btn cad-btn-sm",
                                disabled: disabled || conn.pins.length <= 1,
                                title: "Remove last pin",
                                textContent: "−Pin",
                                onClick: () => {
                                    if (conn.pins.length <= 1) return;
                                    pushUndo();
                                    const removed = conn.pins.pop();
                                    page.wires = page.wires.filter(
                                        (w) =>
                                            !(w.from.type === "pin" && w.from.pinId === removed.id) &&
                                            !(w.to.type === "pin" && w.to.pinId === removed.id)
                                    );
                                    renderAll();
                                },
                            }),
                        ]),
                    ]),
                    domEl("div", { className: "cad-row-inline" }, [
                        domEl("label", { className: "cad-check-label" }, [
                            domEl("input", {
                                type: "checkbox",
                                checked: Boolean(conn.hideWireLabels),
                                disabled,
                                onChange: (e) => {
                                    pushUndo();
                                    conn.hideWireLabels = e.target.checked;
                                    renderAll();
                                },
                            }),
                            domEl("span", { textContent: "Hide wire labels" }),
                        ]),
                        domEl("div", { className: "cad-row-inline" }, [
                            domEl("button", {
                                type: "button",
                                className: "cad-btn cad-btn-sm",
                                textContent: isExp ? "Hide Pins" : `Pins (${conn.pins.length})`,
                                onClick: () => {
                                    state.expandedConnectorId = isExp ? null : conn.id;
                                    state.selectedConnector = isExp ? null : { boxId: box.id, connId: conn.id };
                                    renderAll();
                                },
                            }),
                            domEl("button", {
                                type: "button",
                                className: "cad-btn cad-btn-sm cad-btn-danger",
                                disabled,
                                textContent: "✕",
                                title: "Remove connector & attached wires",
                                onClick: () => {
                                    pushUndo();
                                    box.connectors = box.connectors.filter((c) => c.id !== conn.id);
                                    page.wires = page.wires.filter(
                                        (w) =>
                                            !(w.from.type === "pin" && w.from.connectorId === conn.id) &&
                                            !(w.to.type === "pin" && w.to.connectorId === conn.id)
                                    );
                                    renderAll();
                                },
                            }),
                        ]),
                    ]),
                    domEl("div", { className: "cad-conn-tool-row" }, [
                        domEl("button", {
                            type: "button",
                            className: "cad-btn cad-btn-sm",
                            textContent: "Copy Pins",
                            title: "Copy pin definitions from this connector",
                            onClick: () => copyConnectorPins(box, conn),
                        }),
                        domEl("button", {
                            type: "button",
                            className: "cad-btn cad-btn-sm",
                            disabled: disabled || !state.copiedPinout,
                            textContent: "Paste Pins",
                            title: state.copiedPinout
                                ? `Paste ${state.copiedPinout.pins.length} pins from ${state.copiedPinout.sourceLabel}`
                                : "Copy pins from another connector first",
                            onClick: () => pasteConnectorPins(box, conn),
                        }),
                        domEl("button", {
                            type: "button",
                            className: "cad-btn cad-btn-sm",
                            disabled,
                            textContent: "Apply to…",
                            title: "Copy these pin definitions to multiple connectors",
                            onClick: () => openApplyPinsModal(page, box, conn),
                        }),
                        domEl("button", {
                            type: "button",
                            className: "cad-btn cad-btn-sm",
                            disabled,
                            textContent: "📋 Paste CSV",
                            title: "Paste pin names from CSV or a Google Sheets column",
                            onClick: () => openBulkPinPasteModal({ mode: "connector", box, conn }),
                        }),
                        domEl("button", {
                            type: "button",
                            className: "cad-btn cad-btn-sm cad-btn-primary",
                            textContent: "💾 Save to Library",
                            title: "Save this connector & its pin definitions to your library",
                            onClick: () => openConnectorLibraryModal({ fromConnector: conn, fromBox: box }),
                        }),
                        (() => {
                            const isPending = state.pendingAutoConnect && state.pendingAutoConnect.connId === conn.id;
                            return domEl("button", {
                                type: "button",
                                className: isPending ? "cad-btn cad-btn-sm cad-btn-primary" : "cad-btn cad-btn-sm",
                                disabled,
                                textContent: isPending ? "⚡ Picking Target…" : "⚡ Auto-Connect",
                                title: isPending
                                    ? "Click a target connector on the canvas (or click again to cancel)"
                                    : "Wire all matching pin numbers to another connector",
                                onClick: () => {
                                    if (isPending) cancelAutoConnectMode();
                                    else startAutoConnectMode(box, conn);
                                },
                            });
                        })(),
                        (() => {
                            const connWires = getWiresConnectedToConnector(page, box.id, conn.id);
                            return domEl("button", {
                                type: "button",
                                className: "cad-btn cad-btn-sm",
                                disabled: disabled || connWires.length < 2,
                                textContent: "🔗 Group Wires",
                                title: connWires.length < 2
                                    ? "Connect at least 2 wires to this connector to group/shield them"
                                    : `Group or shield wires connected to ${conn.label || "this connector"}`,
                                onClick: () => openWireGroupModal({ boxId: box.id, connId: conn.id }),
                            });
                        })(),
                    ]),
                    (() => {
                        const connGroups = getWireGroupsForConnector(page, box.id, conn.id);
                        if (connGroups.length === 0) return null;
                        return domEl("div", { className: "cad-field-label" }, [
                            domEl("span", { textContent: "Cable Groups" }),
                            domEl(
                                "div",
                                { className: "cad-group-pill-list" },
                                connGroups.map((grp) =>
                                    domEl("button", {
                                        type: "button",
                                        className: "cad-group-pill",
                                        textContent: `${grp.shielded ? "🛡️ " : "🔗 "}${formatWireGroupDefaultName(grp)} (${grp.wireIds.length}w)`,
                                        onClick: () => {
                                            state.selection = { type: "wireGroup", id: grp.id };
                                            state.multiSelectedIds.clear();
                                            renderAll();
                                        },
                                    })
                                )
                            ),
                        ]);
                    })(),
                    domEl("div", { className: "cad-field-label" }, [
                        domEl("span", { textContent: "Connector Gender" }),
                        buildConnectorGenderButtons(box, conn, disabled),
                    ]),
                    domEl("div", { className: "cad-field-label" }, [
                        domEl("span", { textContent: "Orientation" }),
                        buildConnectorOrientationButtons(box, conn, disabled),
                    ]),
                    isFreeform
                        ? domEl("div", { className: "cad-field-label" }, [
                              domEl("span", { textContent: "Position (X, Y)" }),
                              domEl("div", { className: "cad-row-inline" }, [
                                  domEl("input", {
                                      type: "number",
                                      className: "cad-input cad-input-sm",
                                      "data-inspector-conn-rx": conn.id,
                                      value: String(Math.round(Number.isFinite(conn.rx) ? conn.rx : FREEFORM_PAD_X)),
                                      disabled: disabled || connectorsLocked,
                                      title: connectorsLocked ? "Unlock connector positions in Box Properties to move" : "Connector X offset inside box",
                                      onChange: (e) => {
                                          pushUndo();
                                          const parsed = parseInt(e.target.value, 10);
                                          conn.rx = Math.max(FREEFORM_PAD_X, Number.isFinite(parsed) ? parsed : FREEFORM_PAD_X);
                                          ensureBoxFitsConnectors(box);
                                          renderAll();
                                      },
                                  }),
                                  domEl("input", {
                                      type: "number",
                                      className: "cad-input cad-input-sm",
                                      "data-inspector-conn-ry": conn.id,
                                      value: String(Math.round(Number.isFinite(conn.ry) ? conn.ry : FREEFORM_PAD_TOP)),
                                      disabled: disabled || connectorsLocked,
                                      title: connectorsLocked ? "Unlock connector positions in Box Properties to move" : "Connector Y offset inside box",
                                      onChange: (e) => {
                                          pushUndo();
                                          const lblPos = normalizeConnLabelPos(conn.labelPos);
                                          const minRy = lblPos === "top" ? HEADER_H + FREEFORM_LABEL_H + 6 : FREEFORM_PAD_TOP;
                                          const parsed = parseInt(e.target.value, 10);
                                          conn.ry = Math.max(minRy, Number.isFinite(parsed) ? parsed : minRy);
                                          ensureBoxFitsConnectors(box);
                                          renderAll();
                                      },
                                  }),
                              ]),
                              domEl("span", { textContent: "Label Position", style: { marginTop: "0.25rem" } }),
                              buildConnectorLabelPosButtons(box, conn, disabled),
                          ])
                        : domEl("div", { className: "cad-field-label" }, [
                              domEl("span", { textContent: "Edge Alignment" }),
                              buildEdgeAlignButtons(box, conn.side || "bottom", disabled),
                              buildEdgeOrderButtons(box, conn, disabled, null, false),
                          ]),
                    (conn.partNumber || conn.notes)
                        ? domEl("div", {
                              className: "cad-conn-meta-note",
                              textContent: [conn.partNumber ? `P/N: ${conn.partNumber}` : "", conn.notes || ""].filter(Boolean).join(" · "),
                          })
                        : null,
                    isExp
                        ? domEl("div", { className: "cad-pin-editor-list", "data-pin-list-conn-id": conn.id }, [
                              ...conn.pins.map((p, pIdx) => {
                                  const colorDesc = formatPinColorSummary(p);
                                  const hasMeta = Boolean(colorDesc || (p.breaker && p.breaker.trim()) || (p.notes && p.notes.trim()));
                                  return domEl("div", { className: "cad-pin-edit-item" }, [
                                      domEl("div", { className: "cad-pin-edit-row" }, [
                                          domEl("input", {
                                              type: "text",
                                              className: "cad-pin-num-input",
                                              value: String(p.number || pIdx + 1),
                                              maxlength: "12",
                                              "aria-label": `Pin ${pIdx + 1} number`,
                                              title: "Edit pin number (e.g. skip unpopulated pins)",
                                              disabled,
                                              onChange: (e) => {
                                                  const nextNum = normalizePinNumberToken(e.target.value) || String(pIdx + 1);
                                                  e.target.value = nextNum;
                                                  if (nextNum === String(p.number || "")) return;
                                                  pushUndo();
                                                  p.number = nextNum;
                                                  renderAll({ skipInspector: true });
                                              },
                                          }),
                                          makePinColorButton(p, disabled, (color, stripeColor) => {
                                              pushUndo();
                                              p.color = color;
                                              p.stripeColor = stripeColor;
                                              p.colorName = computeWireColorName(color, stripeColor);
                                              renderAll();
                                          }),
                                          domEl("input", {
                                              type: "text",
                                              className: "cad-input cad-input-sm",
                                              placeholder: "Pin label...",
                                              value: p.label || "",
                                              "data-inspector-pin-id": p.id,
                                              disabled,
                                              onChange: (e) => {
                                                  pushUndo();
                                                  p.label = e.target.value;
                                                  renderAll({ skipInspector: true });
                                              },
                                              onPaste: (e) => {
                                                  if (disabled) return;
                                                  const txt = e.clipboardData?.getData("text/plain") || "";
                                                  if (!txt.includes("\n") && !txt.includes("\t")) return;
                                                  const { pins: parsedPins } = parseBulkPinsText(txt);
                                                  if (parsedPins.length <= 1 && !txt.includes("\t")) return;
                                                  e.preventDefault();
                                                  pushUndo();
                                                  applyParsedPinsToPinArray(
                                                      conn.pins,
                                                      parsedPins,
                                                      pIdx,
                                                      true,
                                                      (num) => ({ id: uid("pin"), number: num, label: "", awg: "", breaker: "", notes: "", color: "", stripeColor: "", colorName: "" })
                                                  );
                                                  ensureBoxFitsConnectors(box);
                                                  renderAll();
                                              },
                                          }),
                                          domEl("input", {
                                              type: "text",
                                              className: "cad-input cad-input-sm",
                                              placeholder: "AWG",
                                              value: p.awg || "",
                                              disabled,
                                              onChange: (e) => {
                                                  pushUndo();
                                                  p.awg = e.target.value;
                                                  renderAll({ skipInspector: true });
                                              },
                                          }),
                                      ]),
                                      hasMeta
                                          ? domEl("div", { className: "cad-pin-color-meta" }, [
                                                colorDesc ? domEl("span", { className: "cad-pin-color-meta-name", textContent: colorDesc }) : null,
                                                p.breaker ? domEl("span", { textContent: `CB ${p.breaker}` }) : null,
                                                p.notes ? domEl("span", { textContent: p.notes }) : null,
                                            ].filter(Boolean))
                                          : null,
                                  ].filter(Boolean));
                              }),
                              domEl("div", { className: "cad-row-inline", style: { marginTop: "0.35rem" } }, [
                                  domEl("button", {
                                      type: "button",
                                      className: "cad-btn cad-btn-sm cad-btn-primary",
                                      style: { width: "100%" },
                                      textContent: "💾 Save Pinout to My Library",
                                      onClick: () => openConnectorLibraryModal({ fromConnector: conn, fromBox: box }),
                                  }),
                              ]),
                          ])
                        : null,
                ]);
            });

            body.replaceChildren(...[
                buildInspectorComponentSwitcher(page),
                domEl("div", { className: "cad-section-title", textContent: "Box Properties" }),
                domEl("div", { className: "cad-insp-card" }, [
                    isFreeform
                        ? domEl("p", {
                              className: "cad-micro-note",
                              textContent: "Freeform Layout — drag connectors anywhere inside this box, or drag the header/background to move the box.",
                          })
                        : null,
                    isFreeform
                        ? domEl("button", {
                              type: "button",
                              className: connectorsLocked ? "cad-btn cad-btn-sm cad-btn-primary" : "cad-btn cad-btn-sm",
                              style: { width: "100%" },
                              disabled,
                              textContent: connectorsLocked
                                  ? "🔒 Connector Positions Locked (Unlock)"
                                  : "🔓 Lock Connector Positions",
                              title: "Prevent accidentally dragging connectors inside this Custom Layout Box",
                              onClick: () => {
                                  pushUndo();
                                  box.lockConnectors = !box.lockConnectors;
                                  renderAll();
                              },
                          })
                        : null,
                    domEl("label", { className: "cad-field-label" }, [
                        domEl("span", { textContent: "Box Label" }),
                        domEl("input", {
                            type: "text",
                            className: "cad-input",
                            value: box.label,
                            disabled,
                            onChange: (e) => {
                                pushUndo();
                                box.label = e.target.value;
                                renderAll({ skipInspector: true });
                            },
                        }),
                    ]),
                    domEl("label", { className: "cad-field-label" }, [
                        domEl("span", { textContent: "Subtitle" }),
                        domEl("input", {
                            type: "text",
                            className: "cad-input",
                            value: box.subtitle || "",
                            disabled,
                            onChange: (e) => {
                                pushUndo();
                                box.subtitle = e.target.value;
                                renderAll({ skipInspector: true });
                            },
                        }),
                    ]),
                    domEl("div", { className: "cad-row-inline" }, [
                        domEl("label", { className: "cad-field-label", style: { flex: 1 } }, [
                            domEl("span", { textContent: "Width" }),
                            domEl("input", {
                                type: "number",
                                className: "cad-input cad-input-sm",
                                value: String(box.width),
                                disabled,
                                onChange: (e) => {
                                    pushUndo();
                                    box.width = Math.max(isFreeform ? 160 : 90, parseInt(e.target.value, 10) || box.width);
                                    if (isFreeform) ensureBoxFitsConnectors(box);
                                    e.target.value = String(box.width);
                                    renderAll({ skipInspector: true });
                                },
                            }),
                        ]),
                        domEl("label", { className: "cad-field-label", style: { flex: 1 } }, [
                            domEl("span", { textContent: "Height" }),
                            domEl("input", {
                                type: "number",
                                className: "cad-input cad-input-sm",
                                value: String(box.height),
                                disabled,
                                onChange: (e) => {
                                    pushUndo();
                                    box.height = Math.max(isFreeform ? 120 : 60, parseInt(e.target.value, 10) || box.height);
                                    if (isFreeform) ensureBoxFitsConnectors(box);
                                    e.target.value = String(box.height);
                                    renderAll({ skipInspector: true });
                                },
                            }),
                        ]),
                    ]),
                    domEl("div", { className: "cad-swatch-grid" }, (state.catalog?.boxColors || []).map((c) =>
                        domEl("button", {
                            type: "button",
                            className: `cad-swatch ${box.color === c.hex ? "active" : ""}`,
                            style: { backgroundColor: c.hex },
                            title: c.name,
                            disabled,
                            onClick: () => {
                                pushUndo();
                                box.color = c.hex;
                                renderAll();
                            },
                        })
                    )),
                    domEl("label", {
                        className: "cad-check-label",
                        style: { marginTop: "0.15rem" },
                        title: "Hide unwired pins and pin labels on this box only (also respected in Engineering Drawing exports)",
                    }, [
                        domEl("input", {
                            type: "checkbox",
                            id: "inspBoxHideUnpopulated",
                            checked: Boolean(box.hideUnpopulatedPins),
                            disabled,
                            onChange: (e) => {
                                if (!canEdit()) return;
                                pushUndo();
                                box.hideUnpopulatedPins = Boolean(e.target.checked);
                                if (page.schematicPinList) {
                                    if (!Number.isFinite(box._preSchematicH)) box._preSchematicH = box.height;
                                    recomputePagePinIndex(page);
                                    ensureBoxFitsConnectors(box, { shrinkToFit: shouldHideUnpopulatedPinsForBox(box) });
                                    invalidatePageRouteCache(page.id);
                                }
                                markDirty(true);
                                renderAll();
                            },
                        }),
                        domEl("span", { textContent: "◌ Hide Unpopulated Pins (This Box)" }),
                    ]),
                    state.hideUnpopulatedPins
                        ? domEl("p", {
                              className: "cad-micro-note",
                              style: { margin: "0" },
                              textContent: "Sheet-wide View → Hide Unpopulated Pins is currently ON for all boxes.",
                          })
                        : null,
                    domEl("div", { className: "cad-row-inline" }, [
                        domEl("button", {
                            type: "button",
                            className: "cad-btn cad-btn-sm",
                            disabled,
                            textContent: "Duplicate",
                            onClick: () => {
                                pushUndo();
                                const copy = clone(box);
                                copy.id = uid("box");
                                const pos = findNonOverlappingBoxPosition(page, box);
                                copy.x = pos.x;
                                copy.y = pos.y;
                                copy.label = `${box.label} Copy`;
                                copy.connectors.forEach((c) => {
                                    c.id = uid("conn");
                                    c.pins.forEach((p) => { p.id = uid("pin"); });
                                });
                                page.boxes.push(copy);
                                state.selection = { type: "box", id: copy.id };
                                renderAll();
                            },
                        }),
                        domEl("button", {
                            type: "button",
                            className: "cad-btn cad-btn-sm cad-btn-danger",
                            disabled,
                            textContent: "Delete Box",
                            onClick: () => deleteSelection(),
                        }),
                    ]),
                ]),
                domEl("div", { className: "cad-section-title", style: { marginBottom: 0 }, textContent: `Connectors (${box.connectors.length})` }),
                addConnSelect,
                ...connCards
            ].filter(Boolean));
            restoreInspectorScroll();
            return;
        }

        if (state.selection.type === "wire") {
            const selectedWireIds = Array.from(new Set([state.selection.id, ...state.multiSelectedIds]))
                .filter((id) => (page.wires || []).some((w) => w.id === id));
            if (selectedWireIds.length > 1) {
                const selectedWires = selectedWireIds.map((id) => page.wires.find((w) => w.id === id)).filter(Boolean);
                body.replaceChildren(
                    domEl("div", { className: "cad-section-title", textContent: `Selected Wires (${selectedWires.length})` }),
                    domEl("div", { className: "cad-insp-card" }, [
                        domEl("div", { className: "cad-micro-note", textContent: "Multi-conductor bundle actions for the selected wires:" }),
                        domEl("button", {
                            type: "button",
                            className: "cad-btn cad-btn-primary",
                            disabled,
                            textContent: `🛡️ Group & Shield Selected (${selectedWires.length})`,
                            onClick: () => createWireGroupFromIds(page, selectedWireIds, { shielded: true, drainMode: "gnd" }),
                        }),
                        domEl("button", {
                            type: "button",
                            className: "cad-btn",
                            disabled,
                            textContent: `🔗 Group Selected (${selectedWires.length})`,
                            onClick: () => createWireGroupFromIds(page, selectedWireIds, { shielded: false, drainMode: "none" }),
                        }),
                        domEl("button", {
                            type: "button",
                            className: "cad-btn cad-btn-sm",
                            disabled,
                            textContent: "Edit Cable Group Details…",
                            onClick: () => openWireGroupModal({ wireIds: selectedWireIds }),
                        }),
                    ]),
                    domEl("div", { className: "cad-insp-card" }, [
                        domEl("div", { className: "cad-label-sm", textContent: "Wires in Selection" }),
                        ...selectedWires.map((w) => {
                            const swatch = w.stripeColor
                                ? `repeating-linear-gradient(135deg, ${w.color || "#334155"} 0 3px, ${w.stripeColor} 3px 6px)`
                                : (w.color || "#334155");
                            return domEl("div", { className: "cad-row-inline", style: { fontSize: "0.74rem" } }, [
                                domEl("span", { className: "cad-wire-group-color-dot", style: { background: swatch } }),
                                domEl("span", {
                                    style: { flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
                                    textContent: computeAutoWireLabel(page, w),
                                }),
                            ]);
                        }),
                    ]),
                    domEl("button", {
                        type: "button",
                        className: "cad-btn cad-btn-danger",
                        disabled,
                        textContent: `Delete Selected Wires (${selectedWires.length})`,
                        onClick: () => deleteSelection(),
                    })
                );
                restoreInspectorScroll();
                return;
            }

            const wire = page.wires.find((w) => w.id === state.selection.id);
            if (!wire) return;
            const epA = resolveEndpointGeom(page, wire.from);
            const epB = resolveEndpointGeom(page, wire.to);
            const autoLabel = computeAutoWireLabel(page, wire);
            const memberGroup = getWireGroupForWire(page, wire.id);
            let groupableConn = null;
            if (wire.from?.type === "pin") {
                const cw = getWiresConnectedToConnector(page, wire.from.boxId, wire.from.connectorId);
                if (cw.length >= 2) groupableConn = { boxId: wire.from.boxId, connId: wire.from.connectorId, count: cw.length };
            }
            if (!groupableConn && wire.to?.type === "pin") {
                const cw = getWiresConnectedToConnector(page, wire.to.boxId, wire.to.connectorId);
                if (cw.length >= 2) groupableConn = { boxId: wire.to.boxId, connId: wire.to.connectorId, count: cw.length };
            }

            body.replaceChildren(
                domEl("div", { className: "cad-section-title", textContent: "Wire Properties" }),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("div", { className: "cad-label-sm", textContent: "Connected Endpoints" }),
                    domEl("div", { style: { fontSize: "0.77rem", fontWeight: 600 }, textContent: `From: ${formatEndpointLabel(epA)}` }),
                    domEl("div", { style: { fontSize: "0.77rem", fontWeight: 600 }, textContent: `To: ${formatEndpointLabel(epB)}` }),
                ]),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("div", { className: "cad-label-sm", textContent: "Multi-Conductor Group" }),
                    memberGroup
                        ? domEl("div", { style: { display: "flex", flexDirection: "column", gap: "0.35rem" } }, [
                              domEl("div", {
                                  style: { fontSize: "0.78rem", fontWeight: 700 },
                                  textContent: `${memberGroup.shielded ? "🛡️ " : "🔗 "}${formatWireGroupDefaultName(memberGroup)} (${memberGroup.wireIds.length} wires)`,
                              }),
                              domEl("label", { className: "cad-check-label" }, [
                                  domEl("input", {
                                      type: "checkbox",
                                      checked: Boolean(memberGroup.shielded),
                                      disabled,
                                      onChange: (e) => {
                                          pushUndo();
                                          memberGroup.shielded = e.target.checked;
                                          renderAll();
                                      },
                                  }),
                                  domEl("span", { textContent: "Shielded Cable" }),
                              ]),
                              domEl("div", { className: "cad-row-inline" }, [
                                  domEl("button", {
                                      type: "button",
                                      className: "cad-btn cad-btn-sm",
                                      textContent: "Select Group",
                                      onClick: () => {
                                          state.selection = { type: "wireGroup", id: memberGroup.id };
                                          state.multiSelectedIds.clear();
                                          renderAll();
                                      },
                                  }),
                                  domEl("button", {
                                      type: "button",
                                      className: "cad-btn cad-btn-sm",
                                      disabled,
                                      textContent: "Remove Wire",
                                      onClick: () => {
                                          pushUndo();
                                          memberGroup.wireIds = memberGroup.wireIds.filter((id) => id !== wire.id);
                                          pruneWireGroups(page);
                                          renderAll();
                                      },
                                  }),
                              ]),
                          ])
                        : domEl("div", { style: { display: "flex", flexDirection: "column", gap: "0.35rem" } }, [
                              domEl("div", {
                                  className: "cad-micro-note",
                                  textContent: "Shift+Click additional wires on canvas to group/shield them together.",
                              }),
                              groupableConn
                                  ? domEl("button", {
                                        type: "button",
                                        className: "cad-btn cad-btn-sm",
                                        disabled,
                                        textContent: `🔗 Group Wires from Connector (${groupableConn.count}w)…`,
                                        onClick: () =>
                                            openWireGroupModal({
                                                boxId: groupableConn.boxId,
                                                connId: groupableConn.connId,
                                                precheckWireIds: [wire.id],
                                            }),
                                    })
                                  : null,
                          ]),
                ]),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("div", { className: "cad-label-sm", textContent: "Wire Color" }),
                    domEl("div", { className: "cad-swatch-grid" }, (state.catalog?.wireColors || []).map((c) =>
                        domEl("button", {
                            type: "button",
                            className: `cad-swatch ${wire.color === c.hex ? "active" : ""}`,
                            style: { backgroundColor: c.hex },
                            title: c.name,
                            disabled,
                            onClick: () => {
                                pushUndo();
                                wire.color = c.hex;
                                renderAll();
                            },
                        })
                    )),
                    domEl("div", { className: "cad-label-sm", style: { marginTop: "0.35rem" }, textContent: "Stripe Color" }),
                    domEl("div", { className: "cad-swatch-grid" }, [
                        domEl("button", {
                            type: "button",
                            className: `cad-swatch cad-swatch-none ${!wire.stripeColor ? "active" : ""}`,
                            title: "No Stripe",
                            disabled,
                            onClick: () => {
                                pushUndo();
                                wire.stripeColor = "";
                                renderAll();
                            },
                        }),
                        ...(state.catalog?.wireColors || []).slice(1).map((c) =>
                            domEl("button", {
                                type: "button",
                                className: `cad-swatch ${wire.stripeColor === c.hex ? "active" : ""}`,
                                style: { backgroundColor: c.hex },
                                title: c.name,
                                disabled,
                                onClick: () => {
                                    pushUndo();
                                    wire.stripeColor = c.hex;
                                    renderAll();
                                },
                            })
                        ),
                    ]),
                    domEl("div", { className: "cad-row-inline", style: { marginTop: "0.35rem" } }, [
                        domEl("label", { className: "cad-check-label" }, [
                            domEl("input", {
                                type: "checkbox",
                                checked: Boolean(wire.shielded),
                                disabled,
                                onChange: (e) => {
                                    pushUndo();
                                    wire.shielded = e.target.checked;
                                    renderAll();
                                },
                            }),
                            domEl("span", { textContent: "Shielded" }),
                        ]),
                        domEl("input", {
                            type: "text",
                            className: "cad-input cad-input-sm",
                            style: { width: "74px" },
                            placeholder: "AWG",
                            value: wire.awg || "",
                            disabled,
                            onChange: (e) => {
                                pushUndo();
                                wire.awg = e.target.value;
                            },
                        }),
                    ]),
                ]),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("button", {
                        type: "button",
                        className: "cad-btn cad-btn-sm",
                        disabled: disabled || !(typeof wire.midCoord === "number" || (wire.waypoints && wire.waypoints.length > 0)),
                        textContent: "Reset Manual Routing",
                        onClick: () => {
                            pushUndo();
                            wire.midCoord = null;
                            wire.waypoints = [];
                            renderAll();
                        },
                    }),
                    domEl("p", {
                        className: "cad-micro-note",
                        textContent: "Drag any wire segment or handle to move it · Double-click wire to add bend",
                    }),
                ]),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("div", { className: "cad-label-sm", textContent: `Auto Label: ${autoLabel}` }),
                    domEl("label", { className: "cad-field-label" }, [
                        domEl("span", { textContent: "Label Visibility" }),
                        domEl("select", {
                            className: "cad-select cad-select-sm",
                            disabled,
                            onChange: (e) => {
                                pushUndo();
                                const v = e.target.value;
                                wire.showLabel = v === "auto" ? null : v === "show";
                                renderAll();
                            },
                        }, [
                            domEl("option", { value: "auto", textContent: "Auto (Inherit Sheet & Connector)", selected: wire.showLabel === null || wire.showLabel === undefined }),
                            domEl("option", { value: "show", textContent: "Force Show", selected: wire.showLabel === true }),
                            domEl("option", { value: "hide", textContent: "Hide", selected: wire.showLabel === false }),
                        ]),
                    ]),
                    domEl("label", { className: "cad-field-label" }, [
                        domEl("span", { textContent: "Custom Label Override (optional)" }),
                        domEl("input", {
                            type: "text",
                            className: "cad-input cad-input-sm",
                            placeholder: "Leave blank for auto-generated",
                            value: wire.customLabel || "",
                            disabled,
                            onChange: (e) => {
                                pushUndo();
                                wire.customLabel = e.target.value;
                                renderAll({ skipInspector: true });
                            },
                        }),
                    ]),
                ]),
                domEl("button", {
                    type: "button",
                    className: "cad-btn cad-btn-danger",
                    disabled,
                    textContent: "Delete Wire",
                    onClick: () => deleteSelection(),
                })
            );
            restoreInspectorScroll();
            return;
        }

        if (state.selection.type === "wireGroup") {
            const grp = (page.wireGroups || []).find((g) => g.id === state.selection.id);
            if (!grp) return;
            const memberWires = (grp.wireIds || []).map((wid) => page.wires.find((w) => w.id === wid)).filter(Boolean);
            body.replaceChildren(
                domEl("div", { className: "cad-section-title", textContent: "Cable / Wire Group" }),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("label", { className: "cad-field-label" }, [
                        domEl("span", { textContent: "Cable / Group Name" }),
                        domEl("input", {
                            type: "text",
                            className: "cad-input",
                            placeholder: "e.g. Shielded Audio Pair",
                            value: grp.name || "",
                            maxlength: "80",
                            disabled,
                            onChange: (e) => {
                                pushUndo();
                                grp.name = e.target.value.trim().slice(0, 80);
                                renderAll({ skipInspector: true });
                            },
                        }),
                    ]),
                    domEl("label", { className: "cad-check-label" }, [
                        domEl("input", {
                            type: "checkbox",
                            checked: Boolean(grp.shielded),
                            disabled,
                            onChange: (e) => {
                                pushUndo();
                                grp.shielded = e.target.checked;
                                renderAll();
                            },
                        }),
                        domEl("span", { textContent: "🛡️ Shielded Cable" }),
                    ]),
                    grp.shielded
                        ? domEl("label", { className: "cad-field-label" }, [
                              domEl("span", { textContent: "Shield Drain" }),
                              domEl(
                                  "select",
                                  {
                                      className: "cad-select cad-select-sm",
                                      disabled,
                                      onChange: (e) => {
                                          pushUndo();
                                          grp.drainMode = e.target.value;
                                          renderAll();
                                      },
                                  },
                                  [
                                      domEl("option", { value: "gnd", textContent: "Ground Symbol (GND)", selected: (grp.drainMode || "gnd") === "gnd" }),
                                      domEl("option", { value: "none", textContent: "Shield Ring Only", selected: grp.drainMode === "none" }),
                                      domEl("option", { value: "label", textContent: "Custom Drain Note", selected: grp.drainMode === "label" }),
                                  ]
                              ),
                          ])
                        : null,
                    grp.shielded && grp.drainMode === "label"
                        ? domEl("label", { className: "cad-field-label" }, [
                              domEl("span", { textContent: "Drain Note" }),
                              domEl("input", {
                                  type: "text",
                                  className: "cad-input cad-input-sm",
                                  placeholder: "e.g. Drain → Pin 4",
                                  value: grp.drainNote || "",
                                  maxlength: "40",
                                  disabled,
                                  onChange: (e) => {
                                      pushUndo();
                                      grp.drainNote = e.target.value.trim().slice(0, 40);
                                      renderAll({ skipInspector: true });
                                  },
                              }),
                          ])
                        : null,
                    domEl("label", { className: "cad-check-label" }, [
                        domEl("input", {
                            type: "checkbox",
                            checked: Boolean(grp.twisted),
                            disabled,
                            onChange: (e) => {
                                pushUndo();
                                grp.twisted = e.target.checked;
                                renderAll({ skipInspector: true });
                            },
                        }),
                        domEl("span", { textContent: "Twisted Conductors" }),
                    ]),
                    domEl("label", { className: "cad-check-label" }, [
                        domEl("input", {
                            type: "checkbox",
                            checked: Boolean(grp.showLabel),
                            disabled,
                            onChange: (e) => {
                                pushUndo();
                                grp.showLabel = e.target.checked;
                                renderAll({ skipInspector: true });
                            },
                        }),
                        domEl("span", { textContent: "Show label on canvas" }),
                    ]),
                    domEl("button", {
                        type: "button",
                        className: "cad-btn cad-btn-sm",
                        disabled: disabled || !grp.anchor,
                        textContent: "Reset Shield Position",
                        onClick: () => {
                            pushUndo();
                            grp.anchor = null;
                            renderAll();
                        },
                    }),
                ]),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("div", { className: "cad-label-sm", textContent: `Conductors (${memberWires.length})` }),
                    ...memberWires.map((w) => {
                        const swatch = w.stripeColor
                            ? `repeating-linear-gradient(135deg, ${w.color || "#334155"} 0 3px, ${w.stripeColor} 3px 6px)`
                            : (w.color || "#334155");
                        return domEl("div", { className: "cad-row-inline", style: { fontSize: "0.74rem" } }, [
                            domEl("span", { className: "cad-wire-group-color-dot", style: { background: swatch } }),
                            domEl("button", {
                                type: "button",
                                className: "cad-btn cad-btn-sm",
                                style: { flex: 1, textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
                                textContent: computeAutoWireLabel(page, w),
                                onClick: () => {
                                    state.selection = { type: "wire", id: w.id };
                                    state.multiSelectedIds.clear();
                                    renderAll();
                                },
                            }),
                            domEl("button", {
                                type: "button",
                                className: "cad-btn cad-btn-sm",
                                title: "Remove wire from group",
                                disabled,
                                textContent: "×",
                                onClick: () => {
                                    pushUndo();
                                    grp.wireIds = grp.wireIds.filter((id) => id !== w.id);
                                    pruneWireGroups(page);
                                    renderAll();
                                },
                            }),
                        ]);
                    }),
                    domEl("button", {
                        type: "button",
                        className: "cad-btn cad-btn-sm",
                        disabled,
                        textContent: "+ Add / Edit Member Wires…",
                        onClick: () => openWireGroupModal({ editingGroupId: grp.id }),
                    }),
                ]),
                domEl("button", {
                    type: "button",
                    className: "cad-btn cad-btn-danger",
                    disabled,
                    textContent: "Ungroup Cable",
                    onClick: () => deleteSelection(),
                })
            );
            restoreInspectorScroll();
            return;
        }

        if (state.selection.type === "term") {
            const term = page.terminations.find((t) => t.id === state.selection.id);
            if (!term) return;
            body.replaceChildren(
                domEl("div", { className: "cad-section-title", textContent: "Termination Properties" }),
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("label", { className: "cad-field-label" }, [
                        domEl("span", { textContent: "Label" }),
                        domEl("input", {
                            type: "text",
                            className: "cad-input",
                            value: term.label || "",
                            disabled,
                            onChange: (e) => {
                                pushUndo();
                                term.label = e.target.value;
                                renderAll({ skipInspector: true });
                            },
                        }),
                    ]),
                    domEl("label", { className: "cad-field-label" }, [
                        domEl("span", { textContent: "Termination Type" }),
                        domEl("select", {
                            className: "cad-select",
                            disabled,
                            onChange: (e) => {
                                pushUndo();
                                term.kind = e.target.value;
                                renderAll();
                            },
                        }, (state.catalog?.terminationKinds || []).map((k) =>
                            domEl("option", { value: k.id, textContent: k.label, selected: term.kind === k.id })
                        )),
                    ]),
                    domEl("button", {
                        type: "button",
                        className: "cad-btn cad-btn-danger",
                        disabled,
                        textContent: "Delete Termination",
                        onClick: () => deleteSelection(),
                    }),
                ])
            );
            restoreInspectorScroll();
        } else if (state.selection.type === "note") {
            const note = (page.notes || []).find((n) => n.id === state.selection.id);
            if (!note) return;
            let noteUndoPushed = false;
            body.replaceChildren(
                domEl("div", { className: "cad-insp-card" }, [
                    domEl("h3", { textContent: "Text Note" }),
                    domEl("label", { className: "cad-field-label" }, [
                        domEl("span", { textContent: "Note Text" }),
                        domEl("textarea", {
                            className: "cad-textarea",
                            rows: 4,
                            "data-inspector-note-text": note.id,
                            value: note.text || "",
                            disabled,
                            onInput: (e) => {
                                if (!canEdit()) return;
                                if (!noteUndoPushed) {
                                    pushUndo();
                                    noteUndoPushed = true;
                                }
                                note.text = e.target.value;
                                markDirty(true);
                                renderNotesLayer(page);
                            },
                            onBlur: () => {
                                noteUndoPushed = false;
                            },
                        }),
                    ]),
                    domEl("div", {
                        className: "cad-micro-note",
                        textContent: "Drag on canvas to move · Double-click or right-click to edit · Delete key removes.",
                    }),
                    domEl("button", {
                        type: "button",
                        className: "cad-btn cad-btn-danger",
                        disabled,
                        textContent: "Delete Text Box",
                        onClick: () => deleteSelection(),
                    }),
                ])
            );
            restoreInspectorScroll();
        }
    }

    function deleteSelection() {
        if (!canEdit() || !state.selection) return;
        const page = activePage();
        if (!page) return;
        pushUndo();
        if (state.selection.type === "box") {
            const toDel = new Set([state.selection.id, ...state.multiSelectedIds]);
            page.boxes = page.boxes.filter((b) => !toDel.has(b.id));
            page.terminations = page.terminations.filter((t) => !toDel.has(t.id));
            page.wires = page.wires.filter(
                (w) =>
                    !(w.from.type === "pin" && toDel.has(w.from.boxId)) &&
                    !(w.to.type === "pin" && toDel.has(w.to.boxId)) &&
                    !(w.from.type === "termination" && toDel.has(w.from.terminationId)) &&
                    !(w.to.type === "termination" && toDel.has(w.to.terminationId))
            );
        } else if (state.selection.type === "wire") {
            const toDel = new Set([state.selection.id, ...state.multiSelectedIds]);
            page.wires = page.wires.filter((w) => !toDel.has(w.id));
        } else if (state.selection.type === "wireGroup") {
            page.wireGroups = (page.wireGroups || []).filter((g) => g.id !== state.selection.id);
        } else if (state.selection.type === "term") {
            const toDel = new Set([state.selection.id, ...state.multiSelectedIds]);
            page.terminations = page.terminations.filter((t) => !toDel.has(t.id));
            page.wires = page.wires.filter(
                (w) =>
                    !(w.from.type === "termination" && toDel.has(w.from.terminationId)) &&
                    !(w.to.type === "termination" && toDel.has(w.to.terminationId))
            );
        } else if (state.selection.type === "note") {
            page.notes = (page.notes || []).filter((n) => n.id !== state.selection.id);
        }
        state.selection = null;
        state.multiSelectedIds.clear();
        renderAll();
    }

    // =========================================================================
    // INTERACTIVE SVG POINTER HANDLERS
    // =========================================================================
    function normalizePinMatchKey(pin) {
        return String(pin?.number || "").trim().toLowerCase();
    }

    function resolveAutoConnectSource(page, excludeConnId = null) {
        if (!page) return null;
        const candidates = [];
        if (state.pendingAutoConnect) candidates.push(state.pendingAutoConnect);
        if (state.selectedConnector) candidates.push(state.selectedConnector);
        if (state.selection && state.selection.type === "box") {
            const selBox = (page.boxes || []).find((b) => b.id === state.selection.id);
            if (selBox) {
                if (state.expandedConnectorId) {
                    candidates.push({ boxId: selBox.id, connId: state.expandedConnectorId });
                } else if ((selBox.connectors || []).length === 1) {
                    candidates.push({ boxId: selBox.id, connId: selBox.connectors[0].id });
                }
            }
        }
        for (const cand of candidates) {
            if (!cand || !cand.connId || cand.connId === excludeConnId) continue;
            const bx = (page.boxes || []).find((b) => b.id === cand.boxId)
                || (page.boxes || []).find((b) => (b.connectors || []).some((c) => c.id === cand.connId));
            const cn = (bx?.connectors || []).find((c) => c.id === cand.connId);
            if (bx && cn) return { box: bx, conn: cn };
        }
        return null;
    }

    function wireExistsBetweenPins(page, boxAId, connAId, pinAId, boxBId, connBId, pinBId) {
        return (page?.wires || []).some((w) => {
            if (w.from?.type !== "pin" || w.to?.type !== "pin") return false;
            const forward =
                w.from.boxId === boxAId && w.from.connectorId === connAId && w.from.pinId === pinAId &&
                w.to.boxId === boxBId && w.to.connectorId === connBId && w.to.pinId === pinBId;
            const reverse =
                w.from.boxId === boxBId && w.from.connectorId === connBId && w.from.pinId === pinBId &&
                w.to.boxId === boxAId && w.to.connectorId === connAId && w.to.pinId === pinAId;
            return forward || reverse;
        });
    }

    function computeMatchingPinPairs(page, srcBox, srcConn, dstBox, dstConn) {
        const dstByNum = new Map();
        for (const dp of dstConn?.pins || []) {
            const k = normalizePinMatchKey(dp);
            if (k && !dstByNum.has(k)) dstByNum.set(k, dp);
        }
        let totalMatching = 0;
        const newPairs = [];
        for (const sp of srcConn?.pins || []) {
            const k = normalizePinMatchKey(sp);
            if (!k) continue;
            const dp = dstByNum.get(k);
            if (!dp) continue;
            totalMatching += 1;
            if (!wireExistsBetweenPins(page, srcBox.id, srcConn.id, sp.id, dstBox.id, dstConn.id, dp.id)) {
                newPairs.push({ srcPin: sp, dstPin: dp });
            }
        }
        return { totalMatching, newPairs };
    }

    function startAutoConnectMode(box, conn) {
        if (!canEdit() || !box || !conn) return;
        state.pendingAutoConnect = { boxId: box.id, connId: conn.id };
        state.selectedConnector = { boxId: box.id, connId: conn.id };
        state.selection = { type: "box", id: box.id };
        state.multiSelectedIds.clear();
        state.expandedConnectorId = conn.id;
        if (state.componentsView.open) {
            state.componentsView.open = false;
            closeCompWirePicker();
        }
        renderAll();
        const hud = document.getElementById("hoverHud");
        if (hud) {
            hud.textContent = `⚡ Auto-Connect from ${box.label} · ${conn.label || "Connector"}: click target connector (Esc to cancel)`;
            hud.hidden = false;
        }
    }

    function cancelAutoConnectMode() {
        if (!state.pendingAutoConnect) return;
        state.pendingAutoConnect = null;
        const hud = document.getElementById("hoverHud");
        if (hud) hud.hidden = true;
        renderAll();
    }

    function autoConnectConnectors(page, srcBox, srcConn, dstBox, dstConn) {
        if (!canEdit() || !page || !srcBox || !srcConn || !dstBox || !dstConn || srcConn.id === dstConn.id) return 0;
        const { totalMatching, newPairs } = computeMatchingPinPairs(page, srcBox, srcConn, dstBox, dstConn);
        state.pendingAutoConnect = null;
        const hud = document.getElementById("hoverHud");
        if (newPairs.length === 0) {
            state.selectedConnector = { boxId: dstBox.id, connId: dstConn.id };
            renderAll();
            if (hud) {
                hud.textContent = totalMatching > 0
                    ? `⚡ All ${totalMatching} matching pins between ${srcConn.label || "Connector"} and ${dstConn.label || "Connector"} are already connected.`
                    : `⚡ No matching pin numbers found between ${srcConn.label || "Connector"} and ${dstConn.label || "Connector"}.`;
                hud.hidden = false;
            }
            return 0;
        }

        pushUndo();
        for (const { srcPin, dstPin } of newPairs) {
            const fromEp = { type: "pin", boxId: srcBox.id, connectorId: srcConn.id, pinId: srcPin.id };
            const toEp = { type: "pin", boxId: dstBox.id, connectorId: dstConn.id, pinId: dstPin.id };
            const wireStyle = resolveWireStyleBetweenEndpoints(page, fromEp, toEp);
            page.wires.push({
                id: uid("wire"),
                from: fromEp,
                to: toEp,
                color: wireStyle.color,
                stripeColor: wireStyle.stripeColor,
                shielded: state.wireStyle.shielded,
                dashed: false,
                awg: wireStyle.awg,
                routing: "orthogonal",
                waypoints: [],
                midCoord: null,
                showLabel: null,
                customLabel: "",
            });
        }
        state.selectedConnector = { boxId: dstBox.id, connId: dstConn.id };
        state.selection = { type: "box", id: dstBox.id };
        state.expandedConnectorId = dstConn.id;
        renderAll();
        if (hud) {
            hud.textContent = `⚡ Connected ${newPairs.length} matching pin${newPairs.length === 1 ? "" : "s"} (${srcBox.label} · ${srcConn.label || "Connector"} → ${dstBox.label} · ${dstConn.label || "Connector"})`;
            hud.hidden = false;
        }
        return newPairs.length;
    }

    function resolveWireStyleFromStartEp(page, fromEp) {
        let pin = null;
        if (fromEp && fromEp.type === "pin") {
            const pinfo = state.pinPositions.get(endpointKey(fromEp));
            if (pinfo && pinfo.pin) {
                pin = pinfo.pin;
            } else {
                const bx = (page?.boxes || []).find((b) => b.id === fromEp.boxId);
                const cn = (bx?.connectors || []).find((c) => c.id === fromEp.connectorId);
                pin = (cn?.pins || []).find((p) => p.id === fromEp.pinId) || null;
            }
        }
        const pinColor = normalizeHexColor(pin?.color);
        if (pinColor) {
            return {
                color: pinColor,
                stripeColor: normalizeHexColor(pin?.stripeColor),
            };
        }
        return {
            color: state.wireStyle.color,
            stripeColor: state.wireStyle.stripeColor,
        };
    }

    function createWireAndSelect(page, fromEp, toEp) {
        pushUndo();
        const wireStyle = resolveWireStyleBetweenEndpoints(page, fromEp, toEp);
        const wire = {
            id: uid("wire"),
            from: fromEp,
            to: toEp,
            color: wireStyle.color,
            stripeColor: wireStyle.stripeColor,
            shielded: state.wireStyle.shielded,
            dashed: false,
            awg: wireStyle.awg,
            routing: "orthogonal",
            waypoints: [],
            showLabel: null,
            customLabel: "",
        };
        page.wires.push(wire);
        state.selection = { type: "wire", id: wire.id };
        state.multiSelectedIds.clear();
        renderAll();
    }

    function updateWirePreview(page, dragObj, worldPt) {
        const overlay = document.getElementById("overlayLayer");
        const hud = document.getElementById("hoverHud");
        let snapPt = worldPt;
        let snapEp = null;
        let snapLabel = "Drop on open canvas to terminate wire";
        const isCoarse = Boolean(dragObj.isTouch || (window.matchMedia && window.matchMedia("(pointer: coarse)").matches));
        let bestD = (isCoarse ? 26 : 18) / state.view.zoom;

        for (const [k, pinfo] of state.pinPositions.entries()) {
            if (endpointKey(dragObj.fromEp) === k) continue;
            if (shouldHideUnpopulatedPinsForBox(pinfo.box) && (state.pinWireCounts.get(k) || 0) === 0) continue;
            const d = Math.hypot(pinfo.x - worldPt.x, pinfo.y - worldPt.y);
            if (d < bestD) {
                bestD = d;
                snapPt = { x: pinfo.x, y: pinfo.y };
                snapEp = { type: "pin", boxId: pinfo.box.id, connectorId: pinfo.conn.id, pinId: pinfo.pin.id };
                const pColor = formatPinColorSummary(pinfo.pin);
                snapLabel = `Connect to ${pinfo.box.label} ${pinfo.conn.label}.${pinfo.pin.number}${pinfo.pin.label ? " (" + pinfo.pin.label + ")" : ""}${pColor ? " · " + pColor : ""}`;
            }
        }
        if (!snapEp) {
            for (const t of page.terminations || []) {
                if (endpointKey(dragObj.fromEp) === `term::${t.id}`) continue;
                const d = Math.hypot(t.x - worldPt.x, t.y - worldPt.y);
                if (d < bestD) {
                    bestD = d;
                    snapPt = { x: t.x, y: t.y };
                    snapEp = { type: "termination", terminationId: t.id };
                    snapLabel = `Connect to ${t.label || t.kind}`;
                }
            }
        }
        dragObj.snapEp = snapEp;
        dragObj.lastWorldPt = snapPt;

        const targetGeom = { x: snapPt.x, y: snapPt.y, side: snapEp && snapEp.type === "pin" ? state.pinPositions.get(endpointKey(snapEp))?.side : null };
        const previewGeom = computeRouteFromEndpoints(dragObj.startPt, targetGeom, "orthogonal", [], "preview");

        const previewStyle = resolveWireStyleBetweenEndpoints(page, dragObj.fromEp, dragObj.snapEp);
        const previewPath = svgEl("path", {
            d: previewGeom.d,
            fill: "none",
            stroke: previewStyle.color,
            "stroke-width": 2.4,
            "stroke-dasharray": "6 4",
        });
        const targetRing = snapEp
            ? svgEl("circle", { cx: snapPt.x, cy: snapPt.y, r: 9.5, fill: "none", stroke: "#22c55e", "stroke-width": 2.5 })
            : svgEl("circle", { cx: snapPt.x, cy: snapPt.y, r: 6, fill: "#0284c7", opacity: 0.75 });
        overlay.replaceChildren(previewPath, targetRing);
        if (hud) {
            hud.textContent = snapLabel;
            hud.hidden = false;
        }
    }

    function closeConnectorMenu() {
        const menu = document.getElementById("connContextMenu");
        if (!menu) return;
        menu.hidden = true;
        menu.replaceChildren();
    }

    function openConnectorMenu(page, box, conn, clientX, clientY, autoConnectSource = null) {
        const menu = document.getElementById("connContextMenu");
        const wrap = menu ? menu.parentElement : null;
        if (!menu || !wrap) return;

        const disabled = !canEdit();
        const sideLabels = { top: "Top", bottom: "Bottom", left: "Left", right: "Right" };
        const sideButtons = [];

        ["top", "bottom", "left", "right"].forEach((side) => {
            const btn = domEl("button", {
                type: "button",
                className: `cad-ctx-side-btn${conn.side === side ? " active" : ""}`,
                textContent: sideLabels[side],
                disabled,
                onClick: () => {
                    if (!canEdit() || conn.side === side) return;
                    pushUndo();
                    conn.side = side;
                    ensureBoxFitsConnectors(box);
                    renderAll();
                    openConnectorMenu(page, box, conn, clientX, clientY);
                },
            });
            sideButtons.push({ side, button: btn });
        });

        const refreshMenu = () => openConnectorMenu(page, box, conn, clientX, clientY);
        const freeform = isFreeformBox(box);
        const connectorsLocked = isFreeformConnectorsLocked(box);
        const orderRow = freeform ? null : buildEdgeOrderButtons(box, conn, disabled, refreshMenu, true);

        const menuItems = [
            domEl("div", {
                className: "cad-ctx-header",
                textContent: `${box.label} · ${conn.label || "Connector"}`,
            }),
            freeform
                ? domEl("button", {
                      type: "button",
                      className: connectorsLocked ? "cad-ctx-item primary" : "cad-ctx-item",
                      disabled,
                      textContent: connectorsLocked ? "🔓 Unlock Connector Positions" : "🔒 Lock Connector Positions",
                      onClick: () => {
                          pushUndo();
                          box.lockConnectors = !box.lockConnectors;
                          renderAll();
                          refreshMenu();
                      },
                  })
                : null,
            domEl("div", { className: "cad-ctx-section" }, [
                domEl("span", { className: "cad-ctx-label", textContent: freeform ? "Wire Exit / Facing" : "Move to Edge" }),
                domEl("div", { className: "cad-ctx-side-grid" }, sideButtons.map((b) => b.button)),
            ]),
            domEl("div", { className: "cad-ctx-section" }, [
                domEl("span", { className: "cad-ctx-label", textContent: "Connector Gender" }),
                buildConnectorGenderButtons(box, conn, disabled, refreshMenu),
            ]),
            domEl("div", { className: "cad-ctx-section" }, [
                domEl("span", { className: "cad-ctx-label", textContent: "Orientation" }),
                buildConnectorOrientationButtons(box, conn, disabled, refreshMenu),
            ]),
            freeform
                ? domEl("div", { className: "cad-ctx-section" }, [
                      domEl("span", { className: "cad-ctx-label", textContent: "Label Position" }),
                      buildConnectorLabelPosButtons(box, conn, disabled, refreshMenu),
                  ])
                : domEl("div", { className: "cad-ctx-section" }, [
                      domEl("span", { className: "cad-ctx-label", textContent: "Edge Alignment" }),
                      buildEdgeAlignButtons(box, conn.side || "bottom", disabled, refreshMenu),
                  ]),
            orderRow
                ? domEl("div", { className: "cad-ctx-section" }, [
                      domEl("span", { className: "cad-ctx-label", textContent: "Order on Edge" }),
                      orderRow,
                  ])
                : null,
            domEl("div", { className: "cad-ctx-divider" }),
            (() => {
                if (!autoConnectSource || autoConnectSource.conn.id === conn.id) return null;
                const { totalMatching, newPairs } = computeMatchingPinPairs(
                    page,
                    autoConnectSource.box,
                    autoConnectSource.conn,
                    box,
                    conn
                );
                if (newPairs.length > 0) {
                    return domEl("button", {
                        type: "button",
                        className: "cad-ctx-item primary",
                        disabled,
                        textContent: `⚡ Auto-Connect from ${autoConnectSource.box.label} · ${autoConnectSource.conn.label || "Connector"} (${newPairs.length}p)`,
                        onClick: () => {
                            closeConnectorMenu();
                            autoConnectConnectors(page, autoConnectSource.box, autoConnectSource.conn, box, conn);
                        },
                    });
                }
                if (totalMatching > 0) {
                    return domEl("button", {
                        type: "button",
                        className: "cad-ctx-item",
                        disabled: true,
                        textContent: `⚡ Already Connected to ${autoConnectSource.box.label} · ${autoConnectSource.conn.label || "Connector"}`,
                    });
                }
                return null;
            })(),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item",
                disabled,
                textContent: "⚡ Auto-Connect to…",
                onClick: () => {
                    closeConnectorMenu();
                    startAutoConnectMode(box, conn);
                },
            }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item",
                disabled: disabled || getWiresConnectedToConnector(page, box.id, conn.id).length < 2,
                textContent: "🔗 Group Wires from Connector…",
                onClick: () => {
                    closeConnectorMenu();
                    openWireGroupModal({ boxId: box.id, connId: conn.id });
                },
            }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item",
                textContent: "Edit Details & Pins",
                onClick: () => {
                    closeConnectorMenu();
                    openConnectorInspector(box.id, conn.id, null, true);
                },
            }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item",
                textContent: "Copy Pin Definitions",
                onClick: () => {
                    closeConnectorMenu();
                    copyConnectorPins(box, conn);
                },
            }),
            state.copiedPinout
                ? domEl("button", {
                      type: "button",
                      className: "cad-ctx-item",
                      disabled,
                      textContent: `Paste Pin Definitions (${state.copiedPinout.pins.length}p)`,
                      onClick: () => {
                          closeConnectorMenu();
                          pasteConnectorPins(box, conn);
                      },
                  })
                : null,
            domEl("button", {
                type: "button",
                className: "cad-ctx-item",
                disabled,
                textContent: "Apply Pins to Connectors…",
                onClick: () => {
                    closeConnectorMenu();
                    openApplyPinsModal(page, box, conn);
                },
            }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item",
                disabled,
                textContent: "📋 Paste CSV / Sheet Pins…",
                onClick: () => {
                    closeConnectorMenu();
                    openBulkPinPasteModal({ mode: "connector", box, conn });
                },
            }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item",
                textContent: "Save to My Library…",
                onClick: () => {
                    closeConnectorMenu();
                    openConnectorLibraryModal({ fromConnector: conn, fromBox: box });
                },
            }),
            domEl("div", { className: "cad-ctx-divider" }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item danger",
                disabled,
                textContent: "Delete Connector",
                onClick: () => {
                    if (!canEdit()) return;
                    closeConnectorMenu();
                    pushUndo();
                    box.connectors = box.connectors.filter((c) => c.id !== conn.id);
                    page.wires = page.wires.filter(
                        (w) =>
                            !(w.from.type === "pin" && w.from.connectorId === conn.id) &&
                            !(w.to.type === "pin" && w.to.connectorId === conn.id)
                    );
                    if (state.expandedConnectorId === conn.id) {
                        state.expandedConnectorId = null;
                    }
                    renderAll();
                },
            }),
        ];
        menu.replaceChildren(...menuItems.filter(Boolean));

        menu.hidden = false;
        const wrapRect = wrap.getBoundingClientRect();
        const menuW = menu.offsetWidth || 210;
        const menuH = menu.offsetHeight || 200;
        const x = Math.max(8, Math.min(wrapRect.width - menuW - 8, clientX - wrapRect.left));
        const y = Math.max(8, Math.min(wrapRect.height - menuH - 8, clientY - wrapRect.top));
        menu.style.left = `${x}px`;
        menu.style.top = `${y}px`;
    }

    function openBoxMenu(page, box, clientX, clientY) {
        const menu = document.getElementById("connContextMenu");
        const wrap = menu ? menu.parentElement : null;
        if (!menu || !wrap) return;

        const disabled = !canEdit();
        const isHidden = Boolean(box.hideUnpopulatedPins);
        menu.replaceChildren(
            domEl("div", { className: "cad-ctx-header", textContent: box.label || "Box" }),
            domEl("button", {
                type: "button",
                className: `cad-ctx-item${isHidden ? " active" : ""}`,
                disabled,
                textContent: isHidden ? "✓ Hide Unpopulated Pins" : "◌ Hide Unpopulated Pins",
                onClick: () => {
                    if (!canEdit()) return;
                    closeConnectorMenu();
                    pushUndo();
                    box.hideUnpopulatedPins = !box.hideUnpopulatedPins;
                    if (page.schematicPinList) {
                        if (!Number.isFinite(box._preSchematicH)) box._preSchematicH = box.height;
                        recomputePagePinIndex(page);
                        ensureBoxFitsConnectors(box, { shrinkToFit: shouldHideUnpopulatedPinsForBox(box) });
                        invalidatePageRouteCache(page.id);
                    }
                    markDirty(true);
                    renderAll();
                },
            }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item",
                disabled,
                textContent: "⧉ Duplicate Box",
                onClick: () => {
                    if (!canEdit()) return;
                    closeConnectorMenu();
                    pushUndo();
                    const copy = clone(box);
                    copy.id = uid("box");
                    const pos = findNonOverlappingBoxPosition(page, box);
                    copy.x = pos.x;
                    copy.y = pos.y;
                    copy.label = `${box.label} Copy`;
                    (copy.connectors || []).forEach((c) => {
                        c.id = uid("conn");
                        (c.pins || []).forEach((p) => { p.id = uid("pin"); });
                    });
                    page.boxes.push(copy);
                    state.selection = { type: "box", id: copy.id };
                    markDirty(true);
                    renderAll();
                },
            }),
            domEl("div", { className: "cad-ctx-divider" }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item danger",
                disabled,
                textContent: "🗑 Delete Box",
                onClick: () => {
                    if (!canEdit()) return;
                    closeConnectorMenu();
                    state.selection = { type: "box", id: box.id };
                    state.multiSelectedIds.clear();
                    deleteSelection();
                },
            })
        );

        menu.hidden = false;
        const wrapRect = wrap.getBoundingClientRect();
        const menuW = menu.offsetWidth || 205;
        const menuH = menu.offsetHeight || 135;
        const x = Math.max(8, Math.min(wrapRect.width - menuW - 8, clientX - wrapRect.left));
        const y = Math.max(8, Math.min(wrapRect.height - menuH - 8, clientY - wrapRect.top));
        menu.style.left = `${x}px`;
        menu.style.top = `${y}px`;
    }

    function openNoteMenu(page, note, clientX, clientY) {
        const menu = document.getElementById("connContextMenu");
        const wrap = menu ? menu.parentElement : null;
        if (!menu || !wrap) return;

        const disabled = !canEdit();
        menu.replaceChildren(
            domEl("div", { className: "cad-ctx-header", textContent: "Text Note" }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item",
                textContent: "Edit Text",
                onClick: () => {
                    closeConnectorMenu();
                    state.selection = { type: "note", id: note.id };
                    state.multiSelectedIds.clear();
                    renderAll();
                    requestAnimationFrame(() => {
                        const ta = document.querySelector(`[data-inspector-note-text="${note.id}"]`);
                        if (ta && canEdit()) {
                            ta.focus();
                            ta.select();
                        }
                    });
                },
            }),
            domEl("div", { className: "cad-ctx-divider" }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item danger",
                disabled,
                textContent: "Delete Text Box",
                onClick: () => {
                    if (!canEdit()) return;
                    closeConnectorMenu();
                    pushUndo();
                    page.notes = (page.notes || []).filter((n) => n.id !== note.id);
                    if (state.selection && state.selection.type === "note" && state.selection.id === note.id) {
                        state.selection = null;
                    }
                    renderAll();
                },
            })
        );

        menu.hidden = false;
        const wrapRect = wrap.getBoundingClientRect();
        const menuW = menu.offsetWidth || 185;
        const menuH = menu.offsetHeight || 110;
        const x = Math.max(8, Math.min(wrapRect.width - menuW - 8, clientX - wrapRect.left));
        const y = Math.max(8, Math.min(wrapRect.height - menuH - 8, clientY - wrapRect.top));
        menu.style.left = `${x}px`;
        menu.style.top = `${y}px`;
    }

    function openWireMenu(page, wire, clientX, clientY) {
        const menu = document.getElementById("connContextMenu");
        const wrap = menu ? menu.parentElement : null;
        if (!menu || !wrap) return;

        const disabled = !canEdit();
        const selectedWireIds = (state.selection && state.selection.type === "wire")
            ? Array.from(new Set([state.selection.id, ...state.multiSelectedIds]))
                .filter((id) => (page.wires || []).some((w) => w.id === id))
            : [wire.id];
        const memberGroup = getWireGroupForWire(page, wire.id);
        let groupableConn = null;
        if (wire.from?.type === "pin") {
            const cw = getWiresConnectedToConnector(page, wire.from.boxId, wire.from.connectorId);
            if (cw.length >= 2) {
                const b = page.boxes.find((x) => x.id === wire.from.boxId);
                const c = b?.connectors.find((x) => x.id === wire.from.connectorId);
                groupableConn = { boxId: wire.from.boxId, connId: wire.from.connectorId, label: c?.label || b?.label || "Connector" };
            }
        }
        if (!groupableConn && wire.to?.type === "pin") {
            const cw = getWiresConnectedToConnector(page, wire.to.boxId, wire.to.connectorId);
            if (cw.length >= 2) {
                const b = page.boxes.find((x) => x.id === wire.to.boxId);
                const c = b?.connectors.find((x) => x.id === wire.to.connectorId);
                groupableConn = { boxId: wire.to.boxId, connId: wire.to.connectorId, label: c?.label || b?.label || "Connector" };
            }
        }

        const menuItems = [
            domEl("div", {
                className: "cad-ctx-header",
                textContent: selectedWireIds.length > 1
                    ? `${selectedWireIds.length} Selected Wires`
                    : computeAutoWireLabel(page, wire),
            }),
            selectedWireIds.length > 1
                ? domEl("button", {
                      type: "button",
                      className: "cad-ctx-item primary",
                      disabled,
                      textContent: `🛡️ Group & Shield Selected Wires (${selectedWireIds.length})`,
                      onClick: () => {
                          closeConnectorMenu();
                          createWireGroupFromIds(page, selectedWireIds, { shielded: true, drainMode: "gnd" });
                      },
                  })
                : null,
            selectedWireIds.length > 1
                ? domEl("button", {
                      type: "button",
                      className: "cad-ctx-item",
                      disabled,
                      textContent: `🔗 Group Selected Wires (${selectedWireIds.length})`,
                      onClick: () => {
                          closeConnectorMenu();
                          createWireGroupFromIds(page, selectedWireIds, { shielded: false, drainMode: "none" });
                      },
                  })
                : null,
            memberGroup
                ? domEl("button", {
                      type: "button",
                      className: "cad-ctx-item",
                      disabled,
                      textContent: `Edit Group "${formatWireGroupDefaultName(memberGroup)}"…`,
                      onClick: () => {
                          closeConnectorMenu();
                          openWireGroupModal({ editingGroupId: memberGroup.id });
                      },
                  })
                : null,
            memberGroup
                ? domEl("button", {
                      type: "button",
                      className: "cad-ctx-item",
                      disabled,
                      textContent: memberGroup.shielded ? "Disable Group Shielding" : "🛡️ Shield Wire Group",
                      onClick: () => {
                          closeConnectorMenu();
                          pushUndo();
                          memberGroup.shielded = !memberGroup.shielded;
                          if (memberGroup.shielded && !memberGroup.drainMode) memberGroup.drainMode = "gnd";
                          renderAll();
                      },
                  })
                : null,
            memberGroup
                ? domEl("button", {
                      type: "button",
                      className: "cad-ctx-item",
                      disabled,
                      textContent: "Remove Wire from Group",
                      onClick: () => {
                          closeConnectorMenu();
                          pushUndo();
                          memberGroup.wireIds = memberGroup.wireIds.filter((id) => id !== wire.id);
                          pruneWireGroups(page);
                          renderAll();
                      },
                  })
                : null,
            memberGroup
                ? domEl("button", {
                      type: "button",
                      className: "cad-ctx-item",
                      disabled,
                      textContent: "Ungroup Cable",
                      onClick: () => {
                          closeConnectorMenu();
                          pushUndo();
                          page.wireGroups = (page.wireGroups || []).filter((g) => g.id !== memberGroup.id);
                          renderAll();
                      },
                  })
                : null,
            groupableConn
                ? domEl("button", {
                      type: "button",
                      className: "cad-ctx-item",
                      disabled,
                      textContent: `🔗 Group Wires from ${groupableConn.label}…`,
                      onClick: () => {
                          closeConnectorMenu();
                          openWireGroupModal({
                              boxId: groupableConn.boxId,
                              connId: groupableConn.connId,
                              precheckWireIds: [wire.id],
                          });
                      },
                  })
                : null,
            domEl("div", { className: "cad-ctx-divider" }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item",
                disabled: disabled || !(typeof wire.midCoord === "number" || (wire.waypoints && wire.waypoints.length > 0)),
                textContent: "Reset Manual Routing",
                onClick: () => {
                    closeConnectorMenu();
                    pushUndo();
                    wire.midCoord = null;
                    wire.waypoints = [];
                    renderAll();
                },
            }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item danger",
                disabled,
                textContent: selectedWireIds.length > 1 ? `Delete Selected Wires (${selectedWireIds.length})` : "Delete Wire",
                onClick: () => {
                    closeConnectorMenu();
                    deleteSelection();
                },
            }),
        ];
        menu.replaceChildren(...menuItems.filter(Boolean));
        menu.hidden = false;
        const wrapRect = wrap.getBoundingClientRect();
        const menuW = menu.offsetWidth || 220;
        const menuH = menu.offsetHeight || 180;
        const x = Math.max(8, Math.min(wrapRect.width - menuW - 8, clientX - wrapRect.left));
        const y = Math.max(8, Math.min(wrapRect.height - menuH - 8, clientY - wrapRect.top));
        menu.style.left = `${x}px`;
        menu.style.top = `${y}px`;
    }

    function openWireGroupMenu(page, group, clientX, clientY) {
        const menu = document.getElementById("connContextMenu");
        const wrap = menu ? menu.parentElement : null;
        if (!menu || !wrap) return;

        const disabled = !canEdit();
        const menuItems = [
            domEl("div", {
                className: "cad-ctx-header",
                textContent: `${group.shielded ? "🛡️ " : "🔗 "}${formatWireGroupDefaultName(group)}`,
            }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item primary",
                disabled,
                textContent: group.shielded ? "Disable Cable Shielding" : "🛡️ Enable Cable Shielding",
                onClick: () => {
                    closeConnectorMenu();
                    pushUndo();
                    group.shielded = !group.shielded;
                    if (group.shielded && !group.drainMode) group.drainMode = "gnd";
                    renderAll();
                },
            }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item",
                disabled,
                textContent: group.showLabel ? "Hide Label on Canvas" : "Show Label on Canvas",
                onClick: () => {
                    closeConnectorMenu();
                    pushUndo();
                    group.showLabel = !group.showLabel;
                    renderAll();
                },
            }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item",
                disabled,
                textContent: "Edit Group & Wires…",
                onClick: () => {
                    closeConnectorMenu();
                    openWireGroupModal({ editingGroupId: group.id });
                },
            }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item",
                disabled: disabled || !group.anchor,
                textContent: "Reset Shield Position",
                onClick: () => {
                    closeConnectorMenu();
                    pushUndo();
                    group.anchor = null;
                    renderAll();
                },
            }),
            domEl("div", { className: "cad-ctx-divider" }),
            domEl("button", {
                type: "button",
                className: "cad-ctx-item danger",
                disabled,
                textContent: "Ungroup Cable",
                onClick: () => {
                    closeConnectorMenu();
                    pushUndo();
                    page.wireGroups = (page.wireGroups || []).filter((g) => g.id !== group.id);
                    if (state.selection && state.selection.type === "wireGroup" && state.selection.id === group.id) {
                        state.selection = null;
                    }
                    renderAll();
                },
            }),
        ];
        menu.replaceChildren(...menuItems);
        menu.hidden = false;
        const wrapRect = wrap.getBoundingClientRect();
        const menuW = menu.offsetWidth || 210;
        const menuH = menu.offsetHeight || 160;
        const x = Math.max(8, Math.min(wrapRect.width - menuW - 8, clientX - wrapRect.left));
        const y = Math.max(8, Math.min(wrapRect.height - menuH - 8, clientY - wrapRect.top));
        menu.style.left = `${x}px`;
        menu.style.top = `${y}px`;
    }

    function setupCanvasInteractions() {
        const svg = document.getElementById("schematicSvg");
        const hud = document.getElementById("hoverHud");
        let spaceDown = false;

        document.addEventListener("pointerdown", (e) => {
            const menu = document.getElementById("connContextMenu");
            if (menu && !menu.hidden && !menu.contains(e.target)) {
                closeConnectorMenu();
            }
            const pinPop = document.getElementById("pinColorPopover");
            if (pinPop && !pinPop.hidden && !pinPop.contains(e.target) && !(pinColorPopoverAnchor && pinColorPopoverAnchor.contains(e.target))) {
                closePinColorPopover();
            }
            const compWirePop = document.getElementById("compWirePickerPopover");
            if (compWirePop && !compWirePop.hidden && !compWirePop.contains(e.target) && !(compWirePickerAnchor && compWirePickerAnchor.contains(e.target))) {
                closeCompWirePicker();
            }
        });

        document.addEventListener("pointerdown", (e) => {
            const menu = document.getElementById("userAccountMenu");
            const wrap = document.getElementById("userMenuWrap");
            if (menu && !menu.hidden && wrap && !wrap.contains(e.target)) {
                closeUserAccountMenu();
            }
            [
                ["viewOptionsMenu", "viewOptionsMenuWrap", "viewOptionsMenuBtn"],
                ["sheetsListMenu", "sheetsListMenuWrap", "sheetsListMenuBtn"],
                ["sheetActionsMenu", "sheetActionsMenuWrap", "sheetActionsMenuBtn"],
            ].forEach(([mId, wId, bId]) => {
                const m = document.getElementById(mId);
                const w = document.getElementById(wId);
                if (m && !m.hidden && w && !w.contains(e.target)) {
                    closeDropdownMenu(mId, bId);
                }
            });
        });

        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape") {
                const userMenu = document.getElementById("userAccountMenu");
                if (userMenu && !userMenu.hidden) {
                    closeUserAccountMenu();
                    return;
                }
                const anyOpen = ["viewOptionsMenu", "sheetsListMenu", "sheetActionsMenu"].some((id) => {
                    const el = document.getElementById(id);
                    return el && !el.hidden;
                });
                if (anyOpen) {
                    closeTopbarAndFooterMenus();
                    return;
                }
                const pinPop = document.getElementById("pinColorPopover");
                if (pinPop && !pinPop.hidden) {
                    closePinColorPopover();
                    return;
                }
                const compWirePop = document.getElementById("compWirePickerPopover");
                if (compWirePop && !compWirePop.hidden) {
                    closeCompWirePicker();
                    return;
                }
                const disclaimerModal = document.getElementById("disclaimerModal");
                if (disclaimerModal && !disclaimerModal.hidden) {
                    closeDisclaimerModal();
                    return;
                }
                const whatsNewModal = document.getElementById("whatsNewModal");
                if (whatsNewModal && !whatsNewModal.hidden) {
                    closeWhatsNewModal({ markSeen: true });
                    return;
                }
                const drawingExportModal = document.getElementById("drawingExportModal");
                if (drawingExportModal && !drawingExportModal.hidden) {
                    closeDrawingExportModal();
                    return;
                }
                const autoWireModal = document.getElementById("autoWireModal");
                if (autoWireModal && !autoWireModal.hidden) {
                    closeAutoWireModal();
                    return;
                }
                const avionicsBrowserModal = document.getElementById("avionicsBrowserModal");
                if (avionicsBrowserModal && !avionicsBrowserModal.hidden) {
                    closeAvionicsBrowserModal();
                    return;
                }
                const projectSettingsModal = document.getElementById("projectSettingsModal");
                if (projectSettingsModal && !projectSettingsModal.hidden) {
                    closeProjectSettingsModal();
                    return;
                }
                const wgModal = document.getElementById("wireGroupModal");
                if (wgModal && !wgModal.hidden) {
                    closeWireGroupModal();
                    return;
                }
                const bulkModal = document.getElementById("bulkPinPasteModal");
                if (bulkModal && !bulkModal.hidden) {
                    closeBulkPinPasteModal();
                    return;
                }
                const guideModal = document.getElementById("guideModal");
                if (guideModal && !guideModal.hidden) {
                    closeGuideModal();
                    return;
                }
                const authModal = document.getElementById("authModal");
                if (authModal && !authModal.hidden) {
                    closeAuthModal();
                    return;
                }
                const projectsModal = document.getElementById("projectsModal");
                if (projectsModal && !projectsModal.hidden) {
                    closeProjectsModal();
                    return;
                }
                const shareModal = document.getElementById("shareProjectModal");
                if (shareModal && !shareModal.hidden) {
                    closeShareModal();
                    return;
                }
                const profileModal = document.getElementById("profileModal");
                if (profileModal && !profileModal.hidden) {
                    closeProfileModal();
                    return;
                }
                const newSheetModal = document.getElementById("newSheetModal");
                if (newSheetModal && !newSheetModal.hidden) {
                    closeNewSheetModal();
                    return;
                }
            }
            if (e.target && ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;
            if (e.key === "Escape") {
                if (state.pendingAutoConnect) {
                    cancelAutoConnectMode();
                    return;
                }
                const menu = document.getElementById("connContextMenu");
                if (menu && !menu.hidden) {
                    closeConnectorMenu();
                    return;
                }
                if (state.drag && state.drag.kind === "wire-click") {
                    state.drag = null;
                    renderOverlayLayer();
                    hud.hidden = true;
                    return;
                }
                if (state.componentsView.open) {
                    toggleComponentsView(false);
                    return;
                }
                if (
                    document.body.classList.contains("mobile-left-open") ||
                    document.body.classList.contains("mobile-right-open")
                ) {
                    closeMobileDrawers();
                    return;
                }
            }
            if (e.code === "Space") {
                spaceDown = true;
                svg.style.cursor = "grab";
            } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
                if (!canEdit()) return;
                e.preventDefault();
                if (e.shiftKey) redo();
                else undo();
            } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                if (!canEdit()) return;
                e.preventDefault();
                saveProjectToServer({ silent: false });
            } else if (e.key === "Delete" || e.key === "Backspace") {
                if (!canEdit()) return;
                deleteSelection();
            } else if (e.key.toLowerCase() === "v") setTool("select");
            else if (e.key.toLowerCase() === "h") setTool("pan");
            else if (e.key.toLowerCase() === "w") {
                if (!canEdit()) return;
                setTool("wire");
            } else if (e.key.toLowerCase() === "t") {
                if (!canEdit()) return;
                setTool("term");
            } else if (e.key.toLowerCase() === "l" && !e.metaKey && !e.ctrlKey && !e.altKey) {
                if (IS_READ_ONLY_VIEWER) return;
                setLockPositions(!state.lockPositions);
            }
        });

        document.addEventListener("keyup", (e) => {
            if (e.code === "Space") {
                spaceDown = false;
                svg.style.cursor = "";
            }
        });

        svg.addEventListener("wheel", (e) => {
            e.preventDefault();
            closeConnectorMenu();
            const rect = svg.getBoundingClientRect();
            const mx = e.clientX - rect.left;
            const my = e.clientY - rect.top;
            let rawDelta = e.deltaY;
            if (e.deltaMode === 1) rawDelta *= 16;
            else if (e.deltaMode === 2) rawDelta *= 100;
            const clampedDelta = Math.max(-80, Math.min(80, rawDelta));
            const sensitivity = e.ctrlKey ? 0.004 : 0.0018;
            const factor = Math.exp(-clampedDelta * sensitivity);
            const nextZoom = Math.max(0.18, Math.min(3.5, state.view.zoom * factor));
            const scaleChange = nextZoom / state.view.zoom;
            state.view.x = mx - (mx - state.view.x) * scaleChange;
            state.view.y = my - (my - state.view.y) * scaleChange;
            state.view.zoom = nextZoom;
            applyViewportTransform();
        }, { passive: false });

        // Prevent native iOS/iPadOS Safari page pinch gestures over the SVG canvas
        ["gesturestart", "gesturechange", "gestureend"].forEach((evtName) => {
            svg.addEventListener(evtName, (e) => e.preventDefault(), { passive: false });
        });

        const MIN_ZOOM = 0.18;
        const MAX_ZOOM = 3.5;
        const safeCapturePointer = (pointerId) => {
            try {
                if (typeof svg.setPointerCapture === "function") svg.setPointerCapture(pointerId);
            } catch (_) {}
        };

        const activeTouchPointers = new Map(); // pointerId -> { x, y }
        let pinchSession = null; // { startDist, startZoom, worldMidX, worldMidY }
        let longPressTimer = null;
        let longPressState = null; // { pointerId, startX, startY, target }
        let longPressTriggered = false;
        let lastEmptyTap = null; // { time, clientX, clientY }
        let transientHudTimer = null;

        const showTransientHud = (text, ms = 1100) => {
            if (!hud) return;
            if (transientHudTimer) clearTimeout(transientHudTimer);
            hud.textContent = text;
            hud.hidden = false;
            transientHudTimer = setTimeout(() => {
                transientHudTimer = null;
                if (!state.drag && !state.pendingAutoConnect) hud.hidden = true;
            }, ms);
        };

        const cancelLongPress = () => {
            if (longPressTimer) {
                clearTimeout(longPressTimer);
                longPressTimer = null;
            }
            longPressState = null;
        };

        const startPinchSessionFromActiveTouches = () => {
            const pts = Array.from(activeTouchPointers.values());
            if (pts.length < 2) return null;
            const rect = svg.getBoundingClientRect();
            const p1 = pts[0];
            const p2 = pts[1];
            const midX = (p1.x + p2.x) / 2 - rect.left;
            const midY = (p1.y + p2.y) / 2 - rect.top;
            const dist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y));
            pinchSession = {
                startDist: dist,
                startZoom: state.view.zoom,
                worldMidX: (midX - state.view.x) / state.view.zoom,
                worldMidY: (midY - state.view.y) / state.view.zoom,
            };
            return pinchSession;
        };

        const abortActiveDragForPinch = (page) => {
            const drag = state.drag;
            if (!drag) return;
            state.drag = null;
            if (drag.kind === "wire-draw" || drag.kind === "wire-click") {
                renderOverlayLayer();
                hud.hidden = true;
                return;
            }
            if (!page) return;
            let restored = false;
            if (drag.kind === "group-move" && drag.moved) {
                for (const entry of drag.boxes || []) {
                    entry.item.x = entry.origX;
                    entry.item.y = entry.origY;
                }
                for (const entry of drag.terms || []) {
                    entry.item.x = entry.origX;
                    entry.item.y = entry.origY;
                }
                restored = true;
            } else if (drag.kind === "freeform-conn" && drag.moved && drag.conn) {
                drag.conn.rx = drag.origRx;
                drag.conn.ry = drag.origRy;
                restored = true;
            } else if (drag.kind === "resize" && drag.box) {
                drag.box.width = drag.startW;
                drag.box.height = drag.startH;
                restored = true;
            } else if ((drag.kind === "term" || drag.kind === "note" || drag.kind === "wire-seg" || drag.kind === "wire-group" || drag.kind === "waypoint") && drag.moved) {
                // Restore cleanly from the undo snapshot that was pushed when this drag began
                if (state.undoStack.length > 0) {
                    const prev = JSON.parse(state.undoStack.pop());
                    state.project = prev.project;
                    state.activePageId = prev.activePageId;
                    updateUndoButtons();
                    renderAll();
                    return;
                }
            }
            if (restored) {
                if (state.undoStack.length > 0) {
                    state.undoStack.pop();
                    updateUndoButtons();
                }
                renderAll();
            }
        };

        const openContextMenuForTarget = (targetEl, clientX, clientY) => {
            if (!canEdit() || !targetEl) return false;
            const wpIdxStr = targetEl.getAttribute ? targetEl.getAttribute("data-wp-idx") : null;
            if (wpIdxStr !== null) {
                closeConnectorMenu();
                const page = activePage();
                const wire = page?.wires.find((w) => w.id === targetEl.getAttribute("data-wire-id"));
                if (wire && Array.isArray(wire.waypoints)) {
                    pushUndo();
                    syncWireWaypointsToCleanPts(page, wire);
                    const idx = parseInt(wpIdxStr, 10);
                    if (idx >= 0 && idx < wire.waypoints.length) {
                        wire.waypoints.splice(idx, 1);
                        syncWireWaypointsToCleanPts(page, wire);
                    }
                    renderAll();
                    return true;
                }
                return false;
            }

            const connTarget = targetEl.closest ? targetEl.closest("[data-conn-id]") : null;
            if (connTarget) {
                const connId = connTarget.getAttribute("data-conn-id");
                const boxId = connTarget.getAttribute("data-conn-box-id") || connTarget.getAttribute("data-box-id");
                const page = activePage();
                const box = page?.boxes.find((b) => b.id === boxId);
                const conn = box?.connectors.find((c) => c.id === connId);
                if (page && box && conn) {
                    const autoConnectSource = resolveAutoConnectSource(page, conn.id);
                    state.drag = null;
                    state.selection = { type: "box", id: box.id };
                    state.multiSelectedIds.clear();
                    state.expandedConnectorId = conn.id;
                    state.selectedConnector = { boxId: box.id, connId: conn.id };
                    renderAll();
                    openConnectorMenu(page, box, conn, clientX, clientY, autoConnectSource);
                    return true;
                }
            }

            const wgTarget = targetEl.closest ? targetEl.closest("[data-wire-group-id]") : null;
            if (wgTarget) {
                const gid = wgTarget.getAttribute("data-wire-group-id");
                const page = activePage();
                const grp = (page?.wireGroups || []).find((g) => g.id === gid);
                if (page && grp) {
                    state.drag = null;
                    state.selection = { type: "wireGroup", id: grp.id };
                    state.multiSelectedIds.clear();
                    renderAll();
                    openWireGroupMenu(page, grp, clientX, clientY);
                    return true;
                }
            }

            const wireTarget = targetEl.closest ? targetEl.closest("[data-wire-id]") : null;
            if (wireTarget) {
                const wid = wireTarget.getAttribute("data-wire-id");
                const page = activePage();
                const wire = (page?.wires || []).find((w) => w.id === wid);
                if (page && wire) {
                    state.drag = null;
                    const keepMulti =
                        state.selection &&
                        state.selection.type === "wire" &&
                        (state.selection.id === wid || state.multiSelectedIds.has(wid));
                    if (!keepMulti) {
                        state.selection = { type: "wire", id: wid };
                        state.multiSelectedIds.clear();
                        renderAll();
                    }
                    openWireMenu(page, wire, clientX, clientY);
                    return true;
                }
            }

            const noteTarget = targetEl.closest ? targetEl.closest("[data-note-id]") : null;
            if (noteTarget) {
                const nid = noteTarget.getAttribute("data-note-id");
                const page = activePage();
                const note = (page?.notes || []).find((n) => n.id === nid);
                if (page && note) {
                    state.drag = null;
                    state.selection = { type: "note", id: note.id };
                    state.multiSelectedIds.clear();
                    renderAll();
                    openNoteMenu(page, note, clientX, clientY);
                    return true;
                }
            }

            const boxTarget = targetEl.closest ? targetEl.closest("[data-box-id], [data-pins-box-id]") : null;
            if (boxTarget) {
                const bid = boxTarget.getAttribute("data-box-id") || boxTarget.getAttribute("data-pins-box-id");
                const page = activePage();
                const box = (page?.boxes || []).find((b) => b.id === bid);
                if (page && box) {
                    state.drag = null;
                    state.selection = { type: "box", id: box.id };
                    state.selectedConnector = null;
                    state.multiSelectedIds.clear();
                    renderAll();
                    openBoxMenu(page, box, clientX, clientY);
                    return true;
                }
            }
            return false;
        };

        // Right-click waypoint handle to delete bend, or connector/wire/group/note to open quick-edit menu
        svg.addEventListener("contextmenu", (e) => {
            if (!canEdit()) return;
            if (openContextMenuForTarget(e.target, e.clientX, e.clientY)) {
                e.preventDefault();
                return;
            }
            closeConnectorMenu();
        });

        let lastBoxClick = null; // { pageId, boxId, time, clientX, clientY }

        svg.addEventListener("pointerdown", (e) => {
            closeConnectorMenu();
            const prevBoxClick = lastBoxClick;
            lastBoxClick = null;
            const page = activePage();
            if (!page) return;
            setHoveredWire(page, null);

            if (e.pointerType === "touch") {
                activeTouchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
                if (activeTouchPointers.size >= 2) {
                    cancelLongPress();
                    longPressTriggered = false;
                    lastEmptyTap = null;
                    abortActiveDragForPinch(page);
                    startPinchSessionFromActiveTouches();
                    safeCapturePointer(e.pointerId);
                    return;
                }
                longPressTriggered = false;
                if (canEdit()) {
                    const t = e.target;
                    const isCtxTarget = Boolean(
                        (t.getAttribute && t.getAttribute("data-wp-idx") !== null) ||
                        (t.closest && (
                            t.closest("[data-conn-id]") ||
                            t.closest("[data-wire-group-id]") ||
                            t.closest("[data-wire-id]") ||
                            t.closest("[data-note-id]")
                        ))
                    );
                    if (isCtxTarget) {
                        cancelLongPress();
                        longPressState = {
                            pointerId: e.pointerId,
                            startX: e.clientX,
                            startY: e.clientY,
                            target: t,
                        };
                        longPressTimer = setTimeout(() => {
                            const lp = longPressState;
                            longPressTimer = null;
                            longPressState = null;
                            if (!lp || pinchSession || activeTouchPointers.size !== 1) return;
                            abortActiveDragForPinch(activePage());
                            if (openContextMenuForTarget(lp.target, lp.startX, lp.startY)) {
                                longPressTriggered = true;
                                lastEmptyTap = null;
                            }
                        }, 500);
                    }
                }
            }

            if (e.button === 2 || (e.button === 0 && e.ctrlKey)) return;
            const target = e.target;
            const worldPt = screenToWorld(e.clientX, e.clientY);

            // If a click-to-wire session is active, finish it on click
            if (state.drag && state.drag.kind === "wire-click" && e.button === 0) {
                const drag = state.drag;
                updateWirePreview(page, drag, worldPt);
                state.drag = null;
                renderOverlayLayer();
                hud.hidden = true;
                let toEp = drag.snapEp;
                if (!toEp) {
                    const term = {
                        id: uid("term"),
                        kind: "external",
                        label: "External",
                        x: snap(worldPt.x),
                        y: snap(worldPt.y),
                    };
                    page.terminations.push(term);
                    toEp = { type: "termination", terminationId: term.id };
                }
                createWireAndSelect(page, drag.fromEp, toEp);
                return;
            }

            // If Auto-Connect target picking is active, connect to clicked connector (or cancel)
            if (state.pendingAutoConnect && e.button === 0) {
                const pendingSrc = resolveAutoConnectSource(page, null);
                const connTarget = target.closest ? target.closest("[data-conn-id]") : null;
                let dstBox = null;
                let dstConn = null;
                if (connTarget) {
                    const cid = connTarget.getAttribute("data-conn-id");
                    const bid = connTarget.getAttribute("data-conn-box-id") || connTarget.getAttribute("data-box-id");
                    dstBox = page.boxes.find((b) => b.id === bid);
                    dstConn = dstBox?.connectors.find((c) => c.id === cid) || null;
                } else {
                    const boxTarget = target.closest ? target.closest("[data-box-id]") : null;
                    if (boxTarget) {
                        const bx = page.boxes.find((b) => b.id === boxTarget.getAttribute("data-box-id"));
                        if (bx && (bx.connectors || []).length === 1) {
                            dstBox = bx;
                            dstConn = bx.connectors[0];
                        }
                    }
                }
                if (pendingSrc && dstBox && dstConn && dstConn.id !== pendingSrc.conn.id) {
                    autoConnectConnectors(page, pendingSrc.box, pendingSrc.conn, dstBox, dstConn);
                } else {
                    cancelAutoConnectMode();
                }
                return;
            }

            if (e.button === 1 || spaceDown || state.tool === "pan") {
                state.drag = {
                    kind: "pan",
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    origViewX: state.view.x,
                    origViewY: state.view.y,
                };
                safeCapturePointer(e.pointerId);
                return;
            }

            if (state.tool === "term" && canEdit()) {
                pushUndo();
                const term = {
                    id: uid("term"),
                    kind: state.pendingTermKind || "gnd",
                    label: state.pendingTermKind === "gnd" ? "GND" : state.pendingTermKind.toUpperCase(),
                    x: snap(worldPt.x),
                    y: snap(worldPt.y),
                };
                page.terminations.push(term);
                state.selection = { type: "term", id: term.id };
                setTool("select");
                renderAll();
                return;
            }

            // Pin interaction -> drag OR click-to-wire
            const pinAttr = target.getAttribute("data-pin-id");
            if (pinAttr && canEdit()) {
                const boxId = target.getAttribute("data-box-id");
                const connId = target.getAttribute("data-conn-id");
                const ep = { type: "pin", boxId, connectorId: connId, pinId: pinAttr };
                const pos = state.pinPositions.get(pinKey(boxId, connId, pinAttr));
                if (pos) {
                    state.drag = {
                        kind: "wire-draw",
                        fromEp: ep,
                        startPt: pos,
                        snapEp: null,
                        startClientX: e.clientX,
                        startClientY: e.clientY,
                        isTouch: e.pointerType === "touch",
                    };
                    safeCapturePointer(e.pointerId);
                    return;
                }
            }

            // Waypoint drag
            const wpIdxStr = target.getAttribute("data-wp-idx");
            if (wpIdxStr !== null && canEdit() && e.button === 0) {
                const wireId = target.getAttribute("data-wire-id");
                const wire = page.wires.find((w) => w.id === wireId);
                if (wire) {
                    const geom = computeWireGeometry(page, wire);
                    const cleanPts = geom && geom.cleanPts ? geom.cleanPts : [];
                    const idx = parseInt(wpIdxStr, 10);
                    const baseCorners = cleanPts.length > 2
                        ? cleanPts.slice(1, -1).map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }))
                        : [];
                    if (idx >= 0 && idx < baseCorners.length) {
                        const prevPt = cleanPts[idx];
                        const currPt = cleanPts[idx + 1];
                        const nextPt = cleanPts[idx + 2];
                        pushUndo();
                        state.drag = {
                            kind: "waypoint",
                            wire,
                            idx,
                            baseCorners,
                            prevIsHoriz: Math.abs(prevPt.y - currPt.y) < 0.5 && Math.abs(prevPt.x - currPt.x) >= 0.5,
                            prevIsVert: Math.abs(prevPt.x - currPt.x) < 0.5 && Math.abs(prevPt.y - currPt.y) >= 0.5,
                            nextIsHoriz: Math.abs(nextPt.y - currPt.y) < 0.5 && Math.abs(nextPt.x - currPt.x) >= 0.5,
                            nextIsVert: Math.abs(nextPt.x - currPt.x) < 0.5 && Math.abs(nextPt.y - currPt.y) >= 0.5,
                        };
                        safeCapturePointer(e.pointerId);
                        return;
                    }
                }
            }

            // Resize handle
            const resizeBoxId = target.getAttribute("data-resize-box");
            if (resizeBoxId && canEdit() && !state.lockPositions) {
                const box = page.boxes.find((b) => b.id === resizeBoxId);
                if (box) {
                    pushUndo();
                    state.drag = { kind: "resize", box, startW: box.width, startH: box.height, startPt: worldPt };
                    safeCapturePointer(e.pointerId);
                    return;
                }
            }

            // Wire group ring click or drag
            const wgEl = target.closest ? target.closest("[data-wire-group-id]") : null;
            if (wgEl) {
                const gid = wgEl.getAttribute("data-wire-group-id");
                const grp = (page.wireGroups || []).find((g) => g.id === gid);
                if (grp) {
                    state.selection = { type: "wireGroup", id: grp.id };
                    state.multiSelectedIds.clear();
                    if (canEdit() && e.button === 0) {
                        state.drag = {
                            kind: "wire-group",
                            group: grp,
                            startClientX: e.clientX,
                            startClientY: e.clientY,
                            moved: false,
                        };
                        safeCapturePointer(e.pointerId);
                    }
                    renderAll();
                    return;
                }
            }

            // Segment slide handle drag
            const segWireId = target.getAttribute("data-seg-wire-id");
            if (segWireId && canEdit() && e.button === 0) {
                const wire = page.wires.find((w) => w.id === segWireId);
                if (wire) {
                    const alreadySoleSelected =
                        state.selection &&
                        state.selection.type === "wire" &&
                        state.selection.id === wire.id &&
                        state.multiSelectedIds.size === 0;
                    const geom = computeWireGeometry(page, wire);
                    state.selection = { type: "wire", id: wire.id };
                    state.multiSelectedIds.clear();
                    state.drag = {
                        kind: "wire-seg",
                        wire,
                        segIdx: parseInt(target.getAttribute("data-seg-idx"), 10),
                        isVertical: target.getAttribute("data-seg-vertical") === "1",
                        geom,
                        startClientX: e.clientX,
                        startClientY: e.clientY,
                        moved: false,
                        mode: null,
                        wpIndices: null,
                    };
                    safeCapturePointer(e.pointerId);
                    if (!alreadySoleSelected) renderAll();
                    return;
                }
            }

            // Wire click (with Shift+Click multi-select) or direct wire-segment drag
            const wireId = target.getAttribute("data-wire-id");
            if (wireId) {
                const wire = page.wires.find((w) => w.id === wireId);
                if (e.shiftKey && state.selection && state.selection.type === "wire") {
                    if (wireId === state.selection.id) {
                        if (state.multiSelectedIds.size > 0) {
                            const nextPrimary = Array.from(state.multiSelectedIds)[0];
                            state.multiSelectedIds.delete(nextPrimary);
                            state.selection = { type: "wire", id: nextPrimary };
                        }
                    } else if (state.multiSelectedIds.has(wireId)) {
                        state.multiSelectedIds.delete(wireId);
                    } else {
                        state.multiSelectedIds.add(wireId);
                    }
                    renderAll();
                    return;
                }
                const alreadySoleSelected =
                    state.selection &&
                    state.selection.type === "wire" &&
                    state.selection.id === wireId &&
                    state.multiSelectedIds.size === 0;
                state.selection = { type: "wire", id: wireId };
                state.multiSelectedIds.clear();
                if (
                    wire &&
                    target.classList.contains("cad-wire-hit") &&
                    canEdit() &&
                    e.button === 0 &&
                    state.tool === "select"
                ) {
                    const geom = computeWireGeometry(page, wire);
                    const seg = geom && geom.cleanPts ? findClosestWireSegment(geom.cleanPts, worldPt) : null;
                    if (seg) {
                        state.drag = {
                            kind: "wire-seg",
                            wire,
                            segIdx: seg.segIdx,
                            isVertical: seg.isVertical,
                            geom,
                            startClientX: e.clientX,
                            startClientY: e.clientY,
                            moved: false,
                            mode: null,
                            wpIndices: null,
                        };
                        safeCapturePointer(e.pointerId);
                    }
                }
                if (!alreadySoleSelected) renderAll();
                return;
            }

            // Termination drag or wire start
            const termEl = target.closest ? target.closest("[data-term-id]") : null;
            if (termEl) {
                const tid = termEl.getAttribute("data-term-id");
                const term = page.terminations.find((t) => t.id === tid);
                if (term) {
                    if (state.tool === "wire" && canEdit()) {
                        state.drag = {
                            kind: "wire-draw",
                            fromEp: { type: "termination", terminationId: tid },
                            startPt: { x: term.x, y: term.y },
                            snapEp: null,
                            startClientX: e.clientX,
                            startClientY: e.clientY,
                        };
                        safeCapturePointer(e.pointerId);
                        return;
                    }
                    if (e.shiftKey && state.selection) {
                        if (state.multiSelectedIds.has(tid)) state.multiSelectedIds.delete(tid);
                        else state.multiSelectedIds.add(tid);
                        renderAll();
                        return;
                    }
                    if (state.lockPositions && e.button === 0) {
                        state.drag = {
                            kind: "pan",
                            startClientX: e.clientX,
                            startClientY: e.clientY,
                            origViewX: state.view.x,
                            origViewY: state.view.y,
                            clearOnClick: false,
                            moved: false,
                            pendingTermClick: { tid },
                        };
                        safeCapturePointer(e.pointerId);
                        return;
                    }
                    state.selection = { type: "term", id: tid };
                    state.multiSelectedIds.clear();
                    if (canEdit()) {
                        pushUndo();
                        state.drag = { kind: "term", term, offsetX: worldPt.x - term.x, offsetY: worldPt.y - term.y, moved: false };
                        safeCapturePointer(e.pointerId);
                    }
                    renderAll();
                    return;
                }
            }

            // Box drag (supports Shift+Click multi-select & group drag)
            const boxEl = target.closest ? target.closest("[data-box-id]") : null;
            if (boxEl) {
                const bid = boxEl.getAttribute("data-box-id");
                const box = page.boxes.find((b) => b.id === bid);
                if (box) {
                    if (e.shiftKey && state.selection) {
                        if (state.multiSelectedIds.has(bid)) state.multiSelectedIds.delete(bid);
                        else state.multiSelectedIds.add(bid);
                        renderAll();
                        return;
                    }
                    const clickedConnId = target.getAttribute("data-conn-id");
                    const canBoxDblClick = !e.shiftKey && e.button === 0 && !clickedConnId && state.tool === "select";
                    if (state.lockPositions && e.button === 0) {
                        state.drag = {
                            kind: "pan",
                            startClientX: e.clientX,
                            startClientY: e.clientY,
                            origViewX: state.view.x,
                            origViewY: state.view.y,
                            clearOnClick: false,
                            moved: false,
                            pendingBoxClick: {
                                box,
                                bid,
                                clickedConnId,
                                canBoxDblClick,
                                prevBoxClick,
                            },
                        };
                        safeCapturePointer(e.pointerId);
                        return;
                    }
                    const prevSelConnId = state.selectedConnector && state.selectedConnector.boxId === bid ? state.selectedConnector.connId : null;
                    const prevExpandedConnId = state.expandedConnectorId;
                    const alreadySoleSelected =
                        state.selection &&
                        state.selection.type === "box" &&
                        state.selection.id === bid &&
                        state.multiSelectedIds.size === 0;
                    if (!state.multiSelectedIds.has(bid)) {
                        state.multiSelectedIds.clear();
                    }
                    state.selection = { type: "box", id: bid };
                    if (clickedConnId) {
                        state.expandedConnectorId = clickedConnId;
                        state.selectedConnector = { boxId: bid, connId: clickedConnId };
                    } else if ((box.connectors || []).length === 1) {
                        state.selectedConnector = { boxId: bid, connId: box.connectors[0].id };
                    } else {
                        state.selectedConnector = null;
                    }
                    const nextSelConnId = state.selectedConnector && state.selectedConnector.boxId === bid ? state.selectedConnector.connId : null;
                    const selectionUnchanged =
                        alreadySoleSelected &&
                        nextSelConnId === prevSelConnId &&
                        state.expandedConnectorId === prevExpandedConnId;

                    if (isFreeformBox(box) && !isFreeformConnectorsLocked(box) && clickedConnId && !e.shiftKey && canEdit()) {
                        const clickedConn = (box.connectors || []).find((c) => c.id === clickedConnId);
                        if (clickedConn) {
                            state.drag = {
                                kind: "freeform-conn",
                                box,
                                conn: clickedConn,
                                origRx: Number.isFinite(clickedConn.rx) ? clickedConn.rx : FREEFORM_PAD_X,
                                origRy: Number.isFinite(clickedConn.ry) ? clickedConn.ry : FREEFORM_PAD_TOP,
                                startWorld: worldPt,
                                startClientX: e.clientX,
                                startClientY: e.clientY,
                                moved: false,
                            };
                            safeCapturePointer(e.pointerId);
                            if (!selectionUnchanged) renderAll();
                            requestAnimationFrame(() => scrollInspectorToConnector(clickedConnId));
                            return;
                        }
                    }

                    const movingIds = new Set([bid, ...state.multiSelectedIds]);
                    const movingBoxes = page.boxes.filter((b) => movingIds.has(b.id));
                    const movingTerms = page.terminations.filter((t) => movingIds.has(t.id));

                    if (canEdit()) {
                        state.drag = {
                            kind: "group-move",
                            primaryBox: box,
                            movingIds,
                            boxes: movingBoxes.map((b) => ({ item: b, origX: b.x, origY: b.y })),
                            terms: movingTerms.map((t) => ({ item: t, origX: t.x, origY: t.y })),
                            startWorld: worldPt,
                            startClientX: e.clientX,
                            startClientY: e.clientY,
                            clickBoxId: canBoxDblClick ? box.id : null,
                            prevBoxClick: canBoxDblClick ? prevBoxClick : null,
                            moved: false,
                        };
                        safeCapturePointer(e.pointerId);
                    } else if (canBoxDblClick) {
                        state.drag = {
                            kind: "box-click",
                            primaryBox: box,
                            clickBoxId: box.id,
                            startClientX: e.clientX,
                            startClientY: e.clientY,
                            prevBoxClick,
                            moved: false,
                        };
                    }
                    if (!selectionUnchanged) renderAll();
                    if (clickedConnId) {
                        requestAnimationFrame(() => scrollInspectorToConnector(clickedConnId));
                    }
                    return;
                }
            }

            // Text note click / drag
            const noteEl = target.closest ? target.closest("[data-note-id]") : null;
            if (noteEl) {
                const nid = noteEl.getAttribute("data-note-id");
                const note = (page.notes || []).find((n) => n.id === nid);
                if (note) {
                    if (state.lockPositions && e.button === 0) {
                        state.drag = {
                            kind: "pan",
                            startClientX: e.clientX,
                            startClientY: e.clientY,
                            origViewX: state.view.x,
                            origViewY: state.view.y,
                            clearOnClick: false,
                            moved: false,
                            pendingNoteClick: { nid: note.id },
                        };
                        safeCapturePointer(e.pointerId);
                        return;
                    }
                    state.selection = { type: "note", id: note.id };
                    state.multiSelectedIds.clear();
                    if (canEdit()) {
                        state.drag = {
                            kind: "note",
                            note,
                            offsetX: worldPt.x - note.x,
                            offsetY: worldPt.y - note.y,
                            moved: false,
                        };
                        safeCapturePointer(e.pointerId);
                    }
                    renderAll();
                    return;
                }
            }

            // Empty canvas click/drag -> pan immediately; clear selection on release only if not dragged
            state.drag = {
                kind: "pan",
                startClientX: e.clientX,
                startClientY: e.clientY,
                origViewX: state.view.x,
                origViewY: state.view.y,
                clearOnClick: true,
                moved: false,
                isTouch: e.pointerType === "touch",
            };
            safeCapturePointer(e.pointerId);
        });

        svg.addEventListener("pointermove", (e) => {
            const page = activePage();
            if (!page) return;

            if (e.pointerType === "touch" && activeTouchPointers.has(e.pointerId)) {
                activeTouchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
                if (
                    longPressState &&
                    longPressState.pointerId === e.pointerId &&
                    Math.hypot(e.clientX - longPressState.startX, e.clientY - longPressState.startY) > 10
                ) {
                    cancelLongPress();
                }
                if (pinchSession && activeTouchPointers.size >= 2) {
                    const pts = Array.from(activeTouchPointers.values());
                    const rect = svg.getBoundingClientRect();
                    const p1 = pts[0];
                    const p2 = pts[1];
                    const midX = (p1.x + p2.x) / 2 - rect.left;
                    const midY = (p1.y + p2.y) / 2 - rect.top;
                    const dist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y));
                    const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, pinchSession.startZoom * (dist / pinchSession.startDist)));
                    state.view.zoom = nextZoom;
                    state.view.x = midX - pinchSession.worldMidX * nextZoom;
                    state.view.y = midY - pinchSession.worldMidY * nextZoom;
                    applyViewportTransform();
                    return;
                }
            }

            const worldPt = screenToWorld(e.clientX, e.clientY);

            if (!state.drag) {
                const pinId = e.target.getAttribute("data-pin-id");
                if (pinId) {
                    setHoveredWire(page, null);
                    const boxId = e.target.getAttribute("data-box-id");
                    const connId = e.target.getAttribute("data-conn-id");
                    const key = pinKey(boxId, connId, pinId);
                    const info = state.pinPositions.get(key);
                    if (info) {
                        const colorSummary = formatPinColorSummary(info.pin);
                        const pinColor = normalizeHexColor(info.pin.color);
                        const pinStripe = pinColor ? normalizeHexColor(info.pin.stripeColor) : "";
                        const baseText = `${info.box.label} · ${info.conn.label} · Pin ${info.pin.number}${info.pin.label ? " — " + info.pin.label : ""}${info.pin.awg ? " (" + info.pin.awg + " AWG)" : ""}`;
                        if (pinColor && colorSummary) {
                            hud.replaceChildren(
                                document.createTextNode(`${baseText} · `),
                                domEl("span", {
                                    className: "cad-hud-swatch",
                                    style: { background: makeColorSwatchBackground(pinColor, pinStripe) },
                                }),
                                document.createTextNode(colorSummary)
                            );
                        } else {
                            hud.textContent = `${baseText}${colorSummary ? " · " + colorSummary : ""}`;
                        }
                        hud.hidden = false;
                        highlightPinWires(page, key);
                    }
                    return;
                }
                const hoveredGroupEl = e.target.getAttribute("data-wire-group-id") ? e.target : (e.target.closest ? e.target.closest("[data-wire-group-id]") : null);
                const hoverGid = hoveredGroupEl ? hoveredGroupEl.getAttribute("data-wire-group-id") : null;
                if (hoverGid) {
                    setHoveredWire(page, null);
                    highlightPinWires(page, null);
                    const grp = (page.wireGroups || []).find((g) => g.id === hoverGid);
                    if (grp) {
                        hud.textContent = `${grp.shielded ? "🛡️ " : "🔗 "}${formatWireGroupDefaultName(grp)} · ${grp.wireIds.length} conductors (drag ring to slide, right-click for options)`;
                        hud.hidden = false;
                        return;
                    }
                }
                const hoveredWireEl = e.target.getAttribute("data-wire-id") ? e.target : (e.target.closest ? e.target.closest("[data-wire-id]") : null);
                const wireId = hoveredWireEl ? hoveredWireEl.getAttribute("data-wire-id") : null;
                if (wireId) {
                    if (state.hoveredWireId !== wireId) {
                        highlightPinWires(page, null);
                        setHoveredWire(page, wireId);
                    }
                    const dom = state.wireDomMap.get(wireId);
                    if (dom) {
                        const grp = getWireGroupForWire(page, wireId);
                        const grpSuffix = grp ? ` · ${grp.shielded ? "🛡️ " : "🔗 "}${formatWireGroupDefaultName(grp)}` : "";
                        hud.textContent = `${dom.detailText ? `${dom.fullText} — ${dom.detailText}` : dom.fullText}${grpSuffix}`;
                        hud.hidden = false;
                    }
                    return;
                }
                setHoveredWire(page, null);
                highlightPinWires(page, null);
                if (state.pendingAutoConnect) {
                    const src = resolveAutoConnectSource(page, null);
                    if (src) {
                        hud.textContent = `⚡ Auto-Connect from ${src.box.label} · ${src.conn.label || "Connector"}: click target connector (Esc to cancel)`;
                        hud.hidden = false;
                        return;
                    }
                }
                hud.hidden = true;
                return;
            }

            if (state.drag.kind === "pan") {
                const dx = e.clientX - state.drag.startClientX;
                const dy = e.clientY - state.drag.startClientY;
                if (!state.drag.moved && Math.hypot(dx, dy) >= 4) {
                    state.drag.moved = true;
                }
                state.view.x = state.drag.origViewX + dx;
                state.view.y = state.drag.origViewY + dy;
                applyViewportTransform();
            } else if (state.drag.kind === "group-move") {
                const rawDx = worldPt.x - state.drag.startWorld.x;
                const rawDy = worldPt.y - state.drag.startWorld.y;
                const lead = state.drag.boxes[0];
                const snappedX = snap(lead.origX + rawDx);
                const snappedY = snap(lead.origY + rawDy);
                const totalDx = snappedX - lead.origX;
                const totalDy = snappedY - lead.origY;

                if (totalDx !== 0 || totalDy !== 0) {
                    if (!state.drag.moved) {
                        pushUndo();
                        state.drag.moved = true;
                    }
                    for (const entry of state.drag.boxes) {
                        entry.item.x = entry.origX + totalDx;
                        entry.item.y = entry.origY + totalDy;
                        const domBox = state.boxDomMap.get(entry.item.id);
                        const domPins = state.pinBoxDomMap.get(entry.item.id);
                        const tf = `translate(${totalDx}, ${totalDy})`;
                        if (domBox) domBox.setAttribute("transform", tf);
                        if (domPins) domPins.setAttribute("transform", tf);
                    }
                    for (const entry of state.drag.terms) {
                        entry.item.x = entry.origX + totalDx;
                        entry.item.y = entry.origY + totalDy;
                        const domTerm = state.termDomMap.get(entry.item.id);
                        if (domTerm) domTerm.setAttribute("transform", `translate(${entry.item.x}, ${entry.item.y})`);
                    }
                    const moving = state.drag.movingIds;
                    updateConnectedWiresFast(
                        page,
                        (w) =>
                            (w.from.type === "pin" && moving.has(w.from.boxId)) ||
                            (w.to.type === "pin" && moving.has(w.to.boxId)) ||
                            (w.from.type === "termination" && moving.has(w.from.terminationId)) ||
                            (w.to.type === "termination" && moving.has(w.to.terminationId))
                    );
                }
            } else if (state.drag.kind === "term") {
                const term = state.drag.term;
                term.x = snap(worldPt.x - state.drag.offsetX);
                term.y = snap(worldPt.y - state.drag.offsetY);
                state.drag.moved = true;
                const domTerm = state.termDomMap.get(term.id);
                if (domTerm) domTerm.setAttribute("transform", `translate(${term.x}, ${term.y})`);
                updateConnectedWiresFast(
                    page,
                    (w) =>
                        (w.from.type === "termination" && w.from.terminationId === term.id) ||
                        (w.to.type === "termination" && w.to.terminationId === term.id)
                );
            } else if (state.drag.kind === "resize") {
                const box = state.drag.box;
                box.width = Math.max(100, snap(state.drag.startW + (worldPt.x - state.drag.startPt.x)));
                box.height = Math.max(70, snap(state.drag.startH + (worldPt.y - state.drag.startPt.y)));
                ensureBoxFitsConnectors(box);
                renderBoxesLayer(page);
                renderPinsLayer(page);
                updateConnectedWiresFast(
                    page,
                    (w) =>
                        (w.from.type === "pin" && w.from.boxId === box.id) ||
                        (w.to.type === "pin" && w.to.boxId === box.id)
                );
            } else if (state.drag.kind === "freeform-conn") {
                const drag = state.drag;
                if (!drag.moved && Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) < 3) {
                    return;
                }
                const { box, conn } = drag;
                const dims = measureConnector(conn);
                const bounds = getFreeformConnBounds(box, conn, dims);
                const rawRx = drag.origRx + (worldPt.x - drag.startWorld.x);
                const rawRy = drag.origRy + (worldPt.y - drag.startWorld.y);
                const nextRx = Math.max(bounds.minRx, Math.min(bounds.maxRx, snap(rawRx)));
                const nextRy = Math.max(bounds.minRy, Math.min(bounds.maxRy, snap(rawRy)));
                if (!drag.moved) {
                    pushUndo();
                    drag.moved = true;
                }
                if (nextRx !== conn.rx || nextRy !== conn.ry) {
                    conn.rx = nextRx;
                    conn.ry = nextRy;
                    renderBoxesLayer(page);
                    renderPinsLayer(page);
                    updateConnectedWiresFast(
                        page,
                        (w) =>
                            (w.from.type === "pin" && w.from.boxId === box.id && w.from.connectorId === conn.id) ||
                            (w.to.type === "pin" && w.to.boxId === box.id && w.to.connectorId === conn.id)
                    );
                }
                hud.textContent = `${box.label} · ${conn.label || "Connector"} — X: ${Math.round(conn.rx)}, Y: ${Math.round(conn.ry)}`;
                hud.hidden = false;
            } else if (state.drag.kind === "wire-seg") {
                const drag = state.drag;
                if (!drag.moved && Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) < 4) {
                    return;
                }
                const { wire, geom } = drag;
                if (!drag.moved) {
                    pushUndo();
                    drag.moved = true;
                    drag.boxRects = computeBoxLabelRects(page);
                    setHoveredWire(page, null);
                    const a = resolveEndpointGeom(page, wire.from);
                    const b = resolveEndpointGeom(page, wire.to);
                    const cleanPts = geom && geom.cleanPts ? geom.cleanPts : [];
                    const effA = resolveEffectiveSide(a, b, false);
                    const effB = resolveEffectiveSide(b, a, false);
                    const horizA = effA === "left" || effA === "right";
                    const horizB = effB === "left" || effB === "right";
                    const isMidTrunk =
                        !state.wireAutoRoutePts.has(wire.id) &&
                        (!wire.waypoints || wire.waypoints.length === 0) &&
                        a && b &&
                        horizA === horizB &&
                        ((horizA && drag.isVertical) || (!horizA && !drag.isVertical)) &&
                        drag.segIdx > 0 &&
                        drag.segIdx < cleanPts.length - 2;
                    if (isMidTrunk) {
                        drag.mode = "midCoord";
                    } else {
                        drag.mode = "waypoints";
                        const wps = cleanPts.slice(1, -1).map((p) => ({ x: p.x, y: p.y }));
                        let i0 = drag.segIdx - 1;
                        let i1 = drag.segIdx;
                        if (drag.segIdx === 0 && a) {
                            wps.unshift({ x: a.x, y: a.y });
                            i0 = 0;
                            i1 = 1;
                        }
                        if (drag.segIdx === cleanPts.length - 2 && b) {
                            wps.push({ x: b.x, y: b.y });
                            if (drag.segIdx === 0) {
                                i0 = 0;
                                i1 = wps.length - 1;
                            } else {
                                i0 = wps.length - 2;
                                i1 = wps.length - 1;
                            }
                        }
                        wire.midCoord = null;
                        wire.waypoints = wps;
                        drag.wpIndices = [i0, i1];
                    }
                }
                const coord = drag.isVertical ? snap(worldPt.x) : snap(worldPt.y);
                if (drag.lastCoord === coord) return;
                drag.lastCoord = coord;
                if (drag.mode === "midCoord") {
                    wire.midCoord = coord;
                } else if (drag.mode === "waypoints" && drag.wpIndices) {
                    for (const idx of drag.wpIndices) {
                        if (!wire.waypoints[idx]) continue;
                        if (drag.isVertical) wire.waypoints[idx].x = coord;
                        else wire.waypoints[idx].y = coord;
                    }
                }
                updateSingleWireFast(page, wire, drag.boxRects);
            } else if (state.drag.kind === "wire-group") {
                const drag = state.drag;
                if (!drag.moved && Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) < 3) {
                    return;
                }
                const nx = snap(worldPt.x);
                const ny = snap(worldPt.y);
                if (drag.group.anchor && drag.group.anchor.x === nx && drag.group.anchor.y === ny) {
                    return;
                }
                if (!drag.moved) {
                    pushUndo();
                    drag.moved = true;
                }
                drag.group.anchor = { x: nx, y: ny };
                renderWireGroupsLayer(page);
            } else if (state.drag.kind === "waypoint") {
                const drag = state.drag;
                const { wire, idx, baseCorners } = drag;
                const nx = snap(worldPt.x);
                const ny = snap(worldPt.y);
                if (drag.lastNx === nx && drag.lastNy === ny) return;
                if (!drag.boxRects) drag.boxRects = computeBoxLabelRects(page);
                drag.lastNx = nx;
                drag.lastNy = ny;
                const nextCorners = baseCorners.map((p) => ({ x: p.x, y: p.y }));
                nextCorners[idx] = { x: nx, y: ny };
                if (idx > 0) {
                    if (drag.prevIsHoriz) nextCorners[idx - 1].y = ny;
                    else if (drag.prevIsVert) nextCorners[idx - 1].x = nx;
                }
                if (idx < nextCorners.length - 1) {
                    if (drag.nextIsHoriz) nextCorners[idx + 1].y = ny;
                    else if (drag.nextIsVert) nextCorners[idx + 1].x = nx;
                }
                wire.midCoord = null;
                wire.waypoints = nextCorners;
                updateSingleWireFast(page, wire, drag.boxRects);
            } else if (state.drag.kind === "note") {
                const drag = state.drag;
                const note = drag.note;
                const nextX = snap(worldPt.x - drag.offsetX);
                const nextY = snap(worldPt.y - drag.offsetY);
                if (nextX !== note.x || nextY !== note.y) {
                    if (!drag.moved) {
                        pushUndo();
                        drag.moved = true;
                    }
                    note.x = nextX;
                    note.y = nextY;
                    const domNote = state.noteDomMap.get(note.id);
                    if (domNote) domNote.setAttribute("transform", `translate(${note.x}, ${note.y})`);
                }
            } else if (state.drag.kind === "wire-draw" || state.drag.kind === "wire-click") {
                updateWirePreview(page, state.drag, worldPt);
            }
        });

        const handleTouchPointerEnd = (e, isCancel) => {
            cancelLongPress();
            if (e.pointerType === "touch") {
                activeTouchPointers.delete(e.pointerId);
                if (pinchSession) {
                    if (activeTouchPointers.size >= 2) {
                        startPinchSessionFromActiveTouches();
                    } else if (activeTouchPointers.size === 1 && !isCancel) {
                        pinchSession = null;
                        const remaining = Array.from(activeTouchPointers.values())[0];
                        state.drag = {
                            kind: "pan",
                            startClientX: remaining.x,
                            startClientY: remaining.y,
                            origViewX: state.view.x,
                            origViewY: state.view.y,
                            clearOnClick: false,
                            moved: true,
                            isTouch: true,
                        };
                    } else {
                        pinchSession = null;
                        state.drag = null;
                    }
                    return true;
                }
                if (longPressTriggered) {
                    longPressTriggered = false;
                    state.drag = null;
                    return true;
                }
            }
            if (isCancel && state.drag) {
                abortActiveDragForPinch(activePage());
                return true;
            }
            return false;
        };

        svg.addEventListener("pointercancel", (e) => {
            handleTouchPointerEnd(e, true);
        });

        svg.addEventListener("pointerup", (e) => {
            if (handleTouchPointerEnd(e, false)) return;
            if (!state.drag) return;
            const page = activePage();
            const drag = state.drag;

            if (drag.kind === "wire-draw" && page) {
                const movedScreen = Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY);
                const tapThreshold = e.pointerType === "touch" ? 14 : 6;
                // If user clicked/tapped a pin in Wire mode without dragging, switch to click/tap-to-wire session!
                if (movedScreen < tapThreshold && state.tool === "wire") {
                    state.drag = { kind: "wire-click", fromEp: drag.fromEp, startPt: drag.startPt, snapEp: null, isTouch: e.pointerType === "touch" };
                    return;
                }
                state.drag = null;
                renderOverlayLayer();
                hud.hidden = true;
                const dist = drag.lastWorldPt ? Math.hypot(drag.lastWorldPt.x - drag.startPt.x, drag.lastWorldPt.y - drag.startPt.y) : 0;
                if (drag.snapEp || dist > 18) {
                    let toEp = drag.snapEp;
                    if (!toEp) {
                        const pt = drag.lastWorldPt || screenToWorld(e.clientX, e.clientY);
                        const term = {
                            id: uid("term"),
                            kind: "external",
                            label: "External",
                            x: snap(pt.x),
                            y: snap(pt.y),
                        };
                        page.terminations.push(term);
                        toEp = { type: "termination", terminationId: term.id };
                    }
                    createWireAndSelect(page, drag.fromEp, toEp);
                }
                return;
            }

            state.drag = null;
            if (drag.kind === "pan") {
                if (drag.moved) {
                    lastEmptyTap = null;
                }
                if (!drag.moved) {
                    if (drag.pendingBoxClick && page) {
                        const { box, bid, clickedConnId, canBoxDblClick, prevBoxClick } = drag.pendingBoxClick;
                        state.multiSelectedIds.clear();
                        state.selection = { type: "box", id: bid };
                        if (clickedConnId) {
                            state.expandedConnectorId = clickedConnId;
                            state.selectedConnector = { boxId: bid, connId: clickedConnId };
                        } else if ((box.connectors || []).length === 1) {
                            state.selectedConnector = { boxId: bid, connId: box.connectors[0].id };
                        } else {
                            state.selectedConnector = null;
                        }
                        renderAll();
                        if (clickedConnId) {
                            requestAnimationFrame(() => scrollInspectorToConnector(clickedConnId));
                        }
                        if (canBoxDblClick) {
                            const now = performance.now();
                            if (
                                prevBoxClick &&
                                prevBoxClick.pageId === page.id &&
                                prevBoxClick.boxId === bid &&
                                now - prevBoxClick.time <= 420 &&
                                Math.hypot(e.clientX - prevBoxClick.clientX, e.clientY - prevBoxClick.clientY) <= 8
                            ) {
                                lastBoxClick = null;
                                openComponentInComponentsView(page.id, bid);
                            } else {
                                lastBoxClick = {
                                    pageId: page.id,
                                    boxId: bid,
                                    time: now,
                                    clientX: e.clientX,
                                    clientY: e.clientY,
                                };
                            }
                        }
                        return;
                    }
                    if (drag.pendingTermClick && page) {
                        state.selection = { type: "term", id: drag.pendingTermClick.tid };
                        state.multiSelectedIds.clear();
                        renderAll();
                        return;
                    }
                    if (drag.pendingNoteClick && page) {
                        state.selection = { type: "note", id: drag.pendingNoteClick.nid };
                        state.multiSelectedIds.clear();
                        renderAll();
                        return;
                    }
                    if (drag.clearOnClick) {
                        if (e.pointerType === "touch") {
                            const now = performance.now();
                            if (
                                lastEmptyTap &&
                                now - lastEmptyTap.time <= 340 &&
                                Math.hypot(e.clientX - lastEmptyTap.clientX, e.clientY - lastEmptyTap.clientY) <= 38
                            ) {
                                lastEmptyTap = null;
                                const fitted = computeFittedViewTransform({ maxZoom: 1.0 });
                                const isAlreadyFitted = Boolean(
                                    fitted &&
                                    Math.abs(state.view.zoom - fitted.zoom) <= 0.08 &&
                                    Math.hypot(state.view.x - fitted.x, state.view.y - fitted.y) <= 45
                                );
                                if (isAlreadyFitted) {
                                    const rect = svg.getBoundingClientRect();
                                    const mx = e.clientX - rect.left;
                                    const my = e.clientY - rect.top;
                                    const nextZoom = Math.min(MAX_ZOOM, state.view.zoom * 1.6);
                                    const scaleChange = nextZoom / state.view.zoom;
                                    state.view.x = mx - (mx - state.view.x) * scaleChange;
                                    state.view.y = my - (my - state.view.y) * scaleChange;
                                    state.view.zoom = nextZoom;
                                    applyViewportTransform();
                                    showTransientHud(`🔍 Zoomed to ${Math.round(nextZoom * 100)}%`);
                                } else {
                                    fitViewToContent({ maxZoom: 1.0 });
                                    showTransientHud("Fit diagram to screen");
                                }
                                return;
                            }
                            lastEmptyTap = { time: now, clientX: e.clientX, clientY: e.clientY };
                        }
                        if (state.selection || state.selectedConnector || state.multiSelectedIds.size > 0) {
                            state.selection = null;
                            state.selectedConnector = null;
                            state.multiSelectedIds.clear();
                            renderAll();
                        }
                    }
                }
                return;
            }
            if ((drag.kind === "group-move" || drag.kind === "term" || drag.kind === "note") && drag.moved) {
                if (page && drag.kind !== "note") {
                    for (const w of page.wires || []) {
                        if (w.waypoints && w.waypoints.length > 0) syncWireWaypointsToCleanPts(page, w);
                    }
                }
                renderAll();
            } else if ((drag.kind === "group-move" || drag.kind === "box-click") && !drag.moved && drag.clickBoxId && page) {
                const movedPx = Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY);
                if (movedPx <= 6) {
                    const now = performance.now();
                    const prev = drag.prevBoxClick;
                    if (
                        prev &&
                        prev.pageId === page.id &&
                        prev.boxId === drag.clickBoxId &&
                        now - prev.time <= 420 &&
                        Math.hypot(e.clientX - prev.clientX, e.clientY - prev.clientY) <= 8
                    ) {
                        lastBoxClick = null;
                        openComponentInComponentsView(page.id, drag.clickBoxId);
                    } else {
                        lastBoxClick = {
                            pageId: page.id,
                            boxId: drag.clickBoxId,
                            time: now,
                            clientX: e.clientX,
                            clientY: e.clientY,
                        };
                    }
                }
            } else if (drag.kind === "freeform-conn") {
                hud.hidden = true;
                if (drag.moved && page) {
                    for (const w of page.wires || []) {
                        if (w.waypoints && w.waypoints.length > 0) syncWireWaypointsToCleanPts(page, w);
                    }
                    renderAll();
                }
            } else if (drag.kind === "waypoint" || drag.kind === "wire-seg") {
                if (page && drag.wire) syncWireWaypointsToCleanPts(page, drag.wire);
                renderAll();
            } else if (drag.kind === "wire-group") {
                if (drag.moved) renderAll();
            } else if (drag.kind === "resize") {
                renderAll();
            }
            if (state.autoSave && state.dirty && state.auth.authenticated) {
                scheduleAutoSave(350);
            }
        });

        svg.addEventListener("pointerleave", () => {
            if (state.drag) return;
            const page = activePage();
            if (page) {
                setHoveredWire(page, null);
                highlightPinWires(page, null);
            }
            if (!state.pendingAutoConnect) hud.hidden = true;
        });

        function openConnectorInspector(boxId, connId, focusPinId = null, focusConnLabel = false) {
            if (!boxId || !connId) return;
            state.selection = { type: "box", id: boxId };
            state.selectedConnector = { boxId, connId };
            state.multiSelectedIds.clear();
            state.expandedConnectorId = connId;
            renderAll();
            requestAnimationFrame(() => {
                const inspectorAside = document.getElementById("rightInspector");
                if (focusPinId) {
                    const pinInput = document.querySelector(`[data-inspector-pin-id="${focusPinId}"]`);
                    if (pinInput) {
                        scrollContainerToElement(inspectorAside, pinInput, 64);
                        if (canEdit()) {
                            pinInput.focus();
                            pinInput.select();
                        }
                        return;
                    }
                }
                scrollInspectorToConnector(connId);
                if (focusConnLabel && canEdit()) {
                    const connInput = document.querySelector(`[data-inspector-conn-label="${connId}"]`);
                    if (connInput) {
                        connInput.focus();
                        connInput.select();
                    }
                }
            });
        }

        // Double-click: pin/connector -> open inspector editor; wire -> add bend; termination -> rename term; note -> focus editor; box -> open in Components & Pins
        svg.addEventListener("dblclick", (e) => {
            if (state.componentsView.open) return;
            const page = activePage();
            if (!page) return;
            const t = e.target;

            const pinId = t.getAttribute("data-pin-id");
            if (pinId) {
                state.drag = null;
                renderOverlayLayer();
                hud.hidden = true;
                openConnectorInspector(t.getAttribute("data-box-id"), t.getAttribute("data-conn-id"), pinId);
                return;
            }

            const connId = t.getAttribute("data-conn-id");
            if (connId) {
                openConnectorInspector(t.getAttribute("data-conn-box-id"), connId, null, true);
                return;
            }

            const wireId = t.getAttribute("data-wire-id");
            if (wireId) {
                if (!canEdit()) return;
                const wire = page.wires.find((w) => w.id === wireId);
                if (!wire) return;
                pushUndo();
                const pt = screenToWorld(e.clientX, e.clientY);
                wire.waypoints = wire.waypoints || [];
                wire.waypoints.push({ x: snap(pt.x), y: snap(pt.y) });
                syncWireWaypointsToCleanPts(page, wire);
                state.selection = { type: "wire", id: wire.id };
                renderAll();
                return;
            }

            const termEl = t.closest ? t.closest("[data-term-id]") : null;
            if (termEl) {
                if (!canEdit()) return;
                const term = page.terminations.find((x) => x.id === termEl.getAttribute("data-term-id"));
                if (term) {
                    const nextLbl = prompt("Termination label:", term.label || "");
                    if (nextLbl !== null) {
                        pushUndo();
                        term.label = nextLbl.trim() || term.label;
                        renderAll();
                    }
                }
                return;
            }

            const noteEl = t.closest ? t.closest("[data-note-id]") : null;
            if (noteEl) {
                if (!canEdit()) return;
                const nid = noteEl.getAttribute("data-note-id");
                const note = (page.notes || []).find((n) => n.id === nid);
                if (note) {
                    state.selection = { type: "note", id: note.id };
                    state.multiSelectedIds.clear();
                    renderAll();
                    requestAnimationFrame(() => {
                        const ta = document.querySelector(`[data-inspector-note-text="${note.id}"]`);
                        if (ta) {
                            ta.focus();
                            ta.select();
                        }
                    });
                }
                return;
            }

            let box = null;
            const boxEl = t.closest ? t.closest("[data-box-id]") : null;
            if (boxEl) {
                const bid = boxEl.getAttribute("data-box-id");
                box = (page.boxes || []).find((b) => b.id === bid) || null;
            } else {
                const pt = screenToWorld(e.clientX, e.clientY);
                const boxes = page.boxes || [];
                for (let i = boxes.length - 1; i >= 0; i--) {
                    const candidate = boxes[i];
                    if (
                        pt.x >= candidate.x &&
                        pt.x <= candidate.x + candidate.width &&
                        pt.y >= candidate.y &&
                        pt.y <= candidate.y + candidate.height
                    ) {
                        const layouts = computeBoxConnectorsLayout(candidate);
                        let inConnector = false;
                        for (const layout of layouts.values()) {
                            if (
                                pt.x >= layout.cx &&
                                pt.x <= layout.cx + layout.cw &&
                                pt.y >= layout.cy &&
                                pt.y <= layout.cy + layout.ch
                            ) {
                                inConnector = true;
                                break;
                            }
                        }
                        if (!inConnector) box = candidate;
                        break;
                    }
                }
            }
            if (box) {
                openComponentInComponentsView(page.id, box.id);
            }
        });
    }

    function highlightPinWires(page, targetKey) {
        for (const wire of page.wires || []) {
            const dom = state.wireDomMap.get(wire.id);
            if (!dom) continue;
            const hit = targetKey && (endpointKey(wire.from) === targetKey || endpointKey(wire.to) === targetKey);
            dom.group.classList.toggle("highlighted", Boolean(hit));
            if (dom.labelGroup) dom.labelGroup.classList.toggle("highlighted", Boolean(hit));
        }
    }

    function setHoveredWire(page, wireId) {
        if (state.hoveredWireId === wireId) return;
        if (state.hoveredWireId) {
            const prevDom = state.wireDomMap.get(state.hoveredWireId);
            if (prevDom) {
                prevDom.group.classList.remove("highlighted");
                if (prevDom.labelGroup) prevDom.labelGroup.classList.remove("highlighted");
            }
        }
        state.hoveredWireId = wireId || null;
        if (!wireId || state.drag) return;

        const dom = state.wireDomMap.get(wireId);
        if (!dom) return;
        dom.group.classList.add("highlighted");
        if (dom.labelGroup) dom.labelGroup.classList.add("highlighted");
    }

    function setTool(tool) {
        if (!canEdit() && tool !== "select" && tool !== "pan") return;
        state.tool = tool;
        const page = activePage();
        if (page) updateToolbarButtons(page);
    }

    // =========================================================================
    // FIT VIEW, SEARCH, EXPORT, SAVE, AUTH
    // =========================================================================
    function computeFittedViewTransform(options = {}) {
        const { maxZoom = 1.0 } = options || {};
        const page = activePage();
        const svg = document.getElementById("schematicSvg");
        if (!page || !svg) return null;
        const rect = svg.getBoundingClientRect();
        if (!rect.width || !rect.height) return null;

        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const b of page.boxes || []) {
            minX = Math.min(minX, b.x);
            minY = Math.min(minY, b.y);
            maxX = Math.max(maxX, b.x + b.width);
            maxY = Math.max(maxY, b.y + b.height);
        }
        for (const t of page.terminations || []) {
            minX = Math.min(minX, t.x - 45);
            minY = Math.min(minY, t.y - 25);
            maxX = Math.max(maxX, t.x + 45);
            maxY = Math.max(maxY, t.y + 25);
        }
        for (const n of page.notes || []) {
            const nw = Math.max(120, n.width || 160);
            const nh = Math.max(40, n.height || 60);
            minX = Math.min(minX, n.x);
            minY = Math.min(minY, n.y);
            maxX = Math.max(maxX, n.x + nw);
            maxY = Math.max(maxY, n.y + nh);
        }
        if (!Number.isFinite(minX)) {
            return { x: 40, y: 40, zoom: 1 };
        }
        const pad = 60;
        const contentW = Math.max(200, maxX - minX + pad * 2);
        const contentH = Math.max(200, maxY - minY + pad * 2);
        const zoom = Math.max(0.18, Math.min(maxZoom, Math.min(rect.width / contentW, rect.height / contentH)));
        return {
            zoom,
            x: (rect.width - (maxX - minX) * zoom) / 2 - minX * zoom,
            y: (rect.height - (maxY - minY) * zoom) / 2 - minY * zoom,
        };
    }

    function fitViewToContent(options = {}) {
        const fitted = computeFittedViewTransform(options);
        if (!fitted) return;
        state.view.zoom = fitted.zoom;
        state.view.x = fitted.x;
        state.view.y = fitted.y;
        applyViewportTransform();
    }

    function runSearch(query) {
        const page = activePage();
        state.searchHits.clear();
        const q = (query || "").trim().toLowerCase();
        if (!page || !q) {
            renderAll();
            return;
        }
        let focusPt = null;
        for (const b of page.boxes || []) {
            const matchBox = b.label.toLowerCase().includes(q) || (b.subtitle || "").toLowerCase().includes(q);
            const matchPin = (b.connectors || []).some(
                (c) =>
                    c.label.toLowerCase().includes(q) ||
                    (c.pins || []).some((p) => (p.label || "").toLowerCase().includes(q) || p.number === q)
            );
            if (matchBox || matchPin) {
                state.searchHits.add(b.id);
                if (!focusPt) focusPt = { x: b.x + b.width / 2, y: b.y + b.height / 2, id: b.id };
            }
        }
        if (focusPt) {
            const svg = document.getElementById("schematicSvg");
            const rect = svg.getBoundingClientRect();
            state.selection = { type: "box", id: focusPt.id };
            state.view.zoom = Math.max(0.9, state.view.zoom);
            state.view.x = rect.width / 2 - focusPt.x * state.view.zoom;
            state.view.y = rect.height / 2 - focusPt.y * state.view.zoom;
            applyViewportTransform();
        }
        renderAll();
    }

    function exportCurrentSvg() {
        if (!state.auth.authenticated) {
            openAuthModal("login");
            return;
        }
        const page = activePage();
        const svg = document.getElementById("schematicSvg");
        const vp = document.getElementById("viewportGroup");
        if (!page || !svg || !vp) return;

        const bbox = vp.getBBox();
        const pad = 40;
        const cloneSvg = svg.cloneNode(true);
        const cloneVp = cloneSvg.querySelector("#viewportGroup");
        cloneVp.removeAttribute("transform");
        const bg = cloneSvg.querySelector("#canvasBg");
        if (bg) bg.setAttribute("fill", document.body.classList.contains("dark-mode") ? "#111419" : "#ffffff");
        cloneSvg.setAttribute("viewBox", `${bbox.x - pad} ${bbox.y - pad} ${Math.max(400, bbox.width + pad * 2)} ${Math.max(300, bbox.height + pad * 2)}`);
        cloneSvg.setAttribute("width", Math.round(bbox.width + pad * 2));
        cloneSvg.setAttribute("height", Math.round(bbox.height + pad * 2));

        const styleEl = svgEl("style", null, [
            document.createTextNode(
                ".cad-box-body{fill:#ffffff;stroke:#475569;stroke-width:1.5;}" +
                ".cad-box-title{fill:#ffffff;font-family:sans-serif;font-size:12px;font-weight:700;paint-order:stroke;stroke-width:3.5px;stroke-linejoin:round;}" +
                ".cad-box-subtitle{fill:rgba(255,255,255,0.8);font-family:sans-serif;font-size:9.5px;paint-order:stroke;stroke-width:3.5px;stroke-linejoin:round;}" +
                ".cad-conn-body{fill:#e2e8f0;stroke:#64748b;stroke-width:1.2;}" +
                ".cad-conn-label{fill:#0f172a;font-family:sans-serif;font-size:9.5px;font-weight:700;paint-order:stroke;stroke:#ffffff;stroke-width:3.5px;stroke-linejoin:round;}" +
                ".cad-pin-circle{fill:#ffffff;stroke:#334155;stroke-width:1.5;}" +
                ".cad-pin-circle.has-wire{fill:#bae6fd;stroke:#0284c7;}" +
                ".cad-pin-outer-outline{fill:none;stroke:rgba(15,23,42,0.75);stroke-width:0.8;}" +
                ".cad-pin-outer-plain{stroke:rgba(15,23,42,0.45);stroke-width:0.7;}" +
                ".cad-pin-num{fill:#0f172a;font-family:monospace;font-size:7.5px;font-weight:700;}" +
                ".cad-pin-inline-lbl{fill:#475569;font-family:sans-serif;font-size:8px;font-weight:500;paint-order:stroke;stroke:#ffffff;stroke-width:4px;stroke-linejoin:round;}" +
                ".cad-pin-inline-num{fill:#0f172a;font-weight:700;}" +
                ".cad-pin-leader{fill:none;stroke:#64748b;stroke-width:0.9;stroke-linecap:round;stroke-linejoin:round;opacity:0.48;}" +
                ".cad-pin-leader.has-wire{stroke:#0284c7;opacity:0.65;}" +
                ".cad-pin-leader-dot{fill:#64748b;opacity:0.58;}" +
                ".cad-pin-leader-dot.has-wire{fill:#0284c7;opacity:0.85;}" +
                ".cad-wire-path{fill:none;stroke-linecap:round;stroke-linejoin:round;}" +
                ".cad-wire-sep-halo{fill:none;stroke:#ffffff;stroke-opacity:0.88;stroke-linecap:round;stroke-linejoin:round;}" +
                ".cad-wire-casing{fill:none;stroke:#334155;stroke-opacity:0.58;stroke-linecap:round;stroke-linejoin:round;}" +
                ".cad-wire-halo{fill:none;stroke:none;}" +
                ".cad-wire-group-ring{fill:rgba(148,163,184,0.12);stroke:#64748b;stroke-width:1.4;}" +
                ".cad-wire-group-ring.shielded{fill:rgba(148,163,184,0.16);stroke:#475569;stroke-width:1.7;stroke-dasharray:4 2.5;}" +
                ".cad-wire-group-drain{fill:none;stroke:#475569;stroke-width:1.4;stroke-dasharray:3 2;}" +
                ".cad-wire-group-gnd{stroke:#475569;stroke-width:1.5;stroke-linecap:round;}" +
                ".cad-wire-group-badge-bg{fill:rgba(255,255,255,0.94);stroke:#94a3b8;stroke-width:0.9;}" +
                ".cad-wire-group-badge-txt{fill:#334155;font-family:sans-serif;font-size:8.5px;font-weight:700;}" +
                ".cad-wire-label-bg{fill:rgba(255,255,255,0.92);stroke:#cbd5e1;stroke-width:0.8;}" +
                ".cad-wire-label-txt{fill:#0f172a;font-family:sans-serif;font-size:9px;font-weight:600;}" +
                ".cad-term-label{fill:#0f172a;font-family:sans-serif;font-size:10px;font-weight:700;}"
            ),
        ]);
        cloneSvg.insertBefore(styleEl, cloneSvg.firstChild);

        const xml = new XMLSerializer().serializeToString(cloneSvg);
        const blob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = domEl("a", { href: url, download: `wiring_${page.name.replace(/\s+/g, "_")}.svg` });
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }

    // =========================================================================
    // MANUAL-STYLE ENGINEERING DRAWING EXPORT (SVG / PRINT-PDF / HIGH-RES PNG)
    // =========================================================================
    const DRAWING_PAPER_SIZES = {
        "ansi-b": {
            id: "ansi-b",
            label: 'ANSI B (11×17")',
            sizeCode: "B",
            w: 1700,
            h: 1100,
            svgW: "17in",
            svgH: "11in",
            cssSize: "17in 11in",
            zoneCols: 8,
            zoneRows: 4,
        },
        letter: {
            id: "letter",
            label: 'US Letter (8.5×11")',
            sizeCode: "A",
            w: 1100,
            h: 850,
            svgW: "11in",
            svgH: "8.5in",
            cssSize: "11in 8.5in",
            zoneCols: 6,
            zoneRows: 4,
        },
        "ansi-c": {
            id: "ansi-c",
            label: 'ANSI C (17×22")',
            sizeCode: "C",
            w: 2200,
            h: 1700,
            svgW: "22in",
            svgH: "17in",
            cssSize: "22in 17in",
            zoneCols: 8,
            zoneRows: 4,
        },
        "iso-a3": {
            id: "iso-a3",
            label: "ISO A3 (420×297mm)",
            sizeCode: "A3",
            w: 1654,
            h: 1169,
            svgW: "420mm",
            svgH: "297mm",
            cssSize: "420mm 297mm",
            zoneCols: 8,
            zoneRows: 4,
        },
        "iso-a4": {
            id: "iso-a4",
            label: "ISO A4 (297×210mm)",
            sizeCode: "A4",
            w: 1169,
            h: 827,
            svgW: "297mm",
            svgH: "210mm",
            cssSize: "297mm 210mm",
            zoneCols: 6,
            zoneRows: 4,
        },
    };

    const AVIATION_COLOR_PALETTE = [
        { code: "RED", name: "Red", rgb: [239, 68, 68], hex: "#ef4444" },
        { code: "BLK", name: "Black", rgb: [30, 41, 59], hex: "#1e293b" },
        { code: "WHT", name: "White", rgb: [241, 245, 249], hex: "#f1f5f9" },
        { code: "BLU", name: "Blue", rgb: [37, 99, 235], hex: "#2563eb" },
        { code: "GRN", name: "Green", rgb: [22, 163, 74], hex: "#16a34a" },
        { code: "YEL", name: "Yellow", rgb: [234, 179, 8], hex: "#eab308" },
        { code: "ORN", name: "Orange", rgb: [249, 115, 22], hex: "#f97316" },
        { code: "VIO", name: "Violet", rgb: [147, 51, 234], hex: "#9333ea" },
        { code: "BRN", name: "Brown", rgb: [146, 64, 14], hex: "#92400e" },
        { code: "PNK", name: "Pink", rgb: [236, 72, 153], hex: "#ec4899" },
        { code: "GRY", name: "Gray", rgb: [100, 116, 139], hex: "#64748b" },
        { code: "TAN", name: "Tan", rgb: [217, 119, 6], hex: "#d97706" },
        { code: "CYN", name: "Cyan", rgb: [6, 182, 212], hex: "#06b6d4" },
    ];

    const AVIATION_EXACT_HEX_CODES = {
        "#ef4444": "RED", "#dc2626": "RED", "#b91c1c": "RED", "#f87171": "RED",
        "#1e293b": "BLK", "#0f172a": "BLK", "#000000": "BLK", "#111827": "BLK", "#1f2937": "BLK",
        "#ffffff": "WHT", "#f8fafc": "WHT", "#f1f5f9": "WHT", "#e2e8f0": "WHT", "#cbd5e1": "WHT", "#94a3b8": "WHT",
        "#2563eb": "BLU", "#3b82f6": "BLU", "#1d4ed8": "BLU", "#0284c7": "BLU", "#0ea5e9": "BLU", "#38bdf8": "BLU", "#1e40af": "BLU",
        "#16a34a": "GRN", "#22c55e": "GRN", "#15803d": "GRN", "#10b981": "GRN", "#059669": "GRN", "#4ade80": "GRN",
        "#eab308": "YEL", "#facc15": "YEL", "#ca8a04": "YEL", "#fde047": "YEL", "#f59e0b": "YEL",
        "#f97316": "ORN", "#ea580c": "ORN", "#fb923c": "ORN", "#c2410c": "ORN",
        "#9333ea": "VIO", "#7c3aed": "VIO", "#a855f7": "VIO", "#6d28d9": "VIO", "#8b5cf6": "VIO",
        "#92400e": "BRN", "#78350f": "BRN", "#a16207": "BRN", "#854d0e": "BRN",
        "#ec4899": "PNK", "#f472b6": "PNK", "#db2777": "PNK",
        "#64748b": "GRY", "#475569": "GRY", "#6b7280": "GRY", "#334155": "GRY", "#9ca3af": "GRY",
        "#d97706": "TAN", "#b45309": "TAN", "#d4a373": "TAN",
        "#06b6d4": "CYN", "#0891b2": "CYN", "#14b8a6": "CYN", "#22d3ee": "CYN",
    };

    function parseHexRgb(hex) {
        const clean = normalizeHexColor(hex);
        if (!clean || clean.length !== 7) return null;
        return [
            parseInt(clean.slice(1, 3), 16),
            parseInt(clean.slice(3, 5), 16),
            parseInt(clean.slice(5, 7), 16),
        ];
    }

    const LIGHT_WIRE_CASING_HEXES = new Set([
        "#ffffff", "#f8fafc", "#f1f5f9", "#e2e8f0", "#cbd5e1", "#94a3b8",
        "#eab308", "#facc15", "#fde047", "#ca8a04",
        "#06b6d4", "#22d3ee",
    ]);

    function isLightWireColor(hex) {
        const clean = normalizeHexColor(hex);
        if (!clean) return false;
        if (LIGHT_WIRE_CASING_HEXES.has(clean)) return true;
        const rgb = parseHexRgb(clean);
        if (!rgb) return false;
        const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
        return lum > 0.60;
    }

    function getAviationColorInfo(hex) {
        const clean = normalizeHexColor(hex);
        if (!clean) return null;
        const exactCode = AVIATION_EXACT_HEX_CODES[clean];
        if (exactCode) {
            const match = AVIATION_COLOR_PALETTE.find((c) => c.code === exactCode);
            if (match) return { code: match.code, name: match.name, hex: clean };
        }
        const rgb = parseHexRgb(clean);
        if (!rgb) return { code: clean.toUpperCase(), name: clean, hex: clean };
        let best = AVIATION_COLOR_PALETTE[0];
        let bestDist = Infinity;
        for (const item of AVIATION_COLOR_PALETTE) {
            const dr = rgb[0] - item.rgb[0];
            const dg = rgb[1] - item.rgb[1];
            const db = rgb[2] - item.rgb[2];
            const d = dr * dr + dg * dg + db * db;
            if (d < bestDist) {
                bestDist = d;
                best = item;
            }
        }
        return { code: best.code, name: best.name, hex: clean };
    }

    function getAviationWireColorCode(colorHex, stripeHex) {
        const base = getAviationColorInfo(colorHex);
        if (!base) return "";
        const stripe = getAviationColorInfo(stripeHex);
        if (stripe && stripe.code !== base.code) {
            return `${base.code}/${stripe.code}`;
        }
        return base.code;
    }

    function getAviationWireColorName(colorHex, stripeHex) {
        const base = getAviationColorInfo(colorHex);
        if (!base) return "";
        const stripe = getAviationColorInfo(stripeHex);
        if (stripe && stripe.code !== base.code) {
            return `${base.name}/${stripe.name}`;
        }
        return base.name;
    }

    function formatAviationWireSpec(wire) {
        if (!wire) return "";
        const awg = String(wire.awg || "").trim();
        const code = getAviationWireColorCode(wire.color, wire.stripeColor);
        if (awg && code) return `${awg} ${code}`;
        if (awg) return `${awg} AWG`;
        return code;
    }

    function truncateEngText(text, maxChars) {
        const s = String(text || "").trim();
        if (!s || maxChars <= 2 || s.length <= maxChars) return s;
        return `${s.slice(0, maxChars - 1).trimEnd()}…`;
    }

    function getDrawingSettingsDefaults() {
        const saved = (state.project && state.project.settings && typeof state.project.settings.drawing === "object")
            ? (state.project.settings.drawing || {})
            : {};
        const activeSysIds = getProjectSystems();
        const sysMap = new Map(getAvailableAvionicsSystems().map((s) => [s.id, s]));
        const defaultNotes = activeSysIds
            .map((id) => sysMap.get(id)?.shortName || sysMap.get(id)?.name || "")
            .filter(Boolean)
            .join(" · ");

        return {
            paperSize: DRAWING_PAPER_SIZES[saved.paperSize] ? saved.paperSize : "ansi-b",
            style: saved.style === "monochrome" ? "monochrome" : "color",
            scope: "current",
            showZoneGrid: saved.showZoneGrid !== false,
            showTitleBlock: saved.showTitleBlock !== false,
            showLegend: saved.showLegend !== false,
            showWireSpecs: saved.showWireSpecs !== false,
            showSchedule: saved.showSchedule !== false,
            hideUnconnectedPins: typeof saved.hideUnconnectedPins === "boolean"
                ? saved.hideUnconnectedPins
                : Boolean(state.hideUnpopulatedPins),
            singleColumnConnectors: typeof saved.singleColumnConnectors === "boolean"
                ? saved.singleColumnConnectors
                : Boolean(activePage()?.schematicPinList),
            title: typeof saved.title === "string" && saved.title.trim()
                ? saved.title
                : (state.project?.name || "Avionics Wiring Schematic"),
            drawnBy: typeof saved.drawnBy === "string"
                ? saved.drawnBy
                : (state.auth?.user?.displayName || ""),
            revision: typeof saved.revision === "string" && saved.revision.trim()
                ? saved.revision
                : "Rev A",
            drawingNumber: typeof saved.drawingNumber === "string" && saved.drawingNumber.trim()
                ? saved.drawingNumber
                : "SW-001",
            notes: typeof saved.notes === "string"
                ? saved.notes
                : defaultNotes,
        };
    }

    function saveDrawingSettingsToProject(opts) {
        if (!state.project || !canEdit()) return;
        if (!state.project.settings || typeof state.project.settings !== "object") {
            state.project.settings = { systems: [] };
        }
        const next = {
            paperSize: opts.paperSize,
            style: opts.style,
            title: opts.title,
            drawnBy: opts.drawnBy,
            revision: opts.revision,
            drawingNumber: opts.drawingNumber,
            notes: opts.notes,
            hideUnconnectedPins: Boolean(opts.hideUnconnectedPins),
            singleColumnConnectors: Boolean(opts.singleColumnConnectors),
        };
        const prev = state.project.settings.drawing || {};
        const changed = Object.keys(next).some((k) => prev[k] !== next[k]);
        if (!changed) return;
        state.project.settings.drawing = next;
        markDirty(true);
    }

    function collectSheetWireColorLegendItems(page) {
        const seen = new Map();
        for (const wire of page.wires || []) {
            const c = normalizeHexColor(wire.color);
            if (!c) continue;
            const s = normalizeHexColor(wire.stripeColor);
            const key = `${c}|${s || ""}`;
            if (!seen.has(key)) {
                const code = getAviationWireColorCode(c, s);
                const name = getAviationWireColorName(c, s);
                seen.set(key, { color: c, stripeColor: s, code, name, count: 0 });
            }
            seen.get(key).count += 1;
        }
        const items = Array.from(seen.values()).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
        if (items.length > 0) return items;
        // Clean standard reference entries when sheet has no wires yet
        return [
            { color: "#ef4444", stripeColor: "", code: "RED", name: "Power / +V", count: 0 },
            { color: "#1e293b", stripeColor: "", code: "BLK", name: "Ground", count: 0 },
            { color: "#f1f5f9", stripeColor: "#2563eb", code: "WHT/BLU", name: "Data / CAN", count: 0 },
            { color: "#16a34a", stripeColor: "", code: "GRN", name: "Signal", count: 0 },
            { color: "#eab308", stripeColor: "", code: "YEL", name: "Sensor", count: 0 },
            { color: "#f97316", stripeColor: "", code: "ORN", name: "Control", count: 0 },
        ];
    }

    function buildConnectedPinKeySet(page) {
        const connected = new Set();
        for (const w of page?.wires || []) {
            if (w.from && w.from.type === "pin") {
                connected.add(pinKey(w.from.boxId, w.from.connectorId, w.from.pinId));
            }
            if (w.to && w.to.type === "pin") {
                connected.add(pinKey(w.to.boxId, w.to.connectorId, w.to.pinId));
            }
        }
        return connected;
    }

    function collectSheetScheduleRows(page, connectedPinKeys = null, hideUnconnectedPins = false) {
        const rows = [];
        for (const box of page.boxes || []) {
            const conns = box.connectors || [];
            const hideForBox = Boolean(hideUnconnectedPins || box.hideUnpopulatedPins);
            const connLabels = [];
            const breakers = [];
            const seenB = new Set();
            let pinCount = 0;
            for (const c of conns) {
                const pins = c.pins || [];
                const activePins = hideForBox && connectedPinKeys
                    ? pins.filter((p) => connectedPinKeys.has(pinKey(box.id, c.id, p.id)))
                    : pins;
                if (hideForBox && activePins.length === 0) continue;
                const cLbl = (c.label || "").trim();
                if (cLbl) connLabels.push(cLbl);
                pinCount += activePins.length;
                for (const p of activePins) {
                    const brk = String(p.breaker || "").trim();
                    if (brk && !seenB.has(brk.toUpperCase())) {
                        seenB.add(brk.toUpperCase());
                        breakers.push(brk);
                    }
                }
            }
            rows.push({
                name: (box.label || "Box").trim(),
                subtitle: (box.subtitle || "").trim(),
                connectors: connLabels.length > 0 ? connLabels.join(", ") : (hideForBox ? "—" : `${conns.length} conn`),
                breakers: breakers.length > 0 ? breakers.join(", ") : "—",
                pinCount,
            });
        }
        return rows;
    }

    function computeGeometricPageBounds(page) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        const addPt = (x, y) => {
            if (!Number.isFinite(x) || !Number.isFinite(y)) return;
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
        };
        for (const b of page.boxes || []) {
            addPt(b.x - 16, b.y - 24);
            addPt(b.x + b.width + 16, b.y + b.height + 24);
        }
        for (const t of page.terminations || []) {
            addPt(t.x - 65, t.y - 24);
            addPt(t.x + 65, t.y + 30);
        }
        for (const n of page.notes || []) {
            const lines = String(n.text || "").split(/\r?\n/);
            const maxLen = Math.max(10, ...lines.map((l) => l.length));
            const w = Math.min(900, Math.max(140, Math.round(maxLen * 6.5 + 24)));
            const h = Math.max(32, lines.length * 16 + 16);
            addPt(n.x, n.y);
            addPt(n.x + w, n.y + h);
        }
        for (const w of page.wires || []) {
            const dom = state.wireDomMap.get(w.id);
            for (const pt of dom?.cleanPts || []) {
                addPt(pt.x - 12, pt.y - 12);
                addPt(pt.x + 12, pt.y + 12);
            }
        }
        if (!Number.isFinite(minX)) return null;
        return { x: minX, y: minY, width: Math.max(40, maxX - minX), height: Math.max(40, maxY - minY) };
    }

    function captureCleanSchematicLayers(page, opts, sheetPrefix) {
        const saved = {
            selection: state.selection,
            multiSelectedIds: new Set(state.multiSelectedIds),
            dimUnselectedWires: state.dimUnselectedWires,
            hideUnpopulatedPins: state.hideUnpopulatedPins,
            searchHits: new Set(state.searchHits),
            pendingAutoConnect: state.pendingAutoConnect,
            expandedConnectorId: state.expandedConnectorId,
            activePageId: state.activePageId,
            hoveredWireId: state.hoveredWireId,
        };

        const layerIds = [
            "notesLayer",
            "boxesLayer",
            "wiresLayer",
            "wireGroupsLayer",
            "pinsLayer",
            "terminationsLayer",
            "wireLabelsLayer",
        ];

        const contentGroup = svgEl("g", { class: "eng-schematic-layers" });
        const emptyConnKeys = new Set();
        const savedBoxDims = (page.boxes || []).map((b) => ({ b, w: b.width, h: b.height }));
        let bbox = null;

        try {
            state.selection = null;
            state.multiSelectedIds = new Set();
            state.dimUnselectedWires = false;
            state.hideUnpopulatedPins = Boolean(opts.hideUnconnectedPins);
            state.searchHits = new Set();
            state.pendingAutoConnect = null;
            state.expandedConnectorId = null;
            state.hoveredWireId = null;
            state._drawingRenderOpts = {
                style: opts.style,
                showWireSpecs: Boolean(opts.showWireSpecs),
                hideUnconnectedPins: Boolean(opts.hideUnconnectedPins),
                singleColumnConnectors: Boolean(opts.singleColumnConnectors),
            };

            pruneWireGroups(page);
            recomputePagePinIndex(page);
            if (opts.singleColumnConnectors) {
                for (const box of page.boxes || []) {
                    const compactBox = Boolean(opts.hideUnconnectedPins || box.hideUnpopulatedPins);
                    ensureBoxFitsConnectors(box, { shrinkToFit: compactBox });
                }
                recomputePagePinIndex(page);
            }
            for (const box of page.boxes || []) {
                const hideForBox = Boolean(opts.hideUnconnectedPins || box.hideUnpopulatedPins);
                if (!hideForBox) continue;
                for (const conn of box.connectors || []) {
                    const hasWired = (conn.pins || []).some(
                        (p) => (state.pinWireCounts.get(pinKey(box.id, conn.id, p.id)) || 0) > 0
                    );
                    if (!hasWired) {
                        emptyConnKeys.add(`${box.id}::${conn.id}`);
                    }
                }
            }
            renderNotesLayer(page);
            renderBoxesLayer(page);
            renderWiresLayer(page);
            renderWireGroupsLayer(page);
            renderPinsLayer(page);
            renderTerminationsLayer(page);

            // Compute exact union bbox across rendered layers (ignoring invisible hit layers)
            let uMinX = Infinity;
            let uMinY = Infinity;
            let uMaxX = -Infinity;
            let uMaxY = -Infinity;
            for (const lid of layerIds) {
                const el = document.getElementById(lid);
                if (!el || el.childNodes.length === 0) continue;
                try {
                    const b = el.getBBox();
                    if (b && Number.isFinite(b.x) && Number.isFinite(b.y) && (b.width > 0 || b.height > 0)) {
                        if (b.x < uMinX) uMinX = b.x;
                        if (b.y < uMinY) uMinY = b.y;
                        if (b.x + b.width > uMaxX) uMaxX = b.x + b.width;
                        if (b.y + b.height > uMaxY) uMaxY = b.y + b.height;
                    }
                } catch (_) {}
            }
            const geomBbox = computeGeometricPageBounds(page);
            if (Number.isFinite(uMinX) && uMaxX > uMinX && uMaxY > uMinY) {
                bbox = {
                    x: geomBbox ? Math.min(uMinX, geomBbox.x) : uMinX,
                    y: geomBbox ? Math.min(uMinY, geomBbox.y) : uMinY,
                    width: 0,
                    height: 0,
                };
                const right = geomBbox ? Math.max(uMaxX, geomBbox.x + geomBbox.width) : uMaxX;
                const bottom = geomBbox ? Math.max(uMaxY, geomBbox.y + geomBbox.height) : uMaxY;
                bbox.width = Math.max(60, right - bbox.x);
                bbox.height = Math.max(60, bottom - bbox.y);
            } else {
                bbox = geomBbox;
            }

            // Clone and sanitize each layer into contentGroup
            for (const lid of layerIds) {
                const src = document.getElementById(lid);
                if (!src) continue;
                const clone = src.cloneNode(true);
                clone.removeAttribute("id");
                contentGroup.appendChild(clone);
            }
        } finally {
            state._drawingRenderOpts = null;
            for (const s of savedBoxDims) {
                s.b.width = s.w;
                s.b.height = s.h;
            }
            state.selection = saved.selection;
            state.multiSelectedIds = saved.multiSelectedIds;
            state.dimUnselectedWires = saved.dimUnselectedWires;
            state.hideUnpopulatedPins = saved.hideUnpopulatedPins;
            state.searchHits = saved.searchHits;
            state.pendingAutoConnect = saved.pendingAutoConnect;
            state.expandedConnectorId = saved.expandedConnectorId;
            state.activePageId = saved.activePageId;
            state.hoveredWireId = saved.hoveredWireId;
            const cur = activePage();
            if (cur) {
                renderAll({ skipInspector: true, skipComponentsView: true });
            }
        }

        // Remove interactive-only hit paths & lock icons
        contentGroup.querySelectorAll(".cad-wire-hit, .cad-wire-halo, .cad-pin-hit").forEach((n) => n.remove());
        contentGroup.querySelectorAll("text").forEach((t) => {
            if (t.textContent === "🔒") t.remove();
        });
        // When Hide Unconnected Pins is active, remove completely unwired connector shells & labels
        if (emptyConnKeys.size > 0) {
            contentGroup.querySelectorAll("[data-conn-id][data-conn-box-id]").forEach((el) => {
                const key = `${el.getAttribute("data-conn-box-id")}::${el.getAttribute("data-conn-id")}`;
                if (emptyConnKeys.has(key)) el.remove();
            });
        }

        // Namespace SVG mask IDs so multi-sheet print documents never collide
        const maskIdMap = new Map();
        contentGroup.querySelectorAll("mask[id]").forEach((m, idx) => {
            const oldId = m.getAttribute("id");
            const newId = `${sheetPrefix}-m${idx}`;
            maskIdMap.set(oldId, newId);
            m.setAttribute("id", newId);
        });
        if (maskIdMap.size > 0) {
            contentGroup.querySelectorAll("[mask]").forEach((el) => {
                const raw = el.getAttribute("mask") || "";
                const m = raw.match(/^url\(#(.+)\)$/);
                if (m && maskIdMap.has(m[1])) {
                    el.setAttribute("mask", `url(#${maskIdMap.get(m[1])})`);
                }
            });
        }

        // Sanitize ANY var(--...) CSS custom properties so exported SVG is 100% standalone
        const sanitizeCssVar = (val) => {
            if (!val || !val.includes("var(")) return val;
            return val
                .replace(/var\(--surface-alt\)/g, "#f8fafc")
                .replace(/var\(--surface\)/g, "#ffffff")
                .replace(/var\(--text\)/g, "#0f172a")
                .replace(/var\(--muted\)/g, "#475569")
                .replace(/var\(--border\)/g, "#334155")
                .replace(/var\(--accent\)/g, "#0284c7")
                .replace(/var\([^)]+\)/g, "#ffffff");
        };
        contentGroup.querySelectorAll("*").forEach((el) => {
            for (const attr of ["fill", "stroke", "style"]) {
                const v = el.getAttribute(attr);
                if (v && v.includes("var(")) {
                    el.setAttribute(attr, sanitizeCssVar(v));
                }
            }
            // Strip interactive inline pointer-events
            const st = el.getAttribute("style");
            if (st && st.includes("pointer-events")) {
                const cleaned = st.replace(/pointer-events\s*:\s*[^;]+;?/gi, "").trim();
                if (cleaned) el.setAttribute("style", cleaned);
                else el.removeAttribute("style");
            }
        });

        const isMono = opts.style === "monochrome";

        // Style wires for manual print clarity (light-wire casing in Color; crisp B&W ink + stripe dashes in Monochrome)
        contentGroup.querySelectorAll("g.cad-wire-group").forEach((wg) => {
            const paths = Array.from(wg.querySelectorAll("path.cad-wire-path"));
            if (paths.length === 0) return;
            // Identify optional braid (opacity < 0.6), base wire, optional stripe (stroke-dasharray & not braid)
            let braidPath = null;
            const nonBraid = [];
            for (const p of paths) {
                const op = parseFloat(p.getAttribute("stroke-opacity") || "1");
                if (op < 0.6) braidPath = p;
                else nonBraid.push(p);
            }
            const basePath = nonBraid[0] || null;
            const stripePath = nonBraid.length > 1 ? nonBraid[1] : null;

            if (isMono) {
                wg.querySelectorAll(".cad-wire-casing").forEach((n) => n.remove());
                if (braidPath) {
                    braidPath.setAttribute("stroke", "#94a3b8");
                    braidPath.setAttribute("stroke-opacity", "0.45");
                }
                if (basePath) {
                    basePath.setAttribute("stroke", "#0f172a");
                    basePath.setAttribute("stroke-width", stripePath ? "2.6" : "2.0");
                }
                if (stripePath) {
                    stripePath.setAttribute("stroke", "#ffffff");
                    stripePath.setAttribute("stroke-width", "1.15");
                    stripePath.setAttribute("stroke-dasharray", "4 5");
                }
            } else if (basePath) {
                const baseColor = basePath.getAttribute("stroke") || "";
                if (isLightWireColor(baseColor) && !wg.querySelector(".cad-wire-casing")) {
                    const casing = svgEl("path", {
                        class: "cad-wire-casing eng-wire-casing",
                        d: basePath.getAttribute("d") || "",
                        fill: "none",
                        "stroke-width": "3.0",
                    });
                    wg.insertBefore(casing, basePath);
                }
            }
        });

        if (isMono) {
            // Monochrome box headers: light technical slate band + bold black divider rule
            contentGroup.querySelectorAll("path[data-box-header]").forEach((hdr) => {
                hdr.setAttribute("fill", "#f1f5f9");
                hdr.setAttribute("stroke", "#0f172a");
                hdr.setAttribute("stroke-width", "1.2");
            });
            contentGroup.querySelectorAll(".cad-box-title, .cad-box-subtitle").forEach((txt) => {
                txt.setAttribute("stroke", "#f1f5f9");
            });
            // Monochrome terminations & connector key dots
            contentGroup.querySelectorAll(".cad-term-shape").forEach((el) => {
                const tag = el.tagName.toLowerCase();
                el.setAttribute("stroke", "#0f172a");
                if (tag === "circle") el.setAttribute("fill", "#0f172a");
                else if (tag === "rect") el.setAttribute("fill", "#ffffff");
            });
            contentGroup.querySelectorAll("circle[fill='#ef4444']").forEach((dot) => {
                dot.setAttribute("fill", "#0f172a");
            });
        }

        return { contentGroup, bbox };
    }

    function buildEngineeringDrawingCss(isMono) {
        const fontSans = '"Helvetica Neue", Helvetica, Arial, sans-serif';
        const fontMono = '"SFMono-Regular", Menlo, Consolas, monospace';
        return [
            `.eng-paper{fill:#ffffff;}`,
            `.eng-trim-border{fill:none;stroke:#94a3b8;stroke-width:0.8;}`,
            `.eng-inner-border{fill:none;stroke:#0f172a;stroke-width:2.1;}`,
            `.eng-zone-tick{stroke:#334155;stroke-width:0.9;}`,
            `.eng-zone-label{fill:#0f172a;font-family:${fontMono};font-size:11px;font-weight:700;text-anchor:middle;dominant-baseline:central;}`,
            `.eng-reg-arrow{fill:#0f172a;}`,
            `.eng-panel-bg{fill:#ffffff;stroke:#0f172a;stroke-width:1.6;}`,
            `.eng-panel-hdr{fill:${isMono ? "#f1f5f9" : "#0f172a"};stroke:#0f172a;stroke-width:1.1;}`,
            `.eng-panel-hdr-txt{fill:${isMono ? "#0f172a" : "#ffffff"};font-family:${fontMono};font-size:8.5px;font-weight:700;letter-spacing:0.08em;}`,
            `.eng-grid-line{stroke:#334155;stroke-width:0.75;}`,
            `.eng-grid-line-light{stroke:#cbd5e1;stroke-width:0.65;}`,
            `.eng-tb-label{fill:#475569;font-family:${fontMono};font-size:6.6px;font-weight:700;letter-spacing:0.05em;}`,
            `.eng-tb-val{fill:#0f172a;font-family:${fontSans};font-size:9.5px;font-weight:700;}`,
            `.eng-tb-val-mono{fill:#0f172a;font-family:${fontMono};font-size:9.5px;font-weight:700;}`,
            `.eng-tb-title{fill:#0f172a;font-family:${fontSans};font-size:13.5px;font-weight:800;}`,
            `.eng-tb-sheet{fill:#334155;font-family:${fontSans};font-size:9.2px;font-weight:700;}`,
            `.eng-tb-verify{fill:#334155;font-family:${fontMono};font-size:6.3px;font-weight:700;letter-spacing:0.04em;text-anchor:middle;}`,
            `.eng-leg-subhdr{fill:#334155;font-family:${fontMono};font-size:7px;font-weight:700;letter-spacing:0.05em;}`,
            `.eng-leg-code{fill:#0f172a;font-family:${fontMono};font-size:7.6px;font-weight:700;}`,
            `.eng-leg-name{fill:#475569;font-family:${fontSans};font-size:7.5px;font-weight:500;}`,
            `.eng-sched-th{fill:#0f172a;font-family:${fontMono};font-size:7px;font-weight:700;letter-spacing:0.04em;}`,
            `.eng-sched-td{fill:#0f172a;font-family:${fontSans};font-size:7.8px;font-weight:600;}`,
            `.eng-sched-td-muted{fill:#334155;font-family:${fontMono};font-size:7.2px;font-weight:500;}`,
            `.eng-empty-watermark{fill:#94a3b8;font-family:${fontMono};font-size:18px;font-weight:700;letter-spacing:0.12em;text-anchor:middle;}`,
            // Manual-grade schematic layer rules (100% self-contained, zero var(--...))
            `.cad-box-body{fill:#ffffff;stroke:#0f172a;stroke-width:1.75;}`,
            `.cad-box-title{fill:${isMono ? "#0f172a" : "#ffffff"};font-family:${fontSans};font-size:12px;font-weight:700;paint-order:stroke;stroke-width:3px;stroke-linejoin:round;}`,
            `.cad-box-subtitle{fill:${isMono ? "#334155" : "rgba(255,255,255,0.88)"};font-family:${fontSans};font-size:9.3px;font-weight:500;paint-order:stroke;stroke-width:3px;stroke-linejoin:round;}`,
            `.cad-conn-body{fill:${isMono ? "#ffffff" : "#f1f5f9"};stroke:#0f172a;stroke-width:1.25;}`,
            `.cad-conn-label{fill:#0f172a;font-family:${fontSans};font-size:9.5px;font-weight:700;paint-order:stroke;stroke:#ffffff;stroke-width:3.5px;stroke-linejoin:round;}`,
            `.cad-pin-circle{fill:#ffffff;stroke:#0f172a;stroke-width:1.4;}`,
            `.cad-pin-circle.has-wire{fill:${isMono ? "#e2e8f0" : "#dbeafe"};stroke:${isMono ? "#0f172a" : "#0369a1"};stroke-width:1.55;}`,
            `.cad-pin-outer-outline{fill:none;stroke:#1e293b;stroke-opacity:0.78;stroke-width:0.8;}`,
            `.cad-pin-outer-plain{stroke:#1e293b;stroke-opacity:0.45;stroke-width:0.7;}`,
            `.cad-pin-num{fill:#0f172a;font-family:${fontMono};font-size:7.5px;font-weight:700;}`,
            `.cad-pin-inline-lbl{fill:#334155;font-family:${fontSans};font-size:8px;font-weight:600;paint-order:stroke;stroke:#ffffff;stroke-width:3.8px;stroke-linejoin:round;}`,
            `.cad-pin-inline-num{fill:#0f172a;font-weight:700;}`,
            `.cad-pin-leader{fill:none;stroke:#475569;stroke-width:0.9;stroke-linecap:round;stroke-linejoin:round;opacity:0.58;}`,
            `.cad-pin-leader.has-wire{stroke:${isMono ? "#0f172a" : "#0369a1"};opacity:0.75;}`,
            `.cad-pin-leader-dot{fill:#475569;opacity:0.65;}`,
            `.cad-pin-leader-dot.has-wire{fill:${isMono ? "#0f172a" : "#0369a1"};opacity:0.9;}`,
            `.cad-wire-path{fill:none;stroke-linecap:round;stroke-linejoin:round;}`,
            `.cad-wire-sep-halo{fill:none;stroke:#ffffff;stroke-opacity:0.92;stroke-linecap:round;stroke-linejoin:round;}`,
            `.cad-wire-casing{fill:none;stroke:#334155;stroke-opacity:0.62;stroke-linecap:round;stroke-linejoin:round;}`,
            `.cad-wire-group-ring{fill:rgba(148,163,184,0.1);stroke:#334155;stroke-width:1.35;}`,
            `.cad-wire-group-ring.shielded{fill:rgba(148,163,184,0.12);stroke:#0f172a;stroke-width:1.65;stroke-dasharray:4 2.5;}`,
            `.cad-wire-group-drain{fill:none;stroke:#0f172a;stroke-width:1.35;stroke-dasharray:3 2;}`,
            `.cad-wire-group-gnd{stroke:#0f172a;stroke-width:1.5;stroke-linecap:round;}`,
            `.cad-wire-group-badge-bg{fill:#ffffff;stroke:#334155;stroke-width:0.9;}`,
            `.cad-wire-group-badge-txt{fill:#0f172a;font-family:${fontMono};font-size:8.2px;font-weight:700;}`,
            `.cad-wire-label-bg{fill:#ffffff;stroke:#64748b;stroke-width:0.85;}`,
            `.cad-wire-label-txt{fill:#0f172a;font-family:${fontMono};font-size:8.5px;font-weight:700;}`,
            `.cad-term-label{fill:#0f172a;font-family:${fontSans};font-size:10px;font-weight:700;paint-order:stroke;stroke:#ffffff;stroke-width:3px;stroke-linejoin:round;}`,
            `.cad-note-body{fill:${isMono ? "#ffffff" : "#fefce8"};stroke:#334155;stroke-width:1.15;stroke-dasharray:4 2;}`,
            `.cad-note-text{fill:#0f172a;font-family:${fontSans};font-size:10.5px;font-weight:500;}`,
        ].join("");
    }

    function appendEngineeringZoneBorder(svg, paper, margin, uiScale) {
        const W = paper.w;
        const H = paper.h;
        const ix1 = margin;
        const iy1 = margin;
        const ix2 = W - margin;
        const iy2 = H - margin;
        const g = svgEl("g", { class: "eng-frame-layer" });

        // Outer trim line & bold inner border
        g.appendChild(svgEl("rect", { class: "eng-trim-border", x: 1, y: 1, width: W - 2, height: H - 2 }));
        g.appendChild(svgEl("rect", { class: "eng-inner-border", x: ix1, y: iy1, width: ix2 - ix1, height: iy2 - iy1 }));

        // Column zones (1..N left-to-right on top & bottom)
        const cols = paper.zoneCols || 8;
        const colW = (ix2 - ix1) / cols;
        const tickLen = Math.round(12 * uiScale);
        for (let c = 0; c < cols; c++) {
            const cx = ix1 + (c + 0.5) * colW;
            const num = String(c + 1);
            g.appendChild(svgEl("text", {
                class: "eng-zone-label",
                x: cx.toFixed(1),
                y: (iy1 / 2).toFixed(1),
                style: `font-size:${(11 * uiScale).toFixed(1)}px;`,
            }, [document.createTextNode(num)]));
            g.appendChild(svgEl("text", {
                class: "eng-zone-label",
                x: cx.toFixed(1),
                y: (iy2 + margin / 2).toFixed(1),
                style: `font-size:${(11 * uiScale).toFixed(1)}px;`,
            }, [document.createTextNode(num)]));
            if (c > 0) {
                const tx = (ix1 + c * colW).toFixed(1);
                g.appendChild(svgEl("line", { class: "eng-zone-tick", x1: tx, y1: 1, x2: tx, y2: iy1 }));
                g.appendChild(svgEl("line", { class: "eng-zone-tick", x1: tx, y1: iy2, x2: tx, y2: H - 1 }));
            }
        }

        // Row zones (D, C, B, A top-to-bottom on left & right)
        const rowLetters = ["D", "C", "B", "A"];
        const rows = rowLetters.length;
        const rowH = (iy2 - iy1) / rows;
        for (let r = 0; r < rows; r++) {
            const cy = iy1 + (r + 0.5) * rowH;
            const ltr = rowLetters[r];
            g.appendChild(svgEl("text", {
                class: "eng-zone-label",
                x: (ix1 / 2).toFixed(1),
                y: cy.toFixed(1),
                style: `font-size:${(11 * uiScale).toFixed(1)}px;`,
            }, [document.createTextNode(ltr)]));
            g.appendChild(svgEl("text", {
                class: "eng-zone-label",
                x: (ix2 + margin / 2).toFixed(1),
                y: cy.toFixed(1),
                style: `font-size:${(11 * uiScale).toFixed(1)}px;`,
            }, [document.createTextNode(ltr)]));
            if (r > 0) {
                const ty = (iy1 + r * rowH).toFixed(1);
                g.appendChild(svgEl("line", { class: "eng-zone-tick", x1: 1, y1: ty, x2: ix1, y2: ty }));
                g.appendChild(svgEl("line", { class: "eng-zone-tick", x1: ix2, y1: ty, x2: W - 1, y2: ty }));
            }
        }

        // Center registration arrows pointing inward (ASME Y14.1 standard)
        const midX = (ix1 + ix2) / 2;
        const midY = (iy1 + iy2) / 2;
        const aw = 4.5 * uiScale;
        const ah = Math.min(tickLen, margin * 0.42);
        // Top arrow
        g.appendChild(svgEl("polygon", {
            class: "eng-reg-arrow",
            points: `${midX.toFixed(1)},${iy1.toFixed(1)} ${(midX - aw).toFixed(1)},${(iy1 - ah).toFixed(1)} ${(midX + aw).toFixed(1)},${(iy1 - ah).toFixed(1)}`,
        }));
        // Bottom arrow
        g.appendChild(svgEl("polygon", {
            class: "eng-reg-arrow",
            points: `${midX.toFixed(1)},${iy2.toFixed(1)} ${(midX - aw).toFixed(1)},${(iy2 + ah).toFixed(1)} ${(midX + aw).toFixed(1)},${(iy2 + ah).toFixed(1)}`,
        }));
        // Left arrow
        g.appendChild(svgEl("polygon", {
            class: "eng-reg-arrow",
            points: `${ix1.toFixed(1)},${midY.toFixed(1)} ${(ix1 - ah).toFixed(1)},${(midY - aw).toFixed(1)} ${(ix1 - ah).toFixed(1)},${(midY + aw).toFixed(1)}`,
        }));
        // Right arrow
        g.appendChild(svgEl("polygon", {
            class: "eng-reg-arrow",
            points: `${ix2.toFixed(1)},${midY.toFixed(1)} ${(ix2 + ah).toFixed(1)},${(midY - aw).toFixed(1)} ${(ix2 + ah).toFixed(1)},${(midY + aw).toFixed(1)}`,
        }));

        svg.appendChild(g);
    }

    function appendEngineeringTitleBlock(svg, rect, page, sheetIndex, totalSheets, paper, opts, uiScale) {
        const { x, y, w, h } = rect;
        const g = svgEl("g", { class: "eng-title-block" });
        const s = (n) => Number((n * uiScale).toFixed(1));
        const padX = s(8);

        g.appendChild(svgEl("rect", { class: "eng-panel-bg", x, y, width: w, height: h }));

        // Row heights summing to h
        const hdrH = Math.round(h * 0.13);
        const titleH = Math.round(h * 0.28);
        const notesH = Math.round(h * 0.18);
        const meta1H = Math.round(h * 0.16);
        const meta2H = Math.round(h * 0.16);
        const verifyH = h - hdrH - titleH - notesH - meta1H - meta2H;

        // 1. Header bar
        g.appendChild(svgEl("rect", { class: "eng-panel-hdr", x, y, width: w, height: hdrH }));
        g.appendChild(svgEl("text", {
            class: "eng-panel-hdr-txt",
            x: x + padX,
            y: y + hdrH * 0.68,
            style: `font-size:${s(8.2)}px;`,
        }, [document.createTextNode("SIMPLE WIRING · AVIATION ELECTRICAL SCHEMATIC")]));

        // 2. Drawing Title + Sheet Title
        const yTitle = y + hdrH;
        g.appendChild(svgEl("line", { class: "eng-grid-line", x1: x, y1: yTitle + titleH, x2: x + w, y2: yTitle + titleH }));
        const maxTitleChars = Math.max(18, Math.floor((w - padX * 2) / (7.6 * uiScale)));
        const maxSheetChars = Math.max(22, Math.floor((w - padX * 2) / (5.8 * uiScale)));
        g.appendChild(svgEl("text", {
            class: "eng-tb-title",
            x: x + padX,
            y: yTitle + titleH * 0.48,
            style: `font-size:${s(13.2)}px;`,
        }, [document.createTextNode(truncateEngText(opts.title || "Avionics Wiring Schematic", maxTitleChars))]));
        g.appendChild(svgEl("text", {
            class: "eng-tb-sheet",
            x: x + padX,
            y: yTitle + titleH * 0.84,
            style: `font-size:${s(9.2)}px;`,
        }, [document.createTextNode(truncateEngText(`SHEET: ${page.name || `Sheet ${sheetIndex + 1}`}`, maxSheetChars))]));

        // 3. Aircraft / Systems / Notes
        const yNotes = yTitle + titleH;
        g.appendChild(svgEl("line", { class: "eng-grid-line", x1: x, y1: yNotes + notesH, x2: x + w, y2: yNotes + notesH }));
        g.appendChild(svgEl("text", {
            class: "eng-tb-label",
            x: x + padX,
            y: yNotes + s(9.5),
            style: `font-size:${s(6.5)}px;`,
        }, [document.createTextNode("SYSTEMS / AIRCRAFT NOTES")]));
        const maxNotesChars = Math.max(24, Math.floor((w - padX * 2) / (5.4 * uiScale)));
        g.appendChild(svgEl("text", {
            class: "eng-tb-val",
            x: x + padX,
            y: yNotes + notesH - s(5.5),
            style: `font-size:${s(8.8)}px;`,
        }, [document.createTextNode(truncateEngText(opts.notes || "Experimental / Custom Configuration", maxNotesChars))]));

        // 4. Metadata Row 1: DRAWN BY | DATE | REV | SCALE
        const yM1 = yNotes + notesH;
        g.appendChild(svgEl("line", { class: "eng-grid-line", x1: x, y1: yM1 + meta1H, x2: x + w, y2: yM1 + meta1H }));
        const todayIso = new Date().toISOString().slice(0, 10);
        const m1Cols = [
            { label: "DRAWN BY", val: opts.drawnBy || "—", frac: 0.40, mono: false },
            { label: "DATE", val: todayIso, frac: 0.26, mono: true },
            { label: "REV", val: opts.revision || "Rev A", frac: 0.18, mono: true },
            { label: "SCALE", val: "NTS", frac: 0.16, mono: true },
        ];
        let cx = x;
        m1Cols.forEach((col, idx) => {
            const cw = col.frac * w;
            if (idx > 0) {
                g.appendChild(svgEl("line", { class: "eng-grid-line", x1: cx, y1: yM1, x2: cx, y2: yM1 + meta1H }));
            }
            const maxChars = Math.max(5, Math.floor((cw - padX * 1.4) / (5.6 * uiScale)));
            g.appendChild(svgEl("text", {
                class: "eng-tb-label",
                x: cx + padX * 0.75,
                y: yM1 + s(8.5),
                style: `font-size:${s(6.3)}px;`,
            }, [document.createTextNode(col.label)]));
            g.appendChild(svgEl("text", {
                class: col.mono ? "eng-tb-val-mono" : "eng-tb-val",
                x: cx + padX * 0.75,
                y: yM1 + meta1H - s(4.5),
                style: `font-size:${s(8.8)}px;`,
            }, [document.createTextNode(truncateEngText(col.val, maxChars))]));
            cx += cw;
        });

        // 5. Metadata Row 2: DWG NO. | SIZE | SHEET X OF Y
        const yM2 = yM1 + meta1H;
        g.appendChild(svgEl("line", { class: "eng-grid-line", x1: x, y1: yM2 + meta2H, x2: x + w, y2: yM2 + meta2H }));
        const m2Cols = [
            { label: "DWG NO.", val: opts.drawingNumber || "SW-001", frac: 0.48 },
            { label: "SIZE", val: paper.sizeCode || "B", frac: 0.16 },
            { label: "SHEET", val: `SHEET ${sheetIndex + 1} OF ${totalSheets}`, frac: 0.36 },
        ];
        cx = x;
        m2Cols.forEach((col, idx) => {
            const cw = col.frac * w;
            if (idx > 0) {
                g.appendChild(svgEl("line", { class: "eng-grid-line", x1: cx, y1: yM2, x2: cx, y2: yM2 + meta2H }));
            }
            const maxChars = Math.max(4, Math.floor((cw - padX * 1.4) / (5.6 * uiScale)));
            g.appendChild(svgEl("text", {
                class: "eng-tb-label",
                x: cx + padX * 0.75,
                y: yM2 + s(8.5),
                style: `font-size:${s(6.3)}px;`,
            }, [document.createTextNode(col.label)]));
            g.appendChild(svgEl("text", {
                class: "eng-tb-val-mono",
                x: cx + padX * 0.75,
                y: yM2 + meta2H - s(4.5),
                style: `font-size:${s(8.8)}px;`,
            }, [document.createTextNode(truncateEngText(col.val, maxChars))]));
            cx += cw;
        });

        // 6. Verification bar
        const yV = yM2 + meta2H;
        g.appendChild(svgEl("rect", {
            x: x + 0.8,
            y: yV,
            width: w - 1.6,
            height: verifyH - 0.8,
            fill: "#f8fafc",
        }));
        g.appendChild(svgEl("text", {
            class: "eng-tb-verify",
            x: x + w / 2,
            y: yV + verifyH * 0.66,
            style: `font-size:${s(6.1)}px;`,
        }, [document.createTextNode("VERIFY ALL PINOUTS AGAINST OFFICIAL MANUFACTURER MANUALS")]));

        svg.appendChild(g);
    }

    function appendEngineeringLegend(svg, rect, page, isMono, uiScale) {
        const { x, y, w, h } = rect;
        const g = svgEl("g", { class: "eng-legend-block" });
        const s = (n) => Number((n * uiScale).toFixed(1));
        const hdrH = Math.round(h * 0.13);

        g.appendChild(svgEl("rect", { class: "eng-panel-bg", x, y, width: w, height: h }));
        g.appendChild(svgEl("rect", { class: "eng-panel-hdr", x, y, width: w, height: hdrH }));
        g.appendChild(svgEl("text", {
            class: "eng-panel-hdr-txt",
            x: x + s(8),
            y: y + hdrH * 0.68,
            style: `font-size:${s(8.2)}px;`,
        }, [document.createTextNode("WIRE COLOR & SYMBOL LEGEND")]));

        const bodyY = y + hdrH;
        const bodyH = h - hdrH;
        const splitX = x + Math.round(w * 0.62);
        g.appendChild(svgEl("line", { class: "eng-grid-line", x1: splitX, y1: bodyY, x2: splitX, y2: y + h }));

        // Left: Wire Color Codes (2 neat sub-columns, up to 10 items)
        g.appendChild(svgEl("text", {
            class: "eng-leg-subhdr",
            x: x + s(7),
            y: bodyY + s(11),
            style: `font-size:${s(6.8)}px;`,
        }, [document.createTextNode("WIRE COLOR CODES")]));

        const colorItems = collectSheetWireColorLegendItems(page).slice(0, 10);
        const leftW = splitX - x;
        const useTwoCols = leftW >= 210 * uiScale && colorItems.length > 5;
        const colsCount = useTwoCols ? 2 : 1;
        const maxPerCol = useTwoCols ? 5 : Math.min(6, colorItems.length);
        const colW = (leftW - s(14)) / colsCount;
        const rowTop = bodyY + s(21);
        const rowStep = Math.min(s(22), (bodyH - s(24)) / Math.max(1, maxPerCol));
        const swatchW = s(22);

        colorItems.slice(0, colsCount * maxPerCol).forEach((item, idx) => {
            const colIdx = Math.floor(idx / maxPerCol);
            const rowIdx = idx % maxPerCol;
            const ix = x + s(7) + colIdx * colW;
            const iy = rowTop + rowIdx * rowStep;

            // Swatch line
            const lineY = iy + s(3);
            if (isMono) {
                g.appendChild(svgEl("line", {
                    x1: ix, y1: lineY, x2: ix + swatchW, y2: lineY,
                    stroke: "#0f172a",
                    "stroke-width": item.stripeColor ? s(2.8) : s(2.0),
                    "stroke-linecap": "round",
                }));
                if (item.stripeColor) {
                    g.appendChild(svgEl("line", {
                        x1: ix + s(2), y1: lineY, x2: ix + swatchW - s(2), y2: lineY,
                        stroke: "#ffffff",
                        "stroke-width": s(1.1),
                        "stroke-dasharray": `${s(3.5)} ${s(4)}`,
                    }));
                }
            } else {
                if (isLightWireColor(item.color)) {
                    g.appendChild(svgEl("line", {
                        x1: ix, y1: lineY, x2: ix + swatchW, y2: lineY,
                        stroke: "#334155",
                        "stroke-width": s(3.8),
                        "stroke-linecap": "round",
                    }));
                }
                g.appendChild(svgEl("line", {
                    x1: ix, y1: lineY, x2: ix + swatchW, y2: lineY,
                    stroke: item.color,
                    "stroke-width": s(2.4),
                    "stroke-linecap": "round",
                }));
                if (item.stripeColor) {
                    g.appendChild(svgEl("line", {
                        x1: ix, y1: lineY, x2: ix + swatchW, y2: lineY,
                        stroke: item.stripeColor,
                        "stroke-width": s(2.1),
                        "stroke-dasharray": `${s(5)} ${s(5)}`,
                    }));
                }
            }

            const codeX = ix + swatchW + s(5);
            const availLabelW = colW - swatchW - s(10);
            const labelStr = availLabelW >= 96 * uiScale ? `${item.code} ${item.name}` : item.code;
            const maxC = Math.max(7, Math.floor(availLabelW / (4.8 * uiScale)));
            g.appendChild(svgEl("text", {
                class: "eng-leg-code",
                x: codeX,
                y: iy + s(5.5),
                style: `font-size:${s(7.4)}px;`,
            }, [document.createTextNode(truncateEngText(labelStr, maxC))]));
        });

        // Right: Standard Schematic Symbols
        const symX = splitX + s(7);
        g.appendChild(svgEl("text", {
            class: "eng-leg-subhdr",
            x: symX,
            y: bodyY + s(11),
            style: `font-size:${s(6.8)}px;`,
        }, [document.createTextNode("SYMBOLS")]));

        const symItems = [
            { kind: "shield", label: "Shielded Cable" },
            { kind: "stripe", label: "Striped / Pair" },
            { kind: "gnd", label: "Airframe Ground" },
            { kind: "power", label: "Power Bus (+V)" },
            { kind: "splice", label: "Wire Splice" },
            { kind: "nc", label: "No Connect (NC)" },
        ];
        const symStep = Math.min(s(20), (bodyH - s(20)) / symItems.length);
        const symTop = bodyY + s(21);
        const iconW = s(22);

        symItems.forEach((sym, idx) => {
            const sy = symTop + idx * symStep;
            const cy = sy + s(2.5);
            if (sym.kind === "shield") {
                g.appendChild(svgEl("line", { x1: symX, y1: cy, x2: symX + iconW, y2: cy, stroke: "#0f172a", "stroke-width": s(1.3) }));
                g.appendChild(svgEl("ellipse", {
                    cx: symX + iconW / 2, cy, rx: s(4), ry: s(5.5),
                    fill: "none", stroke: "#0f172a", "stroke-width": s(1.1), "stroke-dasharray": `${s(2.5)} ${s(1.5)}`,
                }));
            } else if (sym.kind === "stripe") {
                g.appendChild(svgEl("line", { x1: symX, y1: cy, x2: symX + iconW, y2: cy, stroke: isMono ? "#0f172a" : "#2563eb", "stroke-width": s(2.2) }));
                g.appendChild(svgEl("line", {
                    x1: symX, y1: cy, x2: symX + iconW, y2: cy,
                    stroke: "#ffffff", "stroke-width": s(1.1), "stroke-dasharray": `${s(3.5)} ${s(4)}`,
                }));
            } else if (sym.kind === "gnd") {
                const gx = symX + iconW / 2;
                g.appendChild(svgEl("path", {
                    d: `M ${gx} ${cy - s(5)} L ${gx} ${cy} M ${gx - s(6)} ${cy} L ${gx + s(6)} ${cy} M ${gx - s(4)} ${cy + s(2.5)} L ${gx + s(4)} ${cy + s(2.5)} M ${gx - s(2)} ${cy + s(5)} L ${gx + s(2)} ${cy + s(5)}`,
                    stroke: "#0f172a", "stroke-width": s(1.3), fill: "none", "stroke-linecap": "round",
                }));
            } else if (sym.kind === "power") {
                g.appendChild(svgEl("rect", {
                    x: symX + s(1), y: cy - s(4.5), width: iconW - s(2), height: s(9), rx: s(4.5),
                    fill: "#ffffff", stroke: isMono ? "#0f172a" : "#ef4444", "stroke-width": s(1.2),
                }));
                g.appendChild(svgEl("text", {
                    x: symX + iconW / 2, y: cy + s(2.3),
                    "text-anchor": "middle",
                    style: `fill:#0f172a;font-family:"SFMono-Regular",Menlo,monospace;font-size:${s(6.2)}px;font-weight:700;`,
                }, [document.createTextNode("+V")]));
            } else if (sym.kind === "splice") {
                g.appendChild(svgEl("line", { x1: symX, y1: cy, x2: symX + iconW, y2: cy, stroke: "#0f172a", "stroke-width": s(1.3) }));
                g.appendChild(svgEl("circle", {
                    cx: symX + iconW / 2, cy, r: s(3.2),
                    fill: isMono ? "#0f172a" : "#f59e0b", stroke: "#0f172a", "stroke-width": s(1.0),
                }));
            } else if (sym.kind === "nc") {
                g.appendChild(svgEl("rect", {
                    x: symX + s(1), y: cy - s(4.5), width: iconW - s(2), height: s(9), rx: s(4.5),
                    fill: "#ffffff", stroke: "#475569", "stroke-width": s(1.1),
                }));
                g.appendChild(svgEl("text", {
                    x: symX + iconW / 2, y: cy + s(2.3),
                    "text-anchor": "middle",
                    style: `fill:#0f172a;font-family:"SFMono-Regular",Menlo,monospace;font-size:${s(6.2)}px;font-weight:700;`,
                }, [document.createTextNode("NC")]));
            }
            const maxSymChars = Math.max(8, Math.floor((x + w - (symX + iconW + s(8))) / (4.5 * uiScale)));
            g.appendChild(svgEl("text", {
                class: "eng-leg-name",
                x: symX + iconW + s(5),
                y: sy + s(5.2),
                style: `font-size:${s(7.4)}px;`,
            }, [document.createTextNode(truncateEngText(sym.label, maxSymChars))]));
        });

        svg.appendChild(g);
    }

    function appendEngineeringSchedule(svg, rect, rows, uiScale) {
        if (!rows || rows.length === 0) return;
        const { x, y, w, h } = rect;
        const g = svgEl("g", { class: "eng-schedule-block" });
        const s = (n) => Number((n * uiScale).toFixed(1));
        const hdrH = Math.round(h * 0.13);
        const colHdrH = Math.round(s(16));

        g.appendChild(svgEl("rect", { class: "eng-panel-bg", x, y, width: w, height: h }));
        g.appendChild(svgEl("rect", { class: "eng-panel-hdr", x, y, width: w, height: hdrH }));
        g.appendChild(svgEl("text", {
            class: "eng-panel-hdr-txt",
            x: x + s(8),
            y: y + hdrH * 0.68,
            style: `font-size:${s(8.2)}px;`,
        }, [document.createTextNode(`COMPONENT & BREAKER SCHEDULE (${rows.length})`)]));

        const thY = y + hdrH;
        g.appendChild(svgEl("rect", { x: x + 0.8, y: thY, width: w - 1.6, height: colHdrH, fill: "#f8fafc" }));
        g.appendChild(svgEl("line", { class: "eng-grid-line", x1: x, y1: thY + colHdrH, x2: x + w, y2: thY + colHdrH }));

        const showPinsCol = w >= 420 * uiScale;
        const cols = showPinsCol
            ? [
                { key: "name", label: "COMPONENT", frac: 0.34, muted: false },
                { key: "connectors", label: "CONNECTORS", frac: 0.34, muted: true },
                { key: "pinCount", label: "PINS", frac: 0.09, muted: true },
                { key: "breakers", label: "BREAKERS / FUSES", frac: 0.23, muted: true },
            ]
            : [
                { key: "name", label: "COMPONENT", frac: 0.40, muted: false },
                { key: "connectors", label: "CONNECTORS", frac: 0.34, muted: true },
                { key: "breakers", label: "BREAKERS", frac: 0.26, muted: true },
            ];

        let cx = x;
        cols.forEach((col, idx) => {
            col.x = cx;
            col.w = col.frac * w;
            if (idx > 0) {
                g.appendChild(svgEl("line", { class: "eng-grid-line-light", x1: cx, y1: thY, x2: cx, y2: y + h }));
            }
            g.appendChild(svgEl("text", {
                class: "eng-sched-th",
                x: cx + s(6),
                y: thY + colHdrH * 0.7,
                style: `font-size:${s(6.8)}px;`,
            }, [document.createTextNode(col.label)]));
            cx += col.w;
        });

        const bodyTop = thY + colHdrH;
        const bodyAvailH = h - hdrH - colHdrH;
        const rowH = Math.max(s(15.5), Math.min(s(19), bodyAvailH / Math.max(1, Math.min(rows.length, 7))));
        const maxRows = Math.max(1, Math.floor(bodyAvailH / rowH));
        const hasOverflow = rows.length > maxRows;
        const visibleRows = hasOverflow ? rows.slice(0, maxRows - 1) : rows;

        visibleRows.forEach((row, rIdx) => {
            const ry = bodyTop + rIdx * rowH;
            if (rIdx > 0) {
                g.appendChild(svgEl("line", { class: "eng-grid-line-light", x1: x, y1: ry, x2: x + w, y2: ry }));
            }
            cols.forEach((col) => {
                const rawVal = col.key === "pinCount" ? String(row.pinCount) : String(row[col.key] || "");
                const charPx = col.muted ? 4.6 * uiScale : 5.0 * uiScale;
                const maxC = Math.max(4, Math.floor((col.w - s(10)) / charPx));
                g.appendChild(svgEl("text", {
                    class: col.muted ? "eng-sched-td-muted" : "eng-sched-td",
                    x: col.x + s(6),
                    y: ry + rowH * 0.68,
                    style: `font-size:${s(col.muted ? 7.2 : 7.8)}px;`,
                }, [document.createTextNode(truncateEngText(rawVal, maxC))]));
            });
        });

        if (hasOverflow) {
            const ry = bodyTop + visibleRows.length * rowH;
            g.appendChild(svgEl("line", { class: "eng-grid-line-light", x1: x, y1: ry, x2: x + w, y2: ry }));
            const rem = rows.length - visibleRows.length;
            g.appendChild(svgEl("text", {
                class: "eng-sched-td-muted",
                x: x + s(6),
                y: ry + rowH * 0.68,
                style: `font-size:${s(7.2)}px;`,
            }, [document.createTextNode(`+ ${rem} additional component${rem === 1 ? "" : "s"} on sheet (see CSV export for full BOM)`)]));
        }

        svg.appendChild(g);
    }

    function buildEngineeringDrawingSvg(page, sheetIndex, totalSheets, opts) {
        const paper = DRAWING_PAPER_SIZES[opts.paperSize] || DRAWING_PAPER_SIZES["ansi-b"];
        const isMono = opts.style === "monochrome";
        const W = paper.w;
        const H = paper.h;
        const uiScale = W < 1300 ? 0.78 : (W > 1900 ? 1.14 : 1.0);
        const frameMargin = opts.showZoneGrid ? Math.round(36 * uiScale) : Math.round(18 * uiScale);
        const ix1 = frameMargin;
        const iy1 = frameMargin;
        const ix2 = W - frameMargin;
        const iy2 = H - frameMargin;
        const innerW = ix2 - ix1;
        const innerH = iy2 - iy1;
        const pad = Math.round(14 * uiScale);
        const sheetPrefix = `eng-s${sheetIndex}`;

        const svg = svgEl("svg", {
            xmlns: SVG_NS,
            viewBox: `0 0 ${W} ${H}`,
            width: paper.svgW,
            height: paper.svgH,
            role: "img",
            "aria-label": `${opts.title || "Wiring Schematic"} — ${page.name || `Sheet ${sheetIndex + 1}`}`,
        });

        // Self-contained stylesheet
        svg.appendChild(svgEl("style", null, [document.createTextNode(buildEngineeringDrawingCss(isMono))]));

        // Pure crisp white drafting sheet background
        svg.appendChild(svgEl("rect", { class: "eng-paper", x: 0, y: 0, width: W, height: H }));

        // Determine bottom engineering band layout (Title Block, Legend, Schedule)
        const connectedPinKeys = buildConnectedPinKeySet(page);
        const scheduleRows = opts.showSchedule
            ? collectSheetScheduleRows(page, connectedPinKeys, Boolean(opts.hideUnconnectedPins))
            : [];
        const hasTitle = Boolean(opts.showTitleBlock);
        const hasLegend = Boolean(opts.showLegend);
        const hasSchedule = Boolean(opts.showSchedule && scheduleRows.length > 0);
        const hasAnyBottom = hasTitle || hasLegend || hasSchedule;
        const bottomH = hasAnyBottom ? Math.round(170 * uiScale) : 0;
        const blockGap = Math.round(8 * uiScale);

        let tbRect = null;
        let legRect = null;
        let schedRect = null;

        if (hasAnyBottom) {
            const by = iy2 - bottomH;
            const tbW = hasTitle ? Math.min(Math.round(500 * uiScale), Math.round(innerW * 0.36)) : 0;
            const legW = hasLegend
                ? Math.min(
                    Math.round((hasSchedule ? 430 : 540) * uiScale),
                    Math.round(innerW * (hasSchedule ? 0.30 : 0.45))
                )
                : 0;

            if (hasTitle) {
                tbRect = { x: ix2 - tbW, y: by, w: tbW, h: bottomH };
            }
            if (hasLegend) {
                legRect = { x: ix1, y: by, w: legW, h: bottomH };
            }
            if (hasSchedule) {
                const sx1 = hasLegend ? (legRect.x + legRect.w + blockGap) : ix1;
                const sx2 = hasTitle ? (tbRect.x - blockGap) : ix2;
                const availSchedW = sx2 - sx1;
                if (availSchedW >= 180 * uiScale) {
                    const maxSchedW = (!hasTitle && !hasLegend) ? Math.min(availSchedW, Math.round(760 * uiScale)) : availSchedW;
                    schedRect = { x: sx1, y: by, w: maxSchedW, h: bottomH };
                }
            }
        }

        // Strict zero-overlap safe drawing area strictly above the bottom engineering band
        const safeRect = {
            x: ix1 + pad,
            y: iy1 + pad,
            w: Math.max(120, innerW - pad * 2),
            h: Math.max(120, innerH - (hasAnyBottom ? bottomH + pad : 0) - pad * 2),
        };

        // ClipPath guaranteeing schematic content can NEVER touch title block, legend, schedule, or frame
        const clipId = `${sheetPrefix}-safe-clip`;
        const defs = svgEl("defs");
        const clipPath = svgEl("clipPath", { id: clipId });
        clipPath.appendChild(svgEl("rect", {
            x: safeRect.x,
            y: safeRect.y,
            width: safeRect.w,
            height: safeRect.h,
        }));
        defs.appendChild(clipPath);
        svg.appendChild(defs);

        // Capture & fit clean schematic layers for this page
        const { contentGroup, bbox } = captureCleanSchematicLayers(page, opts, sheetPrefix);
        const schematicWrap = svgEl("g", {
            class: "eng-schematic-viewport",
            "clip-path": `url(#${clipId})`,
        });

        if (bbox && bbox.width > 0 && bbox.height > 0) {
            const marginPad = 24;
            const bw = bbox.width + marginPad * 2;
            const bh = bbox.height + marginPad * 2;
            const scale = Math.min(safeRect.w / bw, safeRect.h / bh, 1.25);
            const scaledW = bw * scale;
            const scaledH = bh * scale;
            const tx = safeRect.x + (safeRect.w - scaledW) / 2 - (bbox.x - marginPad) * scale;
            const ty = safeRect.y + (safeRect.h - scaledH) / 2 - (bbox.y - marginPad) * scale;
            contentGroup.setAttribute("transform", `translate(${tx.toFixed(2)}, ${ty.toFixed(2)}) scale(${scale.toFixed(4)})`);
            schematicWrap.appendChild(contentGroup);
        } else {
            schematicWrap.appendChild(svgEl("text", {
                class: "eng-empty-watermark",
                x: (safeRect.x + safeRect.w / 2).toFixed(1),
                y: (safeRect.y + safeRect.h / 2).toFixed(1),
            }, [document.createTextNode("EMPTY SCHEMATIC SHEET")]));
        }
        svg.appendChild(schematicWrap);

        // Draw frame / zone border
        if (opts.showZoneGrid) {
            appendEngineeringZoneBorder(svg, paper, frameMargin, uiScale);
        } else {
            svg.appendChild(svgEl("rect", {
                class: "eng-inner-border",
                x: ix1, y: iy1, width: innerW, height: innerH,
            }));
        }

        // Draw bottom engineering panels
        if (legRect) appendEngineeringLegend(svg, legRect, page, isMono, uiScale);
        if (schedRect) appendEngineeringSchedule(svg, schedRect, scheduleRows, uiScale);
        if (tbRect) appendEngineeringTitleBlock(svg, tbRect, page, sheetIndex, totalSheets, paper, opts, uiScale);

        const xml = `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(svg)}`;
        let totalPins = 0;
        let connectedPins = 0;
        let shownPins = 0;
        for (const b of page.boxes || []) {
            const hideForBox = Boolean(opts.hideUnconnectedPins || b.hideUnpopulatedPins);
            for (const c of b.connectors || []) {
                for (const p of c.pins || []) {
                    totalPins += 1;
                    const isConn = connectedPinKeys.has(pinKey(b.id, c.id, p.id));
                    if (isConn) connectedPins += 1;
                    if (!hideForBox || isConn) shownPins += 1;
                }
            }
        }
        const stats = {
            boxes: (page.boxes || []).length,
            wires: (page.wires || []).length,
            connectors: (page.boxes || []).reduce((s, b) => s + (b.connectors?.length || 0), 0),
            pins: totalPins,
            connectedPins,
            shownPins,
        };
        return { svgEl: svg, xml, paper, stats };
    }

    function readDrawingExportOptionsFromDom() {
        return {
            paperSize: document.getElementById("drawingPaperSizeSelect")?.value || "ansi-b",
            style: document.getElementById("drawingStyleSelect")?.value === "monochrome" ? "monochrome" : "color",
            scope: document.getElementById("drawingScopeSelect")?.value === "all" ? "all" : "current",
            showZoneGrid: Boolean(document.getElementById("drawingOptZoneGrid")?.checked),
            showTitleBlock: Boolean(document.getElementById("drawingOptTitleBlock")?.checked),
            showLegend: Boolean(document.getElementById("drawingOptLegend")?.checked),
            showWireSpecs: Boolean(document.getElementById("drawingOptWireSpecs")?.checked),
            showSchedule: Boolean(document.getElementById("drawingOptSchedule")?.checked),
            hideUnconnectedPins: Boolean(document.getElementById("dwgOptHideUnconnected")?.checked),
            singleColumnConnectors: Boolean(document.getElementById("dwgOptSingleColConnectors")?.checked),
            title: (document.getElementById("drawingTitleInput")?.value || "").trim() || state.project?.name || "Avionics Wiring Schematic",
            drawnBy: (document.getElementById("drawingDrawnByInput")?.value || "").trim(),
            revision: (document.getElementById("drawingRevInput")?.value || "").trim() || "Rev A",
            drawingNumber: (document.getElementById("drawingNumberInput")?.value || "").trim() || "SW-001",
            notes: (document.getElementById("drawingNotesInput")?.value || "").trim(),
        };
    }

    function openDrawingExportModal(initialScope = "current") {
        const modal = document.getElementById("drawingExportModal");
        if (!modal || !state.project || !Array.isArray(state.project.pages) || state.project.pages.length === 0) return;

        const defs = getDrawingSettingsDefaults();
        const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
        const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };

        setVal("drawingPaperSizeSelect", defs.paperSize);
        setVal("drawingStyleSelect", defs.style);
        setVal("drawingScopeSelect", initialScope === "all" ? "all" : "current");
        setChk("drawingOptZoneGrid", defs.showZoneGrid);
        setChk("drawingOptTitleBlock", defs.showTitleBlock);
        setChk("drawingOptLegend", defs.showLegend);
        setChk("drawingOptWireSpecs", defs.showWireSpecs);
        setChk("drawingOptSchedule", defs.showSchedule);
        setChk("dwgOptHideUnconnected", defs.hideUnconnectedPins);
        setChk("dwgOptSingleColConnectors", defs.singleColumnConnectors);
        setVal("drawingTitleInput", defs.title);
        setVal("drawingDrawnByInput", defs.drawnBy);
        setVal("drawingRevInput", defs.revision);
        setVal("drawingNumberInput", defs.drawingNumber);
        setVal("drawingNotesInput", defs.notes);

        const pages = state.project.pages || [];
        const activeIdx = Math.max(0, pages.findIndex((p) => p.id === state.activePageId));
        state.drawingExport.previewSheetIdx = activeIdx;
        state.drawingExport.zoom = 1;
        state.drawingExport.lastPaperSize = defs.paperSize;

        modal.hidden = false;
        renderDrawingExportPreview();
        requestAnimationFrame(() => {
            if (state.drawingExport.lastResult) {
                computeDrawingPreviewBaseFit(state.drawingExport.lastResult.paper);
                applyDrawingPreviewZoom(state.drawingExport.zoom);
            }
            document.getElementById("exportDrawingPdfBtn")?.focus();
        });
    }

    function closeDrawingExportModal() {
        const modal = document.getElementById("drawingExportModal");
        if (modal) modal.hidden = true;
        state.drawingExport.zoom = 1;
        if (state.drawingExport.debounceTimer) {
            clearTimeout(state.drawingExport.debounceTimer);
            state.drawingExport.debounceTimer = null;
        }
    }

    function computeDrawingPreviewBaseFit(paper) {
        const mat = document.getElementById("drawingPreviewMat");
        const aspect = (paper?.w || 1700) / (paper?.h || 1100);
        const pad = 36;
        const availW = Math.max(240, (mat && mat.clientWidth > 60 ? mat.clientWidth : 940) - pad);
        const availH = Math.max(180, (mat && mat.clientHeight > 60 ? mat.clientHeight : 600) - pad);
        const fitW = Math.min(availW, availH * aspect);
        const fitH = fitW / aspect;
        state.drawingExport.baseFitW = fitW;
        state.drawingExport.baseFitH = fitH;
        return { fitW, fitH };
    }

    function syncDrawingZoomControlsUi() {
        const z = state.drawingExport.zoom || 1;
        const isFit = z <= 1.01;
        const pctBtn = document.getElementById("drawingZoomPctBtn");
        const outBtn = document.getElementById("drawingZoomOutBtn");
        const inBtn = document.getElementById("drawingZoomInBtn");
        const fitBtn = document.getElementById("drawingZoomFitBtn");
        const mat = document.getElementById("drawingPreviewMat");
        if (pctBtn) pctBtn.textContent = isFit ? "Fit" : `${Math.round(z * 100)}%`;
        if (outBtn) outBtn.disabled = isFit;
        if (inBtn) inBtn.disabled = z >= 3.99;
        if (fitBtn) fitBtn.disabled = isFit;
        if (mat) mat.classList.toggle("is-zoomed", !isFit);
    }

    function applyDrawingPreviewZoom(nextZoom, anchorClient = null) {
        const mat = document.getElementById("drawingPreviewMat");
        const stage = document.getElementById("drawingPreviewStage");
        const paper = state.drawingExport.lastResult?.paper;
        if (!mat || !stage || !paper) return;

        let z = Math.max(1.0, Math.min(4.0, Number(nextZoom) || 1.0));
        if (z < 1.02) z = 1.0;

        if (!state.drawingExport.baseFitW || !state.drawingExport.baseFitH) {
            computeDrawingPreviewBaseFit(paper);
        }
        const { baseFitW, baseFitH } = state.drawingExport;

        // Capture normalized anchor inside stage BEFORE resizing so cursor stays locked on exact text
        let anchorRelX = 0.5;
        let anchorRelY = 0.5;
        let targetClientX = null;
        let targetClientY = null;
        const prevSr = stage.getBoundingClientRect();
        const matRect = mat.getBoundingClientRect();
        if (prevSr.width > 1 && prevSr.height > 1) {
            if (anchorClient && Number.isFinite(anchorClient.clientX) && Number.isFinite(anchorClient.clientY)) {
                targetClientX = anchorClient.clientX;
                targetClientY = anchorClient.clientY;
            } else {
                targetClientX = matRect.left + matRect.width / 2;
                targetClientY = matRect.top + matRect.height / 2;
            }
            anchorRelX = Math.max(0, Math.min(1, (targetClientX - prevSr.left) / prevSr.width));
            anchorRelY = Math.max(0, Math.min(1, (targetClientY - prevSr.top) / prevSr.height));
        }

        state.drawingExport.zoom = z;
        const newW = Math.round(baseFitW * z);
        const newH = Math.round(baseFitH * z);
        stage.style.width = `${newW}px`;
        stage.style.height = `${newH}px`;
        syncDrawingZoomControlsUi();

        if (z <= 1.01) {
            mat.scrollLeft = 0;
            mat.scrollTop = 0;
        } else if (targetClientX !== null && targetClientY !== null) {
            const nextSr = stage.getBoundingClientRect();
            const newPtX = nextSr.left + anchorRelX * nextSr.width;
            const newPtY = nextSr.top + anchorRelY * nextSr.height;
            mat.scrollLeft += newPtX - targetClientX;
            mat.scrollTop += newPtY - targetClientY;
        }
    }

    function stepDrawingPreviewZoom(dir) {
        const stops = [1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0];
        const cur = state.drawingExport.zoom || 1.0;
        if (dir > 0) {
            const next = stops.find((s) => s > cur + 0.05) || 4.0;
            applyDrawingPreviewZoom(next);
        } else {
            let prev = 1.0;
            for (const s of stops) {
                if (s < cur - 0.05) prev = s;
            }
            applyDrawingPreviewZoom(prev);
        }
    }

    function getDrawingTargetPagesAndPreviewIndex(opts) {
        const pages = state.project?.pages || [];
        if (pages.length === 0) return { pages: [], previewIdx: 0 };
        if (opts.scope === "all") {
            const idx = Math.max(0, Math.min(pages.length - 1, state.drawingExport.previewSheetIdx || 0));
            return { pages, previewIdx: idx };
        }
        const cur = activePage() || pages[0];
        return { pages: [cur], previewIdx: 0 };
    }

    function renderDrawingExportPreview() {
        const stage = document.getElementById("drawingPreviewStage");
        const metaEl = document.getElementById("drawingPreviewMeta");
        const sheetNav = document.getElementById("drawingPreviewSheetWrap");
        const sheetLbl = document.getElementById("drawingPreviewSheetLabel");
        const prevBtn = document.getElementById("drawingPrevSheetBtn");
        const nextBtn = document.getElementById("drawingNextSheetBtn");
        if (!stage || !state.project) return;

        const opts = readDrawingExportOptionsFromDom();
        saveDrawingSettingsToProject(opts);
        const { pages, previewIdx } = getDrawingTargetPagesAndPreviewIndex(opts);
        if (pages.length === 0) return;

        const mat = document.getElementById("drawingPreviewMat");
        const paperChanged = Boolean(state.drawingExport.lastPaperSize && state.drawingExport.lastPaperSize !== opts.paperSize);
        state.drawingExport.lastPaperSize = opts.paperSize;
        if (paperChanged) state.drawingExport.zoom = 1;
        const prevScrollLeft = !paperChanged && mat ? mat.scrollLeft : 0;
        const prevScrollTop = !paperChanged && mat ? mat.scrollTop : 0;

        const page = pages[previewIdx];
        const result = buildEngineeringDrawingSvg(page, previewIdx, pages.length, opts);
        state.drawingExport.lastResult = result;

        // Render responsive vector-crisp preview SVG inside paper frame at exact aspect & zoom
        const aspect = result.paper.w / result.paper.h;
        stage.style.setProperty("--dwg-aspect", aspect.toFixed(5));
        stage.style.aspectRatio = `${result.paper.w} / ${result.paper.h}`;
        const previewSvg = result.svgEl.cloneNode(true);
        previewSvg.setAttribute("width", "100%");
        previewSvg.setAttribute("height", "100%");
        previewSvg.setAttribute("preserveAspectRatio", "xMidYMid meet");
        stage.replaceChildren(previewSvg);

        const { fitW, fitH } = computeDrawingPreviewBaseFit(result.paper);
        const curZoom = state.drawingExport.zoom || 1;
        stage.style.width = `${Math.round(fitW * curZoom)}px`;
        stage.style.height = `${Math.round(fitH * curZoom)}px`;
        syncDrawingZoomControlsUi();
        if (mat) {
            if (curZoom <= 1.01) {
                mat.scrollLeft = 0;
                mat.scrollTop = 0;
            } else {
                mat.scrollLeft = prevScrollLeft;
                mat.scrollTop = prevScrollTop;
            }
        }

        if (sheetNav) {
            const showNav = opts.scope === "all" && pages.length > 1;
            sheetNav.hidden = !showNav;
            if (showNav) {
                if (sheetLbl) sheetLbl.textContent = `Sheet ${previewIdx + 1} of ${pages.length}`;
                if (prevBtn) prevBtn.disabled = previewIdx <= 0;
                if (nextBtn) nextBtn.disabled = previewIdx >= pages.length - 1;
            }
        }

        const pdfBtn = document.getElementById("exportDrawingPdfBtn");
        if (pdfBtn) {
            pdfBtn.textContent = opts.scope === "all" && pages.length > 1
                ? `🖨 Print / Save PDF (${pages.length} Sheets)`
                : "🖨 Print / Save PDF";
        }

        if (metaEl) {
            const styleLabel = opts.style === "monochrome" ? "Technical Monochrome (B&W)" : "Avionics Manual (Color)";
            const pinSummary = opts.hideUnconnectedPins
                ? `${result.stats.connectedPins} connected / ${result.stats.pins} total pins`
                : (result.stats.shownPins < result.stats.pins
                    ? `${result.stats.shownPins} shown / ${result.stats.pins} total pins`
                    : `${result.stats.pins} pins`);
            metaEl.replaceChildren(
                domEl("span", { textContent: `${result.paper.label} · ${styleLabel}` }),
                domEl("span", { textContent: `Sheet ${previewIdx + 1}/${pages.length}: ${page.name} (${result.stats.boxes} boxes · ${result.stats.wires} wires · ${pinSummary})` })
            );
        }
    }

    function scheduleDrawingExportPreview() {
        if (state.drawingExport.debounceTimer) {
            clearTimeout(state.drawingExport.debounceTimer);
        }
        state.drawingExport.debounceTimer = setTimeout(() => {
            state.drawingExport.debounceTimer = null;
            renderDrawingExportPreview();
        }, 75);
    }

    function buildDrawingFileSlug(opts, page) {
        const proj = (opts.title || state.project?.name || "wiring_drawing")
            .replace(/[^a-zA-Z0-9_-]+/g, "_")
            .replace(/^_+|_+$/g, "")
            .slice(0, 48) || "wiring_drawing";
        const sht = (page?.name || "sheet")
            .replace(/[^a-zA-Z0-9_-]+/g, "_")
            .replace(/^_+|_+$/g, "")
            .slice(0, 32) || "sheet";
        const sty = opts.style === "monochrome" ? "bw" : "color";
        return `${proj}_${sht}_${sty}`;
    }

    function exportDrawingSvg() {
        const opts = readDrawingExportOptionsFromDom();
        const { pages, previewIdx } = getDrawingTargetPagesAndPreviewIndex(opts);
        if (pages.length === 0) return;
        const page = pages[previewIdx];
        const result = buildEngineeringDrawingSvg(page, previewIdx, pages.length, opts);
        const blob = new Blob([result.xml], { type: "image/svg+xml;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = domEl("a", { href: url, download: `${buildDrawingFileSlug(opts, page)}.svg` });
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    async function exportDrawingPng() {
        const opts = readDrawingExportOptionsFromDom();
        const { pages, previewIdx } = getDrawingTargetPagesAndPreviewIndex(opts);
        if (pages.length === 0) return;
        const page = pages[previewIdx];
        const result = buildEngineeringDrawingSvg(page, previewIdx, pages.length, opts);

        const targetW = 2800;
        const targetH = Math.round((result.paper.h / result.paper.w) * targetW);
        const svgBlob = new Blob([result.xml], { type: "image/svg+xml;charset=utf-8" });
        const svgUrl = URL.createObjectURL(svgBlob);

        try {
            const img = await new Promise((resolve, reject) => {
                const i = new Image();
                i.onload = () => resolve(i);
                i.onerror = (err) => reject(err);
                i.src = svgUrl;
            });
            const canvas = document.createElement("canvas");
            canvas.width = targetW;
            canvas.height = targetH;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, targetW, targetH);
            ctx.drawImage(img, 0, 0, targetW, targetH);

            const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
            if (!pngBlob) return;
            const pngUrl = URL.createObjectURL(pngBlob);
            const a = domEl("a", { href: pngUrl, download: `${buildDrawingFileSlug(opts, page)}.png` });
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(pngUrl), 1000);
        } catch (err) {
            console.error("High-res PNG export failed:", err);
        } finally {
            URL.revokeObjectURL(svgUrl);
        }
    }

    function escapeHtmlText(str) {
        return String(str || "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    function buildEngineeringPrintDocumentHtml(opts) {
        const { pages } = getDrawingTargetPagesAndPreviewIndex(opts);
        const paper = DRAWING_PAPER_SIZES[opts.paperSize] || DRAWING_PAPER_SIZES["ansi-b"];
        const sheetsHtml = pages.map((page, idx) => {
            const res = buildEngineeringDrawingSvg(page, idx, pages.length, opts);
            const svgMarkup = new XMLSerializer().serializeToString(res.svgEl);
            return `<section class="print-sheet">${svgMarkup}</section>`;
        }).join("\n");

        const docTitle = escapeHtmlText(opts.title || "Simple Wiring — Engineering Drawing");
        const sheetSummary = `${pages.length} sheet${pages.length === 1 ? "" : "s"} · ${escapeHtmlText(paper.label)} Landscape`;

        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>${docTitle}</title>
<style>
@page { size: ${paper.cssSize}; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #cbd5e1; font-family: "Helvetica Neue", Helvetica, Arial, sans-serif; }
.print-toolbar {
    position: sticky; top: 0; z-index: 10;
    display: flex; align-items: center; justify-content: space-between; gap: 1rem;
    padding: 0.65rem 1.1rem; background: #0f172a; color: #f8fafc;
    box-shadow: 0 2px 10px rgba(0,0,0,0.25);
}
.print-toolbar-title { font-weight: 700; font-size: 0.9rem; }
.print-toolbar-sub { font-size: 0.78rem; color: #94a3b8; margin-left: 0.6rem; }
.print-toolbar-btn {
    border: none; border-radius: 6px; padding: 0.45rem 0.95rem;
    background: #0284c7; color: #ffffff; font-weight: 700; font-size: 0.82rem; cursor: pointer;
}
.print-toolbar-btn:hover { background: #0369a1; }
.print-sheet {
    width: ${paper.svgW};
    height: ${paper.svgH};
    margin: 18px auto;
    background: #ffffff;
    box-shadow: 0 10px 30px rgba(15, 23, 42, 0.28);
    overflow: hidden;
    page-break-after: always;
    break-after: page;
}
.print-sheet:last-child { page-break-after: auto; break-after: auto; }
.print-sheet > svg { display: block; width: 100%; height: 100%; }
@media print {
    html, body { background: #ffffff; }
    .print-toolbar { display: none !important; }
    .print-sheet { margin: 0; box-shadow: none; width: ${paper.svgW}; height: ${paper.svgH}; }
}
</style>
</head>
<body>
<div class="print-toolbar">
    <div><span class="print-toolbar-title">${docTitle}</span><span class="print-toolbar-sub">${sheetSummary}</span></div>
    <button type="button" class="print-toolbar-btn" onclick="window.print()">🖨 Print / Save as PDF</button>
</div>
${sheetsHtml}
</body>
</html>`;
    }

    function exportDrawingPdf() {
        const opts = readDrawingExportOptionsFromDom();
        const html = buildEngineeringPrintDocumentHtml(opts);
        const win = window.open("", "_blank");
        if (win && win.document) {
            win.document.open();
            win.document.write(html);
            win.document.close();
            setTimeout(() => {
                try {
                    win.focus();
                    win.print();
                } catch (_) {}
            }, 250);
            return;
        }
        // Popup-blocked fallback: hidden print iframe
        let frame = document.getElementById("drawingPrintFrame");
        if (!frame) {
            frame = document.createElement("iframe");
            frame.id = "drawingPrintFrame";
            frame.style.position = "fixed";
            frame.style.width = "0";
            frame.style.height = "0";
            frame.style.border = "0";
            frame.style.opacity = "0";
            frame.style.pointerEvents = "none";
            document.body.appendChild(frame);
        }
        const fdoc = frame.contentWindow?.document;
        if (fdoc) {
            fdoc.open();
            fdoc.write(html);
            fdoc.close();
            setTimeout(() => {
                try {
                    frame.contentWindow?.focus();
                    frame.contentWindow?.print();
                } catch (_) {}
            }, 250);
        }
    }

    function exportProjectJson() {
        if (!state.auth.authenticated) {
            openAuthModal("login");
            return;
        }
        if (!state.project) return;
        const blob = new Blob([JSON.stringify(state.project, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = domEl("a", { href: url, download: "wiring_project.json" });
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }

    function exportProjectCsv() {
        if (!state.auth.authenticated) {
            openAuthModal("login");
            return;
        }
        if (!state.project) return;
        const data = collectComponentsPinData("project");
        const csv = buildPinoutCsv(data.flatRows);
        const projName = (state.project.name || "wiring_project").replace(/[^a-zA-Z0-9_-]+/g, "_");
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = domEl("a", { href: url, download: `${projName}_wiring.csv` });
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }

    function syncActiveProjectLabel() {
        const nameEl = document.getElementById("activeProjectName");
        if (nameEl && state.project) {
            nameEl.textContent = state.project.name || "Untitled Wiring Project";
        }
    }

    async function loadCurrentProject() {
        const resp = await fetch("/api/project");
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const proj = await resp.json();
        state.project = proj;
        state.activeProjectId = proj.projectId || null;
        const matchedInitial = state.pendingInitialSheetSlug
            ? resolveSheetBySlug(state.project, state.pendingInitialSheetSlug)
            : null;
        if (state.auth.authenticated || matchedInitial) {
            state.pendingInitialSheetSlug = "";
        }
        state.activePageId = matchedInitial?.id || proj.pages?.[0]?.id || null;
        state.selection = null;
        state.selectedConnector = null;
        state.pendingAutoConnect = null;
        state.multiSelectedIds.clear();
        state.undoStack = [];
        state.redoStack = [];
        markDirty(false);
        syncActiveProjectLabel();
        syncProjectSettingsBadge();
        renderAvionicsLibraryPalette();
        if (state.activePageId) recomputePagePinIndex(activePage());
        fitViewToContent();
        renderAll();
        schedulePostLayoutSvgRefresh(true);
    }

    async function saveProjectToServer(options = {}) {
        const { silent = false } = options || {};
        if (!state.project) return;
        if (!state.auth.authenticated) {
            if (!silent) {
                state.pendingSaveAfterAuth = true;
                openAuthModal("register");
            }
            return;
        }
        if (state.saving) {
            if (silent) state.pendingAutoSave = true;
            return;
        }
        const targetRevision = state.editRevision;
        const targetProjectId = state.activeProjectId;
        cancelPendingAutoSave();
        state.saving = true;
        state.lastSaveError = "";
        updateSaveStatusPill();
        const saveBtn = document.getElementById("saveBtn");
        if (saveBtn) saveBtn.disabled = true;
        try {
            let resp;
            if (targetProjectId) {
                resp = await fetch(`/api/projects/${encodeURIComponent(targetProjectId)}`, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        name: state.project.name || "Untitled Wiring Project",
                        data: state.project,
                    }),
                });
            } else {
                resp = await fetch("/api/project", {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ ...state.project, projectId: targetProjectId }),
                });
            }
            if (resp.status === 401) {
                state.auth.authenticated = false;
                state.auth.user = null;
                state.pendingSaveAfterAuth = true;
                updateAuthUi();
                if (!silent) openAuthModal("login");
                return;
            }
            const resData = await resp.json().catch(() => ({}));
            if (!resp.ok) throw new Error(resData.error || `HTTP ${resp.status}`);
            const returnedId = resData.id || resData.projectId;
            if (returnedId && state.activeProjectId === targetProjectId) {
                state.activeProjectId = returnedId;
                state.project.projectId = returnedId;
            }
            if (state.activeProjectId === (returnedId || targetProjectId) && state.editRevision === targetRevision) {
                markDirty(false);
            } else if (state.editRevision > targetRevision) {
                state.dirty = true;
                if (state.autoSave) state.pendingAutoSave = true;
            }
            updateAuthUi();
            const projModal = document.getElementById("projectsModal");
            if (projModal && !projModal.hidden) {
                refreshProjectsList().catch(() => {});
            }
        } catch (err) {
            const msg = err?.message || "Save failed";
            state.lastSaveError = msg;
            if (!silent) {
                alert(`Save failed: ${msg}`);
            } else {
                const hud = document.getElementById("hoverHud");
                if (hud) {
                    hud.textContent = `⚠️ Autosave failed: ${msg}`;
                    hud.hidden = false;
                }
            }
        } finally {
            state.saving = false;
            if (saveBtn) saveBtn.disabled = false;
            updateSaveStatusPill();
            if (state.pendingAutoSave && state.autoSave && state.dirty && state.auth.authenticated) {
                state.pendingAutoSave = false;
                scheduleAutoSave(350);
            }
        }
    }

    function closeDropdownMenu(menuId, btnId) {
        const menu = document.getElementById(menuId);
        const btn = document.getElementById(btnId);
        if (menu) menu.hidden = true;
        if (btn) btn.setAttribute("aria-expanded", "false");
    }

    function closeTopbarAndFooterMenus() {
        closeDropdownMenu("viewOptionsMenu", "viewOptionsMenuBtn");
        closeDropdownMenu("sheetsListMenu", "sheetsListMenuBtn");
        closeDropdownMenu("sheetActionsMenu", "sheetActionsMenuBtn");
    }

    function toggleDropdownMenu(menuId, btnId) {
        const menu = document.getElementById(menuId);
        const btn = document.getElementById(btnId);
        if (!menu) return false;
        const willOpen = Boolean(menu.hidden);
        closeTopbarAndFooterMenus();
        closeUserAccountMenu();
        menu.hidden = !willOpen;
        if (btn) btn.setAttribute("aria-expanded", willOpen ? "true" : "false");
        return willOpen;
    }

    function toggleViewOptionsMenu() {
        toggleDropdownMenu("viewOptionsMenu", "viewOptionsMenuBtn");
    }

    function toggleSheetActionsMenu() {
        toggleDropdownMenu("sheetActionsMenu", "sheetActionsMenuBtn");
    }

    function toggleSheetsListMenu() {
        const willOpen = toggleDropdownMenu("sheetsListMenu", "sheetsListMenuBtn");
        if (!willOpen) return;
        const menu = document.getElementById("sheetsListMenu");
        if (!menu || !state.project) return;
        const pages = state.project.pages || [];
        menu.replaceChildren(
            domEl("div", { className: "cad-ctx-header", textContent: `All Sheets (${pages.length})` }),
            ...pages.map((p) => {
                const isAct = p.id === state.activePageId;
                return domEl(
                    "button",
                    {
                        type: "button",
                        className: `cad-ctx-item cad-menu-check-item cad-sheet-menu-item${isAct ? " active" : ""}`,
                        role: "menuitemcheckbox",
                        "aria-checked": isAct ? "true" : "false",
                        onClick: () => {
                            closeTopbarAndFooterMenus();
                            switchToSheet(p.id);
                        },
                    },
                    [
                        domEl("span", { className: "cad-sheet-menu-left" }, [
                            domEl("span", { className: "cad-menu-check", textContent: "✓" }),
                            domEl("span", { textContent: p.mode === "system" ? "🧩" : "🔌" }),
                            domEl("span", { className: "cad-sheet-menu-name", textContent: p.name }),
                        ]),
                        domEl("span", {
                            className: "cad-sheet-menu-meta",
                            textContent: `${(p.boxes || []).length}b · ${(p.wires || []).length}w`,
                        }),
                    ]
                );
            })
        );
    }

    function closeUserAccountMenu() {
        const menu = document.getElementById("userAccountMenu");
        const btn = document.getElementById("authBtn");
        if (menu) menu.hidden = true;
        if (btn) btn.setAttribute("aria-expanded", "false");
    }

    function toggleUserAccountMenu() {
        if (!state.auth.authenticated || !state.auth.user) return;
        const menu = document.getElementById("userAccountMenu");
        const btn = document.getElementById("authBtn");
        if (!menu) return;
        const willOpen = Boolean(menu.hidden);
        if (willOpen) closeTopbarAndFooterMenus();
        menu.hidden = !willOpen;
        if (btn) btn.setAttribute("aria-expanded", willOpen ? "true" : "false");
    }

    async function performSignOut() {
        cancelPendingAutoSave();
        closeUserAccountMenu();
        closeProfileModal();
        await fetch("/api/auth/logout", { method: "POST" });
        state.auth.authenticated = false;
        state.auth.user = null;
        state.activeProjectId = null;
        state.projects = [];
        closeProjectsModal();
        await loadCurrentProject();
        await refreshUserConnectors();
        updateAuthUi();
    }

    function updateAuthUi() {
        const btn = document.getElementById("authBtn");
        const saveBtn = document.getElementById("saveBtn");
        const autoSaveBtn = document.getElementById("autoSaveBtn");
        const topFeedbackBtn = document.getElementById("topFeedbackBtn");
        const menuEmailEl = document.getElementById("userMenuEmail");
        const accountEmailEl = document.getElementById("accountSummaryEmail");
        const isAuthed = Boolean(state.auth.authenticated && state.auth.user);
        if (isAuthed) {
            const label = state.auth.user.displayName || state.auth.user.email || "Account";
            if (btn) {
                btn.classList.remove("cad-btn-primary");
                btn.textContent = `👤 ${label} ▾`;
                btn.title = `Signed in as ${state.auth.user.email} — Account, Downloads & Projects`;
            }
            if (menuEmailEl) menuEmailEl.textContent = state.auth.user.email || "";
            if (accountEmailEl) accountEmailEl.textContent = state.auth.user.email || "";
        } else {
            closeUserAccountMenu();
            if (menuEmailEl) menuEmailEl.textContent = "";
            if (accountEmailEl) accountEmailEl.textContent = "";
            syncSignedOutAuthBtn();
        }
        if (autoSaveBtn) {
            autoSaveBtn.hidden = !isAuthed;
            syncAutoSaveUi();
        }
        if (saveBtn) {
            saveBtn.hidden = !isAuthed;
            saveBtn.disabled = state.saving;
            saveBtn.textContent = "💾 Save";
        }
        if (topFeedbackBtn) {
            topFeedbackBtn.title = isAuthed
                ? "Send feedback, report a bug, or request a feature"
                : "Sign in to send feedback, report a bug, or request a feature";
        }
        syncActiveProjectLabel();
        updateSaveStatusPill();
        syncSignedOutAuthBtn();
        updateUndoButtons();
    }

    function switchAuthTab(mode) {
        const isReg = mode === "register";
        const loginTab = document.getElementById("authTabLogin");
        const regTab = document.getElementById("authTabRegister");
        const loginForm = document.getElementById("authLoginForm");
        const regForm = document.getElementById("authRegisterForm");
        const loginErr = document.getElementById("authLoginError");
        const regErr = document.getElementById("authRegError");
        if (loginErr) loginErr.hidden = true;
        if (regErr) regErr.hidden = true;
        if (loginTab) {
            loginTab.classList.toggle("active", !isReg);
            loginTab.setAttribute("aria-selected", String(!isReg));
        }
        if (regTab) {
            regTab.classList.toggle("active", isReg);
            regTab.setAttribute("aria-selected", String(isReg));
        }
        if (loginForm) loginForm.hidden = isReg;
        if (regForm) regForm.hidden = !isReg;
        requestAnimationFrame(() => {
            if (isReg) document.getElementById("authRegEmail")?.focus();
            else document.getElementById("authLoginEmail")?.focus();
        });
    }

    function openAuthModal(mode = "login") {
        if (IS_READ_ONLY_VIEWER) return;
        const modal = document.getElementById("authModal");
        if (!modal) return;
        modal.hidden = false;
        switchAuthTab(mode);
    }

    function closeAuthModal(clearPending = true) {
        const modal = document.getElementById("authModal");
        if (modal) modal.hidden = true;
        if (clearPending) {
            state.pendingFeedbackAfterAuth = false;
        }
    }

    function closeProjectsModal() {
        const modal = document.getElementById("projectsModal");
        if (modal) modal.hidden = true;
    }

    function closeShareModal() {
        const modal = document.getElementById("shareProjectModal");
        if (modal) modal.hidden = true;
        state.shareModalProject = null;
    }

    function syncShareModalUi(payload) {
        const enabledCheck = document.getElementById("shareEnabledCheck");
        const panel = document.getElementById("shareLinksPanel");
        const embedInput = document.getElementById("shareEmbedUrlInput");
        const viewInput = document.getElementById("shareViewUrlInput");
        const openViewLink = document.getElementById("openShareViewUrlLink");
        const iframeInput = document.getElementById("shareIframeSnippetInput");

        const enabled = Boolean(payload?.shareEnabled && payload?.shareToken);
        const token = payload?.shareToken || "";
        const origin = window.location.origin;
        const embedUrl = payload?.embedUrl || (enabled ? `${origin}/embed/${token}` : "");
        const viewUrl = payload?.viewUrl || (enabled ? `${origin}/view/${token}` : "");
        const projName = String(state.shareModalProject?.name || "Wiring Schematic").replace(/"/g, "&quot;");
        const iframeSnippet = enabled
            ? `<iframe src="${embedUrl}" title="${projName} — Simple Wiring" width="100%" height="720" style="border:0;border-radius:12px;" allowfullscreen></iframe>`
            : "";

        if (enabledCheck) enabledCheck.checked = enabled;
        if (panel) panel.hidden = !enabled;
        if (embedInput) embedInput.value = embedUrl;
        if (viewInput) viewInput.value = viewUrl;
        if (openViewLink) openViewLink.href = viewUrl || "#";
        if (iframeInput) iframeInput.value = iframeSnippet;
    }

    async function updateProjectSharing(enabled, regenerate = false) {
        const target = state.shareModalProject;
        if (!target) return;
        const msgEl = document.getElementById("shareModalMsg");
        const errEl = document.getElementById("shareModalErr");
        if (msgEl) msgEl.hidden = true;
        if (errEl) errEl.hidden = true;

        const resp = await fetch(`/api/projects/${encodeURIComponent(target.id)}/share`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ enabled: Boolean(enabled), regenerate: Boolean(regenerate) }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            if (errEl) {
                errEl.textContent = data.error || "Could not update sharing settings.";
                errEl.hidden = false;
            }
            syncShareModalUi(target);
            return;
        }
        target.shareEnabled = Boolean(data.shareEnabled);
        target.shareToken = data.shareToken || null;
        state.shareModalProject = target;
        syncShareModalUi(data);
        if (msgEl) {
            msgEl.textContent = data.shareEnabled
                ? (regenerate ? "Generated a new read-only share link." : "Public read-only link enabled.")
                : "Public sharing disabled.";
            msgEl.hidden = false;
        }
        if (document.getElementById("projectsModal") && !document.getElementById("projectsModal").hidden) {
            await refreshProjectsList();
        }
    }

    async function openShareModal(projSummary = null) {
        if (IS_READ_ONLY_VIEWER) return;
        if (!state.auth.authenticated) {
            openAuthModal("login");
            return;
        }
        let target = projSummary;
        if (!target) {
            if (state.projects.length === 0) {
                const resp = await fetch("/api/projects");
                if (resp.ok) {
                    const data = await resp.json().catch(() => ({}));
                    state.projects = data.projects || [];
                }
            }
            target = state.projects.find((p) => p.id === state.activeProjectId) || state.projects[0] || null;
        }
        if (!target) {
            openProjectsModal();
            return;
        }
        state.shareModalProject = { ...target };
        const nameEl = document.getElementById("shareProjectNameVal");
        const msgEl = document.getElementById("shareModalMsg");
        const errEl = document.getElementById("shareModalErr");
        if (nameEl) nameEl.textContent = target.name || "Untitled Wiring Project";
        if (msgEl) msgEl.hidden = true;
        if (errEl) errEl.hidden = true;
        syncShareModalUi(target);
        const modal = document.getElementById("shareProjectModal");
        if (modal) modal.hidden = false;
    }

    async function loadProjectById(projectId) {
        const errEl = document.getElementById("projectsErrorMsg");
        if (errEl) errEl.hidden = true;
        const resp = await fetch(`/api/projects/${encodeURIComponent(projectId)}`);
        const payload = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            if (errEl) {
                errEl.textContent = payload.error || "Could not open project.";
                errEl.hidden = false;
            }
            return;
        }
        state.project = payload.data;
        state.project.name = payload.name;
        state.project.projectId = payload.id;
        state.activeProjectId = payload.id;
        state.activePageId = state.project.pages?.[0]?.id || null;
        state.selection = null;
        state.multiSelectedIds.clear();
        state.undoStack = [];
        state.redoStack = [];
        markDirty(false);
        syncActiveProjectLabel();
        syncProjectSettingsBadge();
        renderAvionicsLibraryPalette();
        if (state.activePageId) recomputePagePinIndex(activePage());
        fitViewToContent();
        renderAll();
        schedulePostLayoutSvgRefresh(true);
        closeProjectsModal();
    }

    async function createProjectOnServer(template) {
        const nameInput = document.getElementById("newProjectNameInput");
        const errEl = document.getElementById("projectsErrorMsg");
        if (errEl) errEl.hidden = true;
        const rawName = (nameInput?.value || "").trim();
        const defaultName = template === "starter" ? "Sample Wiring Schematic" : "Untitled Wiring Project";
        const selectedSystems = getSelectedNewProjectSystems();
        const resp = await fetch("/api/projects", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                name: rawName || defaultName,
                template,
                ...(selectedSystems.length > 0 ? { systems: selectedSystems } : {}),
            }),
        });
        const created = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            if (errEl) {
                errEl.textContent = created.error || "Could not create project.";
                errEl.hidden = false;
            }
            return;
        }
        if (nameInput) nameInput.value = "";
        clearSelectedNewProjectSystems();
        state.project = created.data;
        state.project.name = created.name;
        state.project.projectId = created.id;
        state.activeProjectId = created.id;
        state.activePageId = state.project.pages?.[0]?.id || null;
        state.selection = null;
        state.multiSelectedIds.clear();
        state.undoStack = [];
        state.redoStack = [];
        markDirty(false);
        syncActiveProjectLabel();
        syncProjectSettingsBadge();
        renderAvionicsLibraryPalette();
        if (state.activePageId) recomputePagePinIndex(activePage());
        fitViewToContent();
        renderAll();
        await refreshProjectsList();
    }

    async function refreshProjectsList() {
        const listEl = document.getElementById("projectsList");
        const errEl = document.getElementById("projectsErrorMsg");
        if (!listEl) return;
        const resp = await fetch("/api/projects");
        if (resp.status === 401) {
            closeProjectsModal();
            openAuthModal("login");
            return;
        }
        const payload = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            if (errEl) {
                errEl.textContent = payload.error || "Failed to load projects.";
                errEl.hidden = false;
            }
            return;
        }
        state.projects = payload.projects || [];
        if (state.projects.length === 0) {
            listEl.replaceChildren(
                domEl("div", { className: "cad-micro-note", textContent: "No saved projects yet. Create one above!" })
            );
            return;
        }
        listEl.replaceChildren(
            ...state.projects.map((p) => {
                const isActive = p.id === state.activeProjectId;
                const dateStr = p.updatedAt ? new Date(p.updatedAt).toLocaleString() : "";
                return domEl("div", { className: `cad-project-row${isActive ? " active" : ""}` }, [
                    domEl("div", { className: "cad-project-meta" }, [
                        domEl("div", {}, [
                            domEl("span", { className: "cad-project-title", textContent: p.name }),
                            p.shareEnabled ? domEl("span", { className: "cad-share-badge", textContent: "Shared" }) : null,
                        ]),
                        domEl("span", {
                            className: "cad-project-sub",
                            textContent: `${p.sheetCount || 1} sheet(s) · Updated ${dateStr}`,
                        }),
                    ]),
                    domEl("div", { className: "cad-project-actions" }, [
                        domEl("button", {
                            type: "button",
                            className: `cad-btn cad-btn-sm${isActive ? "" : " cad-btn-primary"}`,
                            textContent: isActive ? "Current" : "Open",
                            disabled: isActive,
                            onClick: () => loadProjectById(p.id),
                        }),
                        domEl("button", {
                            type: "button",
                            className: `cad-btn cad-btn-sm${p.shareEnabled ? " cad-btn-shared" : ""}`,
                            textContent: p.shareEnabled ? "🔗 Shared" : "🔗 Share",
                            title: "Configure public read-only link & embed",
                            onClick: () => openShareModal(p),
                        }),
                        domEl("button", {
                            type: "button",
                            className: "cad-btn cad-btn-sm",
                            textContent: "Rename",
                            onClick: async () => {
                                const nextName = prompt("Rename project:", p.name);
                                if (!nextName || !nextName.trim()) return;
                                const projResp = await fetch(`/api/projects/${encodeURIComponent(p.id)}`);
                                if (!projResp.ok) return;
                                const full = await projResp.json();
                                const upd = await fetch(`/api/projects/${encodeURIComponent(p.id)}`, {
                                    method: "PUT",
                                    headers: { "Content-Type": "application/json" },
                                    body: JSON.stringify({ name: nextName.trim(), data: full.data }),
                                });
                                if (upd.ok) {
                                    if (isActive && state.project) {
                                        state.project.name = nextName.trim();
                                        syncActiveProjectLabel();
                                    }
                                    await refreshProjectsList();
                                }
                            },
                        }),
                        domEl("button", {
                            type: "button",
                            className: "cad-btn cad-btn-sm cad-btn-danger",
                            textContent: "✕",
                            title: "Delete project",
                            disabled: state.projects.length <= 1,
                            onClick: async () => {
                                if (!confirm(`Delete project "${p.name}"? This cannot be undone.`)) return;
                                const delResp = await fetch(`/api/projects/${encodeURIComponent(p.id)}`, {
                                    method: "DELETE",
                                });
                                if (delResp.ok) {
                                    await refreshProjectsList();
                                    if (isActive && state.projects[0]) {
                                        await loadProjectById(state.projects[0].id);
                                    }
                                }
                            },
                        }),
                    ]),
                ]);
            })
        );
    }

    async function openProjectsModal() {
        if (IS_READ_ONLY_VIEWER) return;
        if (!state.auth.authenticated) {
            openAuthModal("login");
            return;
        }
        const modal = document.getElementById("projectsModal");
        const errEl = document.getElementById("projectsErrorMsg");
        if (errEl) errEl.hidden = true;
        updateAuthUi();
        renderNewProjectSystemsChips();
        if (modal) modal.hidden = false;
        await refreshProjectsList();
    }

    function formatProfileDate(iso, withTime = false) {
        if (!iso) return "—";
        try {
            const d = new Date(iso);
            if (Number.isNaN(d.getTime())) return "—";
            return withTime
                ? d.toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
                : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
        } catch (_) {
            return "—";
        }
    }

    function hideProfileMessages() {
        for (const id of [
            "profileNameMsg", "profileNameErr",
            "profilePwMsg", "profilePwErr",
            "profileDeleteErr",
            "profileFeedbackMsg", "profileFeedbackErr",
        ]) {
            const el = document.getElementById(id);
            if (el) el.hidden = true;
        }
    }

    function switchProfileTab(tab) {
        const current = tab === "security" || tab === "feedback" ? tab : "overview";
        const tabs = [
            ["overview", "profileTabOverview", "profilePaneOverview"],
            ["security", "profileTabSecurity", "profilePaneSecurity"],
            ["feedback", "profileTabFeedback", "profilePaneFeedback"],
        ];
        hideProfileMessages();
        for (const [key, tabId, paneId] of tabs) {
            const active = key === current;
            const tabEl = document.getElementById(tabId);
            const paneEl = document.getElementById(paneId);
            if (tabEl) {
                tabEl.classList.toggle("active", active);
                tabEl.setAttribute("aria-selected", String(active));
            }
            if (paneEl) paneEl.hidden = !active;
        }
    }

    function closeProfileModal() {
        const modal = document.getElementById("profileModal");
        if (modal) modal.hidden = true;
    }

    function openGuideModal(slug = "") {
        const modal = document.getElementById("guideModal");
        const frame = document.getElementById("guideModalFrame");
        if (!modal || !frame) return;
        const desiredUrl = slug ? `/guide/${encodeURIComponent(slug)}?embed=1` : "/guide?embed=1";
        if (!frame.getAttribute("src") || slug) {
            frame.setAttribute("src", desiredUrl);
        } else {
            try {
                frame.contentWindow?.postMessage(
                    { type: "simple-wiring:theme", theme: document.body.classList.contains("dark-mode") ? "dark" : "light" },
                    window.location.origin
                );
            } catch (_) {}
        }
        modal.hidden = false;
    }

    function closeGuideModal() {
        const modal = document.getElementById("guideModal");
        if (modal) modal.hidden = true;
    }

    async function refreshProfileData() {
        const resp = await fetch("/api/account/profile");
        if (!resp.ok) return;
        const data = await resp.json().catch(() => ({}));
        const user = data.user;
        const stats = data.stats;
        if (user) {
            state.auth.user = { ...(state.auth.user || {}), ...user };
            updateAuthUi();
        }
        const emailEl = document.getElementById("profileEmailVal");
        const createdEl = document.getElementById("profileCreatedVal");
        const lastEl = document.getElementById("profileLastLoginVal");
        const statsEl = document.getElementById("profileStatsVal");
        const nameInput = document.getElementById("profileDisplayNameInput");
        if (emailEl) emailEl.textContent = user?.email || "—";
        if (createdEl) createdEl.textContent = formatProfileDate(user?.createdAt, false);
        if (lastEl) lastEl.textContent = formatProfileDate(user?.lastLoginAt, true);
        if (statsEl && stats) {
            statsEl.textContent = `${stats.projectCount}/${stats.maxProjects} projects · ${stats.connectorCount}/${stats.maxConnectors} connectors`;
        }
        if (nameInput) nameInput.value = user?.displayName || "";
    }

    async function openProfileModal(initialTab = "overview") {
        if (IS_READ_ONLY_VIEWER) return;
        if (!state.auth.authenticated) {
            if (initialTab === "feedback") {
                state.pendingFeedbackAfterAuth = true;
            }
            openAuthModal("login");
            return;
        }
        const modal = document.getElementById("profileModal");
        if (!modal) return;
        for (const id of ["profileCurrentPw", "profileNewPw", "profileConfirmPw", "profileDeletePw", "profileDeleteConfirm"]) {
            const el = document.getElementById(id);
            if (el) el.value = "";
        }
        switchProfileTab(initialTab);
        modal.hidden = false;
        if (initialTab === "feedback") {
            requestAnimationFrame(() => document.getElementById("profileFeedbackMessage")?.focus());
        }
        await refreshProfileData();
    }

    function openNewSheetModal() {
        if (!canEdit()) return openAuthModal();
        const modal = document.getElementById("newSheetModal");
        const nameInput = document.getElementById("newSheetNameInput");
        const err = document.getElementById("newSheetErrorMsg");
        if (!modal) return;

        const pages = state.project?.pages || [];
        const existingNames = new Set(pages.map((p) => (p.name || "").trim().toLowerCase()));
        let n = pages.length + 1;
        let defaultName = `Wiring Sheet ${n}`;
        while (existingNames.has(defaultName.toLowerCase())) {
            n += 1;
            defaultName = `Wiring Sheet ${n}`;
        }

        if (nameInput) nameInput.value = defaultName;
        const detRadio = document.querySelector('input[name="newSheetMode"][value="detailed"]');
        if (detRadio) detRadio.checked = true;
        const wireLblChk = document.getElementById("newSheetShowWireLabels");
        if (wireLblChk) wireLblChk.checked = true;
        const pinLblChk = document.getElementById("newSheetShowPinLabels");
        if (pinLblChk) pinLblChk.checked = true;
        if (err) err.hidden = true;

        modal.hidden = false;
        requestAnimationFrame(() => {
            if (nameInput) {
                nameInput.focus();
                nameInput.select();
            }
        });
    }

    function closeNewSheetModal() {
        const modal = document.getElementById("newSheetModal");
        if (modal) modal.hidden = true;
    }

    // =========================================================================
    // BOOTSTRAP
    // =========================================================================
    async function init() {
        if (IS_READ_ONLY_VIEWER) {
            document.body.classList.add("viewer-mode");
            if (IS_EMBED_MODE) document.body.classList.add("embed-mode");
            const inspToggleBtn = document.getElementById("viewerInspectorToggleBtn");
            if (inspToggleBtn) {
                inspToggleBtn.hidden = false;
                inspToggleBtn.addEventListener("click", () => {
                    setViewerInspectorOpen(!document.body.classList.contains("viewer-inspector-open"));
                });
            }
        }

        const applyTheme = (isDark, opts = {}) => {
            document.body.classList.toggle("dark-mode", isDark);
            if (opts.persist !== false && !IS_EMBED_MODE) {
                try {
                    localStorage.setItem("theme", isDark ? "dark" : "light");
                } catch (_) {}
            }
            const btn = document.getElementById("themeToggleBtn");
            if (btn) btn.textContent = isDark ? "☀️" : "🌙";
            const guideFrame = document.getElementById("guideModalFrame");
            if (guideFrame && guideFrame.getAttribute("src")) {
                try {
                    guideFrame.contentWindow?.postMessage(
                        { type: "simple-wiring:theme", theme: isDark ? "dark" : "light" },
                        window.location.origin
                    );
                } catch (_) {}
            }
            if (state.project) renderAll();
        };
        const urlTheme = new URLSearchParams(window.location.search).get("theme");
        const initialDark = urlTheme === "dark"
            ? true
            : urlTheme === "light"
                ? false
                : localStorage.getItem("theme") === "dark";
        applyTheme(initialDark, { persist: !IS_EMBED_MODE && !urlTheme });
        document.getElementById("themeToggleBtn")?.addEventListener("click", () => {
            applyTheme(!document.body.classList.contains("dark-mode"));
        });

        if (IS_EMBED_MODE) {
            window.addEventListener("message", (event) => {
                if (event.source !== window.parent) return;
                const data = event.data;
                if (
                    data &&
                    data.type === "simple-wiring:theme" &&
                    (data.theme === "dark" || data.theme === "light")
                ) {
                    applyTheme(data.theme === "dark", { persist: false });
                }
            });
        }

        if (!IS_READ_ONLY_VIEWER) {
            try {
                const rawCopied = sessionStorage.getItem("sw_copied_pinout");
                if (rawCopied) {
                    const parsedCopied = JSON.parse(rawCopied);
                    if (parsedCopied && Array.isArray(parsedCopied.pins)) {
                        state.copiedPinout = parsedCopied;
                    }
                }
            } catch (_) {}
        }

        const hideCanvasLoading = () => {
            const el = document.getElementById("canvasLoadingOverlay");
            if (el) el.hidden = true;
        };

        if (IS_READ_ONLY_VIEWER) {
            try {
                const [catResp, pubResp] = await Promise.all([
                    fetch("/api/catalog"),
                    fetch(`/api/public/projects/${encodeURIComponent(SHARE_TOKEN)}`),
                ]);
                state.catalog = await catResp.json();
                state.userConnectors = [];
                state.auth = { authRequired: false, authenticated: false, user: null };

                if (!pubResp.ok) {
                    const errPayload = await pubResp.json().catch(() => ({}));
                    const wrap = document.querySelector(".cad-canvas-wrap");
                    if (wrap) {
                        wrap.appendChild(
                            domEl("div", { className: "cad-viewer-error" }, [
                                domEl("h2", { style: { margin: 0 }, textContent: "Shared Schematic Unavailable" }),
                                domEl("p", {
                                    style: { margin: 0, color: "var(--muted)", maxWidth: "420px" },
                                    textContent: errPayload.error || "This schematic link is disabled or does not exist.",
                                }),
                            ])
                        );
                    }
                    return;
                }

                const pubPayload = await pubResp.json();
                const projData = pubPayload.data && typeof pubPayload.data === "object"
                    ? pubPayload.data
                    : { version: 1, name: pubPayload.name || "Wiring Schematic", pages: [] };
                projData.name = pubPayload.name || projData.name || "Wiring Schematic";
                state.project = projData;
                state.activeProjectId = null;
                const matchedPubSheet = state.pendingInitialSheetSlug
                    ? resolveSheetBySlug(state.project, state.pendingInitialSheetSlug)
                    : null;
                state.pendingInitialSheetSlug = "";
                state.activePageId = matchedPubSheet?.id || state.project.pages?.[0]?.id || null;

                updateAuthUi();
                setupCanvasInteractions();
                hideCanvasLoading();
                const initialPage = activePage();
                if (initialPage) recomputePagePinIndex(initialPage);
                fitViewToContent();
                renderAll();
                schedulePostLayoutSvgRefresh(true);

                emitEmbedMessage({
                    type: "simple-wiring:ready",
                    projectName: state.project.name,
                    sheetCount: (state.project.pages || []).length,
                    updatedAt: pubPayload.updatedAt || state.project.updatedAt || "",
                });
                if (initialPage) {
                    const initialIdx = Math.max(0, (state.project.pages || []).findIndex((p) => p.id === initialPage.id));
                    emitEmbedMessage({
                        type: "simple-wiring:sheet-change",
                        sheetIndex: initialIdx,
                        sheetName: initialPage.name,
                    });
                }
            } finally {
                hideCanvasLoading();
            }
        } else {
            let bootstrap = null;
            try {
                const rawBoot = document.getElementById("initialBootstrap")?.textContent;
                if (rawBoot) bootstrap = JSON.parse(rawBoot);
            } catch (_) {}

            if (bootstrap?.auth) {
                state.auth = bootstrap.auth;
                updateAuthUi();
            }

            const authPromise = bootstrap?.auth
                ? Promise.resolve(bootstrap.auth)
                : fetch("/api/auth/status").then((r) => r.json());
            const catPromise = fetch("/api/catalog").then((r) => r.json());
            const projPromise = fetch("/api/project").then((r) => r.json());

            // Render catalog & auth immediately without waiting for a large project payload
            authPromise.then((authData) => {
                state.auth = authData;
                updateAuthUi();
            }).catch(() => {});

            catPromise.then((catData) => {
                state.catalog = catData;
                state.userConnectors = catData.userConnectors || [];
                renderCatalogPalette();
            }).catch(() => {});

            try {
                const [authData, catData, projData] = await Promise.all([
                    authPromise,
                    catPromise,
                    projPromise,
                ]);
                state.auth = authData;
                state.catalog = catData;
                state.userConnectors = state.catalog.userConnectors || [];
                state.project = projData;
                state.activeProjectId = state.project.projectId || null;
                const matchedInitial = state.pendingInitialSheetSlug
                    ? resolveSheetBySlug(state.project, state.pendingInitialSheetSlug)
                    : null;
                if (state.auth.authenticated || matchedInitial) {
                    state.pendingInitialSheetSlug = "";
                }
                state.activePageId = matchedInitial?.id || state.project.pages[0]?.id || null;

                renderCatalogPalette();
                updateAuthUi();
                setupCanvasInteractions();
                hideCanvasLoading();
                const initialPage = activePage();
                if (initialPage) recomputePagePinIndex(initialPage);
                fitViewToContent();
                renderAll();
                schedulePostLayoutSvgRefresh(true);
                fetchAvionicsLibrary();
            } finally {
                hideCanvasLoading();
            }
        }

        setupExpandableStrips();
        window.addEventListener("popstate", () => {
            if (!state.project) return;
            const slug = extractSheetSlugFromLocation();
            const matched = slug ? resolveSheetBySlug(state.project, slug) : state.project.pages?.[0];
            if (matched && matched.id !== state.activePageId) {
                switchToSheet(matched.id, { skipHistory: true });
            }
        });
        document.querySelectorAll(".tool-btn").forEach((b) => {
            b.addEventListener("click", () => setTool(b.dataset.tool));
        });
        document.getElementById("toggleWireLabelsBtn")?.addEventListener("click", () => {
            const p = activePage();
            if (!p) return;
            if (canEdit()) pushUndo();
            p.showAllWireLabels = !p.showAllWireLabels;
            renderAll();
        });
        document.getElementById("togglePinLabelsBtn")?.addEventListener("click", () => {
            const p = activePage();
            if (!p) return;
            if (canEdit()) pushUndo();
            p.showAllPinLabels = !p.showAllPinLabels;
            renderAll();
        });
        document.getElementById("toggleHideUnpopulatedPinsBtn")?.addEventListener("click", () => {
            setHideUnpopulatedPins(!state.hideUnpopulatedPins);
        });
        document.getElementById("toggleSchematicPinListBtn")?.addEventListener("click", () => {
            toggleSchematicPinList(activePage());
        });
        document.getElementById("toggleDimWiresBtn")?.addEventListener("click", () => {
            setDimUnselectedWires(!state.dimUnselectedWires);
        });
        document.getElementById("toggleLockPositionsBtn")?.addEventListener("click", () => {
            setLockPositions(!state.lockPositions);
        });
        document.getElementById("toggleGridSnapBtn")?.addEventListener("click", () => {
            setGridSnapEnabled(!state.gridSnap);
        });
        document.querySelectorAll("#gridSnapSizeGroup [data-grid-snap]").forEach((btn) => {
            btn.addEventListener("click", () => {
                setGridSnapSize(btn.dataset.gridSnap);
            });
        });
        document.getElementById("viewOptionsMenuBtn")?.addEventListener("click", toggleViewOptionsMenu);
        document.getElementById("deconflictNowBtn")?.addEventListener("click", () => {
            closeTopbarAndFooterMenus();
            deconflictAllWiresOnPage(activePage());
        });
        document.getElementById("viewModeSchematicBtn")?.addEventListener("click", () => {
            closeTopbarAndFooterMenus();
            toggleComponentsView(false);
        });
        document.getElementById("viewModeComponentsBtn")?.addEventListener("click", () => {
            closeTopbarAndFooterMenus();
            toggleComponentsView(true);
        });

        document.getElementById("searchInput")?.addEventListener("keydown", (e) => {
            if (e.key === "Enter") runSearch(e.target.value);
        });
        document.getElementById("searchInput")?.addEventListener("input", (e) => {
            if (!e.target.value.trim()) runSearch("");
        });

        document.getElementById("undoBtn")?.addEventListener("click", undo);
        document.getElementById("redoBtn")?.addEventListener("click", redo);
        document.getElementById("zoomInBtn")?.addEventListener("click", () => {
            state.view.zoom = Math.min(3.5, state.view.zoom * 1.2);
            applyViewportTransform();
        });
        document.getElementById("zoomOutBtn")?.addEventListener("click", () => {
            state.view.zoom = Math.max(0.18, state.view.zoom * 0.82);
            applyViewportTransform();
        });
        document.getElementById("zoomPctBtn")?.addEventListener("click", () => {
            state.view.zoom = 1;
            applyViewportTransform();
        });
        document.getElementById("fitViewBtn")?.addEventListener("click", fitViewToContent);

        document.getElementById("exportDrawingBtn")?.addEventListener("click", () => {
            closeUserAccountMenu();
            openDrawingExportModal("current");
        });
        document.getElementById("sheetExportDrawingBtn")?.addEventListener("click", () => {
            closeTopbarAndFooterMenus();
            openDrawingExportModal("current");
        });
        document.getElementById("closeDrawingExportModalBtn")?.addEventListener("click", closeDrawingExportModal);
        document.getElementById("drawingExportModal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "drawingExportModal") closeDrawingExportModal();
        });
        [
            "drawingPaperSizeSelect",
            "drawingStyleSelect",
            "drawingScopeSelect",
            "drawingOptZoneGrid",
            "drawingOptTitleBlock",
            "drawingOptLegend",
            "drawingOptWireSpecs",
            "drawingOptSchedule",
            "dwgOptHideUnconnected",
            "dwgOptSingleColConnectors",
        ].forEach((id) => {
            document.getElementById(id)?.addEventListener("change", () => {
                if (id === "drawingScopeSelect") {
                    const pages = state.project?.pages || [];
                    const activeIdx = Math.max(0, pages.findIndex((p) => p.id === state.activePageId));
                    state.drawingExport.previewSheetIdx = activeIdx;
                }
                renderDrawingExportPreview();
            });
        });
        [
            "drawingTitleInput",
            "drawingDrawnByInput",
            "drawingRevInput",
            "drawingNumberInput",
            "drawingNotesInput",
        ].forEach((id) => {
            document.getElementById(id)?.addEventListener("input", scheduleDrawingExportPreview);
        });
        document.getElementById("drawingPrevSheetBtn")?.addEventListener("click", () => {
            if (state.drawingExport.previewSheetIdx > 0) {
                state.drawingExport.previewSheetIdx -= 1;
                renderDrawingExportPreview();
            }
        });
        document.getElementById("drawingNextSheetBtn")?.addEventListener("click", () => {
            const total = (state.project?.pages || []).length;
            if (state.drawingExport.previewSheetIdx < total - 1) {
                state.drawingExport.previewSheetIdx += 1;
                renderDrawingExportPreview();
            }
        });
        document.getElementById("exportDrawingSvgBtn")?.addEventListener("click", exportDrawingSvg);
        document.getElementById("exportDrawingPngBtn")?.addEventListener("click", exportDrawingPng);
        document.getElementById("exportDrawingPdfBtn")?.addEventListener("click", exportDrawingPdf);

        // Zoomable & pannable Engineering Drawing preview controls
        document.getElementById("drawingZoomInBtn")?.addEventListener("click", () => stepDrawingPreviewZoom(1));
        document.getElementById("drawingZoomOutBtn")?.addEventListener("click", () => stepDrawingPreviewZoom(-1));
        document.getElementById("drawingZoomPctBtn")?.addEventListener("click", () => applyDrawingPreviewZoom(1));
        document.getElementById("drawingZoomFitBtn")?.addEventListener("click", () => applyDrawingPreviewZoom(1));

        const dwgMat = document.getElementById("drawingPreviewMat");
        if (dwgMat) {
            dwgMat.addEventListener("wheel", (e) => {
                const modal = document.getElementById("drawingExportModal");
                if (!modal || modal.hidden) return;
                e.preventDefault();
                const step = e.ctrlKey ? 0.012 : 0.0022;
                const factor = Math.exp(-e.deltaY * step);
                applyDrawingPreviewZoom((state.drawingExport.zoom || 1) * factor, {
                    clientX: e.clientX,
                    clientY: e.clientY,
                });
            }, { passive: false });

            dwgMat.addEventListener("dblclick", (e) => {
                const modal = document.getElementById("drawingExportModal");
                if (!modal || modal.hidden) return;
                if ((state.drawingExport.zoom || 1) <= 1.05) {
                    applyDrawingPreviewZoom(2.25, { clientX: e.clientX, clientY: e.clientY });
                } else {
                    applyDrawingPreviewZoom(1);
                }
            });

            let panState = null;
            dwgMat.addEventListener("pointerdown", (e) => {
                if (e.pointerType === "touch" || e.button !== 0) return;
                if ((state.drawingExport.zoom || 1) <= 1.01) return;
                panState = {
                    pointerId: e.pointerId,
                    startX: e.clientX,
                    startY: e.clientY,
                    scrollLeft: dwgMat.scrollLeft,
                    scrollTop: dwgMat.scrollTop,
                };
                dwgMat.classList.add("is-panning");
                try { dwgMat.setPointerCapture(e.pointerId); } catch (_) {}
            });
            dwgMat.addEventListener("pointermove", (e) => {
                if (!panState || e.pointerId !== panState.pointerId) return;
                dwgMat.scrollLeft = panState.scrollLeft - (e.clientX - panState.startX);
                dwgMat.scrollTop = panState.scrollTop - (e.clientY - panState.startY);
            });
            const endMatPan = (e) => {
                if (!panState || e.pointerId !== panState.pointerId) return;
                panState = null;
                dwgMat.classList.remove("is-panning");
                try { dwgMat.releasePointerCapture(e.pointerId); } catch (_) {}
            };
            dwgMat.addEventListener("pointerup", endMatPan);
            dwgMat.addEventListener("pointercancel", endMatPan);

            // Two-finger pinch-to-zoom on touch screens
            let pinchState = null;
            dwgMat.addEventListener("touchstart", (e) => {
                if (e.touches.length === 2) {
                    const [t0, t1] = [e.touches[0], e.touches[1]];
                    pinchState = {
                        startDist: Math.max(10, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY)),
                        startZoom: state.drawingExport.zoom || 1,
                    };
                }
            }, { passive: true });
            dwgMat.addEventListener("touchmove", (e) => {
                if (!pinchState || e.touches.length !== 2) return;
                e.preventDefault();
                const [t0, t1] = [e.touches[0], e.touches[1]];
                const curDist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
                const ratio = curDist / pinchState.startDist;
                applyDrawingPreviewZoom(pinchState.startZoom * ratio, {
                    clientX: (t0.clientX + t1.clientX) / 2,
                    clientY: (t0.clientY + t1.clientY) / 2,
                });
            }, { passive: false });
            dwgMat.addEventListener("touchend", (e) => {
                if (e.touches.length < 2) pinchState = null;
            }, { passive: true });
        }

        window.addEventListener("resize", () => {
            const modal = document.getElementById("drawingExportModal");
            if (!modal || modal.hidden || !state.drawingExport.lastResult) return;
            computeDrawingPreviewBaseFit(state.drawingExport.lastResult.paper);
            applyDrawingPreviewZoom(state.drawingExport.zoom || 1);
        });

        document.getElementById("exportSvgBtn")?.addEventListener("click", () => {
            closeUserAccountMenu();
            exportCurrentSvg();
        });
        document.getElementById("exportJsonBtn")?.addEventListener("click", () => {
            closeUserAccountMenu();
            exportProjectJson();
        });
        document.getElementById("exportCsvBtn")?.addEventListener("click", () => {
            closeUserAccountMenu();
            exportProjectCsv();
        });
        document.getElementById("importJsonInput")?.addEventListener("change", async (e) => {
            closeUserAccountMenu();
            const file = e.target.files?.[0];
            if (!file) return;
            try {
                const parsed = JSON.parse(await file.text());
                if (!parsed || !Array.isArray(parsed.pages) || parsed.pages.length === 0) {
                    throw new Error("Missing pages array.");
                }
                pushUndo();
                state.project = parsed;
                state.activePageId = parsed.pages[0].id;
                state.selection = null;
                state.multiSelectedIds.clear();
                syncActiveProjectLabel();
                syncProjectSettingsBadge();
                renderAvionicsLibraryPalette();
                if (state.activePageId) recomputePagePinIndex(activePage());
                fitViewToContent();
                renderAll();
            } catch (err) {
                alert(`Import failed: ${err.message}`);
            }
            e.target.value = "";
        });

        document.getElementById("autoSaveBtn")?.addEventListener("click", () => {
            setAutoSaveEnabled(!state.autoSave);
        });
        document.getElementById("saveBtn")?.addEventListener("click", () => {
            saveProjectToServer({ silent: false });
        });
        window.addEventListener("beforeunload", (e) => {
            if (!IS_READ_ONLY_VIEWER && (state.dirty || state.saving)) {
                e.preventDefault();
                e.returnValue = "";
            }
        });
        document.getElementById("addBlankBoxBtn")?.addEventListener("click", () => addBlankBox(false));
        document.getElementById("addSystemBlockBtn")?.addEventListener("click", () => addBlankBox(true));
        document.getElementById("addCustomBoxBtn")?.addEventListener("click", () => addBlankBox("freeform"));
        document.getElementById("addTextNoteBtn")?.addEventListener("click", addTextNote);
        document.getElementById("addCustomConnBtn")?.addEventListener("click", () => {
            const count = Math.max(1, Math.min(128, parseInt(document.getElementById("customPinCountInput")?.value || "12", 10)));
            handleAddConnectorPreset({
                id: `custom-${count}`,
                name: `Custom ${count}-pin`,
                shortName: `J-${count}`,
                pinCount: count,
                layout: count >= 45 ? "triple-dsub" : count >= 9 ? "dual-dsub" : "single",
            });
        });

        // Avionics Parts Library & Project Settings wiring
        document.getElementById("projectSettingsBtn")?.addEventListener("click", openProjectSettingsModal);
        document.getElementById("paletteSystemsSettingsBtn")?.addEventListener("click", openProjectSettingsModal);
        document.getElementById("userMenuProjectSettingsBtn")?.addEventListener("click", () => {
            closeUserAccountMenu();
            openProjectSettingsModal();
        });
        document.getElementById("closeProjectSettingsModalBtn")?.addEventListener("click", closeProjectSettingsModal);
        document.getElementById("cancelProjectSettingsBtn")?.addEventListener("click", closeProjectSettingsModal);
        document.getElementById("projectSettingsModal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "projectSettingsModal") closeProjectSettingsModal();
        });
        document.getElementById("clearProjectSystemsBtn")?.addEventListener("click", () => {
            getProjectSettingsDraftSet().clear();
            renderProjectSettingsModalBody();
        });
        document.getElementById("projectSettingsSearchInput")?.addEventListener("input", (e) => {
            state.avionicsLibrary.settingsFilter = e.target.value || "";
            renderProjectSettingsModalBody();
        });
        document.getElementById("projectSettingsForm")?.addEventListener("submit", (e) => {
            e.preventDefault();
            saveProjectSettingsFromModal();
        });

        document.getElementById("avionicsLibrarySearch")?.addEventListener("input", (e) => {
            state.avionicsLibrary.searchQuery = e.target.value || "";
            if (!state.avionicsLibrary.loaded && !state.avionicsLibrary.loading) {
                fetchAvionicsLibrary();
            }
            renderAvionicsLibraryPalette();
        });
        const openPopoutLibrary = () => {
            const q = document.getElementById("avionicsLibrarySearch")?.value || "";
            openAvionicsBrowserModal({ initialQuery: q, defaultToActive: true });
        };
        document.getElementById("popoutAvionicsLibraryBtn")?.addEventListener("click", openPopoutLibrary);
        document.getElementById("openAvionicsBrowserBtn")?.addEventListener("click", openPopoutLibrary);
        document.getElementById("closeAvionicsBrowserModalBtn")?.addEventListener("click", closeAvionicsBrowserModal);
        document.getElementById("avionicsBrowserModal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "avionicsBrowserModal") closeAvionicsBrowserModal();
        });
        document.getElementById("browserOpenSettingsBtn")?.addEventListener("click", () => {
            closeAvionicsBrowserModal();
            openProjectSettingsModal();
        });
        document.getElementById("browserSearchInput")?.addEventListener("input", (e) => {
            state.avionicsLibrary.browserModal.query = e.target.value || "";
            state.avionicsLibrary.browserModal.selectedComponentId = null;
            renderAvionicsBrowserModal();
        });
        document.getElementById("browserSystemSelect")?.addEventListener("change", (e) => {
            state.avionicsLibrary.browserModal.brandFilter = e.target.value || "all";
            renderAvionicsBrowserModal();
        });
        document.getElementById("browserCategorySelect")?.addEventListener("change", (e) => {
            state.avionicsLibrary.browserModal.categoryFilter = e.target.value || "all";
            renderAvionicsBrowserModal();
        });
        document.querySelectorAll("#browserGroupByToggle [data-group-by]").forEach((btn) => {
            btn.addEventListener("click", () => {
                const mode = btn.getAttribute("data-group-by") === "category" ? "category" : "brand";
                state.avionicsLibrary.browserModal.groupBy = mode;
                renderAvionicsBrowserModal();
            });
        });
        document.querySelectorAll("#paletteGroupByToggle [data-palette-group]").forEach((btn) => {
            btn.addEventListener("click", () => {
                const mode = btn.getAttribute("data-palette-group") === "category" ? "category" : "brand";
                state.avionicsLibrary.paletteGroupBy = mode;
                renderAvionicsLibraryPalette();
            });
        });
        document.getElementById("browserMainOnlyCheck")?.addEventListener("change", (e) => {
            state.avionicsLibrary.browserModal.mainOnly = Boolean(e.target.checked);
            renderAvionicsBrowserModal();
        });
        document.getElementById("browserClearBatchBtn")?.addEventListener("click", () => {
            state.avionicsLibrary.browserModal.selectedForBatch.clear();
            renderAvionicsBrowserModal();
        });
        document.getElementById("browserPlaceBatchBtn")?.addEventListener("click", () => {
            const bm = state.avionicsLibrary.browserModal;
            const selectedComps = Array.from(bm.selectedForBatch)
                .map((id) => state.avionicsLibrary.componentsById.get(id))
                .filter(Boolean);
            if (selectedComps.length === 0) return;
            bm.selectedForBatch.clear();
            closeAvionicsBrowserModal();
            placeMultipleAvionicsComponentsOnCanvas(selectedComps);
        });

        // Auto-Wire modal wiring
        document.getElementById("paletteAutoWireBtn")?.addEventListener("click", openAutoWireModal);
        document.getElementById("closeAutoWireModalBtn")?.addEventListener("click", closeAutoWireModal);
        document.getElementById("cancelAutoWireBtn")?.addEventListener("click", closeAutoWireModal);
        document.getElementById("autoWireModal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "autoWireModal") closeAutoWireModal();
        });
        document.getElementById("autoWireSkipWiredCheck")?.addEventListener("change", () => {
            if (!document.getElementById("autoWireModal")?.hidden) {
                fetchAutoWirePlan();
            }
        });
        document.getElementById("autoWireSelectAllBtn")?.addEventListener("click", () => {
            const groups = state.autoWire.plan?.groups || [];
            state.autoWire.selectedGroupIds = new Set(groups.map((g) => g.id));
            renderAutoWireModal();
        });
        document.getElementById("autoWireSelectNoneBtn")?.addEventListener("click", () => {
            state.autoWire.selectedGroupIds.clear();
            renderAutoWireModal();
        });
        document.getElementById("applyAutoWireBtn")?.addEventListener("click", applyAutoWirePlan);

        // In-window Third-Party Disclaimer modal wiring
        document.querySelectorAll("[data-open-disclaimer]").forEach((btn) => {
            btn.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
                openDisclaimerModal();
            });
        });
        document.getElementById("closeDisclaimerModalBtn")?.addEventListener("click", closeDisclaimerModal);
        document.getElementById("closeDisclaimerFooterBtn")?.addEventListener("click", closeDisclaimerModal);
        document.getElementById("disclaimerModal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "disclaimerModal") closeDisclaimerModal();
        });

        // One-time What's New release splash modal wiring
        document.getElementById("closeWhatsNewModalBtn")?.addEventListener("click", () => {
            closeWhatsNewModal({ markSeen: true });
        });
        document.getElementById("whatsNewStartBtn")?.addEventListener("click", () => {
            closeWhatsNewModal({ markSeen: true });
        });
        document.getElementById("whatsNewModal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "whatsNewModal") closeWhatsNewModal({ markSeen: true });
        });
        document.getElementById("whatsNewOpenSettingsBtn")?.addEventListener("click", () => {
            closeWhatsNewModal({ markSeen: true });
            openProjectSettingsModal();
        });
        document.getElementById("whatsNewGuideLink")?.addEventListener("click", () => {
            markWhatsNewSeen();
        });
        document.getElementById("footerVersionBadge")?.addEventListener("click", () => {
            if (!IS_READ_ONLY_VIEWER) openWhatsNewModal({ force: true });
        });
        document.getElementById("userMenuWhatsNewBtn")?.addEventListener("click", () => {
            closeUserAccountMenu();
            openWhatsNewModal({ force: true });
        });

        // Mobile drawer toggle wiring (<= 900px viewports)
        document.getElementById("mobileLibraryToggleBtn")?.addEventListener("click", () => {
            setMobileDrawer(document.body.classList.contains("mobile-left-open") ? null : "left");
        });
        document.getElementById("mobileInspectorToggleBtn")?.addEventListener("click", () => {
            setMobileDrawer(document.body.classList.contains("mobile-right-open") ? null : "right");
        });
        document.getElementById("mobileDrawerBackdrop")?.addEventListener("click", closeMobileDrawers);

        document.getElementById("newWireShielded")?.addEventListener("change", (e) => {
            state.wireStyle.shielded = e.target.checked;
        });
        document.getElementById("newWireAwg")?.addEventListener("change", (e) => {
            state.wireStyle.awg = e.target.value;
        });

        document.getElementById("sheetsListMenuBtn")?.addEventListener("click", toggleSheetsListMenu);
        document.getElementById("sheetActionsMenuBtn")?.addEventListener("click", toggleSheetActionsMenu);
        document.getElementById("renamePageBtn")?.addEventListener("click", () => {
            closeTopbarAndFooterMenus();
            promptRenameSheet(activePage());
        });
        document.getElementById("pageTabsList")?.addEventListener("wheel", (e) => {
            const host = e.currentTarget;
            if (host.scrollWidth <= host.clientWidth) return;
            const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
            if (delta !== 0) {
                e.preventDefault();
                host.scrollLeft += delta;
            }
        }, { passive: false });

        document.getElementById("addPageBtn")?.addEventListener("click", () => {
            closeTopbarAndFooterMenus();
            openNewSheetModal();
        });
        document.getElementById("closeNewSheetModalBtn")?.addEventListener("click", closeNewSheetModal);
        document.getElementById("cancelNewSheetBtn")?.addEventListener("click", closeNewSheetModal);
        document.getElementById("newSheetModal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "newSheetModal") closeNewSheetModal();
        });
        document.getElementById("newSheetForm")?.addEventListener("submit", (e) => {
            e.preventDefault();
            if (!canEdit()) return openAuthModal();
            const nameInput = document.getElementById("newSheetNameInput");
            const errEl = document.getElementById("newSheetErrorMsg");
            const rawName = (nameInput?.value || "").trim();
            if (!rawName) {
                if (errEl) {
                    errEl.textContent = "Please enter a sheet name.";
                    errEl.hidden = false;
                }
                nameInput?.focus();
                return;
            }
            const mode = document.querySelector('input[name="newSheetMode"]:checked')?.value || "detailed";
            const showWireLabels = Boolean(document.getElementById("newSheetShowWireLabels")?.checked ?? true);
            const showPinLabels = Boolean(document.getElementById("newSheetShowPinLabels")?.checked ?? true);

            pushUndo();
            const np = {
                id: uid("page"),
                name: rawName,
                mode,
                showAllWireLabels: showWireLabels,
                showAllPinLabels: showPinLabels,
                autoDeconflictWires: true,
                defaultRouting: "orthogonal",
                boxes: [],
                terminations: [],
                wires: [],
                notes: [],
            };
            state.project.pages.push(np);
            state.activePageId = np.id;
            state.selection = null;
            state.multiSelectedIds.clear();
            closeNewSheetModal();
            fitViewToContent();
            renderAll();
        });

        document.getElementById("dupPageBtn")?.addEventListener("click", () => {
            closeTopbarAndFooterMenus();
            if (!canEdit()) return openAuthModal();
            const cur = activePage();
            if (!cur) return;
            pushUndo();
            const copy = clone(cur);
            copy.id = uid("page");
            copy.name = `${cur.name} (Copy)`;
            state.project.pages.push(copy);
            state.activePageId = copy.id;
            renderAll();
        });

        document.getElementById("delPageBtn")?.addEventListener("click", () => {
            closeTopbarAndFooterMenus();
            if (!canEdit()) return openAuthModal();
            if (state.project.pages.length <= 1) return alert("Cannot delete the last remaining sheet.");
            const cur = activePage();
            if (!cur || !confirm(`Delete sheet "${cur.name}"?`)) return;
            pushUndo();
            state.project.pages = state.project.pages.filter((p) => p.id !== cur.id);
            state.activePageId = state.project.pages[0].id;
            state.selection = null;
            state.multiSelectedIds.clear();
            if (state.activePageId) recomputePagePinIndex(activePage());
            fitViewToContent();
            renderAll();
        });

        document.getElementById("projectsBtn")?.addEventListener("click", openProjectsModal);
        document.getElementById("topFeedbackBtn")?.addEventListener("click", () => {
            closeTopbarAndFooterMenus();
            closeUserAccountMenu();
            openProfileModal("feedback");
        });
        const handleGuideTrigger = (e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            closeTopbarAndFooterMenus();
            closeUserAccountMenu();
            closeProfileModal();
            openGuideModal();
        };
        document.getElementById("topGuideLink")?.addEventListener("click", handleGuideTrigger);
        document.getElementById("userMenuGuideLink")?.addEventListener("click", handleGuideTrigger);
        document.getElementById("profileGuideLink")?.addEventListener("click", handleGuideTrigger);
        document.getElementById("guideModal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "guideModal") closeGuideModal();
        });
        window.addEventListener("message", (event) => {
            if (event.origin !== window.location.origin) return;
            if (event.data?.type === "simple-wiring:close-guide") {
                closeGuideModal();
            }
        });
        document.getElementById("authBtn")?.addEventListener("click", () => {
            if (state.auth.authenticated && state.auth.user) {
                toggleUserAccountMenu();
            } else {
                state.pendingSaveAfterAuth = Boolean(state.dirty);
                openAuthModal("login");
            }
        });
        document.getElementById("userMenuProfileBtn")?.addEventListener("click", () => {
            closeUserAccountMenu();
            openProfileModal("overview");
        });
        document.getElementById("userMenuProjectsBtn")?.addEventListener("click", () => {
            closeUserAccountMenu();
            openProjectsModal();
        });
        document.getElementById("userMenuShareBtn")?.addEventListener("click", () => {
            closeUserAccountMenu();
            openShareModal();
        });
        document.getElementById("closeShareModalBtn")?.addEventListener("click", closeShareModal);
        document.getElementById("shareProjectModal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "shareProjectModal") closeShareModal();
        });
        document.getElementById("shareEnabledCheck")?.addEventListener("change", (e) => {
            void updateProjectSharing(Boolean(e.target.checked), false);
        });
        document.getElementById("regenerateShareTokenBtn")?.addEventListener("click", () => {
            if (!confirm("Generate a new link? The previous embed and viewer URLs will stop working immediately.")) return;
            void updateProjectSharing(true, true);
        });
        const wireCopyBtn = (btnId, inputId) => {
            const btn = document.getElementById(btnId);
            if (!btn) return;
            btn.addEventListener("click", async () => {
                const val = document.getElementById(inputId)?.value || "";
                if (!val) return;
                try {
                    await navigator.clipboard.writeText(val);
                    const prev = btn.textContent;
                    btn.textContent = "Copied!";
                    setTimeout(() => { btn.textContent = prev; }, 1400);
                } catch (_) {}
            });
        };
        wireCopyBtn("copyShareEmbedUrlBtn", "shareEmbedUrlInput");
        wireCopyBtn("copyShareViewUrlBtn", "shareViewUrlInput");
        wireCopyBtn("copyShareIframeBtn", "shareIframeSnippetInput");
        document.getElementById("userMenuFeedbackBtn")?.addEventListener("click", () => {
            closeUserAccountMenu();
            openProfileModal("feedback");
        });
        document.querySelectorAll("#userAccountMenu a").forEach((a) => {
            a.addEventListener("click", () => closeUserAccountMenu());
        });
        document.getElementById("userMenuSignOutBtn")?.addEventListener("click", performSignOut);
        document.getElementById("closeProfileModalBtn")?.addEventListener("click", closeProfileModal);
        document.getElementById("profileModal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "profileModal") closeProfileModal();
        });
        document.getElementById("profileTabOverview")?.addEventListener("click", () => switchProfileTab("overview"));
        document.getElementById("profileTabSecurity")?.addEventListener("click", () => switchProfileTab("security"));
        document.getElementById("profileTabFeedback")?.addEventListener("click", () => switchProfileTab("feedback"));
        document.getElementById("profileNameForm")?.addEventListener("submit", async (e) => {
            e.preventDefault();
            hideProfileMessages();
            const msgEl = document.getElementById("profileNameMsg");
            const errEl = document.getElementById("profileNameErr");
            const displayName = (document.getElementById("profileDisplayNameInput")?.value || "").trim();
            const resp = await fetch("/api/account/profile", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ displayName }),
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) {
                if (errEl) {
                    errEl.textContent = data.error || "Could not update profile.";
                    errEl.hidden = false;
                }
                return;
            }
            if (data.user) {
                state.auth.user = { ...(state.auth.user || {}), ...data.user };
                updateAuthUi();
            }
            if (msgEl) {
                msgEl.textContent = "Display name updated.";
                msgEl.hidden = false;
            }
        });
        document.getElementById("profilePasswordForm")?.addEventListener("submit", async (e) => {
            e.preventDefault();
            hideProfileMessages();
            const msgEl = document.getElementById("profilePwMsg");
            const errEl = document.getElementById("profilePwErr");
            const currentPassword = document.getElementById("profileCurrentPw")?.value || "";
            const newPassword = document.getElementById("profileNewPw")?.value || "";
            const confirmPassword = document.getElementById("profileConfirmPw")?.value || "";
            if (newPassword !== confirmPassword) {
                if (errEl) {
                    errEl.textContent = "New passwords do not match.";
                    errEl.hidden = false;
                }
                return;
            }
            const resp = await fetch("/api/account/password", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ currentPassword, newPassword }),
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) {
                if (errEl) {
                    errEl.textContent = data.error || "Could not update password.";
                    errEl.hidden = false;
                }
                return;
            }
            for (const id of ["profileCurrentPw", "profileNewPw", "profileConfirmPw"]) {
                const el = document.getElementById(id);
                if (el) el.value = "";
            }
            if (msgEl) {
                msgEl.textContent = "Password updated.";
                msgEl.hidden = false;
            }
        });
        document.getElementById("profileDeleteForm")?.addEventListener("submit", async (e) => {
            e.preventDefault();
            hideProfileMessages();
            const errEl = document.getElementById("profileDeleteErr");
            const currentPassword = document.getElementById("profileDeletePw")?.value || "";
            const confirm = (document.getElementById("profileDeleteConfirm")?.value || "").trim();
            if (confirm !== "DELETE") {
                if (errEl) {
                    errEl.textContent = "Type DELETE to confirm permanent account deletion.";
                    errEl.hidden = false;
                }
                return;
            }
            const resp = await fetch("/api/account", {
                method: "DELETE",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ currentPassword, confirm }),
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) {
                if (errEl) {
                    errEl.textContent = data.error || "Could not delete account.";
                    errEl.hidden = false;
                }
                return;
            }
            state.auth.authenticated = false;
            state.auth.user = null;
            state.activeProjectId = null;
            state.projects = [];
            closeProfileModal();
            closeProjectsModal();
            await loadCurrentProject();
            await refreshUserConnectors();
            updateAuthUi();
        });
        document.getElementById("profileFeedbackForm")?.addEventListener("submit", async (e) => {
            e.preventDefault();
            hideProfileMessages();
            const msgEl = document.getElementById("profileFeedbackMsg");
            const errEl = document.getElementById("profileFeedbackErr");
            const category = document.getElementById("profileFeedbackCategory")?.value || "general";
            const messageEl = document.getElementById("profileFeedbackMessage");
            const message = (messageEl?.value || "").trim();
            if (!message) {
                if (errEl) {
                    errEl.textContent = "Please enter your feedback message.";
                    errEl.hidden = false;
                }
                return;
            }
            const resp = await fetch("/api/feedback", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ category, message }),
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) {
                if (errEl) {
                    errEl.textContent = data.error || "Could not submit feedback.";
                    errEl.hidden = false;
                }
                return;
            }
            if (messageEl) messageEl.value = "";
            if (msgEl) {
                msgEl.textContent = "Thank you — your feedback was submitted.";
                msgEl.hidden = false;
            }
        });
        document.getElementById("closeAuthModalBtn")?.addEventListener("click", closeAuthModal);
        document.querySelectorAll(".auth-cancel-btn").forEach((b) => b.addEventListener("click", closeAuthModal));
        document.getElementById("authModal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "authModal") closeAuthModal();
        });
        document.getElementById("authTabLogin")?.addEventListener("click", () => switchAuthTab("login"));
        document.getElementById("authTabRegister")?.addEventListener("click", () => switchAuthTab("register"));

        document.getElementById("closeProjectsModalBtn")?.addEventListener("click", closeProjectsModal);
        document.getElementById("projectsModal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "projectsModal") closeProjectsModal();
        });
        document.getElementById("createBlankProjectBtn")?.addEventListener("click", () => createProjectOnServer("blank"));
        document.getElementById("createStarterProjectBtn")?.addEventListener("click", () => createProjectOnServer("starter"));
        document.getElementById("newLibraryConnectorBtn")?.addEventListener("click", () => openConnectorLibraryModal());
        document.getElementById("closeLibConnModalBtn")?.addEventListener("click", closeConnectorLibraryModal);
        document.getElementById("cancelLibConnBtn")?.addEventListener("click", closeConnectorLibraryModal);
        document.getElementById("connectorLibraryModal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "connectorLibraryModal") closeConnectorLibraryModal();
        });
        document.getElementById("libConnAddPinBtn")?.addEventListener("click", () => {
            const pins = state.libraryModalState.pins;
            if (pins.length >= 128) return;
            pins.push({ number: nextPinNumber(pins), label: "", awg: "", breaker: "", notes: "", color: "", stripeColor: "", colorName: "" });
            renderLibConnPinsList();
        });
        document.getElementById("libConnRemovePinBtn")?.addEventListener("click", () => {
            const pins = state.libraryModalState.pins;
            if (pins.length <= 1) return;
            pins.pop();
            renderLibConnPinsList();
        });
        document.getElementById("libConnApplyPinCountBtn")?.addEventListener("click", () => {
            const rawCount = parseInt(document.getElementById("libConnPinCountInput")?.value || "1", 10);
            const targetCount = Math.max(1, Math.min(128, Number.isFinite(rawCount) ? rawCount : 1));
            const pins = state.libraryModalState.pins;
            while (pins.length < targetCount) {
                pins.push({ number: nextPinNumber(pins), label: "", awg: "", breaker: "", notes: "", color: "", stripeColor: "", colorName: "" });
            }
            if (pins.length > targetCount) {
                pins.length = targetCount;
            }
            renderLibConnPinsList();
        });
        document.getElementById("libConnPasteCsvBtn")?.addEventListener("click", () => {
            openBulkPinPasteModal({ mode: "library" });
        });
        document.getElementById("closeBulkPinPasteModalBtn")?.addEventListener("click", closeBulkPinPasteModal);
        document.getElementById("cancelBulkPinBtn")?.addEventListener("click", closeBulkPinPasteModal);
        document.getElementById("bulkPinPasteModal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "bulkPinPasteModal") closeBulkPinPasteModal();
        });
        document.getElementById("bulkPinTextarea")?.addEventListener("input", updateBulkPinPreview);
        document.getElementById("bulkPinStartIndex")?.addEventListener("input", updateBulkPinPreview);
        document.getElementById("bulkPinPasteForm")?.addEventListener("submit", (e) => {
            e.preventDefault();
            const errEl = document.getElementById("bulkPinErrorMsg");
            if (errEl) errEl.hidden = true;
            const rawText = document.getElementById("bulkPinTextarea")?.value || "";
            const startNum = Math.max(1, Math.min(128, parseInt(document.getElementById("bulkPinStartIndex")?.value || "1", 10) || 1));
            const expand = Boolean(document.getElementById("bulkPinExpandCheck")?.checked ?? true);
            const { pins: parsedPins } = parseBulkPinsText(rawText);
            if (parsedPins.length === 0) {
                if (errEl) {
                    errEl.textContent = "Paste at least one pin name or CSV value.";
                    errEl.hidden = false;
                }
                return;
            }
            const target = state.bulkPinTarget;
            if (!target) {
                closeBulkPinPasteModal();
                return;
            }
            if (target.mode === "library") {
                applyParsedPinsToPinArray(
                    state.libraryModalState.pins,
                    parsedPins,
                    startNum - 1,
                    expand,
                    (num) => ({ number: num, label: "", awg: "", breaker: "", notes: "", color: "", stripeColor: "", colorName: "" })
                );
                renderLibConnPinsList();
                closeBulkPinPasteModal();
                return;
            }
            const { box, conn } = target;
            if (!box || !conn || !canEdit()) {
                closeBulkPinPasteModal();
                return;
            }
            pushUndo();
            const applied = applyParsedPinsToPinArray(
                conn.pins,
                parsedPins,
                startNum - 1,
                expand,
                (num) => ({ id: uid("pin"), number: num, label: "", awg: "", breaker: "", notes: "", color: "", stripeColor: "", colorName: "" })
            );
            ensureBoxFitsConnectors(box);
            state.expandedConnectorId = conn.id;
            closeBulkPinPasteModal();
            renderAll();
            const hud = document.getElementById("hoverHud");
            if (hud) {
                hud.textContent = `📋 Updated ${applied} pin${applied === 1 ? "" : "s"} on ${box.label} · ${conn.label || "Connector"}`;
                hud.hidden = false;
            }
        });
        document.getElementById("closeWireGroupModalBtn")?.addEventListener("click", closeWireGroupModal);
        document.getElementById("cancelWireGroupBtn")?.addEventListener("click", closeWireGroupModal);
        document.getElementById("wireGroupModal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "wireGroupModal") closeWireGroupModal();
        });
        document.getElementById("wireGroupShieldedCheck")?.addEventListener("change", syncWireGroupModalDrainUi);
        document.getElementById("wireGroupDrainMode")?.addEventListener("change", syncWireGroupModalDrainUi);
        document.getElementById("wireGroupSelectAllBtn")?.addEventListener("click", () => {
            document.querySelectorAll("#wireGroupChecklist .cad-wire-group-member-cb").forEach((cb) => { cb.checked = true; });
        });
        document.getElementById("wireGroupSelectNoneBtn")?.addEventListener("click", () => {
            document.querySelectorAll("#wireGroupChecklist .cad-wire-group-member-cb").forEach((cb) => { cb.checked = false; });
        });
        document.getElementById("wireGroupForm")?.addEventListener("submit", (e) => {
            e.preventDefault();
            const page = activePage();
            const errEl = document.getElementById("wireGroupErrorMsg");
            if (errEl) errEl.hidden = true;
            if (!page || !canEdit()) {
                closeWireGroupModal();
                return;
            }
            const checkedIds = Array.from(document.querySelectorAll("#wireGroupChecklist .cad-wire-group-member-cb:checked"))
                .map((cb) => cb.value)
                .filter(Boolean);
            if (checkedIds.length < 1) {
                if (errEl) {
                    errEl.textContent = "Select at least one wire to include in the group.";
                    errEl.hidden = false;
                }
                return;
            }
            const name = (document.getElementById("wireGroupNameInput")?.value || "").trim().slice(0, 80);
            const shielded = Boolean(document.getElementById("wireGroupShieldedCheck")?.checked);
            const twisted = Boolean(document.getElementById("wireGroupTwistedCheck")?.checked);
            const showLabel = Boolean(document.getElementById("wireGroupShowLabelCheck")?.checked);
            const drainMode = document.getElementById("wireGroupDrainMode")?.value || "gnd";
            const drainNote = (document.getElementById("wireGroupDrainNoteInput")?.value || "").trim().slice(0, 40);
            const modalState = state.wireGroupModalState || {};

            if (modalState.editingGroupId) {
                const grp = (page.wireGroups || []).find((g) => g.id === modalState.editingGroupId);
                if (grp) {
                    pushUndo();
                    const memberSet = new Set(checkedIds);
                    for (const other of page.wireGroups || []) {
                        if (other.id !== grp.id && Array.isArray(other.wireIds)) {
                            other.wireIds = other.wireIds.filter((id) => !memberSet.has(id));
                        }
                    }
                    grp.name = name;
                    grp.shielded = shielded;
                    grp.twisted = twisted;
                    grp.showLabel = showLabel;
                    grp.drainMode = ["gnd", "none", "label"].includes(drainMode) ? drainMode : "gnd";
                    grp.drainNote = drainNote;
                    grp.wireIds = checkedIds;
                    pruneWireGroups(page);
                    state.selection = { type: "wireGroup", id: grp.id };
                    state.multiSelectedIds.clear();
                    closeWireGroupModal();
                    renderAll();
                    return;
                }
            }

            closeWireGroupModal();
            createWireGroupFromIds(page, checkedIds, {
                name,
                shielded,
                twisted,
                showLabel,
                drainMode,
                drainNote,
                sourceConnectorId: modalState.connId || null,
            });
        });
        document.getElementById("connectorLibraryForm")?.addEventListener("submit", async (e) => {
            e.preventDefault();
            const errEl = document.getElementById("libConnErrorMsg");
            if (errEl) errEl.hidden = true;
            const name = (document.getElementById("libConnName")?.value || "").trim();
            const shortName = (document.getElementById("libConnShortName")?.value || "").trim();
            const layout = document.getElementById("libConnLayout")?.value || "single";
            const gender = normalizeConnGender(document.getElementById("libConnGender")?.value || "");
            const description = (document.getElementById("libConnDesc")?.value || "").trim();
            const pins = state.libraryModalState.pins || [];

            if (!name) {
                if (errEl) {
                    errEl.textContent = "Connector name is required.";
                    errEl.hidden = false;
                }
                return;
            }

            const editingId = state.libraryModalState.editingId;
            const url = editingId ? `/api/connectors/${encodeURIComponent(editingId)}` : "/api/connectors";
            const method = editingId ? "PUT" : "POST";
            const resp = await fetch(url, {
                method,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name, shortName, layout, gender, description, pins }),
            });
            const payload = await resp.json().catch(() => ({}));
            if (!resp.ok) {
                if (errEl) {
                    errEl.textContent = payload.error || "Could not save connector.";
                    errEl.hidden = false;
                }
                return;
            }
            closeConnectorLibraryModal();
            await refreshUserConnectors();
        });

        document.getElementById("closeApplyPinsModalBtn")?.addEventListener("click", closeApplyPinsModal);
        document.getElementById("cancelApplyPinsBtn")?.addEventListener("click", closeApplyPinsModal);
        document.getElementById("applyPinsModal")?.addEventListener("click", (e) => {
            if (e.target && e.target.id === "applyPinsModal") closeApplyPinsModal();
        });
        document.getElementById("applyPinsSelectMatchingBtn")?.addEventListener("click", () => {
            const srcLen = state.applyPinsSource?.pins?.length || 0;
            document.querySelectorAll(".apply-pin-target-cb").forEach((cb) => {
                cb.checked = parseInt(cb.dataset.pinCount || "0", 10) === srcLen;
            });
        });
        document.getElementById("applyPinsSelectAllBtn")?.addEventListener("click", () => {
            document.querySelectorAll(".apply-pin-target-cb").forEach((cb) => { cb.checked = true; });
        });
        document.getElementById("applyPinsClearAllBtn")?.addEventListener("click", () => {
            document.querySelectorAll(".apply-pin-target-cb").forEach((cb) => { cb.checked = false; });
        });
        document.getElementById("applyPinsForm")?.addEventListener("submit", (e) => {
            e.preventDefault();
            const errEl = document.getElementById("applyPinsErrorMsg");
            if (errEl) errEl.hidden = true;
            const checked = Array.from(document.querySelectorAll(".apply-pin-target-cb:checked"));
            if (checked.length === 0) {
                if (errEl) {
                    errEl.textContent = "Select at least one target connector.";
                    errEl.hidden = false;
                }
                return;
            }
            const srcPins = state.applyPinsSource?.pins || [];
            pushUndo();
            for (const cb of checked) {
                const pg = (state.project?.pages || []).find((p) => p.id === cb.dataset.pageId);
                const bx = (pg?.boxes || []).find((b) => b.id === cb.dataset.boxId);
                const cn = (bx?.connectors || []).find((c) => c.id === cb.dataset.connId);
                if (bx && cn) {
                    applyPinDefinitionsToConnector(bx, cn, srcPins);
                }
            }
            const curPage = activePage();
            if (curPage) recomputePagePinIndex(curPage);
            closeApplyPinsModal();
            renderAll();
        });

        document.getElementById("projectsSignOutBtn")?.addEventListener("click", performSignOut);

        document.getElementById("authLoginForm")?.addEventListener("submit", async (e) => {
            e.preventDefault();
            const errEl = document.getElementById("authLoginError");
            if (errEl) errEl.hidden = true;
            const email = document.getElementById("authLoginEmail")?.value || "";
            const password = document.getElementById("authLoginPassword")?.value || "";
            const rememberMe = Boolean(document.getElementById("authLoginRemember")?.checked ?? true);
            const resp = await fetch("/api/auth/login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email, password, rememberMe }),
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) {
                if (errEl) {
                    errEl.textContent = data.error || "Sign in failed.";
                    errEl.hidden = false;
                }
                return;
            }
            state.auth.authenticated = true;
            state.auth.user = data.user || null;
            const shouldOpenFeedback = Boolean(state.pendingFeedbackAfterAuth);
            state.pendingFeedbackAfterAuth = false;
            closeAuthModal(false);
            if (state.pendingSaveAfterAuth && state.dirty && state.project) {
                state.pendingSaveAfterAuth = false;
                const saveNew = await fetch("/api/projects", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ name: state.project.name || "My Wiring Project", data: state.project }),
                });
                if (saveNew.ok) {
                    const created = await saveNew.json();
                    state.activeProjectId = created.id;
                    state.project.projectId = created.id;
                    markDirty(false);
                }
            } else {
                state.pendingSaveAfterAuth = false;
                await loadCurrentProject();
            }
            await refreshUserConnectors();
            updateAuthUi();
            renderAll();
            if (shouldOpenFeedback) openProfileModal("feedback");
        });

        document.getElementById("authRegisterForm")?.addEventListener("submit", async (e) => {
            e.preventDefault();
            const errEl = document.getElementById("authRegError");
            const showErr = (msg) => {
                if (errEl) {
                    errEl.textContent = msg;
                    errEl.hidden = false;
                }
            };
            if (errEl) errEl.hidden = true;

            const displayName = (document.getElementById("authRegName")?.value || "").trim();
            const email = (document.getElementById("authRegEmail")?.value || "").trim();
            const password = document.getElementById("authRegPassword")?.value || "";
            const confirm = document.getElementById("authRegConfirm")?.value || "";
            const loadSampleProject = Boolean(document.getElementById("authRegLoadSample")?.checked);
            const termsAccepted = Boolean(document.getElementById("authRegTerms")?.checked);

            if (password !== confirm) return showErr("Passwords do not match.");
            if (!termsAccepted) return showErr("You must accept the Terms of Service and Privacy Policy.");

            const resp = await fetch("/api/auth/register", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    displayName,
                    email,
                    password,
                    termsAccepted,
                    rememberMe: true,
                    loadSampleProject,
                    initialProject: state.dirty ? state.project : null,
                }),
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) return showErr(data.error || "Registration failed.");

            const sampleCb = document.getElementById("authRegLoadSample");
            if (sampleCb) sampleCb.checked = false;

            state.auth.authenticated = true;
            state.auth.user = data.user || null;
            state.pendingSaveAfterAuth = false;
            const shouldOpenFeedback = Boolean(state.pendingFeedbackAfterAuth);
            state.pendingFeedbackAfterAuth = false;
            closeAuthModal(false);
            if (loadSampleProject && data.activeProjectId) {
                await loadProjectById(data.activeProjectId);
            } else if (state.dirty && data.activeProjectId) {
                state.activeProjectId = data.activeProjectId;
                state.project.projectId = data.activeProjectId;
                markDirty(false);
            } else {
                await loadCurrentProject();
            }
            await refreshUserConnectors();
            updateAuthUi();
            renderAll();
            if (shouldOpenFeedback) openProfileModal("feedback");
        });

        if (!IS_READ_ONLY_VIEWER) {
            maybeShowWhatsNewModal();
        }
    }

    init().catch((err) => console.error("Schematics editor init failed:", err));
})();
