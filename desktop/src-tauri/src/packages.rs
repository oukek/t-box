use reqwest::blocking::Client;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, Weak},
    time::Duration,
};

// A slow download must not hold up repairs for unrelated applications.
#[derive(Default)]
pub struct PackageWrites(Mutex<HashMap<PathBuf, Weak<Mutex<()>>>>);

impl PackageWrites {
    pub fn for_dir(&self, dir: &Path) -> Result<Arc<Mutex<()>>, String> {
        let mut locks = self.0.lock().map_err(|_| "资源缓存不可用")?;
        if let Some(existing) = locks.get(dir).and_then(Weak::upgrade) {
            return Ok(existing);
        }
        locks.retain(|_, lock| lock.strong_count() > 0);
        let lock = Arc::new(Mutex::new(()));
        locks.insert(dir.to_owned(), Arc::downgrade(&lock));
        Ok(lock)
    }
}

const MAX_FILE: usize = 5 * 1024 * 1024;
const MAX_PACKAGE: usize = 20 * 1024 * 1024;
const MAX_MANIFEST: usize = 1024 * 1024;
const COMPLETE: &str = ".complete";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    pub app_id: String,
    pub digest: String,
    pub entry_url: String,
}

pub fn valid_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

pub fn valid_file(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 240
        && path.split('/').all(|part| {
            !part.is_empty()
                && !part.starts_with('.')
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._@-".contains(&c))
        })
}

impl Package {
    pub fn directory(&self, root: &Path, origin: &str) -> Result<PathBuf, String> {
        let source = reqwest::Url::parse(origin).map_err(|_| "桌面资源站地址无效")?;
        let local_test = cfg!(debug_assertions)
            && source.scheme() == "http"
            && source.host_str() == Some("127.0.0.1");
        if (!local_test && source.scheme() != "https")
            || source.origin().ascii_serialization() != origin
            || !source.username().is_empty()
            || source.password().is_some()
        {
            return Err("桌面资源站必须是受信任的 HTTPS 来源".into());
        }
        if self.app_id.is_empty()
            || self.app_id.len() > 64
            || !self.app_id.as_bytes()[0].is_ascii_lowercase()
            || !self
                .app_id
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"_-".contains(&c))
            || !valid_hash(&self.digest)
            || self.entry_url != format!("{origin}/{}/{}/", self.app_id, self.digest)
        {
            return Err("应用资源地址与已配置的发布源不一致".into());
        }
        Ok(root.join(&self.app_id).join(&self.digest))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    protocol: u32,
    app_id: String,
    digest: String,
    files: serde_json::Map<String, serde_json::Value>,
}
fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub type Files = serde_json::Map<String, serde_json::Value>;

fn bounded_read(path: &Path, limit: usize) -> Option<Vec<u8>> {
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > limit as u64 {
        return None;
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .ok()?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() <= limit).then_some(bytes)
}

pub fn read_verified(dir: &Path, path: &str, files: &Files) -> Option<Vec<u8>> {
    let expected = files.get(path)?.as_str()?;
    let bytes = bounded_read(&dir.join(path), MAX_FILE)?;
    (hash(&bytes) == expected).then_some(bytes)
}

// Older installations persisted only the digest. Reconstruct their manifest
// offline and accept it only when it matches the authorized package digest.
fn legacy_files(dir: &Path, prefix: &str, files: &mut Files, remaining: &mut usize) -> Option<()> {
    let mut entries = fs::read_dir(dir)
        .ok()?
        .take(2002)
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    if entries.len() > 2001 {
        return None;
    }
    entries.sort_by_key(|e| e.file_name());
    for entry in entries {
        let path = format!("{}{}", prefix, entry.file_name().to_str()?);
        if path == COMPLETE {
            continue;
        }
        if !valid_file(&path) || files.len() >= 2000 {
            return None;
        }
        if entry.file_type().ok()?.is_dir() {
            legacy_files(&entry.path(), &format!("{path}/"), files, remaining)?;
        } else {
            let bytes = bounded_read(&entry.path(), MAX_FILE.min(*remaining))?;
            *remaining -= bytes.len();
            files.insert(path, hash(&bytes).into());
        }
    }
    Some(())
}

pub fn verified_files(dir: &Path, digest: &str, bundled: bool) -> Option<Files> {
    inspect_files(dir, digest, bundled).map(|(files, _)| files)
}

pub fn inspect_files(dir: &Path, digest: &str, bundled: bool) -> Option<(Files, usize)> {
    let marker = if bundled {
        dir.with_extension("complete")
    } else {
        dir.join(COMPLETE)
    };
    let bytes = bounded_read(&marker, MAX_MANIFEST)?;
    let mut remaining = MAX_PACKAGE;
    if bytes == digest.as_bytes() {
        let mut files = Files::new();
        legacy_files(dir, "", &mut files, &mut remaining)?;
        return (files.contains_key("index.html")
            && hash(&serde_json::to_vec(&files).ok()?) == digest)
            .then_some((files, MAX_PACKAGE - remaining));
    }
    if hash(&bytes) != digest {
        return None;
    }
    let files: Files = serde_json::from_slice(&bytes).ok()?;
    if !files.contains_key("index.html") || files.len() > 2000 {
        return None;
    }
    for path in files.keys() {
        if !valid_file(path) {
            return None;
        }
        remaining = remaining.checked_sub(read_verified(dir, path, &files)?.len())?;
    }
    Some((files, MAX_PACKAGE - remaining))
}

pub fn ready(dir: &Path, digest: &str) -> bool {
    verified_files(dir, digest, false).is_some()
}

fn download(client: &Client, url: &str, limit: usize) -> Result<Vec<u8>, String> {
    let response = client.get(url).send().map_err(|_| "无法连接应用资源站")?;
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|size| size > limit as u64)
    {
        return Err("应用资源下载失败或过大".into());
    }
    let mut bytes = Vec::new();
    response
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "读取应用资源失败")?;
    if bytes.len() > limit {
        return Err("应用资源超过大小限制".into());
    }
    Ok(bytes)
}

pub fn prepare(
    root: &Path,
    origin: &str,
    pkg: &Package,
    progress: impl Fn(usize, usize, usize),
) -> Result<(), String> {
    let dir = pkg.directory(root, origin)?;
    if ready(&dir, &pkg.digest) {
        return Ok(());
    }
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| "无法初始化资源下载")?;
    let manifest: Manifest = serde_json::from_slice(&download(
        &client,
        &(pkg.entry_url.clone() + "artifact.json"),
        MAX_MANIFEST,
    )?)
    .map_err(|_| "应用资源清单无效")?;
    let count = manifest.files.len();
    if manifest.protocol != 1
        || manifest.app_id != pkg.app_id
        || manifest.digest != pkg.digest
        || count > 2000
        || !manifest.files.contains_key("index.html")
        || hash(&serde_json::to_vec(&manifest.files).map_err(|_| "清单无效")?) != pkg.digest
    {
        return Err("应用资源清单校验失败".into());
    }
    let parent = dir.parent().ok_or("目录无效")?;
    fs::create_dir_all(parent).map_err(|_| "无法创建缓存目录")?;
    let temp = tempfile::tempdir_in(parent).map_err(|_| "无法创建临时目录")?;
    let mut total = 0;
    progress(0, count, 0);
    for (i, (path, expected)) in manifest.files.iter().enumerate() {
        if !valid_file(path) || !expected.as_str().is_some_and(valid_hash) {
            return Err("应用资源路径或摘要无效".into());
        }
        let bytes = download(
            &client,
            &(pkg.entry_url.clone() + path),
            MAX_FILE.min(MAX_PACKAGE - total),
        )?;
        if Some(hash(&bytes).as_str()) != expected.as_str() {
            return Err("应用文件校验失败".into());
        }
        total += bytes.len();
        let target = temp.path().join(path);
        fs::create_dir_all(target.parent().unwrap())
            .and_then(|_| fs::write(target, bytes))
            .map_err(|_| "写入应用资源失败")?;
        progress(i + 1, count, total);
    }
    fs::write(
        temp.path().join(COMPLETE),
        serde_json::to_vec(&manifest.files).map_err(|_| "清单无效")?,
    )
    .map_err(|_| "无法保存完成标记")?;
    if !ready(&dir, &pkg.digest) {
        if dir.exists() {
            fs::remove_dir_all(&dir).map_err(|_| "无法修复损坏的缓存")?;
        }
        fs::rename(temp.path(), dir).map_err(|_| "无法启用应用资源")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::PackageServer;
    use tiny_http::{Response, Server};

    #[test]
    fn repairs_only_serialize_for_the_same_package() {
        let writes = PackageWrites::default();
        let first = writes.for_dir(Path::new("notes/a")).unwrap();
        let _active = first.lock().unwrap();
        assert!(writes
            .for_dir(Path::new("notes/a"))
            .unwrap()
            .try_lock()
            .is_err());
        assert!(writes
            .for_dir(Path::new("calendar/b"))
            .unwrap()
            .try_lock()
            .is_ok());
    }

    #[test]
    fn verifies_files_and_opens_previous_version_offline() {
        let root = tempfile::tempdir().unwrap();
        let source = Server::http("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", source.server_addr());
        let package = |html: &[u8]| {
            let files = serde_json::json!({"index.html": hash(html)});
            let digest = hash(&serde_json::to_vec(&files).unwrap());
            let manifest =
                serde_json::json!({"protocol":1,"appId":"todo","digest":digest,"files":files});
            (
                Package {
                    app_id: "todo".into(),
                    entry_url: format!("{origin}/todo/{digest}/"),
                    digest,
                },
                manifest.to_string(),
            )
        };
        let (first, manifest) = package(b"old");
        let (next, next_manifest) = package(b"new");
        let requests = std::thread::spawn(move || {
            for reply in [manifest, "old".into(), next_manifest, "corrupted".into()] {
                source
                    .recv_timeout(Duration::from_secs(10))
                    .unwrap()
                    .unwrap()
                    .respond(Response::from_string(reply))
                    .unwrap();
            }
        });
        prepare(root.path(), &origin, &first, |_, _, _| {}).unwrap();
        assert!(prepare(root.path(), &origin, &next, |_, _, _| {}).is_err());
        requests.join().unwrap();
        assert_eq!(fs::read_dir(root.path().join("todo")).unwrap().count(), 1);
        prepare(root.path(), &origin, &first, |_, _, _| {
            panic!("unexpected download")
        })
        .unwrap();
        let local = PackageServer::start(
            first.directory(root.path(), &origin).unwrap(),
            &first.digest,
            &first.app_id,
            verified_files(
                &first.directory(root.path(), &origin).unwrap(),
                &first.digest,
                false,
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(
            reqwest::blocking::get(&local.url).unwrap().text().unwrap(),
            "old"
        );
        let dir = first.directory(root.path(), &origin).unwrap();
        fs::write(dir.join("index.html"), "tampered").unwrap();
        assert!(!ready(&dir, &first.digest));
        assert_eq!(reqwest::blocking::get(&local.url).unwrap().status(), 404);
        fs::write(dir.join("index.html"), "old").unwrap();
        fs::write(dir.join(COMPLETE), &first.digest).unwrap();
        assert!(ready(&dir, &first.digest));
        fs::write(dir.join("index.html"), "bad").unwrap();
        assert!(!ready(&dir, &first.digest));
        assert!(!valid_file("../.complete"));
        assert!(first
            .directory(root.path(), "https://other.example")
            .is_err());
    }
}
