use super::*;
use std::{
    fs::{self, File},
    os::unix::fs::symlink,
    path::Path,
    process::Command,
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

fn execute(action: Action, paths: &[&Path]) -> Result<PathBuf> {
    run(
        Request {
            action,
            paths: paths.iter().map(PathBuf::from).collect(),
        },
        &mut Progress::new(|_, _| true),
    )
    .map(|output| output.paths[0].clone())
}

fn make_zip(path: &Path, entries: &[&str]) {
    let mut writer = ZipWriter::new(File::create(path).unwrap());
    for entry in entries {
        writer
            .start_file(
                entry,
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
            )
            .unwrap();
        writer.write_all(b"test-payload").unwrap();
    }
    writer.finish().unwrap();
}

fn no_staging(path: &Path) {
    assert!(!fs::read_dir(path).unwrap().any(|entry| entry
        .unwrap()
        .file_name()
        .to_string_lossy()
        .starts_with(".ark-")));
}

#[test]
fn portable_zip_preserves_nested_hidden_files_unicode_and_empty_folders() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().canonicalize().unwrap();
    let src = dir.join("项目 文档");
    fs::create_dir_all(src.join("子目录/空文件夹")).unwrap();
    fs::create_dir_all(src.join("__MACOSX")).unwrap();
    for name in [
        ".DS_Store",
        "子目录/._照片.jpg",
        "__MACOSX/hidden",
        ".gitignore",
        "子目录/说明.txt",
    ] {
        fs::write(src.join(name), name.as_bytes()).unwrap();
    }
    let archive = execute(Action::Archive, &[&src]).unwrap();
    assert_eq!(archive, dir.join("项目 文档.zip"));
    let zip = ZipArchive::new(File::open(&archive).unwrap()).unwrap();
    let mut names = zip
        .file_names()
        .map(|n| n.unwrap().into_owned())
        .collect::<Vec<_>>();
    names.sort();
    assert_eq!(
        names,
        [
            "项目 文档/",
            "项目 文档/.gitignore",
            "项目 文档/子目录/",
            "项目 文档/子目录/空文件夹/",
            "项目 文档/子目录/说明.txt"
        ]
    );
    assert!(Command::new("/usr/bin/unzip")
        .arg("-tq")
        .arg(&archive)
        .output()
        .unwrap()
        .status
        .success());
    let folder = execute(Action::Extract, &[&archive]).unwrap();
    assert_eq!(folder, dir.join("项目 文档 2"));
    assert!(folder.join("子目录/空文件夹").is_dir());
    assert_eq!(
        fs::read_to_string(folder.join("子目录/说明.txt")).unwrap(),
        "子目录/说明.txt"
    );
    assert!(src.join(".DS_Store").is_file());
    no_staging(&dir);
}

#[test]
fn multiple_items_publish_concurrently_without_overwriting() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().canonicalize().unwrap();
    let a = dir.join("a.txt");
    let b = dir.join("b.txt");
    fs::write(&a, b"a").unwrap();
    fs::write(&b, b"b").unwrap();
    fs::write(dir.join("归档.zip"), b"keep").unwrap();
    let mut paths = std::thread::scope(|s| {
        let jobs: Vec<_> = (0..4)
            .map(|_| s.spawn(|| execute(Action::Archive, &[&a, &b]).unwrap()))
            .collect();
        jobs.into_iter()
            .map(|j| j.join().unwrap())
            .collect::<Vec<_>>()
    });
    paths.sort();
    paths.dedup();
    assert_eq!(paths.len(), 4);
    assert_eq!(fs::read(dir.join("归档.zip")).unwrap(), b"keep");
    let extracted = execute(Action::Extract, &[&paths[0]]).unwrap();
    assert_eq!(fs::read(extracted.join("b.txt")).unwrap(), b"b");
    no_staging(&dir);
}

#[test]
fn extracts_macos_ditto_and_skips_appledouble_metadata() {
    let tmp = tempfile::tempdir().unwrap();
    let src = tmp.path().join("Folder");
    fs::create_dir(&src).unwrap();
    fs::write(src.join("文件.txt"), b"document").unwrap();
    fs::write(src.join(".DS_Store"), b"hidden").unwrap();
    let zip = tmp.path().join("Folder.ZIP");
    assert!(Command::new("/usr/bin/xattr")
        .args(["-w", "cn.tboxos.sample", "metadata"])
        .arg(src.join("文件.txt"))
        .status()
        .unwrap()
        .success());
    assert!(Command::new("/usr/bin/ditto")
        .args(["-c", "-k", "--sequesterRsrc", "--keepParent"])
        .arg(&src)
        .arg(&zip)
        .status()
        .unwrap()
        .success());
    let folder = execute(Action::Extract, &[&zip]).unwrap();
    assert_eq!(fs::read(folder.join("文件.txt")).unwrap(), b"document");
    assert_eq!(fs::read_dir(folder).unwrap().count(), 1);
    no_staging(tmp.path());
}

#[test]
fn rejects_conflicting_paths_links_and_corrupt_data_without_leaving_files() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let zip = dir.join("rejected.zip");
    for bad in [
        "../escape",
        "/outside",
        "folder/../escape",
        "a\\b",
        "C:/test",
        "a//b",
        "./bad",
        "plain/child",
    ] {
        make_zip(&zip, &["plain", bad]);
        assert!(execute(Action::Extract, &[&zip]).is_err(), "{bad}");
        assert!(!dir.join("rejected").exists());
        assert!(!dir.join("escape").exists());
    }
    let mut writer = ZipWriter::new(File::create(&zip).unwrap());
    writer
        .add_symlink("link", "../outside", SimpleFileOptions::default())
        .unwrap();
    writer.finish().unwrap();
    assert!(execute(Action::Extract, &[&zip]).is_err());
    make_zip(&zip, &["ok", "bad"]);
    let mut bytes = fs::read(&zip).unwrap();
    let at = bytes
        .windows(12)
        .rposition(|s| s == b"test-payload")
        .unwrap();
    bytes[at] ^= 1;
    fs::write(&zip, bytes).unwrap();
    assert!(execute(Action::Extract, &[&zip]).is_err());
    fs::write(&zip, b"broken").unwrap();
    assert!(execute(Action::Extract, &[&zip]).is_err());
    let link = dir.join("unsafe");
    symlink(&zip, &link).unwrap();
    assert!(execute(Action::Archive, &[&link]).is_err());
    assert!(!dir.join("rejected").exists());
    no_staging(dir);
}

#[test]
fn quarantine_is_retained_on_extracted_files_and_directories() {
    let tmp = tempfile::tempdir().unwrap();
    let zip = tmp.path().join("download.zip");
    make_zip(&zip, &["folder/file.txt"]);
    let marker = "0081;657bd7d3;Ark;11111111-2222-3333-4444-555555555555";
    assert!(Command::new("/usr/bin/xattr")
        .args(["-w", "com.apple.quarantine", marker])
        .arg(&zip)
        .status()
        .unwrap()
        .success());
    let folder = execute(Action::Extract, &[&zip]).unwrap();
    for path in [
        &folder,
        &folder.join("folder"),
        &folder.join("folder/file.txt"),
    ] {
        let result = Command::new("/usr/bin/xattr")
            .args(["-p", "com.apple.quarantine"])
            .arg(path)
            .output()
            .unwrap();
        assert!(result.status.success() && String::from_utf8_lossy(&result.stdout).contains("Ark"));
    }
}

#[test]
fn limits_and_cancellation_are_enforced_during_streaming() {
    let mut progress = Progress::new(|_, _| false);
    assert!(progress.account(MAX_EXPANDED + 1).is_err());
    let mut out = Vec::new();
    assert!(progress.copy(&b"too long"[..], &mut out, 2, true).is_err());
    assert!(out.is_empty());
    progress.last -= Duration::from_secs(1);
    assert_eq!(
        progress.copy(&b"foo"[..], &mut out, 3, true).unwrap_err().0,
        CANCELLED.0
    );
    assert!(out.is_empty());
}
