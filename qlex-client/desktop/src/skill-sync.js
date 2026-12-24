"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { homedir } = require("node:os");
const { createHash, randomUUID } = require("node:crypto");

const roots = {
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
const namespaceLabels = {
    agents: "Agents",
    codex: "Codex",
    claude: "Claude",
    hermes: "Hermes",
    antigravity: "Antigravity",
    dsh: "DSH",
    workbuddy: "WorkBuddy",
    zcode: "ZCode",
    t3code: "T3 Code",
};
const preferredOrder = ["codex", "claude", "agents", "antigravity", "hermes", "dsh", "workbuddy", "t3code", "zcode"];

const itemLimit = 512;
const fileLimit = 2048;
const sizeLimit = 100 * 1024 * 1024; // 100 MB per skill (supports rich asset & template skills)
const singleFileLimit = 32 * 1024 * 1024; // 32 MB single-file ceiling
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const extension = /\.(?:md|mdx|txt|json|jsonl|yaml|yml|toml|css|scss|less|html|htm|js|mjs|cjs|jsx|ts|tsx|py|sh|bash|zsh|ps1|rb|pl|go|rs|svg|png|webp|gif|jpe?g|ico|woff2?|ttf|otf|pdf|csv|tsv|xml|sql|template|lock|ini|cfg|conf|drawio|pptx|docx|xlsx)$/i;
const extensionlessSafe = /^(?:LICENSE|README|CHANGELOG|NOTICE|AUTHORS|COPYING|Makefile|Dockerfile)$/i;
const ignoredJunk = /^(?:\.DS_Store|Thumbs\.db|Desktop\.ini|__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.gitignore|\.gitkeep|\._.*|.*\.pyc|.*\.pyo)$/i;
const ignoredHeavyDirs = /^(?:node_modules|\.venv|venv|\.git|\.hg|\.svn|\.next|\.nuxt|\.cache|\.turbo|coverage|\.parcel-cache|\.vite|\.tox)$/i;
const sensitive = /^(?:\.env|.*[._-](?:credential|credentials|secret|secrets|private-key|auth-token)|credential|credentials|secret|secrets|id_rsa|id_ed25519|auth|tokens?|keychain)(?:\..*)?$/i;

function safeFile(relative) {
    if (typeof relative !== "string") return false;
    const parts = relative.split("/");
    const leaf = parts[parts.length - 1];
    return parts.length <= 10 && parts.every(part => idPattern.test(part) && !sensitive.test(part) &&
        !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) && !part.endsWith(".")) &&
        (extension.test(leaf) || extensionlessSafe.test(leaf));
}

function subdirectories(folder) {
    try {
        return fs.readdirSync(folder, { withFileTypes: true });
    } catch {
        return [];
    }
}

function rootAt(home, namespace, create = false) {
    if (!Object.hasOwn(roots, namespace)) return;
    let current = fs.realpathSync(home);
    for (const segment of roots[namespace].split("/")) {
        current = path.join(current, segment);
        if (create) {
            try {
                fs.mkdirSync(current, { mode: 0o700 });
            } catch (error) {
                if (error.code !== "EEXIST") throw error;
            }
        }
        try {
            if (!fs.lstatSync(current).isDirectory()) return;
        } catch {
            return;
        }
    }
    return current;
}

function digest(files) {
    const ordered = [...files].sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
    const hasher = createHash("sha256");
    hasher.update("[");
    for (let i = 0; i < ordered.length; i++) {
        if (i > 0) hasher.update(",");
        hasher.update(`[${JSON.stringify(ordered[i].path)},"${ordered[i].data}"]`);
    }
    hasher.update("]");
    return hasher.digest("hex");
}

const yieldEventLoop = () => new Promise(resolve => setImmediate(resolve));
const inspectCache = new Map();
const INSPECT_CACHE_MAX = 2400;

function invalidateInspectCache(folder) {
    if (!folder) {
        inspectCache.clear();
        return;
    }
    inspectCache.delete(folder);
}

function inspectDetailed(folder, { includeData = true } = {}) {
    let folderStat;
    try {
        folderStat = fs.lstatSync(folder);
    } catch (error) {
        return { ok: false, errorCode: "unreadable", detail: error?.message || "无法读取目录" };
    }
    if (!folderStat.isDirectory()) return { ok: false, errorCode: "not-directory", detail: "不是有效目录" };
    const entriesMeta = [];
    let bytes = 0;
    let complete = true;
    let latestMtime = folderStat.mtimeMs || 0;
    let failReason = null;

    function scan(directory, prefix) {
        for (const entry of subdirectories(directory)) {
            if (ignoredJunk.test(entry.name)) continue;
            if (entry.isDirectory() && ignoredHeavyDirs.test(entry.name)) continue;
            const relative = prefix + entry.name;
            const target = path.join(directory, entry.name);
            if (!idPattern.test(entry.name) || sensitive.test(entry.name)) {
                complete = false;
                continue;
            }
            if (entry.isDirectory() && relative.split("/").length < 10) {
                if (!scan(target, relative + "/")) return false;
            } else if (entry.isFile() && safeFile(relative)) {
                let stat;
                try {
                    stat = fs.lstatSync(target);
                } catch (error) {
                    failReason = { errorCode: "unreadable", detail: `${relative}: ${error?.message || "无读取权限"}`, bytes, fileCount: entriesMeta.length };
                    return false;
                }
                if (!stat.isFile()) continue;
                if (stat.size > singleFileLimit) {
                    failReason = {
                        errorCode: "single-file-limit",
                        detail: `单文件 ${relative} (${(stat.size / (1024 * 1024)).toFixed(1)} MB) 超过 ${(singleFileLimit / (1024 * 1024)).toFixed(0)} MB 上限`,
                        bytes: bytes + stat.size,
                        fileCount: entriesMeta.length + 1,
                    };
                    return false;
                }
                if (bytes + stat.size > sizeLimit) {
                    failReason = {
                        errorCode: "size-limit",
                        detail: `总体积超过 ${(sizeLimit / (1024 * 1024)).toFixed(0)} MB 上限（扫描到 ${relative} 时已达 ${((bytes + stat.size) / (1024 * 1024)).toFixed(1)} MB）`,
                        bytes: bytes + stat.size,
                        fileCount: entriesMeta.length + 1,
                    };
                    return false;
                }
                if (entriesMeta.length >= fileLimit) {
                    failReason = {
                        errorCode: "file-limit",
                        detail: `文件数量超过 ${fileLimit} 上限`,
                        bytes,
                        fileCount: entriesMeta.length + 1,
                    };
                    return false;
                }
                if (stat.mtimeMs > latestMtime) latestMtime = stat.mtimeMs;
                bytes += stat.size;
                entriesMeta.push({ path: relative, fullPath: target, size: stat.size, mtimeMs: stat.mtimeMs, executable: Boolean(stat.mode & 0o100) });
            } else {
                complete = false;
            }
        }
        return true;
    }

    if (!scan(folder, "")) {
        inspectCache.delete(folder);
        return { ok: false, ...(failReason || { errorCode: "unreadable", detail: "扫描失败" }) };
    }
    if (!entriesMeta.some(file => file.path === "SKILL.md")) {
        inspectCache.delete(folder);
        return { ok: false, errorCode: "missing-skill-md", detail: "缺少必需的 SKILL.md 描述文件", bytes, fileCount: entriesMeta.length };
    }

    entriesMeta.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
    const statSig = `${complete ? 1 : 0}|${entriesMeta.length}|${bytes}|${entriesMeta.map(m => `${m.path}:${m.size}:${Math.trunc(m.mtimeMs)}:${m.executable ? 1 : 0}`).join("|")}`;
    if (!includeData) {
        const cached = inspectCache.get(folder);
        if (cached && cached.statSig === statSig) {
            return { ok: true, pkg: cached.pkg };
        }
    }

    const hasher = createHash("sha256");
    hasher.update("[");
    const files = includeData ? [] : null;
    let actualBytes = 0;

    for (let i = 0; i < entriesMeta.length; i++) {
        const meta = entriesMeta[i];
        let raw;
        try {
            raw = fs.readFileSync(meta.fullPath);
        } catch (error) {
            inspectCache.delete(folder);
            return { ok: false, errorCode: "unreadable", detail: `${meta.path}: ${error?.message || "读取失败"}`, bytes: actualBytes, fileCount: entriesMeta.length };
        }
        actualBytes += raw.length;
        if (actualBytes > sizeLimit) {
            inspectCache.delete(folder);
            return { ok: false, errorCode: "size-limit", detail: `总体积超过 ${(sizeLimit / (1024 * 1024)).toFixed(0)} MB 上限`, bytes: actualBytes, fileCount: entriesMeta.length };
        }
        const b64 = raw.toString("base64");
        if (i > 0) hasher.update(",");
        hasher.update(`[${JSON.stringify(meta.path)},"${b64}"]`);
        if (files) {
            files.push({ path: meta.path, data: b64, executable: meta.executable });
        }
    }
    hasher.update("]");
    const hash = hasher.digest("hex");

    const fileList = entriesMeta.map(m => ({ path: m.path, fullPath: m.fullPath, executable: m.executable, size: m.size }));
    const metaPkg = {
        hash,
        files: [],
        fileList,
        filesCount: entriesMeta.length,
        complete,
        mtimeMs: latestMtime,
        bytes: actualBytes,
        sourceFolder: folder,
    };
    if (inspectCache.size >= INSPECT_CACHE_MAX) {
        const oldestKey = inspectCache.keys().next().value;
        if (oldestKey !== undefined) inspectCache.delete(oldestKey);
    }
    inspectCache.set(folder, { statSig, pkg: metaPkg });

    return {
        ok: true,
        pkg: includeData ? { ...metaPkg, files: files || [] } : metaPkg,
    };
}

function inspect(folder, options) {
    const res = inspectDetailed(folder, options);
    return res.ok ? res.pkg : undefined;
}

function packageFiles(pkg) {
    if (!pkg || !hashPattern.test(pkg.hash) || !Array.isArray(pkg.files) || pkg.files.length > fileLimit) return;
    const result = [];
    const names = new Set();
    let bytes = 0;
    for (const file of pkg.files) {
        if (!file || !safeFile(file.path) || typeof file.data !== "string" || typeof file.executable !== "boolean" ||
            file.data.length > Math.ceil(singleFileLimit / 3) * 4 || names.has(file.path.toLowerCase())) return;
        const data = Buffer.from(file.data, "base64");
        bytes += data.length;
        if (bytes > sizeLimit || data.toString("base64") !== file.data) return;
        names.add(file.path.toLowerCase());
        result.push({ ...file, data });
    }
    if (!pkg.files.some(file => file.path === "SKILL.md") || pkg.hash !== digest(pkg.files)) return;
    return result;
}

function backupStamp() {
    const d = new Date();
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}${String(d.getSeconds()).padStart(2, "0")}`;
}

function chooseRecommendedVariant(variants) {
    const DAY_MS = 24 * 60 * 60 * 1000;
    return [...variants].sort((a, b) => {
        const diffMs = (b.mtimeMs || 0) - (a.mtimeMs || 0);
        // Only treat mtime as decisive when modified on a clearly newer day (>24h apart);
        // within the same day, a copied older folder often has a slightly later mtime, so prefer richer files/bytes.
        if (Math.abs(diffMs) > DAY_MS) return diffMs;
        if ((b.filesCount || 0) !== (a.filesCount || 0)) return (b.filesCount || 0) - (a.filesCount || 0);
        if ((b.bytes || 0) !== (a.bytes || 0)) return (b.bytes || 0) - (a.bytes || 0);
        if (Math.abs(diffMs) > 5000) return diffMs;
        return preferredOrder.indexOf(a.ns) - preferredOrder.indexOf(b.ns);
    })[0];
}

function isHermesCategoryDir(folder) {
    try {
        if (fs.existsSync(path.join(folder, "SKILL.md"))) return false;
        if (fs.existsSync(path.join(folder, "DESCRIPTION.md"))) return true;
        for (const child of subdirectories(folder)) {
            if (child.isDirectory() && fs.existsSync(path.join(folder, child.name, "SKILL.md"))) {
                return true;
            }
        }
    } catch { /* ignore */ }
    return false;
}

function readHermesOriginMarkers(home) {
    const bundledNames = new Set();
    const bundledCategorySkills = new Set();
    const webuiManagedNames = new Set();
    const hubInstalledNames = new Set();
    const categoryDirs = new Set();

    const hermesRoot = rootAt(home, "hermes");
    if (!hermesRoot) {
        return { bundledNames, bundledCategorySkills, bundledNestedList: [], webuiManagedNames, hubInstalledNames, categoryDirs };
    }

    // 1. Official Hermes bundled skills manifest (.bundled_manifest: "<name>:<md5>")
    try {
        const raw = fs.readFileSync(path.join(hermesRoot, ".bundled_manifest"), "utf8");
        for (const line of raw.split(/\r?\n/)) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith("#")) continue;
            const name = trimmed.split(":")[0].trim();
            if (idPattern.test(name)) bundledNames.add(name);
        }
    } catch { /* No bundled manifest */ }

    // 2. Hermes Web UI / Studio managed skills (.webui-managed-skills.json)
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(hermesRoot, ".webui-managed-skills.json"), "utf8"));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            for (const [name, meta] of Object.entries(parsed)) {
                if (idPattern.test(name) && meta && typeof meta === "object") {
                    webuiManagedNames.add(name);
                }
            }
        }
    } catch { /* No webui manifest */ }

    // 3. Hermes Hub installed skills (.hub/lock.json)
    try {
        const lock = JSON.parse(fs.readFileSync(path.join(hermesRoot, ".hub", "lock.json"), "utf8"));
        const entries = Array.isArray(lock?.skills) ? lock.skills
            : Array.isArray(lock) ? lock
            : lock?.skills && typeof lock.skills === "object" ? Object.keys(lock.skills)
            : lock && typeof lock === "object" ? Object.keys(lock) : [];
        for (const item of entries) {
            const name = typeof item === "string" ? item : (item?.name || item?.slug || item?.id || "");
            if (idPattern.test(name)) hubInstalledNames.add(name);
        }
    } catch { /* No hub lock */ }

    // 4. Hermes official category container directories (e.g. creative/, apple/, devops/, github/)
    const bundledNestedList = [];
    for (const entry of subdirectories(hermesRoot)) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
        const full = path.join(hermesRoot, entry.name);
        if (isHermesCategoryDir(full)) {
            categoryDirs.add(entry.name);
            for (const child of subdirectories(full)) {
                if (child.isDirectory() && idPattern.test(child.name) && fs.existsSync(path.join(full, child.name, "SKILL.md"))) {
                    bundledCategorySkills.add(child.name);
                    bundledNestedList.push({ name: child.name, category: entry.name });
                }
            }
        }
    }

    return { bundledNames, bundledCategorySkills, bundledNestedList, webuiManagedNames, hubInstalledNames, categoryDirs };
}

function normalizePolicy(raw) {
    const input = raw && typeof raw === "object" ? raw : {};
    const excludedSkills = Array.isArray(input.excludedSkills)
        ? [...new Set(input.excludedSkills.filter(n => typeof n === "string" && idPattern.test(n.trim())).map(n => n.trim()))]
        : [];
    return {
        excludeHermesBundled: typeof input.excludeHermesBundled === "boolean" ? input.excludeHermesBundled : true,
        excludeHermesWebui: typeof input.excludeHermesWebui === "boolean" ? input.excludeHermesWebui : true,
        excludedSkills,
    };
}

function classifySkill(name, markers, policy) {
    let origin = "user";
    let originLabel = "用户安装";
    if (markers.webuiManagedNames.has(name)) {
        origin = "hermes-webui";
        originLabel = "WebUI 托管";
    } else if (markers.bundledNames.has(name) || markers.bundledCategorySkills.has(name)) {
        origin = "hermes-bundled";
        originLabel = "Hermes 内置";
    } else if (markers.hubInstalledNames.has(name)) {
        origin = "hermes-hub";
        originLabel = "Hub 安装";
    }
    const manualExcluded = policy.excludedSkills.includes(name);
    const autoExcluded = (origin === "hermes-bundled" && policy.excludeHermesBundled)
        || (origin === "hermes-webui" && policy.excludeHermesWebui);
    const excluded = manualExcluded || autoExcluded;
    const excludeReason = manualExcluded
        ? "已手动排除同步"
        : origin === "hermes-bundled" && policy.excludeHermesBundled
            ? "Hermes 自带内置技能（规则跳过）"
            : origin === "hermes-webui" && policy.excludeHermesWebui
                ? "Hermes WebUI 托管技能（规则跳过）"
                : "";
    return { origin, originLabel, manualExcluded, autoExcluded, excluded, excludeReason };
}

function createSkillSync(dataDir, home = homedir(), options = {}) {
    const getPolicy = typeof options?.getPolicy === "function" ? options.getPolicy : () => null;
    const resolvePolicy = (override) => normalizePolicy(override ?? getPolicy());
    const recordPath = path.join(dataDir, "skill-sync.json");
    const backupRoot = path.join(home, ".qlex-skill-backups");
    const records = new Map();
    try {
        for (const [key, hash] of Object.entries(JSON.parse(fs.readFileSync(recordPath, "utf8")))) {
            if (hashPattern.test(hash)) records.set(key, hash);
        }
    } catch { /* First run. */ }

    let state = {
        phase: "idle",
        count: 0,
        remotePulled: 0,
        remotePushed: 0,
        remotePeer: "",
        remoteConflicts: 0,
        remoteConflictDetails: [],
        localSynced: 0,
        conflicts: 0,
        conflictDetails: [],
        anomalies: [],
        lastErrors: [],
        backupRoot,
        lastBackupDir: "",
        time: 0,
        localTime: 0,
        namespaces: {},
        uniqueSkills: 0,
        missingLinks: 0,
        skillsPreview: [],
        skillsCatalog: [],
        originCounts: {
            total: 0,
            syncable: 0,
            user: 0,
            hermesBundled: 0,
            hermesWebui: 0,
            hermesHub: 0,
            excluded: 0,
            manualExcluded: 0,
            autoExcluded: 0,
            bundledManifestCount: 0,
            webuiManifestCount: 0,
            hermesCategoryCount: 0,
        },
        policy: normalizePolicy(),
    };
    let running;

    function read(namespace, name, options = {}) {
        if (typeof name !== "string" || !idPattern.test(name)) return;
        const root = rootAt(home, namespace);
        if (!root) return;
        try {
            return inspect(path.join(root, name), options);
        } catch {
            return;
        }
    }

    function readDetailed(namespace, name, options = {}) {
        if (typeof name !== "string" || !idPattern.test(name)) return { ok: false, errorCode: "invalid-name", detail: "技能名称不合法" };
        const root = rootAt(home, namespace);
        if (!root) return { ok: false, errorCode: "missing-root", detail: "技能目录不存在" };
        try {
            return inspectDetailed(path.join(root, name), options);
        } catch (error) {
            return { ok: false, errorCode: "unreadable", detail: error?.message || "无法读取技能目录" };
        }
    }

    function hasUnapprovedDraft(folder) {
    try {
        return fs.existsSync(path.join(folder, ".qlex-draft-pending"));
    } catch {
        return false;
    }
}

function catalog(policyOverride) {
        const policy = resolvePolicy(policyOverride);
        const markers = readHermesOriginMarkers(home);
        const items = [];
        for (const namespace of Object.keys(roots)) {
            const root = rootAt(home, namespace);
            if (!root) continue;
            const entries = subdirectories(root).sort((a, b) => a.name.localeCompare(b.name));
            for (const entry of entries) {
                if (items.length >= itemLimit) return items;
                if (!entry.isDirectory()) continue;
                if (namespace === "hermes" && markers.categoryDirs.has(entry.name)) continue;
                if (hasUnapprovedDraft(path.join(root, entry.name))) continue;
                if (classifySkill(entry.name, markers, policy).excluded) continue;
                const skill = read(namespace, entry.name, { includeData: false });
                if (skill) {
                    items.push({
                        namespace,
                        name: entry.name,
                        hash: skill.hash,
                        bytes: skill.bytes,
                        mtimeMs: skill.mtimeMs,
                        filesCount: skill.filesCount ?? skill.files.length,
                    });
                }
            }
        }
        return items;
    }

    function canonicalCatalog(enabledNamespaces = Object.keys(roots), policyOverride) {
        const policy = resolvePolicy(policyOverride);
        const markers = readHermesOriginMarkers(home);
        const selected = enabledNamespaces.filter(ns => Object.hasOwn(roots, ns));
        const targetList = selected.length ? selected : Object.keys(roots);
        const grouped = new Map();
        for (const namespace of targetList) {
            const root = rootAt(home, namespace);
            if (!root) continue;
            for (const entry of subdirectories(root)) {
                if (!entry.isDirectory() || !idPattern.test(entry.name)) continue;
                if (namespace === "hermes" && markers.categoryDirs.has(entry.name)) continue;
                if (hasUnapprovedDraft(path.join(root, entry.name))) continue;
                const cls = classifySkill(entry.name, markers, policy);
                if (cls.excluded) continue;
                const skill = read(namespace, entry.name, { includeData: false });
                if (!skill) continue;
                if (!grouped.has(entry.name)) grouped.set(entry.name, []);
                grouped.get(entry.name).push({
                    ns: namespace,
                    namespace,
                    name: entry.name,
                    hash: skill.hash,
                    bytes: skill.bytes,
                    mtimeMs: skill.mtimeMs,
                    filesCount: skill.filesCount ?? skill.files.length,
                    origin: cls.origin,
                    originLabel: cls.originLabel,
                });
            }
        }
        const canonical = [];
        for (const [name, variants] of grouped.entries()) {
            const best = chooseRecommendedVariant(variants);
            if (!best) continue;
            canonical.push({
                name,
                namespace: best.ns,
                hash: best.hash,
                bytes: best.bytes,
                mtimeMs: best.mtimeMs,
                filesCount: best.filesCount,
                origin: best.origin,
                originLabel: best.originLabel,
            });
        }
        canonical.sort((a, b) => a.name.localeCompare(b.name));
        return canonical.slice(0, itemLimit);
    }

    function getCatalogDigest(enabledNamespaces, policyOverride) {
        const list = canonicalCatalog(enabledNamespaces, policyOverride);
        return createHash("sha256").update(JSON.stringify(list.map(x => [x.name, x.hash]))).digest("hex").slice(0, 16);
    }

    function fanOutSkillLocally(name, sourceNs, enabledNamespaces = Object.keys(roots), { force = false, backupSessionDir = "" } = {}) {
        const selected = enabledNamespaces.filter(ns => Object.hasOwn(roots, ns));
        const targets = selected.length ? selected : Object.keys(roots);
        const pkg = read(sourceNs, name, { includeData: false });
        if (!pkg) return { installed: 0, conflicts: 0 };
        const srcKey = `local:${sourceNs}:${name}`;
        if (records.get(srcKey) !== pkg.hash) {
            try { saveRecord(srcKey, pkg.hash); } catch { /* ignore */ }
        }
        let installed = 0;
        let conflicts = 0;
        for (const targetNs of targets) {
            if (targetNs === sourceNs) continue;
            const current = read(targetNs, name, { includeData: false });
            if (current?.hash === pkg.hash) {
                const tgtKey = `local:${targetNs}:${name}`;
                if (records.get(tgtKey) !== pkg.hash) {
                    try { saveRecord(tgtKey, pkg.hash); } catch { /* ignore */ }
                }
                continue;
            }
            const outcome = install({ namespace: targetNs, name, hash: pkg.hash }, pkg, "local", { force, backupSessionDir });
            if (outcome === "installed") installed++;
            else if (outcome === "conflict") conflicts++;
        }
        return { installed, conflicts };
    }

    function receiveRemoteSkill({ name, namespace, hash, pkg, force = false, peerName = "endpoint", enabledNamespaces = Object.keys(roots), policyOverride } = {}) {
        if (typeof name !== "string" || !idPattern.test(name) || !hashPattern.test(hash)) {
            return { ok: false, outcome: "skipped", reason: "invalid-skill-id" };
        }
        const policy = resolvePolicy(policyOverride);
        const markers = readHermesOriginMarkers(home);
        if (classifySkill(name, markers, policy).excluded) {
            return { ok: false, outcome: "skipped", reason: "excluded-by-center-policy" };
        }
        const selected = enabledNamespaces.filter(ns => Object.hasOwn(roots, ns));
        const targets = selected.length ? selected : Object.keys(roots);
        const targetNs = Object.hasOwn(roots, namespace) && targets.includes(namespace)
            ? namespace
            : (preferredOrder.find(ns => targets.includes(ns) && rootAt(home, ns)) || targets[0] || "codex");

        const existingCanonical = canonicalCatalog(targets, policy).find(x => x.name === name);
        if (existingCanonical?.hash === hash) {
            try { saveRecord(`center:${name}`, hash); } catch { /* ignore */ }
            return { ok: true, outcome: "same", hash, namespace: existingCanonical.namespace };
        }
        const baseline = records.get(`center:${name}`);
        const allowOverwrite = Boolean(force) || !existingCanonical || existingCanonical.hash === baseline;
        if (!allowOverwrite) {
            return { ok: true, outcome: "conflict", hash: existingCanonical.hash, namespace: existingCanonical.namespace };
        }

        const backupSessionDir = existingCanonical ? path.join(backupRoot, backupStamp()) : "";
        const outcome = install({ namespace: targetNs, name, hash }, pkg, `peer:${peerName}`, { force: true, backupSessionDir });
        if (outcome === "installed" || outcome === "same") {
            try { saveRecord(`center:${name}`, hash); } catch { /* ignore */ }
            fanOutSkillLocally(name, targetNs, targets, { force: true, backupSessionDir });
            scanLocal(targets, policy);
            state = { ...state, time: Date.now(), localTime: Date.now() };
            return { ok: true, outcome, hash, namespace: targetNs };
        }
        return { ok: false, outcome, hash };
    }

    let recordsDirty = false;
    function flushRecords() {
        if (!recordsDirty) return;
        fs.mkdirSync(path.dirname(recordPath), { recursive: true, mode: 0o700 });
        const next = Object.fromEntries(records);
        const temporary = recordPath + "." + randomUUID() + ".tmp";
        try {
            fs.writeFileSync(temporary, JSON.stringify(next), { flag: "wx", mode: 0o600 });
            fs.renameSync(temporary, recordPath);
            recordsDirty = false;
        } finally {
            fs.rmSync(temporary, { force: true });
        }
    }

    function setRecordMemory(key, hash) {
        if (records.get(key) === hash) return false;
        records.set(key, hash);
        recordsDirty = true;
        return true;
    }

    function saveRecord(key, hash) {
        fs.mkdirSync(path.dirname(recordPath), { recursive: true, mode: 0o700 });
        const next = Object.fromEntries(records);
        next[key] = hash;
        const temporary = recordPath + "." + randomUUID() + ".tmp";
        try {
            fs.writeFileSync(temporary, JSON.stringify(next), { flag: "wx", mode: 0o600 });
            fs.renameSync(temporary, recordPath);
            records.set(key, hash);
            recordsDirty = false;
        } finally {
            fs.rmSync(temporary, { force: true });
        }
    }

    function install(item, pkg, peer, { force = false, backupSessionDir = "" } = {}) {
        const useDiskCopy = Boolean(pkg && !pkg.files?.length && Array.isArray(pkg.fileList) && pkg.fileList.length && pkg.hash === item.hash);
        const files = useDiskCopy ? null : packageFiles(pkg);
        if (!useDiskCopy && (!files || pkg.hash !== item.hash)) return "skipped";
        const root = rootAt(home, item.namespace, true);
        if (!root) return "conflict";
        const target = path.join(root, item.name);
        const key = peer + ":" + item.namespace + ":" + item.name;
        let existed = false;
        try {
            fs.lstatSync(target);
            existed = true;
        } catch (error) {
            if (error.code !== "ENOENT") throw error;
        }
        if (existed) {
            const current = read(item.namespace, item.name, { includeData: false });
            if (current?.hash === item.hash) {
                if (records.get(key) !== item.hash) {
                    try { saveRecord(key, item.hash); } catch { /* ignore */ }
                }
                return "same";
            }
            if (!force) {
                if (!current || current.hash !== records.get(key)) return "conflict";
                if (!current.complete) return "conflict";
            } else if (backupSessionDir) {
                const archiveDest = path.join(backupSessionDir, item.namespace, item.name);
                fs.mkdirSync(path.dirname(archiveDest), { recursive: true, mode: 0o755 });
                fs.cpSync(target, archiveDest, { recursive: true, force: true });
            }
        }
        const temporary = fs.mkdtempSync(path.join(root, ".qlex-skill-"));
        let backup;
        try {
            if (useDiskCopy) {
                for (const file of pkg.fileList) {
                    if (!safeFile(file.path)) continue;
                    const destination = path.join(temporary, ...file.path.split("/"));
                    fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
                    fs.copyFileSync(file.fullPath, destination);
                    try { fs.chmodSync(destination, file.executable ? 0o700 : 0o600); } catch { /* ignore on Windows */ }
                }
            } else {
                for (const file of files) {
                    const destination = path.join(temporary, ...file.path.split("/"));
                    fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
                    fs.writeFileSync(destination, file.data, { flag: "wx", mode: file.executable ? 0o700 : 0o600 });
                }
            }
            if (existed) {
                if (!force && read(item.namespace, item.name, { includeData: false })?.hash !== records.get(key)) return "conflict";
                backup = path.join(root, ".qlex-backup-" + randomUUID());
                fs.renameSync(target, backup);
            }
            try {
                fs.renameSync(temporary, target);
                invalidateInspectCache(target);
            } catch (error) {
                if (backup) fs.renameSync(backup, target);
                invalidateInspectCache(target);
                throw error;
            }
            try {
                saveRecord(key, item.hash);
            } catch (error) {
                fs.rmSync(target, { recursive: true, force: true });
                if (backup) fs.renameSync(backup, target);
                invalidateInspectCache(target);
                throw error;
            }
            if (backup) fs.rmSync(backup, { recursive: true, force: true });
            return "installed";
        } finally {
            fs.rmSync(temporary, { recursive: true, force: true });
        }
    }

    function finalizeScanState({ namespaces, bySkill, anomalies, markers, policy, targetList }) {
        // Include Hermes official category-nested bundled skills in read-only catalog visibility
        // so users can clearly inspect Hermes built-in skills vs user-installed skills.
        if (targetList.includes("hermes") && Array.isArray(markers.bundledNestedList)) {
            for (const nested of markers.bundledNestedList) {
                if (bySkill.has(nested.name)) continue;
                const cls = classifySkill(nested.name, markers, policy);
                bySkill.set(nested.name, {
                    name: nested.name,
                    namespaces: ["hermes"],
                    variants: [],
                    mtimeMs: 0,
                    nestedCategory: nested.category,
                    ...cls,
                    autoExcluded: true,
                    excluded: true,
                    excludeReason: `Hermes 自带内置技能（分类：${nested.category}/）`,
                });
            }
        }

        let missingLinks = 0;
        const conflictDetails = [];
        const originCounts = {
            total: bySkill.size,
            syncable: 0,
            user: 0,
            hermesBundled: 0,
            hermesWebui: 0,
            hermesHub: 0,
            excluded: 0,
            manualExcluded: 0,
            autoExcluded: 0,
            bundledManifestCount: Math.max(markers.bundledNames.size, markers.bundledCategorySkills.size),
            webuiManifestCount: markers.webuiManagedNames.size,
            hermesCategoryCount: markers.categoryDirs.size,
        };

        const catalogList = [...bySkill.values()]
            .map(item => {
                if (item.origin === "hermes-bundled") originCounts.hermesBundled++;
                else if (item.origin === "hermes-webui") originCounts.hermesWebui++;
                else if (item.origin === "hermes-hub") originCounts.hermesHub++;
                else originCounts.user++;

                if (item.excluded) {
                    originCounts.excluded++;
                    if (item.manualExcluded) originCounts.manualExcluded++;
                    else originCounts.autoExcluded++;
                    return {
                        name: item.name,
                        namespaces: item.namespaces,
                        missing: [],
                        mtimeMs: item.mtimeMs,
                        hasConflict: false,
                        origin: item.origin,
                        originLabel: item.originLabel,
                        nestedCategory: item.nestedCategory || "",
                        excluded: true,
                        manualExcluded: item.manualExcluded,
                        autoExcluded: item.autoExcluded,
                        excludeReason: item.excludeReason,
                    };
                }

                originCounts.syncable++;
                const missing = targetList.filter(ns => !item.namespaces.includes(ns));
                missingLinks += missing.length;
                const uniqueHashes = new Set(item.variants.map(v => v.hash));
                const hasConflict = uniqueHashes.size > 1;
                if (hasConflict) {
                    const recommended = chooseRecommendedVariant(item.variants);
                    const sortedVars = item.variants
                        .map(v => ({ ...v, recommended: v.ns === recommended?.ns }))
                        .sort((a, b) => Number(b.recommended) - Number(a.recommended) || (b.mtimeMs - a.mtimeMs));
                    const fileCounts = sortedVars.map(v => v.filesCount);
                    const byteCounts = sortedVars.map(v => v.bytes);
                    const minF = Math.min(...fileCounts), maxF = Math.max(...fileCounts);
                    const diffBytes = Math.max(...byteCounts) - Math.min(...byteCounts);
                    const diffHint = maxF !== minF
                        ? `文件数差异 ${minF}↔${maxF} · 体积差 ${(diffBytes / 1024).toFixed(1)} KB`
                        : diffBytes > 0
                            ? `同为 ${maxF} 文件 · 内容体积差 ${(diffBytes / 1024).toFixed(1)} KB`
                            : `同为 ${maxF} 文件 · 内容哈希不同`;
                    conflictDetails.push({
                        name: item.name,
                        origin: item.origin,
                        originLabel: item.originLabel,
                        recommendedNs: recommended?.ns || sortedVars[0]?.ns,
                        diffHint,
                        variants: sortedVars,
                    });
                }
                return {
                    name: item.name,
                    namespaces: item.namespaces,
                    missing,
                    mtimeMs: item.mtimeMs,
                    hasConflict,
                    origin: item.origin,
                    originLabel: item.originLabel,
                    excluded: false,
                    manualExcluded: false,
                    autoExcluded: false,
                    excludeReason: "",
                };
            })
            .sort((a, b) =>
                Number(b.hasConflict) - Number(a.hasConflict) ||
                Number(a.excluded) - Number(b.excluded) ||
                b.missing.length - a.missing.length ||
                a.name.localeCompare(b.name)
            );

        conflictDetails.sort((a, b) => a.name.localeCompare(b.name));
        anomalies.sort((a, b) => Number(b.fixable) - Number(a.fixable) || a.name.localeCompare(b.name));

        const localConflictNames = new Set(conflictDetails.map(c => c.name));
        const activeRemoteConflicts = (state.remoteConflictDetails || []).filter(rc => {
            if (classifySkill(rc.name, markers, policy).excluded) return false;
            const localRec = bySkill.get(rc.name);
            const localBest = localRec?.variants?.length ? chooseRecommendedVariant(localRec.variants) : null;
            if (localBest && localBest.hash === rc.centerHash) return false;
            return !localConflictNames.has(rc.name);
        });
        const mergedConflicts = [...conflictDetails, ...activeRemoteConflicts].sort((a, b) => a.name.localeCompare(b.name));
        const mergedConflictCount = Math.max(mergedConflicts.length, activeRemoteConflicts.length);

        state = {
            ...state,
            namespaces,
            uniqueSkills: originCounts.syncable,
            totalDiscoveredSkills: bySkill.size,
            missingLinks,
            remoteConflicts: activeRemoteConflicts.length,
            remoteConflictDetails: activeRemoteConflicts,
            conflicts: mergedConflictCount,
            conflictDetails: mergedConflicts,
            anomalies: anomalies.slice(0, 40),
            phase: mergedConflictCount > 0 ? "conflict" : (state.phase === "conflict" ? "ready" : state.phase),
            skillsPreview: catalogList.filter(s => !s.excluded).slice(0, 60),
            skillsCatalog: catalogList.slice(0, 300),
            originCounts,
            policy,
        };
        return state;
    }

    function inspectScanEntry({ ns, root, entry, targetList, markers, policy, bySkill, anomalies }) {
        const skillPath = path.join(root, entry.name);
        if (entry.name.startsWith(".qlex-skill-") || entry.name.startsWith(".qlex-backup-")) {
            if (targetList.includes(ns)) {
                anomalies.push({
                    type: "stale-temp",
                    severity: "warn",
                    name: entry.name,
                    ns,
                    label: namespaceLabels[ns],
                    path: skillPath,
                    reason: "检测到上次同步中断残留的临时目录",
                    suggestion: "可一键安全清理",
                    fixable: true,
                });
            }
            return 0;
        }
        if (entry.isSymbolicLink()) {
            let targetOk = false;
            try { targetOk = fs.statSync(skillPath).isDirectory(); } catch { targetOk = false; }
            if (!targetOk && targetList.includes(ns)) {
                anomalies.push({
                    type: "broken-symlink",
                    severity: "error",
                    name: entry.name,
                    ns,
                    label: namespaceLabels[ns],
                    path: skillPath,
                    reason: "技能软链接目标已失效或被删除",
                    suggestion: "清理无效软链接后重新同步",
                    fixable: true,
                });
            }
            return 0;
        }
        if (!entry.isDirectory()) return 0;
        if (ns === "hermes" && markers.categoryDirs.has(entry.name)) return 0;
        if (!idPattern.test(entry.name)) {
            if (!entry.name.startsWith(".") && targetList.includes(ns)) {
                anomalies.push({
                    type: "invalid-name",
                    severity: "warn",
                    name: entry.name,
                    ns,
                    label: namespaceLabels[ns],
                    path: skillPath,
                    reason: "技能目录名包含非规范字符（仅允许字母/数字/._-）",
                    suggestion: "打开目录重命名规范名称",
                    fixable: false,
                });
            }
            return 0;
        }
        if (!fs.existsSync(path.join(skillPath, "SKILL.md"))) {
            if (targetList.includes(ns)) {
                anomalies.push({
                    type: "missing-skill-md",
                    severity: "warn",
                    name: entry.name,
                    ns,
                    label: namespaceLabels[ns],
                    path: skillPath,
                    reason: "目录缺少必需的 SKILL.md 描述文件",
                    suggestion: "补全 SKILL.md 或移出非技能目录",
                    fixable: false,
                });
            }
            return 0;
        }
        const cls = classifySkill(entry.name, markers, policy);
        if (targetList.includes(ns)) {
            let rec = bySkill.get(entry.name);
            if (!rec) {
                rec = { name: entry.name, namespaces: [], variants: [], mtimeMs: 0, ...cls };
                bySkill.set(entry.name, rec);
            }
            rec.namespaces.push(ns);
            const inspected = readDetailed(ns, entry.name, { includeData: false });
            const pkg = inspected.ok ? inspected.pkg : null;
            if (pkg) {
                if (pkg.mtimeMs > rec.mtimeMs) rec.mtimeMs = pkg.mtimeMs;
                if (!pkg.complete && !cls.excluded) {
                    anomalies.push({
                        type: "incomplete-files",
                        severity: "warn",
                        name: entry.name,
                        ns,
                        label: namespaceLabels[ns],
                        path: skillPath,
                        reason: "包含非白名单后缀、敏感文件名或受限条目（已被安全跳过）",
                        suggestion: "点击「定位」检查非标准文件，或点击「排除」跳过同步",
                        fixable: false,
                    });
                }
                rec.variants.push({
                    ns,
                    label: namespaceLabels[ns],
                    hash: pkg.hash,
                    shortHash: pkg.hash.slice(0, 8),
                    mtimeMs: pkg.mtimeMs,
                    filesCount: pkg.filesCount ?? pkg.files.length,
                    bytes: pkg.bytes,
                    complete: pkg.complete,
                    path: skillPath,
                });
            } else if (!cls.excluded) {
                anomalies.push({
                    type: "oversized-or-unreadable",
                    severity: "error",
                    name: entry.name,
                    ns,
                    label: namespaceLabels[ns],
                    path: skillPath,
                    reason: inspected.detail || `体积超过 ${(sizeLimit / (1024 * 1024)).toFixed(0)}MB / 超过 ${fileLimit} 文件上限，或无读取权限`,
                    suggestion: "可精简超大产物目录，或点击「排除」仅在本机保留",
                    fixable: false,
                });
            }
        }
        return 1;
    }

    function scanLocal(enabledNamespaces = Object.keys(roots), policyOverride) {
        const policy = resolvePolicy(policyOverride);
        const markers = readHermesOriginMarkers(home);
        const selected = enabledNamespaces.filter(ns => Object.hasOwn(roots, ns));
        const targetList = selected.length ? selected : Object.keys(roots);
        const namespaces = {};
        const bySkill = new Map();
        const anomalies = [];

        for (const ns of Object.keys(roots)) {
            const root = rootAt(home, ns);
            const exists = Boolean(root);
            let count = 0;
            if (root) {
                for (const entry of subdirectories(root)) {
                    count += inspectScanEntry({ ns, root, entry, targetList, markers, policy, bySkill, anomalies });
                }
            }
            namespaces[ns] = {
                id: ns,
                label: namespaceLabels[ns],
                path: path.join(home, roots[ns]),
                exists,
                count,
                enabled: targetList.includes(ns),
            };
        }
        return finalizeScanState({ namespaces, bySkill, anomalies, markers, policy, targetList });
    }

    async function scanLocalAsync(enabledNamespaces = Object.keys(roots), policyOverride) {
        const policy = resolvePolicy(policyOverride);
        const markers = readHermesOriginMarkers(home);
        const selected = enabledNamespaces.filter(ns => Object.hasOwn(roots, ns));
        const targetList = selected.length ? selected : Object.keys(roots);
        const namespaces = {};
        const bySkill = new Map();
        const anomalies = [];

        let sliceStart = Date.now();
        for (const ns of Object.keys(roots)) {
            const root = rootAt(home, ns);
            const exists = Boolean(root);
            let count = 0;
            if (root) {
                for (const entry of subdirectories(root)) {
                    count += inspectScanEntry({ ns, root, entry, targetList, markers, policy, bySkill, anomalies });
                    if (Date.now() - sliceStart >= 12) {
                        await yieldEventLoop();
                        sliceStart = Date.now();
                    }
                }
            }
            namespaces[ns] = {
                id: ns,
                label: namespaceLabels[ns],
                path: path.join(home, roots[ns]),
                exists,
                count,
                enabled: targetList.includes(ns),
            };
            await yieldEventLoop();
            sliceStart = Date.now();
        }
        return finalizeScanState({ namespaces, bySkill, anomalies, markers, policy, targetList });
    }

    function repairAnomalies(enabledNamespaces = Object.keys(roots)) {
        const selected = enabledNamespaces.filter(ns => Object.hasOwn(roots, ns));
        const targets = selected.length ? selected : Object.keys(roots);
        scanLocal(targets);
        let cleaned = 0;
        const errors = [];
        for (const item of state.anomalies) {
            if (!item.fixable) continue;
            try {
                if (item.type === "broken-symlink") {
                    fs.unlinkSync(item.path);
                    cleaned++;
                } else if (item.type === "stale-temp") {
                    fs.rmSync(item.path, { recursive: true, force: true });
                    cleaned++;
                }
            } catch (err) {
                errors.push(`${item.label}/${item.name}: ${err?.message || err}`);
            }
        }
        scanLocal(targets);
        state = { ...state, lastErrors: errors, localTime: Date.now() };
        return { cleaned, errors, state: structuredClone(state) };
    }

    function syncLocal(enabledNamespaces = Object.keys(roots), policyOverride) {
        const policy = resolvePolicy(policyOverride);
        const markers = readHermesOriginMarkers(home);
        const selected = enabledNamespaces.filter(ns => Object.hasOwn(roots, ns));
        if (selected.length < 2) {
            scanLocal(selected, policy);
            state = { ...state, phase: "ready", error: null, localSynced: 0, localTime: Date.now() };
            return state;
        }
        state = { ...state, phase: "syncing" };

        const master = new Map();
        const byNsAndName = new Map();
        for (const ns of selected) {
            const root = rootAt(home, ns);
            if (!root) continue;
            for (const entry of subdirectories(root)) {
                if (!entry.isDirectory() || !idPattern.test(entry.name)) continue;
                if (ns === "hermes" && markers.categoryDirs.has(entry.name)) continue;
                if (classifySkill(entry.name, markers, policy).excluded) continue;
                const pkg = read(ns, entry.name, { includeData: false });
                if (!pkg) continue;
                byNsAndName.set(`${ns}:${entry.name}`, pkg);
                const prev = master.get(entry.name);
                if (!prev || pkg.mtimeMs > prev.pkg.mtimeMs) {
                    master.set(entry.name, { sourceNs: ns, pkg });
                }
            }
        }

        let installed = 0;
        let syncConflicts = 0;
        for (const [name, { sourceNs, pkg }] of master.entries()) {
            setRecordMemory(`local:${sourceNs}:${name}`, pkg.hash);
            for (const targetNs of selected) {
                if (targetNs === sourceNs) continue;
                const current = byNsAndName.get(`${targetNs}:${name}`);
                if (current?.hash === pkg.hash) {
                    setRecordMemory(`local:${targetNs}:${name}`, pkg.hash);
                    continue;
                }
                const outcome = install({ namespace: targetNs, name, hash: pkg.hash }, pkg, "local");
                if (outcome === "installed") installed++;
                else if (outcome === "conflict") syncConflicts++;
            }
        }
        try { flushRecords(); } catch { /* ignore */ }

        scanLocal(selected, policy);
        const totalConflicts = Math.max(syncConflicts, state.conflictDetails.length);
        state = {
            ...state,
            phase: totalConflicts > 0 ? "conflict" : "ready",
            error: null,
            localSynced: installed,
            conflicts: totalConflicts,
            localTime: Date.now(),
            time: Date.now(),
        };
        return state;
    }

    async function syncLocalAsync(enabledNamespaces = Object.keys(roots), policyOverride, { skipFinalScan = false } = {}) {
        const policy = resolvePolicy(policyOverride);
        const markers = readHermesOriginMarkers(home);
        const selected = enabledNamespaces.filter(ns => Object.hasOwn(roots, ns));
        if (selected.length < 2) {
            if (!skipFinalScan) await scanLocalAsync(selected, policy);
            state = { ...state, phase: "ready", error: null, localSynced: 0, localTime: Date.now() };
            return state;
        }
        state = { ...state, phase: "syncing" };

        const master = new Map();
        const byNsAndName = new Map();
        let sliceStart = Date.now();
        for (const ns of selected) {
            const root = rootAt(home, ns);
            if (!root) continue;
            for (const entry of subdirectories(root)) {
                if (!entry.isDirectory() || !idPattern.test(entry.name)) continue;
                if (ns === "hermes" && markers.categoryDirs.has(entry.name)) continue;
                if (classifySkill(entry.name, markers, policy).excluded) continue;
                const pkg = read(ns, entry.name, { includeData: false });
                if (!pkg) continue;
                byNsAndName.set(`${ns}:${entry.name}`, pkg);
                const prev = master.get(entry.name);
                if (!prev || pkg.mtimeMs > prev.pkg.mtimeMs) {
                    master.set(entry.name, { sourceNs: ns, pkg });
                }
                if (Date.now() - sliceStart >= 12) {
                    await yieldEventLoop();
                    sliceStart = Date.now();
                }
            }
            await yieldEventLoop();
            sliceStart = Date.now();
        }

        let installed = 0;
        let syncConflicts = 0;
        for (const [name, { sourceNs, pkg }] of master.entries()) {
            setRecordMemory(`local:${sourceNs}:${name}`, pkg.hash);
            for (const targetNs of selected) {
                if (targetNs === sourceNs) continue;
                const current = byNsAndName.get(`${targetNs}:${name}`);
                if (current?.hash === pkg.hash) {
                    setRecordMemory(`local:${targetNs}:${name}`, pkg.hash);
                    continue;
                }
                const outcome = install({ namespace: targetNs, name, hash: pkg.hash }, pkg, "local");
                if (outcome === "installed") installed++;
                else if (outcome === "conflict") syncConflicts++;
                if (Date.now() - sliceStart >= 12) {
                    await yieldEventLoop();
                    sliceStart = Date.now();
                }
            }
        }
        try { flushRecords(); } catch { /* ignore */ }

        if (!skipFinalScan) {
            await scanLocalAsync(selected, policy);
        }
        const totalConflicts = Math.max(syncConflicts, state.conflictDetails.length);
        state = {
            ...state,
            phase: totalConflicts > 0 ? "conflict" : "ready",
            error: null,
            localSynced: installed,
            conflicts: totalConflicts,
            localTime: Date.now(),
            time: Date.now(),
        };
        return state;
    }

    function resolveConflict(name, sourceNs, enabledNamespaces = Object.keys(roots), { backupSessionDir = "" } = {}) {
        if (typeof name !== "string" || !idPattern.test(name)) throw new Error("无效的技能名称。");
        if (!Object.hasOwn(roots, sourceNs)) throw new Error("无效的源技能目录。");
        const selected = enabledNamespaces.filter(ns => Object.hasOwn(roots, ns));
        const targets = selected.length ? selected : Object.keys(roots);
        const pkg = read(sourceNs, name, { includeData: false });
        if (!pkg) throw new Error(`源目录 ${namespaceLabels[sourceNs]} 中不存在有效技能「${name}」。`);

        const sessionDir = backupSessionDir || path.join(backupRoot, backupStamp());
        const srcKey = `local:${sourceNs}:${name}`;
        try { saveRecord(srcKey, pkg.hash); } catch { /* ignore */ }

        let updated = 0;
        let backedUp = 0;
        for (const targetNs of targets) {
            if (targetNs === sourceNs) continue;
            const current = read(targetNs, name, { includeData: false });
            if (current?.hash === pkg.hash) {
                const tgtKey = `local:${targetNs}:${name}`;
                if (records.get(tgtKey) !== pkg.hash) {
                    try { saveRecord(tgtKey, pkg.hash); } catch { /* ignore */ }
                }
                continue;
            }
            const hadDifferent = Boolean(current);
            const outcome = install({ namespace: targetNs, name, hash: pkg.hash }, pkg, "local", {
                force: true,
                backupSessionDir: sessionDir,
            });
            if (outcome === "installed") {
                updated++;
                if (hadDifferent) backedUp++;
            }
        }

        scanLocal(targets);
        state = {
            ...state,
            lastBackupDir: backedUp > 0 ? sessionDir : state.lastBackupDir,
            localTime: Date.now(),
            time: Date.now(),
        };
        return {
            name,
            sourceNs,
            updated,
            backedUp,
            backupDir: backedUp > 0 ? sessionDir : "",
            state: structuredClone(state),
        };
    }

    function resolveAllConflicts(strategy = "latest", enabledNamespaces = Object.keys(roots)) {
        const selected = enabledNamespaces.filter(ns => Object.hasOwn(roots, ns));
        const targets = selected.length ? selected : Object.keys(roots);
        scanLocal(targets);
        const list = [...state.conflictDetails];
        if (!list.length) {
            return { resolvedCount: 0, updatedDirs: 0, backedUpDirs: 0, backupDir: "", resolvedSkills: [], state: structuredClone(state) };
        }
        const sessionDir = path.join(backupRoot, backupStamp());
        let updatedDirs = 0;
        let backedUpDirs = 0;
        const resolvedSkills = [];

        for (const conflict of list) {
            const preferred = Object.hasOwn(roots, strategy) && conflict.variants.some(v => v.ns === strategy)
                ? strategy
                : conflict.recommendedNs;
            const res = resolveConflict(conflict.name, preferred, targets, { backupSessionDir: sessionDir });
            updatedDirs += res.updated;
            backedUpDirs += res.backedUp;
            resolvedSkills.push({ name: conflict.name, sourceNs: preferred, updated: res.updated });
        }

        scanLocal(targets);
        const totalLocalConflicts = state.conflictDetails.length;
        state = {
            ...state,
            remoteConflicts: totalLocalConflicts > 0 ? Number(state.remoteConflicts || 0) : 0,
            conflicts: totalLocalConflicts,
            phase: totalLocalConflicts > 0 ? "conflict" : "ready",
            lastBackupDir: backedUpDirs > 0 ? sessionDir : state.lastBackupDir,
            localTime: Date.now(),
            time: Date.now(),
        };
        return {
            resolvedCount: resolvedSkills.length,
            updatedDirs,
            backedUpDirs,
            backupDir: backedUpDirs > 0 ? sessionDir : "",
            resolvedSkills,
            state: structuredClone(state),
        };
    }

    async function pushSkillToCenter(pairing, name, sourceNs, { force = false } = {}) {
        const pkg = read(sourceNs, name, { includeData: true });
        if (!pkg) return { ok: false, outcome: "skipped" };
        const wirePkg = { hash: pkg.hash, files: pkg.files, complete: pkg.complete, mtimeMs: pkg.mtimeMs, bytes: pkg.bytes };
        const res = await pairing.requestSkills({
            action: "push",
            name,
            namespace: sourceNs,
            hash: pkg.hash,
            force: Boolean(force),
            package: wirePkg,
        });
        if (res?.outcome === "installed" || res?.outcome === "same") {
            try { saveRecord(`center:${name}`, pkg.hash); } catch { /* ignore */ }
        }
        return res || { ok: false, outcome: "skipped" };
    }

    async function pullSkillFromCenter(pairing, centerItem, targetNamespaces, { force = false, backupSessionDir = "", endpointAddr = "center" } = {}) {
        const result = await pairing.requestSkills({ namespace: centerItem.namespace, name: centerItem.name });
        if (!result?.package) return { outcome: "skipped", installed: 0 };
        const selected = targetNamespaces.filter(ns => Object.hasOwn(roots, ns));
        const targets = selected.length ? selected : Object.keys(roots);
        const primaryNs = targets.includes(centerItem.namespace)
            ? centerItem.namespace
            : (preferredOrder.find(ns => targets.includes(ns) && rootAt(home, ns)) || targets[0] || "codex");
        const outcome = install(
            { namespace: primaryNs, name: centerItem.name, hash: centerItem.hash },
            result.package,
            endpointAddr,
            { force, backupSessionDir }
        );
        if (outcome === "installed" || outcome === "same") {
            try { saveRecord(`center:${centerItem.name}`, centerItem.hash); } catch { /* ignore */ }
            const fan = fanOutSkillLocally(centerItem.name, primaryNs, targets, { force: true, backupSessionDir });
            return { outcome, installed: (outcome === "installed" ? 1 : 0) + fan.installed };
        }
        return { outcome, installed: 0 };
    }

    async function resolveConflictWithPairing(pairing, name, sourceNs, enabledNamespaces = Object.keys(roots), { backupSessionDir = "" } = {}) {
        const selected = enabledNamespaces.filter(ns => Object.hasOwn(roots, ns));
        const targets = selected.length ? selected : Object.keys(roots);
        const remoteCf = (state.remoteConflictDetails || []).find(c => c.name === name);
        const sessionDir = backupSessionDir || path.join(backupRoot, backupStamp());

        if (sourceNs === "center" && remoteCf && pairing?.view?.()?.mode === "endpoint") {
            const pulled = await pullSkillFromCenter(
                pairing,
                { name, namespace: remoteCf.centerNamespace, hash: remoteCf.centerHash },
                targets,
                { force: true, backupSessionDir: sessionDir, endpointAddr: pairing.view().endpoint?.address || "center" }
            );
            state = {
                ...state,
                remoteConflictDetails: (state.remoteConflictDetails || []).filter(c => c.name !== name),
                lastBackupDir: sessionDir,
            };
            scanLocal(targets);
            return { name, sourceNs: "center", updated: pulled.installed, backedUp: 1, backupDir: sessionDir, state: structuredClone(state) };
        }

        // Resolve local namespaces first
        const localRes = resolveConflict(name, sourceNs, targets, { backupSessionDir: sessionDir });
        // If this skill also had a cross-device conflict with Center (or Endpoint is connected), push resolved version to Center!
        if (pairing?.view?.()?.mode === "endpoint" && pairing.view().endpoint?.status === "connected" && pairing.view().online) {
            try {
                await pushSkillToCenter(pairing, name, sourceNs, { force: true });
                state = {
                    ...state,
                    remoteConflictDetails: (state.remoteConflictDetails || []).filter(c => c.name !== name),
                };
                scanLocal(targets);
            } catch (err) {
                console.warn("QLEX push resolved skill to center warning:", err?.message || err);
            }
        }
        return { ...localRes, state: structuredClone(state) };
    }

    async function resolveAllConflictsWithPairing(pairing, strategy = "latest", enabledNamespaces = Object.keys(roots)) {
        const selected = enabledNamespaces.filter(ns => Object.hasOwn(roots, ns));
        const targets = selected.length ? selected : Object.keys(roots);
        const localStrategy = (strategy === "center" || strategy === "local") ? "latest" : strategy;
        const localRes = resolveAllConflicts(localStrategy, targets);

        if (pairing?.view?.()?.mode === "endpoint" && pairing.view().endpoint?.status === "connected" && pairing.view().online) {
            const forceStrategy = ["center", "local", "latest"].includes(strategy) ? strategy : "latest";
            await refresh(pairing, targets, undefined, { forceStrategy });
        }
        return {
            ...localRes,
            resolvedCount: localRes.resolvedCount + (localRes.state?.remoteConflicts || 0),
            state: structuredClone(state),
        };
    }

    function refresh(pairing, enabledNamespaces, policyOverride, { forceStrategy = "" } = {}) {
        if (running && !forceStrategy) return running;
        const runPromise = (async () => {
            const policy = resolvePolicy(policyOverride);
            const markers = readHermesOriginMarkers(home);
            const selected = (enabledNamespaces || Object.keys(roots)).filter(ns => Object.hasOwn(roots, ns));
            const targets = selected.length ? selected : Object.keys(roots);
            const { mode, endpoint, online } = pairing.view();
            if (mode !== "endpoint") {
                if (state.remoteConflicts || state.remoteConflictDetails?.length) {
                    state = {
                        ...state,
                        remoteConflicts: 0,
                        remoteConflictDetails: [],
                    };
                }
                await scanLocalAsync(targets, policy);
                return state;
            }
            if (endpoint?.status !== "connected" || !online) {
                await syncLocalAsync(targets, policy);
                return state;
            }

            // Align local tool dirs once (non-blocking) before comparing with Center
            await syncLocalAsync(targets, policy, { skipFinalScan: true });
            state = { ...state, phase: "syncing" };

            const response = await pairing.requestSkills();
            if (!response || (!Array.isArray(response.canonical) && !Array.isArray(response.items))) {
                state = { ...state, phase: "center-disabled", error: "中心未启用技能同步" };
                await scanLocalAsync(targets, policy);
                return state;
            }

            const centerName = response.centerName || endpoint.name || endpoint.address || "中心端";
            const centerMap = new Map();
            if (Array.isArray(response.canonical)) {
                for (const item of response.canonical.slice(0, itemLimit)) {
                    if (!item || !idPattern.test(item.name) || !hashPattern.test(item.hash)) continue;
                    if (classifySkill(item.name, markers, policy).excluded) continue;
                    centerMap.set(item.name, item);
                }
            } else {
                // Backward compatibility with older Center returning per-namespace items[]
                const grouped = new Map();
                for (const item of (response.items || []).slice(0, itemLimit)) {
                    if (!item || !Object.hasOwn(roots, item.namespace) || !idPattern.test(item.name) || !hashPattern.test(item.hash)) continue;
                    if (classifySkill(item.name, markers, policy).excluded) continue;
                    if (!grouped.has(item.name)) grouped.set(item.name, []);
                    grouped.get(item.name).push({ ...item, ns: item.namespace });
                }
                for (const [name, vars] of grouped.entries()) {
                    const best = chooseRecommendedVariant(vars);
                    if (best) centerMap.set(name, best);
                }
            }

            const localCanonical = canonicalCatalog(targets, policy);
            const localMap = new Map(localCanonical.map(x => [x.name, x]));
            const allNames = [...new Set([...centerMap.keys(), ...localMap.keys()])].sort((a, b) => a.localeCompare(b));

            let pulled = 0;
            let pushed = 0;
            const failed = [];
            const remoteConflictDetails = [];
            const sessionDir = path.join(backupRoot, backupStamp());

            for (const name of allNames) {
                if (!pairing.store.snapshot().skillSyncEnabled || pairing.view().endpoint?.address !== endpoint.address) break;
                const cItem = centerMap.get(name);
                const lItem = localMap.get(name);
                const baseKey = `center:${name}`;
                const baseHash = records.get(baseKey);

                if (cItem && !lItem) {
                    // Case A: Only on Center -> Pull and fan out locally
                    const res = await pullSkillFromCenter(pairing, cItem, targets, {
                        force: false,
                        backupSessionDir: sessionDir,
                        endpointAddr: endpoint.address,
                    });
                    if (res.outcome === "installed") pulled++;
                    else if (res.outcome === "skipped") failed.push(name);
                } else if (!cItem && lItem) {
                    // Case B: Only on Endpoint -> Push to Center (Center fans out across its tools)
                    try {
                        const res = await pushSkillToCenter(pairing, name, lItem.namespace, { force: false });
                        if (res?.outcome === "installed") pushed++;
                        else if (res?.outcome === "skipped") failed.push(name);
                    } catch (err) {
                        failed.push(name);
                        console.warn(`QLEX push skill ${name} skipped:`, err?.message || err);
                    }
                } else if (cItem && lItem) {
                    if (cItem.hash === lItem.hash) {
                        // Case C: Already converged! Record baseline so future single-side edits fast-forward cleanly
                        if (baseHash !== cItem.hash) {
                            try { saveRecord(baseKey, cItem.hash); } catch { /* ignore */ }
                        }
                        continue;
                    }
                    // Case D: Diverged between Center and Endpoint
                    const cVariant = {
                        ns: "center",
                        label: `中心 (${centerName})`,
                        hash: cItem.hash,
                        shortHash: cItem.hash.slice(0, 8),
                        mtimeMs: Number(cItem.mtimeMs || 0),
                        filesCount: Number(cItem.filesCount || 0),
                        bytes: Number(cItem.bytes || 0),
                    };
                    const lVariant = {
                        ns: lItem.namespace,
                        label: `本机 (${namespaceLabels[lItem.namespace] || lItem.namespace})`,
                        hash: lItem.hash,
                        shortHash: lItem.hash.slice(0, 8),
                        mtimeMs: Number(lItem.mtimeMs || 0),
                        filesCount: Number(lItem.filesCount || 0),
                        bytes: Number(lItem.bytes || 0),
                    };
                    const recommended = chooseRecommendedVariant([cVariant, lVariant]);

                    let action = "";
                    if (forceStrategy === "center") action = "pull";
                    else if (forceStrategy === "local") action = "push";
                    else if (forceStrategy === "latest") action = recommended?.ns === "center" ? "pull" : "push";
                    else if (baseHash && lItem.hash === baseHash) action = "pull"; // Center changed, Endpoint unchanged
                    else if (baseHash && cItem.hash === baseHash) action = "push"; // Endpoint changed, Center unchanged

                    if (action === "pull") {
                        const res = await pullSkillFromCenter(pairing, cItem, targets, {
                            force: true,
                            backupSessionDir: sessionDir,
                            endpointAddr: endpoint.address,
                        });
                        if (res.outcome === "installed" || res.outcome === "same") pulled++;
                        else failed.push(name);
                    } else if (action === "push") {
                        try {
                            const res = await pushSkillToCenter(pairing, name, lItem.namespace, { force: true });
                            if (res?.outcome === "installed" || res?.outcome === "same") pushed++;
                            else failed.push(name);
                        } catch (err) {
                            failed.push(name);
                            console.warn(`QLEX push skill ${name} failed:`, err?.message || err);
                        }
                    } else {
                        const cls = classifySkill(name, markers, policy);
                        const diffBytes = Math.abs(cVariant.bytes - lVariant.bytes);
                        const diffHint = `跨端差异 · 中心 vs 本机${diffBytes > 0 ? ` · 体积差 ${(diffBytes / 1024).toFixed(1)} KB` : ""}`;
                        const sortedVars = [cVariant, lVariant]
                            .map(v => ({ ...v, recommended: v.ns === recommended?.ns }))
                            .sort((a, b) => Number(b.recommended) - Number(a.recommended));
                        remoteConflictDetails.push({
                            name,
                            scope: "cross-device",
                            origin: cls.origin,
                            originLabel: "跨端差异",
                            recommendedNs: recommended?.ns || "center",
                            centerNamespace: cItem.namespace,
                            centerHash: cItem.hash,
                            localNamespace: lItem.namespace,
                            diffHint,
                            variants: sortedVars,
                        });
                    }
                }
            }

            if (pulled > 0) {
                await syncLocalAsync(targets, policy, { skipFinalScan: true });
            }

            state = {
                ...state,
                phase: "ready",
                error: null,
                remoteConflictDetails,
                remoteConflicts: remoteConflictDetails.length,
                remotePulled: pulled,
                remotePushed: pushed,
                remotePeer: centerName,
                count: pulled + pushed,
                time: Date.now(),
            };
            await scanLocalAsync(targets, policy);
            if (failed.length) throw new Error(`${failed.length} 项技能传输未完成（${failed.slice(0, 3).join("、")}）`);
            return state;
        })().catch(err => {
            state = { ...state, phase: "error", error: err?.message || "技能同步失败" };
            return state;
        }).finally(() => { if (running === runPromise) running = undefined; });
        running = runPromise;
        return runPromise;
    }

    // Initial passive scan (can be deferred on Electron boot for instant first paint)
    if (!options?.deferInitialScan) {
        scanLocal();
    }

    return {
        catalog,
        canonicalCatalog,
        getCatalogDigest,
        receiveRemoteSkill,
        read,
        scanLocal,
        scanLocalAsync,
        syncLocal,
        syncLocalAsync,
        resolveConflict,
        resolveAllConflicts,
        resolveConflictWithPairing,
        resolveAllConflictsWithPairing,
        repairAnomalies,
        refresh,
        snapshot: () => structuredClone(state),
    };
}

exports.createSkillSync = createSkillSync;
exports.SKILL_ROOTS = roots;
exports.readHermesOriginMarkers = readHermesOriginMarkers;
exports.classifySkill = classifySkill;
