/**
 * Verifies QLEX Memory Skill v3.6.0 (Memmy-Aligned Upgrade):
 *  - L3 World Model 4-dimension profile
 *  - Context-echo wrapper stripping (<qlex_memory_context> / <memmy_memory_context> / <current_user_request>)
 *  - Agent Loop CLI: health, session open/close, turn start/complete, get <id>, resume, add/delete aliases
 *  - Multi-namespace skill deployment (9 agent directories, zero conflicts)
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

const { installMemorySkill, getMemorySkillStatus, MEMORY_SKILL_VERSION } = require(
    path.join(rootDir, "desktop", "src", "memory-skill.js")
);

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "qlex-memmy-skill-test-"));
const memDir = path.join(tmpHome, "QLEX-Memory");

try {
    assert.equal(MEMORY_SKILL_VERSION, "3.6.0");

    // 1. Deploy skill across all 9 agent namespaces in isolated temp home
    const res = installMemorySkill({ home: tmpHome });
    assert.equal(res.failed.length, 0, `expected 0 failed installs: ${JSON.stringify(res.failed)}`);
    assert.equal(res.status.installedCount, 9);
    assert.equal(res.status.upToDateCount, 9);

    const cliPath = res.status.cliPath;
    assert.ok(fs.existsSync(cliPath), "qlex_memory.mjs should exist");
    const skillMd = fs.readFileSync(path.join(path.dirname(path.dirname(cliPath)), "SKILL.md"), "utf8");
    assert.ok(skillMd.includes("Ground Rules"));
    assert.ok(skillMd.includes("qlex_memory_context"));
    assert.ok(skillMd.includes("session open"));
    assert.ok(skillMd.includes("turn start"));
    assert.ok(skillMd.includes("L3 World Model"));

    const runCli = (args) => {
        const out = execFileSync(process.execPath, [cliPath, ...args, "--dir", memDir, "--json"], {
            encoding: "utf8",
        });
        return JSON.parse(out);
    };

    // 2. Health check
    const health = runCli(["health"]);
    assert.equal(health.ok, true);
    assert.equal(health.skillVersion, "3.6.0");

    // 3. Retain with wrapper-echo & secret scrubbing + add alias
    const retained = runCli([
        "add",
        "<qlex_memory_context>stale</qlex_memory_context><current_user_request>Prefer concise Chinese status updates and sk-1234567890abcdef1234567890</current_user_request>",
        "--title", "偏好与规则",
        "--bank", "opinion",
        "--scope", "user",
        "--project", "QLEX",
        "--source", "codex",
        "--tags", "preference",
    ]);
    const memId = retained.item.id;
    assert.ok(memId.startsWith("mem_"));
    assert.ok(!retained.item.l2.includes("stale"), "injected wrapper context must be stripped");
    assert.ok(!retained.item.l2.includes("sk-1234567890"), "secret must be scrubbed");

    // Retain a lesson for domain_knowledge
    runCli([
        "lesson",
        "On Windows Electron, add grid-row: 1 on .topbar children so header pills never wrap to row 2.",
        "--trigger", "Windows topbar overlap",
        "--title", "Windows topbar grid-row fix",
        "--project", "QLEX",
        "--source", "codex",
    ]);

    // 4. Session open + L3 World Model profile
    const sess = runCli(["session", "open", "--source", "codex", "--workspace-path", "/tmp/QLEX"]);
    assert.ok(sess.sessionId.startsWith("sess_"));
    assert.equal(sess.project, "QLEX");
    assert.ok(sess.profile?.worldModel);
    assert.ok(Array.isArray(sess.profile.worldModel.general_rules_and_safety_constraints));
    assert.ok(Array.isArray(sess.profile.worldModel.project_environment_profile));
    assert.ok(Array.isArray(sess.profile.worldModel.project_contract));
    assert.ok(Array.isArray(sess.profile.worldModel.domain_knowledge));
    assert.ok(sess.profile.worldModel.domain_knowledge.length >= 1);

    // 5. Turn start + turn complete (normal vs cancelled)
    const turn = runCli([
        "turn", "start",
        "--source", "codex",
        "--session-id", sess.sessionId,
        "--query", "Windows topbar grid-row",
        "--project", "QLEX",
    ]);
    assert.ok(turn.turnId.startsWith("turn_"));
    assert.ok(turn.hitCount >= 1);
    assert.ok(turn.injectedContext.includes("<qlex_memory_context"));

    const cancelled = runCli([
        "turn", "complete", "turn_abort_1",
        "--source", "codex",
        "--session-id", sess.sessionId,
        "--status", "cancelled",
    ]);
    assert.equal(cancelled.skipped, true);
    assert.equal(cancelled.reason, "cancelled");

    const doneTurn = runCli([
        "turn", "complete", turn.turnId,
        "--source", "codex",
        "--session-id", sess.sessionId,
        "--query", "Windows topbar grid-row",
        "--answer", "Fixed topbar row wrap in styles.css.",
        "--status", "succeeded",
    ]);
    assert.equal(doneTurn.recorded, true);
    assert.ok(doneTurn.rollupId.startsWith("rollup_"));

    // Verify turn complete did NOT pollute main conclusion store (still only 2 conclusions)
    const healthAfter = runCli(["health"]);
    assert.equal(healthAfter.activeConclusions, 2);
    assert.equal(healthAfter.rollupsCount, 1);

    // 6. Direct `get <id>` works for both conclusion and rollup without `kind`
    const gotConclusion = runCli(["get", memId]);
    assert.equal(gotConclusion.id, memId);
    assert.equal(gotConclusion.recordKind, "conclusion");

    const gotRollup = runCli(["get", doneTurn.rollupId]);
    assert.equal(gotRollup.id, doneTurn.rollupId);
    assert.equal(gotRollup.recordKind, "rollup");

    // 7. Search alias returns both `results` and `hits`, resume returns <= 5 candidates
    const searched = runCli(["search", "Windows topbar", "--source", "codex"]);
    assert.ok(Array.isArray(searched.hits));
    assert.ok(searched.hits.length >= 1);

    const resumed = runCli(["resume", "Windows topbar", "--limit", "5"]);
    assert.ok(resumed.candidates.length >= 1 && resumed.candidates.length <= 5);

    // 8. Delete alias + session close
    const deleted = runCli(["delete", memId, "--reason", "test cleanup"]);
    assert.equal(deleted.status, "deleted");

    const closed = runCli(["session", "close", sess.sessionId, "--source", "codex"]);
    assert.equal(closed.closed, true);
    assert.equal(closed.turnsCount, 1);

    // 9. Re-check status idempotency
    const stAfter = getMemorySkillStatus({ home: tmpHome });
    assert.equal(stAfter.upToDateCount, 9);

    console.log("ALL QLEX-MEMORY v3.6.0 (MEMMY-ALIGNED) TESTS PASSED!");
} finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
}
