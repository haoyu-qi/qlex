mod bridge;
mod commands;
mod diagnostics;
#[cfg(debug_assertions)]
mod smoke;
mod state;
mod tray;
mod window;

use bridge::BridgeManager;
use commands::AppState;
use state::{LocalConfigStore, WindowBounds};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, WindowEvent};
use window::{apply_window_material, restore_main_bounds};

fn is_smoke() -> bool {
    cfg!(debug_assertions) && std::env::args().any(|arg| arg == "--qlex-smoke")
}

// Coalesce move/resize storms without doing file I/O on the UI thread.
fn observe_bounds(bridge: Arc<BridgeManager>) -> tokio::sync::watch::Sender<WindowBounds> {
    let (tx, mut rx) = tokio::sync::watch::channel(WindowBounds::default());
    tauri::async_runtime::spawn(async move {
        while rx.changed().await.is_ok() {
            tokio::time::sleep(std::time::Duration::from_millis(350)).await;
            let latest = rx.borrow_and_update().clone().clamped();
            if let Err(err) = bridge
                .call("qlex:save-window-bounds", Some(serde_json::json!(latest)))
                .await
            {
                eprintln!("QLEX window bounds: {err}");
            }
        }
    });
    tx
}

fn app_context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

#[test]
fn window_icon_has_one_rgba8_pixel_per_point() {
    // Creating the context decodes the real configured icon before setup runs.
    let context = app_context();
    let icon = context.default_window_icon().expect("QLEX window icon");
    assert!(icon.width() > 0 && icon.height() > 0);
    assert_eq!(
        icon.rgba().len(),
        (icon.width() * icon.height() * 4) as usize
    );
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(debug_assertions)]
    let builder = smoke::attach(builder);
    builder
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            #[cfg(debug_assertions)]
            let data_dir = smoke::isolate(app, data_dir)?;
            std::fs::create_dir_all(&data_dir)?;
            let store = Arc::new(LocalConfigStore::new(data_dir.join("state.json")));
            let resource_dir = app.path().resource_dir().ok();
            let script_path = BridgeManager::resolve_script_path(resource_dir.as_deref());
            let app_version = app.package_info().version.to_string();

            let bridge = Arc::new(BridgeManager::new(
                app.handle().clone(),
                data_dir,
                script_path,
                app_version,
            ));

            let last_tray_rect = Arc::new(Mutex::new(None));

            app.manage(AppState {
                store: Arc::clone(&store),
                bridge: Arc::clone(&bridge),
                last_tray_rect: Arc::clone(&last_tray_rect),
            });

            let tray = tray::setup_tray(
                app.handle(),
                Arc::clone(&store),
                Arc::clone(&bridge),
                Arc::clone(&last_tray_rect),
            );
            let tray_available = tray.is_ok();
            if let Err(err) = tray {
                eprintln!("QLEX tray unavailable: {err}");
            }

            if let Some(main_win) = app.get_webview_window("main") {
                let bounds = store.window_bounds();
                restore_main_bounds(&main_win, &bounds);
                let appearance = store.appearance();
                let _ = main_win.set_always_on_top(appearance.always_on_top);
                apply_window_material(&main_win, &appearance, false);
                if !is_smoke() {
                    let _ = main_win.show();
                }

                let bounds_tx = observe_bounds(Arc::clone(&bridge));
                let store_evt = Arc::clone(&store);
                let win_evt = main_win.clone();
                main_win.on_window_event(move |event| match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        if tray_available && store_evt.keep_running() {
                            api.prevent_close();
                            let _ = win_evt.hide();
                        } else {
                            // Hidden tray windows must not keep the process alive.
                            win_evt.app_handle().exit(0);
                        }
                    }
                    WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                        if !win_evt.is_minimized().unwrap_or(false)
                            && !win_evt.is_fullscreen().unwrap_or(false)
                            && !win_evt.is_maximized().unwrap_or(false)
                        {
                            if let (Ok(pos), Ok(size)) =
                                (win_evt.outer_position(), win_evt.inner_size())
                            {
                                let sf = win_evt.scale_factor().unwrap_or(1.0);
                                let _ = bounds_tx.send(WindowBounds {
                                    x: Some((pos.x as f64 / sf).round() as i32),
                                    y: Some((pos.y as f64 / sf).round() as i32),
                                    width: (size.width as f64 / sf).round() as u32,
                                    height: (size.height as f64 / sf).round() as u32,
                                });
                            }
                        }
                        if let Ok(maxed) = win_evt.is_maximized() {
                            let _ = win_evt.emit(
                                "qlex://maximize-changed",
                                serde_json::json!({ "maximized": maxed }),
                            );
                        }
                    }
                    _ => {}
                });
            }

            let bridge_boot = Arc::clone(&bridge);
            tauri::async_runtime::spawn(async move {
                if let Err(err) = bridge_boot.start_background().await {
                    eprintln!("QLEX bridge startup warning: {err}");
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::qlex_state,
            commands::qlex_sync_now,
            commands::qlex_native_material,
            commands::qlex_update_appearance,
            commands::qlex_window_minimize,
            commands::qlex_window_maximize,
            commands::qlex_window_is_maximized,
            commands::qlex_window_close,
            commands::qlex_window_toggle_pin,
            commands::qlex_window_set_fullscreen,
            commands::qlex_window_get_fullscreen,
            commands::qlex_open_main_page,
            commands::qlex_close_menubar_popover,
            commands::qlex_resize_menubar_popover,
            commands::qlex_open_dashboard,
            commands::qlex_native_probe_agents,
            commands::qlex_bridge_call,
        ])
        .run(app_context())
        .expect("error while running QLEX Tauri application");
}
