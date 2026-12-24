"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { LocalStore } = require("./state");
const { DevicePairing } = require("./pairing");
const { findAutoMatchDirectory } = require("./project-sync");
const { createUsageCollector } = require("./usage");
const { createSkillSync } = require("./skill-sync");
const { createMemoryArchiver } = require("./memory-archive");
const {
    LLM_PROVIDER_PRESETS,
    publicMemoryLlmConfig,
} = require("./memory-consolidator");
const {
    EMBEDDING_PROVIDER_PRESETS,
    publicMemoryEmbeddingConfig,
} = require("./memory-embeddings");
const { installMemorySkill, getMemorySkillStatus, runMemorySkillDoctor } = require("./memory-skill");
const { createTailscaleManager } = require("./tailscale");
const { createUpdater } = require("./updater");

const { createSyncService } = require("./sync-service");
const { createBackgroundServices } = require("./background-services");
const { createClientCommands } = require("./client-commands");

// The shells provide native capabilities and deliver events. All services share
// one LocalStore, including the Tauri shell's persisted window settings.
function createDesktopRuntime({
    userDataDir, version, runtime, shellState = () => ({}), onState,
    onUpdateFound, smoke = false,
}) {
    const store = new LocalStore(path.join(userDataDir, "state.json"));
    if (smoke) {
        store.setMemoryArchiveDir(path.join(userDataDir, "memory"));
        store.setProjectSyncDir(path.join(userDataDir, "projects"));
    } else {
        try { fs.mkdirSync(store.snapshot().projectSyncDir, { recursive: true }); }
        catch (error) { console.warn("QLEX projectSyncDir:", error.message); }
    }
    let closed = false;
    let lastBroadcast = "";
    let skillStatus;
    let statusKey;
    let expiresAt = 0;

    // A single sync sends multiple progress events. Don't re-read and hash
    // every installed skill copy on each event. Explicit queries bypass this cache.
    function memorySkillStatus(namespaces, refresh = false) {
        const key = namespaces.join(",");
        if (refresh || key !== statusKey || Date.now() >= expiresAt) {
            skillStatus = getMemorySkillStatus({ namespaces });
            statusKey = key;
            expiresAt = Date.now() + 2_000;
        }
        return skillStatus;
    }

    function installSkill() {
        const namespaces = store.snapshot().localSkillNamespaces;
        const result = installMemorySkill({ namespaces });
        skillStatus = result.status;
        statusKey = namespaces.join(",");
        expiresAt = Date.now() + 2_000;
        return result;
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
            return v ? { mode: v.mode, online: v.online, port: v.port, deviceId: store.snapshot().deviceId, version } : null;
        },
        onChange: () => broadcast(),
    });

    const updater = createUpdater({
        currentVersion: version,
        getChannel: () => store.snapshot().updateChannel || "beta",
        onChange: () => broadcast(),
        onUpdateFound,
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
        () => broadcast({ force: true })
    );

    const services = { store, usage, pairing, memoryArchive, skills, tailscale, updater, installSkill, memorySkillStatus, runMemorySkillDoctor, broadcast };
    const sync = createSyncService(services);
    const background = createBackgroundServices({ ...services, sync });
    const commands = createClientCommands({ ...services, sync, desktopState, dockState });

    function snapshots() {
        const net = pairing.view();
        const sk = skills.snapshot();
        const mem = memoryArchive.snapshot();
        return {
            pairing: net, skills: sk, memoryArchive: mem,
            usage: usage.snapshot(), tailscale: tailscale.snapshot(), updater: updater.snapshot(),
            syncStatus: sync.summary(net, sk, mem),
        };
    }

    function desktopState() {
        const { pairing: _private, centerMemoryLlm, memoryEmbedding, ...local } = store.snapshot();
        const servicesState = snapshots();
        const discovered = servicesState.usage.week?.projects || [];
        const boundDirs = new Set(local.projects.map(p => p.directory));
        const projectAutoMatches = {};
        for (const project of local.remoteProjects) {
            const match = findAutoMatchDirectory(project, discovered, boundDirs);
            if (match) projectAutoMatches[project.syncId] = match;
        }
        return {
            ...local,
            ...servicesState,
            centerMemoryLlm: publicMemoryLlmConfig(centerMemoryLlm),
            llmProviderPresets: LLM_PROVIDER_PRESETS,
            memoryEmbedding: publicMemoryEmbeddingConfig(memoryEmbedding),
            embeddingProviderPresets: EMBEDDING_PROVIDER_PRESETS,
            memorySkill: memorySkillStatus(local.localSkillNamespaces),
            projectAutoMatches,
            version, runtime,
            deviceName: os.hostname(),
            platform: process.platform,
            liquidGlassSupported: process.platform === "darwin" && Number.parseInt(os.release(), 10) >= 25,
            ...shellState(),
        };
    }

    function broadcast({ force = false } = {}) {
        if (closed) return;
        const payload = desktopState();
        const fingerprint = JSON.stringify(payload);
        if (force || fingerprint !== lastBroadcast) {
            lastBroadcast = fingerprint;
            onState(payload);
        }
        return payload;
    }

    function dockState() {
        const { usage: { today, quotas }, pairing: net, skills: sk, memoryArchive: mem, tailscale: ts, updater: upd, syncStatus } = snapshots();
        const { mode, online, endpoint, peers } = net;
        const snap = store.snapshot();
        return {
            appearance: snap.appearance,
            syncStatus,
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
                skill: memorySkillStatus(snap.localSkillNamespaces),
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
                tailscaleOnline: Boolean(ts.online),
                tailscaleIp: ts.self?.ip || "",
                discoveredCount: ts.discoveredCenters?.length || 0,
                syncMeta: net.syncMeta,
            },
            updater: {
                phase: upd.phase,
                latestVersion: upd.latest?.version || "",
            },
        };
    }

    function close() {
        if (closed) return;
        closed = true;
        background.stop();
        pairing.stop();
        tailscale.stop();
    }

    return { ...services, desktopState, dockState, commands, sync, background, close };
}

module.exports = { createDesktopRuntime };
