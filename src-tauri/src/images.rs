//! The renderer may choose a relative subdirectory. Only the native folder
//! picker can extend the set of directories that documents may use.
use crate::storage::{atomic, error, hash, Result, Workspace};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    fs::{self, File, Metadata},
    io::{ErrorKind, Read, Write},
    path::{Component, Path, PathBuf},
    sync::Mutex,
};
use tauri::State;
use tempfile::NamedTempFile;
use url::Url;

const LIMIT: usize = 32 * 1024 * 1024;
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";
const SCOPE: &str = "图片目录未授权。请在设置中选择此目录，或使用文档目录内的路径。";

// Match a directory by components, never a string prefix. Native pickers and
// canonicalize() can return the on-disk spelling while TEMP or a file URL uses
// another case. Verify the actual existing ancestor as well, since Windows
// supports case-sensitive directories. Return its spelling in the target so
// folder_under can strip it without changing the as-yet nonexistent suffix.
fn matched_root(root: &Path, target: &Path) -> Option<PathBuf> {
    if target.starts_with(root) {
        return Some(root.to_owned());
    }
    #[cfg(windows)]
    {
        let mut parts = target.components();
        for part in root.components() {
            let given = parts.next()?.as_os_str().to_str()?;
            if !part.as_os_str().to_str()?.eq_ignore_ascii_case(given) {
                return None;
            }
        }
        let candidate = target.ancestors().nth(parts.count())?;
        check_root(candidate).ok()?;
        if candidate.canonicalize().ok()? == root.canonicalize().ok()? {
            return Some(candidate.to_owned());
        }
    }
    None
}

pub struct ImageDirectories {
    file: PathBuf,
    lock: Mutex<()>,
}

impl ImageDirectories {
    pub fn new(file: PathBuf) -> Self {
        Self {
            file,
            lock: Mutex::new(()),
        }
    }

    fn list(&self) -> Result<Vec<PathBuf>> {
        match fs::read(&self.file) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(error),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(error(e)),
        }
    }

    // Keep this private. No IPC command accepts an arbitrary path to approve.
    fn approve(&self, folder: &Path) -> Result<PathBuf> {
        let selected = plain_path(folder)?;
        check_root(&selected)?;
        let selected = plain_path(&selected.canonicalize().map_err(error)?)?;
        let _lock = self.lock.lock().map_err(error)?;
        let mut roots = self.list()?;
        if !roots.contains(&selected) {
            roots.push(selected.clone());
            fs::create_dir_all(self.file.parent().ok_or("没有应用设置目录")?).map_err(error)?;
            atomic(&self.file, &serde_json::to_vec(&roots).map_err(error)?)?;
        }
        Ok(selected)
    }

    fn root_for(&self, document: &Path, target: &Path) -> Result<PathBuf> {
        if let Some(root) = matched_root(document, target) {
            return Ok(root);
        }
        self.list()?
            .into_iter()
            .filter(|root| root.is_absolute())
            .find_map(|root| matched_root(&root, target))
            .ok_or_else(|| SCOPE.into())
    }
}

#[tauri::command]
pub async fn choose_image_directory(
    directories: State<'_, ImageDirectories>,
) -> Result<Option<PathBuf>> {
    let Some(folder) = rfd::AsyncFileDialog::new()
        .set_title("选择允许 LightMark 读取和保存图片的目录")
        .pick_folder()
        .await
    else {
        return Ok(None);
    };
    directories.approve(folder.path()).map(Some)
}

#[tauri::command]
pub fn image_directories(directories: State<ImageDirectories>) -> Result<Vec<PathBuf>> {
    directories.list()
}

// canonicalize() on Windows returns a verbatim path. Keep picker output,
// Markdown destinations and persisted grants in the same local-drive form.
pub(crate) fn plain_path(path: &Path) -> Result<PathBuf> {
    if !path.is_absolute() {
        return Err("需要完整的本地路径".into());
    }
    #[cfg(windows)]
    {
        use std::path::Prefix;
        let Some(Component::Prefix(prefix)) = path.components().next() else {
            return Err(SCOPE.into());
        };
        match prefix.kind() {
            Prefix::Disk(_) => (),
            Prefix::VerbatimDisk(_) => {
                let s = path.to_str().ok_or("路径编码无效")?;
                return Ok(PathBuf::from(s.strip_prefix(r"\\?\").ok_or(SCOPE)?));
            }
            _ => return Err("不支持网络共享或设备路径".into()),
        }
    }
    Ok(path.to_path_buf())
}

pub(crate) fn checked_name(name: &std::ffi::OsStr) -> Result<()> {
    let s = name.to_str().ok_or("路径编码无效")?;
    if s.is_empty()
        || s.ends_with(['.', ' '])
        || s.chars()
            .any(|ch| ch.is_control() || "<>:\"/\\|?*".contains(ch))
    {
        return Err("图片路径包含无效文件名".into());
    }
    #[cfg(windows)]
    {
        let stem = s
            .split('.')
            .next()
            .unwrap_or("")
            .trim_end()
            .to_ascii_uppercase();
        if matches!(
            stem.as_str(),
            "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
        ) || (stem.len() == 4
            && (stem.starts_with("LPT") || stem.starts_with("COM"))
            && stem.as_bytes()[3].is_ascii_digit())
        {
            return Err("请勿使用 Windows 设备名作为目录名".into());
        }
    }
    Ok(())
}

pub(crate) fn linked(info: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        info.is_symlink()
    }
}

// A previously approved directory may since have been replaced by a junction.
// Do not trust canonicalize() of the current authorization root alone.
pub(crate) fn check_root(root: &Path) -> Result<()> {
    plain_path(root)?;
    let mut current = PathBuf::new();
    for part in root.components() {
        match part {
            Component::Prefix(_) | Component::RootDir => current.push(part),
            Component::Normal(name) => {
                checked_name(name)?;
                current.push(name);
                let info = fs::symlink_metadata(&current).map_err(error)?;
                if linked(&info) || !info.is_dir() {
                    return Err("图片目录不能经过符号链接或联接点".into());
                }
            }
            _ => return Err("图片路径不能包含上级目录".into()),
        }
    }
    Ok(())
}

pub(crate) fn folder_under(root: &Path, target: &Path, create: bool) -> Result<PathBuf> {
    let suffix = target.strip_prefix(root).map_err(|_| SCOPE)?;
    for part in suffix.components() {
        let Component::Normal(name) = part else {
            return Err("图片路径不能包含上级目录".into());
        };
        checked_name(name)?;
    }
    check_root(root)?;
    let base = root.canonicalize().map_err(error)?;
    let mut folder = base.clone();
    for part in suffix.components() {
        folder.push(part);
        // Verify every parent before creating its child. create_dir_all could
        // otherwise create a directory outside our scope via a linked parent.
        if create {
            if let Err(err) = fs::create_dir(&folder) {
                if err.kind() != ErrorKind::AlreadyExists {
                    return Err(error(err));
                }
            }
        }
        let info = fs::symlink_metadata(&folder).map_err(error)?;
        if linked(&info) || !info.is_dir() {
            return Err("图片路径不是普通目录".into());
        }
        folder = folder.canonicalize().map_err(error)?;
        if !folder.starts_with(&base) {
            return Err(SCOPE.into());
        }
    }
    Ok(folder)
}

pub(crate) fn read_limited(file: &Path) -> Result<Vec<u8>> {
    let info = fs::symlink_metadata(file).map_err(error)?;
    if !info.is_file() || linked(&info) {
        return Err("只允许读取普通图片文件".into());
    }
    let mut options = File::options();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let reader = options.open(file).map_err(error)?;
    let info = reader.metadata().map_err(error)?;
    if !info.is_file() || linked(&info) || info.len() > LIMIT as u64 {
        return Err("图片超过 32 MB 或无法读取".into());
    }
    let mut contents = Vec::with_capacity(info.len() as usize);
    reader
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut contents)
        .map_err(error)?;
    if contents.len() > LIMIT {
        return Err("图片超过 32 MB".into());
    }
    Ok(contents)
}

fn file_url(path: &Path) -> Result<Url> {
    Url::from_file_path(path).map_err(|_| "无法生成图片地址".into())
}

fn resolve_file(document: &Path, reference: &str) -> Result<PathBuf> {
    let raw = Path::new(reference);
    if raw.is_absolute() {
        return plain_path(raw);
    }
    let base = Url::from_directory_path(document).map_err(|_| "文档路径无效")?;
    let asset = base.join(&reference.replace('\\', "/")).map_err(error)?;
    if asset.scheme() != "file" || asset.host_str().is_some() {
        return Err("仅可读取本地图片".into());
    }
    let path = plain_path(&asset.to_file_path().map_err(|_| "图片地址无效")?)?;
    if !reference.to_ascii_lowercase().starts_with("file:") && !path.starts_with(document) {
        return Err(SCOPE.into());
    }
    Ok(path)
}

pub(crate) fn load_image(
    files: &Workspace,
    directories: &ImageDirectories,
    path: &Path,
    url: &str,
) -> Result<String> {
    files.check(path)?;
    let doc = plain_path(path.parent().ok_or("无文档目录")?)?;
    let file = resolve_file(&doc, url)?;
    let root = directories.root_for(&doc, &file)?;
    let name = file.file_name().ok_or("缺少图片文件名")?;
    checked_name(name)?;
    let mime = match file
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        _ => return Err("不支持的图片格式".into()),
    };
    let parent = folder_under(&root, file.parent().ok_or(SCOPE)?, false)?;
    Ok(format!(
        "data:{mime};base64,{}",
        STANDARD.encode(read_limited(&parent.join(name))?)
    ))
}

pub(crate) fn save_image(
    files: &Workspace,
    directories: &ImageDirectories,
    path: &Path,
    data: &str,
    directory: &str,
    per_document: bool,
) -> Result<String> {
    files.check(path)?;
    let doc = plain_path(path.parent().ok_or("无文档目录")?)?;
    let raw = if directory.trim().is_empty() {
        "assets"
    } else {
        directory.trim()
    };
    let configured = PathBuf::from(raw.replace('\\', "/"));
    let absolute = configured.is_absolute();
    let mut output = if absolute {
        plain_path(&configured)?
    } else {
        if configured.has_root()
            || configured
                .components()
                .any(|part| !matches!(part, Component::Normal(_) | Component::CurDir))
        {
            return Err("相对目录不能包含盘符或上级目录".into());
        }
        doc.join(configured)
    };
    if per_document {
        let name = path.file_stem().ok_or("文档没有文件名")?;
        checked_name(name)?;
        output.push(name);
    }
    let root = directories.root_for(&doc, &output)?;
    let data = data.strip_prefix("data:image/png;base64,").unwrap_or(data);
    if data.len() > LIMIT.div_ceil(3) * 4 {
        return Err("截图不能超过 32 MB".into());
    }
    let bytes = STANDARD.decode(data).map_err(error)?;
    if bytes.len() > LIMIT || !bytes.starts_with(PNG) {
        return Err("仅支持 32 MB 内的 PNG 截图".into());
    }
    let folder = folder_under(&root, &output, true)?;
    let name = format!("paste-{}.png", &hash(&bytes)[..20]);
    let target = folder.join(&name);
    let file_url = file_url(&output.join(&name))?;
    let destination = if absolute {
        file_url.to_string()
    } else {
        Url::from_directory_path(&doc)
            .map_err(|_| "文档路径无效")?
            .make_relative(&file_url)
            .ok_or(SCOPE)?
    };
    if fs::symlink_metadata(&target).is_err() {
        let mut tmp = NamedTempFile::new_in(&folder).map_err(error)?;
        tmp.write_all(&bytes).map_err(error)?;
        tmp.as_file().sync_all().map_err(error)?;
        match tmp.persist_noclobber(&target) {
            Ok(_) => return Ok(markdown_link(&destination)),
            Err(err) if err.error.kind() == ErrorKind::AlreadyExists => {}
            Err(err) => return Err(error(err)),
        }
    }
    if read_limited(&target)? != bytes {
        return Err("已有同名图片且内容不同，未覆盖".into());
    }
    Ok(markdown_link(&destination))
}

fn markdown_link(link: &str) -> String {
    link.replace('(', "%28")
        .replace(')', "%29")
        .replace('[', "%5B")
        .replace(']', "%5D")
}

#[tauri::command]
pub async fn local_image(
    path: PathBuf,
    url: String,
    state: State<'_, Workspace>,
    directories: State<'_, ImageDirectories>,
) -> Result<String> {
    load_image(&state, &directories, &path, &url)
}
#[tauri::command]
pub async fn paste_image(
    path: PathBuf,
    data: String,
    directory: Option<String>,
    per_document: Option<bool>,
    state: State<'_, Workspace>,
    directories: State<'_, ImageDirectories>,
) -> Result<String> {
    save_image(
        &state,
        &directories,
        &path,
        &data,
        directory.as_deref().unwrap_or("assets"),
        per_document.unwrap_or(false),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    const ICON: &[u8] = include_bytes!("../icons/icon.png");

    fn fixture() -> (tempfile::TempDir, Workspace, ImageDirectories, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("工作 目录");
        fs::create_dir(&dir).unwrap();
        let file = dir.join("笔记 #1 (100%).md");
        fs::write(&file, "test").unwrap();
        let workspace = Workspace::new(tmp.path().join("recovery"), vec![file.clone()]);
        let dirs = ImageDirectories::new(tmp.path().join("settings/image-directories.json"));
        (tmp, workspace, dirs, file)
    }
    #[test]
    fn relative_utf8_subfolders_and_collision() {
        let (_tmp, ws, dirs, file) = fixture();
        let data = STANDARD.encode(ICON);
        let rel = save_image(&ws, &dirs, &file, &data, r"图 表\引用", true).unwrap();
        assert!(!rel.contains([' ', '#', '(', ')', '\\']));
        assert!(rel.contains("%23") && rel.contains("%25") && rel.contains("%20"));
        assert_eq!(
            save_image(&ws, &dirs, &file, &data, "图 表/引用", true).unwrap(),
            rel
        );
        assert_eq!(
            load_image(&ws, &dirs, &file, &rel).unwrap(),
            format!("data:image/png;base64,{data}")
        );
        let actual = resolve_file(file.parent().unwrap(), &rel).unwrap();
        assert!(actual.starts_with(file.parent().unwrap().join("图 表/引用/笔记 #1 (100%)")));
        fs::write(&actual, "keep").unwrap();
        assert!(save_image(&ws, &dirs, &file, &data, "图 表/引用", true).is_err());
        assert_eq!(fs::read_to_string(actual).unwrap(), "keep");
    }
    #[test]
    fn separate_root_requires_native_grant_and_survives_restart() {
        let (tmp, ws, dirs, file) = fixture();
        let external = tmp.path().join("Shared # 共享 图片");
        fs::create_dir(&external).unwrap();
        let data = STANDARD.encode(ICON);
        let folder = external.join("sub");
        let raw = folder.to_str().unwrap();
        assert!(save_image(&ws, &dirs, &file, &data, raw, false).is_err());
        assert!(!folder.exists());
        let existing = external.join("原图.png");
        fs::write(&existing, ICON).unwrap();
        let url = file_url(&existing).unwrap();
        assert!(load_image(&ws, &dirs, &file, url.as_str()).is_err());
        let approved = dirs.approve(&external).unwrap();
        dirs.approve(&external).unwrap();
        let reloaded = ImageDirectories::new(dirs.file);
        assert_eq!(reloaded.list().unwrap(), vec![approved]);
        let inserted = save_image(&ws, &reloaded, &file, &data, raw, false).unwrap();
        assert!(
            inserted.starts_with("file:///")
                && inserted.contains("%20")
                && inserted.contains("%23")
        );
        #[cfg(windows)]
        {
            let alternate = tmp.path().join("shared # 共享 图片");
            if alternate.is_dir() {
                let nested = alternate.join("other");
                let link = save_image(
                    &ws,
                    &reloaded,
                    &file,
                    &data,
                    nested.to_str().unwrap(),
                    false,
                )
                .unwrap();
                assert_eq!(
                    load_image(&ws, &reloaded, &file, &link).unwrap(),
                    format!("data:image/png;base64,{data}")
                );
            }
        }
        for source in [url.as_str(), existing.to_str().unwrap(), inserted.as_str()] {
            assert_eq!(
                load_image(&ws, &reloaded, &file, source).unwrap(),
                format!("data:image/png;base64,{data}")
            );
        }
    }
    #[test]
    fn blocks_unsafe_and_oversize_images() {
        let (tmp, ws, dirs, file) = fixture();
        let data = STANDARD.encode(ICON);
        for folder in [
            "../escape",
            "images/../../escape",
            r"..\escape",
            "C:relative",
            "/../root",
            "data:bad",
        ] {
            assert!(
                save_image(&ws, &dirs, &file, &data, folder, false).is_err(),
                "{folder}"
            );
        }
        assert!(!tmp.path().join("escape").exists());
        assert!(save_image(&ws, &dirs, &file, &STANDARD.encode("text"), "assets", false).is_err());
        assert!(save_image(
            &ws,
            &dirs,
            &tmp.path().join("unknown.md"),
            &data,
            "assets",
            false
        )
        .is_err());
        assert!(!file.parent().unwrap().join("assets").exists());
        fs::write(tmp.path().join("secret.png"), ICON).unwrap();
        for source in [
            "../secret.png",
            "%2e%2e/secret.png",
            "file://example/path.png",
            "https://example/path.png",
            "x.md",
        ] {
            assert!(load_image(&ws, &dirs, &file, source).is_err(), "{source}");
        }
        let huge = file.parent().unwrap().join("huge.png");
        File::create(huge)
            .unwrap()
            .set_len((LIMIT + 1) as u64)
            .unwrap();
        assert!(load_image(&ws, &dirs, &file, "huge.png").is_err());
    }
    #[test]
    fn linked_parent_cannot_redirect_a_nested_write() {
        let (tmp, ws, dirs, file) = fixture();
        let dir = tmp.path().join("external");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("a.png"), ICON).unwrap();
        let alias = file.parent().unwrap().join("alias");
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_dir(&dir, &alias);
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(&dir, &alias);
        #[cfg(windows)]
        if linked
            .as_ref()
            .is_err_and(|e| e.raw_os_error() == Some(1314))
        {
            return;
        }
        linked.unwrap();
        assert!(load_image(&ws, &dirs, &file, "alias/a.png").is_err());
        assert!(save_image(
            &ws,
            &dirs,
            &file,
            &STANDARD.encode(ICON),
            "alias/child",
            false
        )
        .is_err());
        assert!(!dir.join("child").exists());
    }
}
