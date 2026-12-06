use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::fs;
use std::path::PathBuf;
use uuid::Uuid;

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

    pub fn apply_patch(&mut self, patch: &Value) {
        if let Some(obj) = patch.as_object() {
            if let Some(v) = obj.get("themePreset").and_then(Value::as_str) {
                self.theme_preset = v.to_string();
            }
            if let Some(v) = obj.get("systemGlass").and_then(Value::as_bool) {
                self.system_glass = v;
            }
            if let Some(v) = obj.get("macBackdrop").and_then(Value::as_str) {
                self.mac_backdrop = v.to_string();
            }
            if let Some(v) = obj.get("winBackdrop").and_then(Value::as_str) {
                self.win_backdrop = v.to_string();
            }
            if let Some(v) = obj.get("glassOpacity").and_then(Value::as_u64) {
                self.glass_opacity = v.min(100) as u8;
            }
            if let Some(v) = obj.get("macGlassTint").and_then(Value::as_u64) {
                self.mac_glass_tint = v.min(100) as u8;
            }
            if let Some(v) = obj.get("macClearGlassTint").and_then(Value::as_u64) {
                self.mac_clear_glass_tint = v.min(100) as u8;
            }
            if let Some(v) = obj.get("alwaysOnTop").and_then(Value::as_bool) {
                self.always_on_top = v;
            }
            if let Some(v) = obj.get("dashboardFlat").and_then(Value::as_bool) {
                self.dashboard_flat = v;
            }
        }
        *self = self.clone().normalize();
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

/// Preserves unknown fields written by the Node backend while giving Rust fast,
/// type-safe access to shell settings (appearance, bounds, keepRunning, edgeDock).
pub struct LocalConfigStore {
    path: PathBuf,
}

impl LocalConfigStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn read_raw(&self) -> Map<String, Value> {
        match fs::read_to_string(&self.path) {
            Ok(content) => serde_json::from_str::<Map<String, Value>>(&content)
                .unwrap_or_else(|_| Self::default_map()),
            Err(_) => Self::default_map(),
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

    pub fn save_window_bounds(&self, bounds: WindowBounds) -> Result<(), String> {
        let mut raw = self.read_raw();
        let clamped = bounds.clamped();
        raw.insert(
            "windowBounds".to_string(),
            serde_json::to_value(clamped).map_err(|e| e.to_string())?,
        );
        self.write_raw(&raw)
    }

    pub fn update_appearance(&self, patch: &Value) -> Result<AppearanceConfig, String> {
        let mut raw = self.read_raw();
        let mut current = raw
            .get("appearance")
            .and_then(|v| serde_json::from_value::<AppearanceConfig>(v.clone()).ok())
            .unwrap_or_default()
            .normalize();
        current.apply_patch(patch);
        raw.insert(
            "appearance".to_string(),
            serde_json::to_value(&current).map_err(|e| e.to_string())?,
        );
        self.write_raw(&raw)?;
        Ok(current)
    }

    fn write_raw(&self, map: &Map<String, Value>) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let tmp = self.path.with_extension("json.tmp");
        let serialized = serde_json::to_string_pretty(map).map_err(|e| e.to_string())?;
        fs::write(&tmp, serialized).map_err(|e| e.to_string())?;
        fs::rename(&tmp, &self.path).map_err(|e| e.to_string())?;
        Ok(())
    }

    fn default_map() -> Map<String, Value> {
        let mut m = Map::new();
        m.insert("version".to_string(), Value::from(1));
        m.insert("deviceId".to_string(), Value::from(Uuid::new_v4().to_string()));
        m.insert("configured".to_string(), Value::from(false));
        m.insert("keepRunning".to_string(), Value::from(true));
        m.insert("edgeDock".to_string(), Value::from("off"));
        m.insert("edgeDockMode".to_string(), Value::from("autoHide"));
        m.insert("projects".to_string(), Value::Array(vec![]));
        m.insert(
            "appearance".to_string(),
            serde_json::to_value(AppearanceConfig::default()).unwrap_or(Value::Null),
        );
        m
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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
    fn store_preserves_unknown_fields_on_appearance_patch() {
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
                "customExtraField": "keep-me"
            }))
            .unwrap(),
        )
        .unwrap();

        let store = LocalConfigStore::new(file.clone());
        let updated = store
            .update_appearance(&json!({"winBackdrop": "solid", "alwaysOnTop": true}))
            .unwrap();
        assert_eq!(updated.win_backdrop, "solid");
        assert!(updated.always_on_top);

        let raw = store.read_raw();
        assert_eq!(raw.get("customExtraField").and_then(Value::as_str), Some("keep-me"));
        assert!(!store.keep_running());

        let _ = fs::remove_dir_all(&dir);
    }
}
