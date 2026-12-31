//! Disk-backed [`TimerStorage`] over `timers.json` and `scheduled-runs.json` in a caller-provided folder.
//!
//! Matches `packages/core/src/chat-timers.ts` and `packages/core/src/owned-file.ts`:
//! - `TimerFile::Timers` is stored as `timers.json`, formatted like `JSON.stringify(list, null, 1)`.
//! - `TimerFile::ScheduledRuns` is stored as `scheduled-runs.json`, formatted like `JSON.stringify(runs)`.
//! - Missing or broken files read as `None`.
//! - Writes create the folder if needed, take `<file>.lock` via [`FileLock`], back up a damaged existing file to
//!   `<file>.damaged-<ms>`, and atomically replace the file via a synced temporary file.
//! - If the existing file cannot be read for a reason other than `NotFound`, or the lock/backup/replace fails,
//!   the old file is left untouched.
//!
//! Nothing is read from the environment or the user's home directory; every path comes from [`DiskTimerStorage::new`].

use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use kesher_base::json::Value;
use kesher_base::owned::{patiently, FileLock};

use crate::chat_timers::{TimerFile, TimerStorage};

/// File-backed [`TimerStorage`] rooted at a single timers folder.
#[derive(Clone, Debug)]
pub struct DiskTimerStorage {
    dir: PathBuf,
}

impl DiskTimerStorage {
    /// Creates storage rooted at `dir`. Does not touch the filesystem until a read or write runs.
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    /// The timers folder passed to [`Self::new`].
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Resolves a [`TimerFile`] slot relative to the timers folder.
    pub fn path(&self, file: TimerFile) -> PathBuf {
        self.dir.join(file_name(file))
    }

    /// Writes `records` atomically to `file`, returning any I/O error without replacing the existing file.
    pub fn try_write(&self, file: TimerFile, records: &[Value]) -> io::Result<()> {
        fs::create_dir_all(&self.dir)?;
        let path = resolve_target(&self.path(file));
        let lock = FileLock::take(&path)
            .ok_or_else(|| io::Error::new(ErrorKind::WouldBlock, "timer file lock unavailable"))?;
        backup_if_damaged(&path)?;
        let text = format_records(file, records);
        lock.replace(text.as_bytes())
    }
}

impl TimerStorage for DiskTimerStorage {
    fn read(&mut self, file: TimerFile) -> Option<Value> {
        let path = self.path(file);
        let text = patiently(|| fs::read_to_string(&path)).ok()?;
        Value::parse(&text)
    }

    fn write(&mut self, file: TimerFile, records: &[Value]) {
        let _ = self.try_write(file, records);
    }
}

/// The file name for each persistence slot, matching `packages/core/src/chat-timers.ts`.
fn file_name(file: TimerFile) -> &'static str {
    match file {
        TimerFile::Timers => "timers.json",
        TimerFile::ScheduledRuns => "scheduled-runs.json",
    }
}

/// Follows a symlink target on write, matching `realpath(file).catch(() => file)` in `store-lock.ts`.
fn resolve_target(path: &Path) -> PathBuf {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf()),
        _ => path.to_path_buf(),
    }
}

/// Appends `suffix` to a path's file name without stripping existing extensions.
fn beside(file: &Path, suffix: &str) -> PathBuf {
    let mut name = file.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

/// Copies an existing unreadable-as-JSON file aside to `<file>.damaged-<ms>`, matching `OwnedFile::readForWrite`.
/// Any read error other than `NotFound` aborts the write so the existing file is never clobbered.
fn backup_if_damaged(path: &Path) -> io::Result<()> {
    match patiently(|| fs::read(path)) {
        Ok(raw) => {
            let valid = std::str::from_utf8(&raw).ok().and_then(Value::parse).is_some();
            if !valid {
                let backup = beside(path, &format!(".damaged-{}", now_ms()));
                fs::copy(path, backup)?;
            }
            Ok(())
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis())
}

/// Formats records byte-for-byte like `chat-timers.ts` (`JSON.stringify(list, null, 1)` and `JSON.stringify(runs)`).
fn format_records(file: TimerFile, records: &[Value]) -> String {
    let mut out = String::new();
    match file {
        TimerFile::Timers => {
            if records.is_empty() {
                out.push_str("[]");
            } else {
                out.push_str("[\n");
                for (i, item) in records.iter().enumerate() {
                    if i > 0 {
                        out.push_str(",\n");
                    }
                    push_indent(1, &mut out);
                    format_indented(item, 1, &mut out);
                }
                out.push_str("\n]");
            }
        }
        TimerFile::ScheduledRuns => {
            out.push('[');
            for (i, item) in records.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&item.write());
            }
            out.push(']');
        }
    }
    out
}

fn push_indent(depth: usize, out: &mut String) {
    for _ in 0..depth {
        out.push(' ');
    }
}

fn format_indented(value: &Value, depth: usize, out: &mut String) {
    match value {
        Value::Arr(items) if !items.is_empty() => {
            out.push_str("[\n");
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push_str(",\n");
                }
                push_indent(depth + 1, out);
                format_indented(item, depth + 1, out);
            }
            out.push('\n');
            push_indent(depth, out);
            out.push(']');
        }
        Value::Obj(members) if !members.is_empty() => {
            out.push_str("{\n");
            for (i, (key, val)) in members.iter().enumerate() {
                if i > 0 {
                    out.push_str(",\n");
                }
                push_indent(depth + 1, out);
                out.push_str(&Value::Str(key.clone()).write());
                out.push_str(": ");
                format_indented(val, depth + 1, out);
            }
            out.push('\n');
            push_indent(depth, out);
            out.push('}');
        }
        other => out.push_str(&other.write()),
    }
}
