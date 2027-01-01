//! The file half of `TimerStorage` (`chat_timers.rs`), over real files: `timers.json` and
//! `scheduled-runs.json` in one folder, as `packages/core/src/chat-timers.ts` keeps them.
//!
//! `timers.json` is written with `JSON.stringify(list, null, 1)` (one space of indent, no trailing newline);
//! `scheduled-runs.json` is written compact (`JSON.stringify(runs)`). A read of a missing file is `None`;
//! a broken one is `None` too, so `ChatTimers::start` keeps its empty list, as the TypeScript's
//! `readFile(...).catch(() => undefined)` does. A write goes to a new file beside the old one and is
//! renamed over it, so a failed write leaves the old file whole.
//!
//! Library only: nothing calls it yet. The folder comes from the constructor; no environment or home
//! is read.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::chat_timers::{TimerFile, TimerStorage};
use crate::json::Value;

const TIMERS_FILE: &str = "timers.json";
const RUNS_FILE: &str = "scheduled-runs.json";

/// `TimerStorage` over two files in one folder.
pub struct DiskTimerStorage {
    dir: PathBuf,
}

impl DiskTimerStorage {
    /// A storage whose files live in `dir` (`timers.json` and `scheduled-runs.json`).
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into() }
    }

    fn file(&self, file: TimerFile) -> PathBuf {
        self.dir.join(match file {
            TimerFile::Timers => TIMERS_FILE,
            TimerFile::ScheduledRuns => RUNS_FILE,
        })
    }
}

impl TimerStorage for DiskTimerStorage {
    fn read(&mut self, file: TimerFile) -> Option<Value> {
        let text = fs::read_to_string(self.file(file)).ok()?;
        Value::parse(&text)
    }

    fn write(&mut self, file: TimerFile, records: &[Value]) {
        let value = Value::Arr(records.to_vec());
        let text = match file {
            TimerFile::Timers => {
                let mut out = String::new();
                indented(&value, 0, &mut out);
                out
            }
            TimerFile::ScheduledRuns => value.write(),
        };
        let _ = write_atomic(&self.file(file), text.as_bytes());
    }
}

/// `JSON.stringify(value, null, 1)`: one space of indent, no trailing newline.
fn indented(value: &Value, depth: usize, out: &mut String) {
    let (open, close, items): (char, char, Vec<(Option<&String>, &Value)>) = match value {
        Value::Arr(items) if !items.is_empty() => ('[', ']', items.iter().map(|v| (None, v)).collect()),
        Value::Obj(members) if !members.is_empty() => {
            ('{', '}', members.iter().map(|(k, v)| (Some(k), v)).collect())
        }
        other => return out.push_str(&other.write()),
    };
    out.push(open);
    for (i, (key, item)) in items.into_iter().enumerate() {
        out.push_str(if i > 0 { ",\n" } else { "\n" });
        out.push_str(&" ".repeat(depth + 1));
        if let Some(key) = key {
            out.push_str(&Value::text(key.as_str()).write());
            out.push_str(": ");
        }
        indented(item, depth + 1, out);
    }
    out.push('\n');
    out.push_str(&" ".repeat(depth));
    out.push(close);
}

/// Writes `bytes` to a new file beside `file` and renames it over `file`, so a failed write leaves
/// the old file whole. The folder must exist.
fn write_atomic(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let mut name = file.as_os_str().to_owned();
    name.push(format!(".{}-{}.tmp", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    let tmp = PathBuf::from(name);
    let _ = fs::remove_file(&tmp);
    let result = fs::File::create_new(&tmp)
        .and_then(|mut f| f.write_all(bytes).and_then(|()| f.sync_all()))
        .and_then(|()| fs::rename(&tmp, file));
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}
