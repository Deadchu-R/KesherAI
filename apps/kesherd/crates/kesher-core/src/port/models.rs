//! The model folders' read (K72, docs/KESHERD.md, "Model files"): `GET /api/models/folders`, the download folder and the
//! extra folders, from `config.json` alone. The list of model files needs the app's live state (speeds, hardware, the
//! loaded model), and the change of the folders writes the config, so those stay in TypeScript
//! (packages/core/src/routes/models.ts). A setting of another shape declines the answer.

use crate::api::{Host, Json, Response};

use super::settings::{object, settings};
use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/models/folders", handle: |_, host| folders(host).unwrap_or_else(Response::declined) }];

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
