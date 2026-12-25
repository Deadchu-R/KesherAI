//! `GET /api/models/phone` (K72): the chat models on this computer small enough for the phone, as `phoneModels` of
//! packages/core/src/routes/models.ts lists them. What the app holds in memory is sent in the request (D4): the
//! download folder in `x-kesher-models` and the person's model folders in `x-kesher-model-folders` (JSON, percent-
//! encoded). Anything else than a plain full path or a plain list is declined, and the app lists it itself. Read-only:
//! no model file is moved or deleted here. The rest of K72's list (`/api/models`, `/local`) needs the providers' live
//! state and the hardware estimate and stays in the app. Change both sides together.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use crate::agent::tools_write::sha256;
use crate::api::{Json, Request, Response};
use crate::engines::gguf::{scan_folder, ModelFolder, DEFAULT_MODEL_DEPTH};

use super::{header_path, header_text, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/models/phone", handle: |req, _| phone(req).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/models/folders", handle: |req, _| folders_answer(req).unwrap_or_else(Response::declined) },
];

const MODELS_HEADER: &str = "x-kesher-models";
/// The app's default download folder, for `GET /api/models/folders`.
const DEFAULT_HEADER: &str = "x-kesher-models-default";
const FOLDERS_HEADER: &str = "x-kesher-model-folders";
/// The phone loads llama.cpp in WebAssembly: at most 1.95 GiB (`PHONE_MAX_BYTES`).
const MAX_BYTES: u64 = (1.95 * 1024.0 * 1024.0 * 1024.0) as u64;
const MIN_BYTES: u64 = 50 * 1024 * 1024;
/// Folders of a request, as the scan allows.
const MAX_FOLDERS: usize = 256;

/// The files under `dir` that do not end in `.part`, a folder's own files in name order. A folder that cannot be read has none.
fn files_under(dir: &Path, out: &mut Vec<PathBuf>) -> Option<()> {
    let Ok(read) = fs::read_dir(dir) else { return Some(()) };
    let mut entries: Vec<_> = read.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let name = e.file_name().into_string().ok()?;
        if e.file_type().is_ok_and(|t| t.is_dir()) {
            files_under(&e.path(), out)?;
        } else if !name.ends_with(".part") {
            out.push(e.path());
        }
    }
    Some(())
}

/// `-ddddd-of-ddddd` somewhere in `name` (lower case).
fn has_part_marker(name: &str) -> bool {
    let b = name.as_bytes();
    let digits = |at: usize| b.get(at..at + 5).is_some_and(|d| d.iter().all(u8::is_ascii_digit));
    (0..b.len()).any(|i| b[i] == b'-' && digits(i + 1) && b.get(i + 6..i + 10) == Some(b"-of-") && digits(i + 10))
}

/// `a`, a separator (`-`, `_`, space or none) and `b`, as the pattern `a[-_ ]?b` reads.
fn spaced(name: &str, a: &str, b: &str) -> bool {
    ["", "-", "_", " "].iter().any(|sep| name.contains(&format!("{a}{sep}{b}")))
}

/// Not a chat model: a projector, an embedding, a speech, image or video model, or a part of a split one.
fn not_chat(lower: &str) -> bool {
    ["mmproj", "embed", "whisper", "vae", "clip", "t5xxl", "flux", "sdxl", "wan2", "umt5"].iter().any(|w| lower.contains(w))
        || has_part_marker(lower)
        || spaced(lower, "qwen", "image")
        || spaced(lower, "stable", "diffusion")
        || spaced(lower, "z", "image")
}

/// A model of the image, image-support, video or loras category folder, from the models folder's point of view.
fn in_category(models: &Path, path: &Path) -> bool {
    let rel = pathdiff(models, path);
    let parts: Vec<&str> = rel.split(['/', '\\']).collect();
    // The separator after the name is needed, so the file's own name does not count.
    parts.iter().rev().skip(1).any(|p| ["image", "image-support", "video", "loras"].contains(&p.to_lowercase().as_str()))
}

/// `path` relative to `base` with `..` where it leaves it, as Node's `relative` writes it.
fn pathdiff(base: &Path, path: &Path) -> String {
    let (b, p): (Vec<_>, Vec<_>) = (base.components().collect(), path.components().collect());
    let same = b.iter().zip(&p).take_while(|(x, y)| x == y).count();
    let mut parts: Vec<String> = vec!["..".into(); b.len() - same];
    parts.extend(p[same..].iter().map(|c| c.as_os_str().to_string_lossy().into_owned()));
    parts.join("/")
}

/// The person's folders from the header: `[{"folder": <full path>, "source": text}]`.
fn folders(req: &Request<'_>) -> Option<Vec<ModelFolder>> {
    let text = header_text(req.head, FOLDERS_HEADER)?;
    let Json::Arr(items) = Json::parse(&text)? else { return None };
    if items.len() > MAX_FOLDERS {
        return None;
    }
    items
        .iter()
        .map(|i| {
            let folder = PathBuf::from(i.get("folder")?.as_str()?);
            folder.is_absolute().then(|| ModelFolder { folder, source: i.get("source").and_then(Json::as_str).unwrap_or("").to_string() })
        })
        .collect()
}

/// One listed model.
struct Phone {
    id: String,
    name: String,
    size: u64,
}

/// The models the phone can take, smallest first (ties keep the order found: the models folder, then the folders).
fn list(models: &Path, extra: &[ModelFolder]) -> Option<Vec<Phone>> {
    let mut found = Vec::new();
    files_under(models, &mut found)?;
    for f in extra {
        found.extend(scan_folder(f, DEFAULT_MODEL_DEPTH).into_iter().map(|m| m.path));
    }
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for path in found {
        let name = path.file_name()?.to_str()?.to_string();
        let lower = name.to_lowercase();
        if !seen.insert(path.clone()) || !lower.ends_with(".gguf") || not_chat(&lower) || in_category(models, &path) {
            continue;
        }
        let size = fs::metadata(&path).map_or(0, |m| m.len());
        if !(MIN_BYTES..=MAX_BYTES).contains(&size) {
            continue;
        }
        let id = sha256(path.to_str()?.as_bytes())[..16].to_string();
        out.push(Phone { id, name: name[..name.len() - 5].to_string(), size });
    }
    out.sort_by_key(|m| m.size);
    Some(out)
}

fn phone(req: &Request<'_>) -> Option<Response> {
    let models = header_path(req.head, MODELS_HEADER)?;
    let extra = folders(req)?;
    let rows = list(&models, &extra)?;
    let rows = rows
        .into_iter()
        .map(|m| Json::Obj(vec![("id".into(), Json::text(m.id)), ("name".into(), Json::text(m.name)), ("size".into(), Json::number(m.size as f64))]))
        .collect();
    Some(Response::ok(&Json::Arr(rows)))
}

/// `GET /api/models/folders`: the download folder, its default and the person's folders, as the app holds them
/// (sent in the headers, D4). Same body as the app's: `{modelsDir, defaultDir, folders: [{folder, source}]}`.
fn folders_answer(req: &Request<'_>) -> Option<Response> {
    let models = header_path(req.head, MODELS_HEADER)?;
    let default = header_path(req.head, DEFAULT_HEADER)?;
    let rows = folders(req)?
        .into_iter()
        .map(|f| Json::Obj(vec![("folder".into(), Json::text(f.folder.to_str().unwrap_or_default())), ("source".into(), Json::text(f.source))]))
        .collect();
    let text = |p: &Path| Json::text(p.to_str().unwrap_or_default());
    Some(Response::ok(&Json::Obj(vec![("modelsDir".into(), text(&models)), ("defaultDir".into(), text(&default)), ("folders".into(), Json::Arr(rows))])))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sparse(path: &Path, size: u64) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::File::create(path).unwrap().set_len(size).unwrap();
    }

    #[test]
    fn names_that_are_not_chat_models_are_left_out() {
        for n in ["a-mmproj-f16.gguf", "bge-embed.gguf", "x-00001-of-00004.gguf", "qwen_image.gguf", "stable diffusion.gguf", "z-image.gguf", "flux1.gguf"] {
            assert!(not_chat(n), "{n}");
        }
        for n in ["llama-3.2-1b-q4.gguf", "gemma-2b.gguf", "qwen3-4b.gguf"] {
            assert!(!not_chat(n), "{n}");
        }
    }

    #[test]
    fn the_list_is_small_models_by_size_and_nothing_is_touched() {
        let dir = std::env::temp_dir().join(format!("kesherd-phone-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let mb = 1024 * 1024;
        sparse(&dir.join("text/a/big.gguf"), 900 * mb);
        sparse(&dir.join("text/a/small.gguf"), 60 * mb);
        sparse(&dir.join("text/a/tiny.gguf"), 10 * mb);
        sparse(&dir.join("text/a/huge.gguf"), 3000 * mb);
        sparse(&dir.join("image/pic.gguf"), 100 * mb);
        sparse(&dir.join("text/a/half.gguf.part"), 100 * mb);
        let got = list(&dir, &[]).unwrap();
        let names: Vec<_> = got.iter().map(|m| (m.name.as_str(), m.size)).collect();
        assert_eq!(names, [("small", 60 * mb), ("big", 900 * mb)]);
        assert_eq!(got[0].id.len(), 16);
        assert!(dir.join("text/a/huge.gguf").is_file(), "read-only");
        fs::remove_dir_all(dir).unwrap();
    }

    /// `cargo test --release -- --ignored --nocapture measured`: 200 made-up sparse files, nothing real is touched.
    #[test]
    #[ignore]
    fn measured_on_200_files() {
        let dir = std::env::temp_dir().join(format!("kesherd-phone-200-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        for i in 0..200 {
            sparse(&dir.join(format!("text/o{}/m{i}.gguf", i % 10)), (60 + i) * 1024 * 1024);
        }
        let start = std::time::Instant::now();
        let got = list(&dir, &[]).unwrap();
        println!("phone list of 200 files: {} models in {:?}", got.len(), start.elapsed());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_folders_answer_echoes_what_the_app_sent_and_declines_the_rest() {
        let root = if cfg!(windows) { "C:/k" } else { "/k" };
        let list = format!(r#"[{{"folder":"{root}/lm","source":"LM Studio"}}]"#);
        let enc = |s: &str| s.replace('/', "%2F").replace(':', "%3A").replace('"', "%22").replace('{', "%7B").replace('}', "%7D").replace('[', "%5B").replace(']', "%5D").replace(',', "%2C").replace(' ', "%20");
        let ask = |models: &str, folders: &str| {
            let header = format!("x-kesher-models: {}\r\nx-kesher-models-default: {}\r\nx-kesher-model-folders: {}\r\n", enc(models), enc(&format!("{root}/models")), enc(folders));
            let head = crate::port::civitai::test_head("/api/models/folders", &header);
            folders_answer(&Request { head: &head, params: Vec::new(), body: Vec::new() })
        };
        let body = ask(&format!("{root}/dl"), &list).unwrap().body;
        assert_eq!(body, format!(r#"{{"modelsDir":"{root}/dl","defaultDir":"{root}/models","folders":[{{"folder":"{root}/lm","source":"LM Studio"}}]}}"#));
        assert!(ask("relative", &list).is_none(), "not a full path");
        assert!(ask(&format!("{root}/dl"), r#"[{"folder":"rel"}]"#).is_none(), "a folder that is not a full path");
    }

    #[test]
    fn a_path_is_relative_to_the_models_folder() {
        assert_eq!(pathdiff(Path::new("/m"), Path::new("/m/video/x.gguf")), "video/x.gguf");
        assert_eq!(pathdiff(Path::new("/m"), Path::new("/o/x.gguf")), "../o/x.gguf");
        assert!(in_category(Path::new("/m"), Path::new("/m/Loras/x.gguf")));
        assert!(!in_category(Path::new("/m"), Path::new("/m/video.gguf")));
    }
}
