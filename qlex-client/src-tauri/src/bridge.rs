use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex, MutexGuard};
use tokio::time::{timeout, Duration};

type PendingMap = HashMap<u64, oneshot::Sender<Result<Value, String>>>;

// Each child owns a separate set of requests. An old stdout reader can never
// drain a replacement child's requests, even if the old pipe closes late.
#[derive(Default)]
struct Pending {
    requests: StdMutex<PendingMap>,
    disconnected: AtomicBool,
}

impl Pending {
    fn remove(&self, id: u64) -> Option<oneshot::Sender<Result<Value, String>>> {
        self.requests.lock().unwrap().remove(&id)
    }

    fn disconnect(&self) {
        self.disconnected.store(true, Ordering::Release);
        for (_, tx) in self.requests.lock().unwrap().drain() {
            let _ = tx.send(Err("后台引擎连接已断开".to_string()));
        }
    }
}

struct Request {
    id: u64,
    pending: Arc<Pending>,
}

// Also runs if the caller cancels a command or the timeout elapses.
impl Drop for Request {
    fn drop(&mut self) {
        self.pending.remove(self.id);
    }
}

struct BridgeProcess {
    pending: Arc<Pending>,
    stdin: ChildStdin,
    _child: Child,
}

impl Drop for BridgeProcess {
    fn drop(&mut self) {
        self.pending.disconnect();
    }
}

pub struct BridgeManager {
    data_dir: PathBuf,
    script_path: PathBuf,
    app_version: String,
    app: AppHandle,
    next_id: AtomicU64,
    process: Arc<Mutex<Option<BridgeProcess>>>,
}

impl BridgeManager {
    pub fn new(
        app: AppHandle,
        data_dir: PathBuf,
        script_path: PathBuf,
        app_version: String,
    ) -> Self {
        Self {
            data_dir,
            script_path,
            app_version,
            app,
            next_id: AtomicU64::new(1),
            process: Arc::new(Mutex::new(None)),
        }
    }

    pub fn resolve_script_path(resource_dir: Option<&Path>) -> PathBuf {
        let relative = "desktop/src/bridge-daemon.js";
        let source = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join(relative);
        if cfg!(debug_assertions) && source.is_file() {
            return source;
        }
        resource_dir
            .map(|dir| dir.join(relative))
            .filter(|path| path.is_file())
            .unwrap_or(source)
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
            let program_files =
                std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".into());
            let candidate = PathBuf::from(program_files).join("nodejs\\node.exe");
            if candidate.exists() {
                return candidate.to_string_lossy().into_owned();
            }
        }
        "node".to_string()
    }

    async fn ensure_started(&self) -> Result<MutexGuard<'_, Option<BridgeProcess>>, String> {
        let mut guard = self.process.lock().await;
        if guard.is_some() {
            return Ok(guard);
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
            .stderr(Stdio::inherit())
            .kill_on_drop(true);
        if crate::is_smoke() {
            cmd.arg("--no-background")
                .env("HOME", &self.data_dir)
                .env("USERPROFILE", &self.data_dir)
                .env("CODEX_HOME", self.data_dir.join(".codex"))
                .env(
                    "QLEX_MEMORY_DIR",
                    self.data_dir.join("Documents/QLEX-Memory"),
                );
        }
        if self.app.tray_by_id("qlex-tray").is_none() {
            cmd.arg("--no-tray");
        }

        #[cfg(target_os = "windows")]
        {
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

        let pending = Arc::new(Pending::default());
        *guard = Some(BridgeProcess {
            stdin,
            _child: child,
            pending: Arc::clone(&pending),
        });

        let process_clone = Arc::clone(&self.process);
        let app_clone = self.app.clone();

        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if let Some(id) = msg.get("id").and_then(Value::as_u64) {
                    if let Some(tx) = pending.remove(id) {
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
                    if event == "qlex:state-changed" || event == "qlex:update-found" {
                        // Keep draining stdout even if another command is waiting
                        // for room in the child's stdin pipe.
                        if pending.disconnected.load(Ordering::Acquire) {
                            break;
                        }
                        let _ = app_clone.emit(event.replacen(':', "://", 1).as_str(), payload);
                    }
                }
            }

            let mut guard = process_clone.lock().await;
            if guard
                .as_ref()
                .is_some_and(|p| Arc::ptr_eq(&pending, &p.pending))
            {
                *guard = None;
            }
        });

        Ok(guard)
    }

    pub async fn start_background(&self) -> Result<(), String> {
        self.ensure_started().await.map(drop)
    }

    pub async fn call(&self, method: &str, params: Option<Value>) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let payload = format!(
            "{}\n",
            json!({ "id": id, "method": method, "params": params })
        );
        let (tx, rx) = oneshot::channel();

        // Registration and writing must use the same child. Never replay an
        // interrupted command automatically: it may already have committed.
        let mut guard = self.ensure_started().await?;
        let proc = guard.as_mut().ok_or("后台引擎未启动")?;
        let _request = Request {
            id,
            pending: Arc::clone(&proc.pending),
        };
        proc.pending.requests.lock().unwrap().insert(id, tx);
        let write = timeout(Duration::from_secs(10), async {
            proc.stdin.write_all(payload.as_bytes()).await?;
            proc.stdin.flush().await
        })
        .await;
        if !matches!(write, Ok(Ok(()))) {
            *guard = None;
            return Err(match write {
                Ok(Err(err)) => format!("写入后台引擎失败: {err}"),
                _ => "写入后台引擎超时".into(),
            });
        }
        drop(guard);

        // Full sync has several sequential, individually bounded steps.
        let seconds = if method == "qlex:sync-now" { 210 } else { 90 };
        match timeout(Duration::from_secs(seconds), rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => Err("后台引擎响应通道已关闭".to_string()),
            Err(_) => Err(format!("调用 {method} 超时 ({seconds}s)")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_and_disconnect_are_scoped_to_one_child() {
        let old = Arc::new(Pending::default());
        let new = Arc::new(Pending::default());
        let (old_tx, mut old_rx) = oneshot::channel();
        let (new_tx, mut new_rx) = oneshot::channel();
        old.requests.lock().unwrap().insert(1, old_tx);
        new.requests.lock().unwrap().insert(2, new_tx);
        old.disconnect();
        assert!(old.disconnected.load(Ordering::Acquire));
        assert!(!new.disconnected.load(Ordering::Acquire));
        assert!(old_rx.try_recv().unwrap().is_err());
        assert_eq!(new_rx.try_recv(), Err(oneshot::error::TryRecvError::Empty));
        drop(Request {
            id: 2,
            pending: Arc::clone(&new),
        });
        assert!(new.requests.lock().unwrap().is_empty());
        assert_eq!(new_rx.try_recv(), Err(oneshot::error::TryRecvError::Closed));
    }
}
