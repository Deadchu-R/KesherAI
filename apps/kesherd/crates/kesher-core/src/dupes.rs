//! The run `dupes` (design D5, K80): PC Health's duplicate search in folders the person chose, as `findDuplicates` of
//! packages/core/src/disk-dupes.ts does it: same size, then same first and last 4 KB, then the same SHA-256. It only
//! reads; links are not followed; nothing is deleted or written.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Instant, UNIX_EPOCH};

use crate::agent::tools_write::Sha256;
use crate::disk_index::{full_path, is_link};
use crate::json::Value;
use crate::runs::{Control, Progress};
use crate::websocket::sha1;

/// The app's quarantine folder (disk-rules.ts): removed items, not copies the person keeps.
const QUARANTINE_DIR: &str = ".kesher_trash";
/// Bytes read from each end in step 2.
const EDGE_BYTES: u64 = 4096;
/// The most folders of one search.
const MAX_FOLDERS: usize = 10;
/// The most groups of one answer.
const MAX_GROUPS: usize = 300;

/// What a search ignores and where it stops with a partial result.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Smaller files are ignored.
    pub min_bytes: u64,
    /// The most files listed.
    pub files: u64,
    /// Its time limit in seconds.
    pub secs: u64,
}

/// The app's own limits: files of 1 MB and more, 300,000 files, 10 minutes.
pub const LIMITS: Limits = Limits { min_bytes: 1 << 20, files: 300_000, secs: 10 * 60 };

/// Exactly `{"kind", "folders"}`: 1 to 10 full paths of folders, none a drive's root. Repeats are dropped.
pub fn parse(body: &Value) -> Result<Vec<PathBuf>, &'static str> {
    const BAD: &str = "folders is 1 to 10 full paths of folders, not a drive's root";
    match body {
        Value::Obj(keys) if keys.iter().all(|(k, _)| k == "kind" || k == "folders") => {}
        _ => return Err("dupes takes only folders"),
    }
    let Some(Value::Arr(items)) = body.get("folders") else { return Err(BAD) };
    if items.is_empty() || items.len() > MAX_FOLDERS {
        return Err(BAD);
    }
    let mut out: Vec<PathBuf> = Vec::new();
    for item in items {
        let folder = item.as_str().and_then(full_path).filter(|p| p.parent().is_some() && p.is_dir()).ok_or(BAD)?;
        if !out.contains(&folder) {
            out.push(folder);
        }
    }
    Ok(out)
}

struct Seen {
    path: PathBuf,
    size: u64,
    /// Modified, in whole milliseconds since 1970.
    modified: f64,
}

/// What tells two names of one file apart from two files: device and inode. `None` when the system says no number.
#[cfg(unix)]
fn identity(_path: &Path, meta: &fs::Metadata) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    (meta.ino() != 0).then(|| (meta.dev(), meta.ino()))
}

/// The volume and file number, as Node's `dev` and `ino`.
#[cfg(windows)]
fn identity(path: &Path, _meta: &fs::Metadata) -> Option<(u64, u64)> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::{AsRawHandle, RawHandle};
    #[link(name = "kernel32")]
    extern "system" {
        // BY_HANDLE_FILE_INFORMATION is 13 DWORDs: the volume is the 8th, the file number the last two.
        fn GetFileInformationByHandle(file: RawHandle, info: *mut [u32; 13]) -> i32;
    }
    // No access asked for: only the file's facts are read.
    let file = fs::OpenOptions::new().access_mode(0).open(path).ok()?;
    let mut info = [0u32; 13];
    // SAFETY: the handle is open for the call, and `info` has the size the function writes.
    let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } != 0;
    let number = (u64::from(info[11]) << 32) | u64::from(info[12]);
    (ok && number != 0).then(|| (u64::from(info[7]), number))
}

/// The hash of the first and last [`EDGE_BYTES`]; `None` when the file cannot be read.
fn edges(path: &Path, size: u64) -> Option<[u8; 20]> {
    let n = EDGE_BYTES.min(size) as usize;
    let mut file = File::open(path).ok()?;
    let mut both = vec![0; n * 2];
    let (first, last) = both.split_at_mut(n);
    // A file that shrank meanwhile leaves zeros, as in the app.
    let _ = file.read_exact(first);
    file.seek(SeekFrom::Start(size.saturating_sub(n as u64))).ok()?;
    let _ = file.read_exact(last);
    Some(sha1(&both))
}

/// SHA-256 of a whole file; `None` when it cannot be read or the run is cancelled.
fn full_hash(path: &Path, control: &Control) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let mut hash = Sha256::new();
    let mut part = vec![0; 1 << 20];
    loop {
        if control.cancelled() {
            return None;
        }
        match file.read(&mut part) {
            Ok(0) => return Some(hash.hex()),
            Ok(n) => hash.update(&part[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => return None,
        }
    }
}

/// The groups of two or more items with one key, in the order their first items came.
fn groups_of<K: std::hash::Hash + Eq>(items: impl IntoIterator<Item = usize>, key: impl Fn(usize) -> Option<K>) -> Vec<Vec<usize>> {
    let mut at: HashMap<K, usize> = HashMap::new();
    let mut groups: Vec<Vec<usize>> = Vec::new();
    for item in items {
        let Some(key) = key(item) else { continue };
        let group = *at.entry(key).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[group].push(item);
    }
    groups.retain(|g| g.len() > 1);
    groups
}

fn number(n: u64) -> Value {
    Value::number(n as f64)
}

/// The search's result, without `at` and `folders` (the app's own); `None` when cancelled, or for a duplicate whose
/// path is not UTF-8.
pub fn scan(folders: &[PathBuf], limits: Limits, control: &Control) -> Option<Value> {
    let started = Instant::now();
    let late = || started.elapsed().as_secs() >= limits.secs;
    let progress = |step, done: u64, total: u64| control.progress(Progress { folders: done, bytes: total, step });
    let mut partial = false;
    let mut listed = 0;
    // One entry per real file: the first path seen of hard links.
    let mut seen: Vec<Seen> = Vec::new();
    let mut real = std::collections::HashSet::new();
    let mut stack = folders.to_vec();
    while let Some(dir) = stack.pop() {
        if control.cancelled() {
            return None;
        }
        if late() || listed >= limits.files {
            partial = true;
            break;
        }
        let Some(mut list) = fs::read_dir(&dir).ok().and_then(|d| d.collect::<Result<Vec<_>, _>>().ok()) else { continue };
        #[cfg(not(windows))]
        list.sort_by_key(fs::DirEntry::file_name);
        for entry in list.drain(..) {
            if is_link(&entry) {
                continue;
            }
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                if entry.file_name().to_string_lossy().to_lowercase() != QUARANTINE_DIR {
                    stack.push(entry.path());
                }
            } else if kind.is_file() {
                listed += 1;
                let Ok(meta) = entry.metadata() else { continue };
                if meta.len() < limits.min_bytes {
                    continue;
                }
                let path = entry.path();
                if identity(&path, &meta).is_some_and(|id| !real.insert(id)) {
                    continue;
                }
                let modified = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0.0, |t| t.as_millis() as f64);
                seen.push(Seen { path, size: meta.len(), modified });
            }
        }
        progress("list", listed, 0);
    }
    let same_size: Vec<usize> = groups_of(0..seen.len(), |i| Some(seen[i].size)).concat();
    let mut edge = HashMap::new();
    for (done, &i) in same_size.iter().enumerate() {
        if control.cancelled() {
            return None;
        }
        if late() {
            partial = true;
            break;
        }
        if let Some(hash) = edges(&seen[i].path, seen[i].size) {
            edge.insert(i, (seen[i].size, hash));
        }
        progress("edges", done as u64 + 1, same_size.len() as u64);
    }
    let candidates: Vec<usize> = groups_of(same_size, |i| edge.get(&i).copied()).concat();
    let mut full = HashMap::new();
    for (done, &i) in candidates.iter().enumerate() {
        if late() {
            partial = true;
            break;
        }
        if let Some(hash) = full_hash(&seen[i].path, control) {
            full.insert(i, hash);
        }
        if control.cancelled() {
            return None;
        }
        progress("hash", done as u64 + 1, candidates.len() as u64);
    }
    let mut groups = groups_of(candidates, |i| full.get(&i).map(|hash| (seen[i].size, hash.clone())));
    let wasted = |g: &Vec<usize>| seen[g[0]].size * (g.len() as u64 - 1);
    groups.sort_by_key(|g| std::cmp::Reverse(wasted(g)));
    groups.truncate(MAX_GROUPS);
    let total: u64 = groups.iter().map(wasted).sum();
    let mut out = Vec::new();
    for mut group in groups {
        let (bytes, extra, hash) = (seen[group[0]].size, wasted(&group), full.get(&group[0])?.clone());
        group.sort_by(|&a, &b| seen[a].modified.total_cmp(&seen[b].modified));
        let file = |i: usize| Some(Value::Obj(vec![("path".into(), Value::text(seen[i].path.to_str()?)), ("modified".into(), Value::number(seen[i].modified))]));
        out.push(Value::Obj(vec![
            ("bytes".into(), number(bytes)),
            ("hash".into(), Value::text(hash)),
            ("files".into(), Value::Arr(group.into_iter().map(file).collect::<Option<_>>()?)),
            ("wasted".into(), number(extra)),
        ]));
    }
    Some(Value::Obj(vec![
        ("ms".into(), Value::number(started.elapsed().as_millis() as f64)),
        ("files".into(), number(listed)),
        ("groups".into(), Value::Arr(out)),
        ("wasted".into(), number(total)),
        ("partial".into(), Value::Bool(partial)),
    ]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runs::{Runs, State};
    use std::time::Duration;

    #[test]
    fn only_chosen_folders_are_taken() {
        let dir = std::env::temp_dir();
        let one = Value::text(dir.to_str().unwrap()).write();
        let parsed = |folders: String, more: &str| parse(&Value::parse(&format!(r#"{{"kind":"dupes","folders":{folders}{more}}}"#)).unwrap());
        assert_eq!(parsed(format!("[{one},{one}]"), "").unwrap().len(), 1);
        assert!(parsed(format!("[{one}]"), r#","minBytes":1"#).is_err());
        let root = Value::text(dir.ancestors().last().unwrap().to_str().unwrap()).write();
        for bad in ["[]".to_string(), r#"["tmp"]"#.to_string(), format!("[{root}]"), format!("[{}]", [one.as_str(); 11].join(","))] {
            assert!(parsed(bad.clone(), "").is_err(), "{bad}");
        }
    }

    #[test]
    fn equal_content_is_one_group_and_hard_links_count_once() {
        static TABLE: Runs = Runs::new();
        let dir = std::env::temp_dir().join(format!("kesherd-dupes-{}", std::process::id()));
        fs::create_dir_all(dir.join(".Kesher_Trash")).unwrap();
        for (name, text) in [("a", "same!"), ("b", "same!"), ("c", "other"), (".Kesher_Trash/d", "same!"), ("small", "s")] {
            fs::write(dir.join(name), text).unwrap();
        }
        fs::hard_link(dir.join("a"), dir.join("a2")).unwrap();
        let run = |limits| {
            let folders = vec![dir.clone()];
            let id = TABLE.start("test", move |control| scan(&folders, limits, control)).unwrap();
            let State::Done(result) = TABLE.follow(id, Duration::from_secs(10)).unwrap().state else { panic!("not done") };
            (*result).clone()
        };
        let result = run(Limits { min_bytes: 2, ..LIMITS });
        assert_eq!(result.get("files"), Some(&number(5)));
        assert_eq!(result.get("wasted"), Some(&number(5)));
        let Some(Value::Arr(groups)) = result.get("groups") else { panic!() };
        let Some(Value::Arr(files)) = groups[0].get("files") else { panic!() };
        assert_eq!((groups.len(), files.len()), (1, 2));
        assert_eq!(run(Limits { files: 0, ..LIMITS }).get("partial"), Some(&Value::Bool(true)));
        fs::remove_dir_all(&dir).unwrap();
    }
}
