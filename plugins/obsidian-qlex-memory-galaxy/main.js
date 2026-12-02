/* Auto-bundled QLEX Memory Galaxy 3D Obsidian Plugin (Zero external dependencies) */
"use strict";

const QlexMemoryGalaxyEngine = (() => {
    const module = { exports: {} };
    const exports = module.exports;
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

    return module.exports;
})();

const { Plugin, ItemView, PluginSettingTab, Setting, Notice, MarkdownView } = require("obsidian");
const fs = require("fs");
const path = require("path");
const os = require("os");
const zlib = require("zlib");

const VIEW_TYPE_QLEX_GALAXY = "qlex-memory-galaxy-view";

const DEFAULT_SETTINGS = Object.freeze({
    qlexMemoryDir: path.join(os.homedir(), "Documents", "QLEX-Memory"),
    dataMode: "fusion",         // "fusion" | "qlex" | "vault"
    defaultLayout: "galaxy",    // "galaxy" | "force3d" | "planar2d"
    themeMode: "auto",          // "auto" | "dark" | "light"
    nodeScale: 1.0,
    linkOpacity: 0.85,
    maxVaultNotes: 260,
    semanticThreshold: 0.56,
    showEntities: true,
    showSemanticEdges: true,
    showTemporalEdges: true,
    showRollups: false,
    autoFollowActiveNote: true,
});

const GENERIC_HUB_IDS = new Set([
    "person:user", "file:skill.md", "file:readme.md", "file:package.json",
    "file:agents.md", "file:user.md", "file:memory.md", "file:pnpm-lock.yaml",
    "file:output.txt", "file:.ds_store", "file:index.html",
]);

function expandHome(p) {
    const s = String(p || "").trim();
    if (!s) return path.join(os.homedir(), "Documents", "QLEX-Memory");
    if (s === "~") return os.homedir();
    if (s.startsWith("~/") || s.startsWith("~\\")) return path.join(os.homedir(), s.slice(2));
    return s;
}

function readGzJsonSafe(filePath, fallback) {
    try {
        if (!fs.existsSync(filePath)) return fallback;
        const gz = fs.readFileSync(filePath);
        return JSON.parse(zlib.gunzipSync(gz).toString("utf8"));
    } catch {
        return fallback;
    }
}

function slugify(s) {
    return String(s || "").trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff._-]+/g, "-").replace(/^-+|-+$/g, "") || "item";
}

function decodeFloat32Base64(b64) {
    if (typeof b64 !== "string" || !b64) return null;
    try {
        const buf = Buffer.from(b64, "base64");
        if (buf.byteLength < 4 || buf.byteLength % 4 !== 0) return null;
        const copy = new Uint8Array(buf.byteLength);
        copy.set(buf);
        return new Float32Array(copy.buffer);
    } catch {
        return null;
    }
}

function cosineSim(a, b) {
    if (!a || !b || a.length !== b.length || !a.length) return 0;
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    return (na > 1e-12 && nb > 1e-12) ? dot / Math.sqrt(na * nb) : 0;
}

function localDateKey(ts) {
    const d = new Date(ts || Date.now());
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function resolveRecordKind(it) {
    if (!it) return "conclusion";
    if (it.recordKind === "rollup" || it.originChannel === "episode" || it.memoryType === "episode") return "rollup";
    return "conclusion";
}

function extractBridgeKeywords(text, tags = []) {
    const out = new Set();
    for (const t of tags || []) {
        const clean = String(t || "").replace(/^#/, "").replace(/^project:/i, "").trim().toLowerCase();
        if (clean.length >= 2) out.add(clean);
    }
    const hay = String(text || "").toLowerCase();
    for (const m of hay.match(/[a-z][a-z0-9._-]{2,24}/g) || []) {
        if (!["the", "and", "for", "with", "from", "this", "that", "note", "md", "file", "index"].includes(m)) {
            out.add(m);
        }
    }
    for (const m of hay.match(/[\u4e00-\u9fff]{2,8}/g) || []) {
        out.add(m);
    }
    return out;
}

function buildGraphDataset(app, settings, runtimeOpts = {}) {
    const mode = runtimeOpts.dataMode || settings.dataMode || "fusion";
    const includeRollups = runtimeOpts.showRollups ?? settings.showRollups;
    const includeEntities = runtimeOpts.showEntities ?? settings.showEntities;
    const includeSemantic = runtimeOpts.showSemanticEdges ?? settings.showSemanticEdges;
    const includeTemporal = runtimeOpts.showTemporalEdges ?? settings.showTemporalEdges;
    const semThresh = Number(settings.semanticThreshold) || 0.56;
    const now = Date.now();

    const nodes = [];
    const edges = [];
    const nodeMap = new Map();
    const edgeSet = new Set();
    const clusterCounts = new Map();

    const addNode = (n) => {
        if (!n || !n.id || nodeMap.has(n.id)) return nodeMap.get(n?.id);
        nodeMap.set(n.id, n);
        nodes.push(n);
        return n;
    };
    const addEdge = (e) => {
        if (!e || !e.source || !e.target || e.source === e.target) return;
        if (!nodeMap.has(e.source) || !nodeMap.has(e.target)) return;
        const k = `${e.kind}:${e.source}->${e.target}:${e.predicate || ""}`;
        if (edgeSet.has(k)) return;
        edgeSet.add(k);
        edges.push(e);
    };

    const qlexConclusions = [];
    const vaultNotes = [];

    // ---- Source A: Local QLEX-Memory ----
    if (mode === "fusion" || mode === "qlex") {
        const memRoot = expandHome(settings.qlexMemoryDir);
        const itemStore = readGzJsonSafe(path.join(memRoot, "items", "store.json.gz"), { items: [] });
        const rollupStore = readGzJsonSafe(path.join(memRoot, "rollups", "raw-episodes.json.gz"), { rollups: [] });
        const graphStore = readGzJsonSafe(path.join(memRoot, "graph", "graph.json.gz"), { entities: [], edges: [] });
        const vectorStore = readGzJsonSafe(path.join(memRoot, "vectors", "embeddings.json.gz"), { vectors: {} });

        const conclusions = (itemStore.items || [])
            .filter(it => it && it.status !== "deleted" && resolveRecordKind(it) === "conclusion")
            .filter(it => includeTemporal || it.status === "active")
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
            .slice(0, 200);

        for (const it of conclusions) {
            const cluster = it.project || "QLEX 全局记忆";
            clusterCounts.set(cluster, (clusterCounts.get(cluster) || 0) + 1);
            const kind = it.bank === "mental_model" ? "mental_model"
                : it.bank === "observation" ? "observation"
                    : it.memoryType === "lesson" ? "lesson"
                        : (it.bank || "world");
            const nd = addNode({
                id: it.id,
                uri: it.uri || `qlex://items/${it.id}`,
                label: String(it.title || it.l0 || "").slice(0, 42),
                title: it.title || it.l0 || it.id,
                kind,
                recordKind: "conclusion",
                bank: it.bank || "world",
                cluster,
                project: it.project || "",
                tags: it.tags || [],
                status: it.status || "active",
                confidence: it.confidence ?? 0.85,
                temperature: it.status === "active" ? "hot" : "cold",
                salience: it.bank === "mental_model" ? 0.92 : 0.72,
                validFrom: it.validFrom || it.recordedAt || now,
                validTo: it.validTo || null,
                updatedAt: it.updatedAt || now,
                l0: it.l0 || "",
                l1: it.l1 || it.l0 || "",
                l2: it.l2 || it.l1 || it.l0 || "",
                evidence: it.evidence || [],
                sourceRollupIds: it.sourceRollupIds || [],
                supersedes: it.supersedes || null,
                degree: 0,
            });
            qlexConclusions.push(nd);
        }

        if (includeRollups && Array.isArray(rollupStore.rollups)) {
            for (const r of rollupStore.rollups.slice(-90)) {
                if (!r || !r.id) continue;
                const cluster = r.project || "QLEX 原始暂存";
                clusterCounts.set(cluster, (clusterCounts.get(cluster) || 0) + 1);
                addNode({
                    id: r.id,
                    uri: `qlex://rollups/${r.id}`,
                    label: String(r.title || r.l0 || "").slice(0, 36),
                    title: r.title || r.l0 || r.id,
                    kind: "rollup",
                    recordKind: "rollup",
                    bank: r.bank || "world",
                    cluster,
                    project: r.project || "",
                    tags: r.tags || [],
                    status: r.consolidated ? "consolidated" : "pending",
                    temperature: "cold",
                    salience: 0.35,
                    validFrom: r.validFrom || r.recordedAt || now,
                    updatedAt: r.updatedAt || now,
                    l0: r.l0 || "",
                    l1: r.l1 || r.l0 || "",
                    l2: r.l2 || r.l1 || r.l0 || "",
                    degree: 0,
                });
            }
        }

        // Entities
        if (includeEntities) {
            const ents = [...(graphStore.entities || [])]
                .filter(e => !GENERIC_HUB_IDS.has(String(e.id || "").toLowerCase()))
                .filter(e => e.type !== "file" || (e.mentions || 0) >= 6)
                .sort((a, b) => (b.mentions || 0) - (a.mentions || 0))
                .slice(0, 64);
            const entSet = new Set();
            for (const ent of ents) {
                entSet.add(ent.id);
                addNode({
                    id: `ent:${ent.id}`,
                    uri: `qlex://entities/${slugify(ent.name)}`,
                    label: String(ent.name || "").slice(0, 28),
                    title: `${ent.name} (${ent.type || "entity"})`,
                    kind: "entity",
                    recordKind: "entity",
                    cluster: ent.type === "project" ? ent.name : "知识实体",
                    project: ent.type === "project" ? ent.name : "",
                    tags: [ent.type || "entity"],
                    status: "active",
                    temperature: (ent.mentions || 0) >= 10 ? "hot" : "warm",
                    salience: Math.min(1, 0.35 + Math.log10(1 + (ent.mentions || 1)) * 0.25),
                    validFrom: ent.createdAt || now,
                    updatedAt: ent.lastSeenAt || now,
                    l0: `QLEX 图谱实体 ${ent.name}（${ent.type}）· 提及 ${ent.mentions || 1} 次`,
                    l1: `QLEX 图谱实体 ${ent.name}（${ent.type}）· 提及 ${ent.mentions || 1} 次`,
                    degree: 0,
                });
            }
            for (const e of graphStore.edges || []) {
                if (!includeTemporal && e.validTo) continue;
                const sNode = entSet.has(e.subjectId) ? `ent:${e.subjectId}` : null;
                const oNode = entSet.has(e.objectId) ? `ent:${e.objectId}` : null;
                if (sNode && oNode) {
                    addEdge({
                        source: sNode,
                        target: oNode,
                        kind: e.validTo ? "temporal" : "relation",
                        predicate: e.predicate,
                        weight: e.confidence ?? 0.8,
                        active: !e.validTo,
                        validFrom: e.validFrom,
                    });
                }
                for (const evId of (e.evidence || []).slice(0, 2)) {
                    if (!nodeMap.has(evId)) continue;
                    if (oNode) addEdge({ source: evId, target: oNode, kind: "relation", predicate: e.predicate, weight: 0.45, active: !e.validTo });
                    else if (sNode) addEdge({ source: evId, target: sNode, kind: "relation", predicate: e.predicate, weight: 0.45, active: !e.validTo });
                }
            }
        }

        // Semantic gravity edges from multilingual vector store
        if (includeSemantic && qlexConclusions.length >= 2) {
            const vecs = [];
            for (const c of qlexConclusions.slice(0, 120)) {
                const rec = vectorStore.vectors?.[c.id];
                const f32 = rec?.vec ? decodeFloat32Base64(rec.vec) : null;
                if (f32 && f32.length) vecs.push({ id: c.id, vec: f32 });
            }
            for (let i = 0; i < vecs.length; i++) {
                const nbs = [];
                for (let j = i + 1; j < vecs.length; j++) {
                    const sim = cosineSim(vecs[i].vec, vecs[j].vec);
                    if (sim >= semThresh) nbs.push({ id: vecs[j].id, sim });
                }
                nbs.sort((a, b) => b.sim - a.sim);
                for (const nb of nbs.slice(0, 2)) {
                    addEdge({ source: vecs[i].id, target: nb.id, kind: "semantic", predicate: `sim:${nb.sim.toFixed(2)}`, weight: nb.sim, active: true });
                }
            }
        }
    }

    // ---- Source B: Obsidian Vault Markdown Notes & Resolved Wikilinks ----
    if (mode === "fusion" || mode === "vault") {
        const allFiles = app.vault.getMarkdownFiles()
            .sort((a, b) => (b.stat?.mtime || 0) - (a.stat?.mtime || 0));
        const maxNotes = Math.max(40, Math.min(800, Number(settings.maxVaultNotes) || 260));
        const selectedFiles = allFiles.slice(0, maxNotes);
        const pathToId = new Map();

        for (const f of selectedFiles) {
            const nid = `note:${f.path}`;
            pathToId.set(f.path, nid);
            const parts = f.path.split("/");
            const topFolder = parts.length > 1 ? parts[0] : "根目录笔记";
            const cache = app.metadataCache.getFileCache(f) || {};
            const fmTags = Array.isArray(cache.frontmatter?.tags)
                ? cache.frontmatter.tags
                : typeof cache.frontmatter?.tags === "string"
                    ? cache.frontmatter.tags.split(/[,\s]+/)
                    : [];
            const inlineTags = (cache.tags || []).map(t => t.tag);
            const tags = [...new Set([...fmTags, ...inlineTags].map(t => String(t || "").replace(/^#/, "").trim()).filter(Boolean))].slice(0, 8);
            const headings = (cache.headings || []).slice(0, 4).map(h => h.heading).join(" · ");

            clusterCounts.set(topFolder, (clusterCounts.get(topFolder) || 0) + 1);
            const nd = addNode({
                id: nid,
                filePath: f.path,
                uri: `obsidian://note/${encodeURIComponent(f.path)}`,
                label: f.basename.slice(0, 38),
                title: f.basename,
                kind: "note",
                recordKind: "note",
                bank: "note",
                cluster: topFolder,
                project: topFolder,
                tags,
                status: "active",
                temperature: (now - (f.stat?.mtime || 0)) < 7 * 86400000 ? "hot" : (now - (f.stat?.mtime || 0)) < 30 * 86400000 ? "warm" : "cold",
                salience: 0.62,
                validFrom: f.stat?.ctime || f.stat?.mtime || now,
                updatedAt: f.stat?.mtime || now,
                l0: headings ? `${f.path}｜${headings}` : f.path,
                l1: `${f.path}${headings ? `\n章节：${headings}` : ""}${tags.length ? `\n标签：${tags.join("、")}` : ""}`,
                l2: `${f.path}${headings ? `\n章节：${headings}` : ""}`,
                degree: 0,
            });
            vaultNotes.push(nd);
        }

        // Wikilinks
        const resolved = app.metadataCache.resolvedLinks || {};
        for (const [srcPath, targets] of Object.entries(resolved)) {
            const sid = pathToId.get(srcPath);
            if (!sid || !targets) continue;
            for (const [dstPath, count] of Object.entries(targets)) {
                const tid = pathToId.get(dstPath);
                if (tid && tid !== sid) {
                    addEdge({ source: sid, target: tid, kind: "wikilink", predicate: "links_to", weight: Math.min(1, 0.5 + count * 0.15), active: true });
                }
            }
        }
    }

    // ---- Project / Folder Cluster Hubs ----
    for (const [cname, count] of clusterCounts.entries()) {
        const cid = `cluster:${slugify(cname)}`;
        addNode({
            id: cid,
            label: cname,
            title: `星团 · ${cname}`,
            kind: "project",
            recordKind: "hub",
            cluster: cname,
            project: cname,
            tags: [cname],
            status: "active",
            temperature: "hot",
            salience: Math.min(1, 0.72 + Math.log10(1 + count) * 0.25),
            validFrom: now,
            updatedAt: now,
            l0: `星团「${cname}」聚合 ${count} 个关联节点`,
            l1: `星团「${cname}」聚合 ${count} 个关联节点`,
            degree: 0,
        });
    }

    // Connect QLEX conclusions & Vault notes to their Cluster Hub + Evidence/Supersedes
    for (const nd of nodes) {
        if (nd.recordKind === "hub" || nd.recordKind === "entity") continue;
        const cid = `cluster:${slugify(nd.cluster || "全局")}`;
        if (nodeMap.has(cid)) {
            addEdge({ source: nd.id, target: cid, kind: "belongs_to", predicate: "in_cluster", weight: nd.kind === "rollup" ? 0.35 : 0.65, active: true });
        }
        if (nd.supersedes && nodeMap.has(nd.supersedes)) {
            addEdge({ source: nd.supersedes, target: nd.id, kind: "supersedes", predicate: "superseded_by", weight: 0.9, active: false });
        }
        for (const evId of (nd.evidence || []).slice(0, 8)) {
            if (nodeMap.has(evId)) addEdge({ source: nd.id, target: evId, kind: "evidence", predicate: "grounded_in", weight: 0.65, active: true });
        }
        for (const rid of (nd.sourceRollupIds || []).slice(0, 6)) {
            if (nodeMap.has(rid)) addEdge({ source: nd.id, target: rid, kind: "evidence", predicate: "distilled_from", weight: 0.55, active: true });
        }
    }

    // ---- Dual-Brain Fusion Bridges: Link Obsidian Notes <-> QLEX Memory Conclusions ----
    if (mode === "fusion" && qlexConclusions.length && vaultNotes.length) {
        const memKwList = qlexConclusions.map(m => ({
            id: m.id,
            kws: extractBridgeKeywords(`${m.project} ${m.title} ${m.l0}`, m.tags),
        }));
        for (const note of vaultNotes) {
            const noteKws = extractBridgeKeywords(`${note.title} ${note.cluster} ${note.l0}`, note.tags);
            if (!noteKws.size) continue;
            const matches = [];
            for (const m of memKwList) {
                let overlap = 0;
                for (const k of noteKws) {
                    if (m.kws.has(k)) overlap += (k.length >= 3 ? 1.5 : 1);
                }
                if (overlap >= 2.5) matches.push({ id: m.id, score: overlap });
            }
            matches.sort((a, b) => b.score - a.score);
            for (const hit of matches.slice(0, 2)) {
                addEdge({ source: note.id, target: hit.id, kind: "bridge", predicate: "dual_brain", weight: Math.min(1, hit.score / 5), active: true });
            }
        }
    }

    // Degree & timeline calculation
    const dateSet = new Set();
    for (const e of edges) {
        const s = nodeMap.get(e.source);
        const t = nodeMap.get(e.target);
        if (s) s.degree = (s.degree || 0) + 1;
        if (t) t.degree = (t.degree || 0) + 1;
    }
    for (const n of nodes) {
        if (n.recordKind !== "hub") dateSet.add(localDateKey(n.validFrom || n.updatedAt || now));
    }

    return {
        nodes,
        edges,
        clusters: [...clusterCounts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
        timeline: { dates: [...dateSet].sort() },
        stats: {
            totalNodes: nodes.length,
            totalEdges: edges.length,
            conclusions: qlexConclusions.length,
            notes: vaultNotes.length,
            bridges: edges.filter(e => e.kind === "bridge").length,
            semanticEdges: edges.filter(e => e.kind === "semantic").length,
        },
    };
}

class QlexGalaxyView extends ItemView {
    constructor(leaf, plugin) {
        super(leaf);
        this.plugin = plugin;
        this.galaxy = null;
        this.graphData = null;
        this.selectedNode = null;
        this.selectedNeighbors = [];
        this.opts = {
            dataMode: plugin.settings.dataMode || "fusion",
            layout: plugin.settings.defaultLayout || "galaxy",
            depthMode: "all",
            showEntities: plugin.settings.showEntities !== false,
            showSemanticEdges: plugin.settings.showSemanticEdges !== false,
            showTemporalEdges: plugin.settings.showTemporalEdges !== false,
            showRollups: Boolean(plugin.settings.showRollups),
            showNotes: true,
            roam: false,
            nodeScale: plugin.settings.nodeScale || 1.0,
            linkOpacity: plugin.settings.linkOpacity ?? 0.85,
            searchQuery: "",
        };
    }

    getViewType() { return VIEW_TYPE_QLEX_GALAXY; }
    getDisplayText() { return "QLEX 3D 记忆星系"; }
    getIcon() { return "orbit"; }

    async onOpen() {
        this.renderShell();
        this.reloadGraph();
    }

    async onClose() {
        if (this.galaxy) {
            this.galaxy.destroy();
            this.galaxy = null;
        }
    }

    renderShell() {
        const root = this.containerEl.children[1];
        root.empty();
        root.addClass("qmg-root");

        // Top toolbar
        const toolbar = root.createDiv({ cls: "qmg-toolbar" });

        // Data source switcher
        const srcSeg = toolbar.createDiv({ cls: "qmg-seg" });
        this.srcButtons = {};
        for (const [key, label] of [["fusion", "双脑融合"], ["qlex", "QLEX 记忆"], ["vault", "Obsidian 笔记"]]) {
            const btn = srcSeg.createEl("button", { text: label });
            if (this.opts.dataMode === key) btn.addClass("is-active");
            btn.addEventListener("click", () => {
                this.opts.dataMode = key;
                this.syncButtons();
                this.reloadGraph();
            });
            this.srcButtons[key] = btn;
        }

        // Layout switcher (Galaxy View / 3D Graph / Cyberspace 2D)
        const laySeg = toolbar.createDiv({ cls: "qmg-seg" });
        this.layoutButtons = {};
        for (const [key, label] of [["galaxy", "✦ 星系"], ["force3d", "◎ 3D力导"], ["planar2d", "⊞ 2D"]]) {
            const btn = laySeg.createEl("button", { text: label });
            if (this.opts.layout === key) btn.addClass("is-active");
            btn.addEventListener("click", () => {
                this.opts.layout = key;
                this.syncButtons();
                this.galaxy?.setOptions({ layout: key });
            });
            this.layoutButtons[key] = btn;
        }

        // Global / Local 1-hop / 2-hop depth
        const depthSeg = toolbar.createDiv({ cls: "qmg-seg" });
        this.depthButtons = {};
        for (const [key, label] of [["all", "全局"], ["1hop", "1跳"], ["2hop", "2跳"]]) {
            const btn = depthSeg.createEl("button", { text: label });
            if (this.opts.depthMode === key) btn.addClass("is-active");
            btn.addEventListener("click", () => {
                this.opts.depthMode = key;
                this.syncButtons();
                this.galaxy?.setOptions({ depthMode: key });
            });
            this.depthButtons[key] = btn;
        }

        // Layer toggles
        this.toggleButtons = {};
        for (const [key, label, needsReload] of [
            ["showEntities", "实体", false],
            ["showSemanticEdges", "语义边", false],
            ["showTemporalEdges", "演进", false],
            ["showRollups", "原始星尘", true],
            ["roam", "漫游屏保", false],
        ]) {
            const btn = toolbar.createEl("button", { cls: "qmg-btn", text: label });
            if (this.opts[key]) btn.addClass("is-active");
            btn.addEventListener("click", () => {
                this.opts[key] = !this.opts[key];
                this.syncButtons();
                if (needsReload) this.reloadGraph();
                else this.galaxy?.setOptions({ [key]: this.opts[key] });
            });
            this.toggleButtons[key] = btn;
        }

        // Search box
        const searchInp = toolbar.createEl("input", { cls: "qmg-search", type: "search", placeholder: "搜索星体/笔记/标签…" });
        searchInp.addEventListener("input", () => {
            this.opts.searchQuery = searchInp.value;
            this.galaxy?.setOptions({ searchQuery: searchInp.value });
        });

        // Reset & Reload
        const resetBtn = toolbar.createEl("button", { cls: "qmg-btn", text: "⟲ 重置" });
        resetBtn.addEventListener("click", () => {
            this.opts.depthMode = "all";
            this.syncButtons();
            this.galaxy?.setOptions({ depthMode: "all" });
            this.galaxy?.resetCamera();
        });
        const reloadBtn = toolbar.createEl("button", { cls: "qmg-btn", text: "↻ 刷新" });
        reloadBtn.addEventListener("click", () => {
            this.reloadGraph();
            new Notice("已刷新 QLEX 3D 记忆星系数据");
        });

        // Viewport + HUD
        const viewport = root.createDiv({ cls: "qmg-viewport" });
        const hud = viewport.createDiv({ cls: "qmg-hud" });
        const legend = hud.createDiv({ cls: "qmg-legend" });
        for (const [color, lbl] of [
            ["#a78bfa", "星团核"], ["#f472b6", "心智模型"], ["#38bdf8", "结论"],
            ["#fbbf24", "偏好"], ["#34d399", "教训"], ["#fb7185", "笔记"], ["#94a3b8", "实体"],
        ]) {
            const item = legend.createSpan({ cls: "qmg-legend-item" });
            const dot = item.createSpan({ cls: "qmg-dot" });
            dot.style.background = color;
            item.createSpan({ text: lbl });
        }
        this.statsPill = hud.createSpan({ cls: "qmg-stats-pill", text: "加载中…" });
        this.canvasHost = viewport.createDiv({ cls: "qmg-canvas-host" });

        // Footer sliders (Node Size, Link Opacity, Time-Travel)
        const footer = root.createDiv({ cls: "qmg-footer-controls" });
        const sizeGrp = footer.createDiv({ cls: "qmg-slider-group" });
        sizeGrp.createSpan({ text: "星体大小" });
        const sizeRange = sizeGrp.createEl("input", { type: "range", attr: { min: "0.6", max: "2.0", step: "0.1", value: String(this.opts.nodeScale) } });
        sizeRange.addEventListener("input", () => {
            this.opts.nodeScale = Number(sizeRange.value);
            this.galaxy?.setOptions({ nodeScale: this.opts.nodeScale });
        });

        const linkGrp = footer.createDiv({ cls: "qmg-slider-group" });
        linkGrp.createSpan({ text: "轨道亮度" });
        const linkRange = linkGrp.createEl("input", { type: "range", attr: { min: "0.1", max: "1.0", step: "0.05", value: String(this.opts.linkOpacity) } });
        linkRange.addEventListener("input", () => {
            this.opts.linkOpacity = Number(linkRange.value);
            this.galaxy?.setOptions({ linkOpacity: this.opts.linkOpacity });
        });

        this.timelineWrap = footer.createDiv({ cls: "qmg-timeline" });

        // Inspector Drawer
        this.inspectorEl = root.createDiv({ cls: "qmg-inspector" });
        this.renderInspector();

        // Mount 3D Galaxy Engine
        this.galaxy = QlexMemoryGalaxyEngine.createMemoryGalaxy3D(this.canvasHost, {
            ...this.opts,
            theme: this.plugin.settings.themeMode || "auto",
            onSelectNode: (node, neighbors) => {
                this.selectedNode = node;
                this.selectedNeighbors = neighbors || [];
                this.renderInspector();
            },
            onDoubleClickNode: (node) => {
                if (node?.filePath) {
                    this.app.workspace.openLinkText(node.filePath, "", false);
                } else if (node) {
                    this.opts.depthMode = this.opts.depthMode === "1hop" ? "all" : "1hop";
                    this.syncButtons();
                    this.galaxy?.setOptions({ depthMode: this.opts.depthMode });
                }
            },
        });
    }

    syncButtons() {
        for (const [k, btn] of Object.entries(this.srcButtons || {})) btn.toggleClass("is-active", this.opts.dataMode === k);
        for (const [k, btn] of Object.entries(this.layoutButtons || {})) btn.toggleClass("is-active", this.opts.layout === k);
        for (const [k, btn] of Object.entries(this.depthButtons || {})) btn.toggleClass("is-active", this.opts.depthMode === k);
        for (const [k, btn] of Object.entries(this.toggleButtons || {})) btn.toggleClass("is-active", Boolean(this.opts[k]));
    }

    reloadGraph() {
        this.graphData = buildGraphDataset(this.app, this.plugin.settings, this.opts);
        if (this.galaxy) {
            this.galaxy.setData(this.graphData);
            this.galaxy.setOptions({ ...this.opts, theme: this.plugin.settings.themeMode || "auto", asOfTs: null });
        }
        const st = this.graphData.stats;
        if (this.statsPill) {
            this.statsPill.setText(`${st.totalNodes} 星体 · ${st.totalEdges} 轨道 · 结论 ${st.conclusions} · 笔记 ${st.notes} · 双脑桥 ${st.bridges}`);
        }
        this.renderTimeline();
    }

    renderTimeline() {
        if (!this.timelineWrap) return;
        this.timelineWrap.empty();
        const dates = this.graphData?.timeline?.dates || [];
        if (dates.length < 2) {
            this.timelineWrap.createSpan({ text: "时光轴：实时状态" });
            return;
        }
        this.timelineWrap.createSpan({ text: "时光轴" });
        const slider = this.timelineWrap.createEl("input", {
            type: "range",
            attr: { min: "0", max: String(dates.length - 1), value: String(dates.length - 1) },
        });
        const lbl = this.timelineWrap.createSpan({ text: dates[dates.length - 1] });
        slider.addEventListener("input", () => {
            const idx = Number(slider.value) || 0;
            const dStr = dates[idx];
            lbl.setText(dStr);
            const cutoff = idx >= dates.length - 1 ? null : Date.parse(`${dStr}T23:59:59+08:00`);
            this.galaxy?.setOptions({ asOfTs: Number.isFinite(cutoff) ? cutoff : null });
        });
    }

    focusNoteByPath(filePath, local1Hop = false) {
        if (!filePath || !this.galaxy) return;
        const nid = `note:${filePath}`;
        if (local1Hop) {
            this.opts.depthMode = "1hop";
            this.syncButtons();
            this.galaxy.setOptions({ depthMode: "1hop" });
        }
        this.galaxy.focusNode(nid, { select: true, zoomDist: 210 });
    }

    toggleRoam() {
        this.opts.roam = !this.opts.roam;
        this.syncButtons();
        this.galaxy?.setOptions({ roam: this.opts.roam });
        new Notice(this.opts.roam ? "已开启 3D 星系漫游屏保" : "已暂停漫游屏保");
    }

    renderInspector() {
        if (!this.inspectorEl) return;
        this.inspectorEl.empty();
        if (!this.selectedNode) {
            this.inspectorEl.createDiv({ cls: "qmg-inspector-body", text: "左键拖拽旋转 · 滚轮缩放 · 右键/Shift 平移 · 单击聚焦 1-hop/2-hop · 双击笔记星体直接打开 Markdown 文件" });
            return;
        }
        const nd = this.selectedNode;
        const head = this.inspectorEl.createDiv({ cls: "qmg-inspector-head" });
        head.createSpan({ cls: "qmg-inspector-title", text: nd.title || nd.label });
        const actions = head.createDiv({ cls: "qmg-toolbar" });

        if (nd.filePath) {
            const openBtn = actions.createEl("button", { cls: "qmg-btn is-primary", text: "打开笔记 ↗" });
            openBtn.addEventListener("click", () => {
                this.app.workspace.openLinkText(nd.filePath, "", false);
            });
        } else if (nd.recordKind === "conclusion" || nd.recordKind === "rollup") {
            const citeBtn = actions.createEl("button", { cls: "qmg-btn is-primary", text: "插入引用到当前笔记" });
            citeBtn.addEventListener("click", async () => {
                const quote = `\n> [!info] QLEX 记忆结论 · ${nd.title}\n> - URI: \`${nd.uri}\`${nd.project ? ` · 项目: ${nd.project}` : ""}\n> - ${(nd.l1 || nd.l0 || "").replace(/\n/g, "\n> ")}\n`;
                const mdView = this.app.workspace.getActiveViewOfType(MarkdownView);
                if (mdView?.editor) {
                    mdView.editor.replaceSelection(quote);
                    new Notice("已将 QLEX 记忆引用插入当前笔记");
                } else if (navigator?.clipboard?.writeText) {
                    await navigator.clipboard.writeText(quote);
                    new Notice("未定位活动编辑器，已复制 QLEX 记忆引用到剪贴板");
                }
            });
        }

        const localBtn = actions.createEl("button", { cls: "qmg-btn", text: this.opts.depthMode === "1hop" ? "返回全局" : "只看 1-hop" });
        localBtn.addEventListener("click", () => {
            this.opts.depthMode = this.opts.depthMode === "1hop" ? "all" : "1hop";
            this.syncButtons();
            this.galaxy?.setOptions({ depthMode: this.opts.depthMode });
            this.renderInspector();
        });

        this.inspectorEl.createDiv({ cls: "qmg-inspector-body", text: nd.l1 || nd.l0 || "" });

        const nbs = (this.selectedNeighbors || []).slice(0, 10);
        if (nbs.length) {
            const nbRow = this.inspectorEl.createDiv({ cls: "qmg-neighbors" });
            for (const { node, edge } of nbs) {
                const chip = nbRow.createEl("button", { cls: "qmg-chip", text: node.label, attr: { title: `${edge.predicate || edge.kind}` } });
                chip.addEventListener("click", () => this.galaxy?.focusNode(node.id, { select: true, zoomDist: 210 }));
            }
        }
    }
}

class QlexGalaxySettingTab extends PluginSettingTab {
    constructor(app, plugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    display() {
        const { containerEl } = this;
        containerEl.empty();
        containerEl.createEl("h2", { text: "QLEX Memory Galaxy 3D 设置" });

        new Setting(containerEl)
            .setName("QLEX 记忆库目录")
            .setDesc("本地 QLEX 统一记忆归档目录（默认 ~/Documents/QLEX-Memory）")
            .addText(t => t
                .setPlaceholder("~/Documents/QLEX-Memory")
                .setValue(this.plugin.settings.qlexMemoryDir)
                .onChange(async (v) => {
                    this.plugin.settings.qlexMemoryDir = v.trim() || DEFAULT_SETTINGS.qlexMemoryDir;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName("默认数据模式")
            .setDesc("选择默认渲染 Obsidian 笔记 + QLEX 记忆双脑融合，或仅渲染单一来源")
            .addDropdown(d => d
                .addOption("fusion", "双脑融合星系（笔记 + QLEX 结论）")
                .addOption("qlex", "仅 QLEX 记忆星系")
                .addOption("vault", "仅 Obsidian 笔记星系")
                .setValue(this.plugin.settings.dataMode)
                .onChange(async (v) => {
                    this.plugin.settings.dataMode = v;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName("默认 3D 布局")
            .setDesc("星系螺旋（Galaxy View 风格）、自由 3D 力导向（3D Graph 风格）或 2D 混合视图（Cyberspace 风格）")
            .addDropdown(d => d
                .addOption("galaxy", "✦ 星系螺旋 (Galaxy View)")
                .addOption("force3d", "◎ 自由 3D 力导向 (3D Graph)")
                .addOption("planar2d", "⊞ 2D 平面视图 (Cyberspace)")
                .setValue(this.plugin.settings.defaultLayout)
                .onChange(async (v) => {
                    this.plugin.settings.defaultLayout = v;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName("主题配色")
            .setDesc("自动跟随 Obsidian 明暗主题，或手动锁定深空暗色/浅色观测台")
            .addDropdown(d => d
                .addOption("auto", "自动跟随 Obsidian 主题")
                .addOption("dark", "深空暗黑星系")
                .addOption("light", "浅色天文台")
                .setValue(this.plugin.settings.themeMode)
                .onChange(async (v) => {
                    this.plugin.settings.themeMode = v;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName("最大笔记星体数量")
            .setDesc("按最近修改时间截取笔记上限（默认 260，建议 150-500 保证 60fps 流畅度）")
            .addSlider(s => s
                .setLimits(60, 600, 20)
                .setValue(this.plugin.settings.maxVaultNotes)
                .setDynamicTooltip()
                .onChange(async (v) => {
                    this.plugin.settings.maxVaultNotes = v;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName("多语言向量语义引力边阈值")
            .setDesc("当两条 QLEX 记忆向量余弦相似度高于此值时自动绘制青色语义引力虚线")
            .addSlider(s => s
                .setLimits(0.40, 0.85, 0.02)
                .setValue(this.plugin.settings.semanticThreshold)
                .setDynamicTooltip()
                .onChange(async (v) => {
                    this.plugin.settings.semanticThreshold = v;
                    await this.plugin.saveSettings();
                }));

        new Setting(containerEl)
            .setName("切换笔记时自动聚焦")
            .setDesc("在 Obsidian 切换活动笔记时，若 3D 视图已打开则自动 Fly-to 聚焦当前笔记")
            .addToggle(t => t
                .setValue(this.plugin.settings.autoFollowActiveNote)
                .onChange(async (v) => {
                    this.plugin.settings.autoFollowActiveNote = v;
                    await this.plugin.saveSettings();
                }));
    }
}

class QlexMemoryGalaxyPlugin extends Plugin {
    async onload() {
        await this.loadSettings();
        this.registerView(VIEW_TYPE_QLEX_GALAXY, (leaf) => new QlexGalaxyView(leaf, this));

        this.addRibbonIcon("orbit", "打开 QLEX 3D 记忆星系", () => {
            void this.activateView({ local: false });
        });

        this.addCommand({
            id: "open-qlex-memory-galaxy-global",
            name: "打开 3D 记忆星系（全局视图）",
            callback: () => void this.activateView({ local: false }),
        });

        this.addCommand({
            id: "open-qlex-memory-galaxy-local",
            name: "打开当前笔记的 3D 局部关联（1-hop）",
            callback: () => void this.activateView({ local: true }),
        });

        this.addCommand({
            id: "toggle-qlex-memory-galaxy-roam",
            name: "切换 3D 记忆星系漫游屏保模式",
            callback: () => {
                const view = this.getActiveGalaxyView();
                if (view) view.toggleRoam();
                else void this.activateView({ local: false }).then(() => this.getActiveGalaxyView()?.toggleRoam());
            },
        });

        this.addCommand({
            id: "reload-qlex-memory-galaxy",
            name: "刷新 QLEX 3D 记忆星系数据",
            callback: () => {
                const view = this.getActiveGalaxyView();
                if (view) {
                    view.reloadGraph();
                    new Notice("已刷新 QLEX 3D 记忆星系");
                }
            },
        });

        this.registerEvent(this.app.workspace.on("file-open", (file) => {
            if (!file || !this.settings.autoFollowActiveNote) return;
            const view = this.getActiveGalaxyView();
            if (view) view.focusNoteByPath(file.path, false);
        }));

        this.addSettingTab(new QlexGalaxySettingTab(this.app, this));
    }

    onunload() {
        this.app.workspace.detachLeavesOfType(VIEW_TYPE_QLEX_GALAXY);
    }

    getActiveGalaxyView() {
        const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_QLEX_GALAXY);
        return leaves.length ? leaves[0].view : null;
    }

    async activateView({ local = false } = {}) {
        const { workspace } = this.app;
        let leaf = workspace.getLeavesOfType(VIEW_TYPE_QLEX_GALAXY)[0];
        if (!leaf) {
            leaf = workspace.getLeaf(true);
            await leaf.setViewState({ type: VIEW_TYPE_QLEX_GALAXY, active: true });
        }
        workspace.revealLeaf(leaf);
        const activeFile = workspace.getActiveFile();
        if (local && activeFile && leaf.view instanceof QlexGalaxyView) {
            leaf.view.focusNoteByPath(activeFile.path, true);
        }
    }

    async loadSettings() {
        this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    }

    async saveSettings() {
        await this.saveData(this.settings);
    }
}

module.exports = QlexMemoryGalaxyPlugin;
