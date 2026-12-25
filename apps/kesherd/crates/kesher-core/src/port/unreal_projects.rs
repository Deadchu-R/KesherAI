//! `GET /api/unreal/plugin-version` (K66, part): the `plugin` of each project in `/api/unreal/projects`
//! (routes/unreal.ts `projectsWithPlugin`): the `VersionName` of `Plugins/KesherAIBridge/KesherAIBridge.uplugin`, `null`
//! when there is no such file, `"?"` when it names no version. Read-only; change both sides together. The install,
//! create, open-editor and queue routes start programs or hold the app's state, and stay in the app.

use std::path::{Path, PathBuf};

use crate::api::{Host, Json, Request, Response};
use crate::store_files::read_text;

use super::project_facts::normal;
use super::Route;

pub(super) static ROUTES: &[Route] =
    &[Route { method: "GET", pattern: "/api/unreal/plugin-version", handle: |req, host| plugin_version(req, host).unwrap_or_else(Response::declined) }];

const MAX_UPLUGIN: u64 = 1024 * 1024;

fn plugin_version(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let asked = req.query("project").ok()??;
    let dir = PathBuf::from(normal(&asked)?);
    if !dir.is_absolute() || !dir.is_dir() {
        return None;
    }
    let plugin = version_in(&dir)?;
    Some(Response::ok(&Json::Obj(vec![("plugin".into(), plugin.map_or(Json::Null, Json::text))])))
}

/// `Some(None)`: no plugin file (or an empty one); `Some(Some(v))`: its version; `None`: the app answers.
fn version_in(project: &Path) -> Option<Option<String>> {
    let file = project.join("Plugins").join("KesherAIBridge").join("KesherAIBridge.uplugin");
    if !file.is_file() {
        return Some(None);
    }
    let raw = read_text(&file, MAX_UPLUGIN)?;
    if raw.is_empty() {
        return Some(None);
    }
    let parsed = Json::parse(raw.strip_prefix('\u{feff}').unwrap_or(&raw))?;
    match parsed.get("VersionName") {
        None | Some(Json::Null) => Some(Some("?".into())),
        Some(v) => Some(Some(v.as_str()?.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn project_with(text: Option<&str>) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kesherd-uplugin-{}-{:?}", std::process::id(), std::thread::current().id()));
        let _ = fs::remove_dir_all(&dir);
        let plugin = dir.join("Plugins").join("KesherAIBridge");
        fs::create_dir_all(&plugin).unwrap();
        if let Some(text) = text {
            fs::write(plugin.join("KesherAIBridge.uplugin"), text).unwrap();
        }
        dir
    }

    #[test]
    fn the_version_name_is_read_like_the_app_reads_it() {
        let cases: [(Option<&str>, Option<Option<&str>>); 6] = [
            (None, Some(None)),
            (Some(""), Some(None)),
            (Some("\u{feff}{\"VersionName\":\"0.1.33\"}"), Some(Some("0.1.33"))),
            (Some("{\"Version\":1}"), Some(Some("?"))),
            (Some("{\"VersionName\":null}"), Some(Some("?"))),
            (Some("{\"VersionName\":5}"), None),
        ];
        for (text, want) in cases {
            let dir = project_with(text);
            assert_eq!(version_in(&dir), want.map(|w| w.map(String::from)), "{text:?}");
            let _ = fs::remove_dir_all(&dir);
        }
    }
}
