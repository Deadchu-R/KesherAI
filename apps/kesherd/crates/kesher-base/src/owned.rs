//! A file kesherd shares ownership of with the app (docs/KESHERD.md, "D2"): the app writes it when kesherd does not, so
//! both take `<file>.lock` (packages/core/src/store-lock.ts) around read, change and write. A lock left by a crash is
//! removed by the app only, never here: with one remover two waiters cannot remove each other's fresh lock.

use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use crate::json::{as_javascript, Value};

/// How long to wait for the other writer.
const WAIT: Duration = Duration::from_secs(3);
/// A holder slower than this does not write: the app may take its lock for a crashed one's (at 30 s).
const HELD_MAX: Duration = Duration::from_secs(10);

/// Windows: a reader or a virus scanner holding the file makes a call fail for a moment; try again.
pub fn patiently<T>(mut call: impl FnMut() -> std::io::Result<T>) -> std::io::Result<T> {
    let mut tries = 0;
    loop {
        match call() {
            Err(e) if tries < 8 && matches!(e.kind(), ErrorKind::PermissionDenied | ErrorKind::ResourceBusy) => {
                tries += 1;
                thread::sleep(Duration::from_millis(25 * tries));
            }
            done => return done,
        }
    }
}

/// The lock of one file; released when dropped.
#[derive(Debug)]
pub struct FileLock {
    file: PathBuf,
    lock: PathBuf,
    since: Instant,
}

fn beside(file: &Path, suffix: &str) -> PathBuf {
    let mut name = file.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

impl FileLock {
    /// Takes the lock of `file`, waiting up to 3 s; `None` when another writer keeps it or it cannot be made.
    pub fn take(file: &Path) -> Option<FileLock> {
        Self::take_within(file, WAIT)
    }

    fn take_within(file: &Path, wait: Duration) -> Option<FileLock> {
        let lock = beside(file, ".lock");
        let start = Instant::now();
        loop {
            match OpenOptions::new().write(true).create_new(true).open(&lock) {
                Ok(_) => return Some(FileLock { file: file.to_path_buf(), lock, since: Instant::now() }),
                // Windows answers "denied" for a lock that is being removed right now.
                Err(e) if matches!(e.kind(), ErrorKind::AlreadyExists | ErrorKind::PermissionDenied) && start.elapsed() < wait => {
                    thread::sleep(Duration::from_millis(5));
                }
                Err(_) => return None,
            }
        }
    }

    /// The file's JSON as it is under the lock: `Some(None)` when there is no file, and `Some(Some(Null))` for a file
    /// that is not JSON (the app's stores take that for empty). `None` when the app must do the work: a link, a file
    /// that cannot be read or is bigger than `max`, or content JavaScript would write back otherwise.
    pub fn read_json(&self, max: u64) -> Option<Option<Value>> {
        match fs::symlink_metadata(&self.file) {
            Err(e) if e.kind() == ErrorKind::NotFound => Some(None),
            Ok(meta) if meta.is_file() && meta.len() <= max => {
                let text = String::from_utf8(patiently(|| fs::read(&self.file)).ok()?).ok()?;
                let value = Value::parse(&text).unwrap_or(Value::Null);
                as_javascript(&value).then_some(Some(value))
            }
            _ => None,
        }
    }

    /// Replaces the file: a synced temporary file beside it, renamed over, so a crash leaves the old or the new one.
    /// On an error the file is as it was.
    pub fn replace(&self, bytes: &[u8]) -> std::io::Result<()> {
        self.replace_as(bytes, false)
    }

    /// [`replace`](Self::replace); a `private` file is readable by its user only (no effect on Windows).
    pub fn replace_as(&self, bytes: &[u8], private: bool) -> std::io::Result<()> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let tmp = beside(&self.file, &format!(".{}-k{}.tmp", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        if private {
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        }
        #[cfg(not(unix))]
        let _ = private;
        let written = options
            .open(&tmp)
            .and_then(|mut f| f.write_all(bytes).and_then(|()| f.sync_all()))
            .and_then(|()| if self.since.elapsed() < HELD_MAX { Ok(()) } else { Err(std::io::Error::from(ErrorKind::TimedOut)) })
            .and_then(|()| patiently(|| fs::rename(&tmp, &self.file)));
        if written.is_err() {
            let _ = fs::remove_file(&tmp);
        }
        written
    }
}

impl Drop for FileLock {
    fn drop(&mut self) {
        // After 30 s the lock may be another writer's by now.
        if self.since.elapsed() < Duration::from_secs(30) {
            let _ = patiently(|| fs::remove_file(&self.lock));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_holder_at_a_time_and_a_left_lock_is_not_removed() {
        let dir = std::env::temp_dir().join(format!("kesherd-owned-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.json");
        let first = FileLock::take(&file).unwrap();
        assert!(FileLock::take_within(&file, Duration::from_millis(30)).is_none());
        first.replace(b"[1]").unwrap();
        drop(first);
        assert_eq!(fs::read(&file).unwrap(), b"[1]");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1, "no lock or temporary file left");
        fs::write(dir.join("a.json.lock"), b"").unwrap();
        assert!(FileLock::take_within(&file, Duration::from_millis(30)).is_none());
        assert!(dir.join("a.json.lock").exists());
        fs::remove_dir_all(&dir).unwrap();
    }
}
