"use strict";
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash, randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { buildAdapterMatrix } = require("./adapters.cjs");

function fingerprint(dir, files) {
    try {
        const hash = createHash("sha256");
        for (const rel of files) {
            const file = path.join(dir, rel);
            if (!fs.lstatSync(file).isFile()) return null;
            hash.update(fs.readFileSync(file)).update("\0");
        }
        return hash.digest("hex");
    } catch { return null; }
}

// The probe runs only identical local copies against a throwaway archive.
// A CLI pass is deliberately separate from host discovery and hook support.
module.exports = function doctor({ roots, files, probe, core, home = os.homedir(), checkBinaries = true, referenceHash = null }) {
    const reference = referenceHash || fingerprint(path.dirname(__dirname), files);
    const entries = Object.entries(roots).map(([namespace, root]) => {
        const dir = path.join(home, root, "qlex-memory");
        const hash = fingerprint(dir, files);
        return { namespace, dir, deployed: !!hash, matches: !!hash && hash === reference, cli: "untested" };
    });
    const shared = entries.find(e => e.namespace === "agents");
    const codex = entries.find(e => e.namespace === "codex");
    const duplicateCandidates = shared?.matches && codex?.matches
        ? [{ host: "codex", prefer: "agents", redundant: "codex", action: "verify-host-before-removing" }] : [];
    let verifiedAt = null;
    if (probe) {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "qlex-probe-"));
        try {
            const engine = core.createCognitiveMemoryEngine({ getArchiveDir: () => tmp });
            const marker = randomUUID();
            const project = "QlexProbe";
            const { item } = engine.retain({ content: "QLEX 接续验证 " + marker, project });
            for (const entry of entries.filter(e => e.matches)) {
                const startedAt = Date.now();
                const run = (...args) => JSON.parse(execFileSync(process.execPath,
                    [path.join(entry.dir, "scripts/qlex_memory.mjs"), ...args, "--dir", tmp, "--json"],
                    { cwd: tmp, encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "pipe"] }));
                try {
                    const hits = run("recall", marker, "--project", project);
                    const hit = hits.results.find(r => r.id === item.id);
                    const full = hit && run("get", hit.uri, "--project", project);
                    entry.cli = full?.id === item.id && full.l2.includes(marker) ? "passed" : "failed";
                    entry.latencyMs = Date.now() - startedAt;
                } catch (error) {
                    entry.cli = "failed";
                    entry.error = error.code || "cli-probe-failed";
                }
            }
            verifiedAt = Date.now();
        } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    }
    const { adapters, frontendBackends } = buildAdapterMatrix({ entries, home, checkBinaries, verifiedAt });
    return {
        runtime: { node: process.versions.node, path: process.execPath, sqlite: !!process.versions.sqlite },
        entries,
        adapters,
        frontendBackends,
        duplicateCandidates,
        matched: entries.filter(e => e.matches).length,
        passed: entries.filter(e => e.cli === "passed").length,
        hostDiscovery: "untested",
        automaticRecall: "untested",
        automaticCapture: "untested",
        verifiedAt,
    };
};
