//! The run `storage-walk` (design D5, K80): the walk of the person's own folders behind PC Health's Storage, as
//! `Storage.scanHere` of packages/core/src/storage.ts walks them. It counts every file and answers only those the app's
//! cards can use; the app builds the cards. Reads names, sizes and times, never contents; no link is followed and
//! nothing is deleted or written.

use std::collections::{HashSet, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::time::{Instant, UNIX_EPOCH};

use crate::disk_index::{full_path, is_link};
use crate::json::Value;
use crate::runs::{Control, Progress};

/// The most folders of one walk (the app names six).
const MAX_FOLDERS: usize = 12;
/// The most files of one answer; more fails the run, and the app walks itself.
const MAX_KEPT: usize = 200_000;
/// The largest files of each kind that are always answered.
const TOP: usize = 150;
/// Files at least this large are always answered (duplicates, large files, videos to compress).
const BIG: u64 = 1 << 20;

/// Where a walk stops with a partial answer.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Its time limit in seconds.
    pub secs: u64,
    /// The most entries it sees.
    pub entries: u64,
}

/// The app's own limits: 45 seconds and 600,000 entries.
pub const LIMITS: Limits = Limits { secs: 45, entries: 600_000 };

/// The kinds of the app, in its order, with their extensions; the last takes the rest.
const KINDS: [(&str, &str); 6] = [
    ("video", "mp4 mkv mov avi wmv webm m4v flv mpg mpeg 3gp ts"),
    ("image", "jpg jpeg png gif webp heic heif bmp tif tiff raw cr2 nef arw dng psd"),
    ("audio", "mp3 wav flac m4a aac ogg opus wma aif aiff"),
    ("document", "pdf doc docx xls xlsx ppt pptx odt ods odp txt md rtf csv epub"),
    ("archive", "zip rar 7z tar gz bz2 xz iso img exe msi dmg pkg deb rpm appimage apk"),
    ("other", ""),
];
const SKIP_DIRS: [&str; 4] = ["node_modules", "__pycache__", "venv", "site-packages"];
const ENGINE_DIRS: [&str; 8] = ["Library", "Temp", "Logs", "obj", "Intermediate", "DerivedDataCache", "Binaries", "Saved"];
const PROJECT_DIRS: [&str; 5] = ["node_modules", "Library", "Intermediate", "DerivedDataCache", "Saved"];
const SCREENSHOTS: [&str; 5] = ["screenshot", "screen shot", "צילום מסך", "snip", "capture"];

/// One of the person's folders.
#[derive(Debug)]
pub struct Folder {
    name: String,
    path: PathBuf,
}

/// Exactly `{"kind", "folders": [{name, path}]}`, each path full.
pub fn parse(body: &Value) -> Result<Vec<Folder>, &'static str> {
    const BAD: &str = "folders is 1 to 12 {name, path}, each path a full path";
    match body {
        Value::Obj(keys) if keys.iter().all(|(k, _)| k == "kind" || k == "folders") => {}
        _ => return Err("storage-walk takes only folders"),
    }
    let Some(Value::Arr(items)) = body.get("folders") else { return Err(BAD) };
    if items.is_empty() || items.len() > MAX_FOLDERS {
        return Err(BAD);
    }
    items
        .iter()
        .map(|item| {
            let name = item.get("name").and_then(Value::as_str).ok_or(BAD)?.to_string();
            let path = item.get("path").and_then(Value::as_str).and_then(full_path).ok_or(BAD)?;
            Ok(Folder { name, path })
        })
        .collect()
}

fn kind_of(name: &str) -> usize {
    let ext = name.rsplit_once('.').filter(|(stem, _)| !stem.is_empty()).map(|(_, e)| e.to_ascii_lowercase());
    ext.and_then(|e| KINDS.iter().position(|(_, all)| all.split(' ').any(|x| x == e))).unwrap_or(KINDS.len() - 1)
}

/// Whether a folder with these entries is a project's root (storage.ts `isProjectRoot`).
fn is_project(names: &HashSet<&str>) -> bool {
    names.contains("project.godot")
        || names.contains("package.json")
        || names.contains(".git")
        || (names.contains("Assets") && names.contains("ProjectSettings"))
        || names.iter().any(|n| ends(n, ".uproject") || ends(n, ".sln"))
}

fn ends(name: &str, ext: &str) -> bool {
    name.to_ascii_lowercase().ends_with(ext)
}

struct Found {
    path: String,
    bytes: u64,
    /// Modified, in milliseconds since 1970.
    mtime: f64,
    folder: usize,
    kind: usize,
    in_project: bool,
}

/// The walk: `{files: [[path, bytes, mtime, folder, inProject]], kinds, folders, partial}`, `folder` an index into the
/// request's folders and `folders` their total bytes. `None` when cancelled or with too many files to answer.
pub fn scan(folders: &[Folder], limits: Limits, control: &Control) -> Option<Value> {
    let started = Instant::now();
    let mut totals = vec![0u64; folders.len()];
    let mut kinds = [0u64; KINDS.len()];
    let mut all: Vec<Found> = Vec::new();
    let (mut seen, mut read, mut bytes, mut partial) = (0u64, 0, 0, false);
    // Breadth first, so every folder gets its turn.
    let mut queue: VecDeque<(PathBuf, usize, bool)> = folders.iter().enumerate().map(|(i, f)| (f.path.clone(), i, false)).collect();
    while let Some((dir, folder, parent_in_project)) = queue.pop_front() {
        if control.cancelled() {
            return None;
        }
        if seen > limits.entries || started.elapsed().as_secs() >= limits.secs {
            partial = true;
            break;
        }
        let Some(list) = fs::read_dir(&dir).ok().and_then(|d| d.collect::<Result<Vec<_>, _>>().ok()) else { continue };
        seen += list.len() as u64;
        read += 1;
        // A name that is not UTF-8 cannot be acted on by the app either.
        let list: Vec<_> = list.into_iter().filter_map(|e| Some((e.file_name().into_string().ok()?, e))).collect();
        let names: HashSet<&str> = list.iter().map(|(n, _)| n.as_str()).collect();
        let unreal = list.iter().any(|(n, e)| ends(n, ".uproject") && e.file_type().is_ok_and(|t| t.is_file()));
        let engine = (names.contains("Assets") && names.contains("ProjectSettings")) || unreal;
        let own = dir.file_name().and_then(|n| n.to_str()).is_some_and(|n| PROJECT_DIRS.contains(&n));
        let in_project = parent_in_project || own || is_project(&names);
        for (name, entry) in &list {
            if name.starts_with('.') || SKIP_DIRS.contains(&name.as_str()) || (engine && ENGINE_DIRS.contains(&name.as_str())) || is_link(entry) {
                continue;
            }
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                queue.push_back((entry.path(), folder, in_project));
            } else if kind.is_file() {
                let (Ok(meta), Some(path)) = (entry.metadata(), entry.path().to_str().map(str::to_string)) else { continue };
                let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0.0, |t| t.as_secs() as f64 * 1e3 + f64::from(t.subsec_nanos()) / 1e6); // as Node's mtimeMs
                let kind = kind_of(name);
                totals[folder] += meta.len();
                kinds[kind] += meta.len();
                bytes += meta.len();
                all.push(Found { path, bytes: meta.len(), mtime, folder, kind, in_project });
            }
        }
        control.progress(Progress { folders: read, bytes, step: "" });
    }
    all.sort_by_key(|f| std::cmp::Reverse(f.bytes));
    let mut left = [TOP; KINDS.len()];
    all.retain(|f| {
        let top = left[f.kind] > 0;
        left[f.kind] = left[f.kind].saturating_sub(1);
        top || f.bytes >= BIG
            || f.kind == 0
            || folders[f.folder].name == "Downloads"
            || (f.kind == 1 && {
                let low = f.path.to_lowercase();
                SCREENSHOTS.iter().any(|s| low.contains(s))
            })
    });
    if all.len() > MAX_KEPT {
        return None;
    }
    let number = |n: u64| Value::number(n as f64);
    let file = |f: Found| Value::Arr(vec![Value::text(f.path), number(f.bytes), Value::number(f.mtime), number(f.folder as u64), Value::Bool(f.in_project)]);
    Some(Value::Obj(vec![
        ("files".into(), Value::Arr(all.into_iter().map(file).collect())),
        ("kinds".into(), Value::Obj(KINDS.iter().zip(kinds).map(|((name, _), n)| ((*name).into(), number(n))).collect())),
        ("folders".into(), Value::Arr(totals.into_iter().map(number).collect())),
        ("partial".into(), Value::Bool(partial)),
    ]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runs::{Runs, State};
    use std::time::Duration;

    #[test]
    fn what_is_refused() {
        let parsed = |body: String| parse(&Value::parse(&body).unwrap());
        let path = Value::text(std::env::temp_dir().to_str().unwrap()).write();
        let one = format!(r#"{{"name":"a","path":{path}}}"#);
        assert!(parsed(format!(r#"{{"kind":"storage-walk","folders":[{one}]}}"#)).is_ok());
        assert!(parsed(format!(r#"{{"kind":"storage-walk","folders":[{one}],"secs":1}}"#)).is_err());
        for bad in ["[]".to_string(), r#"[{"name":"a","path":"tmp"}]"#.to_string(), format!(r#"[{{"path":{path}}}]"#), format!("[{}]", [one.as_str(); 13].join(","))] {
            assert!(parsed(format!(r#"{{"kind":"storage-walk","folders":{bad}}}"#)).is_err(), "{bad}");
        }
    }

    #[test]
    fn everything_is_counted_and_project_files_are_marked() {
        static TABLE: Runs = Runs::new();
        let dir = std::env::temp_dir().join(format!("kesherd-storage-{}", std::process::id()));
        for (file, size) in [("a.MP4", 3), ("game/Game.uproject", 1), ("game/Saved/s", 50), ("game/b.txt", 2), ("node_modules/x", 60), (".hidden", 70)] {
            let path = dir.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::File::create(path).unwrap().set_len(size).unwrap();
        }
        let run = |limits| {
            let folders = vec![Folder { name: "Documents".into(), path: dir.clone() }];
            let id = TABLE.start("test", move |control| scan(&folders, limits, control)).unwrap();
            let State::Done(walk) = TABLE.follow(id, Duration::from_secs(10)).unwrap().state else { panic!("not done") };
            (*walk).clone()
        };
        let walk = run(LIMITS);
        assert_eq!(walk.get("folders").unwrap().write(), "[6]");
        assert_eq!(walk.get("kinds").unwrap().get("video"), Some(&Value::number(3.0)));
        let Some(Value::Arr(files)) = walk.get("files") else { panic!() };
        assert_eq!(files.len(), 3);
        assert_eq!(files.iter().filter(|f| matches!(f, Value::Arr(f) if f[4] == Value::Bool(true))).count(), 2);
        assert_eq!(run(Limits { secs: 0, ..LIMITS }).get("partial"), Some(&Value::Bool(true)));
        fs::remove_dir_all(&dir).unwrap();
    }
}
