use crate::bridge::BridgeManager;
use crate::state::LocalConfigStore;
use crate::window::{open_dashboard_window, show_main_window, toggle_menubar_window};
use serde_json::json;
use std::sync::{Arc, Mutex};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager,
};

pub fn setup_tray(
    app: &AppHandle,
    store: Arc<LocalConfigStore>,
    bridge: Arc<BridgeManager>,
    last_tray_rect: Arc<Mutex<Option<tauri::Rect>>>,
) -> tauri::Result<()> {
    let open_mb = MenuItem::with_id(app, "open_menubar", "打开菜单栏状态面板", true, None::<&str>)?;
    let open_main = MenuItem::with_id(app, "open_main", "打开 QLEX 主窗口", true, None::<&str>)?;
    let open_dash = MenuItem::with_id(app, "open_dash", "打开用量大屏看板", true, None::<&str>)?;
    let sync_now = MenuItem::with_id(app, "sync_now", "立即双向同步", true, None::<&str>)?;
    let check_upd = MenuItem::with_id(app, "check_update", "检查版本更新", true, None::<&str>)?;
    let toggle_pin = MenuItem::with_id(app, "toggle_pin", "切换窗口置顶", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "退出 QLEX", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &open_mb,
            &open_main,
            &open_dash,
            &sync_now,
            &check_upd,
            &toggle_pin,
            &sep,
            &quit,
        ],
    )?;

    #[cfg(target_os = "macos")]
    let icon_bytes: &[u8] = include_bytes!("../../docs/assets/brand/tray-icon.png");
    #[cfg(not(target_os = "macos"))]
    let icon_bytes: &[u8] = include_bytes!("../../docs/assets/brand/logo.png");

    let icon = Image::from_bytes(icon_bytes)?;

    let store_menu = Arc::clone(&store);
    let bridge_menu = Arc::clone(&bridge);
    let rect_menu = Arc::clone(&last_tray_rect);

    let store_click = Arc::clone(&store);
    let rect_click = Arc::clone(&last_tray_rect);

    let mut builder = TrayIconBuilder::with_id("qlex-tray")
        .tooltip("QLEX · 多端 AI 工作台互联中枢")
        .menu(&menu)
        .show_menu_on_left_click(false);

    #[cfg(target_os = "macos")]
    {
        builder = builder.icon_templated(icon);
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.icon(icon);
    }

    builder
        .on_menu_event(move |app_handle, event| match event.id.as_ref() {
            "open_menubar" => {
                let rect = rect_menu.lock().ok().and_then(|g| *g);
                toggle_menubar_window(app_handle, &store_menu, rect, true);
            }
            "open_main" => show_main_window(app_handle, &store_menu),
            "open_dash" => open_dashboard_window(app_handle, &store_menu, "activity"),
            "sync_now" => {
                let b = Arc::clone(&bridge_menu);
                let ah = app_handle.clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(state) = b.call("qlex:sync-now", None).await {
                        let _ = ah.emit("qlex://state-changed", &state);
                    }
                });
            }
            "check_update" => {
                let b = Arc::clone(&bridge_menu);
                let ah = app_handle.clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(state) = b.call("qlex:update-check", Some(json!(true))).await {
                        let _ = ah.emit("qlex://state-changed", &state);
                    }
                });
            }
            "toggle_pin" => {
                let next_pin = !store_menu.appearance().always_on_top;
                if let Ok(next_app) = store_menu.update_appearance(&json!({"alwaysOnTop": next_pin})) {
                    crate::window::apply_all_materials(app_handle, &next_app);
                }
                let b = Arc::clone(&bridge_menu);
                let ah = app_handle.clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(state) = b
                        .call("qlex:update-appearance", Some(json!({"alwaysOnTop": next_pin})))
                        .await
                    {
                        let _ = ah.emit("qlex://state-changed", &state);
                    }
                });
            }
            "quit" => {
                app_handle.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(move |tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                rect,
                ..
            } => {
                if let Ok(mut guard) = rect_click.lock() {
                    *guard = Some(rect);
                }
                toggle_menubar_window(tray.app_handle(), &store_click, Some(rect), false);
            }
            TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => {
                let ah = tray.app_handle();
                if let Some(mb) = ah.get_webview_window("menubar") {
                    let _ = mb.hide();
                }
                show_main_window(ah, &store_click);
            }
            _ => {}
        })
        .build(app)?;

    Ok(())
}
