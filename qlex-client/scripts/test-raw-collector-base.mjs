import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createCognitiveMemoryEngine } from "../desktop/src/memory-core.js";

function makeEnv(t) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "qlex-raw-base-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const archiveDir = path.join(home, "QLEX-Memory");
    const engine = createCognitiveMemoryEngine({ getArchiveDir: () => archiveDir, home, getDeviceName: () => "macbook-test" });
    return { home, archiveDir, engine };
}

test("P1/P0: Lossless capture preserves long conversations, short pivots, code blocks, tool failure/retry, multi-day & byte-offset incremental resume", async t => {
    const { home, engine } = makeEnv(t);
    const codexDir = path.join(home, ".codex", "sessions", "2026", "12", "24");
    fs.mkdirSync(codexDir, { recursive: true });
    const projA = path.join(home, "workspaces", "ProjectAlpha");
    const projB = path.join(home, "workspaces", "ProjectBeta");
    fs.mkdirSync(projA, { recursive: true });
    fs.mkdirSync(projB, { recursive: true });

    const longCodeBlock = "```js\nfunction mergeCursors(a, b) {\n  // long verbatim block\n  return { offset: Math.max(a.offset, b.offset), ok: true };\n}\n```\n" + "详细架构说明。".repeat(120);
    const f1 = path.join(codexDir, "rollout-2026-12-24-11111111-1111-4111-8111-111111111111.jsonl");
    const f2 = path.join(codexDir, "rollout-2026-12-24-22222222-2222-4222-8222-222222222222.jsonl");

    const day1 = Date.parse("2026-12-23T10:00:00Z");
    const day2 = Date.parse("2026-12-24T10:00:00Z");
    const lines1 = [
        { type: "session_meta", timestamp: day1, payload: { id: "11111111-1111-4111-8111-111111111111", cwd: projA } },
        { type: "response_item", timestamp: day1 + 1000, payload: { type: "message", id: "m1", role: "user", content: "重构采集底座，API key 是 sk-testsecret1234567890abcdef 请不要泄露" } },
        { type: "response_item", timestamp: day1 + 2000, payload: { type: "message", id: "m2", role: "assistant", content: longCodeBlock } },
        { type: "response_item", timestamp: day1 + 3000, payload: { type: "function_call", call_id: "c1", name: "run_tests", arguments: "{\"file\":\"raw-adapters.cjs\"}" } },
        { type: "response_item", timestamp: day1 + 4000, payload: { type: "function_call_output", call_id: "c1", name: "run_tests", output: "Error: exit code 1 assertion failed", is_error: true } },
        { type: "response_item", timestamp: day1 + 5000, payload: { type: "function_call", call_id: "c2", name: "run_tests", arguments: "{\"file\":\"raw-adapters.cjs\",\"retry\":true}" } },
        { type: "response_item", timestamp: day1 + 6000, payload: { type: "function_call_output", call_id: "c2", name: "run_tests", output: "PASS 29/29", is_error: false } },
        { type: "response_item", timestamp: day2, payload: { type: "message", id: "m3", role: "user", content: "可以" } },
        { type: "response_item", timestamp: day2 + 1000, payload: { type: "message", id: "m4", role: "user", content: "不做了，改用方案B" } },
    ];
    fs.writeFileSync(f1, lines1.map(x => JSON.stringify(x)).join("\n") + "\n");

    // ProjectBeta has identical short reply "可以" — MUST NOT collide or cross-contaminate!
    const lines2 = [
        { type: "session_meta", timestamp: day2, payload: { id: "22222222-2222-4222-8222-222222222222", cwd: projB } },
        { type: "response_item", timestamp: day2 + 1000, payload: { type: "message", id: "b1", role: "user", content: "可以" } },
        { type: "response_item", timestamp: day2 + 2000, payload: { type: "message", id: "b2", role: "assistant", content: "Beta 私有确认回复" } },
    ];
    fs.writeFileSync(f2, lines2.map(x => JSON.stringify(x)).join("\n") + "\n");

    // Pass 1: throttle to 1 file -> 1 captured, 1 explicitly pending
    const pass1 = await engine.ingestRawSources({ home, sources: ["codex"], maxFilesPerPass: 1 });
    assert.equal(pass1.reconciliation.totals.discovered, 2);
    assert.equal(pass1.reconciliation.totals.captured, 1);
    assert.equal(pass1.reconciliation.totals.pending, 1);

    // Pass 2: unbounded -> both captured, 0 pending
    const pass2 = await engine.ingestRawSources({ home, sources: ["codex"], maxFilesPerPass: 0 });
    assert.equal(pass2.reconciliation.totals.captured, 2);
    assert.equal(pass2.reconciliation.totals.pending, 0);

    // Verify 100% verbatim traceability on ProjectAlpha session
    const sessA = engine.inspectRawSession("11111111-1111-4111-8111-111111111111", { project: "ProjectAlpha" });
    assert.ok(sessA);
    assert.equal(sessA.messageCount, 8);
    assert.equal(sessA.events[0].content.includes("[REDACTED]"), true);
    assert.equal(sessA.events[0].content.includes("sk-testsecret"), false);
    assert.equal(sessA.events[1].content, longCodeBlock, "Long assistant message & code block must NOT be truncated");
    assert.equal(sessA.events[1].codeBlocks.length, 1);
    assert.ok(sessA.events[1].codeBlocks[0].code.includes("mergeCursors"));
    assert.equal(sessA.events[3].toolStatus, "failed");
    assert.equal(sessA.events[5].toolStatus, "succeeded");
    const shortTurn = sessA.events.find(e => e.content === "可以");
    const pivotTurn = sessA.events.find(e => e.content === "不做了，改用方案B");
    assert.ok(shortTurn && shortTurn.parentEventId, "Short reply '可以' must be preserved and linked to prior event");
    assert.ok(pivotTurn && pivotTurn.parentEventId === shortTurn.eventId, "Pivot '不做了，改用方案B' must chain to prior turn");

    // Cross-project isolation check
    assert.equal(engine.inspectRawSession("22222222-2222-4222-8222-222222222222", { project: "ProjectAlpha" }), null);
    const sessB = engine.inspectRawSession("22222222-2222-4222-8222-222222222222", { project: "ProjectBeta" });
    assert.equal(sessB.events.find(e => e.content === "可以")?.content, "可以");

    // Incremental append: append 1 new message -> byte cursor reads ONLY new line, 0 duplicates
    const beforeCursor = engine.rawStore.getCursor(f1);
    fs.appendFileSync(f1, JSON.stringify({ type: "response_item", timestamp: day2 + 5000, payload: { type: "message", id: "m5", role: "assistant", content: "已按方案B落地增量游标。" } }) + "\n");
    await engine.ingestRawSources({ home, sources: ["codex"] });
    const afterCursor = engine.rawStore.getCursor(f1);
    assert.ok(afterCursor.byte_offset > beforeCursor.byte_offset);
    const updatedA = engine.inspectRawSession("11111111-1111-4111-8111-111111111111", { project: "ProjectAlpha" });
    assert.equal(updatedA.messageCount, 9);
    assert.equal(updatedA.events[8].content, "已按方案B落地增量游标。");
});

test("P1/P2: Hermes paginated backfill, Orca+Codex provenance merge (0 dupes), honest metadata_only for WorkBuddy/T3/ZCode, and cancelled Hook turns", async t => {
    const { home, engine } = makeEnv(t);

    // 1. Hermes SQLite with 5 messages -> backfill with maxEventsPerPass: 2 (requires 3 passes)
    const hermesDir = path.join(home, ".hermes");
    fs.mkdirSync(hermesDir, { recursive: true });
    const hdb = new DatabaseSync(path.join(hermesDir, "state.db"));
    hdb.exec(`
        CREATE TABLE sessions(id TEXT PRIMARY KEY, title TEXT, started_at INTEGER, ended_at INTEGER);
        CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT, tool_name TEXT, timestamp INTEGER);
    `);
    hdb.prepare("INSERT INTO sessions VALUES('h_sess_1', 'Hermes Long Chat', 1766500000000, 1766500060000)").run();
    for (let i = 1; i <= 5; i++) {
        hdb.prepare("INSERT INTO messages(session_id, role, content, timestamp) VALUES(?,?,?,?)")
            .run("h_sess_1", i % 2 ? "user" : "assistant", `Hermes 消息 #${i}`, 1766500000000 + i * 1000);
    }
    hdb.close();

    const h1 = await engine.ingestRawSources({ home, sources: ["hermes"], maxEventsPerPass: 2 });
    assert.ok(h1.reconciliation.totals.pending >= 1, "Remaining Hermes backlog must report pending");
    await engine.ingestRawSources({ home, sources: ["hermes"], maxEventsPerPass: 2 });
    const h3 = await engine.ingestRawSources({ home, sources: ["hermes"], maxEventsPerPass: 2 });
    assert.equal(h3.reconciliation.totals.pending, 0);
    assert.equal(engine.inspectRawSession("h_sess_1").messageCount, 5);

    // 2. Orca + Codex overlapping native session -> 0 duplicate events, merged provenance!
    const sharedSid = "33333333-3333-4333-8333-333333333333";
    const codexDir = path.join(home, ".codex", "sessions", "2026", "12", "25");
    fs.mkdirSync(codexDir, { recursive: true });
    const sharedProj = path.join(home, "workspaces", "OverlapProj");
    fs.mkdirSync(sharedProj, { recursive: true });
    fs.writeFileSync(path.join(codexDir, `rollout-2026-12-25-${sharedSid}.jsonl`), [
        JSON.stringify({ type: "session_meta", timestamp: 1766600000000, payload: { id: sharedSid, cwd: sharedProj } }),
        JSON.stringify({ type: "response_item", timestamp: 1766600001000, payload: { type: "message", id: "shared_msg_1", role: "user", content: "双端同时采集测试消息" } }),
    ].join("\n") + "\n");

    const orcaDir = path.join(home, "Library", "Application Support", "orca");
    fs.mkdirSync(orcaDir, { recursive: true });
    const odb = new DatabaseSync(path.join(orcaDir, "agent-session-domain.db"));
    odb.exec(`
        CREATE TABLE agent_session_records(session_id TEXT PRIMARY KEY, record_json TEXT);
        CREATE TABLE journal_chat_state(session_id TEXT PRIMARY KEY, epoch INTEGER DEFAULT 1);
        CREATE TABLE journal_items(session_id TEXT, epoch INTEGER DEFAULT 1, ordinal INTEGER, item_id TEXT, kind TEXT, message_role TEXT, payload_json TEXT, turn_id TEXT, hidden INTEGER DEFAULT 0);
        CREATE TABLE journal_item_tombstones(session_id TEXT, epoch INTEGER, item_id TEXT);
        CREATE TABLE journal_removed_turns(session_id TEXT, epoch INTEGER, turn_id TEXT);
    `);
    odb.prepare("INSERT INTO agent_session_records VALUES('orca_chat_1', ?)").run(JSON.stringify({
        sessionId: "orca_chat_1",
        conversationName: "双端重叠",
        provider: "codex",
        providerHandleChain: [{ handle: { threadId: sharedSid, provider: "codex" } }],
        location: { workspaceId: `local:${sharedProj}` },
        createdAt: 1766600000000,
        updatedAt: 1766600002000,
    }));
    odb.prepare("INSERT INTO journal_chat_state VALUES('orca_chat_1', 1)").run();
    odb.prepare("INSERT INTO journal_items VALUES('orca_chat_1', 1, 0, 'shared_msg_1', 'message', 'user', ?, 't1', 0)")
        .run(JSON.stringify({ observedAt: 1766600001000, body: { text: "双端同时采集测试消息" } }));
    odb.close();

    await engine.ingestRawSources({ home, sources: ["codex", "orca"] });
    const merged = engine.inspectRawSession(sharedSid);
    assert.equal(merged.messageCount, 1, "Same native message from Codex and Orca must merge with 0 duplicates");
    assert.ok(merged.events[0].sources.length >= 2, "Merged event must retain both Codex and Orca provenance");

    // 3. WorkBuddy metadata-only vs T3 Code full messages vs ZCode metadata-only -> honest capture_depth!
    const wbDir = path.join(home, ".workbuddy");
    fs.mkdirSync(wbDir, { recursive: true });
    const wbDb = new DatabaseSync(path.join(wbDir, "workbuddy.db"));
    wbDb.exec(`CREATE TABLE sessions(id TEXT PRIMARY KEY, cwd TEXT, custom_title TEXT, title TEXT, created_at INTEGER, updated_at INTEGER, last_activity_at INTEGER, deleted_at INTEGER);`);
    wbDb.prepare("INSERT INTO sessions VALUES('wb_1', ?, '', 'WorkBuddy 仅标题', 1766600000000, 1766600001000, 1766600001000, NULL)").run(sharedProj);
    wbDb.close();

    const t3Dir = path.join(home, ".t3", "userdata");
    fs.mkdirSync(t3Dir, { recursive: true });
    const t3Db = new DatabaseSync(path.join(t3Dir, "statev2.sqlite"));
    t3Db.exec(`
        CREATE TABLE projection_projects(project_id TEXT PRIMARY KEY, workspace_root TEXT);
        CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
        CREATE TABLE orchestration_v2_projection_messages(message_id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, content TEXT, created_at TEXT);
    `);
    t3Db.prepare("INSERT INTO projection_projects VALUES('p1', ?)").run(sharedProj);
    t3Db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES('t3_1', 'p1', 'T3 完整消息测试', '2026-12-25T01:00:00Z', '2026-12-25T01:05:00Z', NULL)").run();
    t3Db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES('t3_m1', 't3_1', 'user', '这是 T3 Code 的完整正文内容', '2026-12-25T01:01:00Z')").run();
    t3Db.close();

    const zcDir = path.join(home, ".zcode", "sessions");
    fs.mkdirSync(zcDir, { recursive: true });
    fs.writeFileSync(path.join(zcDir, "zc_meta.json"), JSON.stringify({ title: "仅标题", usage: { total_tokens: 120 }, timestamp: 1766600000000 }));
    fs.writeFileSync(path.join(zcDir, "zc_full.jsonl"), JSON.stringify({ id: "zm1", role: "user", content: "ZCode 完整对话消息", cwd: sharedProj, timestamp: 1766600001000 }) + "\n");

    const p2Res = await engine.ingestRawSources({ home, sources: ["workbuddy", "t3code", "zcode"] });
    const wbRec = p2Res.reconciliation.byTool.find(x => x.source === "workbuddy");
    const t3Rec = p2Res.reconciliation.byTool.find(x => x.source === "t3code");
    const zcRec = p2Res.reconciliation.byTool.find(x => x.source === "zcode");
    assert.equal(wbRec.captured, 0, "WorkBuddy without messages table must NOT count as full captured");
    assert.equal(wbRec.metadataOnly, 1);
    assert.equal(t3Rec.captured, 1, "T3 Code with projection_messages must count as full captured");
    assert.equal(zcRec.captured, 1);
    assert.equal(zcRec.metadataOnly, 1);

    // 4. Cancelled Hook turn: kept in local raw history, NOT promoted to rollups or sync!
    const cancelled = engine.completeTurn({
        sessionId: "sess_cancel_1",
        turnId: "turn_cancel_1",
        source: "codex",
        project: "OverlapProj",
        query: "做到一半取消的问题",
        answer: "部分输出",
        status: "cancelled",
    });
    assert.equal(cancelled.skipped, true);
    assert.ok(cancelled.rawSessionUid);
    const rawCancel = engine.inspectRawSession(cancelled.rawSessionUid);
    assert.equal(rawCancel.events[0].turnStatus, "cancelled");
    assert.equal(rawCancel.events[0].syncEligible, false);
});

test("P2/P3: Event-ID acknowledged cross-device sync (offline retry) & safe parallel migration preserving legacy memory", async t => {
    const { home, engine: endpoint } = makeEnv(t);
    const centerDir = path.join(home, "Center-QLEX-Memory");
    const center = createCognitiveMemoryEngine({ getArchiveDir: () => centerDir, home, getDeviceName: () => "mini-center" });

    // Seed legacy conclusion + legacy rollup whose original log no longer exists
    const legacyItem = endpoint.retain({ project: "QLEX", title: "已有长期结论", content: "迁移前已有的重要架构决策，迁移绝不能清空。" }).item;
    const turnAck = endpoint.completeTurn({
        sessionId: "sess_live_sync",
        turnId: "turn_live_1",
        source: "codex",
        project: "QLEX",
        query: "跨端同步验证问题",
        answer: "```ts\nexport const ok = true;\n```\n已确认同步策略。",
    });
    assert.ok(turnAck.rawSessionUid);

    // Private raw events default to local_only -> 0 exported until explicitly authorized!
    assert.equal(endpoint.exportRawSyncBatch().events.length, 0);
    endpoint.authorizeRawSessionSync(turnAck.rawSessionUid, { authorized: true });

    // Simulate offline failure: export without calling confirmRawSyncAck -> still pending on retry!
    const batch1 = endpoint.exportRawSyncBatch();
    assert.equal(batch1.events.length, 2);
    assert.equal(endpoint.exportRawSyncBatch().events.length, 2, "Unacked events must remain pending after network failure");

    // Center persists and returns explicit ackedEventIds -> Endpoint confirms ACK!
    const centerResp = center.receiveRawSyncBatch(batch1);
    assert.equal(centerResp.ok, true);
    assert.equal(centerResp.ackedEventIds.length, 2);
    const acked = endpoint.confirmRawSyncAck(centerResp.ackedEventIds);
    assert.equal(acked.confirmed, 2);
    assert.equal(endpoint.exportRawSyncBatch().events.length, 0, "Acked events must not re-export");

    // Center has verbatim raw session with code block intact
    const centerSess = center.inspectRawSession(turnAck.rawSessionUid, { project: "QLEX" });
    assert.equal(centerSess.events.length, 2);
    assert.equal(centerSess.events[1].codeBlocks.length, 1);

    // P3 Safe parallel migration: legacy items & rollups remain 100% intact, missing source marked unrecoverable
    const mig = await endpoint.migrateRawParallel({ home, sources: [] });
    assert.equal(mig.legacyPreserved, true);
    assert.equal(endpoint.getById(legacyItem.id, { project: "QLEX" }).id, legacyItem.id, "Legacy memory must remain untouched");
    assert.equal(mig.comparison.unrecoverableLegacy, 1, "Unmatched legacy rollup must be marked unrecoverable, not fabricated");
    assert.equal(mig.comparison.unrecoverableSamples[0].status, "unrecoverable_source");

    // Re-extract directly from raw SQLite without re-reading native logs
    const reext = endpoint.reextractFromRaw({ sessionUid: turnAck.rawSessionUid, project: "QLEX" });
    assert.equal(reext.extractedCount, 1);
    assert.equal(reext.extracted[0].rawSessionUid, turnAck.rawSessionUid);

    // Explicit cutover toggle
    const cut = endpoint.setRawMigrationCutover({ enabled: true, reason: "parallel reconciliation verified" });
    assert.equal(cut.enabled, true);
    assert.equal(endpoint.getRawMigrationState().cutoverEnabled, true);
});
