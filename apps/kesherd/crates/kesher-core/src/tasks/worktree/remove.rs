//! Removes a folder tree for good, as packages/core/src/remove-folder.ts: change them together. A link or junction is
//! removed itself and never entered; a busy file does not stop the rest; `.git`, `.gitignore` and a Rust cache tag at
//! the top go last; one removal at a time with rests; after drive errors all removals stop for a while. Unlike the app
//! it cannot give up on a call that never returns: a call that took too long stops the removals once it has ended.

use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::{name_of, Folders};

/// Waits between tries of one busy file or folder (milliseconds).
const RETRY_MS: [u64; 3] = [100, 400, 1200];
/// Kept until everything else at the top is gone.
const LAST: [&str; 3] = [".git", ".gitignore", "CACHEDIR.TAG"];
/// Files and folders removed between two rests.
const BATCH: u64 = 200;
const BATCH_PAUSE: Duration = Duration::from_millis(100);
const FOLDER_PAUSE: Duration = Duration::from_millis(500);
const SLOW_CALL: Duration = Duration::from_secs(60);
const COOLDOWN: Duration = Duration::from_secs(30 * 60);
/// Written next to a task folder while it is being removed, so a removal cut off is finished by a later sweep.
pub(crate) const DELETING: &str = ".deleting";

static TURN: Mutex<()> = Mutex::new(());
static STOPPED: Mutex<Option<(Instant, String)>> = Mutex::new(None);

/// Why removals are stopped now, after drive trouble; `None` when they may run.
pub fn drive_stopped() -> Option<String> {
    let stopped = STOPPED.lock().unwrap_or_else(|e| e.into_inner());
    stopped.as_ref().filter(|(until, _)| Instant::now() < *until).map(|(_, why)| why.clone())
}

fn stop_removals(why: String) {
    let text = format!("removals are stopped after drive trouble ({why}); a later sweep tries again");
    *STOPPED.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now() + COOLDOWN, text));
}

fn drive_error(e: &io::Error) -> bool {
    // EIO, ENXIO, ENODEV, EROFS, ETIMEDOUT; on Windows: not ready, write protected, CRC, timeout, I/O device, gone.
    let codes: &[i32] = if cfg!(windows) { &[19, 21, 23, 121, 1117, 1167] } else { &[5, 6, 19, 30, 110] };
    e.raw_os_error().is_some_and(|c| codes.contains(&c))
}

fn busy(e: &io::Error) -> bool {
    matches!(e.kind(), ErrorKind::PermissionDenied | ErrorKind::DirectoryNotEmpty | ErrorKind::ResourceBusy)
}

#[derive(Default)]
struct Wipe {
    errors: Vec<String>,
    removed: u64,
}

impl Wipe {
    fn watched<T>(&mut self, path: &Path, job: impl FnOnce() -> io::Result<T>) -> io::Result<T> {
        if let Some(why) = drive_stopped() {
            return Err(io::Error::other(why));
        }
        let started = Instant::now();
        let done = job();
        match &done {
            Err(e) if drive_error(e) => stop_removals(format!("{e}: {}", path.display())),
            _ if started.elapsed() > SLOW_CALL => stop_removals(format!("no answer for {}", path.display())),
            _ => {}
        }
        done
    }

    /// One unlink or rmdir, tried again while busy; a missing target is done. `writable`: a real file, whose
    /// read-only mark may be cleared.
    fn take(&mut self, path: &Path, writable: bool, retry: bool, job: impl Fn() -> io::Result<()>) {
        for attempt in 0.. {
            match self.watched(path, &job) {
                Ok(()) => {
                    self.removed += 1;
                    if self.removed.is_multiple_of(BATCH) {
                        std::thread::sleep(BATCH_PAUSE);
                    }
                    return;
                }
                Err(e) if e.kind() == ErrorKind::NotFound => return,
                Err(e) => match RETRY_MS.get(attempt).filter(|_| retry && busy(&e)) {
                    Some(ms) => {
                        if writable {
                            make_writable(path);
                        }
                        std::thread::sleep(Duration::from_millis(*ms));
                    }
                    None => return self.errors.push(format!("{e}: {}", path.display())),
                },
            }
        }
    }

    /// Whether a folder is really where its name says (a junction of a kind not reported as a link would not be).
    fn plain(&mut self, path: &Path) -> bool {
        let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else { return false };
        match (fs::canonicalize(path), fs::canonicalize(parent)) {
            (Ok(at), Ok(parent)) => at == parent.join(name) || (cfg!(windows) && at.to_string_lossy().to_lowercase() == parent.join(name).to_string_lossy().to_lowercase()),
            _ => false,
        }
    }

    fn wipe(&mut self, path: &Path, top: bool) {
        let meta = match self.watched(path, || fs::symlink_metadata(path)) {
            Ok(m) => m,
            Err(e) => {
                if e.kind() != ErrorKind::NotFound {
                    self.errors.push(format!("{e}: {}", path.display()));
                }
                return;
            }
        };
        if meta.file_type().is_symlink() {
            // The link itself; a Windows junction that refuses this goes with rmdir, which also leaves its target.
            return self.take(path, false, true, || {
                fs::remove_file(path).or_else(|e| if e.kind() == ErrorKind::NotFound || !cfg!(windows) { Err(e) } else { fs::remove_dir(path) })
            });
        }
        if !meta.is_dir() {
            return self.take(path, true, true, || fs::remove_file(path));
        }
        if !self.plain(path) {
            return self.take(path, false, true, || fs::remove_dir(path));
        }
        let entries: Vec<PathBuf> = match self.watched(path, || fs::read_dir(path)?.map(|e| e.map(|e| e.path())).collect()) {
            Ok(list) => list,
            Err(e) => {
                self.errors.push(format!("{e}: {}", path.display()));
                Vec::new()
            }
        };
        let before = self.errors.len();
        let (later, first): (Vec<_>, Vec<_>) = entries.into_iter().partition(|e| top && LAST.contains(&name_of(e).as_str()));
        for entry in first {
            self.wipe(&entry, false);
        }
        if self.errors.len() == before {
            for entry in later {
                self.wipe(&entry, false);
            }
        }
        // With a failure below, the folder cannot go: no waiting for it.
        let retry = self.errors.len() == before;
        self.take(path, false, retry, || fs::remove_dir(path));
    }
}

// Only ever a real file (never through a link), about to be deleted.
#[allow(clippy::permissions_set_readonly_false)]
fn make_writable(path: &Path) {
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.is_file() {
            let mut mode = meta.permissions();
            mode.set_readonly(false);
            let _ = fs::set_permissions(path, mode);
        }
    }
}

/// Removes a file, a link or a tree. Private: every caller passes [`Folders::deletable`] first.
fn remove_tree(path: &Path) -> Result<(), String> {
    let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(why) = drive_stopped() {
        return Err(why);
    }
    let mut wipe = Wipe::default();
    wipe.wipe(path, true);
    std::thread::sleep(FOLDER_PAUSE);
    if let Some(why) = drive_stopped() {
        return Err(why);
    }
    if fs::symlink_metadata(path).is_err_and(|e| e.kind() == ErrorKind::NotFound) {
        return Ok(());
    }
    Err(match wipe.errors.as_slice() {
        [] => "still there".to_string(),
        [one] => one.clone(),
        [one, rest @ ..] => format!("{one} (and {} more)", rest.len()),
    })
}

/// A folder's identity, to tell it from a later one of the same name; 0 where the system gives none.
pub(crate) fn identity(meta: &fs::Metadata) -> u64 {
    #[cfg(unix)]
    return std::os::unix::fs::MetadataExt::ino(meta);
    #[cfg(not(unix))]
    {
        let _ = meta;
        0
    }
}

/// Milliseconds since 1970 of a file time.
pub(crate) fn millis(time: io::Result<SystemTime>) -> Option<u64> {
    time.ok()?.duration_since(UNIX_EPOCH).ok().map(|d| d.as_millis() as u64)
}

impl Folders<'_> {
    /// Removes a folder of the repository's worktrees folders; nothing else ([`Folders::deletable`]).
    pub fn remove_folder(&self, repo: &Path, path: &Path) -> Result<(), String> {
        self.deletable(repo, path)?;
        remove_tree(path)
    }

    /// [`Folders::remove_folder`] for a whole task folder decided to go: a note next to it says so until it is gone.
    pub(crate) fn remove_task_folder(&self, repo: &Path, path: &Path, force: bool) -> Result<(), String> {
        let Ok(meta) = fs::symlink_metadata(path) else { return Ok(()) };
        self.deletable(repo, path)?;
        let note = note_of(path);
        let at = millis(Ok(SystemTime::now())).unwrap_or(0);
        // A link left at the note's name is not written through.
        if !fs::symlink_metadata(&note).is_ok_and(|m| !m.is_file()) {
            let _ = fs::write(&note, format!("{{\"ino\":{},\"at\":{at},\"force\":{force}}}", identity(&meta)));
        }
        remove_tree(path)?;
        let _ = fs::remove_file(note);
        Ok(())
    }
}

/// The note next to a folder being removed.
pub(crate) fn note_of(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(DELETING);
    PathBuf::from(name)
}
