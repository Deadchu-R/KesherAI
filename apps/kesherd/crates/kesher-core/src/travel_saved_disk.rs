//! Real file host for saved travel options (`SavedDisk`), matching `packages/core/src/travel/saved.ts`
//! and `packages/shared/src/replace-file.ts` (R322).
//!
//! All paths come from the trait's arguments; nothing is read from the environment or the user's home.

use std::fs;
use std::io::Write;
use std::path::Path;

use crate::replace_file::{make_parent, read_text, replace_file};
use crate::travel_saved::SavedDisk;

/// Real-filesystem implementation of [`SavedDisk`].
///
/// Reads text as Node does, creates missing parent folders on write, writes private files (mode `0o600` on Unix) and
/// swaps `.tmp` siblings in as `replaceFile` does.
#[derive(Debug, Default, Clone, Copy)]
pub struct FsSavedDisk;

impl FsSavedDisk {
    /// Creates a new real-filesystem disk host.
    pub fn new() -> Self {
        Self
    }
}

impl SavedDisk for FsSavedDisk {
    fn read(&self, file: &str) -> Option<String> {
        read_text(Path::new(file))
    }

    /// `mkdir` then `writeFile(file, text, { mode: 0o600 })`: the caller names the `.tmp` sibling here.
    fn write(&self, file: &str, text: &str) -> Result<(), String> {
        let path = Path::new(file);
        make_parent(path).map_err(|e| e.to_string())?;
        let mut options = fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut handle = options.open(path).map_err(|e| e.to_string())?;
        handle.write_all(text.as_bytes()).and_then(|()| handle.sync_all()).map_err(|e| e.to_string())
    }

    fn replace(&self, tmp: &str, file: &str) -> Result<(), String> {
        replace_file(Path::new(tmp), Path::new(file)).map_err(|e| e.to_string())
    }
}
