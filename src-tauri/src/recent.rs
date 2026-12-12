use crate::storage::{atomic, error, markdown, Result, Workspace};
use semver::Version;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::State;

const MAX_FILES: usize = 15;
pub struct Recent {
    path: PathBuf,
    lock: Mutex<()>,
}

impl Recent {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            lock: Mutex::new(()),
        }
    }
    fn load(&self) -> Result<Vec<PathBuf>> {
        match fs::read(&self.path) {
            Ok(bytes) => {
                let mut items: Vec<PathBuf> = serde_json::from_slice(&bytes).map_err(error)?;
                items.retain(|p| p.is_absolute() && markdown(p));
                items.truncate(MAX_FILES);
                Ok(items)
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
            Err(err) => Err(error(err)),
        }
    }
    fn save(&self, items: &[PathBuf]) -> Result<()> {
        fs::create_dir_all(self.path.parent().ok_or("无法获取设置目录")?).map_err(error)?;
        atomic(&self.path, &serde_json::to_vec(items).map_err(error)?)
    }
    pub fn remember(&self, path: &Path, previous: Option<&Path>) -> Result<()> {
        if !path.is_absolute() || !markdown(path) {
            return Err("不是 Markdown 文件".into());
        }
        let _guard = self.lock.lock().map_err(error)?;
        let mut items = self.load()?;
        if previous.is_none() && items.first().is_some_and(|p| p == path) {
            return Ok(());
        }
        items.retain(|p| !same(p, path) && !previous.is_some_and(|old| same(old, p)));
        items.insert(0, path.to_owned());
        items.truncate(MAX_FILES);
        self.save(&items)
    }
    pub fn allowed(&self, path: &Path) -> bool {
        self.load()
            .is_ok_and(|paths| paths.iter().any(|p| same(p, path)))
    }
}
fn same(a: &Path, b: &Path) -> bool {
    if cfg!(windows) {
        a.to_string_lossy()
            .eq_ignore_ascii_case(&b.to_string_lossy())
    } else {
        a == b
    }
}

#[tauri::command]
pub fn recent_files(recent: State<Recent>) -> Result<Vec<PathBuf>> {
    recent.load()
}
#[tauri::command]
pub fn record_recent(path: PathBuf, files: State<Workspace>, recent: State<Recent>) -> Result<()> {
    files.check(&path)?;
    recent.remember(&path, None)
}
#[tauri::command]
pub fn clear_recent(recent: State<Recent>) -> Result<()> {
    let _guard = recent.lock.lock().map_err(error)?;
    recent.save(&[])
}

fn newer_package(folder: &Path, current: &Version) -> Option<Version> {
    fs::read_dir(folder)
        .ok()?
        .flatten()
        .filter(|entry| entry.path().is_file())
        .filter_map(|entry| {
            let file = entry.file_name();
            Version::parse(
                file.to_str()?
                    .strip_prefix("LightMark-")?
                    .strip_suffix("-windows-x64.zip")?,
            )
            .ok()
        })
        .filter(|version| version > current && version.pre.is_empty())
        .max()
}
#[tauri::command]
pub fn check_local_update(app: tauri::AppHandle) -> Result<Option<String>> {
    let exe = std::env::current_exe().map_err(error)?;
    let dir = exe.parent().ok_or("无法读取程序目录")?;
    let parent = dir
        .parent()
        .filter(|p| p.file_name().is_some_and(|name| name == "release"));
    Ok(std::iter::once(dir)
        .chain(parent)
        .filter_map(|folder| newer_package(folder, &app.package_info().version))
        .max()
        .map(|version| version.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn history_persists_moves_to_front_renames_and_clears_only_the_list() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("recent.json");
        let file = dir.path().join("笔记.md");
        let h = Recent::new(db.clone());
        fs::write(&file, "keep me").unwrap();
        for i in 0..20 {
            h.remember(&dir.path().join(format!("{i}.md")), None)
                .unwrap()
        }
        h.remember(&file, None).unwrap();
        let other = dir.path().join("19.md");
        h.remember(&other, None).unwrap();
        let items = Recent::new(db).load().unwrap();
        assert_eq!(items.len(), MAX_FILES);
        assert_eq!(&items[..2], &[other.clone(), file.clone()]);
        assert_eq!(items.iter().filter(|p| *p == &other).count(), 1);
        h.remember(&dir.path().join("新名字.md"), Some(&other))
            .unwrap();
        assert!(!h.allowed(&other));
        assert!(!h.allowed(&dir.path().join("0.md")));
        h.save(&[]).unwrap();
        assert!(h.load().unwrap().is_empty());
        assert_eq!(fs::read_to_string(file).unwrap(), "keep me");
    }
    #[test]
    fn package_check_uses_version_order_and_skips_unrelated_archives() {
        let dir = tempfile::tempdir().unwrap();
        for name in [
            "LightMark-0.1.9-windows-x64.zip",
            "LightMark-0.1.10-windows-x64.zip",
            "LightMark-1.0.0-rc1-windows-x64.zip",
            "Different-3.0.0-windows-x64.zip",
        ] {
            fs::write(dir.path().join(name), b"fixture").unwrap();
        }
        assert_eq!(
            newer_package(dir.path(), &Version::new(0, 1, 8)),
            Some(Version::new(0, 1, 10))
        );
        assert_eq!(newer_package(dir.path(), &Version::new(0, 1, 10)), None)
    }
}
