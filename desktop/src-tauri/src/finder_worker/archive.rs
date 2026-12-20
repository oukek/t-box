use super::{files, Failure, Progress, Result, CHANGED, CONFLICT, LIMIT, MAX_ENTRIES, UNSAFE};
use std::{
    collections::HashSet,
    fs::{self, Metadata},
    os::unix::fs::MetadataExt,
    path::PathBuf,
};
use zip::{write::SimpleFileOptions, CompressionMethod, DateTime, ZipWriter};

struct Entry {
    path: PathBuf,
    name: String,
    meta: Metadata,
}

impl Entry {
    fn validate(&self, now: Metadata) -> Result<()> {
        let before = &self.meta;
        if before.dev() != now.dev()
            || before.ino() != now.ino()
            || before.len() != now.len()
            || before.ctime() != now.ctime()
            || before.ctime_nsec() != now.ctime_nsec()
        {
            return Err(CHANGED);
        }
        Ok(())
    }

    fn options(&self) -> SimpleFileOptions {
        let mut opts = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .large_file(self.meta.len() >= 0xffff_0000);
        let mut tm = unsafe { std::mem::zeroed::<libc::tm>() };
        if !unsafe { libc::localtime_r(&self.meta.mtime(), &mut tm) }.is_null() {
            if let Ok(date) = DateTime::from_date_and_time(
                (tm.tm_year + 1900) as u16,
                (tm.tm_mon + 1) as u8,
                tm.tm_mday as u8,
                tm.tm_hour as u8,
                tm.tm_min as u8,
                tm.tm_sec as u8,
            ) {
                opts = opts.last_modified_time(date);
            }
        }
        opts
    }
}

fn collect(paths: &[PathBuf], progress: &mut Progress) -> Result<Vec<Entry>> {
    let mut entries = Vec::new();
    let mut names = HashSet::new();
    let mut pending: Vec<_> = paths
        .iter()
        .rev()
        .map(|p| (p.clone(), String::new()))
        .collect();
    while let Some((path, prefix)) = pending.pop() {
        progress.check()?;
        let part = path.file_name().and_then(|s| s.to_str()).ok_or(UNSAFE)?;
        files::component(part)?;
        if files::ignored(part) {
            continue;
        }
        let name = format!("{prefix}{part}");
        if name.len() > 1023 || name.split('/').count() > 128 || entries.len() >= MAX_ENTRIES {
            return Err(LIMIT);
        }
        if !names.insert(name.to_lowercase()) {
            return Err(CONFLICT);
        }
        let meta = fs::symlink_metadata(&path)?;
        if meta.is_dir() {
            let prefix = format!("{name}/");
            for child in fs::read_dir(&path)? {
                if pending.len() + entries.len() >= MAX_ENTRIES {
                    return Err(LIMIT);
                }
                pending.push((child?.path(), prefix.clone()));
            }
        } else if meta.is_file() {
            progress.account(meta.len())?;
        } else {
            return Err(UNSAFE);
        }
        entries.push(Entry { path, name, meta });
    }
    if entries.is_empty() {
        return Err(Failure("没有可打包的普通文件或文件夹"));
    }
    Ok(entries)
}

pub fn create(paths: Vec<PathBuf>, progress: &mut Progress) -> Result<PathBuf> {
    let parent = paths[0].parent().ok_or(UNSAFE)?;
    let stem = if paths.len() == 1 {
        paths[0]
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or(UNSAFE)?
    } else {
        "归档"
    };
    let entries = collect(&paths, progress)?;
    // The staging file is created only after enumeration and outside each root.
    let staging = tempfile::Builder::new()
        .prefix(".ark-zip-")
        .tempfile_in(parent)?;
    let mut writer = ZipWriter::new(staging.as_file());
    let mut marked = false;
    for entry in &entries {
        progress.check()?;
        let options = entry.options();
        let source = files::open_source(&entry.path)?;
        entry.validate(source.metadata()?)?;
        if !marked {
            let quarantine = files::Quarantine::read(&source)?;
            quarantine.apply(staging.as_file())?;
            marked = quarantine.present();
        }
        if entry.meta.is_dir() {
            writer.add_directory(&entry.name, options)?;
        } else {
            writer.start_file(&entry.name, options)?;
            progress.copy(&source, &mut writer, entry.meta.len(), false)?;
            entry.validate(source.metadata()?)?;
        }
    }
    writer.finish()?.sync_all()?;
    for entry in &entries {
        progress.check()?;
        entry.validate(fs::symlink_metadata(&entry.path)?)?;
    }
    files::publish(staging.path(), parent, stem, ".zip")
}
