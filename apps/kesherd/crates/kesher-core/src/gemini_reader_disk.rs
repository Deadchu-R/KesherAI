//! A [`ReaderStore`] over real files (R330): the host for the Gemini reader's state file.
//!
//! The same work as `packages/core/src/gemini-reader.ts`'s `save`/`load`: a missing or broken file reads as
//! `None` (the defaults), and a write goes to a temporary file beside the target, flushed, then renamed over it,
//! so a failed write leaves the old file whole. Paths come from the constructor's callbacks and the trait's
//! arguments only: nothing is read from the environment or the user's home, and no connector address or token
//! is touched. Library only: nothing calls it yet.

use std::path::Path;

use crate::gemini_reader_state::{Obj, ReaderStore};
use crate::replace_file::{make_parent, read_text, write_file_safe};

/// The clock: milliseconds since the epoch.
pub type Clock = Box<dyn Fn() -> f64>;
/// Whether a browser pane is there to read with.
pub type Pane = Box<dyn Fn() -> bool>;
/// The log line.
pub type Log = Box<dyn FnMut(&str)>;
/// A notification: title and body.
pub type Notify = Box<dyn FnMut(&str, &str)>;
/// A prompt was made.
pub type AgentsChanged = Box<dyn FnMut()>;
/// The one-time repairs of the loaded state.
pub type Repair = Box<dyn FnMut(&mut Obj)>;

/// The reader's state over real files. The callbacks are the ones the TypeScript `ReaderDeps` gives:
/// `pane`, `notify`, `agents_changed` and `repair`, plus the clock and the log.
pub struct DiskReaderStore {
    now: Clock,
    pane: Pane,
    log: Log,
    notify: Notify,
    agents_changed: AgentsChanged,
    repair: Repair,
}

impl DiskReaderStore {
    /// The store over real files, with its callbacks.
    pub fn new(
        now: Clock,
        pane: Pane,
        log: Log,
        notify: Notify,
        agents_changed: AgentsChanged,
        repair: Repair,
    ) -> Self {
        DiskReaderStore { now, pane, log, notify, agents_changed, repair }
    }
}

impl ReaderStore for DiskReaderStore {
    fn now(&self) -> f64 {
        (self.now)()
    }

    /// The file's text, as Node reads it; `None` when it cannot be read (missing, or a folder).
    fn read(&self, path: &Path) -> Option<String> {
        read_text(path)
    }

    fn is_dir(&self, path: &Path) -> bool {
        path.is_dir()
    }

    /// Replaces the file atomically, making its folder first. A failed write leaves the old file whole.
    fn write(&mut self, path: &Path, text: &str) -> Result<(), String> {
        make_parent(path)
            .and_then(|()| write_file_safe(path, text.as_bytes(), None))
            .map_err(|e| e.to_string())
    }

    fn pane(&self) -> bool {
        (self.pane)()
    }

    fn log(&mut self, line: &str) {
        (self.log)(line);
    }

    fn notify(&mut self, title: &str, body: &str) {
        (self.notify)(title, body);
    }

    fn agents_changed(&mut self) {
        (self.agents_changed)();
    }

    fn repair(&mut self, saved: &mut Obj) {
        (self.repair)(saved);
    }
}
