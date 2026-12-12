//! Recovery slots are per process, window and document. A lease is held for
//! the lifetime of each dirty slot, not for the lifetime of an atomic write.
use super::{atomic, atomic_checked, error, hash, move_unique, Result, Workspace};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions, TryLockError},
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::SystemTime,
};

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Recovery {
    pub id: String,
    pub content: String,
    pub revision: Option<String>,
    pub modified_ms: u64,
    pub stale: bool,
    pub legacy: bool,
}

#[derive(Deserialize, Serialize)]
struct Record {
    // A path digest also prevents a misplaced snapshot being attributed to a
    // different document. The original disk revision is never inferred later.
    key: String,
    revision: Option<String>,
    content: String,
}

pub(super) fn session() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    format!(
        "{}-{:?}-{}",
        std::process::id(),
        SystemTime::now(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}

// Keep paths short on Windows. Only on-disk names use the 128-bit prefix;
// Record.key, disk revisions and the digest checked on restore remain SHA-256.
const DISK_KEY_LEN: usize = 32;

fn path_key(path: &Path) -> String {
    let value = path.to_string_lossy();
    #[cfg(windows)]
    let value = value.replace('/', "\\").to_ascii_lowercase();
    hash(value.as_bytes())
}

/// Lock the stable sidecar, not the replaceable data file. A process crash
/// releases the handle immediately. Mere existence of a lock file means nothing.
pub fn try_lease(record: &Path) -> Result<Option<File>> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(record.with_extension("lock"))
        .map_err(error)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(e)) => Err(error(e)),
    }
}

fn remove_slot(record: &Path) -> Result<()> {
    match fs::remove_file(record) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(error(e)),
    }
}

fn create_slot(path: &Path, data: &[u8]) -> Result<File> {
    fs::create_dir_all(path.parent().ok_or("缺少恢复目录")?).map_err(error)?;
    let lease = try_lease(path)?.ok_or("该草稿属于另一个窗口")?;
    // Even an unexpected session id collision cannot overwrite an old branch.
    atomic_checked(path, data, Some(""))?;
    Ok(lease)
}

impl Workspace {
    pub(super) fn draft_path(&self, path: &Path) -> PathBuf {
        // v0.1.6 and earlier stored a single plain text draft.
        self.cache
            .join(format!("{}.md", hash(path.to_string_lossy().as_bytes())))
    }
    fn draft_dir(&self, path: &Path) -> PathBuf {
        self.cache
            .join("named")
            .join(&path_key(path)[..DISK_KEY_LEN])
    }
    pub(super) fn slot_path(&self, path: &Path, owner: &str) -> PathBuf {
        let slot = hash(format!("{}:{owner}", self.session).as_bytes());
        self.draft_dir(path)
            .join(format!("{}.json", &slot[..DISK_KEY_LEN]))
    }
    fn records(&self, path: &Path) -> Result<Vec<PathBuf>> {
        let mut list = Vec::new();
        let legacy = self.draft_path(path);
        if legacy.try_exists().map_err(error)? {
            list.push(legacy)
        }
        let entries = match fs::read_dir(self.draft_dir(path)) {
            Ok(entries) => entries,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(list),
            Err(e) => return Err(error(e)),
        };
        for entry in entries {
            let file = entry.map_err(error)?.path();
            if file.extension().is_some_and(|ext| ext == "json") {
                list.push(file);
            }
        }
        Ok(list)
    }

    // Save-as and rename must consider both live and abandoned drafts.
    pub fn has_recovery(&self, path: &Path) -> Result<bool> {
        Ok(!self.records(path)?.is_empty())
    }

    pub fn snapshot(
        &self,
        owner: &str,
        path: &Path,
        body: Option<&str>,
        revision: Option<&str>,
    ) -> Result<()> {
        self.check(path)?;
        let mut leases = self.drafts.lock().map_err(error)?;
        let slot = self.slot_path(path, owner);
        if let Some(text) = body {
            let record = Record {
                key: path_key(path),
                revision: revision.filter(|r| !r.is_empty()).map(str::to_owned),
                content: text.to_owned(),
            };
            let data = serde_json::to_vec(&record).map_err(error)?;
            if leases.contains_key(&slot) {
                atomic(&slot, &data)?;
            } else {
                let lease = create_slot(&slot, &data)?;
                leases.insert(slot, lease);
            }
        } else if leases.contains_key(&slot) {
            remove_slot(&slot)?;
            leases.remove(&slot);
            let _ = fs::remove_file(slot.with_extension("lock"));
        }
        Ok(())
    }

    fn inspect(
        &self,
        path: &Path,
        slot: &Path,
        revision: &str,
    ) -> Result<Option<(File, Recovery)>> {
        if !slot.is_file() || slot.is_symlink() {
            return Ok(None);
        }
        let Some(lease) = try_lease(slot)? else {
            return Ok(None);
        };
        let bytes = match fs::read(slot) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(error(e)),
        };
        let modified = slot
            .metadata()
            .map_err(error)?
            .modified()
            .unwrap_or(SystemTime::UNIX_EPOCH);
        let modified_ms = modified
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        // A displayed id refers to the exact bytes and branch which were
        // offered. Never derive a path from a renderer-supplied id.
        let id = hash(format!("{}:{}", slot.display(), hash(&bytes)).as_bytes());
        let legacy = slot.extension().is_some_and(|ext| ext == "md");
        let (content, base) = if legacy {
            // Preserve malformed recovery data for manual inspection. It must
            // never block opening the original valid Markdown file.
            let Ok(text) = String::from_utf8(bytes) else {
                return Ok(None);
            };
            (text, None)
        } else {
            let Ok(record) = serde_json::from_slice::<Record>(&bytes) else {
                return Ok(None);
            };
            if record.key != path_key(path) {
                return Ok(None);
            }
            (record.content, record.revision)
        };
        let stale = base.as_deref() != Some(revision);
        Ok(Some((
            lease,
            Recovery {
                id,
                content,
                revision: base,
                modified_ms,
                legacy,
                stale,
            },
        )))
    }

    pub(super) fn recoveries(
        &self,
        path: &Path,
        content: &str,
        revision: &str,
    ) -> Result<Vec<Recovery>> {
        let mut choices = Vec::new();
        for slot in self.records(path)? {
            if let Some((lease, draft)) = self.inspect(path, &slot, revision)? {
                if draft.content == content {
                    // A crash between a successful save and cleanup left an
                    // identical draft. There is nothing to ask the user about.
                    if remove_slot(&slot).is_ok() {
                        drop(lease);
                        let _ = fs::remove_file(slot.with_extension("lock"));
                    }
                } else {
                    choices.push(draft)
                }
            }
        }
        choices.sort_by(|a, b| {
            b.modified_ms
                .cmp(&a.modified_ms)
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(choices)
    }

    pub fn resolve_recovery(
        &self,
        owner: &str,
        path: &Path,
        id: &str,
        restore: bool,
    ) -> Result<()> {
        self.check(path)?;
        let _save = self.saves.lock().map_err(error)?;
        let revision = if restore {
            hash(&fs::read(path).map_err(error)?)
        } else {
            String::new()
        };
        for slot in self.records(path)? {
            let Some((lease, choice)) = self.inspect(path, &slot, &revision)? else {
                continue;
            };
            if choice.id != id {
                continue;
            }
            if restore {
                if choice.stale {
                    return Err("磁盘版本与草稿基准不一致，请恢复为独立副本".into());
                }
                let mut leases = self.drafts.lock().map_err(error)?;
                let next = self.slot_path(path, owner);
                if leases.contains_key(&next) {
                    return Err("当前窗口已有该文档的草稿".into());
                }
                let next_lease = try_lease(&next)?.ok_or("新草稿正被使用")?;
                // Rename only after taking both leases: a failed claim leaves
                // the original record and all its siblings available.
                move_unique(&slot, &next).map_err(error)?;
                leases.insert(next, next_lease);
            } else {
                remove_slot(&slot)?;
            }
            drop(lease);
            let _ = fs::remove_file(slot.with_extension("lock"));
            return Ok(());
        }
        Err("草稿已变化或被其他窗口处理，请重新打开文档".into())
    }

    pub(super) fn rename_with_recovery(
        &self,
        owner: &str,
        path: &Path,
        target: &Path,
    ) -> Result<()> {
        let mut leases = self.drafts.lock().map_err(error)?;
        let from = self.slot_path(path, owner);
        let to = self.slot_path(target, owner);
        if from == to {
            return move_unique(path, target).map_err(error);
        }
        if self.has_recovery(target)? {
            return Err("目标文件名仍有关联的恢复快照，请换一个名称。".into());
        }
        if self
            .records(path)?
            .iter()
            .any(|slot| *slot != from || !leases.contains_key(slot))
        {
            return Err("此文档还有其它窗口的草稿，请先保存或恢复后再重命名。".into());
        }
        if !leases.contains_key(&from) {
            return move_unique(path, target).map_err(error);
        }
        let mut record: Record =
            serde_json::from_slice(&fs::read(&from).map_err(error)?).map_err(error)?;
        if record.key != path_key(path) {
            return Err("恢复快照与原路径不符，未重命名".into());
        }
        record.key = path_key(target);
        let next_lease = create_slot(&to, &serde_json::to_vec(&record).map_err(error)?)?;
        if let Err(e) = move_unique(path, target) {
            let _ = remove_slot(&to);
            drop(next_lease);
            let _ = fs::remove_file(to.with_extension("lock"));
            return Err(error(e));
        }
        leases.insert(to, next_lease);
        // The document move committed. Do not report failure as if the disk
        // still had the old name. The frontend retriggers old-path cleanup.
        if remove_slot(&from).is_ok() {
            leases.remove(&from);
            let _ = fs::remove_file(from.with_extension("lock"));
        }
        Ok(())
    }
}
