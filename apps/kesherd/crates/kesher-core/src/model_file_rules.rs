//! The model files' checks (K72, K73), as packages/core/src/routes/models.ts (`vision`, `delete`, `move`, `local`) and
//! `allowedModelPath` of routes/engine.ts have them: change them together. The delete and the move themselves are
//! `model_files`' runs. Library only: nothing calls it yet. Stricter than the TypeScript in one way: a folder link
//! that leads out of a models folder does not count as inside it. `tests/model_file_rules.rs` replays the cases of
//! `llama-routes.jsonl`.

use std::fs;
use std::path::{Component, Path, PathBuf};

use kesher_base::json::Value;

/// Refusals, the TypeScript's texts.
pub const NOT_OURS_VISION: &str = "Only GGUF models KesherAI downloaded.";
pub const NO_VISION_FILE: &str = "This model's repository has no vision file (mmproj).";
pub const NOT_OURS_DELETE: &str = "Only models KesherAI downloaded can be deleted here (other apps' models stay as they are).";
pub const LOADED: &str = "This model is loaded. Load another one (or stop the engine) first.";
pub const NO_SUCH_FILE: &str = "No such model file.";
pub const SCAN_ONLY_HERE: &str = "Scanning runs only on this computer.";
pub const MOVE_ONLY_HERE: &str = "Models can only be moved on this computer.";

/// `path.resolve`: from the current folder, `.` and `..` folded by the letters alone.
fn resolve(path: &str) -> PathBuf {
    let mut out = std::env::current_dir().unwrap_or_default();
    for part in Path::new(path).components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Whether `path` is below `root` (not `root` itself), as the letters go. Windows ignores case.
fn below(root: &Path, path: &Path) -> bool {
    let folded = |p: &Path| if cfg!(windows) { PathBuf::from(p.to_string_lossy().to_lowercase()) } else { p.to_path_buf() };
    folded(path).strip_prefix(folded(root)).is_ok_and(|rest| !rest.as_os_str().is_empty())
}

/// `path` (already resolved) is below `root` by its letters, and so is its nearest existing folder on the disk.
fn within(root: &Path, path: &Path) -> bool {
    if !below(root, path) {
        return false;
    }
    let Some(there) = path.ancestors().skip(1).find(|a| a.exists()) else { return false };
    // A root that is not there yet holds no link to follow.
    if !below(root, there) && there != root {
        return true;
    }
    match (fs::canonicalize(root), fs::canonicalize(there)) {
        (Ok(root), Ok(there)) => there == root || below(&root, &there),
        _ => false,
    }
}

/// `allowedModelPath`: the path to use, when it is inside the download folder or an added folder.
pub fn allowed_model(path: &str, models_dir: &Path, folders: &[&Path]) -> Option<PathBuf> {
    let path = resolve(path);
    std::iter::once(models_dir).chain(folders.iter().copied()).any(|root| within(&resolve(&root.to_string_lossy()), &path)).then_some(path)
}

fn is_gguf(path: &Path) -> bool {
    path.to_string_lossy().to_ascii_lowercase().ends_with(".gguf")
}

/// `name-00001-of-00004.gguf` as (`name`, 1, `00004`).
fn split(name: &str) -> Option<(&str, u32, &str)> {
    let at = name.len().checked_sub(".gguf".len())?;
    if !name.get(at..)?.eq_ignore_ascii_case(".gguf") {
        return None;
    }
    let digits = |s: &str| s.len() == 5 && s.bytes().all(|b| b.is_ascii_digit());
    let stem = &name[..at];
    let of = stem.get(stem.len().checked_sub(5)?..)?;
    let rest = &stem[..stem.len() - 5];
    let of_at = rest.len().checked_sub(4)?;
    if !digits(of) || !rest.get(of_at..)?.eq_ignore_ascii_case("-of-") {
        return None;
    }
    let rest = &rest[..of_at];
    let index_at = rest.len().checked_sub(5)?;
    let index = rest.get(index_at..)?;
    let name = rest[..index_at].strip_suffix('-')?;
    digits(index).then(|| (name, index.parse().unwrap_or(0), of))
}

fn file_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// One row of the local list.
#[derive(Debug, Clone, PartialEq)]
pub struct ModelRow {
    pub path: String,
    pub name: String,
    pub size: u64,
    /// (parts here, parts in all) of a split model.
    pub parts: Option<(usize, u32)>,
}

/// `joinSplitModels`: each split model as one row with the whole size, pointing at its first part.
pub fn join_split_models(files: Vec<ModelRow>) -> Vec<ModelRow> {
    struct Group {
        key: (String, String),
        first: Option<ModelRow>,
        size: u64,
        have: Vec<u32>,
        at: usize,
    }
    let mut groups: Vec<Group> = Vec::new();
    let mut out = Vec::new();
    for file in files {
        let Some((prefix, index, of)) = split(&file.path) else {
            out.push(file);
            continue;
        };
        let key = (prefix.to_lowercase(), of.to_string());
        let at = groups.iter().position(|g| g.key == key).unwrap_or_else(|| {
            groups.push(Group { key, first: None, size: 0, have: Vec::new(), at: out.len() });
            out.push(file.clone()); // a place in the list, replaced below
            groups.len() - 1
        });
        let group = &mut groups[at];
        group.size += file.size;
        if !group.have.contains(&index) {
            group.have.push(index);
        }
        if index == 1 {
            group.first = Some(file);
        }
    }
    for group in groups {
        let mut row = group.first.unwrap_or_else(|| out[group.at].clone());
        if let Some((name, _, _)) = split(&row.name) {
            row.name = format!("{name}{}", &row.name[row.name.len() - ".gguf".len()..]);
        }
        row.size = group.size;
        row.parts = Some((group.have.len(), group.key.1.parse().unwrap_or(0)));
        out[group.at] = row;
    }
    out
}

/// One file of the local list as the host read it, KesherAI's own first, then the added folders'.
#[derive(Debug, Clone)]
pub struct LocalFile {
    pub row: ModelRow,
    pub source: String,
    pub gguf: bool,
    /// The share of a mixture-of-experts model read for one token.
    pub active_fraction: Option<f64>,
    /// The measured speed kept for this file name.
    pub measured: Option<Value>,
}

/// `GET /api/models/local`'s answer: every file with its estimate, split models as one row. `estimate` is
/// `estimatePerformance` on this computer (size, active share); a split model is estimated again by its whole size.
pub fn local_list(files: Vec<LocalFile>, estimate: impl Fn(u64, Option<f64>) -> Value) -> Value {
    let rows = join_split_models(files.iter().map(|f| f.row.clone()).collect());
    let list = rows.into_iter().filter_map(|row| {
        let file = files.iter().find(|f| f.row.path == row.path)?;
        let speed = match row.parts {
            Some(_) => estimate(row.size, None),
            None => estimate(row.size, file.active_fraction),
        };
        let mut members = vec![
            ("path".to_string(), Value::text(row.path.clone())),
            ("name".to_string(), Value::text(row.name.clone())),
            ("size".to_string(), Value::number(row.size as f64)),
            ("source".to_string(), Value::text(file.source.clone())),
            ("gguf".to_string(), Value::Bool(file.gguf)),
            ("estimate".to_string(), speed),
        ];
        members.extend(file.measured.clone().map(|m| ("measured".to_string(), m)));
        if let Some((have, of)) = row.parts {
            let parts = vec![("have".to_string(), Value::number(have as f64)), ("of".to_string(), Value::number(f64::from(of)))];
            members.push(("parts".to_string(), Value::Obj(parts)));
        }
        Some(Value::Obj(members))
    });
    Value::Arr(list.collect())
}

/// One folder the computer scan found.
#[derive(Debug, Clone)]
pub struct ScanFolder {
    pub folder: String,
    pub source: String,
    /// Each model as the scan gave it, with its `size`.
    pub models: Vec<Value>,
}

/// `POST /api/models/scan`'s answer. `added` are the folders already in the settings.
pub fn scan_answer(found: Vec<ScanFolder>, added: &[&str], estimate: impl Fn(f64) -> Value) -> Value {
    let size = |m: &Value| m.get("size").and_then(Value::as_f64).unwrap_or(0.0);
    let folders = found.into_iter().map(|r| {
        let total: f64 = r.models.iter().map(size).sum();
        let is_added = added.contains(&r.folder.as_str());
        let models = r.models.into_iter().map(|m| {
            let speed = estimate(size(&m));
            match m {
                Value::Obj(mut members) => {
                    members.retain(|(k, _)| k != "estimate");
                    members.push(("estimate".to_string(), speed));
                    Value::Obj(members)
                }
                other => other,
            }
        });
        Value::Obj(vec![
            ("folder".to_string(), Value::text(r.folder)),
            ("source".to_string(), Value::text(r.source)),
            ("added".to_string(), Value::Bool(is_added)),
            ("totalSize".to_string(), Value::number(total)),
            ("models".to_string(), Value::Arr(models.collect())),
        ])
    });
    Value::Arr(folders.collect())
}

/// The checks of `POST /api/models/delete` before `model_files` deletes. `loaded` is the engine's model: neither it
/// nor another part of it is deleted.
///
/// # Errors
/// The status (400, 404, 409) and the text.
pub fn delete_check(models_dir: &Path, path: &str, loaded: Option<&Path>) -> Result<PathBuf, (u16, &'static str)> {
    let root = resolve(&models_dir.to_string_lossy());
    let path = resolve(path);
    if !within(&root, &path) {
        return Err((400, NOT_OURS_DELETE));
    }
    let loaded = loaded.map(|l| resolve(&l.to_string_lossy()));
    if loaded.as_ref() == Some(&path) {
        return Err((409, LOADED));
    }
    if !path.is_file() {
        return Err((404, NO_SUCH_FILE));
    }
    let name = file_name(&path);
    let part_of = |other: &Path| {
        let other_name = file_name(other);
        let (Some((a, _, of)), Some((b, _, other_of))) = (split(&name), split(&other_name)) else { return false };
        other.parent() == path.parent() && of == other_of && a.to_lowercase() == b.to_lowercase()
    };
    if loaded.is_some_and(|l| part_of(&l)) {
        return Err((409, LOADED));
    }
    Ok(path)
}

/// What vision asks of a model KesherAI downloaded.
#[derive(Debug, PartialEq)]
pub struct Vision {
    pub path: PathBuf,
    /// A projector (mmproj) is beside it.
    pub has: bool,
    /// The Hugging Face repository to look in: `models/<category>/<owner>/<repo>/…`.
    pub repo: Option<String>,
}

/// `visionFor` before the request to Hugging Face.
///
/// # Errors
/// [`NOT_OURS_VISION`] (400).
pub fn vision_for(models_dir: &Path, path: &str) -> Result<Vision, &'static str> {
    let root = resolve(&models_dir.to_string_lossy());
    let path = resolve(path);
    if !within(&root, &path) || !is_gguf(&path) {
        return Err(NOT_OURS_VISION);
    }
    let mmproj = |name: String| name.to_ascii_lowercase().contains("mmproj") && is_gguf(Path::new(&name));
    let has = path.parent().and_then(|d| fs::read_dir(d).ok()).is_some_and(|es| es.flatten().any(|e| mmproj(e.file_name().to_string_lossy().into_owned())));
    let parts: Vec<String> = path.strip_prefix(&root).map(|p| p.iter().map(|c| c.to_string_lossy().into_owned()).collect()).unwrap_or_default();
    let repo = (!has && parts.len() >= 4).then(|| format!("{}/{}", parts[1], parts[2]));
    Ok(Vision { path, has, repo })
}

/// The projector to offer of a repository's files (path, size): a 16-bit one first, then the smallest.
pub fn vision_offer<'a>(files: &[(&'a str, u64)]) -> Option<(&'a str, u64)> {
    let f16 = |p: &str| {
        let p = p.to_ascii_lowercase();
        p.contains("f16") && !p.contains("bf16")
    };
    files
        .iter()
        .filter(|(p, _)| p.to_ascii_lowercase().contains("mmproj") && is_gguf(Path::new(p)))
        .min_by_key(|(p, size)| (!f16(p), *size))
        .copied()
}
