//! Age and size retention for the Source view's per-engine backups.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const BACKUP_DAYS: u32 = 30;
pub const BACKUP_MAX_BYTES: u32 = 500 * 1024 * 1024;

#[derive(Debug, Default)]
pub struct PruneOptions {
    pub days: Option<f64>,
    pub max_bytes: Option<f64>,
    /// Unix timestamp in milliseconds. Defaults to the current time.
    pub now: Option<f64>,
}

struct Backup {
    path: PathBuf,
    size: f64,
    time: f64,
}

/// Prunes regular-file backups in the root's immediate subdirectories.
/// Returns the number removed, skipping entries that cannot be read or removed.
pub fn prune_game_backups(root: &Path, options: PruneOptions) -> usize {
    let now = options
        .now
        .unwrap_or_else(|| timestamp_ms(SystemTime::now()).floor());
    let cutoff = now - options.days.unwrap_or(f64::from(BACKUP_DAYS)) * 86_400_000.0;
    let max_bytes = options.max_bytes.unwrap_or(f64::from(BACKUP_MAX_BYTES));
    let mut files = Vec::new();
    for engine in read_paths(root) {
        for path in read_paths(&engine) {
            let Ok(metadata) = fs::metadata(&path) else {
                continue;
            };
            if !metadata.is_file() {
                continue;
            }
            let Ok(modified) = metadata.modified() else {
                continue;
            };
            files.push(Backup {
                path,
                size: metadata.len() as f64,
                time: timestamp_ms(modified),
            });
        }
    }
    // Keep the directory enumeration order for equal mtimes, as JS sort does.
    files.sort_by(|a, b| a.time.total_cmp(&b.time));
    let mut total = files.iter().map(|file| file.size).sum::<f64>();
    let mut removed = 0;
    for file in files {
        if file.time >= cutoff && total <= max_bytes {
            break;
        }
        let result = fs::remove_file(file.path);
        if result.is_ok() || result.is_err_and(|err| err.kind() == ErrorKind::NotFound) {
            total -= file.size;
            removed += 1;
        }
    }
    removed
}

fn read_paths(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let Ok(mut paths) = entries
        .map(|entry| entry.map(|entry| entry.path()))
        .collect::<std::io::Result<Vec<_>>>()
    else {
        return Vec::new();
    };
    // Node's readdir enumerates names in byte order before the stable mtime sort.
    paths.sort_by(|a, b| a.file_name().cmp(&b.file_name()));
    paths
}

fn timestamp_ms(time: SystemTime) -> f64 {
    match time.duration_since(UNIX_EPOCH) {
        Ok(duration) => duration.as_secs() as f64 * 1000.0
            + f64::from(duration.subsec_nanos()) / 1_000_000.0,
        Err(error) => -error.duration().as_secs_f64() * 1000.0,
    }
}
