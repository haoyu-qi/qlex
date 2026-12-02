"use strict";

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
