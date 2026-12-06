use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex};
use tokio::time::{timeout, Duration};

type PendingMap = HashMap<u64, oneshot::Sender<Result<Value, String>>>;

struct BridgeProcess {
    stdin: ChildStdin,
    _child: Child,
}

pub struct BridgeManager {
    data_dir: PathBuf,
    script_path: PathBuf,
    app_version: String,
    app: AppHandle,
    next_id: AtomicU64,
    pending: Arc<Mutex<PendingMap>>,
    process: Arc<Mutex<Option<BridgeProcess>>>,
}

impl BridgeManager {
    pub fn new(app: AppHandle, data_dir: PathBuf, script_path: PathBuf, app_version: String) -> Self {
        Self {
            data_dir,
            script_path,
            app_version,
            app,
            next_id: AtomicU64::new(1),
            pending: Arc::new(Mutex::new(HashMap::new())),
            process: Arc::new(Mutex::new(None)),
        }
    }

    pub fn resolve_script_path(resource_dir: Option<&Path>) -> PathBuf {
        let mut candidates = vec![
            PathBuf::from("desktop/src/bridge-daemon.js"),
            PathBuf::from("../desktop/src/bridge-daemon.js"),
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../desktop/src/bridge-daemon.js"),
        ];
        if let Some(res) = resource_dir {
            candidates.push(res.join("desktop/src/bridge-daemon.js"));
        }
        candidates
            .into_iter()
            .find(|p| p.exists())
            .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../desktop/src/bridge-daemon.js"))
    }

    fn resolve_node_binary() -> String {
        if let Ok(explicit) = std::env::var("QLEX_NODE_BIN") {
            if Path::new(&explicit).exists() {
                return explicit;
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            for candidate in ["/opt/homebrew/bin/node", "/usr/local/bin/node"] {
                if Path::new(candidate).exists() {
                    return candidate.to_string();
                }
            }
            if let Some(home) = dirs::home_dir() {
                let nvm_versions = home.join(".nvm/versions/node");
                if let Ok(entries) = std::fs::read_dir(nvm_versions) {
                    let mut bins: Vec<PathBuf> = entries
                        .flatten()
                        .map(|e| e.path().join("bin/node"))
                        .filter(|p| p.exists())
                        .collect();
                    bins.sort();
                    if let Some(latest) = bins.pop() {
                        return latest.to_string_lossy().into_owned();
                    }
                }
            }
        }
        #[cfg(target_os = "windows")]
        {
            let program_files = std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".into());
            let candidate = PathBuf::from(program_files).join("nodejs\\node.exe");
            if candidate.exists() {
                return candidate.to_string_lossy().into_owned();
            }
        }
        "node".to_string()
    }

    async fn ensure_started(&self) -> Result<(), String> {
        let mut guard = self.process.lock().await;
        if guard.is_some() {
            return Ok(());
        }

        let node_bin = Self::resolve_node_binary();
        let mut cmd = Command::new(&node_bin);
        cmd.arg(&self.script_path)
            .arg("--data-dir")
            .arg(&self.data_dir)
            .arg("--version")
            .arg(&self.app_version)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("无法启动 QLEX 后台引擎 ({node_bin}): {e}"))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法获取后台引擎 stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法获取后台引擎 stdout".to_string())?;

        *guard = Some(BridgeProcess { stdin, _child: child });
        drop(guard);

        let pending_clone = Arc::clone(&self.pending);
        let process_clone = Arc::clone(&self.process);
        let app_clone = self.app.clone();

        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if let Some(id) = msg.get("id").and_then(Value::as_u64) {
                    if let Some(tx) = pending_clone.lock().await.remove(&id) {
                        let ok = msg.get("ok").and_then(Value::as_bool).unwrap_or(false);
                        if ok {
                            let result = msg.get("result").cloned().unwrap_or(Value::Null);
                            let _ = tx.send(Ok(result));
                        } else {
                            let err = msg
                                .get("error")
                                .and_then(Value::as_str)
                                .unwrap_or("Bridge call failed")
                                .to_string();
                            let _ = tx.send(Err(err));
                        }
                    }
                    continue;
                }
                if let Some(event) = msg.get("event").and_then(Value::as_str) {
                    let payload = msg.get("payload").cloned().unwrap_or(Value::Null);
                    if event == "qlex:state-changed" {
                        let _ = app_clone.emit("qlex://state-changed", payload);
                    }
                }
            }

            // Daemon closed stdout: fail all pending calls and clear handle so next call restarts cleanly.
            *process_clone.lock().await = None;
            let mut map = pending_clone.lock().await;
            for (_, tx) in map.drain() {
                let _ = tx.send(Err("后台引擎连接已断开".to_string()));
            }
        });

        Ok(())
    }

    pub async fn start_background(&self) -> Result<(), String> {
        self.ensure_started().await
    }

    pub async fn call(&self, method: &str, params: Option<Value>) -> Result<Value, String> {
        self.ensure_started().await?;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id, tx);

        let payload = format!(
            "{}\n",
            json!({
                "id": id,
                "method": method,
                "params": params.unwrap_or(Value::Null),
            })
        );

        {
            let mut guard = self.process.lock().await;
            let proc = guard
                .as_mut()
                .ok_or_else(|| "后台引擎未启动".to_string())?;
            if let Err(err) = proc.stdin.write_all(payload.as_bytes()).await {
                self.pending.lock().await.remove(&id);
                *guard = None;
                return Err(format!("写入后台引擎失败: {err}"));
            }
            let _ = proc.stdin.flush().await;
        }

        match timeout(Duration::from_secs(90), rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("后台引擎响应通道已关闭".to_string()),
            Err(_) => {
                self.pending.lock().await.remove(&id);
                Err(format!("调用 {method} 超时 (90s)"))
            }
        }
    }
}
