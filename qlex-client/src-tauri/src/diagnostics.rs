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

pub fn probe_local_agent_dirs(home: &Path) -> Vec<AgentProbeResult> {
    let targets: [(&'static str, PathBuf); 8] = [
        ("codex", home.join(".codex")),
        ("claude", home.join(".claude")),
        ("antigravity", home.join(".gemini").join("antigravity")),
        ("t3code", home.join(".t3")),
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

        let results = probe_local_agent_dirs(&root);
        assert_eq!(results.len(), 8);
        assert!(results.iter().find(|r| r.source == "codex").unwrap().exists);
        assert!(results.iter().find(|r| r.source == "hermes").unwrap().exists);
        assert!(!results.iter().find(|r| r.source == "claude").unwrap().exists);

        let _ = fs::remove_dir_all(&root);
    }
}
