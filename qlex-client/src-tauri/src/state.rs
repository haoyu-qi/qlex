use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppearanceConfig {
    #[serde(default = "default_theme_preset")]
    pub theme_preset: String,
    #[serde(default = "default_true")]
    pub system_glass: bool,
    #[serde(default = "default_mac_backdrop")]
    pub mac_backdrop: String,
    #[serde(default = "default_win_backdrop")]
    pub win_backdrop: String,
    #[serde(default = "default_glass_opacity")]
    pub glass_opacity: u8,
    #[serde(default)]
    pub mac_glass_tint: u8,
    #[serde(default = "default_clear_tint")]
    pub mac_clear_glass_tint: u8,
    #[serde(default)]
    pub always_on_top: bool,
    #[serde(default)]
    pub dashboard_flat: bool,
}

fn default_theme_preset() -> String {
    "default".to_string()
}
fn default_true() -> bool {
    true
}
fn default_mac_backdrop() -> String {
    "vibrancy".to_string()
}
fn default_win_backdrop() -> String {
    "mica".to_string()
}
fn default_glass_opacity() -> u8 {
    68
}
fn default_clear_tint() -> u8 {
    35
}

impl Default for AppearanceConfig {
    fn default() -> Self {
        Self {
            theme_preset: default_theme_preset(),
            system_glass: true,
            mac_backdrop: default_mac_backdrop(),
            win_backdrop: default_win_backdrop(),
            glass_opacity: default_glass_opacity(),
            mac_glass_tint: 0,
            mac_clear_glass_tint: default_clear_tint(),
            always_on_top: false,
            dashboard_flat: false,
        }
    }
}

impl AppearanceConfig {
    pub fn normalize(mut self) -> Self {
        if !matches!(
            self.theme_preset.as_str(),
            "default" | "obsidian" | "porcelain"
        ) {
            self.theme_preset = default_theme_preset();
        }
        if !matches!(
            self.mac_backdrop.as_str(),
            "vibrancy" | "liquid-glass" | "liquid-glass-clear"
        ) {
            self.mac_backdrop = default_mac_backdrop();
        }
        if !matches!(self.win_backdrop.as_str(), "mica" | "acrylic" | "solid") {
            self.win_backdrop = default_win_backdrop();
        }
        self.glass_opacity = self.glass_opacity.clamp(15, 100);
        self.mac_glass_tint = self.mac_glass_tint.clamp(0, 100);
        self.mac_clear_glass_tint = self.mac_clear_glass_tint.clamp(0, 100);
        self
    }

    pub fn is_light(&self) -> bool {
        self.theme_preset == "porcelain"
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WindowBounds {
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub width: u32,
    pub height: u32,
}

impl Default for WindowBounds {
    fn default() -> Self {
        Self {
            x: None,
            y: None,
            width: 1080,
            height: 720,
        }
    }
}

impl WindowBounds {
    pub fn clamped(self) -> Self {
        Self {
            x: self.x,
            y: self.y,
            width: self.width.clamp(880, 2200),
            height: self.height.clamp(620, 1500),
        }
    }
}

/// Read-only boot and window settings. Only the Node LocalStore writes state.json.
/// An unreadable file must never be replaced by a shell-generated default state.
pub struct LocalConfigStore {
    path: PathBuf,
}

impl LocalConfigStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    fn read_raw(&self) -> Map<String, Value> {
        match fs::read_to_string(&self.path) {
            Ok(content) => serde_json::from_str::<Map<String, Value>>(&content).unwrap_or_default(),
            Err(_) => Map::new(),
        }
    }

    pub fn appearance(&self) -> AppearanceConfig {
        let raw = self.read_raw();
        raw.get("appearance")
            .and_then(|v| serde_json::from_value::<AppearanceConfig>(v.clone()).ok())
            .unwrap_or_default()
            .normalize()
    }

    pub fn keep_running(&self) -> bool {
        self.read_raw()
            .get("keepRunning")
            .and_then(Value::as_bool)
            .unwrap_or(true)
    }

    pub fn window_bounds(&self) -> WindowBounds {
        let raw = self.read_raw();
        raw.get("windowBounds")
            .and_then(|v| serde_json::from_value::<WindowBounds>(v.clone()).ok())
            .unwrap_or_default()
            .clamped()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use uuid::Uuid;

    #[test]
    fn appearance_normalization_clamps_and_validates() {
        let cfg = AppearanceConfig {
            theme_preset: "invalid".into(),
            system_glass: true,
            mac_backdrop: "bad".into(),
            win_backdrop: "acrylic".into(),
            glass_opacity: 5,
            mac_glass_tint: 200,
            mac_clear_glass_tint: 40,
            always_on_top: true,
            dashboard_flat: false,
        }
        .normalize();

        assert_eq!(cfg.theme_preset, "default");
        assert_eq!(cfg.mac_backdrop, "vibrancy");
        assert_eq!(cfg.win_backdrop, "acrylic");
        assert_eq!(cfg.glass_opacity, 15);
        assert_eq!(cfg.mac_glass_tint, 100);
    }

    #[test]
    fn shell_reads_existing_state_without_rewriting_or_repairing_it() {
        let dir = std::env::temp_dir().join(format!("qlex-rust-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("state.json");
        fs::write(
            &file,
            serde_json::to_string(&json!({
                "version": 1,
                "deviceId": "dev-123",
                "configured": true,
                "keepRunning": false,
                "projects": [{"id": "p1", "name": "demo", "directory": "/tmp/demo"}],
                "appearance": {"winBackdrop": "solid", "alwaysOnTop": true},
                "windowBounds": {"x": -48, "y": 42, "width": 1234, "height": 850},
                "customExtraField": "keep-me"
            }))
            .unwrap(),
        )
        .unwrap();

        let store = LocalConfigStore::new(file.clone());
        let saved = fs::read(&file).unwrap();
        assert_eq!(store.appearance().win_backdrop, "solid");
        assert!(store.appearance().always_on_top);
        assert!(!store.keep_running());
        assert_eq!(store.window_bounds().x, Some(-48));
        assert_eq!(fs::read(&file).unwrap(), saved);
        fs::write(&file, "incomplete").unwrap();
        assert_eq!(store.window_bounds(), WindowBounds::default());
        assert_eq!(fs::read_to_string(&file).unwrap(), "incomplete");
        fs::remove_dir_all(dir).unwrap();
    }
}
