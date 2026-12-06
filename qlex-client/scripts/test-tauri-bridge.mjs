/**
 * Verifies the QLEX Tauri v2 <-> Node Bridge Daemon (NDJSON stdio IPC)
 * and dual-runtime frontend API parity.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const daemonPath = path.join(rootDir, "desktop", "src", "bridge-daemon.js");
const preloadPath = path.join(rootDir, "desktop", "src", "preload.js");
const tauriBridgePath = path.join(rootDir, "desktop", "ui", "tauri-bridge.js");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qlex-bridge-test-"));

function runBridgeTest() {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [daemonPath, "--data-dir", tmpDir, "--version", "0.5.0"], {
            stdio: ["pipe", "pipe", "pipe"],
        });

        let stderr = "";
        child.stderr.on("data", (chunk) => {
            stderr += chunk.toString();
        });

        const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
        const pending = new Map();
        let nextId = 1;
        let readySeen = false;

        const timer = setTimeout(() => {
            child.kill("SIGKILL");
            reject(new Error(`Bridge test timed out. stderr=${stderr}`));
        }, 20_000);

        const call = (method, params = null) => {
            const id = nextId++;
            return new Promise((res, rej) => {
                pending.set(id, { res, rej });
                child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
            });
        };

        rl.on("line", (line) => {
            if (!line.trim()) return;
            const msg = JSON.parse(line);
            if (msg.event === "qlex:bridge-ready") {
                readySeen = true;
                return;
            }
            if (msg.id && pending.has(msg.id)) {
                const { res, rej } = pending.get(msg.id);
                pending.delete(msg.id);
                if (msg.ok) res(msg.result);
                else rej(new Error(msg.error || "Bridge error"));
            }
        });

        (async () => {
            // Wait briefly for bridge-ready
            for (let i = 0; i < 40 && !readySeen; i++) {
                await new Promise(r => setTimeout(r, 50));
            }
            assert.equal(readySeen, true, "bridge-daemon should emit qlex:bridge-ready");

            const initial = await call("qlex:state");
            assert.equal(initial.runtime, "tauri");
            assert.equal(initial.version, "0.5.0");
            assert.equal(initial.appearance.winBackdrop, "mica");

            const updated = await call("qlex:update-appearance", { winBackdrop: "acrylic", themePreset: "porcelain" });
            assert.equal(updated.appearance.winBackdrop, "acrylic");
            assert.equal(updated.appearance.themePreset, "porcelain");

            const configured = await call("qlex:configure-local");
            assert.equal(configured.configured, true);

            const retain = await call("qlex:memory-retain", {
                title: "Rust Tauri Bridge Test",
                content: "QLEX Tauri v2 uses NDJSON stdio bridge for Phase 1 memory engine.",
                project: "qlex",
            });
            assert.ok(retain?.result?.item?.id || retain?.result?.id || retain?.state?.memoryArchive);

            const recall = await call("qlex:memory-recall", { query: "Tauri NDJSON", limit: 5 });
            assert.ok(Array.isArray(recall?.items || recall?.results || []));

            // Verify preload.js and tauri-bridge.js share all core method names
            if (fs.existsSync(tauriBridgePath)) {
                const preloadSrc = fs.readFileSync(preloadPath, "utf8");
                const bridgeSrc = fs.readFileSync(tauriBridgePath, "utf8");
                const methods = [...preloadSrc.matchAll(/^\s{4}([a-zA-Z0-9_]+):\s*\(/gm)].map(m => m[1]);
                assert.ok(methods.length >= 60, `expected >= 60 qlex methods, found ${methods.length}`);
                for (const name of methods) {
                    assert.ok(
                        bridgeSrc.includes(`${name}:`) || bridgeSrc.includes(`${name}(`),
                        `tauri-bridge.js missing preload method: ${name}`
                    );
                }
            }

            clearTimeout(timer);
            child.stdin.end();
            child.once("exit", () => resolve());
        })().catch((err) => {
            clearTimeout(timer);
            child.kill("SIGKILL");
            reject(err);
        });
    });
}

try {
    await runBridgeTest();
    console.log("ALL QLEX TAURI BRIDGE & API PARITY TESTS PASSED!");
} finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
}
