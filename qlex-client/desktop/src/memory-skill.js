"use strict";

/**
 * QLEX Universal Agent Retrieval Skill Generator (`qlex-memory`)
 *
 * Publishes a zero-dependency, self-contained Agent Skill (`SKILL.md` + `scripts/qlex_memory.mjs` + `scripts/memory-core.cjs`)
 * into every local AI agent skill directory (Agents, Codex, Claude Code, Hermes, Antigravity, DSH)
 * so ANY agent can retrieve, retain, reflect, traverse the temporal knowledge graph, and browse `qlex://` L0/L1/L2 context.
 */

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { homedir } = require("node:os");
const { SKILL_ROOTS } = require("./skill-sync");
const memoryCore = require("./memory-core");
const { ENGINE_VERSION } = memoryCore;

const MEMORY_SKILL_NAME = "qlex-memory";
const MEMORY_SKILL_VERSION = "3.7.0";
const LEGACY_RELS = ["SKILL.md", "scripts/memory-core.cjs", "scripts/memory-embeddings.cjs", "scripts/qlex_memory.mjs"];
const LEGACY_360_HASH = "80e6fd3031b9fe9b413f70b0e912a0c7900be401d692669860b836eac3d6db8c";
const RELS = [
    ...LEGACY_RELS,
    "scripts/memory-writer.cjs",
    "scripts/raw-conversation-store.cjs",
    "scripts/memory-context.cjs",
    "scripts/skill-evolution.cjs",
    "scripts/adapters.cjs",
    "scripts/hook-handler.cjs",
    "scripts/mcp-server.mjs",
    "scripts/doctor.cjs",
    "scripts/qlex-memory.sh",
    "references/commands.md",
];
const asset = name => fs.readFileSync(path.join(__dirname, "memory-skill", name), "utf8");

function buildReference() {
    return `# QLEX Memory v${MEMORY_SKILL_VERSION}

本机排障使用 \`doctor --json\`。追加 \`--probe\` 只在临时库验证与当前版本相同的脚本，不会调用模型。写入需要支持 node:sqlite 的 Node.js。macOS 或 Linux 可用 sh "<skill_dir>/scripts/qlex-memory.sh" 启动。用 --dir 指定独立库。项目查询、展开和读取始终传 --project。维护命令中的全库操作仅在用户要求时执行。

## 健康检查与 L3 世界模型画像

\`\`\`bash
# 健康检查（返回引擎版本、结论/Rollup 数与健康分）
node <skill_dir>/scripts/qlex_memory.mjs health --json

# 会话开始拉取 L3 World Model 四维画像（通用约束 / 环境画像 / 项目契约 / 领域教训）
node <skill_dir>/scripts/qlex_memory.mjs profile --project myproj --budget 1200 --json
\`\`\`

## 按需检索与单条直读（Recall / Search / Get）

\`\`\`bash
# 4 路混合 RRF + 结论层优先 + 阈值门槛（默认 --layer conclusion --depth mid --budget 2048 --min-score 0.25）
node <skill_dir>/scripts/qlex_memory.mjs recall "关键词或问题" --source <agent-source> --level L1 --project myproj --depth mid --min-score 0.25 --json
node <skill_dir>/scripts/qlex_memory.mjs search "关键词或问题" --source <agent-source> --project myproj --json

# 精准读取单条记忆 L2 全文（仅需 ID 或 qlex:// URI，无需传 kind；同时支持 conclusion 与 rollup）
node <skill_dir>/scripts/qlex_memory.mjs get "<MEMORY_ID>" --project myproj --json

# 批量按 ID 展开 L2 全文；如需下钻未整理原始会话 Rollup，追加 --include-rollups 或 --layer rollup
node <skill_dir>/scripts/qlex_memory.mjs recall --expand mem_xxx,rollup_yyy --project myproj --json

# 搜索可续接的近期历史任务候选（最多 5 条 L1 候选）
node <skill_dir>/scripts/qlex_memory.mjs resume "上次的发布或重构任务" --project myproj --limit 5 --json
\`\`\`

## Agent Session & Turn 闭环（可选结构化记录）

需要按轮次自动注入与沉淀（写入 \`rollups/\` 暂存仓，不污染结论主库）时，使用标准闭环：

\`\`\`bash
# 1. 打开或恢复工作区会话（自动关联项目并返回 L3 画像）
node <skill_dir>/scripts/qlex_memory.mjs session open --source <agent-source> --workspace-path "$PWD" --json

# 2. 用户轮次开始：按提问召回并生成带隔离边界的 <qlex_memory_context>
node <skill_dir>/scripts/qlex_memory.mjs turn start --source <agent-source> --session-id "$SESSION_ID" --query "$USER_QUERY" --json

# 3. 轮次完成：记录到 Rollup 暂存仓（若用户取消请用 --status cancelled，将自动跳过入库）
node <skill_dir>/scripts/qlex_memory.mjs turn complete "$TURN_ID" --source <agent-source> --session-id "$SESSION_ID" --query "$USER_QUERY" --answer "$FINAL_ANSWER" --status succeeded --json

# 4. 会话结束
node <skill_dir>/scripts/qlex_memory.mjs session close "$SESSION_ID" --source <agent-source> --json
\`\`\`

## 写入记忆、教训与图谱演进

| 操作 | 命令示例 | 说明 |
| --- | --- | --- |
| **写入记忆 (Retain / Add)** | \`node <skill_dir>/scripts/qlex_memory.mjs retain "结论正文" --title "标题" --project QLEX --tags 架构,决策 --source <agent-source>\` | 自动脱敏 + 冲突消解 + 按项目主题打标（别名 \`add\`） |
| **过程教训 (Lesson)** | \`node <skill_dir>/scripts/qlex_memory.mjs lesson "解决方案" --trigger "触发问题" --project myproj --source <agent-source>\` | 保存或强化可复用排错教训（重复确认自动提升置信度） |
| **知识图谱 (Graph / 3D)** | \`node <skill_dir>/scripts/qlex_memory.mjs graph --entity "QLEX" --project myproj --history\` | 查询双时态演进边，或用 \`graph-3d --json\` 导出三维星系图 |
| **虚拟目录 (Browse)** | \`node <skill_dir>/scripts/qlex_memory.mjs browse qlex://rollups --project myproj --level L0\` | 浏览 \`qlex://\`（\`categories\` / \`items\` / \`rollups\` / \`graph\` / \`reflections\`） |
| **触发反思 (Reflect)** | \`node <skill_dir>/scripts/qlex_memory.mjs reflect [--project myproj]\` | 基于已验证结论证据合成 \`observation\` 与 \`mental_model\` |
| **重算向量** | \`node <skill_dir>/scripts/qlex_memory.mjs reindex-embeddings [--force]\` | 重算全部历史记忆多语言向量 |
| **健康诊断与清理** | \`node <skill_dir>/scripts/qlex_memory.mjs diagnose\` · \`auto-forget [--dry-run]\` | 输出健康分、分层统计、超期/噪声/冲突检测 |
| **同步压缩 (Compress)** | \`node <skill_dir>/scripts/qlex_memory.mjs compress [--desktop] [--settle]\` | 增量压缩原始会话至 \`rollups/\` 与日/周/月归档 |
| **删除/遗忘 (Forget / Delete)** | \`node <skill_dir>/scripts/qlex_memory.mjs delete <mem_id> --reason "已过时"\` | 软失效指定记忆条目并标记关联图谱边（仅在过时或用户要求时使用） |
`;
}

function buildCliScript() {
    return `#!/usr/bin/env node
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const core = require(path.join(__dirname, "memory-core.cjs"));

function parseArgs(argv) {
    const positionals = [];
    const flags = {};
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg.startsWith("--")) {
            const eq = arg.indexOf("=");
            if (eq !== -1) {
                flags[arg.slice(2, eq)] = arg.slice(eq + 1);
            } else {
                const key = arg.slice(2);
                const next = argv[i + 1];
                if (next !== undefined && !next.startsWith("--")) {
                    flags[key] = next;
                    i++;
                } else {
                    flags[key] = true;
                }
            }
        } else {
            positionals.push(arg);
        }
    }
    return { positionals, flags };
}

function printMarkdownRecall(res) {
    console.log(\`# QLEX Recall · "\${res.query || "*"}" (\${res.level} · \${res.targetLayer}\${res.asOf ? \`, asOf \${res.asOf}\` : ""})\`);
    console.log(\`- 命中：\${res.results.length} / \${res.totalMatched} · 门槛 >= \${res.min_score ?? 0}（过滤 \${res.filtered_by_threshold || 0} · 去重 \${res.pruned_duplicates || 0}）· Token \${res.tokens_used || 0}\${res.token_budget ? \`/\${res.token_budget}\` : ""}\`);
    if (!res.results.length) {
        console.log("\\n_未检索到高于相关度门槛的匹配记忆。_");
    } else {
        console.log("");
        for (const r of res.results) {
            const meta = [r.recordKind || "conclusion", r.bank, r.project || null, \`rel \${r.relevance ?? r.score}\`, r.status !== "active" ? r.status : null].filter(Boolean).join(" · ");
            console.log(\`- \\\`\${r.uri}\\\` **[\${meta}]** \${r.l0}\`);
            if (res.level === "L1" && r.l1 && r.l1 !== r.l0) {
                console.log(\`  \${r.l1.replace(/\\n/g, "\\n  ")}\`);
            } else if (res.level === "L2") {
                console.log(\`  \${(r.l2 || r.l1).replace(/\\n/g, "\\n  ")}\`);
                if (r.evidence?.length) console.log(\`  证据：\${r.evidence.join(", ")}\`);
            }
        }
    }
    if (res.graphContext?.length) {
        console.log("\\n## 关联知识图谱 (1-hop)");
        for (const e of res.graphContext) {
            console.log(\`- \${e.active ? "●" : "○"} \${e.subject} —[\${e.predicate}]→ \${e.object}\`);
        }
    }
}

function printHelp() {
    console.log(\`QLEX Memory CLI (v${MEMORY_SKILL_VERSION})

Usage:
  qlex_memory.mjs doctor [--probe] [--json]
  qlex_memory.mjs recover [--json]
  qlex_memory.mjs health [--json]
  qlex_memory.mjs recall|search "<query>" [--source <agent>] [--level L0|L1|L2] [--depth low|mid|high] [--layer conclusion|memory|observation|lesson|rollup|all] [--include-rollups] [--min-score 0.25] [--min-semantic 0.5] [--format full|compact|narrative] [--budget N] [--unlimited] [--expand id1,id2] [--bank ...] [--scope ...] [--project <name>] [--tag <tag>] [--as-of YYYY-MM-DD] [--limit N] [--history] [--json]
  qlex_memory.mjs get <memory_id_or_uri> [--project <name>] [--level L0|L1|L2] [--history] [--json]
  qlex_memory.mjs resume "<query>" [--source <agent>] [--project <name>] [--limit 5] [--json]
  qlex_memory.mjs session open [--source <agent>] [--workspace-path <dir>] [--session-id <id>] [--project <name>] [--budget 1200] [--json]
  qlex_memory.mjs session close <session_id> [--source <agent>] [--json]
  qlex_memory.mjs turn start --source <agent> --session-id <id> --query "<text>" [--project <name>] [--budget 1600] [--min-score 0.25] [--json]
  qlex_memory.mjs turn complete <turn_id> --source <agent> --session-id <id> --query "<text>" --answer "<text>" [--status succeeded|failed|cancelled] [--project <name>] [--json]
  qlex_memory.mjs retain|add "<content>" [--title "..."] [--source <agent>] [--bank ...] [--tier working|episodic|semantic|procedural] [--scope ...] [--project ...] [--category ...] [--tags a,b] [--fact-key ...] [--ttl-days N] [--supersede] [--json]
  qlex_memory.mjs lesson "<solution>" [--trigger "..."] [--title "..."] [--source <agent>] [--project <name>] [--tags a,b] [--json]
  qlex_memory.mjs profile [--project <name>] [--budget 1200] [--json]
  qlex_memory.mjs reindex-embeddings [--force] [--no-rollups] [--json]
  qlex_memory.mjs migrate-hindsight [--dry-run] [--no-backup] [--json]
  qlex_memory.mjs auto-forget [--dry-run] [--json]
  qlex_memory.mjs diagnose [--json]
  qlex_memory.mjs reflect [--project <name>] [--json]
  qlex_memory.mjs graph [--entity <name>] [--history] [--as-of YYYY-MM-DD] [--limit N] [--json]
  qlex_memory.mjs graph-3d [--include-rollups] [--as-of YYYY-MM-DD] [--json]
  qlex_memory.mjs browse [qlex://uri] [--project <name>] [--level L0|L1|L2] [--json]
  qlex_memory.mjs timeline [--kind daily|weekly|monthly] [--limit N] [--json]
  qlex_memory.mjs compress [--desktop] [--settle] [--json]
  qlex_memory.mjs forget|delete <mem_id> [--reason "..."] [--hard] [--json]
  qlex_memory.mjs mcp [--read-only]
  qlex_memory.mjs hook <host> <event> [--capture] [--timeout 800] [--project <name>] [--payload <json>] [--json]
  qlex_memory.mjs hook-config <host> [--capture] [--timeout 800] [--json]
  qlex_memory.mjs index-resources --project <name> --root <dir> [--sync-id <id>] [--include a,b] [--json]
  qlex_memory.mjs context "<query>" --project <name> [--mode explicit|auto|direct|session] [--session-id <id>] [--budget 1200] [--json]
  qlex_memory.mjs handoff --project <name> --goal "<text>" [--session-id <id>] [--source <agent>] [--completed a,b] [--pending a,b] [--next a,b] [--evidence u1,u2] [--json]
  qlex_memory.mjs traces [--limit 20] [--json]
  qlex_memory.mjs diffs [--project <name>] [--limit 20] [--json]
  qlex_memory.mjs evolve propose|list|review|apply|rollback|history [...] [--json]
  qlex_memory.mjs raw stats|reconcile|sessions|inspect|reextract|migration-state|cutover [...] [--json]
  qlex_memory.mjs status [--json]
\`);
}

async function main() {
    const { positionals, flags } = parseArgs(process.argv.slice(2));
    const cmd = positionals[0] || "help";
    const asJson = Boolean(flags.json);
    const customDir = typeof flags.dir === "string" ? flags.dir : undefined;
    const engine = core.createCognitiveMemoryEngine({
        getArchiveDir: () => customDir || core.resolveDefaultMemoryDir(),
    });

    if (cmd === "help" || cmd === "-h" || cmd === "--help") {
        printHelp();
        return;
    }

    if (cmd === "doctor") {
        const doctor = require("./doctor.cjs");
        const result = doctor({ roots: ${JSON.stringify(SKILL_ROOTS)}, files: ${JSON.stringify(RELS)}, probe: Boolean(flags.probe), core });
        if (asJson) return console.log(JSON.stringify(result, null, 2));
        console.table(result.entries.map(({ namespace, deployed, matches, cli }) => ({ namespace, deployed, matches, cli })));
        console.log("仅检查技能文件和脚本。宿主发现与自动调用需分别验证。");
        return;
    }
    if (cmd === "recover") {
        const result = engine.recoverPending();
        return console.log(asJson ? JSON.stringify(result) : "QLEX 待提交事件已处理");
    }
    if (flags.project !== undefined && (typeof flags.project !== "string" || !flags.project.trim())) {
        throw new Error("--project 需要非空项目名");
    }
    if (flags.level !== undefined && !["L0", "L1", "L2"].includes(String(flags.level).toUpperCase())) {
        throw new Error("--level 仅支持 L0、L1、L2");
    }
    const scope = { project: flags.project, includeHistory: Boolean(flags.history), level: flags.level };
    if (cmd === "health") {
        const st = engine.getStatus();
        const diag = engine.diagnose();
        const out = {
            ok: true,
            skillVersion: "${MEMORY_SKILL_VERSION}",
            engineVersion: st.engineVersion,
            archiveDir: st.archiveDir,
            healthScore: diag.healthScore,
            activeConclusions: st.cognitive.activeConclusions ?? st.cognitive.activeItems,
            rollupsCount: st.cognitive.rollupsCount ?? 0,
            entities: st.cognitive.entities,
            activeEdges: st.cognitive.activeEdges,
        };
        if (asJson) return console.log(JSON.stringify(out, null, 2));
        console.log(\`OK · QLEX Memory v\${out.engineVersion} (skill v\${out.skillVersion}) · 健康分 \${out.healthScore} · 结论 \${out.activeConclusions} · Rollup \${out.rollupsCount} · \${out.archiveDir}\`);
        return;
    }

    if (cmd === "get") {
        const targetId = positionals[1] || (typeof flags.id === "string" ? flags.id : "");
        if (!targetId) throw new Error("请提供要读取的记忆 ID 或 qlex:// URI，例如：get mem_xxxxxxxxxx");
        const item = engine.getById(targetId, scope);
        if (!item) throw new Error(\`未找到记忆条目：\${targetId}\`);
        if (asJson) return console.log(JSON.stringify(item, null, 2));
        console.log(\`# \${item.title} (\${item.uri})\`);
        console.log(\`- 类型：\${item.recordKind} · 银行：\${item.bank} · 层级：\${item.tier} · 项目：\${item.project || "全局"} · 来源：\${item.source} · 置信度：\${Math.round((item.confidence ?? 0.85) * 100)}%\`);
        if (item.tags?.length) console.log(\`- 标签：\${item.tags.join(", ")}\`);
        console.log(\`\\n\${item.l2 || item.l1 || item.l0}\`);
        if (item.graphEdges?.length) {
            console.log("\\n## 关联图谱边");
            for (const e of item.graphEdges) {
                console.log(\`- \${e.active ? "●" : "○"} \${e.subject} —[\${e.predicate}]→ \${e.object}\`);
            }
        }
        return;
    }

    if (cmd === "session") {
        const sub = positionals[1] || "open";
        if (sub === "open") {
            const res = engine.openSession({
                source: typeof flags.source === "string" ? flags.source : "agent",
                sessionId: typeof flags["session-id"] === "string" ? flags["session-id"] : (typeof flags.sessionId === "string" ? flags.sessionId : ""),
                workspacePath: typeof flags["workspace-path"] === "string" ? flags["workspace-path"] : (typeof flags.workspacePath === "string" ? flags.workspacePath : process.cwd()),
                project: typeof flags.project === "string" ? flags.project : "",
                tokenBudget: flags.budget ? Number(flags.budget) : 1200,
            });
            if (asJson) return console.log(JSON.stringify(res, null, 2));
            console.log(\`Session \${res.resumed ? "resumed" : "opened"}: \${res.sessionId} (source=\${res.source}, project=\${res.project || "global"})\`);
            if (res.profile?.text) console.log(\`\\n\${res.profile.text}\`);
            return;
        }
        if (sub === "close") {
            const sid = positionals[2] || (typeof flags["session-id"] === "string" ? flags["session-id"] : "");
            if (!sid) throw new Error("session close 需要提供 sessionId");
            const res = engine.closeSession({
                sessionId: sid,
                source: typeof flags.source === "string" ? flags.source : "agent",
            });
            if (asJson) return console.log(JSON.stringify(res, null, 2));
            console.log(\`Session closed: \${res.sessionId} (turns=\${res.turnsCount})\`);
            return;
        }
        throw new Error(\`未知 session 子命令：\${sub}（支持 open / close）\`);
    }

    if (cmd === "turn") {
        const sub = positionals[1] || "";
        if (sub === "start") {
            const res = await engine.startTurn({
                source: typeof flags.source === "string" ? flags.source : "agent",
                sessionId: typeof flags["session-id"] === "string" ? flags["session-id"] : (typeof flags.sessionId === "string" ? flags.sessionId : ""),
                query: typeof flags.query === "string" ? flags.query : positionals.slice(2).join(" "),
                workspacePath: typeof flags["workspace-path"] === "string" ? flags["workspace-path"] : process.cwd(),
                project: typeof flags.project === "string" ? flags.project : "",
                budget: flags.budget ? Number(flags.budget) : 1600,
                minScore: flags["min-score"] !== undefined ? Number(flags["min-score"]) : undefined,
                limit: flags.limit ? Number(flags.limit) : 10,
            });
            if (asJson) return console.log(JSON.stringify(res, null, 2));
            console.log(\`Turn started: \${res.turnId} (session=\${res.sessionId}, hits=\${res.hitCount}, tokens=\${res.tokensUsed})\`);
            if (res.injectedContext) console.log(\`\\n\${res.injectedContext}\`);
            return;
        }
        if (sub === "complete") {
            const turnId = positionals[2] || (typeof flags["turn-id"] === "string" ? flags["turn-id"] : "");
            const res = engine.completeTurn({
                turnId,
                sessionId: typeof flags["session-id"] === "string" ? flags["session-id"] : (typeof flags.sessionId === "string" ? flags.sessionId : ""),
                source: typeof flags.source === "string" ? flags.source : "agent",
                query: typeof flags.query === "string" ? flags.query : "",
                answer: typeof flags.answer === "string" ? flags.answer : "",
                workspacePath: typeof flags["workspace-path"] === "string" ? flags["workspace-path"] : process.cwd(),
                project: typeof flags.project === "string" ? flags.project : "",
                status: typeof flags.status === "string" ? flags.status : "succeeded",
            });
            if (asJson) return console.log(JSON.stringify(res, null, 2));
            if (res.persistence === "queued") return console.log("Turn queued: " + res.eventId + " (retry with recover)");
            console.log(res.skipped ? \`Turn skipped (\${res.reason})\` : \`Turn recorded: \${res.uri} (\${res.operation})\`);
            return;
        }
        throw new Error(\`未知 turn 子命令：\${sub}（支持 start / complete）\`);
    }

    if (cmd === "resume") {
        const query = positionals.slice(1).join(" ");
        if (!query) throw new Error("resume 需要提供查询关键词");
        const limit = Math.max(1, Math.min(5, flags.limit ? Number(flags.limit) : 5));
        const res = await engine.recallAsync(query, {
            level: "L1",
            depth: "mid",
            targetLayer: "all",
            includeRollups: true,
            project: flags.project,
            minScore: flags["min-score"] !== undefined ? Number(flags["min-score"]) : 0.18,
            limit,
        });
        const candidates = (res.results || []).slice(0, limit).map((r, idx) => ({
            rank: idx + 1,
            id: r.id,
            uri: r.uri,
            kind: r.recordKind || "conclusion",
            project: r.project || "",
            title: r.title,
            summary: r.l1 || r.l0,
            relevance: r.relevance ?? r.score,
        }));
        if (asJson) return console.log(JSON.stringify({ query, candidates }, null, 2));
        if (!candidates.length) {
            console.log("_未找到匹配的历史任务候选。_");
            return;
        }
        for (const c of candidates) {
            console.log(\`\${c.rank}. [\${c.id}] (\${c.kind}\${c.project ? \` · \${c.project}\` : ""}) \${c.title} — \${c.summary}\`);
        }
        return;
    }

    if (cmd === "status") {
        const st = engine.getStatus();
        if (asJson) return console.log(JSON.stringify(st, null, 2));
        console.log(\`# QLEX Memory Status (Engine v\${st.engineVersion})\`);
        console.log(\`- 目录：\${st.archiveDir}\`);
        console.log(\`- 主库结论：\${st.cognitive.activeConclusions ?? st.cognitive.activeItems} 条（活跃总计 \${st.cognitive.activeItems} · 演进替代 \${st.cognitive.supersededItems}）\`);
        console.log(\`- 原始 Rollup 暂存：\${st.cognitive.rollupsCount ?? 0} 条（待整理 \${st.cognitive.unconsolidatedRollups ?? 0} 条）\`);
        console.log(\`- 多语言向量：\${st.cognitive.embeddingModel || "builtin"}（\${st.cognitive.embeddingDimensions || 256}d · 已索引 \${st.cognitive.vectorIndexedCount ?? 0} 条）\`);
        console.log(\`- 认知分区：world=\${st.cognitive.banks.world} experience=\${st.cognitive.banks.experience} opinion=\${st.cognitive.banks.opinion} observation=\${st.cognitive.banks.observation} mental_model=\${st.cognitive.banks.mental_model}\`);
        console.log(\`- 知识图谱：\${st.cognitive.entities} 实体 · \${st.cognitive.activeEdges} 活跃边 · \${st.cognitive.historicalEdges} 历史边\`);
        console.log(\`- 周期归档：每日 \${st.counts.daily} · 每周 \${st.counts.weekly} · 每月 \${st.counts.monthly}（压缩率 \${st.compressionRatio}%）\`);
        return;
    }

    if (cmd === "recall" || cmd === "search") {
        const query = positionals.slice(1).join(" ");
        const minScores = {};
        if (flags["min-semantic"] !== undefined) minScores.semantic = Number(flags["min-semantic"]);
        if (flags["min-keyword"] !== undefined) minScores.keyword = Number(flags["min-keyword"]);
        if (flags["min-score"] !== undefined) minScores.final = Number(flags["min-score"]);
        const res = await engine.recallAsync(query, {
            level: flags.level || (flags.expand || flags["expand-ids"] ? "L2" : "L1"),
            trackAccess: Boolean(flags["track-access"]),
            depth: flags.depth || flags["recall-depth"] || "mid",
            targetLayer: flags.layer || flags["target-layer"] || (flags["include-rollups"] ? "all" : "conclusion"),
            includeRollups: Boolean(flags["include-rollups"] || flags.includeRollups),
            format: flags.format || "full",
            tokenBudget: flags.budget ? Number(flags.budget) : (flags["token-budget"] ? Number(flags["token-budget"]) : undefined),
            unlimited: Boolean(flags.unlimited),
            minScore: flags["min-score"] !== undefined ? Number(flags["min-score"]) : undefined,
            ...(Object.keys(minScores).length ? { minScores } : {}),
            expandIds: flags.expand || flags["expand-ids"],
            bank: flags.bank,
            tier: flags.tier,
            scope: flags.scope,
            project: flags.project,
            tag: flags.tag,
            agentId: flags.agent || flags["agent-id"],
            category: flags.category,
            asOf: flags["as-of"] || flags.asOf,
            includeSuperseded: Boolean(flags.history || flags["include-superseded"]),
            limit: flags.limit ? Number(flags.limit) : undefined,
        });
        if (asJson) return console.log(JSON.stringify({ ...res, hits: res.results || [] }, null, 2));
        if (res.text) {
            console.log(res.text);
            if (res.excluded_by_budget > 0) console.log(\`\\n[budget] tokens=\${res.tokens_used}/\${res.token_budget}, excluded=\${res.excluded_by_budget}: \${res.excluded_results.map(x => x.id).join(", ")}\`);
            return;
        }
        printMarkdownRecall(res);
        return;
    }

    if (cmd === "reindex-embeddings" || cmd === "reindex") {
        const res = await engine.reindexEmbeddings({
            force: Boolean(flags.force),
            includeRollups: !Boolean(flags["no-rollups"]),
        });
        if (asJson) return console.log(JSON.stringify(res, null, 2));
        console.log(\`向量重算完成：\${res.model} (\${res.dimensions}d) · 新算 \${res.computed} / 复用 \${res.skippedCached} / 总索引 \${res.indexedTotal}\${res.degraded ? " [内置多语言兜底]" : ""}\`);
        return;
    }

    if (cmd === "migrate-hindsight" || cmd === "migrate") {
        const res = engine.migrateToHindsightLayout({
            dryRun: Boolean(flags["dry-run"] || flags.dryRun),
            backup: !Boolean(flags["no-backup"]),
        });
        if (asJson) return console.log(JSON.stringify(res, null, 2));
        console.log(\`Hindsight 分层迁移 (\${res.dryRun ? "dry-run" : "applied"}): 活跃主库 \${res.beforeActive} → \${res.afterActive}（迁出 episode=\${res.migratedEpisodes}，清洗结论标签=\${res.retaggedConclusions}，归一化项目=\${res.projectsNormalized}，更新向量=\${res.vectorsUpdated}）\`);
        if (res.backupDir) console.log(\`- 备份目录：\${res.backupDir}\`);
        return;
    }

    if (cmd === "graph-3d" || cmd === "galaxy") {
        const res = engine.exportGraph3D({
            includeRollups: Boolean(flags["include-rollups"]),
            project: flags.project,
            includeHistory: !flags["no-history"] && (!flags.project || Boolean(flags.history)),
            includeSemanticEdges: flags["no-semantic"] ? false : true,
            asOf: flags["as-of"] || flags.asOf,
        });
        if (asJson) return console.log(JSON.stringify(res, null, 2));
        console.log(\`# QLEX 3D Memory Galaxy · \${res.stats.totalNodes} 节点 · \${res.stats.totalEdges} 边 · \${res.stats.clusters} 项目星团 · 语义边 \${res.stats.semanticEdges}\`);
        return;
    }

    if (cmd === "retain" || cmd === "add") {
        const content = positionals.slice(1).join(" ") || (typeof flags.content === "string" ? flags.content : "");
        let triples;
        if (typeof flags.triples === "string") {
            try { triples = JSON.parse(flags.triples); } catch { /* ignore */ }
        }
        const sourceArg = typeof flags.source === "string" ? flags.source : "agent";
        const res = engine.retain({
            content,
            title: typeof flags.title === "string" ? flags.title : undefined,
            bank: typeof flags.bank === "string" ? flags.bank : undefined,
            tier: typeof flags.tier === "string" ? flags.tier : undefined,
            scope: typeof flags.scope === "string" ? flags.scope : undefined,
            project: typeof flags.project === "string" ? flags.project : undefined,
            agent: typeof flags.agent === "string" ? flags.agent : sourceArg,
            source: sourceArg,
            category: typeof flags.category === "string" ? flags.category : undefined,
            factKey: typeof flags["fact-key"] === "string" ? flags["fact-key"] : (typeof flags.factKey === "string" ? flags.factKey : undefined),
            ttlDays: flags["ttl-days"] ? Number(flags["ttl-days"]) : undefined,
            tags: typeof flags.tags === "string" ? flags.tags : undefined,
            confidence: flags.confidence ? Number(flags.confidence) : undefined,
            supersede: Boolean(flags.supersede),
            triples,
        });
        if (asJson) return console.log(JSON.stringify(res, null, 2));
        console.log(\`[\${res.operation}] \${res.item.uri} (\${res.item.bank}/\${res.item.tier}/\${res.item.scope}) — \${res.item.l0}\`);
        if (res.supersededId) console.log(\`  ↳ 替代旧记忆：qlex://items/\${res.supersededId}\`);
        if (res.similarTo?.length) console.log(\`  ↳ 相似提示：\${res.similarTo.map(s => \`\${s.id}(\${s.similarity})\`).join(", ")}\`);
        console.log(\`  ↳ 图谱增量：+\${res.graphDelta.entitiesAdded} 实体 / +\${res.graphDelta.edgesAdded} 关系 / \${res.graphDelta.edgesSuperseded} 演进替代\`);
        return;
    }

    if (cmd === "lesson") {
        const solution = positionals.slice(1).join(" ") || (typeof flags.solution === "string" ? flags.solution : "");
        const sourceArg = typeof flags.source === "string" ? flags.source : "agent";
        const res = engine.saveLesson({
            title: typeof flags.title === "string" ? flags.title : undefined,
            trigger: typeof flags.trigger === "string" ? flags.trigger : "",
            solution,
            source: sourceArg,
            agent: typeof flags.agent === "string" ? flags.agent : sourceArg,
            project: typeof flags.project === "string" ? flags.project : undefined,
            tags: typeof flags.tags === "string" ? flags.tags : undefined,
        });
        if (asJson) return console.log(JSON.stringify(res, null, 2));
        console.log(\`[LESSON:\${res.operation}] \${res.item.uri} (conf \${Math.round((res.item.confidence ?? 0.85) * 100)}%, reinforce \${res.item.reinforcements || 0}) — \${res.item.l0}\`);
        return;
    }

    if (cmd === "profile") {
        const res = engine.profile({
            project: typeof flags.project === "string" ? flags.project : (positionals[1] || ""),
            tokenBudget: flags.budget ? Number(flags.budget) : 1200,
        });
        if (asJson) return console.log(JSON.stringify(res, null, 2));
        console.log(res.text);
        return;
    }

    if (cmd === "auto-forget") {
        const res = engine.autoForget({ dryRun: Boolean(flags["dry-run"] || flags.dryRun) });
        if (asJson) return console.log(JSON.stringify(res, null, 2));
        console.log(\`Auto-Forget (\${res.dryRun ? "dry-run" : "applied"}): TTL过期=\${res.ttlExpired.length}, 空壳/噪声清理=\${(res.noiseEvicted || []).length}, 无效模型清理=\${(res.bogusModelsEvicted || []).length}, 重复归并=\${(res.duplicatesSuperseded || []).length}, 分类纠偏=\${(res.reclassified || []).length}, 休眠清理=\${res.dormantEvicted.length}, 潜在冲突=\${res.contradictions.length}\`);
        return;
    }

    if (cmd === "diagnose") {
        const res = engine.diagnose();
        if (asJson) return console.log(JSON.stringify(res, null, 2));
        console.log(\`# QLEX Memory Diagnose (v\${res.engineVersion}) · 健康分 \${res.healthScore}\`);
        console.log(\`- 温度分布：热=\${res.cognitive.temperatures.hot} 温=\${res.cognitive.temperatures.warm} 冷=\${res.cognitive.temperatures.cold} 休眠=\${res.cognitive.temperatures.dormant}\`);
        console.log(\`- 4层固化：working=\${res.cognitive.tiers.working} episodic=\${res.cognitive.tiers.episodic} semantic=\${res.cognitive.tiers.semantic} procedural=\${res.cognitive.tiers.procedural}\`);
        for (const r of res.recommendations) console.log(\`- \${r}\`);
        return;
    }

    if (cmd === "reflect") {
        const res = engine.reflect({ project: typeof flags.project === "string" ? flags.project : "" });
        if (asJson) return console.log(JSON.stringify(res, null, 2));
        console.log(\`# Hindsight Reflect 完成（更新/生成 \${res.generated} 条洞察与心智模型）\`);
        for (const r of res.results) {
            console.log(\`- [\${r.operation}] \\\`\${r.item.uri}\\\` \${r.item.l0}\`);
        }
        return;
    }

    if (cmd === "graph") {
        const res = engine.graphQuery({
            entity: typeof flags.entity === "string" ? flags.entity : (positionals[1] || ""),
            project: flags.project,
            includeHistory: !flags.project || Boolean(flags.history),
            asOf: flags["as-of"] || flags.asOf,
            limit: flags.limit ? Number(flags.limit) : 40,
        });
        if (asJson) return console.log(JSON.stringify(res, null, 2));
        console.log(\`# QLEX 时序知识图谱\${res.entity ? \` · \${res.entity}\` : ""}\${res.asOf ? \` (asOf \${res.asOf})\` : ""}\`);
        console.log(\`- 实体：\${res.entityCount} · 边：\${res.edgeCount}\\n\`);
        for (const e of res.edges) {
            console.log(\`- \${e.active ? "●" : "○"} **\${e.subject}** —[\\\`\${e.predicate}\\\`]→ **\${e.object}**\${e.validTo ? " (已替代)" : ""}\`);
        }
        return;
    }

    if (cmd === "browse" || cmd === "ls") {
        const uri = positionals[1] || "qlex://";
        const res = engine.browse(uri, flags.level || "L1", scope);
        if (asJson) return console.log(JSON.stringify(res, null, 2));
        console.log(\`# Browse \${res.uri} (\${res.level})\\n\`);
        console.log(res.content);
        return;
    }

    if (cmd === "timeline") {
        const kind = ["daily", "weekly", "monthly"].includes(flags.kind) ? flags.kind : "daily";
        const res = engine.browse(\`qlex://\${kind}\`, flags.level || "L0", scope);
        if (asJson) return console.log(JSON.stringify(res, null, 2));
        console.log(\`# QLEX Timeline · \${kind}\\n\`);
        console.log(res.content);
        return;
    }

    if (cmd === "compress") {
        if (flags.desktop) {
            const fs = require("node:fs");
            const crypto = require("node:crypto");
            const archiveDir = customDir || core.resolveDefaultMemoryDir();
            const cacheDir = path.join(archiveDir, "cache");
            const triggerFile = path.join(cacheDir, ".trigger-compress.json");
            const resultFile = path.join(cacheDir, ".trigger-result.json");
            const reqId = crypto.randomUUID();
            fs.mkdirSync(cacheDir, { recursive: true });
            fs.writeFileSync(triggerFile, JSON.stringify({
                id: reqId,
                action: "compressNow",
                settle: Boolean(flags.settle),
                refreshUsage: true,
                syncMemory: true,
                requestedAt: Date.now(),
            }, null, 2));
            const timeoutMs = flags.timeout ? Number(flags.timeout) : 25_000;
            const deadline = Date.now() + timeoutMs;
            let result = null;
            while (Date.now() < deadline) {
                await new Promise(r => setTimeout(r, 400));
                try {
                    if (fs.existsSync(resultFile)) {
                        const parsed = JSON.parse(fs.readFileSync(resultFile, "utf8"));
                        if (parsed && parsed.id === reqId) {
                            result = parsed;
                            break;
                        }
                    }
                } catch { /* retry */ }
            }
            if (!result) {
                throw new Error("等待 QLEX 桌面端响应超时（请确认 QLEX >= 0.3.0-beta.10 正在运行，或改用离线 compress）");
            }
            if (!result.ok) throw new Error(result.error || "桌面端压缩失败");
            if (asJson) return console.log(JSON.stringify(result, null, 2));
            console.log(\`已触发 QLEX 桌面端完成全量采集、同步与压缩：\`);
            if (result.latestDaily) console.log(\`- 最新日档：\${result.latestDaily.key}（\${result.latestDaily.sub}）\`);
            console.log(\`- 归档：每日 \${result.counts?.daily ?? 0} · 每周 \${result.counts?.weekly ?? 0} · 每月 \${result.counts?.monthly ?? 0}\`);
            return;
        }
        const res = engine.compressSync({ settle: Boolean(flags.settle) });
        if (asJson) return console.log(JSON.stringify(res, null, 2));
        console.log(\`压缩与归档完成：\${res.archiveDir}\`);
        console.log(\`- 活跃记忆：\${res.cognitive.activeItems} · 图谱实体：\${res.cognitive.entities} · 边：\${res.cognitive.activeEdges}\`);
        console.log(\`- 归档：每日 \${res.counts.daily} · 每周 \${res.counts.weekly} · 每月 \${res.counts.monthly}（压缩率 \${res.compressionRatio}%）\`);
        return;
    }

    if (cmd === "forget" || cmd === "delete") {
        const id = positionals[1];
        if (!id) throw new Error("请提供要遗忘的记忆 ID，例如：forget mem_xxxxxxxxxx");
        const res = engine.forget(id, { project: flags.project, reason: typeof flags.reason === "string" ? flags.reason : "", hard: Boolean(flags.hard) });
        if (asJson) return console.log(JSON.stringify(res, null, 2));
        console.log(\`已处理记忆 \${res.id} (\${res.status})\`);
        return;
    }

    if (cmd === "mcp") {
        const { startMcpStdioServer } = await import(new URL("./mcp-server.mjs", import.meta.url));
        startMcpStdioServer({ dir: customDir, readOnly: Boolean(flags["read-only"] || process.env.QLEX_MCP_READONLY === "1") });
        await new Promise(() => {});
    }

    if (cmd === "hook") {
        const { handleHookEvent } = require("./hook-handler.cjs");
        const host = positionals[1] || "generic";
        const event = positionals[2] || "";
        let payload = {};
        if (typeof flags.payload === "string") {
            payload = JSON.parse(flags.payload);
        } else if (!process.stdin.isTTY) {
            const chunks = [];
            for await (const c of process.stdin) chunks.push(c);
            const raw = Buffer.concat(chunks).toString("utf8").trim();
            if (raw) {
                try { payload = JSON.parse(raw); } catch { payload = { query: raw }; }
            }
        }
        if (typeof flags.project === "string") payload.project = flags.project;
        if (typeof flags["session-id"] === "string") payload.sessionId = flags["session-id"];
        if (typeof flags["turn-id"] === "string") payload.turnId = flags["turn-id"];
        if (typeof flags.query === "string") payload.query = flags.query;
        if (typeof flags.answer === "string") payload.answer = flags.answer;
        if (typeof flags.provider === "string") payload.provider = flags.provider;
        if (typeof flags.frontend === "string") payload.frontend = flags.frontend;
        if (typeof flags.profile === "string") payload.profile = flags.profile;
        if (typeof flags.status === "string") payload.status = flags.status;
        const out = await handleHookEvent(engine, {
            host,
            event,
            payload,
            capture: Boolean(flags.capture || process.env.QLEX_HOOK_CAPTURE === "1"),
            recall: !Boolean(flags["no-recall"]),
            timeoutMs: flags.timeout ? Number(flags.timeout) : 800,
            budget: flags.budget ? Number(flags.budget) : 1200,
        });
        console.log(JSON.stringify(out, null, 2));
        return;
    }

    if (cmd === "hook-config") {
        const { generateHookConfig } = require("./hook-handler.cjs");
        const host = positionals[1] || "codex";
        const launcher = path.join(__dirname, "qlex-memory.sh");
        const cfg = generateHookConfig(host, launcher, {
            capture: Boolean(flags.capture),
            timeoutMs: flags.timeout ? Number(flags.timeout) : 800,
        });
        console.log(JSON.stringify(cfg, null, 2));
        return;
    }

    if (cmd === "index-resources") {
        const project = typeof flags.project === "string" ? flags.project : "";
        const rootDir = typeof flags.root === "string" ? flags.root : process.cwd();
        const includePaths = typeof flags.include === "string" ? flags.include.split(",").map(s => s.trim()).filter(Boolean) : null;
        const res = engine.indexProjectResources({
            project,
            syncId: typeof flags["sync-id"] === "string" ? flags["sync-id"] : "",
            rootDir,
            includePaths,
        });
        if (asJson) return console.log(JSON.stringify(res, null, 2));
        console.log(\`已索引项目 \${res.project} (\${res.syncId})：新增 \${res.added} · 更新 \${res.updated} · 未变 \${res.unchanged} · 移除 \${res.removed}（共 \${res.totalResources} 文档 / \${res.totalSections} 段落）\`);
        return;
    }

    if (cmd === "context") {
        const query = positionals.slice(1).join(" ");
        const res = await engine.assembleContext({
            query,
            project: typeof flags.project === "string" ? flags.project : "",
            syncId: typeof flags["sync-id"] === "string" ? flags["sync-id"] : "",
            sessionId: typeof flags["session-id"] === "string" ? flags["session-id"] : "",
            source: typeof flags.source === "string" ? flags.source : "agent",
            mode: typeof flags.mode === "string" ? flags.mode : "explicit",
            level: flags.level || "L1",
            tokenBudget: flags.budget ? Number(flags.budget) : 1200,
            minScore: flags["min-score"] !== undefined ? Number(flags["min-score"]) : 0.22,
        });
        if (asJson) return console.log(JSON.stringify(res, null, 2));
        console.log(res.injectedContext || "_未检索到高于阈值的联合上下文。_");
        return;
    }

    if (cmd === "handoff") {
        const splitCsv = v => typeof v === "string" ? v.split(",").map(s => s.trim()).filter(Boolean) : [];
        const res = engine.saveSessionHandoff({
            project: typeof flags.project === "string" ? flags.project : "",
            syncId: typeof flags["sync-id"] === "string" ? flags["sync-id"] : "",
            sessionId: typeof flags["session-id"] === "string" ? flags["session-id"] : "",
            source: typeof flags.source === "string" ? flags.source : "agent",
            frontend: typeof flags.frontend === "string" ? flags.frontend : "",
            goal: typeof flags.goal === "string" ? flags.goal : positionals.slice(1).join(" "),
            completed: splitCsv(flags.completed),
            pending: splitCsv(flags.pending),
            nextSteps: splitCsv(flags.next),
            evidenceUris: splitCsv(flags.evidence),
            status: typeof flags.status === "string" ? flags.status : "handed_off",
        });
        if (asJson) return console.log(JSON.stringify(res, null, 2));
        console.log(\`已保存交接摘要：\${res.uri} (\${res.status})\`);
        return;
    }

    if (cmd === "traces") {
        const list = engine.readTraces({ limit: flags.limit ? Number(flags.limit) : 20 });
        if (asJson) return console.log(JSON.stringify(list, null, 2));
        for (const t of list) console.log(\`- [\${t.traceId}] \${t.mode} project=\${t.project || "-"} uris=\${t.selectedUris.length} tokens=\${t.tokensUsed}/\${t.tokenBudget} \${t.latencyMs}ms\`);
        return;
    }

    if (cmd === "diffs") {
        const list = engine.listConsolidationDiffs({ project: flags.project || "", limit: flags.limit ? Number(flags.limit) : 20 });
        if (asJson) return console.log(JSON.stringify(list, null, 2));
        for (const d of list) console.log(\`- [\${d.diffId}] rev=\${d.revision} status=\${d.taskStatus} changes=\${d.changes.length}\`);
        return;
    }

    if (cmd === "evolve") {
        const sub = positionals[1] || "list";
        if (sub === "list") {
            const list = engine.listSkillRevisions({ skillName: flags.skill || "", status: flags.status || "" });
            return console.log(JSON.stringify(list, null, 2));
        }
        if (sub === "propose") {
            const res = engine.proposeSkillRevision({
                skillName: flags.skill || positionals[2] || "",
                project: flags.project || "",
                evidenceItemIds: typeof flags.evidence === "string" ? flags.evidence.split(",").map(s => s.trim()).filter(Boolean) : null,
                triggerCondition: typeof flags.trigger === "string" ? flags.trigger : "",
            });
            return console.log(JSON.stringify(res, null, 2));
        }
        if (sub === "review") {
            const res = engine.reviewSkillRevision({
                revisionId: positionals[2] || flags.id || "",
                decision: flags.decision || positionals[3] || "",
                reviewer: typeof flags.reviewer === "string" ? flags.reviewer : "user",
                note: typeof flags.note === "string" ? flags.note : "",
            });
            return console.log(JSON.stringify(res, null, 2));
        }
        if (sub === "apply") {
            const res = engine.applyApprovedRevision({
                revisionId: positionals[2] || flags.id || "",
                skillDir: typeof flags["skill-dir"] === "string" ? flags["skill-dir"] : "",
            });
            return console.log(JSON.stringify(res, null, 2));
        }
        if (sub === "rollback") {
            const res = engine.rollbackSkillRevision({
                skillName: flags.skill || positionals[2] || "",
                targetVersion: Number(flags.version || positionals[3] || 1),
                skillDir: typeof flags["skill-dir"] === "string" ? flags["skill-dir"] : "",
                reason: typeof flags.reason === "string" ? flags.reason : "用户按版本撤回",
            });
            return console.log(JSON.stringify(res, null, 2));
        }
        if (sub === "history") {
            const list = engine.getSkillVersionHistory(flags.skill || positionals[2] || "");
            return console.log(JSON.stringify(list, null, 2));
        }
        throw new Error(\`未知 evolve 子命令：\${sub}\`);
    }

    if (cmd === "raw") {
        const sub = positionals[1] || "stats";
        if (sub === "stats") return console.log(JSON.stringify(engine.getRawStats?.() || {}, null, 2));
        if (sub === "reconcile") return console.log(JSON.stringify(engine.getRawReconciliation?.({ source: flags.source || "" }) || {}, null, 2));
        if (sub === "sessions") return console.log(JSON.stringify(engine.listRawSessions?.({ project: flags.project || "", provider: flags.provider || "", limit: flags.limit ? Number(flags.limit) : 100 }) || {}, null, 2));
        if (sub === "inspect") {
            const sid = positionals[2] || flags.id || "";
            if (!sid) throw new Error("raw inspect 需要提供 sessionUid 或 nativeSessionId");
            const s = engine.inspectRawSession?.(sid, { project: flags.project || "" });
            if (!s) throw new Error(\`未找到或无权访问原始会话：\${sid}\`);
            return console.log(JSON.stringify(s, null, 2));
        }
        if (sub === "reextract") return console.log(JSON.stringify(engine.reextractFromRaw?.({ sessionUid: positionals[2] || "", project: flags.project || "" }) || {}, null, 2));
        if (sub === "migration-state") return console.log(JSON.stringify(engine.getRawMigrationState?.() || {}, null, 2));
        if (sub === "cutover") return console.log(JSON.stringify(engine.setRawMigrationCutover?.({ enabled: !Boolean(flags.disabled), reason: typeof flags.reason === "string" ? flags.reason : "" }) || {}, null, 2));
        throw new Error(\`未知 raw 子命令：\${sub}\`);
    }

    throw new Error(\`未知命令：\${cmd}。运行 --help 查看帮助。\`);
}

main().catch((err) => {
    console.error("qlex-memory error:", err?.message || err);
    process.exit(1);
});
`;
}

function buildSkillFiles() {
    const coreSource = fs.readFileSync(path.join(__dirname, "memory-core.js"), "utf8");
    const embeddingsSource = fs.readFileSync(path.join(__dirname, "memory-embeddings.js"), "utf8");
    const files = [
        { rel: "SKILL.md", content: asset("entry.md"), executable: false },
        { rel: "scripts/memory-core.cjs", content: coreSource, executable: false },
        { rel: "scripts/memory-embeddings.cjs", content: embeddingsSource, executable: false },
        { rel: "scripts/qlex_memory.mjs", content: buildCliScript(), executable: true },
        { rel: "scripts/memory-writer.cjs", content: fs.readFileSync(path.join(__dirname, "memory-writer.cjs"), "utf8"), executable: false },
        { rel: "scripts/raw-conversation-store.cjs", content: fs.readFileSync(path.join(__dirname, "raw-conversation-store.cjs"), "utf8"), executable: false },
        { rel: "scripts/memory-context.cjs", content: fs.readFileSync(path.join(__dirname, "memory-context.cjs"), "utf8"), executable: false },
        { rel: "scripts/skill-evolution.cjs", content: fs.readFileSync(path.join(__dirname, "skill-evolution.cjs"), "utf8"), executable: false },
        { rel: "scripts/adapters.cjs", content: asset("adapters.cjs"), executable: false },
        { rel: "scripts/hook-handler.cjs", content: asset("hook-handler.cjs"), executable: false },
        { rel: "scripts/mcp-server.mjs", content: asset("mcp-server.mjs"), executable: true },
        { rel: "scripts/doctor.cjs", content: asset("doctor.cjs"), executable: false },
        { rel: "scripts/qlex-memory.sh", content: asset("qlex-memory.sh"), executable: true },
        { rel: "references/commands.md", content: buildReference(), executable: false },
    ];
    const hash = createHash("sha256")
        .update(JSON.stringify(files.map(f => [f.rel, f.content])))
        .digest("hex");
    return { files, hash };
}

function computeDirHash(skillDir, rels = RELS) {
    try {
        if (!fs.lstatSync(skillDir).isDirectory()) return null;
        for (const rel of rels) {
            if (!fs.lstatSync(path.dirname(path.join(skillDir, rel))).isDirectory()) return null;
        }
        const tuples = rels.map(rel => {
            const full = path.join(skillDir, ...rel.split("/"));
            const stat = fs.lstatSync(full);
            if (!stat.isFile()) return null;
            return [rel, fs.readFileSync(full, "utf8")];
        });
        if (tuples.some(x => !x)) return null;
        return createHash("sha256").update(JSON.stringify(tuples)).digest("hex");
    } catch {
        return null;
    }
}

// Never replace a user skill, a symlink, or a package with local additions.
// The release hash covers all generated files, not just its front matter.
function managedInstall(dir) {
    const legacy = computeDirHash(dir, LEGACY_RELS) === LEGACY_360_HASH;
    const files = legacy ? LEGACY_RELS : RELS;
    const entries = fs.readdirSync(dir, { recursive: true, withFileTypes: true });
    if (entries.some(e => {
        const rel = path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join("/");
        return e.isDirectory() ? !files.some(f => f.startsWith(rel + "/")) : !e.isFile() || !files.includes(rel);
    })) return false;
    return legacy;
}

function installMemorySkill({ home = homedir(), namespaces = Object.keys(SKILL_ROOTS) } = {}) {
    const selected = namespaces.filter(ns => Object.hasOwn(SKILL_ROOTS, ns));
    const targets = selected.length ? selected : Object.keys(SKILL_ROOTS);
    const { files, hash } = buildSkillFiles();
    const installed = [];
    const failed = [];

    for (const ns of targets) {
        const rootDir = path.join(home, SKILL_ROOTS[ns]);
        const targetDir = path.join(rootDir, MEMORY_SKILL_NAME);
        try {
            fs.mkdirSync(rootDir, { recursive: true, mode: 0o755 });
            if (computeDirHash(targetDir) === hash) {
                installed.push({ namespace: ns, path: targetDir, status: "up-to-date" });
                continue;
            }
            const current = fs.lstatSync(targetDir, { throwIfNoEntry: false });
            if (current && (!current.isDirectory() || !managedInstall(targetDir))) {
                throw new Error("保留未识别的版本、符号链接或本地修改，未覆盖");
            }
            const tmpDir = fs.mkdtempSync(path.join(rootDir, ".qlex-memory-skill-"));
            let backupDir = null;
            try {
                for (const f of files) {
                    const dest = path.join(tmpDir, ...f.rel.split("/"));
                    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o755 });
                    fs.writeFileSync(dest, f.content, { mode: f.executable ? 0o755 : 0o644 });
                }
                if (computeDirHash(tmpDir) !== hash) throw new Error("生成技能哈希校验失败");
                if (fs.existsSync(targetDir)) {
                    if (!current || !managedInstall(targetDir)) throw new Error("部署期间技能内容发生变化");
                    backupDir = path.join(rootDir, `.qlex-memory-bak-${randomUUID().slice(0, 8)}`);
                    fs.renameSync(targetDir, backupDir);
                }
                try {
                    fs.renameSync(tmpDir, targetDir);
                } catch (err) {
                    if (backupDir && fs.existsSync(backupDir)) fs.renameSync(backupDir, targetDir);
                    throw err;
                }
                if (backupDir) fs.rmSync(backupDir, { recursive: true, force: true });
                installed.push({ namespace: ns, path: targetDir, status: "installed" });
            } finally {
                fs.rmSync(tmpDir, { recursive: true, force: true });
            }
        } catch (err) {
            failed.push({ namespace: ns, path: targetDir, error: err?.message || String(err) });
        }
    }

    return {
        skillName: MEMORY_SKILL_NAME,
        version: MEMORY_SKILL_VERSION,
        engineVersion: ENGINE_VERSION,
        hash,
        installed,
        failed,
        status: getMemorySkillStatus({ home, namespaces: targets }),
    };
}

function getMemorySkillStatus({ home = homedir(), namespaces = Object.keys(SKILL_ROOTS) } = {}) {
    const selected = namespaces.filter(ns => Object.hasOwn(SKILL_ROOTS, ns));
    const targets = selected.length ? selected : Object.keys(SKILL_ROOTS);
    const { hash } = buildSkillFiles();
    const installedNamespaces = [];
    const upToDateNamespaces = [];
    const missingNamespaces = [];
    let cliPath = "";

    for (const ns of targets) {
        const dir = path.join(home, SKILL_ROOTS[ns], MEMORY_SKILL_NAME);
        const dirHash = computeDirHash(dir);
        if (dirHash) {
            installedNamespaces.push(ns);
            if (dirHash === hash) upToDateNamespaces.push(ns);
            if (!cliPath) cliPath = path.join(dir, "scripts", "qlex_memory.mjs");
        } else {
            missingNamespaces.push(ns);
        }
    }

    return {
        skillName: MEMORY_SKILL_NAME,
        version: MEMORY_SKILL_VERSION,
        engineVersion: ENGINE_VERSION,
        installedCount: installedNamespaces.length,
        upToDateCount: upToDateNamespaces.length,
        totalCount: targets.length,
        installedNamespaces,
        upToDateNamespaces,
        missingNamespaces,
        cliPath,
        duplicateCandidates: upToDateNamespaces.includes("agents") && upToDateNamespaces.includes("codex")
            ? ["Codex 可能同时发现 .agents 和 .codex。请先在新会话确认共享入口可用。"] : [],
    };
}

function runMemorySkillDoctor({ home = homedir(), probe = false, checkBinaries = true } = {}) {
    const doctor = require(path.join(__dirname, "memory-skill", "doctor.cjs"));
    const { files } = buildSkillFiles();
    const hasher = createHash("sha256");
    for (const rel of RELS) {
        const entry = files.find(f => f.rel === rel);
        hasher.update(Buffer.from(entry?.content || "", "utf8")).update("\0");
    }
    return doctor({
        roots: SKILL_ROOTS,
        files: RELS,
        probe: Boolean(probe),
        core: memoryCore,
        home,
        checkBinaries,
        referenceHash: hasher.digest("hex"),
    });
}

module.exports = {
    MEMORY_SKILL_NAME,
    MEMORY_SKILL_VERSION,
    buildSkillFiles,
    installMemorySkill,
    getMemorySkillStatus,
    runMemorySkillDoctor,
};
