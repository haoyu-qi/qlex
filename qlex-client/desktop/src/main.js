"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const node_child_process_1 = require("node:child_process");
const node_fs_1 = require("node:fs");
const node_os_1 = require("node:os");
const node_path_1 = require("node:path");
const node_url_1 = require("node:url");
const smoke = process.argv.includes("--qlex-smoke");
const smokeDirectory = smoke ? (0, node_fs_1.mkdtempSync)((0, node_path_1.join)((0, node_os_1.tmpdir)(), "qlex-smoke-")) : undefined;
if (smokeDirectory) {
    process.env.HOME = process.env.USERPROFILE = smokeDirectory;
    process.env.CODEX_HOME = node_path_1.join(smokeDirectory, ".codex");
    process.env.QLEX_MEMORY_DIR = node_path_1.join(smokeDirectory, "memory");
}
const { createDesktopRuntime } = require("./desktop-runtime");
const { createEdgeDock } = require("./edge-dock");
const { createTrayAnimator } = require("./tray-animator");
const APP_VERSION = require("../../package.json").version;
const {
    attachNativeMaterialVisibility,
    syncNativeMaterialVisibility,
    getNativeMaterialState,
} = require("../vendor/token-monitor/nativeMaterialVisibility");
const {
    isLiquidGlassBackdrop,
    liquidGlassStyle,
    liquidGlassTint,
} = require("../vendor/token-monitor/macBackdropMode");

const uiPath = (0, node_path_1.join)(__dirname, "../ui/index.html");
const uiUrl = (0, node_url_1.pathToFileURL)(uiPath).href;
const dashboardPath = (0, node_path_1.join)(__dirname, "../ui/dashboard.html");
const dashboardUrl = (0, node_url_1.pathToFileURL)(dashboardPath).href;
const menubarPath = (0, node_path_1.join)(__dirname, "../ui/menubar.html");
const menubarUrl = (0, node_url_1.pathToFileURL)(menubarPath).href;
const dockPath = (0, node_path_1.join)(__dirname, "../ui/dock.html");
const dockUrl = (0, node_url_1.pathToFileURL)(dockPath).href;
const logo = (0, node_path_1.join)(electron_1.app.getAppPath(), "docs/assets/brand/logo.png");
const trayLogo = (0, node_path_1.join)(electron_1.app.getAppPath(), "docs/assets/brand/tray-icon.png");
const trayFramesDir = (0, node_path_1.join)(electron_1.app.getAppPath(), "docs/assets/brand/tray-frames");

const DEFAULT_WINDOW = { width: 1080, height: 720 };
const MENUBAR_POPOVER = { width: 368, height: 568 };
const WINDOW_LIMITS = { minWidth: 880, minHeight: 620 };
const MAX_RESTORED_BOUNDS = { width: 2200, height: 1500 };
const LIQUID_GLASS_SUPPORTED = process.platform === "darwin" && Number.parseInt(node_os_1.release(), 10) >= 25;

let client;
let store;
let updater;
let edgeDock;

let window;
let dashboardWindow;
let menubarWindow;
let lastMenubarShowAt = 0;
let tray;
let trayAnimator;
let trayContextMenu;
let trayStatus;
let queuedPage;
let persistBoundsTimer;
let windowPreFullscreenBounds = null;
let quitting = false;

electron_1.app.setName("QLEX");
if (!smoke) {
    process.on("unhandledRejection", (reason) => {
        console.warn("QLEX unhandledRejection:", reason?.message || reason);
    });
}
if (smokeDirectory)
    electron_1.app.setPath("userData", smokeDirectory);

function isLightPreset(appearance) {
    return appearance?.themePreset === "porcelain";
}

function themeWindowBackground(appearance) {
    const preset = appearance?.themePreset || "default";
    if (preset === "porcelain") return "#f6f7f9";
    if (preset === "obsidian") return "#0b0c0e";
    return "#1e232c";
}

function isWindowFullscreenLike(target = window) {
    if (!target || target.isDestroyed()) return false;
    return Boolean(
        (typeof target.isSimpleFullScreen === "function" && target.isSimpleFullScreen()) ||
        target.isFullScreen() ||
        target.isMaximized()
    );
}

function notifyFullscreenState(target = window) {
    if (!target || target.isDestroyed()) return false;
    const fullscreen = isWindowFullscreenLike(target);
    syncNativeMaterialVisibility(target, nativeMaterialOptions(store?.snapshot().appearance, false, target));
    if (!target.webContents.isLoadingMainFrame()) {
        target.webContents.send("qlex:fullscreen-changed", { fullscreen });
        target.webContents.send("qlex:maximize-changed", { maximized: target.isMaximized() });
    }
    return fullscreen;
}

function setMainWindowFullscreen(enable) {
    if (!window || window.isDestroyed()) return { fullscreen: false };
    const want = Boolean(enable);
    const currently = isWindowFullscreenLike(window);
    if (want && !currently) {
        windowPreFullscreenBounds = window.getBounds();
    }
    if (process.platform === "darwin") {
        if (want) {
            window.setSimpleFullScreen(true);
        } else {
            if (window.isSimpleFullScreen()) window.setSimpleFullScreen(false);
            if (window.isFullScreen()) window.setFullScreen(false);
            if (window.isMaximized()) window.unmaximize();
            if (windowPreFullscreenBounds) {
                const b = windowPreFullscreenBounds;
                windowPreFullscreenBounds = null;
                setTimeout(() => {
                    if (window && !window.isDestroyed() && !isWindowFullscreenLike(window)) {
                        window.setBounds(b, false);
                    }
                }, 40);
            }
        }
    } else {
        window.setFullScreen(want);
        if (!want && window.isMaximized()) window.unmaximize();
    }
    const fullscreen = notifyFullscreenState(window);
    return { fullscreen };
}

function nativeMaterialOptions(appearance = store?.snapshot().appearance, dashboard = false, targetWin = null) {
    const a = appearance || state_1.DEFAULT_APPEARANCE;
    const flatCorners = Boolean(targetWin && isWindowFullscreenLike(targetWin));
    return {
        enabled: a.systemGlass !== false,
        liquidGlass: isLiquidGlassBackdrop(a.macBackdrop),
        style: liquidGlassStyle(a.macBackdrop),
        tintOpacity: liquidGlassTint(a, a.macBackdrop),
        opaque: dashboard && a.dashboardFlat === true,
        reducedTransparency: electron_1.nativeTheme.prefersReducedTransparency === true,
        highContrast: electron_1.nativeTheme.shouldUseHighContrastColors === true,
        dark: !isLightPreset(a),
        radius: flatCorners ? 0 : 14,
    };
}

function applyAllNativeMaterials(appearance = store?.snapshot().appearance) {
    const winBg = process.platform === "win32" ? themeWindowBackground(appearance) : null;
    if (window && !window.isDestroyed()) {
        if (winBg) window.setBackgroundColor(winBg);
        syncNativeMaterialVisibility(window, nativeMaterialOptions(appearance, false, window));
        window.setAlwaysOnTop(Boolean(appearance?.alwaysOnTop), appearance?.alwaysOnTop ? "floating" : "normal");
    }
    if (dashboardWindow && !dashboardWindow.isDestroyed()) {
        if (winBg) dashboardWindow.setBackgroundColor(winBg);
        syncNativeMaterialVisibility(dashboardWindow, nativeMaterialOptions(appearance, true));
    }
    if (menubarWindow && !menubarWindow.isDestroyed()) {
        if (winBg) menubarWindow.setBackgroundColor(winBg);
        syncNativeMaterialVisibility(menubarWindow, nativeMaterialOptions(appearance, false));
    }
    edgeDock?.syncMaterial();
}

function desktopState() {
    return client.desktopState();
}

function onState(payload) {
    updateTray(payload);
    for (const target of [window, dashboardWindow, menubarWindow]) {
        if (target && !target.isDestroyed()) target.webContents.send("qlex:state-changed", payload);
    }
}

function persistBoundsSoon() {
    clearTimeout(persistBoundsTimer);
    persistBoundsTimer = setTimeout(() => {
        if (!window || window.isDestroyed() || window.isMinimized() || isWindowFullscreenLike(window)) return;
        const b = window.getBounds();
        store.setWindowBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
    }, 350);
}

function restoredBounds() {
    const saved = store.snapshot().windowBounds;
    if (!saved || typeof saved.width !== "number" || saved.width < WINDOW_LIMITS.minWidth) return DEFAULT_WINDOW;
    const upgradedWidth = saved.width < DEFAULT_WINDOW.width && saved.height < 680 ? DEFAULT_WINDOW.width : saved.width;
    const upgradedHeight = saved.height < 680 ? DEFAULT_WINDOW.height : saved.height;
    const width = Math.min(MAX_RESTORED_BOUNDS.width, Math.max(WINDOW_LIMITS.minWidth, upgradedWidth));
    const height = Math.min(MAX_RESTORED_BOUNDS.height, Math.max(WINDOW_LIMITS.minHeight, upgradedHeight));
    if (typeof saved.x === "number" && typeof saved.y === "number") {
        const display = electron_1.screen.getDisplayMatching({ x: saved.x, y: saved.y, width, height });
        const area = display?.workArea;
        if (area) {
            const x = Math.max(area.x - width + 120, Math.min(area.x + area.width - 120, saved.x));
            const y = Math.max(area.y, Math.min(area.y + area.height - 120, saved.y));
            return { x, y, width, height };
        }
    }
    return { width, height };
}

function showWindow() {
    if (window && !window.isDestroyed()) {
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
        return window;
    }
    const bounds = restoredBounds();
    const appearance = store.snapshot().appearance;
    const isWin = process.platform === "win32";
    const created = new electron_1.BrowserWindow({
        width: bounds.width,
        height: bounds.height,
        ...(typeof bounds.x === "number" ? { x: bounds.x, y: bounds.y } : {}),
        ...WINDOW_LIMITS,
        title: "QLEX",
        icon: logo,
        frame: false,
        transparent: !isWin,
        resizable: true,
        ...(isWin ? { thickFrame: true, autoHideMenuBar: true, backgroundColor: themeWindowBackground(appearance) } : { backgroundColor: "#00000000" }),
        ...(process.platform === "darwin" ? { vibrancy: "hud", visualEffectState: "active" } : {}),
        show: false,
        webPreferences: {
            preload: (0, node_path_1.join)(__dirname, "preload.js"),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
        },
    });
    window = created;
    if (appearance?.alwaysOnTop) {
        created.setAlwaysOnTop(true, "floating");
    }
    attachNativeMaterialVisibility(created, () => nativeMaterialOptions(store.snapshot().appearance, false, created));
    syncNativeMaterialVisibility(created, nativeMaterialOptions(store.snapshot().appearance, false, created));

    created.on("move", () => { edgeDock?.follow(created); persistBoundsSoon(); });
    created.on("resize", persistBoundsSoon);
    created.on("enter-full-screen", () => notifyFullscreenState(created));
    created.on("leave-full-screen", () => notifyFullscreenState(created));
    created.on("maximize", () => notifyFullscreenState(created));
    created.on("unmaximize", () => notifyFullscreenState(created));
    created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    created.webContents.on("will-navigate", (event) => event.preventDefault());
    created.once("ready-to-show", () => {
        syncNativeMaterialVisibility(created, nativeMaterialOptions(store.snapshot().appearance, false));
        if (!smoke) created.show();
    });
    created.on("close", (event) => {
        if (!quitting && tray && store.snapshot().keepRunning) {
            event.preventDefault();
            created.hide();
        }
    });
    created.on("closed", () => {
        window = undefined;
        // A hidden popover or dock can prevent window-all-closed from firing.
        if (!quitting && !smoke && (!tray || !store.snapshot().keepRunning)) electron_1.app.quit();
    });
    if (smoke) created.webContents.on("console-message", (_event, details) => {
        if (details.level === "error") console.error(details.message);
    });
    void created.loadFile(uiPath).then(() => {
        syncNativeMaterialVisibility(created, nativeMaterialOptions(store.snapshot().appearance, false));
        if (queuedPage && !created.isDestroyed()) {
            created.webContents.send("qlex:navigate", queuedPage);
            queuedPage = undefined;
        }
        if (smoke)
            void smokeTest(created);
    }).catch((error) => {
        console.error(error);
        if (smoke)
            electron_1.app.exit(1);
        else
            electron_1.dialog.showErrorBox("QLEX 无法加载", "请重新打开应用。");
    });
    return created;
}

function openDashboardWindow(tab = "activity") {
    if (dashboardWindow && !dashboardWindow.isDestroyed()) {
        if (dashboardWindow.isMinimized()) dashboardWindow.restore();
        dashboardWindow.show();
        dashboardWindow.focus();
        if (!dashboardWindow.webContents.isLoadingMainFrame()) {
            dashboardWindow.webContents.send("qlex:dashboard-tab", tab);
        }
        return dashboardWindow;
    }
    const isWin = process.platform === "win32";
    const appearance = store.snapshot().appearance;
    const created = new electron_1.BrowserWindow({
        width: 940,
        height: 640,
        minWidth: 620,
        minHeight: 440,
        title: "QLEX · 用量看板",
        icon: logo,
        frame: false,
        transparent: !isWin,
        ...(isWin ? { thickFrame: true, autoHideMenuBar: true, backgroundColor: themeWindowBackground(appearance) } : { backgroundColor: "#00000000" }),
        ...(process.platform === "darwin" ? { vibrancy: "hud", visualEffectState: "active" } : {}),
        show: false,
        webPreferences: {
            preload: (0, node_path_1.join)(__dirname, "preload.js"),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
        },
    });
    dashboardWindow = created;
    attachNativeMaterialVisibility(created, () => nativeMaterialOptions(store.snapshot().appearance, true));
    syncNativeMaterialVisibility(created, nativeMaterialOptions(store.snapshot().appearance, true));
    created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    created.webContents.on("will-navigate", (event) => event.preventDefault());
    created.once("ready-to-show", () => {
        syncNativeMaterialVisibility(created, nativeMaterialOptions(store.snapshot().appearance, true));
        if (!smoke) created.show();
    });
    created.on("closed", () => {
        if (dashboardWindow === created) dashboardWindow = undefined;
    });
    void created.loadFile(dashboardPath, { query: { tab: tab === "trends" ? "trends" : "activity" } }).then(() => {
        syncNativeMaterialVisibility(created, nativeMaterialOptions(store.snapshot().appearance, true));
    }).catch(console.error);
    return created;
}

let lastMenubarHeight = MENUBAR_POPOVER.height;

function positionMenubarPopover(win, targetHeight = lastMenubarHeight) {
    if (!win || win.isDestroyed() || !tray) return;
    const tb = tray.getBounds();
    const hasTrayBounds = tb && (tb.width > 0 || tb.height > 0);
    const display = hasTrayBounds
        ? electron_1.screen.getDisplayNearestPoint({ x: tb.x, y: tb.y })
        : electron_1.screen.getPrimaryDisplay();
    const area = display?.workArea || electron_1.screen.getPrimaryDisplay().workArea;
    const width = MENUBAR_POPOVER.width;
    const desired = Number.isFinite(targetHeight) && targetHeight > 300 ? Math.ceil(targetHeight) : MENUBAR_POPOVER.height;
    const height = Math.min(Math.max(460, desired), Math.max(460, area.height - 20));
    lastMenubarHeight = height;

    let x;
    let y;
    if (process.platform === "darwin") {
        const rawX = Math.round(tb.x + tb.width / 2 - width / 2);
        x = Math.max(area.x + 8, Math.min(area.x + area.width - width - 8, rawX));
        y = Math.round(tb.y + tb.height + 6);
    } else if (!hasTrayBounds) {
        // Windows tray overflow chevron (^) or unavailable bounds -> anchor cleanly to bottom-right of workArea
        x = Math.max(area.x + 8, area.x + area.width - width - 12);
        y = Math.max(area.y + 8, area.y + area.height - height - 12);
    } else {
        const rawX = Math.round(tb.x + tb.width / 2 - width / 2);
        x = Math.max(area.x + 8, Math.min(area.x + area.width - width - 12, rawX));
        // Detect top taskbar vs bottom taskbar on Windows
        const trayAtTop = tb.y < area.y + Math.min(80, area.height / 3);
        const rawY = trayAtTop ? Math.round(tb.y + tb.height + 8) : Math.round(tb.y - height - 8);
        y = Math.max(area.y + 8, Math.min(area.y + area.height - height - 8, rawY));
    }
    win.setBounds({ x, y, width, height }, false);
}

function createMenubarPopover() {
    if (menubarWindow && !menubarWindow.isDestroyed()) return menubarWindow;
    const isWin = process.platform === "win32";
    const appearance = store.snapshot().appearance;
    const created = new electron_1.BrowserWindow({
        width: MENUBAR_POPOVER.width,
        height: MENUBAR_POPOVER.height,
        title: "QLEX 菜单栏状态面板",
        icon: logo,
        frame: false,
        transparent: !isWin,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        ...(isWin ? { hasShadow: true, roundedCorners: true, autoHideMenuBar: true, backgroundColor: themeWindowBackground(appearance) } : { backgroundColor: "#00000000" }),
        ...(process.platform === "darwin" ? { vibrancy: "hud", visualEffectState: "active" } : {}),
        show: false,
        webPreferences: {
            preload: (0, node_path_1.join)(__dirname, "preload.js"),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
        },
    });
    menubarWindow = created;
    if (process.platform === "darwin") {
        created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
    const matOpts = () => nativeMaterialOptions(store.snapshot().appearance, false);
    attachNativeMaterialVisibility(created, matOpts);
    syncNativeMaterialVisibility(created, matOpts());
    created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    created.webContents.on("will-navigate", (event) => event.preventDefault());
    created.on("blur", () => {
        if (Date.now() - lastMenubarShowAt < 250) return;
        if (!created.isDestroyed() && created.isVisible()) {
            created.hide();
        }
    });
    created.on("closed", () => {
        if (menubarWindow === created) menubarWindow = undefined;
    });
    void created.loadFile(menubarPath).then(() => {
        syncNativeMaterialVisibility(created, matOpts());
        if (!created.isDestroyed()) {
            created.webContents.send("qlex:state-changed", desktopState());
        }
    }).catch(console.error);
    return created;
}

function toggleMenubarPopover(forceShow = false) {
    if (smoke) return;
    const target = createMenubarPopover();
    if (!forceShow && target.isVisible()) {
        target.hide();
        return;
    }
    positionMenubarPopover(target);
    lastMenubarShowAt = Date.now();
    if (!target.webContents.isLoadingMainFrame()) {
        target.webContents.send("qlex:state-changed", desktopState());
        target.webContents.send("qlex:menubar-shown");
    }
    syncNativeMaterialVisibility(target, nativeMaterialOptions(store.snapshot().appearance, false));
    target.show();
    target.focus();
}

function navigateDashboard(page) {
    const hadWindow = Boolean(window && !window.isDestroyed());
    const target = showWindow();
    if (hadWindow && !target.webContents.isLoadingMainFrame())
        target.webContents.send("qlex:navigate", page);
    else
        queuedPage = page;
}

function applyEdgeDock(side) {
    const next = store.setEdgeDock(side);
    edgeDock.apply(side, window, next.edgeDockMode);
    return client.broadcast();
}

function applyEdgeDockMode(mode) {
    store.setEdgeDockMode(mode);
    edgeDock.setMode(mode);
    return client.broadcast();
}

function createTray() {
    const isMac = process.platform === "darwin";
    const templatePath = (isMac && (0, node_fs_1.existsSync)(trayLogo)) ? trayLogo : logo;
    const original = electron_1.nativeImage.createFromPath(templatePath);
    if (original.isEmpty())
        return;
    const mark = original.resize(isMac ? { width: 19, height: 19 } : { width: 24, height: 24 });
    mark.setTemplateImage(isMac);
    tray = new electron_1.Tray(mark);
    trayAnimator = createTrayAnimator({
        tray,
        nativeImage: electron_1.nativeImage,
        framesDir: isMac ? trayFramesDir : "",
        fallbackImage: mark,
    });
    tray.on("click", () => {
        toggleMenubarPopover(false);
    });
    tray.on("double-click", () => {
        if (menubarWindow && !menubarWindow.isDestroyed() && menubarWindow.isVisible()) {
            menubarWindow.hide();
        }
        showWindow();
    });
    tray.on("right-click", () => {
        if (menubarWindow && !menubarWindow.isDestroyed() && menubarWindow.isVisible()) {
            menubarWindow.hide();
        }
        if (trayContextMenu) {
            tray.popUpContextMenu(trayContextMenu);
        }
    });
    updateTray();
}

function execFileAsync(bin, args, opts = {}) {
    return new Promise((resolve, reject) => {
        node_child_process_1.execFile(bin, args, opts, (err, stdout, stderr) => {
            if (err) {
                err.stdout = stdout;
                err.stderr = stderr;
                reject(err);
                return;
            }
            resolve({ stdout, stderr });
        });
    });
}

function resolveMacAppBundlePath() {
    if (electron_1.app.isPackaged) {
        const m = String(process.execPath || "").match(/^(.+\.app)\/Contents\/MacOS\//);
        if (m && m[1]) return m[1];
    }
    return "/Applications/QLEX.app";
}

function scheduleMacRelaunchAndQuit(appPath) {
    const script = [
        'pid="$1"; app_path="$2"; i=0',
        'while [ "$i" -lt 80 ]; do',
        '  kill -0 "$pid" 2>/dev/null || break',
        '  sleep 0.15',
        '  i=$((i + 1))',
        'done',
        'sleep 0.25',
        'open -n "$app_path" >/dev/null 2>&1 || open "$app_path" >/dev/null 2>&1',
    ].join("\n");
    const child = node_child_process_1.spawn("/bin/sh", ["-c", script, "_", String(process.pid), appPath], {
        detached: true,
        stdio: "ignore",
    });
    child.unref();
    setTimeout(() => {
        quitting = true;
        electron_1.app.quit();
    }, 180);
}

async function installDownloadedUpdateAndRestart() {
    const snap = updater.snapshot();
    const file = snap.downloadedFile;
    if (!file || !node_fs_1.existsSync(file)) {
        throw new Error("未找到已校验的安装包，请先下载更新。");
    }
    if (snap.phase === "installing") {
        return { installed: false, installing: true, state: desktopState() };
    }
    updater.setInstalling(true);
    client.broadcast({ force: true });

    try {
        if (process.platform === "darwin") {
            const lower = file.toLowerCase();
            if (lower.endsWith(".pkg")) {
                try {
                    await execFileAsync("osascript", [
                        "-e", "on run argv",
                        "-e", 'do shell script "installer -pkg " & quoted form of (item 1 of argv) & " -target /" with administrator privileges with prompt "QLEX 需要管理员权限以完成版本更新并重新启动应用。"',
                        "-e", "end run",
                        "--", file,
                    ], { timeout: 300_000 });
                } catch (err) {
                    const detail = `${err?.stderr || ""} ${err?.message || ""}`;
                    if (/-128|User canceled|用户已取消/i.test(detail)) {
                        updater.setInstalling(false);
                        return { installed: false, cancelled: true, state: client.broadcast({ force: true }) };
                    }
                    throw new Error(`安装新版本失败：${String(err?.stderr || err?.message || err).trim()}`);
                }
                scheduleMacRelaunchAndQuit("/Applications/QLEX.app");
                return { installed: true, restarting: true, state: desktopState() };
            }

            if (lower.endsWith(".zip")) {
                const tmpDir = (0, node_fs_1.mkdtempSync)((0, node_path_1.join)((0, node_os_1.tmpdir)(), "qlex-update-"));
                try {
                    await execFileAsync("ditto", ["-x", "-k", file, tmpDir], { timeout: 120_000 });
                    const extractedApp = (0, node_path_1.join)(tmpDir, "QLEX.app");
                    if (!node_fs_1.existsSync(extractedApp)) {
                        throw new Error("更新包内未找到 QLEX.app。");
                    }
                    const targetApp = resolveMacAppBundlePath();
                    const parentDir = (0, node_path_1.dirname)(targetApp);
                    let directWritable = false;
                    try {
                        node_fs_1.accessSync(parentDir, node_fs_1.constants.W_OK);
                        if (node_fs_1.existsSync(targetApp)) {
                            node_fs_1.accessSync(targetApp, node_fs_1.constants.W_OK);
                        }
                        directWritable = true;
                    } catch {
                        directWritable = false;
                    }

                    if (directWritable) {
                        node_fs_1.rmSync(targetApp, { recursive: true, force: true });
                        await execFileAsync("ditto", [extractedApp, targetApp], { timeout: 120_000 });
                    } else {
                        try {
                            await execFileAsync("osascript", [
                                "-e", "on run argv",
                                "-e", 'do shell script "rm -rf " & quoted form of (item 2 of argv) & " && ditto " & quoted form of (item 1 of argv) & " " & quoted form of (item 2 of argv) with administrator privileges with prompt "QLEX 需要管理员权限以完成版本更新并重新启动应用。"',
                                "-e", "end run",
                                "--", extractedApp, targetApp,
                            ], { timeout: 300_000 });
                        } catch (err) {
                            const detail = `${err?.stderr || ""} ${err?.message || ""}`;
                            if (/-128|User canceled|用户已取消/i.test(detail)) {
                                updater.setInstalling(false);
                                return { installed: false, cancelled: true, state: client.broadcast({ force: true }) };
                            }
                            throw new Error(`替换应用失败：${String(err?.stderr || err?.message || err).trim()}`);
                        }
                    }
                    scheduleMacRelaunchAndQuit(targetApp);
                    return { installed: true, restarting: true, state: desktopState() };
                } finally {
                    node_fs_1.rmSync(tmpDir, { recursive: true, force: true });
                }
            }

            const err = await electron_1.shell.openPath(file);
            if (err) throw new Error("无法拉起安装程序：" + err);
            setTimeout(() => {
                quitting = true;
                electron_1.app.relaunch();
                electron_1.app.quit();
            }, 250);
            return { installed: true, restarting: true, state: desktopState() };
        }

        if (process.platform === "win32") {
            if (file.toLowerCase().endsWith(".exe")) {
                const child = node_child_process_1.spawn(file, [], { detached: true, stdio: "ignore" });
                child.unref();
            } else {
                const err = await electron_1.shell.openPath(file);
                if (err) throw new Error("无法拉起安装程序：" + err);
            }
            setTimeout(() => {
                quitting = true;
                electron_1.app.quit();
            }, 250);
            return { installed: true, restarting: true, state: desktopState() };
        }

        const err = await electron_1.shell.openPath(file);
        if (err) throw new Error("无法拉起安装程序：" + err);
        setTimeout(() => {
            quitting = true;
            electron_1.app.relaunch();
            electron_1.app.quit();
        }, 250);
        return { installed: true, restarting: true, state: desktopState() };
    } catch (err) {
        const msg = err?.message || "安装更新失败";
        updater.setInstalling(false, msg);
        client.broadcast({ force: true });
        throw new Error(msg);
    }
}

function updateTray(payload) {
    if (!tray) return;
    const { pairing: network, appearance, syncStatus: syncInfo, skills: sk, updater: upd, edgeDockMode } = payload || desktopState();
    const pendingPeers = (network.peers || []).filter(p => p.status === "pending").length;
    let status = "仅在本机使用";
    if (network.mode === "center")
        status = network.online ? "中心点 · 运行中" : "中心点 · 未启动";
    if (network.mode === "endpoint") {
        status = network.endpoint?.status === "pending" ? "接入点 · 待确认" : network.online ? "接入点 · 已连接" : "接入点 · 未连接";
    }
    const dockSide = edgeDock?.side() || "off";
    const dockMode = edgeDockMode || "autoHide";
    const updPhase = upd?.phase || "idle";
    const updVersion = upd?.latest?.version || "";
    const updPct = upd?.progress || 0;
    const trayBadge = syncInfo.phase === "syncing" ? " ⟳"
        : updPhase === "downloading" ? ` ↓${updPct}%`
        : (updPhase === "verifying" || updPhase === "installing") ? " ⟳"
        : updPhase === "ready" ? " ⚡"
        : updPhase === "available" ? " ↑"
        : sk.conflicts > 0 ? " !"
        : pendingPeers > 0 ? " •" : "";
    const fingerprint = `${status}|${syncInfo.label}|${trayBadge}|${updPhase}|${updVersion}|${updPct}|${dockSide}|${dockMode}|${appearance?.alwaysOnTop}|${appearance?.macBackdrop}`;
    if (trayStatus === fingerprint)
        return;
    trayStatus = fingerprint;
    const updTip = updPhase === "downloading" ? ` · 下载更新 ${updPct}%`
        : updPhase === "verifying" ? " · 校验安装包中"
        : updPhase === "installing" ? " · 正在更新并重启"
        : updPhase === "ready" ? ` · 新版本 v${updVersion} 已就绪`
        : updPhase === "available" ? ` · 发现新版本 v${updVersion}`
        : "";
    tray.setToolTip(`QLEX · ${status} · ${syncInfo.label}${updTip}`);
    if (process.platform === "darwin") {
        tray.setTitle(trayBadge);
    }
    const animMode = (syncInfo.phase === "syncing" || updPhase === "downloading" || updPhase === "verifying" || updPhase === "installing")
        ? "syncing"
        : (sk.conflicts > 0 || pendingPeers > 0 || (network.mode !== "local" && !network.online))
            ? "warn"
            : "idle";
    trayAnimator?.setMode(animMode);
    const backdropSubmenu = [
        { label: "经典毛玻璃 (HUD Vibrancy)", type: "radio", checked: appearance.macBackdrop === "vibrancy", click: () => { const next = store.setAppearance({ macBackdrop: "vibrancy", systemGlass: true }); applyAllNativeMaterials(next.appearance); client.broadcast(); } },
        ...(LIQUID_GLASS_SUPPORTED ? [
            { label: "macOS 液态玻璃 (Liquid Glass)", type: "radio", checked: appearance.macBackdrop === "liquid-glass", click: () => { const next = store.setAppearance({ macBackdrop: "liquid-glass", systemGlass: true }); applyAllNativeMaterials(next.appearance); client.broadcast(); } },
            { label: "清透液态玻璃 (Clear Glass)", type: "radio", checked: appearance.macBackdrop === "liquid-glass-clear", click: () => { const next = store.setAppearance({ macBackdrop: "liquid-glass-clear", systemGlass: true }); applyAllNativeMaterials(next.appearance); client.broadcast(); } },
        ] : []),
    ];
    const updateMenuItem = updPhase === "ready"
        ? { label: `⚡ 安装新版本 v${updVersion} 并重启`, click: () => { void installDownloadedUpdateAndRestart().catch(err => console.warn("QLEX update install warning:", err?.message || err)); } }
        : updPhase === "downloading"
            ? { label: `↓ 正在下载更新 v${updVersion} (${updPct}%)`, click: () => { toggleMenubarPopover(true); } }
            : updPhase === "verifying"
                ? { label: `⟳ 正在校验 v${updVersion} 安装包…`, enabled: false }
                : updPhase === "installing"
                    ? { label: `⚡ 正在安装 v${updVersion} 并重启…`, enabled: false }
                    : updPhase === "available"
                        ? { label: `↑ 发现新版本 v${updVersion} · 点击下载`, click: () => { toggleMenubarPopover(true); void updater.downloadUpdate().catch(console.warn); } }
                        : { label: `检查版本更新 (v${APP_VERSION})`, click: () => { toggleMenubarPopover(true); void updater.checkForUpdates({ force: true }).catch(console.warn); } };
    const menu = electron_1.Menu.buildFromTemplate([
        { label: "打开菜单栏状态面板", click: () => { toggleMenubarPopover(true); } },
        { label: "打开 QLEX 主窗口", click: () => { showWindow(); } },
        { label: "打开用量大屏看板", click: () => { openDashboardWindow("activity"); } },
        { label: `立即同步（${syncInfo.label}）`, click: () => { void client.sync.run().catch(console.warn); } },
        updateMenuItem,
        { label: status, enabled: false },
        { type: "separator" },
        { label: "窗口置顶", type: "checkbox", checked: Boolean(appearance?.alwaysOnTop), click: () => {
            const next = store.setAppearance({ alwaysOnTop: !store.snapshot().appearance?.alwaysOnTop });
            applyAllNativeMaterials(next.appearance);
            client.broadcast();
        } },
        { label: "毛玻璃材质", submenu: backdropSubmenu },
        { label: "侧边吸附", submenu: [
            { label: "关闭", type: "radio", checked: dockSide === "off", click: () => applyEdgeDock("off") },
            { label: "左侧", type: "radio", checked: dockSide === "left", click: () => applyEdgeDock("left") },
            { label: "右侧", type: "radio", checked: dockSide === "right", click: () => applyEdgeDock("right") },
            { type: "separator" },
            { label: "鼠标悬浮弹出（默认）", type: "radio", checked: dockMode === "autoHide", click: () => applyEdgeDockMode("autoHide") },
            { label: "始终停靠显示", type: "radio", checked: dockMode === "always", click: () => applyEdgeDockMode("always") },
        ] },
        { type: "separator" },
        { label: "退出 QLEX", click: () => electron_1.app.quit() },
    ]);
    trayContextMenu = menu;
    if (process.platform !== "darwin") {
        tray.setContextMenu(menu);
    }
}

async function openDirectory(directory, create = false) {
    if (create) await node_fs_1.promises.mkdir(directory, { recursive: true });
    if (!(await node_fs_1.promises.stat(directory).catch(() => null))?.isDirectory()) {
        throw new Error("无法访问目录，请检查目录位置或磁盘连接。");
    }
    if (await electron_1.shell.openPath(directory))
        throw new Error("无法打开目录，请检查系统权限。");
    return desktopState();
}

function isMainOrDashboardSender(event) {
    if (event.sender === window?.webContents && event.senderFrame?.url === uiUrl) return "main";
    if (event.sender === dashboardWindow?.webContents && event.senderFrame?.url.startsWith(dashboardUrl)) return "dashboard";
    if (event.sender === menubarWindow?.webContents && event.senderFrame?.url === menubarUrl) return "menubar";
    return null;
}

function registerHandlers() {
    const { shared, main, internal } = client.commands;
    function copyInvite({ code, state }) {
        electron_1.clipboard.writeText(code);
        return state;
    }
    const sharedHandlers = {
        ...shared,
        "qlex:native-material": (_value, event) => {
            const target = event.sender === dashboardWindow?.webContents ? dashboardWindow
                : event.sender === menubarWindow?.webContents ? menubarWindow
                : window;
            return target && !target.isDestroyed() ? getNativeMaterialState(target) : null;
        },
        "qlex:update-appearance": (patch) => {
            const next = store.setAppearance(patch);
            applyAllNativeMaterials(next.appearance);
            return client.broadcast();
        },
        "qlex:window-minimize": (_value, event) => {
            const target = event.sender === dashboardWindow?.webContents ? dashboardWindow : window;
            target?.minimize();
        },
        "qlex:window-maximize": (_value, event) => {
            const target = event.sender === dashboardWindow?.webContents ? dashboardWindow : window;
            if (!target || target.isDestroyed()) return { maximized: false };
            if (target.isMaximized()) target.unmaximize();
            else target.maximize();
            return { maximized: target.isMaximized() };
        },
        "qlex:window-is-maximized": (_value, event) => {
            const target = event.sender === dashboardWindow?.webContents ? dashboardWindow : window;
            return { maximized: Boolean(target && !target.isDestroyed() && target.isMaximized()) };
        },
        "qlex:window-close": (_value, event) => {
            const target = event.sender === dashboardWindow?.webContents ? dashboardWindow : window;
            target?.close();
        },
        "qlex:window-toggle-pin": () => {
            const next = store.setAppearance({ alwaysOnTop: !store.snapshot().appearance?.alwaysOnTop });
            applyAllNativeMaterials(next.appearance);
            return client.broadcast();
        },
        "qlex:window-set-fullscreen": (enable) => setMainWindowFullscreen(Boolean(enable)),
        "qlex:window-get-fullscreen": () => ({ fullscreen: isWindowFullscreenLike(window) }),
        "qlex:open-main-page": (page) => {
            if (menubarWindow && !menubarWindow.isDestroyed() && menubarWindow.isVisible()) {
                menubarWindow.hide();
            }
            navigateDashboard(page || "home");
            return desktopState();
        },
        "qlex:close-menubar-popover": () => {
            if (menubarWindow && !menubarWindow.isDestroyed() && menubarWindow.isVisible()) {
                menubarWindow.hide();
            }
        },
        "qlex:resize-menubar-popover": (height) => {
            if (menubarWindow && !menubarWindow.isDestroyed()) {
                const clamped = Math.max(420, Math.min(820, Math.ceil(Number(height) || MENUBAR_POPOVER.height)));
                if (Math.abs(clamped - lastMenubarHeight) >= 2) {
                    positionMenubarPopover(menubarWindow, clamped);
                }
            }
        },
        "qlex:open-dashboard": (tab) => {
            openDashboardWindow(tab);
            return desktopState();
        },
    };

    const mainOnlyHandlers = {
        ...main,
        "qlex:set-edge-dock": applyEdgeDock,
        "qlex:set-edge-dock-mode": applyEdgeDockMode,
        "qlex:open-skill-backup-dir": async () => {
            const dir = client.skills.snapshot().backupRoot;
            return openDirectory(dir, true);
        },
        "qlex:open-skill-dir": async (namespace) => {
            const info = client.skills.snapshot().namespaces?.[namespace];
            if (!info?.path) throw new Error("未知的技能目录。");
            return openDirectory(info.path, true);
        },
        "qlex:choose-memory-dir": async () => {
            if (!window) throw new Error("窗口未就绪");
            const result = await electron_1.dialog.showOpenDialog(window, { properties: ["openDirectory", "createDirectory"] });
            if (result.canceled || !result.filePaths[0]) return desktopState();
            return internal["qlex:set-memory-dir-path"](result.filePaths[0]);
        },
        "qlex:open-memory-dir": async () => {
            const dir = store.snapshot().memoryArchiveDir;
            return openDirectory(dir, true);
        },
        "qlex:open-memory-file": async (input) => {
            const entry = main["qlex:read-memory-archive"](input);
            if (await electron_1.shell.openPath(entry.mdPath)) throw new Error("无法打开归档文件，请检查文件位置或系统权限。");
            return desktopState();
        },
        "qlex:tailscale-open-auth": async () => {
            const url = client.tailscale.snapshot().authURL;
            if (!url) throw new Error("当前没有待打开的 Tailscale 登录链接。");
            await electron_1.shell.openExternal(url);
            return desktopState();
        },
        "qlex:update-install": async () => installDownloadedUpdateAndRestart(),
        "qlex:update-open-release": async () => {
            const url = updater.snapshot().latest?.htmlUrl || "https://github.com/haoyu-qi/qlex/releases";
            await electron_1.shell.openExternal(url);
            return desktopState();
        },
        "qlex:create-invite": host => copyInvite(internal["qlex:create-invite"](host)),
        "qlex:copy-invite": () => copyInvite(internal["qlex:copy-invite"]()),
        "qlex:open-discovered-project": async directory => openDirectory(await internal["qlex:discovered-project-dir"](directory)),
        "qlex:open-project": id => openDirectory(store.projectById(id).directory),
        "qlex:remove-project": async (id) => {
            const { name } = store.projectById(id);
            const options = {
                type: "question",
                message: "将项目移出列表？",
                detail: `可以随时重新添加「${name}」的目录；若已连接中心，移出操作将同步至对端。`,
                buttons: ["取消", "移出列表"],
                defaultId: 0,
                cancelId: 0,
            };
            const { response } = await electron_1.dialog.showMessageBox(window, options);
            return response === 1 ? internal["qlex:remove-project-confirmed"](id) : desktopState();
        },
        "qlex:choose-project": async () => {
            if (!window || !store.snapshot().configured)
                throw new Error("请先完成首次设置");
            const result = await electron_1.dialog.showOpenDialog(window, { properties: ["openDirectory"] });
            if (result.canceled || !result.filePaths[0])
                return desktopState();
            return internal["qlex:add-project-dir"](result.filePaths[0]);
        },
        "qlex:bind-remote-project": async (input) => {
            if (!store.snapshot().configured)
                throw new Error("请先完成首次设置");
            const syncId = typeof input === "string" ? input : input?.syncId;
            const directDir = typeof input === "object" && typeof input?.directory === "string" ? input.directory : "";
            if (directDir) return internal["qlex:bind-suggested-project"](input);
            if (menubarWindow && !menubarWindow.isDestroyed()) menubarWindow.hide();
            const parent = window && !window.isDestroyed() && window.isVisible() ? window : undefined;
            const options = { properties: ["openDirectory"] };
            const result = parent
                ? await electron_1.dialog.showOpenDialog(parent, options)
                : await electron_1.dialog.showOpenDialog(options);
            if (result.canceled || !result.filePaths[0]) return desktopState();
            return internal["qlex:bind-remote-project"]({ syncId, directory: result.filePaths[0] });
        },
        "qlex:choose-project-sync-dir": async () => {
            if (!window) return desktopState();
            const result = await electron_1.dialog.showOpenDialog(window, { properties: ["openDirectory", "createDirectory"] });
            if (result.canceled || !result.filePaths[0]) return desktopState();
            return internal["qlex:set-project-sync-dir-path"](result.filePaths[0]);
        },
        "qlex:open-project-sync-dir": async () => {
            const dir = store.snapshot().projectSyncDir;
            return openDirectory(dir, true);
        },
    };

    const dockHandlers = {
        "qlex:dock-state": () => ({ ...edgeDock.presentation(), ...client.dockState() }),
        "qlex:dock-pin": (value) => edgeDock.pin(value),
        "qlex:dock-dismiss": () => edgeDock.dismiss(),
        "qlex:dock-sync": async () => { await client.sync.run(); return dockHandlers["qlex:dock-state"](); },
        "qlex:dock-compress-memory": async () => { await main["qlex:compress-memory"](); return dockHandlers["qlex:dock-state"](); },
        "qlex:dock-open": (page) => edgeDock.openDashboard(["usage", "limits", "memory", "sessions", "projects", "devices", "overview"].includes(page) ? page : "overview"),
    };

    for (const [channel, handler] of Object.entries(dockHandlers)) {
        electron_1.ipcMain.handle(channel, (event, value) => {
            const surface = edgeDock.surface(event.sender);
            if (!surface || event.senderFrame?.url !== dockUrl + "?surface=" + surface)
                throw new Error("QLEX IPC source rejected");
            return handler(value);
        });
    }
    for (const [channel, handler] of Object.entries(sharedHandlers)) {
        electron_1.ipcMain.handle(channel, (event, value) => {
            if (!isMainOrDashboardSender(event))
                throw new Error("QLEX IPC source rejected");
            return handler(value, event);
        });
    }
    for (const [channel, handler] of Object.entries(mainOnlyHandlers)) {
        electron_1.ipcMain.handle(channel, (event, value) => {
            const sender = isMainOrDashboardSender(event);
            if (sender !== "main" && sender !== "menubar")
                throw new Error("QLEX IPC source rejected");
            return handler(value, event);
        });
    }
}

async function smokeTest(created) {
    try {
        const script = node_fs_1.readFileSync(node_path_1.join(__dirname, "../ui/smoke.js"), "utf8");
        const result = await created.webContents.executeJavaScript(script);
        if (!result?.ok) throw new Error("QLEX smoke failed");
        console.log("QLEX smoke passed:", JSON.stringify(result));
        electron_1.app.quit();
    }
    catch (error) {
        console.error(error);
        electron_1.app.exit(1);
    }
}

if (!smoke && !electron_1.app.requestSingleInstanceLock()) {
    electron_1.app.quit();
}
else {
    electron_1.app.on("second-instance", () => { if (electron_1.app.isReady() && store) showWindow(); });
    electron_1.app.on("activate", () => { if (store) showWindow(); });
    electron_1.app.on("before-quit", () => { quitting = true; });
    electron_1.app.on("will-quit", () => {
        clearTimeout(persistBoundsTimer);
        trayAnimator?.stop();
        client?.close();
        edgeDock?.close();
        if (menubarWindow && !menubarWindow.isDestroyed()) {
            menubarWindow.destroy();
        }
        if (smokeDirectory)
            (0, node_fs_1.rmSync)(smokeDirectory, { recursive: true, force: true });
    });
    electron_1.app.on("window-all-closed", () => {
        const hasVisibleAppWindow = [window, dashboardWindow].some(w => w && !w.isDestroyed());
        if (!hasVisibleAppWindow && (!tray || !store.snapshot().keepRunning))
            electron_1.app.quit();
    });
    void electron_1.app.whenReady().then(() => {
        const userDataDir = electron_1.app.getPath("userData");
        client = createDesktopRuntime({
            userDataDir, version: APP_VERSION, runtime: "electron", smoke,
            shellState: () => ({
                trayAvailable: Boolean(tray),
                nativeMaterial: window && !window.isDestroyed() ? getNativeMaterialState(window) : null,
            }),
            onState,
            onUpdateFound: (latest) => {
                try {
                    if (!smoke && electron_1.Notification?.isSupported?.()) {
                        const n = new electron_1.Notification({
                            title: `发现 QLEX 新版本 ${latest.version}`,
                            body: latest.prerelease ? "Beta 更新通道已推送新版本，点击打开菜单栏下载更新。" : "正式版更新已就绪，点击打开菜单栏下载更新。",
                        });
                        n.on("click", () => {
                            if (tray) toggleMenubarPopover(true);
                            else showWindow();
                        });
                        n.show();
                    }
                } catch { /* ignore notification errors */ }
            },
        });
        ({ store, updater } = client);
        edgeDock = createEdgeDock({
            BrowserWindow: electron_1.BrowserWindow,
            screen: electron_1.screen,
            uiPath: dockPath,
            preload: (0, node_path_1.join)(__dirname, "preload.js"),
            panel: navigateDashboard,
            getMaterialOptions: () => nativeMaterialOptions(store.snapshot().appearance, false),
            prefersReducedMotion: () => process.platform === "darwin" &&
                electron_1.systemPreferences.getUserDefault("reduceMotion", "boolean"),
            onError: (error) => console.warn("QLEX Edge Dock unavailable", error.message),
        });

        electron_1.nativeTheme.on("updated", () => applyAllNativeMaterials(store.snapshot().appearance));

        if (!smoke) {
            for (const event of ["display-added", "display-removed", "display-metrics-changed"])
                electron_1.screen.on(event, edgeDock.reposition);
            electron_1.powerMonitor?.on?.("resume", client.background.resume);
        }
        try {
            createTray();
        }
        catch (error) {
            console.warn("QLEX tray unavailable", error);
        }
        registerHandlers();
        showWindow();
        if (!smoke && ["left", "right"].includes(store.snapshot().edgeDock))
            edgeDock.apply(store.snapshot().edgeDock, window, store.snapshot().edgeDockMode);
        if (!smoke) client.background.start();
    }).catch((error) => {
        console.error(error);
        if (!smoke)
            electron_1.dialog.showErrorBox("QLEX 无法启动", "无法读取或保存本机工作台配置。请检查 QLEX 应用数据目录。");
        electron_1.app.exit(1);
    });
}
