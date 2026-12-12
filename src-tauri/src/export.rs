use crate::storage::{error, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc, Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Pdf,
    Png,
}
#[derive(Serialize)]
pub struct Page {
    html: String,
    format: Format,
}
struct Job {
    page: Option<Page>,
    ready: mpsc::Sender<Result<(u32, f64)>>,
}
#[derive(Default)]
pub struct Jobs {
    serial: AtomicU64,
    pending: Mutex<HashMap<String, Job>>,
}

#[tauri::command]
pub fn export_page(window: WebviewWindow, jobs: State<Jobs>) -> Result<Page> {
    jobs.pending
        .lock()
        .map_err(error)?
        .get_mut(window.label())
        .and_then(|job| job.page.take())
        .ok_or_else(|| "导出任务已失效".into())
}
#[tauri::command]
pub fn export_ready(
    window: WebviewWindow,
    jobs: State<Jobs>,
    height: u32,
    ratio: f64,
    failure: Option<String>,
) -> Result<()> {
    let pending = jobs.pending.lock().map_err(error)?;
    let job = pending.get(window.label()).ok_or("导出任务已失效")?;
    job.ready
        .send(if let Some(failure) = failure {
            Err(failure)
        } else {
            Ok((height, ratio))
        })
        .map_err(error)
}
#[tauri::command]
pub async fn export_document(
    app: AppHandle,
    jobs: State<'_, Jobs>,
    name: String,
    html: String,
    format: Format,
) -> Result<Option<PathBuf>> {
    let (title, ext) = match format {
        Format::Pdf => ("PDF", "pdf"),
        Format::Png => ("PNG", "png"),
    };
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title(format!("导出 {title}"))
        .add_filter(title, &[ext])
        .set_file_name(&name)
        .save_file()
        .await
    else {
        return Ok(None);
    };
    let output = file.path().to_owned();
    if !output
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case(ext))
    {
        return Err(format!("请选择 .{ext} 文件"));
    }
    run_export(app, &jobs, output.clone(), Page { html, format }).await?;
    Ok(Some(output))
}

async fn run_export(app: AppHandle, jobs: &Jobs, output: PathBuf, page: Page) -> Result<()> {
    let label = format!("export-{}", jobs.serial.fetch_add(1, Ordering::Relaxed));
    let (tx, rx) = mpsc::channel();
    let format = page.format;
    jobs.pending.lock().map_err(error)?.insert(
        label.clone(),
        Job {
            page: Some(page),
            ready: tx,
        },
    );
    let result = async {
        let window = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
            .inner_size(960., 900.)
            .visible(false)
            .focused(false)
            .skip_taskbar(true)
            .decorations(false)
            .title("LightMark")
            .build()
            .map_err(error)?;
        let surface = window.clone();
        let job = tauri::async_runtime::spawn_blocking(move || {
            let (height, ratio) = rx
                .recv_timeout(Duration::from_secs(60))
                .map_err(|_| "等待导出排版超时")??;
            write_output(&surface, output, format, height, ratio)
        })
        .await;
        let _ = window.destroy();
        job.map_err(error)?
    }
    .await;
    jobs.pending.lock().map_err(error)?.remove(&label);
    result
}

#[cfg(windows)]
fn write_output(
    window: &WebviewWindow,
    output: PathBuf,
    format: Format,
    height: u32,
    ratio: f64,
) -> Result<()> {
    use crate::export_windows::{long_png, pdf};
    use std::{fs, io::Read};
    let dir = tempfile::tempdir_in(output.parent().ok_or("缺少导出目录")?).map_err(error)?;
    let path = dir.path().join(match format {
        Format::Pdf => "output.pdf",
        Format::Png => "output.png",
    });
    let header: &[u8] = match format {
        Format::Pdf => {
            pdf(window, &path)?;
            b"%PDF-"
        }
        Format::Png => {
            long_png(window, &path, height, ratio)?;
            b"\x89PNG\r\n\x1a\n"
        }
    };
    let mut file = fs::File::open(&path).map_err(error)?;
    let mut bytes = [0; 8];
    file.read_exact(&mut bytes).map_err(error)?;
    if !bytes.starts_with(header) || file.metadata().map_err(error)?.len() <= 64 {
        return Err("导出文件无效".into());
    }
    drop(file);
    fs::rename(path, output).map_err(error)
}
#[cfg(not(windows))]
fn write_output(_: &WebviewWindow, _: PathBuf, _: Format, _: u32, _: f64) -> Result<()> {
    Err("此版本的 PDF 与 PNG 导出需要 Windows WebView2".into())
}
