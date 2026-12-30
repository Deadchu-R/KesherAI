//! The folder watcher of folder routines, by looking (the app uses `fs.watch`): every look compares names, times and
//! sizes under the folder. No new library. Links are not followed, and a very large folder is looked at only up to
//! [`MAX_ENTRIES`].

#![allow(dead_code)]

use std::collections::HashMap;
use std::path::Path;
use std::time::UNIX_EPOCH;

/// The most entries one look reads.
const MAX_ENTRIES: usize = 20_000;
/// The folder is quiet this long before its routine runs, as in the app.
pub(super) const SETTLE_MS: f64 = 20_000.0;

type Snapshot = HashMap<String, (u128, u64)>;

/// The names (relative, `/` between folders) with when and how big. `None` when the folder cannot be read.
fn snapshot(root: &Path) -> Option<Snapshot> {
    let mut seen = Snapshot::new();
    let mut folders = vec![(root.to_path_buf(), String::new())];
    let mut first = true;
    while let Some((folder, prefix)) = folders.pop() {
        let entries = std::fs::read_dir(&folder);
        if first && entries.is_err() {
            return None;
        }
        first = false;
        for entry in entries.into_iter().flatten().flatten() {
            if seen.len() >= MAX_ENTRIES {
                return Some(seen);
            }
            // `metadata` of an entry does not follow a link.
            let Ok(meta) = entry.metadata() else { continue };
            let name = format!("{prefix}{}", entry.file_name().to_string_lossy());
            let at = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
            if meta.is_dir() {
                folders.push((entry.path(), format!("{name}/")));
                seen.insert(name, (0, 0));
            } else {
                seen.insert(name, (at, meta.len()));
            }
        }
    }
    Some(seen)
}

/// One watched folder.
pub(super) struct FolderWatch {
    path: String,
    /// `None` until the folder could be read: its content then is the starting point, not a change.
    last: Option<Snapshot>,
}

impl FolderWatch {
    pub(super) fn new(path: &str) -> FolderWatch {
        FolderWatch { path: path.to_string(), last: snapshot(Path::new(path)) }
    }

    pub(super) fn path(&self) -> &str {
        &self.path
    }

    /// The names that appeared, changed or went since the last look, sorted.
    pub(super) fn changes(&mut self) -> Vec<String> {
        let Some(now) = snapshot(Path::new(&self.path)) else { return Vec::new() };
        let Some(before) = self.last.replace(now) else { return Vec::new() };
        let now = self.last.as_ref().expect("just set");
        let mut names: Vec<String> = now.iter().filter(|(n, v)| before.get(*n) != Some(v)).map(|(n, _)| n.clone()).collect();
        names.extend(before.keys().filter(|n| !now.contains_key(*n)).cloned());
        names.sort();
        names
    }
}

/// No routes.
pub(super) static ROUTES: &[super::Route] = &[];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_look_names_what_appeared_changed_or_went() {
        let dir = std::env::temp_dir().join(format!("kesherd-ua-watch-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("old.txt"), "a").unwrap();
        let mut watch = FolderWatch::new(dir.to_str().unwrap());
        assert!(watch.changes().is_empty(), "what was there is no change");
        std::fs::write(dir.join("old.txt"), "longer").unwrap();
        std::fs::write(dir.join("sub").join("new.txt"), "b").unwrap();
        assert_eq!(watch.changes(), ["old.txt", "sub/new.txt"]);
        std::fs::remove_file(dir.join("old.txt")).unwrap();
        assert_eq!(watch.changes(), ["old.txt"]);
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(watch.changes().is_empty(), "a folder that is gone says nothing");
    }
}
