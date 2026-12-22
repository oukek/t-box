//! Disposable macOS file worker. Only the native Finder controller launches it.
//! Paths never become Tauri commands, command-line arguments or telemetry.
mod archive;
mod extract;
mod files;
mod image;

use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    io::{self, Read, Write},
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

const MAX_ENTRIES: usize = 100_000;
const MAX_EXPANDED: u64 = 64 << 30;
const MAX_REQUEST: u64 = 2 << 20;
static STOP: AtomicBool = AtomicBool::new(false);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    action: Action,
    paths: Vec<PathBuf>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action {
    Archive,
    Extract,
    Image,
}

#[derive(Default, Serialize, Debug)]
struct Output {
    paths: Vec<PathBuf>,
    saved: u64,
    unchanged: usize,
    skipped: usize,
    #[serde(rename = "accessDenied")]
    access_denied: usize,
    cancelled: bool,
}

impl Output {
    fn file(path: PathBuf) -> Self {
        Self {
            paths: vec![path],
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Failure(&'static str);
type Result<T> = std::result::Result<T, Failure>;
const ACCESS_DENIED: Failure = Failure("文件访问受限，请检查文件夹和磁盘权限");
const INVALID: Failure = Failure("ZIP 已损坏或格式不兼容");
const UNSAFE: Failure = Failure("包含不安全的路径、链接或特殊文件，已停止处理");
const LIMIT: Failure = Failure("内容过多，请分批操作或改用专用归档工具");
const CHANGED: Failure = Failure("源文件已变化，请重新选择");
const CANCELLED: Failure = Failure("已取消");
const CONFLICT: Failure = Failure("存在重名或冲突的项目，请检查文件名");

impl From<io::Error> for Failure {
    fn from(error: io::Error) -> Self {
        match error.kind() {
            io::ErrorKind::AlreadyExists => CONFLICT,
            io::ErrorKind::NotFound => CHANGED,
            io::ErrorKind::StorageFull => Failure("磁盘可用空间不足"),
            io::ErrorKind::PermissionDenied => ACCESS_DENIED,
            _ => Failure("无法读写文件，请检查文件名、磁盘空间和权限"),
        }
    }
}

impl From<zip::result::ZipError> for Failure {
    fn from(error: zip::result::ZipError) -> Self {
        use zip::result::ZipError;
        match error {
            ZipError::Io(error) if error.kind() == io::ErrorKind::PermissionDenied => ACCESS_DENIED,
            ZipError::UnsupportedArchive(_) => Failure("暂不支持加密、分卷或此压缩方式的 ZIP"),
            _ => INVALID,
        }
    }
}

struct Progress {
    total: u64,
    done: u64,
    last: Instant,
    buffer: Vec<u8>,
    publish: Box<dyn FnMut(u64, u64) -> bool>,
}

impl Progress {
    fn new(publish: impl FnMut(u64, u64) -> bool + 'static) -> Self {
        Self {
            total: 0,
            done: 0,
            last: Instant::now(),
            buffer: vec![0; 256 * 1024],
            publish: Box::new(publish),
        }
    }

    fn check(&mut self) -> Result<()> {
        if STOP.load(Ordering::Relaxed) || unsafe { libc::getppid() } == 1 {
            return Err(CANCELLED);
        }
        if self.last.elapsed() >= Duration::from_millis(120) {
            if !(self.publish)(self.done, self.total) {
                return Err(CANCELLED);
            }
            self.last = Instant::now();
        }
        Ok(())
    }

    fn account(&mut self, size: u64) -> Result<()> {
        self.total = self
            .total
            .checked_add(size)
            .filter(|n| *n <= MAX_EXPANDED)
            .ok_or(LIMIT)?;
        Ok(())
    }

    /// Read all the way through EOF (including ZIP CRC validation), never
    /// writing a byte beyond the declared limit even if the header lies.
    fn copy(
        &mut self,
        mut src: impl Read,
        mut dst: impl Write,
        mut left: u64,
        extracting: bool,
    ) -> Result<()> {
        loop {
            self.check()?;
            let invalid = if extracting { INVALID } else { CHANGED };
            let n = src.read(&mut self.buffer).map_err(|error| {
                if error.kind() == io::ErrorKind::PermissionDenied {
                    ACCESS_DENIED
                } else {
                    invalid
                }
            })?;
            if n == 0 {
                return if left == 0 { Ok(()) } else { Err(invalid) };
            }
            left = left.checked_sub(n as u64).ok_or(invalid)?;
            dst.write_all(&self.buffer[..n])?;
            self.done += n as u64;
        }
    }
}

fn run(request: Request, progress: &mut Progress) -> Result<Output> {
    let mut paths = request.paths;
    if paths.is_empty() || paths.len() > 1024 {
        return Err(LIMIT);
    }
    for path in &mut paths {
        if !path.is_absolute()
            || path
                .components()
                .any(|p| p == std::path::Component::ParentDir)
        {
            return Err(UNSAFE);
        }
        let name = path.file_name().ok_or(UNSAFE)?;
        *path = path.parent().ok_or(UNSAFE)?.canonicalize()?.join(name);
    }
    match request.action {
        Action::Archive => archive::create(paths, progress).map(Output::file),
        Action::Image => image::optimize(paths, progress),
        Action::Extract
            if paths.len() == 1
                && paths[0]
                    .extension()
                    .is_some_and(|n| n.eq_ignore_ascii_case("zip")) =>
        {
            extract::unpack(&paths[0], progress).map(Output::file)
        }
        Action::Extract => Err(INVALID),
    }
}

extern "C" fn stop(_: libc::c_int) {
    STOP.store(true, Ordering::Relaxed);
}

pub fn main() {
    unsafe {
        libc::signal(libc::SIGTERM, stop as *const () as libc::sighandler_t);
    }
    let mut progress = Progress::new(|done, total| {
        writeln!(io::stdout(), "{}", json!({"done":done,"total":total})).is_ok()
    });
    let result = serde_json::from_reader(io::stdin().lock().take(MAX_REQUEST))
        .map_err(|_| LIMIT)
        .and_then(|request| run(request, &mut progress));
    let message = match result {
        Ok(output) => json!({"result":output}),
        Err(error) => json!({"error":error.0, "accessDenied":error == ACCESS_DENIED}),
    };
    let _ = writeln!(io::stdout(), "{message}");
}

#[cfg(test)]
mod tests;
