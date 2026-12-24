"use strict";

/**
 * QLEX P3 Experience-Driven Skill Evolution, Review & Versioned Rollback
 *
 * - Records structured consolidation diffs (before/after version, task status, evidence, reason)
 * - Proposes draft skill revisions strictly grounded in verified lessons & evidence URIs
 * - Enforces human/explicit review before applying revisions to skill files
 * - Snapshots every applied version for exact atomic rollback
 * - Integrates with skill-sync via `.qlex-draft-pending` / approval ledger so unapproved drafts never sync across devices
 */

const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

const DRAFT_MARKER_FILE = ".qlex-draft-pending";

function sha256(text) {
    return createHash("sha256").update(String(text || ""), "utf8").digest("hex");
}

function readJsonSafe(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
        return fallback;
    }
}

function writeAtomic(file, content) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
        fs.writeFileSync(tmp, content, { flush: true, mode: 0o600 });
        fs.renameSync(tmp, file);
    } finally {
        fs.rmSync(tmp, { force: true });
    }
}

function createSkillEvolutionManager({ pathsOf, write, loadItemStore }) {
    function storePath(p = pathsOf()) {
        return path.join(path.dirname(p.sessionsFile), "skill-evolution.json");
    }

    function loadStore(p = pathsOf()) {
        const data = readJsonSafe(storePath(p), null);
        if (data && typeof data === "object" && Array.isArray(data.revisions)) return data;
        return {
            version: 1,
            updatedAt: 0,
            diffs: [],
            revisions: [],
            versions: {}, // { [skillName]: [{ version, hash, content, revisionId, appliedAt, action, reason }] }
            approvedHashes: {}, // { [skillName]: hash }
        };
    }

    function saveStore(store, p = pathsOf()) {
        store.updatedAt = Date.now();
        if (store.diffs.length > 200) store.diffs = store.diffs.slice(-200);
        writeAtomic(storePath(p), JSON.stringify(store, null, 2) + "\n");
    }

    /**
     * Record a consolidation/evolution diff with before/after versions, task status, reason & evidence.
     */
    function recordConsolidationDiff({
        revision = 0,
        project = "",
        taskStatus = "completed",
        triggerReason = "consolidation",
        changes = [],
    } = {}) {
        return write(() => {
            const p = pathsOf();
            const store = loadStore(p);
            const entry = {
                diffId: `diff_${randomUUID().slice(0, 12)}`,
                revision: Number(revision) || 0,
                at: Date.now(),
                project: String(project || "").trim(),
                taskStatus: String(taskStatus || "completed"),
                triggerReason: String(triggerReason || "consolidation"),
                changes: (Array.isArray(changes) ? changes : []).map(c => ({
                    itemId: c.itemId || "",
                    uri: c.uri || (c.itemId ? `qlex://items/${c.itemId}` : ""),
                    action: c.action || "UPDATE",
                    beforeVersion: c.beforeVersion ?? null,
                    afterVersion: c.afterVersion ?? null,
                    beforeSummary: String(c.beforeSummary || "").slice(0, 240),
                    afterSummary: String(c.afterSummary || "").slice(0, 240),
                    reason: String(c.reason || "").slice(0, 240),
                    evidenceUris: [...new Set((c.evidenceUris || []).filter(Boolean))],
                })),
            };
            store.diffs.push(entry);
            saveStore(store, p);
            return entry;
        });
    }

    function listConsolidationDiffs({ project = "", limit = 30 } = {}) {
        const store = loadStore();
        const projLower = String(project || "").trim().toLowerCase();
        return store.diffs
            .filter(d => !projLower || (d.project || "").toLowerCase() === projLower)
            .slice(-Math.max(1, limit))
            .reverse();
    }

    /**
     * Propose a skill revision draft from verified lessons / experience items.
     * Strictly requires verifiable evidence URIs.
     */
    function proposeSkillRevision({
        skillName = "",
        project = "",
        evidenceItemIds = null,
        triggerCondition = "",
        steps = null,
        failureExamples = null,
        verificationRecords = null,
        minReinforcements = 1,
        diffIds = [],
    } = {}) {
        const cleanSkill = String(skillName || "").trim();
        if (!cleanSkill || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}$/.test(cleanSkill)) {
            throw new Error("proposeSkillRevision 需要合法的 skillName");
        }
        return write(() => {
            const p = pathsOf();
            const itemStore = loadItemStore(p);
            const store = loadStore(p);
            const projLower = String(project || "").trim().toLowerCase();

            let evidenceItems;
            if (Array.isArray(evidenceItemIds) && evidenceItemIds.length) {
                const want = new Set(evidenceItemIds.map(id => String(id).replace(/^qlex:\/\/items\//i, "")));
                evidenceItems = itemStore.items.filter(it =>
                    it.status === "active"
                    && want.has(it.id)
                    && (!projLower || (it.project || "").toLowerCase() === projLower)
                );
            } else {
                evidenceItems = itemStore.items.filter(it =>
                    it.status === "active"
                    && (!projLower || (it.project || "").toLowerCase() === projLower)
                    && (it.bank === "experience" || it.tier === "procedural" || it.category === "lessons")
                    && ((it.reinforcements || 0) >= minReinforcements || (it.evidence || []).length >= 2)
                );
            }

            if (!evidenceItems.length) {
                return { proposed: false, reason: "no_verified_evidence", revision: null };
            }

            const evidenceUris = [...new Set(evidenceItems.map(it => it.uri || `qlex://items/${it.id}`))].sort();
            const sig = sha256(JSON.stringify([cleanSkill, project, evidenceUris]));
            const duplicate = store.revisions.find(r => r.signature === sig && r.status === "draft");
            if (duplicate) {
                return { proposed: false, reason: "duplicate_draft", revision: duplicate };
            }

            const derivedTrigger = String(triggerCondition || "").trim()
                || evidenceItems.map(it => it.title).filter(Boolean).slice(0, 3).join(" / ");
            const derivedSteps = Array.isArray(steps) && steps.length
                ? steps.map(s => String(s).trim()).filter(Boolean)
                : evidenceItems.map(it => (it.l1 || it.l0 || "").replace(/\s+/g, " ").trim().slice(0, 220)).filter(Boolean);
            const derivedFailures = Array.isArray(failureExamples) && failureExamples.length
                ? failureExamples.map(s => String(s).trim()).filter(Boolean)
                : evidenceItems
                    .filter(it => /失败|错误|坑|竞态|越界|覆盖|timeout|error|fail/i.test(it.l2 || it.l1 || ""))
                    .map(it => `反例参考 (${it.id}): ${(it.l0 || it.title).slice(0, 140)}`);
            const derivedVerifications = Array.isArray(verificationRecords) && verificationRecords.length
                ? verificationRecords.map(s => String(s).trim()).filter(Boolean)
                : evidenceItems.map(it => `${it.uri} (强化 ${it.reinforcements || 0} 次 · 置信度 ${Math.round((it.confidence ?? 0.85) * 100)}%)`);

            const revisionId = `rev_${randomUUID().slice(0, 12)}`;
            const blockLines = [
                `<!-- qlex-evolution:start rev=${revisionId} -->`,
                `## 已验证经验修订 (${revisionId})`,
                `- 触发条件：${derivedTrigger}`,
                ...derivedSteps.map((st, idx) => `${idx + 1}. ${st}`),
                ...(derivedFailures.length ? [`- 失败示例：${derivedFailures.join("；")}`] : []),
                `- 验证记录：${derivedVerifications.join("；")}`,
                `- 原始证据：${evidenceUris.join(", ")}`,
                `<!-- qlex-evolution:end -->`,
            ];
            const proposedAddition = blockLines.join("\n");

            const revision = {
                revisionId,
                signature: sig,
                skillName: cleanSkill,
                project: String(project || "").trim(),
                status: "draft",
                triggerCondition: derivedTrigger,
                steps: derivedSteps,
                failureExamples: derivedFailures,
                verificationRecords: derivedVerifications,
                evidenceUris,
                diffIds: [...new Set((Array.isArray(diffIds) ? diffIds : []).filter(Boolean))],
                proposedAddition,
                createdAt: Date.now(),
                reviewedAt: null,
                reviewedBy: "",
                reviewNote: "",
                appliedVersion: null,
            };
            store.revisions.push(revision);
            saveStore(store, p);
            return { proposed: true, revision };
        });
    }

    /**
     * Mark a skill directory as containing an unapproved draft (blocks cross-device sync until approved).
     */
    function writeDraftMarker(skillDir, revisionId) {
        if (!skillDir || !fs.existsSync(skillDir)) return;
        writeAtomic(path.join(skillDir, DRAFT_MARKER_FILE), JSON.stringify({
            status: "draft",
            revisionId,
            at: Date.now(),
        }, null, 2) + "\n");
    }

    function clearDraftMarker(skillDir) {
        if (!skillDir) return;
        fs.rmSync(path.join(skillDir, DRAFT_MARKER_FILE), { force: true });
    }

    /**
     * Review a draft skill revision: approve or reject.
     */
    function reviewSkillRevision({ revisionId = "", decision = "", reviewer = "user", note = "" } = {}) {
        const cleanDecision = String(decision || "").trim().toLowerCase();
        if (!["approved", "rejected"].includes(cleanDecision)) {
            throw new Error("decision 必须是 approved 或 rejected");
        }
        return write(() => {
            const p = pathsOf();
            const store = loadStore(p);
            const rev = store.revisions.find(r => r.revisionId === revisionId);
            if (!rev) throw new Error(`未找到技能修订草案：${revisionId}`);
            if (rev.status !== "draft") throw new Error(`修订 ${revisionId} 当前状态为 ${rev.status}，无法重复审阅`);
            rev.status = cleanDecision;
            rev.reviewedBy = String(reviewer || "user").trim();
            rev.reviewNote = String(note || "").trim();
            rev.reviewedAt = Date.now();
            saveStore(store, p);
            return rev;
        });
    }

    /**
     * Apply an APPROVED skill revision to `skillDir/SKILL.md`, snapshotting prior version for rollback.
     */
    function applyApprovedRevision({ revisionId = "", skillDir = "" } = {}) {
        if (!skillDir || !fs.existsSync(path.join(skillDir, "SKILL.md"))) {
            throw new Error(`目标技能目录缺少 SKILL.md：${skillDir}`);
        }
        return write(() => {
            const p = pathsOf();
            const store = loadStore(p);
            const rev = store.revisions.find(r => r.revisionId === revisionId);
            if (!rev) throw new Error(`未找到技能修订：${revisionId}`);
            if (rev.status !== "approved") {
                throw new Error(`技能修订 ${revisionId} 尚未获准（当前状态：${rev.status}），禁止应用`);
            }
            const skillMdPath = path.join(skillDir, "SKILL.md");
            const currentContent = fs.readFileSync(skillMdPath, "utf8");
            const currentHash = sha256(currentContent);

            store.versions[rev.skillName] = store.versions[rev.skillName] || [];
            const history = store.versions[rev.skillName];
            if (!history.length) {
                history.push({
                    version: 1,
                    hash: currentHash,
                    content: currentContent,
                    revisionId: null,
                    evidenceUris: [],
                    action: "baseline",
                    reason: "初始基线版本",
                    appliedAt: Date.now(),
                });
            }

            const blockRe = /<!-- qlex-evolution:start[^>]*-->[\s\S]*?<!-- qlex-evolution:end -->/g;
            const stripped = currentContent.replace(blockRe, "").trimEnd();
            const nextContent = `${stripped}\n\n${rev.proposedAddition}\n`;
            const nextHash = sha256(nextContent);
            const nextVersion = history[history.length - 1].version + 1;

            writeAtomic(skillMdPath, nextContent);
            clearDraftMarker(skillDir);

            history.push({
                version: nextVersion,
                hash: nextHash,
                content: nextContent,
                revisionId: rev.revisionId,
                evidenceUris: rev.evidenceUris,
                action: "apply",
                reason: `应用已审阅修订 ${rev.revisionId}`,
                appliedAt: Date.now(),
            });
            rev.status = "applied";
            rev.appliedVersion = nextVersion;
            store.approvedHashes[rev.skillName] = nextHash;
            saveStore(store, p);

            return {
                applied: true,
                skillName: rev.skillName,
                revisionId: rev.revisionId,
                version: nextVersion,
                previousVersion: nextVersion - 1,
                hash: nextHash,
                evidenceUris: rev.evidenceUris,
            };
        });
    }

    /**
     * Roll back a skill's SKILL.md to an exact prior version snapshot.
     */
    function rollbackSkillRevision({ skillName = "", targetVersion = 1, skillDir = "", reason = "用户按版本撤回" } = {}) {
        const cleanSkill = String(skillName || "").trim();
        if (!cleanSkill) throw new Error("rollbackSkillRevision 需要 skillName");
        if (!skillDir || !fs.existsSync(path.join(skillDir, "SKILL.md"))) {
            throw new Error(`目标技能目录缺少 SKILL.md：${skillDir}`);
        }
        return write(() => {
            const p = pathsOf();
            const store = loadStore(p);
            const history = store.versions[cleanSkill] || [];
            const target = history.find(v => v.version === Number(targetVersion));
            if (!target) throw new Error(`未找到技能 ${cleanSkill} 的版本 v${targetVersion}`);

            const skillMdPath = path.join(skillDir, "SKILL.md");
            writeAtomic(skillMdPath, target.content);
            clearDraftMarker(skillDir);

            const rollbackVersion = history[history.length - 1].version + 1;
            history.push({
                version: rollbackVersion,
                hash: target.hash,
                content: target.content,
                revisionId: target.revisionId,
                restoredFromVersion: target.version,
                evidenceUris: target.evidenceUris || [],
                action: "rollback",
                reason: String(reason || "按版本撤回"),
                appliedAt: Date.now(),
            });
            store.approvedHashes[cleanSkill] = target.hash;
            saveStore(store, p);

            return {
                rolledBack: true,
                skillName: cleanSkill,
                restoredVersion: target.version,
                recordedVersion: rollbackVersion,
                hash: target.hash,
            };
        });
    }

    function listSkillRevisions({ skillName = "", status = "" } = {}) {
        const store = loadStore();
        return store.revisions
            .filter(r => (!skillName || r.skillName === skillName) && (!status || r.status === status))
            .slice()
            .reverse();
    }

    function getSkillVersionHistory(skillName) {
        const store = loadStore();
        return (store.versions[skillName] || []).map(({ content: _omit, ...meta }) => meta);
    }

    return {
        DRAFT_MARKER_FILE,
        recordConsolidationDiff,
        listConsolidationDiffs,
        proposeSkillRevision,
        writeDraftMarker,
        clearDraftMarker,
        reviewSkillRevision,
        applyApprovedRevision,
        rollbackSkillRevision,
        listSkillRevisions,
        getSkillVersionHistory,
    };
}

module.exports = {
    DRAFT_MARKER_FILE,
    createSkillEvolutionManager,
};
