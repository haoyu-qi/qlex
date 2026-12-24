"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

const HOST_EVENT_MAP = {
    codex: {
        SessionStart: "session_open",
        session_start: "session_open",
        UserPromptSubmit: "turn_start",
        user_prompt_submit: "turn_start",
        PreTurn: "turn_start",
        Stop: "turn_complete",
        PostTurn: "turn_complete",
        TurnComplete: "turn_complete",
        SessionEnd: "session_close",
        session_end: "session_close",
    },
    claude: {
        SessionStart: "session_open",
        session_start: "session_open",
        UserPromptSubmit: "turn_start",
        user_prompt_submit: "turn_start",
        Stop: "turn_complete",
        PostToolUse: "noop",
        SessionEnd: "session_close",
        session_end: "session_close",
    },
    pi: {
        session_open: "session_open",
        turn_start: "turn_start",
        turn_complete: "turn_complete",
        session_close: "session_close",
    },
    generic: {
        SessionStart: "session_open",
        session_start: "session_open",
        session_open: "session_open",
        UserPromptSubmit: "turn_start",
        user_prompt_submit: "turn_start",
        PreTurn: "turn_start",
        turn_start: "turn_start",
        Stop: "turn_complete",
        PostTurn: "turn_complete",
        TurnComplete: "turn_complete",
        turn_complete: "turn_complete",
        SessionEnd: "session_close",
        session_end: "session_close",
        session_close: "session_close",
    },
};

function resolveProvider(host, payload = {}) {
    const explicit = String(payload.provider || payload.executor || "").trim().toLowerCase();
    if (explicit) return explicit;
    const h = String(host || "agent").trim().toLowerCase();
    if (h === "claude" || h === "claude-code") return "claude_code";
    if (h === "orca" || h === "t3code" || h === "t3") return String(payload.backend || "codex").trim().toLowerCase();
    return h || "agent";
}

function resolveFrontend(host, payload = {}) {
    const explicit = String(payload.frontend || "").trim().toLowerCase();
    if (explicit) return explicit;
    const h = String(host || "").trim().toLowerCase();
    if (h === "orca" || h === "t3code" || h === "t3") return h === "t3" ? "t3code" : h;
    return "";
}

function normalizeHookEvent(host, eventName, payload = {}) {
    const hostKey = String(host || "generic").trim().toLowerCase();
    const provider = resolveProvider(hostKey, payload);
    const providerHost = provider === "claude_code" ? "claude" : provider;
    const map = HOST_EVENT_MAP[hostKey] || HOST_EVENT_MAP[providerHost] || HOST_EVENT_MAP.generic;
    const rawEvent = String(eventName || payload.hook_event_name || payload.event || "").trim();
    const kind = map[rawEvent] || HOST_EVENT_MAP.generic[rawEvent] || "unknown";
    const frontend = resolveFrontend(hostKey, payload);
    const profile = String(payload.profile || "default").trim() || "default";
    const nativeSessionId = String(
        payload.nativeSessionId || payload.session_id || payload.sessionId || payload.thread_id || ""
    ).trim();
    const nativeTurnId = String(
        payload.nativeTurnId || payload.turn_id || payload.turnId || payload.message_id || ""
    ).trim();
    const workspacePath = String(payload.workspacePath || payload.cwd || payload.workspace || "").trim();
    const project = String(payload.project || "").trim();
    const query = String(payload.query || payload.prompt || payload.user_prompt || "").trim();
    const answer = String(payload.answer || payload.assistant_message || payload.last_assistant_message || payload.response || "").trim();
    const status = String(payload.status || (payload.cancelled || payload.aborted ? "cancelled" : "succeeded")).trim().toLowerCase();

    return {
        host: hostKey,
        rawEvent,
        kind,
        provider,
        frontend,
        profile,
        nativeSessionId,
        nativeTurnId,
        workspacePath,
        project,
        query,
        answer,
        status,
    };
}

function appendDiagnostic(engine, entry) {
    try {
        const p = engine.pathsOf();
        const dir = path.dirname(p.sessionsFile);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const file = path.join(dir, "hook-diagnostics.jsonl");
        let lines = [];
        if (fs.existsSync(file)) {
            lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).slice(-199);
        }
        lines.push(JSON.stringify({ at: Date.now(), ...entry }));
        fs.writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
    } catch { /* diagnostics must never fail the caller */ }
}

function formatHostOutput(host, rawEvent, result) {
    const additionalContext = result.injectedContext || "";
    const hostKey = String(host || "").toLowerCase();
    if (hostKey === "claude" || hostKey === "claude-code") {
        return {
            ...(additionalContext ? {
                hookSpecificOutput: {
                    hookEventName: rawEvent || "UserPromptSubmit",
                    additionalContext,
                },
            } : {}),
            qlex: result,
        };
    }
    return {
        ...(additionalContext ? { additionalContext } : {}),
        qlex: result,
    };
}

/**
 * Shared Hook pipeline for Codex, Claude Code, Pi and Orca/T3 frontends.
 * - Recall is ON by default (when hits exceed threshold); returns empty on miss.
 * - Capture is OPT-IN (default false) to avoid surprise writes before verification.
 * - Enforces latency timeoutMs (default 800ms per plan §4) so hosts never hang.
 * - Frontend identity (Orca/T3) is metadata only — dedup key binds to (provider, profile, nativeSessionId, nativeTurnId).
 */
async function handleHookEvent(engine, {
    host = "generic",
    event = "",
    payload = {},
    capture = false,
    recall = true,
    timeoutMs = 800,
    budget = 1200,
    minScore = 0.25,
    unified = true,
} = {}) {
    const startedAt = Date.now();
    const norm = normalizeHookEvent(host, event, payload);
    const traceId = `trc_${randomUUID().slice(0, 12)}`;

    if (norm.kind === "noop") {
        return formatHostOutput(norm.host, norm.rawEvent, {
            ok: true, action: "noop", traceId, latencyMs: Date.now() - startedAt,
        });
    }
    if (norm.kind === "unknown") {
        appendDiagnostic(engine, { level: "warn", traceId, host: norm.host, rawEvent: norm.rawEvent, reason: "unsupported_event" });
        return formatHostOutput(norm.host, norm.rawEvent, {
            ok: false, action: "ignored", reason: `unsupported_event:${norm.rawEvent}`, traceId, latencyMs: Date.now() - startedAt,
        });
    }

    const work = (async () => {
        if (norm.kind === "session_open") {
            const res = engine.openSession({
                source: norm.provider,
                profile: norm.profile,
                frontend: norm.frontend,
                sessionId: norm.nativeSessionId,
                workspacePath: norm.workspacePath,
                project: norm.project,
                tokenBudget: budget,
            });
            return {
                ok: true,
                action: "session_open",
                traceId,
                provider: norm.provider,
                frontend: norm.frontend || null,
                profile: norm.profile,
                sessionId: res.sessionId,
                project: res.project || null,
                injectedContext: recall && res.profile?.text ? res.profile.text : "",
                latencyMs: Date.now() - startedAt,
            };
        }

        if (norm.kind === "turn_start") {
            if (!recall || !norm.query) {
                return {
                    ok: true, action: "turn_start", skipped: true, reason: !recall ? "recall_disabled" : "empty_query",
                    traceId, injectedContext: "", latencyMs: Date.now() - startedAt,
                };
            }
            let assembled = null;
            if (unified && typeof engine.assembleContext === "function") {
                assembled = await engine.assembleContext({
                    query: norm.query,
                    project: norm.project,
                    workspacePath: norm.workspacePath,
                    sessionId: norm.nativeSessionId,
                    source: norm.provider,
                    mode: "auto",
                    tokenBudget: budget,
                    minScore,
                });
            }
            if (assembled) {
                return {
                    ok: true,
                    action: "turn_start",
                    traceId: assembled.traceId || traceId,
                    provider: norm.provider,
                    frontend: norm.frontend || null,
                    project: assembled.project || norm.project || null,
                    sessionId: norm.nativeSessionId || null,
                    hitCount: assembled.items.length,
                    skippedDuplicates: assembled.skippedDuplicates || 0,
                    tokensUsed: assembled.tokensUsed || 0,
                    injectedContext: assembled.injectedContext || "",
                    uris: assembled.items.map(i => i.uri),
                    latencyMs: Date.now() - startedAt,
                };
            }
            const turn = await engine.startTurn({
                source: norm.provider,
                sessionId: norm.nativeSessionId,
                query: norm.query,
                workspacePath: norm.workspacePath,
                project: norm.project,
                budget,
                minScore,
            });
            return {
                ok: true,
                action: "turn_start",
                traceId,
                provider: norm.provider,
                frontend: norm.frontend || null,
                sessionId: turn.sessionId,
                turnId: turn.turnId,
                project: turn.project || null,
                hitCount: turn.hitCount,
                tokensUsed: turn.tokensUsed,
                injectedContext: turn.injectedContext || "",
                latencyMs: Date.now() - startedAt,
            };
        }

        if (norm.kind === "turn_complete") {
            if (!capture) {
                return {
                    ok: true,
                    action: "turn_complete",
                    recorded: false,
                    skipped: true,
                    reason: "capture_disabled",
                    traceId,
                    provider: norm.provider,
                    frontend: norm.frontend || null,
                    latencyMs: Date.now() - startedAt,
                };
            }
            if (norm.status === "cancelled") {
                return {
                    ok: true,
                    action: "turn_complete",
                    recorded: false,
                    skipped: true,
                    reason: "cancelled",
                    traceId,
                    provider: norm.provider,
                    frontend: norm.frontend || null,
                    latencyMs: Date.now() - startedAt,
                };
            }
            const turnId = norm.nativeTurnId || `hook_${createHash("sha256").update(JSON.stringify([norm.provider, norm.profile, norm.nativeSessionId, norm.query, norm.answer])).digest("hex").slice(0, 16)}`;
            const ack = engine.completeTurn({
                turnId,
                sessionId: norm.nativeSessionId,
                source: norm.provider,
                profile: norm.profile,
                frontend: norm.frontend,
                captureOrigin: "hook",
                query: norm.query,
                answer: norm.answer,
                workspacePath: norm.workspacePath,
                project: norm.project,
                status: norm.status,
            });
            return {
                ok: Boolean(ack.recorded || ack.skipped),
                action: "turn_complete",
                traceId,
                provider: norm.provider,
                frontend: norm.frontend || null,
                profile: norm.profile,
                ...ack,
                latencyMs: Date.now() - startedAt,
            };
        }

        if (norm.kind === "session_close") {
            if (!norm.nativeSessionId) {
                return { ok: true, action: "session_close", skipped: true, reason: "no_session_id", traceId, latencyMs: Date.now() - startedAt };
            }
            const res = engine.closeSession({
                sessionId: norm.nativeSessionId,
                source: norm.provider,
            });
            return {
                ok: true,
                action: "session_close",
                traceId,
                provider: norm.provider,
                frontend: norm.frontend || null,
                ...res,
                latencyMs: Date.now() - startedAt,
            };
        }

        return { ok: false, action: "unknown", traceId, latencyMs: Date.now() - startedAt };
    })();

    let timer = null;
    try {
        const effectiveTimeout = Math.max(50, Number(timeoutMs) || 800);
        const result = await Promise.race([
            work,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(Object.assign(new Error("hook_timeout"), { code: "HOOK_TIMEOUT" })), effectiveTimeout);
                timer.unref?.();
            }),
        ]);
        return formatHostOutput(norm.host, norm.rawEvent, result);
    } catch (error) {
        appendDiagnostic(engine, {
            level: "error",
            traceId,
            host: norm.host,
            provider: norm.provider,
            frontend: norm.frontend,
            rawEvent: norm.rawEvent,
            code: error?.code || "HOOK_ERROR",
            message: error?.message || String(error),
            latencyMs: Date.now() - startedAt,
        });
        return formatHostOutput(norm.host, norm.rawEvent, {
            ok: false,
            degraded: true,
            action: norm.kind,
            traceId,
            error: error?.message || String(error),
            injectedContext: "",
            latencyMs: Date.now() - startedAt,
        });
    } finally {
        if (timer) clearTimeout(timer);
    }
}

function generateHookConfig(host, cliScriptPath, { capture = false, timeoutMs = 800 } = {}) {
    const h = String(host || "codex").toLowerCase();
    const captureFlag = capture ? " --capture" : "";
    const cmd = eventName => `sh "${cliScriptPath}" hook ${h} ${eventName} --timeout ${timeoutMs}${captureFlag} --json`;
    if (h === "claude" || h === "claude-code") {
        return {
            host: "claude",
            previewOnly: true,
            hooks: {
                SessionStart: [{ hooks: [{ type: "command", command: cmd("SessionStart") }] }],
                UserPromptSubmit: [{ hooks: [{ type: "command", command: cmd("UserPromptSubmit") }] }],
                ...(capture ? { Stop: [{ hooks: [{ type: "command", command: cmd("Stop") }] }] } : {}),
                SessionEnd: [{ hooks: [{ type: "command", command: cmd("SessionEnd") }] }],
            },
        };
    }
    return {
        host: "codex",
        previewOnly: true,
        hooks: {
            SessionStart: [{ command: cmd("SessionStart") }],
            UserPromptSubmit: [{ command: cmd("UserPromptSubmit") }],
            ...(capture ? { Stop: [{ command: cmd("Stop") }] } : {}),
            SessionEnd: [{ command: cmd("SessionEnd") }],
        },
    };
}

module.exports = {
    HOST_EVENT_MAP,
    normalizeHookEvent,
    handleHookEvent,
    generateHookConfig,
};
