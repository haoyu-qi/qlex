"use strict";

/**
 * QLEX Multilingual Embedding Engine (Dual-Track: OpenAI-Compatible API + Zero-Dependency Builtin Multilingual Vector)
 *
 * Supports:
 *  - External multilingual neural embeddings via OpenAI-compatible `/embeddings` endpoints:
 *      SiliconFlow (`BAAI/bge-m3`), DashScope Qwen (`text-embedding-v3`), Zhipu (`embedding-3`),
 *      OpenAI (`text-embedding-3-small`), local Ollama (`bge-m3`), or any custom endpoint.
 *  - Automatic zero-dependency offline fallback (`qlex-multilingual-hash-v1`, 256d L2-normalized Float32):
 *      Combines CJK n-grams, Latin words + char n-grams, and bilingual ZH<->EN concept anchors
 *      so cross-lingual retrieval works reliably even without an API key or network access.
 */

const http = require("node:http");
const https = require("node:https");
const { URL } = require("node:url");
const { createHash } = require("node:crypto");

const BUILTIN_MODEL_ID = "qlex-multilingual-hash-v1";
const BUILTIN_DIM = 512;

const EMBEDDING_PROVIDER_PRESETS = Object.freeze({
    siliconflow: {
        id: "siliconflow",
        label: "硅基流动 SiliconFlow (推荐 BGE-M3)",
        provider: "openai-compatible",
        baseUrl: "https://api.siliconflow.cn/v1",
        defaultModel: "BAAI/bge-m3",
        dimensions: 1024,
    },
    qwen: {
        id: "qwen",
        label: "通义千问 DashScope (中文推荐)",
        provider: "openai-compatible",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        defaultModel: "text-embedding-v3",
        dimensions: 1024,
    },
    zhipu: {
        id: "zhipu",
        label: "智谱 Zhipu Embedding",
        provider: "openai-compatible",
        baseUrl: "https://open.bigmodel.cn/api/paas/v4",
        defaultModel: "embedding-3",
        dimensions: 1024,
    },
    openai: {
        id: "openai",
        label: "OpenAI Embeddings",
        provider: "openai-compatible",
        baseUrl: "https://api.openai.com/v1",
        defaultModel: "text-embedding-3-small",
        dimensions: 1536,
    },
    ollama: {
        id: "ollama",
        label: "Ollama 本地多语言 (BGE-M3 离线)",
        provider: "openai-compatible",
        baseUrl: "http://127.0.0.1:11434/v1",
        defaultModel: "bge-m3",
        dimensions: 1024,
    },
    builtin: {
        id: "builtin",
        label: "内置零依赖多语言语义向量 (离线兜底)",
        provider: "builtin",
        baseUrl: "",
        defaultModel: BUILTIN_MODEL_ID,
        dimensions: BUILTIN_DIM,
    },
    custom: {
        id: "custom",
        label: "自定义 OpenAI 兼容 /embeddings",
        provider: "openai-compatible",
        baseUrl: "",
        defaultModel: "",
        dimensions: 0,
    },
});

const DEFAULT_MEMORY_EMBEDDING_CONFIG = Object.freeze({
    enabled: true,
    preset: "siliconflow",
    provider: "openai-compatible", // "openai-compatible" | "builtin"
    baseUrl: "https://api.siliconflow.cn/v1",
    apiKey: "",
    model: "BAAI/bge-m3",
    dimensions: 0, // 0 = model native dimensions
    batchSize: 16,
    minSemanticScore: 0.32,
    lastIndexedModel: "",
    lastReindexedAt: 0,
});

// Bilingual ZH <-> EN concept clusters for zero-dependency cross-lingual semantic hashing
const BILINGUAL_CONCEPT_CLUSTERS = [
    ["mem", "记忆", "记忆库", "长期记忆", "短期记忆", "memory", "memories", "engram", "hindsight", "mem0", "memu"],
    ["recall", "召回", "检索", "搜索", "查找", "查询", "recall", "search", "retrieve", "retrieval", "query", "lookup"],
    ["retain", "写入", "保存", "记录", "沉淀", "存储", "retain", "store", "save", "persist", "ingest", "capture"],
    ["reflect", "反思", "洞察", "总结", "提炼", "归纳", "整理", "心智模型", "reflect", "reflection", "insight", "consolidate", "consolidation", "mental", "distill", "synthesis", "conclusion", "结论"],
    ["rollup", "原始", "流水", "会话", "暂存", "归档", "rollup", "raw", "staging", "episode", "session", "archive", "transcript"],
    ["vec", "向量", "嵌入", "语义", "多语言", "重算", "索引", "vector", "embedding", "embeddings", "semantic", "multilingual", "bge", "cosine", "reindex"],
    ["thresh", "阈值", "门槛", "过滤", "噪音", "去重", "裁剪", "预算", "上限", "threshold", "minscore", "filter", "noise", "prune", "dedup", "budget", "limit", "token", "tokens"],
    ["tag", "标签", "主题", "分类", "项目", "tag", "tags", "topic", "topics", "category", "project", "cluster", "label"],
    ["graph", "图谱", "知识图谱", "实体", "关系", "边", "节点", "演进", "双时态", "graph", "kg", "entity", "entities", "edge", "edges", "node", "nodes", "relation", "temporal", "graphiti", "cognee"],
    ["3d", "三维", "星系", "立体", "可视化", "插件", "星图", "轨道", "漫游", "galaxy", "3d", "three", "visual", "visualization", "plugin", "orbit", "cyberspace", "canvas", "webgl"],
    ["sync", "同步", "跨端", "共享", "中心", "接入点", "双向", "sync", "synchronize", "shared", "center", "endpoint", "peer", "bidirectional", "mirror"],
    ["net", "穿透", "内网", "配对", "组网", "连接", "tailscale", "tsnet", "nat", "lan", "pairing", "tunnel", "network", "udp", "webhook"],
    ["ui", "界面", "毛玻璃", "液态玻璃", "主题", "深色", "浅色", "动效", "桌面", "样式", "ui", "ux", "glass", "vibrancy", "theme", "dark", "light", "animation", "desktop", "electron", "css", "design"],
    ["bug", "修复", "排错", "报错", "异常", "故障", "教训", "踩坑", "根因", "bug", "fix", "error", "issue", "debug", "lesson", "incident", "root", "cause", "workaround", "crash"],
    ["pref", "偏好", "习惯", "风格", "规范", "口径", "原则", "约束", "opinion", "preference", "prefer", "style", "convention", "rule", "policy", "principle"],
    ["arch", "架构", "决策", "方案", "设计", "重构", "选型", "立项", "规划", "architecture", "decision", "design", "refactor", "plan", "proposal", "roadmap", "spec", "prd"],
    ["build", "打包", "构建", "发布", "安装", "签名", "更新", "版本", "build", "package", "release", "install", "installer", "dmg", "pkg", "asar", "sign", "update", "version"],
    ["skill", "技能", "工具", "插件", "skill", "skills", "tool", "tools", "mcp", "cli", "agent", "agents"],
    ["obs", "笔记", "知识库", "第二大脑", "双链", "obsidian", "vault", "markdown", "note", "notes", "wiki", "second-brain"],
    ["av", "音视频", "视频", "音频", "字幕", "转写", "会议", "会控", "布控球", "消防", "audio", "video", "media", "h323", "webrtc", "asr", "transcript", "subtitle", "meeting", "conference"],
    ["zt", "禅道", "需求", "任务", "迭代", "测试", "评审", "zentao", "story", "task", "sprint", "iteration", "qa", "review"],
    ["lark", "飞书", "文档", "画板", "白板", "邮件", "日程", "审批", "lark", "feishu", "doc", "docx", "whiteboard", "mail", "email", "calendar"],
    ["cron", "定时", "调度", "日结", "周期", "自动", "采集", "cron", "schedule", "scheduled", "timer", "periodic", "daily", "weekly", "monthly", "collector", "auto"],
    ["sec", "隐私", "安全", "脱敏", "密钥", "权限", "加密", "private", "privacy", "security", "secret", "redact", "auth", "token", "encrypt"],
    ["llm", "大模型", "模型", "重排", "推理", "提示词", "上下文", "llm", "model", "rerank", "reranker", "prompt", "context", "openai", "deepseek", "claude", "gemini", "qwen", "ollama"],
    ["web", "网站", "网页", "前端", "后端", "接口", "服务", "数据库", "web", "website", "frontend", "backend", "api", "http", "server", "sqlite", "postgres", "db"],
];

const CONCEPT_LOOKUP = new Map();
for (const cluster of BILINGUAL_CONCEPT_CLUSTERS) {
    const cid = cluster[0];
    for (let i = 1; i < cluster.length; i++) {
        const key = cluster[i].toLowerCase();
        if (!CONCEPT_LOOKUP.has(key)) CONCEPT_LOOKUP.set(key, []);
        CONCEPT_LOOKUP.get(key).push(cid);
    }
}

function maskApiKey(key) {
    const s = String(key || "").trim();
    if (!s) return "";
    if (s.length <= 8) return "••••";
    return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

function normalizeMemoryEmbeddingConfig(raw, existing = null) {
    const base = existing && typeof existing === "object" ? existing : DEFAULT_MEMORY_EMBEDDING_CONFIG;
    const input = raw && typeof raw === "object" ? raw : {};

    const preset = typeof input.preset === "string" && EMBEDDING_PROVIDER_PRESETS[input.preset]
        ? input.preset
        : (typeof base.preset === "string" && EMBEDDING_PROVIDER_PRESETS[base.preset] ? base.preset : "siliconflow");

    const provider = input.provider === "builtin" || preset === "builtin"
        ? "builtin"
        : input.provider === "openai-compatible"
            ? "openai-compatible"
            : (base.provider === "builtin" ? "builtin" : "openai-compatible");

    const baseUrl = typeof input.baseUrl === "string"
        ? input.baseUrl.trim().replace(/\/+$/, "").slice(0, 300)
        : (base.baseUrl || EMBEDDING_PROVIDER_PRESETS[preset]?.baseUrl || "");

    const model = typeof input.model === "string"
        ? input.model.trim().slice(0, 120)
        : (base.model || EMBEDDING_PROVIDER_PRESETS[preset]?.defaultModel || BUILTIN_MODEL_ID);

    let apiKey = typeof base.apiKey === "string" ? base.apiKey : "";
    if (input.clearApiKey === true) {
        apiKey = "";
    } else if (typeof input.apiKey === "string" && input.apiKey !== "__KEEP__") {
        apiKey = input.apiKey.trim().slice(0, 500);
    }

    const dimRaw = Number(input.dimensions !== undefined ? input.dimensions : base.dimensions);
    const dimensions = Number.isFinite(dimRaw) && dimRaw > 0 ? Math.max(64, Math.min(4096, Math.round(dimRaw))) : 0;

    const batchRaw = Number(input.batchSize !== undefined ? input.batchSize : base.batchSize);
    const batchSize = Number.isFinite(batchRaw) ? Math.max(1, Math.min(64, Math.round(batchRaw))) : 16;

    const minSemRaw = Number(input.minSemanticScore !== undefined ? input.minSemanticScore : base.minSemanticScore);
    const minSemanticScore = Number.isFinite(minSemRaw)
        ? Number(Math.max(0, Math.min(0.95, minSemRaw)).toFixed(2))
        : 0.32;

    return {
        enabled: typeof input.enabled === "boolean" ? input.enabled : (base.enabled !== false),
        preset,
        provider,
        baseUrl,
        apiKey,
        model: provider === "builtin" ? BUILTIN_MODEL_ID : (model || EMBEDDING_PROVIDER_PRESETS[preset]?.defaultModel || "BAAI/bge-m3"),
        dimensions,
        batchSize,
        minSemanticScore,
        lastIndexedModel: typeof input.lastIndexedModel === "string" ? input.lastIndexedModel.slice(0, 120) : (base.lastIndexedModel || ""),
        lastReindexedAt: Number.isFinite(Number(input.lastReindexedAt)) ? Number(input.lastReindexedAt) : (Number(base.lastReindexedAt) || 0),
    };
}

function isLocalEndpointUrl(urlStr) {
    return /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?/i.test(String(urlStr || "").trim());
}

function isExternalEmbeddingConfigured(config) {
    const cfg = normalizeMemoryEmbeddingConfig(config);
    if (!cfg.enabled || cfg.provider === "builtin") return false;
    if (!cfg.baseUrl || !cfg.model) return false;
    return Boolean(cfg.apiKey || isLocalEndpointUrl(cfg.baseUrl));
}

function effectiveEmbeddingModelId(config) {
    const cfg = normalizeMemoryEmbeddingConfig(config);
    if (isExternalEmbeddingConfigured(cfg)) {
        return `${cfg.preset}:${cfg.model}${cfg.dimensions ? `@${cfg.dimensions}` : ""}`;
    }
    return BUILTIN_MODEL_ID;
}

function publicMemoryEmbeddingConfig(config) {
    const cfg = normalizeMemoryEmbeddingConfig(config);
    const externalConfigured = isExternalEmbeddingConfigured(cfg);
    return {
        enabled: cfg.enabled,
        preset: cfg.preset,
        provider: cfg.provider,
        baseUrl: cfg.baseUrl,
        model: cfg.model,
        dimensions: cfg.dimensions,
        batchSize: cfg.batchSize,
        minSemanticScore: cfg.minSemanticScore,
        hasApiKey: Boolean(cfg.apiKey),
        apiKeyPreview: maskApiKey(cfg.apiKey),
        externalConfigured,
        effectiveModel: effectiveEmbeddingModelId(cfg),
        modeLabel: externalConfigured ? `外置多语言 (${cfg.model})` : `内置多语言兜底 (${BUILTIN_MODEL_ID})`,
        lastIndexedModel: cfg.lastIndexedModel,
        lastReindexedAt: cfg.lastReindexedAt,
    };
}

function fnv1a32(str, seed = 0x811c9dc5) {
    let h = seed >>> 0;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
}

function addHashedFeature(vec, feature, weight, dual = false) {
    const dim = vec.length;
    const h1 = fnv1a32(feature, 0x811c9dc5);
    const idx1 = h1 % dim;
    const sign1 = (h1 & 1) === 0 ? 1 : -1;
    vec[idx1] += sign1 * weight;
    if (dual) {
        const h2 = fnv1a32(feature, 0x9e3779b1);
        const idx2 = h2 % dim;
        const sign2 = (h2 & 2) === 0 ? 1 : -1;
        vec[idx2] += sign2 * (weight * 0.65);
    }
}

function l2Normalize(arr) {
    const out = arr instanceof Float32Array ? arr : Float32Array.from(arr);
    let normSq = 0;
    for (let i = 0; i < out.length; i++) normSq += out[i] * out[i];
    if (normSq <= 1e-12) return out;
    const inv = 1 / Math.sqrt(normSq);
    for (let i = 0; i < out.length; i++) out[i] *= inv;
    return out;
}

/**
 * Zero-dependency multilingual semantic-hash vectorizer (256d Float32, L2-normalized).
 * Captures CJK unigrams/bigrams/trigrams, Latin words + subword 3/4-grams, and ZH<->EN concept anchors.
 */
function computeLocalMultilingualVector(text, dim = BUILTIN_DIM) {
    const vec = new Float32Array(dim);
    const cleaned = String(text || "")
        .toLowerCase()
        .replace(/https?:\/\/\S+/g, " ")
        .replace(/[`*_#\[\]()>]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 2400);
    if (!cleaned) return vec;

    const conceptHits = new Map();
    const recordConcept = (token) => {
        const cids = CONCEPT_LOOKUP.get(token);
        if (!cids) return;
        for (const cid of cids) {
            conceptHits.set(cid, (conceptHits.get(cid) || 0) + 1);
        }
    };

    // 1. Latin / alphanumeric words + subword n-grams
    const asciiWords = cleaned.match(/[a-z0-9][a-z0-9._+-]{1,36}/g) || [];
    for (const raw of asciiWords) {
        const w = raw.replace(/^[._+-]+|[._+-]+$/g, "");
        if (w.length < 2) continue;
        addHashedFeature(vec, `w:${w}`, 1.35);
        recordConcept(w);
        if (w.length >= 4 && w.length <= 20) {
            for (let i = 0; i <= w.length - 3; i++) {
                addHashedFeature(vec, `g3:${w.slice(i, i + 3)}`, 0.35);
            }
        }
    }

    // 2. CJK runs: unigrams, bigrams, trigrams + phrase concept anchors
    const cjkRuns = cleaned.match(/[\u4e00-\u9fff]+/g) || [];
    for (const run of cjkRuns) {
        if (run.length <= 6) recordConcept(run);
        for (let i = 0; i < run.length; i++) {
            const ch = run[i];
            addHashedFeature(vec, `c1:${ch}`, 0.42);
            if (i + 1 < run.length) {
                const bi = run.slice(i, i + 2);
                addHashedFeature(vec, `c2:${bi}`, 1.35);
                recordConcept(bi);
            }
            if (i + 2 < run.length) {
                const tri = run.slice(i, i + 3);
                addHashedFeature(vec, `c3:${tri}`, 1.05);
                recordConcept(tri);
            }
            if (i + 3 < run.length) {
                const quad = run.slice(i, i + 4);
                recordConcept(quad);
            }
        }
    }

    // 3. Cross-lingual concept anchor projections (log-tf weighted, dual-hashed for strong recall)
    for (const [cid, count] of conceptHits.entries()) {
        const w = 2.6 * (1 + Math.log(1 + count));
        addHashedFeature(vec, `concept:${cid}:a`, w, true);
        addHashedFeature(vec, `concept:${cid}:b`, w * 0.9, true);
    }

    return l2Normalize(vec);
}

function encodeFloat32Base64(vec) {
    const f32 = vec instanceof Float32Array ? vec : Float32Array.from(vec);
    const bytes = Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
    return bytes.toString("base64");
}

function decodeFloat32Base64(b64) {
    if (typeof b64 !== "string" || !b64) return null;
    try {
        const buf = Buffer.from(b64, "base64");
        if (buf.byteLength < 4 || buf.byteLength % 4 !== 0) return null;
        const copy = new Uint8Array(buf.byteLength);
        copy.set(buf);
        return new Float32Array(copy.buffer);
    } catch {
        return null;
    }
}

function cosineSimilarity(a, b) {
    if (!a || !b || a.length !== b.length || a.length === 0) return 0;
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < a.length; i++) {
        const x = a[i];
        const y = b[i];
        dot += x * y;
        na += x * x;
        nb += y * y;
    }
    if (na <= 1e-12 || nb <= 1e-12) return 0;
    return dot / Math.sqrt(na * nb);
}

function buildEmbeddingText(item) {
    if (!item || typeof item !== "object") return "";
    const parts = [];
    if (item.project) parts.push(`[${item.project}]`);
    if (item.title) parts.push(item.title);
    if (Array.isArray(item.tags) && item.tags.length) parts.push(`#${item.tags.join(" #")}`);
    if (item.l0 && item.l0 !== item.title) parts.push(item.l0);
    if (item.l1 && item.l1 !== item.l0) parts.push(String(item.l1).slice(0, 720));
    return parts.join("\n").trim().slice(0, 1400);
}

function hashEmbeddingText(text, modelId) {
    return createHash("sha256").update(`${modelId}|${text}`).digest("hex").slice(0, 16);
}

function buildEmbeddingEndpointUrl(baseUrl) {
    const clean = String(baseUrl || "").trim().replace(/\/+$/, "");
    if (!clean) throw new Error("请先配置向量模型 API Base URL。");
    return clean.endsWith("/embeddings") ? clean : `${clean}/embeddings`;
}

function postJson(urlStr, headers, bodyObj, timeoutMs = 45_000) {
    return new Promise((resolve, reject) => {
        let parsed;
        try {
            parsed = new URL(urlStr);
        } catch {
            reject(new Error(`无效的向量 API 地址：${urlStr}`));
            return;
        }
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
            reject(new Error("向量 API 仅支持 http:// 或 https:// 地址。"));
            return;
        }
        const payload = Buffer.from(JSON.stringify(bodyObj), "utf8");
        const client = parsed.protocol === "https:" ? https : http;
        const req = client.request({
            protocol: parsed.protocol,
            hostname: parsed.hostname,
            port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
            path: `${parsed.pathname}${parsed.search}`,
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Content-Length": payload.length,
                "User-Agent": "QLEX-MemoryEmbeddings/3.5.0",
                ...headers,
            },
            timeout: timeoutMs,
        }, (res) => {
            const chunks = [];
            let size = 0;
            res.on("data", chunk => {
                size += chunk.length;
                if (size > 16 * 1024 * 1024) {
                    req.destroy(new Error("向量接口返回体积超出限制 (16MB)"));
                    return;
                }
                chunks.push(chunk);
            });
            res.on("end", () => {
                resolve({ status: res.statusCode || 0, text: Buffer.concat(chunks).toString("utf8") });
            });
        });
        req.on("timeout", () => req.destroy(new Error("向量接口请求超时")));
        req.on("error", err => reject(new Error(`向量接口连接失败：${err.message}`)));
        req.write(payload);
        req.end();
    });
}

async function fetchExternalEmbeddings(config, texts, { timeoutMs = 45_000 } = {}) {
    const cfg = normalizeMemoryEmbeddingConfig(config);
    if (!isExternalEmbeddingConfigured(cfg)) {
        throw new Error("未配置可用的外置向量模型 API。");
    }
    const endpoint = buildEmbeddingEndpointUrl(cfg.baseUrl);
    const headers = cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {};
    const cleanInputs = texts.map(t => String(t || "").trim().slice(0, 3000) || " ");
    const batchSize = cfg.batchSize || 16;
    const vectors = [];
    let dimensions = 0;
    let totalTokens = 0;

    for (let i = 0; i < cleanInputs.length; i += batchSize) {
        const batch = cleanInputs.slice(i, i + batchSize);
        const body = {
            model: cfg.model,
            input: batch,
            ...(cfg.dimensions > 0 ? { dimensions: cfg.dimensions } : {}),
        };
        let res = await postJson(endpoint, headers, body, timeoutMs);
        // Retry without explicit dimensions if provider rejects custom dimension parameter
        if (res.status === 400 && cfg.dimensions > 0 && /dimension/i.test(res.text)) {
            const fallbackBody = { model: cfg.model, input: batch };
            res = await postJson(endpoint, headers, fallbackBody, timeoutMs);
        }
        if (res.status < 200 || res.status >= 300) {
            throw new Error(`向量接口错误 (HTTP ${res.status}): ${res.text.slice(0, 220)}`);
        }
        const parsed = JSON.parse(res.text);
        const list = Array.isArray(parsed.data) ? parsed.data : [];
        if (list.length !== batch.length) {
            throw new Error(`向量返回条数不匹配：期望 ${batch.length}，实际 ${list.length}`);
        }
        list.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
        for (const row of list) {
            if (!Array.isArray(row?.embedding) || !row.embedding.length) {
                throw new Error("向量接口返回了空向量。");
            }
            const normVec = l2Normalize(row.embedding);
            if (!dimensions) dimensions = normVec.length;
            vectors.push(normVec);
        }
        totalTokens += parsed.usage?.total_tokens || parsed.usage?.prompt_tokens || 0;
    }

    return {
        model: effectiveEmbeddingModelId(cfg),
        rawModel: cfg.model,
        dimensions,
        vectors,
        totalTokens,
        degraded: false,
    };
}

/**
 * Dual-track embedder: uses configured external multilingual API (e.g. BGE-M3 / text-embedding-v3 / Ollama),
 * and seamlessly falls back to builtin multilingual semantic-hash vectors when offline or unconfigured.
 */
async function embedTexts(config, texts, { allowFallback = true, timeoutMs = 45_000 } = {}) {
    const list = Array.isArray(texts) ? texts : [String(texts || "")];
    if (!list.length) {
        return { model: effectiveEmbeddingModelId(config), dimensions: 0, vectors: [], totalTokens: 0, degraded: false };
    }
    const cfg = normalizeMemoryEmbeddingConfig(config);
    if (isExternalEmbeddingConfigured(cfg)) {
        try {
            return await fetchExternalEmbeddings(cfg, list, { timeoutMs });
        } catch (err) {
            if (!allowFallback) throw err;
            return {
                model: BUILTIN_MODEL_ID,
                rawModel: BUILTIN_MODEL_ID,
                dimensions: BUILTIN_DIM,
                vectors: list.map(t => computeLocalMultilingualVector(t, BUILTIN_DIM)),
                totalTokens: 0,
                degraded: true,
                fallbackError: err?.message || String(err),
            };
        }
    }
    return {
        model: BUILTIN_MODEL_ID,
        rawModel: BUILTIN_MODEL_ID,
        dimensions: BUILTIN_DIM,
        vectors: list.map(t => computeLocalMultilingualVector(t, BUILTIN_DIM)),
        totalTokens: 0,
        degraded: cfg.provider !== "builtin",
    };
}

async function testMemoryEmbeddingConnection(config) {
    const startedAt = Date.now();
    const cfg = normalizeMemoryEmbeddingConfig(config);
    if (cfg.provider === "builtin") {
        const vec = computeLocalMultilingualVector("QLEX 多语言记忆向量测试 / multilingual semantic test");
        return {
            ok: true,
            provider: "builtin",
            model: BUILTIN_MODEL_ID,
            dimensions: vec.length,
            latencyMs: Date.now() - startedAt,
        };
    }
    const res = await fetchExternalEmbeddings(cfg, ["QLEX 多语言记忆向量连通性测试 / multilingual semantic test"], { timeoutMs: 20_000 });
    return {
        ok: true,
        provider: cfg.provider,
        model: res.rawModel || cfg.model,
        dimensions: res.dimensions,
        latencyMs: Date.now() - startedAt,
    };
}

module.exports = {
    BUILTIN_MODEL_ID,
    BUILTIN_DIM,
    EMBEDDING_PROVIDER_PRESETS,
    DEFAULT_MEMORY_EMBEDDING_CONFIG,
    normalizeMemoryEmbeddingConfig,
    publicMemoryEmbeddingConfig,
    isExternalEmbeddingConfigured,
    effectiveEmbeddingModelId,
    computeLocalMultilingualVector,
    encodeFloat32Base64,
    decodeFloat32Base64,
    cosineSimilarity,
    buildEmbeddingText,
    hashEmbeddingText,
    fetchExternalEmbeddings,
    embedTexts,
    testMemoryEmbeddingConnection,
};
