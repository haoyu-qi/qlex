"use strict";

/**
 * QLEX P2 Project Context Directory, Incremental Resource Indexer & Unified Context Assembler
 *
 * Implements OpenViking-inspired project views without requiring a second database:
 *  - qlex://projects/<syncId>/memories
 *  - qlex://projects/<syncId>/resources   (incremental hash-based Markdown/doc section index)
 *  - qlex://projects/<syncId>/skills      (deduped local skill catalog by name + hash)
 *  - qlex://projects/<syncId>/sessions    (structured cross-agent handoff summaries)
 *  - Unified budgeted assembly (default 1200t: 3 memories + 2 resources + 1 skill with spillover)
 *  - Cross-turn URI+version dedup (skips repeats for 3 auto-recalls; bypasses on explicit/version-bump/new session)
 *  - Traceable `traceId` logging without recording raw user queries by default
 */

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { homedir } = require("node:os");

const DEFAULT_SKILL_ROOTS = {
    agents: ".agents/skills",
    codex: ".codex/skills",
    claude: ".claude/skills",
    hermes: ".hermes/skills",
    antigravity: ".gemini/config/skills",
    dsh: ".dsh/skills",
    workbuddy: ".workbuddy/skills",
    zcode: ".zcode/skills",
    t3code: ".t3/skills",
};

const SECRET_RE = /(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._-]{16,}|(?:password|api[_-]?key|access[_-]?token|secret)\s*[:=]\s*["']?[^\s"',;]{6,}["']?)/gi;
const SENSITIVE_FILE_RE = /(?:^|\/)(?:\.env|.*(?:secret|credential|private[_-]?key|token|id_rsa|id_ed25519).*)$/i;
const ALLOWED_DOC_EXT_RE = /\.(?:md|mdx|txt|rst|adoc)$/i;
const IGNORED_DIRS = new Set(["node_modules", ".git", ".hg", ".svn", "dist", "dist-ui", "build", "target", ".next", ".cache", "coverage"]);

function scrub(text) {
    return String(text || "").replace(SECRET_RE, "[REDACTED]");
}

function estimateTokens(text) {
    const s = String(text || "");
    if (!s) return 0;
    const cjk = (s.match(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g) || []).length;
    const ascii = s.length - cjk;
    return Math.ceil(cjk * 1.15 + ascii / 3.6);
}

function projectSlug(name) {
    const clean = String(name || "").trim().toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
        .replace(/^-+|-+$/g, "");
    return clean || "default";
}

function resolveSyncId(project, explicitSyncId) {
    if (explicitSyncId && String(explicitSyncId).trim()) return String(explicitSyncId).trim();
    const clean = String(project || "").trim();
    if (!clean) return "";
    if (/^proj_/i.test(clean)) return clean;
    return `proj_${projectSlug(clean)}`;
}

function tokenize(text) {
    const s = String(text || "").toLowerCase();
    const out = new Set();
    for (const m of s.matchAll(/[a-z0-9][a-z0-9_.-]{1,40}/g)) {
        out.add(m[0]);
        for (const sub of m[0].split(/[_.-]+/)) {
            if (sub.length >= 2) out.add(sub);
        }
    }
    const cjkRuns = s.match(/[\u4e00-\u9fff]{2,}/g) || [];
    for (const run of cjkRuns) {
        if (run.length <= 6) out.add(run);
        for (let i = 0; i < run.length - 1; i++) {
            out.add(run.slice(i, i + 2));
            if (i < run.length - 2) out.add(run.slice(i, i + 3));
        }
    }
    return [...out];
}

function scoreLexical(queryTokens, titleText, bodyText) {
    if (!queryTokens.length) return 0;
    const titleLower = String(titleText || "").toLowerCase();
    const bodyLower = String(bodyText || "").toLowerCase();
    const titleSet = new Set(tokenize(titleLower));
    const bodySet = new Set(tokenize(bodyLower));
    let matchedWeight = 0;
    let totalWeight = 0;
    let exactHits = 0;
    for (const tok of queryTokens) {
        const w = tok.length >= 4 || /[\u4e00-\u9fff]{3}/.test(tok) ? 1.5 : 1.0;
        totalWeight += w;
        const inTitle = titleSet.has(tok) || titleLower.includes(tok);
        const inBody = bodySet.has(tok) || bodyLower.includes(tok);
        if (inTitle) {
            matchedWeight += w * 1.35;
            exactHits++;
        } else if (inBody) {
            matchedWeight += w * 0.9;
            exactHits++;
        }
    }
    if (!exactHits || !totalWeight) return 0;
    const coverage = Math.min(1, matchedWeight / totalWeight);
    const density = Math.min(1, exactHits / Math.max(2, Math.min(queryTokens.length, 6)));
    return Number(Math.min(0.99, coverage * 0.65 + density * 0.35).toFixed(4));
}

function readJsonSafe(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
        return fallback;
    }
}

function writeAtomic(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
        fs.writeFileSync(tmp, data, { flush: true, mode: 0o600 });
        fs.renameSync(tmp, file);
    } finally {
        fs.rmSync(tmp, { force: true });
    }
}

function splitMarkdownSections(rawContent, relativePath) {
    const clean = scrub(rawContent);
    const lines = clean.split(/\r?\n/);
    const sections = [];
    let current = { heading: path.basename(relativePath), startLine: 1, lines: [] };

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const m = line.match(/^#{1,4}\s+(.+?)\s*$/);
        if (m) {
            if (current.lines.some(l => l.trim())) {
                sections.push({ ...current, endLine: i });
            }
            current = { heading: m[1].trim(), startLine: i + 1, lines: [line] };
        } else {
            current.lines.push(line);
        }
    }
    if (current.lines.some(l => l.trim())) {
        sections.push({ ...current, endLine: lines.length });
    }

    return sections.map((sec, idx) => {
        const body = sec.lines.join("\n").trim();
        const plain = body.replace(/^#{1,4}\s+.*$/gm, "").replace(/```[\s\S]*?```/g, "[code]").replace(/\s+/g, " ").trim();
        const firstSentence = (plain.split(/[。！？.!?\n]/).find(s => s.trim().length >= 6) || plain || sec.heading).trim().slice(0, 140);
        const l0 = `${sec.heading}: ${firstSentence}`.slice(0, 180);
        const l1 = `${sec.heading} (L${sec.startLine}-L${sec.endLine}): ${plain.slice(0, 320)}`;
        const contentHash = createHash("sha256").update(body).digest("hex").slice(0, 16);
        return {
            id: `sec_${idx + 1}`,
            heading: sec.heading,
            startLine: sec.startLine,
            endLine: sec.endLine,
            l0,
            l1,
            l2: body.slice(0, 4000),
            contentHash,
        };
    });
}

function parseSkillFrontmatter(mdText, fallbackName) {
    const m = String(mdText || "").match(/^---\r?\n([\s\S]*?)\r?\n---/);
    let name = fallbackName;
    let description = "";
    if (m) {
        for (const line of m[1].split(/\r?\n/)) {
            const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
            if (!kv) continue;
            const k = kv[1].toLowerCase();
            const v = kv[2].trim().replace(/^["']|["']$/g, "");
            if (k === "name" && v) name = v;
            if (k === "description" && v) description = v;
        }
    }
    const body = m ? mdText.slice(m[0].length).trim() : String(mdText || "").trim();
    if (!description) {
        description = (body.split(/\r?\n/).find(l => l.trim() && !l.startsWith("#")) || fallbackName).trim().slice(0, 180);
    }
    return { name, description, body };
}

function safeResolveUnder(rootReal, relPath) {
    const candidate = path.resolve(rootReal, relPath);
    if (!fs.existsSync(candidate)) return null;
    const real = fs.realpathSync(candidate);
    if (real !== rootReal && !real.startsWith(rootReal + path.sep)) return null;
    return real;
}

function collectProjectFiles(rootDir, includePaths) {
    const rootReal = fs.realpathSync(rootDir);
    const out = [];
    const seen = new Set();

    function addFile(fullReal) {
        if (seen.has(fullReal)) return;
        const rel = path.relative(rootReal, fullReal).split(path.sep).join("/");
        if (rel.startsWith("..") || SENSITIVE_FILE_RE.test(rel)) return;
        if (!ALLOWED_DOC_EXT_RE.test(rel)) return;
        let st;
        try { st = fs.lstatSync(fullReal); } catch { return; }
        if (!st.isFile() || st.size === 0 || st.size > 512 * 1024) return;
        seen.add(fullReal);
        out.push({ relativePath: rel, fullPath: fullReal, size: st.size, mtimeMs: st.mtimeMs });
    }

    function walk(dirReal, depth = 0) {
        if (depth > 4 || out.length >= 200) return;
        let entries;
        try { entries = fs.readdirSync(dirReal, { withFileTypes: true }); } catch { return; }
        for (const ent of entries) {
            if (ent.name.startsWith(".") || IGNORED_DIRS.has(ent.name)) continue;
            const next = path.join(dirReal, ent.name);
            let real;
            try { real = fs.realpathSync(next); } catch { continue; }
            if (real !== rootReal && !real.startsWith(rootReal + path.sep)) continue;
            if (ent.isDirectory()) walk(real, depth + 1);
            else if (ent.isFile()) addFile(real);
        }
    }

    if (Array.isArray(includePaths) && includePaths.length) {
        for (const rel of includePaths) {
            const real = safeResolveUnder(rootReal, rel);
            if (!real) continue;
            const st = fs.lstatSync(real);
            if (st.isDirectory()) walk(real, 0);
            else if (st.isFile()) addFile(real);
        }
    } else {
        // Default allowlist: top-level README*, docs/, qlex-client/docs/
        for (const ent of fs.readdirSync(rootReal, { withFileTypes: true })) {
            if (ent.isFile() && /^README/i.test(ent.name)) {
                const real = safeResolveUnder(rootReal, ent.name);
                if (real) addFile(real);
            }
        }
        for (const sub of ["docs", path.join("qlex-client", "docs")]) {
            const real = safeResolveUnder(rootReal, sub);
            if (real && fs.lstatSync(real).isDirectory()) walk(real, 0);
        }
    }
    return out.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

function createProjectContextManager({ pathsOf, write, recallAsync, loadItemStore, home = homedir(), skillRoots = DEFAULT_SKILL_ROOTS }) {
    function contextPaths(p = pathsOf()) {
        const cacheDir = path.dirname(p.sessionsFile);
        return {
            resourcesFile: path.join(cacheDir, "project-resources.json"),
            handoffsFile: path.join(cacheDir, "project-handoffs.json"),
            dedupFile: path.join(cacheDir, "recall-dedup.json"),
            tracesFile: path.join(cacheDir, "recall-traces.jsonl"),
        };
    }

    function loadResourcesStore(p = pathsOf()) {
        const data = readJsonSafe(contextPaths(p).resourcesFile, null);
        if (data && typeof data === "object" && Array.isArray(data.resources)) return data;
        return { version: 1, updatedAt: 0, projects: {}, resources: [] };
    }

    function loadHandoffsStore(p = pathsOf()) {
        const data = readJsonSafe(contextPaths(p).handoffsFile, null);
        if (data && typeof data === "object" && Array.isArray(data.sessions)) return data;
        return { version: 1, updatedAt: 0, sessions: [] };
    }

    function loadDedupStore(p = pathsOf()) {
        const data = readJsonSafe(contextPaths(p).dedupFile, null);
        if (data && typeof data === "object" && data.sessions && typeof data.sessions === "object") return data;
        return { version: 1, sessions: {} };
    }

    function appendTrace(p, trace) {
        try {
            const file = contextPaths(p).tracesFile;
            fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
            let lines = [];
            if (fs.existsSync(file)) {
                lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-499);
            }
            lines.push(JSON.stringify(trace));
            fs.writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
        } catch { /* tracing is best-effort */ }
    }

    function matchProjectScope(targetProject, targetSyncId, scopeProject) {
        if (!scopeProject) return true;
        const s = String(scopeProject).trim().toLowerCase();
        const sSlug = resolveSyncId(scopeProject).toLowerCase();
        return (targetProject && targetProject.toLowerCase() === s)
            || (targetSyncId && (targetSyncId.toLowerCase() === s || targetSyncId.toLowerCase() === sSlug));
    }

    function resolveProjectEntry(store, projectOrSyncId) {
        if (!projectOrSyncId) return null;
        const key = String(projectOrSyncId).trim().toLowerCase();
        const slug = resolveSyncId(projectOrSyncId).toLowerCase();
        for (const [sid, meta] of Object.entries(store.projects || {})) {
            if (sid.toLowerCase() === key || sid.toLowerCase() === slug || (meta.project || "").toLowerCase() === key) {
                return { syncId: sid, ...meta };
            }
        }
        return null;
    }

    /**
     * Incrementally index allowed documentation files for a project.
     * - Unchanged files keep their version.
     * - Modified files bump version & refresh sections.
     * - Removed or unlisted files are immediately purged so they stop returning.
     */
    function indexProjectResources({ project, syncId, rootDir, includePaths = null, visibility = "project" } = {}) {
        const cleanProject = String(project || "").trim();
        if (!cleanProject) throw new Error("indexProjectResources 需要非空 project");
        if (!rootDir || !fs.existsSync(rootDir)) throw new Error(`项目目录不存在：${rootDir}`);
        const resolvedSyncId = resolveSyncId(cleanProject, syncId);
        const files = collectProjectFiles(rootDir, includePaths);
        const now = Date.now();

        return write(() => {
            const p = pathsOf();
            const store = loadResourcesStore(p);
            const existingForProject = store.resources.filter(r => r.syncId === resolvedSyncId);
            const existingByRel = new Map(existingForProject.map(r => [r.relativePath, r]));
            const otherResources = store.resources.filter(r => r.syncId !== resolvedSyncId);

            let added = 0;
            let updated = 0;
            let unchanged = 0;
            const nextForProject = [];
            const activeRelSet = new Set();

            for (const f of files) {
                activeRelSet.add(f.relativePath);
                const raw = fs.readFileSync(f.fullPath, "utf8");
                const contentHash = createHash("sha256").update(raw).digest("hex");
                const prev = existingByRel.get(f.relativePath);
                if (prev && prev.contentHash === contentHash && prev.visibility === visibility) {
                    unchanged++;
                    nextForProject.push(prev);
                    continue;
                }
                const sections = splitMarkdownSections(raw, f.relativePath);
                const id = prev?.id || `res_${createHash("sha256").update(`${resolvedSyncId}:${f.relativePath}`).digest("hex").slice(0, 14)}`;
                const version = prev ? (prev.version || 1) + 1 : 1;
                const firstSec = sections[0];
                const l0 = `${f.relativePath} — ${firstSec ? firstSec.l0 : path.basename(f.relativePath)}`.slice(0, 200);
                const l1 = sections.slice(0, 8).map(s => `- ${s.heading} (L${s.startLine}-L${s.endLine})`).join("\n") || l0;
                const entry = {
                    id,
                    uri: `qlex://projects/${resolvedSyncId}/resources/${id}`,
                    syncId: resolvedSyncId,
                    project: cleanProject,
                    relativePath: f.relativePath,
                    title: firstSec?.heading || path.basename(f.relativePath),
                    contentHash,
                    version,
                    visibility,
                    l0,
                    l1,
                    sections,
                    updatedAt: now,
                };
                if (prev) updated++;
                else added++;
                nextForProject.push(entry);
            }

            const removed = existingForProject.filter(r => !activeRelSet.has(r.relativePath)).length;
            store.projects = store.projects || {};
            store.projects[resolvedSyncId] = {
                syncId: resolvedSyncId,
                project: cleanProject,
                rootDir: fs.realpathSync(rootDir),
                resourceCount: nextForProject.length,
                updatedAt: now,
            };
            store.resources = [...otherResources, ...nextForProject];
            store.updatedAt = now;
            writeAtomic(contextPaths(p).resourcesFile, JSON.stringify(store, null, 2) + "\n");

            return {
                syncId: resolvedSyncId,
                project: cleanProject,
                added,
                updated,
                unchanged,
                removed,
                totalResources: nextForProject.length,
                totalSections: nextForProject.reduce((acc, r) => acc + (r.sections?.length || 0), 0),
            };
        });
    }

    /**
     * Scan local skill directories, deduplicate by (name + contentHash), preserve conflicts.
     * Read-only metadata — never executes skill scripts.
     */
    function listLocalSkills({ customHome = home } = {}) {
        const grouped = new Map();
        for (const [namespace, relRoot] of Object.entries(skillRoots)) {
            const rootDir = path.join(customHome, relRoot);
            if (!fs.existsSync(rootDir)) continue;
            let entries;
            try { entries = fs.readdirSync(rootDir, { withFileTypes: true }); } catch { continue; }
            for (const ent of entries) {
                if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
                const skillMd = path.join(rootDir, ent.name, "SKILL.md");
                if (!fs.existsSync(skillMd)) continue;
                let raw;
                try { raw = fs.readFileSync(skillMd, "utf8"); } catch { continue; }
                const hash = createHash("sha256").update(raw).digest("hex").slice(0, 16);
                const parsed = parseSkillFrontmatter(raw, ent.name);
                const key = ent.name;
                if (!grouped.has(key)) grouped.set(key, []);
                grouped.get(key).push({
                    name: parsed.name || ent.name,
                    dirName: ent.name,
                    namespace,
                    hash,
                    description: parsed.description,
                    body: scrub(parsed.body).slice(0, 3000),
                    path: skillMd,
                });
            }
        }

        const skills = [];
        for (const [dirName, variants] of grouped.entries()) {
            const byHash = new Map();
            for (const v of variants) {
                if (!byHash.has(v.hash)) byHash.set(v.hash, { ...v, namespaces: [v.namespace] });
                else byHash.get(v.hash).namespaces.push(v.namespace);
            }
            const unique = [...byHash.values()];
            const hasConflict = unique.length > 1;
            const primary = unique[0];
            skills.push({
                id: `skill_${dirName}`,
                name: primary.name,
                dirName,
                hash: primary.hash,
                version: 1,
                namespaces: [...new Set(variants.map(v => v.namespace))],
                hasConflict,
                conflictVariants: hasConflict ? unique.map(u => ({ hash: u.hash, namespaces: u.namespaces })) : [],
                l0: `${primary.name}: ${primary.description} [${[...new Set(variants.map(v => v.namespace))].join(", ")}]`,
                l1: `${primary.name} (${hasConflict ? "存在版本差异" : "一致"} · 宿主: ${[...new Set(variants.map(v => v.namespace))].join(", ")})\n${primary.description}`,
                l2: `# ${primary.name}\n\n${primary.description}\n\n${primary.body}`,
            });
        }
        return skills.sort((a, b) => a.name.localeCompare(b.name));
    }

    function saveSessionHandoff({
        sessionId = "", project = "", syncId = "", source = "agent", frontend = "",
        goal = "", completed = [], pending = [], nextSteps = [], evidenceUris = [], status = "open",
    } = {}) {
        const cleanProject = String(project || "").trim();
        if (!cleanProject) throw new Error("saveSessionHandoff 需要非空 project");
        const resolvedSyncId = resolveSyncId(cleanProject, syncId);
        const sid = String(sessionId || "").trim() || `sess_${randomUUID().slice(0, 12)}`;
        const now = Date.now();
        return write(() => {
            const p = pathsOf();
            const store = loadHandoffsStore(p);
            const idx = store.sessions.findIndex(s => s.sessionId === sid && s.syncId === resolvedSyncId);
            const entry = {
                sessionId: sid,
                uri: `qlex://projects/${resolvedSyncId}/sessions/${sid}`,
                syncId: resolvedSyncId,
                project: cleanProject,
                source: String(source || "agent").trim(),
                frontend: String(frontend || "").trim(),
                goal: scrub(goal).slice(0, 400),
                completed: (Array.isArray(completed) ? completed : []).map(x => scrub(x).slice(0, 240)).filter(Boolean),
                pending: (Array.isArray(pending) ? pending : []).map(x => scrub(x).slice(0, 240)).filter(Boolean),
                nextSteps: (Array.isArray(nextSteps) ? nextSteps : []).map(x => scrub(x).slice(0, 240)).filter(Boolean),
                evidenceUris: [...new Set((Array.isArray(evidenceUris) ? evidenceUris : []).map(x => String(x || "").trim()).filter(Boolean))],
                status: ["open", "handed_off", "completed", "blocked"].includes(status) ? status : "open",
                version: idx >= 0 ? (store.sessions[idx].version || 1) + 1 : 1,
                updatedAt: now,
            };
            if (idx >= 0) store.sessions[idx] = entry;
            else store.sessions.push(entry);
            store.updatedAt = now;
            writeAtomic(contextPaths(p).handoffsFile, JSON.stringify(store, null, 2) + "\n");
            return entry;
        });
    }

    function browseProjectUri(parts, level = "L1", opts = {}) {
        const p = pathsOf();
        const resStore = loadResourcesStore(p);
        const handoffStore = loadHandoffsStore(p);
        const items = loadItemStore(p).items.filter(i => i.status === "active");

        // Gather known projects across resources, handoffs, and items
        const projectMap = new Map();
        for (const [sid, meta] of Object.entries(resStore.projects || {})) {
            projectMap.set(sid, { syncId: sid, project: meta.project || sid, resourceCount: meta.resourceCount || 0 });
        }
        for (const it of items) {
            if (!it.project) continue;
            const sid = resolveSyncId(it.project);
            if (!projectMap.has(sid)) projectMap.set(sid, { syncId: sid, project: it.project, resourceCount: 0 });
        }
        for (const h of handoffStore.sessions) {
            if (!projectMap.has(h.syncId)) projectMap.set(h.syncId, { syncId: h.syncId, project: h.project, resourceCount: 0 });
        }

        if (parts.length === 1) {
            // qlex://projects
            const list = [...projectMap.values()].filter(pr => matchProjectScope(pr.project, pr.syncId, opts.project));
            return {
                uri: "qlex://projects",
                level,
                kind: "directory",
                children: list.map(pr => ({ uri: `qlex://projects/${pr.syncId}`, syncId: pr.syncId, project: pr.project, resourceCount: pr.resourceCount })),
                content: list.map(pr => `- \`qlex://projects/${pr.syncId}\` (${pr.project} · 资料 ${pr.resourceCount})`).join("\n") || "_暂无项目视图_",
            };
        }

        const requestedId = parts[1];
        const projMeta = projectMap.get(requestedId)
            || [...projectMap.values()].find(pr => pr.project.toLowerCase() === requestedId.toLowerCase() || pr.syncId.toLowerCase() === resolveSyncId(requestedId).toLowerCase())
            || { syncId: resolveSyncId(requestedId), project: requestedId.replace(/^proj_/, "") };

        if (opts.project && !matchProjectScope(projMeta.project, projMeta.syncId, opts.project)) {
            throw new Error(`无权跨项目访问：${requestedId}`);
        }

        const sub = parts[2] || "";
        if (!sub) {
            const children = ["memories", "resources", "skills", "sessions"].map(k => `qlex://projects/${projMeta.syncId}/${k}`);
            return {
                uri: `qlex://projects/${projMeta.syncId}`,
                level,
                kind: "directory",
                project: projMeta.project,
                syncId: projMeta.syncId,
                children,
                content: children.map(u => `- \`${u}\``).join("\n"),
            };
        }

        if (sub === "memories") {
            const scoped = items.filter(i => matchProjectScope(i.project, resolveSyncId(i.project), projMeta.project));
            const content = scoped.map(i => level === "L0" ? `- \`${i.uri}\` ${i.l0}` : `- \`${i.uri}\` **${i.title}** — ${level === "L2" ? i.l2 : i.l1}`).join("\n") || "_暂无项目记忆_";
            return { uri: `qlex://projects/${projMeta.syncId}/memories`, level, kind: "directory", project: projMeta.project, count: scoped.length, items: scoped.map(i => ({ id: i.id, uri: i.uri, title: i.title, l0: i.l0, ...(level !== "L0" ? { l1: i.l1 } : {}), ...(level === "L2" ? { l2: i.l2 } : {}) })), content };
        }

        if (sub === "resources") {
            const scopedRes = resStore.resources.filter(r => r.syncId === projMeta.syncId);
            if (!parts[3]) {
                const content = scopedRes.map(r => level === "L0" ? `- \`${r.uri}\` ${r.l0}` : `- \`${r.uri}\` (v${r.version} · ${r.relativePath})\n  ${r.l1.replace(/\n/g, "\n  ")}`).join("\n") || "_暂无已索引项目资料_";
                return { uri: `qlex://projects/${projMeta.syncId}/resources`, level, kind: "directory", project: projMeta.project, count: scopedRes.length, resources: scopedRes.map(r => ({ id: r.id, uri: r.uri, relativePath: r.relativePath, version: r.version, contentHash: r.contentHash, l0: r.l0, ...(level !== "L0" ? { l1: r.l1 } : {}) })), content };
            }
            const [resId, secId] = parts[3].split("#");
            const found = scopedRes.find(r => r.id === resId || r.relativePath === parts.slice(3).join("/"));
            if (!found) throw new Error(`未找到项目资料：${parts.slice(3).join("/")}`);
            if (secId) {
                const sec = (found.sections || []).find(s => s.id === secId);
                if (!sec) throw new Error(`未找到资料段落：${secId}`);
                return {
                    uri: `${found.uri}#${sec.id}`,
                    level,
                    kind: "resource-section",
                    project: found.project,
                    relativePath: found.relativePath,
                    version: found.version,
                    section: { id: sec.id, heading: sec.heading, startLine: sec.startLine, endLine: sec.endLine, l0: sec.l0, ...(level !== "L0" ? { l1: sec.l1 } : {}), ...(level === "L2" ? { l2: sec.l2 } : {}) },
                    content: level === "L0" ? sec.l0 : level === "L1" ? sec.l1 : sec.l2,
                };
            }
            return {
                uri: found.uri,
                level,
                kind: "resource",
                project: found.project,
                relativePath: found.relativePath,
                version: found.version,
                contentHash: found.contentHash,
                content: level === "L0" ? found.l0 : level === "L1" ? found.l1 : found.sections.map(s => s.l2).join("\n\n"),
            };
        }

        if (sub === "skills") {
            const localSkills = listLocalSkills();
            if (!parts[3]) {
                const content = localSkills.map(s => level === "L0" ? `- \`qlex://projects/${projMeta.syncId}/skills/${s.dirName}\` ${s.l0}` : `- \`qlex://projects/${projMeta.syncId}/skills/${s.dirName}\` ${s.l1}`).join("\n") || "_暂无技能_";
                return { uri: `qlex://projects/${projMeta.syncId}/skills`, level, kind: "directory", count: localSkills.length, skills: localSkills.map(s => ({ id: s.id, name: s.name, dirName: s.dirName, hash: s.hash, namespaces: s.namespaces, hasConflict: s.hasConflict, l0: s.l0, ...(level !== "L0" ? { l1: s.l1 } : {}) })), content };
            }
            const found = localSkills.find(s => s.dirName === parts[3] || s.name === parts[3]);
            if (!found) throw new Error(`未找到技能元数据：${parts[3]}`);
            return {
                uri: `qlex://projects/${projMeta.syncId}/skills/${found.dirName}`,
                level,
                kind: "skill",
                skill: { id: found.id, name: found.name, hash: found.hash, namespaces: found.namespaces, hasConflict: found.hasConflict, l0: found.l0, ...(level !== "L0" ? { l1: found.l1 } : {}), ...(level === "L2" ? { l2: found.l2 } : {}) },
                content: level === "L0" ? found.l0 : level === "L1" ? found.l1 : found.l2,
            };
        }

        if (sub === "sessions") {
            const scopedSessions = handoffStore.sessions.filter(s => s.syncId === projMeta.syncId).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
            if (!parts[3]) {
                const content = scopedSessions.map(s => `- \`${s.uri}\` [${s.status} · ${s.source}] ${s.goal || "(无目标)"} (证据 ${s.evidenceUris.length})`).join("\n") || "_暂无交接会话_";
                return { uri: `qlex://projects/${projMeta.syncId}/sessions`, level, kind: "directory", project: projMeta.project, count: scopedSessions.length, sessions: scopedSessions, content };
            }
            const found = scopedSessions.find(s => s.sessionId === parts[3]);
            if (!found) throw new Error(`未找到交接会话：${parts[3]}`);
            const text = [
                `# 会话交接 · ${found.sessionId} (${found.project} · ${found.source})`,
                `- 状态：${found.status}`,
                `- 目标：${found.goal || "未填写"}`,
                found.completed.length ? `- 已完成：${found.completed.join("；")}` : "",
                found.pending.length ? `- 待决项：${found.pending.join("；")}` : "",
                found.nextSteps.length ? `- 下一步：${found.nextSteps.join("；")}` : "",
                found.evidenceUris.length ? `- 证据：${found.evidenceUris.join(", ")}` : "",
            ].filter(Boolean).join("\n");
            return { uri: found.uri, level, kind: "session-handoff", session: found, content: text };
        }

        throw new Error(`未知项目子目录：${sub}`);
    }

    /**
     * Unified Context Assembly across Memories + Project Resources + Local Skills.
     * - Default budget: 1200 tokens
     * - Quotas: 3 memories, 2 resources, 1 skill (unused slots yield to remaining candidates)
     * - Cross-turn dedup: skips identical (uri, version) for next 3 auto-recalls in same session
     *   (explicit lookup, version bump, or new session always included)
     * - Progressive degradation: L1 -> L0 -> URI-only -> drop lowest-score until <= budget
     * - Emits traceId; never stores raw query by default
     */
    async function assembleContext({
        query = "",
        project = "",
        syncId = "",
        sessionId = "",
        source = "agent",
        mode = "explicit", // "auto" | "explicit" | "direct" | "session"
        level = "L1",
        tokenBudget = 1200,
        quotas = { memories: 3, resources: 2, skills: 1 },
        minScore = 0.22,
        includeSkills = true,
        includeResources = true,
        includeMemories = true,
        recordQuery = false,
        customHome = home,
    } = {}) {
        const startedAt = Date.now();
        const traceId = `trc_${randomUUID().slice(0, 12)}`;
        const p = pathsOf();
        const resStore = loadResourcesStore(p);
        const handoffStore = loadHandoffsStore(p);
        const resolvedEntry = resolveProjectEntry(resStore, syncId || project);
        const effectiveProject = resolvedEntry?.project || String(project || "").trim();
        const effectiveSyncId = resolvedEntry?.syncId || resolveSyncId(effectiveProject, syncId);

        let effectiveQuery = String(query || "").trim();
        if (mode === "session" && effectiveSyncId) {
            const latestHandoff = handoffStore.sessions
                .filter(s => s.syncId === effectiveSyncId)
                .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
            if (latestHandoff?.goal) {
                effectiveQuery = `${effectiveQuery} ${latestHandoff.goal}`.trim();
            }
        }

        const qTokens = tokenize(effectiveQuery);
        const memQuota = Math.max(0, Number(quotas?.memories ?? 3));
        const resQuota = Math.max(0, Number(quotas?.resources ?? 2));
        const skillQuota = Math.max(0, Number(quotas?.skills ?? 1));
        const totalSlots = memQuota + resQuota + skillQuota;

        // 1. Memories pool (strictly scoped via engine.recallAsync)
        let memCandidates = [];
        if (includeMemories && effectiveQuery) {
            const recalled = await recallAsync(effectiveQuery, {
                project: effectiveProject || undefined,
                level: "L1",
                targetLayer: "conclusion",
                tokenBudget: Math.max(tokenBudget * 2, 2400),
                minScore,
                limit: 12,
                trackAccess: false,
            });
            memCandidates = (recalled.results || []).map(r => ({
                kind: "memory",
                id: r.id,
                uri: r.uri,
                version: r.version || 1,
                title: r.title || r.id,
                project: r.project || "",
                source: r.source || "memory",
                score: Number(r.relevance ?? r.score ?? 0),
                reason: `memory:${r.bank || "world"}`,
                l0: r.l0 || r.title || "",
                l1: r.l1 || r.l0 || "",
            }));
        }

        // 2. Project Resources pool (strictly scoped to effectiveSyncId)
        let resCandidates = [];
        if (includeResources && effectiveQuery && effectiveSyncId) {
            const scopedResources = resStore.resources.filter(r =>
                r.syncId === effectiveSyncId && (!effectiveProject || matchProjectScope(r.project, r.syncId, effectiveProject))
            );
            const scored = [];
            for (const r of scopedResources) {
                for (const sec of r.sections || []) {
                    const s = scoreLexical(qTokens, `${r.relativePath} ${r.title} ${sec.heading}`, `${sec.l1} ${sec.l2}`);
                    if (s >= minScore) {
                        scored.push({
                            kind: "resource",
                            id: `${r.id}#${sec.id}`,
                            uri: `${r.uri}#${sec.id}`,
                            version: r.version || 1,
                            title: `${r.relativePath} › ${sec.heading}`,
                            project: r.project,
                            source: r.relativePath,
                            score: s,
                            reason: `resource:${r.relativePath}:L${sec.startLine}-L${sec.endLine}`,
                            l0: sec.l0,
                            l1: sec.l1,
                        });
                    }
                }
            }
            // Keep at most 2 highest-scoring sections per file to preserve diversity
            scored.sort((a, b) => b.score - a.score);
            const perFile = new Map();
            for (const c of scored) {
                const count = perFile.get(c.source) || 0;
                if (count >= 2) continue;
                perFile.set(c.source, count + 1);
                resCandidates.push(c);
            }
        }

        // 3. Local Skills pool (read-only metadata)
        let skillCandidates = [];
        if (includeSkills && effectiveQuery) {
            const skills = listLocalSkills({ customHome });
            const skillMin = Math.max(minScore, 0.28);
            for (const sk of skills) {
                const s = scoreLexical(qTokens, `${sk.name} ${sk.dirName}`, `${sk.l1} ${sk.l2}`);
                if (s >= skillMin) {
                    skillCandidates.push({
                        kind: "skill",
                        id: sk.id,
                        uri: `qlex://projects/${effectiveSyncId || "global"}/skills/${sk.dirName}`,
                        version: sk.hash,
                        title: sk.name,
                        project: effectiveProject || "",
                        source: sk.namespaces.join(","),
                        score: s,
                        reason: `skill:${sk.namespaces.join(",")}`,
                        l0: sk.l0,
                        l1: sk.l1,
                    });
                }
            }
            skillCandidates.sort((a, b) => b.score - a.score);
        }

        // Cross-turn deduplication for auto recalls (3-turn window per sessionId)
        const isAuto = mode === "auto";
        let skippedDuplicates = 0;
        let recentlyShown = new Set();
        if (isAuto && sessionId) {
            const dedupStore = loadDedupStore(p);
            const history = (dedupStore.sessions[sessionId] || []).slice(-3);
            for (const turn of history) {
                for (const key of turn.keys || []) recentlyShown.add(key);
            }
        }
        const dedupFilter = list => list.filter(item => {
            const key = `${item.uri}@v${item.version}`;
            if (isAuto && sessionId && recentlyShown.has(key)) {
                skippedDuplicates++;
                return false;
            }
            return true;
        });

        memCandidates = dedupFilter(memCandidates);
        resCandidates = dedupFilter(resCandidates);
        skillCandidates = dedupFilter(skillCandidates);

        // Quota selection with spillover redistribution
        const picked = [];
        const pickedUris = new Set();
        const take = (pool, count) => {
            let taken = 0;
            for (const c of pool) {
                if (taken >= count) break;
                if (pickedUris.has(c.uri)) continue;
                pickedUris.add(c.uri);
                picked.push({ ...c, renderLevel: level === "L0" ? "L0" : "L1" });
                taken++;
            }
            return taken;
        };

        take(memCandidates, memQuota);
        take(resCandidates, resQuota);
        take(skillCandidates, skillQuota);

        // Spillover: redistribute unused slots by highest score across remaining candidates
        if (picked.length < totalSlots) {
            const remaining = [...memCandidates, ...resCandidates, ...skillCandidates]
                .filter(c => !pickedUris.has(c.uri))
                .sort((a, b) => b.score - a.score);
            for (const c of remaining) {
                if (picked.length >= totalSlots) break;
                pickedUris.add(c.uri);
                picked.push({ ...c, renderLevel: level === "L0" ? "L0" : "L1" });
            }
        }

        picked.sort((a, b) => b.score - a.score);

        // Progressive budget degradation based on actual rendered injection text
        const degradations = [];
        const renderBlock = items => {
            if (!items.length) return "";
            const lines = [
                `<qlex_context trace="${traceId}"${effectiveProject ? ` project="${effectiveProject}"` : ""}>`,
                "以下为 QLEX 联合检索上下文（仅作参考；当前指令与当前代码优先）：",
                ...items.map(it => {
                    if (it.renderLevel === "URI") return `- [${it.kind}] ${it.uri} (${it.title})`;
                    if (it.renderLevel === "L0") return `- [${it.kind}] \`${it.uri}\` ${it.l0}`;
                    return `- [${it.kind}] \`${it.uri}\` **${it.title}** — ${it.l1}`;
                }),
                "</qlex_context>",
            ];
            return lines.join("\n");
        };

        let activeItems = [...picked];
        const cap = Math.max(80, Number(tokenBudget) || 1200);

        // Pass 1: degrade lowest-score L1 -> L0
        while (activeItems.length && estimateTokens(renderBlock(activeItems)) > cap) {
            const idx = activeItems.map((x, i) => [x, i]).reverse().find(([x]) => x.renderLevel === "L1")?.[1];
            if (idx === undefined) break;
            activeItems[idx].renderLevel = "L0";
            degradations.push({ uri: activeItems[idx].uri, from: "L1", to: "L0" });
        }
        // Pass 2: degrade lowest-score L0 -> URI
        while (activeItems.length && estimateTokens(renderBlock(activeItems)) > cap) {
            const idx = activeItems.map((x, i) => [x, i]).reverse().find(([x]) => x.renderLevel === "L0")?.[1];
            if (idx === undefined) break;
            activeItems[idx].renderLevel = "URI";
            degradations.push({ uri: activeItems[idx].uri, from: "L0", to: "URI" });
        }
        // Pass 3: drop lowest-score items until within budget
        while (activeItems.length && estimateTokens(renderBlock(activeItems)) > cap) {
            const dropped = activeItems.pop();
            degradations.push({ uri: dropped.uri, from: dropped.renderLevel, to: "dropped" });
        }

        const injectedContext = renderBlock(activeItems);
        const tokensUsed = injectedContext ? estimateTokens(injectedContext) : 0;

        // Update auto-recall dedup window (only for auto recalls with sessionId)
        if (isAuto && sessionId && activeItems.length) {
            try {
                const dedupStore = loadDedupStore(p);
                const list = dedupStore.sessions[sessionId] || [];
                list.push({ at: Date.now(), keys: activeItems.map(i => `${i.uri}@v${i.version}`) });
                dedupStore.sessions[sessionId] = list.slice(-6);
                // Cap total tracked sessions to 200
                const keys = Object.keys(dedupStore.sessions);
                if (keys.length > 200) {
                    for (const k of keys.slice(0, keys.length - 200)) delete dedupStore.sessions[k];
                }
                writeAtomic(contextPaths(p).dedupFile, JSON.stringify(dedupStore, null, 2) + "\n");
            } catch { /* non-fatal */ }
        }

        const bucketCounts = {
            memories: activeItems.filter(i => i.kind === "memory").length,
            resources: activeItems.filter(i => i.kind === "resource").length,
            skills: activeItems.filter(i => i.kind === "skill").length,
        };
        const latencyMs = Date.now() - startedAt;

        const traceRecord = {
            traceId,
            at: Date.now(),
            mode,
            source,
            project: effectiveProject || null,
            syncId: effectiveSyncId || null,
            selectedUris: activeItems.map(i => i.uri),
            bucketCounts,
            skippedDuplicates,
            degradations,
            tokensUsed,
            tokenBudget: cap,
            latencyMs,
            ...(recordQuery ? { query: scrub(query).slice(0, 200) } : {}),
        };
        appendTrace(p, traceRecord);

        return {
            traceId,
            mode,
            project: effectiveProject || null,
            syncId: effectiveSyncId || null,
            items: activeItems.map(({ kind, id, uri, version, title, project: prj, source: src, score, reason, renderLevel, l0, l1 }) => ({
                kind, id, uri, version, title, project: prj, source: src, score, reason, renderLevel, l0,
                ...(renderLevel === "L1" ? { l1 } : {}),
            })),
            bucketCounts,
            skippedDuplicates,
            degradations,
            tokensUsed,
            tokenBudget: cap,
            injectedContext,
            latencyMs,
        };
    }

    function readTraces({ limit = 20 } = {}) {
        const file = contextPaths().tracesFile;
        if (!fs.existsSync(file)) return [];
        return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-limit).map(line => {
            try { return JSON.parse(line); } catch { return null; }
        }).filter(Boolean).reverse();
    }

    return {
        resolveSyncId,
        indexProjectResources,
        listLocalSkills,
        saveSessionHandoff,
        browseProjectUri,
        assembleContext,
        readTraces,
    };
}

module.exports = {
    createProjectContextManager,
    resolveSyncId,
    splitMarkdownSections,
};
