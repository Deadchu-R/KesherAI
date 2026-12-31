//! Real-file implementation of [`RunsIo`] for [`crate::dispatch_runs::CappedJsonl`], matching
//! `packages/core/src/dispatch-runs.ts` and `packages/shared/src/replace-file.ts` (library only, nothing wired).
//!
//! All paths come from the [`RunsIo`] arguments; nothing is read from the environment or the user's home folder.

use crate::dispatch_runs::RunsIo;
use std::ffi::OsString;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// File-system [`RunsIo`] backed by plain `std::fs`.
#[derive(Debug, Default, Clone, Copy)]
pub struct DiskRunsIo;

impl DiskRunsIo {
    /// Creates a new [`DiskRunsIo`].
    pub fn new() -> Self {
        Self
    }
}

fn ensure_parent(file: &Path) -> io::Result<()> {
    if let Some(parent) = file.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent)?;
    }
    Ok(())
}

/// Builds a unique temporary path beside `file`, matching `uniqueTmp` in `packages/shared/src/replace-file.ts`.
fn unique_tmp(file: &Path) -> PathBuf {
    let n = TMP_COUNTER.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
    let mut name: OsString = file.as_os_str().to_os_string();
    name.push(format!(".{}-{n}.tmp", std::process::id()));
    PathBuf::from(name)
}

fn is_busy(err: &io::Error) -> bool {
    if err.kind() == io::ErrorKind::PermissionDenied {
        return true;
    }
    #[cfg(windows)]
    {
        // ERROR_ACCESS_DENIED (5), ERROR_SHARING_VIOLATION (32), ERROR_LOCK_VIOLATION (33)
        matches!(err.raw_os_error(), Some(5 | 32 | 33))
    }
    #[cfg(not(windows))]
    {
        false
    }
}

fn rename_retrying(tmp: &Path, file: &Path) -> io::Result<()> {
    for _ in 0..20 {
        match fs::rename(tmp, file) {
            Ok(()) => return Ok(()),
            Err(err) if is_busy(&err) => std::thread::sleep(Duration::from_millis(10)),
            Err(err) => return Err(err),
        }
    }
    fs::rename(tmp, file)
}

#[cfg(unix)]
fn flush_parent(file: &Path) {
    if let Some(parent) = file.parent().filter(|p| !p.as_os_str().is_empty()) {
        if let Ok(dir) = fs::File::open(parent) {
            let _ = dir.sync_all();
        }
    }
}

#[cfg(not(unix))]
fn flush_parent(_file: &Path) {}

fn write_atomic(file: &Path, text: &str) -> io::Result<()> {
    ensure_parent(file)?;
    let tmp = unique_tmp(file);
    let res = (|| -> io::Result<()> {
        {
            let mut f = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
            f.write_all(text.as_bytes())?;
            f.sync_all()?;
        }
        rename_retrying(&tmp, file)
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
        return res;
    }
    flush_parent(file);
    Ok(())
}

impl RunsIo for DiskRunsIo {
    fn read(&mut self, file: &Path) -> Option<String> {
        let bytes = fs::read(file).ok()?;
        // Matches Node's readFile(file, "utf8"): invalid byte sequences become U+FFFD instead of dropping the whole file.
        Some(String::from_utf8_lossy(&bytes).into_owned())
    }

    fn append(&mut self, file: &Path, line: &str) -> bool {
        if ensure_parent(file).is_err() {
            return false;
        }
        let mut f = match OpenOptions::new().create(true).append(true).open(file) {
            Ok(f) => f,
            Err(_) => return false,
        };
        f.write_all(line.as_bytes()).is_ok()
    }

    fn replace(&mut self, file: &Path, text: &str) -> bool {
        write_atomic(file, text).is_ok()
    }
}
