//! Debug-only integration test for the real WebView -> Rust -> Node path.
use std::path::PathBuf;
use tauri::{webview::PageLoadEvent, Listener, Wry};

const SCRIPT: &str = include_str!("../../desktop/ui/smoke.js");

pub fn attach(builder: tauri::Builder<Wry>) -> tauri::Builder<Wry> {
    if !crate::is_smoke() {
        return builder;
    }
    builder.on_page_load(|webview, payload| {
        if webview.label() == "main" && payload.event() == PageLoadEvent::Finished {
            let script = format!(
                r#"Promise.resolve({SCRIPT})
                    .catch(error => ({{ ok: false, error: String(error) }}))
                    .then(payload => window.__TAURI_INTERNALS__.invoke("plugin:event|emit",
                         {{ event: "qlex://smoke-result", payload }}));"#
            );
            if let Err(error) = webview.eval(&script) {
                eprintln!("QLEX smoke evaluation failed: {error}");
            }
        }
    })
}

pub fn isolate(app: &tauri::App<Wry>, normal: PathBuf) -> std::io::Result<PathBuf> {
    if !crate::is_smoke() {
        return Ok(normal);
    }
    let dir = std::env::temp_dir().join(format!("qlex-tauri-smoke-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&dir)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.once("qlex://smoke-result", move |event| {
        let _ = tx.send(event.payload().to_owned());
    });
    let handle = app.handle().clone();
    let cleanup = dir.clone();
    tauri::async_runtime::spawn(async move {
        let message = tokio::time::timeout(std::time::Duration::from_secs(30), rx)
            .await
            .ok()
            .and_then(Result::ok)
            .unwrap_or_else(|| "Tauri smoke timed out".into());
        let result = serde_json::from_str::<serde_json::Value>(&message).unwrap_or_default();
        eprintln!("QLEX smoke result: {message}");
        let _ = std::fs::remove_dir_all(cleanup);
        handle.exit(if result["ok"] == true { 0 } else { 1 });
    });
    Ok(dir)
}
