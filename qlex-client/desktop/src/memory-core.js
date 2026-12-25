"use strict";

/**
 * QLEX Cognitive Memory Engine (Zero-Dependency Core)
 *
 * Synthesizes 6 memory & context architectures into one local-first filesystem engine:
 *  - Mem0: Atomic memory extraction, multi-scope (user/project/agent/session), ADD/UPDATE/SUPERSEDE/NOOP conflict resolution
 *  - Hindsight: Biomimetic Retain -> Recall -> Reflect loop + cognitive banks (world, experience, opinion, observation, mental_model)
 *  - memU: 3-layer hierarchical filesystem (resources/ -> items/ -> categories/)
 *  - Cognee: Knowledge Graph extraction (Entity nodes + Relation edges + Source provenance)
 *  - Graphiti: Bi-temporal Knowledge Graph (validFrom, validTo, recordedAt, supersededBy, point-in-time `asOf` queries)
 *  - OpenViking: Virtual context filesystem (`qlex://` URIs) + L0 / L1 / L2 tiered progressive loading
 *  - Daily / Weekly / Monthly automatic compressed archives (.md + .json.gz) in the same unified directory
 */

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { createHash, randomUUID } = require("node:crypto");
const { homedir, hostname } = require("node:os");
let _consolidator = null;
try {
    _consolidator = require("./memory-consolidator");
} catch {
    // Standalone CLI copy (qlex-memory skill's memory-core.cjs) does not need LLM consolidation module
}
let _embeddings = null;
try {
    _embeddings = require("./memory-embeddings");
} catch {
    try {
        _embeddings = require("./memory-embeddings.cjs");
    } catch {
        // Fallback stub if embeddings sibling module is unavailable
    }
}
const runLlmConsolidationPlan = _consolidator?.runLlmConsolidationPlan
    || (async () => ({ skipped: true, plan: { summary: "", distillations: [], merges: [], supersedes: [], prunes: [], syntheses: [] }, usage: { inputTokens: 0, outputTokens: 0 }, latencyMs: 0, model: "" }));
const normalizeMemoryLlmConfig = _consolidator?.normalizeMemoryLlmConfig
    || ((raw) => ({ enabled: false, onlyWhenChanged: true, maxItemsPerRun: 60, ...(raw && typeof raw === "object" ? raw : {}) }));

const BUILTIN_EMBEDDING_MODEL = _embeddings?.BUILTIN_MODEL_ID || "qlex-multilingual-hash-v1";
const normalizeMemoryEmbeddingConfig = _embeddings?.normalizeMemoryEmbeddingConfig
    || ((raw) => ({ enabled: true, preset: "builtin", provider: "builtin", model: BUILTIN_EMBEDDING_MODEL, minSemanticScore: 0.32, ...(raw && typeof raw === "object" ? raw : {}) }));
const isExternalEmbeddingConfigured = _embeddings?.isExternalEmbeddingConfigured || (() => false);
const effectiveEmbeddingModelId = _embeddings?.effectiveEmbeddingModelId || (() => BUILTIN_EMBEDDING_MODEL);
const computeLocalMultilingualVector = _embeddings?.computeLocalMultilingualVector || (() => new Float32Array(0));
const encodeFloat32Base64 = _embeddings?.encodeFloat32Base64 || (() => "");
const decodeFloat32Base64 = _embeddings?.decodeFloat32Base64 || (() => null);
const cosineSimilarity = _embeddings?.cosineSimilarity || (() => 0);
const buildEmbeddingText = _embeddings?.buildEmbeddingText || ((it) => `${it?.title || ""}\n${it?.l0 || ""}\n${it?.l1 || ""}`.trim());
const hashEmbeddingText = _embeddings?.hashEmbeddingText || ((text, model) => createHash("sha256").update(`${model}|${text}`).digest("hex").slice(0, 16));
const embedTexts = _embeddings?.embedTexts
    || (async (_cfg, texts) => ({ model: BUILTIN_EMBEDDING_MODEL, dimensions: 0, vectors: texts.map(() => new Float32Array(0)), totalTokens: 0, degraded: true }));

const { withArchiveWriter, snapshotGuard } = require("./memory-writer.cjs");
let _contextModule = null;
try { _contextModule = require("./memory-context.cjs"); } catch { _contextModule = null; }
let _evolutionModule = null;
try { _evolutionModule = require("./skill-evolution.cjs"); } catch { _evolutionModule = null; }
let _rawStoreModule = null;
try { _rawStoreModule = require("./raw-conversation-store.cjs"); } catch { _rawStoreModule = null; }
let _rawAdaptersModule = null;
try { _rawAdaptersModule = require("./collectors/raw-adapters.cjs"); } catch { _rawAdaptersModule = null; }
const ENGINE_VERSION = "3.6.0";
const VALID_BANKS = new Set(["world", "experience", "opinion", "observation", "mental_model"]);
const VALID_SCOPES = new Set(["user", "project", "agent", "session"]);
const VALID_LEVELS = new Set(["L0", "L1", "L2"]);
const VALID_TIERS = new Set(["working", "episodic", "semantic", "procedural"]);
const VALID_LAYERS = new Set(["all", "conclusion", "memory", "observation", "lesson", "rollup"]);
const VALID_FORMATS = new Set(["compact", "narrative", "full"]);
const VALID_ORIGIN_CHANNELS = new Set(["user", "agent", "tool", "import", "shared", "episode", "hermes-memory", "rollup-distilled"]);
const RECALL_DEPTH_PRESETS = Object.freeze({
    low: { limit: 8, tokenBudget: 1024, minScore: 0.30 },
    mid: { limit: 16, tokenBudget: 2048, minScore: 0.25 },
    high: { limit: 28, tokenBudget: 4096, minScore: 0.18 },
});
const DEFAULT_RECALL_BUDGET = 2048;
const MAX_RECALL_BUDGET = 4096;
const DEFAULT_MIN_RELEVANCE = 0.25;
const GENERIC_GRAPH_HUBS = new Set([
    "person:user",
    "file:skill.md",
    "file:readme.md",
    "file:package.json",
    "file:agents.md",
    "file:user.md",
    "file:memory.md",
    "file:pnpm-lock.yaml",
    "file:output.txt",
    "file:.ds_store",
    "file:index.html",
]);
const SINGLE_VALUED_PREDICATES = new Set([
    "uses_framework",
    "uses_theme",
    "default_mode",
    "prefers_style",
    "deployed_at",
    "primary_language",
    "archive_dir",
    "decided_strategy",
]);

const DEFAULT_DECAY = Object.freeze({
    lambda: 0.01,
    sigma: 0.25,
    tierThresholds: { hot: 0.70, warm: 0.40, cold: 0.15 },
});

const ACCESS_RECENT_CAP = 20;
const MS_PER_DAY = 86_400_000;

const QUERY_SYNONYMS = {
    "穿透": ["tailscale", "tsnet", "nat"],
    "tailscale": ["穿透", "tsnet"],
    "记忆": ["memory", "recall", "retain"],
    "memory": ["记忆", "归档"],
    "图谱": ["graph", "entity", "关系"],
    "graph": ["图谱", "实体"],
    "同步": ["sync", "双向"],
    "sync": ["同步"],
    "修复": ["fix", "bug", "排错"],
    "fix": ["修复", "bug"],
    "bug": ["修复", "报错", "排错"],
    "技能": ["skill", "skills"],
    "skill": ["技能"],
    "部署": ["deploy", "install"],
    "deploy": ["部署"],
    "冲突": ["conflict", "supersede"],
    "conflict": ["冲突"],
    "偏好": ["preference", "opinion", "风格"],
    "架构": ["architecture", "decision", "设计"],
    "打包": ["build", "package", "release"],
};

const SOURCE_NAMES = {
    antigravity: "Antigravity",
    codex: "Codex",
    claude: "Claude Code",
    hermes: "Hermes",
    dsh: "DSH",
    workbuddy: "WorkBuddy",
    zcode: "ZCode",
    t3code: "T3 Code",
    orca: "Orca",
    user: "User",
    agent: "Agent",
    system: "System",
};

const PRIVATE_TAG_PATTERN = /<private>[\s\S]*?<\/private>/gi;
const SECRET_PATTERN = /(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{30,}|Bearer\s+[A-Za-z0-9._-]{16,}|(?:password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*["']?[^\s"',;]{6,}["']?|-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----)/gi;

const KNOWN_TECH_PATTERNS = [
    ["Electron", /\belectron\b/i, "technology"],
    ["Node.js", /\bnode(?:\.js|js)?\b/i, "technology"],
    ["TypeScript", /\btypescript\b/i, "technology"],
    ["JavaScript", /\bjavascript\b/i, "technology"],
    ["Python", /\bpython\b/i, "technology"],
    ["React", /\breact\b/i, "technology"],
    ["Next.js", /\bnext\.?js\b/i, "technology"],
    ["Swift", /\bswift\b/i, "technology"],
    ["Rust", /\brust\b/i, "technology"],
    ["SQLite", /\bsqlite\b/i, "technology"],
    ["Docker", /\bdocker\b/i, "technology"],
    ["macOS", /\bmacos\b/i, "technology"],
    ["Liquid Glass", /liquid\s*glass|液态玻璃|NSGlassEffectView/i, "technology"],
    ["Vibrancy", /\bvibrancy\b|NSVisualEffectView|毛玻璃/i, "technology"],
    ["Codex", /\bcodex\b/i, "tool"],
    ["Claude Code", /\bclaude(?:\s*code)?\b/i, "tool"],
    ["Antigravity", /\bantigravity\b/i, "tool"],
    ["Hermes", /\bhermes\b/i, "tool"],
    ["DSH", /\bdsh\b/i, "tool"],
    ["QLEX", /\bqlex\b/i, "project"],
    ["Mem0", /\bmem0\b/i, "concept"],
    ["Hindsight", /\bhindsight\b/i, "concept"],
    ["memU", /\bmemu\b/i, "concept"],
    ["Cognee", /\bcognee\b/i, "concept"],
    ["Graphiti", /\bgraphiti\b/i, "concept"],
    ["OpenViking", /\bopenviking\b/i, "concept"],
    ["ZenTao", /\bzentao\b|禅道/i, "tool"],
    ["Git", /\bgit\b/i, "tool"],
    ["MCP", /\bmcp\b/i, "concept"],
];

const STOPWORDS = new Set([
    "the", "and", "for", "with", "that", "this", "from", "into", "your", "have", "will", "not", "are", "was", "were",
    "been", "can", "could", "should", "would", "use", "using", "used", "about", "what", "when", "where", "how",
    "的", "了", "在", "是", "和", "与", "把", "将", "对", "为", "以", "及", "或", "也", "都", "就", "还", "一个", "我们", "进行", "需要",
]);

const MEMORY_WRAPPER_BLOCK_PATTERN = /<(?:qlex|memmy)_memory_context\b[^>]*>[\s\S]*?<\/(?:qlex|memmy)_memory_context>/gi;
const CURRENT_REQUEST_TAG_PATTERN = /<\/?current_user_request\b[^>]*>/gi;

function scrubSecrets(text) {
    if (typeof text !== "string") return "";
    return text
        .replace(MEMORY_WRAPPER_BLOCK_PATTERN, "")
        .replace(CURRENT_REQUEST_TAG_PATTERN, "")
        .replace(PRIVATE_TAG_PATTERN, "[PRIVATE_REDACTED]")
        .replace(SECRET_PATTERN, "[REDACTED]");
}

function sanitizeSnippet(text, maxLen = 180) {
    return scrubSecrets(text)
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxLen);
}

function slugify(name) {
    const clean = String(name || "general")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff._-]+/g, "-")
        .replace(/^-+|-+$/g, "");
    return clean.slice(0, 64) || "general";
}

function localDateKey(ts = Date.now()) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function isoWeekKey(dateStr) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const dayNum = dt.getUTCDay() || 7;
    dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((dt - yearStart) / 86400000) + 1) / 7);
    return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function monthKey(dateStr) {
    return dateStr.slice(0, 7);
}

function parseTimestamp(value, fallback = null) {
    if (value == null || value === "") return fallback;
    if (typeof value === "number" && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
    const str = String(value).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
        // End of day local/UTC inclusive when querying `asOf`
        const parsed = Date.parse(`${str}T23:59:59.999Z`);
        return Number.isFinite(parsed) ? parsed : fallback;
    }
    const parsed = Date.parse(str);
    return Number.isFinite(parsed) ? parsed : fallback;
}

function fmtNum(v) {
    return new Intl.NumberFormat("zh-CN").format(Math.round(v || 0));
}

function fmtIsoShort(ts) {
    if (!ts) return "—";
    try {
        const d = new Date(ts);
        if (!Number.isFinite(d.getTime())) return "—";
        const pad = (n) => String(n).padStart(2, "0");
        const offsetMin = -d.getTimezoneOffset();
        const sign = offsetMin >= 0 ? "+" : "-";
        const absMin = Math.abs(offsetMin);
        const tz = `UTC${sign}${pad(Math.floor(absMin / 60))}:${pad(absMin % 60)}`;
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} (${tz})`;
    } catch {
        return "—";
    }
}

function writeAtomic(filePath, content) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o755 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        fs.writeFileSync(tmp, content, { flush: true, mode: 0o600 });
        fs.renameSync(tmp, filePath);
    } finally {
        fs.rmSync(tmp, { force: true });
    }
}

function readJsonSafe(filePath, fallback) {
    try {
        return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch {
        return fallback;
    }
}

function readGzJsonSafe(filePath, fallback) {
    try {
        const raw = zlib.gunzipSync(fs.readFileSync(filePath));
        return JSON.parse(raw.toString("utf8"));
    } catch {
        return fallback;
    }
}

function writeGzJson(filePath, payload) {
    const rawBuf = Buffer.from(JSON.stringify(payload), "utf8");
    const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
    writeAtomic(filePath, gzBuf);
    return { rawBytes: rawBuf.length, compressedBytes: gzBuf.length };
}

/**
 * Bilingual tokenizer (Latin words + CJK unigrams & bigrams) for lexical search & deduplication
 */
function tokenize(text) {
    const clean = scrubSecrets(String(text || "")).toLowerCase();
    const tokens = [];
    // Latin / numeric / hyphenated terms
    const latinMatches = clean.match(/[a-z0-9][a-z0-9._/-]{1,40}/g) || [];
    for (const m of latinMatches) {
        if (!STOPWORDS.has(m)) tokens.push(m);
        if (m.includes("/") || m.includes("-") || m.includes("_") || m.includes(".")) {
            for (const part of m.split(/[\/._-]+/)) {
                if (part.length >= 2 && !STOPWORDS.has(part)) tokens.push(part);
            }
        }
    }
    // CJK character sequences -> bigrams + individual chars for short phrases
    const cjkRuns = clean.match(/[\u4e00-\u9fff]+/g) || [];
    for (const run of cjkRuns) {
        if (run.length === 1) {
            if (!STOPWORDS.has(run)) tokens.push(run);
            continue;
        }
        for (let i = 0; i < run.length - 1; i++) {
            const bg = run.slice(i, i + 2);
            if (!STOPWORDS.has(bg)) tokens.push(bg);
        }
    }
    return tokens;
}

function jaccardSimilarity(tokensA, tokensB) {
    const setA = new Set(tokensA);
    const setB = new Set(tokensB);
    if (!setA.size || !setB.size) return 0;
    let inter = 0;
    for (const t of setA) if (setB.has(t)) inter++;
    const union = setA.size + setB.size - inter;
    return union > 0 ? inter / union : 0;
}

const NOISE_CRON_TITLE_RE = /^(?:每日工作日报|个人日报|个人周报|工作日报|邮件简报|周报汇总|月报汇总|定时任务|scheduled\s+task|daily\s+digest|daily\s+standup|morning\s+brief|evening\s+brief)/i;
const NOISE_DATE_BADGE_RE = /(?:（\d{2}:\d{2}）|\(\d{2}:\d{2}\))?\s*[·•]\s*(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}(?:\s+\d{2}:\d{2})?$/i;
const NOISE_SYSTEM_RE = /^(?:<system-reminder>|<copilot-context>|<t3_code_instructions>|<context_summary>|<environment_context>|group\s+chat\s+system:|context\s+handoff|provider\s+context\s+handoff|current\s+runtime\s+context|describe\s+contents\s+of\s+attached\s+image|attached\s+image|\[historical\s+|\[image:|\[file:|\[attached\b|@file:|#\s*files\s+mentioned\s+by\s+the\s+user|#\s*agents\.md\s+instructions)/i;
const NOISE_TRIVIAL_CMD_RE = /^(?:implement\s+the\s+plan\.?|continue\.?|ok\.?|yes\.?|done\.?|继续|好的|收到|确认|修复|打包推送|打包|推送|授权好了|核对下|核对一下|看看|试一下|重新生成|开始吧|可以|可以的|没问题|用飞书\s*cli\s*获取内容|梳理下项目[，,。]?\s*(?:并给出优化建议)?|feishu\s+whiteboard\s+designer)$/i;
const NOISE_SOCIAL_SHARE_RE = /复制打开抖音|长按复制此条消息|打开小红书|打开哔哩哔哩/i;
const NOISE_PREFIX_RE = /^(?:https?:\/\/\S+|\/[a-z0-9._-]+\s+|#\d+\s+|收件人[:：]|翻译下|html\s*用|基于这[两三几]张图|不是上面那个|这个风格\b|界面空间按钮可以参考|优化此网站|所有文档\s*都优化|压缩成|重新生成|我想写一篇公众号)/i;
const REUSABLE_KNOWLEDGE_RE = /(?:决定采用|决策|原则|规范|口径|偏好|习惯|第一性原理|默认使用|不要默认|不要用|禁止|必须|改为|改用|切换到|根因|教训|踩坑|核心论证|一句话结论|结论[:：]|约定|分[两三四\d]块|不是.{0,12}(?:而是|分)|统一按|统一用|修复.*(?:失败|异常|回退|漂移|校验|倒流)|架构设计[:：]|decided|decision|prefer|always\s+use|never\s+use|avoid\s+using|root\s+cause|architecture|convention|lesson|workaround|policy|rule)/i;
const TRANSIENT_REQUEST_RE = /^(?:帮我|给我|请帮我|查看下|看下|查一下|核对下|把.{1,16}(?:合并|归到|删掉|提交到)|将项目\s*\d+|将\s*\d+\s*需求|输入\s+\w+.*为何|用\s*[\w-]+\s*(?:cli|寻找|获取)|写一个|整理\s*20\d{2}|整理优化此需求|分解成|建一个历史执行|提交代码到|禅道产品\s*\d+|不改变现有项目的接口|你的界面是调用)/i;

const INVALID_PROJECT_NAMES = new Set([
    "documents", "desktop", "downloads", "home", "users", "user", "tmp", "temp", "var", "etc",
    "new-chat", "new_chat", "untitled", "workspace", "default", "default-workspace", "agent", "agents", "brain",
    "logs", "sessions", "session", "chat", "projects", "library", "applications", "qijingchun", "mac", "mini",
    "bot", "bot-1", "bot-2", "bot-3", "bot-4", "hermes", "hermes-1", "hermes-2", "orca", "orca:hermes-2",
    "2026 软件", "2026-软件", "ai 产品线群聊",
]);

const SESSION_NOISE_TAGS = new Set([
    "episode", "session", "import", "shared", "agent", "user", "system", "default", "default-workspace",
    "codex", "claude", "claude-code", "antigravity", "hermes", "hermes-memory", "dsh", "workbuddy", "zcode", "t3code",
    "orca", "orca:hermes-2", "hermes-2", "bot", "bot-1", "bot-2", "bot-3", "bot-4",
    "center-llm", "qijingcundembp2", "qijingcacdemini",
]);

const CANONICAL_PROJECT_RULES = [
    ["QLEX", /\bqlex\b|workcontext|memory-core|memory-archive|qlex-memory|qlex-client/i],
    ["lingjing-desktop", /lingjing|灵镜/i],
    ["U8融合通信", /\bu8\b|融合通信|凌云版|跨级跨域|实时转写|会控/i],
    ["TimeHub", /\btimehub\b|时间中枢/i],
    ["禅道-DSH", /禅道|\bzentao\b|awesome-dsh/i],
    ["个人知识库", /个人知识库|obsidian|第二大脑|fast-note-sync/i],
    ["个人网站", /个人网站|homepage|portfolio/i],
    ["华智AI", /华智\s*ai|华智/i],
    ["云传合并", /云传/i],
    ["国风日历", /国风日历/i],
];

const TOPIC_TAG_RULES = [
    ["记忆系统", /记忆|memory|hindsight|mem0|memu|recall|retain|rollup|向量|embedding|遗忘|ebbinghaus/i],
    ["知识图谱", /图谱|graph|graphiti|cognee|3d|星系|galaxy|实体|演进|cyberspace/i],
    ["跨端同步", /同步|sync|tailscale|tsnet|穿透|中心点|接入点|center|endpoint|多端/i],
    ["桌面UI", /毛玻璃|液态玻璃|vibrancy|liquid\s*glass|electron|桌面端|界面|\bui\b|主题|动效|视觉|胶囊/i],
    ["音视频", /音视频|h\.?323|webrtc|转写|字幕|视频|音频|会控|布控球|消防/i],
    ["需求规划", /需求|prd|立项|规划|方案|架构|设计|规格|评审|白板/i],
    ["研发交付", /打包|构建|发布|dmg|pkg|asar|签名|测试|验收|\bci\b|部署|安装/i],
    ["排错教训", /修复|排错|报错|根因|踩坑|教训|\bbug\b|\bfix\b|error|lesson|workaround/i],
    ["工作偏好", /偏好|习惯|口径|原则|规范|禁止|不要默认|风格|opinion|preference/i],
    ["协作工具", /飞书|lark|禅道|zentao|邮件|日报|周报|skill|技能|\bmcp\b|obsidian/i],
];

function isValidProjectName(name) {
    const s = String(name || "").trim();
    if (!s) return false;
    const lower = s.toLowerCase();
    if (INVALID_PROJECT_NAMES.has(lower)) return false;
    // Reject 1-2 char ASCII fragments like "gu" or pure year/date directory names
    if (/^[a-z0-9._-]{1,2}$/i.test(s)) return false;
    if (/^\d{4}(?:[-_\s]?(?:软件|工作|项目|\d{2}))?$/.test(s)) return false;
    if (/^(?:bot|hermes|orca|session)[-_:]?\d*$/i.test(s)) return false;
    return true;
}

function isSessionNoiseTag(tag, extraNoise = []) {
    const s = String(tag || "").trim();
    if (!s || s.length < 2) return true;
    const lower = s.toLowerCase();
    if (SESSION_NOISE_TAGS.has(lower)) return true;
    if (/^\d{4}-\d{2}(?:-\d{2})?$/.test(s)) return true; // date tags like 2026-12-01
    if (/^(?:session|sess|conv|chat|thread|turn|orca|hermes|bot)[:_-][a-z0-9._-]+$/i.test(s)) return true;
    if (/^[0-9a-f]{8,}$/i.test(s)) return true; // raw session UUID/hex
    for (const n of extraNoise) {
        if (n && lower === String(n).trim().toLowerCase()) return true;
    }
    return false;
}

function inferCanonicalProject(rawProject, text = "", managedProjects = []) {
    const cleaned = sanitizeSnippet(String(rawProject || ""), 64);
    if (cleaned && isValidProjectName(cleaned)) {
        // Normalize aliases for known managed projects
        const lower = cleaned.toLowerCase();
        for (const mp of managedProjects) {
            if (mp && String(mp).toLowerCase() === lower) return String(mp);
        }
        return cleaned;
    }
    const hay = String(text || "");
    if (!hay) return "";
    for (const mp of managedProjects) {
        if (mp && isValidProjectName(mp) && hay.toLowerCase().includes(String(mp).toLowerCase())) {
            return String(mp);
        }
    }
    for (const [projName, re] of CANONICAL_PROJECT_RULES) {
        if (re.test(hay)) return projName;
    }
    return "";
}

/**
 * Hindsight Project/Topic Tagging:
 * Tags memories by stable project + domain topic so cross-session deduplication works,
 * stripping disposable session IDs, dates, tool names, and hostnames.
 */
function deriveProjectTopicTags({ title = "", content = "", project = "", bank = "", category = "", userTags = [], originDevice = "" } = {}) {
    const localHost = (() => {
        try { return hostname(); } catch { return ""; }
    })();
    const extraNoise = [originDevice, localHost].filter(Boolean);
    const rawUser = Array.isArray(userTags)
        ? userTags
        : typeof userTags === "string"
            ? userTags.split(/[,，]/)
            : [];

    const out = [];
    const seen = new Set();
    const addTag = (t) => {
        const clean = sanitizeSnippet(String(t || "").replace(/^#+/, ""), 32);
        if (!clean || isSessionNoiseTag(clean, extraNoise)) return;
        const k = clean.toLowerCase();
        if (seen.has(k)) return;
        seen.add(k);
        out.push(clean);
    };

    // 1. Project tag first (stable cluster anchor)
    if (project && isValidProjectName(project)) {
        addTag(`project:${project}`);
    }

    // 2. Clean user-supplied semantic tags
    for (const t of rawUser) addTag(t);

    // 3. Automatic domain/topic inference from title + body
    const hay = `${title}\n${String(content || "").slice(0, 1200)}`;
    let addedTopics = 0;
    for (const [topic, re] of TOPIC_TAG_RULES) {
        if (addedTopics >= 4) break;
        if (re.test(hay)) {
            addTag(topic);
            addedTopics++;
        }
    }
    if (bank === "opinion" || category === "preferences") addTag("工作偏好");
    if (bank === "mental_model") addTag("心智模型");
    if (bank === "observation") addTag("反思洞察");

    return out.slice(0, 8);
}

function resolveRecordKind(item) {
    if (!item || typeof item !== "object") return "conclusion";
    if (item.recordKind === "rollup") return "rollup";
    if (item.recordKind === "conclusion") return "conclusion";
    if (item.originChannel === "episode" || item.memoryType === "episode") return "rollup";
    return "conclusion";
}

function isNoiseMemoryText(text) {
    const s = String(text || "").trim();
    if (!s || s.length < 12) return true;
    if (NOISE_CRON_TITLE_RE.test(s) || NOISE_DATE_BADGE_RE.test(s)) return true;
    if (NOISE_SYSTEM_RE.test(s) || NOISE_SOCIAL_SHARE_RE.test(s)) return true;
    if (NOISE_TRIVIAL_CMD_RE.test(s) || NOISE_PREFIX_RE.test(s)) return true;
    if (/\[File:|\[Attached\s+image|<t3_code_instructions>|<system-reminder>|<copilot-context>|@file:/i.test(s)) return true;
    const withoutUrls = s.replace(/https?:\/\/\S+/gi, "").replace(/(?:^|\s)\/[\w.\-\/\u4e00-\u9fff]+/g, "").replace(/[^\p{L}\p{N}]+/gu, "");
    if (withoutUrls.length < 12) return true;
    return false;
}

/**
 * Strict signal quality gate for automatic log-to-memory ingestion.
 * Prevents empty-shell 1-line prompts (l2 <= title), cron titles, system wrappers,
 * URL/attachment commands, and one-off operational prompts from polluting long-term memory.
 */
function isReusableMemoryCandidate(text) {
    const s = String(text || "").trim();
    if (isNoiseMemoryText(s)) return false;
    if (TRANSIENT_REQUEST_RE.test(s)) return false;
    // Must carry substantive content (at least 40 chars — never a short shell prompt)
    if (s.length < 40) return false;
    // Must NOT be a pure question
    if (/[？?]$/.test(s)) return false;
    // Must express a concrete decision, preference/rule, conclusion, or technical rationale
    return REUSABLE_KNOWLEDGE_RE.test(s);
}

function isEmptyShellItem(item) {
    if (!item) return true;
    const title = String(item.title || "").trim();
    const l2 = String(item.l2 || item.l1 || "").trim();
    if (l2.length < 40) return true;
    // Single-line shell where body adds nothing beyond the title
    if (l2 === title && l2.length < 70) return true;
    return false;
}

/**
 * Hindsight cognitive bank classifier
 */
function classifyBank(text, category = "", { allowReflection = true } = {}) {
    // Strip URLs, file tags, and XML wrappers before matching keywords so links/attachments never misclassify
    const cleanText = String(text || "")
        .replace(/https?:\/\/\S+/gi, " ")
        .replace(/\[(?:File|Image|Attached)[^\]]*\]/gi, " ")
        .replace(/<[^>]+>/g, " ");
    const s = `${category} ${cleanText}`.toLowerCase();
    if (allowReflection && /mental_model|心智模型|画像|profile/.test(s)) return "mental_model";
    if (allowReflection && (category === "observations" || /\bobservation\b|反思洞察|演进观察/.test(s))) return "observation";
    if (/preference|opinion|偏好|喜欢|不喜欢|习惯|尽量|不要用|不要默认|默认使用|口径|分类|分[两三四\d]块|不是.{0,12}(?:而是|分)|应该按|统一按|统一用|第一性原理|prefer|dislike|always\s+use|avoid\s+using|favorite|convention/.test(s)) return "opinion";
    if (/experience|lesson|fix|bug|error|踩坑|修复|解决|排错|经验|教训|workaround|debug|resolved|incident/.test(s)) return "experience";
    return "world";
}

function classifyCategory(bank, text, project) {
    const s = String(text || "").toLowerCase();
    if (bank === "opinion") return "preferences";
    if (bank === "experience") return "experiences";
    if (bank === "observation" || bank === "mental_model") return "observations";
    if (/决定|决策|方案|架构|重构|选用|采用|切换|改为|decided|decision|architecture|refactor|adopt|migrate/.test(s)) return "decisions";
    if (project) return `projects/${slugify(project)}`;
    return "facts";
}

function detectSupersedeSignal(text) {
    return /(?:改用|改为|换成|替换|不再使用|弃用|放弃|迁移到|升级到|改为默认|switched\s+(?:from|to)|replaced|instead\s+of|no\s+longer|deprecated|migrated\s+to|changed\s+from)/i.test(String(text || ""));
}

function classifyTier(bank, category = "", scope = "", memoryType = "") {
    if (memoryType === "lesson" || bank === "experience" || bank === "mental_model") return "procedural";
    if (bank === "opinion" || category === "decisions" || category === "preferences" || bank === "world") return "semantic";
    if (bank === "observation" || category === "observations") return "episodic";
    if (scope === "session") return "working";
    return "semantic";
}

function resolveMemoryLayer(item) {
    if (!item) return "memory";
    if (item.memoryType === "lesson" || (item.bank === "experience" && item.tier === "procedural")) return "lesson";
    if (item.bank === "observation" || item.bank === "mental_model" || item.originChannel === "import" || item.originChannel === "tool") {
        return "observation";
    }
    return "memory";
}

function normalizeAccessLog(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    const recent = Array.isArray(r.recent)
        ? r.recent.filter(x => typeof x === "number" && Number.isFinite(x)).slice(-ACCESS_RECENT_CAP)
        : [];
    const count = Math.max(recent.length, Number.isFinite(Number(r.count)) ? Math.max(0, Math.floor(Number(r.count))) : 0);
    const lastAt = Number.isFinite(Number(r.lastAt)) ? Number(r.lastAt) : (recent.at(-1) || 0);
    return { count, lastAt, recent };
}

function computeItemSalience(item) {
    const conf = Number.isFinite(Number(item?.confidence)) ? Number(item.confidence) : 0.8;
    const bankBonus = item?.bank === "mental_model" ? 0.12 : item?.bank === "opinion" ? 0.08 : item?.bank === "experience" ? 0.06 : 0;
    const reinforceBonus = Math.min(0.15, (Number(item?.reinforcements) || 0) * 0.03);
    const evidenceBonus = Math.min(0.08, (Array.isArray(item?.evidence) ? item.evidence.length : 0) * 0.015);
    return Math.min(1, Math.max(0.2, conf * 0.82 + bankBonus + reinforceBonus + evidenceBonus));
}

function computeRetention(item, now = Date.now(), config = DEFAULT_DECAY) {
    const createdTs = Number(item?.updatedAt || item?.recordedAt || now);
    const ageDays = Math.max(0, (now - createdTs) / MS_PER_DAY);
    const salience = computeItemSalience(item);
    const temporalDecay = Math.exp(-config.lambda * ageDays);
    const log = normalizeAccessLog(item?.accessLog);
    let boost = 0;
    for (const ts of log.recent) {
        const daysSince = Math.max(0.5, (now - ts) / MS_PER_DAY);
        boost += 1 / daysSince;
    }
    const retentionScore = Number(Math.min(1, salience * temporalDecay + boost * config.sigma).toFixed(3));
    const t = config.tierThresholds || DEFAULT_DECAY.tierThresholds;
    const temperature = retentionScore >= t.hot ? "hot"
        : retentionScore >= t.warm ? "warm"
            : retentionScore >= t.cold ? "cold"
                : "dormant";
    return { retentionScore, temperature, ageDays: Number(ageDays.toFixed(1)), accessCount: log.count };
}

function estimateTokens(value) {
    const str = typeof value === "string" ? value : JSON.stringify(value);
    return Math.max(1, Math.ceil(Buffer.byteLength(str, "utf8") / 3));
}

function expandQueryTokens(tokens) {
    const expanded = new Set(tokens);
    for (const t of tokens) {
        const syns = QUERY_SYNONYMS[t];
        if (syns) {
            for (const s of syns) expanded.add(s);
        }
    }
    return [...expanded];
}

/**
 * OpenViking L0 / L1 / L2 Progressive Layer Generator
 */
function buildLayeredContent({ title, content, l0, l1, l2 }) {
    const cleanFull = scrubSecrets(String(l2 || content || title || "")).trim();
    const cleanTitle = sanitizeSnippet(title || cleanFull.split(/[。\n.!?]/)[0] || "未命名记忆", 90);
    const derivedL0 = sanitizeSnippet(l0 || (cleanTitle && cleanFull.startsWith(cleanTitle) ? cleanFull : `${cleanTitle}${cleanFull && cleanFull !== cleanTitle ? "：" + cleanFull : ""}`), 160);
    const derivedL1 = scrubSecrets(String(l1 || "")).trim()
        || (cleanFull.length <= 420 ? cleanFull : `${cleanTitle}\n${cleanFull.slice(0, 380).trim()}…`);
    return {
        title: cleanTitle,
        l0: derivedL0,
        l1: derivedL1.slice(0, 1200),
        l2: cleanFull.slice(0, 12000),
    };
}

/**
 * Cognee + Graphiti Entity & Relation Extraction
 */
function extractEntitiesAndTriples(item) {
    const entities = [];
    const seenEnt = new Set();
    const addEntity = (name, type) => {
        const clean = sanitizeSnippet(name, 64);
        if (!clean || clean.length < 2) return null;
        const id = `${type}:${slugify(clean)}`;
        if (!seenEnt.has(id)) {
            seenEnt.add(id);
            entities.push({ id, name: clean, type });
        }
        return id;
    };

    const triples = [];
    const text = `${item.title}\n${item.l1}\n${item.l2}`;

    const subjectEntity = item.project
        ? addEntity(item.project, "project")
        : addEntity(item.scope === "user" ? "User" : (item.agent || "Workspace"), item.scope === "user" ? "person" : "concept");

    if (item.source && SOURCE_NAMES[item.source] && item.source !== "user" && item.source !== "system") {
        const toolId = addEntity(SOURCE_NAMES[item.source], "tool");
        if (subjectEntity && toolId && subjectEntity !== toolId) {
            triples.push({ subjectId: subjectEntity, predicate: "uses_tool", objectId: toolId, factKey: "" });
        }
    }

    for (const [label, regex, type] of KNOWN_TECH_PATTERNS) {
        if (regex.test(text)) {
            const eid = addEntity(label, type);
            if (subjectEntity && eid && subjectEntity !== eid) {
                const pred = item.bank === "opinion" ? "prefers"
                    : item.bank === "experience" ? "experienced_with"
                    : type === "tool" ? "uses_tool"
                    : "relates_to";
                triples.push({ subjectId: subjectEntity, predicate: pred, objectId: eid, factKey: "" });
            }
        }
    }

    // Extract explicit file references (e.g., memory-core.js, SKILL.md, package.json)
    const fileRefs = text.match(/\b[A-Za-z0-9._-]+\.(?:js|mjs|cjs|ts|tsx|py|md|json|sh|css|html|swift|rs|yaml|yml)\b/g) || [];
    for (const f of fileRefs.slice(0, 6)) {
        const fid = addEntity(f, "file");
        if (subjectEntity && fid) {
            triples.push({ subjectId: subjectEntity, predicate: "references_file", objectId: fid, factKey: "" });
        }
    }

    // Extract structured Chinese/English decision/switch patterns: "从 A 改用/切换到 B" or "switched from A to B"
    const switchZh = text.match(/(?:从|由)\s*([A-Za-z0-9\u4e00-\u9fff._-]{2,28})\s*(?:改用|改为|切换到|换成|迁移到)\s*([A-Za-z0-9\u4e00-\u9fff._-]{2,28})/);
    if (switchZh) {
        const oldId = addEntity(switchZh[1], "concept");
        const newId = addEntity(switchZh[2], "concept");
        if (oldId && newId && oldId !== newId) {
            triples.push({ subjectId: newId, predicate: "replaces", objectId: oldId, factKey: item.factKey || "" });
            if (subjectEntity) {
                triples.push({ subjectId: subjectEntity, predicate: "uses_framework", objectId: newId, factKey: item.factKey || `${subjectEntity}:uses_framework` });
            }
        }
    }
    const switchEn = text.match(/(?:switched|migrated|moved)\s+from\s+([A-Za-z0-9._-]{2,28})\s+to\s+([A-Za-z0-9._-]{2,28})/i);
    if (switchEn) {
        const oldId = addEntity(switchEn[1], "concept");
        const newId = addEntity(switchEn[2], "concept");
        if (oldId && newId && oldId !== newId) {
            triples.push({ subjectId: newId, predicate: "replaces", objectId: oldId, factKey: item.factKey || "" });
            if (subjectEntity) {
                triples.push({ subjectId: subjectEntity, predicate: "uses_framework", objectId: newId, factKey: item.factKey || `${subjectEntity}:uses_framework` });
            }
        }
    }

    // Support explicit user/agent-provided triples: [{ subject, subjectType, predicate, object, objectType, factKey }]
    if (Array.isArray(item.explicitTriples)) {
        for (const t of item.explicitTriples.slice(0, 12)) {
            if (!t || !t.subject || !t.predicate || !t.object) continue;
            const sId = addEntity(t.subject, t.subjectType || "concept");
            const oId = addEntity(t.object, t.objectType || "concept");
            if (sId && oId) {
                triples.push({
                    subjectId: sId,
                    predicate: slugify(t.predicate).replace(/-/g, "_"),
                    objectId: oId,
                    factKey: t.factKey || item.factKey || "",
                });
            }
        }
    }

    // Deduplicate triples
    const dedup = [];
    const seenT = new Set();
    for (const t of triples) {
        const k = `${t.subjectId}|${t.predicate}|${t.objectId}`;
        if (seenT.has(k)) continue;
        seenT.add(k);
        dedup.push(t);
    }
    return { entities, triples: dedup };
}

function resolveDefaultMemoryDir(home = homedir()) {
    if (process.env.QLEX_MEMORY_DIR && process.env.QLEX_MEMORY_DIR.trim()) {
        return path.resolve(process.env.QLEX_MEMORY_DIR.trim());
    }
    const macState = path.join(home, "Library", "Application Support", "QLEX", "state.json");
    const saved = readJsonSafe(macState, null);
    if (saved && typeof saved.memoryArchiveDir === "string" && saved.memoryArchiveDir.trim()) {
        return path.resolve(saved.memoryArchiveDir.trim());
    }
    return path.join(home, "Documents", "QLEX-Memory");
}

function extractHistoryTopicsByDate(home, cacheState) {
    const candidates = [
        { source: "claude", file: path.join(home, ".claude", "history.jsonl") },
        { source: "codex", file: path.join(home, ".codex", "history.jsonl") },
    ];
    const byDate = new Map();
    let hits = 0;
    let misses = 0;
    const resources = [];

    for (const item of candidates) {
        let stat;
        try {
            stat = fs.statSync(item.file);
            if (!stat.isFile()) continue;
        } catch {
            continue;
        }
        const sig = `${stat.mtimeMs}:${stat.size}`;
        const cached = cacheState.files[item.file];
        let entries;
        if (cached && cached.sig === sig && Array.isArray(cached.entries)) {
            entries = cached.entries;
            hits++;
        } else {
            misses++;
            entries = [];
            try {
                const fd = fs.openSync(item.file, "r");
                try {
                    const len = Math.min(stat.size, 512 * 1024);
                    const buf = Buffer.alloc(len);
                    fs.readSync(fd, buf, 0, len, stat.size - len);
                    const lines = buf.toString("utf8").split("\n");
                    const seenPerDay = new Map();
                    for (const line of lines) {
                        if (!line.trim().startsWith("{")) continue;
                        try {
                            const row = JSON.parse(line);
                            const ts = Number(row.timestamp || row.ts || row.createdAt || 0);
                            const ms = ts > 0 && ts < 1e12 ? ts * 1000 : ts;
                            if (!ms || !Number.isFinite(ms)) continue;
                            const date = localDateKey(ms);
                            const text = sanitizeSnippet(row.display || row.text || row.prompt || row.message || "", 220);
                            if (!text || text.length < 4) continue;
                            const project = typeof row.project === "string" ? path.basename(row.project) : "";
                            let set = seenPerDay.get(date);
                            if (!set) { set = new Set(); seenPerDay.set(date, set); }
                            if (set.size >= 18 || set.has(text)) continue;
                            set.add(text);
                            entries.push({ date, ts: ms, source: item.source, project, text });
                        } catch { /* skip malformed line */ }
                    }
                } finally {
                    fs.closeSync(fd);
                }
            } catch { /* unreadable */ }
            cacheState.files[item.file] = { sig, entries };
        }

        resources.push({
            id: `res:${item.source}-history`,
            kind: "history_jsonl",
            source: item.source,
            path: item.file,
            sig,
            entryCount: entries.length,
            updatedAt: stat.mtimeMs,
        });

        for (const e of entries) {
            let list = byDate.get(e.date);
            if (!list) { list = []; byDate.set(e.date, list); }
            list.push(e);
        }
    }
    return { byDate, hits, misses, resources };
}

function formatSessionEpisodeMemory(ep, managedProjects = []) {
    const srcLabel = SOURCE_NAMES[ep.source] || ep.source || "AI";
    const rawTitle = sanitizeSnippet(ep.title || ep.problems?.[0] || "工作会话", 64);
    const problems = Array.isArray(ep.problems) ? ep.problems.filter(Boolean).slice(0, 4) : [];
    const toolsUsed = Array.isArray(ep.toolsUsed) ? ep.toolsUsed.filter(Boolean).slice(0, 8) : [];
    const filesTouched = Array.isArray(ep.filesTouched) ? ep.filesTouched.filter(Boolean).slice(0, 8) : [];
    const outputs = Array.isArray(ep.outputs) ? ep.outputs.filter(Boolean).slice(-2) : [];
    const proj = inferCanonicalProject(ep.project, `${rawTitle}\n${problems.join(" ")}\n${filesTouched.join(" ")}\n${outputs.join(" ")}`, managedProjects);
    const title = proj && !rawTitle.toLowerCase().includes(proj.toLowerCase())
        ? sanitizeSnippet(`[${proj}] ${rawTitle}`, 76)
        : rawTitle;

    const dateSpan = ep.startedDate && ep.startedDate !== ep.date ? `${ep.startedDate} ~ ${ep.date}` : (ep.date || localDateKey(ep.lastActive || Date.now()));
    const tokStr = ep.tokens > 0 ? ` · ${fmtNum(ep.tokens)} Token` : "";
    const turnStr = ep.turns > 0 ? `${ep.turns} 轮` : "";
    const metaLine = [
        `**工具**：${srcLabel}`,
        proj ? `**项目**：${proj}` : null,
        `**日期**：${dateSpan}`,
        turnStr ? `**深度**：${turnStr}${tokStr}` : (tokStr ? `**消耗**：${fmtNum(ep.tokens)} Token` : null),
    ].filter(Boolean).join(" · ");

    const sections = [
        "### 项目与主题",
        `- ${metaLine}`,
        `- **主题**：${rawTitle}`,
        "",
    ];
    if (problems.length) {
        sections.push("### 问题与目标");
        for (const pr of problems) sections.push(`- ${pr}`);
        sections.push("");
    }
    if (toolsUsed.length || filesTouched.length) {
        sections.push("### 执行过程与涉及产物");
        if (toolsUsed.length) sections.push(`- **调用工具**：${toolsUsed.join("、")}`);
        if (filesTouched.length) sections.push(`- **涉及文件/产物**：${filesTouched.join("、")}`);
        sections.push("");
    }
    if (outputs.length) {
        sections.push("### 最终产出与结论");
        for (const out of outputs) sections.push(`- ${out}`);
        sections.push("");
    }

    const l2 = sections.join("\n").trim();
    const outBrief = outputs.length ? sanitizeSnippet(outputs[outputs.length - 1], 88) : "";
    const probBrief = problems.length ? sanitizeSnippet(problems[0], 72) : "";
    const l0 = sanitizeSnippet(
        `[${srcLabel}${proj ? ` · ${proj}` : ""}] ${rawTitle}${outBrief ? `｜产出：${outBrief}` : probBrief ? `｜问题：${probBrief}` : ""}`,
        160
    );
    const l1 = [
        `[${srcLabel}${proj ? ` · ${proj}` : ""}] ${rawTitle}（${dateSpan}）`,
        probBrief ? `问题：${probBrief}` : "",
        filesTouched.length ? `产物：${filesTouched.slice(0, 5).join("、")}` : "",
        outBrief ? `结论：${outBrief}` : "",
    ].filter(Boolean).join("\n");

    const bankHint = classifyBank(`${rawTitle} ${problems.join(" ")} ${outputs.join(" ")}`, "", { allowReflection: false });
    return {
        title,
        l0,
        l1,
        l2,
        project: proj,
        scope: proj ? "project" : "user",
        bank: bankHint,
        recordKind: "rollup",
        factKey: `session:${ep.source}:${ep.sessionId}`,
        timestamp: ep.lastActive || Date.now(),
        outputs,
        problems,
        filesTouched,
        tags: deriveProjectTopicTags({ title, content: l2, project: proj, bank: bankHint }),
    };
}

function renderDailyMarkdown(record) {
    const lines = [
        `# 每日记忆归档 · ${record.date}`,
        "",
        `- **OpenViking URI**：\`qlex://daily/${record.date}\``,
        `- **周期归类**：每日记忆 (\`daily/${record.date.slice(0, 7)}\`)`,
        `- **所属周 / 月**：${record.week} / ${record.month}`,
        `- **总计 Token**：${fmtNum(record.totalTokens)}`,
        `- **会话次数**：${fmtNum(record.totalSessions)}`,
        `- **更新时间**：${fmtIsoShort(record.updatedAt)}`,
        ...(record.settledAt ? [`- **日结状态**：已日结固定于 ${fmtIsoShort(record.settledAt)}`] : []),
        "",
    ];

    if (record.tools.length) {
        lines.push("## AI 工具分布", "");
        for (const t of record.tools) {
            lines.push(`- **${SOURCE_NAMES[t.source] || t.source}**：${fmtNum(t.tokens)} Token（${fmtNum(t.sessions)} 次会话）`);
        }
        lines.push("");
    }

    if (record.projects.length) {
        lines.push("## 活跃工作区", "");
        for (const p of record.projects.slice(0, 12)) {
            lines.push(`- **${p.name}** — ${fmtNum(p.tokens)} Token · \`${p.directory}\``);
        }
        lines.push("");
    }

    if (Array.isArray(record.episodes) && record.episodes.length) {
        lines.push("## 项目主题、过程与产出", "");
        for (const ep of record.episodes.slice(0, 12)) {
            const tag = [SOURCE_NAMES[ep.source] || ep.source, ep.project].filter(Boolean).join(" · ");
            lines.push(`### [${tag}] ${ep.title}`);
            if (ep.problems?.length) lines.push(`- **问题**：${ep.problems.slice(0, 2).join("；")}`);
            if (ep.filesTouched?.length || ep.toolsUsed?.length) {
                const proc = [
                    ep.toolsUsed?.length ? `工具(${ep.toolsUsed.slice(0, 5).join(", ")})` : "",
                    ep.filesTouched?.length ? `文件(${ep.filesTouched.slice(0, 5).join(", ")})` : "",
                ].filter(Boolean).join(" · ");
                lines.push(`- **过程**：${proc}`);
            }
            if (ep.outputs?.length) lines.push(`- **产出**：${sanitizeSnippet(ep.outputs[ep.outputs.length - 1], 220)}`);
            lines.push("");
        }
    }

    if (record.topics.length) {
        lines.push("## 压缩记忆要点", "");
        for (const item of record.topics.slice(0, 20)) {
            const tag = [SOURCE_NAMES[item.source] || item.source, item.project].filter(Boolean).join(" · ");
            lines.push(`- [${tag}] ${item.text}`);
        }
        lines.push("");
    }
    return lines.join("\n");
}

function renderPeriodMarkdown(kind, key, children, summary) {
    const title = kind === "weekly" ? `每周记忆压缩归档 · ${key}` : `每月记忆压缩归档 · ${key}`;
    const lines = [
        `# ${title}`,
        "",
        `- **OpenViking URI**：\`qlex://${kind}/${key}\``,
        `- **周期归类**：${kind === "weekly" ? "每周记忆 (`weekly/`)" : "每月记忆 (`monthly/`)"}`,
        `- **覆盖天数**：${children.length} 天（${children[0]?.date || "—"} ~ ${children.at(-1)?.date || "—"}）`,
        `- **累计 Token**：${fmtNum(summary.totalTokens)}`,
        `- **累计会话**：${fmtNum(summary.totalSessions)}`,
        `- **归档生成**：${fmtIsoShort(summary.updatedAt)}`,
        "",
    ];
    if (summary.topTools.length) {
        lines.push("## 主要 AI 工具", "");
        for (const t of summary.topTools) {
            lines.push(`- **${SOURCE_NAMES[t.source] || t.source}**：${fmtNum(t.tokens)} Token`);
        }
        lines.push("");
    }
    if (summary.topProjects.length) {
        lines.push("## 高频项目", "");
        for (const p of summary.topProjects.slice(0, 10)) {
            lines.push(`- **${p.name}**：${fmtNum(p.tokens)} Token（活跃 ${p.days} 天）`);
        }
        lines.push("");
    }
    if (summary.highlights.length) {
        lines.push("## 周期核心记忆摘要", "");
        for (const h of summary.highlights.slice(0, 24)) {
            lines.push(`- **${h.date}** ${h.text}`);
        }
        lines.push("");
    }
    lines.push("## 每日索引", "");
    for (const day of children) {
        lines.push(`- \`${day.date}\` · ${fmtNum(day.totalTokens)} Token · ${day.projects.length} 工作区 · ${day.topics.length} 条要点`);
    }
    lines.push("");
    return lines.join("\n");
}

function rollupRecords(kind, key, days) {
    const ordered = [...days].sort((a, b) => a.date.localeCompare(b.date));
    let totalTokens = 0;
    let totalSessions = 0;
    const toolMap = new Map();
    const projectMap = new Map();
    const highlights = [];
    const seenTopic = new Set();

    for (const day of ordered) {
        totalTokens += day.totalTokens || 0;
        totalSessions += day.totalSessions || 0;
        for (const t of day.tools || []) {
            toolMap.set(t.source, (toolMap.get(t.source) || 0) + (t.tokens || 0));
        }
        for (const p of day.projects || []) {
            const prev = projectMap.get(p.directory) || { name: p.name, directory: p.directory, tokens: 0, days: 0 };
            prev.tokens += p.tokens || 0;
            prev.days += 1;
            projectMap.set(p.directory, prev);
        }
        for (const topic of (day.topics || []).slice(0, 4)) {
            const norm = topic.text.toLowerCase();
            if (seenTopic.has(norm)) continue;
            seenTopic.add(norm);
            highlights.push({ date: day.date, source: topic.source, text: topic.text });
        }
    }

    const summary = {
        kind,
        key,
        days: ordered.map(d => d.date),
        totalTokens,
        totalSessions,
        topTools: [...toolMap.entries()].map(([source, tokens]) => ({ source, tokens })).sort((a, b) => b.tokens - a.tokens),
        topProjects: [...projectMap.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 12),
        highlights: highlights.slice(0, 30),
        updatedAt: Date.now(),
    };
    return { summary, ordered };
}

/**
 * Create a Cognitive Memory Engine bound to a root directory (works in Electron & standalone CLI)
 */
function createCognitiveMemoryEngine({ getArchiveDir, getProjects, getUsageSnapshot, getTopicsByDate, getSessionEpisodes, getHermesMemories, getEmbeddingConfig, getDeviceName, home = homedir() } = {}) {
    const resolveRoot = () => (typeof getArchiveDir === "function" ? getArchiveDir() : resolveDefaultMemoryDir(home));
    const resolveLocalDevice = () => {
        try {
            const raw = typeof getDeviceName === "function" ? getDeviceName() : hostname();
            return sanitizeSnippet(String(raw || ""), 64);
        } catch {
            return "";
        }
    };
    const resolveManagedProjectNames = () => {
        try {
            const list = typeof getProjects === "function" ? (getProjects() || []) : [];
            return list.map(pr => String(pr?.name || "").trim()).filter(Boolean);
        } catch {
            return [];
        }
    };
    const resolveEmbeddingConfig = (override = null) => {
        if (override && typeof override === "object") {
            return normalizeMemoryEmbeddingConfig(override);
        }
        if (typeof getEmbeddingConfig === "function") {
            try {
                return normalizeMemoryEmbeddingConfig(getEmbeddingConfig());
            } catch { /* fallback */ }
        }
        // CLI fallback: read saved QLEX Desktop state.json embedding config (if present)
        const stateCandidates = [
            path.join(home, "Library", "Application Support", "QLEX", "state.json"),
            path.join(home, "AppData", "Roaming", "QLEX", "state.json"),
            path.join(home, ".config", "QLEX", "state.json"),
        ];
        for (const sf of stateCandidates) {
            const st = readJsonSafe(sf, null);
            if (st && st.memoryEmbedding && typeof st.memoryEmbedding === "object") {
                return normalizeMemoryEmbeddingConfig(st.memoryEmbedding);
            }
        }
        return normalizeMemoryEmbeddingConfig({ preset: "builtin", provider: "builtin" });
    };
    const queryVectorCache = new Map();

    const write = (work, p = pathsOf()) => withArchiveWriter(p, applyTurnEvent, work);
    const serialized = fn => (...args) => write(() => fn(...args));

    function pathsOf(root = resolveRoot()) {
        return {
            root,
            indexFile: path.join(root, "index.json"),
            cacheFile: path.join(root, "cache", "digest-cache.json"),
            sessionsFile: path.join(root, "cache", "agent-sessions.json"),
            consolidationMetaFile: path.join(root, "cache", "consolidation-meta.json"),
            resourcesDir: path.join(root, "resources"),
            resourcesStore: path.join(root, "resources", "resources.json.gz"),
            itemsDir: path.join(root, "items"),
            itemsStore: path.join(root, "items", "store.json.gz"),
            itemsMd: path.join(root, "items", "items.md"),
            rollupsDir: path.join(root, "rollups"),
            rollupsStore: path.join(root, "rollups", "raw-episodes.json.gz"),
            rollupsMd: path.join(root, "rollups", "rollups.md"),
            vectorsDir: path.join(root, "vectors"),
            vectorsStore: path.join(root, "vectors", "embeddings.json.gz"),
            backupsDir: path.join(root, "backups"),
            categoriesDir: path.join(root, "categories"),
            graphDir: path.join(root, "graph"),
            graphStore: path.join(root, "graph", "graph.json.gz"),
            graphMd: path.join(root, "graph", "graph.md"),
            reflectionsDir: path.join(root, "reflections"),
            reflectionsMd: path.join(root, "reflections", "reflections.md"),
            consolidationMd: path.join(root, "reflections", "CONSOLIDATION_LOG.md"),
            dailyRoot: path.join(root, "daily"),
            weeklyRoot: path.join(root, "weekly"),
            monthlyRoot: path.join(root, "monthly"),
        };
    }

    function loadConsolidationMeta(p = pathsOf()) {
        const saved = readJsonSafe(p.consolidationMetaFile, null);
        const base = {
            revision: 0,
            lastConsolidatedAt: 0,
            lastMode: "idle", // "idle" | "llm" | "rules" | "fallback-rules"
            lastModel: "",
            lastSummary: "",
            lastTriggerReason: "",
            lastError: "",
            pendingCount: 0,
            pendingDevices: [],
            lastStats: {
                inputCount: 0,
                mergedGroups: 0,
                supersededCount: 0,
                prunedCount: 0,
                synthesizedCount: 0,
                activeAfter: 0,
                inputTokens: 0,
                outputTokens: 0,
                latencyMs: 0,
            },
            syncedCenterRevision: 0,
            syncedCenterAt: 0,
            syncedCenterDevice: "",
            history: [],
        };
        if (!saved || typeof saved !== "object") return base;
        return {
            ...base,
            ...saved,
            pendingDevices: Array.isArray(saved.pendingDevices) ? saved.pendingDevices.slice(0, 20) : [],
            lastStats: { ...base.lastStats, ...(saved.lastStats && typeof saved.lastStats === "object" ? saved.lastStats : {}) },
            history: Array.isArray(saved.history) ? saved.history.slice(-20) : [],
        };
    }

    function saveConsolidationMeta(meta, p = pathsOf()) {
        ensureDirs(p);
        writeAtomic(p.consolidationMetaFile, JSON.stringify(meta, null, 2) + "\n");
        return meta;
    }

    function renderConsolidationMarkdown(meta) {
        const modeLabel = meta.lastMode === "llm" ? `大模型智能整理 (${meta.lastModel || "LLM"})`
            : meta.lastMode === "fallback-rules" ? "本地规则整理（LLM 降级）"
                : meta.lastMode === "rules" ? "本地规则整理"
                    : "尚未整理";
        const lines = [
            "# QLEX 中心记忆全端整理报告",
            "",
            `- **当前权威修订版**：\`#${meta.revision || 0}\``,
            `- **上次整理时间**：${fmtIsoShort(meta.lastConsolidatedAt)}`,
            `- **整理模式**：${modeLabel}`,
            `- **触发方式**：${meta.lastTriggerReason || "—"}`,
            `- **待整理新增条数**：${meta.pendingCount || 0}${meta.pendingDevices?.length ? `（来源：${meta.pendingDevices.join("、")}）` : ""}`,
            ...(meta.syncedCenterRevision ? [`- **本机已同步中心版本**：\`#${meta.syncedCenterRevision}\`（${meta.syncedCenterDevice || "中心点"} · ${fmtIsoShort(meta.syncedCenterAt)}）`] : []),
            ...(meta.lastError ? [`- **上次告警**：${meta.lastError}`] : []),
            "",
            "## 最新整理摘要",
            "",
            meta.lastSummary || "_尚未执行中心整理。配置大模型 API 或点击「立即大模型整理」后将生成全端权威整理摘要。_",
            "",
        ];
        if (meta.lastStats && meta.lastConsolidatedAt) {
            const st = meta.lastStats;
            lines.push(
                "## 本次整理统计",
                "",
                `- 参与整理记忆：${st.inputCount || 0} 条 → 整理后活跃记忆：${st.activeAfter || 0} 条`,
                `- 跨端合并组数：${st.mergedGroups || 0} 组 · 演进替代：${st.supersededCount || 0} 条 · 噪音淘汰：${st.prunedCount || 0} 条 · 综合提炼：${st.synthesizedCount || 0} 条`,
                ...(st.inputTokens || st.outputTokens ? [`- 模型消耗：输入 ${fmtNum(st.inputTokens)} tok · 输出 ${fmtNum(st.outputTokens)} tok · 耗时 ${((st.latencyMs || 0) / 1000).toFixed(1)}s`] : []),
                ""
            );
        }
        if (Array.isArray(meta.history) && meta.history.length) {
            lines.push("## 历史整理记录", "");
            for (const h of [...meta.history].reverse().slice(0, 15)) {
                lines.push(`### #${h.revision} · ${fmtIsoShort(h.at)} · ${h.mode === "llm" ? `LLM(${h.model || ""})` : h.mode} [${h.triggerReason || "manual"}]`);
                lines.push(`- 合并 ${h.mergedGroups || 0} 组 · 替代 ${h.supersededCount || 0} 条 · 淘汰 ${h.prunedCount || 0} 条 · 提炼 ${h.synthesizedCount || 0} 条 → 活跃 ${h.activeAfter || 0} 条`);
                if (h.summary) lines.push(`- ${h.summary}`);
                lines.push("");
            }
        }
        return lines.join("\n") + "\n";
    }

    function ensureDirs(p) {
        for (const d of [
            p.root, path.dirname(p.cacheFile), p.resourcesDir, p.itemsDir,
            p.rollupsDir, p.vectorsDir,
            p.categoriesDir, path.join(p.categoriesDir, "projects"),
            p.graphDir, p.reflectionsDir, p.dailyRoot, p.weeklyRoot, p.monthlyRoot,
        ]) {
            fs.mkdirSync(d, { recursive: true });
        }
    }

    function loadItemStore(p = pathsOf()) {
        const data = readGzJsonSafe(p.itemsStore, null);
        if (data && Array.isArray(data.items)) return data;
        if (fs.existsSync(p.itemsStore)) throw new Error("结论库不可读，已停止覆盖");
        return { version: 3, updatedAt: 0, items: [] };
    }

    function saveItemStore(store, p = pathsOf()) {
        store.version = 3;
        store.updatedAt = Date.now();
        return writeGzJson(p.itemsStore, store);
    }

    function loadRollupStore(p = pathsOf()) {
        const data = readGzJsonSafe(p.rollupsStore, null);
        if (data && Array.isArray(data.rollups)) return data;
        if (fs.existsSync(p.rollupsStore)) throw new Error("原始会话库不可读，已停止覆盖");
        return { version: 1, updatedAt: 0, rollups: [] };
    }

    function saveRollupStore(store, p = pathsOf()) {
        store.version = 1;
        store.updatedAt = Date.now();
        if (store.rollups.length > 800) {
            const unconsolidated = store.rollups.filter(r => !r.consolidated);
            const consolidated = store.rollups
                .filter(r => r.consolidated)
                .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
            // 800 is a retention target, never a reason to discard pending work.
            store.rollups = [...unconsolidated, ...consolidated.slice(0, Math.max(0, 800 - unconsolidated.length))];
        }
        return writeGzJson(p.rollupsStore, store);
    }

    function renderRollupsMarkdown(rollupStore) {
        const list = [...(rollupStore.rollups || [])].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        const pending = list.filter(r => !r.consolidated).length;
        const lines = [
            "# QLEX 原始会话 Rollup 暂存仓（不直写结论主库）",
            "",
            `- **OpenViking URI**：\`qlex://rollups\``,
            `- **原始记录总数**：${list.length} 条 · **待整理提炼**：${pending} 条 · **已整理**：${list.length - pending} 条`,
            `- **更新时间**：${fmtIsoShort(Date.now())}`,
            "",
        ];
        for (const r of list.slice(0, 120)) {
            const statusBadge = r.consolidated ? "已提炼" : "待整理";
            const meta = [statusBadge, r.project || null, ...(r.tags || []).slice(0, 3)].filter(Boolean).join(" · ");
            lines.push(`- \`qlex://rollups/${r.id}\` **[${meta}]** ${r.l0}`);
        }
        return lines.join("\n") + "\n";
    }

    function upsertRawRollup(rollupStore, input, now = Date.now()) {
        const managedProjects = resolveManagedProjectNames();
        const rawText = scrubSecrets(String(input.l2 || input.content || input.l1 || input.title || "")).trim();
        if (!rawText) return { operation: "SKIP", rollup: null };
        const project = input.preserveProject ? input.project : inferCanonicalProject(input.project, `${input.title || ""}\n${rawText}`, managedProjects);
        const bank = VALID_BANKS.has(input.bank)
            ? input.bank
            : classifyBank(rawText, input.category || "", { allowReflection: false });
        const layers = buildLayeredContent({
            title: input.title,
            content: rawText,
            l0: input.l0,
            l1: input.l1,
            l2: rawText,
        });
        const factKey = input.factKey ? slugify(input.factKey) : "";
        const tags = deriveProjectTopicTags({
            title: layers.title,
            content: layers.l2,
            project,
            bank,
            userTags: input.tags,
            originDevice: input.originDevice || "",
        });
        const existing = factKey
            ? rollupStore.rollups.find(r => r.factKey === factKey && (r.project || "") === project)
            : rollupStore.rollups.find(r => r.title === layers.title && r.l0 === layers.l0 && (r.project || "") === project);
        if (existing) {
            const changed = existing.l2 !== layers.l2 || existing.title !== layers.title;
            existing.title = layers.title;
            existing.l0 = layers.l0;
            existing.l1 = layers.l1;
            existing.l2 = layers.l2;
            existing.project = project || existing.project || "";
            existing.scope = existing.project ? "project" : "user";
            existing.bank = bank;
            existing.tags = tags;
            existing.updatedAt = now;
            existing.lastSeenAt = now;
            if (Array.isArray(input.outputs)) existing.outputs = input.outputs;
            if (Array.isArray(input.problems)) existing.problems = input.problems;
            if (changed) {
                existing.version = (existing.version || 1) + 1;
                existing.consolidated = false;
            }
            return { operation: changed ? "UPDATE" : "NOOP", rollup: existing };
        }
        const id = input.id && String(input.id).startsWith("rollup_")
            ? String(input.id)
            : `rollup_${randomUUID().slice(0, 10)}`;
        const created = {
            id,
            uri: `qlex://rollups/${id}`,
            recordKind: "rollup",
            bank,
            tier: "episodic",
            memoryType: "episode",
            originChannel: input.originChannel || "episode",
            originDevice: input.originDevice ? sanitizeSnippet(input.originDevice, 64) : "",
            source: input.source ? sanitizeSnippet(input.source, 32) : "agent",
            agent: input.agent ? sanitizeSnippet(input.agent, 48) : "",
            scope: project ? "project" : "user",
            project,
            category: classifyCategory(bank, rawText, project),
            factKey,
            tags,
            title: layers.title,
            l0: layers.l0,
            l1: layers.l1,
            l2: layers.l2,
            outputs: Array.isArray(input.outputs) ? input.outputs : undefined,
            problems: Array.isArray(input.problems) ? input.problems : undefined,
            confidence: Number.isFinite(Number(input.confidence)) ? Number(input.confidence) : 0.72,
            status: "active",
            consolidated: Boolean(input.consolidated),
            consolidatedInto: Array.isArray(input.consolidatedInto) ? input.consolidatedInto : [],
            version: 1,
            validFrom: parseTimestamp(input.timestamp, now),
            validTo: null,
            recordedAt: parseTimestamp(input.recordedAt, now),
            updatedAt: now,
            lastSeenAt: now,
            migratedFromItemId: input.migratedFromItemId || undefined,
        };
        rollupStore.rollups.push(created);
        return { operation: "ADD", rollup: created };
    }

    function loadVectorStore(p = pathsOf()) {
        const data = readGzJsonSafe(p.vectorsStore, null);
        if (data && data.vectors && typeof data.vectors === "object") return data;
        return {
            version: 1,
            provider: "builtin",
            model: BUILTIN_EMBEDDING_MODEL,
            dimensions: 256,
            updatedAt: 0,
            vectors: {},
        };
    }

    function saveVectorStore(vecStore, p = pathsOf()) {
        vecStore.version = 1;
        vecStore.updatedAt = Date.now();
        return writeGzJson(p.vectorsStore, vecStore);
    }

    function upsertItemVectorSync(vecStore, item) {
        if (!vecStore || !item || !item.id) return false;
        // Only write synchronous builtin vectors when the store is running on the builtin model
        // so we never mix vector dimensions from an external neural model (e.g. bge-m3 1024d).
        if (vecStore.model && vecStore.model !== BUILTIN_EMBEDDING_MODEL) return false;
        const text = buildEmbeddingText(item);
        if (!text) return false;
        const hash = hashEmbeddingText(text, BUILTIN_EMBEDDING_MODEL);
        const cur = vecStore.vectors[item.id];
        if (cur && cur.hash === hash && cur.vec) return false;
        const f32 = computeLocalMultilingualVector(text);
        if (!f32 || !f32.length) return false;
        vecStore.provider = "builtin";
        vecStore.model = BUILTIN_EMBEDDING_MODEL;
        vecStore.dimensions = f32.length;
        vecStore.vectors[item.id] = {
            hash,
            recordKind: resolveRecordKind(item),
            vec: encodeFloat32Base64(f32),
            updatedAt: Date.now(),
        };
        return true;
    }

    function loadGraphStore(p = pathsOf()) {
        const data = readGzJsonSafe(p.graphStore, null);
        if (data && Array.isArray(data.entities) && Array.isArray(data.edges)) return data;
        return { version: 2, updatedAt: 0, entities: [], edges: [] };
    }

    function saveGraphStore(graph, p = pathsOf()) {
        graph.version = 2;
        graph.updatedAt = Date.now();
        return writeGzJson(p.graphStore, graph);
    }

    function loadResourceStore(p = pathsOf()) {
        const data = readGzJsonSafe(p.resourcesStore, null);
        if (data && Array.isArray(data.resources)) return data;
        return { version: 2, updatedAt: 0, resources: [] };
    }

    function saveResourceStore(resStore, p = pathsOf()) {
        resStore.version = 2;
        resStore.updatedAt = Date.now();
        return writeGzJson(p.resourcesStore, resStore);
    }

    function computeCognitiveStats(itemStore, graphStore, rollupStore = null, vectorStore = null) {
        const banks = { world: 0, experience: 0, opinion: 0, observation: 0, mental_model: 0 };
        const tiers = { working: 0, episodic: 0, semantic: 0, procedural: 0 };
        const temperatures = { hot: 0, warm: 0, cold: 0, dormant: 0 };
        const categories = {};
        let activeItems = 0;
        let activeConclusions = 0;
        let legacyEpisodesInMain = 0;
        let supersededItems = 0;
        let deletedItems = 0;
        let lessonsCount = 0;
        let expiringSoon = 0;
        const now = Date.now();

        for (const it of itemStore.items) {
            if (it.status === "active") {
                activeItems++;
                if (resolveRecordKind(it) === "rollup") legacyEpisodesInMain++;
                else activeConclusions++;
                if (Object.hasOwn(banks, it.bank)) banks[it.bank]++;
                const tier = VALID_TIERS.has(it.tier) ? it.tier : classifyTier(it.bank, it.category, it.scope, it.memoryType);
                tiers[tier]++;
                const ret = computeRetention(it, now);
                temperatures[ret.temperature]++;
                if (resolveMemoryLayer(it) === "lesson") lessonsCount++;
                if (it.forgetAfter && it.forgetAfter <= now + 3 * MS_PER_DAY) expiringSoon++;
                categories[it.category] = (categories[it.category] || 0) + 1;
            } else if (it.status === "superseded") {
                supersededItems++;
            } else {
                deletedItems++;
            }
        }

        const rStore = rollupStore || loadRollupStore();
        const vStore = vectorStore || loadVectorStore();
        const rollupsCount = Array.isArray(rStore?.rollups) ? rStore.rollups.length : 0;
        const unconsolidatedRollups = Array.isArray(rStore?.rollups)
            ? rStore.rollups.filter(r => !r.consolidated).length
            : 0;
        const vectorIndexedCount = vStore?.vectors ? Object.keys(vStore.vectors).length : 0;

        const activeEdges = graphStore.edges.filter(e => !e.validTo).length;
        const historicalEdges = graphStore.edges.length - activeEdges;
        return {
            engineVersion: ENGINE_VERSION,
            activeItems,
            activeConclusions,
            legacyEpisodesInMain,
            rollupsCount,
            unconsolidatedRollups,
            vectorIndexedCount,
            embeddingModel: vStore?.model || BUILTIN_EMBEDDING_MODEL,
            embeddingDimensions: vStore?.dimensions || 256,
            supersededItems,
            deletedItems,
            totalItems: itemStore.items.length,
            entities: graphStore.entities.length,
            activeEdges,
            historicalEdges,
            totalEdges: graphStore.edges.length,
            banks,
            tiers,
            temperatures,
            lessonsCount,
            expiringSoon,
            categories,
            reflectionsCount: banks.observation + banks.mental_model,
        };
    }

    /**
     * Upsert entities & bi-temporal edges into Cognee + Graphiti Knowledge Graph
     */
    function applyGraphUpdates(graphStore, item, extracted, now) {
        const entityMap = new Map(graphStore.entities.map(e => [e.id, e]));
        let entitiesAdded = 0;
        let edgesAdded = 0;
        let edgesSuperseded = 0;

        for (const ent of extracted.entities) {
            const existing = entityMap.get(ent.id);
            if (existing) {
                existing.mentions = (existing.mentions || 1) + 1;
                existing.lastSeenAt = now;
            } else {
                const created = {
                    id: ent.id,
                    name: ent.name,
                    type: ent.type,
                    mentions: 1,
                    createdAt: now,
                    lastSeenAt: now,
                };
                graphStore.entities.push(created);
                entityMap.set(created.id, created);
                entitiesAdded++;
            }
        }

        for (const tri of extracted.triples) {
            // Check exact active edge
            const exact = graphStore.edges.find(e =>
                !e.validTo && e.subjectId === tri.subjectId && e.predicate === tri.predicate && e.objectId === tri.objectId
            );
            if (exact) {
                if (!exact.evidence.includes(item.id)) exact.evidence.push(item.id);
                exact.lastConfirmedAt = now;
                exact.confidence = Math.min(1, Number(((exact.confidence || 0.8) + 0.05).toFixed(2)));
                continue;
            }

            // Graphiti bi-temporal supersession: close prior active edge for single-valued predicate or matching factKey
            const newEdgeId = `edge_${randomUUID().slice(0, 10)}`;
            const shouldSupersedePrior = SINGLE_VALUED_PREDICATES.has(tri.predicate) || Boolean(tri.factKey);
            if (shouldSupersedePrior) {
                for (const prev of graphStore.edges) {
                    if (prev.validTo) continue;
                    const sameFactKey = tri.factKey && prev.factKey && prev.factKey === tri.factKey;
                    const sameSingleSlot = SINGLE_VALUED_PREDICATES.has(tri.predicate) && prev.subjectId === tri.subjectId && prev.predicate === tri.predicate;
                    if ((sameFactKey || sameSingleSlot) && prev.objectId !== tri.objectId) {
                        prev.validTo = now;
                        prev.supersededBy = newEdgeId;
                        edgesSuperseded++;
                    }
                }
            }

            graphStore.edges.push({
                id: newEdgeId,
                subjectId: tri.subjectId,
                predicate: tri.predicate,
                objectId: tri.objectId,
                factKey: tri.factKey || "",
                validFrom: item.validFrom || now,
                validTo: null,
                recordedAt: now,
                lastConfirmedAt: now,
                supersededBy: null,
                confidence: item.confidence ?? 0.8,
                evidence: [item.id],
            });
            edgesAdded++;
        }

        return { entitiesAdded, edgesAdded, edgesSuperseded };
    }

    /**
     * Render memU Categories + OpenViking L0/L1 sidecars + Cognee/Graphiti graph.md + items.md
     */
    function materializeViews(itemStore, graphStore, p = pathsOf()) {
        ensureDirs(p);
        const active = itemStore.items.filter(i => i.status === "active").sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        const superseded = itemStore.items.filter(i => i.status === "superseded").sort((a, b) => (b.validTo || 0) - (a.validTo || 0));
        const stats = computeCognitiveStats(itemStore, graphStore);

        // 1. items/items.md
        const itemLines = [
            "# QLEX 原子记忆库 (Mem0 + Hindsight)",
            "",
            `- **活跃记忆**：${stats.activeItems} 条 · **已演进替代**：${stats.supersededItems} 条`,
            `- **认知分区**：世界事实 ${stats.banks.world} · 经验教训 ${stats.banks.experience} · 观点偏好 ${stats.banks.opinion} · 反思洞察 ${stats.banks.observation} · 心智模型 ${stats.banks.mental_model}`,
            `- **更新时间**：${fmtIsoShort(Date.now())}`,
            "",
        ];
        for (const it of active.slice(0, 120)) {
            const meta = [it.bank, it.scope, it.project || null, `v${it.version || 1}`].filter(Boolean).join(" · ");
            itemLines.push(`- \`qlex://items/${it.id}\` **[${meta}]** ${it.l0}`);
        }
        writeAtomic(p.itemsMd, itemLines.join("\n") + "\n");

        // 2. memU Layer 3: categories/ + OpenViking _abstract.md (L0) & _overview.md (L1)
        const byCategory = new Map();
        for (const it of active) {
            const cat = it.category || "facts";
            if (!byCategory.has(cat)) byCategory.set(cat, []);
            byCategory.get(cat).push(it);
        }

        const topProjects = [...new Set(active.map(i => i.project).filter(Boolean))].slice(0, 8);
        const abstractMd = [
            "# QLEX Memory Global Abstract (OpenViking L0)",
            "",
            `共沉淀 ${stats.activeItems} 条活跃原子记忆、${stats.entities} 个知识图谱实体、${stats.activeEdges} 条有效时序关系（${stats.historicalEdges} 条历史演进链），覆盖分类：${[...byCategory.keys()].join(", ") || "暂无"}。${topProjects.length ? `核心项目：${topProjects.join("、")}。` : ""}`,
        ].join("\n") + "\n";
        writeAtomic(path.join(p.categoriesDir, "_abstract.md"), abstractMd);

        const overviewLines = [
            "# QLEX Memory Global Overview (OpenViking L1)",
            "",
            `- **URI 根路径**：\`qlex://\``,
            `- **活跃记忆**：${stats.activeItems} 条（演进替代 ${stats.supersededItems} 条）`,
            `- **知识图谱**：${stats.entities} 实体 / ${stats.activeEdges} 活跃边 / ${stats.historicalEdges} 历史边`,
            "",
            "## 分类索引 (`qlex://categories/<name>`)",
            "",
        ];
        for (const [cat, list] of [...byCategory.entries()].sort((a, b) => b[1].length - a[1].length)) {
            overviewLines.push(`### \`qlex://categories/${cat}\` (${list.length})`);
            for (const it of list.slice(0, 5)) {
                overviewLines.push(`- [\`${it.id}\`] ${it.l0}`);
            }
            overviewLines.push("");
        }
        writeAtomic(path.join(p.categoriesDir, "_overview.md"), overviewLines.join("\n") + "\n");

        const standardCats = ["preferences", "decisions", "experiences", "facts", "observations"];
        const allCats = new Set([...standardCats, ...byCategory.keys()]);
        for (const cat of allCats) {
            const list = byCategory.get(cat) || [];
            const targetFile = cat.startsWith("projects/")
                ? path.join(p.categoriesDir, "projects", `${slugify(cat.slice("projects/".length))}.md`)
                : path.join(p.categoriesDir, `${slugify(cat)}.md`);
            const catTitle = {
                preferences: "用户偏好与观点 (Opinion Bank)",
                decisions: "关键架构与决策 (Decisions)",
                experiences: "经验教训与排错 (Experience Bank)",
                facts: "客观事实与环境配置 (World Bank)",
                observations: "反思洞察与心智模型 (Hindsight Reflect)",
            }[cat] || `项目专题 · ${cat.replace(/^projects\//, "")}`;

            const lines = [
                `# ${catTitle}`,
                "",
                `- **OpenViking URI**：\`qlex://categories/${cat}\``,
                `- **条目数量**：${list.length}`,
                "",
            ];
            if (!list.length) {
                lines.push("_当前分类暂无活跃记忆。_", "");
            } else {
                for (const it of list.slice(0, 80)) {
                    lines.push(`## ${it.title}`);
                    lines.push(`- **URI**：\`qlex://items/${it.id}\` · **Bank**：${it.bank} · **Scope**：${it.scope}${it.project ? ` · **Project**：${it.project}` : ""} · **Confidence**：${Math.round((it.confidence ?? 0.8) * 100)}% · **ValidFrom**：${fmtIsoShort(it.validFrom)}`);
                    lines.push(`- **L0 摘要**：${it.l0}`);
                    if (it.l1 && it.l1 !== it.l0) {
                        lines.push("", it.l1);
                    }
                    lines.push("");
                }
            }
            writeAtomic(targetFile, lines.join("\n") + "\n");
        }

        // 3. Cognee + Graphiti: graph/graph.md
        const entMap = new Map(graphStore.entities.map(e => [e.id, e]));
        const topEntities = [...graphStore.entities].sort((a, b) => (b.mentions || 0) - (a.mentions || 0)).slice(0, 35);
        const activeEdges = graphStore.edges.filter(e => !e.validTo).slice(-60).reverse();
        const evolvedEdges = graphStore.edges.filter(e => Boolean(e.validTo)).slice(-30).reverse();

        const gLines = [
            "# QLEX 时序知识图谱 (Cognee + Graphiti)",
            "",
            `- **OpenViking URI**：\`qlex://graph\``,
            `- **实体数**：${graphStore.entities.length} · **活跃关系**：${stats.activeEdges} · **历史演进边**：${stats.historicalEdges}`,
            `- **更新时间**：${fmtIsoShort(Date.now())}`,
            "",
            "## 核心实体节点",
            "",
        ];
        if (!topEntities.length) {
            gLines.push("_暂无图谱实体。_", "");
        } else {
            for (const ent of topEntities) {
                gLines.push(`- \`qlex://entities/${slugify(ent.name)}\` **${ent.name}** (${ent.type}) · 提及 ${ent.mentions || 1} 次`);
            }
            gLines.push("");
        }

        gLines.push("## 当前有效关系 (Active Facts)", "");
        if (!activeEdges.length) {
            gLines.push("_暂无活跃关系边。_", "");
        } else {
            for (const e of activeEdges) {
                const sName = entMap.get(e.subjectId)?.name || e.subjectId;
                const oName = entMap.get(e.objectId)?.name || e.objectId;
                gLines.push(`- **${sName}** —\`${e.predicate}\`→ **${oName}** *(自 ${fmtIsoShort(e.validFrom)})*`);
            }
            gLines.push("");
        }

        if (evolvedEdges.length || superseded.length) {
            gLines.push("## 事实随时间演进链 (Graphiti Bi-Temporal Evolution)", "");
            for (const e of evolvedEdges) {
                const sName = entMap.get(e.subjectId)?.name || e.subjectId;
                const oName = entMap.get(e.objectId)?.name || e.objectId;
                gLines.push(`- ~~${sName} —\`${e.predicate}\`→ ${oName}~~ *(有效区间 ${fmtIsoShort(e.validFrom)} → ${fmtIsoShort(e.validTo)}，已被 \`${e.supersededBy || "新事实"}\` 替代)*`);
            }
            for (const oldItem of superseded.slice(0, 20)) {
                gLines.push(`- ~~${oldItem.l0}~~ *(失效于 ${fmtIsoShort(oldItem.validTo)}，替代项 \`qlex://items/${oldItem.supersededBy}\`)*`);
            }
            gLines.push("");
        }
        writeAtomic(p.graphMd, gLines.join("\n") + "\n");

        // 4. Hindsight Reflections: reflections/reflections.md
        const reflections = active.filter(i => i.bank === "observation" || i.bank === "mental_model");
        const rLines = [
            "# Hindsight 反思洞察与心智模型",
            "",
            `- **OpenViking URI**：\`qlex://reflections\``,
            `- **观察洞察 (Observation)**：${stats.banks.observation} · **心智模型 (Mental Model)**：${stats.banks.mental_model}`,
            "",
        ];
        if (!reflections.length) {
            rLines.push("_尚未生成反思洞察。调用 `reflect` 或执行记忆归档即可基于已有事实与经验自动合成。_", "");
        } else {
            for (const ref of reflections) {
                rLines.push(`## [${ref.bank === "mental_model" ? "心智模型" : "反思洞察"}] ${ref.title}`);
                rLines.push(`- **URI**：\`qlex://items/${ref.id}\` · **置信度**：${Math.round((ref.confidence ?? 0.85) * 100)}% · **证据数**：${(ref.evidence || []).length}`);
                rLines.push("", ref.l2 || ref.l1 || ref.l0, "");
            }
        }
        writeAtomic(p.reflectionsMd, rLines.join("\n") + "\n");

        return stats;
    }

    function syncIndexCognitiveStats(itemStore, graphStore, p = pathsOf()) {
        const stats = computeCognitiveStats(itemStore, graphStore);
        const existing = readJsonSafe(p.indexFile, {
            version: 2,
            archiveDir: p.root,
            lastRun: Date.now(),
            rawBytes: 0,
            compressedBytes: 0,
            compressionRatio: 0,
            counts: { daily: 0, weekly: 0, monthly: 0 },
            items: { daily: [], weekly: [], monthly: [] },
        });
        existing.version = 2;
        existing.archiveDir = p.root;
        existing.cognitive = stats;
        writeAtomic(p.indexFile, JSON.stringify(existing, null, 2) + "\n");
        return { index: existing, stats };
    }

    /**
     * Mem0 + Hindsight + Cognee + Graphiti: Retain atomic memory with conflict resolution
     */
    function retain(input = {}, opts = {}) {
        const p = pathsOf();
        ensureDirs(p);
        const now = parseTimestamp(input.timestamp, Date.now());
        const rawText = scrubSecrets(String(input.content || input.text || input.l2 || input.title || "")).trim();
        if (!rawText) throw new Error("retain 需要提供非空的记忆内容 (content)。");

        const source = input.source ? sanitizeSnippet(input.source, 32) : "agent";
        const originChannel = VALID_ORIGIN_CHANNELS.has(input.originChannel)
            ? input.originChannel
            : (source === "user" ? "user" : source === "system" ? "shared" : source === "import" ? "import" : "agent");
        const bank = VALID_BANKS.has(input.bank)
            ? input.bank
            : classifyBank(rawText, input.category || "", { allowReflection: originChannel !== "import" });
        const rawProject = input.project ? sanitizeSnippet(input.project, 64) : "";
        const managedProjects = resolveManagedProjectNames();
        const project = rawProject
            ? (originChannel === "import" && !isValidProjectName(rawProject) ? "" : (isValidProjectName(rawProject) ? rawProject : (originChannel === "episode" ? inferCanonicalProject(rawProject, rawText, managedProjects) : rawProject)))
            : (bank !== "mental_model" && bank !== "observation" && input.inferProject !== false ? inferCanonicalProject("", `${input.title || ""}\n${rawText}`, managedProjects) : "");
        const scope = VALID_SCOPES.has(input.scope) ? input.scope : (project ? "project" : "user");
        const agent = input.agent ? sanitizeSnippet(input.agent, 48) : "";
        const agentId = input.agentId ? sanitizeSnippet(input.agentId, 64) : agent;
        const memoryType = typeof input.memoryType === "string" && input.memoryType.trim()
            ? sanitizeSnippet(input.memoryType, 32).toLowerCase()
            : (bank === "opinion" ? "preference" : bank === "experience" ? "lesson" : bank === "observation" || bank === "mental_model" ? "insight" : "fact");
        const recordKind = input.recordKind === "rollup" || originChannel === "episode" || memoryType === "episode"
            ? "rollup"
            : "conclusion";
        const category = input.category ? sanitizeSnippet(input.category, 64) : classifyCategory(bank, rawText, project);
        const tier = VALID_TIERS.has(input.tier) ? input.tier : classifyTier(bank, category, scope, memoryType);
        const ttlDays = Number.isFinite(Number(input.ttlDays)) && Number(input.ttlDays) > 0 ? Number(input.ttlDays) : null;
        const forgetAfter = parseTimestamp(input.forgetAfter, ttlDays ? now + Math.round(ttlDays * MS_PER_DAY) : null);
        const factKey = input.factKey ? slugify(input.factKey) : "";
        const confidence = Number.isFinite(Number(input.confidence))
            ? Math.max(0.1, Math.min(1, Number(input.confidence)))
            : (bank === "opinion" ? 0.78 : bank === "observation" ? 0.85 : 0.9);
        const evidence = Array.isArray(input.evidence) ? [...new Set(input.evidence.filter(Boolean))].slice(0, 20) : [];

        const layers = buildLayeredContent({
            title: input.title,
            content: rawText,
            l0: input.l0,
            l1: input.l1,
            l2: input.l2 || rawText,
        });
        const tags = deriveProjectTopicTags({
            title: layers.title,
            content: layers.l2,
            project,
            bank,
            category,
            userTags: input.tags,
            originDevice: input.originDevice || "",
        });
        const newTokens = tokenize(`${layers.title} ${layers.l1} ${tags.join(" ")}`);

        const itemStore = opts._itemStore || loadItemStore(p);
        const graphStore = opts._graphStore || loadGraphStore(p);

        // Mem0 Conflict Resolution + cross-scope dedup + agentmemory near-duplicate advisory hints (`similarTo`)
        const candidates = itemStore.items.filter(it => {
            if (it.status !== "active") return false;
            return it.scope === scope && (it.project || "") === project;
        });

        let matched = null;
        let matchReason = "";
        let bestSim = 0;
        let bestCand = null;
        const similarCandidates = [];

        if (input.updateId) {
            matched = itemStore.items.find(it => it.id === input.updateId && (it.project || "") === project && it.status === "active") || null;
            if (matched) matchReason = "explicit_id";
        }
        if (!matched && factKey) {
            matched = itemStore.items.find(it => it.status === "active" && (it.project || "") === project && it.factKey && it.factKey === factKey) || null;
            if (matched) matchReason = "fact_key";
        }
        const exactFactKeyOnly = Boolean(factKey);
        for (const cand of candidates) {
            const candTokens = tokenize(`${cand.title} ${cand.l1} ${(cand.tags || []).join(" ")}`);
            const sim = jaccardSimilarity(newTokens, candTokens);
            if (sim >= 0.35 && (!matched || cand.id !== matched.id)) {
                similarCandidates.push({ id: cand.id, uri: `qlex://items/${cand.id}`, title: cand.title, bank: cand.bank, similarity: Number(sim.toFixed(2)) });
            }
            if (!matched && !exactFactKeyOnly && cand.originChannel !== "hermes-memory" && (cand.bank === bank || factKey)) {
                if (sim > bestSim) {
                    bestSim = sim;
                    bestCand = cand;
                }
            }
        }
        if (!matched && bestCand) {
            if (bestSim >= 0.86) {
                matched = bestCand;
                matchReason = "near_duplicate";
            } else if (bestSim >= 0.6) {
                matched = bestCand;
                matchReason = "similar";
            }
        }
        const similarTo = similarCandidates
            .filter(s => !matched || s.id !== matched.id)
            .sort((a, b) => b.similarity - a.similarity)
            .slice(0, 3);

        let operation = "ADD";
        let resultItem = null;
        let supersededId = null;

        const isSystemReflection = bank === "observation" || bank === "mental_model";
        const isDifferentBody = matched && matched.l2.trim().toLowerCase() !== layers.l2.trim().toLowerCase();
        const isExactDuplicate = matched && (
            !isDifferentBody ||
            (matchReason === "near_duplicate" && !detectSupersedeSignal(rawText) && !input.supersede)
        );

        const isSupersede = matched && !isSystemReflection && isDifferentBody && (
            Boolean(input.supersede) ||
            matchReason === "fact_key" ||
            detectSupersedeSignal(rawText) ||
            (matchReason === "similar" && bestSim >= 0.72 && Math.abs(layers.l2.length - matched.l2.length) >= 15)
        );

        if (isExactDuplicate) {
            operation = "NOOP";
            matched.hitCount = (matched.hitCount || 1) + 1;
            matched.reinforcements = (matched.reinforcements || 0) + 1;
            matched.confidence = Number(Math.min(1, (matched.confidence ?? 0.8) + 0.1 * (1 - (matched.confidence ?? 0.8))).toFixed(3));
            matched.lastSeenAt = now;
            const log = normalizeAccessLog(matched.accessLog);
            log.count += 1;
            log.lastAt = now;
            log.recent = [...log.recent, now].slice(-ACCESS_RECENT_CAP);
            matched.accessLog = log;
            if (evidence.length) matched.evidence = [...new Set([...(matched.evidence || []), ...evidence])].slice(0, 20);
            resultItem = matched;
        } else if (isSupersede) {
            operation = "SUPERSEDE";
            const newId = `mem_${randomUUID().slice(0, 10)}`;
            matched.status = "superseded";
            matched.validTo = now;
            matched.supersededBy = newId;
            matched.version = (matched.version || 1) + 1;
            matched.updatedAt = now;
            supersededId = matched.id;

            resultItem = {
                id: newId,
                uri: `qlex://items/${newId}`,
                recordKind,
                bank,
                tier,
                memoryType,
                originChannel,
                scope,
                project,
                agent,
                agentId,
                source,
                originDevice: input.originDevice ? sanitizeSnippet(input.originDevice, 64) : (matched?.originDevice || ""),
                category,
                factKey: factKey || matched.factKey || "",
                tags: deriveProjectTopicTags({
                    title: layers.title,
                    content: layers.l2,
                    project,
                    bank,
                    category,
                    userTags: [...(matched.tags || []), ...tags],
                    originDevice: input.originDevice || matched?.originDevice || "",
                }),
                title: layers.title,
                l0: layers.l0,
                l1: layers.l1,
                l2: layers.l2,
                confidence,
                reinforcements: 0,
                accessLog: { count: 1, lastAt: now, recent: [now] },
                forgetAfter,
                status: "active",
                version: (matched.version || 1) + 1,
                hitCount: 1,
                validFrom: parseTimestamp(input.validFrom, now),
                validTo: null,
                recordedAt: now,
                updatedAt: now,
                lastSeenAt: now,
                supersedes: matched.id,
                supersededBy: null,
                evidence: [...new Set([...evidence, matched.id])].slice(0, 20),
                evidenceVersion: input.evidenceVersion || undefined,
                sourceMemoryIds: Array.isArray(input.sourceMemoryIds) ? input.sourceMemoryIds : undefined,
                sourceLessonIds: Array.isArray(input.sourceLessonIds) ? input.sourceLessonIds : undefined,
                sourceRollupIds: Array.isArray(input.sourceRollupIds) ? [...new Set(input.sourceRollupIds.filter(Boolean))].slice(0, 20) : undefined,
                revisions: [],
                explicitTriples: input.triples,
            };
            itemStore.items.push(resultItem);
        } else if (matched) {
            operation = "UPDATE";
            matched.revisions ||= [];
            matched.revisions.push({
                version: matched.version || 1,
                title: matched.title,
                l0: matched.l0,
                l1: matched.l1,
                updatedAt: matched.updatedAt,
            });
            if (matched.revisions.length > 10) matched.revisions = matched.revisions.slice(-10);
            matched.recordKind = recordKind;
            matched.title = layers.title;
            matched.l0 = layers.l0;
            matched.l1 = layers.l1;
            matched.l2 = isSystemReflection || layers.l2.length >= matched.l2.length
                ? layers.l2
                : `${matched.l2}\n\n[补充 ${fmtIsoShort(now)}]\n${layers.l2}`.slice(0, 12000);
            matched.tier = tier;
            matched.memoryType = matched.memoryType || memoryType;
            matched.originChannel = matched.originChannel || originChannel;
            if (forgetAfter !== null) matched.forgetAfter = forgetAfter;
            matched.tags = deriveProjectTopicTags({
                title: matched.title,
                content: matched.l2,
                project: project || matched.project || "",
                bank: matched.bank,
                category: matched.category,
                userTags: [...(matched.tags || []), ...tags],
                originDevice: matched.originDevice || "",
            });
            matched.evidence = [...new Set([...(matched.evidence || []), ...evidence])].slice(0, 20);
            if (input.evidenceVersion) matched.evidenceVersion = input.evidenceVersion;
            if (Array.isArray(input.sourceMemoryIds)) matched.sourceMemoryIds = input.sourceMemoryIds;
            if (Array.isArray(input.sourceLessonIds)) matched.sourceLessonIds = input.sourceLessonIds;
            if (Array.isArray(input.sourceRollupIds)) {
                matched.sourceRollupIds = [...new Set([...(matched.sourceRollupIds || []), ...input.sourceRollupIds.filter(Boolean)])].slice(0, 20);
            }
            matched.reinforcements = (matched.reinforcements || 0) + 1;
            matched.confidence = Number(Math.min(1, Math.max(matched.confidence || 0.7, confidence) + 0.05 * (1 - Math.max(matched.confidence || 0.7, confidence))).toFixed(3));
            matched.version = (matched.version || 1) + 1;
            matched.updatedAt = now;
            matched.lastSeenAt = now;
            matched.explicitTriples = input.triples;
            resultItem = matched;
        } else {
            operation = "ADD";
            const newId = `mem_${randomUUID().slice(0, 10)}`;
            resultItem = {
                id: newId,
                uri: `qlex://items/${newId}`,
                recordKind,
                bank,
                tier,
                memoryType,
                originChannel,
                scope,
                project,
                agent,
                agentId,
                source,
                originDevice: input.originDevice ? sanitizeSnippet(input.originDevice, 64) : (matched?.originDevice || ""),
                category,
                factKey,
                tags,
                title: layers.title,
                l0: layers.l0,
                l1: layers.l1,
                l2: layers.l2,
                confidence,
                reinforcements: 0,
                accessLog: { count: 1, lastAt: now, recent: [now] },
                forgetAfter,
                status: "active",
                version: 1,
                hitCount: 1,
                validFrom: parseTimestamp(input.validFrom, now),
                validTo: null,
                recordedAt: now,
                updatedAt: now,
                lastSeenAt: now,
                supersedes: null,
                supersededBy: null,
                evidence,
                evidenceVersion: input.evidenceVersion || undefined,
                sourceMemoryIds: Array.isArray(input.sourceMemoryIds) ? input.sourceMemoryIds : undefined,
                sourceLessonIds: Array.isArray(input.sourceLessonIds) ? input.sourceLessonIds : undefined,
                sourceRollupIds: Array.isArray(input.sourceRollupIds) ? [...new Set(input.sourceRollupIds.filter(Boolean))].slice(0, 20) : undefined,
                revisions: [],
                explicitTriples: input.triples,
            };
            itemStore.items.push(resultItem);
        }

        // Update Cognee + Graphiti Knowledge Graph (skip graph edge extraction for synthesized system reflections to avoid self-referential loops)
        let graphDelta = { entitiesAdded: 0, edgesAdded: 0, edgesSuperseded: 0 };
        if (!isSystemReflection) {
            const extracted = extractEntitiesAndTriples(resultItem);
            graphDelta = applyGraphUpdates(graphStore, resultItem, extracted, now);
        }
        delete resultItem.explicitTriples;

        if (!opts._deferPersist) {
            const vecStore = loadVectorStore(p);
            if (upsertItemVectorSync(vecStore, resultItem)) {
                saveVectorStore(vecStore, p);
            }
            saveItemStore(itemStore, p);
            saveGraphStore(graphStore, p);
            materializeViews(itemStore, graphStore, p);
            syncIndexCognitiveStats(itemStore, graphStore, p);
        }

        return {
            operation,
            item: structuredClone(resultItem),
            supersededId,
            similarTo,
            graphDelta,
        };
    }

    /**
     * Mem0 Soft/Hard Delete
     */
    function forget(id, { reason = "", hard = false, project } = {}) {
        const p = pathsOf();
        const itemStore = loadItemStore(p);
        const graphStore = loadGraphStore(p);
        const idx = itemStore.items.findIndex(it => it.id === id && visible(it, { project, includeHistory: true }));
        if (idx === -1) throw new Error(`未找到记忆条目：${id}`);
        const now = Date.now();
        if (hard) {
            itemStore.items.splice(idx, 1);
        } else {
            itemStore.items[idx].status = "deleted";
            itemStore.items[idx].validTo = now;
            itemStore.items[idx].updatedAt = now;
            itemStore.items[idx].deleteReason = sanitizeSnippet(reason, 120);
        }
        // Invalidate edges whose sole evidence was this memory
        for (const edge of graphStore.edges) {
            if (!edge.validTo && Array.isArray(edge.evidence) && edge.evidence.length === 1 && edge.evidence[0] === id) {
                edge.validTo = now;
            }
        }
        saveItemStore(itemStore, p);
        saveGraphStore(graphStore, p);
        const stats = materializeViews(itemStore, graphStore, p);
        syncIndexCognitiveStats(itemStore, graphStore, p);
        return { id, status: hard ? "hard_deleted" : "deleted", stats };
    }

    /**
     * Save or Reinforce Procedural Lesson (agentmemory-inspired diminishing-returns confidence)
     */
    function saveLesson(input = {}) {
        const trigger = sanitizeSnippet(input.trigger || input.problem || "", 240);
        const solution = scrubSecrets(String(input.solution || input.content || "")).trim();
        const combined = trigger && solution && !solution.includes(trigger)
            ? `场景/问题：${trigger}\n解决方案：${solution}`
            : (solution || trigger);
        if (!combined) throw new Error("saveLesson 需要提供 solution 或 content。");
        return retain({
            ...input,
            title: input.title || sanitizeSnippet(trigger || solution, 64),
            content: combined,
            bank: "experience",
            tier: "procedural",
            memoryType: "lesson",
            category: "experiences",
            originChannel: input.originChannel || "agent",
            confidence: input.confidence ?? 0.85,
            sourceMemoryIds: Array.isArray(input.sourceMemoryIds) ? input.sourceMemoryIds : undefined,
        });
    }

    /**
     * Hindsight Hybrid Recall v3.5:
     *  - Conclusion-first isolation: default targetLayer = "conclusion" (raw rollups stay out unless explicitly requested)
     *  - 4-Way Reciprocal Rank Fusion: Okapi BM25 + Multilingual Vector Cosine + Hub-Penalized 2-Hop Graph BFS + Ebbinghaus
     *  - Minimum relevance threshold (`minScore` & per-arm `minScores`: `{ final, semantic, keyword }`) to drop off-topic noise
     *  - Post-recall near-duplicate pruning (`dedup`)
     *  - Default token budget ceiling (`depth: low|mid|high`, default 2048t, max 4096t) + `expandIds` drill-down
     */
    // All scoped paths use the same project, tombstone, TTL and time rules.
    function visible(item, { project, asOf, includeHistory, includeSuperseded, scope } = {}) {
        if (!item || item.status === "deleted") return false;
        if (project && (item.project || "").toLowerCase() !== String(project).trim().toLowerCase()) return false;
        if (scope && item.scope !== scope) return false;
        const at = parseTimestamp(asOf, null);
        if (item.forgetAfter && item.forgetAfter <= (at || Date.now())) return false;
        if (at) return (item.validFrom || item.recordedAt || 0) <= at && (!item.validTo || item.validTo > at);
        return Boolean(includeHistory || includeSuperseded || ((!item.status || item.status === "active") && !item.validTo));
    }

    function visibleGraph(graph, items, opts) {
        const ids = new Set(items.filter(it => visible(it, opts)).map(it => it.id));
        const mentions = new Map();
        const edges = [];
        for (const edge of graph.edges) {
            const evidence = (edge.evidence || edge.evidenceIds || []).filter(id => ids.has(id));
            if (!evidence.length) continue;
            edges.push({ ...edge, evidence });
            for (const key of [edge.subjectId, edge.objectId]) mentions.set(key, (mentions.get(key) || 0) + evidence.length);
        }
        const entities = graph.entities.filter(e => mentions.has(e.id))
            .map(e => ({ ...e, mentions: mentions.get(e.id) }));
        return { edges, entities };
    }

    function projectLevel(item, level) {
        if (level === "L2") return item;
        const { id, uri, title, l0, recordKind, bank, project, scope, status, l1, tags } = item;
        return { id, uri, title, l0, recordKind, bank, project, scope, status,
            ...(level === "L1" ? { l1, tags } : {}) };
    }

    function recall(query = "", opts = {}) {
        const p = pathsOf();
        const itemStore = loadItemStore(p);
        const graphStore = visibleGraph(loadGraphStore(p), itemStore.items, opts);
        const rollupStore = loadRollupStore(p);
        const vectorStore = loadVectorStore(p);
        const now = Date.now();
        const level = VALID_LEVELS.has(String(opts.level || "").toUpperCase()) ? String(opts.level).toUpperCase() : "L1";
        const format = VALID_FORMATS.has(String(opts.format || "").toLowerCase()) ? String(opts.format).toLowerCase() : "full";
        const depthKey = String(opts.depth || opts.recallDepth || opts.recallBudget || "mid").toLowerCase();
        const depthPreset = RECALL_DEPTH_PRESETS[depthKey] || RECALL_DEPTH_PRESETS.mid;

        const rawLayer = String(opts.targetLayer || opts.layer || "").toLowerCase();
        const targetLayer = VALID_LAYERS.has(rawLayer)
            ? rawLayer
            : (opts.includeRollups ? "all" : "conclusion");
        const includeRollups = Boolean(opts.includeRollups) || targetLayer === "rollup" || targetLayer === "all";

        const limit = Math.max(1, Math.min(50, Number(opts.limit) || depthPreset.limit));
        const rawBudget = opts.tokenBudget ?? opts.token_budget;
        let tokenBudget;
        if (opts.unlimited === true || Number(rawBudget) === -1) {
            tokenBudget = 0;
        } else if (rawBudget !== undefined && Number.isFinite(Number(rawBudget)) && Number(rawBudget) > 0) {
            tokenBudget = Math.max(80, Math.min(8192, Math.floor(Number(rawBudget))));
        } else {
            tokenBudget = Math.min(MAX_RECALL_BUDGET, depthPreset.tokenBudget || DEFAULT_RECALL_BUDGET);
        }

        const asOfTs = parseTimestamp(opts.asOf, null);
        const filterBank = opts.bank && VALID_BANKS.has(opts.bank) ? opts.bank : null;
        const filterTier = opts.tier && VALID_TIERS.has(opts.tier) ? opts.tier : null;
        const filterScope = opts.scope && VALID_SCOPES.has(opts.scope) ? opts.scope : null;
        const filterProject = opts.project ? String(opts.project).trim().toLowerCase() : null;
        const filterCategory = opts.category ? String(opts.category).trim().toLowerCase() : null;
        const filterAgentId = opts.agentId ? String(opts.agentId).trim().toLowerCase() : null;
        const filterTag = opts.tag ? String(opts.tag).trim().toLowerCase() : null;

        // Direct ID expansion mode (`expandIds`, supports both main conclusions & raw rollups!)
        const rawExpand = opts.expandIds;
        const expandList = Array.isArray(rawExpand)
            ? rawExpand.map(x => String(x || "").trim()).filter(Boolean).slice(0, 100)
            : typeof rawExpand === "string" && rawExpand.trim()
                ? rawExpand.split(/[\s,]+/).map(x => x.trim()).filter(Boolean).slice(0, 100)
                : [];
        if (expandList.length) {
            const expandLevel = opts.level ? level : "L2";
            const wantSet = new Set(expandList.map(id => id.replace(/^qlex:\/\/(?:items|rollups)\//i, "")));
            const allExpandable = [
                ...itemStore.items.filter(it => it.status !== "deleted"),
                ...(rollupStore.rollups || []).map(r => ({ ...r, recordKind: "rollup" })),
            ];
            const matchedExpanded = allExpandable
                .filter(it => wantSet.has(it.id) && visible(it, opts))
                .filter(it => !filterProject || (it.project || "").toLowerCase() === filterProject)
                .filter(it => !filterAgentId || (it.agentId || it.agent || "").toLowerCase() === filterAgentId)
                .slice(0, 20);
            const expandedResults = matchedExpanded.map(item => {
                const ret = computeRetention(item, now);
                const rk = resolveRecordKind(item);
                return {
                    id: item.id,
                    uri: rk === "rollup" ? `qlex://rollups/${item.id}` : `qlex://items/${item.id}`,
                    recordKind: rk,
                    score: 1,
                    relevance: 1,
                    bank: item.bank,
                    tier: item.tier || classifyTier(item.bank, item.category, item.scope, item.memoryType),
                    layer: rk === "rollup" ? "rollup" : resolveMemoryLayer(item),
                    memoryType: item.memoryType || "fact",
                    originChannel: item.originChannel || "agent",
                    scope: item.scope,
                    project: item.project || "",
                    category: item.category,
                    status: item.status,
                    confidence: item.confidence,
                    retentionScore: ret.retentionScore,
                    temperature: ret.temperature,
                    validFrom: item.validFrom,
                    validTo: item.validTo,
                    supersededBy: item.supersededBy,
                    title: item.title,
                    l0: item.l0,
                    l1: item.l1,
                    l2: item.l2,
                    tags: item.tags || [],
                    version: item.version || 1,
                    evidence: item.evidence || [],
                    sourceRollupIds: item.sourceRollupIds || [],
                    revisions: item.revisions || [],
                    supersedes: item.supersedes,
                };
            }).map(item => projectLevel(item, expandLevel));
            return {
                query: "",
                level: expandLevel,
                format,
                targetLayer,
                depth: depthKey,
                include_rollups: includeRollups,
                conclusion_first: true,
                asOf: null,
                min_score: 0,
                filtered_by_threshold: 0,
                pruned_duplicates: 0,
                embedding_model: vectorStore.model || BUILTIN_EMBEDDING_MODEL,
                totalMatched: expandedResults.length,
                matched_count: expandedResults.length,
                tokens_used: expandedResults.reduce((s, r) => s + estimateTokens(r), 0),
                token_budget: tokenBudget || null,
                excluded_by_budget: 0,
                excluded_results: [],
                truncated: expandList.length > 20,
                results: expandedResults,
                graphContext: [],
            };
        }

        const qClean = String(query || "").trim();
        const qLower = qClean.toLowerCase();
        const rawQTokens = tokenize(qClean);
        const qTokens = expandQueryTokens(rawQTokens);
        const qTokenSet = new Set(qTokens);

        // Structured per-stage + final relevance thresholds (Hindsight recall_min_scores)
        const minScoresObj = opts.minScores && typeof opts.minScores === "object" ? opts.minScores : {};
        const explicitFinalFloor = minScoresObj.final ?? minScoresObj.reranker ?? opts.minScore ?? opts.min_score;
        const minFinalScore = qClean
            ? (explicitFinalFloor !== undefined && Number.isFinite(Number(explicitFinalFloor))
                ? Math.max(0, Math.min(1, Number(explicitFinalFloor)))
                : depthPreset.minScore ?? DEFAULT_MIN_RELEVANCE)
            : 0;
        const minSemanticFloor = minScoresObj.semantic !== undefined && Number.isFinite(Number(minScoresObj.semantic))
            ? Math.max(0, Math.min(1, Number(minScoresObj.semantic)))
            : null;
        const minKeywordFloor = minScoresObj.keyword !== undefined && Number.isFinite(Number(minScoresObj.keyword))
            ? Math.max(0, Math.min(1, Number(minScoresObj.keyword)))
            : null;

        // Stream 3: Hub-Penalized Bounded 2-Hop Graph BFS
        const adjacency = new Map();
        const validEdges = [];
        const entityDegree = new Map();
        for (const edge of graphStore.edges) {
            const edgeValidAtTime = asOfTs
                ? (edge.validFrom <= asOfTs && (!edge.validTo || edge.validTo > asOfTs))
                : !edge.validTo;
            if (!edgeValidAtTime && !opts.includeSuperseded) continue;
            validEdges.push(edge);
            entityDegree.set(edge.subjectId, (entityDegree.get(edge.subjectId) || 0) + 1);
            entityDegree.set(edge.objectId, (entityDegree.get(edge.objectId) || 0) + 1);
            if (!adjacency.has(edge.subjectId)) adjacency.set(edge.subjectId, []);
            if (!adjacency.has(edge.objectId)) adjacency.set(edge.objectId, []);
            adjacency.get(edge.subjectId).push({ neighbor: edge.objectId, edge });
            adjacency.get(edge.objectId).push({ neighbor: edge.subjectId, edge });
        }
        for (const list of adjacency.values()) {
            list.sort((a, b) => (b.edge.confidence || 0.8) - (a.edge.confidence || 0.8) || (b.edge.lastConfirmedAt || 0) - (a.edge.lastConfirmedAt || 0));
        }

        const hubWeightOf = (entId) => {
            const deg = entityDegree.get(entId) || 1;
            const idfLike = 1 / Math.log2(2 + deg);
            const genericPenalty = GENERIC_GRAPH_HUBS.has(String(entId || "").toLowerCase()) ? 0.12 : 1.0;
            return idfLike * genericPenalty;
        };

        const seedEntities = [];
        for (const ent of graphStore.entities) {
            if (!qLower) continue;
            if (GENERIC_GRAPH_HUBS.has(String(ent.id || "").toLowerCase())) continue;
            const nameLower = ent.name.toLowerCase();
            if (nameLower.length < 2) continue;
            const exact = qLower === nameLower || qTokenSet.has(nameLower);
            const partial = !exact && nameLower.length >= 3 && (qLower.includes(nameLower) || (qLower.length >= 3 && nameLower.includes(qLower)));
            if (exact || partial) {
                seedEntities.push({ ent, priority: exact ? 2 : 1 });
            }
        }
        seedEntities.sort((a, b) => b.priority - a.priority || (b.ent.mentions || 0) - (a.ent.mentions || 0) || a.ent.name.localeCompare(b.ent.name));
        const seedIds = new Set(seedEntities.slice(0, 20).map(s => s.ent.id));

        const graphScoreMap = new Map();
        const relatedEdges = [];
        const seenEdges = new Set();
        const visitedNodes = new Set(seedIds);
        const hop1Nodes = new Set();

        for (const nid of seedIds) {
            const seedHubW = hubWeightOf(nid);
            for (const { neighbor, edge } of adjacency.get(nid) || []) {
                if (!seenEdges.has(edge.id)) {
                    seenEdges.add(edge.id);
                    relatedEdges.push(edge);
                }
                const edgeHubW = Math.min(seedHubW, hubWeightOf(neighbor));
                const contrib = (edge.confidence || 0.85) * Math.max(0.08, edgeHubW * 2.2);
                for (const evId of edge.evidence || []) {
                    graphScoreMap.set(evId, (graphScoreMap.get(evId) || 0) + contrib);
                }
                if (!visitedNodes.has(neighbor) && visitedNodes.size < 400 && !GENERIC_GRAPH_HUBS.has(String(neighbor || "").toLowerCase())) {
                    visitedNodes.add(neighbor);
                    hop1Nodes.add(neighbor);
                }
            }
        }
        let examinedHop2 = 0;
        for (const nid of hop1Nodes) {
            if (examinedHop2 >= 400) break;
            const h1W = hubWeightOf(nid);
            for (const { neighbor, edge } of adjacency.get(nid) || []) {
                examinedHop2++;
                if (examinedHop2 > 400) break;
                const edgeHubW = Math.min(h1W, hubWeightOf(neighbor));
                const contrib = 0.35 * (edge.confidence || 0.8) * Math.max(0.04, edgeHubW * 1.8);
                for (const evId of edge.evidence || []) {
                    graphScoreMap.set(evId, (graphScoreMap.get(evId) || 0) + contrib);
                }
            }
        }

        // Pre-index candidate filter (Conclusion Layer vs Raw Rollup separation!)
        const rawPool = [];
        for (const it of itemStore.items) {
            rawPool.push(it);
        }
        if (includeRollups && Array.isArray(rollupStore.rollups)) {
            const mainIds = new Set(itemStore.items.map(i => i.id));
            for (const r of rollupStore.rollups) {
                if (!r || !r.id || mainIds.has(r.id)) continue;
                rawPool.push({ ...r, recordKind: "rollup" });
            }
        }

        const candidates = rawPool.filter(it => {
            if (!visible(it, opts)) return false;
            const rk = resolveRecordKind(it);
            if (targetLayer === "conclusion" && rk !== "conclusion") return false;
            if (targetLayer === "rollup" && rk !== "rollup") return false;
            if (targetLayer === "memory" && (rk !== "conclusion" || resolveMemoryLayer(it) !== "memory")) return false;
            if (targetLayer === "observation" && (rk !== "conclusion" || resolveMemoryLayer(it) !== "observation")) return false;
            if (targetLayer === "lesson" && (rk !== "conclusion" || resolveMemoryLayer(it) !== "lesson")) return false;

            if (filterBank && it.bank !== filterBank) return false;
            if (filterTier && (it.tier || classifyTier(it.bank, it.category, it.scope, it.memoryType)) !== filterTier) return false;
            if (filterScope && it.scope !== filterScope) return false;
            if (filterProject && (it.project || "").toLowerCase() !== filterProject) return false;
            if (filterCategory && (it.category || "").toLowerCase() !== filterCategory) return false;
            if (filterAgentId && (it.agentId || it.agent || "").toLowerCase() !== filterAgentId) return false;
            if (filterTag && !(it.tags || []).some(t => String(t).toLowerCase() === filterTag)) return false;
            return true;
        });

        // Stream 1: Field-Weighted Okapi BM25 (k1 = 1.5, b = 0.75)
        const df = new Map();
        const docTfMap = new Map();
        const docLenMap = new Map();
        const docTokenCache = new Map();
        let totalDocLen = 0;

        for (const it of candidates) {
            const tf = new Map();
            const addField = (text, weight) => {
                for (const t of tokenize(text)) {
                    tf.set(t, (tf.get(t) || 0) + weight);
                }
            };
            addField(it.title, 3.0);
            addField(`${(it.tags || []).join(" ")} ${it.project || ""}`, 2.2);
            addField(`${it.l0} ${it.l1}`, 1.5);
            addField(it.l2, 1.0);

            let dl = 0;
            for (const [t, w] of tf.entries()) {
                dl += w;
                df.set(t, (df.get(t) || 0) + 1);
            }
            docTfMap.set(it.id, tf);
            docLenMap.set(it.id, dl);
            docTokenCache.set(it.id, tokenize(`${it.title} ${it.l1}`));
            totalDocLen += dl;
        }
        const N = Math.max(1, candidates.length);
        const avgDl = Math.max(1, totalDocLen / N);
        const K1 = 1.5;
        const B = 0.75;

        // Stream 2: Multilingual Dense Vector Cosine (external configured vector OR builtin multilingual vector)
        const storedModel = vectorStore.model || BUILTIN_EMBEDDING_MODEL;
        const isBuiltinStore = storedModel === BUILTIN_EMBEDDING_MODEL;
        let queryVec = opts.queryVector instanceof Float32Array && opts.queryVector.length
            ? opts.queryVector
            : null;
        if (!queryVec && qClean && isBuiltinStore) {
            queryVec = computeLocalMultilingualVector(qClean);
        }
        const vecEntryFloor = minSemanticFloor !== null
            ? minSemanticFloor
            : (isBuiltinStore ? 0.34 : 0.32);

        const bm25List = [];
        const vecList = [];
        const graphList = [];
        const retList = [];
        const retMetaMap = new Map();
        const exactBonusMap = new Map();
        const bm25NormMap = new Map();
        const coverageMap = new Map();
        const vecSimMap = new Map();
        const graphNormMap = new Map();

        const rawQSet = new Set(rawQTokens);
        const uniqueRawCount = Math.max(1, rawQSet.size);

        for (const it of candidates) {
            const ret = computeRetention(it, now);
            retMetaMap.set(it.id, ret);
            retList.push({
                id: it.id,
                score: ret.retentionScore * (it.bank === "mental_model" ? 1.18 : it.bank === "observation" ? 1.12 : it.bank === "opinion" ? 1.08 : 1.0),
            });

            const gScore = graphScoreMap.get(it.id) || 0;
            const gNorm = gScore > 0 ? gScore / (gScore + 1.4) : 0;
            graphNormMap.set(it.id, gNorm);
            if (gScore > 0 && gNorm >= 0.12) {
                graphList.push({ id: it.id, score: gScore });
            }

            if (!qClean) {
                bm25List.push({ id: it.id, score: 1.0 });
                bm25NormMap.set(it.id, 1.0);
                coverageMap.set(it.id, 1.0);
                continue;
            }

            // BM25 + query coverage
            const tf = docTfMap.get(it.id);
            const dl = docLenMap.get(it.id) || 1;
            let bm25 = 0;
            let rawMatched = 0;
            let synMatched = 0;
            for (const qt of qTokenSet) {
                const f = tf.get(qt) || 0;
                if (f <= 0) continue;
                const docFreq = df.get(qt) || 0;
                const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
                const isRaw = rawQSet.has(qt);
                if (isRaw) rawMatched++;
                else synMatched++;
                const rawBoost = isRaw ? 1.0 : 0.72;
                bm25 += rawBoost * idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + B * (dl / avgDl))));
            }
            const queryCoverage = Math.min(1, (rawMatched + synMatched * 0.75) / uniqueRawCount);
            coverageMap.set(it.id, queryCoverage);

            const hay = `${it.title} ${(it.tags || []).join(" ")} ${it.l0} ${it.l1} ${it.l2}`.toLowerCase();
            let exactBonus = 0;
            if (qLower.length >= 2 && hay.includes(qLower)) exactBonus += 0.045;
            if (qLower.length >= 2 && it.title.toLowerCase().includes(qLower)) exactBonus += 0.035;
            if (it.project && qLower.includes(it.project.toLowerCase())) exactBonus += 0.02;
            if (exactBonus > 0) exactBonusMap.set(it.id, exactBonus);

            const bm25Norm = bm25 > 0 ? bm25 / (bm25 + 2.8) : 0;
            bm25NormMap.set(it.id, bm25Norm);
            if (bm25 > 0 || exactBonus > 0) {
                bm25List.push({ id: it.id, score: bm25 + exactBonus * 40 });
            }

            // Multilingual Vector Cosine
            if (queryVec && queryVec.length > 0) {
                let itemVec = null;
                const rec = vectorStore.vectors?.[it.id];
                if (rec && rec.vec) {
                    const decoded = decodeFloat32Base64(rec.vec);
                    if (decoded && decoded.length === queryVec.length) itemVec = decoded;
                }
                if (!itemVec && isBuiltinStore) {
                    itemVec = computeLocalMultilingualVector(buildEmbeddingText(it), queryVec.length);
                }
                if (itemVec && itemVec.length === queryVec.length) {
                    const sim = Math.max(0, cosineSimilarity(queryVec, itemVec));
                    vecSimMap.set(it.id, sim);
                    if (sim >= vecEntryFloor) {
                        vecList.push({ id: it.id, score: sim });
                    }
                }
            }
        }

        // 4-Way Reciprocal Rank Fusion (RRF, k = 60) — never degenerates to vector-only!
        const RRF_K = 60;
        bm25List.sort((a, b) => b.score - a.score);
        vecList.sort((a, b) => b.score - a.score);
        graphList.sort((a, b) => b.score - a.score);
        retList.sort((a, b) => b.score - a.score);

        const bm25Rank = new Map(bm25List.map((x, i) => [x.id, i + 1]));
        const vecRank = new Map(vecList.map((x, i) => [x.id, i + 1]));
        const graphRank = new Map(graphList.map((x, i) => [x.id, i + 1]));
        const retRank = new Map(retList.map((x, i) => [x.id, i + 1]));

        const scored = [];
        let filteredByThreshold = 0;

        for (const it of candidates) {
            const rb = bm25Rank.get(it.id);
            const rv = vecRank.get(it.id);
            const rg = graphRank.get(it.id);
            const rr = retRank.get(it.id) || candidates.length;

            const bm25Norm = bm25NormMap.get(it.id) || 0;
            const coverage = coverageMap.get(it.id) || 0;
            const vecSim = vecSimMap.get(it.id) ?? null;
            const gNorm = graphNormMap.get(it.id) || 0;
            const exactBonus = exactBonusMap.get(it.id) || 0;
            const rk = resolveRecordKind(it);

            if (qClean && !rb && !rv && !rg) continue;

            // Compute calibrated normalized relevance (0..1) — pure relevance only (priority boost stays in RRF!)
            const exactNorm = Math.min(1, exactBonus * 12);
            const lexicalRel = Math.max(exactNorm, bm25Norm * (0.45 + 0.55 * coverage));
            const semanticRel = vecSim !== null
                ? (isBuiltinStore ? Math.max(0, (vecSim - 0.14) / 0.86) : vecSim)
                : 0;
            const graphRel = gNorm * 0.72;
            const multiArmBonus =
                (rb && rv ? 0.10 : 0) +
                (rb && rg ? 0.05 : 0) +
                (rv && rg ? 0.05 : 0);
            const relevance = qClean
                ? Number(Math.min(1, Math.max(lexicalRel, semanticRel, graphRel) + multiArmBonus).toFixed(3))
                : 1;

            // Enforce per-stage floors (per Hindsight official README: reject missing/below floored stage!)
            if (qClean) {
                if (minSemanticFloor !== null && (vecSim === null || vecSim < minSemanticFloor)) {
                    filteredByThreshold++;
                    continue;
                }
                if (minKeywordFloor !== null && lexicalRel < minKeywordFloor) {
                    filteredByThreshold++;
                    continue;
                }
                if (relevance < minFinalScore) {
                    filteredByThreshold++;
                    continue;
                }
            }

            // Conclusion-first priority boost in 4-way RRF
            const rrfRaw =
                (rb ? 1.0 / (RRF_K + rb) : 0) +
                (rv ? 1.2 / (RRF_K + rv) : 0) +
                (rg ? 0.65 / (RRF_K + rg) : 0) +
                (0.35 / (RRF_K + rr)) +
                exactBonus;
            const kindBoost = rk === "conclusion"
                ? (it.bank === "mental_model" || it.bank === "observation" ? 1.42 : 1.35)
                : 0.80;

            scored.push({
                item: it,
                recordKind: rk,
                score: Number((rrfRaw * kindBoost * 100).toFixed(3)),
                relevance,
                scores: {
                    bm25: Number(lexicalRel.toFixed(3)),
                    semantic: vecSim !== null ? Number(vecSim.toFixed(3)) : null,
                    graph: Number(graphRel.toFixed(3)),
                    retention: Number((retMetaMap.get(it.id)?.retentionScore || 0).toFixed(3)),
                    final: relevance,
                },
                streams: { bm25Rank: rb || null, vectorRank: rv || null, graphRank: rg || null, retentionRank: rr },
            });
        }

        scored.sort((a, b) => b.score - a.score || b.relevance - a.relevance || (b.item.updatedAt || 0) - (a.item.updatedAt || 0));

        // Post-recall near-duplicate pruning (keep higher-ranked/conclusion item, drop redundant near-duplicates)
        const deduped = [];
        let prunedDuplicates = 0;
        if (opts.dedup === false) {
            deduped.push(...scored);
        } else {
            for (const cand of scored) {
                const cToks = docTokenCache.get(cand.item.id) || [];
                const isDup = deduped.some(kept => {
                    const kToks = docTokenCache.get(kept.item.id) || [];
                    return jaccardSimilarity(cToks, kToks) >= 0.78;
                });
                if (isDup) {
                    prunedDuplicates++;
                    continue;
                }
                deduped.push(cand);
            }
        }

        // Build formatted entries & apply rank-preserving tokenBudget packing
        const rankedTop = deduped.slice(0, limit);
        const packedResults = [];
        const excludedResults = [];
        let tokensUsed = 0;
        let truncated = false;
        let minimumBudget = null;

        const formatResult = ({ item, recordKind, score, relevance, scores, streams }, clipLen = 0) => {
            const ret = retMetaMap.get(item.id) || computeRetention(item, now);
            const base = {
                id: item.id,
                uri: recordKind === "rollup" ? `qlex://rollups/${item.id}` : `qlex://items/${item.id}`,
                recordKind,
                score,
                relevance,
                scores,
                bank: item.bank,
                tier: item.tier || classifyTier(item.bank, item.category, item.scope, item.memoryType),
                layer: recordKind === "rollup" ? "rollup" : resolveMemoryLayer(item),
                memoryType: item.memoryType || "fact",
                originChannel: item.originChannel || "agent",
                source: item.source || "",
                originDevice: item.originDevice || "",
                scope: item.scope,
                project: item.project || "",
                category: item.category,
                status: item.status,
                confidence: item.confidence,
                retentionScore: ret.retentionScore,
                temperature: ret.temperature,
                accessCount: ret.accessCount,
                validFrom: item.validFrom,
                validTo: item.validTo,
                supersededBy: item.supersededBy,
                title: item.title,
                l0: clipLen ? `${item.l0.slice(0, clipLen)}…` : item.l0,
                streams,
                ...(clipLen ? { content_truncated: true } : {}),
            };
            if (level === "L0") return base;
            if (level === "L1") {
                const l1Text = clipLen ? `${(item.l1 || item.l0).slice(0, clipLen)}…` : item.l1;
                return { ...base, l1: l1Text, tags: item.tags || [], version: item.version || 1 };
            }
            const l2Text = clipLen ? `${(item.l2 || item.l1 || item.l0).slice(0, clipLen)}…` : item.l2;
            return {
                ...base,
                l1: clipLen ? `${(item.l1 || item.l0).slice(0, Math.min(clipLen, 180))}…` : item.l1,
                l2: l2Text,
                tags: item.tags || [],
                version: item.version || 1,
                evidence: item.evidence || [],
                sourceRollupIds: item.sourceRollupIds || [],
                revisions: item.revisions || [],
                supersedes: item.supersedes,
            };
        };

        for (let i = 0; i < rankedTop.length; i++) {
            const entry = formatResult(rankedTop[i]);
            const cost = estimateTokens(entry);
            if (!tokenBudget || tokensUsed + cost <= tokenBudget) {
                packedResults.push(entry);
                tokensUsed += cost;
                continue;
            }
            const remaining = tokenBudget - tokensUsed;
            const clipped = formatResult(rankedTop[i], 90);
            const clippedCost = estimateTokens(clipped);
            if (clippedCost <= remaining) {
                packedResults.push(clipped);
                tokensUsed += clippedCost;
                truncated = true;
                continue;
            }
            if (i === 0 && minimumBudget === null) {
                minimumBudget = clippedCost;
            }
            truncated = true;
            if (excludedResults.length < 10) {
                excludedResults.push({
                    id: rankedTop[i].item.id,
                    uri: rankedTop[i].recordKind === "rollup" ? `qlex://rollups/${rankedTop[i].item.id}` : `qlex://items/${rankedTop[i].item.id}`,
                    recordKind: rankedTop[i].recordKind,
                    title: rankedTop[i].item.title,
                    score: rankedTop[i].score,
                    relevance: rankedTop[i].relevance,
                });
            }
        }

        // Spaced-repetition access strengthening on top matched main-store conclusions
        if (qClean && packedResults.length && opts.trackAccess === true) {
            const hitIds = new Set(packedResults.filter(r => r.recordKind === "conclusion").slice(0, 5).map(r => r.id));
            let touched = false;
            for (const it of itemStore.items) {
                if (!hitIds.has(it.id)) continue;
                const log = normalizeAccessLog(it.accessLog);
                if (now - log.lastAt >= 60_000 || log.count === 0) {
                    log.count += 1;
                    log.lastAt = now;
                    log.recent = [...log.recent, now].slice(-ACCESS_RECENT_CAP);
                    it.accessLog = log;
                    it.lastSeenAt = now;
                    touched = true;
                }
            }
            if (touched) {
                try { saveItemStore(itemStore, p); } catch { /* non-fatal */ }
            }
        }

        const entMap = new Map(graphStore.entities.map(e => [e.id, e]));
        const graphContext = relatedEdges.slice(0, 10).map(e => ({
            subject: entMap.get(e.subjectId)?.name || e.subjectId,
            predicate: e.predicate,
            object: entMap.get(e.objectId)?.name || e.objectId,
            validFrom: e.validFrom,
            validTo: e.validTo,
            active: !e.validTo,
        }));

        const narrative = format === "narrative"
            ? packedResults.map((r, idx) => `${idx + 1}. [${r.recordKind}/${r.bank}/${r.temperature} · rel ${r.relevance}] ${r.title}: ${r.l1 || r.l0}`).join("\n")
            : undefined;

        return {
            query: qClean,
            level,
            format,
            depth: depthKey,
            targetLayer,
            include_rollups: includeRollups,
            conclusion_first: true,
            asOf: asOfTs ? fmtIsoShort(asOfTs) : null,
            min_score: minFinalScore,
            min_scores: {
                final: minFinalScore,
                ...(minSemanticFloor !== null ? { semantic: minSemanticFloor } : {}),
                ...(minKeywordFloor !== null ? { keyword: minKeywordFloor } : {}),
            },
            filtered_by_threshold: filteredByThreshold,
            pruned_duplicates: prunedDuplicates,
            embedding_model: storedModel,
            totalMatched: deduped.length,
            matched_count: rankedTop.length,
            tokens_used: tokensUsed,
            token_budget: tokenBudget || null,
            excluded_by_budget: Math.max(0, rankedTop.length - packedResults.length),
            excluded_results: excludedResults,
            truncated,
            ...(minimumBudget !== null ? { minimum_budget: minimumBudget } : {}),
            ...(narrative !== undefined ? { text: narrative } : {}),
            results: packedResults,
            graphContext,
        };
    }

    /**
     * Async Recall with live external multilingual embedding support (e.g. SiliconFlow BGE-M3 / DashScope / Ollama).
     * Automatically falls back to synchronous builtin multilingual vector when offline or unconfigured.
     */
    async function recallAsync(query = "", opts = {}) {
        const qClean = String(query || "").trim();
        let queryVector = opts.queryVector || null;
        if (!queryVector && qClean) {
            const p = pathsOf();
            const vecStore = loadVectorStore(p);
            const embCfg = resolveEmbeddingConfig(opts.embeddingConfig);
            const targetModel = effectiveEmbeddingModelId(embCfg);
            if (isExternalEmbeddingConfigured(embCfg) && vecStore.model === targetModel) {
                const cacheKey = `${targetModel}|${qClean}`;
                const cached = queryVectorCache.get(cacheKey);
                if (cached && (Date.now() - cached.at) < 300_000) {
                    queryVector = cached.vec;
                } else {
                    try {
                        const res = await embedTexts(embCfg, [qClean], { allowFallback: false, timeoutMs: 12_000 });
                        if (res.vectors?.[0]?.length) {
                            queryVector = res.vectors[0];
                            if (queryVectorCache.size > 120) {
                                const firstKey = queryVectorCache.keys().next().value;
                                queryVectorCache.delete(firstKey);
                            }
                            queryVectorCache.set(cacheKey, { vec: queryVector, at: Date.now() });
                        }
                    } catch {
                        // Graceful degradation: BM25 + Graph + Ebbinghaus still return crisp results
                    }
                }
            }
        }
        const run = () => recall(query, { ...opts, queryVector });
        return opts.trackAccess === true ? write(run) : run();
    }

    /**
     * Recompute multilingual embeddings for historical memories (and optionally raw rollups).
     * Automatically detects model changes and rebuilds the entire vector store consistently.
     */
    async function reindexEmbeddings({ embeddingConfig = null, force = false, includeRollups = true, allowFallback = true } = {}) {
        const p = pathsOf();
        ensureDirs(p);
        const check = snapshotGuard(p, ["itemsStore", "rollupsStore", "graphStore", "vectorsStore"]);
        const cfg = resolveEmbeddingConfig(embeddingConfig);
        const itemStore = loadItemStore(p);
        const rollupStore = loadRollupStore(p);
        const graphStore = loadGraphStore(p);
        const existingVec = loadVectorStore(p);

        const targetModel = effectiveEmbeddingModelId(cfg);
        const modelChanged = force || (existingVec.model && existingVec.model !== targetModel);
        const nextVectors = modelChanged ? {} : { ...(existingVec.vectors || {}) };

        const targets = [];
        for (const it of itemStore.items) {
            if (it.status === "deleted") continue;
            targets.push({ id: it.id, recordKind: resolveRecordKind(it), text: buildEmbeddingText(it) });
        }
        if (includeRollups && Array.isArray(rollupStore.rollups)) {
            for (const r of rollupStore.rollups) {
                if (!r || !r.id) continue;
                targets.push({ id: r.id, recordKind: "rollup", text: buildEmbeddingText(r) });
            }
        }

        const activeIdSet = new Set(targets.map(t => t.id));
        for (const id of Object.keys(nextVectors)) {
            if (!activeIdSet.has(id)) delete nextVectors[id];
        }

        const toCompute = [];
        let skippedCached = 0;
        for (const t of targets) {
            if (!t.text) continue;
            const h = hashEmbeddingText(t.text, targetModel);
            const cur = nextVectors[t.id];
            if (!modelChanged && cur && cur.hash === h && cur.vec) {
                skippedCached++;
                continue;
            }
            toCompute.push({ ...t, hash: h });
        }

        let usedModel = existingVec.model || targetModel;
        let dimensions = existingVec.dimensions || 0;
        let totalTokens = 0;
        let degraded = false;
        let fallbackError = "";
        let computed = 0;

        if (toCompute.length > 0) {
            const embRes = await embedTexts(cfg, toCompute.map(x => x.text), { allowFallback });
            usedModel = embRes.model || targetModel;
            dimensions = embRes.dimensions || dimensions;
            totalTokens = embRes.totalTokens || 0;
            degraded = Boolean(embRes.degraded);
            fallbackError = embRes.fallbackError || "";

            // If fallback degraded to builtin model while store held a different model, rebuild cleanly so dimensions match
            if (usedModel !== existingVec.model && !modelChanged) {
                for (const k of Object.keys(nextVectors)) delete nextVectors[k];
                const allRes = await embedTexts({ preset: "builtin", provider: "builtin" }, targets.filter(t => t.text).map(t => t.text), { allowFallback: true });
                const validTargets = targets.filter(t => t.text);
                for (let i = 0; i < validTargets.length; i++) {
                    const t = validTargets[i];
                    const v = allRes.vectors[i];
                    if (!v || !v.length) continue;
                    nextVectors[t.id] = {
                        hash: hashEmbeddingText(t.text, allRes.model),
                        recordKind: t.recordKind,
                        vec: encodeFloat32Base64(v),
                        updatedAt: Date.now(),
                    };
                }
                computed = validTargets.length;
                skippedCached = 0;
                usedModel = allRes.model;
                dimensions = allRes.dimensions;
            } else {
                for (let i = 0; i < toCompute.length; i++) {
                    const t = toCompute[i];
                    const v = embRes.vectors[i];
                    if (!v || !v.length) continue;
                    nextVectors[t.id] = {
                        hash: hashEmbeddingText(t.text, usedModel),
                        recordKind: t.recordKind,
                        vec: encodeFloat32Base64(v),
                        updatedAt: Date.now(),
                    };
                    computed++;
                }
            }
        }

        const nextStore = {
            version: 1,
            provider: usedModel === BUILTIN_EMBEDDING_MODEL ? "builtin" : cfg.provider,
            model: usedModel,
            dimensions: dimensions || 256,
            updatedAt: Date.now(),
            vectors: nextVectors,
        };
        write(() => {
            check();
            saveVectorStore(nextStore, p);
            syncIndexCognitiveStats(itemStore, graphStore, p);
        }, p);

        return {
            ok: true,
            model: nextStore.model,
            provider: nextStore.provider,
            dimensions: nextStore.dimensions,
            totalTargets: targets.length,
            computed,
            skippedCached,
            indexedTotal: Object.keys(nextVectors).length,
            totalTokens,
            modelChanged,
            degraded,
            ...(fallbackError ? { fallbackError } : {}),
        };
    }

    /**
     * Hindsight Reflect: Synthesize evidence-grounded observations & mental models
     */
    function reflect(opts = {}) {
        const p = pathsOf();
        ensureDirs(p);
        const itemStore = opts._itemStore || loadItemStore(p);
        const graphStore = opts._graphStore || loadGraphStore(p);
        const targetProject = opts.project ? String(opts.project).trim() : "";

        const active = itemStore.items.filter(i =>
            i.status === "active" &&
            i.bank !== "observation" &&
            i.bank !== "mental_model" &&
            (!targetProject || (i.project || "").toLowerCase() === targetProject.toLowerCase())
        );

        const created = [];
        const entMap = new Map(graphStore.entities.map(e => [e.id, e]));

        // 1. Synthesize User Preference & Working Style Mental Model (with evidence provenance validation)
        const activeIdSet = new Set(itemStore.items.filter(i => i.status === "active").map(i => i.id));
        const validateEv = (ids) => [...new Set((ids || []).filter(id => activeIdSet.has(id)))].slice(0, 20);

        const opinions = active.filter(i => i.bank === "opinion");
        if (opinions.length > 0 && !targetProject) {
            const evIds = validateEv(opinions.map(o => o.id));
            const l0 = `用户偏好心智模型：提炼自 ${evIds.length} 条偏好记忆（${opinions.slice(0, 3).map(o => o.title).join("；")}）`;
            const l2 = [
                `基于 ${evIds.length} 条活跃偏好记录自动合成（evidenceVersion: 1）：`,
                ...opinions.slice(0, 12).map(o => `- ${o.l0} (\`${o.id}\`)`),
            ].join("\n");
            created.push(retain({
                title: "用户偏好与交互心智模型",
                content: l2,
                l0,
                l1: l2.slice(0, 600),
                l2,
                bank: "mental_model",
                tier: "procedural",
                memoryType: "insight",
                scope: "user",
                category: "observations",
                factKey: "mental_model:user_preferences",
                confidence: 0.9,
                evidence: evIds,
                evidenceVersion: 1,
                sourceMemoryIds: evIds,
                source: "system",
            }, { _itemStore: itemStore, _graphStore: graphStore, _deferPersist: true }));
        }

        // 2. Synthesize Per-Project Mental Models (strictly gated: valid real projects only, never directory garbage like gu/new-chat/Documents/qijingchun)
        const managedProjectNames = new Set(
            (typeof getProjects === "function" ? (getProjects() || []) : [])
                .map(pr => String(pr?.name || "").trim().toLowerCase())
                .filter(Boolean)
        );
        const byProject = new Map();
        for (const it of active) {
            if (!it.project || !isValidProjectName(it.project)) continue;
            if (isEmptyShellItem(it)) continue;
            if (!byProject.has(it.project)) byProject.set(it.project, []);
            byProject.get(it.project).push(it);
        }
        for (const [proj, list] of byProject.entries()) {
            const isManaged = managedProjectNames.has(proj.toLowerCase());
            const minItems = targetProject ? 1 : (isManaged ? 2 : 3);
            if (list.length < minItems) continue;
            // For unmanaged projects, require at least 1 explicitly curated (non-import) memory
            if (!targetProject && !isManaged && !list.some(i => i.originChannel !== "import")) continue;
            const decisions = list.filter(i => i.category === "decisions" || i.bank === "world").slice(0, 6);
            const exps = list.filter(i => i.bank === "experience").slice(0, 6);
            const projEntId = `project:${slugify(proj)}`;
            const projEdges = graphStore.edges.filter(e => !e.validTo && e.subjectId === projEntId).slice(0, 8);
            const techStack = projEdges.map(e => `${e.predicate}:${entMap.get(e.objectId)?.name || e.objectId}`);

            const l0 = `${proj} 项目心智模型：${list.length} 条记忆，关联 ${techStack.slice(0, 4).join("、") || "核心上下文"}`;
            const lines = [`项目 **${proj}** 综合心智模型（证据 ${list.length} 条）：`];
            if (techStack.length) lines.push(`- **技术与工具关联**：${techStack.join(" · ")}`);
            if (decisions.length) {
                lines.push("- **关键事实与决策**：");
                for (const d of decisions) lines.push(`  - ${d.l0} (\`${d.id}\`)`);
            }
            if (exps.length) {
                lines.push("- **经验教训与修复**：");
                for (const ex of exps) lines.push(`  - ${ex.l0} (\`${ex.id}\`)`);
            }
            const l2 = lines.join("\n");
            created.push(retain({
                title: `${proj} 项目心智模型`,
                content: l2,
                l0,
                l1: l2.slice(0, 700),
                l2,
                bank: "mental_model",
                scope: "project",
                project: proj,
                category: "observations",
                factKey: `mental_model:project:${slugify(proj)}`,
                confidence: 0.88,
                evidence: list.slice(0, 15).map(i => i.id),
                source: "system",
            }, { _itemStore: itemStore, _graphStore: graphStore, _deferPersist: true }));
        }

        // 3. Synthesize Fact-Evolution Observation (Graphiti temporal changes)
        const supersededItems = itemStore.items.filter(i => i.status === "superseded" && i.bank !== "observation" && i.bank !== "mental_model");
        const evolvedEdges = graphStore.edges.filter(e => Boolean(e.validTo));
        if (supersededItems.length > 0 || evolvedEdges.length > 0) {
            const l0 = `时序演进洞察：检测到 ${supersededItems.length} 次记忆更新替代与 ${evolvedEdges.length} 条知识图谱历史边变更`;
            const lines = [
                `系统自动追踪到 ${supersededItems.length} 条被替代记忆与 ${evolvedEdges.length} 条演进关系：`,
                ...supersededItems.slice(-8).map(s => `- 旧记忆「${s.title}」于 ${fmtIsoShort(s.validTo)} 被 \`${s.supersededBy}\` 替代`),
                ...evolvedEdges.slice(-8).map(e => {
                    const sName = entMap.get(e.subjectId)?.name || e.subjectId;
                    const oName = entMap.get(e.objectId)?.name || e.objectId;
                    return `- 旧关系 ${sName} -${e.predicate}-> ${oName} 于 ${fmtIsoShort(e.validTo)} 失效`;
                }),
            ];
            const l2 = lines.join("\n");
            created.push(retain({
                title: "知识随时间演进观察 (Temporal Evolution)",
                content: l2,
                l0,
                l1: l2.slice(0, 700),
                l2,
                bank: "observation",
                scope: targetProject ? "project" : "user",
                project: targetProject,
                category: "observations",
                factKey: `observation:temporal_evolution:${slugify(targetProject || "global")}`,
                confidence: 0.92,
                evidence: supersededItems.slice(-10).map(s => s.id),
                source: "system",
            }, { _itemStore: itemStore, _graphStore: graphStore, _deferPersist: true }));
        }

        // 4. Synthesize Recurring Experience / Focus Observation
        const topEnts = [...graphStore.entities].sort((a, b) => (b.mentions || 0) - (a.mentions || 0)).slice(0, 8);
        if (active.length >= 2 && topEnts.length > 0) {
            const l0 = `高频关注领域洞察：近期核心实体为 ${topEnts.slice(0, 5).map(e => e.name).join("、")}（共 ${active.length} 条基础记忆）`;
            const l2 = [
                `综合 ${active.length} 条活跃记忆与知识图谱中心度分析：`,
                `- **高频实体**：${topEnts.map(e => `${e.name}(${e.type}, ${e.mentions}次)`).join(" · ")}`,
                `- **经验类条目**：${active.filter(i => i.bank === "experience").length} 条 · **事实类条目**：${active.filter(i => i.bank === "world").length} 条`,
            ].join("\n");
            created.push(retain({
                title: "高频核心主题与技术栈洞察",
                content: l2,
                l0,
                l1: l2,
                l2,
                bank: "observation",
                scope: targetProject ? "project" : "user",
                project: targetProject,
                category: "observations",
                factKey: `observation:focus_areas:${slugify(targetProject || "global")}`,
                confidence: 0.86,
                evidence: active.slice(0, 12).map(i => i.id),
                source: "system",
            }, { _itemStore: itemStore, _graphStore: graphStore, _deferPersist: true }));
        }

        if (!opts._deferPersist) {
            saveItemStore(itemStore, p);
            saveGraphStore(graphStore, p);
            const stats = materializeViews(itemStore, graphStore, p);
            syncIndexCognitiveStats(itemStore, graphStore, p);
            return { generated: created.length, results: created, stats };
        }
        return { generated: created.length, results: created };
    }

    /**
     * Cognee + Graphiti Bi-Temporal Knowledge Graph Query
     */
    function graphQuery({ entity = "", project, includeHistory = !project, asOf = null, limit = 40 } = {}) {
        const p = pathsOf();
        const graphStore = visibleGraph(loadGraphStore(p), loadItemStore(p).items, { project, includeHistory, asOf });
        const asOfTs = parseTimestamp(asOf, null);
        const entMap = new Map(graphStore.entities.map(e => [e.id, e]));
        const q = String(entity || "").trim().toLowerCase();

        const matchedEntities = q
            ? graphStore.entities.filter(e => e.name.toLowerCase().includes(q) || e.id.toLowerCase().includes(q))
            : [...graphStore.entities].sort((a, b) => (b.mentions || 0) - (a.mentions || 0)).slice(0, limit);

        const idSet = new Set(matchedEntities.map(e => e.id));
        const edges = graphStore.edges.filter(e => {
            if (q && !idSet.has(e.subjectId) && !idSet.has(e.objectId)) return false;
            if (asOfTs) {
                return e.validFrom <= asOfTs && (!e.validTo || e.validTo > asOfTs);
            }
            if (!includeHistory && e.validTo) return false;
            return true;
        }).slice(-limit).reverse().map(e => ({
            id: e.id,
            subject: entMap.get(e.subjectId)?.name || e.subjectId,
            subjectType: entMap.get(e.subjectId)?.type || "concept",
            predicate: e.predicate,
            object: entMap.get(e.objectId)?.name || e.objectId,
            objectType: entMap.get(e.objectId)?.type || "concept",
            active: !e.validTo,
            validFrom: e.validFrom,
            validTo: e.validTo,
            recordedAt: e.recordedAt,
            supersededBy: e.supersededBy,
            confidence: e.confidence,
            evidence: e.evidence || [],
        }));

        return {
            entity: entity || null,
            asOf: asOfTs ? fmtIsoShort(asOfTs) : null,
            includeHistory,
            entityCount: matchedEntities.length,
            edgeCount: edges.length,
            entities: matchedEntities.slice(0, limit),
            edges,
        };
    }

    /**
     * OpenViking Virtual Context Filesystem (`qlex://`) Browser with L0 / L1 / L2 Progressive Loading
     */
    function browse(uri = "qlex://", levelInput = "L1", opts = {}) {
        const p = pathsOf();
        const level = VALID_LEVELS.has(String(levelInput || "").toUpperCase()) ? String(levelInput).toUpperCase() : "L1";
        const normalized = String(uri || "qlex://").trim().replace(/^qlex:\/\//i, "").replace(/^\/+|\/+$/g, "");
        const parts = normalized ? normalized.split("/") : [];
        const scoped = Boolean(opts.project);
        const itemStore = loadItemStore(p);
        itemStore.items = itemStore.items.filter(i => visible(i, opts));
        const graphStore = visibleGraph(loadGraphStore(p), itemStore.items, opts);
        const index = scoped ? {} : readJsonSafe(p.indexFile, {});
        if (scoped && ["daily", "weekly", "monthly", "reflections"].includes(parts[0])) {
            throw new Error("该全局归档不支持项目范围读取");
        }
        const rollups = loadRollupStore(p).rollups.filter(r => visible(r, opts));
        const stats = computeCognitiveStats(itemStore, graphStore, { rollups }, scoped ? { vectors: {} } : null);

        if (!parts.length) {
            const abstract = !scoped && fs.existsSync(path.join(p.categoriesDir, "_abstract.md"))
                ? fs.readFileSync(path.join(p.categoriesDir, "_abstract.md"), "utf8").trim()
                : `QLEX Memory: ${stats.activeItems} 活跃记忆 · ${stats.entities} 实体 · ${stats.activeEdges} 关系`;
            const overview = !scoped && fs.existsSync(path.join(p.categoriesDir, "_overview.md"))
                ? fs.readFileSync(path.join(p.categoriesDir, "_overview.md"), "utf8").trim()
                : abstract;
            return {
                uri: "qlex://",
                level,
                kind: "root",
                children: [
                    "qlex://categories",
                    "qlex://items",
                    "qlex://rollups",
                    "qlex://graph",
                    "qlex://projects",
                    "qlex://raw",
                    "qlex://reflections",
                    "qlex://daily",
                    "qlex://weekly",
                    "qlex://monthly",
                ].filter((_, idx) => !scoped || idx < 6),
                stats,
                content: level === "L0" ? abstract : overview,
            };
        }

        const head = parts[0];
        if (head === "projects" && projectContext) {
            return projectContext.browseProjectUri(parts, level, opts);
        }
        if (head === "raw" && rawStore) {
            if (parts.length === 1 || (parts.length === 2 && parts[1] === "sessions")) {
                const listed = rawStore.listSessions({ project: opts.project || "", limit: 100 });
                const content = listed.sessions.map(s =>
                    `- \`${s.uri}\` [${s.provider} · ${s.captureDepth} · ${s.messageCount} 条] ${s.title || s.nativeSessionId}${s.project ? ` (${s.project})` : ""}`
                ).join("\n") || "_暂无原始会话记录_";
                return { uri: "qlex://raw/sessions", level, kind: "directory", total: listed.total, sessions: listed.sessions, content };
            }
            if (parts[1] === "sessions" && parts[2]) {
                const sess = rawStore.inspectSession(parts[2], { project: opts.project || "" });
                if (!sess) throw new Error(`未找到或无权访问原始会话：${parts[2]}`);
                const lines = [
                    `# 原始会话 · ${sess.title || sess.nativeSessionId} (${sess.uri})`,
                    `- 来源：${sess.provider}${sess.frontend ? ` (via ${sess.frontend})` : ""} · 深度：${sess.captureDepth} · 项目：${sess.project || "全局"} · 消息数：${sess.messageCount}`,
                    "",
                    ...sess.events.map(e => {
                        if (e.eventType === "tool_call") return `### [${e.seq}] TOOL CALL: ${e.toolName}\n${e.toolInput || ""}`;
                        if (e.eventType === "tool_result") return `### [${e.seq}] TOOL RESULT (${e.toolStatus || "ok"}): ${e.toolName || ""}\n${e.toolOutput || ""}`;
                        return `### [${e.seq}] ${e.role.toUpperCase()}${e.turnStatus === "cancelled" ? " [CANCELLED]" : ""}\n${e.content}`;
                    }),
                ];
                return { uri: sess.uri, level, kind: "raw-session", session: sess, content: lines.join("\n") };
            }
            if (parts[1] === "events" && parts[2]) {
                const ev = rawStore.getEventById(parts[2], { project: opts.project || "" });
                if (!ev) throw new Error(`未找到或无权访问原始事件：${parts[2]}`);
                return { uri: ev.uri, level, kind: "raw-event", event: ev, content: ev.content || ev.toolOutput || ev.toolInput || "" };
            }
            throw new Error(`未知原始会话路径：${uri}`);
        }
        if (head === "categories") {
            if (parts.length === 1) {
                const cats = Object.entries(stats.categories).map(([name, count]) => ({
                    uri: `qlex://categories/${name}`,
                    name,
                    count,
                }));
                const content = level === "L0"
                    ? cats.map(c => `- \`${c.uri}\` (${c.count})`).join("\n")
                    : (!scoped && fs.existsSync(path.join(p.categoriesDir, "_overview.md"))
                        ? fs.readFileSync(path.join(p.categoriesDir, "_overview.md"), "utf8")
                        : cats.map(c => `- \`${c.uri}\` (${c.count})`).join("\n"));
                return { uri: "qlex://categories", level, kind: "directory", children: cats, content };
            }
            const catKey = parts.slice(1).join("/");
            const items = itemStore.items.filter(i => i.status === "active" && i.category === catKey);
            const content = level === "L0"
                ? items.map(i => `- \`${i.uri}\` ${i.l0}`).join("\n")
                : level === "L1"
                    ? items.map(i => `### ${i.title} (\`${i.uri}\`)\n${i.l1}`).join("\n\n")
                    : items.map(i => `### ${i.title} (\`${i.uri}\`)\n${i.l2}`).join("\n\n");
            return { uri: `qlex://categories/${catKey}`, level, kind: "category", count: items.length, content: content || "(空分类)" };
        }

        if (head === "items") {
            if (parts.length === 1) {
                const active = itemStore.items.filter(i => i.status === "active").slice(-50).reverse();
                const content = active.map(i =>
                    level === "L0" ? `- \`${i.uri}\` [${i.bank}] ${i.l0}` : `- \`${i.uri}\` [${i.bank}/${i.scope}] **${i.title}** — ${i.l1}`
                ).join("\n");
                return { uri: "qlex://items", level, kind: "directory", count: active.length, content: content || "(暂无记忆项)" };
            }
            const id = parts[1];
            const found = itemStore.items.find(i => i.id === id);
            if (!found) throw new Error(`未找到记忆项：qlex://items/${id}`);
            return {
                uri: found.uri,
                level,
                kind: "item",
                item: projectLevel(found, level),
                content: level === "L0" ? found.l0 : level === "L1" ? found.l1 : found.l2,
            };
        }

        if (head === "rollups") {
            const list = rollups.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
            if (parts.length === 1) {
                const content = list.slice(0, 50).map(r =>
                    level === "L0"
                        ? `- \`qlex://rollups/${r.id}\` [${r.consolidated ? "已提炼" : "待整理"}] ${r.l0}`
                        : `- \`qlex://rollups/${r.id}\` [${r.consolidated ? "已提炼" : "待整理"}/${r.project || "global"}] **${r.title}** — ${r.l1}`
                ).join("\n");
                return { uri: "qlex://rollups", level, kind: "directory", count: list.length, content: content || "(暂无原始会话 Rollup)" };
            }
            const id = parts[1];
            const found = list.find(r => r.id === id);
            if (!found) throw new Error(`未找到原始 Rollup：qlex://rollups/${id}`);
            return {
                uri: `qlex://rollups/${found.id}`,
                level,
                kind: "rollup",
                item: projectLevel(found, level),
                content: level === "L0" ? found.l0 : level === "L1" ? found.l1 : found.l2,
            };
        }

        if (head === "graph" || head === "entities") {
            const entityName = head === "entities" ? parts.slice(1).join("/") : "";
            const g = graphQuery({ ...opts, entity: entityName, includeHistory: opts.includeHistory ?? (!scoped && level === "L2") });
            const lines = g.edges.map(e =>
                `${e.active ? "●" : "○"} ${e.subject} —[${e.predicate}]→ ${e.object}${level === "L2" ? ` (valid: ${fmtIsoShort(e.validFrom)} → ${e.validTo ? fmtIsoShort(e.validTo) : "now"})` : ""}`
            );
            return {
                uri: entityName ? `qlex://entities/${entityName}` : "qlex://graph",
                level,
                kind: "graph",
                graph: g,
                content: lines.join("\n") || "(暂无图谱边)",
            };
        }

        if (head === "reflections") {
            const content = fs.existsSync(p.reflectionsMd) ? fs.readFileSync(p.reflectionsMd, "utf8") : "(尚未生成反思)";
            return {
                uri: "qlex://reflections",
                level,
                kind: "reflections",
                content: level === "L0" ? content.split("\n").slice(0, 12).join("\n") : content,
            };
        }

        if (head === "daily" || head === "weekly" || head === "monthly") {
            const list = index.items?.[head] || [];
            if (parts.length === 1) {
                const content = list.slice(0, 20).map(x => `- \`qlex://${head}/${x.key}\` · ${x.sub}`).join("\n");
                return { uri: `qlex://${head}`, level, kind: "timeline", count: list.length, items: list.slice(0, 20), content: content || "(暂无归档)" };
            }
            const key = parts[1];
            const found = list.find(x => x.key === key);
            if (!found || !fs.existsSync(found.mdPath)) throw new Error(`未找到周期归档：qlex://${head}/${key}`);
            const rawMd = fs.readFileSync(found.mdPath, "utf8");
            return {
                uri: `qlex://${head}/${key}`,
                level,
                kind: head,
                meta: found,
                content: level === "L0" ? rawMd.split("\n").slice(0, 10).join("\n") : level === "L1" ? rawMd.slice(0, 1400) : rawMd,
            };
        }

        throw new Error(`不支持的 OpenViking URI：${uri}`);
    }

    /**
     * Full Incremental Compression + Ingestion + Cognitive Extraction + Reflection + Daily/Weekly/Monthly Rollups
     */
    function compressSync(opts = {}) {
        const p = pathsOf();
        ensureDirs(p);

        const cache = readJsonSafe(p.cacheFile, { version: 2, files: {}, dailyRecords: {}, ingestedHashes: {} });
        cache.files ||= {};
        cache.dailyRecords ||= {};
        cache.ingestedHashes ||= {};

        const { byDate: topicsByDate, hits, misses, resources } = extractHistoryTopicsByDate(home, cache);
        const fallbackDailyTokens = new Map();
        const sessionEpisodes = [];
        const hermesMemories = [];
        const localDevice = resolveLocalDevice();
        if (typeof getSessionEpisodes === "function") {
            const liveEps = getSessionEpisodes();
            if (Array.isArray(liveEps)) sessionEpisodes.push(...liveEps.filter(Boolean));
        }
        if (typeof getHermesMemories === "function") {
            const liveHms = getHermesMemories();
            if (Array.isArray(liveHms)) hermesMemories.push(...liveHms.filter(Boolean));
        }
        // Merge unified multi-agent topics from native collectors (desktop callback or CLI fallback reading desktop collector-cache.json)
        if (typeof getTopicsByDate === "function") {
            const extraTopics = getTopicsByDate();
            if (extraTopics instanceof Map) {
                for (const [date, entries] of extraTopics.entries()) {
                    let list = topicsByDate.get(date);
                    if (!list) { list = []; topicsByDate.set(date, list); }
                    for (const e of entries) {
                        if (list.length >= 30) break;
                        if (!list.some(x => x.text === e.text)) list.push(e);
                    }
                }
            }
        } else {
            // CLI fallback: read QLEX desktop's collector-cache.json (including nativeSummary, structured session episodes & Hermes memories!)
            const cacheCandidates = [
                path.join(home, "Library", "Application Support", "QLEX", "collector-cache.json"),
                path.join(home, "AppData", "Roaming", "QLEX", "collector-cache.json"),
                path.join(home, ".config", "QLEX", "collector-cache.json"),
            ];
            for (const cFile of cacheCandidates) {
                const colCache = readJsonSafe(cFile, null);
                if (!colCache || typeof colCache !== "object") continue;
                let foundAny = false;
                if (colCache.nativeSummary && typeof colCache.nativeSummary === "object") {
                    const ns = colCache.nativeSummary;
                    if (Array.isArray(ns.episodes) && !sessionEpisodes.length) {
                        sessionEpisodes.push(...ns.episodes.filter(Boolean));
                        foundAny = true;
                    }
                    if (Array.isArray(ns.hermesMemories) && !hermesMemories.length) {
                        hermesMemories.push(...ns.hermesMemories.filter(Boolean));
                        foundAny = true;
                    }
                    if (ns.dailyTokens && typeof ns.dailyTokens === "object") {
                        for (const [date, tok] of Object.entries(ns.dailyTokens)) {
                            if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number(tok) > 0) {
                                fallbackDailyTokens.set(date, Math.max(fallbackDailyTokens.get(date) || 0, Number(tok)));
                                foundAny = true;
                            }
                        }
                    }
                    if (ns.topicsByDate && typeof ns.topicsByDate === "object") {
                        for (const [date, entries] of Object.entries(ns.topicsByDate)) {
                            if (!Array.isArray(entries)) continue;
                            let list = topicsByDate.get(date);
                            if (!list) { list = []; topicsByDate.set(date, list); }
                            for (const t of entries) {
                                const text = sanitizeSnippet(t?.text || "", 220);
                                if (text.length < 4 || list.length >= 30) continue;
                                if (!list.some(x => x.text === text)) {
                                    list.push({ date, ts: t.ts || Date.now(), source: t.source || "agent", project: t.project || "", text });
                                    foundAny = true;
                                }
                            }
                        }
                    }
                }
                if (colCache.files && typeof colCache.files === "object") {
                    for (const rec of Object.values(colCache.files)) {
                        const val = rec?.value;
                        if (!val) continue;
                        if (val.episode && !colCache.nativeSummary?.episodes) {
                            sessionEpisodes.push(val.episode);
                            foundAny = true;
                        }
                        if (val.dailyBuckets && typeof val.dailyBuckets === "object" && !colCache.nativeSummary) {
                            for (const [date, b] of Object.entries(val.dailyBuckets)) {
                                if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number(b?.tokens) > 0) {
                                    fallbackDailyTokens.set(date, (fallbackDailyTokens.get(date) || 0) + Number(b.tokens));
                                }
                            }
                        }
                        if (!Array.isArray(val.topics)) continue;
                        const proj = val.workspace ? path.basename(val.workspace) : "";
                        for (const t of val.topics) {
                            const date = t?.date || (t?.ts ? localDateKey(t.ts) : "");
                            const text = sanitizeSnippet(t?.text || "", 220);
                            if (!date || text.length < 4) continue;
                            let list = topicsByDate.get(date);
                            if (!list) { list = []; topicsByDate.set(date, list); }
                            if (list.length >= 30) continue;
                            if (!list.some(x => x.text === text)) {
                                list.push({ date, ts: t.ts || val.lastActive || Date.now(), source: val.source || "agent", project: proj, text });
                                foundAny = true;
                            }
                        }
                    }
                }
                if (foundAny || colCache.files) break;
            }
        }
        const usageSnap = typeof getUsageSnapshot === "function" ? (getUsageSnapshot() || {}) : {};
        const todayKey = localDateKey();

        const itemStore = loadItemStore(p);
        const rollupStore = loadRollupStore(p);
        const vectorStore = loadVectorStore(p);
        const graphStore = loadGraphStore(p);
        const resStore = loadResourceStore(p);
        const managedProjectNames = resolveManagedProjectNames();

        // Layer 1 (memU Resources): update resource manifest
        for (const r of resources) {
            const idx = resStore.resources.findIndex(x => x.id === r.id);
            if (idx >= 0) resStore.resources[idx] = r;
            else resStore.resources.push(r);
        }

        // Core Ingestion Path 0: Curated Child-Node Hermes & Orca Persistent Context Memories (MEMORY.md, USER.md, memory/*.md)
        // Only curated long-term memory files enter conclusion layer directly (unless opts.ingestHermesToStaging is set).
        cache.hermesMemoryHashes ||= {};
        let ingestedItems = 0;
        let stagedRollups = 0;
        const devSlug = slugify(localDevice || "local");
        for (const hm of hermesMemories) {
            if (!hm || !hm.content || !hm.relPath) continue;
            const prof = sanitizeSnippet(hm.profile || "default", 48);
            const rel = sanitizeSnippet(hm.relPath, 96);
            const hmKey = `${devSlug}:${prof}:${rel}`;
            const sigHash = hm.hash || createHash("sha256").update(`${hmKey}|${hm.content}`).digest("hex").slice(0, 16);
            const factKey = slugify(`hermes-memory:${devSlug}:${prof}:${rel}`);
            const hasActiveCopy = itemStore.items.some(it => it.status === "active" && it.factKey === factKey);
            if (cache.hermesMemoryHashes[hmKey] === sigHash && (hasActiveCopy || opts.ingestHermesToStaging)) continue;
            cache.hermesMemoryHashes[hmKey] = sigHash;
            const bank = hm.bank === "opinion" ? "opinion" : "world";
            const devPrefix = localDevice ? `${localDevice} · ` : "";
            const title = sanitizeSnippet(`[Hermes · ${devPrefix}${prof}] ${hm.title || rel}`, 88);
            const summaryLine = sanitizeSnippet(hm.content.replace(/^#+\s*/gm, "").replace(/\n+/g, "；"), 140);
            const l0 = sanitizeSnippet(`${title}｜${summaryLine}`, 160);
            const l1 = [
                `${title}（节点：${localDevice || "本机"} · 文件：${rel}）`,
                hm.content.slice(0, 720).trim() + (hm.content.length > 720 ? "…" : ""),
            ].join("\n");
            const l2 = [
                `### Hermes 上下文记忆`,
                `- **来源节点**：${localDevice || "本机"} · **实例**：${prof} · **文件**：${rel}`,
                "",
                hm.content,
            ].join("\n");
            const inferredProj = inferCanonicalProject("", `${title}\n${hm.content}`, managedProjectNames);
            const cleanTags = deriveProjectTopicTags({
                title,
                content: hm.content,
                project: inferredProj,
                bank,
                originDevice: localDevice,
            });
            if (opts.ingestHermesToStaging) {
                upsertRawRollup(rollupStore, {
                    title,
                    content: l2,
                    l0,
                    l1,
                    l2,
                    bank,
                    originChannel: "hermes-memory",
                    originDevice: localDevice,
                    source: "hermes",
                    agent: prof,
                    project: inferredProj,
                    factKey,
                    timestamp: hm.mtimeMs || Date.now(),
                    tags: cleanTags,
                    confidence: 0.94,
                });
                stagedRollups++;
            } else {
                retain({
                    title,
                    content: l2,
                    l0,
                    l1,
                    l2,
                    bank,
                    tier: "semantic",
                    memoryType: bank === "opinion" ? "preference" : "context",
                    recordKind: "conclusion",
                    originChannel: "hermes-memory",
                    originDevice: localDevice,
                    source: "hermes",
                    agent: prof,
                    project: inferredProj,
                    scope: inferredProj ? "project" : "user",
                    factKey,
                    timestamp: hm.mtimeMs || Date.now(),
                    tags: cleanTags,
                    confidence: 0.94,
                }, { _itemStore: itemStore, _graphStore: graphStore, _deferPersist: true });
                ingestedItems++;
            }
        }

        // Core Ingestion Path 1 (Hindsight Staging Isolation — retain_cron: false for main store!):
        // Scheduled collection writes raw session episodes strictly into `rollups/raw-episodes.json.gz`,
        // NEVER directly into the canonical conclusion main store (`items/store.json.gz`).
        cache.episodeHashes ||= {};
        const episodesByDate = new Map();
        const seenEpKey = new Set();
        for (const ep of sessionEpisodes) {
            if (!ep || !ep.sessionId || !ep.source) continue;
            const epKey = `${ep.source}:${ep.sessionId}`;
            if (seenEpKey.has(epKey)) continue;
            seenEpKey.add(epKey);
            const epDate = ep.date || localDateKey(ep.lastActive || Date.now());
            if (/^\d{4}-\d{2}-\d{2}$/.test(epDate)) {
                if (!episodesByDate.has(epDate)) episodesByDate.set(epDate, []);
                episodesByDate.get(epDate).push(ep);
            }
            const formatted = formatSessionEpisodeMemory(ep, managedProjectNames);
            const sigHash = createHash("sha256")
                .update(`${epKey}|${formatted.title}|${formatted.l2}`)
                .digest("hex")
                .slice(0, 16);
            if (cache.episodeHashes[epKey] === sigHash && rollupStore.rollups.some(r => r.factKey === slugify(formatted.factKey))) continue;
            cache.episodeHashes[epKey] = sigHash;
            const staged = upsertRawRollup(rollupStore, {
                title: formatted.title,
                content: formatted.l2,
                l0: formatted.l0,
                l1: formatted.l1,
                l2: formatted.l2,
                bank: formatted.bank,
                originChannel: "episode",
                originDevice: localDevice,
                source: ep.source,
                agent: ep.profile || "",
                project: formatted.project,
                factKey: formatted.factKey,
                timestamp: formatted.timestamp,
                outputs: formatted.outputs,
                problems: formatted.problems,
                tags: formatted.tags,
            });
            if (staged.operation === "ADD" || staged.operation === "UPDATE") {
                stagedRollups++;
            }
        }

        // Core Ingestion Path 2 (Per-source fallback: preserve topics from sources that didn't emit
        // a structured episode on a given date, avoiding silent drop when other tools have episodes!)
        const episodeSourceDates = new Set();
        for (const ep of sessionEpisodes) {
            if (!ep?.source) continue;
            const d = ep.date || localDateKey(ep.lastActive || Date.now());
            episodeSourceDates.add(`${String(ep.source).toLowerCase()}:${d}`);
        }
        const recentDates = [...topicsByDate.keys()].sort().slice(-14);
        for (const date of recentDates) {
            const list = topicsByDate.get(date) || [];
            for (const entry of list.slice(0, 20)) {
                const srcKey = `${String(entry.source || "").toLowerCase()}:${date}`;
                if (episodeSourceDates.has(srcKey)) continue;
                if (!entry.text || !isReusableMemoryCandidate(entry.text)) continue;
                const cleanTitle = sanitizeSnippet(entry.text, 56);
                if (entry.text.length < 65 || entry.text.trim() === cleanTitle.trim()) continue;
                const safeProj = inferCanonicalProject(entry.project, entry.text, managedProjectNames);
                const hash = createHash("sha256").update(`${entry.source}|${safeProj}|${entry.text}`).digest("hex").slice(0, 16);
                if (cache.ingestedHashes[hash]) continue;
                cache.ingestedHashes[hash] = date;
                const staged = upsertRawRollup(rollupStore, {
                    title: cleanTitle,
                    content: entry.text,
                    source: entry.source,
                    originChannel: "import",
                    originDevice: localDevice,
                    project: safeProj,
                    factKey: `topic:${hash}`,
                    timestamp: entry.ts || Date.now(),
                    tags: deriveProjectTopicTags({ title: cleanTitle, content: entry.text, project: safeProj, originDevice: localDevice }),
                });
                if (staged.operation === "ADD" || staged.operation === "UPDATE") {
                    stagedRollups++;
                }
            }
        }

        // Register managed projects as entities in Knowledge Graph
        const managedProjects = typeof getProjects === "function" ? (getProjects() || []) : [];
        for (const proj of managedProjects.slice(0, 30)) {
            if (!proj?.name) continue;
            const entId = `project:${slugify(proj.name)}`;
            if (!graphStore.entities.some(e => e.id === entId)) {
                graphStore.entities.push({
                    id: entId,
                    name: proj.name,
                    type: "project",
                    mentions: 1,
                    createdAt: Date.now(),
                    lastSeenAt: Date.now(),
                });
            }
        }

        // Merge known dates from daily usage, history topics, fallback collector cache, and previously cached daily records
        const allDates = new Set(Object.keys(cache.dailyRecords));
        allDates.add(todayKey);
        for (const date of topicsByDate.keys()) allDates.add(date);
        for (const date of fallbackDailyTokens.keys()) allDates.add(date);
        for (const row of usageSnap.week?.daily || []) if (row.date) allDates.add(row.date);
        for (const report of Object.values(usageSnap.history || {})) {
            for (const row of report?.daily || []) if (row.date) allDates.add(row.date);
        }

        const dailyUsageTokens = new Map();
        for (const [date, tok] of fallbackDailyTokens.entries()) dailyUsageTokens.set(date, tok);
        for (const report of Object.values(usageSnap.history || {})) {
            for (const row of report?.daily || []) dailyUsageTokens.set(row.date, Math.max(dailyUsageTokens.get(row.date) || 0, row.tokens || 0));
        }
        for (const row of usageSnap.week?.daily || []) dailyUsageTokens.set(row.date, Math.max(dailyUsageTokens.get(row.date) || 0, row.tokens || 0));
        if (usageSnap.today?.total != null) dailyUsageTokens.set(todayKey, Math.max(dailyUsageTokens.get(todayKey) || 0, usageSnap.today.total));

        const writeCompressedArchive = (baseDir, relDir, stem, payloadObj, markdownText) => {
            const rawBuf = Buffer.from(JSON.stringify(payloadObj), "utf8");
            const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
            const dir = path.join(baseDir, relDir);
            const mdPath = path.join(dir, `${stem}.md`);
            const gzPath = path.join(dir, `${stem}.json.gz`);
            writeAtomic(mdPath, markdownText);
            writeAtomic(gzPath, gzBuf);
            return { mdPath, gzPath, rawBytes: rawBuf.length, compressedBytes: gzBuf.length };
        };

        let totalRaw = 0;
        let totalCompressed = 0;
        const dailyRecords = new Map();
        const dailyItems = [];

        for (const date of [...allDates].sort()) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
            const existing = cache.dailyRecords[date];
            const isToday = date === todayKey;
            const isPast = date < todayKey;
            // Union-merge topics so previously captured topics for a day are NEVER dropped on recomputation
            const mergedTopics = [];
            const seenTopicTexts = new Set();
            for (const t of [...(existing?.topics || []), ...(topicsByDate.get(date) || [])]) {
                if (!t?.text) continue;
                if (seenTopicTexts.has(t.text)) continue;
                seenTopicTexts.add(t.text);
                mergedTopics.push(t);
                if (mergedTopics.length >= 25) break;
            }
            const topics = mergedTopics;

            // Protect historical daily archives from retroactive token drops (non-regressing monotonic merge unless forceRebuild)
            const incomingTokens = dailyUsageTokens.has(date) ? dailyUsageTokens.get(date) : null;
            const prevTokens = Number(existing?.totalTokens) || 0;
            let tokens;
            if (opts.forceRebuild) {
                tokens = incomingTokens ?? prevTokens;
            } else if (isPast) {
                tokens = Math.max(prevTokens, incomingTokens ?? 0);
            } else {
                tokens = incomingTokens != null ? Math.max(prevTokens, incomingTokens) : prevTokens;
            }

            let tools = existing?.tools || [];
            let projects = existing?.projects || [];
            let totalSessions = existing?.totalSessions || 0;

            if (isToday && usageSnap.today) {
                const liveTools = Object.entries(usageSnap.today.totals || {})
                    .filter(([, v]) => v.tokens > 0 || v.sessions > 0)
                    .map(([source, v]) => ({ source, tokens: v.tokens, sessions: v.sessions }))
                    .sort((a, b) => b.tokens - a.tokens);
                if (liveTools.length) tools = liveTools;
                const liveProjects = (usageSnap.today.projects || []).slice(0, 20).map(pr => ({
                    name: pr.name,
                    directory: pr.directory,
                    tokens: pr.tokens,
                }));
                if (liveProjects.length) projects = liveProjects;
                const liveSessions = Object.values(usageSnap.today.totals || {}).reduce((s, x) => s + (x.sessions || 0), 0);
                totalSessions = Math.max(totalSessions, liveSessions);
            } else if (!projects.length && isToday) {
                projects = managedProjects.slice(0, 10).map(pr => ({ name: pr.name, directory: pr.directory, tokens: 0 }));
            }

            // Union-merge daily session episodes by source:sessionId (keep freshest version of each session)
            const epMap = new Map();
            for (const ep of existing?.episodes || []) {
                if (ep?.sessionId) epMap.set(`${ep.source}:${ep.sessionId}`, ep);
            }
            for (const ep of episodesByDate.get(date) || []) {
                if (ep?.sessionId) epMap.set(`${ep.source}:${ep.sessionId}`, ep);
            }
            const dayEpisodes = [...epMap.values()].sort((a, b) => (b.lastActive || 0) - (a.lastActive || 0)).slice(0, 16);

            if (!isToday && tokens === 0 && !topics.length && !projects.length && !dayEpisodes.length) continue;

            const settledAt = (isToday && opts.settle)
                ? Date.now()
                : (existing?.settledAt || (isPast && existing?.updatedAt ? existing.updatedAt : 0));

            const record = {
                date,
                week: isoWeekKey(date),
                month: monthKey(date),
                totalTokens: tokens,
                totalSessions,
                tools,
                projects,
                episodes: dayEpisodes,
                topics: topics.slice(0, 25),
                updatedAt: Date.now(),
                ...(settledAt ? { settledAt } : {}),
            };
            cache.dailyRecords[date] = record;
            dailyRecords.set(date, record);

            const res = writeCompressedArchive(p.dailyRoot, record.month, date, record, renderDailyMarkdown(record));
            totalRaw += res.rawBytes;
            totalCompressed += res.compressedBytes;
            dailyItems.push({
                kind: "daily",
                key: date,
                label: date,
                sub: `${fmtNum(record.totalTokens)} tok · ${record.topics.length} 要点`,
                mdPath: res.mdPath,
                gzPath: res.gzPath,
                rawBytes: res.rawBytes,
                compressedBytes: res.compressedBytes,
                updatedAt: record.updatedAt,
            });
        }

        const weekGroups = new Map();
        const monthGroups = new Map();
        for (const rec of dailyRecords.values()) {
            if (!weekGroups.has(rec.week)) weekGroups.set(rec.week, []);
            weekGroups.get(rec.week).push(rec);
            if (!monthGroups.has(rec.month)) monthGroups.set(rec.month, []);
            monthGroups.get(rec.month).push(rec);
        }

        const weeklyItems = [];
        for (const [wk, days] of [...weekGroups.entries()].sort()) {
            const { summary, ordered } = rollupRecords("weekly", wk, days);
            const res = writeCompressedArchive(p.weeklyRoot, wk.slice(0, 4), wk, summary, renderPeriodMarkdown("weekly", wk, ordered, summary));
            totalRaw += res.rawBytes;
            totalCompressed += res.compressedBytes;
            weeklyItems.push({
                kind: "weekly",
                key: wk,
                label: wk,
                sub: `${ordered.length} 天 · ${fmtNum(summary.totalTokens)} tok`,
                mdPath: res.mdPath,
                gzPath: res.gzPath,
                rawBytes: res.rawBytes,
                compressedBytes: res.compressedBytes,
                updatedAt: summary.updatedAt,
            });
        }

        const monthlyItems = [];
        for (const [mk, days] of [...monthGroups.entries()].sort()) {
            const { summary, ordered } = rollupRecords("monthly", mk, days);
            const res = writeCompressedArchive(p.monthlyRoot, mk.slice(0, 4), mk, summary, renderPeriodMarkdown("monthly", mk, ordered, summary));
            totalRaw += res.rawBytes;
            totalCompressed += res.compressedBytes;
            monthlyItems.push({
                kind: "monthly",
                key: mk,
                label: mk,
                sub: `${ordered.length} 天 · ${fmtNum(summary.totalTokens)} tok`,
                mdPath: res.mdPath,
                gzPath: res.gzPath,
                rawBytes: res.rawBytes,
                compressedBytes: res.compressedBytes,
                updatedAt: summary.updatedAt,
            });
        }

        // Hindsight Reflect on accumulated main-store conclusions & graph
        if (itemStore.items.some(i => i.status === "active")) {
            reflect({ _itemStore: itemStore, _graphStore: graphStore, _deferPersist: true });
        }

        // Incrementally refresh builtin multilingual vectors for newly added/updated conclusions & rollups
        let vecChanged = false;
        for (const it of itemStore.items) {
            if (it.status === "active" && upsertItemVectorSync(vectorStore, it)) vecChanged = true;
        }
        for (const r of rollupStore.rollups) {
            if (upsertItemVectorSync(vectorStore, r)) vecChanged = true;
        }

        // Persist compressed cognitive stores & materialize human-readable memU + OpenViking + Graphiti files
        const itemBytes = saveItemStore(itemStore, p);
        const rollupBytes = saveRollupStore(rollupStore, p);
        writeAtomic(p.rollupsMd, renderRollupsMarkdown(rollupStore));
        const vecBytes = vecChanged || !fs.existsSync(p.vectorsStore)
            ? saveVectorStore(vectorStore, p)
            : { rawBytes: 0, compressedBytes: fs.existsSync(p.vectorsStore) ? fs.statSync(p.vectorsStore).size : 0 };
        const graphBytes = saveGraphStore(graphStore, p);
        const resBytes = saveResourceStore(resStore, p);
        totalRaw += itemBytes.rawBytes + rollupBytes.rawBytes + vecBytes.rawBytes + graphBytes.rawBytes + resBytes.rawBytes;
        totalCompressed += itemBytes.compressedBytes + rollupBytes.compressedBytes + vecBytes.compressedBytes + graphBytes.compressedBytes + resBytes.compressedBytes;

        const cognitive = materializeViews(itemStore, graphStore, p);
        writeAtomic(p.cacheFile, JSON.stringify(cache));

        const ratio = totalRaw > 0 ? Math.max(0, Math.round((1 - totalCompressed / totalRaw) * 100)) : 0;
        const nextIndex = {
            version: 2,
            archiveDir: p.root,
            lastRun: Date.now(),
            rawBytes: totalRaw,
            compressedBytes: totalCompressed,
            compressionRatio: ratio,
            cacheHits: hits,
            cacheMisses: misses,
            ingestedItems,
            stagedRollups,
            counts: {
                daily: dailyItems.length,
                weekly: weeklyItems.length,
                monthly: monthlyItems.length,
            },
            cognitive,
            items: {
                daily: dailyItems.reverse().slice(0, 60),
                weekly: weeklyItems.reverse().slice(0, 30),
                monthly: monthlyItems.reverse().slice(0, 24),
            },
        };
        writeAtomic(p.indexFile, JSON.stringify(nextIndex, null, 2) + "\n");
        return nextIndex;
    }

    function getStatus() {
        const p = pathsOf();
        const itemStore = loadItemStore(p);
        const graphStore = loadGraphStore(p);
        const saved = readJsonSafe(p.indexFile, null);
        const cognitive = computeCognitiveStats(itemStore, graphStore);
        return {
            archiveDir: p.root,
            engineVersion: ENGINE_VERSION,
            lastRun: saved?.lastRun || 0,
            compressionRatio: saved?.compressionRatio || 0,
            rawBytes: saved?.rawBytes || 0,
            compressedBytes: saved?.compressedBytes || 0,
            counts: saved?.counts || { daily: 0, weekly: 0, monthly: 0 },
            cognitive,
        };
    }

    function exportSyncBundle({ deviceId = "", deviceName = "", canonical = false } = {}) {
        const p = pathsOf();
        const itemStore = loadItemStore(p);
        const rollupStore = loadRollupStore(p);
        const graphStore = loadGraphStore(p);
        const meta = loadConsolidationMeta(p);

        // Always prioritize ALL active canonical conclusion memories + recent tombstones.
        // Endpoints also forward unconsolidated raw rollups upward to Center for distillation,
        // while Center distributes ONLY clean canonical conclusions downward!
        const activeItems = itemStore.items
            .filter(it => it.status === "active" && resolveRecordKind(it) === "conclusion")
            .sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0))
            .slice(-600);
        const retiredItems = itemStore.items
            .filter(it => it.status === "superseded" || it.status === "deleted")
            .sort((a, b) => (a.updatedAt || a.validTo || 0) - (b.updatedAt || b.validTo || 0))
            .slice(-300);
        const pendingRollups = canonical
            ? []
            : (rollupStore.rollups || [])
                .filter(r => !r.consolidated)
                .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
                .slice(0, 120);

        return {
            version: 4,
            engineVersion: ENGINE_VERSION,
            canonical: Boolean(canonical),
            deviceId,
            deviceName,
            exportedAt: Date.now(),
            consolidation: {
                revision: meta.revision || 0,
                lastConsolidatedAt: meta.lastConsolidatedAt || 0,
                lastMode: meta.lastMode || "idle",
                lastModel: meta.lastModel || "",
                lastSummary: meta.lastSummary || "",
            },
            items: [...retiredItems, ...activeItems],
            pendingRollups,
            entities: graphStore.entities.slice(-450),
            edges: graphStore.edges.slice(-900),
        };
    }

    function mergeSyncBundle(bundle, { isCenter = false, peerName = "" } = {}) {
        if (!bundle || typeof bundle !== "object" || !Array.isArray(bundle.items)) {
            return { itemsAdded: 0, itemsUpdated: 0, entitiesAdded: 0, edgesAdded: 0, edgesUpdated: 0, tombstonesApplied: 0, factKeyConverged: 0 };
        }
        const p = pathsOf();
        ensureDirs(p);
        const itemStore = loadItemStore(p);
        const rollupStore = loadRollupStore(p);
        const graphStore = loadGraphStore(p);
        const isCanonicalFromCenter = !isCenter && bundle.canonical === true;
        const incomingDevice = sanitizeSnippet(bundle.deviceName || peerName || "", 64);

        let rollupsStaged = 0;
        if (isCenter && Array.isArray(bundle.pendingRollups) && bundle.pendingRollups.length) {
            for (const r of bundle.pendingRollups.slice(0, 150)) {
                if (!r || typeof r.l0 !== "string") continue;
                const staged = upsertRawRollup(rollupStore, {
                    ...r,
                    originDevice: r.originDevice || incomingDevice || "",
                });
                if (staged.operation === "ADD" || staged.operation === "UPDATE") rollupsStaged++;
            }
        }

        const itemById = new Map(itemStore.items.map(it => [it.id, it]));
        let itemsAdded = 0;
        let itemsUpdated = 0;
        let tombstonesApplied = 0;
        let factKeyConverged = 0;

        const managedProjNames = resolveManagedProjectNames();
        for (const inc of bundle.items.slice(0, 900)) {
            if (!inc || typeof inc.id !== "string" || typeof inc.l0 !== "string") continue;
            // Compatibility guard: route active raw session episodes from older (<3.5) peers into raw rollups, never polluting conclusion main store!
            if (inc.status === "active" && resolveRecordKind(inc) === "rollup") {
                const staged = upsertRawRollup(rollupStore, {
                    ...inc,
                    id: `rollup_${slugify(inc.id).slice(-10)}`,
                    migratedFromItemId: inc.id,
                    originDevice: inc.originDevice || incomingDevice || "",
                });
                if (staged.operation === "ADD" || staged.operation === "UPDATE") rollupsStaged++;
                continue;
            }
            const cleanProj = inc.project && isValidProjectName(inc.project)
                ? inc.project
                : inferCanonicalProject(inc.project, `${inc.title || ""}\n${inc.l1 || inc.l0}`, managedProjNames);
            const clean = {
                ...inc,
                recordKind: resolveRecordKind(inc),
                project: cleanProj,
                originDevice: sanitizeSnippet(inc.originDevice || incomingDevice || "", 64),
                title: sanitizeSnippet(inc.title || inc.l0, 90),
                l0: sanitizeSnippet(inc.l0, 160),
                l1: scrubSecrets(String(inc.l1 || inc.l0)).slice(0, 1200),
                l2: scrubSecrets(String(inc.l2 || inc.l1 || inc.l0)).slice(0, 12000),
                tags: deriveProjectTopicTags({
                    title: inc.title || inc.l0,
                    content: inc.l2 || inc.l1 || inc.l0,
                    project: cleanProj,
                    bank: inc.bank,
                    category: inc.category,
                    userTags: inc.tags,
                    originDevice: inc.originDevice || incomingDevice || "",
                }),
            };
            const cur = itemById.get(clean.id);
            if (!cur) {
                itemStore.items.push(clean);
                itemById.set(clean.id, clean);
                itemsAdded++;
            } else {
                const incVer = Number(clean.version || 1);
                const curVer = Number(cur.version || 1);
                const incUpd = Number(clean.updatedAt || 0);
                const curUpd = Number(cur.updatedAt || 0);
                const incRetired = clean.status === "deleted" || clean.status === "superseded";
                const curRetired = cur.status === "deleted" || cur.status === "superseded";

                // 1. Tombstones (deleted / superseded) propagate strictly and never resurrect from stale active copies
                if (incRetired && (!curRetired || incVer > curVer || incUpd > curUpd || isCanonicalFromCenter)) {
                    const changed = cur.status !== clean.status
                        || cur.validTo !== (clean.validTo || cur.validTo)
                        || (clean.supersededBy && cur.supersededBy !== clean.supersededBy);
                    cur.status = clean.status;
                    cur.validTo = clean.validTo || cur.validTo || Date.now();
                    if (clean.supersededBy) cur.supersededBy = clean.supersededBy;
                    if (clean.deleteReason) cur.deleteReason = clean.deleteReason;
                    cur.version = Math.max(curVer, incVer);
                    cur.updatedAt = Math.max(curUpd, incUpd);
                    if (changed) {
                        itemsUpdated++;
                        tombstonesApplied++;
                    }
                } else if (curRetired && !incRetired && !isCanonicalFromCenter) {
                    // Local tombstone wins over stale active copy from an endpoint
                    continue;
                } else if (incVer > curVer || (incVer === curVer && incUpd > curUpd) || (isCanonicalFromCenter && incUpd >= curUpd && clean.l2 !== cur.l2)) {
                    Object.assign(cur, clean, {
                        evidence: [...new Set([...(cur.evidence || []), ...(clean.evidence || [])])].slice(0, 20),
                        tags: [...new Set([...(cur.tags || []), ...(clean.tags || [])])].slice(0, 12),
                    });
                    itemsUpdated++;
                }
            }
        }

        // Cross-device factKey convergence: if two distinct active UUIDs share the exact same factKey,
        // keep the canonical / newer winner active and supersede the stale duplicate so all devices converge.
        const incomingIdSet = new Set(bundle.items.map(i => i?.id).filter(Boolean));
        const activeByFactKey = new Map();
        for (const it of itemStore.items) {
            if (it.status !== "active" || !it.factKey) continue;
            const key = JSON.stringify([it.project || "", it.factKey]);
            const list = activeByFactKey.get(key) || [];
            list.push(it);
            activeByFactKey.set(key, list);
        }
        const nowTs = Date.now();
        for (const list of activeByFactKey.values()) {
            if (list.length < 2) continue;
            list.sort((a, b) => {
                if (isCanonicalFromCenter) {
                    const aIn = incomingIdSet.has(a.id) ? 1 : 0;
                    const bIn = incomingIdSet.has(b.id) ? 1 : 0;
                    if (bIn !== aIn) return bIn - aIn;
                }
                return (b.updatedAt || 0) - (a.updatedAt || 0) || (b.version || 1) - (a.version || 1);
            });
            const winner = list[0];
            for (const loser of list.slice(1)) {
                loser.status = "superseded";
                loser.validTo = nowTs;
                loser.supersededBy = winner.id;
                loser.updatedAt = nowTs;
                loser.version = (loser.version || 1) + 1;
                loser.deleteReason = "cross-device factKey convergence";
                factKeyConverged++;
                itemsUpdated++;
            }
        }

        // Canonical Center mental-model/observation alignment: when an Endpoint pulls a consolidated
        // Center revision, retire stale locally-synthesized system reflections that Center no longer keeps active.
        if (isCanonicalFromCenter && Number(bundle.consolidation?.revision || 0) > 0) {
            const centerActiveIds = new Set(bundle.items.filter(i => i?.status === "active").map(i => i.id));
            const centerReflTs = Number(bundle.consolidation?.lastConsolidatedAt || nowTs);
            const hasCenterReflections = bundle.items.some(i => i?.status === "active" && (i.bank === "mental_model" || i.bank === "observation"));
            if (hasCenterReflections) {
                for (const it of itemStore.items) {
                    if (it.status !== "active") continue;
                    if (it.bank !== "mental_model" && it.bank !== "observation") continue;
                    if (it.source !== "system") continue;
                    if (centerActiveIds.has(it.id)) continue;
                    if ((it.updatedAt || 0) > centerReflTs + 60_000) continue;
                    it.status = "superseded";
                    it.validTo = nowTs;
                    it.updatedAt = nowTs;
                    it.version = (it.version || 1) + 1;
                    it.deleteReason = `aligned with center canonical rev #${bundle.consolidation.revision}`;
                    tombstonesApplied++;
                    itemsUpdated++;
                }
            }
        }

        const entById = new Map(graphStore.entities.map(e => [e.id, e]));
        let entitiesAdded = 0;
        for (const ent of Array.isArray(bundle.entities) ? bundle.entities.slice(0, 500) : []) {
            if (!ent || typeof ent.id !== "string" || typeof ent.name !== "string") continue;
            const cur = entById.get(ent.id);
            if (!cur) {
                graphStore.entities.push({ ...ent, name: sanitizeSnippet(ent.name, 64) });
                entById.set(ent.id, graphStore.entities.at(-1));
                entitiesAdded++;
            } else {
                cur.mentions = Math.max(cur.mentions || 1, ent.mentions || 1);
                cur.lastSeenAt = Math.max(cur.lastSeenAt || 0, ent.lastSeenAt || 0);
            }
        }

        const edgeById = new Map(graphStore.edges.map(e => [e.id, e]));
        const edgeByKey = new Map(graphStore.edges.map(e => [`${e.subjectId}|${e.predicate}|${e.objectId}|${e.validFrom || 0}`, e]));
        let edgesAdded = 0;
        let edgesUpdated = 0;
        for (const edge of Array.isArray(bundle.edges) ? bundle.edges.slice(0, 1000) : []) {
            if (!edge || typeof edge.subjectId !== "string" || typeof edge.predicate !== "string" || typeof edge.objectId !== "string") continue;
            const k = `${edge.subjectId}|${edge.predicate}|${edge.objectId}|${edge.validFrom || 0}`;
            const cur = (edge.id && edgeById.get(edge.id)) || edgeByKey.get(k);
            if (!cur) {
                graphStore.edges.push(edge);
                if (edge.id) edgeById.set(edge.id, edge);
                edgeByKey.set(k, edge);
                edgesAdded++;
            } else {
                let changed = false;
                if (edge.validTo && !cur.validTo) {
                    cur.validTo = edge.validTo;
                    cur.supersededBy = edge.supersededBy || cur.supersededBy;
                    changed = true;
                }
                const mergedEv = [...new Set([...(cur.evidence || []), ...(edge.evidence || [])])].slice(0, 20);
                if (mergedEv.length !== (cur.evidence || []).length) {
                    cur.evidence = mergedEv;
                    changed = true;
                }
                if (changed) edgesUpdated++;
            }
        }

        const meta = loadConsolidationMeta(p);
        let metaChanged = false;
        if (isCenter && (itemsAdded || itemsUpdated || rollupsStaged)) {
            meta.pendingCount = (meta.pendingCount || 0) + itemsAdded + itemsUpdated + rollupsStaged;
            if (incomingDevice && !meta.pendingDevices.includes(incomingDevice)) {
                meta.pendingDevices = [...meta.pendingDevices, incomingDevice].slice(-20);
            }
            metaChanged = true;
        }
        if (isCanonicalFromCenter && bundle.consolidation && typeof bundle.consolidation === "object") {
            const cRev = Number(bundle.consolidation.revision || 0);
            if (cRev >= (meta.syncedCenterRevision || 0)) {
                meta.syncedCenterRevision = cRev;
                meta.syncedCenterAt = Number(bundle.consolidation.lastConsolidatedAt || Date.now());
                meta.syncedCenterDevice = incomingDevice || meta.syncedCenterDevice;
                if (bundle.consolidation.lastSummary) {
                    meta.lastSummary = bundle.consolidation.lastSummary;
                }
                if (bundle.consolidation.lastMode && bundle.consolidation.lastMode !== "idle") {
                    meta.lastMode = bundle.consolidation.lastMode;
                    meta.lastModel = bundle.consolidation.lastModel || "";
                }
                metaChanged = true;
            }
        }

        if (rollupsStaged > 0) {
            saveRollupStore(rollupStore, p);
            writeAtomic(p.rollupsMd, renderRollupsMarkdown(rollupStore));
        }
        if (itemsAdded || itemsUpdated || entitiesAdded || edgesAdded || edgesUpdated) {
            saveItemStore(itemStore, p);
            saveGraphStore(graphStore, p);
            materializeViews(itemStore, graphStore, p);
            syncIndexCognitiveStats(itemStore, graphStore, p);
        }
        if (metaChanged) {
            saveConsolidationMeta(meta, p);
            writeAtomic(p.consolidationMd, renderConsolidationMarkdown(meta));
        }

        return { itemsAdded, itemsUpdated, rollupsStaged, entitiesAdded, edgesAdded, edgesUpdated, tombstonesApplied, factKeyConverged };
    }

    /**
     * Center Canonical Memory Consolidation (LLM-powered with deterministic rule fallback).
     * Merges cross-device duplicates, supersedes outdated facts, prunes noise, synthesizes
     * unified mental models, bumps canonical revision, and writes tombstones so all endpoints
     * converge to one clean shared memory on their next sync.
     */
    async function consolidateCenterMemory({ llmConfig = null, embeddingConfig = null, triggerReason = "manual", force = false, deviceName = "" } = {}) {
        const p = pathsOf();
        ensureDirs(p);
        const cfg = normalizeMemoryLlmConfig(llmConfig || {});
        const preSweep = write(() => autoForget({ dryRun: false, cleanNoise: true }), p);
        const check = snapshotGuard(p, ["itemsStore", "rollupsStore", "graphStore", "consolidationMetaFile"]);
        const meta = loadConsolidationMeta(p);
        const itemStore = loadItemStore(p);
        const rollupStore = loadRollupStore(p);
        const graphStore = loadGraphStore(p);

        const activeBase = itemStore.items
            .filter(i => i.status === "active" && resolveRecordKind(i) === "conclusion" && i.bank !== "observation" && i.bank !== "mental_model")
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        const pendingRollups = (rollupStore.rollups || [])
            .filter(r => !r.consolidated)
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        const existingModels = itemStore.items
            .filter(i => i.status === "active" && (i.bank === "mental_model" || i.bank === "observation"));

        const hasNewSinceLast = activeBase.some(i => (i.updatedAt || 0) > (meta.lastConsolidatedAt || 0));
        const hasPending = (meta.pendingCount || 0) > 0 || (preSweep.cleanedCount || 0) > 0 || pendingRollups.length > 0 || hasNewSinceLast;

        if (!force && cfg.onlyWhenChanged && meta.revision > 0 && !hasPending) {
            return {
                skipped: true,
                reason: "no_changes",
                revision: meta.revision,
                meta,
            };
        }

        const now = Date.now();
        const maxPerRun = cfg.maxItemsPerRun || 60;
        const rollupSlice = pendingRollups.slice(0, Math.max(15, Math.floor(maxPerRun * 0.5)));
        const conclusionSlice = activeBase.slice(0, Math.max(15, maxPerRun - rollupSlice.length));
        const candidateItems = [...rollupSlice, ...conclusionSlice];
        const itemById = new Map(itemStore.items.map(it => [it.id, it]));
        const rollupById = new Map(rollupStore.rollups.map(r => [r.id, r]));
        const devices = [...new Set([
            ...(meta.pendingDevices || []),
            ...candidateItems.map(i => i.originDevice).filter(Boolean),
            deviceName,
        ].filter(Boolean))];

        let mode = "rules";
        let usedModel = "";
        let llmError = "";
        let summary = "";
        let usage = { inputTokens: 0, outputTokens: 0 };
        let latencyMs = 0;
        let distilledCount = 0;
        let mergedGroups = 0;
        let supersededCount = preSweep.duplicatesSuperseded?.length || 0;
        let prunedCount = (preSweep.noiseEvicted?.length || 0) + (preSweep.ttlExpired?.length || 0) + (preSweep.bogusModelsEvicted?.length || 0);
        let synthesizedCount = 0;

        const isOllamaLocal = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?/i.test(cfg.baseUrl || "");
        const canCallLlm = Boolean(cfg.enabled && cfg.baseUrl && cfg.model && (cfg.apiKey || isOllamaLocal) && candidateItems.length > 0);

        const retireAs = (it, status, reason, supersededBy = null) => {
            if (!it || it.status !== "active") return false;
            it.status = status;
            it.validTo = now;
            it.updatedAt = now;
            it.version = (it.version || 1) + 1;
            if (supersededBy) it.supersededBy = supersededBy;
            it.deleteReason = sanitizeSnippet(reason || "center consolidation", 120);
            for (const edge of graphStore.edges) {
                if (!edge.validTo && Array.isArray(edge.evidence) && edge.evidence.length === 1 && edge.evidence[0] === it.id) {
                    edge.validTo = now;
                    if (supersededBy) edge.supersededBy = supersededBy;
                }
            }
            return true;
        };

        if (canCallLlm) {
            try {
                const llmRes = await runLlmConsolidationPlan(cfg, candidateItems, { devices, existingModels });
                mode = "llm";
                usedModel = llmRes.model || cfg.model;
                usage = llmRes.usage || usage;
                latencyMs = llmRes.latencyMs || 0;
                const plan = llmRes.plan || {};
                summary = plan.summary || "大模型已完成全端记忆蒸馏与整合压缩。";

                const createdIds = new Set();

                // Apply Hindsight Rollup -> Conclusion distillations
                for (const d of (plan.distillations || []).slice(0, 20)) {
                    const srcRollupIds = Array.isArray(d?.sourceRollupIds)
                        ? [...new Set(d.sourceRollupIds.filter(id => rollupById.has(id)))]
                        : [];
                    const body = scrubSecrets(String(d?.l2 || d?.l1 || d?.l0 || "")).trim();
                    if (body.length < 16) continue;
                    const srcRollups = srcRollupIds.map(id => rollupById.get(id)).filter(Boolean);
                    const distProj = d.project || srcRollups.find(r => r.project)?.project || "";
                    const distBank = VALID_BANKS.has(d.bank) ? d.bank : (srcRollups[0]?.bank || "world");
                    const retained = retain({
                        title: d.title || srcRollups[0]?.title || "蒸馏结论",
                        content: body,
                        l0: d.l0,
                        l1: d.l1,
                        l2: body,
                        bank: distBank,
                        recordKind: "conclusion",
                        scope: distProj ? "project" : "user",
                        project: distProj,
                        factKey: d.factKey ? slugify(d.factKey) : (srcRollups.length === 1 && srcRollups[0].factKey ? `distilled:${srcRollups[0].factKey}` : ""),
                        tags: Array.isArray(d.tags) ? d.tags : [],
                        confidence: Number.isFinite(Number(d.confidence)) ? Number(d.confidence) : 0.88,
                        sourceRollupIds: srcRollupIds,
                        source: "system",
                        originChannel: "rollup-distilled",
                        originDevice: deviceName || "center",
                        timestamp: now,
                    }, { _itemStore: itemStore, _graphStore: graphStore, _deferPersist: true });
                    createdIds.add(retained.item.id);
                    itemById.set(retained.item.id, itemStore.items.find(x => x.id === retained.item.id) || retained.item);
                    for (const r of srcRollups) {
                        r.consolidated = true;
                        r.consolidatedInto = [...new Set([...(r.consolidatedInto || []), retained.item.id])].slice(0, 10);
                    }
                    distilledCount++;
                }
                // Mark evaluated rollups as consolidated so trivial/non-reusable rollups do not re-trigger LLM endlessly
                for (const r of rollupSlice) {
                    r.consolidated = true;
                }

                // Apply merges: create 1 canonical consolidated item & supersede every source fragment
                for (const m of (plan.merges || []).slice(0, 20)) {
                    const srcIds = Array.isArray(m?.sourceIds) ? [...new Set(m.sourceIds.filter(id => typeof id === "string"))] : [];
                    const validSources = srcIds.map(id => itemById.get(id)).filter(it => it && it.status === "active");
                    if (validSources.length < 2) continue;
                    const body = scrubSecrets(String(m.l2 || m.l1 || m.l0 || "")).trim();
                    if (body.length < 16) continue;
                    const mergedTags = [
                        ...(Array.isArray(m.tags) ? m.tags : []),
                        ...validSources.flatMap(s => s.tags || []),
                    ];
                    const mergedProject = m.project || validSources.find(s => s.project)?.project || "";
                    const mergedBank = VALID_BANKS.has(m.bank) ? m.bank : validSources[0].bank;
                    const retained = retain({
                        title: m.title || validSources[0].title,
                        content: body,
                        l0: m.l0,
                        l1: m.l1,
                        l2: body,
                        bank: mergedBank,
                        recordKind: "conclusion",
                        scope: mergedProject ? "project" : "user",
                        project: mergedProject,
                        factKey: m.factKey ? slugify(m.factKey) : "",
                        tags: mergedTags,
                        confidence: Number.isFinite(Number(m.confidence)) ? Number(m.confidence) : 0.92,
                        evidence: validSources.map(s => s.id),
                        source: "system",
                        originChannel: "shared",
                        originDevice: deviceName || "center",
                        timestamp: now,
                    }, { _itemStore: itemStore, _graphStore: graphStore, _deferPersist: true });

                    const newId = retained.item.id;
                    createdIds.add(newId);
                    itemById.set(newId, itemStore.items.find(x => x.id === newId) || retained.item);
                    for (const src of validSources) {
                        if (src.id !== newId && retireAs(src, "superseded", `LLM merged into ${newId}`, newId)) {
                            supersededCount++;
                        }
                    }
                    mergedGroups++;
                }

                // Apply explicit supersedes
                for (const s of (plan.supersedes || []).slice(0, 30)) {
                    const oldIt = itemById.get(s?.supersededId);
                    const winIt = itemById.get(s?.winnerId);
                    if (!oldIt || !winIt || oldIt.id === winIt.id || oldIt.status !== "active") continue;
                    if (retireAs(oldIt, "superseded", s.reason || "superseded by newer memory", winIt.id)) {
                        winIt.evidence = [...new Set([...(winIt.evidence || []), oldIt.id])].slice(0, 20);
                        winIt.updatedAt = now;
                        winIt.version = (winIt.version || 1) + 1;
                        supersededCount++;
                    }
                }

                // Apply prunes (never prune newly created items or curated child-node Hermes context memories)
                for (const pr of (plan.prunes || []).slice(0, 40)) {
                    if (!pr?.id || createdIds.has(pr.id)) continue;
                    const target = itemById.get(pr.id);
                    if (target && target.originChannel === "hermes-memory") continue;
                    if (target && target.status === "active" && retireAs(target, "deleted", pr.reason || "pruned by center LLM")) {
                        prunedCount++;
                    }
                }

                // Apply high-level cross-device syntheses
                for (const syn of (plan.syntheses || []).slice(0, 6)) {
                    const body = scrubSecrets(String(syn?.l2 || syn?.l1 || syn?.l0 || "")).trim();
                    if (body.length < 20) continue;
                    const synBank = VALID_BANKS.has(syn.bank) ? syn.bank : "mental_model";
                    const synProj = syn.project ? sanitizeSnippet(syn.project, 64) : "";
                    const evIds = Array.isArray(syn.evidenceIds)
                        ? syn.evidenceIds.filter(id => itemById.has(id)).slice(0, 20)
                        : [];
                    retain({
                        title: syn.title || (synProj ? `${synProj} 跨端综合认知` : "跨端综合记忆洞察"),
                        content: body,
                        l0: syn.l0,
                        l1: syn.l1,
                        l2: body,
                        bank: synBank,
                        recordKind: "conclusion",
                        scope: synProj ? "project" : "user",
                        project: synProj,
                        category: (synBank === "mental_model" || synBank === "observation") ? "observations" : undefined,
                        factKey: syn.factKey ? slugify(syn.factKey) : `center:${synBank}:${slugify(synProj || syn.title || "summary")}`,
                        tags: Array.isArray(syn.tags) ? syn.tags : [],
                        confidence: 0.92,
                        evidence: evIds,
                        source: "system",
                        originChannel: "shared",
                        originDevice: deviceName || "center",
                        timestamp: now,
                    }, { _itemStore: itemStore, _graphStore: graphStore, _deferPersist: true });
                    synthesizedCount++;
                }
            } catch (err) {
                llmError = err?.message || "大模型调用失败，已自动降级为本地规则整理";
                mode = "fallback-rules";
            }
        }

        // Deterministic rule-based rollup distillation + cross-device dedup (when rules mode or LLM fallback)
        if (mode !== "llm") {
            // 1. Distill high-signal raw rollups into concise conclusion memories (ignoring trivial/noise sessions)
            for (const r of rollupSlice) {
                const body = String(r.l2 || r.l1 || "").trim();
                const hasSubstantiveOutput = Array.isArray(r.outputs) && r.outputs.some(o => String(o || "").trim().length >= 24);
                const reusable = !isNoiseMemoryText(r.title || body) && (hasSubstantiveOutput || isReusableMemoryCandidate(body));
                if (reusable) {
                    const outText = hasSubstantiveOutput ? r.outputs.join("\n") : (r.l1 || r.l0);
                    const retained = retain({
                        title: r.title,
                        content: `${r.l1}\n\n${outText}`.slice(0, 1200),
                        l0: r.l0,
                        l1: r.l1,
                        l2: `${r.l1}\n\n${outText}`.slice(0, 1800),
                        bank: VALID_BANKS.has(r.bank) ? r.bank : classifyBank(body, "", { allowReflection: false }),
                        recordKind: "conclusion",
                        scope: r.project ? "project" : "user",
                        project: r.project || "",
                        factKey: r.factKey ? `distilled:${r.factKey}` : "",
                        tags: r.tags || [],
                        confidence: 0.84,
                        sourceRollupIds: [r.id],
                        source: r.source || "system",
                        originChannel: "rollup-distilled",
                        originDevice: r.originDevice || deviceName || "center",
                        timestamp: r.updatedAt || now,
                    }, { _itemStore: itemStore, _graphStore: graphStore, _deferPersist: true });
                    r.consolidatedInto = [...new Set([...(r.consolidatedInto || []), retained.item.id])].slice(0, 10);
                    distilledCount++;
                }
                r.consolidated = true;
            }

            // 2. Cross-device near-duplicate consolidation across active conclusions
            const activeRuleList = itemStore.items
                .filter(i => i.status === "active" && resolveRecordKind(i) === "conclusion" && i.bank !== "observation" && i.bank !== "mental_model")
                .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
            const tokenCache = new Map();
            const getToks = (it) => {
                let t = tokenCache.get(it.id);
                if (!t) {
                    t = tokenize(`${it.title} ${it.l1}`);
                    tokenCache.set(it.id, t);
                }
                return t;
            };
            for (let i = 0; i < activeRuleList.length; i++) {
                const keep = activeRuleList[i];
                if (keep.status !== "active") continue;
                for (let j = i + 1; j < activeRuleList.length; j++) {
                    const dup = activeRuleList[j];
                    if (dup.status !== "active") continue;
                    if (keep.bank !== dup.bank) continue;
                    if ((keep.originChannel === "hermes-memory" || dup.originChannel === "hermes-memory") && (keep.factKey || "") !== (dup.factKey || "")) continue;
                    if ((keep.project || "").toLowerCase() !== (dup.project || "").toLowerCase()) continue;
                    const sim = jaccardSimilarity(getToks(keep), getToks(dup));
                    if (sim >= 0.72) {
                        keep.evidence = [...new Set([...(keep.evidence || []), dup.id])].slice(0, 20);
                        keep.tags = deriveProjectTopicTags({
                            title: keep.title,
                            content: keep.l2,
                            project: keep.project,
                            bank: keep.bank,
                            userTags: [...(keep.tags || []), ...(dup.tags || [])],
                        });
                        keep.updatedAt = now;
                        keep.version = (keep.version || 1) + 1;
                        if (retireAs(dup, "superseded", `cross-device rule merge (sim=${sim.toFixed(2)})`, keep.id)) {
                            supersededCount++;
                            mergedGroups++;
                        }
                    }
                }
            }
            if (!summary) {
                summary = `规则引擎已整理 ${candidateItems.length} 条记录（蒸馏结论 ${distilledCount} 条，合并 ${mergedGroups} 组，替代 ${supersededCount} 条，清理 ${prunedCount} 条）。`;
            }
        }

        const result = write(() => {
            check();
            // Refresh Hindsight reflections & mental models based on consolidated canonical store
            if (itemStore.items.some(i => i.status === "active")) {
                reflect({ _itemStore: itemStore, _graphStore: graphStore, _deferPersist: true });
            }

            saveItemStore(itemStore, p);
            saveRollupStore(rollupStore, p);
            writeAtomic(p.rollupsMd, renderRollupsMarkdown(rollupStore));
            saveGraphStore(graphStore, p);
            const cogStats = materializeViews(itemStore, graphStore, p);
            syncIndexCognitiveStats(itemStore, graphStore, p);

            const nextRevision = (meta.revision || 0) + 1;
            const stats = {
                inputCount: candidateItems.length,
                distilledCount,
                mergedGroups,
                supersededCount,
                prunedCount,
                synthesizedCount,
                activeAfter: cogStats.activeItems,
                inputTokens: usage.inputTokens || 0,
                outputTokens: usage.outputTokens || 0,
                latencyMs,
            };
            const nextMeta = {
                ...meta,
                revision: nextRevision,
                lastConsolidatedAt: now,
                lastMode: mode,
                lastModel: usedModel,
                lastSummary: summary,
                lastTriggerReason: triggerReason,
                lastError: llmError,
                pendingCount: 0,
                pendingDevices: [],
                lastStats: stats,
                history: [
                    ...(meta.history || []),
                    {
                        revision: nextRevision,
                        at: now,
                        mode,
                        model: usedModel,
                        triggerReason,
                        summary,
                        ...stats,
                    },
                ].slice(-20),
            };
            saveConsolidationMeta(nextMeta, p);
            writeAtomic(p.consolidationMd, renderConsolidationMarkdown(nextMeta));

            return {
                skipped: false,
                revision: nextRevision,
                mode,
                model: usedModel,
                summary,
                error: llmError,
                stats,
                meta: nextMeta,
                cognitive: cogStats,
            };
        }, p);
        try {
            await reindexEmbeddings({ embeddingConfig, force: false, includeRollups: true, allowFallback: true });
        } catch { /* embeddings can be retried independently */ }
        if (skillEvolution && !result.skipped) {
            try {
                const diffChanges = itemStore.items
                    .filter(it => it.updatedAt === now || it.validTo === now)
                    .slice(0, 60)
                    .map(it => ({
                        itemId: it.id,
                        uri: it.uri,
                        action: it.status === "superseded" ? "SUPERSEDE" : (it.version > 1 ? "UPDATE" : "ADD"),
                        beforeVersion: it.version > 1 ? it.version - 1 : null,
                        afterVersion: it.version || 1,
                        beforeSummary: it.revisions?.length ? (it.revisions[it.revisions.length - 1]?.l0 || "") : "",
                        afterSummary: it.l0 || it.title || "",
                        reason: result.summary || triggerReason || "consolidation",
                        evidenceUris: (it.evidence || []).map(id => id.startsWith("qlex://") ? id : `qlex://items/${id}`),
                    }));
                skillEvolution.recordConsolidationDiff({
                    revision: result.revision,
                    project: "",
                    taskStatus: "consolidated",
                    triggerReason,
                    changes: diffChanges,
                });
            } catch { /* diff recording is best-effort */ }
        }
        return result;
    }

    function getConsolidationStatus() {
        return loadConsolidationMeta(pathsOf());
    }

    function readConsolidationReport() {
        const p = pathsOf();
        const meta = loadConsolidationMeta(p);
        const content = fs.existsSync(p.consolidationMd)
            ? fs.readFileSync(p.consolidationMd, "utf8")
            : renderConsolidationMarkdown(meta);
        return {
            kind: "consolidation",
            key: `中心整理报告 #${meta.revision || 0}`,
            mdPath: p.consolidationMd,
            rawBytes: Buffer.byteLength(content),
            compressedBytes: Buffer.byteLength(content),
            content,
            meta,
        };
    }

    /**
     * Auto-Forget Lifecycle Sweep (agentmemory-inspired: TTL expiry, shell/noise/bogus-model hygiene, duplicate supersede, dormant eviction)
     */
    function autoForget({ dryRun = false, dormantDays = 45, cleanNoise = true } = {}) {
        const p = pathsOf();
        if (!dryRun) ensureDirs(p);
        const itemStore = loadItemStore(p);
        const graphStore = loadGraphStore(p);
        const now = Date.now();

        const ttlExpired = [];
        const dormantEvicted = [];
        const noiseEvicted = [];
        const bogusModelsEvicted = [];
        const duplicatesSuperseded = [];
        const reclassified = [];
        const contradictions = [];
        const active = itemStore.items.filter(i => i.status === "active");

        const retireItem = (it, status, reason, supersededBy = null) => {
            if (dryRun) return;
            it.status = status;
            it.validTo = now;
            it.updatedAt = now;
            it.version = (it.version || 1) + 1;
            if (supersededBy) it.supersededBy = supersededBy;
            it.deleteReason = reason;
            for (const edge of graphStore.edges) {
                if (!edge.validTo && Array.isArray(edge.evidence) && edge.evidence.length === 1 && edge.evidence[0] === it.id) {
                    edge.validTo = now;
                }
            }
        };

        // 1. TTL expiry sweep
        for (const it of active) {
            if (it.forgetAfter && it.forgetAfter <= now) {
                ttlExpired.push({ id: it.id, uri: it.uri, title: it.title, forgetAfter: it.forgetAfter });
                retireItem(it, "deleted", "auto-forget TTL expired");
            }
        }

        // 2. Shell, noise & bogus auto-reflection hygiene sweep
        if (cleanNoise) {
            const LOG_SOURCES = new Set(["codex", "claude", "hermes", "antigravity", "dsh", "workbuddy", "zcode", "t3code", "orca"]);
            const seenSysReflectionKeys = new Set();

            // 2a. Clean collector-sourced raw chat shells, URL/file/wrapper noise, and bogus collector observations
            for (const it of itemStore.items) {
                if (it.status !== "active") continue;
                const isLogSource = LOG_SOURCES.has(it.source);
                const isAutoIngested = it.originChannel === "import" ||
                    (isLogSource && (
                        (Array.isArray(it.tags) && it.tags.some(t => /^\d{4}-\d{2}-\d{2}$/.test(String(t)))) ||
                        !it.originChannel || it.originChannel === "agent"
                    ));

                if (it.bank === "observation" && it.source !== "system") {
                    // Raw chat prompts misclassified as `observation` (e.g. `@file:...`, `[File:...]`, `整理...PPT`)
                    noiseEvicted.push({ id: it.id, uri: it.uri, title: it.title, source: it.source, reason: "collector_observation" });
                    retireItem(it, "deleted", "auto-forget non-system observation noise");
                    continue;
                }
                if (it.bank === "observation" || it.bank === "mental_model") continue;
                // Structured session episodes & curated Hermes/Orca memory files are protected from chat-shell noise eviction
                if (it.originChannel === "episode" || it.memoryType === "episode" || it.originChannel === "hermes-memory") continue;
                if (!isAutoIngested) continue;

                const text = String(it.l2 || it.l1 || it.title || "").trim();
                const isShellOrNoise = isNoiseMemoryText(text) || !isReusableMemoryCandidate(text) || isEmptyShellItem(it);
                if (isShellOrNoise) {
                    noiseEvicted.push({ id: it.id, uri: it.uri, title: it.title, source: it.source, reason: isEmptyShellItem(it) ? "empty_shell" : "noise" });
                    retireItem(it, "deleted", "auto-forget shell/noise filter");
                    continue;
                }
                // Fix misclassified preference/classification rules previously routed to `experience`
                if (it.bank === "experience" && classifyBank(text, "", { allowReflection: false }) === "opinion") {
                    reclassified.push({ id: it.id, title: it.title, from: "experience", to: "opinion" });
                    if (!dryRun) {
                        it.bank = "opinion";
                        it.memoryType = "preference";
                        it.category = "preferences";
                        it.tier = "semantic";
                        it.version = (it.version || 1) + 1;
                        it.updatedAt = now;
                    }
                }
            }

            // 2b. Deduplicate remaining active non-reflection near-duplicates across scopes (mark older duplicate as superseded!)
            const evictedIds = new Set([...ttlExpired, ...noiseEvicted].map(x => x.id));
            const liveNonRefl = itemStore.items
                .filter(i => i.status === "active" && !evictedIds.has(i.id) && i.bank !== "observation" && i.bank !== "mental_model");
            const dedupTokMap = new Map(liveNonRefl.map(m => [m.id, tokenize(`${m.title} ${m.l1}`)]));
            const supersededInPass = new Set();
            for (let i = 0; i < liveNonRefl.length; i++) {
                const a = liveNonRefl[i];
                if (supersededInPass.has(a.id)) continue;
                for (let j = i + 1; j < liveNonRefl.length; j++) {
                    const b = liveNonRefl[j];
                    if (supersededInPass.has(b.id) || (a.project || "") !== (b.project || "")) continue;
                    if (a.originChannel === "hermes-memory" || b.originChannel === "hermes-memory") {
                        if ((a.factKey || "") !== (b.factKey || "")) continue;
                    }
                    const sameText = a.l2.trim().toLowerCase() === b.l2.trim().toLowerCase();
                    const sim = sameText ? 1 : jaccardSimilarity(dedupTokMap.get(a.id), dedupTokMap.get(b.id));
                    if (sim >= 0.85) {
                        // Keep richer / newer item as winner, supersede older copy
                        const aScore = (a.l2.length || 0) + (a.project ? 20 : 0) + (a.originChannel !== "import" ? 50 : 0);
                        const bScore = (b.l2.length || 0) + (b.project ? 20 : 0) + (b.originChannel !== "import" ? 50 : 0);
                        const winner = bScore > aScore || (bScore === aScore && (b.updatedAt || 0) >= (a.updatedAt || 0)) ? b : a;
                        const loser = winner === b ? a : b;
                        supersededInPass.add(loser.id);
                        duplicatesSuperseded.push({ id: loser.id, title: loser.title, supersededBy: winner.id, similarity: Number(sim.toFixed(2)) });
                        retireItem(loser, "superseded", "auto-forget duplicate superseded", winner.id);
                        if (loser === a) break;
                    }
                }
            }

            // 2c. Retire bogus auto-generated mental_models (invalid directory names like gu/new-chat/Documents/qijingchun or insufficient surviving evidence) and duplicate observations
            const survivingIds = new Set(itemStore.items
                .filter(i => i.status === "active" && !evictedIds.has(i.id) && !supersededInPass.has(i.id) && i.bank !== "mental_model" && i.bank !== "observation")
                .map(i => i.id));
            const survivingByProject = new Map();
            for (const it of itemStore.items) {
                if (!survivingIds.has(it.id) || !it.project) continue;
                survivingByProject.set(it.project, (survivingByProject.get(it.project) || 0) + 1);
            }
            for (const it of [...itemStore.items].reverse()) {
                if (it.status !== "active" || evictedIds.has(it.id)) continue;
                if (it.bank === "mental_model" && it.source === "system") {
                    if (it.project && (!isValidProjectName(it.project) || (survivingByProject.get(it.project) || 0) < 2)) {
                        bogusModelsEvicted.push({ id: it.id, title: it.title, project: it.project });
                        retireItem(it, "deleted", "auto-forget invalid/empty project mental_model");
                        continue;
                    }
                    const k = JSON.stringify([it.project || "", it.factKey || it.title]);
                    if (seenSysReflectionKeys.has(k)) {
                        bogusModelsEvicted.push({ id: it.id, title: it.title, project: it.project, reason: "duplicate_model" });
                        retireItem(it, "deleted", "auto-forget duplicate mental_model");
                        continue;
                    }
                    seenSysReflectionKeys.add(k);
                } else if (it.bank === "observation" && it.source === "system") {
                    const k = `obs:${it.title}`;
                    if (seenSysReflectionKeys.has(k)) {
                        bogusModelsEvicted.push({ id: it.id, title: it.title, reason: "duplicate_observation" });
                        retireItem(it, "deleted", "auto-forget duplicate observation");
                        continue;
                    }
                    seenSysReflectionKeys.add(k);
                }
            }
        }

        // 3. Dormant low-value working-tier eviction
        const remainingActive = itemStore.items.filter(i => i.status === "active");
        for (const it of remainingActive) {
            const tier = it.tier || classifyTier(it.bank, it.category, it.scope, it.memoryType);
            const ret = computeRetention(it, now);
            if (tier === "working" && ret.temperature === "dormant" && ret.ageDays >= dormantDays) {
                dormantEvicted.push({ id: it.id, uri: it.uri, title: it.title, retentionScore: ret.retentionScore, ageDays: ret.ageDays });
                retireItem(it, "superseded", "auto-forget dormant working memory");
            }
        }

        // 4. Contradiction detector across surviving active non-reflection memories
        const previewRemoved = new Set([...ttlExpired, ...noiseEvicted, ...bogusModelsEvicted, ...duplicatesSuperseded, ...dormantEvicted].map(x => x.id));
        const pool = itemStore.items
            .filter(i => i.status === "active" && !previewRemoved.has(i.id) && i.bank !== "observation" && i.bank !== "mental_model")
            .slice(-250);
        const tokCache = new Map(pool.map(m => [m.id, tokenize(`${m.title} ${m.l1}`)]));
        for (let i = 0; i < pool.length; i++) {
            for (let j = i + 1; j < pool.length; j++) {
                const a = pool[i];
                const b = pool[j];
                if (a.scope !== b.scope || (a.project || "") !== (b.project || "")) continue;
                const sim = jaccardSimilarity(tokCache.get(a.id), tokCache.get(b.id));
                const negDiff = (/(?:不要|禁止|不用|弃用|avoid|never|not|don't)/i.test(a.l1)) !== (/(?:不要|禁止|不用|弃用|avoid|never|not|don't)/i.test(b.l1));
                if (sim >= 0.78 || (sim >= 0.52 && negDiff)) {
                    contradictions.push({
                        memoryA: { id: a.id, title: a.title, updatedAt: a.updatedAt },
                        memoryB: { id: b.id, title: b.title, updatedAt: b.updatedAt },
                        similarity: Number(sim.toFixed(2)),
                        reason: negDiff ? "polarity_conflict" : "near_duplicate_conflict",
                    });
                    if (contradictions.length >= 20) break;
                }
            }
            if (contradictions.length >= 20) break;
        }

        const totalMutated = ttlExpired.length + dormantEvicted.length + noiseEvicted.length + bogusModelsEvicted.length + duplicatesSuperseded.length + reclassified.length;
        if (!dryRun && totalMutated > 0) {
            saveItemStore(itemStore, p);
            saveGraphStore(graphStore, p);
            materializeViews(itemStore, graphStore, p);
            syncIndexCognitiveStats(itemStore, graphStore, p);
        }

        return {
            dryRun,
            ttlExpired,
            noiseEvicted,
            bogusModelsEvicted,
            duplicatesSuperseded,
            reclassified,
            dormantEvicted,
            contradictions,
            cleanedCount: dryRun ? 0 : (ttlExpired.length + dormantEvicted.length + noiseEvicted.length + bogusModelsEvicted.length + duplicatesSuperseded.length),
        };
    }

    /**
     * Hindsight Layout Migration (Safe, Backup-First, Idempotent):
     *  1. Backs up existing items/store.json.gz & graph/graph.json.gz to backups/
     *  2. Migrates legacy active `episode` raw session items from main store -> rollups/raw-episodes.json.gz
     *  3. Normalizes project names & rewrites session/date/tool tags into stable project+topic tags
     *  4. Rebuilds local builtin multilingual vectors (or prepares store for external model reindex)
     */
    function migrateToHindsightLayout({ backup = true, dryRun = false } = {}) {
        const p = pathsOf();
        if (!dryRun) ensureDirs(p);
        const itemStore = loadItemStore(p);
        const rollupStore = loadRollupStore(p);
        const graphStore = loadGraphStore(p);
        const vectorStore = loadVectorStore(p);
        const managedProjects = resolveManagedProjectNames();
        const now = Date.now();

        let backupDir = null;
        if (backup && !dryRun) {
            const stamp = new Date(now).toISOString().replace(/[:.]/g, "-").slice(0, 19);
            backupDir = path.join(p.backupsDir, `pre-hindsight-${stamp}`);
            fs.mkdirSync(backupDir, { recursive: true });
            if (fs.existsSync(p.itemsStore)) fs.copyFileSync(p.itemsStore, path.join(backupDir, "store.json.gz"));
            if (fs.existsSync(p.graphStore)) fs.copyFileSync(p.graphStore, path.join(backupDir, "graph.json.gz"));
            if (fs.existsSync(p.rollupsStore)) fs.copyFileSync(p.rollupsStore, path.join(backupDir, "raw-episodes.json.gz"));
            if (fs.existsSync(p.vectorsStore)) fs.copyFileSync(p.vectorsStore, path.join(backupDir, "embeddings.json.gz"));
        }

        const beforeActive = itemStore.items.filter(i => i.status === "active").length;
        let migratedEpisodes = 0;
        let retaggedConclusions = 0;
        let projectsNormalized = 0;

        for (const it of itemStore.items) {
            if (it.status !== "active") continue;
            if (it.originChannel === "episode" || it.memoryType === "episode") {
                migratedEpisodes++;
                if (!dryRun) {
                    upsertRawRollup(rollupStore, {
                        ...it,
                        id: `rollup_${slugify(it.id).slice(-10)}`,
                        migratedFromItemId: it.id,
                        consolidated: false,
                    }, it.updatedAt || now);
                    it.status = "deleted";
                    it.validTo = now;
                    it.updatedAt = now;
                    it.version = (it.version || 1) + 1;
                    it.deleteReason = "migrated to raw rollup layer (Hindsight)";
                }
                continue;
            }

            // Conclusion item: normalize shell projects & rewrite session/date/tool tags to stable project+topic tags
            const nextProj = it.project && isValidProjectName(it.project)
                ? it.project
                : inferCanonicalProject(it.project, `${it.title || ""}\n${it.l1 || it.l2 || ""}`, managedProjects);
            const nextTags = deriveProjectTopicTags({
                title: it.title,
                content: it.l2 || it.l1 || it.l0,
                project: nextProj,
                bank: it.bank,
                category: it.category,
                userTags: it.tags,
                originDevice: it.originDevice || "",
            });
            const projChanged = nextProj !== (it.project || "");
            const tagsChanged = JSON.stringify(nextTags) !== JSON.stringify(it.tags || []);
            if (projChanged) projectsNormalized++;
            if (tagsChanged || it.recordKind !== "conclusion") retaggedConclusions++;
            if (!dryRun) {
                it.recordKind = "conclusion";
                if (projChanged) {
                    it.project = nextProj;
                    if (nextProj && it.scope === "user" && it.bank !== "mental_model" && it.bank !== "opinion") {
                        it.scope = "project";
                    }
                }
                it.tags = nextTags;
                if (projChanged || tagsChanged) {
                    it.updatedAt = now;
                    it.version = (it.version || 1) + 1;
                }
            }
        }

        // Also clean tags on existing rollups
        let retaggedRollups = 0;
        for (const r of rollupStore.rollups || []) {
            const nextProj = r.project && isValidProjectName(r.project)
                ? r.project
                : inferCanonicalProject(r.project, `${r.title || ""}\n${r.l1 || r.l2 || ""}`, managedProjects);
            const nextTags = deriveProjectTopicTags({
                title: r.title,
                content: r.l2 || r.l1 || r.l0,
                project: nextProj,
                bank: r.bank,
                userTags: r.tags,
                originDevice: r.originDevice || "",
            });
            if (JSON.stringify(nextTags) !== JSON.stringify(r.tags || []) || nextProj !== (r.project || "")) {
                retaggedRollups++;
                if (!dryRun) {
                    r.project = nextProj;
                    r.tags = nextTags;
                }
            }
        }

        let vectorsUpdated = 0;
        if (!dryRun) {
            for (const it of itemStore.items) {
                if (it.status === "active" && upsertItemVectorSync(vectorStore, it)) vectorsUpdated++;
            }
            for (const r of rollupStore.rollups || []) {
                if (upsertItemVectorSync(vectorStore, r)) vectorsUpdated++;
            }
            saveItemStore(itemStore, p);
            saveRollupStore(rollupStore, p);
            writeAtomic(p.rollupsMd, renderRollupsMarkdown(rollupStore));
            saveVectorStore(vectorStore, p);
            saveGraphStore(graphStore, p);
            materializeViews(itemStore, graphStore, p);
            syncIndexCognitiveStats(itemStore, graphStore, p);
        }

        const afterActive = dryRun
            ? beforeActive - migratedEpisodes
            : itemStore.items.filter(i => i.status === "active").length;

        return {
            dryRun,
            backupDir,
            beforeActive,
            afterActive,
            migratedEpisodes,
            rollupsTotal: (rollupStore.rollups || []).length + (dryRun ? migratedEpisodes : 0),
            retaggedConclusions,
            retaggedRollups,
            projectsNormalized,
            vectorsUpdated,
        };
    }

    /**
     * Engram Galaxy 3D Graph Exporter (for QLEX Desktop 3D View & Obsidian `qlex-memory-galaxy` Plugin)
     * Exports a rich celestial graph: Project Cluster Hubs + Conclusion Stars/Planets + Filtered Entities
     * + Optional Raw Rollups + Temporal Evolution Edges + Evidence Provenance + Multilingual Semantic Links.
     */
    function exportGraph3D({
        project,
        includeRollups = false,
        includeHistory = !project,
        includeEntities = true,
        includeSemanticEdges = true,
        semanticThreshold = 0.56,
        asOf = null,
        maxNodes = 360,
    } = {}) {
        const p = pathsOf();
        const itemStore = loadItemStore(p);
        const rollupStore = loadRollupStore(p);
        const opts = { project, includeHistory, asOf };
        itemStore.items = itemStore.items.filter(i => visible(i, opts));
        rollupStore.rollups = rollupStore.rollups.filter(i => visible(i, opts));
        const graphStore = visibleGraph(loadGraphStore(p), itemStore.items, opts);
        const vectorStore = loadVectorStore(p);
        const now = Date.now();
        const asOfTs = parseTimestamp(asOf, null);

        const nodes = [];
        const edges = [];
        const nodeMap = new Map();
        const edgeDedup = new Set();

        const addNode = (node) => {
            if (!node || !node.id || nodeMap.has(node.id)) return nodeMap.get(node?.id);
            nodeMap.set(node.id, node);
            nodes.push(node);
            return node;
        };
        const addEdge = (edge) => {
            if (!edge || !edge.source || !edge.target || edge.source === edge.target) return;
            if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) return;
            const key = `${edge.kind}:${edge.source}->${edge.target}:${edge.predicate || ""}`;
            if (edgeDedup.has(key)) return;
            edgeDedup.add(key);
            edges.push(edge);
        };

        // 1. Conclusions (active + optional superseded history)
        const memPool = itemStore.items.filter(it => {
            if (it.status === "deleted") return false;
            if (resolveRecordKind(it) !== "conclusion") return false;
            if (asOfTs) {
                const vf = it.validFrom || it.recordedAt || 0;
                if (vf > asOfTs) return false;
                if (it.validTo && it.validTo <= asOfTs) return false;
                return true;
            }
            if (!includeHistory && it.status !== "active") return false;
            return true;
        }).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, Math.floor(maxNodes * 0.65));

        const clusterCounts = new Map();
        for (const it of memPool) {
            const ret = computeRetention(it, now);
            const clusterKey = it.project && isValidProjectName(it.project) ? it.project : "全局记忆";
            clusterCounts.set(clusterKey, (clusterCounts.get(clusterKey) || 0) + 1);
            const kind = it.bank === "mental_model"
                ? "mental_model"
                : it.bank === "observation"
                    ? "observation"
                    : resolveMemoryLayer(it) === "lesson"
                        ? "lesson"
                        : (it.bank || "world");
            addNode({
                id: it.id,
                uri: it.uri || `qlex://items/${it.id}`,
                label: sanitizeSnippet(it.title || it.l0, 44),
                title: it.title || it.l0,
                kind,
                recordKind: "conclusion",
                bank: it.bank || "world",
                cluster: clusterKey,
                project: it.project || "",
                tags: it.tags || [],
                status: it.status,
                confidence: it.confidence ?? 0.85,
                retentionScore: ret.retentionScore,
                temperature: ret.temperature,
                salience: Number(computeItemSalience(it).toFixed(3)),
                validFrom: it.validFrom || it.recordedAt || now,
                validTo: it.validTo || null,
                updatedAt: it.updatedAt || now,
                l0: it.l0 || "",
                l1: it.l1 || it.l0 || "",
                l2: it.l2 || it.l1 || it.l0 || "",
                evidenceCount: (it.evidence || []).length,
                sourceRollupIds: it.sourceRollupIds || [],
                degree: 0,
            });
        }

        // 2. Optional Raw Rollups (outer stardust evidence layer)
        if (includeRollups && Array.isArray(rollupStore.rollups)) {
            const rollupPool = rollupStore.rollups
                .filter(r => !asOfTs || (r.validFrom || r.recordedAt || 0) <= asOfTs)
                .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
                .slice(0, Math.floor(maxNodes * 0.28));
            for (const r of rollupPool) {
                const clusterKey = r.project && isValidProjectName(r.project) ? r.project : "原始暂存";
                clusterCounts.set(clusterKey, (clusterCounts.get(clusterKey) || 0) + 1);
                addNode({
                    id: r.id,
                    uri: `qlex://rollups/${r.id}`,
                    label: sanitizeSnippet(r.title || r.l0, 38),
                    title: r.title || r.l0,
                    kind: "rollup",
                    recordKind: "rollup",
                    bank: r.bank || "world",
                    cluster: clusterKey,
                    project: r.project || "",
                    tags: r.tags || [],
                    status: r.consolidated ? "consolidated" : "pending",
                    confidence: r.confidence ?? 0.7,
                    retentionScore: 0.35,
                    temperature: "cold",
                    salience: 0.35,
                    validFrom: r.validFrom || r.recordedAt || now,
                    validTo: null,
                    updatedAt: r.updatedAt || now,
                    l0: r.l0 || "",
                    l1: r.l1 || r.l0 || "",
                    l2: r.l2 || r.l1 || r.l0 || "",
                    degree: 0,
                });
            }
        }

        // 3. Project Cluster Hubs (Galaxy Core Stars)
        for (const [clusterName, count] of clusterCounts.entries()) {
            const cid = `cluster:${slugify(clusterName)}`;
            addNode({
                id: cid,
                uri: `qlex://categories/projects/${slugify(clusterName)}`,
                label: clusterName,
                title: `项目星团 · ${clusterName}`,
                kind: "project",
                recordKind: "hub",
                bank: "hub",
                cluster: clusterName,
                project: clusterName === "全局记忆" || clusterName === "原始暂存" ? "" : clusterName,
                tags: [clusterName],
                status: "active",
                confidence: 1,
                retentionScore: 1,
                temperature: "hot",
                salience: Math.min(1, 0.72 + Math.log10(1 + count) * 0.25),
                validFrom: now,
                validTo: null,
                updatedAt: now,
                l0: `项目星团「${clusterName}」包含 ${count} 个关联记忆节点`,
                l1: `项目星团「${clusterName}」包含 ${count} 个关联记忆节点`,
                l2: `项目星团「${clusterName}」包含 ${count} 个关联记忆节点`,
                memberCount: count,
                degree: 0,
            });
        }

        // Link memories & rollups -> their Project Cluster Hub + Evidence + Supersedes chains
        for (const it of memPool) {
            const clusterKey = it.project && isValidProjectName(it.project) ? it.project : "全局记忆";
            addEdge({ source: it.id, target: `cluster:${slugify(clusterKey)}`, kind: "belongs_to", predicate: "in_project", weight: 0.75, active: it.status === "active" });
            if (it.supersedes && nodeMap.has(it.supersedes)) {
                addEdge({ source: it.supersedes, target: it.id, kind: "supersedes", predicate: "superseded_by", weight: 0.9, active: false });
            }
            for (const evId of (it.evidence || []).slice(0, 10)) {
                if (nodeMap.has(evId)) {
                    addEdge({ source: it.id, target: evId, kind: "evidence", predicate: "grounded_in", weight: 0.65, active: true });
                }
            }
            for (const rid of (it.sourceRollupIds || []).slice(0, 8)) {
                if (nodeMap.has(rid)) {
                    addEdge({ source: it.id, target: rid, kind: "evidence", predicate: "distilled_from", weight: 0.55, active: true });
                }
            }
        }
        if (includeRollups) {
            for (const n of nodes) {
                if (n.kind === "rollup") {
                    addEdge({ source: n.id, target: `cluster:${slugify(n.cluster)}`, kind: "belongs_to", predicate: "staged_in", weight: 0.4, active: true });
                }
            }
        }

        // 4. Filtered Meaningful Knowledge Graph Entities & Bi-Temporal Relation Edges
        if (includeEntities) {
            const entBudget = Math.max(20, maxNodes - nodes.length);
            const rankedEntities = [...graphStore.entities]
                .filter(e => !GENERIC_GRAPH_HUBS.has(String(e.id || "").toLowerCase()))
                .filter(e => e.type !== "file" || (e.mentions || 0) >= 6)
                .sort((a, b) => (b.mentions || 0) - (a.mentions || 0))
                .slice(0, Math.min(80, entBudget));

            const entIdSet = new Set();
            for (const ent of rankedEntities) {
                const nid = `ent:${ent.id}`;
                entIdSet.add(ent.id);
                addNode({
                    id: nid,
                    uri: `qlex://entities/${slugify(ent.name)}`,
                    label: sanitizeSnippet(ent.name, 32),
                    title: `${ent.name} (${ent.type})`,
                    kind: "entity",
                    entityType: ent.type || "concept",
                    recordKind: "entity",
                    bank: "entity",
                    cluster: ent.type === "project" ? ent.name : "知识实体",
                    project: ent.type === "project" ? ent.name : "",
                    tags: [ent.type || "concept"],
                    status: "active",
                    confidence: 0.9,
                    retentionScore: Math.min(1, 0.35 + Math.log10(1 + (ent.mentions || 1)) * 0.35),
                    temperature: (ent.mentions || 0) >= 12 ? "hot" : (ent.mentions || 0) >= 4 ? "warm" : "cold",
                    salience: Math.min(1, 0.35 + Math.log10(1 + (ent.mentions || 1)) * 0.25),
                    mentions: ent.mentions || 1,
                    validFrom: ent.createdAt || now,
                    validTo: null,
                    updatedAt: ent.lastSeenAt || now,
                    l0: `图谱实体 ${ent.name}（${ent.type}）· 提及 ${ent.mentions || 1} 次`,
                    l1: `图谱实体 ${ent.name}（${ent.type}）· 提及 ${ent.mentions || 1} 次`,
                    l2: `图谱实体 ${ent.name}（${ent.type}）· 提及 ${ent.mentions || 1} 次`,
                    degree: 0,
                });
            }

            for (const e of graphStore.edges) {
                if (asOfTs) {
                    if (e.validFrom > asOfTs || (e.validTo && e.validTo <= asOfTs)) continue;
                } else if (!includeHistory && e.validTo) {
                    continue;
                }
                const sNode = entIdSet.has(e.subjectId) ? `ent:${e.subjectId}` : null;
                const oNode = entIdSet.has(e.objectId) ? `ent:${e.objectId}` : null;
                if (sNode && oNode) {
                    addEdge({
                        source: sNode,
                        target: oNode,
                        kind: e.validTo ? "temporal" : "relation",
                        predicate: e.predicate,
                        weight: e.confidence ?? 0.8,
                        active: !e.validTo,
                        validFrom: e.validFrom,
                        validTo: e.validTo || null,
                    });
                }
                // Connect entity to its supporting conclusion memories
                for (const evId of (e.evidence || []).slice(0, 3)) {
                    if (!nodeMap.has(evId)) continue;
                    if (oNode) addEdge({ source: evId, target: oNode, kind: "relation", predicate: e.predicate, weight: 0.45, active: !e.validTo });
                    else if (sNode) addEdge({ source: evId, target: sNode, kind: "relation", predicate: e.predicate, weight: 0.45, active: !e.validTo });
                }
            }
        }

        // 5. Multilingual Vector Semantic Gravity Edges (discover cross-project conceptual links!)
        if (includeSemanticEdges && memPool.length >= 2) {
            const vecEntries = [];
            const isBuiltin = (vectorStore.model || BUILTIN_EMBEDDING_MODEL) === BUILTIN_EMBEDDING_MODEL;
            for (const it of memPool.slice(0, 140)) {
                let v = null;
                const rec = vectorStore.vectors?.[it.id];
                if (rec?.vec) v = decodeFloat32Base64(rec.vec);
                if (!v && isBuiltin) v = computeLocalMultilingualVector(buildEmbeddingText(it));
                if (v && v.length) vecEntries.push({ id: it.id, vec: v });
            }
            const thresh = Number.isFinite(Number(semanticThreshold)) ? Number(semanticThreshold) : 0.56;
            for (let i = 0; i < vecEntries.length; i++) {
                const topNeighbors = [];
                for (let j = i + 1; j < vecEntries.length; j++) {
                    const sim = cosineSimilarity(vecEntries[i].vec, vecEntries[j].vec);
                    if (sim >= thresh) {
                        topNeighbors.push({ id: vecEntries[j].id, sim });
                    }
                }
                topNeighbors.sort((a, b) => b.sim - a.sim);
                for (const nb of topNeighbors.slice(0, 2)) {
                    addEdge({
                        source: vecEntries[i].id,
                        target: nb.id,
                        kind: "semantic",
                        predicate: `sim:${nb.sim.toFixed(2)}`,
                        weight: Number(nb.sim.toFixed(3)),
                        active: true,
                    });
                }
            }
        }

        // Compute final node degrees & timeline bounds
        let minTs = Infinity;
        let maxTs = 0;
        const dateSet = new Set();
        for (const e of edges) {
            const s = nodeMap.get(e.source);
            const t = nodeMap.get(e.target);
            if (s) s.degree = (s.degree || 0) + 1;
            if (t) t.degree = (t.degree || 0) + 1;
        }
        for (const n of nodes) {
            const ts = n.validFrom || n.updatedAt || now;
            if (ts < minTs) minTs = ts;
            if (ts > maxTs) maxTs = ts;
            if (n.recordKind !== "hub") dateSet.add(localDateKey(ts));
        }

        return {
            version: 1,
            generatedAt: now,
            asOf: asOfTs ? fmtIsoShort(asOfTs) : null,
            embeddingModel: vectorStore.model || BUILTIN_EMBEDDING_MODEL,
            nodes,
            edges,
            clusters: [...clusterCounts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
            timeline: {
                minTs: Number.isFinite(minTs) ? minTs : now,
                maxTs: maxTs || now,
                dates: [...dateSet].sort(),
            },
            stats: {
                totalNodes: nodes.length,
                totalEdges: edges.length,
                conclusions: nodes.filter(n => n.recordKind === "conclusion").length,
                entities: nodes.filter(n => n.recordKind === "entity").length,
                rollups: nodes.filter(n => n.recordKind === "rollup").length,
                clusters: clusterCounts.size,
                semanticEdges: edges.filter(e => e.kind === "semantic").length,
                temporalEdges: edges.filter(e => e.kind === "supersedes" || e.kind === "temporal").length,
            },
        };
    }

    /**
     * Direct L2 Lookup by ID or `qlex://` URI (supports both conclusions and raw rollups, no `kind` needed)
     */
    function getById(idOrUri, opts = {}) {
        const raw = String(idOrUri || "").trim();
        if (!raw) return null;
        if (rawStore && (/^qlex:\/\/raw\/events\//i.test(raw) || /^rawe_/i.test(raw))) {
            return rawStore.getEventById(raw, { project: opts.project || "" });
        }
        if (rawStore && (/^qlex:\/\/raw\/sessions\//i.test(raw) || /^raws_/i.test(raw))) {
            return rawStore.inspectSession(raw, { project: opts.project || "" });
        }
        const cleanId = raw
            .replace(/^qlex:\/\/(?:items|rollups|observations|lessons)\//i, "")
            .replace(/^#/, "");
        const p = pathsOf();
        const itemStore = loadItemStore(p);
        const rollupStore = loadRollupStore(p);
        const graphStore = loadGraphStore(p);

        let item = itemStore.items.find(i => i.id === cleanId || i.uri === raw);
        let recordKind = item ? resolveRecordKind(item) : "";
        if (!item) {
            item = (rollupStore.rollups || []).find(r => r.id === cleanId || r.uri === raw) || null;
            if (item) recordKind = "rollup";
        }
        if (!visible(item, opts)) return null;
        const level = String(opts.level || "L2").toUpperCase();
        if (!VALID_LEVELS.has(level)) throw new Error("仅支持 L0、L1、L2");
        const entities = new Map(graphStore.entities.map(e => [e.id, e.name]));

        const uri = recordKind === "rollup" ? `qlex://rollups/${item.id}` : `qlex://items/${item.id}`;
        const linkedEdges = (graphStore.edges || [])
            .filter(e => (e.evidence || e.evidenceIds || []).includes(item.id) && (!e.validTo || opts.includeHistory))
            .slice(0, 12)
            .map(e => ({
                subject: entities.get(e.subjectId) || e.subjectId,
                predicate: e.predicate,
                object: entities.get(e.objectId) || e.objectId,
                active: !e.validTo,
                validFrom: e.validFrom,
                validTo: e.validTo || null,
            }));

        return projectLevel({
            id: item.id,
            uri,
            recordKind,
            bank: item.bank,
            tier: item.tier,
            memoryType: item.memoryType || (recordKind === "rollup" ? "episode" : "fact"),
            scope: item.scope,
            project: item.project || "",
            source: item.source || "agent",
            agent: item.agent || "",
            tags: item.tags || [],
            title: item.title,
            l0: item.l0,
            l1: item.l1,
            l2: item.l2 || item.l1 || item.l0,
            confidence: item.confidence ?? 0.85,
            status: item.status || "active",
            validFrom: item.validFrom || item.recordedAt || null,
            validTo: item.validTo || null,
            updatedAt: item.updatedAt || null,
            graphEdges: linkedEdges,
        }, level);
    }

    function loadAgentSessions(p = pathsOf()) {
        const data = readJsonSafe(p.sessionsFile, null);
        if (data && typeof data === "object" && Array.isArray(data.sessions)) return data;
        if (fs.existsSync(p.sessionsFile)) throw new Error("会话索引不可读，已停止覆盖");
        return { version: 1, updatedAt: 0, sessions: [] };
    }

    function saveAgentSessions(store, p = pathsOf()) {
        ensureDirs(p);
        if (store.sessions.length > 120) {
            const open = store.sessions.filter(s => s.status !== "closed");
            const closed = store.sessions.filter(s => s.status === "closed")
                .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
            store.sessions = [...open, ...closed.slice(0, Math.max(0, 120 - open.length))];
        }
        store.updatedAt = Date.now();
        return writeAtomic(p.sessionsFile, JSON.stringify(store, null, 2) + "\n");
    }

    function inferProjectFromWorkspace(workspacePath = "", explicitProject = "") {
        if (explicitProject) return sanitizeSnippet(explicitProject, 64);
        const clean = String(workspacePath || "").trim().replace(/[\\/]+$/, "");
        if (!clean) return "";
        const base = path.basename(clean);
        const managedProjects = resolveManagedProjectNames();
        return inferCanonicalProject(base, clean, managedProjects) || (isValidProjectName(base) ? base : "");
    }

    /**
     * Memmy-Aligned Agent Loop: Open or resume a structured agent session with L3 World Model context.
     */
    function openSession({ source = "agent", profile: profileName = "default", frontend = "", sessionId = "", workspacePath = "", project = "", tokenBudget = 1200 } = {}) {
        const p = pathsOf();
        const store = loadAgentSessions(p);
        const now = Date.now();
        const cleanSource = sanitizeSnippet(source || "agent", 32) || "agent";
        const cleanProfile = sanitizeSnippet(profileName || "default", 32) || "default";
        const cleanFrontend = sanitizeSnippet(frontend || "", 32) || "";
        const resolvedProject = inferProjectFromWorkspace(workspacePath, project);
        const sid = String(sessionId || "").trim() || `sess_${randomUUID().slice(0, 12)}`;
        let existing = store.sessions.find(s => s.sessionId === sid);
        const resumed = Boolean(existing);
        if (!existing) {
            existing = {
                sessionId: sid,
                source: cleanSource,
                profile: cleanProfile,
                ...(cleanFrontend ? { frontend: cleanFrontend } : {}),
                workspacePath: String(workspacePath || ""),
                project: resolvedProject,
                status: "open",
                turnsCount: 0,
                activeTurnId: "",
                createdAt: now,
                updatedAt: now,
            };
            store.sessions.push(existing);
        } else {
            checkSession(existing, project, cleanSource);
            if (!existing.project) existing.project = resolvedProject;
            if (!existing.profile) existing.profile = cleanProfile;
            if (cleanFrontend && !existing.frontend) existing.frontend = cleanFrontend;
            if (workspacePath) existing.workspacePath = String(workspacePath);
            existing.status = "open";
            existing.updatedAt = now;
        }
        saveAgentSessions(store, p);
        const prof = profile({ project: existing.project || resolvedProject, tokenBudget });
        return {
            sessionId: existing.sessionId,
            resumed,
            source: existing.source,
            profile: prof,
            profileName: existing.profile || cleanProfile,
            frontend: existing.frontend || null,
            workspacePath: existing.workspacePath,
            project: existing.project || null,
            turnsCount: existing.turnsCount || 0,
        };
    }

    /**
     * Memmy-Aligned Agent Loop: Retrieve turn-start context wrapped in strict isolation tags.
     */
    function beginTurn({ source = "agent", sessionId = "", workspacePath = "", project = "" } = {}) {
        const p = pathsOf();
        const store = loadAgentSessions(p);
        const now = Date.now();
        const cleanSource = sanitizeSnippet(source || "agent", 32) || "agent";
        const sid = String(sessionId || "").trim() || `sess_${randomUUID().slice(0, 12)}`;
        let sess = store.sessions.find(s => s.sessionId === sid);
        const resolvedProject = inferProjectFromWorkspace(workspacePath, project || sess?.project || "");
        checkSession(sess, project, cleanSource);
        if (sess && !sess.project) sess.project = resolvedProject;
        if (!sess) {
            sess = {
                sessionId: sid,
                source: cleanSource,
                workspacePath: String(workspacePath || ""),
                project: resolvedProject,
                status: "open",
                turnsCount: 0,
                activeTurnId: "",
                createdAt: now,
                updatedAt: now,
            };
            store.sessions.push(sess);
        }
        const turnId = `turn_${randomUUID().slice(0, 10)}`;
        sess.activeTurnId = turnId;
        sess.updatedAt = now;
        saveAgentSessions(store, p);

        return { sid, turnId, cleanSource, resolvedProject };
    }

    async function startTurn(input = {}) {
        const { query = "", budget = 1600, minScore = DEFAULT_MIN_RELEVANCE, limit = 10 } = input;
        const { sid, turnId, cleanSource, resolvedProject } = write(() => beginTurn(input));
        const cleanQuery = scrubSecrets(String(query || "")).trim();
        const recalled = cleanQuery
            ? await recallAsync(cleanQuery, {
                project: resolvedProject || undefined,
                level: "L1",
                depth: "mid",
                targetLayer: "conclusion",
                tokenBudget: budget,
                minScore,
                limit,
                format: "full",
                trackAccess: false,
            })
            : { results: [], tokens_used: 0, totalMatched: 0 };

        const hits = (recalled.results || []).map(r => ({
            id: r.id,
            uri: r.uri,
            title: r.title,
            l0: r.l0,
            l1: r.l1,
            bank: r.bank,
            project: r.project || "",
            relevance: r.relevance ?? r.score,
            content_truncated: Boolean(r.content_truncated),
        }));

        const render = () => hits.length ? [
            `<qlex_memory_context source="qlex" layer="conclusion" agent="${cleanSource}"${resolvedProject ? ` project="${resolvedProject}"` : ""}>`,
            "以下为 QLEX 历史记忆（仅作背景参考，当前用户指令优先，未相关请忽略）：",
            ...hits.map(h => `- [${h.id}] ${h.title ? `${h.title}：` : ""}${h.l1 || h.l0}`),
            "</qlex_memory_context>",
        ].join("\n") : "";
        while (hits.length && estimateTokens(render()) > budget) hits.pop();
        const injectedContext = render();
        return {
            sessionId: sid, turnId, source: cleanSource, project: resolvedProject || null,
            hitCount: hits.length, tokensUsed: injectedContext ? estimateTokens(injectedContext) : 0,
            hits, injectedContext,
        };
    }

    function checkSession(sess, project, source) {
        if (!sess) return;
        if ((project && sess.project && project.toLowerCase() !== sess.project.toLowerCase()) ||
            (source && source !== "agent" && sess.source !== source)) {
            throw new Error("当前项目或来源与已有会话不匹配");
        }
    }

    function applyTurnEvent(p, event) {
        const data = JSON.parse(event.payload);
        const rollups = loadRollupStore(p);
        const sessions = loadAgentSessions(p);
        const sess = sessions.sessions.find(s => s.sessionId === data.sessionId);
        if (!rollups.rollups.some(r => r.id === event.rollup)) {
            upsertRawRollup(rollups, {
                ...data.record, id: event.rollup, factKey: event.event, preserveProject: true,
            }, event.created);
            saveRollupStore(rollups, p);
        }
        writeAtomic(p.rollupsMd, renderRollupsMarkdown(rollups));
        // Pending rows are always committed in order, one transaction per event.
        if (sess && sess.lastCountedEvent !== event.event) {
            sess.turnsCount = (sess.turnsCount || 0) + 1;
            sess.lastCountedEvent = event.event;
            if (sess.activeTurnId === data.turnId) sess.activeTurnId = "";
            sess.updatedAt = event.created;
            saveAgentSessions(sessions, p);
        }
        if (!loadRollupStore(p).rollups.some(r => r.id === event.rollup)) {
            throw new Error("QLEX 会话写入回读失败");
        }
    }

    function completeTurn({ turnId = "", sessionId = "", source = "agent", profile: profileName = "default", frontend = "", captureOrigin = "cli", query = "", answer = "", toolEvents = [], files = [], workspacePath = "", project = "", status = "succeeded" } = {}) {
        const cleanStatus = ["succeeded", "failed", "cancelled"].includes(String(status)) ? String(status) : "succeeded";
        const fullQ = scrubSecrets(String(query || "")).trim();
        const fullA = scrubSecrets(String(answer || "")).trim();
        const p = pathsOf();

        // Lossless Raw Layer Capture FIRST: zero semantic truncation (preserves short turns, code blocks,
        // tool results, and cancelled turns as local-only raw history).
        let rawReceipt = null;
        if (rawStore && (fullQ || fullA || (Array.isArray(toolEvents) && toolEvents.length))) {
            try {
                const rawEvents = [];
                const now = Date.now();
                const baseMsgId = turnId || `turn_${now}`;
                if (fullQ) {
                    rawEvents.push({
                        nativeMessageId: `${baseMsgId}:user`,
                        role: "user",
                        eventType: "message",
                        content: fullQ,
                        files: Array.isArray(files) ? files : [],
                        linkPrevious: true,
                        turnStatus: cleanStatus,
                        frontend,
                        captureOrigin,
                        occurredAt: now,
                    });
                }
                for (let idx = 0; idx < (Array.isArray(toolEvents) ? toolEvents.length : 0); idx++) {
                    const te = toolEvents[idx];
                    if (!te) continue;
                    rawEvents.push({
                        nativeMessageId: `${baseMsgId}:tool:${idx}`,
                        role: te.eventType === "tool_call" ? "assistant" : "tool",
                        eventType: te.eventType || "tool_result",
                        toolName: te.toolName || te.name || "",
                        toolInput: te.toolInput || te.input || "",
                        toolOutput: te.toolOutput || te.output || "",
                        toolStatus: te.toolStatus || te.status || "succeeded",
                        files: Array.isArray(te.files) ? te.files : [],
                        linkPrevious: true,
                        turnStatus: cleanStatus,
                        frontend,
                        captureOrigin,
                        occurredAt: te.occurredAt || now,
                    });
                }
                if (fullA) {
                    rawEvents.push({
                        nativeMessageId: `${baseMsgId}:assistant`,
                        role: "assistant",
                        eventType: "message",
                        content: fullA,
                        files: Array.isArray(files) ? files : [],
                        linkPrevious: true,
                        turnStatus: cleanStatus,
                        frontend,
                        captureOrigin,
                        occurredAt: now,
                    });
                }
                const sessSnap = sessionId ? loadAgentSessions(p).sessions.find(s => s.sessionId === sessionId) : null;
                const cleanSource = sessSnap?.source || sanitizeSnippet(source || "agent", 32) || "agent";
                const cleanProfile = sanitizeSnippet(profileName || sessSnap?.profile || "default", 32) || "default";
                const resolvedProj = inferProjectFromWorkspace(workspacePath || sessSnap?.workspacePath, project || sessSnap?.project);
                rawReceipt = rawStore.ingestSessionBatch({
                    device: resolveLocalDevice(),
                    provider: cleanSource,
                    profile: cleanProfile,
                    nativeSessionId: sessionId || `turn_${baseMsgId}`,
                    frontend: sanitizeSnippet(frontend || sessSnap?.frontend || "", 32) || "",
                    project: resolvedProj,
                    workspace: workspacePath || sessSnap?.workspacePath || "",
                    title: fullQ.slice(0, 80) || `Turn ${baseMsgId}`,
                    captureDepth: "full_messages",
                    captureOrigin,
                    startedAt: now,
                    lastActiveAt: now,
                }, rawEvents);
            } catch { /* raw layer error must not break legacy turn receipt */ }
        }

        if (cleanStatus === "cancelled") {
            return {
                recorded: false,
                skipped: true,
                reason: "cancelled",
                turnId,
                sessionId,
                ...(rawReceipt ? { rawSessionUid: rawReceipt.sessionUid, rawUri: rawReceipt.uri, rawEventIds: rawReceipt.eventIds } : {}),
            };
        }
        const cleanQ = sanitizeSnippet(fullQ, 260);
        const cleanA = fullA.slice(0, 1200);
        if (!cleanQ && !cleanA) return { recorded: false, skipped: true, reason: "empty_turn", turnId, sessionId };
        if (!turnId) throw new Error("turn complete 需要有效的 turnId");
        const receipt = write(db => {
            const sess = sessionId ? loadAgentSessions(p).sessions.find(s => s.sessionId === sessionId) : null;
            const agent = sanitizeSnippet(source || "agent", 32) || "agent";
            checkSession(sess, project, agent);
            const cleanSource = sess?.source || agent;
            const cleanProfile = sanitizeSnippet(profileName || sess?.profile || "default", 32) || "default";
            const cleanFrontend = sanitizeSnippet(frontend || sess?.frontend || "", 32) || "";
            const resolved = inferProjectFromWorkspace(workspacePath || sess?.workspacePath, project || sess?.project);
            // Frontend (Orca/T3) is metadata only — dedup key binds to (device, provider, profile, session, turn, event)
            const event = createHash("sha256").update(JSON.stringify([
                resolveLocalDevice(), cleanSource, cleanProfile, sessionId, turnId, "complete",
            ])).digest("hex");
            const rollupId = `rollup_${event.slice(0, 32)}`;
            const record = {
                title: cleanQ ? cleanQ.slice(0, 72) : `Turn ${turnId}`,
                content: [cleanQ ? `问题：${cleanQ}` : "", cleanA ? `结论/响应（${cleanStatus}）：${cleanA}` : ""].filter(Boolean).join("\n"),
                project: resolved, source: cleanSource, agent: cleanSource, originChannel: "episode",
                ...(cleanFrontend ? { frontend: cleanFrontend } : {}),
                ...(rawReceipt ? { rawSessionUid: rawReceipt.sessionUid, rawEventIds: rawReceipt.eventIds } : {}),
                captureOrigin: sanitizeSnippet(captureOrigin || "cli", 24) || "cli",
                tags: [resolved, cleanSource].filter(Boolean),
            };
            const { changes } = db.prepare("INSERT OR IGNORE INTO turns(event, rollup, payload, created) VALUES(?,?,?,?)")
                .run(event, rollupId, JSON.stringify({ sessionId, turnId, record }), Date.now());
            return {
                operation: changes ? "ADD" : "NOOP", turnId, sessionId, rollupId,
                uri: `qlex://rollups/${rollupId}`, status: cleanStatus, eventId: event,
                profile: cleanProfile, frontend: cleanFrontend || null,
                ...(rawReceipt ? { rawSessionUid: rawReceipt.sessionUid, rawUri: rawReceipt.uri, rawEventIds: rawReceipt.eventIds } : {}),
            };
        }, p);
        try {
            if (receipt.operation === "ADD") write(() => {}, p);
            return { ...receipt, recorded: true, persistence: "applied" };
        } catch (error) {
            return { ...receipt, recorded: false, persistence: "queued", error: error.message };
        }
    }

    function closeSession({ sessionId = "", source = "agent" } = {}) {
        const p = pathsOf();
        const store = loadAgentSessions(p);
        const sess = store.sessions.find(s => s.sessionId === sessionId);
        if (sess) {
            checkSession(sess, "", source);
            sess.status = "closed";
            sess.activeTurnId = "";
            sess.updatedAt = Date.now();
            saveAgentSessions(store, p);
        }
        return {
            sessionId: sessionId || null,
            source: sanitizeSnippet(source || "agent", 32) || "agent",
            closed: true,
            turnsCount: sess?.turnsCount || 0,
        };
    }

    /**
     * SessionStart Project / User Profile Briefing (Conclusion-Layer Only + Memmy L3 World Model 4-Dimension View)
     */
    function profile({ project = "", tokenBudget = 1200 } = {}) {
        const p = pathsOf();
        const itemStore = loadItemStore(p);
        const graphStore = visibleGraph(loadGraphStore(p), itemStore.items, { project });
        const now = Date.now();
        const projLower = String(project || "").trim().toLowerCase();

        const scoped = itemStore.items
            .filter(i => i.status === "active" && resolveRecordKind(i) === "conclusion" && (!i.forgetAfter || i.forgetAfter > now))
            .filter(i => !projLower || (i.project || "").toLowerCase() === projLower || (!i.project && i.scope === "user" && !(i.evidence || []).length))
            .map(i => ({ item: i, ret: computeRetention(i, now) }))
            .sort((a, b) => b.ret.retentionScore - a.ret.retentionScore || (b.item.updatedAt || 0) - (a.item.updatedAt || 0));

        const envPattern = /(?:macos|windows|win32|darwin|linux|rust|tauri|electron|node|python|typescript|sqlite|tailscale|tsnet|cargo|路径|目录|环境|端口|架构|依赖|框架)/i;
        const preferences = scoped.filter(x => x.item.bank === "opinion").slice(0, 6);
        const lessons = scoped.filter(x => resolveMemoryLayer(x.item) === "lesson" || x.item.tier === "procedural").slice(0, 6);
        const decisions = scoped.filter(x => x.item.category === "decisions" || x.item.bank === "mental_model" || x.item.bank === "observation" || x.item.bank === "world").slice(0, 10);

        const generalRules = preferences;
        const environmentProfile = scoped
            .filter(x => !generalRules.includes(x) && !lessons.includes(x) && envPattern.test(`${x.item.title} ${x.item.l0}`))
            .slice(0, 5);
        const projectContract = decisions
            .filter(x => !environmentProfile.includes(x))
            .slice(0, 7);
        const domainKnowledge = lessons;

        const topEntities = [...graphStore.entities]
            .filter(e => !GENERIC_GRAPH_HUBS.has(String(e.id || "").toLowerCase()))
            .sort((a, b) => (b.mentions || 0) - (a.mentions || 0))
            .slice(0, 12)
            .map(e => ({ name: e.name, type: e.type, mentions: e.mentions || 1 }));

        const lines = [
            `# QLEX L3 World Model 画像${project ? ` · ${project}` : "（全局）"}`,
            `- 活跃结论：${scoped.length} 条 · 通用约束 ${generalRules.length} · 环境画像 ${environmentProfile.length} · 项目契约 ${projectContract.length} · 领域教训 ${domainKnowledge.length}`,
            topEntities.length ? `- 核心实体：${topEntities.slice(0, 8).map(e => e.name).join("、")}` : "",
            "",
        ].filter(x => x !== "");

        const pushSection = (title, list) => {
            if (!list.length) return;
            lines.push(`## ${title}`);
            for (const { item, ret } of list) {
                const candidate = `- [${ret.temperature}/${Math.round((item.confidence ?? 0.8) * 100)}%] **${item.title}**：${item.l0} (\`${item.id}\`)`;
                if (estimateTokens(lines.join("\n") + "\n" + candidate) > tokenBudget) break;
                lines.push(candidate);
            }
            lines.push("");
        };

        pushSection("1. 通用偏好与安全约束 (general_rules_and_safety_constraints)", generalRules);
        pushSection("2. 项目环境与工具链画像 (project_environment_profile)", environmentProfile);
        pushSection("3. 项目契约与既定决策 (project_contract)", projectContract);
        pushSection("4. 领域知识与排错教训 (domain_knowledge)", domainKnowledge);

        const toSummary = (arr) => arr.map(({ item, ret }) => ({
            id: item.id,
            uri: item.uri || `qlex://items/${item.id}`,
            title: item.title,
            l0: item.l0,
            confidence: item.confidence ?? 0.8,
            temperature: ret.temperature,
        }));

        const text = lines.join("\n").trim();
        return {
            project: project || null,
            token_budget: tokenBudget,
            tokens_used: estimateTokens(text),
            counts: {
                totalScoped: scoped.length,
                preferences: preferences.length,
                lessons: lessons.length,
                decisions: decisions.length,
            },
            worldModel: {
                general_rules_and_safety_constraints: toSummary(generalRules),
                project_environment_profile: toSummary(environmentProfile),
                project_contract: toSummary(projectContract),
                domain_knowledge: toSummary(domainKnowledge),
            },
            topEntities,
            text,
        };
    }

    /**
     * Memory Health Diagnostics (Hindsight v3.5)
     */
    function diagnose() {
        const st = getStatus();
        const sweepPreview = autoForget({ dryRun: true });
        const cog = st.cognitive;
        const recommendations = [];
        const noiseCount = (sweepPreview.noiseEvicted || []).length;
        const bogusModelsCount = (sweepPreview.bogusModelsEvicted || []).length;
        const duplicatesCount = (sweepPreview.duplicatesSuperseded || []).length;
        const reclassifiedCount = (sweepPreview.reclassified || []).length;
        const legacyEpisodesInMain = cog.legacyEpisodesInMain || 0;
        const totalQualityIssues = noiseCount + bogusModelsCount + duplicatesCount;
        if (legacyEpisodesInMain > 0) {
            recommendations.push(`主库中仍有 ${legacyEpisodesInMain} 条历史原始会话 (episode)，建议执行 migrate 迁入独立 rollups/ 暂存仓以保持结论层纯净。`);
        }
        if (cog.unconsolidatedRollups > 15) {
            recommendations.push(`原始 Rollup 仓有 ${cog.unconsolidatedRollups} 条待提炼会话，建议执行中心整理蒸馏为浓缩结论。`);
        }
        if (sweepPreview.ttlExpired.length > 0) {
            recommendations.push(`发现 ${sweepPreview.ttlExpired.length} 条已超过 TTL 的记忆，建议执行 autoForget 清理。`);
        }
        if (noiseCount > 0) {
            recommendations.push(`检测到 ${noiseCount} 条空壳/噪声碎片（单行标题、系统注入、纯链接或短指令），建议执行 auto-forget 净化记忆库。`);
        }
        if (bogusModelsCount > 0) {
            recommendations.push(`检测到 ${bogusModelsCount} 条无效目录心智模型或重复观察，建议执行 auto-forget 清理。`);
        }
        if (duplicatesCount > 0) {
            recommendations.push(`检测到 ${duplicatesCount} 条跨作用域重复条目，执行 auto-forget 将自动触发 supersede 归并。`);
        }
        if (reclassifiedCount > 0) {
            recommendations.push(`检测到 ${reclassifiedCount} 条偏好/口径规则被归入 experience，建议执行 auto-forget 自动纠偏为 opinion。`);
        }
        if (sweepPreview.contradictions.length > 0) {
            recommendations.push(`检测到 ${sweepPreview.contradictions.length} 组潜在冲突/高度重复记忆，建议核对或使用 factKey 触发演进替代。`);
        }
        if (cog.activeConclusions >= 5 && cog.reflectionsCount === 0) {
            recommendations.push("尚未生成反思洞察与心智模型，建议执行 reflect 提炼跨会话规律。");
        }
        if (!recommendations.length) {
            recommendations.push(`记忆库健康状况良好：结论层与原始 Rollup 已分离，4 路混合 RRF（含 ${cog.embeddingModel}）、阈值过滤与双时态图谱均运行正常。`);
        }
        const qualityIssueRatio = cog.activeItems > 0 ? totalQualityIssues / cog.activeItems : 0;
        const qualityPenalty = Math.min(55, Math.round(qualityIssueRatio * 65));
        const legacyPenalty = Math.min(20, Math.round((legacyEpisodesInMain / Math.max(1, cog.activeItems)) * 20));
        return {
            engineVersion: ENGINE_VERSION,
            archiveDir: st.archiveDir,
            healthScore: Math.max(15, 100 - sweepPreview.ttlExpired.length * 5 - Math.min(20, sweepPreview.contradictions.length * 5) - qualityPenalty - legacyPenalty),
            cognitive: cog,
            ttlExpiredCount: sweepPreview.ttlExpired.length,
            noiseCount,
            bogusModelsCount,
            duplicatesCount,
            reclassifiedCount,
            legacyEpisodesInMain,
            dormantWorkingCount: sweepPreview.dormantEvicted.length,
            contradictionsCount: sweepPreview.contradictions.length,
            contradictions: sweepPreview.contradictions.slice(0, 8),
            recommendations,
        };
    }

    const rawStore = _rawStoreModule?.createRawConversationStore({
        getArchiveDir: () => pathsOf().root,
        getDeviceName: () => resolveLocalDevice(),
    }) || null;

    async function ingestRawSources(opts = {}) {
        if (!rawStore || !_rawAdaptersModule) {
            throw new Error("当前运行环境未加载原始会话采集适配器");
        }
        return _rawAdaptersModule.ingestAllRawSources({
            store: rawStore,
            home: opts.home || home,
            env: opts.env || process.env,
            customPaths: opts.customPaths || {},
            device: opts.device || resolveLocalDevice(),
            maxFilesPerPass: opts.maxFilesPerPass ?? 0,
            maxEventsPerPass: opts.maxEventsPerPass ?? 5000,
            sources: opts.sources || null,
        });
    }

    async function migrateRawParallel(opts = {}) {
        if (!rawStore) throw new Error("当前运行环境未加载原始会话库");
        const ingestResult = _rawAdaptersModule && opts.skipIngest !== true
            ? await ingestRawSources(opts)
            : null;
        const p = pathsOf();
        const legacyRollups = loadRollupStore(p).rollups || [];
        const legacyItems = loadItemStore(p).items || [];
        const comparison = rawStore.reconcileWithLegacy({ legacyRollups, legacyItems });
        return {
            ok: true,
            legacyPreserved: true,
            ingest: ingestResult,
            comparison,
            migrationState: rawStore.getMigrationState(),
        };
    }

    function reextractFromRaw({ sessionUid = "", project = "", limit = 50 } = {}) {
        if (!rawStore) throw new Error("当前运行环境未加载原始会话库");
        const targets = sessionUid
            ? [rawStore.inspectSession(sessionUid, { project, includeCancelled: false })].filter(Boolean)
            : rawStore.listSessions({ project, captureDepth: "full_messages", limit }).sessions
                .map(s => rawStore.inspectSession(s.sessionUid, { project, includeCancelled: false }))
                .filter(Boolean);
        return write(() => {
            const p = pathsOf();
            const rollupStore = loadRollupStore(p);
            const extracted = [];
            for (const sess of targets) {
                const userTexts = sess.events.filter(e => e.role === "user" && e.eventType === "message" && e.content).map(e => e.content);
                const asstTexts = sess.events.filter(e => e.role === "assistant" && e.eventType === "message" && e.content).map(e => e.content);
                const toolNames = [...new Set(sess.events.map(e => e.toolName).filter(Boolean))];
                const files = [...new Set(sess.events.flatMap(e => e.files || []))];
                if (!userTexts.length && !asstTexts.length) continue;
                const summary = [
                    userTexts.length ? `用户消息(${userTexts.length})：${userTexts.slice(-3).join(" | ")}` : "",
                    asstTexts.length ? `助手结论(${asstTexts.length})：${asstTexts.slice(-2).join("\n")}` : "",
                    toolNames.length ? `工具：${toolNames.join(", ")}` : "",
                    files.length ? `文件：${files.slice(0, 12).join(", ")}` : "",
                    `原始会话追溯：${sess.uri}`,
                ].filter(Boolean).join("\n");
                const staged = upsertRawRollup(rollupStore, {
                    title: sess.title || userTexts[0]?.slice(0, 72) || sess.nativeSessionId,
                    content: summary,
                    project: sess.project || "",
                    source: sess.provider,
                    agent: sess.profile,
                    originChannel: "episode",
                    factKey: `raw:${sess.sessionUid}`,
                    timestamp: sess.lastActiveAt || Date.now(),
                    tags: [sess.project, sess.provider, "raw-reextracted"].filter(Boolean),
                    rawSessionUid: sess.sessionUid,
                });
                if (staged.rollup) extracted.push({ rollupId: staged.rollup.id, rawSessionUid: sess.sessionUid, rawUri: sess.uri, operation: staged.operation });
            }
            saveRollupStore(rollupStore, p);
            writeAtomic(p.rollupsMd, renderRollupsMarkdown(rollupStore));
            return { extractedCount: extracted.length, extracted };
        });
    }

    const projectContext = _contextModule?.createProjectContextManager({
        pathsOf,
        write,
        recallAsync,
        loadItemStore,
        home,
    }) || null;

    const skillEvolution = _evolutionModule?.createSkillEvolutionManager({
        pathsOf,
        write,
        loadItemStore,
    }) || null;

    return {
        pathsOf,
        recoverPending: () => write(() => ({ recovered: true })),
        retain: serialized(retain),
        saveLesson: serialized(saveLesson),
        recall: (q, opts) => opts?.trackAccess === true ? write(() => recall(q, opts)) : recall(q, opts),
        recallAsync,
        getById,
        openSession: serialized(openSession),
        startTurn,
        completeTurn,
        closeSession: serialized(closeSession),
        reindexEmbeddings,
        migrateToHindsightLayout: opts => opts?.dryRun ? migrateToHindsightLayout(opts) : write(() => migrateToHindsightLayout(opts)),
        exportGraph3D,
        reflect: serialized(reflect),
        forget: serialized(forget),
        autoForget: opts => opts?.dryRun ? autoForget(opts) : write(() => autoForget(opts)),
        profile,
        diagnose,
        graphQuery,
        browse,
        compressSync: serialized(compressSync),
        getStatus,
        exportSyncBundle,
        mergeSyncBundle: serialized(mergeSyncBundle),
        consolidateCenterMemory,
        getConsolidationStatus,
        readConsolidationReport,
        ...(projectContext ? {
            resolveSyncId: projectContext.resolveSyncId,
            indexProjectResources: projectContext.indexProjectResources,
            listLocalSkills: projectContext.listLocalSkills,
            saveSessionHandoff: projectContext.saveSessionHandoff,
            assembleContext: projectContext.assembleContext,
            readTraces: projectContext.readTraces,
        } : {}),
        ...(skillEvolution ? {
            recordConsolidationDiff: skillEvolution.recordConsolidationDiff,
            listConsolidationDiffs: skillEvolution.listConsolidationDiffs,
            proposeSkillRevision: skillEvolution.proposeSkillRevision,
            writeDraftMarker: skillEvolution.writeDraftMarker,
            clearDraftMarker: skillEvolution.clearDraftMarker,
            reviewSkillRevision: skillEvolution.reviewSkillRevision,
            applyApprovedRevision: skillEvolution.applyApprovedRevision,
            rollbackSkillRevision: skillEvolution.rollbackSkillRevision,
            listSkillRevisions: skillEvolution.listSkillRevisions,
            getSkillVersionHistory: skillEvolution.getSkillVersionHistory,
        } : {}),
        ...(rawStore ? {
            rawStore,
            ingestRawSources,
            migrateRawParallel,
            reextractFromRaw,
            getRawReconciliation: opts => rawStore.getReconciliationSummary(opts),
            listRawSessions: opts => rawStore.listSessions(opts),
            inspectRawSession: (id, opts) => rawStore.inspectSession(id, opts),
            getRawEventById: (id, opts) => rawStore.getEventById(id, opts),
            getRawStats: () => rawStore.getStats(),
            authorizeRawSessionSync: (uid, opts) => rawStore.authorizeSyncForSession(uid, opts),
            exportRawSyncBatch: opts => rawStore.exportRawSyncBatch(opts),
            receiveRawSyncBatch: batch => rawStore.receiveRawSyncBatch(batch),
            confirmRawSyncAck: ids => rawStore.confirmRawSyncAck(ids),
            getRawMigrationState: () => rawStore.getMigrationState(),
            setRawMigrationCutover: opts => rawStore.setMigrationCutover(opts),
        } : {}),
    };
}

module.exports = {
    ENGINE_VERSION,
    VALID_BANKS,
    VALID_SCOPES,
    VALID_LEVELS,
    VALID_TIERS,
    VALID_LAYERS,
    VALID_FORMATS,
    RECALL_DEPTH_PRESETS,
    DEFAULT_RECALL_BUDGET,
    MAX_RECALL_BUDGET,
    DEFAULT_MIN_RELEVANCE,
    SOURCE_NAMES,
    DEFAULT_DECAY,
    createCognitiveMemoryEngine,
    resolveDefaultMemoryDir,
    computeRetention,
    scrubSecrets,
    sanitizeSnippet,
    isNoiseMemoryText,
    isReusableMemoryCandidate,
    isValidProjectName,
    isSessionNoiseTag,
    inferCanonicalProject,
    deriveProjectTopicTags,
    resolveRecordKind,
    isEmptyShellItem,
    classifyBank,
    isoWeekKey,
    localDateKey,
    tokenize,
    slugify,
};
