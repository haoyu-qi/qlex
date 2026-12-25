"use strict";

/**
 * QLEX Lossless Raw Conversation Layer & Reconciliation Store (`raw/conversations.sqlite`)
 *
 * Core principle:
 *  - Capture performs NO semantic truncation (only secret scrubbing).
 *  - Consolidation extracts conclusions/tasks/lessons from raw history with full provenance.
 *  - Recall filters on demand and can always trace back to the verbatim raw session/event.
 *
 * Features:
 *  - Zero-dependency `node:sqlite` (WAL, synchronous=FULL, busy_timeout=15000, mode 0600)
 *  - Byte-offset & event-ID incremental cursors (batch-throttled, unbounded history retention)
 *  - Stable deduplication key: (device, provider, profile, native_session_id, native_message_id, event_type)
 *    with multi-source provenance merge (e.g. Orca frontend + Codex native log)
 *  - Preserves short turns ("可以", "不做了") linked via `parent_event_id`, code blocks, tool calls/results,
 *    and cancelled turns (local history only, never auto-promoted to long-term memory)
 *  - Per-device, per-tool reconciliation: discovered / captured (full_messages) / metadata_only / pending / failed / excluded / unknown / unrecoverable
 *  - Event-ID acknowledged cross-device sync (private raw logs stay local_only unless explicitly authorized)
 */

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { hostname } = require("node:os");

const SECRET_RE = /(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|Bearer\s+[A-Za-z0-9._-]{16,}|(?:password|passwd|api[_-]?key|access[_-]?token|secret[_-]?key)\s*[:=]\s*["']?[^\s"',;]{6,}["']?)/gi;

function scrubSecrets(text) {
    if (typeof text !== "string") return "";
    return text.replace(SECRET_RE, "[REDACTED]");
}

function extractCodeBlocks(text) {
    if (typeof text !== "string" || !text.includes("```")) return [];
    const blocks = [];
    const re = /```([a-zA-Z0-9_+-]*)\r?\n([\s\S]*?)```/g;
    let m;
    while ((m = re.exec(text)) !== null) {
        blocks.push({
            lang: (m[1] || "").trim().toLowerCase(),
            code: scrubSecrets(m[2]),
        });
    }
    return blocks;
}

function sha256(parts) {
    return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function makeSessionUid({ device, provider, profile = "default", nativeSessionId }) {
    return `raws_${sha256([
        String(device || "").trim(),
        String(provider || "").trim().toLowerCase(),
        String(profile || "default").trim(),
        String(nativeSessionId || "").trim(),
    ]).slice(0, 32)}`;
}

function makeEventId({ device, provider, profile = "default", nativeSessionId, nativeMessageId, eventType = "message" }) {
    return `rawe_${sha256([
        String(device || "").trim(),
        String(provider || "").trim().toLowerCase(),
        String(profile || "default").trim(),
        String(nativeSessionId || "").trim(),
        String(nativeMessageId || "").trim(),
        String(eventType || "message").trim().toLowerCase(),
    ]).slice(0, 32)}`;
}

function openRawDb(dbPath) {
    let DatabaseSync;
    try {
        ({ DatabaseSync } = require("node:sqlite"));
    } catch {
        throw new Error("QLEX 原始会话库需要支持 node:sqlite 的 Node.js 22.13+ 或 24+");
    }
    fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
    fs.closeSync(fs.openSync(dbPath, "a", 0o600));
    const db = new DatabaseSync(dbPath);
    db.exec(`
        PRAGMA journal_mode=WAL;
        PRAGMA busy_timeout=15000;
        PRAGMA synchronous=FULL;
        PRAGMA secure_delete=ON;
        PRAGMA foreign_keys=ON;

        CREATE TABLE IF NOT EXISTS ingest_cursors (
            source TEXT NOT NULL,
            source_path TEXT PRIMARY KEY,
            cursor_type TEXT NOT NULL DEFAULT 'byte_offset',
            byte_offset INTEGER NOT NULL DEFAULT 0,
            last_event_id TEXT NOT NULL DEFAULT '',
            last_mtime_ms INTEGER NOT NULL DEFAULT 0,
            last_size INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS raw_sessions (
            session_uid TEXT PRIMARY KEY,
            device TEXT NOT NULL,
            provider TEXT NOT NULL,
            profile TEXT NOT NULL DEFAULT 'default',
            native_session_id TEXT NOT NULL,
            frontend TEXT NOT NULL DEFAULT '',
            project TEXT NOT NULL DEFAULT '',
            workspace TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL DEFAULT '',
            capture_depth TEXT NOT NULL DEFAULT 'full_messages',
            status TEXT NOT NULL DEFAULT 'active',
            started_at INTEGER NOT NULL DEFAULT 0,
            last_active_at INTEGER NOT NULL DEFAULT 0,
            message_count INTEGER NOT NULL DEFAULT 0,
            source_path TEXT NOT NULL DEFAULT '',
            source_missing INTEGER NOT NULL DEFAULT 0,
            sync_state TEXT NOT NULL DEFAULT 'local_only',
            acked_at INTEGER,
            updated_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_raw_sessions_provider ON raw_sessions(provider, last_active_at DESC);
        CREATE INDEX IF NOT EXISTS idx_raw_sessions_project ON raw_sessions(project, last_active_at DESC);
        CREATE INDEX IF NOT EXISTS idx_raw_sessions_native ON raw_sessions(provider, native_session_id);

        CREATE TABLE IF NOT EXISTS raw_events (
            event_id TEXT PRIMARY KEY,
            session_uid TEXT NOT NULL,
            device TEXT NOT NULL,
            provider TEXT NOT NULL,
            profile TEXT NOT NULL DEFAULT 'default',
            native_session_id TEXT NOT NULL,
            native_message_id TEXT NOT NULL,
            seq INTEGER NOT NULL DEFAULT 0,
            role TEXT NOT NULL DEFAULT 'user',
            event_type TEXT NOT NULL DEFAULT 'message',
            content TEXT NOT NULL DEFAULT '',
            content_redacted INTEGER NOT NULL DEFAULT 0,
            code_blocks_json TEXT NOT NULL DEFAULT '[]',
            tool_name TEXT NOT NULL DEFAULT '',
            tool_input TEXT NOT NULL DEFAULT '',
            tool_output TEXT NOT NULL DEFAULT '',
            tool_status TEXT NOT NULL DEFAULT '',
            files_json TEXT NOT NULL DEFAULT '[]',
            parent_event_id TEXT NOT NULL DEFAULT '',
            turn_status TEXT NOT NULL DEFAULT 'succeeded',
            frontend TEXT NOT NULL DEFAULT '',
            project TEXT NOT NULL DEFAULT '',
            occurred_at INTEGER NOT NULL DEFAULT 0,
            captured_at INTEGER NOT NULL DEFAULT 0,
            capture_origin TEXT NOT NULL DEFAULT 'collector',
            sync_eligible INTEGER NOT NULL DEFAULT 0,
            center_acked_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_raw_events_session ON raw_events(session_uid, seq ASC, occurred_at ASC);
        CREATE INDEX IF NOT EXISTS idx_raw_events_project ON raw_events(project, occurred_at DESC);
        CREATE INDEX IF NOT EXISTS idx_raw_events_sync ON raw_events(sync_eligible, center_acked_at);

        CREATE TABLE IF NOT EXISTS raw_event_sources (
            event_id TEXT NOT NULL,
            frontend TEXT NOT NULL DEFAULT '',
            source_path TEXT NOT NULL DEFAULT '',
            capture_origin TEXT NOT NULL DEFAULT 'collector',
            seen_at INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (event_id, frontend, source_path)
        );

        CREATE TABLE IF NOT EXISTS reconciliation_items (
            item_key TEXT PRIMARY KEY,
            device TEXT NOT NULL,
            source TEXT NOT NULL,
            source_id TEXT NOT NULL,
            source_path TEXT NOT NULL DEFAULT '',
            state TEXT NOT NULL,
            capture_depth TEXT NOT NULL DEFAULT 'unknown',
            reason TEXT NOT NULL DEFAULT '',
            native_messages INTEGER NOT NULL DEFAULT 0,
            captured_messages INTEGER NOT NULL DEFAULT 0,
            session_uid TEXT NOT NULL DEFAULT '',
            project TEXT NOT NULL DEFAULT '',
            checked_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_reconcile_source ON reconciliation_items(device, source, state);

        CREATE TABLE IF NOT EXISTS migration_state (
            key TEXT PRIMARY KEY,
            value_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL DEFAULT 0
        );
    `);
    return db;
}

function runTx(db, work) {
    db.exec("BEGIN IMMEDIATE");
    try {
        const res = work(db);
        if (res?.then) throw new Error("raw-conversation-store 事务不能包含异步调用");
        db.exec("COMMIT");
        return res;
    } catch (err) {
        try { db.exec("ROLLBACK"); } catch { /* ignore */ }
        throw err;
    }
}

function createRawConversationStore({ getArchiveDir, getDeviceName = () => hostname() }) {
    function dbPath() {
        return path.join(getArchiveDir(), "raw", "conversations.sqlite");
    }

    function withDb(work, { tx = false } = {}) {
        const db = openRawDb(dbPath());
        try {
            return tx ? runTx(db, work) : work(db);
        } finally {
            db.close();
        }
    }

    function getCursor(sourcePath) {
        if (!sourcePath || !fs.existsSync(dbPath())) return null;
        return withDb(db => db.prepare("SELECT * FROM ingest_cursors WHERE source_path=?").get(String(sourcePath)) || null);
    }

    function setCursor({ source, sourcePath, cursorType = "byte_offset", byteOffset = 0, lastEventId = "", lastMtimeMs = 0, lastSize = 0 }) {
        return withDb(db => {
            db.prepare(`
                INSERT INTO ingest_cursors(source, source_path, cursor_type, byte_offset, last_event_id, last_mtime_ms, last_size, updated_at)
                VALUES(?,?,?,?,?,?,?,?)
                ON CONFLICT(source_path) DO UPDATE SET
                    source=excluded.source,
                    cursor_type=excluded.cursor_type,
                    byte_offset=excluded.byte_offset,
                    last_event_id=excluded.last_event_id,
                    last_mtime_ms=excluded.last_mtime_ms,
                    last_size=excluded.last_size,
                    updated_at=excluded.updated_at
            `).run(
                String(source || ""),
                String(sourcePath || ""),
                String(cursorType || "byte_offset"),
                Math.max(0, Number(byteOffset) || 0),
                String(lastEventId || ""),
                Math.max(0, Number(lastMtimeMs) || 0),
                Math.max(0, Number(lastSize) || 0),
                Date.now()
            );
            return true;
        }, { tx: true });
    }

    /**
     * Ingest a session and its full, untruncated events transactionally.
     * - Deduplicates by stable event_id (device, provider, profile, native_session_id, native_message_id, event_type).
     * - Merges provenance (Orca frontend + native provider) into raw_event_sources.
     * - Never drops short user turns or code blocks; only scrubs credentials.
     * - Cancelled turns stay local_only (sync_eligible=0) and do not auto-promote.
     */
    function ingestSessionBatch(sessionInput, eventsInput = []) {
        const device = String(sessionInput?.device || getDeviceName() || "local").trim();
        const provider = String(sessionInput?.provider || sessionInput?.source || "unknown").trim().toLowerCase();
        const profile = String(sessionInput?.profile || "default").trim() || "default";
        const nativeSessionId = String(sessionInput?.nativeSessionId || sessionInput?.sessionId || "").trim();
        if (!nativeSessionId) throw new Error("ingestSessionBatch 需要 nativeSessionId");

        const sessionUid = sessionInput.sessionUid || makeSessionUid({ device, provider, profile, nativeSessionId });
        const frontend = String(sessionInput?.frontend || "").trim().toLowerCase();
        const project = String(sessionInput?.project || "").trim();
        const workspace = String(sessionInput?.workspace || "").trim();
        const title = scrubSecrets(String(sessionInput?.title || "")).trim();
        const captureDepth = ["full_messages", "metadata_only", "partial"].includes(sessionInput?.captureDepth)
            ? sessionInput.captureDepth
            : "full_messages";
        const sourcePath = String(sessionInput?.sourcePath || "").trim();
        const now = Date.now();

        return withDb(db => {
            const existingSess = db.prepare("SELECT * FROM raw_sessions WHERE session_uid=?").get(sessionUid);
            const startedAt = Number(sessionInput?.startedAt) || existingSess?.started_at || now;
            const lastActiveAt = Math.max(Number(sessionInput?.lastActiveAt) || 0, existingSess?.last_active_at || 0, startedAt);
            // Upgrade capture_depth from metadata_only -> full_messages if full messages arrive, never downgrade
            const mergedDepth = existingSess?.capture_depth === "full_messages" || captureDepth === "full_messages"
                ? "full_messages"
                : (existingSess?.capture_depth === "partial" || captureDepth === "partial" ? "partial" : captureDepth);
            const mergedFrontend = frontend || existingSess?.frontend || "";
            const mergedProject = project || existingSess?.project || "";
            const mergedWorkspace = workspace || existingSess?.workspace || "";
            const mergedTitle = title || existingSess?.title || "";
            const mergedPath = sourcePath || existingSess?.source_path || "";

            db.prepare(`
                INSERT INTO raw_sessions(
                    session_uid, device, provider, profile, native_session_id, frontend, project, workspace,
                    title, capture_depth, status, started_at, last_active_at, message_count, source_path,
                    source_missing, sync_state, acked_at, updated_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(session_uid) DO UPDATE SET
                    frontend=CASE WHEN excluded.frontend != '' THEN excluded.frontend ELSE raw_sessions.frontend END,
                    project=CASE WHEN excluded.project != '' THEN excluded.project ELSE raw_sessions.project END,
                    workspace=CASE WHEN excluded.workspace != '' THEN excluded.workspace ELSE raw_sessions.workspace END,
                    title=CASE WHEN excluded.title != '' THEN excluded.title ELSE raw_sessions.title END,
                    capture_depth=?,
                    started_at=MIN(CASE WHEN raw_sessions.started_at > 0 THEN raw_sessions.started_at ELSE excluded.started_at END, excluded.started_at),
                    last_active_at=MAX(raw_sessions.last_active_at, excluded.last_active_at),
                    source_path=CASE WHEN excluded.source_path != '' THEN excluded.source_path ELSE raw_sessions.source_path END,
                    source_missing=0,
                    updated_at=excluded.updated_at
            `).run(
                sessionUid, device, provider, profile, nativeSessionId, mergedFrontend, mergedProject, mergedWorkspace,
                mergedTitle, mergedDepth, String(sessionInput?.status || "active"), startedAt, lastActiveAt,
                existingSess?.message_count || 0, mergedPath, 0,
                sessionInput?.syncEligible ? "pending" : (existingSess?.sync_state || "local_only"),
                existingSess?.acked_at || null, now,
                mergedDepth
            );

            const insertEvent = db.prepare(`
                INSERT OR IGNORE INTO raw_events(
                    event_id, session_uid, device, provider, profile, native_session_id, native_message_id,
                    seq, role, event_type, content, content_redacted, code_blocks_json,
                    tool_name, tool_input, tool_output, tool_status, files_json,
                    parent_event_id, turn_status, frontend, project, occurred_at, captured_at,
                    capture_origin, sync_eligible, center_acked_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            `);
            const insertProvenance = db.prepare(`
                INSERT OR IGNORE INTO raw_event_sources(event_id, frontend, source_path, capture_origin, seen_at)
                VALUES(?,?,?,?,?)
            `);
            const updateFrontendIfEmpty = db.prepare(`
                UPDATE raw_events SET frontend=CASE WHEN frontend='' THEN ? ELSE frontend END WHERE event_id=?
            `);

            let inserted = 0;
            let mergedDuplicates = 0;
            const eventIds = [];
            let lastEventId = "";

            for (let i = 0; i < (eventsInput || []).length; i++) {
                const ev = eventsInput[i];
                if (!ev) continue;
                const eventType = String(ev.eventType || "message").trim().toLowerCase();
                const nativeMessageId = String(ev.nativeMessageId || ev.messageId || `seq_${ev.seq ?? i}`).trim();
                const eventId = ev.eventId || makeEventId({
                    device, provider, profile, nativeSessionId, nativeMessageId, eventType,
                });
                const rawContent = String(ev.content ?? "");
                const cleanContent = scrubSecrets(rawContent);
                const contentRedacted = cleanContent !== rawContent ? 1 : 0;
                const codeBlocks = Array.isArray(ev.codeBlocks) ? ev.codeBlocks : extractCodeBlocks(cleanContent);
                const toolInput = scrubSecrets(typeof ev.toolInput === "string" ? ev.toolInput : (ev.toolInput ? JSON.stringify(ev.toolInput) : ""));
                const toolOutput = scrubSecrets(typeof ev.toolOutput === "string" ? ev.toolOutput : (ev.toolOutput ? JSON.stringify(ev.toolOutput) : ""));
                const files = [...new Set((Array.isArray(ev.files) ? ev.files : []).map(x => String(x || "").trim()).filter(Boolean))];
                const turnStatus = ["succeeded", "failed", "cancelled", "retried"].includes(ev.turnStatus)
                    ? ev.turnStatus
                    : "succeeded";
                // Private raw data defaults to local_only; cancelled turns NEVER auto-sync
                const syncEligible = turnStatus === "cancelled" ? 0 : (ev.syncEligible ? 1 : 0);
                const evFrontend = String(ev.frontend || frontend || "").trim().toLowerCase();
                const evProject = String(ev.project || mergedProject || "").trim();
                const parentId = ev.parentEventId
                    ? String(ev.parentEventId)
                    : (ev.parentNativeMessageId
                        ? makeEventId({ device, provider, profile, nativeSessionId, nativeMessageId: ev.parentNativeMessageId, eventType: "message" })
                        : (ev.linkPrevious && lastEventId ? lastEventId : ""));
                const occurredAt = Number(ev.occurredAt) || lastActiveAt || now;
                const captureOrigin = String(ev.captureOrigin || sessionInput?.captureOrigin || "collector").trim();

                const res = insertEvent.run(
                    eventId, sessionUid, device, provider, profile, nativeSessionId, nativeMessageId,
                    Number.isFinite(Number(ev.seq)) ? Number(ev.seq) : i,
                    String(ev.role || "user").trim().toLowerCase(),
                    eventType,
                    cleanContent,
                    contentRedacted,
                    JSON.stringify(codeBlocks),
                    String(ev.toolName || "").trim(),
                    toolInput,
                    toolOutput,
                    String(ev.toolStatus || "").trim(),
                    JSON.stringify(files),
                    parentId,
                    turnStatus,
                    evFrontend,
                    evProject,
                    occurredAt,
                    now,
                    captureOrigin,
                    syncEligible,
                    ev.centerAckedAt || null
                );

                insertProvenance.run(eventId, evFrontend || provider, String(ev.sourcePath || mergedPath || ""), captureOrigin, now);
                if (res.changes > 0) {
                    inserted++;
                } else {
                    mergedDuplicates++;
                    if (evFrontend) updateFrontendIfEmpty.run(evFrontend, eventId);
                }
                eventIds.push(eventId);
                if (eventType === "message") lastEventId = eventId;
            }

            // Refresh accurate session message_count and timestamps from persisted rows
            const agg = db.prepare(`
                SELECT COUNT(*) AS cnt, MIN(occurred_at) AS min_ts, MAX(occurred_at) AS max_ts
                FROM raw_events WHERE session_uid=?
            `).get(sessionUid);
            if (agg) {
                db.prepare(`
                    UPDATE raw_sessions
                    SET message_count=?,
                        started_at=CASE WHEN ? > 0 AND (started_at = 0 OR ? < started_at) THEN ? ELSE started_at END,
                        last_active_at=CASE WHEN ? > last_active_at THEN ? ELSE last_active_at END,
                        updated_at=?
                    WHERE session_uid=?
                `).run(agg.cnt || 0, agg.min_ts || 0, agg.min_ts || 0, agg.min_ts || 0, agg.max_ts || 0, agg.max_ts || 0, now, sessionUid);
            }

            return {
                sessionUid,
                uri: `qlex://raw/sessions/${sessionUid}`,
                inserted,
                mergedDuplicates,
                totalEvents: agg?.cnt || 0,
                eventIds,
            };
        }, { tx: true });
    }

    /**
     * Record per-tool reconciliation status items (discovered / captured / metadata_only / pending / failed / excluded / unknown / unrecoverable).
     */
    function recordReconciliationItems(items = [], { replaceForSource = null, device = getDeviceName() } = {}) {
        const cleanDevice = String(device || "local").trim();
        const now = Date.now();
        return withDb(db => {
            if (replaceForSource) {
                db.prepare("DELETE FROM reconciliation_items WHERE device=? AND source=?").run(cleanDevice, String(replaceForSource));
            }
            const stmt = db.prepare(`
                INSERT INTO reconciliation_items(
                    item_key, device, source, source_id, source_path, state, capture_depth,
                    reason, native_messages, captured_messages, session_uid, project, checked_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(item_key) DO UPDATE SET
                    source_path=excluded.source_path,
                    state=excluded.state,
                    capture_depth=excluded.capture_depth,
                    reason=excluded.reason,
                    native_messages=excluded.native_messages,
                    captured_messages=excluded.captured_messages,
                    session_uid=excluded.session_uid,
                    project=excluded.project,
                    checked_at=excluded.checked_at
            `);
            for (const it of items || []) {
                const src = String(it.source || "").trim().toLowerCase();
                const sid = String(it.sourceId || it.sessionId || it.sourcePath || randomUUID()).trim();
                const key = `${cleanDevice}:${src}:${sid}`;
                stmt.run(
                    key,
                    cleanDevice,
                    src,
                    sid,
                    String(it.sourcePath || ""),
                    String(it.state || "unknown"),
                    String(it.captureDepth || "unknown"),
                    String(it.reason || ""),
                    Number(it.nativeMessages) || 0,
                    Number(it.capturedMessages) || 0,
                    String(it.sessionUid || ""),
                    String(it.project || ""),
                    now
                );
            }
            return { recorded: (items || []).length, checkedAt: now };
        }, { tx: true });
    }

    /**
     * Produce per-device, per-tool reconciliation summary:
     * Native discovered / Full captured / Metadata-only / Pending / Failed / Excluded / Unknown / Unrecoverable.
     * Never misclassifies metadata_only or directory detection as full capture!
     */
    function getReconciliationSummary({ device = "", source = "" } = {}) {
        if (!fs.existsSync(dbPath())) {
            return { generatedAt: Date.now(), devices: [], totals: { discovered: 0, captured: 0, metadataOnly: 0, pending: 0, failed: 0, excluded: 0, unknown: 0, unrecoverable: 0 }, items: [] };
        }
        return withDb(db => {
            const clauses = [];
            const params = [];
            if (device) { clauses.push("device=?"); params.push(device); }
            if (source) { clauses.push("source=?"); params.push(source.toLowerCase()); }
            const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
            const rows = db.prepare(`SELECT * FROM reconciliation_items ${where} ORDER BY checked_at DESC`).all(...params);

            const byDevTool = new Map();
            const totals = { discovered: 0, captured: 0, metadataOnly: 0, pending: 0, failed: 0, excluded: 0, unknown: 0, unrecoverable: 0 };

            for (const r of rows) {
                const key = `${r.device}::${r.source}`;
                let bucket = byDevTool.get(key);
                if (!bucket) {
                    bucket = {
                        device: r.device,
                        source: r.source,
                        discovered: 0,
                        captured: 0,
                        metadataOnly: 0,
                        pending: 0,
                        failed: 0,
                        excluded: 0,
                        unknown: 0,
                        unrecoverable: 0,
                        nativeMessages: 0,
                        capturedMessages: 0,
                        missingReasons: {},
                        lastCheckedAt: 0,
                    };
                    byDevTool.set(key, bucket);
                }
                bucket.discovered++;
                totals.discovered++;
                bucket.nativeMessages += r.native_messages || 0;
                bucket.capturedMessages += r.captured_messages || 0;
                bucket.lastCheckedAt = Math.max(bucket.lastCheckedAt, r.checked_at || 0);

                if (r.state === "captured" && r.capture_depth === "full_messages") {
                    bucket.captured++;
                    totals.captured++;
                } else if (r.state === "metadata_only" || (r.state === "captured" && r.capture_depth === "metadata_only")) {
                    bucket.metadataOnly++;
                    totals.metadataOnly++;
                } else if (r.state === "pending") {
                    bucket.pending++;
                    totals.pending++;
                } else if (r.state === "failed") {
                    bucket.failed++;
                    totals.failed++;
                } else if (r.state === "excluded") {
                    bucket.excluded++;
                    totals.excluded++;
                } else if (r.state === "unrecoverable") {
                    bucket.unrecoverable++;
                    totals.unrecoverable++;
                } else {
                    bucket.unknown++;
                    totals.unknown++;
                }

                if (r.reason && r.state !== "captured") {
                    bucket.missingReasons[r.reason] = (bucket.missingReasons[r.reason] || 0) + 1;
                }
            }

            return {
                generatedAt: Date.now(),
                totals,
                byTool: [...byDevTool.values()].sort((a, b) => a.device.localeCompare(b.device) || a.source.localeCompare(b.source)),
                items: rows.map(r => ({
                    device: r.device,
                    source: r.source,
                    sourceId: r.source_id,
                    sourcePath: r.source_path,
                    state: r.state,
                    captureDepth: r.capture_depth,
                    reason: r.reason,
                    nativeMessages: r.native_messages,
                    capturedMessages: r.captured_messages,
                    sessionUid: r.session_uid || null,
                    project: r.project || "",
                    checkedAt: r.checked_at,
                })),
            };
        });
    }

    function listSessions({ project = "", provider = "", captureDepth = "", limit = 100, offset = 0 } = {}) {
        if (!fs.existsSync(dbPath())) return { total: 0, sessions: [] };
        return withDb(db => {
            const clauses = [];
            const params = [];
            if (project) { clauses.push("LOWER(project)=LOWER(?)"); params.push(String(project).trim()); }
            if (provider) { clauses.push("LOWER(provider)=LOWER(?)"); params.push(String(provider).trim()); }
            if (captureDepth) { clauses.push("capture_depth=?"); params.push(String(captureDepth).trim()); }
            const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
            const total = db.prepare(`SELECT COUNT(*) AS c FROM raw_sessions ${where}`).get(...params)?.c || 0;
            const rows = db.prepare(`
                SELECT * FROM raw_sessions ${where}
                ORDER BY last_active_at DESC
                LIMIT ? OFFSET ?
            `).all(...params, Math.max(1, Number(limit) || 100), Math.max(0, Number(offset) || 0));
            return {
                total,
                sessions: rows.map(r => ({
                    sessionUid: r.session_uid,
                    uri: `qlex://raw/sessions/${r.session_uid}`,
                    device: r.device,
                    provider: r.provider,
                    profile: r.profile,
                    nativeSessionId: r.native_session_id,
                    frontend: r.frontend || null,
                    project: r.project || "",
                    workspace: r.workspace || "",
                    title: r.title || "",
                    captureDepth: r.capture_depth,
                    status: r.status,
                    startedAt: r.started_at,
                    lastActiveAt: r.last_active_at,
                    messageCount: r.message_count,
                    sourcePath: r.source_path || "",
                    sourceMissing: Boolean(r.source_missing),
                    syncState: r.sync_state,
                    ackedAt: r.acked_at || null,
                })),
            };
        });
    }

    /**
     * Drill down into a single raw session with verbatim events, code blocks, tool calls/results, and merged sources.
     * Enforces strict project isolation when `project` is provided.
     */
    function inspectSession(sessionUidOrNativeId, { project = "", includeCancelled = true } = {}) {
        if (!fs.existsSync(dbPath())) return null;
        return withDb(db => {
            const key = String(sessionUidOrNativeId || "").replace(/^qlex:\/\/raw\/sessions\//i, "").trim();
            const sess = db.prepare("SELECT * FROM raw_sessions WHERE session_uid=? OR native_session_id=? LIMIT 1").get(key, key);
            if (!sess) return null;
            if (project && (sess.project || "").toLowerCase() !== String(project).trim().toLowerCase()) {
                return null;
            }
            const evQuery = includeCancelled
                ? "SELECT * FROM raw_events WHERE session_uid=? ORDER BY seq ASC, occurred_at ASC"
                : "SELECT * FROM raw_events WHERE session_uid=? AND turn_status != 'cancelled' ORDER BY seq ASC, occurred_at ASC";
            const evRows = db.prepare(evQuery).all(sess.session_uid);
            const srcStmt = db.prepare("SELECT frontend, source_path, capture_origin, seen_at FROM raw_event_sources WHERE event_id=?");

            const events = evRows.map(e => ({
                eventId: e.event_id,
                uri: `qlex://raw/events/${e.event_id}`,
                seq: e.seq,
                nativeMessageId: e.native_message_id,
                role: e.role,
                eventType: e.event_type,
                content: e.content,
                contentRedacted: Boolean(e.content_redacted),
                codeBlocks: JSON.parse(e.code_blocks_json || "[]"),
                toolName: e.tool_name || null,
                toolInput: e.tool_input || null,
                toolOutput: e.tool_output || null,
                toolStatus: e.tool_status || null,
                files: JSON.parse(e.files_json || "[]"),
                parentEventId: e.parent_event_id || null,
                turnStatus: e.turn_status,
                frontend: e.frontend || null,
                project: e.project || "",
                occurredAt: e.occurred_at,
                capturedAt: e.captured_at,
                captureOrigin: e.capture_origin,
                syncEligible: Boolean(e.sync_eligible),
                centerAckedAt: e.center_acked_at || null,
                sources: srcStmt.all(e.event_id),
            }));

            return {
                sessionUid: sess.session_uid,
                uri: `qlex://raw/sessions/${sess.session_uid}`,
                device: sess.device,
                provider: sess.provider,
                profile: sess.profile,
                nativeSessionId: sess.native_session_id,
                frontend: sess.frontend || null,
                project: sess.project || "",
                workspace: sess.workspace || "",
                title: sess.title || "",
                captureDepth: sess.capture_depth,
                status: sess.status,
                startedAt: sess.started_at,
                lastActiveAt: sess.last_active_at,
                messageCount: events.length,
                sourcePath: sess.source_path || "",
                sourceMissing: Boolean(sess.source_missing),
                syncState: sess.sync_state,
                events,
            };
        });
    }

    function getEventById(eventId, { project = "" } = {}) {
        if (!fs.existsSync(dbPath())) return null;
        return withDb(db => {
            const cleanId = String(eventId || "").replace(/^qlex:\/\/raw\/events\//i, "").trim();
            const e = db.prepare("SELECT * FROM raw_events WHERE event_id=?").get(cleanId);
            if (!e) return null;
            if (project && (e.project || "").toLowerCase() !== String(project).trim().toLowerCase()) return null;
            const sources = db.prepare("SELECT frontend, source_path, capture_origin, seen_at FROM raw_event_sources WHERE event_id=?").all(e.event_id);
            return {
                eventId: e.event_id,
                uri: `qlex://raw/events/${e.event_id}`,
                sessionUid: e.session_uid,
                sessionUri: `qlex://raw/sessions/${e.session_uid}`,
                provider: e.provider,
                profile: e.profile,
                nativeSessionId: e.native_session_id,
                nativeMessageId: e.native_message_id,
                role: e.role,
                eventType: e.event_type,
                content: e.content,
                codeBlocks: JSON.parse(e.code_blocks_json || "[]"),
                toolName: e.tool_name || null,
                toolInput: e.tool_input || null,
                toolOutput: e.tool_output || null,
                toolStatus: e.tool_status || null,
                files: JSON.parse(e.files_json || "[]"),
                parentEventId: e.parent_event_id || null,
                turnStatus: e.turn_status,
                frontend: e.frontend || null,
                project: e.project || "",
                occurredAt: e.occurred_at,
                sources,
            };
        });
    }

    /**
     * Mark specific session or project events as authorized for cross-device sync (private by default).
     */
    function authorizeSyncForSession(sessionUid, { authorized = true } = {}) {
        return withDb(db => {
            const flag = authorized ? 1 : 0;
            db.prepare("UPDATE raw_events SET sync_eligible=? WHERE session_uid=? AND turn_status != 'cancelled'").run(flag, sessionUid);
            db.prepare("UPDATE raw_sessions SET sync_state=? WHERE session_uid=? AND sync_state != 'acked'").run(authorized ? "pending" : "local_only", sessionUid);
            return { sessionUid, authorized };
        }, { tx: true });
    }

    /**
     * P2 Cross-Device Sync: Export only authorized, non-cancelled, unacked raw events.
     */
    function exportRawSyncBatch({ limit = 200 } = {}) {
        if (!fs.existsSync(dbPath())) return { sessions: [], events: [] };
        return withDb(db => {
            const events = db.prepare(`
                SELECT * FROM raw_events
                WHERE sync_eligible = 1 AND turn_status != 'cancelled' AND center_acked_at IS NULL
                ORDER BY occurred_at ASC, seq ASC
                LIMIT ?
            `).all(Math.max(1, Number(limit) || 200));
            const sessionUids = [...new Set(events.map(e => e.session_uid))];
            const sessions = [];
            const sessStmt = db.prepare("SELECT * FROM raw_sessions WHERE session_uid=?");
            for (const uid of sessionUids) {
                const s = sessStmt.get(uid);
                if (s) sessions.push(s);
            }
            return { sessions, events };
        });
    }

    /**
     * P2 Center-Side Persistence: Persist incoming raw sync batch and return exact acked event IDs.
     */
    function receiveRawSyncBatch(batch) {
        const sessions = Array.isArray(batch?.sessions) ? batch.sessions : [];
        const events = Array.isArray(batch?.events) ? batch.events : [];
        const now = Date.now();
        return withDb(db => {
            const sessByUid = new Map(sessions.map(s => [s.session_uid, s]));
            const ackedEventIds = [];
            const duplicatedEventIds = [];

            const upsertSess = db.prepare(`
                INSERT INTO raw_sessions(
                    session_uid, device, provider, profile, native_session_id, frontend, project, workspace,
                    title, capture_depth, status, started_at, last_active_at, message_count, source_path,
                    source_missing, sync_state, acked_at, updated_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(session_uid) DO UPDATE SET
                    last_active_at=MAX(raw_sessions.last_active_at, excluded.last_active_at),
                    updated_at=excluded.updated_at
            `);
            const insertEv = db.prepare(`
                INSERT OR IGNORE INTO raw_events(
                    event_id, session_uid, device, provider, profile, native_session_id, native_message_id,
                    seq, role, event_type, content, content_redacted, code_blocks_json,
                    tool_name, tool_input, tool_output, tool_status, files_json,
                    parent_event_id, turn_status, frontend, project, occurred_at, captured_at,
                    capture_origin, sync_eligible, center_acked_at
                ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            `);

            for (const s of sessions) {
                upsertSess.run(
                    s.session_uid, s.device, s.provider, s.profile || "default", s.native_session_id,
                    s.frontend || "", s.project || "", s.workspace || "", scrubSecrets(s.title || ""),
                    s.capture_depth || "full_messages", s.status || "active",
                    s.started_at || now, s.last_active_at || now, s.message_count || 0,
                    s.source_path || "", 0, "acked", now, now
                );
            }

            for (const e of events) {
                if (e.turn_status === "cancelled" || !e.sync_eligible) continue;
                if (!sessByUid.has(e.session_uid)) continue;
                const clean = scrubSecrets(e.content || "");
                const res = insertEv.run(
                    e.event_id, e.session_uid, e.device, e.provider, e.profile || "default",
                    e.native_session_id, e.native_message_id, e.seq || 0, e.role || "user",
                    e.event_type || "message", clean, e.content_redacted || (clean !== e.content ? 1 : 0),
                    e.code_blocks_json || "[]", e.tool_name || "", scrubSecrets(e.tool_input || ""),
                    scrubSecrets(e.tool_output || ""), e.tool_status || "", e.files_json || "[]",
                    e.parent_event_id || "", e.turn_status || "succeeded", e.frontend || "",
                    e.project || "", e.occurred_at || now, e.captured_at || now,
                    e.capture_origin || "sync", 1, now
                );
                // Verify read-back before ACKing
                const verified = db.prepare("SELECT event_id FROM raw_events WHERE event_id=?").get(e.event_id);
                if (verified) {
                    ackedEventIds.push(e.event_id);
                    if (res.changes === 0) duplicatedEventIds.push(e.event_id);
                }
            }
            return { ok: true, ackedEventIds, duplicatedEventIds, persistedAt: now };
        }, { tx: true });
    }

    /**
     * P2 Endpoint-Side ACK: Only update sync_state to 'acked' AFTER Center confirms exact event IDs.
     */
    function confirmRawSyncAck(ackedEventIds = []) {
        if (!ackedEventIds.length || !fs.existsSync(dbPath())) return { confirmed: 0 };
        const now = Date.now();
        return withDb(db => {
            const stmt = db.prepare("UPDATE raw_events SET center_acked_at=? WHERE event_id=?");
            const sessUids = new Set();
            const findSess = db.prepare("SELECT session_uid FROM raw_events WHERE event_id=?");
            let confirmed = 0;
            for (const id of ackedEventIds) {
                const row = findSess.get(id);
                if (!row) continue;
                stmt.run(now, id);
                sessUids.add(row.session_uid);
                confirmed++;
            }
            for (const uid of sessUids) {
                const remaining = db.prepare("SELECT COUNT(*) AS c FROM raw_events WHERE session_uid=? AND sync_eligible=1 AND turn_status!='cancelled' AND center_acked_at IS NULL").get(uid)?.c || 0;
                if (remaining === 0) {
                    db.prepare("UPDATE raw_sessions SET sync_state='acked', acked_at=? WHERE session_uid=?").run(now, uid);
                }
            }
            return { confirmed, sessionsAcked: sessUids.size };
        }, { tx: true });
    }

    /**
     * P3 Safe Parallel Migration: Compare legacy rollups/items against raw store WITHOUT clearing legacy stores.
     * Explicitly marks missing source logs as `unrecoverable_source` (never fabricates history).
     */
    function reconcileWithLegacy({ legacyRollups = [], legacyItems = [] } = {}) {
        const now = Date.now();
        return withDb(db => {
            const rawSessions = db.prepare("SELECT session_uid, provider, native_session_id, project, capture_depth, source_path, message_count FROM raw_sessions").all();
            const byNative = new Map();
            for (const s of rawSessions) {
                byNative.set(`${s.provider}:${s.native_session_id}`, s);
                byNative.set(s.native_session_id, s);
            }

            let matchedLegacy = 0;
            let unrecoverableLegacy = 0;
            const unrecoverableIds = [];
            const matchedLinks = [];

            for (const r of legacyRollups || []) {
                const src = String(r.source || "").toLowerCase();
                const fk = String(r.factKey || "");
                const epMatch = fk.match(/^episode:([^:]+):(.+)$/i);
                const nativeSid = epMatch ? epMatch[2] : (r.nativeSessionId || "");
                const found = (epMatch && byNative.get(`${epMatch[1].toLowerCase()}:${nativeSid}`))
                    || (nativeSid && byNative.get(`${src}:${nativeSid}`))
                    || (nativeSid && byNative.get(nativeSid));
                if (found) {
                    matchedLegacy++;
                    matchedLinks.push({ legacyId: r.id, rawSessionUid: found.session_uid, captureDepth: found.capture_depth });
                } else {
                    unrecoverableLegacy++;
                    unrecoverableIds.push({ legacyId: r.id, title: r.title || "", source: src, status: "unrecoverable_source" });
                }
            }

            // Detect previously indexed raw_sessions whose source file has since been deleted
            let missingSourceFiles = 0;
            const markMissing = db.prepare("UPDATE raw_sessions SET source_missing=1 WHERE session_uid=?");
            for (const s of rawSessions) {
                if (s.source_path && !fs.existsSync(s.source_path)) {
                    markMissing.run(s.session_uid);
                    missingSourceFiles++;
                }
            }

            const totalLegacy = (legacyRollups || []).length;
            const report = {
                checkedAt: now,
                legacyRollupsTotal: totalLegacy,
                legacyItemsPreserved: (legacyItems || []).length,
                rawSessionsTotal: rawSessions.length,
                rawFullSessions: rawSessions.filter(s => s.capture_depth === "full_messages").length,
                rawMetadataOnlySessions: rawSessions.filter(s => s.capture_depth === "metadata_only").length,
                matchedLegacy,
                unrecoverableLegacy,
                missingSourceFiles,
                unrecoverableSamples: unrecoverableIds.slice(0, 50),
                matchedLinks: matchedLinks.slice(0, 100),
                readyForCutover: rawSessions.length > 0,
            };

            db.prepare(`
                INSERT INTO migration_state(key, value_json, updated_at) VALUES('last_parallel_report', ?, ?)
                ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at
            `).run(JSON.stringify(report), now);

            return report;
        }, { tx: true });
    }

    function getMigrationState() {
        if (!fs.existsSync(dbPath())) {
            return { cutoverEnabled: false, cutoverAt: null, lastReport: null };
        }
        return withDb(db => {
            const cutoverRow = db.prepare("SELECT value_json FROM migration_state WHERE key='cutover'").get();
            const reportRow = db.prepare("SELECT value_json FROM migration_state WHERE key='last_parallel_report'").get();
            const cutover = cutoverRow ? JSON.parse(cutoverRow.value_json) : { enabled: false, at: null };
            const lastReport = reportRow ? JSON.parse(reportRow.value_json) : null;
            return {
                cutoverEnabled: Boolean(cutover.enabled),
                cutoverAt: cutover.at || null,
                lastReport,
            };
        });
    }

    function setMigrationCutover({ enabled = true, reason = "" } = {}) {
        const now = Date.now();
        return withDb(db => {
            const payload = { enabled: Boolean(enabled), at: now, reason: String(reason || "") };
            db.prepare(`
                INSERT INTO migration_state(key, value_json, updated_at) VALUES('cutover', ?, ?)
                ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at
            `).run(JSON.stringify(payload), now);
            return payload;
        }, { tx: true });
    }

    function getStats() {
        if (!fs.existsSync(dbPath())) {
            return { exists: false, sessions: 0, fullSessions: 0, metadataOnlySessions: 0, events: 0, cancelledEvents: 0, unackedSyncEvents: 0 };
        }
        return withDb(db => {
            const s = db.prepare(`
                SELECT
                    COUNT(*) AS sessions,
                    SUM(CASE WHEN capture_depth='full_messages' THEN 1 ELSE 0 END) AS fullSessions,
                    SUM(CASE WHEN capture_depth='metadata_only' THEN 1 ELSE 0 END) AS metadataOnlySessions
                FROM raw_sessions
            `).get();
            const e = db.prepare(`
                SELECT
                    COUNT(*) AS events,
                    SUM(CASE WHEN turn_status='cancelled' THEN 1 ELSE 0 END) AS cancelledEvents,
                    SUM(CASE WHEN sync_eligible=1 AND turn_status!='cancelled' AND center_acked_at IS NULL THEN 1 ELSE 0 END) AS unackedSyncEvents
                FROM raw_events
            `).get();
            return {
                exists: true,
                dbPath: dbPath(),
                sessions: s?.sessions || 0,
                fullSessions: s?.fullSessions || 0,
                metadataOnlySessions: s?.metadataOnlySessions || 0,
                events: e?.events || 0,
                cancelledEvents: e?.cancelledEvents || 0,
                unackedSyncEvents: e?.unackedSyncEvents || 0,
            };
        });
    }

    return {
        dbPath,
        makeSessionUid,
        makeEventId,
        getCursor,
        setCursor,
        ingestSessionBatch,
        recordReconciliationItems,
        getReconciliationSummary,
        listSessions,
        inspectSession,
        getEventById,
        authorizeSyncForSession,
        exportRawSyncBatch,
        receiveRawSyncBatch,
        confirmRawSyncAck,
        reconcileWithLegacy,
        getMigrationState,
        setMigrationCutover,
        getStats,
    };
}

module.exports = {
    createRawConversationStore,
    makeSessionUid,
    makeEventId,
    scrubSecrets,
    extractCodeBlocks,
};
