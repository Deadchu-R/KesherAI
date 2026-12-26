//! `GET /api/runs/:id/steps` (K90): the step count of a run whose chat is not open, as `runStepsOf`
//! (packages/shared/src/runs.ts) counts it from the agent's newest `todo` list. Change both sides together. Not a route
//! of the app: `runStepsReader` (packages/core/src/runs.ts) asks it for the Runs list, so a big chat file is not parsed
//! on the app's event loop. Read-only, with `closed_chat.rs`'s rules for the file.

use crate::api::{Host, Json, Request, Response};

use super::closed_chat::{answer, events, slice, space, text};
use super::Route;

pub(super) static ROUTES: &[Route] =
    &[Route { method: "GET", pattern: "/api/runs/:id/steps", handle: |req, host| steps(req, host).unwrap_or_else(Response::declined) }];

/// `RUN_STEP_TEXT_MAX`.
const STEP_TEXT_MAX: usize = 120;

/// `v || …` of a step's text: `None` for what JavaScript could not trim.
fn words<'a>(item: &'a Json, key: &str) -> Option<&'a str> {
    match item.get(key) {
        None | Some(Json::Null) => Some(""),
        Some(v) => v.as_str(),
    }
}

/// `None` declines; `Some(None)` when the agent wrote no list or cleared it.
fn counted(events: &[Json]) -> Option<Option<Json>> {
    let newest = events.iter().rev().filter(|e| text(e, "type") == Some("todo")).find_map(|e| match e.get("items") {
        Some(Json::Arr(items)) => Some(items),
        _ => None,
    });
    let Some(items) = newest.filter(|items| !items.is_empty()) else { return Some(None) };
    if !items.iter().all(|i| matches!(i, Json::Obj(_))) {
        return None;
    }
    let done = items.iter().filter(|i| text(i, "state") == Some("done")).count();
    let mut members = vec![("done".to_string(), Json::number(done as f64)), ("total".to_string(), Json::number(items.len() as f64))];
    if let Some(item) = items.iter().find(|i| text(i, "state") == Some("in_progress")) {
        let mut said = words(item, "activeForm")?;
        if said.is_empty() {
            said = words(item, "title")?;
        }
        let said = slice(said.trim_matches(space), STEP_TEXT_MAX)?;
        if !said.is_empty() {
            members.push(("current".to_string(), Json::text(said)));
        }
    }
    Some(Some(Json::Obj(members)))
}

fn steps(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let steps = counted(&events(req, host)?)?;
    answer(steps.map(|s| ("steps", s)).into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(events: &str) -> Option<String> {
        let Json::Arr(events) = Json::parse(events).unwrap() else { panic!() };
        counted(&events).map(|s| s.map_or_else(String::new, |s| s.write()))
    }

    #[test]
    fn the_newest_list_is_counted() {
        let old = r#"{"type":"todo","items":[{"state":"pending","title":"old"}]}"#;
        let new = r#"{"type":"todo","items":[{"state":"done","title":"a"},{"state":"in_progress","title":" b ","activeForm":""}]}"#;
        assert_eq!(run(&format!("[{old},{new},{{\"type\":\"todo\"}}]")).unwrap(), r#"{"done":1,"total":2,"current":"b"}"#);
        assert_eq!(run(&format!("[{old},{{\"type\":\"todo\",\"items\":[]}}]")).unwrap(), "");
        assert_eq!(run("[]").unwrap(), "");
        assert_eq!(run(r#"[{"type":"todo","items":[null]}]"#), None);
        assert_eq!(run(r#"[{"type":"todo","items":[{"state":"in_progress","title":7}]}]"#), None);
    }
}
