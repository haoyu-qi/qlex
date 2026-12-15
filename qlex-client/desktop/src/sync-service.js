"use strict";

// A timeout bounds the caller's wait. The service doing the work retains its
// in-flight promise, so a retry cannot start a second transfer in parallel.
async function checked(operation, timeoutMs) {
    let timer;
    try {
        const result = await Promise.race([
            Promise.resolve().then(operation),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error("等待超时，后台任务可能仍在运行")), timeoutMs);
            }),
        ]);
        if (result?.phase === "error" || result?.phase === "partial" || result?.error) {
            throw new Error(result.error || "操作未完成");
        }
        return result;
    } finally {
        clearTimeout(timer);
    }
}

function summarizeSync(current, net, sk, mem) {
    if (current.phase === "syncing" || current.phase === "error") return current;
    if (sk.phase === "error" || mem.phase === "error" || net.syncMeta?.lastProjectsSync?.error) {
        return {
            phase: "error", label: "同步异常", time: current.time,
            detail: mem.error || sk.error || net.syncMeta?.lastProjectsSync?.error || "部分同步失败，点击重试",
        };
    }
    if (sk.conflicts > 0) {
        return { phase: "conflict", label: `冲突 ${sk.conflicts}`, detail: "部分本机 Skills 存在本地改动冲突", time: Math.max(current.time, sk.time || 0) };
    }
    if (net.mode === "endpoint" && net.endpoint?.status === "pending") {
        return { phase: "pending", label: "待确认", detail: "等待中心端确认配对", time: current.time };
    }
    if (net.mode === "center") {
        if (!net.online) return { phase: "offline", label: "中心未启动", detail: net.error || "请检查中心服务", time: current.time };
        const count = net.peers.filter(p => p.status === "pending").length;
        if (count) return { phase: "pending", label: `待确认 ${count}`, detail: `${count} 台新设备等待批准`, time: current.time };
    }
    if (net.mode === "endpoint" && !net.online) {
        return { phase: "offline", label: "中心离线", detail: "本机 Skills 与记忆仍可正常归档", time: current.time };
    }
    const time = Math.max(current.time, sk.localTime || 0, sk.time || 0, mem.lastRun || 0);
    if (time > 0) {
        const t = new Date(time).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
        return {
            phase: "synced", label: `已同步 ${t}`, time,
            detail: `技能 ${sk.uniqueSkills} · 记忆 ${mem.counts.daily}日/${mem.counts.weekly}周/${mem.counts.monthly}月`,
        };
    }
    return {
        phase: "idle", label: sk.missingLinks > 0 ? `待同步 ${sk.missingLinks}` : "立即同步",
        detail: sk.missingLinks > 0 ? `本机有 ${sk.missingLinks} 项工具技能待对齐` : "点击同步本机技能、用量与记忆归档",
        time: 0,
    };
}

function createSyncService({ store, pairing, usage, memoryArchive, skills, installSkill, tailscale, broadcast }) {
    let current = { phase: "idle", time: 0 };
    let running = null;
    let changingRole = false;

    function summary(net = pairing.view(), sk = skills.snapshot(), mem = memoryArchive.snapshot()) {
        return summarizeSync(current, net, sk, mem);
    }

    async function changeRole(operation) {
        if (changingRole || running) throw new Error("请等待当前同步或角色切换完成。");
        changingRole = true;
        try {
            await operation();
            if (!store.snapshot().configured) store.configure();
            current = { phase: "idle", time: 0 };
            return broadcast({ force: true });
        } finally {
            changingRole = false;
        }
    }

    function syncSkills() {
        const snap = store.snapshot();
        const net = pairing.view();
        if (snap.skillSyncEnabled && net.mode === "endpoint" && net.endpoint?.status === "connected" && net.online) {
            return checked(() => skills.refresh(pairing, snap.localSkillNamespaces), 60_000);
        }
        return checked(() => skills.syncLocalAsync(snap.localSkillNamespaces), 60_000);
    }

    async function execute() {
        const failures = [];
        const report = (label, detail) => {
            current = { phase: "syncing", label, detail, time: current.time };
            broadcast({ force: true });
        };
        async function step(name, operation, timeoutMs) {
            try {
                await checked(operation, timeoutMs);
                return true;
            } catch (err) {
                failures.push(`${name}失败（${err?.message || err}）`);
                return false;
            }
        }

        try {
            report("1/4 采集刷新…", "正在刷新本机 Agent 用量与会话");
            if (pairing.view().mode !== "local") await step("配对刷新", () => pairing.refresh(), 10_000);
            const collected = await step("用量采集", () => usage.refresh(), 30_000);
            if (collected && store.snapshot().memoryAutoCompress !== false) {
                report("2/4 记忆归档…", "正在归档新采集的会话");
                await step("记忆归档", () => memoryArchive.compressNow(), 25_000);
            }

            const net = pairing.view();
            if (net.mode === "endpoint" && net.endpoint?.status === "connected") {
                report("3/4 中心同步…", "正在与中心节点双向同步记忆与项目");
                await Promise.all([
                    step("记忆同步", () => pairing.syncMemory({ reason: "manual" }), 25_000),
                    step("项目同步", () => pairing.syncProjects(), 65_000),
                ]);
            } else if (net.mode !== "endpoint") {
                await step("项目刷新", () => pairing.syncProjects(), 20_000);
            }

            report("4/4 对齐技能…", "正在检查本机及中心 Skills");
            const snap = store.snapshot();
            if (snap.skillSyncEnabled) {
                await step("记忆技能安装", () => {
                    const { failed } = installSkill();
                    if (failed.length) throw new Error(failed.map(f => f.namespace).join("、"));
                }, 10_000);
                try { await syncSkills(); }
                catch (err) { failures.push(`技能同步失败（${err.message}）`); }
            } else {
                await step("技能扫描", () => skills.scanLocalAsync(snap.localSkillNamespaces), 60_000);
            }
            void tailscale.refreshAndDiscover().catch(err => console.warn("QLEX discovery:", err.message));
        } catch (err) {
            failures.push(err?.message || "同步过程中出现异常");
        }
        current = failures.length
            ? { phase: "error", label: "同步异常", detail: failures.join("；"), time: current.time }
            : { phase: "synced", time: Date.now() };
        return broadcast({ force: true });
    }

    function run() {
        if (changingRole) return Promise.reject(new Error("设备角色正在切换，请稍候。"));
        running ??= Promise.resolve().then(execute).finally(() => { running = null; });
        return running;
    }

    return { run, summary, changeRole, syncSkills, busy: () => Boolean(running || changingRole) };
}

module.exports = { createSyncService, checked };
