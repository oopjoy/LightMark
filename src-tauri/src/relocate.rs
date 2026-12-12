//! Preserve relative image references across Save As without rewriting the document.
//! The renderer supplies only image URLs derived from the current editor contents.
//! Never enumerate directories or follow an external image-directory grant here.
use crate::{
    images::{check_root, checked_name, folder_under, linked, plain_path, read_limited},
    storage::{error, hash, Result},
};
use std::{
    collections::HashSet,
    fs,
    io::{ErrorKind, Write},
    path::{Component, Path, PathBuf},
};
use tempfile::NamedTempFile;
use url::Url;

fn relative_url(root: &Path, raw: &str) -> Result<PathBuf> {
    let url = Url::parse(raw).map_err(error)?;
    if !raw.starts_with("file:///")
        || raw.starts_with("file:////")
        || url.scheme() != "file"
        || url.host_str().is_some()
        || raw.contains('\\')
    {
        return Err("另存为只复制文档目录内的本地相对图片".into());
    }
    let path = url.path().to_ascii_lowercase();
    if path.contains("%2f") || path.contains("%5c") || path.ends_with('/') {
        return Err("图片路径包含非法分隔符".into());
    }
    let file = plain_path(&url.to_file_path().map_err(|_| "图片地址无效")?)?;
    let relative = file.strip_prefix(root).map_err(|_| "图片超出原文档目录")?;
    for part in relative.components() {
        let Component::Normal(name) = part else {
            return Err("图片路径不安全".into());
        };
        checked_name(name)?;
    }
    if relative.file_name().is_none() {
        return Err("缺少图片文件名".into());
    }
    if !matches!(
        relative
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "bmp" | "webp" | "avif" | "svg"
    ) {
        return Err("不支持的图片格式".into());
    }
    Ok(relative.to_owned())
}

// A Markdown URL with an image suffix must not authorize copying arbitrary bytes.
fn image_signature(path: &Path, bytes: &[u8]) -> bool {
    let ext = path
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" | "jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "bmp" => bytes.starts_with(b"BM"),
        "webp" => bytes.starts_with(b"RIFF") && bytes.len() >= 12 && &bytes[8..12] == b"WEBP",
        "avif" if bytes.len() >= 16 && &bytes[4..8] == b"ftyp" => {
            let size = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
            bytes
                .get(8..size)
                .is_some_and(|brands| brands.chunks_exact(4).any(|b| b == b"avif" || b == b"avis"))
        }
        "svg" => {
            let Ok(xml) = std::str::from_utf8(bytes) else {
                return false;
            };
            let mut s = xml.trim_start_matches('\u{feff}').trim_start();
            // XML declaration, processing instructions, standard doctype, comments.
            loop {
                let end = if s.starts_with("<?") {
                    "?>"
                } else if s.starts_with("<!--") {
                    "-->"
                } else if s.starts_with("<!DOCTYPE") {
                    ">"
                } else {
                    break;
                };
                let Some((_, tail)) = s.split_once(end) else {
                    return false;
                };
                s = tail.trim_start();
            }
            s.strip_prefix("<svg")
                .and_then(|tail| tail.chars().next())
                .is_some_and(|c| c.is_whitespace() || c == '/' || c == '>')
        }
        _ => false,
    }
}

fn read_source(root: &Path, relative: &Path) -> Result<Vec<u8>> {
    let parent = folder_under(
        root,
        &root.join(relative.parent().ok_or("图片路径无效")?),
        false,
    )?;
    let source = parent.join(relative.file_name().ok_or("缺少图片文件名")?);
    let bytes = read_limited(&source)
        .map_err(|e| format!("无法读取引用图片 {}。{e}", relative.display()))?;
    if !image_signature(relative, &bytes) {
        return Err(format!("不是支持的图片文件：{}", relative.display()));
    }
    Ok(bytes)
}

// Walk existing components one by one, even if the final file does not exist.
// Once the first parent is missing we know the target must be created.
fn needs_copy(root: &Path, relative: &Path, bytes: &[u8]) -> Result<bool> {
    let mut current = root.to_owned();
    let destination = root.join(relative);
    for part in relative.components() {
        current.push(part);
        let info = match fs::symlink_metadata(&current) {
            Ok(info) => info,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(true),
            Err(e) => return Err(error(e)),
        };
        if linked(&info) {
            return Err(format!("图片目标路径含链接：{}", current.display()));
        }
        if current == destination {
            if read_limited(&current)? == bytes {
                return Ok(false);
            }
            return Err(format!(
                "目标已有内容不同的同名图片，未覆盖：{}",
                relative.display()
            ));
        }
        if !info.is_dir() {
            return Err(format!("目标不是目录：{}", current.display()));
        }
    }
    Err("缺少图片文件名".into())
}

pub fn copy_references(origin: &Path, target: &Path, urls: &[String]) -> Result<()> {
    if urls.is_empty() || origin.parent() == target.parent() {
        return Ok(());
    }
    let from = plain_path(origin.parent().ok_or("无原文档目录")?)?;
    let to = plain_path(target.parent().ok_or("无目标文档目录")?)?;
    check_root(&from)?;
    check_root(&to)?;
    if from.canonicalize().map_err(error)? == to.canonicalize().map_err(error)? {
        return Ok(());
    }

    // No file or directory is created in this pass. Store only digests so
    // peak memory does not grow with the total size of the referenced images.
    let mut seen = HashSet::new();
    let mut plan = Vec::new();
    for raw in urls {
        let relative = relative_url(&from, raw)?;
        if !seen.insert(relative.clone()) {
            continue;
        }
        let first = relative.components().next().ok_or("图片路径无效")?;
        if target.file_name().is_some_and(|n| {
            n.to_string_lossy()
                .eq_ignore_ascii_case(&first.as_os_str().to_string_lossy())
        }) {
            return Err("图片目录与目标文档同名".into());
        }
        let bytes = read_source(&from, &relative)?;
        if needs_copy(&to, &relative, &bytes)? {
            plan.push((relative, hash(&bytes)))
        }
    }

    // Stage and sync every copy before publishing any of its final names.
    let mut staged = Vec::new();
    for (relative, digest) in plan {
        let bytes = read_source(&from, &relative)?;
        if hash(&bytes) != digest {
            return Err(format!(
                "另存为期间原图片发生变化，请重试：{}",
                relative.display()
            ));
        }
        let folder = folder_under(
            &to,
            &to.join(relative.parent().ok_or("图片路径无效")?),
            true,
        )?;
        let mut tmp = NamedTempFile::new_in(&folder).map_err(error)?;
        tmp.write_all(&bytes).map_err(error)?;
        tmp.as_file().sync_all().map_err(error)?;
        staged.push((tmp.into_temp_path(), relative, digest));
    }
    for (tmp, relative, digest) in staged {
        let folder = folder_under(
            &to,
            &to.join(relative.parent().ok_or("图片路径无效")?),
            false,
        )?;
        let dest = folder.join(relative.file_name().ok_or("缺少图片文件名")?);
        if let Err(e) = tmp.persist_noclobber(&dest) {
            if e.error.kind() != ErrorKind::AlreadyExists || hash(&read_limited(&dest)?) != digest {
                return Err(format!(
                    "无法复制图片 {}，未覆盖已有文件。{}",
                    relative.display(),
                    e.error
                ));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    const ICON: &[u8] = include_bytes!("../icons/icon.png");
    fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        let input = temp.path().join("原笔记");
        let output = temp.path().join("新笔记");
        fs::create_dir_all(input.join("图 表/100%")).unwrap();
        fs::create_dir(&output).unwrap();
        let origin = input.join("推导.md");
        fs::write(&origin, "original").unwrap();
        (temp, origin, output.join("另存.md"))
    }
    fn url(path: &Path) -> String {
        Url::from_file_path(path).unwrap().to_string()
    }
    #[test]
    fn copies_only_referenced_images_and_reuses_identical_files() {
        let (_dir, origin, target) = fixture();
        let input = origin.parent().unwrap();
        let output = target.parent().unwrap();
        let rel = "图 表/100%/误差 #1.png";
        let image = input.join(rel);
        fs::write(&image, ICON).unwrap();
        fs::write(input.join("图 表/不相关.png"), ICON).unwrap();
        fs::write(input.join("图 表/a.txt"), "no").unwrap();
        fs::write(
            input.join("示意.svg"),
            r#"<?xml version="1.0"?><!-- graph --><svg/>"#,
        )
        .unwrap();
        let list = vec![url(&image), url(&image), url(&input.join("示意.svg"))];
        copy_references(&origin, &target, &list).unwrap();
        copy_references(&origin, &target, &list).unwrap();
        assert_eq!(fs::read(output.join(rel)).unwrap(), ICON);
        assert!(output.join("示意.svg").is_file());
        assert!(!output.join("图 表/不相关.png").exists());
        assert!(!output.join("图 表/a.txt").exists());
        assert_eq!(fs::read(&image).unwrap(), ICON);
        assert!(!target.exists());
    }
    #[test]
    fn late_collision_and_bad_sources_fail_before_creating_any_output() {
        let (dir, origin, target) = fixture();
        let input = origin.parent().unwrap();
        let output = target.parent().unwrap();
        let rel = "图 表/100%/a.png";
        fs::write(input.join(rel), ICON).unwrap();
        fs::write(input.join("冲突.png"), ICON).unwrap();
        fs::write(output.join("冲突.png"), "keep").unwrap();
        fs::write(input.join("假图片.png"), "text").unwrap();
        fs::write(input.join("ignored.txt"), ICON).unwrap();
        fs::write(dir.path().join("outside.png"), ICON).unwrap();
        for bad in [
            url(&input.join("冲突.png")),
            url(&input.join("不存在.png")),
            url(&input.join("假图片.png")),
            url(&input.join("ignored.txt")),
            url(&dir.path().join("outside.png")),
            url(&origin),
            "file://network/secret.png".into(),
            "https://example.org/p.png".into(),
            "../alias.png".into(),
        ] {
            assert!(
                copy_references(&origin, &target, &[url(&input.join(rel)), bad.clone()]).is_err(),
                "{bad}"
            );
            assert!(!output.join("图 表").exists());
            assert_eq!(fs::read(output.join("冲突.png")).unwrap(), b"keep");
        }
    }

    #[cfg(any(windows, unix))]
    #[test]
    fn neither_source_nor_target_may_pass_through_a_directory_link() {
        let (dir, origin, target) = fixture();
        let input = origin.parent().unwrap();
        let output = target.parent().unwrap();
        let external = dir.path().join("外部");
        fs::create_dir(&external).unwrap();
        fs::write(external.join("private.png"), ICON).unwrap();
        fs::create_dir(input.join("images")).unwrap();
        fs::write(input.join("images/a.png"), ICON).unwrap();
        for link in [input.join("alias"), output.join("images")] {
            #[cfg(windows)]
            let result = std::os::windows::fs::symlink_dir(&external, &link);
            #[cfg(unix)]
            let result = std::os::unix::fs::symlink(&external, &link);
            #[cfg(windows)]
            if result
                .as_ref()
                .is_err_and(|e| e.raw_os_error() == Some(1314))
            {
                return;
            }
            result.unwrap();
        }
        assert!(
            copy_references(&origin, &target, &[url(&input.join("alias/private.png"))]).is_err()
        );
        assert!(copy_references(&origin, &target, &[url(&input.join("images/a.png"))]).is_err());
        assert!(!external.join("a.png").exists());
        assert!(!output.join("alias").exists());
    }
}
