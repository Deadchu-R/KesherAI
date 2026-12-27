//! `GET /api/project-assets/list` (K99): a Unity project's assets under `Assets/` and an Unreal project's under
//! `Content/`, as `listUnityAssets` and `listUnrealAssets` of packages/core/src/project-assets.ts list them; read-only.
//! Change both sides together. The app has found the project before it asks and names its folder in `x-kesher-folder`;
//! it orders the items by name itself and adds the plugin's version. A list cut short (by time or by a cap, where the
//! order the folders are read in would matter) is declined.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::api::{Host, Json, Request, Response};
use crate::games_api::Games;
use crate::store_files::{list_folder, mtime_ms};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/project-assets/list", handle: |req, host| list(req, host).unwrap_or_else(Response::declined) }];

/// The limits of project-assets.ts; the app's own time is 8 s.
const MAX_ITEMS: usize = 3000;
const MAX_FOLDERS: usize = 20_000;
const LIST_TIME: Duration = Duration::from_secs(8);
/// A picture up to this size is its own thumbnail.
const THUMB_BYTES: u64 = 2 * 1024 * 1024;

const MODEL: [&str; 5] = ["fbx", "obj", "gltf", "glb", "prefab"];
const IMAGE: [&str; 5] = ["png", "jpg", "jpeg", "tga", "psd"];
const AUDIO: [&str; 3] = ["wav", "mp3", "ogg"];
const VIDEO: [&str; 3] = ["mp4", "webm", "mov"];

/// What follows the last dot, lower case (ASCII only, as the app's patterns match).
fn extension(name: &str) -> String {
    name.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase()).unwrap_or_default()
}

fn unity_kind(ext: &str) -> Option<&'static str> {
    [("model", &MODEL[..]), ("image", &IMAGE[..]), ("audio", &AUDIO[..]), ("video", &VIDEO[..])].into_iter().find(|(_, list)| list.contains(&ext)).map(|(kind, _)| kind)
}

/// Folders never walked: hidden ones, Unity's "~" folders, Unreal's actor and developer folders.
fn skipped(name: &str) -> bool {
    name.starts_with('.') || name.ends_with('~') || matches!(name, "__ExternalActors__" | "__ExternalObjects__" | "Collections" | "Developers")
}

/// The wanted files under `Assets/` or `Content/`, breadth first, as `walk`: each with its path in the project.
fn walk(root: &Path, under: &str, keep: &dyn Fn(&str) -> bool, until: Instant) -> Option<Vec<(PathBuf, String, String)>> {
    let mut files = Vec::new();
    let mut queue = vec![(root.join(under), under.to_string())];
    let mut folders = 0;
    while !queue.is_empty() {
        let mut next = Vec::new();
        for (dir, rel) in queue {
            folders += 1;
            if folders > MAX_FOLDERS || files.len() >= MAX_ITEMS * 4 || Instant::now() > until {
                return None;
            }
            // A folder the app cannot list is empty to it; one that is there and cannot be read here is left to it.
            if !dir.is_dir() {
                continue;
            }
            for (name, kind) in list_folder(&dir)? {
                if kind.is_dir() {
                    if !skipped(&name) {
                        next.push((dir.join(&name), format!("{rel}/{name}")));
                    }
                } else if kind.is_file() && keep(&name) {
                    // A name that is only an extension is named otherwise by the app.
                    if name.rfind('.') == Some(0) {
                        return None;
                    }
                    files.push((dir.join(&name), format!("{rel}/{name}"), name));
                }
            }
        }
        queue = next;
    }
    Some(files)
}

fn item(rel: &str, name: &str, kind: &str, meta: &fs::Metadata, ext: &str) -> Option<Vec<(String, Json)>> {
    let stem = name.rsplit_once('.').filter(|(_, ext)| !ext.is_empty()).map_or(name, |(stem, _)| stem);
    Some(vec![
        ("path".into(), Json::text(rel)),
        ("name".into(), Json::text(stem)),
        ("kind".into(), Json::text(kind)),
        ("size".into(), Json::number(meta.len() as f64)),
        ("mtime".into(), Json::number(mtime_ms(meta)?)),
        ("ext".into(), Json::text(ext)),
    ])
}

fn unity(project: &Path, kinds: &[&str], until: Instant) -> Option<Vec<Json>> {
    let want = |name: &str| unity_kind(&extension(name)).is_some_and(|k| kinds.contains(&k));
    let files = walk(project, "Assets", &want, until)?;
    if files.len() > MAX_ITEMS {
        return None;
    }
    let mut items = Vec::new();
    for (path, rel, name) in files {
        let Ok(meta) = fs::metadata(&path) else { continue };
        if !meta.is_file() {
            continue;
        }
        let ext = extension(&name);
        let kind = unity_kind(&ext)?;
        let mut members = item(&rel, &name, kind, &meta, &ext)?;
        if ext == "prefab" {
            members.push(("prefab".into(), Json::Bool(true)));
        }
        if kind == "image" && matches!(ext.as_str(), "png" | "jpg" | "jpeg") && meta.len() <= THUMB_BYTES {
            members.push(("thumb".into(), Json::Bool(true)));
        }
        items.push(Json::Obj(members));
    }
    Some(items)
}

fn unreal(games: &dyn Games, project: &Path, kinds: &[&str], until: Instant) -> Option<Vec<Json>> {
    let video = kinds.contains(&"video");
    let movie = |name: &str| VIDEO.contains(&extension(name).as_str());
    let want = |name: &str| extension(name) == "uasset" || (video && movie(name));
    let files = walk(project, "Content", &want, until)?;
    let mut items = Vec::new();
    for (path, rel, name) in files {
        if items.len() >= MAX_ITEMS || Instant::now() > until {
            return None;
        }
        let Ok(meta) = fs::metadata(&path) else { continue };
        if !meta.is_file() {
            continue;
        }
        if movie(&name) {
            items.push(Json::Obj(item(&rel, &name, "video", &meta, &extension(&name))?));
            continue;
        }
        let Some(class) = games.asset_class(&path) else { continue };
        let (kind, export) = match class.as_str() {
            "StaticMesh" | "SkeletalMesh" => ("model", "fbx"),
            "Texture2D" => ("image", "png"),
            "SoundWave" => ("audio", "wav"),
            _ => continue,
        };
        if !kinds.contains(&kind) {
            continue;
        }
        let mut members = item(&rel, &name, kind, &meta, "uasset")?;
        members.push(("className".into(), Json::text(class)));
        members.push(("export".into(), Json::text(export)));
        items.push(Json::Obj(members));
    }
    Some(items)
}

fn list(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let project = super::folder(req)?;
    let asked = req.query("kind").ok()??;
    let kinds: Vec<&str> = asked.split(',').filter(|k| matches!(*k, "model" | "image" | "audio" | "video")).collect();
    let until = Instant::now() + LIST_TIME;
    let items = match req.query("engine").ok()??.as_str() {
        "unity" => unity(&project, &kinds, until)?,
        "unreal" => unreal(host.games()?, &project, &kinds, until)?,
        _ => return None,
    };
    Some(Response::ok(&Json::Obj(vec![("items".into(), Json::Arr(items)), ("partial".into(), Json::Bool(false))])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds_and_skipped_folders() {
        assert_eq!(unity_kind(&extension("a.PSD")), Some("image"));
        assert_eq!(unity_kind(&extension("a.blend")), None);
        assert!(skipped("Samples~") && skipped(".git") && skipped("Developers") && !skipped("developers"));
    }
}
