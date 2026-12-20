use super::{
    files::{self, Quarantine},
    Failure, Progress, Result, INVALID, LIMIT, MAX_ENTRIES, UNSAFE,
};
use std::{
    fs::{self, File, OpenOptions},
    io::BufReader,
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::{Path, PathBuf},
};
use zip::{unstable::read::ZipIterable, ZipArchive};

// ZipArchive builds its index before reporting the file count. A streaming
// look at the same central directory keeps oversized indexes out of memory.
fn check_index(input: &File) -> Result<()> {
    let mut directory = ZipIterable::try_new(BufReader::new(input), Default::default())?;
    if directory.len() > MAX_ENTRIES {
        return Err(LIMIT);
    }
    if let Some(first) = directory.files()?.next() {
        let start = first?.central_header_start();
        if input.metadata()?.len().saturating_sub(start) > 128 << 20 {
            return Err(LIMIT);
        }
    }
    Ok(())
}

fn check_space(parent: &Path, bytes: u64, entries: usize) -> Result<()> {
    let dir = files::open_source(parent)?;
    let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    if unsafe { libc::fstatvfs(dir.as_raw_fd(), stats.as_mut_ptr()) } != 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    let stats = unsafe { stats.assume_init() };
    let unit = stats.f_frsize;
    let free = unit.saturating_mul(stats.f_bavail as u64);
    let reserve = (free / 20).min(256 << 20);
    if bytes.saturating_add(unit.saturating_mul(entries as u64)) > free.saturating_sub(reserve) {
        return Err(Failure("可用空间不足，无法安全解压"));
    }
    Ok(())
}

fn folder(root: &Path, path: &Path, quarantine: &Quarantine) -> Result<()> {
    let mut dir = root.to_owned();
    for part in path.strip_prefix(root).map_err(|_| UNSAFE)? {
        dir.push(part);
        match fs::create_dir(&dir) {
            Ok(()) => quarantine.apply(&files::open_source(&dir)?)?,
            Err(err)
                if err.kind() == std::io::ErrorKind::AlreadyExists
                    && fs::symlink_metadata(&dir)?.is_dir() => {}
            Err(err) => return Err(err.into()),
        }
    }
    Ok(())
}

pub fn unpack(path: &Path, progress: &mut Progress) -> Result<PathBuf> {
    let input = files::open_source(path)?;
    if !input.metadata()?.is_file() {
        return Err(INVALID);
    }
    let parent = path.parent().ok_or(UNSAFE)?;
    let stem = path.file_stem().and_then(|n| n.to_str()).ok_or(UNSAFE)?;
    files::component(stem)?;
    let quarantine = Quarantine::read(&input)?;
    check_index(&input)?;
    progress.check()?;
    let mut archive = ZipArchive::new(BufReader::new(input))?;
    if archive.len() > MAX_ENTRIES {
        return Err(LIMIT);
    }
    archive.validate_header_consistency()?;
    let mut plan = Vec::new();
    for i in 0..archive.len() {
        progress.check()?;
        let item = archive.by_index_raw(i)?;
        if item.encrypted() {
            return Err(Failure("暂不支持加密 ZIP"));
        }
        let kind = item.unix_mode().unwrap_or_default() & 0o170000;
        if item.is_symlink()
            || !matches!(kind, 0 | 0o040000 | 0o100000)
            || item.enclosed_name().is_none()
        {
            return Err(UNSAFE);
        }
        let raw = item.name()?;
        let name = raw.strip_suffix('/').unwrap_or(&raw);
        if name.len() > 1023 || name.split('/').count() > 128 {
            return Err(LIMIT);
        }
        for part in name.split('/') {
            files::component(part)?;
        }
        if name.split('/').any(files::ignored) {
            continue;
        }
        if item.is_dir() && item.size() != 0 {
            return Err(INVALID);
        }
        progress.account(item.size())?;
        plan.push((i, name.to_owned()));
    }
    if plan.is_empty() {
        return Err(Failure("压缩包中没有可解压的内容"));
    }
    check_space(parent, progress.total, plan.len())?;
    let staging = tempfile::Builder::new()
        .prefix(".ark-unzip-")
        .tempdir_in(parent)?;
    let root = staging.path();
    quarantine.apply(&File::open(root)?)?;
    for (index, name) in plan {
        progress.check()?;
        let mut item = archive.by_index(index)?;
        let dest = root.join(name);
        if item.is_dir() {
            folder(root, &dest, &quarantine)?;
        } else {
            folder(root, dest.parent().ok_or(UNSAFE)?, &quarantine)?;
            let output = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW_ANY)
                .open(&dest)?;
            quarantine.apply(&output)?;
            let size = item.size();
            progress.copy(&mut item, &output, size, true)?;
        }
    }
    progress.check()?;
    // Avoid "Report/Report/…" for a ZIP containing its own top-level folder.
    let mut roots = fs::read_dir(root)?;
    let first = roots.next().ok_or(INVALID)??;
    let single_folder =
        first.file_name() == stem && roots.next().is_none() && first.file_type()?.is_dir();
    let source = if single_folder {
        first.path()
    } else {
        root.to_owned()
    };
    files::publish(&source, parent, stem, "")
}
