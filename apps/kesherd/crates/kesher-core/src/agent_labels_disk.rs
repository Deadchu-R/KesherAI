//! Filesystem hosts for [`crate::agent_labels::LabelIo`] and [`crate::agent_labels::ProjectAgentIo`].
//!
//! Mirrors `packages/core/src/agent-labels.ts` and `packages/core/src/agents.ts` without touching
//! environment variables or the user's home directory: every path comes from the caller.

use std::fs::{self, File};
use std::io::{self, Write};
use std::path::Path;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::agent_labels::{LabelIo, ProjectAgentIo};
use crate::replace_file::text_of;

/// Current time as whole milliseconds since the Unix epoch, matching JavaScript's `Date.now()`.
fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |elapsed| elapsed.as_millis() as f64)
}

/// Real-filesystem [`LabelIo`] that forwards change and warning notifications to caller callbacks.
pub struct DiskLabelIo<C, W> {
    changed: C,
    warn: W,
}

impl<C, W> DiskLabelIo<C, W>
where
    C: FnMut(&str),
    W: FnMut(&str),
{
    /// Create a disk host using `changed` for label change events and `warn` for save failures.
    pub fn new(changed: C, warn: W) -> Self {
        Self { changed, warn }
    }
}

impl<C, W> LabelIo for DiskLabelIo<C, W>
where
    C: FnMut(&str),
    W: FnMut(&str),
{
    fn now(&self) -> f64 {
        now_ms()
    }

    fn read_text(&mut self, file: &Path) -> io::Result<String> {
        text_of(file)
    }

    fn write_text(&mut self, file: &Path, text: &str) -> io::Result<()> {
        let mut handle = File::create(file)?;
        handle.write_all(text.as_bytes())?;
        handle.sync_all()
    }

    fn rename(&mut self, from: &Path, to: &Path) -> io::Result<()> {
        fs::rename(from, to)
    }

    fn wait_ms(&mut self, millis: u64) {
        thread::sleep(Duration::from_millis(millis));
    }

    fn changed(&mut self, run_id: &str) {
        (self.changed)(run_id);
    }

    fn warn(&mut self, message: &str) {
        (self.warn)(message);
    }
}

/// Real-filesystem [`ProjectAgentIo`] for project agent discovery under caller-supplied workspace paths.
#[derive(Debug, Default)]
pub struct DiskProjectAgentIo;

impl DiskProjectAgentIo {
    /// Create a disk host for reading project agent files.
    pub fn new() -> Self {
        Self
    }
}

impl ProjectAgentIo for DiskProjectAgentIo {
    fn now(&self) -> f64 {
        now_ms()
    }

    fn read_dir(&mut self, dir: &Path) -> io::Result<Vec<String>> {
        let mut names = Vec::new();
        for entry in fs::read_dir(dir)? {
            if let Ok(name) = entry?.file_name().into_string() {
                names.push(name);
            }
        }
        names.sort();
        Ok(names)
    }

    fn size(&mut self, file: &Path) -> io::Result<u64> {
        Ok(fs::metadata(file)?.len())
    }

    fn read_text(&mut self, file: &Path) -> io::Result<String> {
        text_of(file)
    }
}
