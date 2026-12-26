//! The model folders' read (K72, docs/KESHERD.md): `GET /api/models/folders`, the download folder, its default and the
//! extra folders, all from `config.json`. A setting of another shape declines the answer, so the app gives it.

use std::path::PathBuf;

use crate::api::{Host, Json, Response};

use super::settings::{object, settings};
use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/models/folders", handle: |_, host| folders(host).unwrap_or_else(Response::declined) }];

/// The text of a setting that is a non-empty absolute path (the app ignores any other).
fn absolute(all: &Json, key: &str) -> Option<PathBuf> {
    all.get(key)?.as_str().filter(|s| !s.is_empty()).map(PathBuf::from).filter(|p| p.is_absolute())
}

fn path_text(p: PathBuf) -> Json {
    Json::text(p.to_string_lossy().into_owned())
}

/// The folders, each `{folder, source}` as the app keeps them; `None` when one is not of that shape.
fn extra(all: &Json) -> Option<Json> {
    let list = match all.get("modelFolders") {
        None => return Some(Json::Arr(Vec::new())),
        Some(Json::Arr(items)) => items,
        Some(_) => return None,
    };
    let kept = list
        .iter()
        .map(|item| Some(object(vec![("folder", Json::text(item.get("folder")?.as_str()?)), ("source", Json::text(item.get("source")?.as_str()?))])))
        .collect::<Option<Vec<_>>>()?;
    Some(Json::Arr(kept))
}

fn folders(host: &dyn Host) -> Option<Response> {
    let all = settings(host)?;
    let app = host.data_dir()?.to_path_buf();
    let default = app.join("models");
    let dir = absolute(&all, "modelsDir").unwrap_or_else(|| default.clone());
    Some(Response::ok(&object(vec![("modelsDir", path_text(dir)), ("defaultDir", path_text(default)), ("folders", extra(&all)?)])))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;

    fn host(config: &str) -> (FakeHost, PathBuf) {
        let dir = std::env::temp_dir().join(format!("kesherd-models-{}-{}", std::process::id(), config.len()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.json"), config).unwrap();
        (FakeHost { data: Some(dir.clone()), ..Default::default() }, dir)
    }

    #[test]
    fn the_default_folder_and_the_extra_ones() {
        let (h, dir) = host(r#"{"modelFolders":[{"folder":"/x","source":"lmstudio"}],"apiKey":"SECRET"}"#);
        let body = folders(&h).unwrap().body;
        let default = dir.join("models").to_string_lossy().into_owned();
        let want = object(vec![("modelsDir", Json::text(default.clone())), ("defaultDir", Json::text(default)), ("folders", extra(&Json::parse(r#"{"modelFolders":[{"folder":"/x","source":"lmstudio"}]}"#).unwrap()).unwrap())]).write();
        assert_eq!(body, want);
        assert!(!body.contains("SECRET"));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_relative_download_folder_is_not_taken_and_odd_shapes_decline() {
        let (h, dir) = host(r#"{"modelsDir":"relative","modelFolders":[]}"#);
        assert!(folders(&h).unwrap().body.contains(r#""folders":[]"#));
        assert!(!folders(&h).unwrap().body.contains("relative"));
        std::fs::remove_dir_all(dir).ok();
        let (h, dir) = host(r#"{"modelFolders":[{"folder":1}]}"#);
        assert!(folders(&h).is_none());
        std::fs::remove_dir_all(dir).ok();
    }
}
