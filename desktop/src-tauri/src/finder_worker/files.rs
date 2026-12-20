use super::{Failure, Result, CONFLICT, UNSAFE};
use std::{
    ffi::CString,
    fs::{File, OpenOptions},
    io,
    os::{
        fd::AsRawFd,
        unix::{ffi::OsStrExt, fs::OpenOptionsExt},
    },
    path::{Path, PathBuf},
};

pub fn ignored(part: &str) -> bool {
    part == "__MACOSX" || part == ".DS_Store" || part.starts_with("._")
}

pub fn component(name: &str) -> Result<()> {
    if name.is_empty()
        || matches!(name, "." | "..")
        || name.len() > 255
        || name.contains(['/', '\\', ':', '\0'])
    {
        return Err(UNSAFE);
    }
    Ok(())
}

pub fn open_source(path: &Path) -> Result<File> {
    Ok(OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK)
        .open(path)?)
}

// Use the filesystem's atomic no-replace primitive, including on a
// case-insensitive volume. A competing job can never overwrite a result.
pub fn publish(temp: &Path, parent: &Path, stem: &str, extension: &str) -> Result<PathBuf> {
    let source = CString::new(temp.as_os_str().as_bytes()).map_err(|_| UNSAFE)?;
    for index in 1..=10_000 {
        let suffix = if index == 1 {
            String::new()
        } else {
            format!(" {index}")
        };
        let mut base = stem;
        while base.len() + suffix.len() + extension.len() > 255 {
            base = &base[..base.char_indices().next_back().ok_or(CONFLICT)?.0];
        }
        let name = format!("{base}{suffix}{extension}");
        component(&name)?;
        let path = parent.join(name);
        let dest = CString::new(path.as_os_str().as_bytes()).map_err(|_| UNSAFE)?;
        if unsafe { libc::renamex_np(source.as_ptr(), dest.as_ptr(), libc::RENAME_EXCL) } == 0 {
            return Ok(path);
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::AlreadyExists {
            return Err(error.into());
        }
    }
    Err(CONFLICT)
}

/// Do not turn an Internet download into an unquarantined file. Metadata
/// lives on the resulting filesystem items, never in the ZIP's payload.
pub struct Quarantine(Vec<u8>);
impl Quarantine {
    pub fn present(&self) -> bool {
        !self.0.is_empty()
    }

    pub fn read(input: &File) -> Result<Self> {
        let mut bytes = vec![0u8; 4096];
        let count = unsafe {
            libc::fgetxattr(
                input.as_raw_fd(),
                c"com.apple.quarantine".as_ptr(),
                bytes.as_mut_ptr().cast(),
                bytes.len(),
                0,
                0,
            )
        };
        if count < 0 {
            let err = io::Error::last_os_error();
            if !matches!(err.raw_os_error(), Some(libc::ENOATTR | libc::ENOTSUP)) {
                return Err(err.into());
            }
        }
        bytes.truncate(count.max(0) as usize);
        Ok(Self(bytes))
    }
    pub fn apply(&self, output: &File) -> Result<()> {
        if !self.0.is_empty()
            && unsafe {
                libc::fsetxattr(
                    output.as_raw_fd(),
                    c"com.apple.quarantine".as_ptr(),
                    self.0.as_ptr().cast(),
                    self.0.len(),
                    0,
                    0,
                )
            } != 0
        {
            return Err(Failure("无法保留下载文件的安全标记，请换一个磁盘重试"));
        }
        Ok(())
    }
}
