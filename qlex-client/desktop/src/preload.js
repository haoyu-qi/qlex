"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");

// Share the same unsubscribe contract as the Tauri adapter. Never return
// ipcRenderer or forward Electron's event object through the context bridge.
function subscribe(channel, callback) {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, value) => callback(value);
    electron_1.ipcRenderer.on(channel, listener);
    return () => { electron_1.ipcRenderer.removeListener(channel, listener); };
}

electron_1.contextBridge.exposeInMainWorld("qlex", {
    // Core state & navigation
    getState: () => electron_1.ipcRenderer.invoke("qlex:state"),
    onNavigate: (fn) => subscribe("qlex:navigate", fn),
    onStateChanged: (fn) => subscribe("qlex:state-changed", fn),

    // Unified sync button with live status
    syncNow: () => electron_1.ipcRenderer.invoke("qlex:sync-now"),

    // Appearance & native glass material
    updateAppearance: (patch) => electron_1.ipcRenderer.invoke("qlex:update-appearance", patch),
    getNativeMaterial: () => electron_1.ipcRenderer.invoke("qlex:native-material"),
    onNativeMaterial: (fn) => subscribe("appearance:nativeMaterial", fn),

    // Window controls (frameless native glass chrome & Win11 caption controls)
    minimizeWindow: () => electron_1.ipcRenderer.invoke("qlex:window-minimize"),
    maximizeWindow: () => electron_1.ipcRenderer.invoke("qlex:window-maximize"),
    isMaximizedWindow: () => electron_1.ipcRenderer.invoke("qlex:window-is-maximized"),
    onMaximizeChanged: (fn) => subscribe("qlex:maximize-changed", fn),
    closeWindow: () => electron_1.ipcRenderer.invoke("qlex:window-close"),
    togglePinWindow: () => electron_1.ipcRenderer.invoke("qlex:window-toggle-pin"),
    setWindowFullscreen: (fullscreen) => electron_1.ipcRenderer.invoke("qlex:window-set-fullscreen", Boolean(fullscreen)),
    getWindowFullscreen: () => electron_1.ipcRenderer.invoke("qlex:window-get-fullscreen"),
    onFullscreenChanged: (fn) => subscribe("qlex:fullscreen-changed", fn),
    openMainPage: (page) => electron_1.ipcRenderer.invoke("qlex:open-main-page", page),
    closeMenubarPopover: () => electron_1.ipcRenderer.invoke("qlex:close-menubar-popover"),
    resizeMenubarPopover: (height) => electron_1.ipcRenderer.invoke("qlex:resize-menubar-popover", height),
    onMenubarShown: (fn) => subscribe("qlex:menubar-shown", fn),
    openDashboard: (tab) => electron_1.ipcRenderer.invoke("qlex:open-dashboard", tab),
    onDashboardTab: (fn) => subscribe("qlex:dashboard-tab", fn),

    // Edge Dock (hover-to-reveal autoHide / always)
    setEdgeDock: (side) => electron_1.ipcRenderer.invoke("qlex:set-edge-dock", side),
    setEdgeDockMode: (mode) => electron_1.ipcRenderer.invoke("qlex:set-edge-dock-mode", mode),
    dockState: () => electron_1.ipcRenderer.invoke("qlex:dock-state"),
    dockPin: (item) => electron_1.ipcRenderer.invoke("qlex:dock-pin", item),
    dockDismiss: () => electron_1.ipcRenderer.invoke("qlex:dock-dismiss"),
    dockSyncNow: () => electron_1.ipcRenderer.invoke("qlex:dock-sync"),
    dockCompressMemory: () => electron_1.ipcRenderer.invoke("qlex:dock-compress-memory"),
    onDockPresentation: (fn) => subscribe("qlex:dock-presentation", fn),
    dockOpen: (page) => electron_1.ipcRenderer.invoke("qlex:dock-open", page),

    // Usage, quotas & collector diagnostics
    refreshUsage: () => electron_1.ipcRenderer.invoke("qlex:refresh-usage"),
    usagePeriod: (days) => electron_1.ipcRenderer.invoke("qlex:usage-period", days),
    setCollectorPath: (source, dir) => electron_1.ipcRenderer.invoke("qlex:set-collector-path", { source, dir }),

    // Tailscale SDK & Auto-Discovery
    tailscaleScan: () => electron_1.ipcRenderer.invoke("qlex:tailscale-scan"),
    tailscaleStartEmbedded: (input) => electron_1.ipcRenderer.invoke("qlex:tailscale-start-embedded", input),
    tailscaleStopEmbedded: () => electron_1.ipcRenderer.invoke("qlex:tailscale-stop-embedded"),
    tailscaleOpenAuth: () => electron_1.ipcRenderer.invoke("qlex:tailscale-open-auth"),

    // Version Download & Update Push Channel
    updateCheck: (force) => electron_1.ipcRenderer.invoke("qlex:update-check", force),
    updateDownload: () => electron_1.ipcRenderer.invoke("qlex:update-download"),
    updateInstall: () => electron_1.ipcRenderer.invoke("qlex:update-install"),
    updateOpenRelease: () => electron_1.ipcRenderer.invoke("qlex:update-open-release"),
    setUpdateChannel: (channel) => electron_1.ipcRenderer.invoke("qlex:set-update-channel", channel),
    setAutoUpdates: (enabled) => electron_1.ipcRenderer.invoke("qlex:set-auto-updates", enabled),

    // Skills sync (local multi-tool + center/endpoint + conflict resolution)
    setSkillSync: (enabled) => electron_1.ipcRenderer.invoke("qlex:set-skill-sync", enabled),
    setSkillNamespaces: (namespaces) => electron_1.ipcRenderer.invoke("qlex:set-skill-namespaces", namespaces),
    setSkillSyncPolicy: (patch) => electron_1.ipcRenderer.invoke("qlex:set-skill-sync-policy", patch),
    toggleSkillExcluded: (name, excluded) => electron_1.ipcRenderer.invoke("qlex:toggle-skill-excluded", { name, excluded }),
    syncLocalSkills: () => electron_1.ipcRenderer.invoke("qlex:sync-local-skills"),
    resolveSkillConflict: (name, sourceNs) => electron_1.ipcRenderer.invoke("qlex:resolve-skill-conflict", { name, sourceNs }),
    resolveAllSkillConflicts: (strategy) => electron_1.ipcRenderer.invoke("qlex:resolve-all-skill-conflicts", strategy),
    repairSkillAnomalies: () => electron_1.ipcRenderer.invoke("qlex:repair-skill-anomalies"),
    openSkillBackupDir: () => electron_1.ipcRenderer.invoke("qlex:open-skill-backup-dir"),
    openSkillDir: (namespace) => electron_1.ipcRenderer.invoke("qlex:open-skill-dir", namespace),

    // Cognitive memory engine (Mem0 / Hindsight / memU / Cognee / Graphiti / OpenViking + Daily/Weekly/Monthly)
    compressMemory: () => electron_1.ipcRenderer.invoke("qlex:compress-memory"),
    readMemoryArchive: (kind, key) => electron_1.ipcRenderer.invoke("qlex:read-memory-archive", { kind, key }),
    memoryRecall: (input) => electron_1.ipcRenderer.invoke("qlex:memory-recall", input),
    memoryRetain: (input) => electron_1.ipcRenderer.invoke("qlex:memory-retain", input),
    memoryLesson: (input) => electron_1.ipcRenderer.invoke("qlex:memory-lesson", input),
    memoryReflect: (input) => electron_1.ipcRenderer.invoke("qlex:memory-reflect", input),
    memoryAutoForget: (input) => electron_1.ipcRenderer.invoke("qlex:memory-auto-forget", input),
    memoryProfile: (input) => electron_1.ipcRenderer.invoke("qlex:memory-profile", input),
    memoryDiagnose: () => electron_1.ipcRenderer.invoke("qlex:memory-diagnose"),
    memoryGraph: (input) => electron_1.ipcRenderer.invoke("qlex:memory-graph", input),
    memoryGraph3D: (input) => electron_1.ipcRenderer.invoke("qlex:memory-graph-3d", input),
    memoryBrowse: (input) => electron_1.ipcRenderer.invoke("qlex:memory-browse", input),
    memoryForget: (input) => electron_1.ipcRenderer.invoke("qlex:memory-forget", input),
    setMemoryEmbeddingConfig: (patch) => electron_1.ipcRenderer.invoke("qlex:set-memory-embedding-config", patch),
    testMemoryEmbedding: (override) => electron_1.ipcRenderer.invoke("qlex:test-memory-embedding", override),
    reindexMemoryEmbeddings: (opts) => electron_1.ipcRenderer.invoke("qlex:reindex-memory-embeddings", opts),
    migrateMemoryHindsight: (opts) => electron_1.ipcRenderer.invoke("qlex:migrate-memory-hindsight", opts),
    installMemorySkill: () => electron_1.ipcRenderer.invoke("qlex:install-memory-skill"),
    memorySkillStatus: () => electron_1.ipcRenderer.invoke("qlex:memory-skill-status"),
    memorySkillDoctor: (opts) => electron_1.ipcRenderer.invoke("qlex:memory-skill-doctor", opts),
    memoryContextAssemble: (input) => electron_1.ipcRenderer.invoke("qlex:memory-context-assemble", input),
    memoryIndexResources: (input) => electron_1.ipcRenderer.invoke("qlex:memory-index-resources", input),
    skillEvolutionList: (input) => electron_1.ipcRenderer.invoke("qlex:skill-evolution-list", input),
    skillEvolutionPropose: (input) => electron_1.ipcRenderer.invoke("qlex:skill-evolution-propose", input),
    skillEvolutionReview: (input) => electron_1.ipcRenderer.invoke("qlex:skill-evolution-review", input),
    memoryRawIngest: (input) => electron_1.ipcRenderer.invoke("qlex:memory-raw-ingest", input),
    memoryRawReconcile: (input) => electron_1.ipcRenderer.invoke("qlex:memory-raw-reconcile", input),
    memoryRawSessions: (input) => electron_1.ipcRenderer.invoke("qlex:memory-raw-sessions", input),
    memoryRawInspect: (input) => electron_1.ipcRenderer.invoke("qlex:memory-raw-inspect", input),
    memoryRawMigrate: (input) => electron_1.ipcRenderer.invoke("qlex:memory-raw-migrate", input),
    memoryRawCutover: (input) => electron_1.ipcRenderer.invoke("qlex:memory-raw-cutover", input),
    chooseMemoryDir: () => electron_1.ipcRenderer.invoke("qlex:choose-memory-dir"),
    openMemoryDir: () => electron_1.ipcRenderer.invoke("qlex:open-memory-dir"),
    openMemoryFile: (kind, key) => electron_1.ipcRenderer.invoke("qlex:open-memory-file", { kind, key }),
    setMemoryAutoCompress: (enabled) => electron_1.ipcRenderer.invoke("qlex:set-memory-auto", enabled),
    setMemoryDailySettleTime: (hhmm) => electron_1.ipcRenderer.invoke("qlex:set-memory-daily-time", hhmm),
    setMemoryLlmConfig: (patch) => electron_1.ipcRenderer.invoke("qlex:set-memory-llm-config", patch),
    testMemoryLlm: (override) => electron_1.ipcRenderer.invoke("qlex:test-memory-llm", override),
    consolidateMemoryNow: (opts) => electron_1.ipcRenderer.invoke("qlex:consolidate-memory-now", opts),
    readConsolidationReport: () => electron_1.ipcRenderer.invoke("qlex:read-consolidation-report"),

    // Pairing & device roles
    configureLocal: () => electron_1.ipcRenderer.invoke("qlex:configure-local"),
    enableCenter: () => electron_1.ipcRenderer.invoke("qlex:enable-center"),
    joinCenter: (code) => electron_1.ipcRenderer.invoke("qlex:join-center", code),
    useLocal: () => electron_1.ipcRenderer.invoke("qlex:use-local"),
    refreshPairing: () => electron_1.ipcRenderer.invoke("qlex:refresh-pairing"),
    createInvite: (host) => electron_1.ipcRenderer.invoke("qlex:create-invite", host),
    copyInvite: () => electron_1.ipcRenderer.invoke("qlex:copy-invite"),
    approveDevice: (id) => electron_1.ipcRenderer.invoke("qlex:approve-device", id),
    removeDevice: (id) => electron_1.ipcRenderer.invoke("qlex:remove-device", id),

    // Projects & cross-device project sync
    chooseProject: () => electron_1.ipcRenderer.invoke("qlex:choose-project"),
    chooseProjectSyncDir: () => electron_1.ipcRenderer.invoke("qlex:choose-project-sync-dir"),
    openProjectSyncDir: () => electron_1.ipcRenderer.invoke("qlex:open-project-sync-dir"),
    setAutoSaveProjects: (enabled) => electron_1.ipcRenderer.invoke("qlex:set-auto-save-projects", enabled),
    bindRemoteProject: (syncId, directory) => electron_1.ipcRenderer.invoke("qlex:bind-remote-project", directory ? { syncId, directory } : syncId),
    syncMemoryNow: () => electron_1.ipcRenderer.invoke("qlex:sync-memory-now"),
    syncProjectsNow: () => electron_1.ipcRenderer.invoke("qlex:sync-projects-now"),
    addDiscoveredProject: (directory) => electron_1.ipcRenderer.invoke("qlex:add-discovered-project", directory),
    openDiscoveredProject: (directory) => electron_1.ipcRenderer.invoke("qlex:open-discovered-project", directory),
    openProject: (id) => electron_1.ipcRenderer.invoke("qlex:open-project", id),
    renameProject: (id, name) => electron_1.ipcRenderer.invoke("qlex:rename-project", { id, name }),
    removeProject: (id) => electron_1.ipcRenderer.invoke("qlex:remove-project", id),
    setKeepRunning: (enabled) => electron_1.ipcRenderer.invoke("qlex:keep-running", enabled),
});
