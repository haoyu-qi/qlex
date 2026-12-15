// Loaded by the two native smoke runners only, with a disposable data directory.
(async () => {
    async function waitFor(selector) {
        const until = Date.now() + 5000;
        while (Date.now() < until) {
            const el = document.querySelector(selector);
            if (el) return el;
            await new Promise(resolve => setTimeout(resolve, 25));
        }
        throw new Error("Timed out waiting for " + selector + ". " + document.querySelector("#notice")?.textContent);
    }

    const before = await window.qlex.getState();
    if (before.configured) throw new Error("Expected an empty smoke profile");
    (await waitFor('input[name="mode"][value="local"]')).click();
    (await waitFor('[data-action="continue"]')).click();
    await waitFor("#overviewStage:not(.hidden) > *");
    const after = await window.qlex.getState();
    if (!after.configured || after.pairing.mode !== "local" || after.edgeDockMode !== "autoHide") {
        throw new Error("Local onboarding did not persist");
    }
    const pages = ["link", "memory", "workspace", "status", "insights", "settings", "overview"];
    for (const page of pages) {
        document.querySelector('#qlexRail [data-rail="' + page + '"]').click();
        await waitFor("#" + page + "Stage:not(.hidden) > *");
    }

    let appearanceChanged = false;
    const unsubscribe = window.qlex.onStateChanged(state => {
        if (state.appearance.themePreset === "porcelain") appearanceChanged = true;
    });
    const updated = await window.qlex.updateAppearance({ themePreset: "porcelain" });
    if (updated.appearance.themePreset !== "porcelain") throw new Error("Appearance change failed");
    const { memoryArchive } = await window.qlex.compressMemory();
    const { daily, weekly, monthly } = memoryArchive.counts;
    if (!(daily && weekly && monthly)) throw new Error("Archive missing");
    const until = Date.now() + 2000;
    while (!appearanceChanged && Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    unsubscribe();
    if (!appearanceChanged) throw new Error("State change event missing");
    return { ok: true, runtime: after.runtime, pages: pages.length, daily, weekly, monthly };
})()
