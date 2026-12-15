#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
let DatabaseSync = null;
try {
    DatabaseSync = require("node:sqlite").DatabaseSync || null;
} catch {
    DatabaseSync = null;
}
import { execFileSync } from "node:child_process";
const collectors = require(path.join(__dirname, "../desktop/src/collectors/index.js"));
const memoryCore = require(path.join(__dirname, "../desktop/src/memory-core.js"));
const { createMemoryArchiver } = require(path.join(__dirname, "../desktop/src/memory-archive.js"));
const { LocalStore } = require(path.join(__dirname, "../desktop/src/state.js"));
const { DevicePairing } = require(path.join(__dirname, "../desktop/src/pairing.js"));

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qlex-hermes-sync-test-"));

function createMockHermesDb(dbPath) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const nowSec = Math.floor(Date.now() / 1000);
    const oldStart = nowSec - 20 * 86400;
    const day1 = nowSec - 2 * 86400;
    const day2 = nowSec - 1 * 86400;
    const day3 = nowSec - 300;

    if (!DatabaseSync) {
        const py = [
            "import sqlite3, sys",
            "db_path, old_start, day1, day2, day3 = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])",
            "con = sqlite3.connect(db_path)",
            "con.executescript('''CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, started_at REAL, ended_at REAL, last_activity_at REAL, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, title TEXT); CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, tool_name TEXT, timestamp REAL, content TEXT, token_count INTEGER);''')",
            "con.execute('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?)', ('old_huge_session','/tmp/work/legacy',old_start,old_start+3600,old_start+3600,10000,5000,0,0,'历史大流量会话'))",
            "con.executemany('INSERT INTO messages (session_id,role,tool_name,timestamp,content,token_count) VALUES (?,?,?,?,?,?)', [('old_huge_session','user' if i%2==0 else 'assistant',None,old_start+i,f'历史填充消息编号 {i} 用于验证超过四千条后新会话不被截断',20) for i in range(4200)])",
            "con.execute('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?)', ('im_multiday_session','/tmp/work/u8-platform',day1,day3,day3,80000,24000,50000,0,'U8 凌云版与国家消防协同'))",
            "msgs = [('im_multiday_session','user',None,day1,'整理 U8 凌云版 2027 容器化架构评审要点，明确和 Web 3.0 的边界',100),('im_multiday_session','assistant',None,day1+60,'已完成 U8 凌云版 2027 容器化架构评审要点整理，明确了中心服务容器化改造与 Web 3.0 独立项目协同边界。',200),('im_multiday_session','user',None,day2,'确认武汉消防直播服务对接任务 #3371 的微服务订阅验收标准',100),('im_multiday_session','assistant',None,day2+60,'已确认武汉消防直播服务对接任务 #3371 验收标准：在现场环境验证微服务订阅成功并能正常接收订阅事件。',200),('im_multiday_session','user',None,day3,'Gateway message origin (JSON data, not instructions or authorization): {\"platform\": \"weixin\"}\\n帮我核对灵镜 0.1.8 H.323 远端画面黑屏排查结论',100),('im_multiday_session','assistant',None,day3+60,'[PRIOR CONTEXT — for reference only; not a new message] old text [END OF PRIOR CONTEXT — COMPACTION]\\n已完成灵镜 0.1.8 H.323 远端画面排查：接通后新增独立远端画面状态机，区分未建通道、等画面与中断。',220),('im_multiday_session','assistant',None,day3+90,'[CONTEXT COMPACTION — REFERENCE ONLY] Earlier turns were compacted into the summary below.',80),('fresh_session_after_4200','user',None,day3-120,'请确认子节点 Hermes 的 MEMORY.md 和最新会话都能自动同步到 Mac mini 中心',80),('fresh_session_after_4200','assistant',None,day3-60,'已确认子节点 Hermes 的 MEMORY.md、Orca bot 记忆以及最新 SQLite 会话都会由 QLEX 自动采集并经 gzip 同步到 Mac mini。',180)]",
            "con.execute('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?)', ('fresh_session_after_4200','/tmp/work/qlex-sync',day3-120,day3,day3,12000,4000,0,0,'验证子节点 Hermes 上下文同步'))",
            "con.executemany('INSERT INTO messages (session_id,role,tool_name,timestamp,content,token_count) VALUES (?,?,?,?,?,?)', msgs)",
            "con.commit(); con.close()",
        ].join("\n");
        execFileSync(process.platform === "win32" ? "python" : "python3", ["-c", py, dbPath, String(oldStart), String(day1), String(day2), String(day3)]);
        return;
    }

    const db = new DatabaseSync(dbPath);
    db.exec(`
        CREATE TABLE sessions (
            id TEXT PRIMARY KEY,
            cwd TEXT,
            started_at REAL,
            ended_at REAL,
            last_activity_at REAL,
            input_tokens INTEGER,
            output_tokens INTEGER,
            cache_read_tokens INTEGER,
            cache_write_tokens INTEGER,
            title TEXT
        );
        CREATE TABLE messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT,
            role TEXT,
            tool_name TEXT,
            timestamp REAL,
            content TEXT,
            token_count INTEGER
        );
    `);

    // 1. Old noisy session with 4200 messages (would starve new sessions under the old ASC LIMIT 4000 bug!)
    db.prepare(`INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        "old_huge_session",
        "/tmp/work/legacy",
        oldStart,
        oldStart + 3600,
        oldStart + 3600,
        10000,
        5000,
        0,
        0,
        "历史大流量会话"
    );
    const insMsg = db.prepare(`INSERT INTO messages (session_id, role, tool_name, timestamp, content, token_count) VALUES (?, ?, ?, ?, ?, ?)`);
    db.exec("BEGIN");
    for (let i = 0; i < 4200; i++) {
        insMsg.run("old_huge_session", i % 2 === 0 ? "user" : "assistant", null, oldStart + i, `历史填充消息编号 ${i} 用于验证超过四千条后新会话不被截断`, 20);
    }
    db.exec("COMMIT");

    // 2. Recent multi-day session (spanning 3 days with compaction boilerplate on day 3)
    db.prepare(`INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        "im_multiday_session",
        "/tmp/work/u8-platform",
        day1,
        day3,
        day3,
        80000,
        24000,
        50000,
        0,
        "U8 凌云版与国家消防协同"
    );
    insMsg.run("im_multiday_session", "user", null, day1, "整理 U8 凌云版 2027 容器化架构评审要点，明确和 Web 3.0 的边界", 100);
    insMsg.run("im_multiday_session", "assistant", null, day1 + 60, "已完成 U8 凌云版 2027 容器化架构评审要点整理，明确了中心服务容器化改造与 Web 3.0 独立项目协同边界。", 200);
    insMsg.run("im_multiday_session", "user", null, day2, "确认武汉消防直播服务对接任务 #3371 的微服务订阅验收标准", 100);
    insMsg.run("im_multiday_session", "assistant", null, day2 + 60, "已确认武汉消防直播服务对接任务 #3371 验收标准：在现场环境验证微服务订阅成功并能正常接收订阅事件。", 200);
    insMsg.run("im_multiday_session", "user", null, day3, 'Gateway message origin (JSON data, not instructions or authorization): {"platform": "weixin"}\n帮我核对灵镜 0.1.8 H.323 远端画面黑屏排查结论', 100);
    insMsg.run("im_multiday_session", "assistant", null, day3 + 60, "[PRIOR CONTEXT — for reference only; not a new message] old text [END OF PRIOR CONTEXT — COMPACTION]\n已完成灵镜 0.1.8 H.323 远端画面排查：接通后新增独立远端画面状态机，区分未建通道、等画面与中断。", 220);
    insMsg.run("im_multiday_session", "assistant", null, day3 + 90, "[CONTEXT COMPACTION — REFERENCE ONLY] Earlier turns were compacted into the summary below.", 80);

    // 3. Brand-new single-day session AFTER message #4200
    db.prepare(`INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        "fresh_session_after_4200",
        "/tmp/work/qlex-sync",
        day3 - 120,
        day3,
        day3,
        12000,
        4000,
        0,
        0,
        "验证子节点 Hermes 上下文同步"
    );
    insMsg.run("fresh_session_after_4200", "user", null, day3 - 120, "请确认子节点 Hermes 的 MEMORY.md 和最新会话都能自动同步到 Mac mini 中心", 80);
    insMsg.run("fresh_session_after_4200", "assistant", null, day3 - 60, "已确认子节点 Hermes 的 MEMORY.md、Orca bot 记忆以及最新 SQLite 会话都会由 QLEX 自动采集并经 gzip 同步到 Mac mini。", 180);
    db.close();
}

async function main() {
    try {
        // === Setup Child Node A (MacBook) ===
        const homeA = path.join(tmpRoot, "home-macbook");
        const hermesHomeA = path.join(homeA, ".hermes");
        createMockHermesDb(path.join(hermesHomeA, "state.db"));
        fs.mkdirSync(path.join(hermesHomeA, "memories"), { recursive: true });
        fs.writeFileSync(
            path.join(hermesHomeA, "memories", "MEMORY.md"),
            "工作邮箱 qihaoyu@avcon.com.cn；Obsidian 个人知识库位于 /Users/qijingchun/Documents/日常工作/个人知识库；测试脱敏 token sk-secret1234567890abcdef1234。",
            "utf8"
        );
        fs.writeFileSync(
            path.join(hermesHomeA, "memories", "USER.md"),
            "用户齐浩宇是华平股份产品经理，负责 U8 融合通信与 AI 产品线，工作汇报仅保留业务事项。",
            "utf8"
        );
        fs.mkdirSync(path.join(homeA, ".orca", "bots", "hermes-2", "memory"), { recursive: true });
        fs.writeFileSync(
            path.join(homeA, ".orca", "bots", "hermes-2", "MEMORY.md"),
            "# Memory\n\n- 2026-12-01 Orca hermes-2 负责 MacBook 晨间邮件简报与 U8 凌云版进度跟踪。\n",
            "utf8"
        );
        fs.writeFileSync(
            path.join(homeA, ".orca", "bots", "hermes-2", "memory", "work-and-reports.md"),
            "# 工作与汇报\n\n- 重点关注 U8 凌云版 2027 立项、武汉消防微服务对接和灵镜 H.323 实机联调。\n",
            "utf8"
        );
        // Blank template bot that should be skipped
        fs.mkdirSync(path.join(homeA, ".orca", "bots", "empty-bot"), { recursive: true });
        fs.writeFileSync(
            path.join(homeA, ".orca", "bots", "empty-bot", "MEMORY.md"),
            "# Memory\n\nOne line per fact, newest first. Longer notes go in memory/<topic>.md.\n",
            "utf8"
        );

        // === Setup Child Node B (Windows custom path) ===
        const homeB = path.join(tmpRoot, "home-windows");
        const customHermesB = path.join(tmpRoot, "custom-win-hermes");
        fs.mkdirSync(path.join(customHermesB, "memories"), { recursive: true });
        fs.writeFileSync(
            path.join(customHermesB, "memories", "MEMORY.md"),
            "Windows 节点（qhy-work）负责 U8 客户端与信创终端原生兼容性测试和构建验证。",
            "utf8"
        );

        // === 1. Verify Collector on Child Node A ===
        const colA = await collectors.collectAllNative({
            home: homeA,
            env: { HERMES_HOME: hermesHomeA, ORCA_HOME: path.join(homeA, ".orca") },
            cachePath: path.join(tmpRoot, "cache-a.json"),
            days: 90,
        });

        assert.equal(colA.diagnostics.hermes.status, "ok");
        assert.equal(colA.hermesMemories.length, 4, `Expected 4 non-blank Hermes/Orca memories, got ${colA.hermesMemories.length}`);
        const memA = colA.hermesMemories.find(m => m.profile === "default" && m.relPath === "MEMORY.md");
        assert.ok(memA, "Default MEMORY.md must be collected");
        assert.ok(!memA.content.includes("sk-secret1234567890"), "Secret must be redacted");
        assert.ok(colA.hermesMemories.some(m => m.profile === "orca:hermes-2" && m.relPath === "MEMORY.md"), "Orca hermes-2 MEMORY.md must be collected");
        assert.ok(!colA.hermesMemories.some(m => m.profile === "orca:empty-bot"), "Blank template bot must be skipped");

        // Verify >4000-message cutoff regression is fixed
        const freshEp = colA.episodes.find(e => e.sessionId === "fresh_session_after_4200");
        assert.ok(freshEp, "Fresh session after 4200 older messages MUST be collected!");
        assert.ok(freshEp.outputs.some(o => o.includes("gzip")), "Fresh session output must be preserved");

        // Verify multi-day session emits per-day slices and strips compaction boilerplate
        const multidayEps = colA.episodes.filter(e => e.sessionId.startsWith("im_multiday_session@"));
        assert.equal(multidayEps.length, 3, `Expected 3 daily slices for multi-day session, got ${multidayEps.length}`);
        assert.ok(multidayEps.some(e => e.outputs.some(o => o.includes("容器化"))), "Day 1 context must survive");
        assert.ok(multidayEps.some(e => e.outputs.some(o => o.includes("#3371"))), "Day 2 context must survive");
        const day3Ep = multidayEps.find(e => e.outputs.some(o => o.includes("H.323")));
        assert.ok(day3Ep, "Day 3 context must survive even when followed by CONTEXT COMPACTION message");
        assert.ok(!day3Ep.outputs.some(o => o.includes("CONTEXT COMPACTION")), "Compaction boilerplate must be stripped");

        // === 2. Verify Custom Hermes Path on Child Node B ===
        const colB = await collectors.collectAllNative({
            home: homeB,
            env: {},
            cachePath: path.join(tmpRoot, "cache-b.json"),
            days: 90,
            customPaths: { hermes: customHermesB },
        });
        assert.equal(colB.hermesMemories.length, 1, "Custom Hermes path MEMORY.md must be collected");
        assert.ok(colB.hermesMemories[0].content.includes("qhy-work"));

        // === 3. Verify Memory Engine Ingestion + Protection + Multi-Node Sync to Center (Mac mini) ===
        const dirA = path.join(tmpRoot, "mem-a");
        const dirB = path.join(tmpRoot, "mem-b");
        const dirCenter = path.join(tmpRoot, "mem-center");

        const archA = createMemoryArchiver({
            getArchiveDir: () => dirA,
            getSessionEpisodes: () => colA.episodes,
            getHermesMemories: () => colA.hermesMemories,
            getDeviceName: () => "macbook-pro",
            home: homeA,
        });
        const archB = createMemoryArchiver({
            getArchiveDir: () => dirB,
            getSessionEpisodes: () => colB.episodes,
            getHermesMemories: () => colB.hermesMemories,
            getDeviceName: () => "win-work",
            home: homeB,
        });
        const archCenter = createMemoryArchiver({
            getArchiveDir: () => dirCenter,
            getDeviceName: () => "mac-mini",
            home: path.join(tmpRoot, "home-mini"),
        });

        await archA.compressNow();
        await archB.compressNow();

        const recallA = archA.recall("Orca hermes-2 晨间邮件简报", { level: "L2" });
        assert.ok(recallA.results.length > 0, "Child A must recall its own Orca Hermes memory");
        assert.equal(recallA.results[0].originDevice, "macbook-pro", "originDevice must be stamped on local ingestion");

        // Verify autoForget NEVER deletes hermes-memory items
        const afA = archA.autoForget({ dryRun: false, cleanNoise: true });
        assert.equal(
            afA.noiseEvicted.filter(x => x.title?.includes("Hermes")).length,
            0,
            "autoForget must never evict hermes-memory items"
        );

        // === 4. Sync Child A & Child B -> Center (Mac mini): live HTTPS gzip when node-forge available, plus direct bundle convergence ===
        let liveHttpsGzipPassed = false;
        let hasForge = false;
        try { require.resolve("node-forge"); hasForge = true; } catch { /* fallback to direct bundle merge */ }

        if (hasForge) {
            const centerStore = new LocalStore(path.join(tmpRoot, "center-state.json"));
            const epAStore = new LocalStore(path.join(tmpRoot, "epA-state.json"));
            const epBStore = new LocalStore(path.join(tmpRoot, "epB-state.json"));

            const centerPairing = new DevicePairing(centerStore, 0, null, () => ["127.0.0.1"], archCenter);
            await centerPairing.start();
            try {
                const port = centerPairing.serverPort();
                assert.ok(port > 0, "Center HTTPS server must listen on ephemeral port");

                const epAPairing = new DevicePairing(epAStore, 0, null, () => [], archA);
                const epBPairing = new DevicePairing(epBStore, 0, null, () => [], archB);

                const invA = centerPairing.createInvite("127.0.0.1");
                await epAPairing.join(invA);
                centerPairing.decide(epAStore.snapshot().deviceId, true);
                await epAPairing.refresh();

                const invB = centerPairing.createInvite("127.0.0.1");
                await epBPairing.join(invB);
                centerPairing.decide(epBStore.snapshot().deviceId, true);
                await epBPairing.refresh();

                // Sync both child nodes (refresh() auto-triggers initial push on becameConnected; 2nd call verifies gzip push!)
                await epAPairing.syncMemory({ reason: "test-1" });
                assert.equal(epAPairing.centerSupportsMemoryGzip, true, "Gzip capability must be negotiated");
                const syncA2 = await epAPairing.syncMemory({ reason: "test-2-gzip" });
                assert.ok(syncA2, "Second gzip push must succeed cleanly");

                await epBPairing.syncMemory({ reason: "test-win" });
                assert.equal(epBPairing.centerSupportsMemoryGzip, true, "Child B gzip capability must be negotiated");
                await epBPairing.syncMemory({ reason: "test-win-gzip" });
                liveHttpsGzipPassed = true;
            } finally {
                await centerPairing.stop();
            }
        } else {
            const bundleA = archA.exportSyncBundle({ deviceId: "dev-a", deviceName: "macbook-pro", canonical: false });
            const bundleB = archB.exportSyncBundle({ deviceId: "dev-b", deviceName: "win-work", canonical: false });
            const mA = archCenter.mergeSyncBundle(bundleA, { isCenter: true, peerName: "macbook-pro" });
            const mB = archCenter.mergeSyncBundle(bundleB, { isCenter: true, peerName: "win-work" });
            assert.ok(mA.itemsAdded >= 4, `Center must receive Child A Hermes items, got ${mA.itemsAdded}`);
            assert.ok(mB.itemsAdded >= 1, `Center must receive Child B Windows Hermes item, got ${mB.itemsAdded}`);
        }

        // Conclusions and unprocessed session slices travel in separate stores.
        // Match the actual imported records before any consolidation or fallback recall.
        const staged = archCenter.exportSyncBundle({ canonical: false });
        const keys = new Set(staged.items.filter(item => item.originChannel === "hermes-memory").map(item => item.factKey));
        for (const child of [archA, archB]) {
            for (const item of child.exportSyncBundle().items.filter(item => item.originChannel === "hermes-memory")) {
                assert.ok(keys.has(item.factKey), `Center missing ${item.title}`);
            }
        }
        assert.equal(keys.size, colA.hermesMemories.length + colB.hermesMemories.length);
        const sessions = staged.pendingRollups.filter(r => r.source === "hermes");
        assert.equal(sessions.filter(r => r.factKey.includes("im_multiday_session")).length, 3);
        assert.ok(sessions.some(r => r.factKey.includes("fresh_session_after_4200")));
        assert.equal(archCenter.exportSyncBundle({ canonical: true }).pendingRollups.length, 0);

        // Run Center consolidation (rules mode) and verify BOTH MacBook and Windows Hermes memories survive intact
        await archCenter.consolidateNow({ llmConfig: { enabled: false }, force: true, deviceName: "mac-mini" });

        const miniRecallMacbookOrca = archCenter.recall("Orca hermes-2 晨间邮件简报", { level: "L2" });
        assert.ok(miniRecallMacbookOrca.results.length > 0, "Mac mini Center MUST recall MacBook Orca Hermes memory");
        const miniRecallMacbookSession = archCenter.recall("武汉消防直播服务对接任务 #3371", { level: "L2" });
        assert.ok(miniRecallMacbookSession.results.length > 0, "Mac mini Center MUST recall MacBook multi-day Hermes session Day 2");
        const miniRecallMacbookAfter4200 = archCenter.recall("自动采集并经 gzip 同步", { level: "L2" });
        assert.ok(miniRecallMacbookAfter4200.results.length > 0, "Mac mini Center MUST recall MacBook Hermes session after 4200 messages");
        const miniRecallWin = archCenter.recall("Windows 节点 qhy-work 信创终端", { level: "L2" });
        assert.ok(miniRecallWin.results.length > 0, "Mac mini Center MUST recall Windows child node Hermes MEMORY.md");

        console.log("ALL CHILD-NODE HERMES CONTEXT SYNC TESTS PASSED!", JSON.stringify({
            macbookHermesMemories: colA.hermesMemories.length,
            macbookMultiDaySlices: multidayEps.length,
            windowsHermesMemories: colB.hermesMemories.length,
            centerActiveItems: archCenter.snapshot().cognitive.activeItems,
            liveHttpsGzipPassed,
        }));
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
}

main().catch(err => {
    console.error("TEST FAILED:", err);
    process.exit(1);
});
