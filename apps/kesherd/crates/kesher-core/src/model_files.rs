//! The `models-delete` and `models-move` runs (K72; docs/KESHERD.md, "Model files"): the app's delete and move of model
//! files, after its own checks and the user's confirmation. kesherd derives the model folders itself; a request only
//! chooses a file inside the app's models folder, or one of the folders `config.json` lists to read models from.

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use crate::download;
use crate::guard;
use crate::json::Value;
use crate::runs::{Control, Progress};

/// One checked delete: the file and the other parts of a split model.
#[derive(Debug, PartialEq)]
pub struct Delete {
    root: PathBuf,
    files: Vec<PathBuf>,
}

/// The app's models folder, resolved.
fn models(app: &Path) -> Option<PathBuf> {
    fs::canonicalize(download::root_folder(app, "models")?).ok()
}

/// `name-00001-of-00004.gguf` as (`name`, `00004`) (routes/models.ts `modelParts`).
fn split_name(name: &str) -> Option<(&str, &str)> {
    let lower = name.to_ascii_lowercase();
    let stem = lower.strip_suffix(".gguf")?;
    // `-00001-of-00004` is the last 15 bytes.
    let at = stem.len().checked_sub(15)?;
    let tail = stem.as_bytes().get(at..)?;
    let digits = |from: usize| tail[from..from + 5].iter().all(u8::is_ascii_digit);
    if tail[0] != b'-' || !digits(1) || &tail[6..10] != b"-of-" || !digits(10) {
        return None;
    }
    Some((&name[..at], &name[at + 10..at + 15]))
}

/// `{"kind": "models-delete", "path"}`: a model file under the app's models folder, links resolved.
pub fn parse_delete(body: &Value, app: Option<&Path>) -> Result<Delete, &'static str> {
    let app = app.ok_or("model files need the app's data folder")?;
    let path = body.get("path").and_then(Value::as_str).map(Path::new).ok_or("path is required")?;
    let root = models(app).ok_or("no models folder")?;
    let name = path.file_name().and_then(|n| n.to_str()).ok_or("not a file")?;
    let dir = path.parent().filter(|_| path.is_absolute()).and_then(|d| fs::canonicalize(d).ok()).filter(|d| d.starts_with(&root)).ok_or("only models in the models folder")?;
    let file = dir.join(name);
    if !fs::symlink_metadata(&file).is_ok_and(|m| m.is_file()) || guard::secret(&file) || !download::taken_type("models", name) {
        return Err("not a model file");
    }
    let mut files = vec![file];
    if let Some((head, total)) = split_name(name) {
        let same = |other: &str| split_name(other).is_some_and(|(h, t)| h == head && t == total);
        for entry in fs::read_dir(&dir).map_err(|_| "the folder cannot be read")?.flatten() {
            let path = entry.path();
            if path != files[0] && entry.file_name().to_str().is_some_and(same) && entry.file_type().is_ok_and(|t| t.is_file()) {
                files.push(path);
            }
        }
    }
    Ok(Delete { root, files })
}

/// Removes the files, then the folders left empty up to the models folder: `{"freed", "files"}`.
pub fn delete(job: &Delete) -> Option<Value> {
    let mut freed = 0;
    for file in &job.files {
        let size = fs::symlink_metadata(file).map_or(0, |m| m.len());
        fs::remove_file(file).ok()?;
        freed += size;
    }
    let mut dir = job.files.first()?.parent();
    while let Some(d) = dir.filter(|d| d.starts_with(&job.root) && *d != job.root) {
        if fs::remove_dir(d).is_err() {
            break;
        }
        dir = d.parent();
    }
    Some(Value::Obj(vec![("freed".into(), Value::number(freed as f64)), ("files".into(), Value::number(job.files.len() as f64))]))
}

/// One checked move.
#[derive(Debug, PartialEq)]
pub struct Move {
    from: PathBuf,
    to: PathBuf,
}

/// `{"kind": "models-move", "from"}`: one of `config.json`'s model folders, into the models folder.
pub fn parse_move(body: &Value, app: Option<&Path>) -> Result<Move, &'static str> {
    let app = app.ok_or("model files need the app's data folder")?;
    let from = body.get("from").and_then(Value::as_str).ok_or("from is required")?;
    let config = fs::read_to_string(app.join("config.json")).ok().and_then(|t| Value::parse(&t));
    let listed = matches!(config.as_ref().and_then(|c| c.get("modelFolders")), Some(Value::Arr(f)) if f.iter().any(|f| f.get("folder").and_then(Value::as_str) == Some(from)));
    if !listed {
        return Err("not one of the folders models are read from");
    }
    let to = download::root_folder(app, "models").ok_or("no models folder")?;
    fs::create_dir_all(&to).map_err(|_| "no models folder")?;
    let (Ok(from), Ok(to)) = (fs::canonicalize(from), fs::canonicalize(to)) else { return Err("the folder is not there") };
    if from.starts_with(&to) || to.starts_with(&from) {
        return Err("the two folders must not be inside each other");
    }
    Ok(Move { from, to })
}

/// Every file under `dir` with its size; no link is followed.
fn files_under(dir: &Path, out: &mut Vec<(PathBuf, u64)>) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => files_under(&entry.path(), out),
            Ok(kind) if kind.is_file() => out.push((entry.path(), entry.metadata().map_or(0, |m| m.len()))),
            _ => {}
        }
    }
}

fn same_bytes(a: &Path, b: &Path, control: &Control) -> io::Result<bool> {
    let (mut a, mut b) = (File::open(a)?, File::open(b)?);
    if a.metadata()?.len() != b.metadata()?.len() {
        return Ok(false);
    }
    let (mut left, mut right) = (vec![0; 1 << 20], vec![0; 1 << 20]);
    loop {
        if control.cancelled() {
            return Ok(false);
        }
        let n = a.read(&mut left)?;
        if n == 0 {
            return Ok(true);
        }
        b.read_exact(&mut right[..n])?;
        if left[..n] != right[..n] {
            return Ok(false);
        }
    }
}

/// A copy to another drive: into a new temporary file, checked, then given the name.
fn copy_over(from: &Path, to: &Path, control: &Control) -> io::Result<()> {
    let mut name = to.as_os_str().to_os_string();
    name.push(format!(".{}.kmove", std::process::id()));
    let temp = PathBuf::from(name);
    let copy = || -> io::Result<()> {
        let mut source = File::open(from)?;
        let mut target = File::options().write(true).create_new(true).open(&temp)?;
        let mut buffer = vec![0; 1 << 20];
        let mut written = 0;
        loop {
            if control.cancelled() {
                return Err(io::Error::other("cancelled"));
            }
            let n = source.read(&mut buffer)?;
            if n == 0 {
                break;
            }
            target.write_all(&buffer[..n])?;
            written += n as u64;
        }
        target.sync_all()?;
        if written != source.metadata()?.len() || fs::symlink_metadata(to).is_ok() {
            return Err(io::Error::other("not the same"));
        }
        fs::rename(&temp, to)
    };
    let done = copy();
    if done.is_err() {
        let _ = fs::remove_file(&temp);
    }
    done
}

/// Moves one file; a file at the target is never written over, and the source goes only when it holds the same bytes.
fn move_one(from: &Path, to: &Path, control: &Control) -> io::Result<()> {
    fs::create_dir_all(to.parent().ok_or_else(|| io::Error::other("no folder"))?)?;
    if fs::symlink_metadata(to).is_ok() {
        return if same_bytes(from, to, control)? { fs::remove_file(from) } else { Err(io::Error::other("another file is there")) };
    }
    match fs::rename(from, to) {
        Err(e) if e.kind() == io::ErrorKind::CrossesDevices => {
            copy_over(from, to, control)?;
            fs::remove_file(from)
        }
        other => other,
    }
}

/// File by file; the progress is files done and their bytes. A file that could not be moved stays and is listed:
/// `{"files", "bytes", "kept": [relative paths]}`.
pub fn run_move(job: &Move, control: &Control) -> Option<Value> {
    let mut list = Vec::new();
    files_under(&job.from, &mut list);
    let (mut done, mut bytes, mut kept) = (0u64, 0u64, Vec::new());
    for (file, size) in &list {
        if control.cancelled() {
            break;
        }
        let rel = file.strip_prefix(&job.from).ok()?;
        // A key or a password that happens to lie there stays.
        if guard::secret(file) || move_one(file, &job.to.join(rel), control).is_err() {
            kept.push(Value::text(rel.to_string_lossy().into_owned()));
        }
        done += 1;
        bytes += size;
        control.progress(Progress { folders: done, bytes, ..Progress::default() });
    }
    Some(Value::Obj(vec![("files".into(), Value::number(done as f64)), ("bytes".into(), Value::number(bytes as f64)), ("kept".into(), Value::Arr(kept))]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runs::{Runs, State};
    use std::time::Duration;

    fn app(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kesher-models-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("models/chat/repo")).unwrap();
        fs::canonicalize(dir).unwrap()
    }

    fn body(key: &str, value: &Path) -> Value {
        Value::Obj(vec![(key.into(), Value::text(value.to_str().unwrap()))])
    }

    #[test]
    fn a_split_model_goes_whole_with_its_empty_folders_and_nothing_outside_does() {
        let app = app("delete");
        let dir = app.join("models/chat/repo");
        for name in ["m-00001-of-00002.gguf", "m-00002-of-00002.gguf"] {
            fs::write(dir.join(name), b"12").unwrap();
        }
        fs::write(app.join("config.json"), b"{}").unwrap();
        fs::write(app.join("outside.gguf"), b"mine").unwrap();
        for bad in [app.join("outside.gguf"), app.join("config.json"), app.join("models/chat/../../outside.gguf"), dir.join("no.gguf"), PathBuf::from("m.gguf")] {
            assert!(parse_delete(&body("path", &bad), Some(&app)).is_err(), "{}", bad.display());
        }
        let job = parse_delete(&body("path", &dir.join("m-00001-of-00002.gguf")), Some(&app)).unwrap();
        assert_eq!(delete(&job).unwrap().write(), r#"{"freed":4,"files":2}"#);
        assert!(app.join("models").is_dir() && !app.join("models/chat").exists() && app.join("outside.gguf").exists());
    }

    #[test]
    fn a_move_takes_a_listed_folder_and_never_writes_over_a_different_file() {
        let app = app("move");
        let from = app.join("old");
        fs::create_dir_all(from.join("sub")).unwrap();
        for (name, data) in [("sub/a.gguf", "aa"), ("same.gguf", "ss"), ("other.gguf", "old"), (".env", "k")] {
            fs::write(from.join(name), data).unwrap();
        }
        fs::write(app.join("models/same.gguf"), "ss").unwrap();
        fs::write(app.join("models/other.gguf"), "new").unwrap();
        let config = Value::Obj(vec![("modelFolders".into(), Value::Arr(vec![body("folder", &from)]))]);
        fs::write(app.join("config.json"), config.write()).unwrap();
        assert!(parse_move(&body("from", &app.join("models/chat")), Some(&app)).is_err());
        let job = parse_move(&body("from", &from), Some(&app)).unwrap();
        static RUNS: Runs = Runs::new();
        let id = RUNS.start("models-move", move |control| run_move(&job, control)).unwrap();
        let State::Done(result) = RUNS.follow(id, Duration::from_secs(10)).unwrap().state else { panic!() };
        let Some(Value::Arr(kept)) = result.get("kept") else { panic!() };
        assert_eq!(kept.len(), 2, "{}", result.write());
        assert_eq!(fs::read(app.join("models/sub/a.gguf")).unwrap(), b"aa");
        assert!(!from.join("same.gguf").exists() && from.join("other.gguf").exists() && from.join(".env").exists());
        assert_eq!(fs::read(app.join("models/other.gguf")).unwrap(), b"new");
    }
}
