//! The model folders' read (K72, docs/KESHERD.md, "Model files"): `GET /api/models/folders`, the download folder and the
//! extra folders, from `config.json` alone. The list of model files needs the app's live state (speeds, hardware, the
//! loaded model), and the change of the folders writes the config, so those stay in TypeScript
//! (packages/core/src/routes/models.ts). A setting of another shape declines the answer.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use crate::api::{Host, Json, Response};
use crate::engines::gguf::{scan_folder, ModelFolder, DEFAULT_MODEL_DEPTH};
use crate::hash::sha256;

use super::settings::{object, settings};
use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/models/folders", handle: |_, host| folders(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/models/phone", handle: |_, host| phone(host).unwrap_or_else(Response::declined) },
];

/// The largest single model file the phone app can load, as `PHONE_MAX_BYTES` in the app.
const PHONE_MAX_BYTES: f64 = 1.95 * 1024.0 * 1024.0 * 1024.0;
const PHONE_MIN_BYTES: u64 = 50 * 1024 * 1024;

/// `GET /api/models/phone`: `[{ id, name, size }]`, the chat models small enough for the phone, smallest first. The
/// path is never in the answer. The file download (`/phone/:id`, ranges) stays in the app.
fn phone(host: &dyn Host) -> Option<Response> {
    let app = host.data_dir()?;
    let all = settings(host)?;
    let shown = answer(&all, &app.join("models").to_string_lossy())?;
    let models = PathBuf::from(shown.get("modelsDir")?.as_str()?);
    let mut files: Vec<PathBuf> = Vec::new();
    list_files(&models, &mut files);
    let mut candidates: Vec<(PathBuf, String)> = Vec::new();
    for path in files {
        let name = path.file_name()?.to_string_lossy().into_owned();
        candidates.push((path, name));
    }
    let Json::Arr(folders) = shown.get("folders")? else { return None };
    for item in folders {
        let folder = PathBuf::from(item.get("folder")?.as_str()?);
        if !folder.is_absolute() {
            return None;
        }
        let found = scan_folder(&ModelFolder { folder, source: item.get("source")?.as_str()?.to_string() }, DEFAULT_MODEL_DEPTH);
        candidates.extend(found.into_iter().map(|m| {
            let name = m.path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            (m.path, name)
        }));
    }
    let mut seen = HashSet::new();
    let mut out: Vec<(u64, String, String)> = Vec::new();
    for (path, name) in candidates {
        if !seen.insert(path.clone()) || !phone_name(&name) || in_other_kind(&models, &path) {
            continue;
        }
        let size = fs::metadata(&path).map_or(0, |m| m.len());
        if size < PHONE_MIN_BYTES || size as f64 > PHONE_MAX_BYTES {
            continue;
        }
        let id = sha256(path.to_string_lossy().as_bytes())[..16].to_string();
        out.push((size, id, name[..name.len() - ".gguf".len()].to_string()));
    }
    out.sort_by_key(|m| m.0);
    let list = out.into_iter().map(|(size, id, name)| object(vec![("id", Json::text(id)), ("name", Json::text(name)), ("size", Json::number(size as f64))]));
    Some(Response::ok(&Json::Arr(list.collect())))
}

/// Every file under `dir` but `.part` files, folder by folder in name order (as the app's listing).
fn list_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let mut entries: Vec<_> = fs::read_dir(dir).into_iter().flatten().flatten().collect();
    entries.sort_by_key(|e| e.file_name().to_string_lossy().encode_utf16().collect::<Vec<u16>>());
    for entry in entries {
        let path = entry.path();
        if entry.file_type().is_ok_and(|t| t.is_dir()) {
            list_files(&path, out);
        } else if !entry.file_name().to_string_lossy().ends_with(".part") {
            out.push(path);
        }
    }
}

/// A `.gguf` that is a chat model: not a projector, embedding, voice, image or video part, and not one piece of a split model.
fn phone_name(name: &str) -> bool {
    let lower = name.to_lowercase();
    if !lower.ends_with(".gguf") {
        return false;
    }
    const OUT: [&str; 20] = [
        "mmproj", "embed", "whisper", "vae", "clip", "t5xxl", "flux", "sdxl", "wan2", "umt5", "stablediffusion", "stable-diffusion", "stable_diffusion", "qwenimage",
        "qwen-image", "qwen_image", "qwen image", "zimage", "z-image", "z_image",
    ];
    !OUT.iter().any(|word| lower.contains(word)) && !is_split_piece(&lower)
}

/// `-ddddd-of-ddddd` anywhere in the name.
fn is_split_piece(lower: &str) -> bool {
    let b = lower.as_bytes();
    let digits = |at: usize| b.get(at..at + 5).is_some_and(|d| d.iter().all(u8::is_ascii_digit));
    (0..b.len()).any(|i| b.get(i) == Some(&b'-') && digits(i + 1) && b.get(i + 6..i + 10) == Some(b"-of-") && digits(i + 10))
}

/// The file lies in a folder named `image`, `image-support`, `video` or `loras` (relative to the models folder).
fn in_other_kind(models: &Path, path: &Path) -> bool {
    let mine: Vec<_> = models.components().collect();
    let theirs: Vec<_> = path.components().collect();
    let common = mine.iter().zip(&theirs).take_while(|(a, b)| a == b).count();
    let Some((_, dirs)) = theirs[common..].split_last() else { return false };
    dirs.iter().any(|c| matches!(c.as_os_str().to_string_lossy().to_lowercase().as_str(), "image" | "image-support" | "video" | "loras"))
}

/// `{ modelsDir, defaultDir, folders }`: where downloads go (`modelsDir` of the settings, or `<app>/models`), where they
/// go by default, and the folders models are read from, each `{ folder, source }`.
fn folders(host: &dyn Host) -> Option<Response> {
    let app = host.data_dir()?;
    Some(Response::ok(&answer(&settings(host)?, &app.join("models").to_string_lossy())?))
}

fn answer(all: &Json, default_dir: &str) -> Option<Json> {
    let models_dir = match all.get("modelsDir") {
        None | Some(Json::Null) => default_dir.to_string(),
        Some(v) => {
            let dir = v.as_str()?;
            // An empty one is the default in the app; a relative one is the app's to resolve.
            if dir.is_empty() {
                default_dir.to_string()
            } else if std::path::Path::new(dir).is_absolute() {
                dir.to_string()
            } else {
                return None;
            }
        }
    };
    let list = match all.get("modelFolders") {
        None => Vec::new(),
        Some(Json::Arr(items)) => items.iter().map(folder).collect::<Option<Vec<_>>>()?,
        Some(_) => return None,
    };
    Some(object(vec![("modelsDir", Json::text(&models_dir)), ("defaultDir", Json::text(default_dir)), ("folders", Json::Arr(list))]))
}

/// One `{ folder, source }` as the schema keeps it: both texts, no other key.
fn folder(item: &Json) -> Option<Json> {
    Some(object(vec![("folder", Json::text(item.get("folder")?.as_str()?)), ("source", Json::text(item.get("source")?.as_str()?))]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(config: &str) -> Option<String> {
        answer(&Json::parse(config).unwrap(), "/app/models").map(|j| j.write())
    }

    #[test]
    fn the_folders_come_in_the_apps_shape() {
        assert_eq!(said("{}").as_deref(), Some(r#"{"modelsDir":"/app/models","defaultDir":"/app/models","folders":[]}"#));
        let big = Json::text(std::env::temp_dir().join("big").to_string_lossy().into_owned()).write();
        let set = format!(r#"{{"modelsDir":{big},"token":"SECRET","modelFolders":[{{"folder":"/lm","source":"LM Studio","extra":1}}]}}"#);
        assert_eq!(said(&set), Some(format!(r#"{{"modelsDir":{big},"defaultDir":"/app/models","folders":[{{"folder":"/lm","source":"LM Studio"}}]}}"#)));
        assert_eq!(said(r#"{"modelsDir":""}"#).as_deref(), Some(r#"{"modelsDir":"/app/models","defaultDir":"/app/models","folders":[]}"#));
    }

    #[test]
    fn another_shape_is_left_to_the_app() {
        for bad in [r#"{"modelsDir":5}"#, r#"{"modelsDir":"relative"}"#, r#"{"modelFolders":"x"}"#, r#"{"modelFolders":[{"folder":"/a"}]}"#, r#"{"modelFolders":[5]}"#] {
            assert!(said(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn the_phone_list_keeps_small_chat_models_without_their_path() {
        let dir = std::env::temp_dir().join(format!("kesher-phone-list-{}", std::process::id()));
        let models = dir.join("models");
        let other = dir.join("lm");
        fs::create_dir_all(models.join("image")).unwrap();
        fs::create_dir_all(&other).unwrap();
        let make = |path: PathBuf, mib: u64| fs::File::create(path).unwrap().set_len(mib * 1024 * 1024).unwrap();
        make(models.join("Big.GGUF"), 90);
        make(models.join("small.gguf"), 60);
        make(models.join("tiny.gguf"), 10);
        make(models.join("huge.gguf"), 2000);
        make(models.join("llava-mmproj.gguf"), 80);
        make(models.join("m-00001-of-00002.gguf"), 80);
        make(models.join("half.gguf.part"), 80);
        make(models.join("image").join("pic.gguf"), 80);
        make(other.join("lm.gguf"), 70);
        let config = Json::Obj(vec![("modelFolders".into(), Json::Arr(vec![object(vec![("folder", Json::text(other.to_string_lossy())), ("source", Json::text("LM Studio"))])]))]);
        fs::write(dir.join("config.json"), config.write()).unwrap();
        let host = crate::api::FakeHost { data: Some(dir.clone()), ..Default::default() };
        let response = phone(&host).expect("an answer");
        let id = |p: &Path| sha256(p.to_string_lossy().as_bytes())[..16].to_string();
        let item = |p: PathBuf, name: &str, mib: u64| format!(r#"{{"id":"{}","name":"{name}","size":{}}}"#, id(&p), mib * 1024 * 1024);
        let want = format!("[{},{},{}]", item(models.join("small.gguf"), "small", 60), item(other.join("lm.gguf"), "lm", 70), item(models.join("Big.GGUF"), "Big", 90));
        assert_eq!(response.body, want);
        assert!(!response.body.contains("path"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn it_reads_the_config_of_a_hand_made_folder() {
        let dir = std::env::temp_dir().join(format!("kesher-models-route-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.json"), r#"{"modelFolders":[{"folder":"/lm","source":"LM Studio"}]}"#).unwrap();
        let host = crate::api::FakeHost { data: Some(dir.clone()), ..Default::default() };
        let response = folders(&host).expect("an answer");
        assert_eq!(response.status, 200);
        assert!(response.body.contains(r#""folders":[{"folder":"/lm","source":"LM Studio"}]"#), "{}", response.body);
        assert!(folders(&crate::api::FakeHost::default()).is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
