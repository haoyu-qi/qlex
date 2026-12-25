"use strict";

(function initQlexTauriBridge() {
    if (typeof window === "undefined") return;
    if (window.qlex) return;

    const internals = window.__TAURI_INTERNALS__;
    const tauri = window.__TAURI__;
    if (!internals && !tauri) return;

    const invoke =
        (tauri && tauri.core && typeof tauri.core.invoke === "function" && tauri.core.invoke.bind(tauri.core)) ||
        (internals && typeof internals.invoke === "function" && internals.invoke.bind(internals)) ||
        null;

    if (!invoke) return;

    const bridge = (method, params = null) =>
        invoke("qlex_bridge_call", { method, params });

    function listenEvent(eventName, fn) {
        if (typeof fn !== "function") return () => {};
        let active = true;
        const handle = event => { if (active) fn(event?.payload); };
        let handlerId;
        async function subscribe() {
            if (typeof tauri?.event?.listen === "function") {
                return tauri.event.listen(eventName, handle);
            }
            if (typeof internals?.transformCallback !== "function") return;
            handlerId = internals.transformCallback(handle);
            const eventId = await invoke("plugin:event|listen", {
                event: eventName,
                target: { kind: "Any" },
                handler: handlerId,
            });
            return () => invoke("plugin:event|unlisten", { event: eventName, eventId });
        }
        function release() {
            if (handlerId !== undefined) internals.unregisterCallback?.(handlerId);
            handlerId = undefined;
        }
        const ready = subscribe().catch(error => {
            release();
            console.warn("QLEX event subscription failed", eventName, error);
        });
        return () => {
            if (!active) return;
            active = false;
            void ready.then(unlisten => unlisten?.())
                .catch(error => console.warn("QLEX event cleanup failed", eventName, error))
                .finally(release);
        };
    }

    // The Rust shell does not create an Edge Dock window yet.
    const dockUnavailable = () => Promise.reject(new Error("当前 Tauri 版暂不支持侧边吸附。"));

    window.qlex = {
        // Core state & navigation
        getState: () => invoke("qlex_state"),
        onNavigate: (fn) => listenEvent("qlex://navigate", fn),
        onStateChanged: (fn) => listenEvent("qlex://state-changed", fn),

        // Unified sync button with live status
        syncNow: () => invoke("qlex_sync_now"),

        // Appearance & native material
        updateAppearance: (patch) => invoke("qlex_update_appearance", { patch }),
        getNativeMaterial: () => invoke("qlex_native_material"),
        onNativeMaterial: (fn) => listenEvent("qlex://native-material", fn),

        // Window controls (frameless native glass / Win11 Fluent chrome)
        minimizeWindow: () => invoke("qlex_window_minimize"),
        maximizeWindow: () => invoke("qlex_window_maximize"),
        isMaximizedWindow: () => invoke("qlex_window_is_maximized"),
        closeWindow: () => invoke("qlex_window_close"),
        togglePinWindow: () => invoke("qlex_window_toggle_pin"),
        setWindowFullscreen: (fullscreen) => invoke("qlex_window_set_fullscreen", { fullscreen: Boolean(fullscreen) }),
        getWindowFullscreen: () => invoke("qlex_window_get_fullscreen"),
        onFullscreenChanged: (fn) => listenEvent("qlex://fullscreen-changed", fn),
        onMaximizeChanged: (fn) => listenEvent("qlex://maximize-changed", fn),
        openMainPage: (page) => invoke("qlex_open_main_page", { page }),
        closeMenubarPopover: () => invoke("qlex_close_menubar_popover"),
        resizeMenubarPopover: (height) => invoke("qlex_resize_menubar_popover", { height }),
        onMenubarShown: (fn) => listenEvent("qlex://menubar-shown", () => { if (typeof fn === "function") fn(); }),
        openDashboard: (tab) => invoke("qlex_open_dashboard", { tab }),
        onDashboardTab: (fn) => listenEvent("qlex://dashboard-tab", fn),

        // Edge Dock (hover-to-reveal autoHide / always)
        setEdgeDock: dockUnavailable,
        setEdgeDockMode: dockUnavailable,
        dockState: () => bridge("qlex:dock-state"),
        dockPin: dockUnavailable,
        dockDismiss: dockUnavailable,
        dockSyncNow: () => invoke("qlex_sync_now").then(() => bridge("qlex:dock-state")),
        dockCompressMemory: () => bridge("qlex:compress-memory").then(() => bridge("qlex:dock-state")),
        onDockPresentation: (handler) => listenEvent("qlex://dock-presentation", handler),
        dockOpen: (page) => invoke("qlex_open_main_page", { page }),

        // Usage, quotas & collector diagnostics
        refreshUsage: () => bridge("qlex:refresh-usage"),
        usagePeriod: (days) => bridge("qlex:usage-period", days),
        setCollectorPath: (source, dir) => bridge("qlex:set-collector-path", { source, dir }),

        // Tailscale SDK & Auto-Discovery
        tailscaleScan: () => bridge("qlex:tailscale-scan"),
        tailscaleStartEmbedded: (input) => bridge("qlex:tailscale-start-embedded", input),
        tailscaleStopEmbedded: () => bridge("qlex:tailscale-stop-embedded"),
        tailscaleOpenAuth: () => bridge("qlex:tailscale-open-auth"),

        // Version Download & Update Push Channel
        updateCheck: (force) => bridge("qlex:update-check", force),
        updateDownload: () => bridge("qlex:update-download"),
        updateInstall: () => bridge("qlex:update-install"),
        updateOpenRelease: () => bridge("qlex:update-open-release"),
        setUpdateChannel: (channel) => bridge("qlex:set-update-channel", channel),
        setAutoUpdates: (enabled) => bridge("qlex:set-auto-updates", enabled),

        // Skills sync
        setSkillSync: (enabled) => bridge("qlex:set-skill-sync", enabled),
        setSkillNamespaces: (namespaces) => bridge("qlex:set-skill-namespaces", namespaces),
        setSkillSyncPolicy: (patch) => bridge("qlex:set-skill-sync-policy", patch),
        toggleSkillExcluded: (name, excluded) => bridge("qlex:toggle-skill-excluded", { name, excluded }),
        syncLocalSkills: () => bridge("qlex:sync-local-skills"),
        resolveSkillConflict: (name, sourceNs) => bridge("qlex:resolve-skill-conflict", { name, sourceNs }),
        resolveAllSkillConflicts: (strategy) => bridge("qlex:resolve-all-skill-conflicts", strategy),
        repairSkillAnomalies: () => bridge("qlex:repair-skill-anomalies"),
        openSkillBackupDir: () => bridge("qlex:open-skill-backup-dir"),
        openSkillDir: (namespace) => bridge("qlex:open-skill-dir", namespace),

        // Cognitive memory engine
        compressMemory: () => bridge("qlex:compress-memory"),
        readMemoryArchive: (kind, key) => bridge("qlex:read-memory-archive", { kind, key }),
        memoryRecall: (input) => bridge("qlex:memory-recall", input),
        memoryRetain: (input) => bridge("qlex:memory-retain", input),
        memoryLesson: (input) => bridge("qlex:memory-lesson", input),
        memoryReflect: (input) => bridge("qlex:memory-reflect", input),
        memoryAutoForget: (input) => bridge("qlex:memory-auto-forget", input),
        memoryProfile: (input) => bridge("qlex:memory-profile", input),
        memoryDiagnose: () => bridge("qlex:memory-diagnose"),
        memoryGraph: (input) => bridge("qlex:memory-graph", input),
        memoryGraph3D: (input) => bridge("qlex:memory-graph-3d", input),
        memoryBrowse: (input) => bridge("qlex:memory-browse", input),
        memoryForget: (input) => bridge("qlex:memory-forget", input),
        setMemoryEmbeddingConfig: (patch) => bridge("qlex:set-memory-embedding-config", patch),
        testMemoryEmbedding: (override) => bridge("qlex:test-memory-embedding", override),
        reindexMemoryEmbeddings: (opts) => bridge("qlex:reindex-memory-embeddings", opts),
        migrateMemoryHindsight: (opts) => bridge("qlex:migrate-memory-hindsight", opts),
        installMemorySkill: () => bridge("qlex:install-memory-skill"),
        memorySkillStatus: () => bridge("qlex:memory-skill-status"),
        memorySkillDoctor: (opts) => bridge("qlex:memory-skill-doctor", opts),
        memoryContextAssemble: (input) => bridge("qlex:memory-context-assemble", input),
        memoryIndexResources: (input) => bridge("qlex:memory-index-resources", input),
        skillEvolutionList: (input) => bridge("qlex:skill-evolution-list", input),
        skillEvolutionPropose: (input) => bridge("qlex:skill-evolution-propose", input),
        skillEvolutionReview: (input) => bridge("qlex:skill-evolution-review", input),
        memoryRawIngest: (input) => bridge("qlex:memory-raw-ingest", input),
        memoryRawReconcile: (input) => bridge("qlex:memory-raw-reconcile", input),
        memoryRawSessions: (input) => bridge("qlex:memory-raw-sessions", input),
        memoryRawInspect: (input) => bridge("qlex:memory-raw-inspect", input),
        memoryRawMigrate: (input) => bridge("qlex:memory-raw-migrate", input),
        memoryRawCutover: (input) => bridge("qlex:memory-raw-cutover", input),
        chooseMemoryDir: () => bridge("qlex:choose-memory-dir"),
        openMemoryDir: () => bridge("qlex:open-memory-dir"),
        openMemoryFile: (kind, key) => bridge("qlex:open-memory-file", { kind, key }),
        setMemoryAutoCompress: (enabled) => bridge("qlex:set-memory-auto", enabled),
        setMemoryDailySettleTime: (hhmm) => bridge("qlex:set-memory-daily-time", hhmm),
        setMemoryLlmConfig: (patch) => bridge("qlex:set-memory-llm-config", patch),
        testMemoryLlm: (override) => bridge("qlex:test-memory-llm", override),
        consolidateMemoryNow: (opts) => bridge("qlex:consolidate-memory-now", opts),
        readConsolidationReport: () => bridge("qlex:read-consolidation-report"),

        // Pairing & device roles
        configureLocal: () => bridge("qlex:configure-local"),
        enableCenter: () => bridge("qlex:enable-center"),
        joinCenter: (code) => bridge("qlex:join-center", code),
        useLocal: () => bridge("qlex:use-local"),
        refreshPairing: () => bridge("qlex:refresh-pairing"),
        createInvite: (host) => bridge("qlex:create-invite", host),
        copyInvite: () => bridge("qlex:copy-invite"),
        approveDevice: (id) => bridge("qlex:approve-device", id),
        removeDevice: (id) => bridge("qlex:remove-device", id),

        // Projects & cross-device project sync
        chooseProject: () => bridge("qlex:choose-project"),
        chooseProjectSyncDir: () => bridge("qlex:choose-project-sync-dir"),
        openProjectSyncDir: () => bridge("qlex:open-project-sync-dir"),
        setAutoSaveProjects: (enabled) => bridge("qlex:set-auto-save-projects", enabled),
        bindRemoteProject: (syncId, directory) => bridge("qlex:bind-remote-project", directory ? { syncId, directory } : syncId),
        syncMemoryNow: () => bridge("qlex:sync-memory-now"),
        syncProjectsNow: () => bridge("qlex:sync-projects-now"),
        addDiscoveredProject: (directory) => bridge("qlex:add-discovered-project", directory),
        openDiscoveredProject: (directory) => bridge("qlex:open-discovered-project", directory),
        openProject: (id) => bridge("qlex:open-project", id),
        renameProject: (id, name) => bridge("qlex:rename-project", { id, name }),
        removeProject: (id) => bridge("qlex:remove-project", id),
        setKeepRunning: (enabled) => bridge("qlex:keep-running", enabled),
    };
})();
