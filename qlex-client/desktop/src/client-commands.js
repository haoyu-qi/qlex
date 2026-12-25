"use strict";

const fs = require("node:fs/promises");
const os = require("node:os");
const { normalizeMemoryLlmConfig, testMemoryLlmConnection } = require("./memory-consolidator");
const { normalizeMemoryEmbeddingConfig, testMemoryEmbeddingConnection } = require("./memory-embeddings");
const { checked } = require("./sync-service");

async function resolveDirectory(directory) {
    const resolved = await fs.realpath(directory).catch(() => null);
    if (!resolved || !(await fs.stat(resolved).catch(() => null))?.isDirectory()) {
        throw new Error("无法访问目录，请检查目录位置或磁盘连接。");
    }
    return resolved;
}

function createClientCommands({
    store, usage, pairing, skills, memoryArchive, tailscale, updater, sync,
    desktopState, dockState, broadcast, installSkill, memorySkillStatus, runMemorySkillDoctor,
}) {
    // Read the current store *after* awaited work. A different window may have
    // changed settings while a scan or network request was running.
    function change(operation) {
        return input => {
            operation(input);
            return broadcast();
        };
    }

    function withResult(operation) {
        return async input => {
            const result = await operation(input);
            return { result, state: broadcast({ force: true }) };
        };
    }

    async function discoveredDirectory(directory) {
        const { today, week, history } = usage.snapshot();
        if (!store.snapshot().configured || typeof directory !== "string" ||
            ![today, week, ...Object.values(history)].some(report => report?.projects?.some(p => p.directory === directory))) {
            throw new Error("该工作区已不在采集结果中，请刷新项目列表。");
        }
        return resolveDirectory(directory);
    }

    async function projectChanged() {
        try {
            const net = pairing.view();
            if (net.mode !== "endpoint" || net.endpoint?.status === "connected") {
                const result = await pairing.syncProjects();
                if (result.error) throw new Error(result.error);
            }
        } catch (err) {
            broadcast({ force: true });
            throw new Error(`本机项目已更新，中心同步未完成（${err.message}）`);
        }
        return broadcast({ force: true });
    }

    function rescan(operation) {
        return async input => {
            const next = operation(input);
            await skills.scanLocalAsync(next.localSkillNamespaces);
            return broadcast({ force: true });
        };
    }

    const refreshUsage = () => checked(() => usage.refresh(), 30_000);
    const archive = () => checked(() => memoryArchive.compressNow(), 25_000);
    const namespaces = () => store.snapshot().localSkillNamespaces;
    const invite = code => ({ code, state: broadcast({ force: true }) });

    const shared = {
        "qlex:state": desktopState,
        "qlex:sync-now": sync.run,
        "qlex:refresh-usage": async () => { await refreshUsage(); return broadcast(); },
        "qlex:usage-period": async days => { await usage.history(days); return broadcast(); },
    };

    const main = {
        "qlex:set-collector-path": async input => {
            store.setCollectorPath(input?.source, input?.dir);
            await refreshUsage();
            return broadcast();
        },
        "qlex:set-skill-sync": async enabled => {
            store.setSkillSync(enabled);
            if (enabled) await skills.refresh(pairing, namespaces());
            return broadcast();
        },
        "qlex:set-skill-namespaces": rescan(list => store.setLocalSkillNamespaces(list)),
        "qlex:set-skill-sync-policy": rescan(patch => store.setSkillSyncPolicy(patch)),
        "qlex:toggle-skill-excluded": rescan(input => store.toggleExcludedSkill(input?.name, input?.excluded)),
        "qlex:sync-local-skills": async () => {
            try { await sync.syncSkills(); }
            catch (err) { broadcast(); throw err; }
            return broadcast({ force: true });
        },
        "qlex:resolve-skill-conflict": withResult(input =>
            skills.resolveConflictWithPairing(pairing, input?.name, input?.sourceNs, namespaces())),
        "qlex:resolve-all-skill-conflicts": withResult(strategy =>
            skills.resolveAllConflictsWithPairing(pairing, strategy || "latest", namespaces())),
        "qlex:repair-skill-anomalies": withResult(() => skills.repairAnomalies(namespaces())),
        "qlex:install-memory-skill": withResult(async () => {
            const result = installSkill();
            await skills.scanLocalAsync(namespaces());
            return result;
        }),
        "qlex:memory-skill-status": () => memorySkillStatus(namespaces(), true),
        "qlex:memory-skill-doctor": input => runMemorySkillDoctor({ probe: Boolean(input?.probe), checkBinaries: input?.checkBinaries !== false }),
        "qlex:memory-context-assemble": input => memoryArchive.assembleContext(input || {}),
        "qlex:memory-index-resources": input => memoryArchive.indexProjectResources(input || {}),
        "qlex:skill-evolution-list": input => ({
            revisions: memoryArchive.listSkillRevisions(input || {}),
            diffs: memoryArchive.listConsolidationDiffs(input || {}),
        }),
        "qlex:skill-evolution-propose": input => memoryArchive.proposeSkillRevision(input || {}),
        "qlex:skill-evolution-review": input => memoryArchive.reviewSkillRevision(input || {}),
        "qlex:memory-raw-ingest": input => memoryArchive.ingestRawSources({
            ...(input || {}),
            customPaths: store.snapshot().collectorPaths,
        }),
        "qlex:memory-raw-reconcile": input => memoryArchive.getRawReconciliation(input || {}),
        "qlex:memory-raw-sessions": input => memoryArchive.listRawSessions(input || {}),
        "qlex:memory-raw-inspect": input => memoryArchive.inspectRawSession(input?.sessionUid || input?.id || "", input || {}),
        "qlex:memory-raw-migrate": input => memoryArchive.migrateRawParallel({
            ...(input || {}),
            customPaths: store.snapshot().collectorPaths,
        }),
        "qlex:memory-raw-cutover": input => memoryArchive.setRawMigrationCutover(input || {}),

        "qlex:compress-memory": async () => { await archive(); return broadcast(); },
        "qlex:read-memory-archive": input => memoryArchive.readEntry(input?.kind, input?.key),
        "qlex:memory-recall": input => memoryArchive.recallAsync(input?.query || "", input || {}),
        "qlex:memory-retain": withResult(input => memoryArchive.retain(input || {})),
        "qlex:memory-lesson": withResult(input => memoryArchive.saveLesson(input || {})),
        "qlex:memory-reflect": withResult(input => memoryArchive.reflect(input || {})),
        "qlex:memory-auto-forget": withResult(input => memoryArchive.autoForget(input || {})),
        "qlex:memory-profile": input => memoryArchive.profile(input || {}),
        "qlex:memory-diagnose": () => memoryArchive.diagnose(),
        "qlex:memory-graph": input => memoryArchive.graphQuery(input || {}),
        "qlex:memory-graph-3d": input => memoryArchive.exportGraph3D(input || {}),
        "qlex:memory-browse": input => memoryArchive.browse(input?.uri || "qlex://", input?.level || "L1"),
        "qlex:memory-forget": withResult(input => memoryArchive.forget(input?.id, input || {})),
        "qlex:set-memory-embedding-config": change(patch => store.setMemoryEmbedding(patch)),
        "qlex:test-memory-embedding": override => testMemoryEmbeddingConnection(
            normalizeMemoryEmbeddingConfig(override || {}, store.snapshot().memoryEmbedding)),
        "qlex:reindex-memory-embeddings": withResult(async opts => {
            const result = await memoryArchive.reindexEmbeddings({
                embeddingConfig: normalizeMemoryEmbeddingConfig(opts?.embeddingConfig || {}, store.snapshot().memoryEmbedding),
                force: Boolean(opts?.force),
                includeRollups: opts?.includeRollups !== false,
                allowFallback: opts?.allowFallback !== false,
            });
            store.markMemoryEmbeddingReindexed({ model: result.model, at: Date.now() });
            return result;
        }),
        "qlex:migrate-memory-hindsight": withResult(opts => memoryArchive.migrateToHindsightLayout(opts || {})),
        "qlex:set-memory-auto": change(enabled => store.setMemoryAutoCompress(enabled)),
        "qlex:set-memory-daily-time": change(time => store.setMemoryDailySettleTime(time)),
        "qlex:set-memory-llm-config": change(patch => store.setCenterMemoryLlm(patch)),
        "qlex:test-memory-llm": override => testMemoryLlmConnection(
            normalizeMemoryLlmConfig(override || {}, store.snapshot().centerMemoryLlm)),
        "qlex:consolidate-memory-now": withResult(async opts => {
            const snap = store.snapshot();
            const { result } = await memoryArchive.consolidateNow({
                llmConfig: snap.centerMemoryLlm,
                embeddingConfig: snap.memoryEmbedding,
                triggerReason: opts?.triggerReason || "manual",
                force: opts?.force !== false,
                deviceName: os.hostname(),
            });
            if (!result?.skipped) store.markCenterMemoryConsolidated({ at: Date.now() });
            return result;
        }),
        "qlex:read-consolidation-report": () => memoryArchive.readConsolidationReport(),

        "qlex:tailscale-scan": async () => { await tailscale.refreshAndDiscover(); return broadcast(); },
        "qlex:tailscale-start-embedded": change(input => tailscale.startEmbedded(input || {})),
        "qlex:tailscale-stop-embedded": change(() => tailscale.stopEmbedded()),
        "qlex:update-check": async force => {
            await updater.checkForUpdates({ force: Boolean(force) });
            return broadcast({ force: true });
        },
        "qlex:update-download": async () => { await updater.downloadUpdate(); return broadcast(); },
        "qlex:set-update-channel": async channel => {
            store.setUpdateChannel(channel);
            await updater.checkForUpdates({ force: true });
            return broadcast();
        },
        "qlex:set-auto-updates": change(enabled => store.setAutoCheckUpdates(enabled)),
        "qlex:configure-local": change(() => store.configure()),
        "qlex:enable-center": () => sync.changeRole(() => pairing.start()),
        "qlex:join-center": code => sync.changeRole(() => pairing.join(code)),
        "qlex:use-local": () => sync.changeRole(() => pairing.useLocal()),
        "qlex:refresh-pairing": async () => { await pairing.refresh(); return broadcast(); },
        "qlex:approve-device": change(id => pairing.decide(id, true)),
        "qlex:remove-device": change(id => pairing.decide(id, false)),
        "qlex:keep-running": change(enabled => store.setKeepRunning(enabled)),

        "qlex:add-discovered-project": async directory => {
            store.addProject(await discoveredDirectory(directory));
            return projectChanged();
        },
        "qlex:rename-project": input => {
            store.renameProject(input?.id, input?.name);
            return projectChanged();
        },
        "qlex:set-auto-save-projects": enabled => {
            const snap = store.setAutoSaveSyncedProjects(enabled);
            if (!enabled || !snap.remoteProjects.length) return broadcast();
            for (const project of snap.remoteProjects) {
                store.bindRemoteProject(project.syncId, "__default__");
            }
            return projectChanged();
        },
        "qlex:sync-memory-now": async () => {
            await refreshUsage();
            await archive();
            const remote = pairing.view().mode === "endpoint" ? await pairing.syncMemory({ reason: "manual" }) : null;
            return { remote, state: broadcast({ force: true }) };
        },
        "qlex:sync-projects-now": async () => {
            const remote = await pairing.syncProjects();
            void usage.refresh().then(() => broadcast()).catch(err => console.warn("QLEX usage:", err.message));
            return { remote, state: broadcast({ force: true }) };
        },
    };

    // Only native adapters call these after handling dialogs, clipboard or
    // window events. They must not be registered as raw renderer commands.
    const internal = {
        "qlex:update-appearance": change(patch => store.setAppearance(patch)),
        "qlex:window-toggle-pin": change(() => store.setAppearance({ alwaysOnTop: !store.snapshot().appearance.alwaysOnTop })),
        "qlex:save-window-bounds": bounds => { store.setWindowBounds(bounds); },
        "qlex:set-edge-dock": change(side => store.setEdgeDock(side)),
        "qlex:set-edge-dock-mode": change(mode => store.setEdgeDockMode(mode)),
        "qlex:dock-state": dockState,
        "qlex:set-memory-dir-path": async dir => {
            if (!dir) return desktopState();
            const resolved = await resolveDirectory(dir);
            if (memoryArchive.busy()) throw new Error("请等待当前记忆归档或整理完成后再切换目录。");
            store.setMemoryArchiveDir(resolved);
            memoryArchive.reloadIndex();
            await archive();
            return broadcast({ force: true });
        },
        "qlex:create-invite": host => invite(pairing.createInvite(host)),
        "qlex:copy-invite": () => invite(pairing.view().activeInvite?.code || pairing.createInvite()),
        "qlex:discovered-project-dir": discoveredDirectory,
        "qlex:project-by-id": id => store.projectById(id),
        "qlex:add-project-dir": async dir => {
            if (!store.snapshot().configured) throw new Error("请先完成首次设置");
            if (!dir) return desktopState();
            store.addProject(await resolveDirectory(dir));
            return projectChanged();
        },
        "qlex:remove-project-confirmed": id => {
            store.removeProject(id);
            return projectChanged();
        },
        "qlex:bind-suggested-project": input => {
            if (input?.directory !== "__default__") {
                const match = desktopState().projectAutoMatches[input?.syncId];
                if (!match?.directory || match.directory !== input?.directory) {
                    throw new Error("匹配目录已变更，请刷新项目列表或重新选择目录。");
                }
            }
            return internal["qlex:bind-remote-project"](input);
        },
        "qlex:bind-remote-project": async input => {
            if (!store.snapshot().configured) throw new Error("请先完成首次设置");
            const dir = input?.directory;
            if (!dir) throw new Error("缺少目标项目目录");
            store.bindRemoteProject(input.syncId, dir === "__default__" ? dir : await resolveDirectory(dir));
            return projectChanged();
        },
        "qlex:set-project-sync-dir-path": async dir => {
            if (!dir) return desktopState();
            store.setProjectSyncDir(await resolveDirectory(dir));
            return broadcast();
        },
    };
    return { shared, main, internal };
}

module.exports = { createClientCommands };
