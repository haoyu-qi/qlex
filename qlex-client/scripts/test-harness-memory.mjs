import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import test from "node:test";
import { createCognitiveMemoryEngine } from "../desktop/src/memory-core.js";
import { installMemorySkill } from "../desktop/src/memory-skill.js";

const run = promisify(execFile);
function fixture(t) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "QLEX 验收 "));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const dir = path.join(home, "共享库");
    const engine = createCognitiveMemoryEngine({ getArchiveDir: () => dir, home });
    const { installed, failed, status } = installMemorySkill({ home });
    assert.deepEqual(failed, []);
    const cli = (...args) => JSON.parse(execFileSync(process.execPath,
        [status.cliPath, ...args, "--dir", dir, "--json"],
        { env: { ...process.env, HOME: home, USERPROFILE: home }, cwd: home, stdio: ["ignore", "pipe", "pipe"] }));
    const entries = installed.filter(e => e.namespace !== "agents");
    const snapshot = () => ({
        rollups: JSON.parse(gunzipSync(fs.readFileSync(engine.pathsOf().rollupsStore))).rollups,
        sessions: JSON.parse(fs.readFileSync(engine.pathsOf().sessionsFile)).sessions,
    });
    return { home, dir, engine, cli, status, entries, snapshot };
}

test("diagnostics, portable launcher and local edit protection", t => {
    const { home, dir, cli, status } = fixture(t);
    const check = cli("doctor");
    assert.equal(check.matched, 9);
    assert.equal(check.passed, 0);
    assert.equal(check.hostDiscovery, "untested");
    assert.equal(check.duplicateCandidates.length, 1);
    assert.equal(cli("doctor", "--probe").passed, 9);
    cli("health");
    assert.ok(!fs.existsSync(dir), "read-only probes must not create the target archive");
    if (process.platform !== "win32") {
        const shell = path.join(path.dirname(status.cliPath), "qlex-memory.sh");
        const health = execFileSync("/bin/sh", [shell, "health", "--dir", dir, "--json"],
            { env: { HOME: home, PATH: "/usr/bin:/bin", QLEX_NODE: process.execPath } });
        assert.ok(JSON.parse(health).ok);
    }
    const custom = path.join(home, ".codex/skills/qlex-memory/SKILL.md");
    fs.appendFileSync(custom, "\nlocal changes");
    const res = installMemorySkill({ home });
    assert.equal(res.failed.length, 1);
    assert.equal(res.failed[0].namespace, "codex");
    assert.ok(fs.readFileSync(custom, "utf8").endsWith("local changes"));
    assert.equal(cli("doctor").duplicateCandidates.length, 0);
});

test("project isolation includes direct ID, expansion, graph, profile, directories and deleted data", async t => {
    const { cli, engine } = fixture(t);
    const project = "ProbeAlpha";
    const shared = { bank: "world", factKey: "default-runtime" };
    const a = engine.retain({ ...shared, project, title: "渲染器", content: "ProbeAlpha 采用 Electron 打包桌面应用。".repeat(35) }).item;
    const b = engine.retain({ ...shared, project: "ProbeBeta", scope: "user", title: "NeverExposeBeta", content: "NeverExposeBeta uses Redis", triples: [{ subject: "NeverExposeBeta", predicate: "uses", object: "Redis" }] }).item;
    assert.notEqual(a.id, b.id);
    assert.equal(engine.getById(a.uri, { project }).id, a.id);
    assert.equal(engine.getById(b.uri, { project }), null);
    assert.throws(() => cli("get", b.uri, "--project", project));
    assert.throws(() => cli("get", b.uri, "--project", ""));
    assert.throws(() => cli("delete", b.id, "--project", project));
    assert.throws(() => cli("browse", b.uri, "--project", project));
    assert.throws(() => cli("timeline", "--project", project));
    assert.equal(cli("get", a.id, "--project", project, "--level", "L0").l2, undefined);
    const expanded = cli("recall", "--expand", [a.uri, b.id].join(","), "--project", project, "--level", "L0");
    assert.deepEqual(expanded.results.map(x => x.id), [a.id]);
    assert.equal(expanded.results[0].l1, undefined);
    for (const args of [["graph"], ["graph-3d"], ["profile"], ["browse"], ["browse", "qlex://categories"],
        ["recall", "NeverExposeBeta"], ["resume", "NeverExposeBeta"]]) {
        const { query: _query, ...payload } = cli(...args, "--project", project);
        assert.doesNotMatch(JSON.stringify(payload), /NeverExposeBeta|ProbeBeta|Redis/);
    }
    const before = fs.readFileSync(engine.pathsOf().itemsStore);
    const { sessionId } = engine.openSession({ project });
    const turn = await engine.startTurn({ sessionId, query: "渲染器 Electron", budget: 900 });
    assert.ok(turn.hits.some(h => h.id === a.id && h.l1));
    assert.ok(turn.tokensUsed <= 900);
    assert.deepEqual(fs.readFileSync(engine.pathsOf().itemsStore), before);
    assert.throws(() => engine.openSession({ sessionId, project: "ProbeBeta" }));
    const event = { sessionId, turnId: turn.turnId, query: "渲染器 Electron", answer: "OK" };
    assert.throws(() => engine.completeTurn({ ...event, project: "ProbeBeta" }));
    const done = engine.completeTurn(event);
    assert.equal(engine.browse(done.uri, "L0", { project }).item.l2, undefined);
    assert.equal(engine.getById(done.uri, { project: "ProbeBeta" }), null);
    engine.forget(a.id);
    assert.equal(engine.getById(a.id), null);
    assert.equal(engine.recall("", { expandIds: [a.id], project, includeSuperseded: true }).results.length, 0);
    assert.throws(() => engine.browse(a.uri, "L2"));
});

test("8 processes write via distinct installed engines while desktop compresses, including duplicate deliveries", async t => {
    const { entries, dir, engine, snapshot } = fixture(t);
    const count = Number(process.env.QLEX_STRESS_TURNS || 5);
    const worker = `
        const [modulePath, dir, source, count] = process.argv.slice(1);
        const engine = require(modulePath).createCognitiveMemoryEngine({ getArchiveDir: () => dir });
        const { sessionId } = engine.openSession({ project: "ProbeAlpha", source });
        const ids = [];
        for (let i=0; i<Number(count); ++i) {
            const event = { source, sessionId, turnId: "native-" + i, query: source + " task " + i, answer: "done" };
            const ack = engine.completeTurn(event);
            if (!ack.recorded || ack.persistence !== "applied") throw Error(JSON.stringify(ack));
            if (i % 4 === 0 && engine.completeTurn(event).operation !== "NOOP") throw Error("duplicate");
            ids.push(ack.rollupId);
        }
        console.log(JSON.stringify(ids));`;
    const jobs = entries.map(e => run(process.execPath, ["-e", worker,
        path.join(e.path, "scripts/memory-core.cjs"), dir, e.namespace, String(count)], { cwd: e.path, timeout: 180000 }));
    await new Promise(resolve => setTimeout(resolve, 55));
    engine.compressSync();
    const ids = (await Promise.all(jobs)).flatMap(x => JSON.parse(x.stdout));
    assert.equal(new Set(ids).size, count * 8);
    const extra = engine.completeTurn({ turnId: "overflow", query: "extra record" });
    const { sessions, rollups } = snapshot();
    assert.deepEqual(new Set(rollups.map(x => x.id)), new Set([...ids, extra.rollupId]));
    assert.equal(sessions.length, 8);
    assert.ok(sessions.every(s => s.turnsCount === count));
    console.log("Verified", ids.length, "unique receipts and", rollups.length, "pending records");
});

test("restart replays an interrupted two-file commit without double counting", t => {
    for (const file of ["raw-episodes.json.gz", "agent-sessions.json"]) {
        const { engine, entries, dir, snapshot } = fixture(t);
        const { sessionId } = engine.openSession({ project: "ProbeAlpha" });
        const event = { sessionId, turnId: "same-id", query: "crash probe", answer: "restart" };
        const crash = `
            const [modulePath, dir, event, name] = process.argv.slice(1);
            const engine = require(modulePath).createCognitiveMemoryEngine({ getArchiveDir: () => dir });
            const fs = require("node:fs"), rename = fs.renameSync;
            fs.renameSync = (from, to) => { rename(from, to); if (to.endsWith(name)) process.exit(77); };
            engine.completeTurn(JSON.parse(event));`;
        assert.throws(() => execFileSync(process.execPath, ["-e", crash,
            path.join(entries[0].path, "scripts/memory-core.cjs"), dir, JSON.stringify(event), file]),
            err => err.status === 77);
        engine.recoverPending();
        const receipt = engine.completeTurn(event);
        assert.equal(receipt.operation, "NOOP");
        const { sessions, rollups } = snapshot();
        assert.equal(sessions[0].turnsCount, 1);
        assert.deepEqual(rollups.map(x => x.id), [receipt.rollupId]);
    }
});
