use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tempfile::NamedTempFile;

#[path = "recovery.rs"]
mod recovery;
pub use recovery::{try_lease, Recovery};

pub type Result<T> = std::result::Result<T, String>;
pub fn error(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub fn markdown(path: &Path) -> bool {
    matches!(
        extension(path).as_str(),
        "md" | "markdown" | "mdown" | "mkd" | "mkdn" | "mdwn" | "mdtxt" | "mdtext"
    )
}
fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_lowercase()
}
pub fn atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    atomic_checked(path, bytes, None)
}

fn atomic_checked(path: &Path, bytes: &[u8], expected: Option<&str>) -> Result<()> {
    let parent = path.parent().ok_or("缺少父目录")?;
    let mut tmp = NamedTempFile::new_in(parent).map_err(error)?;
    tmp.write_all(bytes).map_err(error)?;
    tmp.as_file().sync_all().map_err(error)?;
    if let Ok(info) = fs::metadata(path) {
        if info.permissions().readonly() {
            return Err("目标文件只读，请另存为".into());
        }
        tmp.as_file()
            .set_permissions(info.permissions())
            .map_err(error)?;
    }
    // Stage the potentially slow write first. An edit made while writing or
    // flushing the temporary file must be detected before replacing the target.
    if expected == Some("") {
        // An absent destination may be created by another process while the
        // save dialog or fsync is pending. Never overwrite that new file.
        tmp.persist_noclobber(path).map_err(error)?;
        return Ok(());
    }
    if let Some(revision) = expected {
        let current = fs::read(path).map_err(|e| format!("无法核对磁盘版本，请另存为。{e}"))?;
        if hash(&current) != revision {
            return Err("文件已被其他程序修改。请重新加载，或另存为保留当前修改。".into());
        }
    }
    tmp.persist(path).map_err(error)?;
    Ok(())
}

#[derive(Serialize, Debug)]
pub struct Document {
    pub path: PathBuf,
    pub content: String,
    pub revision: String,
    pub crlf: bool,
    pub bom: bool,
    pub recovery: Option<String>,
    pub recoveries: Vec<Recovery>,
}

#[derive(Serialize)]
pub struct Receipt {
    pub path: PathBuf,
    pub revision: String,
}

pub struct Workspace {
    pub initial: Vec<PathBuf>,
    pub cache: PathBuf,
    allowed: Mutex<HashSet<PathBuf>>,
    // Serialize conflict checks and commits within a process.
    saves: Mutex<()>,
    session: String,
    drafts: Mutex<HashMap<PathBuf, fs::File>>,
}
impl Workspace {
    pub fn new(cache: PathBuf, initial: Vec<PathBuf>) -> Self {
        Self {
            allowed: Mutex::new(initial.iter().cloned().collect()),
            cache,
            initial,
            saves: Mutex::new(()),
            session: recovery::session(),
            drafts: Mutex::new(HashMap::new()),
        }
    }
    pub fn permit(&self, path: &Path) {
        if path.is_absolute() && markdown(path) {
            self.allowed.lock().unwrap().insert(path.to_owned());
        }
    }
    pub fn check(&self, path: &Path) -> Result<()> {
        if !self.allowed.lock().unwrap().contains(path) || !path.is_absolute() || !markdown(path) {
            return Err("请先用打开文件或拖放方式选择 Markdown 文件".into());
        }
        Ok(())
    }
    pub fn rename(&self, owner: &str, path: &Path, name: &str, revision: &str) -> Result<PathBuf> {
        self.check(path)?;
        let _lock = self.saves.lock().map_err(error)?;
        let name = name.trim();
        if name.is_empty()
            || name.ends_with('.')
            || name
                .chars()
                .any(|ch| ch.is_control() || r#"\/:*?"<>|"#.contains(ch))
        {
            return Err("请只输入文件名，不包含目录或特殊字符".into());
        }
        let target = path.with_file_name(name);
        if !markdown(&target) || target.file_stem().is_none() {
            return Err("请使用 Markdown 扩展名".into());
        }
        if path == target {
            return Ok(target);
        }
        if path.is_symlink() || !path.is_file() {
            return Err("只能重命名普通文件".into());
        }
        if hash(&fs::read(path).map_err(error)?) != revision {
            return Err("文件已在外部修改，请先重新加载或另存为".into());
        }
        if target.try_exists().map_err(error)?
            && !path
                .to_string_lossy()
                .eq_ignore_ascii_case(&target.to_string_lossy())
        {
            return Err("该目录下已有同名文件，未覆盖".into());
        }
        self.rename_with_recovery(owner, path, &target)?;
        self.permit(&target);
        Ok(target)
    }

    pub fn read(&self, path: PathBuf) -> Result<Document> {
        self.check(&path)?;
        let raw = fs::read(&path).map_err(error)?;
        let text = std::str::from_utf8(&raw).map_err(|_| "只支持 UTF-8 文本，请先转换文件编码")?;
        let bom = text.starts_with('\u{feff}');
        let crlf = text.contains("\r\n");
        let content = text
            .strip_prefix('\u{feff}')
            .unwrap_or(text)
            .replace("\r\n", "\n")
            .replace('\r', "\n");
        let revision = hash(&raw);
        let recoveries = self.recoveries(&path, &content, &revision)?;
        // Legacy callers may only restore an unambiguous, matching revision.
        let recovery = match recoveries.as_slice() {
            [choice] if !choice.stale => Some(choice.content.clone()),
            _ => None,
        };
        Ok(Document {
            path,
            content,
            revision,
            crlf,
            bom,
            recovery,
            recoveries,
        })
    }

    pub fn save(
        &self,
        path: PathBuf,
        content: &str,
        crlf: bool,
        bom: bool,
        expected: Option<&str>,
    ) -> Result<Receipt> {
        let _lock = self.saves.lock().map_err(error)?;
        if !markdown(&path) || !path.is_absolute() {
            return Err("请使用 Markdown 扩展名".into());
        }
        if path.is_symlink() {
            return Err("不能直接替换符号链接，请打开实际文件".into());
        }
        let mut bytes = Vec::new();
        if bom {
            bytes.extend_from_slice(b"\xef\xbb\xbf");
        }
        if crlf {
            bytes.extend_from_slice(content.replace('\n', "\r\n").as_bytes());
        } else {
            bytes.extend_from_slice(content.as_bytes());
        }
        if expected.is_some_and(|revision| !revision.is_empty()) {
            self.check(&path)?;
        }
        atomic_checked(&path, &bytes, expected)?;
        self.permit(&path);
        Ok(Receipt {
            path,
            revision: hash(&bytes),
        })
    }
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;

#[cfg(windows)]
fn move_unique(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileW;
    let wide = |p: &Path| {
        p.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect::<Vec<_>>()
    };
    let (src, dst) = (wide(from), wide(to));
    // SAFETY: both paths are valid, NUL-terminated buffers for this call.
    // MoveFileW rejects an existing destination, including after a check/rename race.
    if unsafe { MoveFileW(src.as_ptr(), dst.as_ptr()) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}
#[cfg(not(windows))]
fn move_unique(from: &Path, to: &Path) -> std::io::Result<()> {
    // The name always stays in the same directory. hard_link fails on collisions.
    fs::hard_link(from, to)?;
    fs::remove_file(from)
}
