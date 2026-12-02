#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

const { createCognitiveMemoryEngine } = require(path.join(root, "desktop/src/memory-core.js"));
const { installMemorySkill, getMemorySkillStatus } = require(path.join(root, "desktop/src/memory-skill.js"));
const { createSkillSync } = require(path.join(root, "desktop/src/skill-sync.js"));

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "qlex-mem-test-"));
const memDir = path.join(tmpHome, "Documents", "QLEX-Memory");
const dataDir = path.join(tmpHome, "AppData");

try {
    // Seed mock local history.jsonl for incremental compression test
    fs.mkdirSync(path.join(tmpHome, ".codex"), { recursive: true });
    const now = Date.now();
    const yesterday = now - 86400000;
    fs.writeFileSync(path.join(tmpHome, ".codex", "history.jsonl"), [
        JSON.stringify({ timestamp: yesterday, project: "/tmp/qlex-client", display: "决定采用原生 NSVisualEffectView 毛玻璃与 Liquid Glass 实现桌面端玻璃窗口" }),
        JSON.stringify({ timestamp: now, project: "/tmp/qlex-client", display: "修复 asar 打包后 ElectronAsarIntegrity 校验失败，加入精确 SHA-256 写入 Info.plist" }),
    ].join("\n") + "\n");

    const engine = createCognitiveMemoryEngine({
        getArchiveDir: () => memDir,
        getProjects: () => [{ id: "p1", name: "qlex-client", directory: "/tmp/qlex-client" }],
        getUsageSnapshot: () => ({
            today: {
                total: 125000,
                totals: { codex: { tokens: 95000, sessions: 3 }, claude: { tokens: 30000, sessions: 1 } },
                projects: [{ name: "qlex-client", directory: "/tmp/qlex-client", tokens: 125000 }],
            },
            week: { daily: [{ date: new Date(yesterday).toISOString().slice(0, 10), tokens: 80000 }] },
            history: {},
        }),
        home: tmpHome,
    });

    // 1. Secret scrubbing + Mem0 ADD
    const t1 = Date.parse("2026-01-10T10:00:00Z");
    const dummySecret = "sk-" + "1234567890abcdefghijklmnop";
    const r1 = engine.retain({
        title: "QLEX 客户端架构决策",
        content: `QLEX 项目初期决定使用 React 实现界面，注意不要泄露 ${dummySecret} 密钥。`,
        bank: "world",
        scope: "project",
        project: "qlex-client",
        factKey: "ui_framework",
        timestamp: t1,
        triples: [{ subject: "qlex-client", subjectType: "project", predicate: "uses_framework", object: "React", objectType: "technology", factKey: "ui_framework" }],
    });
    assert.equal(r1.operation, "ADD");
    assert.ok(r1.item.l2.includes("[REDACTED]"), "Secret must be redacted");
    assert.ok(!r1.item.l2.includes("1234567890"), "Raw secret must not remain");

    // 2. Mem0 NOOP on duplicate
    const rDup = engine.retain({
        title: "QLEX 客户端架构决策",
        content: `QLEX 项目初期决定使用 React 实现界面，注意不要泄露 ${dummySecret} 密钥。`,
        bank: "world",
        scope: "project",
        project: "qlex-client",
        factKey: "ui_framework",
    });
    assert.equal(rDup.operation, "NOOP");

    // 3. Graphiti Bi-Temporal SUPERSEDE (fact evolves over time)
    const t2 = Date.parse("2026-03-15T10:00:00Z");
    const r2 = engine.retain({
        title: "QLEX 界面技术栈演进",
        content: "QLEX 从 React 改用原生 Electron HTML+CSS 液态玻璃方案，减少打包体积。",
        bank: "world",
        scope: "project",
        project: "qlex-client",
        factKey: "ui_framework",
        timestamp: t2,
        triples: [{ subject: "qlex-client", subjectType: "project", predicate: "uses_framework", object: "Electron", objectType: "technology", factKey: "ui_framework" }],
    });
    assert.equal(r2.operation, "SUPERSEDE");
    assert.equal(r2.supersededId, r1.item.id);
    assert.ok(r2.graphDelta.edgesSuperseded >= 1, "Graphiti should supersede old framework edge");

    // 4. Opinion & Experience items + UPDATE test
    const rPref = engine.retain({
        title: "交互动效偏好",
        content: "用户偏好克制的黑白极简圆角胶囊按钮与弹簧微交互，不喜欢廉价炫彩渐变。",
        bank: "opinion",
        scope: "user",
        tags: ["ui", "design"],
    });
    assert.equal(rPref.operation, "ADD");

    const rExp = engine.retain({
        title: "macOS Liquid Glass 排查经验",
        content: "修复 koffi 加载失败的方法是 asar 打包时加上 --unpack='**/node_modules/koffi/**' 并重算 ElectronAsarIntegrity。",
        bank: "experience",
        scope: "project",
        project: "qlex-client",
    });
    assert.equal(rExp.operation, "ADD");

    // 5. Graphiti Temporal Point-in-Time (`asOf`) Recall & Graph Query
    const pastRecall = engine.recall("React", { asOf: "2026-02-01", level: "L1" });
    assert.ok(pastRecall.results.some(x => x.id === r1.item.id), "Point-in-time asOf 2026-02-01 should recall React decision");

    const currentRecallL0 = engine.recall("液态玻璃 界面", { level: "L0", limit: 5 });
    assert.ok(currentRecallL0.results.length >= 1);
    assert.equal(currentRecallL0.results[0].l2, undefined, "L0 must NOT include full L2 payload");
    assert.ok(currentRecallL0.results[0].l0.length > 0);

    const graphHistory = engine.graphQuery({ entity: "qlex-client", includeHistory: true });
    assert.ok(graphHistory.edges.some(e => e.object === "React" && !e.active), "Historical superseded edge for React must exist");
    assert.ok(graphHistory.edges.some(e => e.object === "Electron" && e.active), "Active edge for Electron must exist");

    // 6. Hindsight Reflect
    const reflected = engine.reflect();
    assert.ok(reflected.generated >= 2, `Expected >=2 reflections, got ${reflected.generated}`);

    // 7. Full CompressSync (memU 3-layer + Daily/Weekly/Monthly + incremental cache)
    const comp1 = engine.compressSync();
    assert.ok(comp1.counts.daily >= 1);
    assert.ok(comp1.counts.weekly >= 1);
    assert.ok(comp1.counts.monthly >= 1);
    assert.ok(fs.existsSync(path.join(memDir, "categories", "_abstract.md")));
    assert.ok(fs.existsSync(path.join(memDir, "categories", "_overview.md")));
    assert.ok(fs.existsSync(path.join(memDir, "graph", "graph.md")));
    assert.ok(fs.existsSync(path.join(memDir, "reflections", "reflections.md")));

    // Second run hits digest cache and is strictly idempotent (no spurious supersessions)
    const comp2 = engine.compressSync();
    assert.ok(comp2.cacheHits >= 1, "Second compress should hit file cache");
    assert.equal(comp2.cognitive.supersededItems, comp1.cognitive.supersededItems, "Repeated compress must be idempotent on supersededItems");
    assert.equal(comp2.cognitive.totalItems, comp1.cognitive.totalItems, "Repeated compress must be idempotent on totalItems");
    assert.equal(comp2.cognitive.supersededItems, 1, "Exactly 1 explicit superseded item expected");

    // 8. OpenViking `qlex://` Virtual Context FS Browse
    const bRootL0 = engine.browse("qlex://", "L0");
    assert.ok(bRootL0.content.includes("活跃原子记忆"));
    const bItemL2 = engine.browse(`qlex://items/${r2.item.id}`, "L2");
    assert.ok(bItemL2.content.includes("液态玻璃"));

    // 9. Universal Agent Retrieval Skill (`qlex-memory`) Generation, Multi-Agent Install & Real CLI Execution
    const installRes = installMemorySkill({ home: tmpHome });
    assert.equal(installRes.failed.length, 0);
    assert.equal(installRes.status.installedCount, 9);
    assert.equal(installRes.status.upToDateCount, 9);

    // Ensure skill-sync.js recognizes and validates `qlex-memory` cleanly (safeFile + size limits)
    const skillSync = createSkillSync(dataDir, tmpHome);
    const inspected = skillSync.read("codex", "qlex-memory");
    assert.ok(inspected && inspected.complete, "qlex-memory must pass skill-sync.js strict security inspection");

    // 10. Skill Sync Conflict Detection, .DS_Store/LICENSE handling, and Auto-Backup Resolution
    const conflictSkillCodex = path.join(tmpHome, ".codex/skills/demo-conflict");
    const conflictSkillDsh = path.join(tmpHome, ".dsh/skills/demo-conflict");
    fs.mkdirSync(conflictSkillCodex, { recursive: true });
    fs.mkdirSync(conflictSkillDsh, { recursive: true });
    fs.writeFileSync(path.join(conflictSkillDsh, "SKILL.md"), "# Demo v1\nold content\n");
    fs.writeFileSync(path.join(conflictSkillCodex, "SKILL.md"), "# Demo v2\nnew authoritative content\n");
    fs.writeFileSync(path.join(conflictSkillCodex, "LICENSE"), "MIT License\n");
    fs.writeFileSync(path.join(conflictSkillCodex, ".DS_Store"), "junk");
    // Even if dsh was copied 30 minutes later on the same day, codex has more files (SKILL.md + LICENSE) and should be recommended
    const slightlyOlder = new Date(Date.now() - 1800_000);
    fs.utimesSync(path.join(conflictSkillCodex, "SKILL.md"), slightlyOlder, slightlyOlder);
    fs.utimesSync(path.join(conflictSkillCodex, "LICENSE"), slightlyOlder, slightlyOlder);

    const codexPkg = skillSync.read("codex", "demo-conflict");
    assert.ok(codexPkg && codexPkg.complete, ".DS_Store must be ignored and LICENSE allowed without complete=false");

    const scannedWithConflict = skillSync.scanLocal(["codex", "dsh"]);
    assert.equal(scannedWithConflict.conflicts, 1);
    assert.equal(scannedWithConflict.conflictDetails[0].name, "demo-conflict");
    assert.equal(scannedWithConflict.conflictDetails[0].recommendedNs, "codex");

    const resolved = skillSync.resolveAllConflicts("latest", ["codex", "dsh"]);
    assert.equal(resolved.resolvedCount, 1);
    assert.equal(resolved.backedUpDirs, 1);
    assert.ok(fs.existsSync(path.join(resolved.backupDir, "dsh", "demo-conflict", "SKILL.md")), "Old version must be backed up before overwrite");
    assert.equal(skillSync.scanLocal(["codex", "dsh"]).conflicts, 0, "Zero conflicts should remain after resolution");
    assert.ok(fs.readFileSync(path.join(conflictSkillDsh, "SKILL.md"), "utf8").includes("new authoritative content"));

    // Run the standalone zero-dependency CLI directly just like Codex / Claude / Hermes / Antigravity will!
    const cliPath = installRes.status.cliPath;
    const env = { ...process.env, QLEX_MEMORY_DIR: memDir };

    const cliStatus = JSON.parse(execFileSync(process.execPath, [cliPath, "status", "--json"], { env, encoding: "utf8" }));
    assert.ok(cliStatus.cognitive.activeItems >= 4);

    const cliRetain = JSON.parse(execFileSync(process.execPath, [
        cliPath, "retain", "Hermes Agent 通过 qlex-memory CLI 成功写入跨智能体经验记录",
        "--bank", "experience", "--project", "qlex-client", "--agent", "hermes", "--json",
    ], { env, encoding: "utf8" }));
    assert.equal(cliRetain.operation, "ADD");

    const cliRecall = JSON.parse(execFileSync(process.execPath, [
        cliPath, "recall", "Hermes 经验", "--level", "L0", "--json",
    ], { env, encoding: "utf8" }));
    assert.ok(cliRecall.results.some(x => x.id === cliRetain.item.id));

    const cliGraph = JSON.parse(execFileSync(process.execPath, [
        cliPath, "graph", "--entity", "qlex-client", "--history", "--json",
    ], { env, encoding: "utf8" }));
    assert.ok(cliGraph.edgeCount >= 2);

    const cliBrowse = execFileSync(process.execPath, [cliPath, "browse", "qlex://categories", "--level", "L0"], { env, encoding: "utf8" });
    assert.ok(cliBrowse.includes("qlex://categories/"));

    // ---- 7. v3.0 agentmemory-inspired upgrades: <private>, Lesson reinforcement, Token-budgeted RRF recall, expandIds, TTL autoForget, Profile & Diagnose ----
    const privRes = engine.retain({
        title: "隐私标签过滤测试",
        content: "正式环境使用 Tailscale 穿透直连，<private>内部测试密码=top-secret-999</private> 对外不可见。",
        project: "qlex-client",
        tags: ["tailscale", "security"],
    });
    assert.ok(privRes.item.l2.includes("[PRIVATE_REDACTED]"), "<private> tag block must be stripped");
    assert.ok(!privRes.item.l2.includes("top-secret-999"), "Private tag secret must never persist");
    assert.equal(privRes.item.tier, "semantic");

    // Procedural Lesson + diminishing-returns confidence reinforcement
    const l1 = engine.saveLesson({
        title: "Tailscale 大文件拉取分片步进修复",
        trigger: "同步多张 2MB PNG 时只拉取了前 4 张",
        solution: "toPull 循环按服务端实际返回 count 推进，单文件超过 8MB 自动独立分片传输",
        project: "qlex-client",
    });
    const l2 = engine.saveLesson({
        title: "Tailscale 大文件拉取分片步进修复",
        trigger: "同步多张 2MB PNG 时只拉取了前 4 张",
        solution: "toPull 循环按服务端实际返回 count 推进，单文件超过 8MB 自动独立分片传输",
        project: "qlex-client",
    });
    assert.equal(l2.operation, "NOOP");
    assert.ok(l2.item.confidence > l1.item.confidence, "Repeated lesson confirmation must reinforce confidence");
    assert.ok(l2.item.reinforcements >= 1, "Lesson reinforcement counter must increment");

    // Pre-index layer filter + token-budgeted packing + narrative + expandIds recovery
    const budgeted = engine.recall("qlex-client", { targetLayer: "lesson", level: "L2", tokenBudget: 260, format: "narrative", limit: 10 });
    assert.ok(budgeted.tokens_used <= 260 || budgeted.minimum_budget != null, "Budgeted recall must respect tokenBudget");
    assert.ok(budgeted.results.every(r => r.layer === "lesson"), "targetLayer='lesson' must return only lesson-layer items");
    assert.equal(typeof budgeted.text, "string", "Narrative format must return readable text");

    const expanded = engine.recall("", { expandIds: [l1.item.id, privRes.item.id] });
    assert.equal(expanded.results.length, 2, "expandIds must recover full L2 content without query");
    assert.ok(expanded.results.some(r => r.id === l1.item.id && r.l2.includes("8MB")));

    // Synonym query expansion ("穿透" -> matches "Tailscale")
    const synRecall = engine.recall("穿透", { level: "L0", limit: 5 });
    assert.ok(synRecall.results.some(r => r.id === privRes.item.id), "Bilingual synonym expansion must recall Tailscale note via 穿透");

    // TTL Expiry + autoForget sweep
    const ttlMem = engine.retain({
        title: "临时调试开关",
        content: "仅今日临时跳过缓存验证用于排查。",
        project: "qlex-client",
        forgetAfter: Date.now() - 5000,
    });
    const drySweep = engine.autoForget({ dryRun: true });
    assert.ok(drySweep.ttlExpired.some(x => x.id === ttlMem.item.id), "autoForget dryRun must detect TTL-expired memory");
    const realSweep = engine.autoForget({ dryRun: false });
    assert.ok(realSweep.cleanedCount >= 1, "autoForget must clean expired TTL memory");

    // Profile & Diagnose (direct + CLI)
    const prof = engine.profile({ project: "qlex-client", tokenBudget: 900 });
    assert.ok(prof.text.includes("qlex-client") && prof.tokens_used <= 920);
    const diag = engine.diagnose();
    assert.equal(diag.engineVersion, "3.5.0");
    assert.ok(diag.healthScore >= 40 && diag.cognitive.temperatures.hot >= 1);

    const cliDiag = JSON.parse(execFileSync(process.execPath, [cliPath, "diagnose", "--json"], { env, encoding: "utf8" }));
    assert.equal(cliDiag.engineVersion, "3.5.0");
    const cliProf = JSON.parse(execFileSync(process.execPath, [cliPath, "profile", "--project", "qlex-client", "--budget", "900", "--json"], { env, encoding: "utf8" }));
    assert.ok(cliProf.counts.lessons >= 1);

    // Local timezone rendering check (must include UTC offset, never raw bare UTC)
    const todayMd = fs.readFileSync(comp2.items.daily[0].mdPath, "utf8");
    assert.match(todayMd, /更新时间\*\*：\d{4}-\d{2}-\d{2} \d{2}:\d{2} \(UTC[+-]\d{2}:\d{2}\)/, "Daily markdown must render local timestamp with explicit UTC offset");

    // LocalStore daily settlement default & validation (21:00)
    const { LocalStore } = require(path.join(root, "desktop/src/state.js"));
    const settleStore = new LocalStore(path.join(tmpHome, "settle-state.json"));
    assert.equal(settleStore.snapshot().memoryDailySettleTime, "21:00", "Default daily settlement time must be 21:00");
    settleStore.markDailySettled("2026-11-25");
    assert.equal(settleStore.snapshot().lastDailySettleDate, "2026-11-25");
    assert.throws(() => settleStore.setMemoryDailySettleTime("25:99"));

    // ---- 8. Regression: Multi-day session token attribution & historical daily archive protection ----
    const { createFileCache, allocateCumulativeSessionBuckets } = require(path.join(root, "desktop/src/collectors/index.js"));
    const ledgerCachePath = path.join(tmpHome, "collector-cache.json");
    const ledgerCache = createFileCache(ledgerCachePath);

    // Day 1 (2026-11-24): Hermes session reaches 15,020,327 tokens
    const bDay1 = allocateCumulativeSessionBuckets(
        ledgerCache,
        "hermes:test.db:sess_long",
        { input: 2000000, output: 20327, cacheRead: 13000000, cacheWrite: 0, tokens: 15020327 },
        "2026-11-24"
    );
    assert.equal(bDay1["2026-11-24"].tokens, 15020327);

    // Day 2 (2026-11-25): Same session resumed and grows to 21,529,409 (+6,509,082 delta)
    // 2026-11-24 MUST remain frozen at 15,020,327 and 2026-11-25 gets ONLY +6,509,082!
    const bDay2 = allocateCumulativeSessionBuckets(
        ledgerCache,
        "hermes:test.db:sess_long",
        { input: 2500000, output: 29409, cacheRead: 19000000, cacheWrite: 0, tokens: 21529409 },
        "2026-11-25"
    );
    assert.equal(bDay2["2026-11-24"].tokens, 15020327, "Past day tokens must NEVER drop when multi-day session resumes");
    assert.equal(bDay2["2026-11-25"].tokens, 6509082, "Today must receive ONLY the positive delta");

    // First-time multi-day session backfill via per-day message weights preserves exact total
    const bSplit = allocateCumulativeSessionBuckets(
        ledgerCache,
        "hermes:test.db:sess_backfill",
        { input: 1000, output: 200, cacheRead: 8800, cacheWrite: 0, tokens: 10000 },
        "2026-11-25",
        [{ date: "2026-11-24", weight: 3 }, { date: "2026-11-25", weight: 1 }]
    );
    assert.equal(bSplit["2026-11-24"].tokens + bSplit["2026-11-25"].tokens, 10000, "Initial weighted split must conserve exact total");
    assert.equal(bSplit["2026-11-24"].tokens, 7500);
    assert.equal(bSplit["2026-11-25"].tokens, 2500);

    // Historical daily archive protection in compressSync(): past date never drops tokens or loses topics
    const guardHome = path.join(tmpHome, "guard-home");
    fs.mkdirSync(guardHome, { recursive: true });
    let mockUsage = {
        today: { total: 898164, totals: { hermes: { tokens: 898164, sessions: 1 } }, projects: [] },
        week: { daily: [{ date: "2026-11-24", tokens: 15667036 }, { date: "2026-11-25", tokens: 898164 }] },
    };
    let mockTopics = new Map([
        ["2026-11-24", [
            { date: "2026-11-24", ts: Date.now() - 86400_000, source: "hermes", project: "mini", text: "历史要点A：配置飞书日报与采集" },
            { date: "2026-11-24", ts: Date.now() - 86000_000, source: "hermes", project: "mini", text: "历史要点B：核对 QLEX 归档结构" },
        ]],
    ]);
    const guardEngine = createCognitiveMemoryEngine({
        home: guardHome,
        getArchiveDir: () => path.join(guardHome, "QLEX-Memory-Guard"),
        getProjects: () => [],
        getUsageSnapshot: () => mockUsage,
        getTopicsByDate: () => mockTopics,
    });
    const run1 = guardEngine.compressSync({ settle: true });
    const nov24Run1 = run1.items.daily.find(d => d.key === "2026-11-24");
    assert.ok(nov24Run1 && nov24Run1.sub.includes("15,667,036") && nov24Run1.sub.includes("2 要点"));
    const settledTodayMd = fs.readFileSync(run1.items.daily[0].mdPath, "utf8");
    assert.ok(settledTodayMd.includes("日结状态"), "Settled daily archive must record 日结状态");

    // Simulate a second run where usage reports a dropped count (646,709) and only 1 topic for past date 2026-11-24
    mockUsage = {
        today: { total: 22427573, totals: { hermes: { tokens: 22427573, sessions: 2 } }, projects: [] },
        week: { daily: [{ date: "2026-11-24", tokens: 646709 }, { date: "2026-11-25", tokens: 22427573 }] },
    };
    mockTopics = new Map([
        ["2026-11-24", [
            { date: "2026-11-24", ts: Date.now() - 86400_000, source: "hermes", project: "mini", text: "历史要点A：配置飞书日报与采集" },
        ]],
    ]);
    const run2 = guardEngine.compressSync();
    const nov24Run2 = run2.items.daily.find(d => d.key === "2026-11-24");
    assert.ok(nov24Run2 && nov24Run2.sub.includes("15,667,036"), "Past daily tokens must NEVER regress on recomputation");
    assert.ok(nov24Run2 && nov24Run2.sub.includes("2 要点"), "Past daily topics must union-merge and NEVER shrink");

    // CLI fallback reading nativeSummary (including Hermes tokens + topics) from collector-cache.json
    const cliHome = path.join(tmpHome, "cli-home");
    const cliAppSupport = path.join(cliHome, "Library", "Application Support", "QLEX");
    fs.mkdirSync(cliAppSupport, { recursive: true });
    fs.writeFileSync(path.join(cliAppSupport, "collector-cache.json"), JSON.stringify({
        version: 1,
        files: {},
        nativeSummary: {
            updatedAt: Date.now(),
            dailyTokens: { "2026-11-23": 1234567 },
            topicsByDate: {
                "2026-11-23": [{ date: "2026-11-23", ts: Date.now() - 172800_000, source: "hermes", project: "mini", text: "Hermes CLI 回退采集验证要点" }],
            },
        },
    }));
    const cliFallbackEngine = createCognitiveMemoryEngine({
        home: cliHome,
        getArchiveDir: () => path.join(cliHome, "QLEX-Memory-CliFallback"),
    });
    const cliComp = cliFallbackEngine.compressSync();
    const nov23Cli = cliComp.items.daily.find(d => d.key === "2026-11-23");
    assert.ok(nov23Cli && nov23Cli.sub.includes("1,234,567") && nov23Cli.sub.includes("1 要点"), "CLI compress fallback must ingest Hermes nativeSummary tokens and topics");

    // ---- 9. Regression: Antigravity top-level tokens, workspace resolution, per-day topics & noise quality gate ----
    const { parseAntigravityTranscript, isNoiseTopicText } = require(path.join(root, "desktop/src/collectors/index.js"));
    const { isNoiseMemoryText, isReusableMemoryCandidate, classifyBank } = require(path.join(root, "desktop/src/memory-core.js"));

    // Create a synthetic multi-day Antigravity transcript with 18 old prompts + 1 today prompt + top-level token fields
    const agDir = path.join(tmpHome, "brain", "ag-test-uuid-0001", ".system_generated", "logs");
    fs.mkdirSync(agDir, { recursive: true });
    const agFile = path.join(agDir, "transcript.jsonl");
    const agLines = [];
    for (let i = 0; i < 18; i++) {
        agLines.push(JSON.stringify({
            type: "USER_INPUT",
            created_at: "2026-11-25T10:00:00Z",
            content: `<user_request>第 ${i + 1} 轮历史架构设计讨论：决定采用原生毛玻璃与双时态图谱</user_request>\n- Your working directory: /tmp/workcontext`,
        }));
    }
    agLines.push(JSON.stringify({
        type: "USER_INPUT",
        created_at: "2026-11-26T12:00:00Z",
        content: "<user_request>今天重新设计跨级跨域会议号逻辑，由顶级平台管理 4 位区号字典</user_request>",
    }));
    agLines.push(JSON.stringify({
        type: "PLANNER_RESPONSE",
        created_at: "2026-11-26T12:01:00Z",
        input_tokens: 350000,
        output_tokens: 12000,
        cache_read_tokens: 10200000,
        content: "已完成跨级跨域会议号设计",
    }));
    fs.writeFileSync(agFile, agLines.join("\n") + "\n");
    const agStat = fs.statSync(agFile);
    const agParsed = parseAntigravityTranscript({ path: agFile, mtimeMs: agStat.mtimeMs, size: agStat.size }, ledgerCache);
    assert.equal(agParsed.workspace, path.normalize("/tmp/workcontext"), "Must parse 'Your working directory:' workspace");
    assert.equal(agParsed.dailyBuckets["2026-11-26"].input, 350000);
    assert.equal(agParsed.dailyBuckets["2026-11-26"].output, 12000);
    assert.equal(agParsed.dailyBuckets["2026-11-26"].cacheRead, 10200000);
    assert.equal(agParsed.dailyBuckets["2026-11-26"].tokens, 10562000, "Must sum top-level Antigravity token fields accurately");
    assert.ok(agParsed.topics.some(t => t.date === "2026-11-26" && t.text.includes("跨级跨域会议号")), "Multi-day Antigravity session must preserve today's topics even after 18 prior prompts");

    // Noise filter & bank classification fixes
    assert.equal(isNoiseTopicText("个人日报 · Nov 15 18:35"), true);
    assert.equal(isNoiseTopicText("邮件简报-傍晚 · Nov 25 17:31"), true);
    assert.equal(isNoiseTopicText("Describe contents of attached image"), true);
    assert.equal(isNoiseTopicText("Implement the plan."), true);
    assert.equal(isNoiseTopicText("<system-reminder> Attribution for git commits"), true);
    assert.equal(isNoiseMemoryText("https://github.com/haoyu-qi/qlex"), true);
    assert.equal(isNoiseMemoryText("<t3_code_instructions> ## T3 Code interaction mode: Default"), true);
    assert.equal(isNoiseMemoryText("[File: 2027重点产品规划.pdf] 压缩成四张ppt 图片，图片风格参考附件"), true);
    assert.equal(isReusableMemoryCandidate("将项目 274 的任务合并到 460"), false, "One-off operational command must not auto-ingest as long-term memory");
    assert.equal(isReusableMemoryCandidate("不是 分两块 新增功能 问题修复，对外发布口径统一按这两类拆分，后续版本变更日志严格遵循此分类规则"), true);
    assert.equal(classifyBank("不是 分两块 新增功能 问题修复"), "opinion", "Classification/preference correction must map to opinion, not experience");
    const { isValidProjectName } = require(path.join(root, "desktop/src/memory-core.js"));
    assert.equal(isValidProjectName("gu"), false);
    assert.equal(isValidProjectName("new-chat"), false);
    assert.equal(isValidProjectName("Documents"), false);
    assert.equal(isValidProjectName("qijingchun"), false);
    assert.equal(isValidProjectName("workcontext"), true);

    // autoForget shell + noise + bogus mental_model hygiene sweep
    const hygieneHome = path.join(tmpHome, "hygiene-home");
    const hygieneEngine = createCognitiveMemoryEngine({
        home: hygieneHome,
        getArchiveDir: () => path.join(hygieneHome, "QLEX-Memory"),
    });
    hygieneEngine.retain({ title: "个人日报 · Nov 18 18:56", content: "个人日报 · Nov 18 18:56", source: "hermes", originChannel: "import", tags: ["hermes", "2026-11-18"] });
    hygieneEngine.retain({ title: "Implement the plan.", content: "Implement the plan.", source: "codex", originChannel: "import", tags: ["codex", "2026-11-20"] });
    hygieneEngine.retain({ title: "<t3_code_instructions> Default", content: "<t3_code_instructions> ## T3 Code interaction mode: Default Prefer making reasonable assumptions", source: "antigravity", originChannel: "import", tags: ["antigravity", "2026-11-25"] });
    hygieneEngine.retain({ title: "gu 项目心智模型", content: "基于 2 条项目记录自动合成", bank: "mental_model", project: "gu", source: "system" });
    hygieneEngine.retain({
        title: "版本发布口径规则",
        content: "不是 分两块 新增功能 问题修复，对外发布口径统一按这两类拆分，后续所有版本变更日志严格遵循此分类原则不得混写。",
        bank: "experience",
        source: "antigravity",
        originChannel: "import",
        tags: ["antigravity", "2026-11-22"],
    });
    const hygieneRes = hygieneEngine.autoForget({ dryRun: false });
    assert.equal(hygieneRes.noiseEvicted.length, 3, "autoForget must evict legacy cron, fragment, and T3 instruction noise");
    assert.equal(hygieneRes.bogusModelsEvicted.length, 1, "autoForget must evict bogus directory mental_model (gu)");
    assert.equal(hygieneRes.reclassified.length, 1, "autoForget must reclassify misrouted preference item from experience to opinion");
    const afterDiag = hygieneEngine.diagnose();
    assert.equal(afterDiag.noiseCount, 0);
    assert.equal(afterDiag.bogusModelsCount, 0);

    // ---- 10. Regression: DSH multi-frame ZSTD + camelCase usage & Codex response_item user messages ----
    const zlib = require("node:zlib");
    const { parseDshFile, parseCodexFile } = require(path.join(root, "desktop/src/collectors/index.js"));
    if (typeof zlib.zstdCompressSync === "function") {
        const dshDir = path.join(tmpHome, "dsh-test", "sess-1");
        fs.mkdirSync(dshDir, { recursive: true });
        const dshFile = path.join(dshDir, "session.v4.jsonl.zstd");
        const frame1 = zlib.zstdCompressSync(Buffer.from(JSON.stringify({ type: "session", version: 4, cwd: "/tmp/dsh-proj", createdAt: Date.parse("2026-11-26T04:00:00Z") }) + "\n"));
        const frame2 = zlib.zstdCompressSync(Buffer.from([
            JSON.stringify({ type: "user/message", time: Date.parse("2026-11-26T04:01:00Z"), data: { content: [{ type: "text", text: "决定采用多帧 ZSTD 解压修复 DSH Token 采集" }] } }),
            JSON.stringify({ type: "assistant/message", time: Date.parse("2026-11-26T04:01:05Z"), data: { usage: { inputTokens: 12000, outputTokens: 350, totalTokens: 12350 } } }),
        ].join("\n") + "\n"));
        fs.writeFileSync(dshFile, Buffer.concat([frame1, frame2]));
        const dshStat = fs.statSync(dshFile);
        const dshParsed = parseDshFile({ path: dshFile, mtimeMs: dshStat.mtimeMs, size: dshStat.size }, ledgerCache);
        assert.equal(dshParsed.workspace, path.normalize("/tmp/dsh-proj"));
        assert.equal(dshParsed.dailyBuckets["2026-11-26"].tokens, 12350, "DSH multi-frame ZSTD must parse all frames and camelCase usage");
        assert.ok(dshParsed.topics.some(t => t.text.includes("多帧 ZSTD")));
    }

    const codexFile = path.join(tmpHome, "rollout-2026-11-26.jsonl");
    fs.writeFileSync(codexFile, [
        JSON.stringify({ timestamp: "2026-11-26T02:00:00Z", type: "session_meta", payload: { id: "c1", cwd: "/tmp/codex-proj" } }),
        JSON.stringify({ timestamp: "2026-11-26T02:01:00Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions\nignored" }] } }),
        JSON.stringify({ timestamp: "2026-11-26T02:02:00Z", type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "关于灾备方案探讨：放弃主备中心服务共用同一数据库" }] } }),
        JSON.stringify({ timestamp: "2026-11-26T02:03:00Z", type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 5000, cached_input_tokens: 4000, output_tokens: 200 } } } }),
    ].join("\n") + "\n");
    const codexStat = fs.statSync(codexFile);
    const codexParsed = parseCodexFile({ path: codexFile, mtimeMs: codexStat.mtimeMs, size: codexStat.size }, ledgerCache);
    assert.equal(codexParsed.dailyBuckets["2026-11-26"].tokens, 5200);
    assert.ok(codexParsed.topics.some(t => t.text.includes("灾备方案探讨")), "Codex collector must extract response_item user messages");
    assert.ok(!codexParsed.topics.some(t => t.text.includes("AGENTS.md")), "Codex collector must ignore AGENTS.md wrapper");

    // ---- 11. Hindsight Five Upgrades Regression ----
    // (a) Scheduled collection NEVER writes raw session episodes into main conclusion store — stages to rollups/raw-episodes.json.gz
    const epHome = path.join(tmpHome, "ep-home");
    let mockEpisodes = [
        {
            source: "antigravity",
            sessionId: "sess-huazhi-01",
            date: "2026-11-26",
            startedDate: "2026-11-26",
            lastActive: Date.now() - 60_000,
            project: "华智ai 产品线 2.0",
            workspace: "/tmp/华智ai 产品线 2.0",
            title: "华智AI 2.0 产品立项与飞书白板架构图设计",
            problems: ["优化华智AI 2.0 四份立项文档并嵌入飞书白板架构图"],
            toolsUsed: ["write_file", "lark-doc", "lark-whiteboard"],
            filesTouched: ["立项方案.md", "需求说明书.md"],
            outputs: ["已完成 4 份本地文档与飞书知识库 4 篇子文档同步，并嵌入原生飞书白板架构图。"],
            turns: 24,
            tokens: 10821326,
        },
    ];
    const epEngine = createCognitiveMemoryEngine({
        home: epHome,
        getArchiveDir: () => path.join(epHome, "QLEX-Memory"),
        getSessionEpisodes: () => mockEpisodes,
    });
    const epRun1 = epEngine.compressSync();
    assert.equal(epRun1.cognitive.activeConclusions, 0, "Scheduled compressSync must NOT write raw episodes into main conclusion store");
    assert.ok(epRun1.stagedRollups >= 1 && epRun1.cognitive.rollupsCount >= 1, "Scheduled compressSync must stage raw episodes into rollups/");

    // Default conclusion-only recall does NOT return unstaged raw rollups
    const defaultRecallNoRollup = epEngine.recall("华智AI 2.0 立项文档 飞书白板", { level: "L2", limit: 5 });
    assert.equal(defaultRecallNoRollup.results.length, 0, "Default recall (conclusion-only) must exclude raw rollups");

    // Explicit includeRollups drill-down DOES find the staged raw rollup
    const rollupDrilldown = epEngine.recall("华智AI 2.0 立项文档 飞书白板", { level: "L2", includeRollups: true, limit: 5 });
    assert.ok(rollupDrilldown.results.some(r => r.recordKind === "rollup" && r.l2.includes("### 最终产出与结论")), "Explicit includeRollups recall must return raw rollup");

    // (b) Consolidation distills raw rollup -> conclusion in main store, then default recall surfaces the conclusion!
    const consRes1 = await epEngine.consolidateCenterMemory({ force: true });
    assert.ok(!consRes1.skipped && consRes1.stats.distilledCount >= 1, "Consolidation must distill substantive raw rollup into conclusion layer");
    const conclusionRecall1 = epEngine.recall("华智AI 2.0 立项文档 飞书白板", { level: "L1", limit: 5 });
    assert.ok(conclusionRecall1.results.some(r => r.recordKind === "conclusion"), "Default recall must surface distilled conclusion after consolidation");

    // Evolving the same session updates staging rollup & next consolidation supersedes conclusion cleanly
    mockEpisodes = [{
        ...mockEpisodes[0],
        lastActive: Date.now(),
        turns: 30,
        outputs: ["已完成 4 份文档排期去专业缩写优化（M1-M4 改为第一至四阶段），全部通过终审校验。"],
    }];
    epEngine.compressSync();
    await epEngine.consolidateCenterMemory({ force: true });
    const epDiag = epEngine.diagnose();
    assert.ok(epDiag.cognitive.supersededItems >= 1, "Evolving session distilled conclusion must SUPERSEDE cleanly via factKey");
    assert.equal(epDiag.noiseCount, 0);

    // (c) Minimum relevance threshold drops off-topic noise cleanly + default token budget cap enforced
    const offTopic = engine.recall("火星烤冷面量子番茄香蕉火箭发射", { level: "L1" });
    assert.equal(offTopic.results.length, 0, "Completely off-topic query must return 0 results under minScore floor");
    assert.ok(offTopic.token_budget > 0 && offTopic.token_budget <= 4096, "Default recall must enforce a positive token_budget ceiling");

    // (d) Conclusion priority over raw rollups when includeRollups=true
    const mixedRecall = epEngine.recall("华智AI 2.0 终审校验", { includeRollups: true, level: "L1", limit: 5 });
    assert.ok(mixedRecall.results.length >= 1 && mixedRecall.results[0].recordKind === "conclusion", "Conclusions must outrank raw rollups when both layers are queried");

    // (e) Project/Topic Tagging — NEVER outputs date/tool/session tags
    const taggedItem = engine.retain({
        title: "QLEX 多语言向量架构升级",
        content: "决定为 QLEX 记忆系统接入 BGE-M3 多语言向量检索与 3D 星系图谱可视化。",
        project: "QLEX",
        tags: ["codex", "2026-12-02", "episode", "hermes-2", "自定义主题"],
    });
    assert.ok(taggedItem.item.tags.includes("project:QLEX"), "Tags must include normalized project tag");
    assert.ok(taggedItem.item.tags.includes("记忆系统"), "Tags must include inferred domain topic tag");
    assert.ok(taggedItem.item.tags.includes("自定义主题"), "Valid user semantic tags must be preserved");
    assert.ok(!taggedItem.item.tags.some(t => /^2026-/.test(t) || ["codex", "episode", "hermes-2"].includes(t)), "Date/tool/session noise tags must be stripped");

    // (f) Multilingual cross-lingual vector recall + historical vector reindex
    const reindexRes = await engine.reindexEmbeddings({ force: true });
    assert.ok(reindexRes.ok && reindexRes.indexedTotal >= 4 && reindexRes.dimensions === 512, "Builtin multilingual vector reindex must index all active items");
    const crossLingual = await engine.recallAsync("multilingual embedding vector 3d galaxy", { level: "L1", minScore: 0.25 });
    assert.ok(crossLingual.results.some(r => r.id === taggedItem.item.id), "English query must recall Chinese memory via multilingual semantic vector stream");
    const strictSem = engine.recall("火星烤冷面", { minScores: { semantic: 0.50 } });
    assert.equal(strictSem.results.length, 0, "Strict per-stage minScores.semantic floor must reject low-similarity noise");

    // (g) Hindsight layout migration (legacy episode -> rollups + tag cleanup + backup)
    const migHome = path.join(tmpHome, "mig-home");
    const migEngine = createCognitiveMemoryEngine({
        home: migHome,
        getArchiveDir: () => path.join(migHome, "QLEX-Memory"),
    });
    migEngine.retain({
        title: "QLEX 架构结论",
        content: "QLEX 采用结论层与原始 rollup 隔离架构，召回优先返回高密度结论。",
        project: "QLEX",
        bank: "world",
    });
    migEngine.retain({
        title: "[Codex] 原始会话碎片",
        content: "这是一条模拟历史版本的原始会话 episode 记录，应当被迁移出结论主库。",
        originChannel: "episode",
        memoryType: "episode",
        project: "bot-3",
    });
    const migRes = migEngine.migrateToHindsightLayout({ backup: true, dryRun: false });
    assert.equal(migRes.migratedEpisodes, 1, "Migration must move legacy active episode out of main store");
    assert.equal(migRes.afterActive, 1, "Only conclusion memory should remain active in main store");
    assert.ok(migRes.backupDir && fs.existsSync(path.join(migRes.backupDir, "store.json.gz")), "Migration must create backup before mutating store");

    // (h) 3D Memory Galaxy graph export
    const g3d = engine.exportGraph3D({ includeRollups: true, includeSemanticEdges: true });
    assert.ok(g3d.nodes.length >= 4 && g3d.edges.length >= 2, "exportGraph3D must emit nodes and edges");
    assert.ok(g3d.nodes.some(n => n.kind === "project"), "exportGraph3D must include project cluster hub nodes");
    const cliGraph3d = JSON.parse(execFileSync(process.execPath, [cliPath, "graph-3d", "--json"], { env, encoding: "utf8" }));
    assert.ok(cliGraph3d.stats.totalNodes >= 4, "CLI graph-3d must return valid 3D galaxy payload");

    console.log("ALL QLEX v3.5 HINDSIGHT COGNITIVE MEMORY & 3D GRAPH TESTS PASSED!", JSON.stringify({
        engineVersion: diag.engineVersion,
        activeItems: diag.cognitive.activeItems,
        supersededItems: diag.cognitive.supersededItems,
        embeddingModel: reindexRes.model,
        vectorIndexed: reindexRes.indexedTotal,
        graph3dNodes: g3d.stats.totalNodes,
        graph3dEdges: g3d.stats.totalEdges,
        installedAgentDirs: installRes.status.installedCount,
    }));
} finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
}
