use crate::bridge::BridgeManager;
use crate::diagnostics::{probe_local_agent_dirs, AgentProbeResult};
use crate::state::LocalConfigStore;
use crate::window::{
    apply_all_materials, apply_window_material, open_dashboard_window, position_menubar_window,
    show_main_window, NativeMaterialState,
};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

pub struct AppState {
    pub store: Arc<LocalConfigStore>,
    pub bridge: Arc<BridgeManager>,
    pub last_tray_rect: Arc<Mutex<Option<tauri::Rect>>>,
}

#[tauri::command]
pub async fn qlex_state(state: State<'_, AppState>) -> Result<Value, String> {
    state.bridge.call("qlex:state", None).await
}

#[tauri::command]
pub async fn qlex_sync_now(state: State<'_, AppState>) -> Result<Value, String> {
    state.bridge.call("qlex:sync-now", None).await
}

#[tauri::command]
pub async fn qlex_native_material(
    win: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<NativeMaterialState, String> {
    let appearance = state.store.appearance();
    let is_dashboard = win.label() == "dashboard";
    Ok(apply_window_material(&win, &appearance, is_dashboard))
}

#[tauri::command]
pub async fn qlex_update_appearance(
    app: AppHandle,
    state: State<'_, AppState>,
    patch: Value,
) -> Result<Value, String> {
    let next_app = state.store.update_appearance(&patch)?;
    apply_all_materials(&app, &next_app);
    state
        .bridge
        .call("qlex:update-appearance", Some(patch))
        .await
}

#[tauri::command]
pub async fn qlex_window_minimize(win: WebviewWindow) -> Result<(), String> {
    win.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn qlex_window_maximize(win: WebviewWindow) -> Result<Value, String> {
    let currently = win.is_maximized().unwrap_or(false);
    if currently {
        win.unmaximize().map_err(|e| e.to_string())?;
    } else {
        win.maximize().map_err(|e| e.to_string())?;
    }
    let maximized = win.is_maximized().unwrap_or(!currently);
    let _ = win.emit("qlex://maximize-changed", json!({ "maximized": maximized }));
    Ok(json!({ "maximized": maximized }))
}

#[tauri::command]
pub async fn qlex_window_is_maximized(win: WebviewWindow) -> Result<Value, String> {
    Ok(json!({ "maximized": win.is_maximized().unwrap_or(false) }))
}

#[tauri::command]
pub async fn qlex_window_close(
    win: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if win.label() == "main" && state.store.keep_running() {
        win.hide().map_err(|e| e.to_string())
    } else {
        win.close().map_err(|e| e.to_string())
    }
}

#[tauri::command]
pub async fn qlex_window_toggle_pin(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let next_pin = !state.store.appearance().always_on_top;
    let patch = json!({ "alwaysOnTop": next_pin });
    let next_app = state.store.update_appearance(&patch)?;
    apply_all_materials(&app, &next_app);
    state
        .bridge
        .call("qlex:update-appearance", Some(patch))
        .await
}

#[tauri::command]
pub async fn qlex_window_set_fullscreen(
    app: AppHandle,
    state: State<'_, AppState>,
    fullscreen: bool,
) -> Result<Value, String> {
    if let Some(win) = app.get_webview_window("main") {
        win.set_fullscreen(fullscreen).map_err(|e| e.to_string())?;
        let fs = win.is_fullscreen().unwrap_or(fullscreen);
        let appearance = state.store.appearance();
        apply_window_material(&win, &appearance, false);
        let _ = win.emit("qlex://fullscreen-changed", json!({ "fullscreen": fs }));
        return Ok(json!({ "fullscreen": fs }));
    }
    Ok(json!({ "fullscreen": false }))
}

#[tauri::command]
pub async fn qlex_window_get_fullscreen(app: AppHandle) -> Result<Value, String> {
    let fs = app
        .get_webview_window("main")
        .and_then(|w| w.is_fullscreen().ok())
        .unwrap_or(false);
    Ok(json!({ "fullscreen": fs }))
}

#[tauri::command]
pub async fn qlex_open_main_page(
    app: AppHandle,
    state: State<'_, AppState>,
    page: Option<String>,
) -> Result<Value, String> {
    if let Some(mb) = app.get_webview_window("menubar") {
        let _ = mb.hide();
    }
    show_main_window(&app, &state.store);
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.emit("qlex://navigate", page.unwrap_or_else(|| "home".to_string()));
    }
    state.bridge.call("qlex:state", None).await
}

#[tauri::command]
pub async fn qlex_close_menubar_popover(app: AppHandle) -> Result<(), String> {
    if let Some(mb) = app.get_webview_window("menubar") {
        let _ = mb.hide();
    }
    Ok(())
}

#[tauri::command]
pub async fn qlex_resize_menubar_popover(
    app: AppHandle,
    state: State<'_, AppState>,
    height: f64,
) -> Result<(), String> {
    if let Some(mb) = app.get_webview_window("menubar") {
        let rect = state.last_tray_rect.lock().ok().and_then(|g| *g);
        position_menubar_window(&app, &mb, rect, height);
    }
    Ok(())
}

#[tauri::command]
pub async fn qlex_open_dashboard(
    app: AppHandle,
    state: State<'_, AppState>,
    tab: Option<String>,
) -> Result<Value, String> {
    open_dashboard_window(&app, &state.store, tab.as_deref().unwrap_or("activity"));
    state.bridge.call("qlex:state", None).await
}

#[tauri::command]
pub async fn qlex_native_probe_agents() -> Result<Vec<AgentProbeResult>, String> {
    let home = dirs::home_dir().ok_or_else(|| "无法读取用户主目录".to_string())?;
    Ok(probe_local_agent_dirs(&home))
}

#[tauri::command]
pub async fn qlex_bridge_call(
    state: State<'_, AppState>,
    method: String,
    params: Option<Value>,
) -> Result<Value, String> {
    // Intercept OS-native interactions so Rust handles dialogs, clipboard, and shell opening directly.
    match method.as_str() {
        "qlex:choose-memory-dir" => {
            if let Some(folder) = rfd::AsyncFileDialog::new().pick_folder().await {
                return state
                    .bridge
                    .call(
                        "qlex:set-memory-dir-path",
                        Some(Value::String(folder.path().to_string_lossy().into_owned())),
                    )
                    .await;
            }
            return state.bridge.call("qlex:state", None).await;
        }
        "qlex:choose-project" => {
            if let Some(folder) = rfd::AsyncFileDialog::new().pick_folder().await {
                return state
                    .bridge
                    .call(
                        "qlex:add-project-dir",
                        Some(Value::String(folder.path().to_string_lossy().into_owned())),
                    )
                    .await;
            }
            return state.bridge.call("qlex:state", None).await;
        }
        "qlex:choose-project-sync-dir" => {
            if let Some(folder) = rfd::AsyncFileDialog::new().pick_folder().await {
                return state
                    .bridge
                    .call(
                        "qlex:set-project-sync-dir-path",
                        Some(Value::String(folder.path().to_string_lossy().into_owned())),
                    )
                    .await;
            }
            return state.bridge.call("qlex:state", None).await;
        }
        "qlex:bind-remote-project" => {
            let sync_id = params
                .as_ref()
                .and_then(|v| {
                    v.as_str()
                        .map(str::to_string)
                        .or_else(|| v.get("syncId").and_then(Value::as_str).map(str::to_string))
                })
                .unwrap_or_default();
            let direct_dir = params
                .as_ref()
                .and_then(|v| v.get("directory").and_then(Value::as_str))
                .unwrap_or("");
            if !direct_dir.is_empty() {
                return state
                    .bridge
                    .call("qlex:bind-remote-project", Some(json!({ "syncId": sync_id, "directory": direct_dir })))
                    .await;
            }
            if let Some(folder) = rfd::AsyncFileDialog::new().pick_folder().await {
                return state
                    .bridge
                    .call(
                        "qlex:bind-remote-project",
                        Some(json!({ "syncId": sync_id, "directory": folder.path().to_string_lossy().into_owned() })),
                    )
                    .await;
            }
            return state.bridge.call("qlex:state", None).await;
        }
        "qlex:remove-project" => {
            let id = params.as_ref().and_then(Value::as_str).unwrap_or("").to_string();
            let proj = state
                .bridge
                .call("qlex:project-by-id", Some(Value::String(id.clone())))
                .await?;
            let name = proj.get("name").and_then(Value::as_str).unwrap_or("该项目");
            let answer = rfd::AsyncMessageDialog::new()
                .set_title("将项目移出列表？")
                .set_description(format!(
                    "可以随时重新添加「{name}」的目录；若已连接中心，移出操作将同步至对端。"
                ))
                .set_buttons(rfd::MessageButtons::OkCancelCustom(
                    "移出列表".to_string(),
                    "取消".to_string(),
                ))
                .show()
                .await;
            if matches!(answer, rfd::MessageDialogResult::Custom(ref s) if s == "移出列表")
                || matches!(answer, rfd::MessageDialogResult::Ok | rfd::MessageDialogResult::Yes)
            {
                return state
                    .bridge
                    .call("qlex:remove-project-confirmed", Some(Value::String(id)))
                    .await;
            }
            return state.bridge.call("qlex:state", None).await;
        }
        "qlex:create-invite" | "qlex:copy-invite" => {
            let res = state.bridge.call(&method, params).await?;
            if let Some(code) = res.get("code").and_then(Value::as_str) {
                if let Ok(mut cb) = arboard::Clipboard::new() {
                    let _ = cb.set_text(code.to_string());
                }
            }
            Ok(res.get("state").cloned().unwrap_or(res))
        }
        "qlex:open-memory-dir" => {
            let st = state.bridge.call("qlex:state", None).await?;
            if let Some(dir) = st.get("memoryArchiveDir").and_then(Value::as_str) {
                let _ = std::fs::create_dir_all(dir);
                let _ = open::that(dir);
            }
            Ok(st)
        }
        "qlex:open-project-sync-dir" => {
            let st = state.bridge.call("qlex:state", None).await?;
            if let Some(dir) = st.get("projectSyncDir").and_then(Value::as_str) {
                let _ = std::fs::create_dir_all(dir);
                let _ = open::that(dir);
            }
            Ok(st)
        }
        "qlex:open-skill-backup-dir" => {
            let st = state.bridge.call("qlex:state", None).await?;
            if let Some(dir) = st.pointer("/skills/backupRoot").and_then(Value::as_str) {
                let _ = std::fs::create_dir_all(dir);
                let _ = open::that(dir);
            }
            Ok(st)
        }
        "qlex:open-skill-dir" => {
            let ns = params.as_ref().and_then(Value::as_str).unwrap_or("agents");
            let st = state.bridge.call("qlex:state", None).await?;
            if let Some(dir) = st.pointer(&format!("/skills/namespaces/{ns}/path")).and_then(Value::as_str) {
                let _ = std::fs::create_dir_all(dir);
                let _ = open::that(dir);
            }
            Ok(st)
        }
        "qlex:open-memory-file" => {
            let entry = state.bridge.call("qlex:read-memory-archive", params).await?;
            if let Some(md) = entry.get("mdPath").and_then(Value::as_str) {
                let _ = open::that(md);
            }
            return state.bridge.call("qlex:state", None).await;
        }
        "qlex:open-project" => {
            let proj = state.bridge.call("qlex:project-by-id", params).await?;
            if let Some(dir) = proj.get("directory").and_then(Value::as_str) {
                let _ = open::that(dir);
            }
            return state.bridge.call("qlex:state", None).await;
        }
        "qlex:open-discovered-project" => {
            let resolved = state.bridge.call("qlex:discovered-project-dir", params).await?;
            if let Some(dir) = resolved.as_str() {
                let _ = open::that(dir);
            }
            return state.bridge.call("qlex:state", None).await;
        }
        "qlex:tailscale-open-auth" => {
            let st = state.bridge.call("qlex:state", None).await?;
            let url = st
                .pointer("/tailscale/authURL")
                .and_then(Value::as_str)
                .ok_or_else(|| "当前没有待打开的 Tailscale 登录链接。".to_string())?;
            open::that(url).map_err(|e| e.to_string())?;
            Ok(st)
        }
        "qlex:update-install" => {
            let st = state.bridge.call("qlex:state", None).await?;
            let file = st
                .pointer("/updater/downloadedFile")
                .and_then(Value::as_str)
                .ok_or_else(|| "未找到已校验的安装包，请先下载更新。".to_string())?;
            open::that(file).map_err(|e| format!("无法拉起安装程序: {e}"))?;
            Ok(json!({ "installed": true, "state": st }))
        }
        "qlex:update-open-release" => {
            let st = state.bridge.call("qlex:state", None).await?;
            let url = st
                .pointer("/updater/latest/htmlUrl")
                .and_then(Value::as_str)
                .unwrap_or("https://github.com/haoyu-qi/qlex/releases");
            open::that(url).map_err(|e| e.to_string())?;
            Ok(st)
        }
        _ => state.bridge.call(&method, params).await,
    }
}
