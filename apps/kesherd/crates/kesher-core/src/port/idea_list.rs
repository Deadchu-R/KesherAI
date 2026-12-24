//! `POST /api/ideas` (K52): the saved sessions behind `GET /api/ideas` without a search (`Ideas.list` in
//! packages/core/src/ideas.ts); read-only. The app names the folder, then adds what only it knows (progress, kept
//! recordings) and makes the list itself. Each session comes without its transcript and with only the title and verdict
//! of its ideas. Change both sides together. A session the app might read otherwise is declined.

use std::path::PathBuf;

use crate::api::{Json, Request, Response};
use crate::store_files::{is_id, list_folder, parse_json};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/ideas", handle: |req, _| sessions(req).unwrap_or_else(Response::declined) }];

const MAX_SESSIONS: usize = 5000;

/// The session as the list needs it.
fn row(session: Json) -> Option<Json> {
    let Json::Obj(members) = session else { return None };
    let mut out = Vec::new();
    let mut ideas = false;
    for (key, value) in members {
        match key.as_str() {
            "transcript" => {}
            "ideas" => {
                let Json::Arr(list) = value else { return None };
                let cut = list.iter().map(|idea| match idea {
                    Json::Obj(m) => Some(Json::Obj(m.iter().filter(|(k, _)| k == "title" || k == "verdict").cloned().collect())),
                    _ => None,
                });
                out.push((key, Json::Arr(cut.collect::<Option<_>>()?)));
                ideas = true;
            }
            _ => out.push((key, value)),
        }
    }
    ideas.then_some(Json::Obj(out))
}

fn sessions(req: &Request<'_>) -> Option<Response> {
    let body = req.json()?;
    let dir = PathBuf::from(body.get("dir")?.as_str()?);
    if !dir.is_absolute() {
        return None;
    }
    let mut out = Vec::new();
    for (name, kind) in list_folder(&dir)? {
        let Some(id) = name.strip_suffix(".json") else { continue };
        // A name the store refuses is left out, as the app leaves it out.
        if !is_id(id, 64) {
            continue;
        }
        if !kind.is_file() || out.len() >= MAX_SESSIONS {
            return None;
        }
        let session = parse_json(&dir.join(&name))?;
        // The app finds a session's progress and recording by the file's name.
        if session.get("id")?.as_str()? != id {
            return None;
        }
        out.push(row(session)?);
    }
    Some(Response::ok(&Json::Obj(vec![("sessions".into(), Json::Arr(out))])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_row_has_no_transcript() {
        let got = row(Json::parse(r#"{"id":"a","transcript":"long","ideas":[{"title":"t","prompt":"p","verdict":"good"}]}"#).unwrap()).unwrap();
        assert_eq!(got.write(), r#"{"id":"a","ideas":[{"title":"t","verdict":"good"}]}"#);
        assert!(row(Json::parse(r#"{"id":"a"}"#).unwrap()).is_none());
    }
}
