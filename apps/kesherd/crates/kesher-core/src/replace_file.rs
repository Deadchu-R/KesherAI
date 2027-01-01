//! Files as `packages/shared/src/replace-file.ts` saves them, and text as Node reads it. The real file hosts of the
//! ported libraries use these. Library only: nothing in the app or `kesherd` calls them yet.

use std::fs::{self, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::Duration;

use crate::owned::patiently;

/// A file's text as Node's `readFile(file, "utf8")` gives it: bytes that are not UTF-8 become U+FFFD. `None` when the
/// file cannot be read.
pub fn read_text(file: &Path) -> Option<String> {
    text_of(file).ok()
}

/// [`read_text`] with the reason of a failure.
pub fn text_of(file: &Path) -> io::Result<String> {
    let bytes = patiently(|| fs::read(file))?;
    Ok(String::from_utf8(bytes).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
}

/// A temporary name beside `file` that no other write of this process picks (`uniqueTmp`).
pub fn unique_tmp(file: &Path) -> PathBuf {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let count = NEXT.fetch_add(1, Ordering::Relaxed) + 1;
    let mut name = file.as_os_str().to_owned();
    name.push(format!(".{}-{count}.tmp", std::process::id()));
    PathBuf::from(name)
}

/// Windows refuses to replace a file that a reader has open (EPERM, EBUSY, EACCES).
fn busy(error: &io::Error) -> bool {
    matches!(error.kind(), ErrorKind::PermissionDenied | ErrorKind::ResourceBusy)
        || (cfg!(windows) && matches!(error.raw_os_error(), Some(32 | 33)))
}

fn rename_retrying(tmp: &Path, file: &Path) -> io::Result<()> {
    for attempt in 0..20 {
        match fs::rename(tmp, file) {
            Err(e) if busy(&e) => thread::sleep(Duration::from_millis(25 + attempt * 25)),
            done => return done,
        }
    }
    fs::rename(tmp, file)
}

/// Puts a finished temporary file in place of `file` (`replaceFile`): flushed to the drive first, when it can be
/// opened for writing, then renamed, again while the file is busy.
pub fn replace_file(tmp: &Path, file: &Path) -> io::Result<()> {
    if let Ok(handle) = OpenOptions::new().read(true).write(true).open(tmp) {
        handle.sync_all()?;
    }
    rename_retrying(tmp, file)
}

/// The safe save (`writeFileSafe`): a temporary file beside `file`, flushed, then renamed over it. A failed write
/// leaves the old file whole. The folder must exist. `mode` is the Unix permissions; `None` keeps those of the file
/// it replaces. Windows ignores it.
pub fn write_file_safe(file: &Path, bytes: &[u8], mode: Option<u32>) -> io::Result<()> {
    let tmp = unique_tmp(file);
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        if let Some(mode) = mode.or_else(|| fs::metadata(file).ok().map(|m| m.permissions().mode() & 0o777)) {
            options.mode(mode);
        }
    }
    #[cfg(not(unix))]
    let _ = mode;
    let mut handle = options.open(&tmp)?;
    let written = handle.write_all(bytes).and_then(|()| handle.sync_all());
    drop(handle);
    let done = written.and_then(|()| rename_retrying(&tmp, file));
    if done.is_err() {
        let _ = fs::remove_file(&tmp);
    } else if cfg!(unix) {
        // The folder's own list of names (the rename); Windows cannot open a folder for that.
        let folder = file.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
        if let Ok(folder) = fs::File::open(folder) {
            let _ = folder.sync_all();
        }
    }
    done
}

/// Makes the folder a file goes into.
pub fn make_parent(file: &Path) -> io::Result<()> {
    match file.parent().filter(|p| !p.as_os_str().is_empty()) {
        Some(folder) => fs::create_dir_all(folder),
        None => Ok(()),
    }
}
