//! Moves queued for the KesherAI Unity package (`queueUnityMoves` in routes/unity-scene.ts and `mergeMoves`; GE2.3):
//! checked, merged with those waiting and written whole or not at all to `KesherAI/pending-moves.json`. Change it with
//! the TypeScript. As there, a link that leaves the project is refused at any folder on the way, and a queue
//! file that cannot be read is never written over. Stricter than it: the queue file read has a size limit. Library only, no endpoint.

use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use kesher_core::json::Value;

use crate::unity_edit::{fold, text};

/// The most moves of one request.
const MAX_MOVES: usize = 5000;
/// The largest queue file read.
const MAX_FILE: u64 = 32 * 1024 * 1024;
const NOT_PROJECT: &str = "That folder is not a Unity project (no Assets and ProjectSettings).";
const BAD_SCENE: &str = "A .unity file under Assets/ or Packages/.";

/// One queue is read, merged and written at a time.
static QUEUE: Mutex<()> = Mutex::new(());

/// Called before a write that queues something, to keep the scene and the queue: the project, the scene's path in it and
/// the two files. An error stops the write.
pub type Keep<'a> = dyn FnMut(&Path, &str, &[PathBuf]) -> Result<(), String> + 'a;

/// Whether the deepest existing part of `path` is inside `dir` (a link on the way may not lead outside).
fn stays_inside(dir: &Path, path: &Path) -> bool {
    let Ok(root) = dir.canonicalize() else { return false };
    path.ancestors().find(|p| p.symlink_metadata().is_ok()).is_some_and(|p| p.canonicalize().is_ok_and(|real| real.starts_with(&root)))
}

/// The project folder and the scene's path in it.
fn paths(project: &str, scene: &str) -> Result<(PathBuf, String), &'static str> {
    if project.is_empty() {
        return Err(NOT_PROJECT);
    }
    let dir = fold(&std::path::absolute(project).map_err(|_| NOT_PROJECT)?);
    if !dir.join("Assets").exists() || !dir.join("ProjectSettings").exists() {
        return Err(NOT_PROJECT);
    }
    let rel = scene.replace('\\', "/");
    let lower = rel.to_ascii_lowercase();
    let under = ["assets/", "packages/"].iter().any(|top| lower.strip_prefix(top).is_some_and(|rest| rest.len() > ".unity".len() && rest.ends_with(".unity")));
    if !under || rel.split('/').any(|p| p == "..") || rel.chars().any(char::is_control) || !stays_inside(&dir, &fold(&dir.join(&rel))) {
        return Err(BAD_SCENE);
    }
    Ok((dir, rel))
}

/// `/^-?\d{1,20}(:-?\d{1,20})?$/`.
fn object_id(id: &str) -> bool {
    let number = |s: &str| {
        let digits = s.strip_prefix('-').unwrap_or(s);
        (1..=20).contains(&digits.len()) && digits.bytes().all(|b| b.is_ascii_digit())
    };
    id.split(':').count() <= 2 && id.split(':').all(number)
}

/// Whether `value[key]` is exactly `n` finite numbers.
fn numbers(value: Option<&Value>, key: &str, n: usize) -> bool {
    matches!(value.and_then(|v| v.get(key)), Some(Value::Arr(a)) if a.len() == n && a.iter().all(|x| matches!(x, Value::Num(t) if t.parse::<f64>().is_ok_and(f64::is_finite))))
}

fn id_text(value: &Value) -> String {
    text(value.get("id"))
}

/// The move as it is queued, or `None` when its id or numbers are bad.
fn checked(value: &Value) -> Option<Vec<(String, Value)>> {
    let (from, to) = (value.get("from"), value.get("to"));
    let good = object_id(&id_text(value))
        && numbers(to, "position", 3)
        && numbers(to, "rotation", 4)
        && numbers(to, "scale", 3)
        && numbers(from, "position", 3)
        && numbers(from, "rotation", 4);
    let name: Vec<u16> = text(value.get("name")).encode_utf16().take(200).collect();
    let name = char::decode_utf16(name).filter_map(Result::ok).collect::<String>();
    good.then(|| {
        vec![
            ("id".to_string(), Value::text(id_text(value))),
            ("name".to_string(), Value::text(name)),
            ("from".to_string(), from.cloned().unwrap_or(Value::Null)),
            ("to".to_string(), to.cloned().unwrap_or(Value::Null)),
        ]
    })
}

/// `mergeMoves`: by id, the newest wins but keeps where the object was first moved from.
fn merge(list: &mut Vec<Value>, moves: Vec<Vec<(String, Value)>>) {
    let mut merged: Vec<(String, Value)> = Vec::new();
    for old in list.drain(..) {
        let id = id_text(&old);
        match merged.iter_mut().find(|m| m.0 == id) {
            Some(m) => m.1 = old,
            None => merged.push((id, old)),
        }
    }
    for mut new in moves {
        let id = new[0].1.as_str().unwrap_or_default().to_string();
        match merged.iter_mut().find(|m| m.0 == id) {
            Some(m) => {
                if let Some(from) = m.1.get("from").filter(|f| !matches!(f, Value::Null)) {
                    new[2].1 = from.clone();
                }
                m.1 = Value::Obj(new);
            }
            None => merged.push((id, Value::Obj(new))),
        }
    }
    list.extend(merged.into_iter().map(|m| m.1));
}

/// The waiting moves; none when there is no file yet.
fn waiting(file: &Path) -> Result<Vec<(String, Value)>, String> {
    const UNREADABLE: &str = "pending-moves.json cannot be read, so it was left as it is.";
    match file.symlink_metadata() {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Ok(m) if m.is_file() && m.len() <= MAX_FILE => {}
        _ => return Err(UNREADABLE.to_string()),
    }
    let mut bytes = Vec::new();
    fs::File::open(file).and_then(|f| f.take(MAX_FILE).read_to_end(&mut bytes)).map_err(|_| UNREADABLE)?;
    match Value::parse(&String::from_utf8_lossy(&bytes)) {
        Some(Value::Obj(scenes)) => Ok(scenes),
        _ => Err(UNREADABLE.to_string()),
    }
}

/// Writes beside the file and renames over it: the package in Unity never reads half of it.
fn write_whole(file: &Path, data: &[u8]) -> std::io::Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let mut name = file.as_os_str().to_owned();
    name.push(format!(".{}-{}.tmp", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    let tmp = PathBuf::from(name);
    let written = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .and_then(|mut f| f.write_all(data).and_then(|()| f.sync_all()))
        .and_then(|()| fs::rename(&tmp, file));
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written
}

/// Queues the moves (those with a bad id or numbers are dropped; at most 5000). Gives how many were queued and how many
/// wait for this scene.
///
/// # Errors
/// Not a Unity project or a scene in it, a queue that cannot be read, or a write that fails.
pub fn queue_unity_moves(project: &str, scene: &str, moves: &Value, keep: &mut Keep<'_>) -> Result<(usize, usize), String> {
    let (dir, rel) = paths(project, scene)?;
    let ok: Vec<_> = match moves {
        Value::Arr(list) => list.iter().take(MAX_MOVES).filter_map(checked).collect(),
        _ => Vec::new(),
    };
    let folder = dir.join("KesherAI");
    let _one = QUEUE.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    if !folder.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Err("KesherAI is a link or a file, not a folder; nothing was queued.".to_string());
    }
    let file = folder.join("pending-moves.json");
    if !ok.is_empty() {
        keep(&dir, &rel, &[dir.join(&rel), file.clone()])?;
    }
    let mut scenes = waiting(&file)?;
    let at = scenes.iter().position(|s| s.0 == rel).unwrap_or_else(|| {
        scenes.push((rel.clone(), Value::Arr(Vec::new())));
        scenes.len() - 1
    });
    let mut list = match std::mem::replace(&mut scenes[at].1, Value::Null) {
        Value::Arr(list) => list,
        _ => Vec::new(),
    };
    let queued = ok.len();
    merge(&mut list, ok);
    let count = list.len();
    scenes[at].1 = Value::Arr(list);
    let mut out = String::new();
    crate::unreal_checks::indented(&Value::Obj(scenes), " ", 0, &mut out);
    write_whole(&file, out.as_bytes()).map_err(|e| e.to_string())?;
    Ok((queued, count))
}
