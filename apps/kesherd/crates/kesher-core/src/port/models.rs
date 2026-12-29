//! The model folders' read (K72, docs/KESHERD.md, "Model files"): `GET /api/models/folders`, the download folder and the
//! extra folders, from `config.json` alone. The list of model files needs the app's live state (speeds, hardware, the
//! loaded model), and the change of the folders writes the config, so those stay in TypeScript
//! (packages/core/src/routes/models.ts). A setting of another shape declines the answer.
//!
//! `PUT /api/models/folders` (the change) answers a patch, as the plain settings saves do (design D3): the app applies it,
//! saves `config.json` itself and refreshes its model registry. kesherd makes the folder and checks the folders exist;
//! anything the app would refuse or read otherwise is declined, so the app answers it with its own message.

use std::path::Path;

use crate::api::{Host, Json, Request, Response};

use super::settings::{body_of, object, settings};
use super::settings_changes::answer as patch_answer;
use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/models/folders", handle: |_, host| folders(host).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/models/folders", handle: |req, host| change(req, host).unwrap_or_else(Response::declined) },
];

/// `{ modelsDir, defaultDir, folders }`: where downloads go (`modelsDir` of the settings, or `<app>/models`), where they
/// go by default, and the folders models are read from, each `{ folder, source }`.
fn folders(host: &dyn Host) -> Option<Response> {
    let app = host.data_dir()?;
    Some(Response::ok(&answer(&settings(host)?, &app.join("models").to_string_lossy())?))
}

/// Where downloads go now: the setting, or the default when it is missing or empty. An empty one is the default in the
/// app; a relative one is the app's to resolve.
fn download_dir(all: &Json, default_dir: &str) -> Option<String> {
    match all.get("modelsDir") {
        None | Some(Json::Null) => Some(default_dir.to_string()),
        Some(v) => {
            let dir = v.as_str()?;
            if dir.is_empty() {
                Some(default_dir.to_string())
            } else if absolute(dir) {
                Some(dir.to_string())
            } else {
                None
            }
        }
    }
}

/// The folders models are read from, as the schema keeps them.
fn listed(all: &Json) -> Option<Vec<Json>> {
    match all.get("modelFolders") {
        None => Some(Vec::new()),
        Some(Json::Arr(items)) => items.iter().map(folder).collect(),
        Some(_) => None,
    }
}

fn answer(all: &Json, default_dir: &str) -> Option<Json> {
    let models_dir = download_dir(all, default_dir)?;
    let list = listed(all)?;
    Some(object(vec![("modelsDir", Json::text(&models_dir)), ("defaultDir", Json::text(default_dir)), ("folders", Json::Arr(list))]))
}

/// One `{ folder, source }` as the schema keeps it: both texts, no other key.
fn folder(item: &Json) -> Option<Json> {
    Some(object(vec![("folder", Json::text(item.get("folder")?.as_str()?)), ("source", Json::text(item.get("source")?.as_str()?))]))
}

/// A path of the request (the one place this file takes a path from text; guard.rs counts those lines).
fn absolute(text: &str) -> bool {
    Path::new(text).is_absolute()
}

fn pair(folder: &str, source: &str) -> Json {
    object(vec![("folder", Json::text(folder)), ("source", Json::text(source))])
}

/// The folder exists (made if needed) and a file can be written in it; the test file is removed again.
fn made_writable(dir: &str) -> Option<()> {
    std::fs::create_dir_all(dir).ok()?;
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos();
    let probe = std::path::PathBuf::from_iter([dir, &format!(".kesher-write-test-{}-{nanos}", std::process::id())]);
    std::fs::write(&probe, "ok").ok()?;
    std::fs::remove_file(&probe).ok()
}

/// Adds the download folder in use to `list` when it holds files and is not listed; whether the list changed.
fn remember_old_dir(all: &Json, default_dir: &str, list: &mut Vec<Json>) -> Option<bool> {
    let before = download_dir(all, default_dir)?;
    let has_files = std::fs::read_dir(&before).map(|mut d| d.next().is_some()).unwrap_or(false);
    if !has_files || list.iter().any(|x| x.get("folder").and_then(Json::as_str) == Some(before.as_str())) {
        return Some(false);
    }
    list.push(pair(&before, "Earlier download folder"));
    Some(true)
}

/// The change of `modelsDir` and `folders` (routes/models.ts) as a patch of `modelsDir` (`null`: back to the default)
/// and `modelFolders`. The old download folder, when it holds files, joins the folders first, as in the app.
fn change(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let body = body_of(req)?;
    let all = settings(host)?;
    let default_dir = host.data_dir()?.join("models").to_string_lossy().into_owned();
    let mut list = listed(&all)?;
    let mut patch: Vec<(&str, Json)> = Vec::new();
    let mut changed = false;
    if let Some(value) = body.get("modelsDir") {
        // The app takes `null` and "" as "the default"; any other shape is left to it.
        let dir = match value {
            Json::Null => None,
            Json::Str(s) if s.is_empty() => None,
            Json::Str(s) if absolute(s) => Some(s.as_str()),
            _ => return None,
        };
        changed = remember_old_dir(&all, &default_dir, &mut list)?;
        match dir {
            Some(dir) => {
                made_writable(dir)?;
                patch.push(("modelsDir", Json::text(dir)));
            }
            None => patch.push(("modelsDir", Json::Null)),
        }
    }
    match body.get("folders") {
        None | Some(Json::Null) => {}
        Some(Json::Arr(items)) => {
            list = Vec::new();
            for item in items {
                let dir = item.get("folder")?.as_str().filter(|d| absolute(d) && std::fs::metadata(d).is_ok_and(|m| m.is_dir()))?;
                let source = match item.get("source") {
                    None | Some(Json::Null) => "",
                    Some(v) => v.as_str()?,
                };
                if !list.iter().any(|x| x.get("folder").and_then(Json::as_str) == Some(dir)) {
                    list.push(pair(dir, if source.is_empty() { "Folder" } else { source }));
                }
            }
            changed = true;
        }
        Some(_) => return None,
    }
    if changed {
        patch.push(("modelFolders", Json::Arr(list)));
    }
    Some(patch_answer(patch))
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

    /// A made-up data folder with this `config.json`, and the answer of the PUT with this body.
    fn put(tag: &str, config: &str, body: &str) -> (std::path::PathBuf, Option<Response>) {
        let dir = std::env::temp_dir().join(format!("kesher-models-put-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.json"), config).unwrap();
        let host = crate::api::FakeHost { data: Some(dir.clone()), ..Default::default() };
        let head = crate::protocol::parse_request(b"PUT /api/models/folders HTTP/1.1").unwrap();
        let req = Request { head: &head, params: Vec::new(), body: body.as_bytes().to_vec() };
        let out = change(&req, &host);
        (dir, out)
    }

    fn text(path: &std::path::Path) -> String {
        Json::text(path.to_string_lossy().into_owned()).write()
    }

    #[test]
    fn the_change_is_a_patch_of_the_folders_given() {
        let (dir, out) = put("folders", "{}", "{}");
        assert_eq!(out.unwrap().body, r#"{"patch":{}}"#);
        let (a, b) = (dir.join("a"), dir.join("b"));
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        let body = format!(r#"{{"folders":[{{"folder":{a}}},{{"folder":{a},"source":"Again"}},{{"folder":{b},"source":"LM Studio"}}]}}"#, a = text(&a), b = text(&b));
        let host = crate::api::FakeHost { data: Some(dir.clone()), ..Default::default() };
        let head = crate::protocol::parse_request(b"PUT /api/models/folders HTTP/1.1").unwrap();
        let out = change(&Request { head: &head, params: Vec::new(), body: body.into_bytes() }, &host).unwrap();
        let want = format!(r#"{{"patch":{{"modelFolders":[{{"folder":{a},"source":"Folder"}},{{"folder":{b},"source":"LM Studio"}}]}}}}"#, a = text(&a), b = text(&b));
        assert_eq!(out.body, want);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_new_download_folder_keeps_the_old_one_with_files() {
        let tag = "dir";
        let probe = std::env::temp_dir().join(format!("kesher-models-put-{tag}-{}", std::process::id()));
        let (new, old) = (probe.join("new"), probe.join("models"));
        // The default folder holds a file: it joins the folders as the earlier download folder.
        let config = "{}";
        let _ = std::fs::remove_dir_all(&probe);
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("m.gguf"), "x").unwrap();
        std::fs::write(probe.join("config.json"), config).unwrap();
        let host = crate::api::FakeHost { data: Some(probe.clone()), ..Default::default() };
        let head = crate::protocol::parse_request(b"PUT /api/models/folders HTTP/1.1").unwrap();
        let body = format!(r#"{{"modelsDir":{}}}"#, text(&new));
        let out = change(&Request { head: &head, params: Vec::new(), body: body.into_bytes() }, &host).unwrap();
        let want = format!(r#"{{"patch":{{"modelsDir":{},"modelFolders":[{{"folder":{},"source":"Earlier download folder"}}]}}}}"#, text(&new), text(&old));
        assert_eq!(out.body, want);
        assert!(new.is_dir(), "the folder was made");
        assert_eq!(std::fs::read_dir(&new).unwrap().count(), 0, "the test file is gone");
        // Back to the default: `null`, and the folder in use (now `new`, empty) is not added.
        std::fs::write(probe.join("config.json"), format!(r#"{{"modelsDir":{}}}"#, text(&new))).unwrap();
        let out = change(&Request { head: &head, params: Vec::new(), body: br#"{"modelsDir":""}"#.to_vec() }, &host).unwrap();
        assert_eq!(out.body, r#"{"patch":{"modelsDir":null}}"#);
        std::fs::remove_dir_all(&probe).unwrap();
    }

    #[test]
    fn bad_input_is_left_to_the_app() {
        let (dir, _) = put("bad", "{}", "{}");
        let file = dir.join("file.txt");
        std::fs::write(&file, "x").unwrap();
        let host = crate::api::FakeHost { data: Some(dir.clone()), ..Default::default() };
        let head = crate::protocol::parse_request(b"PUT /api/models/folders HTTP/1.1").unwrap();
        let missing = text(&dir.join("missing"));
        let on_file = text(&file);
        for body in [
            format!(r#"{{"folders":[{{"folder":{missing}}}]}}"#),
            format!(r#"{{"folders":[{{"folder":{on_file}}}]}}"#),
            format!(r#"{{"modelsDir":{on_file}}}"#),
            r#"{"folders":[{"folder":"relative"}]}"#.to_string(),
            r#"{"folders":[{"folder":5}]}"#.to_string(),
            r#"{"folders":"x"}"#.to_string(),
            r#"{"modelsDir":5}"#.to_string(),
            r#"{"modelsDir":"relative"}"#.to_string(),
            "[]".to_string(),
        ] {
            let out = change(&Request { head: &head, params: Vec::new(), body: body.clone().into_bytes() }, &host);
            assert!(out.is_none(), "{body}");
        }
        assert!(!dir.join("missing").exists(), "nothing was made");
        std::fs::remove_dir_all(&dir).unwrap();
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
