"use strict";

/**
 * QLEX Native Multi-Agent Log Collector (Zero-External-Dependency)
 *
 * Collects sessions, token usage, workspaces, quotas, and memory topics natively from:
 *  - Codex: ~/.codex/sessions/<YYYY>/<MM>/<DD>/rollout-*.jsonl + ~/.codex/history.jsonl
 *  - Claude Code: ~/.claude/projects/<proj>/*.jsonl (incl. subagents) + ~/.claude/history.jsonl
 *  - Antigravity: ~/.t3/userdata/providers/antigravity/.../transcript.jsonl + ~/.gemini/antigravity/brain/**
 *  - Hermes: ~/.hermes/state.db (and profiles/<p>/state.db) via read-only sqlite3
 *  - DSH (DeepSeek Harness): ~/.dsh/sessions/** /session*.jsonl(.zstd) + Desktop harness
 */

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { createHash } = require("node:crypto");
const { homedir } = require("node:os");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);
let _NodeDatabaseSync = null;
try {
    _NodeDatabaseSync = require("node:sqlite").DatabaseSync || null;
} catch {
    _NodeDatabaseSync = null;
}

/**
 * Cross-platform read-only SQLite query helper:
 *  1. Built-in `node:sqlite` (Node 22.5+ / Electron 36+ — zero external binary, works on Windows & macOS)
 *  2. `sqlite3 -readonly -json` CLI fallback
 *  3. `python3` / `python` sqlite3 module fallback (for older runtimes without sqlite3.exe on Windows)
 */
async function querySqliteReadOnly(dbPath, sql, { timeout = 8000, maxBuffer = 12 * 1024 * 1024 } = {}) {
    if (!dbPath || !fs.existsSync(dbPath)) return [];
    let lastErr = null;
    if (_NodeDatabaseSync) {
        let db = null;
        try {
            db = new _NodeDatabaseSync(dbPath, { readOnly: true });
            const rows = db.prepare(sql).all();
            return Array.isArray(rows) ? rows.map(r => ({ ...r })) : [];
        } catch (err) {
            lastErr = err;
        } finally {
            try { db?.close(); } catch { /* ignore */ }
        }
    }
    try {
        const { stdout } = await execFileAsync(
            "sqlite3",
            ["-readonly", "-json", dbPath, sql],
            { timeout, maxBuffer, windowsHide: true }
        );
        return JSON.parse(stdout || "[]");
    } catch (err) {
        lastErr = err;
    }
    const pyScript = [
        "import json, sqlite3, sys",
        "p, q = sys.argv[1], sys.argv[2]",
        "con = sqlite3.connect('file:' + p.replace('\\\\', '/') + '?mode=ro', uri=True, timeout=5)",
        "con.row_factory = sqlite3.Row",
        "cur = con.execute(q)",
        "print(json.dumps([dict(r) for r in cur.fetchall()], ensure_ascii=False))",
        "con.close()",
    ].join("\n");
    for (const pyBin of (process.platform === "win32" ? ["python", "python3"] : ["python3", "python"])) {
        try {
            const { stdout } = await execFileAsync(
                pyBin,
                ["-c", pyScript, dbPath, sql],
                { timeout, maxBuffer, windowsHide: true }
            );
            return JSON.parse(stdout || "[]");
        } catch (err) {
            lastErr = err;
        }
    }
    throw lastErr || new Error("SQLite reader unavailable");
}
const SOURCES = ["antigravity", "codex", "claude", "hermes", "dsh", "workbuddy", "zcode", "t3code"];
const SOURCE_LABELS = {
    antigravity: "Antigravity",
    codex: "Codex",
    claude: "Claude Code",
    hermes: "Hermes",
    dsh: "DSH",
    workbuddy: "WorkBuddy",
    zcode: "ZCode",
    t3code: "T3 Code",
};

const SECRET_PATTERN = /(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._-]{16,}|(?:password|api[_-]?key|access[_-]?token)\s*[:=]\s*["']?[^\s"',;]{6,}["']?)/gi;

function num(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
}

function localDateKey(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function sanitizeTopic(text, maxLen = 200) {
    if (typeof text !== "string") return "";
    return text
        .replace(SECRET_PATTERN, "[REDACTED]")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxLen);
}

function safeReaddir(dir) {
    try {
        return fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return [];
    }
}

function walkFiles(rootDir, predicate, { maxDepth = 5, maxFiles = 600, minMtimeMs = 0 } = {}) {
    const out = [];
    if (!rootDir || !fs.existsSync(rootDir)) return out;
    function scan(dir, depth) {
        if (depth > maxDepth || out.length >= maxFiles) return;
        for (const ent of safeReaddir(dir)) {
            if (out.length >= maxFiles) return;
            const full = path.join(dir, ent.name);
            if (ent.isDirectory()) {
                if (ent.name === "node_modules" || ent.name === ".git") continue;
                scan(full, depth + 1);
            } else if (ent.isFile() && predicate(ent.name, full)) {
                try {
                    const st = fs.statSync(full);
                    if (minMtimeMs && st.mtimeMs < minMtimeMs) continue;
                    out.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
                } catch { /* ignore unreadable */ }
            }
        }
    }
    scan(rootDir, 0);
    return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function decodeDshWorkspaceSlug(slug) {
    if (typeof slug !== "string" || !slug.startsWith("--")) return "";
    const trimmed = slug.replace(/^--|--$/g, "");
    const decoded = trimmed.replace(/~([0-9A-Fa-f]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    const candidate = "/" + decoded.replace(/-/g, "/");
    return fs.existsSync(candidate) ? candidate : "";
}

function decodeClaudeProjectSlug(slug) {
    if (typeof slug !== "string" || !slug.startsWith("-")) return "";
    const candidate = "/" + slug.slice(1).replace(/-/g, "/");
    return fs.existsSync(candidate) ? candidate : "";
}

const NOISE_CRON_TITLE_RE = /^(?:每日工作日报|个人日报|个人周报|工作日报|邮件简报|周报汇总|月报汇总|定时任务|scheduled\s+task|daily\s+digest|daily\s+standup|morning\s+brief|evening\s+brief)/i;
const NOISE_DATE_BADGE_RE = /(?:（\d{2}:\d{2}）|\(\d{2}:\d{2}\))?\s*[·•]\s*(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}(?:\s+\d{2}:\d{2})?$/i;
const NOISE_SYSTEM_RE = /^(?:<system-reminder>|<copilot-context>|<t3_code_instructions>|<context_summary>|<environment_context>|group\s+chat\s+system:|context\s+handoff|provider\s+context\s+handoff|current\s+runtime\s+context|describe\s+contents\s+of\s+attached\s+image|attached\s+image|\[historical\s+|\[image:|\[file:|\[attached\b|@file:|#\s*files\s+mentioned\s+by\s+the\s+user|#\s*agents\.md\s+instructions)/i;
const NOISE_TRIVIAL_CMD_RE = /^(?:implement\s+the\s+plan\.?|continue\.?|ok\.?|yes\.?|done\.?|继续|好的|好的[，,。]?\s*好了告知我|收到|确认|修复|打包推送|打包|推送|授权好了|核对下|核对一下|看看|试一下|重新生成|开始吧|可以|可以的|没问题|好的谢谢|用飞书\s*cli\s*获取内容|梳理下项目[，,。]?\s*(?:并给出优化建议)?|feishu\s+whiteboard\s+designer)$/i;
const NOISE_SOCIAL_SHARE_RE = /复制打开抖音|长按复制此条消息|打开小红书|打开哔哩哔哩/i;
const INVALID_PROJECT_NAMES = new Set([
    "documents", "desktop", "downloads", "home", "users", "user", "tmp", "temp", "var", "etc",
    "new-chat", "new_chat", "untitled", "workspace", "default", "agent", "agents", "brain",
    "logs", "sessions", "projects", "library", "applications", "qijingchun", "mac", "mini",
]);

function normalizeProjectName(raw) {
    const name = String(raw || "").trim();
    if (!name) return "";
    const lower = name.toLowerCase();
    if (INVALID_PROJECT_NAMES.has(lower)) return "";
    // Reject 1-2 char ASCII fragments (e.g. "gu" from slug decode) or bare numbers/dates
    if (/^[a-z0-9._-]{1,2}$/i.test(name)) return "";
    if (/^\d{4}(?:[-_]\d{2}){0,2}$/.test(name)) return "";
    return name;
}

function isNoiseTopicText(text, meta = {}) {
    const s = String(text || "").trim();
    if (!s || s.length < 6) return true;
    if (meta.sessionId && /^cron_/i.test(String(meta.sessionId))) return true;
    if (NOISE_CRON_TITLE_RE.test(s) || NOISE_DATE_BADGE_RE.test(s)) return true;
    if (NOISE_SYSTEM_RE.test(s) || NOISE_SOCIAL_SHARE_RE.test(s)) return true;
    if (NOISE_TRIVIAL_CMD_RE.test(s)) return true;
    // Reject bare URLs / paths with almost no surrounding semantic text
    const withoutUrls = s.replace(/https?:\/\/\S+/gi, "").replace(/(?:^|\s)\/[\w.\-\/\u4e00-\u9fff]+/g, "").replace(/[^\p{L}\p{N}]+/gu, "");
    if (withoutUrls.length < 6) return true;
    return false;
}

function extractRealUserText(raw) {
    if (typeof raw !== "string") return "";
    let s = raw;
    // Strip T3 Code wrapper instructions & extract inner user_request if nested
    const innerMatch = s.match(/<user_request>([\s\S]*?)<\/user_request>/);
    if (innerMatch) {
        s = innerMatch[1];
    } else {
        const upperMatch = s.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
        if (upperMatch) s = upperMatch[1];
    }
    // If T3 context handoff wrapper is present, take only the trailing "User message:" block
    const handoffIdx = s.lastIndexOf("\nUser message:\n");
    if (handoffIdx >= 0 && /Context handoff/i.test(s.slice(0, handoffIdx))) {
        s = s.slice(handoffIdx + "\nUser message:\n".length);
    }
    s = s.replace(/<t3_code_instructions>[\s\S]*?<\/t3_code_instructions>/gi, "");
    s = s.replace(/<t3_code_instructions>[\s\S]*$/gi, ""); // Also strip truncated unclosed wrapper!
    s = s.replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, "");
    s = s.replace(/<CONTEXT_SUMMARY>[\s\S]*$/gi, "");
    s = s.replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, "");
    s = s.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "");
    s = s.replace(/<runtime_info>[\s\S]*?<\/runtime_info>/gi, "");
    s = s.replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, "");
    s = s.replace(/<workspace_folders>[\s\S]*?<\/workspace_folders>/gi, "");
    s = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "");
    s = s.replace(/<copilot-context>[\s\S]*?<\/copilot-context>/gi, "");
    s = s.replace(/<external_codex_[^>]*>[\s\S]*?<\/external_codex_[^>]*>/gi, "");
    // Strip Orca bot orchestration preamble & Hermes IM gateway origin headers
    s = s.replace(/\[Orca:\s*your\s+other\s+chats\s+active[\s\S]*?\]\s*/gi, "");
    s = s.replace(/\[Orca:\s*you\s+are\s+in\s+your\s+first\s+run[\s\S]*?(?:\n\n|$)/gi, "");
    s = s.replace(/^Gateway\s+message\s+origin\s*\([^)]*\):\s*\{[^\n]*\}\s*/gim, "");
    s = s.replace(/\[PRIOR\s+CONTEXT[\s\S]*?\[END\s+OF\s+PRIOR\s+CONTEXT[^\]]*\]/gi, "");
    s = s.replace(/\[CONTEXT\s+COMPACTION[^\]]*\][\s\S]*$/gi, "");
    s = s.replace(/\[Image:[^\]]*\]/gi, "");
    s = s.replace(/\[File:[^\]]*\]/gi, "");
    s = s.replace(/\[Attached\s+image[^\]]*\]/gi, "");
    s = s.replace(/#\s*Files\s+mentioned\s+by\s+the\s+user:[\s\S]*$/gi, "");
    if (/^#\s*AGENTS\.md instructions/i.test(s.trim())) return "";
    return sanitizeTopic(s, 200);
}

const ZSTD_MAGIC = Buffer.from([0x28, 0xB5, 0x2F, 0xFD]);

function cleanAssistantOutput(raw, maxLen = 420) {
    if (typeof raw !== "string") return "";
    let s = raw
        .replace(SECRET_PATTERN, "[REDACTED]")
        .replace(/\[PRIOR\s+CONTEXT[\s\S]*?\[END\s+OF\s+PRIOR\s+CONTEXT[^\]]*\]/gi, " ")
        .replace(/\[CONTEXT\s+COMPACTION[^\]]*\][\s\S]*$/gi, " ")
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
        .replace(/\[([^\]]+)\]\((?:file:\/\/|https?:\/\/)[^)]+\)/g, "$1")
        .replace(/\r/g, "")
        .replace(/\n{3,}/g, "\n\n")
        .replace(/[ \t]{2,}/g, " ")
        .replace(/^[`\s]+|[`\s]+$/g, "")
        .trim();
    const meaningful = s.replace(/[^\p{L}\p{N}]+/gu, "");
    if (meaningful.length < 24) return "";
    if (s.length > maxLen) s = s.slice(0, maxLen).trim() + "…";
    return s;
}

function collectFileRefs(str, fileSet) {
    if (typeof str !== "string" || !str || fileSet.size >= 10) return;
    const matches = str.match(/[A-Za-z0-9\u4e00-\u9fff._-]{2,64}\.(?:js|mjs|cjs|ts|tsx|py|md|json|pptx|docx|xlsx|pdf|css|html|sh|go|rs|yaml|yml|sql|drawio|png|jpg|mp4)\b/g);
    if (!matches) return;
    for (const rawM of matches) {
        if (fileSet.size >= 10) break;
        const m = rawM.replace(/^["'`\\]+|["'`\\]+$/g, "");
        const lower = m.toLowerCase();
        if (!m || lower === "transcript.jsonl" || lower === "package-lock.json" || lower.endsWith(".tmp")) continue;
        fileSet.add(m);
    }
}

function buildSessionEpisode({
    source,
    sessionId,
    workspace = "",
    lastActive = 0,
    startedAt = 0,
    titleHint = "",
    problems = [],
    toolsUsed = [],
    filesTouched = [],
    outputs = [],
    turns = 0,
    dailyBuckets = {},
}) {
    if (!sessionId || /^cron_/i.test(String(sessionId))) return null;
    const cleanProblems = [];
    for (const p of problems || []) {
        const s = sanitizeTopic(String(p || ""), 180);
        if (!s || s.length < 6 || isNoiseTopicText(s, { sessionId })) continue;
        if (!cleanProblems.some(x => x === s)) cleanProblems.push(s);
        if (cleanProblems.length >= 4) break;
    }
    const cleanOutputs = [];
    for (const o of outputs || []) {
        const s = cleanAssistantOutput(String(o || ""), 420);
        if (!s || s.length < 30 || NOISE_SYSTEM_RE.test(s)) continue;
        if (!cleanOutputs.some(x => x === s)) cleanOutputs.push(s);
    }
    const finalOutputs = cleanOutputs.slice(-2);

    const hintClean = sanitizeTopic(String(titleHint || ""), 80);
    const validHint = hintClean && hintClean !== "New thread" && !isNoiseTopicText(hintClean, { sessionId }) ? hintClean : "";
    const title = validHint || sanitizeTopic(cleanProblems[0] || "", 68) || sanitizeTopic(finalOutputs[0] || "", 68);
    if (!title || isNoiseTopicText(title, { sessionId })) return null;
    // Require genuine work substance: at least 1 output OR (1 problem + tool actions)
    if (!finalOutputs.length && !(cleanProblems.length && (toolsUsed?.length || filesTouched?.length))) return null;

    const tokens = Object.values(dailyBuckets || {}).reduce((sum, b) => sum + num(b?.tokens), 0);
    const project = normalizeProjectName(workspace ? path.basename(workspace) : "");
    const activeMs = lastActive || startedAt || Date.now();
    const startMs = startedAt || activeMs;

    return {
        source,
        sessionId: String(sessionId),
        date: localDateKey(activeMs),
        startedDate: localDateKey(startMs),
        lastActive: activeMs,
        project,
        workspace: workspace || "",
        title,
        problems: cleanProblems,
        toolsUsed: [...new Set((toolsUsed || []).filter(Boolean))].slice(0, 8),
        filesTouched: [...new Set((filesTouched || []).filter(Boolean))].slice(0, 8),
        outputs: finalOutputs,
        turns: Math.max(turns || 0, finalOutputs.length),
        tokens,
    };
}

function decompressZstdSync(buf) {
    if (typeof zlib.zstdDecompressSync !== "function" || !Buffer.isBuffer(buf) || !buf.length) {
        return "";
    }
    // DSH appends each event batch as a concatenated ZSTD frame; Node's zstdDecompressSync stops after frame 1.
    const offsets = [];
    let idx = 0;
    while ((idx = buf.indexOf(ZSTD_MAGIC, idx)) !== -1) {
        offsets.push(idx);
        idx += 4;
    }
    if (offsets.length <= 1) {
        return zlib.zstdDecompressSync(buf).toString("utf8");
    }
    const chunks = [];
    for (let i = 0; i < offsets.length; i++) {
        const end = i + 1 < offsets.length ? offsets[i + 1] : buf.length;
        try {
            chunks.push(zlib.zstdDecompressSync(buf.subarray(offsets[i], end)).toString("utf8"));
        } catch {
            // Rare false-positive magic inside compressed payload: merge with next frame boundary
            if (i + 1 < offsets.length) {
                try {
                    const nextEnd = i + 2 < offsets.length ? offsets[i + 2] : buf.length;
                    chunks.push(zlib.zstdDecompressSync(buf.subarray(offsets[i], nextEnd)).toString("utf8"));
                    i++;
                } catch { /* skip corrupt frame */ }
            }
        }
    }
    return chunks.join("\n");
}

function createFileCache(cachePath) {
    let data = { version: 1, files: {}, sessionLedgers: {}, nativeSummary: null };
    if (cachePath) {
        try {
            const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
            if (parsed && parsed.version === 1 && parsed.files) {
                data = {
                    version: 1,
                    files: parsed.files || {},
                    sessionLedgers: parsed.sessionLedgers && typeof parsed.sessionLedgers === "object" ? parsed.sessionLedgers : {},
                    nativeSummary: parsed.nativeSummary || null,
                };
            }
        } catch { /* fresh cache */ }
    }
    let dirty = false;

    function get(filePath, sig) {
        const hit = data.files[filePath];
        if (hit && hit.sig === sig) return hit.value;
        return null;
    }

    function set(filePath, sig, value) {
        data.files[filePath] = { sig, value };
        dirty = true;
    }

    function getLedger(key) {
        return data.sessionLedgers[key] || null;
    }

    function setLedger(key, ledger) {
        data.sessionLedgers[key] = ledger;
        dirty = true;
    }

    function setNativeSummary(summary) {
        data.nativeSummary = summary;
        dirty = true;
    }

    function flush() {
        if (!dirty || !cachePath) return;
        try {
            // Cap cache to 1500 most recent entries
            const keys = Object.keys(data.files);
            if (keys.length > 1500) {
                for (const k of keys.slice(0, keys.length - 1200)) delete data.files[k];
            }
            const ledgerKeys = Object.keys(data.sessionLedgers);
            if (ledgerKeys.length > 2000) {
                const sorted = ledgerKeys.sort((a, b) => (data.sessionLedgers[a]?.updatedAt || 0) - (data.sessionLedgers[b]?.updatedAt || 0));
                for (const k of sorted.slice(0, ledgerKeys.length - 1600)) delete data.sessionLedgers[k];
            }
            fs.mkdirSync(path.dirname(cachePath), { recursive: true });
            fs.writeFileSync(cachePath, JSON.stringify(data));
            dirty = false;
        } catch { /* non-fatal */ }
    }

    return { get, set, getLedger, setLedger, setNativeSummary, flush };
}

/**
 * Attribute cumulative session token counters (e.g. Hermes / WorkBuddy SQLite sessions)
 * into stable per-day buckets so resuming a multi-day session NEVER steals tokens from past days.
 *
 * - First sight: if `initialDayWeights` spans multiple dates (from messages timestamps), split
 *   proportionally across those dates with integer remainder on the latest date.
 * - Subsequent sights: freeze all historical date buckets and attribute ONLY positive deltas
 *   (`newTotal - prevTotal`) to `activeDate`.
 */
function allocateCumulativeSessionBuckets(cache, ledgerKey, totals, activeDate, initialDayWeights = null) {
    const clean = {
        input: num(totals?.input),
        output: num(totals?.output),
        cacheRead: num(totals?.cacheRead),
        cacheWrite: num(totals?.cacheWrite),
        tokens: num(totals?.tokens),
    };
    if (clean.tokens <= 0) {
        const existing = cache?.getLedger?.(ledgerKey);
        return existing?.buckets ? structuredClone(existing.buckets) : {};
    }

    const existing = cache?.getLedger?.(ledgerKey);
    if (existing && existing.buckets && existing.lastTotals) {
        const buckets = structuredClone(existing.buckets);
        const prev = existing.lastTotals;
        const dIn = Math.max(0, clean.input - num(prev.input));
        const dOut = Math.max(0, clean.output - num(prev.output));
        const dCr = Math.max(0, clean.cacheRead - num(prev.cacheRead));
        const dCw = Math.max(0, clean.cacheWrite - num(prev.cacheWrite));
        const dTok = Math.max(0, clean.tokens - num(prev.tokens));
        if (dTok > 0 || dIn > 0 || dOut > 0 || dCr > 0 || dCw > 0) {
            const b = buckets[activeDate] || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0 };
            b.input += dIn;
            b.output += dOut;
            b.cacheRead += dCr;
            b.cacheWrite += dCw;
            b.tokens += dTok || (dIn + dOut + dCr + dCw);
            buckets[activeDate] = b;
            cache.setLedger(ledgerKey, {
                lastTotals: {
                    input: Math.max(num(prev.input), clean.input),
                    output: Math.max(num(prev.output), clean.output),
                    cacheRead: Math.max(num(prev.cacheRead), clean.cacheRead),
                    cacheWrite: Math.max(num(prev.cacheWrite), clean.cacheWrite),
                    tokens: Math.max(num(prev.tokens), clean.tokens),
                },
                buckets,
                updatedAt: Date.now(),
            });
        }
        return buckets;
    }

    // First-time attribution
    const buckets = {};
    const weightEntries = Array.isArray(initialDayWeights)
        ? initialDayWeights.filter(w => w && /^\d{4}-\d{2}-\d{2}$/.test(w.date) && num(w.weight) > 0)
            .sort((a, b) => a.date.localeCompare(b.date))
        : [];
    const totalWeight = weightEntries.reduce((s, w) => s + num(w.weight), 0);

    if (weightEntries.length > 1 && totalWeight > 0) {
        const rem = { ...clean };
        for (let i = 0; i < weightEntries.length; i++) {
            const { date, weight } = weightEntries[i];
            const isLast = i === weightEntries.length - 1;
            const share = isLast
                ? { ...rem }
                : {
                    input: Math.min(rem.input, Math.round((clean.input * num(weight)) / totalWeight)),
                    output: Math.min(rem.output, Math.round((clean.output * num(weight)) / totalWeight)),
                    cacheRead: Math.min(rem.cacheRead, Math.round((clean.cacheRead * num(weight)) / totalWeight)),
                    cacheWrite: Math.min(rem.cacheWrite, Math.round((clean.cacheWrite * num(weight)) / totalWeight)),
                    tokens: 0,
                };
            if (!isLast) {
                share.tokens = share.input + share.output + share.cacheRead + share.cacheWrite;
                if (share.tokens === 0 && clean.tokens > 0) {
                    share.tokens = Math.min(rem.tokens, Math.round((clean.tokens * num(weight)) / totalWeight));
                }
                rem.input = Math.max(0, rem.input - share.input);
                rem.output = Math.max(0, rem.output - share.output);
                rem.cacheRead = Math.max(0, rem.cacheRead - share.cacheRead);
                rem.cacheWrite = Math.max(0, rem.cacheWrite - share.cacheWrite);
                rem.tokens = Math.max(0, rem.tokens - share.tokens);
            }
            if (share.tokens > 0) buckets[date] = share;
        }
    } else {
        buckets[activeDate] = { ...clean };
    }

    if (cache?.setLedger) {
        cache.setLedger(ledgerKey, {
            lastTotals: { ...clean },
            buckets,
            updatedAt: Date.now(),
        });
    }
    return buckets;
}

/**
 * 1. Codex Collector (~/.codex/sessions/<YYYY>/<MM>/<DD>/rollout-*.jsonl)
 */
function parseCodexFile(fileInfo, cache) {
    const sig = `codex4:${fileInfo.mtimeMs}:${fileInfo.size}`;
    const cached = cache.get(fileInfo.path, sig);
    if (cached) return cached;

    let sessionId = path.basename(fileInfo.path, ".jsonl");
    let workspace = "";
    let lastActive = fileInfo.mtimeMs;
    let firstTs = 0;
    const dailyBuckets = {}; // date -> { input, output, cacheRead, cacheWrite, tokens }
    const topicsByDay = new Map();
    const problems = [];
    const outputs = [];
    const toolsUsed = new Set();
    const filesTouched = new Set();
    let turns = 0;
    let prevTotal = null;

    const pushCodexTopic = (ts, rawMsg) => {
        if (typeof rawMsg !== "string" || !rawMsg) return;
        const clean = extractRealUserText(rawMsg);
        if (!clean || clean.length < 6 || /^\$[a-z0-9._-]+$/i.test(clean) || isNoiseTopicText(clean)) return;
        if (problems.length < 4 && !problems.includes(clean)) problems.push(clean);
        collectFileRefs(rawMsg, filesTouched);
        const date = localDateKey(ts);
        let list = topicsByDay.get(date);
        if (!list) { list = []; topicsByDay.set(date, list); }
        if (!list.some(x => x.text === clean)) {
            list.push({ date, ts, source: "codex", project: normalizeProjectName(workspace ? path.basename(workspace) : ""), text: clean });
            if (list.length > 8) list.shift();
        }
    };

    try {
        const text = fs.readFileSync(fileInfo.path, "utf8");
        for (const line of text.split("\n")) {
            if (!line || line[0] !== "{") continue;
            let row;
            try { row = JSON.parse(line); } catch { continue; }
            const ts = Date.parse(row.timestamp) || fileInfo.mtimeMs;
            if (!firstTs || ts < firstTs) firstTs = ts;
            if (ts > lastActive) lastActive = ts;

            if (row.type === "session_meta" && row.payload) {
                if (row.payload.session_id || row.payload.id) sessionId = String(row.payload.session_id || row.payload.id);
                if (typeof row.payload.cwd === "string" && path.isAbsolute(row.payload.cwd)) workspace = path.normalize(row.payload.cwd);
                continue;
            }

            if (row.type === "event_msg" && row.payload?.type === "token_count" && row.payload.info) {
                const info = row.payload.info;
                const last = info.last_token_usage;
                const total = info.total_token_usage;
                let input = 0, output = 0, cacheRead = 0, cacheWrite = 0;
                if (last && typeof last === "object") {
                    cacheRead = num(last.cached_input_tokens);
                    cacheWrite = num(last.cache_write_input_tokens);
                    const rawIn = num(last.input_tokens);
                    input = rawIn >= cacheRead ? rawIn - cacheRead : rawIn;
                    output = num(last.output_tokens);
                } else if (total && typeof total === "object") {
                    const totIn = num(total.input_tokens);
                    const totOut = num(total.output_tokens);
                    const totCr = num(total.cached_input_tokens);
                    const totCw = num(total.cache_write_input_tokens);
                    if (prevTotal) {
                        const dIn = Math.max(0, totIn - prevTotal.totIn);
                        const dCr = Math.max(0, totCr - prevTotal.totCr);
                        input = dIn >= dCr ? dIn - dCr : dIn;
                        cacheRead = dCr;
                        cacheWrite = Math.max(0, totCw - prevTotal.totCw);
                        output = Math.max(0, totOut - prevTotal.totOut);
                    }
                    prevTotal = { totIn, totOut, totCr, totCw };
                }
                const tokens = input + output + cacheRead + cacheWrite;
                if (tokens > 0) {
                    const date = localDateKey(ts);
                    const b = dailyBuckets[date] || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0 };
                    b.input += input;
                    b.output += output;
                    b.cacheRead += cacheRead;
                    b.cacheWrite += cacheWrite;
                    b.tokens += tokens;
                    dailyBuckets[date] = b;
                }
                continue;
            }

            if (row.type === "event_msg" && row.payload?.type === "user_message" && typeof row.payload.message === "string") {
                pushCodexTopic(ts, row.payload.message);
            } else if (row.type === "response_item" && row.payload?.type === "message" && row.payload?.role === "user") {
                const content = Array.isArray(row.payload.content)
                    ? row.payload.content.map(c => (typeof c === "string" ? c : c?.text || "")).join(" ")
                    : typeof row.payload.content === "string" ? row.payload.content : "";
                pushCodexTopic(ts, content);
            } else if (row.type === "response_item" && row.payload?.type === "message" && row.payload?.role === "assistant") {
                turns++;
                const content = Array.isArray(row.payload.content)
                    ? row.payload.content.map(c => (typeof c === "string" ? c : c?.text || "")).join("\n")
                    : typeof row.payload.content === "string" ? row.payload.content : "";
                if (content.trim().length >= 30) {
                    outputs.push(content);
                    collectFileRefs(content, filesTouched);
                }
            } else if (row.type === "response_item" && (row.payload?.type === "custom_tool_call" || row.payload?.type === "function_call")) {
                if (row.payload.name) toolsUsed.add(String(row.payload.name));
                if (typeof row.payload.input === "string") collectFileRefs(row.payload.input, filesTouched);
                if (typeof row.payload.arguments === "string") collectFileRefs(row.payload.arguments, filesTouched);
            }
        }
    } catch { /* unreadable */ }

    const topics = [];
    const projName = normalizeProjectName(workspace ? path.basename(workspace) : "");
    for (const d of [...topicsByDay.keys()].sort().slice(-14)) {
        for (const t of topicsByDay.get(d)) {
            if (!t.project && projName) t.project = projName;
            topics.push(t);
        }
    }

    const episode = buildSessionEpisode({
        source: "codex",
        sessionId,
        workspace,
        lastActive,
        startedAt: firstTs || lastActive,
        problems,
        toolsUsed: [...toolsUsed],
        filesTouched: [...filesTouched],
        outputs,
        turns,
        dailyBuckets,
    });

    const parsed = { source: "codex", sessionId, workspace, lastActive, dailyBuckets, topics, episode };
    cache.set(fileInfo.path, sig, parsed);
    return parsed;
}

/**
 * 2. Claude Code Collector (~/.claude/projects/<slug>/*.jsonl)
 */
function parseClaudeFile(fileInfo, cache) {
    const sig = `claude3:${fileInfo.mtimeMs}:${fileInfo.size}`;
    const cached = cache.get(fileInfo.path, sig);
    if (cached) return cached;

    let sessionId = path.basename(fileInfo.path, ".jsonl");
    const slugDir = path.basename(path.dirname(fileInfo.path));
    let workspace = decodeClaudeProjectSlug(slugDir);
    let lastActive = fileInfo.mtimeMs;
    let firstTs = 0;
    const dailyBuckets = {};
    const topics = [];
    const problems = [];
    const outputs = [];
    const toolsUsed = new Set();
    const filesTouched = new Set();
    let turns = 0;
    const seenMsgUsage = new Set();

    try {
        const text = fs.readFileSync(fileInfo.path, "utf8");
        for (const line of text.split("\n")) {
            if (!line || line[0] !== "{") continue;
            let row;
            try { row = JSON.parse(line); } catch { continue; }
            const ts = Date.parse(row.timestamp) || fileInfo.mtimeMs;
            if (!firstTs || ts < firstTs) firstTs = ts;
            if (ts > lastActive) lastActive = ts;
            if (row.sessionId) sessionId = String(row.sessionId);
            if (!workspace && typeof row.cwd === "string" && path.isAbsolute(row.cwd)) workspace = path.normalize(row.cwd);

            const msg = row.message;
            if (msg && msg.usage && typeof msg.usage === "object") {
                const msgKey = msg.id ? `${msg.id}:${num(msg.usage.output_tokens)}` : null;
                if (msgKey && seenMsgUsage.has(msgKey)) continue;
                if (msgKey) seenMsgUsage.add(msgKey);
                const input = num(msg.usage.input_tokens);
                const output = num(msg.usage.output_tokens);
                const cacheRead = num(msg.usage.cache_read_input_tokens);
                const cacheWrite = num(msg.usage.cache_creation_input_tokens);
                const tokens = input + output + cacheRead + cacheWrite;
                if (tokens > 0) {
                    const date = localDateKey(ts);
                    const b = dailyBuckets[date] || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0 };
                    b.input += input;
                    b.output += output;
                    b.cacheRead += cacheRead;
                    b.cacheWrite += cacheWrite;
                    b.tokens += tokens;
                    dailyBuckets[date] = b;
                }
            }
            if (row.type === "assistant" || msg?.role === "assistant") {
                turns++;
                if (Array.isArray(msg?.content)) {
                    const textParts = [];
                    for (const c of msg.content) {
                        if (c?.type === "tool_use" && c.name) {
                            toolsUsed.add(String(c.name));
                            if (c.input && typeof c.input === "object") {
                                if (typeof c.input.file_path === "string") filesTouched.add(path.basename(c.input.file_path));
                                if (typeof c.input.path === "string") filesTouched.add(path.basename(c.input.path));
                            }
                        } else if (c?.type === "text" && typeof c.text === "string") {
                            textParts.push(c.text);
                        }
                    }
                    const joined = textParts.join("\n").trim();
                    if (joined.length >= 30) {
                        outputs.push(joined);
                        collectFileRefs(joined, filesTouched);
                    }
                } else if (typeof msg?.content === "string" && msg.content.trim().length >= 30) {
                    outputs.push(msg.content.trim());
                    collectFileRefs(msg.content, filesTouched);
                }
            } else if (row.type === "user" || msg?.role === "user") {
                const content = typeof msg?.content === "string"
                    ? msg.content
                    : Array.isArray(msg?.content)
                        ? msg.content.map(c => (typeof c === "string" ? c : c?.text || "")).join(" ")
                        : "";
                const clean = extractRealUserText(content);
                if (clean.length >= 6 && !isNoiseTopicText(clean)) {
                    if (problems.length < 4 && !problems.includes(clean)) problems.push(clean);
                    if (topics.length < 12) {
                        topics.push({ date: localDateKey(ts), ts, source: "claude", project: normalizeProjectName(workspace ? path.basename(workspace) : ""), text: clean });
                    }
                }
            }
        }
    } catch { /* ignore */ }

    const episode = buildSessionEpisode({
        source: "claude",
        sessionId,
        workspace,
        lastActive,
        startedAt: firstTs || lastActive,
        problems,
        toolsUsed: [...toolsUsed],
        filesTouched: [...filesTouched],
        outputs,
        turns,
        dailyBuckets,
    });

    const parsed = { source: "claude", sessionId, workspace, lastActive, dailyBuckets, topics, episode };
    cache.set(fileInfo.path, sig, parsed);
    return parsed;
}

/**
 * 3. Antigravity Collector (T3 Code ACP transcripts + ~/.gemini/antigravity/brain)
 * Reads real top-level token counters (`input_tokens`, `output_tokens`, `cache_read_tokens`),
 * resolves workspace & thread title from T3 Code statev2.sqlite, and builds a structured session episode
 * capturing project theme, problems, process (tools & files), and final outputs/conclusions.
 */
function parseAntigravityTranscript(fileInfo, cache, t3MetaMap = null) {
    const sig = `ag4:${fileInfo.mtimeMs}:${fileInfo.size}`;
    const cached = cache.get(fileInfo.path, sig);
    if (cached) return cached;

    // Path shape: .../brain/<conv-id>/.system_generated/logs/transcript.jsonl
    const parts = fileInfo.path.split(path.sep);
    const brainIdx = parts.lastIndexOf("brain");
    const sessionId = brainIdx >= 0 && parts[brainIdx + 1] ? parts[brainIdx + 1] : path.basename(path.dirname(fileInfo.path));
    const t3Meta = t3MetaMap ? t3MetaMap.get(sessionId) : null;
    let workspace = (typeof t3Meta === "string" ? t3Meta : t3Meta?.cwd) || "";
    const titleHint = typeof t3Meta === "object" && t3Meta?.title ? t3Meta.title : "";
    let lastActive = fileInfo.mtimeMs;
    let firstTs = 0;
    const dailyBuckets = {};
    const topicsByDay = new Map();
    const problems = [];
    const outputs = [];
    const toolsUsed = new Set();
    const filesTouched = new Set();
    let turns = 0;

    try {
        const text = fs.readFileSync(fileInfo.path, "utf8");
        for (const line of text.split("\n")) {
            if (!line || line[0] !== "{") continue;
            let row;
            try { row = JSON.parse(line); } catch { continue; }
            const ts = Date.parse(row.created_at || row.timestamp || "") || fileInfo.mtimeMs;
            if (!firstTs || ts < firstTs) firstTs = ts;
            if (ts > lastActive) lastActive = ts;
            const date = localDateKey(ts);

            const contentStr = typeof row.content === "string"
                ? row.content
                : typeof row.response === "string"
                    ? row.response
                    : "";

            if (!workspace && contentStr) {
                const m = contentStr.match(/(?:Command Working Directory|Your working directory):\s*([^\n<"]+)/);
                if (m && path.isAbsolute(m[1].trim())) workspace = path.normalize(m[1].trim());
            }

            // Explicit usage (nested or Antigravity top-level fields) before falling back to conservative estimate
            let input = 0, output = 0, cacheRead = 0, cacheWrite = 0;
            const u = row.usage || row.token_usage || row.metadata?.usage;
            const hasTopLevel = row.input_tokens != null || row.output_tokens != null || row.cache_read_tokens != null || row.cache_write_tokens != null || row.cache_read_input_tokens != null;
            if (u && typeof u === "object") {
                input = num(u.input_tokens || u.prompt_tokens);
                output = num(u.output_tokens || u.completion_tokens);
                cacheRead = num(u.cache_read_input_tokens || u.cache_read_tokens || u.cached_tokens);
                cacheWrite = num(u.cache_write_input_tokens || u.cache_write_tokens);
            } else if (hasTopLevel) {
                input = num(row.input_tokens || row.prompt_tokens);
                output = num(row.output_tokens || row.completion_tokens);
                cacheRead = num(row.cache_read_tokens || row.cache_read_input_tokens || row.cached_tokens);
                cacheWrite = num(row.cache_write_tokens || row.cache_write_input_tokens);
            } else if (row.type === "PLANNER_RESPONSE" && contentStr.length > 0) {
                output = Math.max(1, Math.round(contentStr.length / 3.5));
            }
            const tokens = input + output + cacheRead + cacheWrite;
            if (tokens > 0) {
                const b = dailyBuckets[date] || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0 };
                b.input += input;
                b.output += output;
                b.cacheRead += cacheRead;
                b.cacheWrite += cacheWrite;
                b.tokens += tokens;
                dailyBuckets[date] = b;
            }

            if (row.type === "PLANNER_RESPONSE") {
                turns++;
                if (Array.isArray(row.tool_calls)) {
                    for (const tc of row.tool_calls) {
                        if (tc?.name) toolsUsed.add(String(tc.name));
                        if (tc?.args) {
                            if (typeof tc.args.Path === "string") filesTouched.add(path.basename(tc.args.Path));
                            if (typeof tc.args.CommandLine === "string") collectFileRefs(tc.args.CommandLine, filesTouched);
                        }
                    }
                }
                if (contentStr.trim().length >= 35) {
                    outputs.push(contentStr);
                    collectFileRefs(contentStr, filesTouched);
                }
            }

            if (row.type === "USER_INPUT" && typeof row.content === "string") {
                const clean = extractRealUserText(row.content);
                if (clean.length >= 6 && !isNoiseTopicText(clean)) {
                    if (problems.length < 4 && !problems.includes(clean)) problems.push(clean);
                    let dayList = topicsByDay.get(date);
                    if (!dayList) { dayList = []; topicsByDay.set(date, dayList); }
                    if (!dayList.some(x => x.text === clean)) {
                        dayList.push({ date, ts, source: "antigravity", project: normalizeProjectName(workspace ? path.basename(workspace) : ""), text: clean });
                        if (dayList.length > 8) dayList.shift();
                    }
                }
            }
        }
    } catch { /* ignore */ }

    const topics = [];
    const projName = normalizeProjectName(workspace ? path.basename(workspace) : "");
    for (const d of [...topicsByDay.keys()].sort().slice(-14)) {
        for (const t of topicsByDay.get(d)) {
            if (!t.project && projName) t.project = projName;
            topics.push(t);
        }
    }

    const episode = buildSessionEpisode({
        source: "antigravity",
        sessionId,
        workspace,
        lastActive,
        startedAt: firstTs || lastActive,
        titleHint,
        problems,
        toolsUsed: [...toolsUsed],
        filesTouched: [...filesTouched],
        outputs,
        turns,
        dailyBuckets,
    });

    const parsed = { source: "antigravity", sessionId, workspace, lastActive, dailyBuckets, topics, episode };
    cache.set(fileInfo.path, sig, parsed);
    return parsed;
}

/**
 * Resolve Antigravity native-thread UUID -> T3 Code { cwd, title } via statev2.sqlite
 */
async function loadT3AntigravityWorkspaceMap(home, env, customPath) {
    const map = new Map();
    const dbCandidates = [
        customPath && (customPath.endsWith(".sqlite") ? customPath : path.join(customPath, "statev2.sqlite")),
        env.T3_HOME && path.join(env.T3_HOME, "userdata", "statev2.sqlite"),
        path.join(home, ".t3", "userdata", "statev2.sqlite"),
    ].filter(p => p && fs.existsSync(p));
    for (const dbPath of dbCandidates) {
        const sql = `SELECT ps.provider_thread_id, t.title, p.workspace_root AS cwd FROM orchestration_v2_projection_provider_threads ps JOIN orchestration_v2_projection_threads t ON t.thread_id = ps.thread_id LEFT JOIN projection_projects p ON p.project_id = t.project_id WHERE ps.provider = 'antigravity';`;
        try {
            const rows = await querySqliteReadOnly(dbPath, sql, { timeout: 5000, maxBuffer: 4 * 1024 * 1024 });
            for (const r of rows) {
                if (typeof r.provider_thread_id !== "string") continue;
                const m = r.provider_thread_id.match(/native-thread:([0-9a-f-]{36})$/i);
                if (m) {
                    const cwd = typeof r.cwd === "string" && path.isAbsolute(r.cwd) ? path.normalize(r.cwd) : "";
                    const title = typeof r.title === "string" ? r.title.trim() : "";
                    map.set(m[1], { cwd, title });
                }
            }
        } catch { /* ignore if schema differs */ }
    }
    return map;
}

/**
 * 4. Hermes Collector (~/.hermes/state.db & profiles/<p>/state.db via cross-platform read-only SQLite)
 * Uses per-session incremental ledger + per-day messages timestamps so resumed multi-day
 * sessions never retroactively steal tokens or topics from earlier days, and slices multi-day
 * conversations by active day so long IM/Desktop sessions never lose historical context.
 */
async function collectHermesSessions(home, env, customPathOrSince, maybeSinceMs, maybeCache = null) {
    let customPath = "";
    let sinceMs = maybeSinceMs;
    let cache = maybeCache;
    if (typeof customPathOrSince === "number") {
        sinceMs = customPathOrSince;
        cache = maybeSinceMs || null;
    } else {
        customPath = typeof customPathOrSince === "string" ? customPathOrSince.trim() : "";
    }

    const dbEntries = [];
    const seenDb = new Set();
    const addDb = (dbPath, profile) => {
        if (!dbPath || !fs.existsSync(dbPath)) return;
        const resolved = path.resolve(dbPath);
        if (seenDb.has(resolved)) return;
        seenDb.add(resolved);
        dbEntries.push({ dbPath: resolved, profile: profile || "default" });
    };
    const scanHermesRoot = (rootDir, labelPrefix = "") => {
        if (!rootDir || !fs.existsSync(rootDir)) return;
        try {
            if (fs.statSync(rootDir).isFile()) {
                addDb(rootDir, labelPrefix || "custom");
                return;
            }
        } catch { return; }
        addDb(path.join(rootDir, "state.db"), labelPrefix || "default");
        const profilesDir = path.join(rootDir, "profiles");
        for (const ent of safeReaddir(profilesDir)) {
            if (ent.isDirectory()) {
                const pName = labelPrefix ? `${labelPrefix}/${ent.name}` : ent.name;
                addDb(path.join(profilesDir, ent.name, "state.db"), pName);
            }
        }
    };

    if (customPath) scanHermesRoot(customPath, "custom");
    scanHermesRoot(env.HERMES_HOME || path.join(home, ".hermes"), "");

    const existingDbs = dbEntries.map(e => e.dbPath);
    const sessions = [];
    const errors = [];

    const makeDet = () => ({ problems: [], outputs: [], tools: new Set(), files: new Set(), turns: 0, firstTs: 0, lastTs: 0 });
    const pushDetailMsg = (det, um, sid) => {
        if (um.tool_name) det.tools.add(String(um.tool_name));
        const rawTs = num(um.timestamp);
        const tsMs = rawTs > 1e12 ? rawTs : rawTs * 1000;
        if (tsMs) {
            if (!det.firstTs || tsMs < det.firstTs) det.firstTs = tsMs;
            if (tsMs > det.lastTs) det.lastTs = tsMs;
        }
        const rawContent = String(um.content || "");
        if (um.role === "user" && rawContent.length >= 8) {
            const clean = extractRealUserText(rawContent);
            if (clean && !isNoiseTopicText(clean, { sessionId: sid })) {
                if (!det.problems.includes(clean)) {
                    det.problems.push(clean);
                    if (det.problems.length > 6) det.problems.shift();
                }
                collectFileRefs(rawContent, det.files);
                return { clean, tsMs };
            }
        } else if (um.role === "assistant") {
            det.turns++;
            if (rawContent.trim().length >= 35) {
                det.outputs.push(rawContent);
                if (det.outputs.length > 6) det.outputs.shift();
                collectFileRefs(rawContent, det.files);
            }
        }
        return null;
    };

    for (const { dbPath, profile } of dbEntries) {
        const sinceSec = Math.floor((sinceMs || 0) / 1000);
        const sql = `SELECT id, cwd, started_at, ended_at, last_activity_at, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, title FROM sessions WHERE COALESCE(last_activity_at, ended_at, started_at) >= ${sinceSec} ORDER BY COALESCE(last_activity_at, ended_at, started_at) DESC LIMIT 800;`;
        try {
            const rows = await querySqliteReadOnly(dbPath, sql, { timeout: 8000, maxBuffer: 8 * 1024 * 1024 });

            // Load per-day message weights for multi-day sessions (used on first-time ledger backfill)
            const msgWeightsBySession = new Map();
            try {
                const msgSql = `SELECT session_id, date(timestamp, 'unixepoch', 'localtime') AS d, COUNT(*) AS cnt, SUM(CASE WHEN role = 'assistant' THEN 1 ELSE 0 END) AS asst_cnt, SUM(COALESCE(token_count, 0)) AS tok_sum FROM messages WHERE timestamp >= ${sinceSec} GROUP BY session_id, d;`;
                const msgRows = await querySqliteReadOnly(dbPath, msgSql, { timeout: 8000, maxBuffer: 8 * 1024 * 1024 });
                for (const m of msgRows) {
                    if (!m.session_id || !m.d) continue;
                    const sid = String(m.session_id);
                    if (!msgWeightsBySession.has(sid)) msgWeightsBySession.set(sid, []);
                    const weight = num(m.tok_sum) > 0 ? num(m.tok_sum) : (num(m.asst_cnt) > 0 ? num(m.asst_cnt) : num(m.cnt));
                    if (weight > 0) msgWeightsBySession.get(sid).push({ date: String(m.d), weight });
                }
            } catch { /* older schema without messages table is fine */ }

            // Load newest substantive messages (DESC LIMIT 12000, reversed to chronological order)
            // so active recent sessions are NEVER starved by historical sessions exceeding 4000 rows!
            const msgTopicsBySession = new Map();
            const epDetailsBySession = new Map();
            const epDetailsBySessionDay = new Map();
            try {
                const detailSql = `SELECT m.session_id, m.role, m.tool_name, m.timestamp, substr(COALESCE(m.content, ''), 1, 1400) AS content FROM messages m WHERE m.timestamp >= ${sinceSec} AND m.session_id NOT LIKE 'cron_%' AND (m.role IN ('user', 'assistant') OR m.tool_name IS NOT NULL) ORDER BY m.id DESC LIMIT 12000;`;
                const umRows = (await querySqliteReadOnly(dbPath, detailSql, { timeout: 10000, maxBuffer: 24 * 1024 * 1024 })).reverse();
                for (const um of umRows) {
                    const sid = String(um.session_id || "");
                    if (!sid) continue;
                    let det = epDetailsBySession.get(sid);
                    if (!det) {
                        det = makeDet();
                        epDetailsBySession.set(sid, det);
                    }
                    const userHit = pushDetailMsg(det, um, sid);

                    const rawTs = num(um.timestamp);
                    const tsMs = rawTs > 1e12 ? rawTs : rawTs * 1000;
                    if (tsMs) {
                        const d = localDateKey(tsMs);
                        if (!epDetailsBySessionDay.has(sid)) epDetailsBySessionDay.set(sid, new Map());
                        const dayMap = epDetailsBySessionDay.get(sid);
                        let dayDet = dayMap.get(d);
                        if (!dayDet) {
                            dayDet = makeDet();
                            dayMap.set(d, dayDet);
                        }
                        pushDetailMsg(dayDet, um, sid);

                        if (userHit?.clean) {
                            if (!msgTopicsBySession.has(sid)) msgTopicsBySession.set(sid, new Map());
                            const byDay = msgTopicsBySession.get(sid);
                            if (!byDay.has(d)) byDay.set(d, []);
                            const list = byDay.get(d);
                            if (list.length < 4 && !list.some(x => x.text === userHit.clean)) {
                                list.push({ date: d, ts: tsMs, text: userHit.clean });
                            }
                        }
                    }
                }
            } catch { /* ignore if schema differs */ }

            for (const r of rows) {
                const activeSec = num(r.last_activity_at || r.ended_at || r.started_at);
                const activeTs = activeSec > 1e12 ? activeSec : activeSec * 1000;
                const startSec = num(r.started_at || activeSec);
                const startTs = startSec > 1e12 ? startSec : startSec * 1000;
                if (!activeTs) continue;
                const activeDate = localDateKey(activeTs);
                const startDate = startTs ? localDateKey(startTs) : activeDate;
                const input = num(r.input_tokens);
                const output = num(r.output_tokens);
                const cacheRead = num(r.cache_read_tokens);
                const cacheWrite = num(r.cache_write_tokens);
                const tokens = input + output + cacheRead + cacheWrite;
                const workspace = typeof r.cwd === "string" && path.isAbsolute(r.cwd) ? path.normalize(r.cwd) : "";
                const sid = String(r.id);
                const ledgerKey = `hermes:${dbPath}:${sid}`;
                const dailyBuckets = allocateCumulativeSessionBuckets(
                    cache,
                    ledgerKey,
                    { input, output, cacheRead, cacheWrite, tokens },
                    activeDate,
                    msgWeightsBySession.get(sid) || null
                );

                // Extract substantive non-cron topics & structured session episodes
                const topics = [];
                const proj = normalizeProjectName(workspace ? path.basename(workspace) : "");
                const isCron = /^cron_/i.test(sid);
                let episode = null;
                const dayEpisodes = [];
                if (!isCron) {
                    const cleanTitle = r.title ? sanitizeTopic(r.title, 180) : "";
                    if (cleanTitle && !isNoiseTopicText(cleanTitle, { sessionId: sid })) {
                        topics.push({ date: startDate, ts: startTs || activeTs, source: "hermes", project: proj, text: cleanTitle });
                        if (activeDate !== startDate) {
                            topics.push({ date: activeDate, ts: activeTs, source: "hermes", project: proj, text: cleanTitle });
                        }
                    }
                    const sessionMsgs = msgTopicsBySession.get(sid);
                    if (sessionMsgs) {
                        for (const [, dayEntries] of sessionMsgs.entries()) {
                            for (const m of dayEntries) {
                                if (!topics.some(t => t.date === m.date && t.text === m.text)) {
                                    topics.push({ date: m.date, ts: m.ts, source: "hermes", project: proj, text: m.text });
                                }
                            }
                        }
                    }
                    const dayMap = epDetailsBySessionDay.get(sid);
                    const multiDayKeys = dayMap ? [...dayMap.keys()].sort().slice(-14) : [];
                    if (multiDayKeys.length > 1) {
                        // Long multi-day Hermes thread: emit one clean episode per active day so each day's context survives!
                        for (const dayKey of multiDayKeys) {
                            const dDet = dayMap.get(dayKey);
                            if (!dDet) continue;
                            const dayBucket = dailyBuckets[dayKey] ? { [dayKey]: dailyBuckets[dayKey] } : {};
                            const dayTitle = dDet.problems[dDet.problems.length - 1] || cleanTitle;
                            const dayEp = buildSessionEpisode({
                                source: "hermes",
                                sessionId: profile !== "default" ? `${profile}:${sid}@${dayKey}` : `${sid}@${dayKey}`,
                                workspace,
                                lastActive: dDet.lastTs || activeTs,
                                startedAt: dDet.firstTs || dDet.lastTs || activeTs,
                                titleHint: dayTitle,
                                problems: dDet.problems.slice(-4),
                                toolsUsed: [...dDet.tools],
                                filesTouched: [...dDet.files],
                                outputs: dDet.outputs,
                                turns: dDet.turns,
                                dailyBuckets: dayBucket,
                            });
                            if (dayEp) {
                                dayEp.profile = profile;
                                dayEpisodes.push(dayEp);
                            }
                        }
                        if (dayEpisodes.length) {
                            episode = dayEpisodes[dayEpisodes.length - 1];
                        }
                    }
                    if (!dayEpisodes.length) {
                        const det = epDetailsBySession.get(sid);
                        if (det) {
                            episode = buildSessionEpisode({
                                source: "hermes",
                                sessionId: profile !== "default" ? `${profile}:${sid}` : sid,
                                workspace,
                                lastActive: activeTs,
                                startedAt: startTs || activeTs,
                                titleHint: cleanTitle,
                                problems: det.problems.slice(-4),
                                toolsUsed: [...det.tools],
                                filesTouched: [...det.files],
                                outputs: det.outputs,
                                turns: det.turns,
                                dailyBuckets,
                            });
                            if (episode) episode.profile = profile;
                        }
                    }
                }
                sessions.push({
                    source: "hermes",
                    sessionId: sid,
                    profile,
                    workspace,
                    lastActive: activeTs,
                    dailyBuckets,
                    topics,
                    episode,
                    episodes: dayEpisodes.length > 1 ? dayEpisodes : undefined,
                });
            }
        } catch (err) {
            errors.push(`${path.basename(dbPath)}: ${err?.message || String(err)}`);
        }
    }
    return { paths: existingDbs, sessions, errors };
}

/**
 * 4b. Hermes & Orca Persistent Context Memory File Collector
 * Scans curated Markdown memory files from:
 *  - ~/.hermes/memories/*.md (MEMORY.md, USER.md, etc.) & profiles/<p>/memories/*.md
 *  - customPaths.hermes/memories/*.md & profiles/<p>/memories/*.md
 *  - ~/.orca/bots/<bot>/MEMORY.md & ~/.orca/bots/<bot>/memory/** /*.md
 */
function isBlankMemoryTemplate(text) {
    if (typeof text !== "string") return true;
    const stripped = text
        .replace(/^#+\s.*$/gm, "")
        .replace(/One line per fact,\s*newest first\.\s*Longer notes go in memory\/<topic>\.md\.?/gi, "")
        .replace(/Describe\s+\w+\s+here:[^\n]*/gi, "")
        .replace(/[^\p{L}\p{N}]+/gu, "")
        .trim();
    return stripped.length < 24;
}

function collectHermesMemories(home, env, customPath = "") {
    const out = [];
    const seenFiles = new Set();
    const MAX_MEM_FILE_BYTES = 128 * 1024;
    const MAX_CONTENT_CHARS = 10_000;

    const addMemoryFile = (filePath, { kind, profile, relPath }) => {
        if (!filePath || !fs.existsSync(filePath)) return;
        let resolved;
        try {
            resolved = fs.realpathSync(filePath);
        } catch {
            resolved = path.resolve(filePath);
        }
        if (seenFiles.has(resolved)) return;
        seenFiles.add(resolved);
        try {
            const st = fs.statSync(resolved);
            if (!st.isFile() || st.size < 20 || st.size > MAX_MEM_FILE_BYTES) return;
            const raw = fs.readFileSync(resolved, "utf8");
            if (isBlankMemoryTemplate(raw)) return;
            const cleaned = raw
                .replace(/<private>[\s\S]*?<\/private>/gi, "[已脱敏隐私块]")
                .replace(SECRET_PATTERN, "[REDACTED]")
                .replace(/\r\n/g, "\n")
                .trim()
                .slice(0, MAX_CONTENT_CHARS);
            if (!cleaned || isBlankMemoryTemplate(cleaned)) return;
            const normRel = relPath.replace(/\\/g, "/");
            const baseName = path.basename(normRel, ".md");
            const firstHeading = (cleaned.match(/^#\s+(.+)$/m)?.[1] || "").trim();
            const isUserProfile = /(?:^|\/)user\.md$/i.test(normRel);
            const titleLabel = firstHeading && !/^memory$/i.test(firstHeading)
                ? `${baseName} · ${firstHeading}`.slice(0, 72)
                : normRel;
            const hash = createHash("sha256").update(`${profile}|${normRel}|${cleaned}`).digest("hex").slice(0, 16);
            out.push({
                source: "hermes",
                kind,
                profile,
                relPath: normRel,
                filePath: resolved,
                title: titleLabel,
                content: cleaned,
                hash,
                mtimeMs: Math.round(st.mtimeMs),
                bank: isUserProfile ? "opinion" : "world",
            });
        } catch { /* ignore unreadable memory file */ }
    };

    const scanMemoriesDir = (memDir, profile, kind) => {
        if (!memDir || !fs.existsSync(memDir)) return;
        const files = walkFiles(
            memDir,
            name => /\.md$/i.test(name) && !name.startsWith(".") && !/\.bak\b/i.test(name),
            { maxDepth: 3, maxFiles: 40 }
        );
        for (const f of files) {
            const rel = path.relative(memDir, f.path);
            addMemoryFile(f.path, { kind, profile, relPath: rel });
        }
    };

    const scanHermesHome = (rootDir, prefix = "") => {
        if (!rootDir || !fs.existsSync(rootDir)) return;
        let dir = rootDir;
        try {
            if (fs.statSync(rootDir).isFile()) dir = path.dirname(rootDir);
        } catch { return; }
        scanMemoriesDir(path.join(dir, "memories"), prefix || "default", "hermes_memory");
        const profilesDir = path.join(dir, "profiles");
        for (const ent of safeReaddir(profilesDir)) {
            if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
            const profLabel = prefix ? `${prefix}/${ent.name}` : `profile:${ent.name}`;
            scanMemoriesDir(path.join(profilesDir, ent.name, "memories"), profLabel, "hermes_memory");
        }
    };

    if (typeof customPath === "string" && customPath.trim()) {
        scanHermesHome(customPath.trim(), "custom");
    }
    scanHermesHome(env.HERMES_HOME || path.join(home, ".hermes"), "");

    // Scan Orca-managed Hermes / Agent bot memories (~/.orca/bots/<bot>/MEMORY.md & memory/**/*.md)
    const orcaBotsDir = path.join(env.ORCA_HOME || path.join(home, ".orca"), "bots");
    for (const ent of safeReaddir(orcaBotsDir)) {
        if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
        const botDir = path.join(orcaBotsDir, ent.name);
        const profile = `orca:${ent.name}`;
        addMemoryFile(path.join(botDir, "MEMORY.md"), { kind: "orca_memory", profile, relPath: "MEMORY.md" });
        scanMemoriesDir(path.join(botDir, "memory"), profile, "orca_memory");
    }

    return out.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0)).slice(0, 60);
}

/**
 * 5. DSH Collector (~/.dsh/sessions/** /session*.jsonl(.zstd))
 * Supports concatenated multi-frame ZSTD logs, DSH v4 event schemas (`assistant/message` + `data.usage`, `user/message`),
 * and structured session-episode extraction (`session/title`, problems, tools, workspace changes, final outputs).
 */
function parseDshFile(fileInfo, cache) {
    const sig = `dsh3:${fileInfo.mtimeMs}:${fileInfo.size}`;
    const cached = cache.get(fileInfo.path, sig);
    if (cached) return cached;

    const sessDir = path.dirname(fileInfo.path);
    const slugDir = path.basename(path.dirname(sessDir));
    const sessionId = path.basename(sessDir);
    let workspace = decodeDshWorkspaceSlug(slugDir);
    let lastActive = fileInfo.mtimeMs;
    let firstTs = 0;
    let titleHint = "";
    const dailyBuckets = {};
    const topicsByDay = new Map();
    const problems = [];
    const outputs = [];
    const toolsUsed = new Set();
    const filesTouched = new Set();
    let turns = 0;

    try {
        const raw = fileInfo.path.endsWith(".zstd")
            ? decompressZstdSync(fs.readFileSync(fileInfo.path))
            : fs.readFileSync(fileInfo.path, "utf8");
        for (const line of raw.split("\n")) {
            if (!line || line[0] !== "{") continue;
            let row;
            try { row = JSON.parse(line); } catch { continue; }
            const rawTs = row.time || row.timestamp || row.createdAt || row.ts;
            const ts = typeof rawTs === "number" ? (rawTs < 1e12 ? rawTs * 1000 : rawTs) : (Date.parse(rawTs || "") || fileInfo.mtimeMs);
            if (!firstTs || ts < firstTs) firstTs = ts;
            if (ts > lastActive) lastActive = ts;
            if (!workspace && typeof row.cwd === "string" && path.isAbsolute(row.cwd)) workspace = path.normalize(row.cwd);
            if (row.type === "session/title" && typeof row.data?.title === "string" && row.data.title.trim()) {
                titleHint = row.data.title.trim();
            }

            const u = row.data?.usage || row.usage || row.message?.usage || row.payload?.usage || row.data?.message?.usage;
            if (u && typeof u === "object") {
                const input = num(u.inputTokens || u.input_tokens || u.promptTokens || u.prompt_tokens || u.input);
                const output = num(u.outputTokens || u.output_tokens || u.completionTokens || u.completion_tokens || u.output);
                const cacheRead = num(u.cachedInputTokens || u.cacheReadInputTokens || u.cacheReadTokens || u.cache_read_input_tokens || u.prompt_cache_hit_tokens || u.cacheRead);
                const cacheWrite = num(u.cacheCreationInputTokens || u.cacheWriteTokens || u.cache_creation_input_tokens || u.cacheWrite);
                const rawSum = input + output + cacheRead + cacheWrite;
                const tokens = rawSum > 0 ? rawSum : num(u.totalTokens || u.total_tokens || u.total);
                if (tokens > 0) {
                    const date = localDateKey(ts);
                    const b = dailyBuckets[date] || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0 };
                    b.input += input || (rawSum === 0 ? tokens : 0);
                    b.output += output;
                    b.cacheRead += cacheRead;
                    b.cacheWrite += cacheWrite;
                    b.tokens += tokens;
                    dailyBuckets[date] = b;
                }
            }
            if (row.type === "assistant/message" && Array.isArray(row.data?.message?.content)) {
                turns++;
                const textParts = [];
                for (const c of row.data.message.content) {
                    if (c?.type === "tool-call" && c.name) {
                        toolsUsed.add(String(c.name));
                        if (typeof c.arguments === "string") collectFileRefs(c.arguments, filesTouched);
                    } else if (c?.type === "text" && typeof c.text === "string") {
                        textParts.push(c.text);
                    }
                }
                const joined = textParts.join("\n").trim();
                if (joined.length >= 30) {
                    outputs.push(joined);
                    collectFileRefs(joined, filesTouched);
                }
            } else if (row.type === "workspace/changes" && row.data) {
                collectFileRefs(JSON.stringify(row.data), filesTouched);
            }
            if (row.type === "user/message" || row.role === "user" || row.type === "user") {
                const rawContent = row.data?.content ?? row.content ?? row.text;
                const txt = typeof rawContent === "string"
                    ? rawContent
                    : Array.isArray(rawContent)
                        ? rawContent.map(c => (typeof c === "string" ? c : c?.text || "")).join(" ")
                        : "";
                const clean = extractRealUserText(txt);
                if (clean.length >= 6 && !isNoiseTopicText(clean)) {
                    if (problems.length < 4 && !problems.includes(clean)) problems.push(clean);
                    collectFileRefs(txt, filesTouched);
                    const date = localDateKey(ts);
                    let list = topicsByDay.get(date);
                    if (!list) { list = []; topicsByDay.set(date, list); }
                    if (!list.some(x => x.text === clean)) {
                        list.push({ date, ts, source: "dsh", project: normalizeProjectName(workspace ? path.basename(workspace) : ""), text: clean });
                        if (list.length > 8) list.shift();
                    }
                }
            }
        }
    } catch { /* ignore corrupted/zstd unsupported */ }

    const topics = [];
    const projName = normalizeProjectName(workspace ? path.basename(workspace) : "");
    for (const d of [...topicsByDay.keys()].sort().slice(-14)) {
        for (const t of topicsByDay.get(d)) {
            if (!t.project && projName) t.project = projName;
            topics.push(t);
        }
    }

    const episode = buildSessionEpisode({
        source: "dsh",
        sessionId,
        workspace,
        lastActive,
        startedAt: firstTs || lastActive,
        titleHint,
        problems,
        toolsUsed: [...toolsUsed],
        filesTouched: [...filesTouched],
        outputs,
        turns,
        dailyBuckets,
    });

    const parsed = { source: "dsh", sessionId, workspace, lastActive, dailyBuckets, topics, episode };
    cache.set(fileInfo.path, sig, parsed);
    return parsed;
}

/**
 * 6. WorkBuddy Collector (~/.workbuddy-ai/workbuddy.db + ~/.workbuddy)
 */
async function collectWorkBuddySessions(home, env, customPath, sinceMs, cache = null) {
    const dbCandidates = [
        customPath && (customPath.endsWith(".db") ? customPath : path.join(customPath, "workbuddy.db")),
        env.WORKBUDDY_HOME && path.join(env.WORKBUDDY_HOME, "workbuddy.db"),
        path.join(home, ".workbuddy-ai", "workbuddy.db"),
        path.join(home, ".workbuddy", "workbuddy.db"),
    ].filter(p => p && fs.existsSync(p));
    const sessions = [];

    for (const dbPath of dbCandidates) {
        const sql = `SELECT s.id, s.cwd, COALESCE(NULLIF(s.custom_title,''), s.title) AS title, s.created_at, COALESCE(s.last_activity_at, s.updated_at, s.created_at) AS ts, COALESCE(u.used, 0) AS used_tokens FROM sessions s LEFT JOIN session_usage u ON u.session_id = s.id WHERE s.deleted_at IS NULL ORDER BY ts DESC LIMIT 500;`;
        try {
            const rows = await querySqliteReadOnly(dbPath, sql, { timeout: 8000, maxBuffer: 8 * 1024 * 1024 });
            for (const r of rows) {
                const rawTs = num(r.ts);
                const ts = rawTs > 1e12 ? rawTs : rawTs * 1000;
                if (!ts || ts < sinceMs) continue;
                const rawStart = num(r.created_at || r.ts);
                const startTs = rawStart > 1e12 ? rawStart : rawStart * 1000;
                const activeDate = localDateKey(ts);
                const startDate = startTs ? localDateKey(startTs) : activeDate;
                const tokens = num(r.used_tokens);
                const workspace = typeof r.cwd === "string" && path.isAbsolute(r.cwd) ? path.normalize(r.cwd) : "";
                const sid = String(r.id);
                const dailyBuckets = allocateCumulativeSessionBuckets(
                    cache,
                    `workbuddy:${dbPath}:${sid}`,
                    { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, tokens },
                    activeDate
                );
                const topics = [];
                if (r.title) {
                    const clean = sanitizeTopic(r.title, 180);
                    if (clean) {
                        const proj = workspace ? path.basename(workspace) : "";
                        topics.push({ date: startDate, ts: startTs || ts, source: "workbuddy", project: proj, text: clean });
                        if (activeDate !== startDate) {
                            topics.push({ date: activeDate, ts, source: "workbuddy", project: proj, text: clean });
                        }
                    }
                }
                sessions.push({
                    source: "workbuddy",
                    sessionId: sid,
                    workspace,
                    lastActive: ts,
                    dailyBuckets,
                    topics,
                });
            }
        } catch { /* sqlite3 unavailable or schema mismatch */ }
    }
    const existingRoots = [
        ...dbCandidates,
        path.join(home, ".workbuddy"),
        path.join(home, ".workbuddy-ai"),
    ].filter((p, idx, arr) => p && fs.existsSync(p) && arr.indexOf(p) === idx);
    return { paths: existingRoots, filesScanned: dbCandidates.length, sessions };
}

/**
 * 7. ZCode Collector (~/.zcode/sessions, ~/.zcode/projects, Application Support/ZCode)
 */
function parseZCodeFile(fileInfo, cache) {
    const sig = `${fileInfo.mtimeMs}:${fileInfo.size}`;
    const cached = cache.get(fileInfo.path, sig);
    if (cached) return cached;

    const sessionId = path.basename(fileInfo.path, path.extname(fileInfo.path));
    let workspace = "";
    let lastActive = fileInfo.mtimeMs;
    const dailyBuckets = {};
    const topics = [];

    try {
        const raw = fs.readFileSync(fileInfo.path, "utf8");
        const lines = fileInfo.path.endsWith(".json") ? [raw] : raw.split("\n");
        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) continue;
            let parsedRow;
            try { parsedRow = JSON.parse(trimmed); } catch { continue; }
            const items = Array.isArray(parsedRow) ? parsedRow : [parsedRow];
            for (const row of items) {
                if (!row || typeof row !== "object") continue;
                const rawTs = row.timestamp || row.updatedAt || row.createdAt || row.ts;
                const ts = typeof rawTs === "number" ? (rawTs < 1e12 ? rawTs * 1000 : rawTs) : (Date.parse(rawTs || "") || fileInfo.mtimeMs);
                if (ts > lastActive) lastActive = ts;
                const cwd = row.cwd || row.workspace || row.projectPath;
                if (!workspace && typeof cwd === "string" && path.isAbsolute(cwd)) workspace = path.normalize(cwd);
                const u = row.usage || row.tokenUsage || row.message?.usage;
                if (u && typeof u === "object") {
                    const input = num(u.input_tokens || u.prompt_tokens || u.input);
                    const output = num(u.output_tokens || u.completion_tokens || u.output);
                    const cacheRead = num(u.cache_read_input_tokens || u.cached_tokens || u.cacheRead);
                    const cacheWrite = num(u.cache_creation_input_tokens || u.cacheWrite);
                    const tokens = input + output + cacheRead + cacheWrite || num(u.total_tokens || u.total);
                    if (tokens > 0) {
                        const date = localDateKey(ts);
                        const b = dailyBuckets[date] || { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0 };
                        b.input += input || tokens;
                        b.output += output;
                        b.cacheRead += cacheRead;
                        b.cacheWrite += cacheWrite;
                        b.tokens += tokens;
                        dailyBuckets[date] = b;
                    }
                }
                if (topics.length < 10 && (row.role === "user" || row.type === "user" || row.title)) {
                    const txt = typeof row.content === "string" ? row.content : typeof row.title === "string" ? row.title : "";
                    const clean = extractRealUserText(txt);
                    if (clean.length >= 4) topics.push({ date: localDateKey(ts), ts, source: "zcode", project: workspace ? path.basename(workspace) : "", text: clean });
                }
            }
        }
    } catch { /* ignore */ }

    const parsed = { source: "zcode", sessionId, workspace, lastActive, dailyBuckets, topics };
    cache.set(fileInfo.path, sig, parsed);
    return parsed;
}

/**
 * 8. T3 Code Collector (~/.t3/userdata/statev2.sqlite — threads & workspaces)
 */
async function collectT3CodeSessions(home, env, customPath, sinceMs) {
    const dbCandidates = [
        customPath && (customPath.endsWith(".sqlite") ? customPath : path.join(customPath, "statev2.sqlite")),
        env.T3_HOME && path.join(env.T3_HOME, "userdata", "statev2.sqlite"),
        path.join(home, ".t3", "userdata", "statev2.sqlite"),
    ].filter(p => p && fs.existsSync(p));
    const sessions = [];

    for (const dbPath of dbCandidates) {
        const sqlV2 = `SELECT t.thread_id AS id, t.title, t.updated_at, t.created_at, p.workspace_root AS cwd FROM orchestration_v2_projection_threads t LEFT JOIN projection_projects p ON p.project_id = t.project_id WHERE t.deleted_at IS NULL ORDER BY t.updated_at DESC LIMIT 400;`;
        const sqlV1 = `SELECT t.thread_id AS id, t.title, t.updated_at, t.created_at, p.workspace_root AS cwd FROM projection_threads t LEFT JOIN projection_projects p ON p.project_id = t.project_id WHERE t.deleted_at IS NULL ORDER BY t.updated_at DESC LIMIT 400;`;
        let rows = [];
        try {
            rows = await querySqliteReadOnly(dbPath, sqlV2, { timeout: 8000, maxBuffer: 8 * 1024 * 1024 });
        } catch {
            try {
                rows = await querySqliteReadOnly(dbPath, sqlV1, { timeout: 8000, maxBuffer: 8 * 1024 * 1024 });
            } catch { /* ignore */ }
        }
        for (const r of rows) {
            const ts = Date.parse(r.updated_at || r.created_at || "") || 0;
            if (!ts || ts < sinceMs) continue;
            const startTs = Date.parse(r.created_at || "") || ts;
            const activeDate = localDateKey(ts);
            const startDate = localDateKey(startTs);
            const workspace = typeof r.cwd === "string" && path.isAbsolute(r.cwd) ? path.normalize(r.cwd) : "";
            const title = sanitizeTopic(r.title || "", 180);
            const topics = [];
            if (title && title !== "New thread") {
                const proj = workspace ? path.basename(workspace) : "";
                topics.push({ date: startDate, ts: startTs, source: "t3code", project: proj, text: title });
                if (activeDate !== startDate) {
                    topics.push({ date: activeDate, ts, source: "t3code", project: proj, text: title });
                }
            }
            sessions.push({
                source: "t3code",
                sessionId: String(r.id),
                workspace,
                lastActive: ts,
                dailyBuckets: {},
                topics,
            });
        }
    }
    return { paths: dbCandidates, filesScanned: dbCandidates.length, sessions };
}

/**
 * Aggregate native parsed sessions into QLEX Usage Report + Diagnostics + Topics
 */
function buildWindowReport(parsedSessions, sinceDateKey) {
    const totals = Object.fromEntries(SOURCES.map(s => [s, { tokens: 0, sessions: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }]));
    const projectMap = new Map();
    const sessionList = [];
    const dailyMap = new Map();

    for (const sess of parsedSessions) {
        let sTokens = 0, sIn = 0, sOut = 0, sCr = 0, sCw = 0;
        for (const [date, b] of Object.entries(sess.dailyBuckets || {})) {
            if (sinceDateKey && date < sinceDateKey) continue;
            sIn += b.input;
            sOut += b.output;
            sCr += b.cacheRead;
            sCw += b.cacheWrite;
            sTokens += b.tokens;
            dailyMap.set(date, (dailyMap.get(date) || 0) + b.tokens);
        }
        // Include active sessions inside window even if token count is 0
        const activeDate = localDateKey(sess.lastActive || 0);
        if (sTokens === 0 && (!sinceDateKey || activeDate < sinceDateKey)) continue;

        const bucket = totals[sess.source];
        if (!bucket) continue;
        bucket.tokens += sTokens;
        bucket.input += sIn;
        bucket.output += sOut;
        bucket.cacheRead += sCr;
        bucket.cacheWrite += sCw;
        bucket.sessions += 1;

        sessionList.push({
            id: sess.sessionId,
            source: sess.source,
            workspace: sess.workspace || "",
            tokens: sTokens,
            lastActive: sess.lastActive || 0,
        });

        if (sess.workspace) {
            const p = projectMap.get(sess.workspace) || {
                name: path.basename(sess.workspace),
                directory: sess.workspace,
                tokens: 0,
                sessions: 0,
                lastActive: 0,
                sources: [],
            };
            p.tokens += sTokens;
            p.sessions += 1;
            p.lastActive = Math.max(p.lastActive, sess.lastActive || 0);
            if (!p.sources.includes(sess.source)) p.sources.push(sess.source);
            projectMap.set(sess.workspace, p);
        }
    }

    const daily = [...dailyMap.entries()]
        .map(([date, tokens]) => ({ date, tokens }))
        .sort((a, b) => a.date.localeCompare(b.date));

    return {
        total: Object.values(totals).reduce((sum, x) => sum + x.tokens, 0),
        totals,
        projects: [...projectMap.values()].sort((a, b) => b.lastActive - a.lastActive || b.tokens - a.tokens),
        sessions: sessionList.sort((a, b) => b.lastActive - a.lastActive),
        daily,
    };
}

const yieldCollectorLoop = () => new Promise(resolve => setImmediate(resolve));

async function mapChunked(items, fn, budgetMs = 12) {
    const out = [];
    let sliceStart = Date.now();
    for (let i = 0; i < items.length; i++) {
        out.push(fn(items[i], i));
        if (Date.now() - sliceStart >= budgetMs) {
            await yieldCollectorLoop();
            sliceStart = Date.now();
        }
    }
    return out;
}

async function collectAllNative({ home = homedir(), env = process.env, cachePath = "", days = 90, customPaths = {} } = {}) {
    const cache = createFileCache(cachePath);
    const now = Date.now();
    const minMtimeMs = now - days * 86400_000;
    const allSessions = [];
    const diagnostics = {};

    // 1. Codex
    const codexDir = customPaths.codex || path.join(env.CODEX_HOME || path.join(home, ".codex"), "sessions");
    const codexFiles = walkFiles(codexDir, name => /^rollout-.*\.jsonl$/.test(name), { maxDepth: 4, maxFiles: 300, minMtimeMs });
    await yieldCollectorLoop();
    const codexSessions = await mapChunked(codexFiles, f => parseCodexFile(f, cache));
    allSessions.push(...codexSessions);
    diagnostics.codex = {
        source: "codex", label: SOURCE_LABELS.codex,
        paths: fs.existsSync(codexDir) ? [codexDir] : [],
        filesScanned: codexFiles.length,
        sessionsFound: codexSessions.length,
        lastActive: codexFiles[0]?.mtimeMs || 0,
        status: codexFiles.length ? "ok" : (fs.existsSync(codexDir) ? "empty" : "missing"),
    };

    // 2. Claude Code
    const claudeDir = customPaths.claude || path.join(home, ".claude", "projects");
    const claudeFiles = walkFiles(claudeDir, name => name.endsWith(".jsonl"), { maxDepth: 4, maxFiles: 350, minMtimeMs });
    await yieldCollectorLoop();
    const claudeSessions = await mapChunked(claudeFiles, f => parseClaudeFile(f, cache));
    allSessions.push(...claudeSessions);
    diagnostics.claude = {
        source: "claude", label: SOURCE_LABELS.claude,
        paths: fs.existsSync(claudeDir) ? [claudeDir] : [],
        filesScanned: claudeFiles.length,
        sessionsFound: claudeSessions.length,
        lastActive: claudeFiles[0]?.mtimeMs || 0,
        status: claudeFiles.length ? "ok" : (fs.existsSync(claudeDir) ? "empty" : "missing"),
    };

    // 3. Antigravity (T3 Code ACP + ~/.gemini/antigravity)
    const t3WorkspaceMap = await loadT3AntigravityWorkspaceMap(home, env, customPaths.t3code);
    const agRoots = [
        customPaths.antigravity,
        path.join(home, ".t3", "userdata", "providers", "antigravity"),
        path.join(home, ".gemini", "antigravity", "brain"),
    ].filter(p => p && fs.existsSync(p));
    const agFiles = [];
    for (const root of agRoots) {
        agFiles.push(...walkFiles(root, name => name === "transcript.jsonl", { maxDepth: 6, maxFiles: 250, minMtimeMs }));
    }
    await yieldCollectorLoop();
    const agSessions = await mapChunked(agFiles, f => parseAntigravityTranscript(f, cache, t3WorkspaceMap));
    allSessions.push(...agSessions);
    diagnostics.antigravity = {
        source: "antigravity", label: SOURCE_LABELS.antigravity,
        paths: agRoots,
        filesScanned: agFiles.length,
        sessionsFound: agSessions.length,
        lastActive: agFiles[0]?.mtimeMs || 0,
        status: agFiles.length ? "ok" : (agRoots.length ? "empty" : "missing"),
    };

    // 4. Hermes (sessions + persistent MEMORY.md / USER.md / Orca Hermes memories)
    await yieldCollectorLoop();
    const hermesRes = await collectHermesSessions(home, env, customPaths.hermes, minMtimeMs, cache);
    await yieldCollectorLoop();
    const hermesMemories = collectHermesMemories(home, env, customPaths.hermes);
    allSessions.push(...hermesRes.sessions);
    const hermesPaths = [...new Set([...hermesRes.paths, ...hermesMemories.map(m => path.dirname(m.filePath))])];
    diagnostics.hermes = {
        source: "hermes", label: SOURCE_LABELS.hermes,
        paths: hermesPaths,
        filesScanned: hermesRes.paths.length + hermesMemories.length,
        sessionsFound: hermesRes.sessions.length,
        memoryFiles: hermesMemories.length,
        lastActive: Math.max(hermesRes.sessions[0]?.lastActive || 0, hermesMemories[0]?.mtimeMs || 0),
        status: (hermesRes.sessions.length || hermesMemories.length)
            ? "ok"
            : (hermesRes.errors?.length ? "error" : (hermesPaths.length ? "empty" : "missing")),
        ...(hermesRes.errors?.length ? { error: hermesRes.errors.join("; ").slice(0, 240) } : {}),
    };

    // 5. DSH
    const dshRoots = [
        customPaths.dsh,
        env.DSH_HOME && path.join(env.DSH_HOME, "sessions"),
        path.join(home, "Library/Application Support/@deepseek-ai/dsh-desktop/harness/sessions"),
        path.join(home, ".dsh", "sessions"),
    ].filter(p => p && fs.existsSync(p));
    const dshFiles = [];
    for (const root of dshRoots) {
        dshFiles.push(...walkFiles(root, name => /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/.test(name), { maxDepth: 4, maxFiles: 200, minMtimeMs }));
    }
    await yieldCollectorLoop();
    const dshSessions = await mapChunked(dshFiles, f => parseDshFile(f, cache));
    allSessions.push(...dshSessions);
    diagnostics.dsh = {
        source: "dsh", label: SOURCE_LABELS.dsh,
        paths: dshRoots,
        filesScanned: dshFiles.length,
        sessionsFound: dshSessions.length,
        lastActive: dshFiles[0]?.mtimeMs || 0,
        status: dshFiles.length ? "ok" : (dshRoots.length ? "empty" : "missing"),
    };

    // 6. WorkBuddy
    await yieldCollectorLoop();
    const wbRes = await collectWorkBuddySessions(home, env, customPaths.workbuddy, minMtimeMs, cache);
    allSessions.push(...wbRes.sessions);
    diagnostics.workbuddy = {
        source: "workbuddy", label: SOURCE_LABELS.workbuddy,
        paths: wbRes.paths,
        filesScanned: wbRes.filesScanned,
        sessionsFound: wbRes.sessions.length,
        lastActive: wbRes.sessions[0]?.lastActive || 0,
        status: wbRes.sessions.length ? "ok" : (wbRes.paths.length ? "empty" : "missing"),
    };

    // 7. ZCode
    const zcodeRoots = [
        customPaths.zcode,
        env.ZCODE_HOME,
        path.join(home, ".zcode", "sessions"),
        path.join(home, ".zcode", "projects"),
        path.join(home, "Library/Application Support/ZCode/sessions"),
    ].filter(p => p && fs.existsSync(p));
    const zcodeFiles = [];
    for (const root of zcodeRoots) {
        zcodeFiles.push(...walkFiles(root, name => /\.(?:jsonl|json)$/i.test(name), { maxDepth: 4, maxFiles: 200, minMtimeMs }));
    }
    await yieldCollectorLoop();
    const zcodeSessions = await mapChunked(zcodeFiles, f => parseZCodeFile(f, cache));
    allSessions.push(...zcodeSessions);
    diagnostics.zcode = {
        source: "zcode", label: SOURCE_LABELS.zcode,
        paths: zcodeRoots,
        filesScanned: zcodeFiles.length,
        sessionsFound: zcodeSessions.length,
        lastActive: zcodeFiles[0]?.mtimeMs || 0,
        status: zcodeFiles.length ? "ok" : (zcodeRoots.length ? "empty" : "missing"),
    };

    // 8. T3 Code
    const t3Res = await collectT3CodeSessions(home, env, customPaths.t3code, minMtimeMs);
    allSessions.push(...t3Res.sessions);
    diagnostics.t3code = {
        source: "t3code", label: SOURCE_LABELS.t3code,
        paths: t3Res.paths,
        filesScanned: t3Res.filesScanned,
        sessionsFound: t3Res.sessions.length,
        lastActive: t3Res.sessions[0]?.lastActive || 0,
        status: t3Res.sessions.length ? "ok" : (t3Res.paths.length ? "empty" : "missing"),
    };

    const todayKey = localDateKey(now);
    const weekStart = localDateKey(now - 6 * 86400_000);
    const topicsByDate = new Map();
    const allDailyTokens = {};
    const episodes = [];
    for (const sess of allSessions) {
        if (Array.isArray(sess.episodes) && sess.episodes.length) {
            episodes.push(...sess.episodes);
        } else if (sess.episode) {
            episodes.push(sess.episode);
        }
        for (const [d, b] of Object.entries(sess.dailyBuckets || {})) {
            if (b?.tokens > 0) allDailyTokens[d] = (allDailyTokens[d] || 0) + b.tokens;
        }
        for (const t of sess.topics || []) {
            if (!topicsByDate.has(t.date)) topicsByDate.set(t.date, []);
            const list = topicsByDate.get(t.date);
            if (list.length < 30 && !list.some(x => x.text === t.text)) list.push(t);
        }
    }
    episodes.sort((a, b) => (b.lastActive || 0) - (a.lastActive || 0));

    // Persist compact unified 8-tool summary (including structured session episodes & Hermes persistent memories) for standalone CLI fallback
    const recentTopicObj = {};
    for (const d of [...topicsByDate.keys()].sort().slice(-30)) {
        recentTopicObj[d] = topicsByDate.get(d).slice(0, 25);
    }
    cache.setNativeSummary({
        updatedAt: now,
        dailyTokens: allDailyTokens,
        topicsByDate: recentTopicObj,
        episodes: episodes.slice(0, 150),
        hermesMemories: hermesMemories.slice(0, 60),
    });
    cache.flush();

    return {
        sessions: allSessions,
        episodes,
        hermesMemories,
        today: buildWindowReport(allSessions, todayKey),
        week: buildWindowReport(allSessions, weekStart),
        dailyTokens: allDailyTokens,
        windowReport: (windowDays) => buildWindowReport(allSessions, localDateKey(now - (windowDays - 1) * 86400_000)),
        topicsByDate,
        diagnostics,
        collectedAt: Date.now(),
    };
}

module.exports = {
    SOURCES,
    SOURCE_LABELS,
    collectAllNative,
    collectHermesSessions,
    collectHermesMemories,
    querySqliteReadOnly,
    buildWindowReport,
    createFileCache,
    allocateCumulativeSessionBuckets,
    parseCodexFile,
    parseDshFile,
    parseAntigravityTranscript,
    loadT3AntigravityWorkspaceMap,
    extractRealUserText,
    isNoiseTopicText,
    localDateKey,
};
