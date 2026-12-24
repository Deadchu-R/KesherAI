//! The task inbox's queue file, `task-inbox.json`, read only (docs/KESHERD.md, "The task inbox: reads only", K97):
//! `GET /store/task-inbox/tasks`, `/store/task-inbox/tasks/:id` and `/store/task-inbox/log-lines`. Nothing here writes it:
//! the app's runner keeps the queue in memory and writes the whole file from that, so another writer's change would be
//! lost, with or without a lock. A missing file is an empty queue; anything JavaScript could read otherwise is declined.

use std::io::ErrorKind;

use crate::agent_rules::js_space;
use crate::api::{Host, Json, Request, Response};
use crate::games::unreal_bridge::iso;
use crate::store_files::{as_javascript, read_text};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/store/task-inbox/tasks", handle: |_, host| list(host) },
    Route { method: "GET", pattern: "/store/task-inbox/tasks/:id", handle: one },
    Route { method: "GET", pattern: "/store/task-inbox/log-lines", handle: |_, host| log_lines(host) },
];

/// The largest queue file read (300 tasks with their diffs and reports are several MB).
const MAX_FILE: u64 = 64 * 1024 * 1024;
/// The last millisecond of the year 9999.
const MAX_TIME: f64 = 253_402_300_799_999.0;

/// The saved tasks, oldest first as the file has them.
fn tasks(host: &dyn Host) -> Option<Vec<Json>> {
    let file = host.data_dir().filter(|d| d.is_dir())?.join("task-inbox.json");
    if matches!(std::fs::metadata(&file), Err(e) if e.kind() == ErrorKind::NotFound) {
        return Some(Vec::new());
    }
    let Json::Obj(members) = Json::parse(&read_text(&file, MAX_FILE)?)? else { return None };
    match members.into_iter().find(|(key, _)| key == "tasks")?.1 {
        Json::Arr(tasks) if tasks.iter().all(|t| matches!(t, Json::Obj(_))) => Some(tasks),
        _ => None,
    }
}

/// A 200 only for what JavaScript would write the same way.
fn answer(key: &str, value: Json) -> Response {
    if as_javascript(&value) {
        Response::ok(&Json::Obj(vec![(key.into(), value)]))
    } else {
        Response::declined()
    }
}

/// Every task without its diff and its research report's text (the list never shows them).
fn list(host: &dyn Host) -> Response {
    let Some(mut tasks) = tasks(host) else { return Response::declined() };
    for task in &mut tasks {
        if let Json::Obj(members) = task {
            members.retain(|(key, _)| key != "diff" && key != "researchReport");
        }
    }
    answer("tasks", Json::Arr(tasks))
}

/// One task as saved, whole.
fn one(request: &Request<'_>, host: &dyn Host) -> Response {
    let id = request.param("id");
    let found = tasks(host).and_then(|all| all.into_iter().find(|t| t.get("id").and_then(Json::as_str) == id));
    found.map_or_else(Response::declined, |task| answer("task", task))
}

/// `str` of log-reader.ts: a string with its spaces folded, cut to `max` UTF-16 units; anything else is empty. `None` when
/// the cut would split a character in two.
fn text(value: Option<&Json>, max: usize) -> Option<String> {
    let mut out = String::new();
    let (mut units, mut space) = (0, false);
    for c in value.and_then(Json::as_str).unwrap_or_default().chars() {
        let c = if js_space(c) { ' ' } else { c };
        if c == ' ' && std::mem::replace(&mut space, true) {
            continue;
        }
        space = c == ' ';
        if units + c.len_utf16() > max {
            return (units == max).then_some(out);
        }
        units += c.len_utf16();
        out.push(c);
    }
    Some(out)
}

/// A time that is there and not 0; `None` for one `toISOString` writes in another form.
fn time(value: Option<&Json>) -> Option<Option<f64>> {
    match value {
        Some(Json::Num(_)) => match value.and_then(Json::as_f64).filter(|t| t.is_finite() && *t != 0.0) {
            Some(t) if !(1.0..=MAX_TIME).contains(&t) => None,
            t => Some(t),
        },
        _ => Some(None),
    }
}

fn line(at: f64, level: &str, message: String) -> (f64, Json) {
    let members = [("at", iso(at)), ("level", level.into()), ("kind", "inbox".into()), ("message", message)];
    (at, Json::Obj(members.map(|(k, v)| (k.to_string(), Json::text(v))).into()))
}

/// `inboxRunLines` of log-reader.ts: when each task started and how it ended, and the checks that failed.
fn run_lines(tasks: &[Json]) -> Option<Vec<Json>> {
    let mut out: Vec<(f64, Json)> = Vec::new();
    for task in tasks {
        let get = |key, max| text(task.get(key), max);
        let (id, title, by) = (get("id", 60)?, get("title", 160)?, get("runBy", 30)?);
        if let Some(started) = time(task.get("startedAt"))? {
            let by = if by.is_empty() { "?" } else { &by };
            out.push(line(started, "info", format!("{id} started on {by}: {title}")));
        }
        let Some(ended) = time(task.get("endedAt"))? else { continue };
        let status = get("status", 30)?;
        let level = match status.as_str() {
            "failed" => "error",
            "partial" | "skipped" | "declined" | "deferred-quota" => "warning",
            _ => "info",
        };
        let mut why = get("note", 300)?;
        if why.is_empty() {
            why = get("summary", 300)?;
        }
        let why = if why.is_empty() { why } else { format!(" — {why}") };
        out.push(line(ended, level, format!("{id} {status}: {title}{why}")));
        let Some(Json::Arr(checks)) = task.get("checks") else { continue };
        for check in checks {
            if matches!(check, Json::Null) {
                return None;
            }
            if check.get("ok") == Some(&Json::Bool(false)) {
                let (name, note) = (text(check.get("name"), 80)?, text(check.get("note"), 300)?);
                out.push(line(ended, "warning", format!("{id} check failed: {name} — {note}")));
            }
        }
    }
    out.sort_by(|a, b| a.0.total_cmp(&b.0));
    Some(out.into_iter().map(|(_, l)| Json::text(l.write())).collect())
}

fn log_lines(host: &dyn Host) -> Response {
    tasks(host).and_then(|t| run_lines(&t)).map_or_else(Response::declined, |lines| answer("lines", Json::Arr(lines)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;

    #[test]
    fn the_queue_is_read_and_never_taken_for_empty_when_damaged() {
        let dir = std::env::temp_dir().join(format!("kesherd-task-inbox-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let host = FakeHost { data: Some(dir.clone()), ..FakeHost::default() };
        assert_eq!(list(&host).body, r#"{"tasks":[]}"#);
        let file = dir.join("task-inbox.json");
        std::fs::write(&file, r#"{"tasks":[{"id":"a-1","diff":"+�","title":"t"}],"today":{}}"#).unwrap();
        assert_eq!(list(&host).body, r#"{"tasks":[{"id":"a-1","title":"t"}]}"#, "a diff that is not sent does not matter");
        for damaged in ["{\"tasks\":[", "{}", "[]", r#"{"tasks":[1]}"#, "{\"tasks\":[{\"id\":\"�\"}]}"] {
            std::fs::write(&file, damaged).unwrap();
            assert_eq!(list(&host).status, 503, "{damaged}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn text_is_cut_and_folded_as_javascript_does() {
        let cut = |s: &str, max| text(Some(&Json::text(s)), max);
        assert_eq!(cut("a \n\t\u{a0}b", 9).as_deref(), Some("a b"));
        assert_eq!(cut("ab😀", 4).as_deref(), Some("ab😀"));
        assert_eq!(cut("ab😀", 3), None);
        assert_eq!(cut("ab😀", 2).as_deref(), Some("ab"));
        assert_eq!(time(Some(&Json::number(-5.0))), None);
    }
}
