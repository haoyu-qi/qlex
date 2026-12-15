"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { evaluateConsolidationSchedule } = require("./memory-consolidator");
const { checked } = require("./sync-service");

function dateKey(date) {
    const pad = n => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function createBackgroundServices({
    store, pairing, usage, skills, memoryArchive, tailscale, updater, sync,
    broadcast, installSkill,
}) {
    const timers = new Set();
    const running = new Set();
    let active = false;
    let lastDigest = "";
    let lastArchive = 0;

    const connected = () => {
        const net = pairing.view();
        return net.mode === "endpoint" && net.endpoint?.status === "connected";
    };
    const refreshUsage = () => checked(() => usage.refresh(), 30_000);
    const compress = (settle = false) => checked(() => memoryArchive.compressNow({ settle }), 25_000);

    // Use the function itself as the key for both the initial and recurring tick.
    async function run(task) {
        if (!active || running.has(task)) return;
        running.add(task);
        try { await task(); }
        catch (err) { console.warn(`QLEX ${task.name}:`, err.message); }
        finally { running.delete(task); }
    }

    function schedule(task, ms, once = false) {
        const callback = () => {
            if (once) timers.delete(timer);
            void run(task);
        };
        const timer = (once ? setTimeout : setInterval)(callback, ms);
        timer.unref?.();
        timers.add(timer);
    }

    async function heartbeat() {
        if (sync.busy() || pairing.view().mode === "local") return;
        const before = pairing.view();
        await pairing.refresh();
        if (before.online !== pairing.view().online || before.mode === "center") broadcast();
    }

    async function ingest() {
        if (sync.busy()) return;
        await refreshUsage();
        if (!active) return;
        const digest = usage.getMemorySignalDigest();
        const changed = digest !== lastDigest;
        if (store.snapshot().memoryAutoCompress !== false && (changed || Date.now() - lastArchive >= 1_800_000)) {
            await compress();
            lastArchive = Date.now();
            lastDigest = digest;
            if (active && connected()) await pairing.syncMemory({ reason: changed ? "auto-ingest" : "post-compress" });
        }
        broadcast();
    }

    async function refreshSkills() {
        const snap = store.snapshot();
        if (sync.busy() || !snap.skillSyncEnabled) return;
        await skills.refresh(pairing, snap.localSkillNamespaces);
        broadcast();
    }

    async function syncEndpoint(reason) {
        if (!active || sync.busy() || !connected()) return;
        await Promise.all([pairing.syncMemory({ reason }), pairing.syncProjects({ reuse: true })]);
    }

    async function startup() {
        if (pairing.view().mode === "center") {
            try { await pairing.start(); }
            catch (err) { console.warn("QLEX center:", err.message); }
            broadcast();
        }
        if (!active || sync.busy()) return;
        if (store.snapshot().skillSyncEnabled) {
            try { installSkill(); }
            catch (err) { console.warn("QLEX memory skill:", err.message); }
        }
        await Promise.all([
            run(heartbeat),
            run(ingest),
            skills.scanLocalAsync(store.snapshot().localSkillNamespaces)
                .catch(err => console.warn("QLEX skill scan:", err.message)),
        ]);
        if (!active || sync.busy()) return;
        broadcast();
        if (pairing.view().mode !== "endpoint" || connected()) {
            await pairing.syncProjects({ reuse: true }).catch(err => console.warn("QLEX projects:", err.message));
        }
        // For local and center mode the passive scan above is sufficient.
        if (connected()) await run(refreshSkills);
        broadcast();
    }

    async function settleDaily() {
        if (sync.busy()) return;
        const snap = store.snapshot();
        const now = new Date();
        const today = dateKey(now);
        const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(snap.memoryDailySettleTime);
        if (!match || !snap.memoryAutoCompress || snap.lastDailySettleDate === today ||
            now.getHours() * 60 + now.getMinutes() < Number(match[1]) * 60 + Number(match[2])) return;
        await refreshUsage();
        const latest = store.snapshot();
        if (!active || !latest.memoryAutoCompress || latest.memoryDailySettleTime !== snap.memoryDailySettleTime ||
            latest.memoryArchiveDir !== snap.memoryArchiveDir || latest.lastDailySettleDate === today) return;
        await compress(true);
        if (store.snapshot().memoryArchiveDir !== snap.memoryArchiveDir) return;
        store.markDailySettled(today);
        broadcast({ force: true });
        if (active && connected()) await pairing.syncMemory({ reason: "daily-settle" });
    }

    async function consolidate() {
        if (sync.busy() || pairing.view().mode !== "center") return;
        if (!evaluateConsolidationSchedule(store.snapshot().centerMemoryLlm).due) return;
        await refreshUsage();
        await compress();
        const snap = store.snapshot();
        const slot = evaluateConsolidationSchedule(snap.centerMemoryLlm);
        if (!active || !slot.due || pairing.view().mode !== "center") return;
        const { result } = await memoryArchive.consolidateNow({
            llmConfig: snap.centerMemoryLlm, embeddingConfig: snap.memoryEmbedding,
            triggerReason: slot.reason, force: false, deviceName: os.hostname(),
        });
        store.markCenterMemoryConsolidated({
            slotKey: slot.slotKey,
            at: result?.skipped ? (snap.centerMemoryLlm.lastConsolidatedAt || Date.now()) : Date.now(),
        });
        broadcast({ force: true });
    }

    // Local qlex_memory.mjs compress --desktop request/response protocol.
    async function checkTrigger() {
        const root = store.snapshot().memoryArchiveDir;
        const file = path.join(root, "cache", ".trigger-compress.json");
        if (!fs.existsSync(file)) return;
        let request;
        try { request = JSON.parse(fs.readFileSync(file, "utf8")); }
        catch { return; } // The CLI may still be writing the request.
        fs.unlinkSync(file);
        if (request?.action !== "compressNow") return;

        const result = { id: request.id || "", ok: false };
        try {
            if (request.refreshUsage !== false) await refreshUsage();
            if (!active || root !== store.snapshot().memoryArchiveDir) throw new Error("归档目录已切换，请重试。");
            const index = await compress(Boolean(request.settle));
            if (request.settle) store.markDailySettled(dateKey(new Date()));
            if (request.syncMemory !== false && connected()) await pairing.syncMemory({ reason: "desktop" });
            const latest = index.items?.daily?.[0];
            Object.assign(result, {
                ok: true, counts: index.counts, ingestedItems: index.ingestedItems || 0,
                latestDaily: latest ? { key: latest.key, sub: latest.sub, mdPath: latest.mdPath } : null,
            });
        } catch (err) {
            result.error = err.message;
        }
        result.completedAt = Date.now();
        fs.writeFileSync(path.join(root, "cache", ".trigger-result.json"), JSON.stringify(result, null, 2));
        broadcast({ force: true });
    }

    async function wake() {
        if (sync.busy()) return;
        await run(heartbeat);
        await Promise.all([syncEndpoint("wake-resume"), run(settleDaily), run(consolidate)]);
        if (connected()) await run(refreshSkills);
        broadcast();
    }

    async function checkUpdates() {
        if (store.snapshot().autoCheckUpdates !== false) await updater.checkForUpdates();
    }

    const discover = () => tailscale.refreshAndDiscover();
    const periodic = () => syncEndpoint("periodic");

    function start() {
        if (active) return;
        active = true;
        tailscale.startLanDiscovery();
        void run(discover);
        schedule(startup, 220, true);
        schedule(heartbeat, 10_000);
        schedule(discover, 45_000);
        schedule(periodic, 60_000);
        schedule(ingest, 300_000);
        schedule(refreshSkills, 300_000);
        schedule(settleDaily, 15_000, true);
        schedule(settleDaily, 30_000);
        schedule(consolidate, 20_000, true);
        schedule(consolidate, 30_000);
        schedule(checkTrigger, 3_000);
        schedule(checkUpdates, 12_000, true);
        schedule(checkUpdates, 6 * 3_600_000);
    }

    function stop() {
        active = false;
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
    }

    return { start, stop, resume: () => { if (active) schedule(wake, 3_000, true); } };
}

module.exports = { createBackgroundServices };
