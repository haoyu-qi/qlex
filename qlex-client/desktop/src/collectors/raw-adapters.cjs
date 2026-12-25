"use strict";

/**
 * QLEX Lossless Incremental Raw Conversation Adapters (P0 + P1 + P2)
 *
 * Principles:
 *  - NO semantic truncation during capture (full messages, short replies like "可以"/"不做了",
 *    verbatim code blocks, tool calls/results/failures, timestamps, file refs, native IDs).
 *  - NO hard history caps (no 450/400/350/800/12000 ceiling). Batch limits throttle ONLY
 *    per-pass throughput, marking deferred items `pending` for automatic next-pass backfill.
 *  - Byte-offset incremental reading for `.jsonl` files; monotonic row/event ID cursor for SQLite DBs.
 *  - Explicit capture depth (`full_messages` vs `metadata_only`) — never reports metadata-only tools
 *    as full conversation capture.
 *  - Orca frontend merges provenance onto underlying native provider (Codex/Claude/Antigravity)
 *    when native session IDs match, eliminating double-counting while retaining frontend context.
 */

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { homedir, hostname } = require("node:os");
const {
    querySqliteReadOnly,
    loadOrcaMetaIndex,
    loadT3AntigravityWorkspaceMap,
    extractRealUserText,
    localDateKey,
} = require("./index");

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const FILE_REF_RE = /[A-Za-z0-9\u4e00-\u9fff._\/-]{2,96}\.(?:js|mjs|cjs|ts|tsx|py|md|json|jsonl|pptx|docx|xlsx|pdf|css|html|sh|go|rs|yaml|yml|toml|sql|drawio|png|jpg|mp4)\b/g;

function extractFileRefs(str) {
    if (typeof str !== "string" || !str) return [];
    const out = new Set();
    const matches = str.match(FILE_REF_RE) || [];
    for (const raw of matches) {
        const clean = raw.replace(/^["'`\\]+|["'`\\]+$/g, "");
        const lower = clean.toLowerCase();
        if (!clean || lower.endsWith(".tmp") || lower === "package-lock.json") continue;
        out.add(clean);
    }
    return [...out];
}

function normalizeProject(workspace) {
    if (typeof workspace !== "string" || !workspace.trim()) return "";
    const norm = workspace.replace(/\\/g, "/");
    if (/(?:^|\/)\.orca\/bots(?:\/|$)/i.test(norm)) return "";
    const base = path.basename(workspace).trim();
    if (!base || /^(?:documents|desktop|downloads|home|users|tmp|temp|workspace|default|orca)$/i.test(base)) return "";
    return base;
}

function decompressZstdSync(buf) {
    if (typeof zlib.zstdDecompressSync !== "function" || !Buffer.isBuffer(buf) || !buf.length) return "";
    const offsets = [];
    let idx = 0;
    while ((idx = buf.indexOf(ZSTD_MAGIC, idx)) !== -1) {
        offsets.push(idx);
        idx += 4;
    }
    if (offsets.length <= 1) return zlib.zstdDecompressSync(buf).toString("utf8");
    const chunks = [];
    for (let i = 0; i < offsets.length; i++) {
        const end = i + 1 < offsets.length ? offsets[i + 1] : buf.length;
        try {
            chunks.push(zlib.zstdDecompressSync(buf.subarray(offsets[i], end)).toString("utf8"));
        } catch {
            if (i + 1 < offsets.length) {
                try {
                    const nextEnd = i + 2 < offsets.length ? offsets[i + 2] : buf.length;
                    chunks.push(zlib.zstdDecompressSync(buf.subarray(offsets[i], nextEnd)).toString("utf8"));
                    i++;
                } catch { /* ignore corrupt frame */ }
            }
        }
    }
    return chunks.join("\n");
}

/**
 * Unbounded file discovery (no hard 450/350/200 total file ceiling).
 */
function discoverAllFiles(rootDir, predicate, { maxDepth = 6 } = {}) {
    const out = [];
    if (!rootDir || !fs.existsSync(rootDir)) return out;
    function scan(dir, depth) {
        if (depth > maxDepth) return;
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const ent of entries) {
            const full = path.join(dir, ent.name);
            if (ent.isDirectory()) {
                if (ent.name === "node_modules" || ent.name === ".git") continue;
                scan(full, depth + 1);
            } else if (ent.isFile() && predicate(ent.name, full)) {
                try {
                    const st = fs.statSync(full);
                    out.push({ path: full, mtimeMs: st.mtimeMs, size: st.size });
                } catch { /* unreadable */ }
            }
        }
    }
    scan(rootDir, 0);
    return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/**
 * Byte-offset incremental JSONL reader.
 * - Only advances offset up to the last complete newline so partial writes never corrupt/drop lines.
 * - Resets to 0 if file shrank (rotated/rewritten).
 * - For .zst/.zstd files, reads full stream when mtimeMs or size changed.
 */
function readIncrementalLines(fileInfo, cursor) {
    const isCompressed = /\.(?:zst|zstd)$/i.test(fileInfo.path);
    if (isCompressed) {
        if (cursor && cursor.last_mtime_ms === Math.trunc(fileInfo.mtimeMs) && cursor.last_size === fileInfo.size) {
            return { changed: false, lines: [], nextOffset: fileInfo.size, reset: false };
        }
        const raw = decompressZstdSync(fs.readFileSync(fileInfo.path));
        const lines = raw.split(/\r?\n/).filter(l => l.trim().length > 0);
        return { changed: true, lines, nextOffset: fileInfo.size, reset: true };
    }

    const prevOffset = cursor && cursor.byte_offset <= fileInfo.size ? cursor.byte_offset : 0;
    const reset = !cursor || cursor.byte_offset > fileInfo.size;
    if (!reset && prevOffset === fileInfo.size && cursor.last_mtime_ms === Math.trunc(fileInfo.mtimeMs)) {
        return { changed: false, lines: [], nextOffset: prevOffset, reset: false };
    }
    const toRead = fileInfo.size - prevOffset;
    if (toRead <= 0) {
        return { changed: false, lines: [], nextOffset: prevOffset, reset: false };
    }
    const fd = fs.openSync(fileInfo.path, "r");
    try {
        const buf = Buffer.alloc(toRead);
        const bytesRead = fs.readSync(fd, buf, 0, toRead, prevOffset);
        const slice = buf.subarray(0, bytesRead);
        const lastNl = slice.lastIndexOf(0x0a);
        // Only consume complete lines unless the entire file has no trailing newline and is valid JSON
        let usable = slice;
        let nextOffset = prevOffset + bytesRead;
        if (lastNl !== -1 && lastNl < bytesRead - 1) {
            const tail = slice.subarray(lastNl + 1).toString("utf8").trim();
            let tailValid = false;
            try { JSON.parse(tail); tailValid = true; } catch { tailValid = false; }
            if (!tailValid) {
                usable = slice.subarray(0, lastNl + 1);
                nextOffset = prevOffset + lastNl + 1;
            }
        }
        const lines = usable.toString("utf8").split(/\r?\n/).filter(l => l.trim().length > 0);
        return { changed: lines.length > 0, lines, nextOffset, reset };
    } finally {
        fs.closeSync(fd);
    }
}

function parseTs(raw, fallback) {
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw < 1e12 ? raw * 1000 : raw;
    if (typeof raw === "string" && raw.trim()) {
        const parsed = Date.parse(raw);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return fallback || Date.now();
}

function textFromContentBlocks(content) {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    const parts = [];
    for (const blk of content) {
        if (!blk) continue;
        if (typeof blk === "string") parts.push(blk);
        else if (typeof blk.text === "string") parts.push(blk.text);
        else if (typeof blk.input_text === "string") parts.push(blk.input_text);
        else if (typeof blk.output_text === "string") parts.push(blk.output_text);
    }
    return parts.join("\n").trim();
}

// ---------------------------------------------------------------------------
// 1. Codex Lossless Incremental Adapter
// ---------------------------------------------------------------------------
function ingestCodexFile(fileInfo, store, { device, orcaMetaMap, baseSeq = 0 } = {}) {
    const cursor = store.getCursor(fileInfo.path);
    const inc = readIncrementalLines(fileInfo, cursor);
    const baseName = path.basename(fileInfo.path).replace(/\.jsonl(?:\.zst)?$/i, "");
    const uuidMatch = baseName.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
    let sessionId = uuidMatch ? uuidMatch[1] : baseName;
    let workspace = "";
    let title = "";
    let startedAt = fileInfo.mtimeMs;
    let lastActiveAt = fileInfo.mtimeMs;
    const events = [];
    let seq = inc.reset ? 0 : (baseSeq || Number(cursor?.last_event_id) || 0);

    // If incremental append missed line 1 session_meta, peek existing raw session for metadata
    const existing = store.inspectSession(sessionId);
    if (existing) {
        workspace = existing.workspace || "";
        title = existing.title || "";
        startedAt = existing.startedAt || startedAt;
        if (!inc.reset && existing.messageCount > seq) seq = existing.messageCount;
    }

    if (!inc.changed && existing) {
        return {
            state: "captured",
            captureDepth: "full_messages",
            sessionUid: existing.sessionUid,
            sourceId: sessionId,
            project: existing.project,
            nativeMessages: existing.messageCount,
            capturedMessages: existing.messageCount,
        };
    }

    for (const line of inc.lines) {
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        const ts = parseTs(row.timestamp || row.ts, fileInfo.mtimeMs);
        if (ts < startedAt) startedAt = ts;
        if (ts > lastActiveAt) lastActiveAt = ts;

        if (row.type === "session_meta" && row.payload) {
            if (row.payload.id) sessionId = String(row.payload.id);
            if (row.payload.cwd) workspace = String(row.payload.cwd);
            continue;
        }
        if (row.type === "turn_context" && row.payload?.cwd && !workspace) {
            workspace = String(row.payload.cwd);
            continue;
        }

        const payload = row.payload || row;
        const pType = payload.type || row.type;

        if ((row.type === "response_item" || row.type === "message") && (pType === "message" || payload.role)) {
            const role = String(payload.role || "").toLowerCase();
            if (role !== "user" && role !== "assistant") continue;
            const rawText = textFromContentBlocks(payload.content);
            if (!rawText) continue;
            const text = role === "user" ? (extractRealUserText(rawText) || rawText) : rawText;
            const nativeMsgId = String(payload.id || row.id || `codex_msg_${seq}`);
            if (!title && role === "user" && text.trim().length >= 2) title = text.trim().slice(0, 80);
            events.push({
                nativeMessageId: nativeMsgId,
                seq: seq++,
                role,
                eventType: "message",
                content: text,
                files: extractFileRefs(text),
                linkPrevious: true,
                turnStatus: payload.status === "cancelled" || payload.cancelled ? "cancelled" : "succeeded",
                occurredAt: ts,
                sourcePath: fileInfo.path,
            });
            continue;
        }

        if (row.type === "event_msg" && (pType === "user_message" || pType === "agent_message")) {
            const role = pType === "user_message" ? "user" : "assistant";
            const rawText = String(payload.message || payload.text || "");
            if (!rawText) continue;
            const text = role === "user" ? (extractRealUserText(rawText) || rawText) : rawText;
            const nativeMsgId = String(payload.id || row.id || `codex_ev_${seq}`);
            if (!title && role === "user" && text.trim().length >= 2) title = text.trim().slice(0, 80);
            events.push({
                nativeMessageId: nativeMsgId,
                seq: seq++,
                role,
                eventType: "message",
                content: text,
                files: extractFileRefs(text),
                linkPrevious: true,
                turnStatus: payload.cancelled ? "cancelled" : "succeeded",
                occurredAt: ts,
                sourcePath: fileInfo.path,
            });
            continue;
        }

        if (pType === "function_call" || pType === "custom_tool_call") {
            const callId = String(payload.call_id || payload.id || `codex_tc_${seq}`);
            const argsStr = typeof payload.arguments === "string" ? payload.arguments : JSON.stringify(payload.arguments || payload.input || "");
            events.push({
                nativeMessageId: `${callId}:call`,
                seq: seq++,
                role: "assistant",
                eventType: "tool_call",
                toolName: String(payload.name || "tool"),
                toolInput: argsStr,
                files: extractFileRefs(argsStr),
                linkPrevious: true,
                occurredAt: ts,
                sourcePath: fileInfo.path,
            });
            continue;
        }

        if (pType === "function_call_output" || pType === "custom_tool_call_output") {
            const callId = String(payload.call_id || payload.id || `codex_tr_${seq}`);
            const outStr = typeof payload.output === "string" ? payload.output : JSON.stringify(payload.output || "");
            const isErr = Boolean(payload.is_error || /error|failed|exception|exit code [1-9]/i.test(outStr.slice(0, 240)));
            events.push({
                nativeMessageId: `${callId}:result`,
                seq: seq++,
                role: "tool",
                eventType: "tool_result",
                toolName: String(payload.name || ""),
                toolOutput: outStr,
                toolStatus: isErr ? "failed" : "succeeded",
                turnStatus: isErr ? "failed" : "succeeded",
                files: extractFileRefs(outStr),
                linkPrevious: true,
                occurredAt: ts,
                sourcePath: fileInfo.path,
            });
        }
    }

    const orcaMeta = orcaMetaMap?.get(sessionId);
    if (orcaMeta?.isAutomated) {
        store.setCursor({ source: "codex", sourcePath: fileInfo.path, byteOffset: inc.nextOffset, lastEventId: String(seq), lastMtimeMs: Math.trunc(fileInfo.mtimeMs), lastSize: fileInfo.size });
        return { state: "excluded", captureDepth: "full_messages", reason: "orca_automated_run", sourceId: sessionId, nativeMessages: events.length, capturedMessages: 0 };
    }
    if (!workspace && orcaMeta?.cwd) workspace = orcaMeta.cwd;
    if (!title && orcaMeta?.title) title = orcaMeta.title;
    const project = normalizeProject(workspace);

    const res = store.ingestSessionBatch({
        device,
        provider: "codex",
        profile: "default",
        nativeSessionId: sessionId,
        frontend: orcaMeta ? "orca" : "",
        project,
        workspace,
        title,
        captureDepth: "full_messages",
        startedAt,
        lastActiveAt,
        sourcePath: fileInfo.path,
    }, events);

    store.setCursor({
        source: "codex",
        sourcePath: fileInfo.path,
        cursorType: /\.zst$/i.test(fileInfo.path) ? "mtime_full" : "byte_offset",
        byteOffset: inc.nextOffset,
        lastEventId: String(seq),
        lastMtimeMs: Math.trunc(fileInfo.mtimeMs),
        lastSize: fileInfo.size,
    });

    return {
        state: "captured",
        captureDepth: "full_messages",
        sessionUid: res.sessionUid,
        sourceId: sessionId,
        project,
        nativeMessages: res.totalEvents,
        capturedMessages: res.totalEvents,
    };
}

// ---------------------------------------------------------------------------
// 2. Claude Code Lossless Incremental Adapter
// ---------------------------------------------------------------------------
function ingestClaudeFile(fileInfo, store, { device, orcaMetaMap } = {}) {
    const cursor = store.getCursor(fileInfo.path);
    const inc = readIncrementalLines(fileInfo, cursor);
    let sessionId = path.basename(fileInfo.path, ".jsonl");
    let workspace = "";
    let title = "";
    let startedAt = fileInfo.mtimeMs;
    let lastActiveAt = fileInfo.mtimeMs;
    const events = [];
    let seq = inc.reset ? 0 : (Number(cursor?.last_event_id) || 0);

    const existing = store.inspectSession(sessionId);
    if (existing) {
        workspace = existing.workspace || "";
        title = existing.title || "";
        startedAt = existing.startedAt || startedAt;
        if (!inc.reset && existing.messageCount > seq) seq = existing.messageCount;
    }

    if (!inc.changed && existing) {
        return {
            state: "captured",
            captureDepth: "full_messages",
            sessionUid: existing.sessionUid,
            sourceId: sessionId,
            project: existing.project,
            nativeMessages: existing.messageCount,
            capturedMessages: existing.messageCount,
        };
    }

    for (const line of inc.lines) {
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        const ts = parseTs(row.timestamp, fileInfo.mtimeMs);
        if (ts < startedAt) startedAt = ts;
        if (ts > lastActiveAt) lastActiveAt = ts;
        if (row.sessionId) sessionId = String(row.sessionId);
        if (row.cwd && !workspace) workspace = String(row.cwd);

        const role = String(row.message?.role || row.type || "").toLowerCase();
        if (role !== "user" && role !== "assistant") continue;
        const msgId = String(row.uuid || row.message?.id || `claude_${seq}`);
        const parentUuid = row.parentUuid ? String(row.parentUuid) : "";
        const content = row.message?.content;

        if (typeof content === "string") {
            const text = role === "user" ? (extractRealUserText(content) || content) : content;
            if (!text) continue;
            if (!title && role === "user" && text.trim().length >= 2) title = text.trim().slice(0, 80);
            events.push({
                nativeMessageId: msgId,
                parentNativeMessageId: parentUuid,
                linkPrevious: !parentUuid,
                seq: seq++,
                role,
                eventType: "message",
                content: text,
                files: extractFileRefs(text),
                turnStatus: row.cancelled ? "cancelled" : "succeeded",
                occurredAt: ts,
                sourcePath: fileInfo.path,
            });
            continue;
        }

        if (Array.isArray(content)) {
            const textParts = [];
            let subIdx = 0;
            for (const blk of content) {
                if (!blk) continue;
                if (blk.type === "text" && typeof blk.text === "string") {
                    textParts.push(blk.text);
                } else if (blk.type === "tool_use") {
                    const inputStr = JSON.stringify(blk.input || {});
                    events.push({
                        nativeMessageId: String(blk.id || `${msgId}:tu:${subIdx++}`),
                        parentNativeMessageId: parentUuid,
                        linkPrevious: true,
                        seq: seq++,
                        role: "assistant",
                        eventType: "tool_call",
                        toolName: String(blk.name || "tool"),
                        toolInput: inputStr,
                        files: extractFileRefs(inputStr),
                        occurredAt: ts,
                        sourcePath: fileInfo.path,
                    });
                } else if (blk.type === "tool_result") {
                    const outStr = typeof blk.content === "string" ? blk.content : textFromContentBlocks(blk.content) || JSON.stringify(blk.content || "");
                    events.push({
                        nativeMessageId: String(blk.tool_use_id ? `${blk.tool_use_id}:result` : `${msgId}:tr:${subIdx++}`),
                        parentNativeMessageId: parentUuid,
                        linkPrevious: true,
                        seq: seq++,
                        role: "tool",
                        eventType: "tool_result",
                        toolOutput: outStr,
                        toolStatus: blk.is_error ? "failed" : "succeeded",
                        turnStatus: blk.is_error ? "failed" : "succeeded",
                        files: extractFileRefs(outStr),
                        occurredAt: ts,
                        sourcePath: fileInfo.path,
                    });
                }
            }
            const joined = textParts.join("\n").trim();
            if (joined) {
                const text = role === "user" ? (extractRealUserText(joined) || joined) : joined;
                if (!title && role === "user" && text.trim().length >= 2) title = text.trim().slice(0, 80);
                events.push({
                    nativeMessageId: msgId,
                    parentNativeMessageId: parentUuid,
                    linkPrevious: !parentUuid,
                    seq: seq++,
                    role,
                    eventType: "message",
                    content: text,
                    files: extractFileRefs(text),
                    turnStatus: row.cancelled ? "cancelled" : "succeeded",
                    occurredAt: ts,
                    sourcePath: fileInfo.path,
                });
            }
        }
    }

    const orcaMeta = orcaMetaMap?.get(sessionId);
    if (orcaMeta?.isAutomated) {
        store.setCursor({ source: "claude", sourcePath: fileInfo.path, byteOffset: inc.nextOffset, lastEventId: String(seq), lastMtimeMs: Math.trunc(fileInfo.mtimeMs), lastSize: fileInfo.size });
        return { state: "excluded", captureDepth: "full_messages", reason: "orca_automated_run", sourceId: sessionId, nativeMessages: events.length, capturedMessages: 0 };
    }
    if (!workspace && orcaMeta?.cwd) workspace = orcaMeta.cwd;
    if (!title && orcaMeta?.title) title = orcaMeta.title;
    const project = normalizeProject(workspace);

    const res = store.ingestSessionBatch({
        device,
        provider: "claude",
        profile: "default",
        nativeSessionId: sessionId,
        frontend: orcaMeta ? "orca" : "",
        project,
        workspace,
        title,
        captureDepth: "full_messages",
        startedAt,
        lastActiveAt,
        sourcePath: fileInfo.path,
    }, events);

    store.setCursor({
        source: "claude",
        sourcePath: fileInfo.path,
        cursorType: "byte_offset",
        byteOffset: inc.nextOffset,
        lastEventId: String(seq),
        lastMtimeMs: Math.trunc(fileInfo.mtimeMs),
        lastSize: fileInfo.size,
    });

    return {
        state: "captured",
        captureDepth: "full_messages",
        sessionUid: res.sessionUid,
        sourceId: sessionId,
        project,
        nativeMessages: res.totalEvents,
        capturedMessages: res.totalEvents,
    };
}

// ---------------------------------------------------------------------------
// 3. Hermes Paginated Event-ID Incremental Adapter (removes 800/12000 caps!)
// ---------------------------------------------------------------------------
async function ingestHermesDatabases(home, env, customPath, store, { device, maxEventsPerPass = 5000 } = {}) {
    const dbEntries = [];
    const seen = new Set();
    const addDb = (dbPath, profile) => {
        if (!dbPath || !fs.existsSync(dbPath)) return;
        let real;
        try { real = fs.realpathSync(dbPath); } catch { real = path.resolve(dbPath); }
        if (seen.has(real)) return;
        seen.add(real);
        dbEntries.push({ dbPath: real, profile });
    };
    const roots = [customPath, env.HERMES_HOME, path.join(home, ".hermes")].filter(Boolean);
    for (const root of roots) {
        if (root.endsWith(".db")) {
            addDb(root, "default");
            continue;
        }
        addDb(path.join(root, "state.db"), "default");
        const profDir = path.join(root, "profiles");
        if (fs.existsSync(profDir)) {
            for (const ent of fs.readdirSync(profDir, { withFileTypes: true })) {
                if (ent.isDirectory()) addDb(path.join(profDir, ent.name, "state.db"), ent.name);
            }
        }
    }

    const reconcile = [];
    for (const { dbPath, profile } of dbEntries) {
        try {
            const cursor = store.getCursor(dbPath);
            const lastId = Number(cursor?.last_event_id) || 0;
            const sessRows = await querySqliteReadOnly(dbPath, "SELECT id, title, started_at, ended_at FROM sessions ORDER BY started_at DESC");
            const sessMap = new Map(sessRows.map(s => [String(s.id), s]));

            const totalRow = await querySqliteReadOnly(dbPath, `SELECT COUNT(*) AS c, MAX(id) AS max_id FROM messages WHERE id > ${Math.floor(lastId)}`);
            const remainingTotal = Number(totalRow[0]?.c) || 0;
            const msgRows = await querySqliteReadOnly(
                dbPath,
                `SELECT id, session_id, role, content, tool_calls, tool_name, timestamp FROM messages WHERE id > ${Math.floor(lastId)} ORDER BY id ASC LIMIT ${Math.max(1, Number(maxEventsPerPass) || 5000)}`
            );

            const bySession = new Map();
            let maxSeenId = lastId;
            for (const m of msgRows) {
                const mid = Number(m.id) || 0;
                if (mid > maxSeenId) maxSeenId = mid;
                const sid = String(m.session_id || "");
                if (!sid) continue;
                if (!bySession.has(sid)) bySession.set(sid, []);
                bySession.get(sid).push(m);
            }

            for (const [sid, rows] of bySession.entries()) {
                if (/^cron_/i.test(sid)) {
                    reconcile.push({ source: "hermes", sourceId: `${profile}:${sid}`, sourcePath: dbPath, state: "excluded", captureDepth: "full_messages", reason: "cron_session", nativeMessages: rows.length, capturedMessages: 0 });
                    continue;
                }
                const meta = sessMap.get(sid) || {};
                const events = [];
                for (let i = 0; i < rows.length; i++) {
                    const m = rows[i];
                    const role = String(m.role || "user").toLowerCase();
                    const ts = parseTs(m.timestamp, parseTs(meta.started_at, Date.now()));
                    const content = String(m.content || "");
                    if (role === "tool" || m.tool_name) {
                        events.push({
                            nativeMessageId: `hermes_${m.id}`,
                            seq: Number(m.id) || i,
                            role: "tool",
                            eventType: "tool_result",
                            toolName: String(m.tool_name || ""),
                            toolOutput: content,
                            toolStatus: /error|failed|exception/i.test(content.slice(0, 200)) ? "failed" : "succeeded",
                            files: extractFileRefs(content),
                            linkPrevious: true,
                            occurredAt: ts,
                            sourcePath: dbPath,
                        });
                    } else {
                        events.push({
                            nativeMessageId: `hermes_${m.id}`,
                            seq: Number(m.id) || i,
                            role: role === "assistant" ? "assistant" : "user",
                            eventType: "message",
                            content,
                            files: extractFileRefs(content),
                            linkPrevious: true,
                            occurredAt: ts,
                            sourcePath: dbPath,
                        });
                    }
                    if (m.tool_calls && String(m.tool_calls).trim() && String(m.tool_calls) !== "[]") {
                        events.push({
                            nativeMessageId: `hermes_${m.id}:tc`,
                            seq: Number(m.id) || i,
                            role: "assistant",
                            eventType: "tool_call",
                            toolName: String(m.tool_name || "tool_calls"),
                            toolInput: String(m.tool_calls),
                            files: extractFileRefs(String(m.tool_calls)),
                            linkPrevious: true,
                            occurredAt: ts,
                            sourcePath: dbPath,
                        });
                    }
                }
                const res = store.ingestSessionBatch({
                    device,
                    provider: "hermes",
                    profile,
                    nativeSessionId: sid,
                    title: String(meta.title || ""),
                    captureDepth: "full_messages",
                    startedAt: parseTs(meta.started_at, events[0]?.occurredAt),
                    lastActiveAt: parseTs(meta.ended_at, events[events.length - 1]?.occurredAt),
                    sourcePath: dbPath,
                }, events);
                reconcile.push({
                    source: "hermes",
                    sourceId: `${profile}:${sid}`,
                    sourcePath: dbPath,
                    state: "captured",
                    captureDepth: "full_messages",
                    sessionUid: res.sessionUid,
                    nativeMessages: res.totalEvents,
                    capturedMessages: res.totalEvents,
                });
            }

            // Record previously captured sessions not modified in this increment so reconciliation stays accurate
            for (const s of sessRows) {
                const sid = String(s.id);
                if (bySession.has(sid) || /^cron_/i.test(sid)) continue;
                const existing = store.inspectSession(sid);
                if (existing) {
                    reconcile.push({
                        source: "hermes",
                        sourceId: `${profile}:${sid}`,
                        sourcePath: dbPath,
                        state: "captured",
                        captureDepth: existing.captureDepth,
                        sessionUid: existing.sessionUid,
                        nativeMessages: existing.messageCount,
                        capturedMessages: existing.messageCount,
                    });
                } else {
                    reconcile.push({
                        source: "hermes",
                        sourceId: `${profile}:${sid}`,
                        sourcePath: dbPath,
                        state: remainingTotal > msgRows.length ? "pending" : "unknown",
                        captureDepth: "unknown",
                        reason: remainingTotal > msgRows.length ? "batch_limit_deferred" : "empty_session",
                    });
                }
            }

            if (remainingTotal > msgRows.length) {
                reconcile.push({
                    source: "hermes",
                    sourceId: `${profile}:backlog`,
                    sourcePath: dbPath,
                    state: "pending",
                    captureDepth: "full_messages",
                    reason: `batch_limit_deferred:${remainingTotal - msgRows.length}_messages_remaining`,
                    nativeMessages: remainingTotal - msgRows.length,
                    capturedMessages: 0,
                });
            }

            const st = fs.statSync(dbPath);
            store.setCursor({
                source: "hermes",
                sourcePath: dbPath,
                cursorType: "event_id",
                lastEventId: String(maxSeenId),
                lastMtimeMs: Math.trunc(st.mtimeMs),
                lastSize: st.size,
            });
        } catch (err) {
            reconcile.push({ source: "hermes", sourceId: dbPath, sourcePath: dbPath, state: "failed", captureDepth: "unknown", reason: err?.message || "hermes_db_error" });
        }
    }
    return reconcile;
}

// ---------------------------------------------------------------------------
// 4. DSH Lossless Incremental Adapter
// ---------------------------------------------------------------------------
function decodeDshSlug(slug) {
    if (typeof slug !== "string" || !slug.startsWith("--")) return "";
    const trimmed = slug.replace(/^--|--$/g, "");
    const decoded = trimmed.replace(/~([0-9A-Fa-f]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    const candidate = "/" + decoded.replace(/-/g, "/");
    return fs.existsSync(candidate) ? candidate : "";
}

function ingestDshFile(fileInfo, store, { device } = {}) {
    const cursor = store.getCursor(fileInfo.path);
    const inc = readIncrementalLines(fileInfo, cursor);
    const sessDir = path.dirname(fileInfo.path);
    const slugDir = path.basename(path.dirname(sessDir));
    const sessionId = path.basename(sessDir);
    let workspace = decodeDshSlug(slugDir);
    let title = "";
    let startedAt = fileInfo.mtimeMs;
    let lastActiveAt = fileInfo.mtimeMs;
    const events = [];
    let seq = inc.reset ? 0 : (Number(cursor?.last_event_id) || 0);

    const existing = store.inspectSession(sessionId);
    if (existing) {
        workspace = existing.workspace || workspace;
        title = existing.title || "";
        if (!inc.reset && existing.messageCount > seq) seq = existing.messageCount;
    }
    if (!inc.changed && existing) {
        const depth = existing.messageCount > 0 ? "full_messages" : "metadata_only";
        return { state: depth === "full_messages" ? "captured" : "metadata_only", captureDepth: depth, sessionUid: existing.sessionUid, sourceId: sessionId, project: existing.project, nativeMessages: existing.messageCount, capturedMessages: existing.messageCount };
    }

    for (const line of inc.lines) {
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        const ts = parseTs(row.time || row.timestamp || row.ts || row.created_at || row.createdAt, fileInfo.mtimeMs);
        if (ts < startedAt) startedAt = ts;
        if (ts > lastActiveAt) lastActiveAt = ts;
        if (row.cwd && !workspace) workspace = String(row.cwd);
        if (row.type === "session/title" && typeof row.data?.title === "string" && row.data.title.trim()) {
            title = row.data.title.trim();
            continue;
        }
        if (row.type === "user/message") {
            const rawText = textFromContentBlocks(row.data?.content ?? row.content ?? row.text);
            if (!rawText) continue;
            const text = extractRealUserText(rawText) || rawText;
            if (!title && text.trim().length >= 2) title = text.trim().slice(0, 80);
            events.push({
                nativeMessageId: String(row.id || `dsh_u_${seq}`),
                seq: seq++,
                role: "user",
                eventType: "message",
                content: text,
                files: extractFileRefs(text),
                linkPrevious: true,
                occurredAt: ts,
                sourcePath: fileInfo.path,
            });
            continue;
        }
        if (row.type === "assistant/message") {
            const blocks = Array.isArray(row.data?.message?.content) ? row.data.message.content : [];
            const textParts = [];
            let subIdx = 0;
            for (const c of blocks) {
                if (!c) continue;
                if (c.type === "text" && typeof c.text === "string") {
                    textParts.push(c.text);
                } else if ((c.type === "tool-call" || c.type === "tool_use") && c.name) {
                    const argsStr = typeof c.arguments === "string" ? c.arguments : JSON.stringify(c.arguments || c.input || "");
                    events.push({
                        nativeMessageId: String(c.id || c.callId || `dsh_tc_${seq}_${subIdx++}`),
                        seq: seq++,
                        role: "assistant",
                        eventType: "tool_call",
                        toolName: String(c.name),
                        toolInput: argsStr,
                        files: extractFileRefs(argsStr),
                        linkPrevious: true,
                        occurredAt: ts,
                        sourcePath: fileInfo.path,
                    });
                }
            }
            const joined = textParts.join("\n").trim() || textFromContentBlocks(row.data?.content);
            if (joined) {
                events.push({
                    nativeMessageId: String(row.id || `dsh_a_${seq}`),
                    seq: seq++,
                    role: "assistant",
                    eventType: "message",
                    content: joined,
                    files: extractFileRefs(joined),
                    linkPrevious: true,
                    occurredAt: ts,
                    sourcePath: fileInfo.path,
                });
            }
            continue;
        }
        if (row.type === "tool/result" || row.type === "tool/message") {
            const outStr = textFromContentBlocks(row.data?.content ?? row.data?.output ?? row.data?.result) || JSON.stringify(row.data || "");
            const isErr = Boolean(row.data?.isError || row.data?.error);
            events.push({
                nativeMessageId: String(row.id || row.data?.callId || `dsh_tr_${seq}`),
                seq: seq++,
                role: "tool",
                eventType: "tool_result",
                toolName: String(row.data?.name || row.data?.toolName || ""),
                toolOutput: outStr,
                toolStatus: isErr ? "failed" : "succeeded",
                turnStatus: isErr ? "failed" : "succeeded",
                files: extractFileRefs(outStr),
                linkPrevious: true,
                occurredAt: ts,
                sourcePath: fileInfo.path,
            });
            continue;
        }
        if (row.type === "workspace/changes" && row.data) {
            const files = extractFileRefs(JSON.stringify(row.data));
            if (files.length) {
                events.push({
                    nativeMessageId: String(row.id || `dsh_ws_${seq}`),
                    seq: seq++,
                    role: "tool",
                    eventType: "artifact_ref",
                    content: `Workspace changes: ${files.join(", ")}`,
                    files,
                    linkPrevious: true,
                    occurredAt: ts,
                    sourcePath: fileInfo.path,
                });
            }
            continue;
        }
        const role = String(row.role || row.message?.role || row.type || "").toLowerCase();
        const rawText = typeof row.content === "string" ? row.content : textFromContentBlocks(row.content || row.message?.content);
        if (role === "user" || role === "assistant") {
            if (!rawText) continue;
            const text = role === "user" ? (extractRealUserText(rawText) || rawText) : rawText;
            if (!title && role === "user" && text.trim().length >= 2) title = text.trim().slice(0, 80);
            events.push({
                nativeMessageId: String(row.id || row.event_id || `dsh_${seq}`),
                seq: seq++,
                role,
                eventType: "message",
                content: text,
                files: extractFileRefs(text),
                linkPrevious: true,
                turnStatus: row.cancelled ? "cancelled" : "succeeded",
                occurredAt: ts,
                sourcePath: fileInfo.path,
            });
        } else if (role === "tool" || row.type === "tool_result" || row.type === "tool_call") {
            const isCall = row.type === "tool_call";
            events.push({
                nativeMessageId: String(row.id || row.call_id || `dsh_t_${seq}`),
                seq: seq++,
                role: isCall ? "assistant" : "tool",
                eventType: isCall ? "tool_call" : "tool_result",
                toolName: String(row.tool_name || row.name || ""),
                toolInput: isCall ? JSON.stringify(row.input || row.arguments || "") : "",
                toolOutput: !isCall ? (rawText || JSON.stringify(row.output || "")) : "",
                toolStatus: row.is_error || row.error ? "failed" : "succeeded",
                turnStatus: row.is_error || row.error ? "failed" : "succeeded",
                files: extractFileRefs(rawText),
                linkPrevious: true,
                occurredAt: ts,
                sourcePath: fileInfo.path,
            });
        }
    }

    const project = normalizeProject(workspace);
    const depth = (events.length > 0 || existing?.messageCount > 0) ? "full_messages" : "metadata_only";
    const res = store.ingestSessionBatch({
        device,
        provider: "dsh",
        profile: "default",
        nativeSessionId: sessionId,
        project,
        workspace,
        title,
        captureDepth: depth,
        startedAt,
        lastActiveAt,
        sourcePath: fileInfo.path,
    }, events);

    store.setCursor({
        source: "dsh",
        sourcePath: fileInfo.path,
        cursorType: /\.zstd$/i.test(fileInfo.path) ? "mtime_full" : "byte_offset",
        byteOffset: inc.nextOffset,
        lastEventId: String(seq),
        lastMtimeMs: Math.trunc(fileInfo.mtimeMs),
        lastSize: fileInfo.size,
    });
    return {
        state: depth === "full_messages" ? "captured" : "metadata_only",
        captureDepth: depth,
        reason: depth === "full_messages" ? "" : "dsh_no_messages",
        sessionUid: res.sessionUid,
        sourceId: sessionId,
        project,
        nativeMessages: res.totalEvents,
        capturedMessages: res.totalEvents,
    };
}

// ---------------------------------------------------------------------------
// 5. Orca Lossless Adapter (merges provenance onto native providers!)
// ---------------------------------------------------------------------------
function extractOrcaText(payload) {
    if (!payload || typeof payload !== "object") return "";
    const body = payload.body || payload;
    if (typeof body === "string") return body;
    if (typeof body.text === "string") return body.text;
    if (typeof body.content === "string") return body.content;
    if (Array.isArray(body.parts)) return textFromContentBlocks(body.parts);
    if (Array.isArray(body.content)) return textFromContentBlocks(body.content);
    return "";
}

async function ingestOrcaDatabases(home, env, customPath, store, { device, orcaMeta = null, maxEventsPerPass = 5000 } = {}) {
    const metaIndex = orcaMeta || await loadOrcaMetaIndex(home, env, customPath);
    const reconcile = [];

    for (const { dbPath, records } of metaIndex.dbEntries || []) {
        try {
            const cursor = store.getCursor(dbPath);
            const lastRowId = Number(cursor?.last_event_id) || 0;
            const totalRow = await querySqliteReadOnly(dbPath, `
                SELECT COUNT(*) AS c FROM journal_items ji
                LEFT JOIN journal_chat_state cs ON cs.session_id = ji.session_id
                WHERE ji.rowid > ${Math.floor(lastRowId)}
                  AND ji.hidden = 0
                  AND ji.kind IN ('message', 'tool-call', 'diff')
                  AND (cs.epoch IS NULL OR ji.epoch = cs.epoch)
            `, { timeout: 10000 });
            const remainingTotal = Number(totalRow[0]?.c) || 0;
            const rows = await querySqliteReadOnly(dbPath, `
                SELECT ji.rowid AS _rowid, ji.session_id, ji.ordinal, ji.item_id, ji.kind, ji.message_role, ji.payload_json, ji.turn_id,
                       EXISTS(SELECT 1 FROM journal_removed_turns rt WHERE rt.session_id = ji.session_id AND rt.epoch = ji.epoch AND rt.turn_id = ji.turn_id) AS is_removed
                FROM journal_items ji
                LEFT JOIN journal_chat_state cs ON cs.session_id = ji.session_id
                WHERE ji.rowid > ${Math.floor(lastRowId)}
                  AND ji.hidden = 0
                  AND ji.kind IN ('message', 'tool-call', 'diff')
                  AND (cs.epoch IS NULL OR ji.epoch = cs.epoch)
                  AND NOT EXISTS (
                      SELECT 1 FROM journal_item_tombstones t
                      WHERE t.session_id = ji.session_id AND t.epoch = ji.epoch AND t.item_id = ji.item_id
                  )
                ORDER BY ji.rowid ASC
                LIMIT ${Math.max(1, Number(maxEventsPerPass) || 5000)};
            `, { timeout: 12000, maxBuffer: 64 * 1024 * 1024 });

            const bySession = new Map();
            let maxSeenRowId = lastRowId;
            for (const row of rows) {
                const rid = Number(row._rowid) || 0;
                if (rid > maxSeenRowId) maxSeenRowId = rid;
                const sid = String(row.session_id || "");
                if (!bySession.has(sid)) bySession.set(sid, []);
                bySession.get(sid).push(row);
            }

            for (const rec of records) {
                if (rec.isAutomated) {
                    reconcile.push({ source: "orca", sourceId: rec.sessionId, sourcePath: dbPath, state: "excluded", captureDepth: "full_messages", reason: "orca_automated_run" });
                    continue;
                }
                const items = bySession.get(rec.sessionId) || [];
                // Map Orca session to underlying single native provider+sessionId when unambiguous to merge provenance!
                const singleNative = rec.nativeIds?.length === 1 && rec.distinctProviders?.length <= 1;
                const provider = singleNative && ["codex", "claude", "antigravity"].includes(rec.provider) ? rec.provider : "orca";
                const nativeSessionId = singleNative ? rec.nativeIds[0] : rec.sessionId;
                const project = normalizeProject(rec.workspace || "");
                const events = [];

                for (let i = 0; i < items.length; i++) {
                    const row = items[i];
                    let payload;
                    try { payload = JSON.parse(row.payload_json); } catch { continue; }
                    const ts = parseTs(payload.observedAt, rec.updatedAt || rec.createdAt);
                    const turnStatus = row.is_removed ? "cancelled" : "succeeded";
                    const nativeMsgId = String(row.item_id || `orca_${row.ordinal ?? i}`);

                    if (row.kind === "message") {
                        const rawText = extractOrcaText(payload);
                        if (!rawText) continue;
                        const role = row.message_role === "assistant" ? "assistant" : "user";
                        const text = role === "user" ? (extractRealUserText(rawText) || rawText) : rawText;
                        events.push({
                            nativeMessageId: nativeMsgId,
                            seq: Number(row.ordinal) || i,
                            role,
                            eventType: "message",
                            content: text,
                            files: extractFileRefs(text),
                            linkPrevious: true,
                            turnStatus,
                            frontend: "orca",
                            occurredAt: ts,
                            sourcePath: dbPath,
                        });
                    } else if (row.kind === "tool-call") {
                        const body = payload.body || {};
                        const inputStr = typeof body.input === "string" ? body.input : JSON.stringify(body.input || "");
                        const outputStr = typeof body.output === "string" ? body.output : (body.output ? JSON.stringify(body.output) : "");
                        events.push({
                            nativeMessageId: `${nativeMsgId}:tc`,
                            seq: Number(row.ordinal) || i,
                            role: "assistant",
                            eventType: "tool_call",
                            toolName: String(body.name || "tool"),
                            toolInput: inputStr,
                            toolOutput: outputStr,
                            toolStatus: body.error || body.status === "failed" ? "failed" : "succeeded",
                            turnStatus: body.error || body.status === "failed" ? "failed" : turnStatus,
                            files: extractFileRefs(inputStr + "\n" + outputStr),
                            linkPrevious: true,
                            frontend: "orca",
                            occurredAt: ts,
                            sourcePath: dbPath,
                        });
                    } else if (row.kind === "diff") {
                        const fp = String(payload.body?.path || "").trim();
                        if (!fp) continue;
                        events.push({
                            nativeMessageId: `${nativeMsgId}:diff`,
                            seq: Number(row.ordinal) || i,
                            role: "tool",
                            eventType: "artifact_ref",
                            content: `Diff file: ${fp}`,
                            files: [fp],
                            linkPrevious: true,
                            turnStatus,
                            frontend: "orca",
                            occurredAt: ts,
                            sourcePath: dbPath,
                        });
                    }
                }

                const existingSess = !items.length ? store.inspectSession(nativeSessionId) : null;
                if (!items.length && existingSess) {
                    reconcile.push({
                        source: "orca",
                        sourceId: rec.sessionId,
                        sourcePath: dbPath,
                        state: existingSess.captureDepth === "full_messages" ? "captured" : "metadata_only",
                        captureDepth: existingSess.captureDepth,
                        sessionUid: existingSess.sessionUid,
                        project,
                        nativeMessages: existingSess.messageCount,
                        capturedMessages: existingSess.messageCount,
                    });
                    continue;
                }
                if (!items.length && remainingTotal > rows.length) {
                    reconcile.push({
                        source: "orca",
                        sourceId: rec.sessionId,
                        sourcePath: dbPath,
                        state: "pending",
                        captureDepth: "unknown",
                        reason: "batch_limit_deferred",
                        project,
                    });
                    continue;
                }

                const res = store.ingestSessionBatch({
                    device,
                    provider,
                    profile: provider === "orca" ? `orca:${rec.provider || "chat"}` : "default",
                    nativeSessionId,
                    frontend: "orca",
                    project,
                    workspace: rec.workspace || "",
                    title: rec.title || "",
                    captureDepth: events.length ? "full_messages" : "metadata_only",
                    startedAt: rec.createdAt || rec.updatedAt,
                    lastActiveAt: rec.updatedAt || rec.createdAt,
                    sourcePath: dbPath,
                }, events);

                reconcile.push({
                    source: "orca",
                    sourceId: rec.sessionId,
                    sourcePath: dbPath,
                    state: events.length ? "captured" : "metadata_only",
                    captureDepth: events.length ? "full_messages" : "metadata_only",
                    reason: events.length ? "" : "orca_no_visible_messages",
                    sessionUid: res.sessionUid,
                    project,
                    nativeMessages: items.length,
                    capturedMessages: res.totalEvents,
                });
            }
            const st = fs.statSync(dbPath);
            store.setCursor({
                source: "orca",
                sourcePath: dbPath,
                cursorType: "event_id",
                lastEventId: String(maxSeenRowId),
                lastMtimeMs: Math.trunc(st.mtimeMs),
                lastSize: st.size,
            });
        } catch (err) {
            reconcile.push({ source: "orca", sourceId: dbPath, sourcePath: dbPath, state: "failed", captureDepth: "unknown", reason: err?.message || "orca_db_error" });
        }
    }
    return reconcile;
}

// ---------------------------------------------------------------------------
// 6. Antigravity Lossless Incremental Adapter
// ---------------------------------------------------------------------------
function ingestAntigravityFile(fileInfo, store, { device, metaMap } = {}) {
    const cursor = store.getCursor(fileInfo.path);
    const inc = readIncrementalLines(fileInfo, cursor);
    const parts = fileInfo.path.split(path.sep);
    const brainIdx = parts.lastIndexOf("brain");
    const sessionId = brainIdx >= 0 && parts[brainIdx + 1] ? parts[brainIdx + 1] : path.basename(path.dirname(fileInfo.path));
    const meta = metaMap?.get(sessionId);
    const workspace = typeof meta === "string" ? meta : (meta?.cwd || "");
    let title = typeof meta === "object" ? (meta?.title || "") : "";
    let startedAt = fileInfo.mtimeMs;
    let lastActiveAt = fileInfo.mtimeMs;
    const events = [];
    let seq = inc.reset ? 0 : (Number(cursor?.last_event_id) || 0);

    const existing = store.inspectSession(sessionId);
    if (existing && !inc.changed) {
        return { state: "captured", captureDepth: "full_messages", sessionUid: existing.sessionUid, sourceId: sessionId, project: existing.project, nativeMessages: existing.messageCount, capturedMessages: existing.messageCount };
    }
    if (existing && !inc.reset && existing.messageCount > seq) seq = existing.messageCount;

    for (const line of inc.lines) {
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        const ts = parseTs(row.timestamp || row.created_at || row.ts, fileInfo.mtimeMs);
        if (ts < startedAt) startedAt = ts;
        if (ts > lastActiveAt) lastActiveAt = ts;
        const role = String(row.role || row.source || "").toLowerCase();
        const normRole = (role === "model" || role === "assistant") ? "assistant" : (role === "user" ? "user" : (role === "tool" ? "tool" : ""));
        if (!normRole) continue;
        const rawText = typeof row.content === "string" ? row.content : textFromContentBlocks(row.content || row.parts);
        if (!rawText) continue;
        const text = normRole === "user" ? (extractRealUserText(rawText) || rawText) : rawText;
        if (!title && normRole === "user" && text.trim().length >= 2) title = text.trim().slice(0, 80);
        events.push({
            nativeMessageId: String(row.id || row.step_index || `agy_${seq}`),
            seq: seq++,
            role: normRole,
            eventType: normRole === "tool" ? "tool_result" : "message",
            content: text,
            files: extractFileRefs(text),
            linkPrevious: true,
            occurredAt: ts,
            sourcePath: fileInfo.path,
        });
    }

    const project = normalizeProject(workspace);
    const res = store.ingestSessionBatch({
        device,
        provider: "antigravity",
        profile: "default",
        nativeSessionId: sessionId,
        frontend: fileInfo.path.includes("agy-sessions") ? "orca" : "",
        project,
        workspace,
        title,
        captureDepth: "full_messages",
        startedAt,
        lastActiveAt,
        sourcePath: fileInfo.path,
    }, events);

    store.setCursor({
        source: "antigravity",
        sourcePath: fileInfo.path,
        cursorType: "byte_offset",
        byteOffset: inc.nextOffset,
        lastEventId: String(seq),
        lastMtimeMs: Math.trunc(fileInfo.mtimeMs),
        lastSize: fileInfo.size,
    });
    return { state: "captured", captureDepth: "full_messages", sessionUid: res.sessionUid, sourceId: sessionId, project, nativeMessages: res.totalEvents, capturedMessages: res.totalEvents };
}

// ---------------------------------------------------------------------------
// 7, 8, 9. P2 Adapters: WorkBuddy, T3 Code, ZCode (Message-Level + Honest Depth)
// ---------------------------------------------------------------------------
async function findTableName(dbPath, candidates) {
    try {
        const rows = await querySqliteReadOnly(dbPath, "SELECT name FROM sqlite_master WHERE type='table'");
        const names = new Set(rows.map(r => String(r.name)));
        return candidates.find(c => names.has(c)) || "";
    } catch {
        return "";
    }
}

async function ingestWorkBuddyDatabases(home, env, customPath, store, { device } = {}) {
    const dbPaths = [
        customPath && (customPath.endsWith(".db") ? customPath : path.join(customPath, "workbuddy.db")),
        env.WORKBUDDY_HOME && path.join(env.WORKBUDDY_HOME, "workbuddy.db"),
        path.join(home, ".workbuddy-ai", "workbuddy.db"),
        path.join(home, ".workbuddy", "workbuddy.db"),
    ].filter((p, idx, arr) => p && fs.existsSync(p) && arr.indexOf(p) === idx);

    const reconcile = [];
    for (const dbPath of dbPaths) {
        try {
            const msgTable = await findTableName(dbPath, ["messages", "session_messages", "chat_messages"]);
            const sessRows = await querySqliteReadOnly(dbPath, "SELECT id, cwd, COALESCE(NULLIF(custom_title,''), title) AS title, created_at, COALESCE(last_activity_at, updated_at, created_at) AS ts FROM sessions WHERE deleted_at IS NULL ORDER BY ts DESC");
            const msgsBySession = new Map();
            if (msgTable) {
                const msgRows = await querySqliteReadOnly(dbPath, `SELECT * FROM ${msgTable} ORDER BY rowid ASC`);
                for (const m of msgRows) {
                    const sid = String(m.session_id || m.sessionId || "");
                    if (!sid) continue;
                    if (!msgsBySession.has(sid)) msgsBySession.set(sid, []);
                    msgsBySession.get(sid).push(m);
                }
            }
            for (const s of sessRows) {
                const sid = String(s.id);
                const workspace = typeof s.cwd === "string" && path.isAbsolute(s.cwd) ? s.cwd : "";
                const project = normalizeProject(workspace);
                const rawMsgs = msgsBySession.get(sid) || [];
                const events = rawMsgs.map((m, idx) => ({
                    nativeMessageId: String(m.id || `wb_${idx}`),
                    seq: idx,
                    role: String(m.role || "user").toLowerCase(),
                    eventType: "message",
                    content: String(m.content || m.text || ""),
                    files: extractFileRefs(String(m.content || m.text || "")),
                    linkPrevious: true,
                    occurredAt: parseTs(m.created_at || m.timestamp, parseTs(s.ts, Date.now())),
                    sourcePath: dbPath,
                })).filter(e => e.content);

                const depth = events.length > 0 ? "full_messages" : "metadata_only";
                const res = store.ingestSessionBatch({
                    device,
                    provider: "workbuddy",
                    nativeSessionId: sid,
                    project,
                    workspace,
                    title: String(s.title || ""),
                    captureDepth: depth,
                    startedAt: parseTs(s.created_at, Date.now()),
                    lastActiveAt: parseTs(s.ts, Date.now()),
                    sourcePath: dbPath,
                }, events);
                reconcile.push({
                    source: "workbuddy",
                    sourceId: sid,
                    sourcePath: dbPath,
                    state: depth === "full_messages" ? "captured" : "metadata_only",
                    captureDepth: depth,
                    reason: depth === "full_messages" ? "" : (msgTable ? "session_has_no_messages" : "workbuddy_messages_table_absent"),
                    sessionUid: res.sessionUid,
                    project,
                    nativeMessages: rawMsgs.length,
                    capturedMessages: res.totalEvents,
                });
            }
        } catch (err) {
            reconcile.push({ source: "workbuddy", sourceId: dbPath, sourcePath: dbPath, state: "failed", captureDepth: "unknown", reason: err?.message || "workbuddy_db_error" });
        }
    }
    return reconcile;
}

async function ingestT3CodeDatabases(home, env, customPath, store, { device } = {}) {
    const dbPaths = [
        customPath && (customPath.endsWith(".sqlite") ? customPath : path.join(customPath, "statev2.sqlite")),
        env.T3_HOME && path.join(env.T3_HOME, "userdata", "statev2.sqlite"),
        path.join(home, ".t3", "userdata", "statev2.sqlite"),
    ].filter((p, idx, arr) => p && fs.existsSync(p) && arr.indexOf(p) === idx);

    const reconcile = [];
    for (const dbPath of dbPaths) {
        try {
            const msgTable = await findTableName(dbPath, ["orchestration_v2_projection_messages", "projection_messages", "thread_messages", "messages"]);
            let rows = [];
            try {
                rows = await querySqliteReadOnly(dbPath, "SELECT t.thread_id AS id, t.title, t.updated_at, t.created_at, p.workspace_root AS cwd FROM orchestration_v2_projection_threads t LEFT JOIN projection_projects p ON p.project_id = t.project_id WHERE t.deleted_at IS NULL ORDER BY t.updated_at DESC");
            } catch {
                rows = await querySqliteReadOnly(dbPath, "SELECT t.thread_id AS id, t.title, t.updated_at, t.created_at, p.workspace_root AS cwd FROM projection_threads t LEFT JOIN projection_projects p ON p.project_id = t.project_id WHERE t.deleted_at IS NULL ORDER BY t.updated_at DESC");
            }
            const msgsByThread = new Map();
            if (msgTable) {
                const msgRows = await querySqliteReadOnly(dbPath, `SELECT * FROM ${msgTable} ORDER BY rowid ASC`);
                for (const m of msgRows) {
                    const tid = String(m.thread_id || m.session_id || "");
                    if (!tid) continue;
                    if (!msgsByThread.has(tid)) msgsByThread.set(tid, []);
                    msgsByThread.get(tid).push(m);
                }
            }
            for (const r of rows) {
                const sid = String(r.id);
                const workspace = typeof r.cwd === "string" && path.isAbsolute(r.cwd) ? r.cwd : "";
                const project = normalizeProject(workspace);
                const rawMsgs = msgsByThread.get(sid) || [];
                const events = rawMsgs.map((m, idx) => ({
                    nativeMessageId: String(m.message_id || m.id || `t3_${idx}`),
                    seq: idx,
                    role: String(m.role || "user").toLowerCase(),
                    eventType: "message",
                    content: String(m.content || m.text || ""),
                    files: extractFileRefs(String(m.content || m.text || "")),
                    linkPrevious: true,
                    frontend: "t3code",
                    occurredAt: parseTs(m.created_at || m.updated_at, parseTs(r.updated_at, Date.now())),
                    sourcePath: dbPath,
                })).filter(e => e.content);

                const depth = events.length > 0 ? "full_messages" : "metadata_only";
                const res = store.ingestSessionBatch({
                    device,
                    provider: "t3code",
                    nativeSessionId: sid,
                    frontend: "t3code",
                    project,
                    workspace,
                    title: String(r.title || ""),
                    captureDepth: depth,
                    startedAt: parseTs(r.created_at, Date.now()),
                    lastActiveAt: parseTs(r.updated_at, Date.now()),
                    sourcePath: dbPath,
                }, events);
                reconcile.push({
                    source: "t3code",
                    sourceId: sid,
                    sourcePath: dbPath,
                    state: depth === "full_messages" ? "captured" : "metadata_only",
                    captureDepth: depth,
                    reason: depth === "full_messages" ? "" : (msgTable ? "thread_has_no_messages" : "t3code_messages_table_absent"),
                    sessionUid: res.sessionUid,
                    project,
                    nativeMessages: rawMsgs.length,
                    capturedMessages: res.totalEvents,
                });
            }
        } catch (err) {
            reconcile.push({ source: "t3code", sourceId: dbPath, sourcePath: dbPath, state: "failed", captureDepth: "unknown", reason: err?.message || "t3code_db_error" });
        }
    }
    return reconcile;
}

function ingestZCodeFile(fileInfo, store, { device } = {}) {
    const cursor = store.getCursor(fileInfo.path);
    const isJson = fileInfo.path.endsWith(".json");
    const sessionId = path.basename(fileInfo.path, path.extname(fileInfo.path));
    const existing = store.inspectSession(sessionId);

    if (isJson && cursor && cursor.last_mtime_ms === Math.trunc(fileInfo.mtimeMs) && cursor.last_size === fileInfo.size && existing) {
        return { state: existing.captureDepth === "full_messages" ? "captured" : "metadata_only", captureDepth: existing.captureDepth, sessionUid: existing.sessionUid, sourceId: sessionId, project: existing.project, nativeMessages: existing.messageCount, capturedMessages: existing.messageCount };
    }

    const lines = isJson
        ? [fs.readFileSync(fileInfo.path, "utf8")]
        : readIncrementalLines(fileInfo, cursor).lines;
    const nextOffset = fileInfo.size;

    let workspace = existing?.workspace || "";
    let title = existing?.title || "";
    let startedAt = existing?.startedAt || fileInfo.mtimeMs;
    let lastActiveAt = existing?.lastActiveAt || fileInfo.mtimeMs;
    let seq = isJson ? 0 : (Number(cursor?.last_event_id) || 0);
    const events = [];

    for (const line of lines) {
        let parsed;
        try { parsed = JSON.parse(line); } catch { continue; }
        const items = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.messages) ? [parsed, ...parsed.messages] : [parsed]);
        for (const row of items) {
            if (!row || typeof row !== "object") continue;
            const ts = parseTs(row.timestamp || row.updatedAt || row.createdAt || row.ts, fileInfo.mtimeMs);
            if (ts < startedAt) startedAt = ts;
            if (ts > lastActiveAt) lastActiveAt = ts;
            const cwd = row.cwd || row.workspace || row.projectPath;
            if (!workspace && typeof cwd === "string" && path.isAbsolute(cwd)) workspace = path.normalize(cwd);
            if (!title && typeof row.title === "string" && row.title.trim()) title = row.title.trim();

            const role = String(row.role || row.type || "").toLowerCase();
            if (role === "user" || role === "assistant" || role === "tool") {
                const rawText = typeof row.content === "string" ? row.content : textFromContentBlocks(row.content);
                if (!rawText) continue;
                const text = role === "user" ? (extractRealUserText(rawText) || rawText) : rawText;
                if (!title && role === "user" && text.trim().length >= 2) title = text.trim().slice(0, 80);
                events.push({
                    nativeMessageId: String(row.id || `zcode_${seq}`),
                    seq: seq++,
                    role,
                    eventType: role === "tool" ? "tool_result" : "message",
                    content: text,
                    files: extractFileRefs(text),
                    linkPrevious: true,
                    occurredAt: ts,
                    sourcePath: fileInfo.path,
                });
            }
        }
    }

    const project = normalizeProject(workspace);
    const depth = (events.length > 0 || existing?.captureDepth === "full_messages") ? "full_messages" : "metadata_only";
    const res = store.ingestSessionBatch({
        device,
        provider: "zcode",
        nativeSessionId: sessionId,
        project,
        workspace,
        title,
        captureDepth: depth,
        startedAt,
        lastActiveAt,
        sourcePath: fileInfo.path,
    }, events);

    store.setCursor({
        source: "zcode",
        sourcePath: fileInfo.path,
        cursorType: isJson ? "mtime_full" : "byte_offset",
        byteOffset: nextOffset,
        lastEventId: String(seq),
        lastMtimeMs: Math.trunc(fileInfo.mtimeMs),
        lastSize: fileInfo.size,
    });

    return {
        state: depth === "full_messages" ? "captured" : "metadata_only",
        captureDepth: depth,
        reason: depth === "full_messages" ? "" : "zcode_metadata_only_file",
        sessionUid: res.sessionUid,
        sourceId: sessionId,
        project,
        nativeMessages: res.totalEvents,
        capturedMessages: res.totalEvents,
    };
}

// ---------------------------------------------------------------------------
// Orchestrator: Run Incremental Lossless Ingestion + Reconciliation across All 9 Tools
// ---------------------------------------------------------------------------
async function ingestAllRawSources({
    store,
    home = homedir(),
    env = process.env,
    customPaths = {},
    device = hostname(),
    maxFilesPerPass = 0, // 0 = unbounded backfill; >0 throttles per-pass and marks remainder `pending`
    maxEventsPerPass = 5000,
    sources = null, // null = all 9 tools
} = {}) {
    const enabled = new Set(Array.isArray(sources) && sources.length ? sources.map(s => s.toLowerCase()) : [
        "codex", "claude", "hermes", "dsh", "orca", "antigravity", "workbuddy", "t3code", "zcode",
    ]);
    const startedAt = Date.now();
    const orcaMeta = await loadOrcaMetaIndex(home, env, customPaths.orca);
    const orcaMetaMap = orcaMeta.nativeMetaMap;

    const runFileBatches = (sourceName, files, ingestFn) => {
        const items = [];
        const cap = maxFilesPerPass > 0 ? maxFilesPerPass : files.length;
        for (let i = 0; i < files.length; i++) {
            const f = files[i];
            if (i >= cap) {
                items.push({
                    source: sourceName,
                    sourceId: path.basename(f.path),
                    sourcePath: f.path,
                    state: "pending",
                    captureDepth: "unknown",
                    reason: "batch_limit_deferred",
                });
                continue;
            }
            try {
                const res = ingestFn(f);
                items.push({ source: sourceName, sourcePath: f.path, ...res });
            } catch (err) {
                items.push({
                    source: sourceName,
                    sourceId: path.basename(f.path),
                    sourcePath: f.path,
                    state: "failed",
                    captureDepth: "unknown",
                    reason: err?.message || `${sourceName}_parse_error`,
                });
            }
        }
        store.recordReconciliationItems(items, { replaceForSource: sourceName, device });
        return items;
    };

    // 1. Codex
    if (enabled.has("codex")) {
        const codexDir = customPaths.codex || path.join(env.CODEX_HOME || path.join(home, ".codex"), "sessions");
        const rawFiles = discoverAllFiles(codexDir, name => /^rollout-.*\.jsonl(?:\.zst)?$/.test(name), { maxDepth: 5 });
        const dedup = new Map();
        for (const f of rawFiles) {
            const key = f.path.replace(/\.zst$/i, "");
            const prev = dedup.get(key);
            if (!prev || (/\.zst$/i.test(prev.path) && !/\.zst$/i.test(f.path))) dedup.set(key, f);
        }
        runFileBatches("codex", [...dedup.values()], f => ingestCodexFile(f, store, { device, orcaMetaMap }));
    }

    // 2. Claude Code
    if (enabled.has("claude")) {
        const claudeDir = customPaths.claude || path.join(home, ".claude", "projects");
        const files = discoverAllFiles(claudeDir, name => name.endsWith(".jsonl"), { maxDepth: 5 });
        runFileBatches("claude", files, f => ingestClaudeFile(f, store, { device, orcaMetaMap }));
    }

    // 3. Antigravity
    if (enabled.has("antigravity")) {
        const t3Map = await loadT3AntigravityWorkspaceMap(home, env, customPaths.t3code);
        const metaMap = new Map(t3Map);
        for (const [id, m] of orcaMetaMap.entries()) metaMap.set(id, m);
        const agRoots = [
            customPaths.antigravity,
            path.join(home, ".t3", "userdata", "providers", "antigravity"),
            ...orcaMeta.orcaDirs.map(d => path.join(d, "agy-sessions")),
            path.join(home, ".gemini", "antigravity", "brain"),
        ].filter((p, idx, arr) => p && fs.existsSync(p) && arr.indexOf(p) === idx);
        const files = [];
        for (const r of agRoots) files.push(...discoverAllFiles(r, name => name === "transcript.jsonl", { maxDepth: 7 }));
        runFileBatches("antigravity", files, f => ingestAntigravityFile(f, store, { device, metaMap }));
    }

    // 4. Hermes
    if (enabled.has("hermes")) {
        const items = await ingestHermesDatabases(home, env, customPaths.hermes, store, { device, maxEventsPerPass });
        store.recordReconciliationItems(items, { replaceForSource: "hermes", device });
    }

    // 5. DSH
    if (enabled.has("dsh")) {
        const dshRoots = [
            customPaths.dsh,
            env.DSH_HOME && path.join(env.DSH_HOME, "sessions"),
            path.join(home, "Library/Application Support/@deepseek-ai/dsh-desktop/harness/sessions"),
            path.join(home, ".dsh", "sessions"),
        ].filter((p, idx, arr) => p && fs.existsSync(p) && arr.indexOf(p) === idx);
        const files = [];
        for (const r of dshRoots) files.push(...discoverAllFiles(r, name => /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/.test(name), { maxDepth: 5 }));
        runFileBatches("dsh", files, f => ingestDshFile(f, store, { device }));
    }

    // 6. Orca (runs after Codex/Claude/Antigravity so native IDs merge provenance cleanly)
    if (enabled.has("orca")) {
        const items = await ingestOrcaDatabases(home, env, customPaths.orca, store, { device, orcaMeta, maxEventsPerPass });
        store.recordReconciliationItems(items, { replaceForSource: "orca", device });
    }

    // 7. WorkBuddy
    if (enabled.has("workbuddy")) {
        const items = await ingestWorkBuddyDatabases(home, env, customPaths.workbuddy, store, { device });
        store.recordReconciliationItems(items, { replaceForSource: "workbuddy", device });
    }

    // 8. T3 Code
    if (enabled.has("t3code")) {
        const items = await ingestT3CodeDatabases(home, env, customPaths.t3code, store, { device });
        store.recordReconciliationItems(items, { replaceForSource: "t3code", device });
    }

    // 9. ZCode
    if (enabled.has("zcode")) {
        const zcodeRoots = [
            customPaths.zcode,
            env.ZCODE_HOME,
            path.join(home, ".zcode", "sessions"),
            path.join(home, ".zcode", "projects"),
            path.join(home, "Library/Application Support/ZCode/sessions"),
        ].filter((p, idx, arr) => p && fs.existsSync(p) && arr.indexOf(p) === idx);
        const files = [];
        for (const r of zcodeRoots) files.push(...discoverAllFiles(r, name => /\.(?:jsonl|json)$/i.test(name), { maxDepth: 5 }));
        runFileBatches("zcode", files, f => ingestZCodeFile(f, store, { device }));
    }

    return {
        ok: true,
        device,
        durationMs: Date.now() - startedAt,
        stats: store.getStats(),
        reconciliation: store.getReconciliationSummary({ device }),
    };
}

module.exports = {
    discoverAllFiles,
    readIncrementalLines,
    ingestCodexFile,
    ingestClaudeFile,
    ingestHermesDatabases,
    ingestDshFile,
    ingestOrcaDatabases,
    ingestAntigravityFile,
    ingestWorkBuddyDatabases,
    ingestT3CodeDatabases,
    ingestZCodeFile,
    ingestAllRawSources,
};
