//! A [`ReaderStore`] over real files (R330): the host for the Gemini reader's state file.
//!
//! The same work as `packages/core/src/gemini-reader.ts`'s `save`/`load`: a missing or broken file reads as
//! `None` (the defaults), and a write goes to a temporary file beside the target, flushed, then renamed over it,
//! so a failed write leaves the old file whole. Paths come from the constructor's callbacks and the trait's
//! arguments only: nothing is read from the environment or the user's home, and no connector address or token
//! is touched. Library only: nothing calls it yet.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use crate::gemini_reader_state::{Obj, ReaderStore};

static TMP_COUNTER: AtomicUsize = AtomicUsize::new(0);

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

/// A temporary name beside `path` that no other write picks: the process id plus a counter that goes up on
/// every call, as `uniqueTmp` in `packages/shared/src/replace-file.ts`.
fn unique_tmp(path: &Path) -> PathBuf {
    let n = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let mut name = path.as_os_str().to_os_string();
    name.push(format!(".{}-{}.tmp", std::process::id(), n));
    PathBuf::from(name)
}

/// Renames `tmp` over `path`, retrying while Windows says the file is busy (EPERM / EBUSY / EACCES).
fn rename_retrying(tmp: &Path, path: &Path) -> std::io::Result<()> {
    for i in 0..=20 {
        match std::fs::rename(tmp, path) {
            Ok(()) => return Ok(()),
            Err(e) if i < 20 && e.kind() == std::io::ErrorKind::PermissionDenied => {
                std::thread::sleep(std::time::Duration::from_millis(25 + i * 25));
            }
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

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

    /// The file's text; `None` when it cannot be read: missing, a folder, or not UTF-8.
    fn read(&self, path: &Path) -> Option<String> {
        std::fs::read_to_string(path).ok()
    }

    fn is_dir(&self, path: &Path) -> bool {
        path.is_dir()
    }

    /// Replaces the file atomically, making its folder first. A failed write leaves the old file whole.
    fn write(&mut self, path: &Path, text: &str) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
        }
        let tmp = unique_tmp(path);
        let result = (|| -> std::io::Result<()> {
            {
                let mut file = std::fs::File::create(&tmp)?;
                use std::io::Write;
                file.write_all(text.as_bytes())?;
                file.sync_all()?;
            }
            rename_retrying(&tmp, path)
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
        result.map_err(|e| e.to_string())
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
