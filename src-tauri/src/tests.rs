use super::*;
use crate::images::{load_image, save_image, ImageDirectories};
use base64::{engine::general_purpose::STANDARD, Engine};
fn workspace() -> (tempfile::TempDir, Workspace, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("公式与误差.md");
    fs::write(&file, b"\xef\xbb\xbf# A\r\n$x$\r\n").unwrap();
    let ws = Workspace::new(dir.path().join("drafts"), vec![file.clone()]);
    (dir, ws, file)
}

#[test]
fn save_round_trip_and_external_conflict() {
    let (_dir, ws, file) = workspace();
    let doc = ws.read(file.clone()).unwrap();
    assert!(doc.bom && doc.crlf);
    assert_eq!(doc.content, "# A\n$x$\n");
    let receipt = ws
        .save(file.clone(), &doc.content, true, true, Some(&doc.revision))
        .unwrap();
    assert_eq!(doc.revision, receipt.revision);
    fs::write(&file, "external").unwrap();
    assert!(ws
        .save(file.clone(), "overwrite", false, false, Some(&doc.revision))
        .is_err());
    assert_eq!(fs::read_to_string(file).unwrap(), "external");
}
#[test]
fn scope_and_png() {
    let (dir, ws, file) = workspace();
    let other = dir.path().join("other.md");
    assert!(ws.read(other.clone()).is_err());
    assert!(ws.snapshot("main", &other, Some("x"), None).is_err());
    let dirs = ImageDirectories::new(dir.path().join("images.json"));
    let data = STANDARD.encode(include_bytes!("../icons/icon.png"));
    let rel = save_image(&ws, &dirs, &file, &data, "assets", false).unwrap();
    assert_eq!(
        rel,
        save_image(&ws, &dirs, &file, &data, "assets", false).unwrap()
    );
    let url = url::Url::from_file_path(dir.path().join(rel)).unwrap();
    assert_eq!(
        load_image(&ws, &dirs, &file, url.as_str()).unwrap(),
        format!("data:image/png;base64,{data}")
    );
    assert!(load_image(&ws, &dirs, &file, "https://example.com/test.png").is_err());
    assert!(load_image(
        &ws,
        &dirs,
        &file,
        url::Url::from_file_path(std::path::absolute("icons/icon.png").unwrap())
            .unwrap()
            .as_str()
    )
    .is_err());
    assert!(save_image(&ws, &dirs, &file, "not png", "assets", false).is_err());
}
#[test]
fn invalid_utf8_and_readonly_do_not_destroy_original() {
    let (_dir, ws, file) = workspace();
    fs::write(&file, [0xff, 0xfe, 0, 0]).unwrap();
    assert!(ws.read(file.clone()).is_err());
    let old = fs::metadata(&file).unwrap().permissions();
    let mut locked = old.clone();
    locked.set_readonly(true);
    fs::set_permissions(&file, locked).unwrap();
    assert!(atomic(&file, b"new").is_err());
    assert_eq!(fs::read(&file).unwrap(), vec![0xff, 0xfe, 0, 0]);
    fs::set_permissions(file, old).unwrap();
}

#[test]
fn rename_preserves_bytes_and_rejects_conflicts() {
    let (dir, ws, file) = workspace();
    let doc = ws.read(file.clone()).unwrap();
    let bytes = fs::read(&file).unwrap();
    let existing = dir.path().join("existing.md");
    fs::write(&existing, "keep me").unwrap();
    for invalid in [
        "../escape.md",
        "nested/note.md",
        "other.exe",
        "existing.md",
        "",
        r"C:\escape.md",
        "x.md:stream.md",
    ] {
        assert!(ws.rename("main", &file, invalid, &doc.revision).is_err());
    }
    assert_eq!(fs::read_to_string(&existing).unwrap(), "keep me");
    assert!(ws.rename("main", &file, "过期.md", "stale").is_err());
    let new = ws
        .rename("main", &file, "有限元 新名称.md", &doc.revision)
        .unwrap();
    assert!(!file.exists());
    assert_eq!(fs::read(&new).unwrap(), bytes);
    assert_eq!(ws.read(new).unwrap().revision, doc.revision);
}

#[test]
fn named_snapshots_are_isolated_across_windows_and_processes_until_claimed() {
    let (dir, first, path) = workspace();
    let reopen = || Workspace::new(dir.path().join("drafts"), vec![path.clone()]);
    let second = reopen();
    let disk = first.read(path.clone()).unwrap();
    let rev = Some(disk.revision.as_str());
    first.snapshot("main", &path, Some("窗口 A"), rev).unwrap();
    first
        .snapshot("note-0", &path, Some("窗口 B"), rev)
        .unwrap();
    second
        .snapshot("main", &path, Some("独立进程"), rev)
        .unwrap();
    assert!(first.has_recovery(&path).unwrap());
    assert!(reopen().read(path.clone()).unwrap().recoveries.is_empty());
    drop(first);
    let active = reopen();
    let visible = active.read(path.clone()).unwrap().recoveries;
    assert_eq!(visible.len(), 2);
    assert!(visible
        .iter()
        .all(|d| !d.stale && !d.legacy && d.revision == Some(disk.revision.clone())));
    let id = visible
        .iter()
        .find(|d| d.content == "窗口 A")
        .unwrap()
        .id
        .clone();
    active.resolve_recovery("main", &path, &id, true).unwrap();
    assert!(second.resolve_recovery("main", &path, &id, false).is_err());
    assert_eq!(
        active.read(path.clone()).unwrap().recovery.as_deref(),
        Some("窗口 B")
    );
    drop(second);
    let choices = active.read(path.clone()).unwrap().recoveries;
    assert_eq!(choices.len(), 2);
    let id = choices
        .iter()
        .find(|d| d.content == "窗口 B")
        .unwrap()
        .id
        .clone();
    active.resolve_recovery("main", &path, &id, false).unwrap();
    drop(active); // The claimed branch remains recoverable after another crash.
    let choices = reopen().read(path.clone()).unwrap().recoveries;
    assert_eq!(choices.len(), 2);
    assert!(choices.iter().any(|d| d.content == "窗口 A"));
    assert!(choices.iter().any(|d| d.content == "独立进程"));
}

#[test]
fn a_save_and_close_clear_only_the_owners_slot() {
    let (dir, ws, path) = workspace();
    let doc = ws.read(path.clone()).unwrap();
    let rev = Some(doc.revision.as_str());
    ws.snapshot("main", &path, Some("窗口 A"), rev).unwrap();
    ws.snapshot("note-0", &path, Some("窗口 B"), rev).unwrap();
    ws.save(path.clone(), "窗口 B", true, true, rev).unwrap();
    ws.snapshot("note-0", &path, None, None).unwrap();
    ws.snapshot("clean", &path, None, None).unwrap();
    drop(ws);
    let reopened = Workspace::new(dir.path().join("drafts"), vec![path.clone()]);
    let doc = reopened.read(path.clone()).unwrap();
    assert_eq!(doc.content, "窗口 B");
    assert!(doc.recovery.is_none());
    let choices = doc.recoveries;
    assert_eq!(choices.len(), 1);
    assert!(choices[0].stale);
    assert_eq!(choices[0].content, "窗口 A");
    assert!(reopened
        .resolve_recovery("main", &path, &choices[0].id, true)
        .is_err());
    assert!(reopened.has_recovery(&path).unwrap());
    reopened
        .resolve_recovery("main", &path, &choices[0].id, false)
        .unwrap();
    assert!(!reopened.has_recovery(&path).unwrap());
}

#[test]
fn stale_and_legacy_drafts_cannot_be_applied_to_a_new_disk_version() {
    let (dir, ws, path) = workspace();
    let doc = ws.read(path.clone()).unwrap();
    ws.snapshot("main", &path, Some("新快照"), Some(&doc.revision))
        .unwrap();
    fs::write(ws.draft_path(&path), "旧版本草稿").unwrap();
    drop(ws);
    let reopened = Workspace::new(dir.path().join("drafts"), vec![path.clone()]);
    let choices = reopened.read(path.clone()).unwrap().recoveries;
    assert_eq!(choices.len(), 2);
    let legacy = choices.iter().find(|d| d.legacy).unwrap();
    assert!(legacy.stale && legacy.revision.is_none());
    assert!(reopened
        .resolve_recovery("main", &path, &legacy.id, true)
        .is_err());
    fs::write(reopened.draft_path(&path), "another draft").unwrap();
    assert!(reopened
        .resolve_recovery("main", &path, &legacy.id, false)
        .is_err());
    let valid = choices.iter().find(|d| !d.legacy).unwrap();
    fs::write(&path, "changed while prompt visible").unwrap();
    assert!(reopened
        .resolve_recovery("main", &path, &valid.id, true)
        .is_err());
    assert!(reopened
        .resolve_recovery("main", &path, "../malformed", false)
        .is_err());
    assert_eq!(reopened.read(path).unwrap().recoveries.len(), 2);
}

#[test]
fn failed_snapshot_and_close_keep_the_previous_recovery_owner() {
    let (dir, ws, path) = workspace();
    let doc = ws.read(path.clone()).unwrap();
    let rev = Some(doc.revision.as_str());
    ws.snapshot("main", &path, Some("旧草稿"), rev).unwrap();
    let backup = dir.path().join("offline");
    let target = ws.slot_path(&path, "main");
    fs::rename(&target, &backup).unwrap();
    fs::create_dir(&target).unwrap();
    assert!(ws.snapshot("main", &path, None, None).is_err());
    assert!(ws.snapshot("main", &path, Some("未成功写入"), rev).is_err());
    fs::remove_dir(&target).unwrap();
    fs::rename(backup, &target).unwrap();
    let other = Workspace::new(dir.path().join("drafts"), vec![path.clone()]);
    assert!(other.read(path.clone()).unwrap().recoveries.is_empty());
    drop(ws);
    assert_eq!(
        other.read(path).unwrap().recovery.as_deref(),
        Some("旧草稿")
    );
}

#[test]
fn rename_migrates_owned_draft_and_guards_other_branches() {
    let (dir, ws, path) = workspace();
    let doc = ws.read(path.clone()).unwrap();
    let rev = Some(doc.revision.as_str());
    ws.snapshot("main", &path, Some("未保存修改"), rev).unwrap();
    let other = dir.path().join("旧文档.md");
    fs::write(ws.draft_path(&other), "尚未恢复").unwrap();
    assert!(ws
        .rename("main", &path, "旧文档.md", &doc.revision)
        .is_err());
    assert!(path.exists());
    assert!(!other.exists());
    assert_eq!(
        fs::read_to_string(ws.draft_path(&other)).unwrap(),
        "尚未恢复"
    );
    ws.snapshot("note-0", &path, Some("另一窗口"), rev).unwrap();
    assert!(ws.rename("main", &path, "移动.md", &doc.revision).is_err());
    ws.snapshot("note-0", &path, None, None).unwrap();
    let to = ws.rename("main", &path, "移动.md", &doc.revision).unwrap();
    assert!(!ws.has_recovery(&path).unwrap());
    assert!(ws.has_recovery(&to).unwrap());
    drop(ws);
    let reopened = Workspace::new(dir.path().join("drafts"), vec![to.clone()]);
    let doc = reopened.read(to).unwrap();
    assert_eq!(doc.recovery.as_deref(), Some("未保存修改"));
    assert_ne!(doc.content, "未保存修改");
}

#[test]
fn save_as_new_never_overwrites_and_grants_access_only_after_success() {
    let (dir, ws, _) = workspace();
    let path = dir.path().join("新建文件.md");
    fs::write(&path, "another process").unwrap();
    assert!(ws
        .save(path.clone(), "overwrite", false, false, Some(""))
        .is_err());
    assert!(ws.check(&path).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), "another process");
    let fresh = dir.path().join("new.md");
    ws.save(fresh.clone(), "new", false, false, Some(""))
        .unwrap();
    assert_eq!(ws.read(fresh).unwrap().content, "new");
}

#[test]
fn missing_or_changed_target_rejects_commit_and_removes_staged_data() {
    let (dir, ws, path) = workspace();
    let doc = ws.read(path.clone()).unwrap();
    let original = dir.path().join("moved.md");
    fs::rename(&path, &original).unwrap();
    assert!(ws
        .save(path.clone(), "new", false, false, Some(&doc.revision))
        .is_err());
    assert!(!path.exists());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    fs::write(&path, "external").unwrap();
    assert!(ws
        .save(path.clone(), "new", false, false, Some(&doc.revision))
        .is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "external");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
}

#[test]
fn a_damaged_or_misplaced_snapshot_is_neither_applied_nor_destroyed() {
    let (dir, ws, path) = workspace();
    let doc = ws.read(path.clone()).unwrap();
    ws.snapshot(
        "main",
        &path,
        Some("不能套用到其他文件"),
        Some(&doc.revision),
    )
    .unwrap();
    let slot = ws.slot_path(&path, "main");
    let another = dir.path().join("不同路径.md");
    fs::copy(&path, &another).unwrap();
    fs::write(ws.draft_path(&another), [0xff, 0, 0xfe]).unwrap();
    let misplaced = ws.slot_path(&another, "note-1");
    fs::create_dir_all(misplaced.parent().unwrap()).unwrap();
    fs::copy(&slot, &misplaced).unwrap();
    drop(ws);
    let reader = Workspace::new(dir.path().join("drafts"), vec![another.clone()]);
    let loaded = reader.read(another.clone()).unwrap();
    assert_eq!(loaded.content, doc.content);
    assert!(loaded.recoveries.is_empty());
    assert!(reader.has_recovery(&another).unwrap());
    assert_eq!(fs::read(&misplaced).unwrap(), fs::read(slot).unwrap());
    assert_eq!(
        fs::read(reader.draft_path(&another)).unwrap(),
        [0xff, 0, 0xfe]
    );
}

#[test]
fn failed_claim_keeps_an_unclaimed_branch_for_retry() {
    let (dir, ws, path) = workspace();
    let doc = ws.read(path.clone()).unwrap();
    let revision = Some(doc.revision.as_str());
    ws.snapshot("main", &path, Some("before restart"), revision)
        .unwrap();
    drop(ws);
    let next = Workspace::new(dir.path().join("drafts"), vec![path.clone()]);
    let offered = next.read(path.clone()).unwrap().recoveries;
    next.snapshot("main", &path, Some("already editing"), revision)
        .unwrap();
    assert!(next
        .resolve_recovery("main", &path, &offered[0].id, true)
        .is_err());
    next.snapshot("main", &path, None, None).unwrap();
    next.resolve_recovery("main", &path, &offered[0].id, true)
        .unwrap();
    next.snapshot("main", &path, None, None).unwrap();
    assert!(!next.has_recovery(&path).unwrap());
}
