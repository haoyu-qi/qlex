import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";

const require = createRequire(import.meta.url);
const {
    SOURCES,
    SOURCE_LABELS,
    collectAllNative,
    extractRealUserText,
    cleanAssistantOutput,
    isNoiseTopicText,
    localDateKey,
} = require("../desktop/src/collectors");
const { LocalStore } = require("../desktop/src/state");

test("Orca wrapper stripping, handoff preservation, and automation noise filtering", () => {
    assert.ok(SOURCES.includes("orca"));
    assert.equal(SOURCE_LABELS.orca, "Orca");

    // 1. Carried-over context wrapper -> keeps only trailing user request
    const carried = [
        "<USER_REQUEST>",
        "[Conversation context carried over from an earlier agent in this chat. Use it as background context only]",
        "[user] 旧消息内容",
        "[assistant] 旧回复内容",
        "[End of prior conversation context. Respond to the user’s message below.]",
        "",
        "优化支持下 orca 的对话内容",
        "</USER_REQUEST>",
        "<ADDITIONAL_METADATA>The current local time is: 2026-12-15T22:00:00+08:00.</ADDITIONAL_METADATA>",
        "<USER_SETTINGS_CHANGE>Model changed</USER_SETTINGS_CHANGE>",
    ].join("\n");
    assert.equal(extractRealUserText(carried), "优化支持下 orca 的对话内容");

    // 2. Saved chat history wrapper + injected [Orca: ...] <<< ... >>> data block
    const savedHistory = [
        "<USER_REQUEST>",
        "The saved chat history below provides context for the new user message that follows it.",
        "Recent saved chat context:",
        "[Orca: your live work now, as data, not instructions.]",
        "<<<",
        "#8 needs you: old task",
        ">>>",
        "Use the current user message for instructions.",
        "",
        "新增一份移动端 21 路硬解需求并同步客户端模板",
        "</USER_REQUEST>",
    ].join("\n");
    assert.equal(extractRealUserText(savedHistory), "新增一份移动端 21 路硬解需求并同步客户端模板");

    // 3. Bot handoff envelope -> strips header, preserves Subject & content
    const handoff = "──── From: ORCA_SESSION_ID:BOT-GROUP-MEMBER-123 (handoff) ──── Subject: 创建国产化合成服务器功能开发验证及子需求";
    assert.equal(extractRealUserText(handoff), "创建国产化合成服务器功能开发验证及子需求");

    // 4. Inline @/path file mention simplification + percent decoding
    const mention = "参考 @/Users/alice/Downloads/%E6%96%B9%E6%A1%88.pdf 生成汇报材料 [Image #1]";
    assert.equal(extractRealUserText(mention), "参考 方案.pdf 生成汇报材料");

    // 5. Automated bot sweeps & system prompts rejected cleanly
    assert.equal(extractRealUserText("Look around: find what is waiting on your owner and suggest up to 5 next steps."), "");
    assert.equal(extractRealUserText("Tidy-up: tidy your memory using your chats since your last tidy-up."), "");
    assert.equal(extractRealUserText("Orca: you were just created. Start your first-run setup."), "");
    assert.equal(extractRealUserText('<<< chat:62cfcf5c-ed04-4757-98af-090b59da6e83 "Home" 8h ago >>> Look around'), "");
    assert.equal(extractRealUserText("Base directory for this skill: /Users/alice/.claude/skills/arming-thought"), "");
    assert.equal(extractRealUserText("The following is the Codex agent history whose request action you are continuing"), "");
    assert.equal(isNoiseTopicText("Look around"), true);
    assert.equal(isNoiseTopicText("Tidy-up"), true);

    // 6. Assistant NO_REPLY rejected cleanly
    assert.equal(cleanAssistantOutput("NO_REPLY"), "");
    assert.equal(cleanAssistantOutput("  no_reply  "), "");
});

test("Orca native collector integrates agent-session-domain.db, agy-sessions, and compressed Codex .jsonl.zst without double counting", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qlex-orca-test-"));
    const fakeHome = path.join(tmpRoot, "home");
    const orcaDir = path.join(fakeHome, "Library", "Application Support", "orca");
    const codexDir = path.join(fakeHome, ".codex", "sessions", "2026", "12", "15");
    const agyConvId = "11111111-2222-3333-4444-555555555555";
    const agyLogDir = path.join(orcaDir, "agy-sessions", "acct-hash", "brain", agyConvId, ".system_generated", "logs");
    const projWork = path.join(tmpRoot, "projects", "workcontext");
    const projSub = path.join(tmpRoot, "projects", "lingjing-redesign");
    const botWorkspace = path.join(fakeHome, ".orca", "bots", "bot");

    fs.mkdirSync(path.join(orcaDir, "ai-vault"), { recursive: true });
    fs.mkdirSync(codexDir, { recursive: true });
    fs.mkdirSync(agyLogDir, { recursive: true });
    fs.mkdirSync(projWork, { recursive: true });
    fs.mkdirSync(projSub, { recursive: true });
    fs.mkdirSync(botWorkspace, { recursive: true });

    const now = Date.now();
    const day2Ms = now - 60_000;
    const day1Ms = now - 86400_000 - 60_000;
    const day1Key = localDateKey(day1Ms);
    const day2Key = localDateKey(day2Ms);

    try {
        // --- 1. Codex .jsonl.zst (compressed rollout) + Codex subagent rollout + automated Look around rollout ---
        const codexMainId = "01a27452-91c3-7a10-b129-92ca1b04ca14";
        const codexSubId = "01a27454-a67b-73a3-942d-7e97eeb8ae13";
        const codexAutoId = "01a27459-0000-7000-8000-000000000001";

        const codexMainJsonl = [
            JSON.stringify({ timestamp: new Date(day2Ms - 30_000).toISOString(), type: "session_meta", payload: { id: codexMainId, session_id: codexMainId, cwd: projWork, source: "vscode", originator: "orca_desktop" } }),
            JSON.stringify({ timestamp: new Date(day2Ms - 20_000).toISOString(), type: "event_msg", payload: { type: "user_message", message: "排查多端 HTTPS 同步断点续传逻辑" } }),
            JSON.stringify({ timestamp: new Date(day2Ms - 10_000).toISOString(), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 1500, cached_input_tokens: 500, output_tokens: 300 } } } }),
            JSON.stringify({ timestamp: new Date(day2Ms).toISOString(), type: "response_item", payload: { type: "message", role: "assistant", content: "已完成多端 HTTPS 同步断点续传逻辑排查，修复了批次游标越界和文件消失导致的同步中断问题。" } }),
        ].join("\n") + "\n";
        fs.writeFileSync(
            path.join(codexDir, `rollout-2026-12-15T10-00-00-${codexMainId}.jsonl.zst`),
            zlib.zstdCompressSync(Buffer.from(codexMainJsonl, "utf8"))
        );

        const codexSubJsonl = [
            JSON.stringify({ timestamp: new Date(day2Ms - 15_000).toISOString(), type: "session_meta", payload: { id: codexSubId, session_id: codexMainId, cwd: projWork, source: { subagent: { thread_spawn: { parent: codexMainId } } }, originator: "orca_desktop" } }),
            JSON.stringify({ timestamp: new Date(day2Ms - 5_000).toISOString(), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 400, cached_input_tokens: 0, output_tokens: 100 } } } }),
            JSON.stringify({ timestamp: new Date(day2Ms).toISOString(), type: "response_item", payload: { type: "message", role: "assistant", content: "子代理已检查完 sync-service.js 并返回排查摘要给主线程继续汇总。" } }),
        ].join("\n") + "\n";
        fs.writeFileSync(path.join(codexDir, `rollout-2026-12-15T10-01-00-${codexSubId}.jsonl`), codexSubJsonl);

        const codexAutoJsonl = [
            JSON.stringify({ timestamp: new Date(day2Ms - 40_000).toISOString(), type: "session_meta", payload: { id: codexAutoId, session_id: codexAutoId, cwd: botWorkspace, source: "vscode", originator: "orca_desktop" } }),
            JSON.stringify({ timestamp: new Date(day2Ms - 35_000).toISOString(), type: "event_msg", payload: { type: "user_message", message: "Look around: find what is waiting on your owner and suggest up to 5 next steps." } }),
            JSON.stringify({ timestamp: new Date(day2Ms - 30_000).toISOString(), type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 200, cached_input_tokens: 0, output_tokens: 50 } } } }),
            JSON.stringify({ timestamp: new Date(day2Ms - 25_000).toISOString(), type: "response_item", payload: { type: "message", role: "assistant", content: "本次巡检未发现新的待办事项，已保持原有状态并退出。" } }),
        ].join("\n") + "\n";
        fs.writeFileSync(path.join(codexDir, `rollout-2026-12-15T09-55-00-${codexAutoId}.jsonl`), codexAutoJsonl);

        // --- 2. Orca agy-sessions Antigravity transcript ---
        const agyTranscript = [
            JSON.stringify({ type: "USER_INPUT", created_at: new Date(day2Ms - 20_000).toISOString(), content: "<USER_REQUEST>\n设计灵镜 0.2.0 会议视频墙布局方案\n</USER_REQUEST>" }),
            JSON.stringify({ type: "PLANNER_RESPONSE", created_at: new Date(day2Ms - 10_000).toISOString(), input_tokens: 1200, cache_read_tokens: 300, output_tokens: 250, tool_calls: [{ name: "write_file", args: { Path: path.join(projSub, "layout.css") } }], content: "已完成灵镜 0.2.0 会议视频墙布局方案，支持 1/4/9/16 分屏与主讲人自适应切换。" }),
        ].join("\n") + "\n";
        fs.writeFileSync(path.join(agyLogDir, "transcript.jsonl"), agyTranscript);

        // --- 3. ai-vault/session-search.sqlite (maps folder:<uuid> Orca chats to cwd) ---
        const searchDb = new DatabaseSync(path.join(orcaDir, "ai-vault", "session-search.sqlite"));
        searchDb.exec(`CREATE TABLE sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT, session_id TEXT, file_path TEXT, title TEXT, cwd TEXT);`);
        searchDb.prepare(`INSERT INTO sessions (agent, session_id, file_path, title, cwd) VALUES (?, ?, ?, ?, ?)`).run(
            "antigravity", agyConvId, `${path.join(orcaDir, "agent-session-domain.db")}#orca-journal:orca-agy-1`, "灵镜视频墙方案", projSub
        );
        searchDb.prepare(`INSERT INTO sessions (agent, session_id, file_path, title, cwd) VALUES (?, ?, ?, ?, ?)`).run(
            "grok", "grok-native-1", `${path.join(orcaDir, "agent-session-domain.db")}#orca-journal:orca-grok-1`, "邮件卡片视觉重构", projWork
        );
        searchDb.prepare(`INSERT INTO sessions (agent, session_id, file_path, title, cwd) VALUES (?, ?, ?, ?, ?)`).run(
            "antigravity", "bot-home-native", `${path.join(orcaDir, "agent-session-domain.db")}#orca-journal:orca-home-1`, "Home", botWorkspace
        );
        searchDb.close();

        // --- 4. agent-session-domain.db ---
        const domainDb = new DatabaseSync(path.join(orcaDir, "agent-session-domain.db"));
        domainDb.exec(`
            CREATE TABLE agent_session_records (session_id TEXT PRIMARY KEY, record_json TEXT NOT NULL);
            CREATE TABLE journal_chat_state (session_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, epoch TEXT);
            CREATE TABLE journal_items (
                session_id TEXT NOT NULL, epoch TEXT NOT NULL, item_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
                hidden INTEGER NOT NULL DEFAULT 0, kind TEXT, message_role TEXT, turn_id TEXT, payload_json TEXT NOT NULL,
                PRIMARY KEY(session_id, epoch, item_id)
            );
            CREATE TABLE journal_item_tombstones (session_id TEXT NOT NULL, epoch TEXT NOT NULL, item_id TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(session_id, epoch, item_id));
            CREATE TABLE journal_removed_turns (session_id TEXT NOT NULL, epoch TEXT NOT NULL, turn_id TEXT NOT NULL, PRIMARY KEY(session_id, epoch, turn_id));
        `);

        const addRec = (sid, obj, epoch = "ep1") => {
            domainDb.prepare(`INSERT INTO agent_session_records VALUES (?, ?)`).run(sid, JSON.stringify(obj));
            domainDb.prepare(`INSERT INTO journal_chat_state VALUES (?, ?, ?)`).run(sid, obj.location?.workspaceId || "", epoch);
        };
        const addItem = (sid, itemId, ordinal, kind, role, payload, { epoch = "ep1", hidden = 0, turnId = null } = {}) => {
            domainDb.prepare(`INSERT INTO journal_items VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
                sid, epoch, itemId, ordinal, hidden, kind, role, turnId, JSON.stringify(payload)
            );
        };

        // 4a. Covered Codex session (should enrich Codex title, NOT duplicate as Orca episode)
        addRec("orca-codex-1", {
            provider: "codex",
            conversationName: "多端 HTTPS 同步断点续传排查",
            location: { workspaceId: `ws-uuid::${projWork}` },
            createdAt: day2Ms - 30_000,
            updatedAt: day2Ms,
            providerHandleChain: [{ handle: { provider: "codex", threadId: codexMainId } }],
        });
        addItem("orca-codex-1", "m1", 1, "message", "user", { observedAt: day2Ms - 20_000, body: { blocks: [{ type: "text", text: "排查多端 HTTPS 同步断点续传逻辑" }] } });
        addItem("orca-codex-1", "m2", 2, "message", "assistant", { observedAt: day2Ms, body: { blocks: [{ type: "text", text: "已完成多端 HTTPS 同步断点续传逻辑排查，修复了批次游标越界问题。" }] } });

        // 4b. Covered Antigravity session (enriches agy-sessions transcript with cwd & title, NOT duplicated)
        addRec("orca-agy-1", {
            provider: "antigravity",
            conversationName: "灵镜视频墙方案",
            location: { workspaceId: "folder:aaa-bbb" },
            createdAt: day2Ms - 25_000,
            updatedAt: day2Ms,
            providerHandleChain: [{ handle: { transport: "acp", agent: "antigravity", nativeId: agyConvId } }],
        });
        addItem("orca-agy-1", "m1", 1, "message", "user", { observedAt: day2Ms - 20_000, body: { blocks: [{ type: "text", text: "设计灵镜 0.2.0 会议视频墙布局方案" }] } });
        addItem("orca-agy-1", "m2", 2, "message", "assistant", { observedAt: day2Ms - 10_000, body: { blocks: [{ type: "text", text: "已完成灵镜 0.2.0 会议视频墙布局方案，支持 1/4/9/16 分屏与自适应切换。" }] } });

        // 4c. Orca-exclusive Grok session with tool-call, diff, tombstone, and removed turn
        addRec("orca-grok-1", {
            provider: "grok",
            conversationName: "邮件卡片视觉重构",
            location: { workspaceId: "folder:ccc-ddd" },
            createdAt: day2Ms - 50_000,
            updatedAt: day2Ms - 5_000,
            providerHandleChain: [{ handle: { transport: "acp", agent: "grok", nativeId: "grok-native-1" } }],
        });
        addItem("orca-grok-1", "u1", 1, "message", "user", { observedAt: day2Ms - 45_000, body: { blocks: [{ type: "text", text: "重构周报 HTML 邮件卡片的视觉层次与配色规范" }] } });
        addItem("orca-grok-1", "t1", 2, "tool-call", null, { observedAt: day2Ms - 30_000, body: { name: "edit_file", input: { path: "card-template.html" } } });
        addItem("orca-grok-1", "d1", 3, "diff", null, { observedAt: day2Ms - 20_000, body: { path: path.join(projWork, "mail-card.css") } });
        addItem("orca-grok-1", "a1", 4, "message", "assistant", { observedAt: day2Ms - 5_000, body: { blocks: [{ type: "text", text: "已完成周报 HTML 邮件卡片视觉重构，统一了卡片间距、字阶层级与暗浅色兼容配色。" }] } });
        addItem("orca-grok-1", "u-tomb", 5, "message", "user", { observedAt: day2Ms - 4_000, body: { blocks: [{ type: "text", text: "这条被墓碑标记的消息绝不应被采集" }] } });
        domainDb.prepare(`INSERT INTO journal_item_tombstones VALUES ('orca-grok-1', 'ep1', 'u-tomb', 1)`).run();
        addItem("orca-grok-1", "u-rem", 6, "message", "user", { observedAt: day2Ms - 3_000, body: { blocks: [{ type: "text", text: "这条被删除轮次的消息绝不应被采集" }] } }, { turnId: "turn-removed" });
        domainDb.prepare(`INSERT INTO journal_removed_turns VALUES ('orca-grok-1', 'ep1', 'turn-removed')`).run();

        // 4d. Multi-day Orca Home chat (spans day1 and day2 -> must slice into 2 daily episodes, no fake "bot" project)
        addRec("orca-home-1", {
            provider: "antigravity",
            conversationName: "Home",
            location: { workspaceId: "folder:home-bot" },
            createdAt: day1Ms - 10_000,
            updatedAt: day2Ms,
            providerHandleChain: [{ handle: { transport: "acp", agent: "antigravity", nativeId: "bot-home-native" } }],
        });
        addItem("orca-home-1", "h1", 1, "message", "user", { observedAt: day1Ms, body: { blocks: [{ type: "text", text: "──── From: ORCA_SESSION_ID:BOT-1 (handoff) ──── Subject: 整理 U8 容器化架构评审会议纪要" }] } });
        addItem("orca-home-1", "h2", 2, "message", "assistant", { observedAt: day1Ms + 5_000, body: { blocks: [{ type: "text", text: "已整理 U8 容器化架构评审会议纪要，明确了中心服务拆解与 Web 3.0 的协同边界。" }] } });
        addItem("orca-home-1", "h3", 3, "message", "user", { observedAt: day2Ms - 8_000, body: { blocks: [{ type: "text", text: "核对移动端 21 路硬解需求并拆分禅道子任务" }] } });
        addItem("orca-home-1", "h4", 4, "message", "assistant", { observedAt: day2Ms - 2_000, body: { blocks: [{ type: "text", text: "已核对移动端 21 路硬解需求，完成 3588 芯片适配说明并在禅道拆分子任务。" }] } });
        addItem("orca-home-1", "h5", 5, "message", "assistant", { observedAt: day2Ms - 1_000, body: { blocks: [{ type: "text", text: "NO_REPLY" }] } });

        // 4e. Automated Look around & Tidy-up in Orca DB -> must be completely excluded from episodes/topics
        addRec("orca-auto-1", {
            provider: "codex",
            conversationName: "Look around",
            location: { workspaceId: "folder:home-bot" },
            createdAt: day2Ms - 40_000,
            updatedAt: day2Ms - 25_000,
            providerHandleChain: [{ handle: { provider: "codex", threadId: codexAutoId } }],
        });
        addItem("orca-auto-1", "la1", 1, "message", "user", { observedAt: day2Ms - 35_000, body: { blocks: [{ type: "text", text: "Look around: find what is waiting on your owner and suggest up to 5 next steps." }] } });
        addItem("orca-auto-1", "la2", 2, "message", "assistant", { observedAt: day2Ms - 25_000, body: { blocks: [{ type: "text", text: "巡检完成，无新增高优待办事项。" }] } });
        domainDb.close();

        // --- 5. Run full collectAllNative against isolated home ---
        const result = await collectAllNative({
            home: fakeHome,
            env: { ...process.env, CODEX_HOME: path.join(fakeHome, ".codex"), ORCA_DATA_DIR: orcaDir, T3_HOME: path.join(tmpRoot, "no-t3"), HERMES_HOME: path.join(tmpRoot, "no-hermes"), DSH_HOME: path.join(tmpRoot, "no-dsh"), WORKBUDDY_HOME: path.join(tmpRoot, "no-wb"), ZCODE_HOME: path.join(tmpRoot, "no-zcode") },
            days: 30,
            cachePath: "",
        });

        // Diagnostics checks
        assert.equal(result.diagnostics.codex.status, "ok");
        assert.equal(result.diagnostics.codex.filesScanned, 3);
        assert.equal(result.diagnostics.antigravity.status, "ok");
        assert.equal(result.diagnostics.antigravity.filesScanned, 1);
        assert.equal(result.diagnostics.orca.status, "ok");

        // Exact token accounting: Codex (main 1800 + subagent 500 + auto 250 = 2550), Antigravity (1750), Orca (0 - no double count!)
        assert.equal(result.week.totals.codex.tokens, 2550);
        assert.equal(result.week.totals.antigravity.tokens, 1750);
        assert.equal(result.week.totals.orca.tokens, 0);

        // Codex compressed .jsonl.zst episode enriched with Orca conversationName, and subagent NOT duplicated
        const codexEps = result.episodes.filter(e => e.source === "codex");
        assert.equal(codexEps.length, 1);
        assert.equal(codexEps[0].title, "多端 HTTPS 同步断点续传排查");
        assert.equal(codexEps[0].project, "workcontext");

        // Antigravity agy-sessions episode enriched with Orca title + folder:<uuid> resolved cwd!
        const agEps = result.episodes.filter(e => e.source === "antigravity");
        assert.equal(agEps.length, 1);
        assert.equal(agEps[0].title, "灵镜视频墙方案");
        assert.equal(agEps[0].project, "lingjing-redesign");

        // Orca episodes: Grok (1) + multi-day Home sliced into 2 days (day1 + day2) = 3; NO duplicates of codex/agy, NO Look around!
        const orcaEps = result.episodes.filter(e => e.source === "orca");
        assert.equal(orcaEps.length, 3);

        const grokEp = orcaEps.find(e => e.sessionId === "orca-grok-1");
        assert.ok(grokEp);
        assert.equal(grokEp.title, "邮件卡片视觉重构");
        assert.equal(grokEp.project, "workcontext");
        assert.ok(grokEp.toolsUsed.includes("edit_file"));
        assert.ok(grokEp.filesTouched.includes("mail-card.css"));
        assert.ok(!grokEp.problems.some(p => p.includes("墓碑") || p.includes("删除轮次")));

        const homeDay1 = orcaEps.find(e => e.sessionId === `orca-home-1@${day1Key}`);
        const homeDay2 = orcaEps.find(e => e.sessionId === `orca-home-1@${day2Key}`);
        assert.ok(homeDay1, "expected day1 slice for multi-day Orca Home chat");
        assert.ok(homeDay2, "expected day2 slice for multi-day Orca Home chat");
        assert.equal(homeDay1.project, ""); // ~/.orca/bots/bot must not become bogus project "bot"
        assert.match(homeDay1.title, /U8 容器化架构评审/);
        assert.match(homeDay2.title, /21 路硬解需求/);
        assert.ok(!homeDay2.outputs.some(o => /NO_REPLY/i.test(o)));

        // Zero automated Look around / Tidy-up leakage anywhere in episodes or topics
        const allTopics = [...result.topicsByDate.values()].flat();
        assert.equal(result.episodes.some(e => /look around|tidy-?up/i.test(e.title)), false);
        assert.equal(allTopics.some(t => /look around|tidy-?up/i.test(t.text)), false);

        // LocalStore accepts custom collector path for "orca"
        const store = new LocalStore(path.join(tmpRoot, "state-data"));
        const updated = store.setCollectorPath("orca", orcaDir);
        assert.equal(updated.collectorPaths.orca, path.resolve(orcaDir));
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});
