use serde::Serialize;
use std::path::{Path, PathBuf};

/// Phase-2 Pure Rust foundation: native local AI agent directory & skill namespace probe.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentProbeResult {
    pub source: &'static str,
    pub path: String,
    pub exists: bool,
}

fn orca_data_dir(home: &Path) -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        let app_support = home.join("Library").join("Application Support").join("orca");
        if app_support.exists() {
            return app_support;
        }
        home.join(".orca")
    }
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            let p = PathBuf::from(appdata).join("orca");
            if p.exists() {
                return p;
            }
        }
        home.join(".orca")
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let cfg = home.join(".config").join("orca");
        if cfg.exists() {
            return cfg;
        }
        home.join(".orca")
    }
}

pub fn probe_local_agent_dirs(home: &Path) -> Vec<AgentProbeResult> {
    let targets: [(&'static str, PathBuf); 9] = [
        ("codex", home.join(".codex")),
        ("claude", home.join(".claude")),
        ("antigravity", home.join(".gemini").join("antigravity")),
        ("t3code", home.join(".t3")),
        ("orca", orca_data_dir(home)),
        ("hermes", home.join(".hermes")),
        ("dsh", home.join(".dsh")),
        ("workbuddy", home.join(".workbuddy")),
        ("zcode", home.join(".zcode")),
    ];

    targets
        .into_iter()
        .map(|(source, p)| AgentProbeResult {
            source,
            exists: p.exists(),
            path: p.to_string_lossy().into_owned(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use uuid::Uuid;

    #[test]
    fn probes_expected_agent_directories() {
        let root = std::env::temp_dir().join(format!("qlex-probe-{}", Uuid::new_v4()));
        fs::create_dir_all(root.join(".codex")).unwrap();
        fs::create_dir_all(root.join(".hermes")).unwrap();
        fs::create_dir_all(root.join(".orca")).unwrap();

        let results = probe_local_agent_dirs(&root);
        assert_eq!(results.len(), 9);
        assert!(results.iter().find(|r| r.source == "codex").unwrap().exists);
        assert!(results.iter().find(|r| r.source == "hermes").unwrap().exists);
        assert!(results.iter().find(|r| r.source == "orca").unwrap().exists);
        assert!(!results.iter().find(|r| r.source == "claude").unwrap().exists);

        let _ = fs::remove_dir_all(&root);
    }
}
