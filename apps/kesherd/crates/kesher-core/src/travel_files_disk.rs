//! Real disk implementations of [`RateFile`] (`packages/core/src/travel/ils.ts`) and [`CacheFile`]
//! (`packages/core/src/travel/flights.ts`). Paths are passed explicitly to the constructors; nothing is read from the
//! environment or the user's home folder. Library only: nothing calls this yet.

use std::path::{Path, PathBuf};

use crate::replace_file::{read_text, write_file_safe};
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
        read_text(&self.path)
    }

    fn write(&self, text: &str) {
        let _ = write_file_safe(&self.path, text.as_bytes(), Some(RATE_FILE_MODE));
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
        read_text(&self.path)
    }

    fn replace(&self, text: &str, mode: u32) {
        let _ = write_file_safe(&self.path, text.as_bytes(), Some(mode));
    }
}
