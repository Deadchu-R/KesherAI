//! The folder sizes of PC Health (K81), read-only: the walks behind `GET /api/pc-health` (`folderSize` in
//! packages/core/src/pc-health.ts). The app names the folders and their limits and keeps everything else. A folder
//! whose walk meets a limit comes back `null`: what was counted by then depends on the order of the walk, so the app
//! walks that one itself. Change both sides together.

use std::fs::{self, DirEntry};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use crate::api::{Json, Request, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/pc-health/sizes", handle: |req, _| health(req).unwrap_or_else(Response::declined) }];

const MAX_DIRS: usize = 500;
const THREADS: usize = 4;
/// The app waits 6 s.
const MAX_TIME: Duration = Duration::from_millis(4500);

/// What an entry is, as Node's `readdir` tells it: a link (on Windows, any reparse point) and a name that is not text
/// count as neither a file nor a folder.
enum Kind {
    Dir,
    File,
    Other,
}

fn kind(entry: &DirEntry) -> Kind {
    // Node reads such a name with U+FFFD in it, and then finds nothing under that name.
    if entry.file_name().to_str().is_none() {
        return Kind::Other;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const REPARSE_POINT: u32 = 0x400;
        if entry.metadata().map_or(true, |m| m.file_attributes() & REPARSE_POINT != 0) {
            return Kind::Other;
        }
    }
    match entry.file_type() {
        Ok(t) if t.is_dir() => Kind::Dir,
        Ok(t) if t.is_file() => Kind::File,
        _ => Kind::Other,
    }
}

/// The bytes of the files under `root`; `None` when a limit was met before the walk ended.
fn size(root: &Path, max_entries: usize, until: Instant) -> Option<u64> {
    let (mut bytes, mut seen) = (0u64, 0usize);
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        if seen >= max_entries || Instant::now() > until {
            return None;
        }
        // A folder that cannot be read is passed over.
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            seen += 1;
            if Instant::now() > until {
                return None;
            }
            match kind(&entry) {
                Kind::Dir => stack.push(entry.path()),
                Kind::File => bytes += fs::metadata(entry.path()).map_or(0, |m| m.len()),
                Kind::Other => {}
            }
        }
    }
    Some(bytes)
}

/// Runs `work` on every item, a few at once, and keeps their order.
fn each<T: Sync>(items: &[T], threads: usize, work: impl Fn(&T) -> Option<u64> + Sync) -> Vec<Option<u64>> {
    let next = AtomicUsize::new(0);
    let out = Mutex::new(vec![None; items.len()]);
    thread::scope(|scope| {
        for _ in 0..threads.min(items.len()) {
            scope.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(item) = items.get(i) else { break };
                let got = work(item);
                if let Ok(mut out) = out.lock() {
                    out[i] = got;
                }
            });
        }
    });
    out.into_inner().unwrap_or_default()
}

fn answer(sizes: Vec<Option<u64>>) -> Response {
    let sizes = sizes.into_iter().map(|s| s.map_or(Json::Null, |b| Json::number(b as f64))).collect();
    Response::ok(&Json::Obj(vec![("sizes".into(), Json::Arr(sizes))]))
}

fn full_path(value: &Json) -> Option<PathBuf> {
    let path = PathBuf::from(value.as_str()?);
    path.is_absolute().then_some(path)
}

/// The request's `dirs`, at most [`MAX_DIRS`].
fn dirs(req: &Request<'_>) -> Option<Vec<Json>> {
    match req.json()?.get("dirs")? {
        Json::Arr(list) if list.len() <= MAX_DIRS => Some(list.clone()),
        _ => None,
    }
}

fn health(req: &Request<'_>) -> Option<Response> {
    let limit = |d: &Json, key: &str| Some(d.get(key)?.as_f64()? as u64);
    let dirs = dirs(req)?
        .iter()
        .map(|d| Some((full_path(d.get("path")?)?, limit(d, "maxEntries")? as usize, Duration::from_millis(limit(d, "maxMs")?))))
        .collect::<Option<Vec<_>>>()?;
    let until = Instant::now() + MAX_TIME;
    Some(answer(each(&dirs, THREADS, |(path, entries, time)| size(path, *entries, until.min(Instant::now() + (*time).min(MAX_TIME))))))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kesherd-sizes-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("sub/deeper")).unwrap();
        fs::write(dir.join("a"), [0u8; 10]).unwrap();
        fs::write(dir.join("sub/b"), [0u8; 200]).unwrap();
        fs::write(dir.join("sub/deeper/c"), [0u8; 3000]).unwrap();
        dir
    }

    fn later() -> Instant {
        Instant::now() + Duration::from_secs(30)
    }

    #[test]
    fn a_folder_is_counted_and_a_cut_walk_is_not_answered() {
        let dir = folder("count");
        assert_eq!(size(&dir, 100, later()), Some(3210));
        assert_eq!(size(&dir, 1, later()), None);
        assert_eq!(size(&dir.join("missing"), 100, later()), Some(0));
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn links_are_not_followed() {
        let (dir, other) = (folder("links"), folder("target"));
        std::os::unix::fs::symlink(&other, dir.join("to-folder")).unwrap();
        std::os::unix::fs::symlink(other.join("a"), dir.join("to-file")).unwrap();
        assert_eq!(size(&dir, 100, later()), Some(3210));
        fs::remove_dir_all(dir).unwrap();
        fs::remove_dir_all(other).unwrap();
    }
}
