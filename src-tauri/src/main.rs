#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod export;
#[cfg(windows)]
mod export_windows;
mod images;
mod recent;
mod relocate;
mod storage;
mod untitled;
use recent::Recent;
mod transfer;
use std::path::PathBuf;
use storage::{atomic, error, markdown, Document, Receipt, Result, Workspace};
use tauri::{Manager, State};

fn filter() -> rfd::AsyncFileDialog {
    rfd::AsyncFileDialog::new().add_filter(
        "Markdown",
        &[
            "md", "markdown", "mdown", "mkd", "mkdn", "mdwn", "mdtxt", "mdtext",
        ],
    )
}
#[tauri::command]
fn startup(state: State<Workspace>) -> Vec<PathBuf> {
    state.initial.clone()
}

#[tauri::command]
async fn pick_files(state: State<'_, Workspace>) -> Result<Vec<PathBuf>> {
    let paths = filter()
        .pick_files()
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|f| f.path().to_owned())
        .filter(|p| markdown(p))
        .collect::<Vec<_>>();
    for path in &paths {
        state.permit(path);
    }
    Ok(paths)
}

#[tauri::command]
async fn read_document(
    path: PathBuf,
    state: State<'_, Workspace>,
    recent: State<'_, Recent>,
) -> Result<Document> {
    if state.check(&path).is_err() && recent.allowed(&path) {
        if !path.is_file() {
            return Err(format!(
                "最近文件已移动或无法访问，请重新打开：{}",
                path.display()
            ));
        }
        state.permit(&path)
    }
    state.read(path)
}

fn same_path(a: &std::path::Path, b: &std::path::Path) -> bool {
    if a == b
        || (cfg!(windows)
            && a.to_string_lossy().replace('/', "\\").to_lowercase()
                == b.to_string_lossy().replace('/', "\\").to_lowercase())
    {
        return true;
    }
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}
fn save_as_target(mut selected: PathBuf, other_paths: &[PathBuf]) -> Result<PathBuf> {
    if selected.extension().is_none() {
        selected.set_extension("md");
        if selected.try_exists().map_err(error)? {
            return Err("补全 .md 扩展名后文件已存在，请在另存为窗口中明确选择目标。".into());
        }
    }
    if !selected.is_absolute() || !markdown(&selected) || selected.is_symlink() {
        return Err("请选择常规 Markdown 文件".into());
    }
    if other_paths.iter().any(|p| same_path(p, &selected)) {
        return Err("目标文件已在另一标签中打开，请另选文件名。".into());
    }
    Ok(selected)
}

// Copy unedited source bytes verbatim on Save As, even for a mixture of LF
// and CRLF. Never substitute disk text when the editor or original has changed.
fn original_for_copy(path: &std::path::Path, revision: &str, content: &str) -> Option<String> {
    if revision.is_empty() {
        return None;
    }
    let source = std::fs::read_to_string(path).ok()?;
    if storage::hash(source.as_bytes()) != revision {
        return None;
    }
    let normalized = source
        .strip_prefix('\u{feff}')
        .unwrap_or(&source)
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    (normalized == content).then_some(source)
}

#[tauri::command]
async fn save_document(
    path: Option<PathBuf>,
    name: String,
    content: String,
    revision: String,
    crlf: bool,
    bom: bool,
    origin: Option<PathBuf>,
    other_paths: Option<Vec<PathBuf>>,
    images: Option<Vec<String>>,
    state: State<'_, Workspace>,
    recent: State<'_, Recent>,
) -> Result<Option<Receipt>> {
    let receipt = if let Some(file) = path {
        state.check(&file)?;
        if revision.is_empty() {
            return Err("缺少磁盘版本记录，请另存为".into());
        }
        state.save(file, &content, crlf, bom, Some(&revision))?
    } else {
        if let Some(old) = &origin {
            state.check(old)?;
        }
        let Some(file) = filter().set_file_name(&name).save_file().await else {
            return Ok(None);
        };
        let target = save_as_target(file.path().to_owned(), &other_paths.unwrap_or_default())?;
        let same = origin.as_deref().is_some_and(|p| same_path(p, &target));
        let expected = if same {
            if revision.is_empty() {
                return Err("请为恢复副本选择新文件名，原文件未覆盖。".into());
            }
            revision.clone()
        } else {
            if state.has_recovery(&target)? {
                return Err("目标文件还有恢复草稿，请先处理草稿或更换名称。".into());
            }
            if target.try_exists().map_err(error)? {
                storage::hash(&std::fs::read(&target).map_err(error)?)
            } else {
                String::new()
            }
        };
        state.permit(&target);
        if let Some(source) = origin.as_deref().filter(|_| !same) {
            relocate::copy_references(source, &target, images.as_deref().unwrap_or_default())?;
        }
        if let Some(raw) = origin
            .as_deref()
            .and_then(|path| original_for_copy(path, &revision, &content))
        {
            state.save(target, &raw, false, false, Some(&expected))?
        } else {
            state.save(target, &content, crlf, bom, Some(&expected))?
        }
    };
    let _ = recent.remember(&receipt.path, None);
    Ok(Some(receipt))
}
#[tauri::command]
async fn recovery(
    window: tauri::WebviewWindow,
    path: PathBuf,
    content: Option<String>,
    revision: Option<String>,
    state: State<'_, Workspace>,
) -> Result<()> {
    state.snapshot(
        window.label(),
        &path,
        content.as_deref(),
        revision.as_deref(),
    )
}
#[tauri::command]
async fn resolve_recovery(
    window: tauri::WebviewWindow,
    path: PathBuf,
    id: String,
    restore: bool,
    state: State<'_, Workspace>,
) -> Result<()> {
    state.resolve_recovery(window.label(), &path, &id, restore)
}
#[cfg(test)]
mod destination_tests {
    use super::*;
    #[test]
    fn save_as_keeps_mixed_line_endings_only_for_unchanged_content() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("mixed.md");
        let raw = "\u{feff}第一行\n第二行\r\n";
        std::fs::write(&path, raw).unwrap();
        let rev = storage::hash(raw.as_bytes());
        assert_eq!(
            original_for_copy(&path, &rev, "第一行\n第二行\n").as_deref(),
            Some(raw)
        );
        assert!(original_for_copy(&path, &rev, "已编辑").is_none());
        assert!(original_for_copy(&path, "old", "第一行\n第二行\n").is_none());
    }
    #[test]
    fn never_silently_overwrite_an_appended_extension_or_an_open_tab() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("笔记.md");
        let stem = d.path().join("笔记");
        assert_eq!(save_as_target(stem.clone(), &[]).unwrap(), path);
        std::fs::write(&path, "原文").unwrap();
        assert!(save_as_target(stem, &[]).is_err());
        assert!(save_as_target(path.clone(), std::slice::from_ref(&path)).is_err());
        assert!(save_as_target(path.clone(), &[]).is_ok());
        assert_eq!(std::fs::read_to_string(path).unwrap(), "原文");
    }
}
#[tauri::command]
async fn export_html(name: String, content: String) -> Result<Option<PathBuf>> {
    let Some(file) = rfd::AsyncFileDialog::new()
        .add_filter("HTML", &["html", "htm"])
        .set_file_name(&name)
        .save_file()
        .await
    else {
        return Ok(None);
    };
    let path = file.path();
    if !matches!(
        path.extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_lowercase())
            .as_deref(),
        Some("html" | "htm")
    ) {
        return Err("请选择 .html 文件".into());
    }
    atomic(path, content.as_bytes())?;
    Ok(Some(path.to_owned()))
}
#[tauri::command]
async fn browse(url: String) -> Result<()> {
    let parsed = url::Url::parse(&url).map_err(error)?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return Err("只打开网页链接".into());
    }
    open::that(parsed.as_str()).map_err(error)
}

#[tauri::command]
async fn show_directory(path: PathBuf, state: State<'_, Workspace>) -> Result<()> {
    state.check(&path)?;
    let parent = path.parent().ok_or("找不到所在目录")?;
    if !parent.is_dir() {
        return Err("所在目录不存在".into());
    }
    open::that(parent).map_err(error)
}

#[tauri::command]
async fn rename_document(
    window: tauri::WebviewWindow,
    path: PathBuf,
    name: String,
    revision: String,
    state: State<'_, Workspace>,
    recent: State<'_, Recent>,
) -> Result<PathBuf> {
    let next = state.rename(window.label(), &path, &name, &revision)?;
    let _ = recent.remember(&next, Some(&path));
    Ok(next)
}

fn main() {
    tauri::Builder::default()
        .manage(transfer::Transfers::default())
        .manage(export::Jobs::default())
        .setup(|app| {
            let paths = std::env::args_os()
                .skip(1)
                .filter_map(|p| std::path::absolute(p).ok())
                .filter(|p| markdown(p) && p.is_file())
                .collect();
            app.manage(images::ImageDirectories::new(
                app.path().app_data_dir()?.join("image-directories.json"),
            ));
            app.manage(untitled::Untitled::new(
                app.path().app_data_dir()?.join("recovery/untitled"),
            ));
            app.manage(Recent::new(app.path().app_data_dir()?.join("recent.json")));
            app.manage(Workspace::new(
                app.path().app_data_dir()?.join("recovery"),
                paths,
            ));
            Ok(())
        })
        .on_window_event(|win, event| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                for path in paths {
                    win.state::<Workspace>().permit(path);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            startup,
            recent::recent_files,
            recent::record_recent,
            recent::clear_recent,
            recent::check_local_update,
            pick_files,
            read_document,
            save_document,
            recovery,
            export_html,
            export::export_page,
            export::export_ready,
            export::export_document,
            images::local_image,
            images::paste_image,
            images::choose_image_directory,
            images::image_directories,
            untitled::untitled_draft,
            untitled::pending_untitled,
            untitled::resolve_untitled,
            resolve_recovery,
            browse,
            show_directory,
            rename_document,
            transfer::detach_note,
            transfer::take_note,
            transfer::note_ready
        ])
        .run(tauri::generate_context!())
        .expect("LightMark failed to start");
}
