use crate::state::{AppearanceConfig, LocalConfigStore, WindowBounds};
use serde::Serialize;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize,
    Position, Size, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeMaterialState {
    #[serde(rename = "type")]
    pub material_type: String,
    pub style: String,
    pub win_backdrop: String,
    pub reduced_transparency: bool,
    pub high_contrast: bool,
    pub dark: bool,
    pub radius: u32,
}

pub fn compute_native_material(
    appearance: &AppearanceConfig,
    dashboard: bool,
    fullscreen_like: bool,
) -> NativeMaterialState {
    let dark = !appearance.is_light();
    let flat_corners = fullscreen_like;

    #[cfg(target_os = "windows")]
    let (material_type, style, radius) = {
        let backdrop = if !appearance.system_glass || (dashboard && appearance.dashboard_flat) {
            "solid"
        } else {
            appearance.win_backdrop.as_str()
        };
        let kind = if backdrop == "solid" {
            "opaque"
        } else {
            backdrop
        };
        (
            kind.to_string(),
            backdrop.to_string(),
            if flat_corners { 0 } else { 8 },
        )
    };

    #[cfg(not(target_os = "windows"))]
    let (material_type, style, radius) = {
        let is_opaque = !appearance.system_glass || (dashboard && appearance.dashboard_flat);
        let kind = if is_opaque {
            "opaque"
        } else if appearance.mac_backdrop.starts_with("liquid-glass") {
            "liquid-glass"
        } else {
            "vibrancy"
        };
        (
            kind.to_string(),
            appearance.mac_backdrop.clone(),
            if flat_corners { 0 } else { 14 },
        )
    };

    NativeMaterialState {
        material_type,
        style,
        win_backdrop: appearance.win_backdrop.clone(),
        reduced_transparency: false,
        high_contrast: false,
        dark,
        radius,
    }
}

pub fn apply_window_material(
    win: &WebviewWindow,
    appearance: &AppearanceConfig,
    dashboard: bool,
) -> NativeMaterialState {
    let fullscreen_like = win.is_fullscreen().unwrap_or(false) || win.is_maximized().unwrap_or(false);
    let state = compute_native_material(appearance, dashboard, fullscreen_like);

    #[cfg(target_os = "macos")]
    {
        use window_vibrancy::{apply_vibrancy, clear_vibrancy, NSVisualEffectMaterial};
        let _ = clear_vibrancy(win);
        if appearance.system_glass && !(dashboard && appearance.dashboard_flat) {
            let _ = apply_vibrancy(win, NSVisualEffectMaterial::HudWindow, None, Some(14.0));
        }
    }

    #[cfg(target_os = "windows")]
    {
        use window_vibrancy::{apply_acrylic, apply_mica, clear_acrylic, clear_mica};
        let _ = clear_mica(win);
        let _ = clear_acrylic(win);
        if appearance.system_glass && !(dashboard && appearance.dashboard_flat) {
            let dark_opt = Some(!appearance.is_light());
            match appearance.win_backdrop.as_str() {
                "mica" => {
                    let _ = apply_mica(win, dark_opt);
                }
                "acrylic" => {
                    let tint = if appearance.is_light() {
                        Some((246, 247, 249, 210))
                    } else {
                        Some((28, 34, 44, 210))
                    };
                    let _ = apply_acrylic(win, tint);
                }
                _ => {}
            }
        }
    }

    let _ = win.emit("qlex://native-material", &state);
    state
}

pub fn apply_all_materials(app: &AppHandle, appearance: &AppearanceConfig) {
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.set_always_on_top(appearance.always_on_top);
        apply_window_material(&main_win, appearance, false);
    }
    if let Some(dash_win) = app.get_webview_window("dashboard") {
        apply_window_material(&dash_win, appearance, true);
    }
    if let Some(mb_win) = app.get_webview_window("menubar") {
        apply_window_material(&mb_win, appearance, false);
    }
}

pub fn show_main_window(app: &AppHandle, store: &LocalConfigStore) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let appearance = store.appearance();
        apply_window_material(&win, &appearance, false);
    }
}

pub fn restore_main_bounds(win: &WebviewWindow, bounds: &WindowBounds) {
    let _ = win.set_size(Size::Logical(LogicalSize::new(
        bounds.width as f64,
        bounds.height as f64,
    )));
    if let (Some(x), Some(y)) = (bounds.x, bounds.y) {
        let _ = win.set_position(Position::Logical(LogicalPosition::new(x as f64, y as f64)));
    }
}

pub fn ensure_menubar_window(app: &AppHandle, store: &LocalConfigStore) -> Option<WebviewWindow> {
    if let Some(existing) = app.get_webview_window("menubar") {
        return Some(existing);
    }

    let created = WebviewWindowBuilder::new(
        app,
        "menubar",
        WebviewUrl::App("desktop/ui/menubar.html".into()),
    )
    .title("QLEX 菜单栏状态面板")
    .inner_size(368.0, 568.0)
    .decorations(false)
    .transparent(true)
    .resizable(false)
    .skip_taskbar(true)
    .always_on_top(true)
    .visible(false)
    .build()
    .ok()?;

    let appearance = store.appearance();
    apply_window_material(&created, &appearance, false);

    let win_clone = created.clone();
    created.on_window_event(move |event| {
        if let tauri::WindowEvent::Focused(false) = event {
            if win_clone.is_visible().unwrap_or(false) {
                let _ = win_clone.hide();
            }
        }
    });

    Some(created)
}

pub fn position_menubar_window(
    app: &AppHandle,
    win: &WebviewWindow,
    tray_rect: Option<tauri::Rect>,
    target_height: f64,
) {
    let width = 368.0;
    let monitor = app.primary_monitor().ok().flatten();
    let (scale, area_x, area_y, area_w, area_h) = if let Some(m) = monitor {
        let sf = m.scale_factor();
        let pos = m.position();
        let size = m.size();
        (
            sf,
            pos.x as f64 / sf,
            pos.y as f64 / sf,
            size.width as f64 / sf,
            size.height as f64 / sf,
        )
    } else {
        (1.0, 0.0, 0.0, 1440.0, 900.0)
    };

    let height = target_height.clamp(420.0, (area_h - 48.0).max(460.0));
    let _ = win.set_size(Size::Logical(LogicalSize::new(width, height)));

    let (x, y) = if let Some(rect) = tray_rect {
        let rx = match rect.position {
            Position::Physical(PhysicalPosition { x, .. }) => x as f64 / scale,
            Position::Logical(LogicalPosition { x, .. }) => x,
        };
        let ry = match rect.position {
            Position::Physical(PhysicalPosition { y, .. }) => y as f64 / scale,
            Position::Logical(LogicalPosition { y, .. }) => y,
        };
        let rw = match rect.size {
            Size::Physical(PhysicalSize { width, .. }) => width as f64 / scale,
            Size::Logical(LogicalSize { width, .. }) => width,
        };
        let rh = match rect.size {
            Size::Physical(PhysicalSize { height, .. }) => height as f64 / scale,
            Size::Logical(LogicalSize { height, .. }) => height,
        };

        let clamped_x = (rx + rw / 2.0 - width / 2.0).clamp(area_x + 8.0, area_x + area_w - width - 12.0);
        #[cfg(target_os = "macos")]
        let calc_y = ry + rh + 6.0;
        #[cfg(not(target_os = "macos"))]
        let calc_y = {
            let tray_at_top = ry < area_y + (area_h / 3.0).min(80.0);
            if tray_at_top {
                ry + rh + 8.0
            } else {
                (ry - height - 8.0).max(area_y + 12.0)
            }
        };
        (clamped_x, calc_y)
    } else {
        #[cfg(target_os = "macos")]
        {
            (area_x + area_w - width - 14.0, area_y + 32.0)
        }
        #[cfg(not(target_os = "macos"))]
        {
            (area_x + area_w - width - 12.0, area_y + area_h - height - 56.0)
        }
    };

    let _ = win.set_position(Position::Logical(LogicalPosition::new(x, y)));
}

pub fn toggle_menubar_window(
    app: &AppHandle,
    store: &LocalConfigStore,
    tray_rect: Option<tauri::Rect>,
    force_show: bool,
) {
    let Some(win) = ensure_menubar_window(app, store) else {
        return;
    };
    if !force_show && win.is_visible().unwrap_or(false) {
        let _ = win.hide();
        return;
    }
    position_menubar_window(app, &win, tray_rect, 568.0);
    let appearance = store.appearance();
    apply_window_material(&win, &appearance, false);
    let _ = win.show();
    let _ = win.set_focus();
    let _ = win.emit("qlex://menubar-shown", ());
}

pub fn open_dashboard_window(app: &AppHandle, store: &LocalConfigStore, tab: &str) {
    let clean_tab = if tab == "trends" { "trends" } else { "activity" };
    if let Some(existing) = app.get_webview_window("dashboard") {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        let _ = existing.emit("qlex://dashboard-tab", clean_tab);
        return;
    }

    let url = format!("desktop/ui/dashboard.html?tab={clean_tab}");
    if let Ok(created) = WebviewWindowBuilder::new(app, "dashboard", WebviewUrl::App(url.into()))
        .title("QLEX · 用量看板")
        .inner_size(940.0, 640.0)
        .min_inner_size(620.0, 440.0)
        .decorations(false)
        .transparent(true)
        .resizable(true)
        .build()
    {
        let appearance = store.appearance();
        apply_window_material(&created, &appearance, true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compute_native_material_handles_light_and_fullscreen() {
        let mut cfg = AppearanceConfig {
            theme_preset: "porcelain".into(),
            system_glass: true,
            ..Default::default()
        };

        let normal = compute_native_material(&cfg, false, false);
        assert!(!normal.dark);
        assert!(normal.radius > 0);

        let fs = compute_native_material(&cfg, false, true);
        assert_eq!(fs.radius, 0);

        cfg.dashboard_flat = true;
        let dash = compute_native_material(&cfg, true, false);
        assert_eq!(dash.material_type, "opaque");
    }
}
