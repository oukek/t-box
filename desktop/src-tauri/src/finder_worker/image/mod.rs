//! One local operation: preserve format and dimensions, keep the original,
//! and publish a sibling only when the quality and size checks both pass.
mod jpeg;
mod png;
mod quality;

use super::{
    files, Failure, Output, Progress, Result, ACCESS_DENIED, CANCELLED, CHANGED, LIMIT, UNSAFE,
};
use std::{
    fs,
    io::{Read, Write},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
};

const INVALID: Failure = Failure("无法解码这张图片，请检查文件是否完整");
const UNSUPPORTED: Failure = Failure("仅支持普通静态 PNG 和 JPEG，原图已保留");
const TOO_LARGE: Failure = Failure("单张图片限 64 MiB、2400 万像素，原图已保留");
const MAX_BYTES: u64 = 64 << 20;
const MAX_PIXELS: u64 = 24_000_000;

pub fn optimize(paths: Vec<PathBuf>, progress: &mut Progress) -> Result<Output> {
    if paths.len() > 100 {
        return Err(LIMIT);
    }
    let mut result = Output::default();
    progress.total = paths.len() as u64 * 4;
    let mut last_error = None;
    for (index, path) in paths.iter().enumerate() {
        progress.done = index as u64 * 4;
        match one(path, progress) {
            Ok(Some((out, savings))) => {
                result.saved += savings;
                result.paths.push(out);
            }
            Ok(None) => result.unchanged += 1,
            Err(CANCELLED) => {
                if result.paths.is_empty() {
                    return Err(CANCELLED);
                }
                result.cancelled = true;
                break;
            }
            Err(error) => {
                if error == ACCESS_DENIED {
                    result.access_denied += 1;
                }
                result.skipped += 1;
                last_error = Some(error);
            }
        }
    }
    if result.access_denied == paths.len() {
        return Err(ACCESS_DENIED);
    }
    // A mixed batch may have no output at all. Keep the denial count instead
    // of letting the last malformed image erase the permission guidance.
    if result.skipped == paths.len() && result.access_denied == 0 {
        return Err(last_error.unwrap_or(INVALID));
    }
    Ok(result)
}

fn one(path: &Path, progress: &mut Progress) -> Result<Option<(PathBuf, u64)>> {
    progress.check()?;
    let ext = path
        .extension()
        .and_then(|v| v.to_str())
        .ok_or(UNSUPPORTED)?;
    let source = files::open_source(path)?;
    let meta = source.metadata()?;
    if !meta.is_file() {
        return Err(UNSAFE);
    }
    if meta.len() > MAX_BYTES {
        return Err(TOO_LARGE);
    }
    let mut input = Vec::with_capacity(meta.len() as usize);
    (&source).take(MAX_BYTES + 1).read_to_end(&mut input)?;
    if input.len() as u64 != meta.len() {
        return Err(CHANGED);
    }
    let candidate = match ext.to_ascii_lowercase().as_str() {
        "png" => png::best(&input, progress)?,
        "jpg" | "jpeg" => jpeg::best(&input, progress)?,
        _ => return Err(UNSUPPORTED),
    };
    progress.check()?;
    let Some(data) = candidate else {
        return Ok(None);
    };
    let savings = input.len().saturating_sub(data.len());
    if savings < (input.len() / 50).max(128) {
        return Ok(None);
    }
    let parent = path.parent().ok_or(UNSAFE)?;
    let stem = path.file_stem().and_then(|s| s.to_str()).ok_or(UNSAFE)?;
    let mut temp = tempfile::Builder::new()
        .prefix(".ark-image-")
        .tempfile_in(parent)?;
    temp.write_all(&data)?;
    files::Quarantine::read(&source)?.apply(temp.as_file())?;
    temp.as_file().sync_all()?;
    let current = fs::symlink_metadata(path)?;
    if current.dev() != meta.dev()
        || current.ino() != meta.ino()
        || current.len() != meta.len()
        || current.ctime() != meta.ctime()
        || current.ctime_nsec() != meta.ctime_nsec()
    {
        return Err(CHANGED);
    }
    progress.check()?;
    let out = files::publish(
        temp.path(),
        parent,
        &format!("{stem}-压缩"),
        &format!(".{ext}"),
    )?;
    Ok(Some((out, savings as u64)))
}

#[cfg(test)]
mod tests;
