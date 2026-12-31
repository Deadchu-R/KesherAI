//! The model folders' change and the phone's model list (K72, K73), as `PUT /api/models/folders` and
//! `/api/models/phone` of packages/core/src/routes/models.ts have them: change them together. Library only: nothing
//! calls it yet, and the caller saves the settings. `tests/model_library.rs` replays the cases of `llama-routes.jsonl`.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use crate::agent_rules::{found, pattern};
use crate::engines::gguf::ModelFolder;
use crate::engines::js::encode_component;
use crate::hash::sha256;
use crate::json::Value;

/// The refusal of a change asked by another device (403).
pub const ONLY_HERE: &str = "Model folders can only be changed on this computer.";
/// The largest model a phone is offered.
pub const PHONE_MAX_BYTES: u64 = 2_093_796_556; // 1.95 GiB, rounded down
const PHONE_MIN_BYTES: u64 = 50 * 1024 * 1024;

/// The model folders as the settings hold them.
#[derive(Debug, Clone)]
pub struct ModelDirs {
    /// Where downloads go now.
    pub models_dir: PathBuf,
    /// The user's own download folder (`modelsDir`), when set.
    pub chosen: Option<String>,
    /// The extra folders models are read from.
    pub folders: Vec<ModelFolder>,
}

/// `assertWritableFolder`.
fn writable(folder: &Path) -> Result<(), String> {
    let shown = folder.display();
    if !folder.is_dir() {
        return Err(format!("{shown} is not a folder on this computer."));
    }
    let probe = folder.join(format!(".kesher-write-test-{}", std::process::id()));
    fs::OpenOptions::new().write(true).create_new(true).open(&probe).map_err(|_| format!("KesherAI cannot write to {shown}."))?;
    let _ = fs::remove_file(&probe);
    Ok(())
}

/// The change of a `PUT` body `{ modelsDir?, folders? }`. A refusal (400) changes nothing.
///
/// # Errors
/// The TypeScript's texts, or the disk's.
pub fn change_folders(root: &Path, now: &ModelDirs, body: &Value) -> Result<ModelDirs, String> {
    let mut next = now.clone();
    if let Some(wanted) = body.get("modelsDir") {
        // The old download folder stays a folder models are read from.
        let before = next.models_dir.clone();
        let has_files = fs::read_dir(&before).is_ok_and(|mut entries| entries.next().is_some());
        if has_files && !next.folders.iter().any(|f| f.folder == before) {
            next.folders.push(ModelFolder { folder: before, source: "Earlier download folder".into() });
        }
        if let Some(dir) = wanted.as_str().filter(|d| !d.is_empty()) {
            fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            writable(Path::new(dir))?;
            next.chosen = Some(dir.to_string());
            next.models_dir = PathBuf::from(dir);
        } else if matches!(wanted, Value::Null | Value::Str(_)) {
            next.chosen = None;
            next.models_dir = root.join("models");
        } else {
            return Err("modelsDir is a folder's path or null.".into());
        }
    }
    if let Some(Value::Arr(items)) = body.get("folders") {
        let mut list: Vec<ModelFolder> = Vec::new();
        for item in items {
            let folder = item.get("folder").and_then(Value::as_str).unwrap_or_default();
            if !Path::new(folder).is_dir() {
                return Err(format!("Not a folder: {folder}"));
            }
            if !list.iter().any(|f| f.folder == Path::new(folder)) {
                let source = item.get("source").and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or("Folder");
                list.push(ModelFolder { folder: folder.into(), source: source.into() });
            }
        }
        next.folders = list;
    }
    Ok(next)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.into(), v)).collect())
}

/// `{ modelsDir, defaultDir, folders }`.
pub fn folders_answer(root: &Path, dirs: &ModelDirs) -> Value {
    let text = |p: &Path| Value::text(p.to_string_lossy().as_ref());
    let folders = dirs.folders.iter().map(|f| object(vec![("folder", text(&f.folder)), ("source", Value::text(f.source.as_str()))])).collect();
    object(vec![("modelsDir", text(&dirs.models_dir)), ("defaultDir", text(&root.join("models"))), ("folders", Value::Arr(folders))])
}

/// A model a phone can download.
#[derive(Debug, Clone, PartialEq)]
pub struct PhoneModel {
    /// 16 hex characters of the path's SHA-256.
    pub id: String,
    /// The file's name without `.gguf`.
    pub name: String,
    pub size: u64,
    pub path: PathBuf,
}

/// `phoneModels` of `files`: the download folder's files, then the added folders' models. Smallest first.
pub fn phone_models(models_dir: &Path, files: &[PathBuf]) -> Vec<PhoneModel> {
    static SKIP: OnceLock<RegexMatcher> = OnceLock::new();
    static SKIP_DIR: OnceLock<RegexMatcher> = OnceLock::new();
    let skip = SKIP.get_or_init(|| pattern(r"mmproj|embed|whisper|vae|clip|t5xxl|-\d{5}-of-\d{5}|qwen[-_ ]?image|flux|sdxl|stable[-_]?diffusion|wan2|z[-_]?image|umt5", true));
    let skip_dir = SKIP_DIR.get_or_init(|| pattern(r"[\\/](image|image-support|video|loras)[\\/]", true));
    let mut seen: Vec<&Path> = Vec::new();
    let mut out = Vec::new();
    for path in files {
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let stem = name.len().checked_sub(5).filter(|&at| name.get(at..).is_some_and(|end| end.eq_ignore_ascii_case(".gguf"))).map(|at| &name[..at]);
        let Some(stem) = stem else { continue };
        if seen.contains(&path.as_path()) || found(skip, &name) {
            continue;
        }
        seen.push(path);
        let shown = path.strip_prefix(models_dir).unwrap_or(path).to_string_lossy();
        if found(skip_dir, &format!("/{shown}")) {
            continue;
        }
        let size = fs::metadata(path).map_or(0, |m| m.len());
        if !(PHONE_MIN_BYTES..=PHONE_MAX_BYTES).contains(&size) {
            continue;
        }
        let id = sha256(path.to_string_lossy().as_bytes()).chars().take(16).collect();
        out.push(PhoneModel { id, name: stem.to_string(), size, path: path.clone() });
    }
    out.sort_by_key(|m| m.size);
    out
}

/// What `GET /api/models/phone/<id>` sends: the status, the headers and the bytes of the file, first and last.
#[derive(Debug, PartialEq)]
pub struct PhonePart {
    pub status: u16,
    pub headers: Vec<(&'static str, String)>,
    pub bytes: Option<(u64, u64)>,
}

/// The part of a model that a `Range` header asks for. A range that ends before it starts is also refused (416).
pub fn phone_part(model: &PhoneModel, range: Option<&str>) -> PhonePart {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let range = range.and_then(|r| r.strip_prefix("bytes=")?.split_once('-')).filter(|(a, b)| digits(a) && (b.is_empty() || digits(b)));
    let number = |s: &str| s.parse::<u64>().unwrap_or(u64::MAX);
    let size = model.size;
    let start = range.map_or(0, |(a, _)| number(a));
    let end = range.filter(|(_, b)| !b.is_empty()).map_or(size.saturating_sub(1), |(_, b)| number(b).min(size.saturating_sub(1)));
    if start >= size || end < start {
        return PhonePart { status: 416, headers: vec![("content-range", format!("bytes */{size}"))], bytes: None };
    }
    let mut headers = vec![
        ("accept-ranges", "bytes".into()),
        ("content-length", (end - start + 1).to_string()),
        ("etag", format!("\"{}-{size}\"", model.id)),
        ("content-disposition", format!("attachment; filename=\"{}.gguf\"", encode_component(&model.name))),
        ("content-type", "application/octet-stream".into()),
    ];
    if range.is_some() {
        headers.push(("content-range", format!("bytes {start}-{end}/{size}")));
    }
    PhonePart { status: if range.is_some() { 206 } else { 200 }, headers, bytes: Some((start, end)) }
}
