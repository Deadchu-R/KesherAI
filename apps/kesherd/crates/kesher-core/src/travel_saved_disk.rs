//! Real file host for saved travel options (`SavedDisk`), matching `packages/core/src/travel/saved.ts`
//! and `packages/shared/src/replace-file.ts` (R322).
//!
//! All paths come from the trait's arguments; nothing is read from the environment or the user's home.

use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::thread;
use std::time::Duration;

use crate::travel_saved::SavedDisk;

/// Real-filesystem implementation of [`SavedDisk`].
///
/// Reads UTF-8 text (falling back to lossy replacement like Node's `readFile(..., "utf8")`), creates missing parent
/// folders on write, writes private files (mode `0o600` on Unix) flushed to disk, and swaps `.tmp` siblings in with
/// retrying `rename` (like `replaceFile` in `packages/shared/src/replace-file.ts`).
#[derive(Debug, Default, Clone, Copy)]
pub struct FsSavedDisk;

impl FsSavedDisk {
    /// Creates a new real-filesystem disk host.
    pub fn new() -> Self {
        Self
    }
}

/// Flushes a file to disk when it can be opened for writing, ignoring open errors like `replace-file.ts`.
fn flush(file: &Path) -> io::Result<()> {
    let Ok(handle) = fs::OpenOptions::new().read(true).write(true).open(file) else {
        return Ok(());
    };
    handle.sync_all()
}

/// Flushes the parent directory entry on Unix after a rename; Windows does not support opening a folder for sync.
#[cfg(unix)]
fn flush_folder(folder: &Path) {
    if let Ok(dir) = fs::File::open(folder) {
        let _ = dir.sync_all();
    }
}

#[cfg(not(unix))]
fn flush_folder(_folder: &Path) {}

fn is_busy(err: &io::Error) -> bool {
    #[cfg(windows)]
    if matches!(err.raw_os_error(), Some(5 | 32 | 33)) {
        return true;
    }
    err.kind() == io::ErrorKind::PermissionDenied
}

/// Renames `tmp` over `file`, retrying on transient busy/permission errors like `replaceRetrying`.
fn rename_retrying(tmp: &Path, file: &Path) -> io::Result<()> {
    for i in 0u64.. {
        match fs::rename(tmp, file) {
            Ok(()) => return Ok(()),
            Err(e) if i < 20 && is_busy(&e) => {
                thread::sleep(Duration::from_millis(25 + i * 25));
            }
            Err(e) => return Err(e),
        }
    }
    unreachable!()
}

impl SavedDisk for FsSavedDisk {
    fn read(&self, file: &str) -> Option<String> {
        let bytes = fs::read(file).ok()?;
        Some(String::from_utf8(bytes).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
    }

    fn write(&self, file: &str, text: &str) -> Result<(), String> {
        let path = Path::new(file);
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        // Remove any leftover regular file first so Unix mode 0o600 applies on creation.
        if path.is_file() {
            let _ = fs::remove_file(path);
        }
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut f = options.open(path).map_err(|e| e.to_string())?;
        let res = f.write_all(text.as_bytes()).and_then(|()| f.sync_all());
        drop(f);
        if let Err(e) = res {
            let _ = fs::remove_file(path);
            return Err(e.to_string());
        }
        Ok(())
    }

    fn replace(&self, tmp: &str, file: &str) -> Result<(), String> {
        let tmp_path = Path::new(tmp);
        let file_path = Path::new(file);
        flush(tmp_path).map_err(|e| e.to_string())?;
        rename_retrying(tmp_path, file_path).map_err(|e| e.to_string())?;
        if let Some(parent) = file_path.parent().filter(|p| !p.as_os_str().is_empty()) {
            flush_folder(parent);
        }
        Ok(())
    }
}
