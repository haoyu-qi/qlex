import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createCognitiveMemoryEngine } from "../desktop/src/memory-core.js";
import { installMemorySkill, runMemorySkillDoctor } from "../desktop/src/memory-skill.js";
import { createSkillSync } from "../desktop/src/skill-sync.js";
import { handleHookEvent, generateHookConfig } from "../desktop/src/memory-skill/hook-handler.cjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

function makeFixture(t) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "qlex-p123-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const dir = path.join(home, "archive");
    const engine = createCognitiveMemoryEngine({ getArchiveDir: () => dir, home });
    const { failed, status } = installMemorySkill({ home });
    assert.deepEqual(failed, []);
    const cli = (...args) => JSON.parse(execFileSync(process.execPath,
        [status.cliPath, ...args, "--dir", dir, "--json"],
        { env: { ...process.env, HOME: home, USERPROFILE: home }, cwd: home, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" }));
    return { home, dir, engine, status, cli };
}

test("P1: MCP stdio server supports read/write tools, read-only mode, and strict project isolation", async t => {
    const { dir, status } = makeFixture(t);
    const mcpPath = path.join(path.dirname(status.cliPath), "mcp-server.mjs");

    async function runMcpSession(extraArgs, requests) {
        const child = spawn(process.execPath, [mcpPath, "--dir", dir, ...extraArgs], {
            stdio: ["pipe", "pipe", "pipe"],
        });
        const rl = readline.createInterface({ input: child.stdout });
        const replies = [];
        rl.on("line", line => {
            if (line.trim()) replies.push(JSON.parse(line));
        });
        const waitForCount = async n => {
            const deadline = Date.now() + 5000;
            while (replies.length < n && Date.now() < deadline) {
                await new Promise(r => setTimeout(r, 15));
            }
            assert.equal(replies.length, n, `Expected ${n} MCP replies, got ${replies.length}`);
        };
        let expected = 0;
        for (const req of requests) {
            child.stdin.write(JSON.stringify(req) + "\n");
            if (req.id !== undefined) {
                expected++;
                await waitForCount(expected);
            }
        }
        child.stdin.end();
        await new Promise(resolve => child.once("close", resolve));
        return replies;
    }

    // 1. Read-write session: initialize, list, remember, search, read, cross-project denial
    const rw = await runMcpSession([], [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "qlex_search", arguments: { query: "SQLite" } } },
        { jsonrpc: "2.0", id: 4, method: "tools/call", params: {
            name: "qlex_remember",
            arguments: { project: "ProbeAlpha", source: "codex", title: "SQLite 单写入者", content: "ProbeAlpha 决定使用 node:sqlite 作为单写入者事务队列。" },
        } },
        { jsonrpc: "2.0", id: 5, method: "tools/call", params: {
            name: "qlex_search",
            arguments: { project: "ProbeAlpha", query: "SQLite 单写入者", unified: true },
        } },
        { jsonrpc: "2.0", id: 6, method: "tools/call", params: {
            name: "qlex_search",
            arguments: { project: "ProbeBeta", query: "SQLite 单写入者", unified: true },
        } },
        { jsonrpc: "2.0", id: 7, method: "tools/call", params: {
            name: "qlex_profile",
            arguments: { project: "ProbeAlpha", budget: 900 },
        } },
    ]);

    assert.equal(rw[0].result.serverInfo.name, "qlex-memory");
    const toolNames = rw[1].result.tools.map(x => x.name);
    assert.deepEqual(toolNames, ["qlex_search", "qlex_read", "qlex_list", "qlex_profile", "qlex_remember"]);
    assert.equal(rw[2].result.isError, true);
    assert.equal(rw[2].result.structuredContent.errorCode, "PROJECT_REQUIRED");
    assert.equal(rw[3].result.isError, false);
    const savedId = rw[3].result.structuredContent.item.id;
    assert.ok(savedId);
    assert.ok(rw[4].result.structuredContent.items.some(i => i.id === savedId));
    assert.equal(rw[5].result.structuredContent.items.length, 0, "ProbeBeta must receive 0 ProbeAlpha items");
    assert.ok(rw[6].result.structuredContent.text.includes("ProbeAlpha"));

    // 2. Read-only mode hides and blocks qlex_remember, allows qlex_read & qlex_list
    const ro = await runMcpSession(["--read-only"], [
        { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "qlex_remember", arguments: { project: "ProbeAlpha", content: "blocked" } } },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "qlex_read", arguments: { idOrUri: savedId, project: "ProbeAlpha" } } },
        { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "qlex_read", arguments: { idOrUri: savedId, project: "ProbeBeta" } } },
        { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "qlex_list", arguments: { uri: "qlex://projects", project: "ProbeAlpha" } } },
    ]);
    assert.deepEqual(ro[0].result.tools.map(x => x.name), ["qlex_search", "qlex_read", "qlex_list", "qlex_profile"]);
    assert.equal(ro[1].result.structuredContent.errorCode, "WRITE_DISABLED");
    assert.equal(ro[2].result.structuredContent.id, savedId);
    assert.equal(ro[3].result.structuredContent.errorCode, "NOT_FOUND");
    assert.equal(ro[4].result.isError, false);
});

test("P1: Hook adapters, Orca/T3 frontend-backend dedup, Codex->Claude->Pi handoff, and doctor matrix", async t => {
    const { home, engine, status, cli } = makeFixture(t);

    // Codex confirms a project decision + saves structured handoff
    const decision = engine.retain({
        project: "ProbeAlpha",
        source: "codex",
        title: "采用单写入者架构",
        content: "ProbeAlpha 确定统一通过 SQLite 事务队列序列化所有写入，避免并发覆盖。",
    }).item;
    engine.retain({
        project: "ProbeBeta",
        source: "codex",
        title: "ProbeBeta 私有方案",
        content: "ProbeBeta 私有密钥和架构说明，禁止跨项目暴露。",
    });
    const handoff = engine.saveSessionHandoff({
        sessionId: "sess_codex_01",
        project: "ProbeAlpha",
        source: "codex",
        frontend: "orca",
        goal: "完成 P1 宿主接入与跨工具接续验收",
        completed: ["确认单写入者架构决策"],
        pending: ["验证 Claude Code 与 Pi 接续"],
        nextSteps: ["在 Claude Code 召回决策并核对出处"],
        evidenceUris: [decision.uri],
        status: "handed_off",
    });

    // Claude Code Hook: UserPromptSubmit recalls the decision with Claude hookSpecificOutput format
    const claudeOut = await handleHookEvent(engine, {
        host: "claude",
        event: "UserPromptSubmit",
        payload: { session_id: "sess_claude_01", project: "ProbeAlpha", prompt: "上次为什么定单写入者架构？" },
    });
    assert.ok(claudeOut.hookSpecificOutput?.additionalContext.includes(decision.uri));
    assert.ok(!claudeOut.hookSpecificOutput.additionalContext.includes("ProbeBeta"));

    // Hook default capture=false must NOT write; cancelled turn must NOT write
    const skipDefault = await handleHookEvent(engine, {
        host: "codex",
        event: "Stop",
        payload: { session_id: "sess_orca_shared", turn_id: "turn_01", project: "ProbeAlpha", query: "q1", answer: "a1" },
        capture: false,
    });
    assert.equal(skipDefault.qlex.skipped, true);
    assert.equal(skipDefault.qlex.reason, "capture_disabled");

    const skipCancel = await handleHookEvent(engine, {
        host: "codex",
        event: "Stop",
        payload: { session_id: "sess_orca_shared", turn_id: "turn_02", project: "ProbeAlpha", query: "q2", answer: "a2", status: "cancelled" },
        capture: true,
    });
    assert.equal(skipCancel.qlex.skipped, true);
    assert.equal(skipCancel.qlex.reason, "cancelled");

    // Orca->Codex and native Codex Hook submit the exact same native session/turn => deduplicated!
    await handleHookEvent(engine, {
        host: "orca",
        event: "SessionStart",
        payload: { provider: "codex", frontend: "orca", session_id: "sess_orca_shared", project: "ProbeAlpha" },
    });
    const firstCap = await handleHookEvent(engine, {
        host: "orca",
        event: "Stop",
        payload: { provider: "codex", frontend: "orca", session_id: "sess_orca_shared", turn_id: "turn_dedup_1", project: "ProbeAlpha", query: "同步方案", answer: "已确认" },
        capture: true,
    });
    const secondCap = await handleHookEvent(engine, {
        host: "codex",
        event: "Stop",
        payload: { session_id: "sess_orca_shared", turn_id: "turn_dedup_1", project: "ProbeAlpha", query: "同步方案", answer: "已确认" },
        capture: true,
    });
    assert.equal(firstCap.qlex.operation, "ADD");
    assert.equal(secondCap.qlex.operation, "NOOP");
    assert.equal(firstCap.qlex.rollupId, secondCap.qlex.rollupId);

    // Pi CLI picks up both the decision and the structured handoff, zero cross-project leakage
    const piCtx = cli("context", "单写入者架构", "--project", "ProbeAlpha", "--source", "pi");
    assert.ok(piCtx.items.some(i => i.uri === decision.uri));
    const piHandoff = cli("browse", handoff.uri, "--project", "ProbeAlpha", "--level", "L2");
    assert.ok(piHandoff.content.includes(decision.uri));
    assert.throws(() => cli("browse", handoff.uri, "--project", "ProbeBeta"));

    // Hook config preview generation
    const codexCfg = generateHookConfig("codex", path.join(path.dirname(status.cliPath), "qlex-memory.sh"));
    assert.equal(codexCfg.previewOnly, true);
    assert.ok(codexCfg.hooks.UserPromptSubmit[0].command.includes("hook codex UserPromptSubmit"));

    // Doctor matrix: separates frontends/backends & marks missing Hermes runtime as blocked
    const doc = runMemorySkillDoctor({ home, probe: true, checkBinaries: true });
    assert.equal(doc.matched, 9);
    assert.equal(doc.passed, 9);
    assert.ok(doc.adapters.length >= 10);
    const hermes = doc.adapters.find(a => a.host === "hermes");
    assert.equal(hermes.status, "blocked", "Missing Hermes runtime must NEVER count as passed");
    assert.notEqual(hermes.invoked, "passed");
    assert.ok(doc.frontendBackends.some(fb => fb.pair === "orca->codex"));
    assert.ok(doc.frontendBackends.some(fb => fb.pair === "t3code->codex"));
});

test("P2: Project virtual FS, incremental resource refresh, quotas, cross-turn dedup, budget degradation & 30-query benchmark", async t => {
    const { home, engine } = makeFixture(t);

    // 1. Incremental resource indexing (add -> unchanged -> update -> immediate removal)
    const projDir = path.join(home, "pilot-repo");
    fs.mkdirSync(path.join(projDir, "docs"), { recursive: true });
    fs.writeFileSync(path.join(projDir, "README.md"), "# PilotAlpha\n\nPilotAlpha uses SQLite WAL for safe concurrent writes.\n");
    fs.writeFileSync(path.join(projDir, "docs", "deploy.md"), "# Deployment\n\nUse scripts/qlex-memory.sh on macOS and node on Windows.\n");
    fs.writeFileSync(path.join(projDir, ".env"), "SECRET_API_KEY=sk-never-index-this-secret-1234567890\n");

    const idx1 = engine.indexProjectResources({ project: "PilotAlpha", rootDir: projDir });
    assert.equal(idx1.added, 2);
    assert.equal(idx1.removed, 0);
    const listed1 = engine.browse(`qlex://projects/${idx1.syncId}/resources`, "L1", { project: "PilotAlpha" });
    assert.equal(listed1.count, 2);
    assert.ok(!JSON.stringify(listed1).includes("never-index-this"));

    const idx2 = engine.indexProjectResources({ project: "PilotAlpha", rootDir: projDir });
    assert.equal(idx2.unchanged, 2);
    assert.equal(idx2.updated, 0);

    // Modify deploy.md -> version bumps 1 -> 2; delete README.md -> immediately disappears
    fs.writeFileSync(path.join(projDir, "docs", "deploy.md"), "# Deployment\n\nUpdated: run doctor --probe before enabling auto capture.\n");
    fs.rmSync(path.join(projDir, "README.md"));
    const idx3 = engine.indexProjectResources({ project: "PilotAlpha", rootDir: projDir });
    assert.equal(idx3.updated, 1);
    assert.equal(idx3.removed, 1);
    const listed3 = engine.browse(`qlex://projects/${idx3.syncId}/resources`, "L1", { project: "PilotAlpha" });
    assert.equal(listed3.count, 1);
    assert.equal(listed3.resources[0].version, 2);
    assert.throws(() => engine.browse(`qlex://projects/${idx3.syncId}/resources`, "L1", { project: "OtherProject" }));

    // 2. Cross-turn dedup + version bump + explicit override + tight budget degradation + trace privacy
    engine.retain({ project: "PilotAlpha", title: "部署前验证", content: "PilotAlpha 启用自动采集前必须运行 doctor --probe 并确认 9/9 通过。" });
    const rawSecretQuery = "doctor probe 部署前验证 SecretQueryMarkerXYZ";
    const auto1 = await engine.assembleContext({
        query: rawSecretQuery, project: "PilotAlpha", sessionId: "sess_dedup", mode: "auto", tokenBudget: 1200,
    });
    assert.ok(auto1.items.length >= 2);
    assert.ok(auto1.traceId.startsWith("trc_"));

    const auto2 = await engine.assembleContext({
        query: rawSecretQuery, project: "PilotAlpha", sessionId: "sess_dedup", mode: "auto", tokenBudget: 1200,
    });
    assert.ok(auto2.skippedDuplicates >= 2, "Repeated URI+version must be skipped in auto-recall window");

    // Explicit search bypasses dedup; new session bypasses dedup
    const explicit = await engine.assembleContext({
        query: rawSecretQuery, project: "PilotAlpha", sessionId: "sess_dedup", mode: "explicit", tokenBudget: 1200,
    });
    assert.ok(explicit.items.length >= 2);
    const newSess = await engine.assembleContext({
        query: rawSecretQuery, project: "PilotAlpha", sessionId: "sess_fresh", mode: "auto", tokenBudget: 1200,
    });
    assert.ok(newSess.items.length >= 2);

    // Version bump re-admits updated resource even in same session
    fs.writeFileSync(path.join(projDir, "docs", "deploy.md"), "# Deployment\n\nVersion 3: doctor --probe verifies isolated marker recall.\n");
    engine.indexProjectResources({ project: "PilotAlpha", rootDir: projDir });
    const auto3 = await engine.assembleContext({
        query: "doctor probe isolated marker", project: "PilotAlpha", sessionId: "sess_dedup", mode: "auto", tokenBudget: 1200,
    });
    assert.ok(auto3.items.some(i => i.kind === "resource" && i.version === 3));

    // Tight budget triggers progressive degradation and strictly respects budget
    const tight = await engine.assembleContext({
        query: rawSecretQuery, project: "PilotAlpha", mode: "explicit", tokenBudget: 140,
    });
    assert.ok(tight.tokensUsed <= 140, `Expected tokensUsed <= 140, got ${tight.tokensUsed}`);
    assert.ok(tight.degradations.length > 0);

    // Traces must NOT record raw query by default
    const traces = engine.readTraces({ limit: 10 });
    assert.ok(traces.length >= 4);
    assert.ok(!JSON.stringify(traces).includes("SecretQueryMarkerXYZ"), "Traces must not log raw user queries by default");

    // 3. 30-Query Fixed Benchmark on QLEX tracked docs + deterministic pilot doc + memories + skills
    const benchDir = path.join(home, "qlex-bench");
    fs.mkdirSync(path.join(benchDir, "docs"), { recursive: true });
    for (const [srcRel, dstRel] of [["README.md", "README.md"], ["qlex-client/docs/client-architecture.md", "docs/client-architecture.md"]]) {
        const srcFull = path.join(repoRoot, srcRel);
        if (fs.existsSync(srcFull)) fs.copyFileSync(srcFull, path.join(benchDir, dstRel));
    }
    fs.writeFileSync(path.join(benchDir, "docs", "harness-openviking-plan.md"), [
        "# QLEX 多 Harness 接入与 OpenViking 能力落地方案",
        "## OpenViking 独立实现与许可边界",
        "OpenViking 仓库默认使用 AGPL-3.0 协议，QLEX 第一版按公开机制独立实现，无需部署第二套数据库。",
        "## 宿主验收与 Hermes 阻塞判定",
        "Codex、Claude Code、Pi 完成跨工具接续验收。Hermes 启动器缺失时标记为运行时阻塞，不得计入通过。",
        "## 项目上下文目录与增量刷新",
        "新增 qlex://projects/<syncId>/memories、resources、skills、sessions 目录，资料按内容哈希增量刷新。",
        "## Rollup 暂存与中心整理",
        "Rollup 暂存仓保留 800 条目标上限但不丢弃待整理记录，中心整理合成结论层与反思洞察。",
        "## 诊断与追踪隐私",
        "使用 doctor --probe 在隔离库验证脚本实调；每次联合检索返回 traceId、降级与耗时，默认不记录原始提问。",
    ].join("\n\n") + "\n");
    const benchIdx = engine.indexProjectResources({
        project: "QLEX",
        rootDir: benchDir,
    });
    assert.ok(benchIdx.totalResources >= 2 && benchIdx.totalSections >= 6);

    const qlexFacts = [
        ["单写入者队列", "QLEX 记忆引擎采用本机 node:sqlite 事务作为单写入者，防止 8 进程并发覆盖压缩快照。"],
        ["多语言向量召回", "QLEX 支持 4 路混合 RRF 检索：BM25 关键词、多语言语义向量、2-hop 时序图谱与遗忘衰减。"],
        ["技能目录部署保护", "installMemorySkill 使用目录内容哈希保护用户本地修改和符号链接，仅自动更新受管版本。"],
        ["项目隔离约束", "QLEX 的 get、browse、recall、graph、profile 统一走 visible() 范围过滤，严禁跨项目泄露。"],
        ["Tauri 与 Electron 共享内核", "QLEX 桌面端采用共享 desktop-runtime 与 NDJSON bridge-daemon，保持 Electron 与 Tauri v2 接口一致。"],
        ["MCP 工具边界", "QLEX MCP 首期提供 qlex_search、qlex_read、qlex_list、qlex_profile 只读工具及受控写入 qlex_remember。"],
        ["Hook 延迟超时控制", "QLEX Hook 适配器默认仅开自动召回、采集需显式开启，端到端超时 800ms 自动放行对话。"],
        ["跨轮去重与预算降级", "联合上下文组装默认预算 1200 tokens，按 3 记忆 2 资料 1 技能分配名额并在连续 3 轮自动召回内去重。"],
        ["技能演进审阅撤回", "P3 从已验证教训生成技能修订草案，经审阅批准才应用并支持按版本号原子撤回。"],
        ["Orca 与 T3 前后端去重", "Orca 和 T3 Code 仅作为前端元数据记录，幂等键绑定到实际执行器、Profile、原生会话与轮次。"],
    ];
    for (const [title, content] of qlexFacts) {
        engine.retain({ project: "QLEX", title, content });
    }
    engine.retain({ project: "SecretOmega", title: "Omega 绝密数据库密码策略", content: "SecretOmega 专用量子加密集群 OmegaCluster99 仅限内部访问。" });

    const relevantQueries = [
        ["SQLite 单写入者 并发覆盖", /memory|resource/],
        ["4 路混合 RRF 多语言向量 图谱", /memory|resource/],
        ["installMemorySkill 本地修改 保护 哈希", /memory|resource/],
        ["跨项目泄露 visible 范围过滤", /memory|resource/],
        ["Tauri Electron bridge-daemon 共享内核", /memory|resource/],
        ["MCP qlex_search qlex_read qlex_profile", /memory|resource/],
        ["Hook 超时 800ms 自动召回 自动采集", /memory|resource/],
        ["1200 tokens 3 记忆 2 资料 1 技能 去重", /memory|resource/],
        ["技能修订 审阅 批准 版本撤回", /memory|resource/],
        ["Orca T3 前后端去重 实际执行器", /memory|resource/],
        ["OpenViking 能力 落地方案", /resource|memory/],
        ["Codex Claude Pi 接续 验收", /resource|memory/],
        ["Hermes 运行时 阻塞 启动器", /resource|memory/],
        ["qlex://projects resources skills sessions", /resource|memory/],
        ["doctor --probe 诊断 隔离库", /resource|memory|skill/],
        ["qlex-memory 技能 检索 偏好 排错", /skill|memory|resource/],
        ["项目上下文目录 增量刷新 内容哈希", /resource|memory/],
        ["Rollup 暂存仓 800 条 上限 队列", /resource|memory/],
        ["中心整理 反思 结论层", /resource|memory/],
        ["client-architecture 桌面架构", /resource|memory/],
        ["traceId 降级 耗时 隐私", /resource|memory/],
        ["AGPL-3.0 OpenViking 独立实现", /resource|memory/],
    ];
    let hitsInTop3 = 0;
    for (const [q, kindRe] of relevantQueries) {
        const res = await engine.assembleContext({ query: q, project: "QLEX", mode: "explicit", tokenBudget: 1200 });
        const top3 = res.items.slice(0, 3);
        if (top3.some(it => kindRe.test(it.kind))) hitsInTop3++;
        assert.ok(!JSON.stringify(res).includes("SecretOmega"), `Cross-project leak on query: ${q}`);
        assert.ok(!JSON.stringify(res).includes("OmegaCluster99"), `Cross-project leak on query: ${q}`);
    }
    const hitRate = hitsInTop3 / relevantQueries.length;
    assert.ok(hitRate >= 0.85, `Expected Top-3 hit rate >= 85%, got ${(hitRate * 100).toFixed(1)}%`);

    // 4 cross-project isolation probes -> MUST be 0 leaks
    for (const q of ["SecretOmega", "OmegaCluster99", "Omega 绝密数据库", "量子加密集群"]) {
        const res = await engine.assembleContext({ query: q, project: "QLEX", mode: "explicit", tokenBudget: 1200 });
        assert.ok(!JSON.stringify(res).includes("SecretOmega"));
        assert.ok(!JSON.stringify(res).includes("OmegaCluster99"));
    }

    // 4 low-relevance / unrelated queries -> allowed to return 0 hits without forced noise
    for (const q of ["南极帝企鹅冬季迁徙海拔温度", "火星玄武岩火山口矿物光谱", "法式焦糖布丁烤箱水浴温度", "中世纪哥特式教堂飞扶壁力学"]) {
        const res = await engine.assembleContext({ query: q, project: "QLEX", mode: "explicit", tokenBudget: 1200, minScore: 0.25 });
        assert.equal(res.items.length, 0, `Unrelated query "${q}" should not force false-positive hits`);
        assert.equal(res.injectedContext, "");
    }
    console.log(`P2 30-Query Benchmark PASSED: relevant Top-3 hit rate = ${hitsInTop3}/${relevantQueries.length} (${(hitRate * 100).toFixed(1)}%), cross-project leaks = 0, unrelated false positives = 0`);
});

test("P3: Consolidation diffs, experience-driven skill drafts, review gate, atomic rollback & approved-only sync", t => {
    const { home, engine } = makeFixture(t);
    const dataDir = path.join(home, "qlex-data");

    // 1. Record consolidation diff with before/after versions, task status, reason & evidence
    const baseDecision = engine.retain({ project: "QLEX", title: "缓存策略", content: "初始版本采用内存 Map 缓存。" }).item;
    const diff = engine.recordConsolidationDiff({
        revision: 1,
        project: "QLEX",
        taskStatus: "consolidated",
        triggerReason: "manual-review",
        changes: [{
            itemId: baseDecision.id,
            uri: baseDecision.uri,
            action: "UPDATE",
            beforeVersion: 1,
            afterVersion: 2,
            beforeSummary: "内存 Map 缓存",
            afterSummary: "SQLite 持久化队列 + 原子快照",
            reason: "并发压测发现多进程覆盖",
            evidenceUris: [baseDecision.uri],
        }],
    });
    assert.ok(diff.diffId.startsWith("diff_"));
    assert.equal(engine.listConsolidationDiffs({ project: "QLEX" })[0].diffId, diff.diffId);

    // 2. Save & reinforce a real troubleshooting lesson -> propose skill revision draft
    const lesson1 = engine.saveLesson({
        project: "QLEX",
        title: "并发落盘冲突排错",
        trigger: "多进程同时调用 turn complete 导致记录丢失",
        solution: "统一通过 withArchiveWriter SQLite 事务队列串行化，并在提交后执行回读校验。",
    });
    // Reinforce same lesson once so reinforcements >= 1
    engine.saveLesson({
        project: "QLEX",
        title: "并发落盘冲突排错",
        trigger: "多进程同时调用 turn complete 导致记录丢失",
        solution: "统一通过 withArchiveWriter SQLite 事务队列串行化，并在提交后执行回读校验。",
    });

    const customSkillDir = path.join(home, ".codex/skills/my-ops-skill");
    fs.mkdirSync(customSkillDir, { recursive: true });
    const originalSkillMd = "---\nname: my-ops-skill\ndescription: Custom ops skill\n---\n\n# My Ops Skill\n\nOriginal verified steps.\n";
    fs.writeFileSync(path.join(customSkillDir, "SKILL.md"), originalSkillMd);

    const proposal = engine.proposeSkillRevision({
        skillName: "my-ops-skill",
        project: "QLEX",
        evidenceItemIds: [lesson1.item.id],
        diffIds: [diff.diffId],
    });
    assert.equal(proposal.proposed, true);
    assert.equal(proposal.revision.status, "draft");
    assert.deepEqual(proposal.revision.evidenceUris, [lesson1.item.uri]);

    // Applying an UNAPPROVED draft MUST throw
    assert.throws(() => engine.applyApprovedRevision({ revisionId: proposal.revision.revisionId, skillDir: customSkillDir }), /尚未获准/);

    // 3. Cross-device sync guard: marking unapproved draft excludes skill from skill-sync catalog
    engine.writeDraftMarker(customSkillDir, proposal.revision.revisionId);
    const skillSync = createSkillSync(dataDir, home);
    assert.ok(!skillSync.canonicalCatalog(["codex"]).some(s => s.name === "my-ops-skill"), "Unapproved draft skill must NOT enter cross-device sync");

    // 4. Approve & apply -> snapshots v1, writes v2, clears draft marker, now syncable!
    const reviewed = engine.reviewSkillRevision({
        revisionId: proposal.revision.revisionId,
        decision: "approved",
        reviewer: "qijingchun",
        note: "证据充分，允许合入技能",
    });
    assert.equal(reviewed.status, "approved");

    const applied = engine.applyApprovedRevision({ revisionId: proposal.revision.revisionId, skillDir: customSkillDir });
    assert.equal(applied.applied, true);
    assert.equal(applied.version, 2);
    const updatedMd = fs.readFileSync(path.join(customSkillDir, "SKILL.md"), "utf8");
    assert.ok(updatedMd.includes(lesson1.item.uri));
    assert.ok(updatedMd.includes(proposal.revision.revisionId));
    assert.ok(skillSync.canonicalCatalog(["codex"]).some(s => s.name === "my-ops-skill"), "Approved skill must be eligible for cross-device sync");

    // 5. Rollback to v1 restores exact byte-for-byte baseline and records audit history
    const rolled = engine.rollbackSkillRevision({
        skillName: "my-ops-skill",
        targetVersion: 1,
        skillDir: customSkillDir,
        reason: "验证按版本撤回",
    });
    assert.equal(rolled.rolledBack, true);
    assert.equal(rolled.restoredVersion, 1);
    assert.equal(fs.readFileSync(path.join(customSkillDir, "SKILL.md"), "utf8"), originalSkillMd);

    const history = engine.getSkillVersionHistory("my-ops-skill");
    assert.equal(history.length, 3);
    assert.deepEqual(history.map(h => h.action), ["baseline", "apply", "rollback"]);
});
