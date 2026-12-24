//! K50: the canvas store file, owned by kesherd when it answers (docs/KESHERD.md, D2).
//! One lock per file (`<file>.lock`, shared with the app), atomic replace, a damaged
//! file copied aside before it is overwritten. When kesherd declines, the app writes
//! the same file itself, so the owner's data is never lost or changed by a move.

use std::fs;
use std::path::Path;

use serde_json::Value;

use super::store_file::FileLock;

/// The canvas store file name, as the app writes it.
pub const CANVAS_FILE: &str = "canvas.json";

/// Writes `bytes` to `file` under the shared lock; `false` when another writer holds it
/// or the file cannot be made, so the app keeps its own write.
pub fn write_file(file: &Path, bytes: &[u8]) -> bool {
    let Some(lock) = FileLock::take(file) else {
        return false;
    };
    if let Ok(old) = fs::read(file) {
        if serde_json::from_slice::<Value>(&old).is_err() {
            let _ = fs::write(beside(file, ".damaged"), &old);
        }
    }
    lock.replace(bytes).is_ok()
}

fn beside(file: &Path, suffix: &str) -> std::path::PathBuf {
    let mut name = file.as_os_str().to_owned();
    name.push(suffix);
    std::path::PathBuf::from(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identity_write_round_trips_and_keeps_a_damaged_copy() {
        let dir = std::env::temp_dir().join(format!("kesherd-canvas-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join(CANVAS_FILE);
        assert!(write_file(&file, br#"{"shapes":[]}"#));
        assert_eq!(fs::read(&file).unwrap(), br#"{"shapes":[]}"#);
        fs::write(&file, b"not json").unwrap();
        assert!(write_file(&file, br#"{"shapes":[{"id":"a"}]}"#));
        assert_eq!(fs::read(dir.join("canvas.json.damaged")).unwrap(), b"not json");
        assert_eq!(fs::read(&file).unwrap(), br#"{"shapes":[{"id":"a"}]}"#);
        fs::remove_dir_all(&dir).unwrap();
    }
}
