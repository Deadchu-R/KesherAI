//! `GET /api/unreal/projects` (K66, part), as the route of packages/core/src/routes/unreal.ts answers it
//! (`projectsWithPlugin`): the Unreal projects found on this computer, each with the KesherAI Bridge version in it,
//! whether the editor has it open, and whether the plugin supports its engine (`unrealSupport` of engine-support.ts).
//! Read-only. Change both sides together.
//!
//! The app sends what [`super::unity_projects::known_projects`] reads (`x-kesher-projects`, which also names the open
//! editor's `.uproject` as `unrealFile`) and the plugin version it ships as `x-kesher-bridge`. Declined: a header in a
//! form the walk does not answer, no bridge version, a `.uplugin` whose `VersionName` is not text, a file that is not
//! UTF-8. Left in the app: the install queue, `open-editor`, `install`, `install-all` (they start programs).

use std::path::Path;

use crate::api::{Host, Json, Request, Response};
use crate::games_api::GameProject;

use super::unity_projects::known_projects;
use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/unreal/projects", handle: |req, host| projects(req, host).unwrap_or_else(Response::declined) },
];

/// The header the app names the plugin version it ships in.
const BRIDGE_HEADER: &str = "x-kesher-bridge";
/// The oldest Unreal the plugin builds on (`UNREAL_MIN`), and the first with the engine's own MCP server.
const UNREAL_MIN: (u64, u64) = (5, 1);
const UNREAL_FULL: (u64, u64) = (5, 8);
/// A `.uplugin` is a few lines; more than this is not one.
const MAX_PLUGIN: u64 = 256 * 1024;

fn projects(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let latest = super::header_text(req.head, BRIDGE_HEADER).filter(|v| !v.is_empty() && v.len() <= 40)?;
    let (found, known) = known_projects(req, host)?;
    let mut list = Vec::new();
    for p in found.iter().filter(|p| p.kind == "unreal") {
        list.push(project_json(p, known.unreal_file.as_deref())?);
    }
    Some(Response::ok(&Json::Obj(vec![("latest".into(), Json::text(latest)), ("projects".into(), Json::Arr(list))])))
}

/// One project as the app writes it: `{kind, name, path, engine?, plugin, open, support}`.
fn project_json(p: &GameProject, open_file: Option<&Path>) -> Option<Json> {
    let mut out = vec![("kind".to_string(), Json::text(p.kind)), ("name".to_string(), Json::text(p.name.clone())), ("path".to_string(), Json::text(p.path.to_str()?))];
    if let Some(engine) = &p.engine {
        out.push(("engine".into(), Json::text(engine.clone())));
    }
    out.push(("plugin".into(), plugin_version(&p.path)?.map_or(Json::Null, Json::text)));
    out.push(("open".into(), Json::Bool(open_file.is_some_and(|file| file.parent().is_some_and(|dir| same_place(dir, &p.path))))));
    let (supported, known, full) = support(p.engine.as_deref())?;
    out.push(("support".into(), Json::Obj(vec![("supported".into(), Json::Bool(supported)), ("known".into(), Json::Bool(known)), ("full".into(), Json::Bool(full))])));
    Some(Json::Obj(out))
}

/// The plugin's `VersionName`: `Some(None)` when the project has no plugin file (or it cannot be read), `"?"` when the
/// file is not JSON or has no name; `None` (decline) for a name that is not text or a file that is not UTF-8.
fn plugin_version(project: &Path) -> Option<Option<String>> {
    let file = project.join("Plugins").join("KesherAIBridge").join("KesherAIBridge.uplugin");
    let bytes = match std::fs::read(&file) {
        Ok(bytes) if bytes.len() as u64 <= MAX_PLUGIN => bytes,
        Ok(_) => return None,
        Err(_) => return Some(None),
    };
    let text = String::from_utf8(bytes).ok()?;
    if text.is_empty() {
        return Some(None);
    }
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    Some(Some(match Json::parse(text) {
        None => "?".to_string(),
        Some(json) => match json.get("VersionName") {
            None | Some(Json::Null) => "?".to_string(),
            Some(name) => name.as_str()?.to_string(),
        },
    }))
}

/// `majorMinor`: the first `digits.digits` in the text.
fn major_minor(text: &str) -> Option<(u64, u64)> {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if !bytes[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        let end = i + bytes[i..].iter().take_while(|b| b.is_ascii_digit()).count();
        let minor = bytes.get(end + 1..).map_or(0, |rest| rest.iter().take_while(|b| b.is_ascii_digit()).count());
        if bytes.get(end) == Some(&b'.') && minor > 0 {
            // Numbers of more than 9 digits are not versions; the app's floating point would round them.
            if end - i > 9 || minor > 9 {
                return None;
            }
            return Some((text[i..end].parse().ok()?, text[end + 1..end + 1 + minor].parse().ok()?));
        }
        i = end;
    }
    None
}

/// `unrealSupport`: `(supported, known, full)`. `None` for a version number too long to compare the same way.
fn support(engine: Option<&str>) -> Option<(bool, bool, bool)> {
    let Some(engine) = engine else { return Some((true, false, false)) };
    if !engine.bytes().any(|b| b.is_ascii_digit()) {
        return Some((true, false, false));
    }
    match major_minor(engine) {
        None if engine.contains('.') => None,
        None => Some((true, false, false)),
        Some(v) => Some((v >= UNREAL_MIN, true, v >= UNREAL_FULL)),
    }
}

/// `samePath` for two folders: the same names whatever the slash style (and, on Windows, letter case), or the same
/// place through links.
fn same_place(a: &Path, b: &Path) -> bool {
    let plain = |p: &Path| {
        let text = p.to_string_lossy().replace('\\', "/");
        let text = text.trim_end_matches('/').to_string();
        if cfg!(windows) {
            text.to_lowercase()
        } else {
            text
        }
    };
    if plain(a) == plain(b) {
        return true;
    }
    matches!((std::fs::canonicalize(a), std::fs::canonicalize(b)), (Ok(x), Ok(y)) if x == y)
}

#[cfg(test)]
mod tests {
    use super::*;

    // Hand-made from `unrealSupport`/`majorMinor` in packages/core/src/engine-support.ts (not generated).
    #[test]
    fn support_follows_unreal_support() {
        assert_eq!(support(None), Some((true, false, false)));
        assert_eq!(support(Some("5.4")), Some((true, true, false)));
        assert_eq!(support(Some("5.8")), Some((true, true, true)));
        assert_eq!(support(Some("5.0")), Some((false, true, false)));
        assert_eq!(support(Some("4.27")), Some((false, true, false)));
        assert_eq!(support(Some("UE_5.10")), Some((true, true, true)));
        assert_eq!(support(Some("{8F1D-3A}")), Some((true, false, false)));
        assert_eq!(major_minor("a1.b2.3"), Some((2, 3)));
    }

    fn project(dir: &Path, engine: Option<&str>) -> GameProject {
        GameProject { kind: "unreal", name: "Game".into(), path: dir.to_path_buf(), engine: engine.map(String::from) }
    }

    #[test]
    fn a_project_is_written_as_the_app_writes_it() {
        let dir = std::env::temp_dir().join(format!("kesherd-unreal-projects-{}", std::process::id()));
        let plugin = dir.join("Plugins").join("KesherAIBridge");
        std::fs::create_dir_all(&plugin).unwrap();
        let none = project_json(&project(&dir, Some("5.4")), None).unwrap().write();
        let path = Json::text(dir.to_str().unwrap()).write();
        assert_eq!(none, format!(r#"{{"kind":"unreal","name":"Game","path":{path},"engine":"5.4","plugin":null,"open":false,"support":{{"supported":true,"known":true,"full":false}}}}"#));
        std::fs::write(plugin.join("KesherAIBridge.uplugin"), "\u{feff}{\"VersionName\":\"0.1.33\"}").unwrap();
        let open = dir.join("Game.uproject");
        let with = project_json(&project(&dir, None), Some(&open)).unwrap().write();
        assert_eq!(with, format!(r#"{{"kind":"unreal","name":"Game","path":{path},"plugin":"0.1.33","open":true,"support":{{"supported":true,"known":false,"full":false}}}}"#));
        std::fs::write(plugin.join("KesherAIBridge.uplugin"), "{").unwrap();
        assert_eq!(plugin_version(&dir), Some(Some("?".into())));
        std::fs::write(plugin.join("KesherAIBridge.uplugin"), "{}").unwrap();
        assert_eq!(plugin_version(&dir), Some(Some("?".into())));
        std::fs::write(plugin.join("KesherAIBridge.uplugin"), r#"{"VersionName":5}"#).unwrap();
        assert_eq!(plugin_version(&dir), None, "a name that is not text is the app's");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_open_mark_ignores_slash_style_and_trailing_slash() {
        let a = Path::new("/work/Game");
        assert!(same_place(a, Path::new("/work/Game/")));
        assert!(same_place(Path::new("\\work\\Game"), a));
        assert!(!same_place(a, Path::new("/work/Other")));
    }
}
