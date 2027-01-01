//! Real-file implementation of [`RunsIo`] for [`crate::dispatch_runs::CappedJsonl`], matching
//! `packages/core/src/dispatch-runs.ts` and `packages/shared/src/replace-file.ts` (library only, nothing wired).
//!
//! All paths come from the [`RunsIo`] arguments; nothing is read from the environment or the user's home folder.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::Path;

use crate::dispatch_runs::RunsIo;
use crate::replace_file::{make_parent, read_text, write_file_safe};

/// File-system [`RunsIo`] backed by plain `std::fs`.
#[derive(Debug, Default, Clone, Copy)]
pub struct DiskRunsIo;

impl DiskRunsIo {
    /// Creates a new [`DiskRunsIo`].
    pub fn new() -> Self {
        Self
    }
}

impl RunsIo for DiskRunsIo {
    fn read(&mut self, file: &Path) -> Option<String> {
        read_text(file)
    }

    fn append(&mut self, file: &Path, line: &str) -> bool {
        if make_parent(file).is_err() {
            return false;
        }
        let mut f = match OpenOptions::new().create(true).append(true).open(file) {
            Ok(f) => f,
            Err(_) => return false,
        };
        f.write_all(line.as_bytes()).is_ok()
    }

    fn replace(&mut self, file: &Path, text: &str) -> bool {
        make_parent(file).and_then(|()| write_file_safe(file, text.as_bytes(), None)).is_ok()
    }
}
