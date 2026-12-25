//! `GET /api/godot/scenes` (K70) and `/api/unity/scenes` (K69), as `godotScenes` (packages/core/src/routes/godot-scene.ts)
//! and `unitySceneList` (routes/unity-scene.ts) walk a project; read-only. Change both sides together. As there, only a
//! folder that is a project of that engine is walked. Whatever depends on a link, a cap or a path the app would resolve
//! otherwise is declined.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use crate::api::{Host, Json, Request, Response};
use crate::store_files::{list_folder, read_text};

use super::project_facts::normal;
use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/godot/scenes", handle: |req, host| godot(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/unity/scenes", handle: |req, host| unity(req, host).unwrap_or_else(Response::declined) },
];

/// The `project` query as a full path that `path.resolve` keeps as it is.
fn project(req: &Request<'_>) -> Option<PathBuf> {
    let dir = PathBuf::from(normal(&req.query("project").ok()??)?);
    dir.is_absolute().then_some(dir)
}

/// The order of JavaScript's `sort()`: by UTF-16 units.
fn utf16(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn scenes_json(scenes: &[String]) -> Json {
    Json::Arr(scenes.iter().map(Json::text).collect())
}

fn has_extension(name: &str, ext: &str) -> bool {
    name.len() >= ext.len() && name.as_bytes()[name.len() - ext.len()..].eq_ignore_ascii_case(ext.as_bytes())
}

fn godot(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    // The app also takes the project.godot file itself; that form is left to it.
    let dir = project(req)?;
    if !dir.join("project.godot").is_file() {
        return None;
    }
    let mut out = Vec::new();
    godot_walk(&dir, "res:/", 0, &mut out)?;
    out.sort_by_key(|s| utf16(s));
    Some(Response::ok(&Json::Obj(vec![("scenes".into(), scenes_json(&out))])))
}

fn godot_walk(dir: &Path, rel: &str, depth: usize, out: &mut Vec<String>) -> Option<()> {
    if depth > 6 {
        return Some(());
    }
    for (name, kind) in list_folder(dir)? {
        if name.starts_with('.') || name == "addons" {
            continue;
        }
        let at = format!("{rel}/{name}");
        if kind.is_dir() {
            godot_walk(&dir.join(&name), &at, depth + 1, out)?;
        } else if has_extension(&name, ".tscn") {
            out.push(at);
        }
        if out.len() > 500 {
            return None;
        }
    }
    Some(())
}

/// What the walk of a Unity project has found.
#[derive(Default)]
struct Found {
    scenes: BTreeSet<String>,
    sizes: Vec<(String, u64)>,
    folders: usize,
    files: usize,
}

fn unity(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let dir = project(req)?;
    if !dir.join("Assets").exists() || !dir.join("ProjectSettings").exists() {
        return None;
    }
    let mut found = Found::default();
    unity_walk(&dir.join("Assets"), "Assets", 0, &mut found)?;
    for (name, kind) in list_folder(&dir.join("Packages"))? {
        if kind.is_symlink() {
            return None;
        }
        if kind.is_dir() {
            unity_walk(&dir.join("Packages").join(&name), &format!("Packages/{name}"), 1, &mut found)?;
        }
    }
    build_scenes(&dir, &mut found.scenes)?;
    let mut scenes: Vec<String> = found.scenes.into_iter().collect();
    scenes.sort_by_key(|s| utf16(s));
    let mut out = vec![("scenes".into(), scenes_json(&scenes))];
    if !scenes.is_empty() {
        let sizes = scenes.iter().filter_map(|scene| {
            let size = found.sizes.iter().find(|(s, _)| s == scene)?.1;
            Some((scene.clone(), Json::number(size as f64)))
        });
        out.push(("sizes".into(), Json::Obj(sizes.collect())));
    } else {
        let empty = found.files == 0;
        let note = if empty {
            "Assets is empty: the project's files may still be downloading, or they are in another folder.".to_string()
        } else {
            format!("No .unity scene files under Assets or Packages ({} files looked at). A scene that was never saved in Unity has no file yet.", found.files)
        };
        out.push(("note".into(), Json::text(&note)));
        out.push(("reason".into(), Json::text(if empty { "empty" } else { "none" })));
        out.push(("files".into(), Json::number(found.files as f64)));
    }
    Some(Response::ok(&Json::Obj(out)))
}

fn unity_walk(dir: &Path, rel: &str, depth: usize, found: &mut Found) -> Option<()> {
    if depth > 16 {
        return Some(());
    }
    found.folders += 1;
    if found.folders > 50_000 {
        return None;
    }
    // A folder the app cannot list is empty to it too.
    for (name, kind) in list_folder(dir)? {
        if name.starts_with('.') || name.ends_with('~') {
            continue;
        }
        // The app follows links to folders, in an order of its own.
        if kind.is_symlink() {
            return None;
        }
        let at = format!("{rel}/{name}");
        if kind.is_dir() {
            unity_walk(&dir.join(&name), &at, depth + 1, found)?;
            continue;
        }
        found.files += 1;
        if has_extension(&name, ".unity") {
            if found.scenes.len() >= 2000 {
                return None;
            }
            let size = fs::metadata(dir.join(&name)).ok()?.len();
            if size > 0 {
                found.sizes.push((at.clone(), size));
            }
            found.scenes.insert(at);
        }
    }
    Some(())
}

/// The scenes `ProjectSettings/EditorBuildSettings.asset` lists (`path: Assets/….unity`), when the file is there.
fn build_scenes(dir: &Path, scenes: &mut BTreeSet<String>) -> Option<()> {
    let file = dir.join("ProjectSettings").join("EditorBuildSettings.asset");
    if !file.exists() {
        return Some(());
    }
    let text = read_text(&file, 4 * 1024 * 1024)?;
    if text.contains(['\u{2028}', '\u{2029}']) {
        return None;
    }
    let mut alone = false;
    for line in text.split(['\r', '\n']) {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        // `path:` and the scene on two lines is read as one by the app's pattern.
        if alone && (lower.starts_with("assets/") || lower.starts_with("packages/")) {
            return None;
        }
        alone = lower == "path:";
        let Some(rest) = lower.strip_prefix("path:") else { continue };
        let value = line[line.len() - rest.len()..].trim_start();
        let low = value.to_ascii_lowercase();
        if !(low.starts_with("assets/") || low.starts_with("packages/")) || !has_extension(value, ".unity") {
            continue;
        }
        if value.contains('\\') {
            return None;
        }
        if !value.split('/').any(|part| part == "..") && dir.join(value).exists() {
            scenes.insert(value.to_string());
        }
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf16_units_for_hebrew_and_emoji() {
        assert_eq!(utf16("\u{05D0}\u{05D1}"), vec![0x05D0, 0x05D1]);
        assert_eq!(utf16("\u{1F600}"), vec![0xD83D, 0xDE00]);
    }

    #[test]
    fn has_extension_ignores_case_and_needs_a_name() {
        assert!(has_extension("Main.TSCN", ".tscn"));
        assert!(has_extension(".tscn", ".tscn"));
        assert!(!has_extension("main", ".tscn"));
        assert!(!has_extension("tscn", ".tscn"));
    }

    #[test]
    fn scenes_json_writes_an_array() {
        assert_eq!(scenes_json(&[]).write(), "[]");
        let two = vec!["res:/a.tscn".to_string(), "res:/b.tscn".to_string()];
        assert_eq!(scenes_json(&two).write(), r#"["res:/a.tscn","res:/b.tscn"]"#);
    }
}
