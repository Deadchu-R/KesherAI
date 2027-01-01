//! Real file host for [`crate::speeds::SpeedFile`], matching `packages/core/src/speeds.ts`
//! and `writeFileSafe` in `packages/shared/src/replace-file.ts`.
//!
//! Library only: nothing in the app or `kesherd` calls it yet.

use std::path::{Path, PathBuf};

use crate::replace_file::{read_text, write_file_safe};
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
        read_text(&self.file)
    }

    fn write(&mut self, text: &str) {
        let _ = write_file_safe(&self.file, text.as_bytes(), None);
    }
}
