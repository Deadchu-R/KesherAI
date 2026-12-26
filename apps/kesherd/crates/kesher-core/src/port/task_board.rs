//! `GET /api/self-work/board` (K99), as `TaskBoard.read` (packages/core/src/task-board.ts) reads `self-work/board.json`;
//! read-only. Change both sides together. The app stays the board's one writer. A worker's board is in the main app's
//! folder, so a worker does not ask. A damaged file, or one JavaScript would read otherwise, is declined.

use std::io::ErrorKind;

use crate::agent_rules::js_space;
use crate::api::{Host, Json, Response};
use crate::store_files::parse_json;

use super::Route;

pub(super) static ROUTES: &[Route] =
    &[Route { method: "GET", pattern: "/api/self-work/board", handle: |_, host| read(host).unwrap_or_else(Response::declined) }];

fn read(host: &dyn Host) -> Option<Response> {
    let file = host.data_dir().filter(|d| d.is_dir())?.join("self-work").join("board.json");
    if matches!(std::fs::metadata(&file), Err(e) if e.kind() == ErrorKind::NotFound) {
        return Some(answer(Json::number(0.0), Vec::new(), Vec::new()));
    }
    let board = parse_json(&file)?;
    let Json::Obj(_) = board else { return None };
    let rev = match board.get("rev") {
        None => Json::number(0.0),
        Some(rev @ Json::Num(_)) => rev.clone(),
        Some(_) => return None,
    };
    let list = |key| match board.get(key) {
        Some(Json::Arr(items)) => items.clone(),
        _ => Vec::new(),
    };
    let tasks = list("tasks").into_iter().map(task).collect::<Option<Vec<_>>>()?;
    Some(answer(rev, tasks, list("notes")))
}

fn answer(rev: Json, tasks: Vec<Json>, notes: Vec<Json>) -> Response {
    let members = [("rev", rev), ("tasks", Json::Arr(tasks)), ("notes", Json::Arr(notes))];
    Response::ok(&Json::Obj(members.map(|(k, v)| (k.to_string(), v)).into()))
}

/// The `[CoolDown]` and `[Fable]` title prefixes of older tasks (`categoryOf`).
fn prefix(title: &str) -> &'static str {
    let lower = title.trim_start_matches(js_space).to_ascii_lowercase();
    let cool = lower.strip_prefix("[cool").map(|rest| rest.trim_start_matches(js_space));
    if cool.is_some_and(|rest| rest.starts_with("down]")) {
        "cooldown"
    } else if lower.starts_with("[fable]") {
        "fable"
    } else {
        "normal"
    }
}

/// One task with its size and its category, the two members `TaskBoard.parse` sets.
fn task(mut task: Json) -> Option<Json> {
    let category = match task.get("category").and_then(Json::as_str) {
        Some(set @ ("normal" | "cooldown" | "fable")) => set,
        _ => prefix(task.get("title")?.as_str()?),
    };
    let size = match task.get("size").and_then(Json::as_str) {
        Some(set @ ("small" | "big")) => set,
        _ if category == "cooldown" => "small",
        _ => "big",
    };
    let (size, category) = (Json::text(size), Json::text(if category == "fable" { "fable" } else { "normal" }));
    let Json::Obj(members) = &mut task else { return None };
    for (key, value) in [("size", size), ("category", category)] {
        match members.iter_mut().find(|(k, _)| k == key) {
            Some(member) => member.1 = value,
            None => members.push((key.to_string(), value)),
        }
    }
    Some(task)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;

    #[test]
    fn the_board_is_read_as_the_app_reads_it() {
        let dir = std::env::temp_dir().join(format!("kesherd-task-board-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("self-work")).unwrap();
        let host = FakeHost { data: Some(dir.clone()), ..FakeHost::default() };
        let body = || read(&host).map(|r| r.body);
        assert_eq!(body().as_deref(), Some(r#"{"rev":0,"tasks":[],"notes":[]}"#));
        let file = dir.join("self-work").join("board.json");
        std::fs::write(&file, r#"{"rev":2,"tasks":[{"id":"t1","title":" [Cool Down] a","category":"x"},{"id":"t2","title":"[FABLE] b","size":"small"}]}"#).unwrap();
        assert_eq!(
            body().as_deref(),
            Some(r#"{"rev":2,"tasks":[{"id":"t1","title":" [Cool Down] a","category":"normal","size":"small"},{"id":"t2","title":"[FABLE] b","size":"small","category":"fable"}],"notes":[]}"#)
        );
        for left in ["{", "[]", r#"{"rev":"2"}"#, r#"{"tasks":[1]}"#, r#"{"tasks":[{"id":"t1"}]}"#] {
            std::fs::write(&file, left).unwrap();
            assert!(read(&host).is_none(), "{left}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
