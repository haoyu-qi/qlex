"use strict";

/**
 * QLEX Engram Galaxy 3D Engine (Zero-Dependency Shared Kernel)
 *
 * Inspired by Obsidian Galaxy View, 3D Graph, and Cyberspace:
 *  - Celestial 3D Memory & Knowledge Graph visualization (Project Hubs, Mental Models,
 *    Conclusion Planets, Filtered Entities, Obsidian Notes, Optional Raw Rollup Stardust)
 *  - 3 Morphing Layouts: `galaxy` (spiral cluster arms), `force3d` (3D spherical force), `planar2d` (Cyberspace 2D)
 *  - Smooth damped Orbit / Pan / Zoom + Cubic Fly-To focus + Global / Local 1-hop / Local 2-hop depth
 *  - Graphiti Bi-Temporal Time-Travel filtering + Multilingual Semantic Gravity Edges
 *  - Roam / Screensaver autopilot cruise + Auto Dark/Light theme adaptation
 *
 * Universal export: works both in browser/Electron (`window.QlexMemoryGalaxy3D`) and CommonJS (`module.exports`).
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === "object" && module.exports) {
        module.exports = api;
    }
    if (root && typeof root === "object") {
        root.QlexMemoryGalaxy3D = api;
    }
})(typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : this), function () {

    const KIND_META = Object.freeze({
        project:      { label: "项目星团", colorDark: "#a78bfa", colorLight: "#6d28d9", radius: 11.5, glow: 3.1, tier: 4 },
        mental_model: { label: "心智模型", colorDark: "#f472b6", colorLight: "#be185d", radius: 9.8,  glow: 3.0, tier: 4 },
        observation:  { label: "反思洞察", colorDark: "#c084fc", colorLight: "#7e22ce", radius: 8.2,  glow: 2.5, tier: 3 },
        opinion:      { label: "偏好原则", colorDark: "#fbbf24", colorLight: "#b45309", radius: 7.4,  glow: 2.3, tier: 3 },
        lesson:       { label: "排错教训", colorDark: "#34d399", colorLight: "#047857", radius: 7.4,  glow: 2.3, tier: 3 },
        experience:   { label: "经验教训", colorDark: "#34d399", colorLight: "#047857", radius: 7.0,  glow: 2.1, tier: 2 },
        world:        { label: "事实决策", colorDark: "#38bdf8", colorLight: "#0369a1", radius: 6.8,  glow: 2.1, tier: 2 },
        note:         { label: "Obsidian 笔记", colorDark: "#fb7185", colorLight: "#e11d48", radius: 6.4, glow: 2.0, tier: 2 },
        entity:       { label: "知识实体", colorDark: "#94a3b8", colorLight: "#475569", radius: 4.8,  glow: 1.5, tier: 1 },
        rollup:       { label: "原始 Rollup", colorDark: "#67e8f9", colorLight: "#0e7490", radius: 4.1, glow: 1.3, tier: 0 },
    });

    const EDGE_META = Object.freeze({
        belongs_to: { label: "归属项目", dark: "rgba(167,139,250,0.22)", light: "rgba(109,40,217,0.18)", dashed: false, width: 1.0 },
        relation:   { label: "图谱关系", dark: "rgba(148,163,184,0.28)", light: "rgba(71,85,105,0.24)",  dashed: false, width: 1.1 },
        evidence:   { label: "证据溯源", dark: "rgba(251,191,36,0.34)",  light: "rgba(180,83,9,0.30)",   dashed: true,  width: 1.15 },
        supersedes: { label: "演进替代", dark: "rgba(251,113,133,0.52)", light: "rgba(225,29,72,0.45)",  dashed: true,  width: 1.4 },
        temporal:   { label: "历史演进", dark: "rgba(249,115,22,0.44)",  light: "rgba(194,65,12,0.38)",  dashed: true,  width: 1.2 },
        semantic:   { label: "语义引力", dark: "rgba(45,212,191,0.38)",  light: "rgba(15,118,110,0.32)", dashed: true,  width: 1.15 },
        wikilink:   { label: "双链笔记", dark: "rgba(251,113,133,0.28)", light: "rgba(225,29,72,0.22)",  dashed: false, width: 1.0 },
        bridge:     { label: "双脑桥接", dark: "rgba(244,114,182,0.46)", light: "rgba(190,24,93,0.40)",  dashed: true,  width: 1.3 },
    });

    function hashNum(str) {
        let h = 2166136261;
        const s = String(str || "");
        for (let i = 0; i < s.length; i++) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return (h >>> 0) / 4294967295;
    }

    function clamp(v, lo, hi) {
        return v < lo ? lo : v > hi ? hi : v;
    }

    function hexToRgb(hex) {
        const clean = String(hex || "#38bdf8").replace("#", "");
        const n = parseInt(clean.length === 3
            ? clean.split("").map(c => c + c).join("")
            : clean, 16);
        return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }

    function detectAutoTheme(container) {
        if (typeof document === "undefined") return "dark";
        const html = document.documentElement;
        const body = document.body;
        if (body?.classList?.contains("theme-light") || body?.classList?.contains("light-theme")) return "light";
        if (body?.classList?.contains("theme-dark")) return "dark";
        const dt = html?.getAttribute("data-theme") || body?.getAttribute("data-theme") || "";
        if (dt === "porcelain" || dt === "light") return "light";
        if (dt === "obsidian" || dt === "dark") return "dark";
        if (container) {
            try {
                const bg = getComputedStyle(container).backgroundColor;
                const m = bg && bg.match(/\d+/g);
                if (m && m.length >= 3) {
                    const lum = (0.299 * Number(m[0]) + 0.587 * Number(m[1]) + 0.114 * Number(m[2])) / 255;
                    if (m[3] === undefined || Number(m[3]) > 0.25) return lum > 0.56 ? "light" : "dark";
                }
            } catch { /* ignore */ }
        }
        if (typeof window !== "undefined" && window.matchMedia) {
            return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
        }
        return "dark";
    }

    function createMemoryGalaxy3D(container, opts = {}) {
        if (!container) throw new Error("createMemoryGalaxy3D requires a host container element.");

        const canvas = document.createElement("canvas");
        canvas.className = "qlex-galaxy-canvas";
        canvas.style.width = "100%";
        canvas.style.height = "100%";
        canvas.style.display = "block";
        canvas.style.cursor = "grab";
        container.innerHTML = "";
        container.style.position = container.style.position || "relative";
        container.appendChild(canvas);

        const tooltip = document.createElement("div");
        tooltip.className = "qlex-galaxy-tooltip";
        tooltip.style.cssText = [
            "position:absolute",
            "pointer-events:none",
            "z-index:12",
            "max-width:290px",
            "padding:8px 10px",
            "border-radius:10px",
            "font-size:11.5px",
            "line-height:1.45",
            "opacity:0",
            "transform:translate3d(0,4px,0)",
            "transition:opacity 120ms ease",
            "backdrop-filter:blur(14px)",
            "-webkit-backdrop-filter:blur(14px)",
            "box-shadow:0 10px 28px rgba(0,0,0,0.32)",
        ].join(";");
        container.appendChild(tooltip);

        const ctx = canvas.getContext("2d");
        const spriteCache = new Map();

        let width = Math.max(320, container.clientWidth || 640);
        let height = Math.max(240, container.clientHeight || 420);
        let dpr = Math.min(2, (typeof window !== "undefined" ? window.devicePixelRatio : 1) || 1);

        const config = {
            layout: opts.layout || "galaxy",          // "galaxy" | "force3d" | "planar2d"
            theme: opts.theme || "auto",              // "auto" | "dark" | "light"
            depthMode: opts.depthMode || "all",       // "all" | "1hop" | "2hop"
            labelMode: opts.labelMode || "auto",      // "auto" | "all" | "hubs" | "none"
            nodeScale: Number(opts.nodeScale) || 1.0,
            linkOpacity: opts.linkOpacity !== undefined ? Number(opts.linkOpacity) : 0.85,
            showEntities: opts.showEntities !== false,
            showSemanticEdges: opts.showSemanticEdges !== false,
            showTemporalEdges: opts.showTemporalEdges !== false,
            showRollups: Boolean(opts.showRollups),
            showNotes: opts.showNotes !== false,
            roam: Boolean(opts.roam),
            filterCluster: opts.filterCluster || "",
            searchQuery: opts.searchQuery || "",
            asOfTs: opts.asOfTs || null,
            onSelectNode: typeof opts.onSelectNode === "function" ? opts.onSelectNode : null,
            onDoubleClickNode: typeof opts.onDoubleClickNode === "function" ? opts.onDoubleClickNode : null,
            onStats: typeof opts.onStats === "function" ? opts.onStats : null,
        };

        // Camera state (spherical coordinates around target)
        const cam = {
            yaw: 0.55,
            pitch: 0.42,
            dist: 590,
            tx: 0,
            ty: 0,
            tz: 0,
            // Desired camera targets for smooth cubic damping
            dyaw: 0.55,
            dpitch: 0.42,
            ddist: 590,
            dtx: 0,
            dty: 0,
            dtz: 0,
            fov: 580,
        };

        // Ambient deep-space background stars
        const bgStars = Array.from({ length: 240 }, (_, i) => {
            const theta = hashNum(`bs_t_${i}`) * Math.PI * 2;
            const phi = Math.acos(2 * hashNum(`bs_p_${i}`) - 1);
            const r = 750 + hashNum(`bs_r_${i}`) * 700;
            return {
                x: r * Math.sin(phi) * Math.cos(theta),
                y: r * Math.cos(phi),
                z: r * Math.sin(phi) * Math.sin(theta),
                size: 0.6 + hashNum(`bs_s_${i}`) * 1.4,
                alpha: 0.16 + hashNum(`bs_a_${i}`) * 0.48,
                twinklePhase: hashNum(`bs_w_${i}`) * Math.PI * 2,
            };
        });

        let rawData = { nodes: [], edges: [], clusters: [], timeline: { minTs: 0, maxTs: 0, dates: [] } };
        let nodes = [];
        let edges = [];
        let nodeById = new Map();
        let adjacency = new Map();
        let selectedId = null;
        let hoveredId = null;
        let hop1Set = new Set();
        let hop2Set = new Set();

        let dragging = false;
        let dragPan = false;
        let dragMoved = false;
        let lastX = 0;
        let lastY = 0;
        let lastRoamSwitch = 0;
        let roamIdx = 0;
        let animId = 0;
        let destroyed = false;
        let forceStepsLeft = 0;
        let lastClickTime = 0;
        let lastClickNodeId = null;

        function currentTheme() {
            return config.theme === "auto" ? detectAutoTheme(container) : config.theme;
        }

        function resize() {
            const rect = container.getBoundingClientRect();
            const nextW = Math.floor(rect.width || container.clientWidth || 0);
            const nextH = Math.floor(rect.height || container.clientHeight || 0);
            if (nextW < 40 || nextH < 40) return false;
            const nextDpr = Math.min(2, (typeof window !== "undefined" ? window.devicePixelRatio : 1) || 1);
            const targetBufW = Math.floor(nextW * nextDpr);
            const targetBufH = Math.floor(nextH * nextDpr);
            if (nextW === width && nextH === height && nextDpr === dpr && canvas.width === targetBufW && canvas.height === targetBufH) {
                return false;
            }
            width = nextW;
            height = nextH;
            dpr = nextDpr;
            canvas.width = targetBufW;
            canvas.height = targetBufH;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            cam.fov = clamp(Math.min(width, height) * 0.94, 460, 820);
            return true;
        }

        function getGlowSprite(colorHex, isLight) {
            const key = `${colorHex}_${isLight ? "L" : "D"}`;
            if (spriteCache.has(key)) return spriteCache.get(key);
            const size = 64;
            const off = document.createElement("canvas");
            off.width = size;
            off.height = size;
            const c = off.getContext("2d");
            const [r, g, b] = hexToRgb(colorHex);
            const cx = size / 2;
            const grad = c.createRadialGradient(cx, cx, 1, cx, cx, cx);
            if (isLight) {
                grad.addColorStop(0, `rgba(${r},${g},${b},0.92)`);
                grad.addColorStop(0.28, `rgba(${r},${g},${b},0.48)`);
                grad.addColorStop(0.62, `rgba(${r},${g},${b},0.12)`);
                grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
            } else {
                grad.addColorStop(0, `rgba(255,255,255,0.96)`);
                grad.addColorStop(0.18, `rgba(${r},${g},${b},0.90)`);
                grad.addColorStop(0.45, `rgba(${r},${g},${b},0.34)`);
                grad.addColorStop(0.75, `rgba(${r},${g},${b},0.08)`);
                grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
            }
            c.fillStyle = grad;
            c.fillRect(0, 0, size, size);
            spriteCache.set(key, off);
            return off;
        }

        function computeNeighborhood(centerId) {
            hop1Set = new Set();
            hop2Set = new Set();
            if (!centerId || !nodeById.has(centerId)) return;
            hop1Set.add(centerId);
            const n1 = adjacency.get(centerId) || [];
            for (const { neighbor } of n1) {
                hop1Set.add(neighbor);
            }
            for (const id1 of hop1Set) {
                for (const { neighbor } of adjacency.get(id1) || []) {
                    if (!hop1Set.has(neighbor)) hop2Set.add(neighbor);
                }
            }
        }

        function computeLayoutTargets(mode) {
            const n = nodes.length;
            if (!n) return;

            if (mode === "galaxy") {
                // Spiral Galaxy Arm layout grouped by project cluster
                const clusters = new Map();
                for (const node of nodes) {
                    const ck = node.cluster || "全局记忆";
                    if (!clusters.has(ck)) clusters.set(ck, []);
                    clusters.get(ck).push(node);
                }
                const clusterEntries = [...clusters.entries()].sort((a, b) => b[1].length - a[1].length);
                const goldenAngle = 2.399963229728653;

                clusterEntries.forEach(([ck, members], cIdx) => {
                    const armRadius = cIdx === 0 ? 0 : 75 + Math.sqrt(cIdx) * 86;
                    const armAngle = cIdx * goldenAngle;
                    const hx = Math.cos(armAngle) * armRadius;
                    const hz = Math.sin(armAngle) * armRadius;
                    const hy = Math.sin(armAngle * 1.7 + cIdx) * (cIdx === 0 ? 0 : 32);

                    const hubs = members.filter(m => m.kind === "project");
                    const nonHubs = members.filter(m => m.kind !== "project")
                        .sort((a, b) => (b.salience || 0.5) - (a.salience || 0.5) || (b.degree || 0) - (a.degree || 0));

                    for (const h of hubs) {
                        h.tx = hx;
                        h.ty = hy;
                        h.tz = hz;
                    }
                    const tiltX = (hashNum(`tx_${ck}`) - 0.5) * 0.65;
                    const tiltZ = (hashNum(`tz_${ck}`) - 0.5) * 0.65;
                    nonHubs.forEach((m, idx) => {
                        const ring = Math.floor(idx / 8) + 1;
                        const angle = (idx % 8) * ((Math.PI * 2) / Math.min(8, nonHubs.length - (ring - 1) * 8)) + ring * 0.65 + hashNum(m.id) * 0.4;
                        const dist = (m.kind === "mental_model" ? 26 : m.kind === "rollup" ? 72 : 34) + ring * 22 + hashNum(`r_${m.id}`) * 14;
                        const lx = Math.cos(angle) * dist;
                        const lz = Math.sin(angle) * dist;
                        const ly = Math.sin(angle * 2) * (10 + ring * 5) + (lx * tiltX + lz * tiltZ) * 0.35;
                        m.tx = hx + lx;
                        m.ty = hy + ly;
                        m.tz = hz + lz;
                    });
                });
                forceStepsLeft = 28;
            } else if (mode === "force3d") {
                // Fibonacci sphere seed followed by 3D spring-repulsion relaxation
                const golden = Math.PI * (3 - Math.sqrt(5));
                nodes.forEach((node, i) => {
                    const y = 1 - (i / Math.max(1, n - 1)) * 2;
                    const radius = Math.sqrt(Math.max(0, 1 - y * y));
                    const theta = golden * i;
                    const shell = node.kind === "project" || node.kind === "mental_model" ? 95 : node.kind === "rollup" ? 260 : 185;
                    node.tx = Math.cos(theta) * radius * shell;
                    node.ty = y * shell * 0.85;
                    node.tz = Math.sin(theta) * radius * shell;
                });
                forceStepsLeft = 110;
            } else {
                // Cyberspace 2D planar layout (Z = 0)
                const clusters = new Map();
                for (const node of nodes) {
                    const ck = node.cluster || "全局记忆";
                    if (!clusters.has(ck)) clusters.set(ck, []);
                    clusters.get(ck).push(node);
                }
                const entries = [...clusters.entries()].sort((a, b) => b[1].length - a[1].length);
                const goldenAngle = 2.399963229728653;
                entries.forEach(([, members], cIdx) => {
                    const rad = cIdx === 0 ? 0 : 88 + Math.sqrt(cIdx) * 84;
                    const ang = cIdx * goldenAngle;
                    const hx = Math.cos(ang) * rad;
                    const hy = Math.sin(ang) * rad;
                    const hubs = members.filter(m => m.kind === "project");
                    const rest = members.filter(m => m.kind !== "project");
                    for (const h of hubs) { h.tx = hx; h.ty = hy; h.tz = 0; }
                    rest.forEach((m, idx) => {
                        const ring = Math.floor(idx / 9) + 1;
                        const a = (idx % 9) * ((Math.PI * 2) / Math.min(9, rest.length - (ring - 1) * 9)) + ring * 0.5;
                        const d = 30 + ring * 24;
                        m.tx = hx + Math.cos(a) * d;
                        m.ty = hy + Math.sin(a) * d;
                        m.tz = 0;
                    });
                });
                forceStepsLeft = 36;
                // Align camera cleanly to 2D front plane
                cam.dyaw = 0;
                cam.dpitch = 0;
            }
        }

        function stepForceRelaxation() {
            if (forceStepsLeft <= 0 || nodes.length < 2) return;
            forceStepsLeft--;
            const is2d = config.layout === "planar2d";
            const isForce = config.layout === "force3d";
            const repulse = isForce ? 1450 : 420;
            const springK = isForce ? 0.014 : 0.005;
            const targetLen = isForce ? 72 : 52;
            const stepMax = isForce ? 8.5 : 3.2;
            const count = nodes.length;

            // Reset forces
            for (let i = 0; i < count; i++) {
                nodes[i].fx = 0;
                nodes[i].fy = 0;
                nodes[i].fz = 0;
            }

            // Pairwise repulsion (capped cleanly for <= 450 nodes, subsampled above)
            const stride = count > 260 ? 2 : 1;
            for (let i = 0; i < count; i++) {
                const a = nodes[i];
                for (let j = i + 1; j < count; j += stride) {
                    const b = nodes[j];
                    let dx = a.tx - b.tx;
                    let dy = a.ty - b.ty;
                    let dz = is2d ? 0 : (a.tz - b.tz);
                    const distSq = dx * dx + dy * dy + dz * dz + 16;
                    if (distSq > 48000) continue;
                    const dist = Math.sqrt(distSq);
                    const f = (repulse * stride) / distSq;
                    const fx = (dx / dist) * f;
                    const fy = (dy / dist) * f;
                    const fz = (dz / dist) * f;
                    a.fx += fx; a.fy += fy; a.fz += fz;
                    b.fx -= fx; b.fy -= fy; b.fz -= fz;
                }
            }

            // Edge springs
            for (let i = 0; i < edges.length; i++) {
                const e = edges[i];
                const a = nodeById.get(e.source);
                const b = nodeById.get(e.target);
                if (!a || !b) continue;
                const dx = b.tx - a.tx;
                const dy = b.ty - a.ty;
                const dz = is2d ? 0 : (b.tz - a.tz);
                const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
                const ideal = e.kind === "belongs_to" ? targetLen * 0.75 : targetLen;
                const f = (dist - ideal) * springK * (e.weight || 0.7);
                const fx = (dx / dist) * f;
                const fy = (dy / dist) * f;
                const fz = (dz / dist) * f;
                a.fx += fx; a.fy += fy; a.fz += fz;
                b.fx -= fx; b.fy -= fy; b.fz -= fz;
            }

            // Mild center gravity + clamp step
            const grav = isForce ? 0.008 : 0.002;
            for (let i = 0; i < count; i++) {
                const nd = nodes[i];
                if (config.layout === "galaxy" && nd.kind === "project") continue; // keep galaxy cluster hubs anchored!
                nd.fx -= nd.tx * grav;
                nd.fy -= nd.ty * grav;
                nd.fz -= is2d ? 0 : nd.tz * grav;
                const mag = Math.sqrt(nd.fx * nd.fx + nd.fy * nd.fy + nd.fz * nd.fz);
                const scale = mag > stepMax ? stepMax / mag : 1;
                nd.tx += nd.fx * scale;
                nd.ty += nd.fy * scale;
                nd.tz = is2d ? 0 : (nd.tz + nd.fz * scale);
            }
        }

        function isNodeVisible(nd) {
            if (!config.showEntities && nd.kind === "entity") return false;
            if (!config.showRollups && nd.kind === "rollup") return false;
            if (!config.showNotes && nd.kind === "note") return false;
            if (config.filterCluster && nd.cluster !== config.filterCluster && nd.label !== config.filterCluster) return false;
            if (config.asOfTs && nd.recordKind !== "hub") {
                const vf = nd.validFrom || nd.updatedAt || 0;
                if (vf > config.asOfTs) return false;
            }
            if (selectedId && config.depthMode === "1hop") {
                return hop1Set.has(nd.id);
            }
            if (selectedId && config.depthMode === "2hop") {
                return hop1Set.has(nd.id) || hop2Set.has(nd.id);
            }
            return true;
        }

        function isEdgeVisible(e) {
            if (!config.showSemanticEdges && e.kind === "semantic") return false;
            if (!config.showTemporalEdges && (e.kind === "supersedes" || e.kind === "temporal")) return false;
            if (config.asOfTs && e.validFrom && e.validFrom > config.asOfTs) return false;
            return true;
        }

        function setData(graphData) {
            rawData = graphData && typeof graphData === "object" ? graphData : { nodes: [], edges: [] };
            const prevPos = new Map(nodes.map(n => [n.id, { x: n.x, y: n.y, z: n.z }]));
            nodes = (rawData.nodes || []).map(n => {
                const old = prevPos.get(n.id);
                return {
                    ...n,
                    x: old ? old.x : (hashNum(`x_${n.id}`) - 0.5) * 240,
                    y: old ? old.y : (hashNum(`y_${n.id}`) - 0.5) * 180,
                    z: old ? old.z : (hashNum(`z_${n.id}`) - 0.5) * 240,
                    tx: 0, ty: 0, tz: 0,
                    sx: 0, sy: 0, sz: 0, sr: 4, sscale: 1, visible: true,
                };
            });
            nodeById = new Map(nodes.map(n => [n.id, n]));
            edges = (rawData.edges || []).filter(e => nodeById.has(e.source) && nodeById.has(e.target));

            adjacency = new Map();
            for (const e of edges) {
                if (!adjacency.has(e.source)) adjacency.set(e.source, []);
                if (!adjacency.has(e.target)) adjacency.set(e.target, []);
                adjacency.get(e.source).push({ neighbor: e.target, edge: e });
                adjacency.get(e.target).push({ neighbor: e.source, edge: e });
            }

            computeLayoutTargets(config.layout);
            if (!prevPos.size) {
                // Snap immediately on initial mount after quick warm relaxation
                for (let k = 0; k < 24; k++) stepForceRelaxation();
                for (const nd of nodes) {
                    nd.x = nd.tx;
                    nd.y = nd.ty;
                    nd.z = nd.tz;
                }
            }
            if (selectedId && !nodeById.has(selectedId)) selectedId = null;
            computeNeighborhood(selectedId);
            if (config.onStats) {
                config.onStats({
                    nodes: nodes.length,
                    edges: edges.length,
                    clusters: (rawData.clusters || []).length,
                });
            }
        }

        function focusNode(id, { select = true, zoomDist = 230 } = {}) {
            const nd = nodeById.get(id);
            if (!nd) return null;
            if (select) {
                selectedId = nd.id;
                computeNeighborhood(selectedId);
            }
            cam.dtx = nd.tx;
            cam.dty = nd.ty;
            cam.dtz = nd.tz;
            cam.ddist = Math.min(cam.ddist, zoomDist);
            if (select && config.onSelectNode) {
                const nbs = (adjacency.get(nd.id) || [])
                    .map(({ neighbor, edge }) => ({ node: nodeById.get(neighbor), edge }))
                    .filter(x => x.node)
                    .slice(0, 24);
                config.onSelectNode(nd, nbs);
            }
            return nd;
        }

        function resetCamera() {
            selectedId = null;
            hop1Set.clear();
            hop2Set.clear();
            cam.dtx = 0;
            cam.dty = 0;
            cam.dtz = 0;
            cam.ddist = 590;
            if (config.layout === "planar2d") {
                cam.dyaw = 0;
                cam.dpitch = 0;
            } else {
                cam.dyaw = 0.55;
                cam.dpitch = 0.42;
            }
            if (config.onSelectNode) config.onSelectNode(null, []);
        }

        function project(x, y, z, cosY, sinY, cosP, sinP) {
            const dx = x - cam.tx;
            const dy = y - cam.ty;
            const dz = z - cam.tz;
            // Rotate Y (yaw)
            const rx = dx * cosY - dz * sinY;
            const rz1 = dx * sinY + dz * cosY;
            // Rotate X (pitch)
            const ry = dy * cosP - rz1 * sinP;
            const rz = dy * sinP + rz1 * cosP;
            const depth = rz + cam.dist;
            if (depth <= 18) return null;
            const scale = cam.fov / depth;
            return {
                sx: width * 0.5 + rx * scale,
                sy: height * 0.5 + ry * scale,
                depth,
                scale,
            };
        }

        function pickNodeAt(px, py) {
            let best = null;
            let bestScore = Infinity;
            for (let i = nodes.length - 1; i >= 0; i--) {
                const nd = nodes[i];
                if (!nd.visible || !nd._proj) continue;
                const dx = px - nd.sx;
                const dy = py - nd.sy;
                const hitR = Math.max(10, nd.sr + 6);
                const d2 = dx * dx + dy * dy;
                if (d2 <= hitR * hitR) {
                    const metric = Math.sqrt(d2) * 0.7 + nd.sz * 0.01;
                    if (metric < bestScore) {
                        bestScore = metric;
                        best = nd;
                    }
                }
            }
            return best;
        }

        function updateTooltip(nd, mx, my, isLight) {
            if (!nd) {
                tooltip.style.opacity = "0";
                return;
            }
            const meta = KIND_META[nd.kind] || KIND_META.world;
            const accent = isLight ? meta.colorLight : meta.colorDark;
            tooltip.style.background = isLight ? "rgba(255,255,255,0.92)" : "rgba(15,18,30,0.88)";
            tooltip.style.color = isLight ? "#1e293b" : "#f1f5f9";
            tooltip.style.border = `1px solid ${isLight ? "rgba(15,23,42,0.12)" : "rgba(255,255,255,0.14)"}`;
            const tagsHtml = (nd.tags || []).slice(0, 4).map(t =>
                `<span style="display:inline-block;padding:1px 6px;border-radius:99px;font-size:10px;background:${isLight ? "rgba(15,23,42,0.06)" : "rgba(255,255,255,0.09)"};margin-right:4px">${escapeHtml(t)}</span>`
            ).join("");
            tooltip.innerHTML = `
                <div style="display:flex;align-items:center;gap:6px;margin-bottom:3px">
                    <span style="width:8px;height:8px;border-radius:50%;background:${accent};flex:none"></span>
                    <strong style="font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(nd.title || nd.label)}</strong>
                </div>
                <div style="font-size:10.5px;opacity:0.74;margin-bottom:4px">${escapeHtml(meta.label)}${nd.project ? ` · ${escapeHtml(nd.project)}` : ""}${nd.temperature ? ` · ${escapeHtml(nd.temperature)}` : ""} · ${nd.degree || 0} 关联</div>
                ${nd.l0 ? `<div style="font-size:11px;opacity:0.9;margin-bottom:${tagsHtml ? "5px" : "0"}">${escapeHtml(String(nd.l0).slice(0, 120))}</div>` : ""}
                ${tagsHtml ? `<div>${tagsHtml}</div>` : ""}
            `;
            const tx = clamp(mx + 14, 10, Math.max(12, width - 300));
            const ty = clamp(my - 12, 10, Math.max(12, height - 130));
            tooltip.style.left = `${tx}px`;
            tooltip.style.top = `${ty}px`;
            tooltip.style.opacity = "1";
        }

        function escapeHtml(s) {
            return String(s ?? "")
                .replace(/&/g, "&amp;")
                .replace(/</g, "&lt;")
                .replace(/>/g, "&gt;")
                .replace(/"/g, "&quot;");
        }

        function renderFrame(ts) {
            if (destroyed) return;
            animId = requestAnimationFrame(renderFrame);

            const cw = container.clientWidth || 0;
            const ch = container.clientHeight || 0;
            if (cw >= 40 && ch >= 40 && (cw !== width || ch !== height)) {
                resize();
            }

            const isLight = currentTheme() === "light";
            const tSec = (ts || 0) * 0.001;

            // Gentle Roam / Autopilot cruise
            if (config.roam && !dragging) {
                if (config.layout !== "planar2d") {
                    cam.dyaw += 0.0028;
                    cam.dpitch = 0.34 + Math.sin(tSec * 0.22) * 0.16;
                }
                if (nodes.length > 0 && ts - lastRoamSwitch > 6500) {
                    lastRoamSwitch = ts;
                    const highlights = nodes.filter(n => n.visible && (n.kind === "mental_model" || n.kind === "project" || n.kind === "observation"));
                    if (highlights.length) {
                        const pick = highlights[roamIdx % highlights.length];
                        roamIdx++;
                        cam.dtx = pick.tx;
                        cam.dty = pick.ty;
                        cam.dtz = pick.tz;
                        cam.ddist = 310;
                    }
                }
            }

            // Smooth spring-damped camera interpolation
            cam.yaw += (cam.dyaw - cam.yaw) * 0.11;
            cam.pitch += (cam.dpitch - cam.pitch) * 0.11;
            cam.dist += (cam.ddist - cam.dist) * 0.12;
            cam.tx += (cam.dtx - cam.tx) * 0.10;
            cam.ty += (cam.dty - cam.ty) * 0.10;
            cam.tz += (cam.dtz - cam.tz) * 0.10;

            stepForceRelaxation();

            // Smooth morphing of node positions toward layout targets
            for (let i = 0; i < nodes.length; i++) {
                const nd = nodes[i];
                nd.x += (nd.tx - nd.x) * 0.12;
                nd.y += (nd.ty - nd.y) * 0.12;
                nd.z += (nd.tz - nd.z) * 0.12;
            }

            // Clear & Paint Celestial Backdrop
            ctx.clearRect(0, 0, width, height);
            const bgGrad = ctx.createRadialGradient(width * 0.5, height * 0.45, 20, width * 0.5, height * 0.5, Math.max(width, height) * 0.78);
            if (isLight) {
                bgGrad.addColorStop(0, "rgba(248, 250, 255, 0.92)");
                bgGrad.addColorStop(0.55, "rgba(238, 242, 252, 0.90)");
                bgGrad.addColorStop(1, "rgba(226, 232, 245, 0.92)");
            } else {
                bgGrad.addColorStop(0, "rgba(18, 22, 42, 0.92)");
                bgGrad.addColorStop(0.52, "rgba(10, 13, 26, 0.94)");
                bgGrad.addColorStop(1, "rgba(5, 7, 15, 0.96)");
            }
            ctx.fillStyle = bgGrad;
            ctx.fillRect(0, 0, width, height);

            const cosY = Math.cos(cam.yaw);
            const sinY = Math.sin(cam.yaw);
            const cosP = Math.cos(cam.pitch);
            const sinP = Math.sin(cam.pitch);

            // 1. Background parallax starfield & galactic plane rings
            for (let i = 0; i < bgStars.length; i++) {
                const s = bgStars[i];
                const pr = project(s.x, s.y, s.z, cosY, sinY, cosP, sinP);
                if (!pr || pr.sx < -4 || pr.sx > width + 4 || pr.sy < -4 || pr.sy > height + 4) continue;
                const tw = 0.65 + 0.35 * Math.sin(tSec * 1.4 + s.twinklePhase);
                const a = s.alpha * tw * (isLight ? 0.32 : 0.85);
                ctx.fillStyle = isLight ? `rgba(71,85,105,${a.toFixed(3)})` : `rgba(226,232,255,${a.toFixed(3)})`;
                ctx.beginPath();
                ctx.arc(pr.sx, pr.sy, s.size, 0, Math.PI * 2);
                ctx.fill();
            }

            // Subtle galactic orbital reference rings in galaxy mode
            if (config.layout === "galaxy") {
                ctx.save();
                ctx.strokeStyle = isLight ? "rgba(109,40,217,0.06)" : "rgba(167,139,250,0.07)";
                ctx.lineWidth = 1;
                for (const rad of [110, 215, 325]) {
                    ctx.beginPath();
                    let started = false;
                    for (let k = 0; k <= 64; k++) {
                        const ang = (k / 64) * Math.PI * 2;
                        const pr = project(Math.cos(ang) * rad, 0, Math.sin(ang) * rad, cosY, sinY, cosP, sinP);
                        if (!pr) continue;
                        if (!started) { ctx.moveTo(pr.sx, pr.sy); started = true; }
                        else ctx.lineTo(pr.sx, pr.sy);
                    }
                    ctx.stroke();
                }
                ctx.restore();
            }

            // 2. Project all nodes & determine visibility + search matching
            const qSearch = String(config.searchQuery || "").trim().toLowerCase();
            const searchMatches = new Set();
            const projected = [];

            for (let i = 0; i < nodes.length; i++) {
                const nd = nodes[i];
                nd.visible = isNodeVisible(nd);
                if (!nd.visible) { nd._proj = false; continue; }
                const pr = project(nd.x, nd.y, nd.z, cosY, sinY, cosP, sinP);
                if (!pr) { nd._proj = false; continue; }
                const meta = KIND_META[nd.kind] || KIND_META.world;
                const degBoost = 1 + Math.min(0.95, Math.log10(1 + (nd.degree || 0)) * 0.55);
                const tempBoost = nd.temperature === "hot" ? 1.16 : nd.temperature === "warm" ? 1.0 : 0.86;
                nd.sx = pr.sx;
                nd.sy = pr.sy;
                nd.sz = pr.depth;
                nd.sscale = pr.scale;
                nd.sr = clamp(meta.radius * degBoost * tempBoost * config.nodeScale * pr.scale * 0.72, 2.2, 28);
                nd._proj = true;
                if (qSearch && (`${nd.title || ""} ${nd.label || ""} ${nd.project || ""} ${(nd.tags || []).join(" ")} ${nd.l0 || ""}`).toLowerCase().includes(qSearch)) {
                    searchMatches.add(nd.id);
                }
                projected.push(nd);
            }

            const activeFocusId = selectedId || hoveredId;
            const hasFocus = Boolean(activeFocusId && nodeById.has(activeFocusId));
            const focusHop1 = selectedId ? hop1Set : (() => {
                const s = new Set();
                if (hoveredId) {
                    s.add(hoveredId);
                    for (const { neighbor } of adjacency.get(hoveredId) || []) s.add(neighbor);
                }
                return s;
            })();
            const focusHop2 = selectedId ? hop2Set : new Set();

            // 3. Draw Edges / Orbits
            const linkAlphaScale = clamp(config.linkOpacity, 0.05, 1.0);
            ctx.save();
            for (let i = 0; i < edges.length; i++) {
                const e = edges[i];
                if (!isEdgeVisible(e)) continue;
                const a = nodeById.get(e.source);
                const b = nodeById.get(e.target);
                if (!a || !b || !a._proj || !b._proj) continue;

                const isDirect = hasFocus && (a.id === activeFocusId || b.id === activeFocusId);
                const isInHop = hasFocus && (focusHop1.has(a.id) && focusHop1.has(b.id));
                const isInHop2 = hasFocus && ((focusHop1.has(a.id) || focusHop2.has(a.id)) && (focusHop1.has(b.id) || focusHop2.has(b.id)));

                let alphaMult = linkAlphaScale;
                if (hasFocus) {
                    alphaMult = isDirect ? 1.45 : isInHop ? 0.95 : isInHop2 ? 0.35 : 0.08;
                } else if (qSearch && searchMatches.size) {
                    alphaMult = (searchMatches.has(a.id) || searchMatches.has(b.id)) ? 1.1 : 0.14;
                }
                if (alphaMult <= 0.04) continue;

                const em = EDGE_META[e.kind] || EDGE_META.relation;
                ctx.strokeStyle = isLight ? em.light : em.dark;
                ctx.globalAlpha = clamp(alphaMult, 0.06, 1);
                ctx.lineWidth = (isDirect ? em.width * 1.75 : em.width) * clamp((a.sscale + b.sscale) * 0.45, 0.5, 1.8);
                ctx.setLineDash(em.dashed ? [4, 4] : []);

                // Gentle curved galactic orbit arc
                const mx = (a.sx + b.sx) * 0.5;
                const my = (a.sy + b.sy) * 0.5;
                const dx = b.sx - a.sx;
                const dy = b.sy - a.sy;
                const curve = e.kind === "belongs_to" ? 0.11 : e.kind === "semantic" ? 0.16 : 0.07;
                const cx = mx - dy * curve;
                const cy = my + dx * curve;

                ctx.beginPath();
                ctx.moveTo(a.sx, a.sy);
                ctx.quadraticCurveTo(cx, cy, b.sx, b.sy);
                ctx.stroke();

                // Animated pulse particle along focused edges or temporal evolution chains
                if (isDirect || e.kind === "supersedes") {
                    const p = (tSec * 0.42 + (i * 0.17)) % 1;
                    const inv = 1 - p;
                    const px = inv * inv * a.sx + 2 * inv * p * cx + p * p * b.sx;
                    const py = inv * inv * a.sy + 2 * inv * p * cy + p * p * b.sy;
                    ctx.setLineDash([]);
                    ctx.fillStyle = e.kind === "supersedes" ? "#fb7185" : (isLight ? "#6d28d9" : "#e2e8f0");
                    ctx.beginPath();
                    ctx.arc(px, py, isDirect ? 2.2 : 1.7, 0, Math.PI * 2);
                    ctx.fill();
                }
            }
            ctx.restore();

            // 4. Depth-sort nodes back-to-front (Painter's Algorithm) and draw celestial stars!
            projected.sort((a, b) => b.sz - a.sz);

            const drawnLabelBoxes = [];
            for (let i = 0; i < projected.length; i++) {
                const nd = projected[i];
                const meta = KIND_META[nd.kind] || KIND_META.world;
                const color = isLight ? meta.colorLight : meta.colorDark;

                let alpha = 1.0;
                if (hasFocus) {
                    if (nd.id === activeFocusId) alpha = 1.0;
                    else if (focusHop1.has(nd.id)) alpha = 0.96;
                    else if (focusHop2.has(nd.id)) alpha = 0.48;
                    else alpha = 0.13;
                } else if (qSearch && searchMatches.size) {
                    alpha = searchMatches.has(nd.id) ? 1.0 : 0.16;
                }
                if (nd.status === "superseded") alpha *= 0.58;

                // Depth fog attenuation
                const depthFade = clamp(1.35 - nd.sz / 1450, 0.35, 1.0);
                const finalAlpha = clamp(alpha * depthFade, 0.08, 1.0);

                ctx.save();
                ctx.globalAlpha = finalAlpha;

                // Radial luminous glow sprite
                const pulse = (nd.temperature === "hot" || nd.id === activeFocusId)
                    ? 1 + 0.08 * Math.sin(tSec * 2.6 + hashNum(nd.id) * 6.28)
                    : 1;
                const spriteR = nd.sr * meta.glow * pulse;
                const sprite = getGlowSprite(color, isLight);
                ctx.drawImage(sprite, nd.sx - spriteR, nd.sy - spriteR, spriteR * 2, spriteR * 2);

                // Special celestial geometry per node kind
                if (nd.kind === "project") {
                    // Rotating tilted planetary ring for Project Galaxy Hubs
                    ctx.strokeStyle = color;
                    ctx.lineWidth = 1.25;
                    ctx.beginPath();
                    ctx.ellipse(nd.sx, nd.sy, nd.sr * 1.9, nd.sr * 0.62, tSec * 0.25 + hashNum(nd.id) * 3, 0, Math.PI * 2);
                    ctx.stroke();
                } else if (nd.kind === "mental_model") {
                    // 4-point diffraction star spikes for Core Mental Models
                    ctx.strokeStyle = isLight ? color : "rgba(255,255,255,0.85)";
                    ctx.lineWidth = 1.1;
                    const spike = nd.sr * 2.1;
                    ctx.beginPath();
                    ctx.moveTo(nd.sx - spike, nd.sy); ctx.lineTo(nd.sx + spike, nd.sy);
                    ctx.moveTo(nd.sx, nd.sy - spike); ctx.lineTo(nd.sx, nd.sy + spike);
                    ctx.stroke();
                } else if (nd.kind === "note") {
                    // Subtle diamond halo for Obsidian Notes in Dual-Brain fusion mode
                    const d = nd.sr * 1.45;
                    ctx.strokeStyle = color;
                    ctx.lineWidth = 1.1;
                    ctx.beginPath();
                    ctx.moveTo(nd.sx, nd.sy - d);
                    ctx.lineTo(nd.sx + d, nd.sy);
                    ctx.lineTo(nd.sx, nd.sy + d);
                    ctx.lineTo(nd.sx - d, nd.sy);
                    ctx.closePath();
                    ctx.stroke();
                }

                // Core disc
                ctx.fillStyle = isLight ? color : "#ffffff";
                ctx.beginPath();
                ctx.arc(nd.sx, nd.sy, Math.max(1.8, nd.sr * 0.44), 0, Math.PI * 2);
                ctx.fill();

                // Focus / Search selection halo
                if (nd.id === selectedId || nd.id === hoveredId || searchMatches.has(nd.id)) {
                    ctx.strokeStyle = nd.id === selectedId ? "#ffffff" : color;
                    ctx.lineWidth = nd.id === selectedId ? 2 : 1.4;
                    ctx.beginPath();
                    ctx.arc(nd.sx, nd.sy, nd.sr + 4.5, 0, Math.PI * 2);
                    ctx.stroke();
                }

                // LOD Smart Labels (with collision avoidance)
                const shouldLabel = config.labelMode !== "none" && (
                    nd.id === selectedId ||
                    nd.id === hoveredId ||
                    searchMatches.has(nd.id) ||
                    (hasFocus && focusHop1.has(nd.id)) ||
                    config.labelMode === "all" ||
                    (config.labelMode === "hubs" && (nd.kind === "project" || nd.kind === "mental_model")) ||
                    (config.labelMode === "auto" && (nd.kind === "project" || nd.kind === "mental_model" || nd.kind === "observation" || nd.sr >= 7.2))
                );

                if (shouldLabel && nd.sx > -40 && nd.sx < width + 40 && nd.sy > -20 && nd.sy < height + 20) {
                    const fontSize = nd.kind === "project" || nd.id === selectedId ? 11.5 : 10.2;
                    ctx.font = `${nd.kind === "project" || nd.id === selectedId ? "600" : "500"} ${fontSize}px -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif`;
                    const text = String(nd.label || nd.title || "").slice(0, 26);
                    const tw = ctx.measureText(text).width;
                    const lx = nd.sx - tw * 0.5;
                    const ly = nd.sy + nd.sr + 13;
                    const box = { x1: lx - 4, y1: ly - 11, x2: lx + tw + 4, y2: ly + 4 };
                    const priority = nd.id === selectedId || nd.id === hoveredId || nd.kind === "project" || searchMatches.has(nd.id);
                    const overlaps = !priority && drawnLabelBoxes.some(b =>
                        !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2)
                    );
                    if (!overlaps) {
                        drawnLabelBoxes.push(box);
                        if (isLight) {
                            ctx.fillStyle = "rgba(255,255,255,0.72)";
                            ctx.fillRect(lx - 3, ly - 10, tw + 6, 13);
                            ctx.fillStyle = nd.id === selectedId ? "#0f172a" : "rgba(15,23,42,0.88)";
                        } else {
                            ctx.fillStyle = "rgba(8,10,20,0.58)";
                            ctx.fillRect(lx - 3, ly - 10, tw + 6, 13);
                            ctx.fillStyle = nd.id === selectedId ? "#ffffff" : "rgba(241,245,249,0.92)";
                        }
                        ctx.fillText(text, lx, ly);
                    }
                }

                ctx.restore();
            }
        }

        // ---- Pointer & Wheel Interactions ----
        const onPointerDown = (ev) => {
            dragging = true;
            dragMoved = false;
            dragPan = ev.button === 2 || ev.shiftKey;
            lastX = ev.clientX;
            lastY = ev.clientY;
            canvas.style.cursor = "grabbing";
            if (config.roam) config.roam = false;
        };
        const onPointerMove = (ev) => {
            const rect = canvas.getBoundingClientRect();
            const mx = ev.clientX - rect.left;
            const my = ev.clientY - rect.top;

            if (dragging) {
                const dx = ev.clientX - lastX;
                const dy = ev.clientY - lastY;
                if (Math.abs(dx) + Math.abs(dy) > 2) dragMoved = true;
                lastX = ev.clientX;
                lastY = ev.clientY;
                if (dragPan || config.layout === "planar2d") {
                    const panSpeed = cam.dist / 520;
                    const cosY = Math.cos(cam.yaw);
                    const sinY = Math.sin(cam.yaw);
                    cam.dtx -= (dx * cosY) * panSpeed;
                    cam.dtz += (dx * sinY) * panSpeed;
                    cam.dty -= dy * panSpeed;
                } else {
                    cam.dyaw += dx * 0.0072;
                    cam.dpitch = clamp(cam.dpitch + dy * 0.0068, -1.45, 1.45);
                }
                tooltip.style.opacity = "0";
                return;
            }

            const hit = pickNodeAt(mx, my);
            hoveredId = hit ? hit.id : null;
            canvas.style.cursor = hit ? "pointer" : "grab";
            updateTooltip(hit, mx, my, currentTheme() === "light");
        };
        const onPointerUp = (ev) => {
            if (!dragging) return;
            dragging = false;
            canvas.style.cursor = hoveredId ? "pointer" : "grab";
            if (dragMoved) return;
            const rect = canvas.getBoundingClientRect();
            const hit = pickNodeAt(ev.clientX - rect.left, ev.clientY - rect.top);
            if (hit) {
                const now = Date.now();
                const isDbl = lastClickNodeId === hit.id && (now - lastClickTime) < 360;
                lastClickTime = now;
                lastClickNodeId = hit.id;
                focusNode(hit.id, { select: true, zoomDist: 230 });
                if (isDbl && config.onDoubleClickNode) {
                    config.onDoubleClickNode(hit);
                }
            } else {
                selectedId = null;
                hop1Set.clear();
                hop2Set.clear();
                if (config.onSelectNode) config.onSelectNode(null, []);
            }
        };
        const onWheel = (ev) => {
            ev.preventDefault();
            const factor = ev.deltaY > 0 ? 1.12 : 0.89;
            cam.ddist = clamp(cam.ddist * factor, 95, 1550);
        };
        const onContextMenu = (ev) => ev.preventDefault();
        const onPointerLeave = () => {
            dragging = false;
            hoveredId = null;
            tooltip.style.opacity = "0";
        };

        canvas.addEventListener("pointerdown", onPointerDown);
        window.addEventListener("pointermove", onPointerMove);
        window.addEventListener("pointerup", onPointerUp);
        canvas.addEventListener("wheel", onWheel, { passive: false });
        canvas.addEventListener("contextmenu", onContextMenu);
        canvas.addEventListener("pointerleave", onPointerLeave);

        let ro = null;
        if (typeof ResizeObserver === "function") {
            ro = new ResizeObserver(() => resize());
            ro.observe(container);
        }
        resize();
        requestAnimationFrame(() => { if (!destroyed) resize(); });
        animId = requestAnimationFrame(renderFrame);

        return {
            setData,
            setOptions(patch = {}) {
                const prevLayout = config.layout;
                Object.assign(config, patch);
                if (patch.layout && patch.layout !== prevLayout) {
                    computeLayoutTargets(config.layout);
                    if (config.layout !== "planar2d" && cam.dpitch === 0) {
                        cam.dyaw = 0.55;
                        cam.dpitch = 0.42;
                    }
                }
                if (selectedId) computeNeighborhood(selectedId);
            },
            getOptions: () => ({ ...config }),
            getCameraState: () => ({
                yaw: cam.yaw, pitch: cam.pitch, dist: cam.dist,
                tx: cam.tx, ty: cam.ty, tz: cam.tz,
                dyaw: cam.dyaw, dpitch: cam.dpitch, ddist: cam.ddist,
                dtx: cam.dtx, dty: cam.dty, dtz: cam.dtz,
                selectedId,
            }),
            setCameraState(st) {
                if (!st || typeof st !== "object") return;
                for (const k of ["yaw", "pitch", "dist", "tx", "ty", "tz", "dyaw", "dpitch", "ddist", "dtx", "dty", "dtz"]) {
                    if (typeof st[k] === "number" && Number.isFinite(st[k])) cam[k] = st[k];
                }
                if (st.selectedId && nodeById.has(st.selectedId)) {
                    selectedId = st.selectedId;
                    computeNeighborhood(selectedId);
                }
            },
            focusNode,
            resetCamera,
            resize,
            getSelectedNode: () => (selectedId ? nodeById.get(selectedId) || null : null),
            destroy() {
                destroyed = true;
                if (animId) cancelAnimationFrame(animId);
                if (ro) ro.disconnect();
                canvas.removeEventListener("pointerdown", onPointerDown);
                window.removeEventListener("pointermove", onPointerMove);
                window.removeEventListener("pointerup", onPointerUp);
                canvas.removeEventListener("wheel", onWheel);
                canvas.removeEventListener("contextmenu", onContextMenu);
                canvas.removeEventListener("pointerleave", onPointerLeave);
                tooltip.remove();
                canvas.remove();
            },
        };
    }

    return {
        KIND_META,
        EDGE_META,
        createMemoryGalaxy3D,
    };
});
