"use strict";

/**
 * QLEX Tauri v2 Staged Bridge Daemon (NDJSON over stdin/stdout)
 *
 * Phase-1 Rust/Tauri architecture:
 *  - Rust owns window lifecycle, tray icon, native materials (Mica/Acrylic/Vibrancy),
 *    OS dialogs, clipboard, shell open, and `state.json` config consistency.
 *  - This headless Node worker exposes the verified Hindsight memory engine, 8-agent
 *    collectors, TLS pairing, project sync, skills alignment, tailscale, and updater
 *    over line-delimited JSON without opening any TCP port.
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const { LocalStore } = require("./state");
const { DevicePairing } = require("./pairing");
const { findAutoMatchDirectory } = require("./project-sync");
const { createUsageCollector } = require("./usage");
const { createSkillSync } = require("./skill-sync");
const { createMemoryArchiver } = require("./memory-archive");
const {
    LLM_PROVIDER_PRESETS,
    publicMemoryLlmConfig,
    normalizeMemoryLlmConfig,
    evaluateConsolidationSchedule,
    testMemoryLlmConnection,
} = require("./memory-consolidator");
const {
    EMBEDDING_PROVIDER_PRESETS,
    publicMemoryEmbeddingConfig,
    normalizeMemoryEmbeddingConfig,
    testMemoryEmbeddingConnection,
} = require("./memory-embeddings");
const { installMemorySkill, getMemorySkillStatus } = require("./memory-skill");
const { createTailscaleManager } = require("./tailscale");
const { createUpdater } = require("./updater");

const pkgVersion = (() => {
    try { return require("../../package.json").version; } catch { return "0.5.2"; }
})();

function parseArg(flag, fallback = "") {
    const idx = process.argv.indexOf(flag);
    return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const APP_VERSION = parseArg("--version", pkgVersion);
const userDataDir = parseArg("--data-dir", path.join(os.homedir(), ".qlex-desktop"));
fs.mkdirSync(userDataDir, { recursive: true });

const store = new LocalStore(path.join(userDataDir, "state.json"));
try {
    fs.mkdirSync(store.snapshot().projectSyncDir, { recursive: true });
} catch (err) {
    process.stderr.write(`QLEX bridge projectSyncDir warning: ${err?.message || err}\n`);
}

let changingRole = false;
let syncRunning = null;
let syncState = { phase: "idle", label: "待同步", detail: "", time: 0 };
let lastBroadcastFp = "";

function emit(event, payload) {
    process.stdout.write(`${JSON.stringify({ event, payload })}\n`);
}

function withSoftTimeout(promise, ms, label = "operation") {
    let timer;
    return Promise.race([
        Promise.resolve(promise).finally(() => clearTimeout(timer)),
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`${label} timeout (${Math.round(ms / 1000)}s)`)), ms);
            timer.unref?.();
        }),
    ]);
}

const usage = createUsageCollector({
    cachePath: path.join(userDataDir, "collector-cache.json"),
    getCustomPaths: () => store.snapshot().collectorPaths,
});

const skills = createSkillSync(userDataDir, undefined, {
    getPolicy: () => store.snapshot().skillSyncPolicy,
    deferInitialScan: true,
});

const memoryArchive = createMemoryArchiver({
    getArchiveDir: () => store.snapshot().memoryArchiveDir,
    getProjects: () => store.snapshot().projects,
    getUsageSnapshot: () => usage.snapshot(),
    getTopicsByDate: () => usage.getTopicsByDate(),
    getSessionEpisodes: () => usage.getSessionEpisodes(),
    getHermesMemories: () => usage.getHermesMemories(),
    getEmbeddingConfig: () => store.snapshot().memoryEmbedding,
    getDeviceName: () => os.hostname(),
});

let pairing;
const tailscale = createTailscaleManager({
    dataDir: userDataDir,
    getCenterInfo: () => {
        const v = pairing?.view();
        return v ? { mode: v.mode, online: v.online, port: v.port, deviceId: store.snapshot().deviceId, version: APP_VERSION } : null;
    },
    onChange: () => broadcastState(),
});

const updater = createUpdater({
    currentVersion: APP_VERSION,
    getChannel: () => store.snapshot().updateChannel || "beta",
    onChange: () => broadcastState(),
    onUpdateFound: (latest) => emit("qlex:update-found", latest),
});

pairing = new DevicePairing(
    store,
    undefined,
    skills,
    () => {
        const ts = tailscale.snapshot();
        return [ts.self?.dnsName, ts.self?.ip].filter(Boolean);
    },
    memoryArchive,
    () => broadcastState(undefined, { force: true })
);

function computeSyncSummary() {
    if (syncState.phase === "syncing") {
        return { phase: "syncing", label: syncState.label || "同步中…", detail: syncState.detail || "正在同步本机技能、配对与记忆", time: syncState.time };
    }
    const net = pairing.view();
    const sk = skills.snapshot();
    const mem = memoryArchive.snapshot();

    if (syncState.phase === "error" || sk.phase === "error" || mem.phase === "error") {
        return { phase: "error", label: "同步异常", detail: syncState.detail || mem.error || "部分同步失败，点击重试", time: syncState.time };
    }
    if (sk.conflicts > 0) {
        return { phase: "conflict", label: `冲突 ${sk.conflicts}`, detail: "部分本机 Skills 存在本地改动冲突", time: Math.max(syncState.time, sk.time) };
    }
    if (net.mode === "endpoint" && net.endpoint?.status === "pending") {
        return { phase: "pending", label: "待确认", detail: "等待中心端确认配对", time: syncState.time };
    }
    if (net.mode === "center" && net.peers.some(p => p.status === "pending")) {
        const count = net.peers.filter(p => p.status === "pending").length;
        return { phase: "pending", label: `待确认 ${count}`, detail: `${count} 台新设备等待批准`, time: syncState.time };
    }
    if (net.mode === "endpoint" && !net.online) {
        return { phase: "offline", label: "中心离线", detail: "本机 Skills 与记忆仍可正常归档", time: syncState.time };
    }
    const lastTime = Math.max(syncState.time, sk.localTime || 0, sk.time || 0, mem.lastRun || 0);
    if (lastTime > 0) {
        const t = new Date(lastTime).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
        return {
            phase: "synced",
            label: `已同步 ${t}`,
            detail: `技能 ${sk.uniqueSkills} · 记忆 ${mem.counts.daily}日/${mem.counts.weekly}周/${mem.counts.monthly}月`,
            time: lastTime,
        };
    }
    return {
        phase: "idle",
        label: sk.missingLinks > 0 ? `待同步 ${sk.missingLinks}` : "立即同步",
        detail: sk.missingLinks > 0 ? `本机有 ${sk.missingLinks} 项工具技能待对齐` : "点击同步本机技能、用量与记忆归档",
        time: 0,
    };
}

function desktopState(state = store.snapshot()) {
    const { pairing: _privatePairing, centerMemoryLlm: rawMemoryLlm, memoryEmbedding: rawMemoryEmbedding, ...local } = state;
    const usageSnap = usage.snapshot();
    const discovered = usageSnap?.week?.projects || [];
    const boundDirSet = new Set((local.projects || []).map(p => p.directory));
    const projectAutoMatches = {};
    for (const rp of local.remoteProjects || []) {
        const match = findAutoMatchDirectory(rp, discovered, boundDirSet);
        if (match) projectAutoMatches[rp.syncId] = match;
    }
    return {
        ...local,
        centerMemoryLlm: publicMemoryLlmConfig(rawMemoryLlm),
        llmProviderPresets: LLM_PROVIDER_PRESETS,
        memoryEmbedding: publicMemoryEmbeddingConfig(rawMemoryEmbedding),
        embeddingProviderPresets: EMBEDDING_PROVIDER_PRESETS,
        version: APP_VERSION,
        usage: usageSnap,
        projectAutoMatches,
        skills: skills.snapshot(),
        memoryArchive: memoryArchive.snapshot(),
        memorySkill: getMemorySkillStatus({ namespaces: local.localSkillNamespaces }),
        tailscale: tailscale.snapshot(),
        updater: updater.snapshot(),
        syncStatus: computeSyncSummary(),
        pairing: pairing.view(),
        deviceName: os.hostname(),
        trayAvailable: true,
        platform: process.platform,
        runtime: "tauri",
        liquidGlassSupported: process.platform === "darwin" && Number.parseInt(os.release(), 10) >= 25,
    };
}

function broadcastState(state, { force = false } = {}) {
    const payload = desktopState(state);
    const fp = JSON.stringify(payload);
    if (!force && fp === lastBroadcastFp) return payload;
    lastBroadcastFp = fp;
    emit("qlex:state-changed", payload);
    return payload;
}

async function runUnifiedSync() {
    if (syncRunning) return syncRunning;
    syncRunning = (async () => {
        const setStep = (label, detail) => {
            syncState = { phase: "syncing", label, detail, time: syncState.time };
            broadcastState(undefined, { force: true });
        };
        setStep("1/4 采集刷新…", "正在刷新本机 Agent 用量与会话采集器");
        const snap = store.snapshot();
        try {
            if (pairing.view().mode !== "local") {
                await withSoftTimeout(pairing.refresh(), 10_000, "pairing.refresh").catch(() => {});
            }
            await withSoftTimeout(usage.refresh(), 30_000, "usage.refresh").catch(() => {});
            if (snap.memoryAutoCompress !== false) {
                setStep("2/4 记忆归档…", "正在增量压缩本地记忆并写入 Rollup 暂存仓");
                await withSoftTimeout(memoryArchive.compressNow(), 25_000, "memory.compressNow").catch(() => {});
            }
            if (pairing.view().mode === "endpoint" && pairing.view().endpoint?.status === "connected") {
                setStep("3/4 中心同步…", "正在与中心节点双向同步记忆与项目");
                await Promise.all([
                    withSoftTimeout(pairing.syncMemory(), 25_000, "pairing.syncMemory").catch(() => {}),
                    withSoftTimeout(pairing.syncProjects(), 35_000, "pairing.syncProjects").catch(() => {}),
                ]);
            } else {
                await withSoftTimeout(pairing.syncProjects(), 20_000, "pairing.syncProjects").catch(() => {});
            }
            setStep("4/4 对齐技能…", "正在非阻塞对齐本机多工具与中心 Skills");
            if (snap.skillSyncEnabled) {
                try { installMemorySkill({ namespaces: snap.localSkillNamespaces }); } catch { /* ignore */ }
                if (pairing.view().mode === "endpoint" && pairing.view().endpoint?.status === "connected" && pairing.view().online) {
                    await withSoftTimeout(skills.refresh(pairing, snap.localSkillNamespaces), 60_000, "skills.refresh").catch(() => {});
                } else {
                    await skills.syncLocalAsync(snap.localSkillNamespaces);
                }
            } else {
                await skills.scanLocalAsync(snap.localSkillNamespaces);
            }
            void tailscale.refreshAndDiscover().catch(() => {});
            syncState = { phase: "synced", label: "已同步", detail: "", time: Date.now() };
        } catch (err) {
            syncState = { phase: "error", label: "同步异常", detail: err?.message || "同步过程中出现异常", time: Date.now() };
        }
        return broadcastState(undefined, { force: true });
    })().finally(() => { syncRunning = null; });
    return syncRunning;
}

async function changeRole(operation) {
    if (changingRole) throw new Error("设备角色正在切换，请稍候。");
    changingRole = true;
    try {
        await operation();
        return broadcastState(store.snapshot().configured ? store.snapshot() : store.configure(), { force: true });
    } finally {
        changingRole = false;
    }
}

async function requireDirectory(directory) {
    const stat = await fs.promises.stat(directory).catch(() => null);
    if (!stat?.isDirectory()) throw new Error("无法访问项目目录，请检查目录位置或磁盘连接。");
}

async function discoveredDirectory(directory) {
    const { today, week, history } = usage.snapshot();
    const reports = [today, week, ...Object.values(history)];
    if (!store.snapshot().configured || typeof directory !== "string" ||
        !reports.some(report => report?.projects.some(project => project.directory === directory))) {
        throw new Error("该工作区已不在采集结果中，请刷新项目列表。");
    }
    return fs.promises.realpath(directory).catch(() => {
        throw new Error("该工作区目录在本机不可用。");
    });
}

const handlers = {
    "qlex:state": () => desktopState(),
    "qlex:sync-now": () => runUnifiedSync(),
    "qlex:update-appearance": (patch) => broadcastState(store.setAppearance(patch), { force: true }),
    "qlex:set-edge-dock": (side) => broadcastState(store.setEdgeDock(side), { force: true }),
    "qlex:set-edge-dock-mode": (mode) => broadcastState(store.setEdgeDockMode(mode), { force: true }),
    "qlex:refresh-usage": async () => { await usage.refresh(); return broadcastState(); },
    "qlex:usage-period": async (days) => {
        await usage.history(days);
        return broadcastState();
    },
    "qlex:set-collector-path": async (input) => {
        store.setCollectorPath(input?.source, input?.dir);
        await usage.refresh();
        return broadcastState(undefined, { force: true });
    },
    "qlex:set-skill-sync": async (enabled) => {
        store.setSkillSync(enabled);
        if (enabled) {
            await skills.scanLocalAsync(store.snapshot().localSkillNamespaces);
            void skills.refresh(pairing, store.snapshot().localSkillNamespaces).then(() => broadcastState());
        }
        return broadcastState(undefined, { force: true });
    },
    "qlex:set-skill-namespaces": async (namespaces) => {
        const next = store.setLocalSkillNamespaces(namespaces);
        await skills.scanLocalAsync(next.localSkillNamespaces);
        return broadcastState(next, { force: true });
    },
    "qlex:set-skill-sync-policy": async (patch) => {
        const next = store.setSkillSyncPolicy(patch);
        await skills.scanLocalAsync(next.localSkillNamespaces);
        return broadcastState(next, { force: true });
    },
    "qlex:toggle-skill-excluded": async (input) => {
        const next = store.toggleExcludedSkill(input?.name, input?.excluded);
        await skills.scanLocalAsync(next.localSkillNamespaces);
        return broadcastState(next, { force: true });
    },
    "qlex:sync-local-skills": async () => {
        const snap = store.snapshot();
        if (snap.skillSyncEnabled && pairing.view().mode === "endpoint" && pairing.view().endpoint?.status === "connected" && pairing.view().online) {
            await withSoftTimeout(skills.refresh(pairing, snap.localSkillNamespaces), 60_000, "skills.refresh");
        } else {
            await skills.syncLocalAsync(snap.localSkillNamespaces);
        }
        return broadcastState(undefined, { force: true });
    },
    "qlex:resolve-skill-conflict": async (input) => {
        const snap = store.snapshot();
        const result = await skills.resolveConflictWithPairing(pairing, input?.name, input?.sourceNs, snap.localSkillNamespaces);
        return { result, state: broadcastState(undefined, { force: true }) };
    },
    "qlex:resolve-all-skill-conflicts": async (strategy) => {
        const snap = store.snapshot();
        const result = await skills.resolveAllConflictsWithPairing(pairing, strategy || "latest", snap.localSkillNamespaces);
        return { result, state: broadcastState(undefined, { force: true }) };
    },
    "qlex:repair-skill-anomalies": () => {
        const snap = store.snapshot();
        const result = skills.repairAnomalies(snap.localSkillNamespaces);
        return { result, state: broadcastState(undefined, { force: true }) };
    },
    "qlex:compress-memory": async () => {
        await memoryArchive.compressNow();
        return broadcastState(undefined, { force: true });
    },
    "qlex:read-memory-archive": (input) => memoryArchive.readEntry(input?.kind, input?.key),
    "qlex:memory-recall": async (input) => memoryArchive.recallAsync(input?.query || "", input || {}),
    "qlex:memory-retain": (input) => ({ result: memoryArchive.retain(input || {}), state: broadcastState(undefined, { force: true }) }),
    "qlex:memory-lesson": (input) => ({ result: memoryArchive.saveLesson(input || {}), state: broadcastState(undefined, { force: true }) }),
    "qlex:memory-reflect": (input) => ({ result: memoryArchive.reflect(input || {}), state: broadcastState(undefined, { force: true }) }),
    "qlex:memory-auto-forget": (input) => ({ result: memoryArchive.autoForget(input || {}), state: broadcastState(undefined, { force: true }) }),
    "qlex:memory-profile": (input) => memoryArchive.profile(input || {}),
    "qlex:memory-diagnose": () => memoryArchive.diagnose(),
    "qlex:memory-graph": (input) => memoryArchive.graphQuery(input || {}),
    "qlex:memory-graph-3d": (input) => memoryArchive.exportGraph3D(input || {}),
    "qlex:memory-browse": (input) => memoryArchive.browse(input?.uri || "qlex://", input?.level || "L1"),
    "qlex:memory-forget": (input) => ({ result: memoryArchive.forget(input?.id, input || {}), state: broadcastState(undefined, { force: true }) }),
    "qlex:set-memory-embedding-config": (patch) => broadcastState(store.setMemoryEmbedding(patch), { force: true }),
    "qlex:test-memory-embedding": async (override) => testMemoryEmbeddingConnection(normalizeMemoryEmbeddingConfig(override || {}, store.snapshot().memoryEmbedding)),
    "qlex:reindex-memory-embeddings": async (opts) => {
        const snap = store.snapshot();
        const merged = normalizeMemoryEmbeddingConfig(opts?.embeddingConfig || {}, snap.memoryEmbedding);
        const result = await memoryArchive.reindexEmbeddings({
            embeddingConfig: merged,
            force: Boolean(opts?.force),
            includeRollups: opts?.includeRollups !== false,
            allowFallback: opts?.allowFallback !== false,
        });
        store.markMemoryEmbeddingReindexed({ model: result.model, at: Date.now() });
        return { result, state: broadcastState(undefined, { force: true }) };
    },
    "qlex:migrate-memory-hindsight": (opts) => ({ result: memoryArchive.migrateToHindsightLayout(opts || {}), state: broadcastState(undefined, { force: true }) }),
    "qlex:install-memory-skill": async () => {
        const snap = store.snapshot();
        const result = installMemorySkill({ namespaces: snap.localSkillNamespaces });
        await skills.scanLocalAsync(snap.localSkillNamespaces);
        return { result, state: broadcastState(undefined, { force: true }) };
    },
    "qlex:memory-skill-status": () => getMemorySkillStatus({ namespaces: store.snapshot().localSkillNamespaces }),
    "qlex:set-memory-dir-path": async (dir) => {
        if (!dir) return desktopState();
        const next = store.setMemoryArchiveDir(fs.realpathSync(dir));
        memoryArchive.reloadIndex();
        await memoryArchive.compressNow();
        return broadcastState(next, { force: true });
    },
    "qlex:set-memory-auto": (enabled) => broadcastState(store.setMemoryAutoCompress(enabled), { force: true }),
    "qlex:set-memory-daily-time": (hhmm) => broadcastState(store.setMemoryDailySettleTime(hhmm), { force: true }),
    "qlex:set-memory-llm-config": (patch) => broadcastState(store.setCenterMemoryLlm(patch), { force: true }),
    "qlex:test-memory-llm": async (override) => testMemoryLlmConnection(normalizeMemoryLlmConfig(override || {}, store.snapshot().centerMemoryLlm)),
    "qlex:consolidate-memory-now": async (opts) => {
        const snap = store.snapshot();
        const res = await memoryArchive.consolidateNow({
            llmConfig: snap.centerMemoryLlm,
            embeddingConfig: snap.memoryEmbedding,
            triggerReason: opts?.triggerReason || "manual",
            force: opts?.force !== false,
            deviceName: os.hostname(),
        });
        if (!res.result?.skipped) store.markCenterMemoryConsolidated({ at: Date.now() });
        return { result: res.result, state: broadcastState(undefined, { force: true }) };
    },
    "qlex:read-consolidation-report": () => memoryArchive.readConsolidationReport(),
    "qlex:tailscale-scan": async () => { await tailscale.refreshAndDiscover(); return broadcastState(); },
    "qlex:tailscale-start-embedded": (input) => { tailscale.startEmbedded(input || {}); return broadcastState(undefined, { force: true }); },
    "qlex:tailscale-stop-embedded": () => { tailscale.stopEmbedded(); return broadcastState(undefined, { force: true }); },
    "qlex:update-check": async (force) => { await updater.checkForUpdates({ force: Boolean(force) }); return broadcastState(undefined, { force: true }); },
    "qlex:update-download": async () => { await updater.downloadUpdate(); return broadcastState(undefined, { force: true }); },
    "qlex:set-update-channel": async (channel) => {
        const next = store.setUpdateChannel(channel);
        await updater.checkForUpdates({ force: true });
        return broadcastState(next, { force: true });
    },
    "qlex:set-auto-updates": (enabled) => broadcastState(store.setAutoCheckUpdates(enabled), { force: true }),
    "qlex:configure-local": () => broadcastState(store.configure(), { force: true }),
    "qlex:enable-center": () => changeRole(() => pairing.start()),
    "qlex:join-center": (code) => changeRole(() => pairing.join(code)),
    "qlex:use-local": () => changeRole(() => pairing.useLocal()),
    "qlex:refresh-pairing": async () => { await pairing.refresh(); return desktopState(); },
    "qlex:create-invite": (host) => {
        const code = pairing.createInvite(host);
        return { code, state: broadcastState(undefined, { force: true }) };
    },
    "qlex:copy-invite": () => {
        const active = pairing.view().activeInvite;
        const code = active?.code || pairing.createInvite();
        return { code, state: broadcastState(undefined, { force: true }) };
    },
    "qlex:approve-device": (id) => { pairing.decide(id, true); return broadcastState(undefined, { force: true }); },
    "qlex:remove-device": (id) => { pairing.decide(id, false); return broadcastState(undefined, { force: true }); },
    "qlex:keep-running": (enabled) => broadcastState(store.setKeepRunning(Boolean(enabled)), { force: true }),
    "qlex:add-discovered-project": async (directory) => {
        const resolved = await discoveredDirectory(directory);
        await requireDirectory(resolved);
        store.addProject(resolved);
        await pairing.syncProjects().catch(() => {});
        return broadcastState(undefined, { force: true });
    },
    "qlex:discovered-project-dir": (directory) => discoveredDirectory(directory),
    "qlex:project-by-id": (id) => store.projectById(id),
    "qlex:add-project-dir": async (dir) => {
        if (!store.snapshot().configured) throw new Error("请先完成首次设置");
        if (!dir) return desktopState();
        store.addProject(fs.realpathSync(dir));
        await pairing.syncProjects().catch(() => {});
        return broadcastState(undefined, { force: true });
    },
    "qlex:rename-project": async (input) => {
        store.renameProject(input?.id, input?.name);
        await pairing.syncProjects().catch(() => {});
        return broadcastState(undefined, { force: true });
    },
    "qlex:remove-project-confirmed": async (id) => {
        store.removeProject(id);
        await pairing.syncProjects().catch(() => {});
        return broadcastState(undefined, { force: true });
    },
    "qlex:bind-remote-project": async (input) => {
        if (!store.snapshot().configured) throw new Error("请先完成首次设置");
        const syncId = typeof input === "string" ? input : input?.syncId;
        const directDir = typeof input === "object" && typeof input?.directory === "string" ? input.directory : "";
        let chosenDir = "";
        if (directDir === "__default__") {
            chosenDir = "__default__";
        } else if (directDir) {
            const resolved = fs.realpathSync(directDir);
            await requireDirectory(resolved);
            chosenDir = resolved;
        } else {
            throw new Error("缺少目标项目目录");
        }
        store.bindRemoteProject(syncId, chosenDir);
        await pairing.syncProjects().catch(() => {});
        return broadcastState(undefined, { force: true });
    },
    "qlex:set-project-sync-dir-path": (dir) => {
        if (!dir) return desktopState();
        return broadcastState(store.setProjectSyncDir(fs.realpathSync(dir)), { force: true });
    },
    "qlex:set-auto-save-projects": async (enabled) => {
        store.setAutoSaveSyncedProjects(Boolean(enabled));
        if (enabled) {
            const pending = store.snapshot().remoteProjects || [];
            for (const rp of pending) {
                try { store.bindRemoteProject(rp.syncId, "__default__"); } catch { /* ignore */ }
            }
            if (pending.length) await pairing.syncProjects().catch(() => {});
        }
        return broadcastState(undefined, { force: true });
    },
    "qlex:sync-memory-now": async () => {
        await usage.refresh().catch(() => {});
        await memoryArchive.compressNow();
        let remote = null;
        if (pairing.view().mode === "endpoint") {
            remote = await pairing.syncMemory({ reason: "manual" });
        }
        return { remote, state: broadcastState(undefined, { force: true }) };
    },
    "qlex:sync-projects-now": async () => {
        const remote = await pairing.syncProjects();
        void usage.refresh().then(() => broadcastState()).catch(() => {});
        return { remote, state: broadcastState(undefined, { force: true }) };
    },
    "qlex:dock-state": () => {
        const { today, quotas } = usage.snapshot();
        const { mode, online, endpoint, peers } = pairing.view();
        const sk = skills.snapshot();
        const mem = memoryArchive.snapshot();
        const snap = store.snapshot();
        return {
            appearance: snap.appearance,
            syncStatus: computeSyncSummary(),
            today: today && { total: today.total, totals: today.totals },
            quotas,
            skills: {
                uniqueSkills: sk.uniqueSkills,
                missingLinks: sk.missingLinks,
                localSynced: sk.localSynced,
                conflicts: sk.conflicts,
            },
            memory: {
                archiveDir: mem.archiveDir,
                counts: mem.counts,
                cognitive: mem.cognitive,
                compressionRatio: mem.compressionRatio,
                lastRun: mem.lastRun,
                latestDaily: mem.items?.daily?.[0] || null,
                skill: getMemorySkillStatus({ namespaces: snap.localSkillNamespaces }),
            },
            projects: {
                boundCount: snap.projects.length,
                remoteCount: (snap.remoteProjects || []).length,
                items: snap.projects.slice(0, 4).map(p => ({ name: p.name, directory: p.directory })),
                remoteItems: (snap.remoteProjects || []).slice(0, 3).map(r => ({ name: r.name, originDevice: r.originDevice })),
            },
            sync: {
                mode, online, center: endpoint?.name, status: endpoint?.status,
                paired: peers.filter(p => p.status === "connected").length,
                attachedOnline: peers.filter(p => p.online).length,
                pending: peers.filter(p => p.status === "pending").length,
                name: os.hostname(),
                projects: snap.projects.length,
                tailscaleOnline: Boolean(tailscale.snapshot().online),
                tailscaleIp: tailscale.snapshot().self?.ip || "",
                discoveredCount: tailscale.snapshot().discoveredCenters?.length || 0,
                syncMeta: pairing.view().syncMeta,
            },
            updater: {
                phase: updater.snapshot().phase,
                latestVersion: updater.snapshot().latest?.version || "",
            },
        };
    },
};

function startBackgroundServices() {
    tailscale.startLanDiscovery();
    void tailscale.refreshAndDiscover().catch(() => {});
    if (pairing.view().mode === "center") {
        void pairing.start().catch(() => {});
    }
    void (async () => {
        if (store.snapshot().skillSyncEnabled) {
            try { installMemorySkill({ namespaces: store.snapshot().localSkillNamespaces }); } catch { /* ignore */ }
        }
        await skills.scanLocalAsync(store.snapshot().localSkillNamespaces).catch(() => {});
        await usage.refresh().catch(() => {});
        if (store.snapshot().memoryAutoCompress !== false) {
            await memoryArchive.compressNow().catch(() => {});
        }
        await pairing.refresh().catch(() => {});
        if (pairing.view().mode === "endpoint" && pairing.view().endpoint?.status === "connected") {
            await Promise.all([
                pairing.syncProjects().catch(() => {}),
                pairing.syncMemory({ reason: "startup" }).catch(() => {}),
            ]);
        }
        if (store.snapshot().skillSyncEnabled) {
            await skills.refresh(pairing, store.snapshot().localSkillNamespaces).catch(() => {});
        }
        broadcastState(undefined, { force: true });
    })();

    setInterval(() => { if (!changingRole) void pairing.refresh().catch(() => {}); }, 10_000).unref();
    setInterval(() => void tailscale.refreshAndDiscover().catch(() => {}), 45_000).unref();
    setInterval(() => {
        if (syncRunning) return;
        if (pairing.view().mode === "endpoint" && pairing.view().endpoint?.status === "connected") {
            void pairing.syncMemory({ reason: "periodic" }).catch(() => {});
            void pairing.syncProjects().catch(() => {});
        }
    }, 60_000).unref();
    setInterval(() => {
        if (syncRunning || !store.snapshot().skillSyncEnabled) return;
        void skills.refresh(pairing, store.snapshot().localSkillNamespaces).then(() => broadcastState()).catch(() => {});
    }, 300_000).unref();
    setTimeout(() => {
        if (store.snapshot().autoCheckUpdates !== false) void updater.checkForUpdates().catch(() => {});
    }, 12_000).unref();
    setInterval(() => {
        if (store.snapshot().autoCheckUpdates !== false) void updater.checkForUpdates().catch(() => {});
    }, 6 * 3_600_000).unref();

    // Daily settlement & Center LLM consolidation timers
    setInterval(() => {
        if (pairing.view().mode !== "center") return;
        const snap = store.snapshot();
        const evalRes = evaluateConsolidationSchedule(snap.centerMemoryLlm);
        if (!evalRes.due) return;
        void memoryArchive.consolidateNow({
            llmConfig: snap.centerMemoryLlm,
            embeddingConfig: snap.memoryEmbedding,
            triggerReason: evalRes.reason,
            force: false,
            deviceName: os.hostname(),
        }).then((out) => {
            store.markCenterMemoryConsolidated({
                slotKey: evalRes.slotKey,
                at: out.result?.skipped ? (snap.centerMemoryLlm?.lastConsolidatedAt || Date.now()) : Date.now(),
            });
            broadcastState(undefined, { force: true });
        }).catch(() => {});
    }, 30_000).unref();
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req;
    try {
        req = JSON.parse(trimmed);
    } catch {
        return;
    }
    const id = req.id;
    const method = req.method;
    const params = req.params;
    const handler = handlers[method];
    if (!handler) {
        process.stdout.write(`${JSON.stringify({ id, ok: false, error: `Unknown bridge method: ${method}` })}\n`);
        return;
    }
    Promise.resolve()
        .then(() => handler(params))
        .then((result) => {
            process.stdout.write(`${JSON.stringify({ id, ok: true, result: result ?? null })}\n`);
        })
        .catch((err) => {
            process.stdout.write(`${JSON.stringify({ id, ok: false, error: err?.message || String(err) })}\n`);
        });
});

function shutdown() {
    try { pairing.stop(); } catch { /* ignore */ }
    try { tailscale.stop(); } catch { /* ignore */ }
    process.exit(0);
}

rl.on("close", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

startBackgroundServices();
emit("qlex:bridge-ready", { version: APP_VERSION, dataDir: userDataDir });
