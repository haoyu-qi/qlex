"use strict";

// Tauri adapter. Stdout is reserved for NDJSON responses and events.
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const { createDesktopRuntime } = require("./desktop-runtime");

function parseArg(flag, fallback) {
    const idx = process.argv.indexOf(flag);
    return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const version = parseArg("--version", require("../../package.json").version);
const dataDir = parseArg("--data-dir", path.join(os.homedir(), ".qlex-desktop"));
const send = message => process.stdout.write(JSON.stringify(message) + "\n");
const client = createDesktopRuntime({
    userDataDir: dataDir, version, runtime: "tauri",
    shellState: () => ({ trayAvailable: !process.argv.includes("--no-tray") }),
    onState: payload => send({ event: "qlex:state-changed", payload }),
    onUpdateFound: payload => send({ event: "qlex:update-found", payload }),
});

const { shared, main, internal } = client.commands;
const renderer = { ...shared, ...main, "qlex:dock-state": client.dockState };
const handlers = {
    ...shared, ...main, ...internal,
    "qlex:renderer-call": input => {
        const method = input?.method;
        if (typeof method !== "string" || !Object.hasOwn(renderer, method)) {
            throw new Error("此操作需要原生窗口处理。");
        }
        return renderer[method](input.params);
    },
};

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async line => {
    let request;
    try { request = JSON.parse(line); }
    catch { return; }
    if (!Number.isSafeInteger(request?.id)) return;
    const { id, method, params } = request;
    try {
        if (typeof method !== "string" || !Object.hasOwn(handlers, method)) {
            throw new Error(`Unknown bridge method: ${method}`);
        }
        const result = await handlers[method](params);
        send({ id, ok: true, result: result ?? null });
    } catch (err) {
        send({ id, ok: false, error: err?.message || String(err) });
    }
});

function shutdown() {
    client.close();
    process.exit(0);
}

rl.on("close", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
if (!process.argv.includes("--no-background")) client.background.start();
send({ event: "qlex:bridge-ready", payload: { version, dataDir } });
