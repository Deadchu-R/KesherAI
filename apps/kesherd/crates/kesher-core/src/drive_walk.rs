//! The run `drive-walk` (design D5, K80): the walk of the drives other than the system's behind PC Health's Storage,
//! as `walkDrive` of packages/core/src/drive-scan.ts walks them, the drives side by side. It counts every top folder
//! and answers only the files the app's cards can use; the app builds the cards. Reads names, sizes and times, never
//! contents; no link is followed and nothing is deleted or written. The rules are held to the TypeScript's by
//! `drive-walk-cases.json`, which both test suites read.

use std::collections::{HashSet, VecDeque};
use std::fs;
use std::path::{PathBuf, MAIN_SEPARATOR};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use crate::disk_index::{full_path, is_link};
use crate::json::Value;
use crate::runs::{Control, Progress};

/// The most drives of one run (Windows has 26 letters).
const MAX_DRIVES: usize = 30;
/// The most KesherAI folders named.
const MAX_KESHER: usize = 8;
/// The most files of one drive's answer; more fails the run, and the app walks itself.
const MAX_KEPT: usize = 20_000;
/// The largest files of the drive, and of each tag, that are always answered (the app's cards take 200).
const TOP: usize = 200;
/// Videos at least this large are always answered.
const BIG_VIDEO: u64 = 300 << 20;
const DAY_MS: f64 = 86_400_000.0;

/// Where one drive's walk stops with a partial answer.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Its time limit in seconds.
    pub secs: u64,
    /// The most entries it sees.
    pub entries: u64,
    /// How many folders deep.
    pub depth: usize,
}

/// The app's own limits: 20 seconds, 300,000 entries, 8 folders deep.
pub const LIMITS: Limits = Limits { secs: 20, entries: 300_000, depth: 8 };

const WIN_ROOT_SYSTEM: [&str; 18] = ["windows", "program files", "program files (x86)", "programdata", "windowsapps", "wpsystem", "recovery", "perflogs", "boot", "msocache", "config.msi", "intel", "amd", "nvidia", "drivers", "users", "documents and settings", "xboxgames"];
const WIN_ROOT_FILES: [&str; 7] = ["pagefile.sys", "hiberfil.sys", "swapfile.sys", "dumpstack.log", "dumpstack.log.tmp", "bootmgr", "bootnxt"];
const UNIX_ROOT_SYSTEM: [&str; 29] = ["lost+found", "proc", "sys", "dev", "run", "boot", "efi", "usr", "bin", "sbin", "lib", "lib32", "lib64", "libx32", "etc", "var", "opt", "snap", "srv", "tmp", "System", "Library", "private", "Applications", "Volumes", "cores", "Users", "home", "root"];
const ANY_DEPTH_SKIP: [&str; 8] = ["system volume information", "windowsapps", "wpsystem", "node_modules", "__pycache__", "site-packages", "venv", ".venv"];
const GAME_LIBRARY: [&str; 7] = ["steamapps", "epic games", "gog games", "xboxgames", "riot games", "ea games", "ubisoft game launcher"];
const CACHE_DIRS: [&str; 7] = ["shadercache", "dxcache", "glcache", "gpucache", "code cache", "d3dscache", "cache"];
const TEMP_DIRS: [&str; 3] = ["temp", "tmp", "$temp"];
const DOWNLOAD_DIRS: [&str; 3] = ["downloads", "download", "הורדות"];
const UNFINISHED: &str = "part partial crdownload download tmp";
const MODEL: &str = "gguf safetensors ckpt pth bin onnx";
const INSTALLER: &str = "exe msi iso dmg pkg deb rpm appimage apk zip rar 7z";
const IMAGE: &str = "jpg jpeg png gif webp heic heif bmp tif tiff raw cr2 nef arw dng psd";
const VIDEO: &str = "mp4 mkv mov avi wmv webm m4v flv mpg mpeg 3gp ts";
const SCREENSHOTS: [&str; 5] = ["screenshot", "screen shot", "צילום מסך", "snip", "capture"];
const TAGS: [&str; 6] = ["temp", "caches", "old-downloads", "installers", "kesher-leftovers", "kesher-models"];

/// What a request names.
#[derive(Debug)]
pub struct Request {
    drives: Vec<Drive>,
    kesher_dirs: Vec<String>,
}

#[derive(Debug)]
struct Drive {
    root: PathBuf,
    /// Other drives mounted inside this one.
    others: Vec<String>,
}

/// Exactly `{"kind", "drives": [{root, others}], "kesherDirs"}`, every path full.
pub fn parse(body: &Value) -> Result<Request, &'static str> {
    const BAD: &str = "drives is 1 to 30 {root, others}, kesherDirs at most 8, each a full path";
    match body {
        Value::Obj(keys) if keys.iter().all(|(k, _)| k == "kind" || k == "drives" || k == "kesherDirs") => {}
        _ => return Err("drive-walk takes only drives and kesherDirs"),
    }
    let paths = |value: Option<&Value>, max: usize| -> Result<Vec<String>, &'static str> {
        let Some(Value::Arr(items)) = value else { return Err(BAD) };
        if items.len() > max {
            return Err(BAD);
        }
        items.iter().map(|p| p.as_str().filter(|p| full_path(p).is_some()).map(str::to_string).ok_or(BAD)).collect()
    };
    let Some(Value::Arr(items)) = body.get("drives") else { return Err(BAD) };
    if items.is_empty() || items.len() > MAX_DRIVES {
        return Err(BAD);
    }
    let drives = items
        .iter()
        .map(|item| {
            let root = item.get("root").and_then(Value::as_str).and_then(full_path).ok_or(BAD)?;
            Ok(Drive { root, others: paths(item.get("others"), MAX_DRIVES)? })
        })
        .collect::<Result<_, &'static str>>()?;
    Ok(Request { drives, kesher_dirs: paths(body.get("kesherDirs"), MAX_KESHER)? })
}

/// Whether the walk leaves an entry out (`skipInDriveWalk`).
fn skipped(name: &str, depth: usize, is_dir: bool, is_link: bool, windows: bool) -> bool {
    if is_link || name.starts_with('.') || name.starts_with('$') {
        return true;
    }
    let lower = name.to_lowercase();
    let lower = lower.as_str();
    if is_dir && ANY_DEPTH_SKIP.contains(&lower) {
        return true;
    }
    if depth != 0 {
        return false;
    }
    if windows {
        return if is_dir { WIN_ROOT_SYSTEM.contains(&lower) } else { WIN_ROOT_FILES.contains(&lower) };
    }
    is_dir && UNIX_ROOT_SYSTEM.contains(&name)
}

/// Whether a name ends in a dot and one of these extensions, in any case.
fn has_ext(name: &str, all: &str) -> bool {
    name.rsplit_once('.').is_some_and(|(_, e)| all.split(' ').any(|x| x.eq_ignore_ascii_case(e)))
}

/// Node's `extname` is one of these: a name that is only an extension has none.
fn is_kind(name: &str, all: &str) -> bool {
    name.rsplit_once('.').is_some_and(|(stem, _)| !stem.is_empty()) && has_ext(name, all)
}

/// The suggestion a file belongs to (`driveFileTag`); `dirs` are lower-case.
fn tag(dirs: &[String], name: &str, age_ms: f64, in_kesher: bool) -> Option<&'static str> {
    let inside = |all: &[&str]| dirs.iter().any(|d| all.contains(&d.as_str()));
    if in_kesher {
        if has_ext(name, UNFINISHED) && age_ms > 2.0 * DAY_MS {
            return Some("kesher-leftovers");
        }
        return (has_ext(name, MODEL) && age_ms > 90.0 * DAY_MS).then_some("kesher-models");
    }
    if inside(&TEMP_DIRS) && age_ms > DAY_MS {
        return Some("temp");
    }
    if inside(&CACHE_DIRS) {
        return Some("caches");
    }
    if inside(&DOWNLOAD_DIRS) {
        return if has_ext(name, INSTALLER) { (age_ms > 7.0 * DAY_MS).then_some("installers") } else { (age_ms > 90.0 * DAY_MS).then_some("old-downloads") };
    }
    None
}

/// Whether a folder with these entries is a project's root (`projectRoot`).
fn is_project(names: &HashSet<&str>) -> bool {
    names.contains("project.godot")
        || names.contains("package.json")
        || names.contains(".git")
        || (names.contains("Assets") && names.contains("ProjectSettings"))
        || names.iter().any(|n| has_ext(n, "uproject sln"))
}

struct Found {
    path: String,
    name: String,
    bytes: u64,
    /// Modified, in milliseconds since 1970.
    mtime: f64,
    top: String,
    protect: bool,
    tag: Option<&'static str>,
}

struct Job {
    dir: PathBuf,
    top: String,
    dirs: Vec<String>,
    project: bool,
    lib: bool,
}

/// One drive: `{files: [[path, bytes, mtime, top, protect, tag]], folders: [[top, bytes]], partial}`.
fn walk(drive: &Drive, kesher_dirs: &[String], limits: Limits, control: &Control) -> Option<Value> {
    let started = Instant::now();
    let windows = cfg!(windows);
    let fold = |p: &str| if windows { p.to_lowercase() } else { p.to_string() };
    let trim = |p: &str| fold(p.trim_end_matches(['\\', '/']));
    let others: HashSet<String> = drive.others.iter().map(|p| trim(p)).collect();
    let kesher: Vec<String> = kesher_dirs.iter().map(|p| format!("{}{MAIN_SEPARATOR}", trim(p))).collect();
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |t| t.as_secs_f64() * 1e3);
    let mut all: Vec<Found> = Vec::new();
    // The top folders in the order met.
    let mut folders: Vec<(String, u64)> = Vec::new();
    let (mut seen, mut read, mut bytes, mut partial) = (0u64, 0, 0, false);
    // Breadth first, so every top folder gets its turn before the budget ends.
    let mut queue = VecDeque::from([Job { dir: drive.root.clone(), top: String::new(), dirs: Vec::new(), project: false, lib: false }]);
    while let Some(job) = queue.pop_front() {
        if control.cancelled() {
            return None;
        }
        if control.stopped() || seen > limits.entries || started.elapsed().as_secs() >= limits.secs {
            partial = true;
            break;
        }
        let Some(list) = fs::read_dir(&job.dir).ok().and_then(|d| d.collect::<Result<Vec<_>, _>>().ok()) else { continue };
        seen += list.len() as u64;
        read += 1;
        // A name that is not UTF-8 cannot be acted on by the app either.
        let list: Vec<_> = list.into_iter().filter_map(|e| Some((e.file_name().into_string().ok()?, e))).collect();
        let project = job.project || is_project(&list.iter().map(|(n, _)| n.as_str()).collect());
        let depth = job.dirs.len();
        for (name, entry) in &list {
            let Ok(kind) = entry.file_type() else { continue };
            if skipped(name, depth, kind.is_dir(), is_link(entry), windows) {
                continue;
            }
            let path = entry.path();
            let Some(text) = path.to_str() else { continue };
            if kind.is_dir() {
                if depth + 1 >= limits.depth || others.contains(&fold(text)) {
                    continue;
                }
                let lower = name.to_lowercase();
                let lib = job.lib || GAME_LIBRARY.contains(&lower.as_str());
                let top = if depth == 0 { name.clone() } else { job.top.clone() };
                let mut dirs = job.dirs.clone();
                dirs.push(lower);
                queue.push_back(Job { dir: path, top, dirs, project, lib });
            } else if kind.is_file() {
                let Ok(meta) = entry.metadata() else { continue };
                let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0.0, |t| t.as_secs() as f64 * 1e3 + f64::from(t.subsec_nanos()) / 1e6); // as Node's mtimeMs
                match folders.iter_mut().find(|(top, _)| *top == job.top) {
                    Some((_, total)) => *total += meta.len(),
                    None => folders.push((job.top.clone(), meta.len())),
                }
                bytes += meta.len();
                let folded = fold(text);
                let tag = tag(&job.dirs, name, now - mtime, kesher.iter().any(|k| folded.starts_with(k.as_str())));
                // A game library is protected, but its shader cache is a cache like any other; a project stays whole.
                let protect = project || (job.lib && tag != Some("caches")) || tag == Some("kesher-models");
                all.push(Found { path: text.to_string(), name: name.clone(), bytes: meta.len(), mtime, top: job.top.clone(), protect, tag });
            }
        }
        control.progress(Progress { folders: read, bytes, step: "" });
    }
    all.sort_by_key(|f| std::cmp::Reverse(f.bytes));
    let mut largest = TOP;
    let mut tagged = [TOP; TAGS.len()];
    all.retain(|f| {
        let mut keep = largest > 0;
        largest = largest.saturating_sub(1);
        if let Some(i) = f.tag.and_then(|t| TAGS.iter().position(|x| *x == t)) {
            keep |= tagged[i] > 0;
            tagged[i] = tagged[i].saturating_sub(1);
        }
        keep || (!f.protect
            && ((f.bytes >= BIG_VIDEO && is_kind(&f.name, VIDEO))
                || (is_kind(&f.name, IMAGE) && {
                    let low = f.path.to_lowercase();
                    SCREENSHOTS.iter().any(|s| low.contains(s))
                })))
    });
    if all.len() > MAX_KEPT {
        return None;
    }
    let number = |n: u64| Value::number(n as f64);
    let file = |f: Found| Value::Arr(vec![Value::text(f.path), number(f.bytes), Value::number(f.mtime), Value::text(f.top), Value::Bool(f.protect), Value::text(f.tag.unwrap_or(""))]);
    Some(Value::Obj(vec![
        ("files".into(), Value::Arr(all.into_iter().map(file).collect())),
        ("folders".into(), Value::Arr(folders.into_iter().map(|(top, n)| Value::Arr(vec![Value::text(top), number(n)])).collect())),
        ("partial".into(), Value::Bool(partial)),
    ]))
}

/// One answer per drive, in the request's order. `None` when cancelled or with too many files to answer; a run asked
/// to stop answers what it has, `partial`.
pub fn scan(request: &Request, limits: Limits, control: &Control) -> Option<Value> {
    let walks = std::thread::scope(|scope| {
        let running: Vec<_> = request.drives.iter().map(|drive| scope.spawn(move || walk(drive, &request.kesher_dirs, limits, control))).collect();
        running.into_iter().map(|thread| thread.join().ok().flatten()).collect::<Option<Vec<_>>>()
    })?;
    Some(Value::Arr(walks))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runs::{Runs, State};
    use std::time::Duration;

    #[test]
    fn the_rules_are_the_apps() {
        let cases = Value::parse(include_str!("drive-walk-cases.json")).unwrap();
        let list = |key| match cases.get(key) {
            Some(Value::Arr(items)) => items.clone(),
            _ => panic!("no {key}"),
        };
        let flag = |c: &Value, key| c.get(key) == Some(&Value::Bool(true));
        let text = |c: &Value, key| c.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        for c in list("skip") {
            let depth = c.get("depth").and_then(Value::as_f64).unwrap() as usize;
            let got = skipped(&text(&c, "name"), depth, flag(&c, "isDir"), flag(&c, "isLink"), flag(&c, "windows"));
            assert_eq!(got, flag(&c, "skip"), "{}", c.write());
        }
        for c in list("tag") {
            let Some(Value::Arr(dirs)) = c.get("dirs") else { panic!() };
            let dirs: Vec<String> = dirs.iter().filter_map(Value::as_str).map(str::to_string).collect();
            let days = c.get("days").and_then(Value::as_f64).unwrap();
            let got = tag(&dirs, &text(&c, "name"), days * DAY_MS, flag(&c, "inKesher"));
            assert_eq!(got.unwrap_or(""), text(&c, "tag"), "{}", c.write());
        }
    }

    #[test]
    fn what_is_refused() {
        let parsed = |body: String| parse(&Value::parse(&body).unwrap());
        let path = Value::text(std::env::temp_dir().to_str().unwrap()).write();
        let one = format!(r#"{{"root":{path},"others":[]}}"#);
        assert!(parsed(format!(r#"{{"kind":"drive-walk","drives":[{one}],"kesherDirs":[{path}]}}"#)).is_ok());
        assert!(parsed(format!(r#"{{"kind":"drive-walk","drives":[{one}],"kesherDirs":[],"secs":1}}"#)).is_err());
        assert!(parsed(format!(r#"{{"kind":"drive-walk","drives":[{one}],"kesherDirs":["x"]}}"#)).is_err());
        for bad in ["[]".to_string(), r#"[{"root":"x","others":[]}]"#.to_string(), format!(r#"[{{"root":{path}}}]"#), format!("[{}]", [one.as_str(); 31].join(","))] {
            assert!(parsed(format!(r#"{{"kind":"drive-walk","drives":{bad},"kesherDirs":[]}}"#)).is_err(), "{bad}");
        }
    }

    #[test]
    fn top_folders_are_counted_and_a_stopped_walk_answers() {
        static TABLE: Runs = Runs::new();
        let dir = std::env::temp_dir().join(format!("kesherd-drive-{}", std::process::id()));
        for (file, size) in [("a.bin", 3), ("Stuff/tmp/x", 5), ("Stuff/node_modules/y", 60), ("$Recycle/z", 70), ("other/b", 2)] {
            let path = dir.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::File::create(path).unwrap().set_len(size).unwrap();
        }
        let request = || Request { drives: vec![Drive { root: dir.clone(), others: vec![dir.join("other").to_str().unwrap().to_string()] }], kesher_dirs: Vec::new() };
        let done = |id| match TABLE.follow(id, Duration::from_secs(10)).unwrap().state {
            State::Done(walk) => (*walk).clone(),
            state => panic!("{state:?}"),
        };
        let whole = request();
        let walk = done(TABLE.start("test", move |control| scan(&whole, LIMITS, control)).unwrap());
        let Value::Arr(drives) = walk else { panic!() };
        let Some(Value::Arr(files)) = drives[0].get("files") else { panic!() };
        assert_eq!(files.len(), 2);
        assert_eq!(drives[0].get("folders").unwrap().write(), r#"[["",3],["Stuff",5]]"#);
        assert_eq!(drives[0].get("partial"), Some(&Value::Bool(false)));
        let stopped = request();
        let id = TABLE
            .start("test", move |control| {
                while !control.stopped() {
                    std::thread::sleep(Duration::from_millis(1));
                }
                scan(&stopped, LIMITS, control)
            })
            .unwrap();
        TABLE.stop(id);
        let Value::Arr(drives) = done(id) else { panic!() };
        assert_eq!(drives[0].get("partial"), Some(&Value::Bool(true)));
        fs::remove_dir_all(&dir).unwrap();
    }
}
