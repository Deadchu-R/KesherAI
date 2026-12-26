//! `GET /api/models/folders` (K72): the download folder, its default, and the extra folders models are read from
//! (routes/models.ts). Read-only, from `config.json` (the app saves it at each change). A setting that is not of the
//! shape the app's own schema gives (a relative `modelsDir`, a folder without its `source`) declines the answer.
//! Change both sides together.

use crate::api::{Host, Json, Response};

use super::settings::{object, settings};
use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/models/folders", handle: |_, host| folders(host).unwrap_or_else(Response::declined) }];

fn folders(host: &dyn Host) -> Option<Response> {
    let data = host.data_dir()?;
    let default = data.join("models").to_str()?.to_string();
    answer(&settings(host)?, &default)
}

/// The answer for a config and the default folder; `None` when the app must say it.
fn answer(all: &Json, default: &str) -> Option<Response> {
    let dir = match all.get("modelsDir") {
        None => default,
        Some(v) => Some(v.as_str()?).filter(|s| !s.is_empty()).map_or(default, |s| s),
    };
    if dir != default && !std::path::Path::is_absolute(dir.as_ref()) {
        return None;
    }
    let list = match all.get("modelFolders") {
        None => Vec::new(),
        Some(Json::Arr(items)) => items.iter().map(entry).collect::<Option<Vec<_>>>()?,
        Some(_) => return None,
    };
    Some(Response::ok(&object(vec![("modelsDir", Json::text(dir)), ("defaultDir", Json::text(default)), ("folders", Json::Arr(list))])))
}

/// One folder as the app's schema keeps it: `folder` and `source`, both text (other keys are dropped, as zod does).
fn entry(item: &Json) -> Option<Json> {
    let folder = item.get("folder")?.as_str()?;
    let source = item.get("source")?.as_str()?;
    Some(object(vec![("folder", Json::text(folder)), ("source", Json::text(source))]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(config: &str) -> Option<String> {
        answer(&Json::parse(config).unwrap(), "/app/models").map(|r| r.body)
    }

    #[test]
    fn the_default_and_the_listed_folders_are_told_in_the_apps_order() {
        assert_eq!(said("{}").as_deref(), Some(r#"{"modelsDir":"/app/models","defaultDir":"/app/models","folders":[]}"#));
        let big = std::env::temp_dir().join("m").to_str().unwrap().replace('\\', "/");
        let set = format!(r#"{{"modelsDir":"{big}","modelFolders":[{{"folder":"/lm","source":"LM Studio","x":1}}],"apiKey":"SECRET"}}"#);
        let want = format!(r#"{{"modelsDir":"{big}","defaultDir":"/app/models","folders":[{{"folder":"/lm","source":"LM Studio"}}]}}"#);
        assert_eq!(said(&set).as_deref(), Some(want.as_str()));
        assert_eq!(said(r#"{"modelsDir":""}"#).as_deref(), Some(r#"{"modelsDir":"/app/models","defaultDir":"/app/models","folders":[]}"#));
    }

    #[test]
    fn another_shape_is_left_to_the_app() {
        for odd in [r#"{"modelsDir":"rel/m"}"#, r#"{"modelsDir":5}"#, r#"{"modelFolders":"x"}"#, r#"{"modelFolders":[{"folder":"/a"}]}"#, r#"{"modelFolders":[1]}"#] {
            assert!(said(odd).is_none(), "{odd}");
        }
    }
}
