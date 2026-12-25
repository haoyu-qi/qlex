#!/usr/bin/env node
/**
 * QLEX Local Memory & Project Context MCP Server (Zero-Dependency stdio JSON-RPC 2.0)
 *
 * Exposes read-only tools by default + optional write tool:
 *  - qlex_search  (read-only): scoped hybrid recall or P2 unified context assembly
 *  - qlex_read    (read-only): direct ID/URI lookup with strict project & level checks
 *  - qlex_list    (read-only): browse qlex:// virtual filesystem (incl. projects/<syncId>/*)
 *  - qlex_profile (read-only): L3 World Model profile within token budget
 *  - qlex_remember (write, gated unless --read-only): sanitized conclusion/lesson retain
 */

import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadCore() {
    for (const rel of ["./memory-core.cjs", "../memory-core.js"]) {
        try {
            return require(path.join(__dirname, rel));
        } catch { /* try next */ }
    }
    throw new Error("Unable to locate QLEX memory-core module");
}

const PROTOCOL_VERSION = "2024-11-05";
const SERVER_INFO = { name: "qlex-memory", version: "3.7.0" };

function buildToolSchemas({ readOnly = false } = {}) {
    const tools = [
        {
            name: "qlex_search",
            description: "Search QLEX scoped project memories, indexed project resources, and local skills with token budget and traceability.",
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
            inputSchema: {
                type: "object",
                additionalProperties: false,
                properties: {
                    query: { type: "string", description: "Search query or task description" },
                    project: { type: "string", description: "Project name or syncId (required unless allowGlobal is true)" },
                    allowGlobal: { type: "boolean", description: "Explicitly allow cross-project global lookup" },
                    unified: { type: "boolean", description: "Combine memories + project resources + local skills (default true)" },
                    sessionId: { type: "string", description: "Optional session ID for cross-turn deduplication" },
                    mode: { type: "string", enum: ["explicit", "auto", "direct", "session"], description: "Lookup mode" },
                    level: { type: "string", enum: ["L0", "L1", "L2"], description: "Detail level" },
                    layer: { type: "string", enum: ["conclusion", "memory", "observation", "lesson", "rollup", "all"] },
                    budget: { type: "number", description: "Token budget ceiling (default 1200)" },
                    limit: { type: "number", description: "Maximum number of results" },
                    minScore: { type: "number", description: "Minimum relevance score threshold" },
                    expandIds: { type: "array", items: { type: "string" }, description: "Expand specific memory IDs or URIs" },
                },
                required: ["query"],
            },
        },
        {
            name: "qlex_read",
            description: "Read a specific QLEX memory item, rollup, project resource, skill metadata, or handoff session by ID or qlex:// URI.",
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
            inputSchema: {
                type: "object",
                additionalProperties: false,
                properties: {
                    idOrUri: { type: "string", description: "Memory ID (mem_...) or qlex:// URI" },
                    project: { type: "string", description: "Project scope for isolation check" },
                    level: { type: "string", enum: ["L0", "L1", "L2"], description: "Detail level (default L2)" },
                    includeHistory: { type: "boolean", description: "Include superseded history when explicitly requested" },
                },
                required: ["idOrUri"],
            },
        },
        {
            name: "qlex_list",
            description: "Browse qlex:// virtual directories (categories, items, rollups, graph, projects/<syncId>/{memories,resources,skills,sessions}).",
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
            inputSchema: {
                type: "object",
                additionalProperties: false,
                properties: {
                    uri: { type: "string", description: "Virtual URI, e.g. qlex:// or qlex://projects/<syncId>/resources" },
                    project: { type: "string", description: "Project filter" },
                    level: { type: "string", enum: ["L0", "L1", "L2"], description: "Detail level (default L1)" },
                },
            },
        },
        {
            name: "qlex_profile",
            description: "Fetch the L3 World Model profile for a project within a token budget.",
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
            inputSchema: {
                type: "object",
                additionalProperties: false,
                properties: {
                    project: { type: "string", description: "Project name or syncId" },
                    budget: { type: "number", description: "Token budget (default 1200)" },
                },
            },
        },
    ];
    if (!readOnly) {
        tools.push({
            name: "qlex_remember",
            description: "Persist a sanitized project decision, preference, or troubleshooting lesson into QLEX via the single SQLite writer.",
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
            inputSchema: {
                type: "object",
                additionalProperties: false,
                properties: {
                    content: { type: "string", description: "Sanitized conclusion or solution text" },
                    title: { type: "string", description: "Concise title" },
                    project: { type: "string", description: "Project name (required)" },
                    source: { type: "string", description: "Actual executor source (e.g. codex, claude_code, pi)" },
                    kind: { type: "string", enum: ["conclusion", "lesson"], description: "Save as conclusion or reusable lesson" },
                    trigger: { type: "string", description: "Trigger condition (for lesson)" },
                    bank: { type: "string", enum: ["world", "experience", "opinion"] },
                    tags: { type: "array", items: { type: "string" } },
                    factKey: { type: "string" },
                },
                required: ["content", "project"],
            },
        });
    }
    return tools;
}

function validateArgs(schema, args) {
    if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) {
        return { ok: false, code: "INVALID_PARAMS", message: "Arguments must be a JSON object" };
    }
    const obj = args || {};
    const props = schema.properties || {};
    if (schema.additionalProperties === false) {
        for (const key of Object.keys(obj)) {
            if (!Object.hasOwn(props, key)) {
                return { ok: false, code: "INVALID_PARAMS", message: `Unknown parameter: ${key}` };
            }
        }
    }
    for (const req of schema.required || []) {
        if (obj[req] === undefined || obj[req] === null || (typeof obj[req] === "string" && !obj[req].trim())) {
            return { ok: false, code: "INVALID_PARAMS", message: `Missing required parameter: ${req}` };
        }
    }
    for (const [key, def] of Object.entries(props)) {
        const val = obj[key];
        if (val === undefined) continue;
        if (def.type === "string" && typeof val !== "string") {
            return { ok: false, code: "INVALID_PARAMS", message: `Parameter ${key} must be a string` };
        }
        if (def.type === "boolean" && typeof val !== "boolean") {
            return { ok: false, code: "INVALID_PARAMS", message: `Parameter ${key} must be a boolean` };
        }
        if (def.type === "number" && (typeof val !== "number" || !Number.isFinite(val))) {
            return { ok: false, code: "INVALID_PARAMS", message: `Parameter ${key} must be a finite number` };
        }
        if (def.type === "array" && !Array.isArray(val)) {
            return { ok: false, code: "INVALID_PARAMS", message: `Parameter ${key} must be an array` };
        }
        if (def.enum && !def.enum.includes(val)) {
            return { ok: false, code: "INVALID_PARAMS", message: `Parameter ${key} must be one of: ${def.enum.join(", ")}` };
        }
    }
    return { ok: true, value: obj };
}

function toolOk(text, structuredContent) {
    return {
        content: [{ type: "text", text }],
        structuredContent,
        isError: false,
    };
}

function toolError(code, message) {
    return {
        content: [{ type: "text", text: `[${code}] ${message}` }],
        structuredContent: { ok: false, errorCode: code, error: message },
        isError: true,
    };
}

export function createMcpHandler({ engine, readOnly = false } = {}) {
    const tools = buildToolSchemas({ readOnly });
    const toolMap = new Map(tools.map(t => [t.name, t]));

    async function callTool(name, rawArgs) {
        if (name === "qlex_remember" && readOnly) {
            return toolError("WRITE_DISABLED", "MCP server is running in read-only mode");
        }
        const schema = toolMap.get(name);
        if (!schema) {
            return toolError("UNKNOWN_TOOL", `Unknown tool: ${name}`);
        }
        const checked = validateArgs(schema.inputSchema, rawArgs);
        if (!checked.ok) {
            return toolError(checked.code, checked.message);
        }
        const args = checked.value;

        try {
            if (name === "qlex_search") {
                const project = String(args.project || "").trim();
                if (!project && !args.allowGlobal) {
                    return toolError("PROJECT_REQUIRED", "请提供 project 参数以防止跨项目越界（仅在明确全局检索时设置 allowGlobal: true）");
                }
                if (args.expandIds?.length) {
                    const res = await engine.recallAsync("", {
                        expandIds: args.expandIds,
                        project: project || undefined,
                        level: args.level || "L2",
                        trackAccess: false,
                    });
                    const text = res.results.map(r => `[${r.uri}] ${r.l2 || r.l1 || r.l0}`).join("\n\n") || "未找到匹配条目。";
                    return toolOk(text, res);
                }
                const useUnified = args.unified !== false && typeof engine.assembleContext === "function" && !args.layer;
                if (useUnified) {
                    const res = await engine.assembleContext({
                        query: args.query,
                        project: project || undefined,
                        sessionId: args.sessionId || "",
                        mode: args.mode || "explicit",
                        level: args.level || "L1",
                        tokenBudget: args.budget || 1200,
                        minScore: args.minScore,
                        limit: args.limit,
                    });
                    const text = res.injectedContext || "未检索到高于相关度门槛的匹配上下文。";
                    return toolOk(text, res);
                }
                const res = await engine.recallAsync(args.query, {
                    project: project || undefined,
                    level: args.level || "L1",
                    targetLayer: args.layer || "conclusion",
                    tokenBudget: args.budget || 1200,
                    limit: args.limit || 6,
                    minScore: args.minScore,
                    trackAccess: false,
                });
                const text = res.results.length
                    ? res.results.map(r => `- [${r.uri}] (${r.project || "global"}) ${r.l1 || r.l0}`).join("\n")
                    : "未检索到高于相关度门槛的匹配记忆。";
                return toolOk(text, res);
            }

            if (name === "qlex_read") {
                const target = args.idOrUri.trim();
                const project = String(args.project || "").trim() || undefined;
                const level = args.level || "L2";
                if (/^qlex:\/\/(?:projects|raw)\//i.test(target)) {
                    const browsed = engine.browse(target, level, { project, includeHistory: Boolean(args.includeHistory) });
                    return toolOk(browsed.content || JSON.stringify(browsed), browsed);
                }
                const item = engine.getById(target, { project, level, includeHistory: Boolean(args.includeHistory) });
                if (!item) {
                    return toolError("NOT_FOUND", `未找到或无权访问记忆条目：${target}`);
                }
                const text = `# ${item.title || item.id} (${item.uri})\n\n${item.l2 || item.l1 || item.l0 || ""}`;
                return toolOk(text, item);
            }

            if (name === "qlex_list") {
                const uri = String(args.uri || "qlex://").trim();
                const project = String(args.project || "").trim() || undefined;
                const level = args.level || "L1";
                const browsed = engine.browse(uri, level, { project });
                return toolOk(browsed.content || JSON.stringify(browsed), browsed);
            }

            if (name === "qlex_profile") {
                const prof = engine.profile({
                    project: String(args.project || "").trim(),
                    tokenBudget: args.budget || 1200,
                });
                return toolOk(prof.text || "(暂无活跃记忆画像)", prof);
            }

            if (name === "qlex_remember") {
                const project = String(args.project || "").trim();
                if (!project) return toolError("PROJECT_REQUIRED", "写入记忆需要明确 project");
                const source = String(args.source || "mcp").trim();
                if (args.kind === "lesson") {
                    const res = engine.saveLesson({
                        title: args.title,
                        trigger: args.trigger || "",
                        solution: args.content,
                        project,
                        source,
                        agent: source,
                        tags: args.tags,
                    });
                    return toolOk(`[LESSON:${res.operation}] ${res.item.uri} — ${res.item.l0}`, res);
                }
                const res = engine.retain({
                    content: args.content,
                    title: args.title,
                    project,
                    source,
                    agent: source,
                    bank: args.bank,
                    tags: args.tags,
                    factKey: args.factKey,
                });
                return toolOk(`[${res.operation}] ${res.item.uri} — ${res.item.l0}`, res);
            }

            return toolError("UNKNOWN_TOOL", `Unsupported tool: ${name}`);
        } catch (error) {
            return toolError("INTERNAL_ERROR", error?.message || String(error));
        }
    }

    async function handleMessage(msg) {
        if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
            return { jsonrpc: "2.0", id: msg?.id ?? null, error: { code: -32600, message: "Invalid JSON-RPC request" } };
        }
        const { id, method, params } = msg;
        if (id === undefined) {
            // Notification (e.g. notifications/initialized) — no response
            return null;
        }
        if (method === "initialize") {
            return {
                jsonrpc: "2.0",
                id,
                result: {
                    protocolVersion: PROTOCOL_VERSION,
                    capabilities: { tools: { listChanged: false } },
                    serverInfo: SERVER_INFO,
                },
            };
        }
        if (method === "ping") {
            return { jsonrpc: "2.0", id, result: {} };
        }
        if (method === "tools/list") {
            return { jsonrpc: "2.0", id, result: { tools } };
        }
        if (method === "tools/call") {
            const result = await callTool(params?.name, params?.arguments);
            return { jsonrpc: "2.0", id, result };
        }
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
    }

    return { tools, callTool, handleMessage };
}

export function startMcpStdioServer({ dir, readOnly = false, stdin = process.stdin, stdout = process.stdout } = {}) {
    const core = loadCore();
    const engine = core.createCognitiveMemoryEngine({
        getArchiveDir: () => dir || core.resolveDefaultMemoryDir(),
    });
    const handler = createMcpHandler({ engine, readOnly });
    let buffer = Buffer.alloc(0);
    let framing = "ndjson";

    function send(payload) {
        const body = JSON.stringify(payload);
        if (framing === "lsp") {
            stdout.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`);
        } else {
            stdout.write(body + "\n");
        }
    }

    async function dispatch(rawJson) {
        let msg;
        try {
            msg = JSON.parse(rawJson);
        } catch {
            send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
            return;
        }
        const reply = await handler.handleMessage(msg);
        if (reply) send(reply);
    }

    let chain = Promise.resolve();
    function enqueue(rawJson) {
        chain = chain.then(() => dispatch(rawJson)).catch(err => {
            process.stderr.write(`qlex-mcp error: ${err?.message || err}\n`);
        });
    }

    stdin.on("data", chunk => {
        buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
        for (;;) {
            const text = buffer.toString("utf8");
            if (/^Content-Length:/i.test(text)) {
                framing = "lsp";
                const sep = buffer.indexOf("\r\n\r\n");
                if (sep === -1) break;
                const header = buffer.slice(0, sep).toString("utf8");
                const match = header.match(/Content-Length:\s*(\d+)/i);
                if (!match) { buffer = buffer.slice(sep + 4); continue; }
                const len = Number(match[1]);
                const start = sep + 4;
                if (buffer.length < start + len) break;
                const body = buffer.slice(start, start + len).toString("utf8");
                buffer = buffer.slice(start + len);
                enqueue(body);
            } else {
                const nl = buffer.indexOf("\n");
                if (nl === -1) break;
                const line = buffer.slice(0, nl).toString("utf8").trim();
                buffer = buffer.slice(nl + 1);
                if (line) enqueue(line);
            }
        }
    });
    stdin.resume();
    return { handler };
}

const isMain = (() => {
    if (!process.argv[1]) return false;
    try {
        return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
    } catch {
        return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
    }
})();
if (isMain) {
    const argv = process.argv.slice(2);
    let dir;
    let readOnly = process.env.QLEX_MCP_READONLY === "1";
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === "--dir" && argv[i + 1]) dir = argv[++i];
        else if (argv[i] === "--read-only") readOnly = true;
    }
    startMcpStdioServer({ dir, readOnly });
}
