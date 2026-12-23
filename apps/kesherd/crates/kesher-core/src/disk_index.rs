//! The run `disk-index` (design D5, K80's file part): the whole-drive index of PC Health's disk manager, as
//! `buildIndex` of packages/core/src/disk-index.ts builds it. Reads names, sizes and times, never contents; links
//! (on Windows every reparse point) are not followed.

use std::fs::{self, DirEntry};
use std::path::{Component, Path, PathBuf};
use std::sync::{Condvar, Mutex, PoisonError};
use std::thread;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use crate::json::Value;
use crate::runs::{Control, Progress};

/// Files at least this large are kept by name.
const KEEP_FILE_BYTES: u64 = 16 << 20;
/// Folders at least this large are kept by name.
const KEEP_FOLDER_BYTES: u64 = 8 << 20;
/// The most sub-folders and files kept of one folder.
const MAX_SHOWN: (usize, usize) = (300, 40);
/// Folders read at once.
const WORKERS: usize = 8;

/// Where a scan stops with a partial index.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Its time limit in seconds.
    pub secs: u64,
    /// The most files and folders it sees.
    pub entries: u64,
}

/// The app's own limits: 15 minutes and 6 million entries.
pub const LIMITS: Limits = Limits { secs: 15 * 60, entries: 6_000_000 };

/// The folder of a request: exactly `{"kind", "root"}`, the root a full path of a folder, without `..`.
pub fn parse_root(body: &Value) -> Result<PathBuf, &'static str> {
    const BAD: &str = "root is the full path of a folder";
    match body {
        Value::Obj(keys) if keys.iter().all(|(k, _)| k == "kind" || k == "root") => {}
        _ => return Err("disk-index takes only root"),
    }
    let root = body.get("root").and_then(Value::as_str).ok_or(BAD)?;
    full_path(root).filter(|path| path.is_dir()).ok_or(BAD)
}

/// A request's path: full, without `..` or a NUL.
pub(crate) fn full_path(text: &str) -> Option<PathBuf> {
    let path = Path::new(text);
    let plain = !text.contains('\0') && path.is_absolute() && !path.components().any(|c| c == Component::ParentDir);
    plain.then(|| path.to_path_buf())
}

/// A folder being counted. A folder's sub-folders come after it in the list.
#[derive(Debug, Default)]
struct Build {
    name: String,
    own: u64,
    files: u64,
    kids: Vec<usize>,
    /// The large files: name, bytes, modified time.
    big: Vec<(String, u64, f64)>,
}

#[derive(Debug, Default)]
struct Walk {
    folders: Vec<Build>,
    stack: Vec<(usize, PathBuf)>,
    active: usize,
    seen: u64,
    read: u64,
    bytes: u64,
    partial: bool,
}

/// What one folder holds.
#[derive(Debug, Default)]
struct Listing {
    seen: u64,
    dirs: Vec<String>,
    own: u64,
    files: u64,
    big: Vec<(String, u64, f64)>,
}

#[cfg(windows)]
pub(crate) fn is_link(entry: &DirEntry) -> bool {
    use std::os::windows::fs::MetadataExt;
    // Node takes every reparse point (junctions, cloud placeholders) for a link.
    const REPARSE_POINT: u32 = 0x400;
    entry.metadata().map_or(true, |m| m.file_attributes() & REPARSE_POINT != 0)
}

#[cfg(not(windows))]
pub(crate) fn is_link(entry: &DirEntry) -> bool {
    entry.file_type().map_or(true, |t| t.is_symlink())
}

/// Milliseconds since 1970, rounded as `Math.round` does.
fn millis(time: SystemTime) -> f64 {
    let ms = match time.duration_since(UNIX_EPOCH) {
        Ok(after) => after.as_nanos() as f64 / 1e6,
        Err(before) => -(before.duration().as_nanos() as f64 / 1e6),
    };
    (ms + 0.5).floor()
}

fn list(dir: &Path) -> Option<Listing> {
    let mut entries: Vec<DirEntry> = fs::read_dir(dir).ok()?.collect::<Result<_, _>>().ok()?;
    // Node's order: by the name's bytes, except on Windows, where both take the file system's.
    #[cfg(not(windows))]
    entries.sort_by_key(DirEntry::file_name);
    let mut out = Listing::default();
    for entry in entries.drain(..) {
        out.seen += 1;
        if is_link(&entry) {
            continue;
        }
        // A name that is not UTF-8 cannot be asked for by the app either.
        let (Ok(name), Ok(kind)) = (entry.file_name().into_string(), entry.file_type()) else { continue };
        if kind.is_dir() {
            out.dirs.push(name);
        } else if kind.is_file() {
            let Ok(meta) = entry.metadata() else { continue };
            out.own += meta.len();
            out.files += 1;
            if meta.len() >= KEEP_FILE_BYTES {
                out.big.push((name, meta.len(), meta.modified().map_or(0.0, millis)));
            }
        }
    }
    Some(out)
}

/// Walks the tree with [`WORKERS`] threads; `None` when cancelled.
fn walk(root: &Path, limits: Limits, control: &Control) -> Option<Walk> {
    let started = Instant::now();
    let top = Build { name: root.to_str()?.to_string(), ..Build::default() };
    let shared = Mutex::new(Walk { folders: vec![top], stack: vec![(0, root.to_path_buf())], ..Walk::default() });
    let more = Condvar::new();
    thread::scope(|scope| {
        for _ in 0..WORKERS {
            scope.spawn(|| {
                let mut walk = shared.lock().unwrap_or_else(PoisonError::into_inner);
                loop {
                    if control.cancelled() {
                        break;
                    }
                    if walk.seen >= limits.entries || started.elapsed().as_secs() >= limits.secs {
                        walk.partial = true;
                        break;
                    }
                    let Some((at, dir)) = walk.stack.pop() else {
                        if walk.active == 0 {
                            break;
                        }
                        walk = more.wait(walk).unwrap_or_else(PoisonError::into_inner);
                        continue;
                    };
                    walk.active += 1;
                    drop(walk);
                    let listing = list(&dir);
                    walk = shared.lock().unwrap_or_else(PoisonError::into_inner);
                    walk.active -= 1;
                    if let Some(listing) = listing {
                        walk.read += 1;
                        walk.seen += listing.seen;
                        walk.bytes += listing.own;
                        for name in listing.dirs {
                            let kid = walk.folders.len();
                            walk.stack.push((kid, dir.join(&name)));
                            walk.folders.push(Build { name, ..Build::default() });
                            walk.folders[at].kids.push(kid);
                        }
                        let folder = &mut walk.folders[at];
                        (folder.own, folder.files, folder.big) = (listing.own, listing.files, listing.big);
                        control.progress(Progress { folders: walk.read, bytes: walk.bytes, ..Progress::default() });
                    }
                    more.notify_all();
                }
                more.notify_all();
            });
        }
    });
    let walk = shared.into_inner().unwrap_or_else(PoisonError::into_inner);
    (!control.cancelled()).then_some(walk)
}

fn number(n: u64) -> Value {
    Value::number(n as f64)
}

fn size(bytes: u64, count: u64) -> Value {
    Value::Obj(vec![("b".into(), number(bytes)), ("c".into(), number(count))])
}

/// The counted folders as the compact index: totals added up, small folders and files folded into "the rest".
fn compact(mut folders: Vec<Build>) -> Value {
    // Backwards, so every sub-folder is ready before its folder. A node: its bytes, files and JSON.
    let mut ready: Vec<Option<(u64, u64, Value)>> = folders.iter().map(|_| None).collect();
    for i in (0..folders.len()).rev() {
        let folder = std::mem::take(&mut folders[i]);
        let mut kids: Vec<(u64, u64, Value)> = folder.kids.iter().filter_map(|&k| ready[k].take()).collect();
        let bytes = folder.own + kids.iter().map(|k| k.0).sum::<u64>();
        let count = folder.files + kids.iter().map(|k| k.1).sum::<u64>();
        kids.retain(|k| k.0 >= KEEP_FOLDER_BYTES);
        kids.sort_by_key(|k| std::cmp::Reverse(k.0));
        kids.truncate(MAX_SHOWN.0);
        let mut big = folder.big;
        big.sort_by_key(|f| std::cmp::Reverse(f.1));
        big.truncate(MAX_SHOWN.1);
        let rest = bytes.saturating_sub(kids.iter().map(|k| k.0).sum::<u64>() + big.iter().map(|f| f.1).sum::<u64>());
        let rest_count = count.saturating_sub(kids.iter().map(|k| k.1).sum::<u64>() + big.len() as u64);
        let mut node = vec![("n".into(), Value::text(folder.name)), ("b".into(), number(bytes)), ("c".into(), number(count))];
        if !kids.is_empty() {
            node.push(("k".into(), Value::Arr(kids.into_iter().map(|k| k.2).collect())));
        }
        if !big.is_empty() {
            let file = |(name, bytes, modified): (String, u64, f64)| Value::Obj(vec![("n".into(), Value::text(name)), ("b".into(), number(bytes)), ("m".into(), Value::number(modified))]);
            node.push(("f".into(), Value::Arr(big.into_iter().map(file).collect())));
        }
        if rest > 0 || rest_count > 0 {
            node.push(("o".into(), size(rest, rest_count)));
        }
        ready[i] = Some((bytes, count, Value::Obj(node)));
    }
    ready.into_iter().next().flatten().map_or(Value::Null, |root| root.2)
}

/// The index of `root`, without its `at` (the app's own clock); `None` when cancelled.
pub fn scan(root: &Path, limits: Limits, control: &Control) -> Option<Value> {
    let started = Instant::now();
    let walk = walk(root, limits, control)?;
    let cut = walk.partial && !walk.stack.is_empty();
    let mut tree = compact(walk.folders);
    if let (true, Value::Obj(node)) = (cut, &mut tree) {
        node.push(("p".into(), number(1)));
    }
    Some(Value::Obj(vec![
        ("ms".into(), Value::number(started.elapsed().as_millis() as f64)),
        ("root".into(), Value::text(root.to_str()?)),
        ("engine".into(), Value::text("walker")),
        ("entries".into(), number(walk.seen)),
        ("partial".into(), Value::Bool(walk.partial)),
        ("tree".into(), tree),
    ]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runs::{Runs, State};
    use std::fs::File;
    use std::time::Duration;

    fn file(path: &Path, bytes: u64) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        File::create(path).unwrap().set_len(bytes).unwrap();
    }

    /// Runs `work` as a run and gives its end.
    fn run(work: impl FnOnce(&Control) -> Option<Value> + Send + 'static) -> State {
        static TABLE: Runs = Runs::new();
        let id = TABLE.start("test", work).unwrap();
        TABLE.follow(id, Duration::from_secs(10)).unwrap().state
    }

    #[test]
    fn only_a_full_folder_path_is_taken() {
        let dir = std::env::temp_dir();
        let parsed = |root: &str, more: &str| parse_root(&Value::parse(&format!(r#"{{"kind":"disk-index","root":{}{more}}}"#, Value::text(root).write())).unwrap());
        assert!(parsed(dir.to_str().unwrap(), "").is_ok());
        let up = dir.join("..");
        let missing = dir.join("kesherd-no-such-folder");
        for bad in ["", "tmp", up.to_str().unwrap(), missing.to_str().unwrap()] {
            assert!(parsed(bad, "").is_err(), "{bad}");
        }
        assert!(parsed(dir.to_str().unwrap(), r#","maxMs":1"#).is_err());
    }

    #[test]
    fn totals_add_up_and_small_things_are_the_rest() {
        let root = std::env::temp_dir().join(format!("kesherd-disk-index-{}", std::process::id()));
        file(&root.join("a").join("b").join("big.bin"), 20 << 20);
        file(&root.join("a").join("mid.bin"), 10 << 20);
        file(&root.join("small").join("s.bin"), 100);
        file(&root.join("top.bin"), 5);
        let dir = root.clone();
        let State::Done(index) = run(move |control| scan(&dir, LIMITS, control)) else { panic!("not done") };
        let tree = index.get("tree").unwrap().write();
        // Without the times, which are the clock's.
        let at = tree.find("\"m\":").unwrap();
        let end = at + tree[at..].find('}').unwrap();
        let tree = format!("{}{}", &tree[..at - 1], &tree[end..]);
        let name = Value::text(root.to_str().unwrap()).write();
        let expected = format!(
            r#"{{"n":{name},"b":31457385,"c":4,"k":[{{"n":"a","b":31457280,"c":2,"k":[{{"n":"b","b":20971520,"c":1,"f":[{{"n":"big.bin","b":20971520}}]}}],"o":{{"b":10485760,"c":1}}}}],"o":{{"b":105,"c":2}}}}"#
        );
        assert_eq!(tree, expected);
        assert_eq!(index.get("partial"), Some(&Value::Bool(false)));
        let dir = root.clone();
        let State::Done(index) = run(move |control| scan(&dir, Limits { entries: 1, ..LIMITS }, control)) else { panic!("not done") };
        assert_eq!(index.get("partial"), Some(&Value::Bool(true)));
        fs::remove_dir_all(&root).unwrap();
    }
}
