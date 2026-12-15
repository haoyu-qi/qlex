import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../", import.meta.url));
const file = name => path.join(root, name);
const version = JSON.parse(fs.readFileSync(file("package.json"))).version;

test("both renderer adapters expose the same functions and forward payloads", async () => {
    let electron;
    const invoke = async (method, params) => ({ method, params });
    const contextBridge = { exposeInMainWorld(name, api) {
        assert.equal(name, "qlex");
        electron = api;
    } };
    vm.runInNewContext(fs.readFileSync(file("desktop/src/preload.js"), "utf8"), {
        exports: {}, require: () => ({ contextBridge, ipcRenderer: { invoke } }),
    });
    const window = { __TAURI_INTERNALS__: { invoke } };
    vm.runInNewContext(fs.readFileSync(file("desktop/ui/tauri-bridge.js"), "utf8"), { window });
    const api = window.qlex;
    assert.deepEqual(Object.keys(api).sort(), Object.keys(electron).sort());
    assert.ok(Object.keys(api).length >= 90);
    for (const [name, fn] of Object.entries(api)) {
        assert.equal(typeof fn, "function", name);
        if (name.startsWith("on")) continue;
        if (["setEdgeDock", "setEdgeDockMode", "dockPin", "dockDismiss"].includes(name)) {
            await assert.rejects(fn(), /暂不支持/);
            continue;
        }
        const args = ["arg1", "arg2"];
        const tauri = await fn(...args);
        if (tauri.method === "qlex_bridge_call" && !name.startsWith("dock")) {
            const expected = await electron[name](...args);
            assert.equal(tauri.params.method, expected.method, name);
            assert.equal(JSON.stringify(tauri.params.params), JSON.stringify(expected.params ?? null), name);
        }
    }
});

test("renderer event subscriptions expose only the payload and can be cancelled during startup", async () => {
    const received = [];
    const ipcRenderer = new EventEmitter();
    let electron;
    const contextBridge = { exposeInMainWorld(_name, api) { electron = api; } };
    vm.runInNewContext(fs.readFileSync(file("desktop/src/preload.js"), "utf8"), {
        exports: {}, require: () => ({ contextBridge, ipcRenderer }),
    });
    const off = electron.onStateChanged((...args) => received.push(args));
    ipcRenderer.emit("qlex:state-changed", { sender: "private" }, "first");
    off();
    off();
    assert.equal(ipcRenderer.listenerCount("qlex:state-changed"), 0);
    let handler;
    let listening;
    const operations = [];
    const window = { __TAURI_INTERNALS__: {
        transformCallback(fn) { handler = fn; return 32; },
        unregisterCallback(id) { operations.push(["release", id]); },
        invoke(name, args) {
            if (name === "plugin:event|listen") return new Promise(resolve => { listening = resolve; });
            operations.push([name, args.eventId]);
        },
    } };
    vm.runInNewContext(fs.readFileSync(file("desktop/ui/tauri-bridge.js"), "utf8"), { window });
    const cancel = window.qlex.onStateChanged((...args) => received.push(args));
    handler({ payload: "second", id: 11 });
    cancel();
    cancel();
    handler({ payload: "late" });
    listening(11);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(received, [["first"], ["second"]]);
    assert.deepEqual(operations, [["plugin:event|unlisten", 11], ["release", 32]]);
});

test("daemon handles concurrent changes, isolates native operations and recalls the retained record", { timeout: 20_000 }, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "qlex-bridge-test-"));
    const dataDir = path.join(home, "data");
    const child = spawn(process.execPath, [
        file("desktop/src/bridge-daemon.js"), "--data-dir", dataDir, "--version", version, "--no-background", "--no-tray",
    ], {
        // --data-dir alone does not isolate Documents and the nine skill locations.
        env: { ...process.env, HOME: home, USERPROFILE: home, QLEX_MEMORY_DIR: path.join(home, "Documents/QLEX-Memory") },
        stdio: ["pipe", "pipe", "inherit"],
    });
    const exited = once(child, "close");
    t.after(async () => {
        if (child.exitCode === null) child.kill();
        await exited;
        fs.rmSync(home, { recursive: true, force: true });
    });

    const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    const pending = new Map();
    let nextId = 1;
    const call = (method, params = null) => new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
    const renderer = (method, params) => call("qlex:renderer-call", { method, params });
    const events = [];
    const ready = once(lines, "line");
    lines.on("line", line => {
        const msg = JSON.parse(line);
        if (msg.event) {
            events.push(msg);
            return;
        }
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.ok) resolve(msg.result);
        else reject(new Error(msg.error));
    });
    lines.on("close", () => {
        for (const { reject } of pending.values()) reject(new Error("Daemon closed stdout"));
    });
    assert.equal(JSON.parse((await ready)[0]).event, "qlex:bridge-ready");
    const initial = await call("qlex:state");
    assert.equal(initial.runtime, "tauri");
    assert.equal(initial.trayAvailable, false);
    assert.equal(initial.version, version);
    assert.equal(initial.appearance.winBackdrop, "mica");
    assert.equal(path.relative(home, initial.memoryArchiveDir), path.join("Documents", "QLEX-Memory"));

    child.stdin.write("null\nnot-json\n");
    await assert.rejects(call("toString"), /Unknown bridge method/);
    await assert.rejects(renderer("qlex:remove-project-confirmed", "fake"), /原生窗口/);
    await assert.rejects(renderer("qlex:keep-running", "false"), /后台运行/);
    assert.equal((await renderer("qlex:configure-local")).configured, true);
    await assert.rejects(call("qlex:bind-suggested-project", { syncId: "stale", directory: home }), /匹配目录已变更/);
    await renderer("qlex:set-skill-sync", false);
    const secret = "test-only-private-value-1234";
    const bounds = { x: -15, y: 12, width: 2050, height: 1450 };
    await Promise.all([
        renderer("qlex:set-skill-namespaces", ["codex"]),
        call("qlex:save-window-bounds", bounds),
        call("qlex:update-appearance", { winBackdrop: "acrylic", themePreset: "porcelain" }),
        call("qlex:window-toggle-pin"),
        renderer("qlex:set-memory-llm-config", { apiKey: secret }),
        renderer("qlex:set-memory-embedding-config", { apiKey: secret }),
        renderer("qlex:keep-running", false),
    ]);
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, "state.json")));
    assert.equal(saved.deviceId, initial.deviceId);
    assert.equal(saved.appearance.winBackdrop, "acrylic");
    assert.equal(saved.appearance.alwaysOnTop, true);
    assert.equal(saved.appearance.themePreset, "porcelain");
    assert.deepEqual(saved.windowBounds, bounds);
    assert.equal(saved.keepRunning, false);
    assert.equal(saved.memoryEmbedding.apiKey, secret);
    assert.equal(saved.centerMemoryLlm.apiKey, secret);

    const retain = await renderer("qlex:memory-retain", {
        title: "Rust Tauri Bridge Test",
        content: "QLEX Tauri v2 uses NDJSON stdio bridge for Phase 1 memory engine.",
        project: "qlex",
    });
    const id = retain.result.item.id;
    assert.ok(id);
    const recall = await renderer("qlex:memory-recall", { query: "Tauri NDJSON", limit: 5 });
    assert.ok(recall.results.some(item => item.id === id), "must recall the record just retained");
    const archived = await renderer("qlex:compress-memory");
    assert.ok(archived.memoryArchive.counts.daily > 0);
    const updates = events.filter(e => e.event === "qlex:state-changed");
    assert.ok(updates.length > 0);
    assert.equal(JSON.stringify(updates).includes(secret), false);
    assert.equal(JSON.stringify(archived).includes(secret), false);
    assert.equal(fs.existsSync(path.join(home, ".codex/skills")), false);

    child.stdin.end();
    assert.equal((await exited)[0], 0);
});
