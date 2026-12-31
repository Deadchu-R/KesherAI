//! Real file host for [`crate::speeds::SpeedFile`], matching `packages/core/src/speeds.ts`
//! and `writeFileSafe` in `packages/shared/src/replace-file.ts`.
//!
//! Library only: nothing in the app or `kesherd` calls it yet.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::owned::patiently;
use crate::speeds::SpeedFile;

/// A [`SpeedFile`] backed by a real file path on disk (for example `speeds.json`).
///
/// The path comes from [`DiskSpeedFile::new`]; nothing is read from the environment
/// or the user's home folder.
#[derive(Debug, Clone)]
pub struct DiskSpeedFile {
    file: PathBuf,
}

impl DiskSpeedFile {
    /// Creates a file host pointing at `file`.
    pub fn new(file: impl Into<PathBuf>) -> Self {
        DiskSpeedFile { file: file.into() }
    }

    /// The path this host reads from and writes to.
    pub fn path(&self) -> &Path {
        &self.file
    }
}

impl SpeedFile for DiskSpeedFile {
    fn read(&self) -> Option<String> {
        patiently(|| fs::read_to_string(&self.file)).ok()
    }

    fn write(&mut self, text: &str) {
        let _ = write_file_safe(&self.file, text.as_bytes());
    }
}

/// Unique temporary file path in the same folder as `file` (`uniqueTmp` in `replace-file.ts`).
fn unique_tmp(file: &Path) -> PathBuf {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let count = NEXT.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
    let mut name = file.as_os_str().to_owned();
    name.push(format!(".{}-{count}.tmp", std::process::id()));
    PathBuf::from(name)
}

/// Writes `bytes` to a temporary file beside `file`, syncs it, and renames it into place.
/// On any failure the temporary file is removed and the old `file` is left untouched.
/// The parent folder must already exist (matching `writeFileSafe`).
fn write_file_safe(file: &Path, bytes: &[u8]) -> io::Result<()> {
    #[cfg(unix)]
    let mode = {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(file).ok().map(|m| m.permissions().mode() & 0o777)
    };
    let tmp = unique_tmp(file);
    let mut open = OpenOptions::new();
    open.write(true).create_new(true);
    #[cfg(unix)]
    if let Some(m) = mode {
        std::os::unix::fs::OpenOptionsExt::mode(&mut open, m);
    }
    let result = open
        .open(&tmp)
        .and_then(|mut f| f.write_all(bytes).and_then(|()| f.sync_all()))
        .and_then(|()| patiently(|| fs::rename(&tmp, file)));
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    } else if cfg!(unix) {
        if let Some(folder) = file.parent() {
            let dir = if folder.as_os_str().is_empty() { Path::new(".") } else { folder };
            let _ = fs::File::open(dir).and_then(|f| f.sync_all());
        }
    }
    result
}
