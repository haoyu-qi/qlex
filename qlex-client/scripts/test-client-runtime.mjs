import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import { createSyncService, checked } from "../desktop/src/sync-service.js";
import { createClientCommands } from "../desktop/src/client-commands.js";
import { createBackgroundServices } from "../desktop/src/background-services.js";
import { createMemoryArchiver } from "../desktop/src/memory-archive.js";
import { DevicePairing } from "../desktop/src/pairing.js";
import { LocalStore } from "../desktop/src/state.js";
import { applyProjectFiles, packProjectFiles, getProjectMirrorDir, materializeMirrorToDirectory } from "../desktop/src/project-sync.js";

function temporaryHome(t) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "qlex-runtime-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    return home;
}

function fixture() {
    const settings = { configured: true, memoryAutoCompress: true, localSkillNamespaces: ["codex"] };
    const net = { mode: "local", peers: [] };
    const snapshots = [];
    const services = {
        store: { snapshot: () => structuredClone(settings) },
        usage: { refresh: async () => ({ phase: "ready" }), getMemorySignalDigest: () => "changed" },
        skills: {
            scanLocalAsync: async () => ({}),
            snapshot: () => ({ conflicts: 0, uniqueSkills: 3, missingLinks: 0 }),
        },
        memoryArchive: {
            compressNow: async () => ({ phase: "ready" }),
            snapshot: () => ({ phase: "ready", counts: { daily: 1, weekly: 1, monthly: 1 } }),
        },
        pairing: {
            view: () => net, refresh: async () => {},
            syncMemory: async () => ({}), syncProjects: async () => ({}),
        },
        tailscale: { startLanDiscovery() {}, refreshAndDiscover: async () => {} },
        updater: { checkForUpdates: async () => {} },
        broadcast: () => {
            const snapshot = { ...settings, syncStatus: services.sync.summary() };
            snapshots.push(snapshot);
            return snapshot;
        },
    };
    services.sync = createSyncService(services);
    return { services, settings, net, snapshots };
}

test("sync coalesces callers, reports partial failures and recovers on retry", async () => {
    const { services, net, snapshots } = fixture();
    Object.assign(net, { mode: "endpoint", online: true, endpoint: { status: "connected" } });
    let transfers = 0;
    services.pairing.syncProjects = async () => { transfers++; return { error: "未收到文件" }; };
    services.pairing.syncMemory = async () => { throw new Error("中心不可达"); };
    const first = services.sync.run();
    assert.equal(services.sync.run(), first);
    await assert.rejects(services.sync.changeRole(() => {}), /同步/);
    const failed = (await first).syncStatus;
    assert.equal(transfers, 1);
    assert.equal(failed.phase, "error");
    assert.match(failed.detail, /中心不可达/);
    assert.match(failed.detail, /未收到文件/);
    assert.equal(failed.time, 0);
    assert.ok(snapshots.some(s => s.syncStatus.label.startsWith("3/4")));
    assert.ok(!snapshots.some(s => s.syncStatus.phase === "synced"));

    services.pairing.syncMemory = services.pairing.syncProjects = async () => ({});
    assert.equal((await services.sync.run()).syncStatus.phase, "synced");
    net.endpoint.status = "pending";
    assert.equal((await services.sync.run()).syncStatus.phase, "pending");
});

test("failed capture does not archive stale content or suppress independent work", async () => {
    const { services } = fixture();
    let compressed = false;
    let scanned = false;
    services.usage.refresh = () => ({ phase: "partial", error: "采集异常" });
    services.memoryArchive.compressNow = () => { compressed = true; };
    services.skills.scanLocalAsync = () => { scanned = true; };
    const status = (await services.sync.run()).syncStatus;
    assert.equal(status.phase, "error");
    assert.match(status.detail, /采集异常/);
    assert.equal(compressed, false);
    assert.equal(scanned, true);
    await assert.rejects(checked(() => new Promise(() => {}), 5), /超时/);
});

test("scan finishing after a second settings change broadcasts fresh state", async () => {
    const { services, settings } = fixture();
    let finish;
    services.skills.scanLocalAsync = () => new Promise(resolve => { finish = resolve; });
    services.store.setLocalSkillNamespaces = list => {
        settings.localSkillNamespaces = list;
        return services.store.snapshot();
    };
    services.store.setKeepRunning = value => { settings.keepRunning = value; };
    const { main } = createClientCommands(services);
    const scan = main["qlex:set-skill-namespaces"](["agents"]);
    main["qlex:keep-running"](false);
    finish();
    assert.equal((await scan).keepRunning, false);
});

test("project transfers serialize changes, sharing a single queued pass", async () => {
    const pairing = new DevicePairing({});
    const resolvers = [];
    pairing.transferProjects = () => new Promise(resolve => resolvers.push(resolve));
    const first = pairing.syncProjects();
    assert.equal(pairing.syncProjects({ reuse: true }), first);
    const afterEdit = pairing.syncProjects();
    assert.equal(pairing.syncProjects(), afterEdit);
    assert.equal(resolvers.length, 1);
    resolvers[0]("first");
    await first;
    await flush();
    assert.equal(resolvers.length, 2);
    resolvers[1]("second");
    assert.equal(await afterEdit, "second");
});

test("batch cursor advances over disappeared files and distinguishes identical from failed writes", t => {
    const home = temporaryHome(t);
    fs.writeFileSync(path.join(home, "a.md"), "one");
    fs.writeFileSync(path.join(home, "b.md"), "two");
    const batch = packProjectFiles(home, ["missing.md", "a.md", "b.md"], { maxBatchBytes: 3 });
    assert.equal(batch.consumed, 2);
    assert.equal(batch.count, 1);
    const [item] = JSON.parse(gunzipSync(Buffer.from(batch.gzipBase64, "base64")));
    assert.equal(applyProjectFiles(home, [item]).failed, 0);
    const changed = applyProjectFiles(home, [{ ...item, hash: "bad" }]);
    assert.equal(changed.failed, 1);
    assert.equal(changed.written, 0);
    assert.equal(fs.readFileSync(path.join(home, "a.md"), "utf8"), "one");
});

test("settlement joins a normal compression and changing roots clears old archive entries", async t => {
    const home = temporaryHome(t);
    const store = new LocalStore(path.join(home, "state.json"));
    store.setMemoryArchiveDir(path.join(home, "old"));
    const archive = createMemoryArchiver({ home, getArchiveDir: () => store.snapshot().memoryArchiveDir });
    const [, settled] = await Promise.all([archive.compressNow(), archive.compressNow({ settle: true })]);
    const daily = settled.items.daily[0];
    assert.ok(JSON.parse(gunzipSync(fs.readFileSync(daily.gzPath))).settledAt);
    store.markDailySettled(daily.key);
    store.setMemoryArchiveDir(path.join(home, "new"));
    archive.reloadIndex();
    assert.equal(archive.snapshot().counts.daily, 0);
    assert.equal(store.snapshot().lastDailySettleDate, "");
    assert.throws(() => archive.readEntry("daily", daily.key), /未找到/);
});

test("daily jobs retry failed settlements, run once per day, answer CLI requests and stop cleanly", async t => {
    const { services, settings } = fixture();
    const home = temporaryHome(t);
    const cache = path.join(home, "cache");
    fs.mkdirSync(cache);
    settings.memoryArchiveDir = home;
    settings.memoryDailySettleTime = "21:00";
    settings.autoCheckUpdates = false;
    const dates = [];
    services.store.markDailySettled = key => {
        dates.push(key);
        settings.lastDailySettleDate = key;
    };
    let attempts = 0;
    services.memoryArchive.compressNow = async ({ settle }) => {
        if (settle && ++attempts === 1) return { phase: "error", error: "测试归档失败" };
        return { phase: "ready", counts: { daily: 1 } };
    };
    const warnings = t.mock.method(console, "warn", () => {});
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: new Date(2026, 10, 25, 21).getTime() });
    const background = createBackgroundServices(services);
    const advance = async ms => { t.mock.timers.tick(ms); await flush(); };
    background.start();
    background.start();
    await advance(1000);
    await advance(14_000);
    assert.deepEqual(dates, []);
    assert.match(warnings.mock.calls[0].arguments.join(" "), /测试归档失败/);
    await advance(15_000);
    await advance(30_000);
    assert.equal(attempts, 2);
    assert.deepEqual(dates, ["2026-11-25"]);
    fs.writeFileSync(path.join(cache, ".trigger-compress.json"), JSON.stringify({ id: "trigger", action: "compressNow" }));
    await advance(3000);
    const response = JSON.parse(fs.readFileSync(path.join(cache, ".trigger-result.json")));
    assert.equal(response.id, "trigger");
    assert.equal(response.ok, true);
    settings.lastDailySettleDate = "";
    background.stop();
    await advance(30_000);
    assert.equal(attempts, 2);
});

test("projects sharing a name keep distinct IDs and remote binding reserves a fresh directory", t => {
    const home = temporaryHome(t);
    const store = new LocalStore(path.join(home, "state.json"));
    const left = path.join(home, "left", "same");
    const right = path.join(home, "right", "same");
    const root = path.join(home, "synced");
    const existing = path.join(root, "same");
    for (const dir of [left, right, existing]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(existing, "TODO.md"), "local");
    store.update({ projectSyncDir: root });
    store.addProject(left);
    store.addProject(right);
    store.mergeSharedProjects({ projects: [] });
    assert.equal(new Set(store.snapshot().projects.map(p => p.syncId)).size, 2);
    const remote = {
        syncId: "proj-other", name: "same",
        contextFiles: [{ name: "TODO.md", content: "from remote", mtimeMs: Date.now() + 5000 }],
    };
    store.mergeSharedProjects({ projects: [remote] });
    assert.throws(() => store.bindRemoteProject(remote.syncId, left), /已绑定/);
    assert.equal(fs.existsSync(path.join(left, "TODO.md")), false);
    store.bindRemoteProject(remote.syncId, "__default__");
    assert.equal(fs.readFileSync(path.join(existing, "TODO.md"), "utf8"), "local");
    assert.equal(fs.readFileSync(path.join(root, "same-2", "TODO.md"), "utf8"), "from remote");
    const next = store.mergeSharedProjects({ projects: [{ ...remote, syncId: "proj-third" }] }, { autoBindDir: root });
    assert.equal(next.autoBound, 1);
    assert.equal(fs.readFileSync(path.join(root, "same-3", "TODO.md"), "utf8"), "from remote");
});

test("project transfers skip linked subdirectories and keep originals when backup fails", t => {
    const home = temporaryHome(t);
    const root = path.join(home, "project");
    const external = path.join(home, "external");
    const blocked = path.join(home, "blocked");
    for (const dir of [root, external]) {
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, "a.md"), "original");
    }
    fs.writeFileSync(blocked, "file");
    fs.symlinkSync(external, path.join(root, "link"), process.platform === "win32" ? "junction" : "dir");
    const item = { path: "a.md", data: Buffer.from("new").toString("base64"), mtimeMs: Date.now() + 5000 };
    assert.equal(applyProjectFiles(root, [item], "project", blocked).failed, 1);
    assert.equal(fs.readFileSync(path.join(root, "a.md"), "utf8"), "original");
    assert.equal(packProjectFiles(root, ["link/a.md"]).count, 0);
    const linked = [{ ...item, path: "link/a.md" }, { ...item, path: "link/b.md" }];
    assert.equal(applyProjectFiles(root, linked, "project", path.join(home, "backups")).failed, 2);
    assert.equal(fs.readFileSync(path.join(external, "a.md"), "utf8"), "original");
    assert.equal(fs.existsSync(path.join(external, "b.md")), false);
});

test("mirror directories distinguish Chinese IDs and restore files across batches", t => {
    const home = temporaryHome(t);
    const mirror = getProjectMirrorDir(home, "proj_云传");
    assert.notEqual(mirror, getProjectMirrorDir(home, "proj_灵镜"));
    assert.equal(getProjectMirrorDir(home, "proj_demo"), path.join(home, "project-mirror", "proj_demo"));
    fs.mkdirSync(mirror, { recursive: true });
    for (let i = 0; i < 85; i++) fs.writeFileSync(path.join(mirror, i + ".md"), String(i));
    const target = path.join(home, "target");
    const result = materializeMirrorToDirectory(home, "proj_云传", target);
    assert.equal(result.written, 85);
    assert.equal(result.failed, 0);
    assert.equal(fs.readFileSync(path.join(target, "84.md"), "utf8"), "84");
    assert.equal(materializeMirrorToDirectory(home, "proj_灵镜", target).written, 0);
});

test("legacy duplicate IDs retain both bindings until resolved and never delete the surviving project", t => {
    const home = temporaryHome(t);
    const store = new LocalStore(path.join(home, "state.json"));
    const projects = ["a", "b"].map(id => ({ id, syncId: "proj_shared", name: "shared", directory: path.join(home, id) }));
    store.update({ projects });
    assert.throws(() => store.refreshLocalProjectsMetadata(), /重复的同步 ID/);
    assert.throws(() => store.exportSharedProjects(), /重复的同步 ID/);
    assert.throws(() => store.mergeSharedProjects([]), /重复的同步 ID/);
    assert.equal(store.snapshot().projects.length, 2);
    store.removeProject("b");
    assert.equal(store.exportSharedProjects().projects.length, 1);
    assert.equal(store.snapshot().deletedProjects.length, 0);
});
