//! Real disk implementations of [`RateFile`] (`packages/core/src/travel/ils.ts`) and [`CacheFile`]
//! (`packages/core/src/travel/flights.ts`). Paths are passed explicitly to the constructors; nothing is read from the
//! environment or the user's home folder. Library only: nothing calls this yet.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use kesher_base::owned::patiently;

use crate::travel_flights_2::CacheFile;
use crate::travel_ils::RateFile;

/// Permissions used by the TypeScript's `writeFileSafe(file, JSON.stringify(t), { mode: 0o600 })` in `ils.ts`.
const RATE_FILE_MODE: u32 = 0o600;

/// Bank of Israel exchange-rate table file on disk ([`RateFile`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiskRateFile {
    path: PathBuf,
}

impl DiskRateFile {
    /// Stores the rate table at `path`.
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }

    /// The path passed to [`Self::new`].
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl RateFile for DiskRateFile {
    fn read(&self) -> Option<String> {
        read_utf8(&self.path)
    }

    fn write(&self, text: &str) {
        let _ = write_file_safe(&self.path, text.as_bytes(), RATE_FILE_MODE);
    }
}

/// Travel flight price or ECB exchange-rate cache file on disk ([`CacheFile`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiskCacheFile {
    path: PathBuf,
}

impl DiskCacheFile {
    /// Stores the cache at `path`.
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }

    /// The path passed to [`Self::new`].
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl CacheFile for DiskCacheFile {
    fn read(&self) -> Option<String> {
        read_utf8(&self.path)
    }

    fn replace(&self, text: &str, mode: u32) {
        let _ = write_file_safe(&self.path, text.as_bytes(), mode);
    }
}

/// Reads UTF-8 text from `path`, retrying transient Windows locks; returns `None` when missing, unreadable or not UTF-8.
fn read_utf8(path: &Path) -> Option<String> {
    let bytes = patiently(|| fs::read(path)).ok()?;
    String::from_utf8(bytes).ok()
}

/// A unique temporary path beside `path` so concurrent writes never collide and rename stays on the same volume.
fn unique_tmp(path: &Path) -> PathBuf {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let time = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let mut name = path.as_os_str().to_owned();
    name.push(format!(".{}-{time}-{}.tmp", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    PathBuf::from(name)
}

#[cfg(unix)]
fn flush_parent(path: &Path) {
    let dir = match path.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    if let Ok(folder) = fs::File::open(dir) {
        let _ = folder.sync_all();
    }
}

#[cfg(not(unix))]
fn flush_parent(_path: &Path) {}

/// Writes `bytes` to a synced temporary file beside `path` and renames it into place, matching `writeFileSafe`
/// (`packages/shared/src/replace-file.ts`). The parent folder must already exist; on failure the temp file is removed
/// and the existing file is left untouched. `mode` is applied on Unix and ignored on Windows.
fn write_file_safe(path: &Path, bytes: &[u8], mode: u32) -> std::io::Result<()> {
    let tmp = unique_tmp(path);
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, mode);
    #[cfg(not(unix))]
    let _ = mode;
    let written = options
        .open(&tmp)
        .and_then(|mut file| file.write_all(bytes).and_then(|()| file.sync_all()))
        .and_then(|()| patiently(|| fs::rename(&tmp, path)));
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    } else {
        flush_parent(path);
    }
    written
}
