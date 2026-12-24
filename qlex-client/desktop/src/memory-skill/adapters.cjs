"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

const HOST_ADAPTERS = [
    {
        host: "codex",
        provider: "codex",
        profile: "default",
        skillRoots: [".agents/skills", ".codex/skills"],
        namespaces: ["agents", "codex"],
        transport: ["skill-cli", "mcp-stdio", "hook"],
        events: ["SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"],
        autoRecallCapable: true,
        autoCaptureCapable: true,
        binaries: ["codex"],
    },
    {
        host: "claude",
        provider: "claude_code",
        profile: "default",
        skillRoots: [".claude/skills"],
        namespaces: ["claude"],
        transport: ["skill-cli", "mcp-stdio", "hook"],
        events: ["SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"],
        autoRecallCapable: true,
        autoCaptureCapable: true,
        binaries: ["claude"],
    },
    {
        host: "pi",
        provider: "pi",
        profile: "default",
        skillRoots: [".agents/skills"],
        namespaces: ["agents"],
        transport: ["skill-cli", "mcp-stdio"],
        events: [],
        autoRecallCapable: false,
        autoCaptureCapable: false,
        binaries: ["pi"],
    },
    {
        host: "grok",
        provider: "grok",
        profile: "default",
        skillRoots: [".claude/skills"],
        namespaces: ["claude"],
        transport: ["skill-cli"],
        events: [],
        autoRecallCapable: false,
        autoCaptureCapable: false,
        binaries: ["grok"],
    },
    {
        host: "antigravity",
        provider: "antigravity",
        profile: "default",
        skillRoots: [".gemini/config/skills"],
        namespaces: ["antigravity"],
        transport: ["skill-cli", "mcp-stdio"],
        events: [],
        autoRecallCapable: false,
        autoCaptureCapable: false,
        binaries: ["agy", "antigravity"],
    },
    {
        host: "dsh",
        provider: "dsh",
        profile: "default",
        skillRoots: [".dsh/skills"],
        namespaces: ["dsh"],
        transport: ["skill-cli", "mcp-stdio"],
        events: [],
        autoRecallCapable: false,
        autoCaptureCapable: false,
        binaries: ["dsh"],
    },
    {
        host: "workbuddy",
        provider: "workbuddy",
        profile: "default",
        skillRoots: [".workbuddy/skills"],
        namespaces: ["workbuddy"],
        transport: ["skill-cli", "mcp-stdio"],
        events: [],
        autoRecallCapable: false,
        autoCaptureCapable: false,
        binaries: ["workbuddy"],
    },
    {
        host: "zcode",
        provider: "zcode",
        profile: "default",
        skillRoots: [".zcode/skills"],
        namespaces: ["zcode"],
        transport: ["skill-cli", "mcp-stdio"],
        events: [],
        autoRecallCapable: false,
        autoCaptureCapable: false,
        binaries: ["zcode"],
    },
    {
        host: "hermes",
        provider: "hermes",
        profile: "default",
        skillRoots: [".hermes/skills"],
        namespaces: ["hermes"],
        transport: ["skill-cli", "mcp-stdio"],
        events: [],
        autoRecallCapable: false,
        autoCaptureCapable: false,
        binaries: ["hermes"],
        checkPath: home => [
            path.join(home, ".hermes/hermes-agent/.hermes/bin/hermes"),
            path.join(home, ".hermes/bin/hermes"),
        ],
    },
    {
        host: "orca",
        provider: "frontend",
        profile: "default",
        frontend: true,
        skillRoots: [".agents/skills", ".codex/skills", ".claude/skills", ".gemini/config/skills"],
        namespaces: ["agents", "codex", "claude", "antigravity"],
        backends: ["codex", "claude", "antigravity", "pi"],
        transport: ["frontend-router"],
        events: [],
        autoRecallCapable: false,
        autoCaptureCapable: false,
        binaries: [],
    },
    {
        host: "t3code",
        provider: "frontend",
        profile: "default",
        frontend: true,
        skillRoots: [".t3/skills", ".agents/skills"],
        namespaces: ["t3code", "agents"],
        backends: ["codex", "claude", "antigravity"],
        transport: ["frontend-router", "skill-cli"],
        events: [],
        autoRecallCapable: false,
        autoCaptureCapable: false,
        binaries: [],
    },
];

function whichBinary(name, envPath = process.env.PATH || "") {
    if (!name) return "";
    const dirs = envPath.split(path.delimiter).filter(Boolean);
    const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
    for (const dir of dirs) {
        for (const ext of exts) {
            const candidate = path.join(dir, name + ext);
            try {
                const st = fs.statSync(candidate);
                if (st.isFile() && (process.platform === "win32" || (st.mode & 0o111))) {
                    return candidate;
                }
            } catch { /* next */ }
        }
    }
    return "";
}

function inspectRuntime(adapter, { home = os.homedir(), envPath = process.env.PATH || "", checkBinaries = true } = {}) {
    if (adapter.frontend) {
        return { available: true, binaryPath: "", kind: "frontend", reason: "" };
    }
    if (!checkBinaries) {
        return { available: true, binaryPath: "", kind: "skipped", reason: "" };
    }
    if (typeof adapter.checkPath === "function") {
        for (const p of adapter.checkPath(home)) {
            try {
                const st = fs.statSync(p);
                if (st.isFile()) return { available: true, binaryPath: p, kind: "local-path", reason: "" };
            } catch { /* continue */ }
        }
    }
    for (const bin of adapter.binaries || []) {
        const found = whichBinary(bin, envPath);
        if (found) {
            // Guard against broken symlinks or wrapper scripts pointing to missing targets (e.g. Hermes)
            try {
                fs.realpathSync(found);
                if (adapter.host === "hermes") {
                    const content = fs.readFileSync(found, "utf8").slice(0, 1024);
                    const targetMatch = content.match(/(?:exec\s+)?["']?([^\s"']+\/\.hermes\/bin\/hermes)["']?/);
                    if (targetMatch) {
                        const resolved = targetMatch[1].replace(/^~(?=\/)/, home).replace(/\$HOME/g, home);
                        if (!fs.existsSync(resolved)) {
                            return { available: false, binaryPath: found, kind: "broken-launcher", reason: `启动器目标缺失：${resolved}` };
                        }
                    }
                }
                return { available: true, binaryPath: found, kind: "path", reason: "" };
            } catch {
                return { available: false, binaryPath: found, kind: "broken-link", reason: `可执行链接失效：${found}` };
            }
        }
    }
    // Check if skill root itself exists as an indicator of GUI app installation
    const anyRoot = (adapter.skillRoots || []).some(r => fs.existsSync(path.join(home, r)));
    if (adapter.host === "hermes") {
        return { available: false, binaryPath: "", kind: "missing", reason: "未检测到可用 Hermes 运行时" };
    }
    return {
        available: anyRoot,
        binaryPath: "",
        kind: anyRoot ? "skill-root-only" : "missing",
        reason: anyRoot ? "" : `未检测到 ${adapter.host} 运行时或技能目录`,
    };
}

function buildAdapterMatrix({ entries = [], home = os.homedir(), envPath = process.env.PATH || "", checkBinaries = true, verifiedAt = null } = {}) {
    const byNs = new Map(entries.map(e => [e.namespace, e]));
    const now = verifiedAt || Date.now();
    const baseAdapters = HOST_ADAPTERS.map(adapter => {
        const matchingEntries = (adapter.namespaces || []).map(ns => byNs.get(ns)).filter(Boolean);
        const deployed = matchingEntries.some(e => e.deployed && e.matches);
        const invokedEntry = matchingEntries.find(e => e.cli === "passed");
        const failedEntry = matchingEntries.find(e => e.cli === "failed");
        const runtime = inspectRuntime(adapter, { home, envPath, checkBinaries });
        const rootExists = (adapter.skillRoots || []).some(r => fs.existsSync(path.join(home, r, "qlex-memory", "SKILL.md")));

        let invoked = "untested";
        if (invokedEntry) invoked = "passed";
        else if (failedEntry) invoked = "failed";

        // Missing runtime must NEVER count as passed/ready
        let status = "manual-only";
        let blockedReason = "";
        if (!runtime.available) {
            status = "blocked";
            blockedReason = runtime.reason || "运行时不可用";
            if (invoked === "passed") invoked = "blocked-runtime";
        } else if (!deployed) {
            status = "not-deployed";
            blockedReason = "技能未部署或哈希不一致";
        } else if (invoked === "failed") {
            status = "error";
            blockedReason = failedEntry?.error || "CLI 探针失败";
        } else if (adapter.frontend) {
            status = "frontend-router";
        } else if (invoked === "passed" && adapter.autoRecallCapable) {
            status = "ready";
        } else if (invoked === "passed") {
            status = "manual-ready";
        } else {
            status = adapter.autoRecallCapable ? "deployed-unverified" : "manual-unverified";
        }

        return {
            host: adapter.host,
            provider: adapter.provider,
            profile: adapter.profile,
            frontend: Boolean(adapter.frontend),
            skillRoots: adapter.skillRoots,
            transport: adapter.transport,
            events: adapter.events,
            runtime: {
                available: runtime.available,
                kind: runtime.kind,
                binaryPath: runtime.binaryPath,
                nodeSqlite: Boolean(process.versions.sqlite),
            },
            deployed,
            discovered: rootExists ? (invoked === "passed" ? "script-verified" : "root-present") : "missing",
            invoked,
            autoRecall: !runtime.available ? "blocked" : (adapter.autoRecallCapable ? "supported" : "manual-only"),
            autoCapture: !runtime.available ? "blocked" : (adapter.autoCaptureCapable ? "opt-in" : "manual-only"),
            status,
            blockedReason,
            lastVerifiedAt: invoked === "passed" ? now : null,
            ...(adapter.backends ? { backends: adapter.backends } : {}),
        };
    });

    // Separate frontend→backend pairs for Orca and T3 Code so frontend discovery never masks backend state
    const byHost = new Map(baseAdapters.map(a => [a.host, a]));
    const frontendBackends = [];
    for (const fe of baseAdapters.filter(a => a.frontend)) {
        for (const backendHost of fe.backends || []) {
            const be = byHost.get(backendHost);
            if (!be) continue;
            frontendBackends.push({
                pair: `${fe.host}->${backendHost}`,
                frontend: fe.host,
                backend: backendHost,
                provider: be.provider,
                dedupOwner: be.autoCapture === "opt-in" ? "hook-primary-collector-fallback" : "collector-single-owner",
                status: be.status,
                invoked: be.invoked,
                blockedReason: be.blockedReason,
            });
        }
    }

    return { adapters: baseAdapters, frontendBackends };
}

function getHostAdapter(host) {
    const key = String(host || "").trim().toLowerCase();
    return HOST_ADAPTERS.find(a => a.host === key || a.provider === key) || null;
}

module.exports = {
    HOST_ADAPTERS,
    getHostAdapter,
    inspectRuntime,
    buildAdapterMatrix,
};
