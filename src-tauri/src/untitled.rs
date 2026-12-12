//! Crash recovery for untitled documents. Never store a full tab session.
use crate::storage::{atomic, error, try_lease, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::{self, File},
    path::PathBuf,
    sync::Mutex,
};

#[derive(Serialize, Deserialize)]
pub struct Draft {
    id: String,
    name: String,
    content: String,
    #[serde(default)]
    origin: Option<PathBuf>,
}
#[derive(Serialize)]
pub struct Pending {
    id: String,
    name: String,
    #[serde(rename = "modifiedMs")]
    modified_ms: u64,
}

pub struct Untitled {
    dir: PathBuf,
    active: Mutex<HashMap<String, (String, File)>>,
}
impl Untitled {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            active: Mutex::new(HashMap::new()),
        }
    }
    fn record(&self, id: &str) -> Result<PathBuf> {
        if id.len() != 36 || !id.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
            return Err("无效的草稿编号".into());
        }
        Ok(self.dir.join(format!("{id}.json")))
    }
    fn write(
        &self,
        owner: &str,
        id: String,
        name: String,
        content: Option<String>,
        origin: Option<PathBuf>,
    ) -> Result<()> {
        let path = self.record(&id)?;
        let mut active = self.active.lock().map_err(error)?;
        if let Some((who, _)) = active.get(&id) {
            if who != owner {
                return Err("其他窗口正在编辑此草稿".into());
            }
        } else if content.is_none() {
            return Ok(());
        }
        if let Some(text) = content {
            let draft = Draft {
                id: id.clone(),
                name,
                content: text,
                origin,
            };
            let data = serde_json::to_vec(&draft).map_err(error)?;
            if !active.contains_key(&id) {
                fs::create_dir_all(&self.dir).map_err(error)?;
                let lease = try_lease(&path)?.ok_or("该草稿已由其他窗口打开")?;
                if path.try_exists().map_err(error)? {
                    return Err("检测到同名草稿，请另存为".into());
                }
                atomic(&path, &data)?;
                active.insert(id, (owner.to_owned(), lease));
            } else {
                atomic(&path, &data)?;
            }
        } else {
            if path.try_exists().map_err(error)? {
                fs::remove_file(&path).map_err(error)?;
            }
            active.remove(&id);
            let _ = fs::remove_file(path.with_extension("lock"));
        }
        Ok(())
    }
    fn list(&self) -> Result<Vec<Pending>> {
        let mut entries = Vec::new();
        if !self.dir.try_exists().map_err(error)? {
            return Ok(entries);
        }
        let active = self.active.lock().map_err(error)?;
        for entry in fs::read_dir(&self.dir).map_err(error)? {
            let path = entry.map_err(error)?.path();
            if path.extension().is_none_or(|ext| ext != "json") {
                continue;
            }
            let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if active.contains_key(id) || self.record(id).is_err() {
                continue;
            }
            let Some(_lease) = try_lease(&path)? else {
                continue;
            };
            if !path.is_file() {
                continue;
            }
            // A damaged draft must not block recovery of the other tabs.
            let Ok(data) = fs::read(&path) else { continue };
            let Ok(draft) = serde_json::from_slice::<Draft>(&data) else {
                continue;
            };
            if draft.id != id {
                continue;
            }
            let modified_ms = path
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |t| t.as_millis() as u64);
            entries.push(Pending {
                id: draft.id,
                name: draft.name,
                modified_ms,
            });
        }
        entries.sort_by_key(|d| std::cmp::Reverse(d.modified_ms));
        Ok(entries)
    }
    fn resolve(&self, owner: &str, id: String, restore: bool) -> Result<Option<Draft>> {
        let path = self.record(&id)?;
        let mut active = self.active.lock().map_err(error)?;
        if active.contains_key(&id) {
            return Err("草稿已在其他窗口中打开".into());
        }
        let lease = try_lease(&path)?.ok_or("草稿已在其他实例中打开")?;
        if restore {
            let draft =
                serde_json::from_slice::<Draft>(&fs::read(&path).map_err(error)?).map_err(error)?;
            if draft.id != id {
                return Err("草稿编号不一致".into());
            }
            active.insert(id, (owner.to_owned(), lease));
            Ok(Some(draft))
        } else {
            fs::remove_file(&path).map_err(error)?;
            drop(lease);
            let _ = fs::remove_file(path.with_extension("lock"));
            Ok(None)
        }
    }
}

#[tauri::command]
pub async fn untitled_draft(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Untitled>,
    files: tauri::State<'_, crate::storage::Workspace>,
    id: String,
    name: String,
    content: Option<String>,
    origin: Option<PathBuf>,
) -> Result<()> {
    if let Some(path) = &origin {
        files.check(path)?;
    }
    state.write(window.label(), id, name, content, origin)
}
#[tauri::command]
pub async fn pending_untitled(state: tauri::State<'_, Untitled>) -> Result<Vec<Pending>> {
    state.list()
}
#[tauri::command]
pub async fn resolve_untitled(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Untitled>,
    files: tauri::State<'_, crate::storage::Workspace>,
    id: String,
    restore: bool,
) -> Result<Option<Draft>> {
    let result = state.resolve(window.label(), id, restore)?;
    if let Some(path) = result.as_ref().and_then(|d| d.origin.as_ref()) {
        files.permit(path);
    }
    Ok(result)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn active_and_crashed_documents_are_distinct() {
        let dir = tempfile::tempdir().unwrap();
        let a = Untitled::new(dir.path().into());
        let b = Untitled::new(dir.path().into());
        let id = "fa2dc936-8998-4bf2-a657-57289d9b8102".to_string();
        assert!(a
            .write("main", "../file".into(), "n".into(), Some("x".into()), None)
            .is_err());
        a.write(
            "main",
            id.clone(),
            "未命名-1.md".into(),
            Some("important".into()),
            None,
        )
        .unwrap();
        assert!(b.list().unwrap().is_empty());
        assert!(b.resolve("main", id.clone(), false).is_err());
        drop(a);
        assert_eq!(b.list().unwrap().len(), 1);
        let draft = b.resolve("main", id.clone(), true).unwrap().unwrap();
        assert_eq!(draft.content, "important");
        assert!(b.list().unwrap().is_empty());
        b.write("main", id, "n".into(), None, None).unwrap();
        drop(b);
        assert!(Untitled::new(dir.path().into()).list().unwrap().is_empty());
    }
}
