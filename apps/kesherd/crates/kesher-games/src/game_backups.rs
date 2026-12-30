//! Pruning of the old-text backups the Source view writes before each save (`game-backups/<engine>/`), as
//! packages/core/src/game-backups.ts does (R214, GE-05). Nothing calls it yet: the switch [`GameBackupsSwitch`] is off.
//!
//! The folder is read and files are removed through [`BackupStore`], so a test uses a fake on a made-up folder.

use std::path::{Path, PathBuf};

/// Backups older than this many days are removed.
pub const BACKUP_DAYS: u64 = 30;
/// All backups together are kept under this size (the oldest go first).
pub const BACKUP_MAX_BYTES: u64 = 500 * 1024 * 1024;

/// One backup file.
#[derive(Debug, Clone, PartialEq)]
pub struct BackupFile {
    /// Where it is.
    pub path: PathBuf,
    /// Its size in bytes.
    pub size: u64,
    /// Its modified time, in milliseconds since 1970.
    pub time: f64,
}

/// Where the backups are kept: listing them and removing one.
pub trait BackupStore {
    /// The files one level below each engine folder of `root`; a missing or unreadable folder gives none.
    fn files(&self, root: &Path) -> Vec<BackupFile>;
    /// Removes one file; `false` when it could not be (it is left for the next time). A file already gone is removed.
    fn remove(&self, path: &Path) -> bool;
}

/// The limits of one pruning; `None` is the default above.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct PruneLimits {
    /// Age limit in days.
    pub days: Option<f64>,
    /// Total size limit.
    pub max_bytes: Option<u64>,
}

/// Removes the backups older than the age limit, then the oldest until the total fits. Never fails.
///
/// `now` is the clock in milliseconds since 1970. Returns how many files were removed.
pub fn prune_game_backups(store: &dyn BackupStore, root: &Path, limits: PruneLimits, now: f64) -> usize {
    let cutoff = now - limits.days.unwrap_or(BACKUP_DAYS as f64) * 86_400_000.0;
    let max = limits.max_bytes.unwrap_or(BACKUP_MAX_BYTES);
    let mut files = store.files(root);
    files.sort_by(|a, b| a.time.total_cmp(&b.time));
    let mut total: u64 = files.iter().map(|f| f.size).sum();
    let mut removed = 0;
    for f in &files {
        if f.time >= cutoff && total <= max {
            break;
        }
        if store.remove(&f.path) {
            total = total.saturating_sub(f.size);
            removed += 1;
        }
    }
    removed
}

/// The backups on disk.
#[derive(Debug, Clone, Copy, Default)]
pub struct DiskBackups;

impl BackupStore for DiskBackups {
    fn files(&self, root: &Path) -> Vec<BackupFile> {
        let mut out = Vec::new();
        let Ok(engines) = std::fs::read_dir(root) else { return out };
        for engine in engines.flatten() {
            let Ok(names) = std::fs::read_dir(engine.path()) else { continue };
            for name in names.flatten() {
                let Ok(meta) = std::fs::metadata(name.path()) else { continue };
                if !meta.is_file() {
                    continue;
                }
                let time = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or(0.0, |d| d.as_secs_f64() * 1000.0);
                out.push(BackupFile { path: name.path(), size: meta.len(), time });
            }
        }
        out
    }

    fn remove(&self, path: &Path) -> bool {
        match std::fs::remove_file(path) {
            Ok(()) => true,
            Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        }
    }
}

/// The switch of this part: the app prunes its own backups unless it is on. Off by default.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct GameBackupsSwitch(bool);

impl GameBackupsSwitch {
    /// The switch as a setting says it (`"rust"` is on; anything else, or none, is off).
    pub fn from_setting(value: Option<&str>) -> Self {
        Self(value == Some("rust"))
    }

    /// Whether kesherd prunes the backups.
    pub fn is_on(self) -> bool {
        self.0
    }

    /// Prunes through `store` when on; `None` when off (the app's own path runs).
    pub fn prune(self, store: &dyn BackupStore, root: &Path, limits: PruneLimits, now: f64) -> Option<usize> {
        self.0.then(|| prune_game_backups(store, root, limits, now))
    }
}
