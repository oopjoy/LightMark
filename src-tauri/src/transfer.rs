//! A detached tab is delivered in memory to one particular webview.
//! No temporary note or JS payload is written to the working directory.
use crate::storage::{error, Result, Workspace};
use serde_json::Value;
use std::{
    collections::HashMap,
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc, Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, State, WebviewWindow, WebviewWindowBuilder};

struct Pending {
    data: Option<Value>,
    done: mpsc::Sender<Result<()>>,
}

#[derive(Default)]
pub struct Transfers {
    serial: AtomicU64,
    tickets: Mutex<HashMap<String, Pending>>,
}
impl Transfers {
    fn register(&self, data: Value) -> Result<(String, mpsc::Receiver<Result<()>>)> {
        let label = format!("note-{}", self.serial.fetch_add(1, Ordering::Relaxed));
        let (done, rx) = mpsc::channel();
        self.tickets.lock().map_err(error)?.insert(
            label.clone(),
            Pending {
                data: Some(data),
                done,
            },
        );
        Ok((label, rx))
    }
    fn take(&self, label: &str) -> Result<Value> {
        self.tickets
            .lock()
            .map_err(error)?
            .get_mut(label)
            .and_then(|pending| pending.data.take())
            .ok_or_else(|| "没有可接收的标签".into())
    }
    fn finish(&self, label: &str, result: Result<()>) -> Result<()> {
        let ticket = self
            .tickets
            .lock()
            .map_err(error)?
            .remove(label)
            .ok_or("窗口交接已失效")?;
        if ticket.data.is_some() {
            return Err("窗口尚未接收文档".into());
        }
        ticket.done.send(result).map_err(error)
    }
}

#[tauri::command]
pub async fn detach_note(
    app: AppHandle,
    window: WebviewWindow,
    payload: Value,
    state: State<'_, Transfers>,
    files: State<'_, Workspace>,
) -> Result<()> {
    if let Some(path) = payload["file"]["path"].as_str().filter(|p| !p.is_empty()) {
        files.check(Path::new(path))?;
    }
    let (label, rx) = state.register(payload)?;
    let mut config = app.config().app.windows[0].clone();
    config.label = label.clone();
    config.visible = false;
    // Cascade relative to the source, while staying within the current monitor.
    if let (Ok(pos), Ok(size), Ok(scale), Ok(Some(monitor))) = (
        window.outer_position(),
        window.inner_size(),
        window.scale_factor(),
        window.current_monitor(),
    ) {
        let area = monitor.work_area();
        let width = (size.width as f64 / scale).min(config.width);
        let height = (size.height as f64 / scale).min(config.height);
        let x = area.position.x as f64 / scale;
        let y = area.position.y as f64 / scale;
        config.center = false;
        config.width = width;
        config.height = height;
        config.x = Some(
            (pos.x as f64 / scale + 30.)
                .min(x + area.size.width as f64 / scale - width)
                .max(x),
        );
        config.y = Some(
            (pos.y as f64 / scale + 30.)
                .min(y + area.size.height as f64 / scale - height)
                .max(y),
        );
    }
    let child = match WebviewWindowBuilder::from_config(&app, &config).and_then(|b| b.build()) {
        Ok(child) => child,
        Err(e) => {
            state.tickets.lock().map_err(error)?.remove(&label);
            return Err(error(e));
        }
    };
    let result = tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(Duration::from_secs(30))
            .unwrap_or_else(|_| Err("接收标签超时，已保留原窗口".into()))
    })
    .await
    .map_err(error)
    .and_then(|r| r);
    if result.is_err() {
        state.tickets.lock().map_err(error)?.remove(&label);
        let _ = child.destroy();
    }
    result
}

#[tauri::command]
pub fn take_note(window: WebviewWindow, state: State<Transfers>) -> Result<Value> {
    state.take(window.label())
}

#[tauri::command]
pub async fn note_ready(
    window: WebviewWindow,
    state: State<'_, Transfers>,
    failure: Option<String>,
) -> Result<()> {
    let result = if let Some(message) = failure {
        Err(message)
    } else {
        window.show().map_err(error).map(|_| {
            let _ = window.set_focus();
        })
    };
    state.finish(window.label(), result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_destination_can_take_and_acknowledge_its_note() {
        let transfers = Transfers::default();
        let (name, rx) = transfers
            .register(serde_json::json!({"doc":"草稿"}))
            .unwrap();
        let (second, rx2) = transfers
            .register(serde_json::json!({"doc":"另一个"}))
            .unwrap();
        assert!(transfers.take("main").is_err());
        assert_eq!(transfers.take(&name).unwrap()["doc"], "草稿");
        assert!(transfers.take(&name).is_err());
        assert!(rx.try_recv().is_err());
        transfers.finish(&name, Ok(())).unwrap();
        assert_eq!(rx.recv().unwrap(), Ok(()));
        assert_eq!(transfers.take(&second).unwrap()["doc"], "另一个");
        transfers.finish(&second, Err("failed".into())).unwrap();
        assert!(rx2.recv().unwrap().is_err());
    }
}
