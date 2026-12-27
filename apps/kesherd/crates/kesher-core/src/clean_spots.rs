//! The `clean-spots` run (K81; docs/KESHERD.md, "The cleaner's delete"): the delete behind `POST /api/storage/clean`,
//! as `cleanSpotsNow` of packages/core/src/pc-clean.ts does it, after the app's own checks. kesherd derives the folders
//! from its own environment and takes only the places that need no program closed. A request names places by id and
//! repeats their folders: the two lists must be equal, so no request chooses what is deleted. Change both sides
//! together.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::json::Value;
use crate::runs::Control;

const DAY_MS: f64 = 86_400_000.0;

struct Spot {
    id: &'static str,
    dirs: Vec<PathBuf>,
    older_ms: f64,
}

/// pc-clean.ts's `cleanSpots` without the places that have `closeFirst` (which programs run is the app's check), in its
/// order. `None` when the environment does not give full paths.
fn spots(var: &dyn Fn(&str) -> Option<String>, windows: bool) -> Option<Vec<Spot>> {
    let full = |p: PathBuf| p.is_absolute().then_some(p);
    if !windows {
        let cache = full(PathBuf::from(var("HOME")?))?.join(".cache");
        let thumbs = cache.join("thumbnails");
        return Some(vec![Spot { id: "cache", dirs: vec![cache], older_ms: DAY_MS }, Spot { id: "thumbs", dirs: vec![thumbs], older_ms: 0.0 }]);
    }
    let local = match var("LOCALAPPDATA") {
        Some(local) => full(PathBuf::from(local))?,
        None => full(PathBuf::from(var("USERPROFILE")?))?.join("AppData").join("Local"),
    };
    let temp = match var("TEMP") {
        Some(temp) => full(PathBuf::from(temp))?,
        None => local.join("Temp"),
    };
    let at = |parts: &[&str]| parts.iter().fold(local.clone(), |p, part| p.join(part));
    Some(vec![
        Spot { id: "temp", dirs: vec![temp], older_ms: DAY_MS },
        Spot {
            id: "shaders",
            dirs: vec![at(&["NVIDIA", "DXCache"]), at(&["NVIDIA", "GLCache"]), at(&["D3DSCache"]), at(&["AMD", "DxCache"]), at(&["AMD", "DxcCache"]), at(&["AMD", "GLCache"])],
            older_ms: 0.0,
        },
        Spot { id: "crash", dirs: vec![at(&["CrashDumps"]), at(&["Microsoft", "Windows", "WER", "ReportArchive"])], older_ms: 0.0 },
    ])
}

/// One checked delete: the folders (their contents go, they stay) with the age a file must have.
#[derive(Debug, PartialEq)]
pub struct Clean {
    dirs: Vec<(PathBuf, f64)>,
}

/// `{"kind": "clean-spots", "ids": [..], "dirs": [{"path", "olderThanMs"}]}`.
pub fn parse(body: &Value) -> Result<Clean, &'static str> {
    checked(body, &|name| std::env::var(name).ok(), cfg!(windows))
}

fn checked(body: &Value, var: &dyn Fn(&str) -> Option<String>, windows: bool) -> Result<Clean, &'static str> {
    let Some(Value::Arr(ids)) = body.get("ids") else { return Err("ids is required") };
    let Some(Value::Arr(sent)) = body.get("dirs") else { return Err("dirs is required") };
    let all = spots(var, windows).ok_or("the cleaner's folders are not full paths")?;
    let ids: Vec<&str> = ids.iter().filter_map(Value::as_str).collect();
    if ids.is_empty() || ids.iter().any(|id| !all.iter().any(|s| s.id == *id)) {
        return Err("not a place kesherd cleans");
    }
    let dirs: Vec<(PathBuf, f64)> = all.iter().filter(|s| ids.contains(&s.id)).flat_map(|s| s.dirs.iter().map(|d| (d.clone(), s.older_ms))).collect();
    let same = sent.len() == dirs.len()
        && sent.iter().zip(&dirs).all(|(s, (path, older))| {
            s.get("path").and_then(Value::as_str) == path.to_str() && s.get("olderThanMs").and_then(Value::as_f64) == Some(*older)
        });
    if !same {
        return Err("the app's folders are not kesherd's");
    }
    // The app's walk goes through a folder that is itself a link; kesherd does not.
    if dirs.iter().any(|(d, _)| fs::symlink_metadata(d).is_ok_and(|m| is_link(&m))) {
        return Err("a folder to clean is a link");
    }
    Ok(Clean { dirs })
}

#[derive(Default)]
struct Done {
    freed: u64,
    skipped: u64,
}

/// Whether Node's `readdir` calls it a link: on Windows any reparse point.
fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const REPARSE_POINT: u32 = 0x400;
        meta.file_attributes() & REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

/// Milliseconds since `modified`; negative for a time after `now`.
fn age_ms(modified: SystemTime, now: SystemTime) -> f64 {
    let ms = |t: SystemTime| t.duration_since(UNIX_EPOCH).map_or_else(|e| -e.duration().as_secs_f64(), |d| d.as_secs_f64()) * 1000.0;
    ms(now) - ms(modified)
}

/// Empties `dir` of files at least `older_ms` old; true when nothing was left in it. Links are never followed or removed.
fn clean(dir: &Path, older_ms: f64, now: SystemTime, cancelled: &dyn Fn() -> bool, done: &mut Done) -> bool {
    let mut empty = true;
    // A folder that cannot be read counts as empty: removing it then fails by itself.
    let Ok(entries) = fs::read_dir(dir) else { return true };
    for entry in entries {
        if cancelled() {
            return false;
        }
        // A name that is not text is left: Node cannot name it either.
        let Ok(entry) = entry else {
            empty = false;
            continue;
        };
        // An entry that cannot be looked at is left, as a link is.
        if entry.metadata().map_or(true, |m| is_link(&m)) || entry.file_name().to_str().is_none() {
            empty = false;
            continue;
        }
        let path = entry.path();
        let Ok(kind) = entry.file_type() else {
            empty = false;
            continue;
        };
        if kind.is_dir() {
            if !clean(&path, older_ms, now, cancelled, done) || fs::remove_dir(&path).is_err() {
                empty = false;
            }
        } else if kind.is_file() {
            let old = fs::metadata(&path).ok().filter(|m| m.modified().is_ok_and(|t| age_ms(t, now) >= older_ms));
            let Some(meta) = old else {
                empty = false;
                continue;
            };
            match fs::remove_file(&path) {
                Ok(()) => done.freed += meta.len(),
                // Already gone: Node's `rm` with `force` counts it too.
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => done.freed += meta.len(),
                Err(_) => {
                    done.skipped += 1;
                    empty = false;
                }
            }
        }
    }
    empty
}

/// Does the delete: `{"freed", "skipped"}`.
pub fn run(job: &Clean, control: &Control) -> Option<Value> {
    Some(delete(job, &|| control.cancelled()))
}

fn delete(job: &Clean, cancelled: &dyn Fn() -> bool) -> Value {
    let now = SystemTime::now();
    let mut done = Done::default();
    for (dir, older_ms) in &job.dirs {
        clean(dir, *older_ms, now, cancelled, &mut done);
    }
    Value::Obj(vec![("freed".into(), Value::number(done.freed as f64)), ("skipped".into(), Value::number(done.skipped as f64))])
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn home(path: &str) -> impl Fn(&str) -> Option<String> + '_ {
        move |name| (name == "HOME").then(|| path.to_string())
    }

    fn body(ids: &str, dirs: &str) -> Value {
        Value::parse(&format!("{{\"ids\":[{ids}],\"dirs\":[{dirs}]}}")).unwrap()
    }

    #[test]
    fn only_kesherds_own_places_and_the_same_folders() {
        let env = home("/home/u");
        let cache = r#"{"path":"/home/u/.cache","olderThanMs":86400000}"#;
        assert_eq!(checked(&body("\"cache\"", cache), &env, false).unwrap().dirs, vec![(PathBuf::from("/home/u/.cache"), DAY_MS)]);
        for (ids, dirs) in [
            ("", ""),
            ("\"chrome\"", cache),
            ("\"cache\",\"nothing\"", cache),
            ("\"cache\"", ""),
            ("\"cache\"", r#"{"path":"/home/u","olderThanMs":86400000}"#),
            ("\"cache\"", r#"{"path":"/home/u/.cache","olderThanMs":0}"#),
        ] {
            assert!(checked(&body(ids, dirs), &env, false).is_err(), "{ids} {dirs}");
        }
        assert!(checked(&body("\"cache\"", cache), &home("relative"), false).is_err());
        assert!(checked(&body("\"cache\"", cache), &|_| None, false).is_err());
    }

    #[test]
    fn a_folder_that_is_itself_a_link_is_refused() {
        let dir = std::env::temp_dir().join(format!("kesherd-clean-root-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("target")).unwrap();
        std::os::unix::fs::symlink(dir.join("target"), dir.join(".cache")).unwrap();
        let at = dir.to_str().unwrap().to_string();
        let sent = format!(r#"{{"path":"{at}/.cache","olderThanMs":86400000}}"#);
        assert_eq!(checked(&body("\"cache\"", &sent), &home(&at), false), Err("a folder to clean is a link"));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn old_files_go_and_links_new_files_and_the_folder_stay() {
        let dir = std::env::temp_dir().join(format!("kesherd-clean-spots-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let (spot, other) = (dir.join("spot"), dir.join("other"));
        fs::create_dir_all(spot.join("sub/deeper")).unwrap();
        fs::create_dir_all(spot.join("kept")).unwrap();
        fs::create_dir_all(&other).unwrap();
        let old = SystemTime::now() - std::time::Duration::from_secs(48 * 3600);
        for (path, size) in [(spot.join("a"), 10), (spot.join("sub/deeper/c"), 3000), (spot.join("kept/new"), 7), (other.join("mine"), 5)] {
            fs::write(&path, vec![0u8; size]).unwrap();
            if !path.ends_with("new") {
                fs::File::options().write(true).open(&path).unwrap().set_modified(old).unwrap();
            }
        }
        std::os::unix::fs::symlink(&other, spot.join("to-folder")).unwrap();
        std::os::unix::fs::symlink(other.join("mine"), spot.join("to-file")).unwrap();
        let job = Clean { dirs: vec![(spot.clone(), DAY_MS), (dir.join("missing"), 0.0)] };
        let result = delete(&job, &|| false).write();
        assert_eq!(result, r#"{"freed":3010,"skipped":0}"#);
        assert!(!spot.join("sub").exists() && !spot.join("a").exists());
        assert!(spot.join("kept/new").exists() && spot.join("to-folder").exists() && spot.join("to-file").exists());
        assert!(other.join("mine").exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
