//! The temporary items KesherAI's agents left behind (`findLeftovers` of packages/core/src/retention.ts): change them
//! together. Looked at, never removed here: the app's janitor deletes them.

use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// An item written to within this long is still in use.
const QUIET_MS: u128 = 10 * 60_000;

/// The newest write (ms) and the bytes of an item. Links are not followed.
fn walk(path: &Path, newest: &mut u128, bytes: &mut u64) {
    let Ok(meta) = fs::symlink_metadata(path) else { return };
    if meta.file_type().is_symlink() {
        return;
    }
    let at = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis());
    *newest = (*newest).max(at);
    if meta.is_file() {
        *bytes += meta.len();
    } else if meta.is_dir() {
        for entry in fs::read_dir(path).into_iter().flatten().flatten() {
            walk(&entry.path(), newest, bytes);
        }
    }
}

/// The check's note on what KesherAI left in the system's temporary folder; `None` when there is nothing.
pub(super) fn leftovers_note(temp: &Path, now: SystemTime) -> Option<String> {
    let now = now.duration_since(UNIX_EPOCH).ok()?.as_millis();
    let (mut names, mut bytes) = (Vec::new(), 0u64);
    for entry in fs::read_dir(temp).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let lower = name.to_ascii_lowercase();
        if !lower.starts_with("kesher-") || name.starts_with("kesher-test-") || entry.file_type().is_ok_and(|t| t.is_symlink()) {
            continue;
        }
        let (mut newest, mut size) = (0, 0);
        walk(&entry.path(), &mut newest, &mut size);
        if now.saturating_sub(newest) >= QUIET_MS {
            names.push(name);
            bytes += size;
        }
    }
    if names.is_empty() {
        return None;
    }
    names.sort();
    let megabytes = (bytes as f64 / 1_048_576.0).round();
    Some(format!("{} temp item(s) left over ({megabytes} MB): {}; the janitor deletes them", names.len(), names.iter().take(4).cloned().collect::<Vec<_>>().join(", ")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn only_quiet_items_of_kesher_are_named() {
        let dir = std::env::temp_dir().join(format!("kesher-test-leftovers-{}", std::process::id()));
        fs::create_dir_all(dir.join("kesher-run-1")).unwrap();
        for name in ["kesher-run-1/a", "kesher-test-x", "other"] {
            fs::write(dir.join(name), "x").unwrap();
        }
        let now = SystemTime::now();
        assert_eq!(leftovers_note(&dir, now), None);
        let note = leftovers_note(&dir, now + Duration::from_secs(11 * 60));
        assert_eq!(note.as_deref(), Some("1 temp item(s) left over (0 MB): kesher-run-1; the janitor deletes them"));
        fs::remove_dir_all(&dir).unwrap();
    }
}
