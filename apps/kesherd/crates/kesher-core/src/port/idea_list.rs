//! `POST /api/ideas` (K52): the saved sessions behind `GET /api/ideas` (`Ideas.list` in packages/core/src/ideas.ts);
//! read-only. The app names the folder, then adds what only it knows (progress, kept recordings) and makes the list
//! itself. Each session comes without its transcript and with only the title and verdict of its ideas. With a search
//! (`q`) only the sessions that hold all its words come, by the rule of `sessionMatches` (packages/shared/src/ideas.ts),
//! and the answer says `searched`. Change both sides together. A session the app might read otherwise is declined.

use std::path::PathBuf;

use crate::agent_rules::js_space;
use crate::api::{Json, Request, Response};
use crate::store_files::{is_id, list_folder, parse_json};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/ideas", handle: |req, _| sessions(req).unwrap_or_else(Response::declined) }];

const MAX_SESSIONS: usize = 5000;

/// The text as the search compares it (`fold` of ideas.ts): no Hebrew points or quote marks, one space, lower case.
fn fold(text: &str) -> String {
    let kept: String = text.chars().filter(|c| !matches!(c, '\u{591}'..='\u{5c7}' | '"' | '\'' | '“' | '”' | '„' | '׳' | '״')).collect();
    kept.split(js_space).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ").to_lowercase()
}

/// A member that the app writes as text or leaves out.
fn optional<'a>(object: &'a Json, key: &str) -> Option<&'a str> {
    match object.get(key) {
        None | Some(Json::Null) => Some(""),
        Some(value) => value.as_str(),
    }
}

/// Whether the session's transcript and ideas hold every word; `None` for a session the app would read otherwise.
fn matches(session: &Json, words: &[&str]) -> Option<bool> {
    if words.is_empty() {
        return Some(true);
    }
    let Some(Json::Arr(ideas)) = session.get("ideas") else { return None };
    let mut parts = vec![optional(session, "transcript")?.to_string()];
    for idea in ideas {
        let (title, prompt) = (idea.get("title")?.as_str()?, idea.get("prompt")?.as_str()?);
        parts.push(format!("{title} {prompt} {} {}", optional(idea, "quote")?, optional(idea, "next")?));
    }
    let hay = fold(&parts.join(" "));
    Some(words.iter().all(|w| hay.contains(w)))
}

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
    let query = fold(optional(&body, "q")?);
    let words: Vec<&str> = query.split(' ').filter(|w| !w.is_empty()).collect();
    let mut out = Vec::new();
    let mut read = 0;
    for (name, kind) in list_folder(&dir)? {
        let Some(id) = name.strip_suffix(".json") else { continue };
        // A name the store refuses is left out, as the app leaves it out.
        if !is_id(id, 64) {
            continue;
        }
        read += 1;
        if !kind.is_file() || read > MAX_SESSIONS {
            return None;
        }
        let session = parse_json(&dir.join(&name))?;
        // The app finds a session's progress and recording by the file's name.
        if session.get("id")?.as_str()? != id {
            return None;
        }
        if matches(&session, &words)? {
            out.push(row(session)?);
        }
    }
    let mut answer = vec![("sessions".into(), Json::Arr(out))];
    if !words.is_empty() {
        answer.push(("searched".into(), Json::Bool(true)));
    }
    Some(Response::ok(&Json::Obj(answer)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_word_is_looked_for_as_the_app_does() {
        let session = Json::parse(r#"{"transcript":"שָׁלוֹם  World","ideas":[{"title":"A \"Big\" one","prompt":"p","next":"call"}]}"#).unwrap();
        for (q, want) in [("שלום world", true), ("big CALL", true), ("big absent", false), ("\"'", true)] {
            let folded = fold(q);
            let words: Vec<&str> = folded.split(' ').filter(|w| !w.is_empty()).collect();
            assert_eq!(matches(&session, &words), Some(want), "{q}");
        }
        assert_eq!(matches(&Json::parse(r#"{"ideas":[{"prompt":"p"}]}"#).unwrap(), &["x"]), None, "no title");
    }

    #[test]
    fn a_row_has_no_transcript() {
        let got = row(Json::parse(r#"{"id":"a","transcript":"long","ideas":[{"title":"t","prompt":"p","verdict":"good"}]}"#).unwrap()).unwrap();
        assert_eq!(got.write(), r#"{"id":"a","ideas":[{"title":"t","verdict":"good"}]}"#);
        assert!(row(Json::parse(r#"{"id":"a"}"#).unwrap()).is_none());
    }
}
