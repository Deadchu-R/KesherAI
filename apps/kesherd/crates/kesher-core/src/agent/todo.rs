//! The chat's live task list (packages/shared/src/todo-list.ts): applying a `todo` call, what the tool answers, and
//! the lines that keep open steps in view. A step is the JSON object the events carry. Change both sides together.

use super::api::Event;
use super::js::{head, len, one_space, trim};
use crate::json::Value;

fn text(v: Option<&Value>, max: usize) -> String {
    v.and_then(Value::as_str).map_or_else(String::new, |s| head(trim(&one_space(s)), max).to_string())
}

fn either<'a>(r: &'a Value, a: &str, b: &str) -> Option<&'a Value> {
    r.get(a).filter(|v| **v != Value::Null).or_else(|| r.get(b))
}

fn state(v: Option<&Value>) -> Option<&'static str> {
    let word = one_space(&trim(v?.as_str()?).to_lowercase()).replace(' ', "_");
    match word.as_str() {
        "pending" | "todo" | "open" | "not_started" => Some("pending"),
        "in_progress" | "in-progress" | "active" | "doing" | "running" | "current" => Some("in_progress"),
        "done" | "completed" | "complete" | "finished" => Some("done"),
        _ => None,
    }
}

fn field<'a>(item: &'a Value, key: &str) -> &'a str {
    item.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// Applies one `todo` call: `items` writes the whole list, `set` changes states by id.
pub fn apply_todo(prev: &[Value], input: &Value) -> Result<Vec<Value>, String> {
    let mut items = prev.to_vec();
    let (list, set) = (input.get("items"), input.get("set"));
    if let Some(list) = list {
        let Value::Arr(list) = list else { return Err("todo: \"items\" must be a list of steps.".to_string()) };
        let mut used: Vec<String> = Vec::new();
        items.clear();
        for (n, raw) in list.iter().take(12).enumerate() {
            let wrapped;
            let r = if matches!(raw, Value::Obj(_) | Value::Arr(_)) {
                raw
            } else {
                wrapped = Value::Obj(vec![("title".to_string(), raw.clone())]);
                &wrapped
            };
            let title = text(either(r, "title", "content"), 120);
            if title.is_empty() {
                return Err(format!("todo: step {} has no title.", n + 1));
            }
            let mut id = head(&text(r.get("id"), 120), 20).to_string();
            if id.is_empty() {
                id = (n + 1).to_string();
            }
            if used.contains(&id) {
                id = format!("{id}-{}", n + 1);
            }
            used.push(id.clone());
            let active = text(r.get("activeForm"), 120);
            let mut item = vec![("id".to_string(), Value::Str(id)), ("title".to_string(), Value::Str(title.clone())), ("state".to_string(), Value::text(state(either(r, "state", "status")).unwrap_or("pending")))];
            if !active.is_empty() && active != title {
                item.push(("activeForm".to_string(), Value::Str(active)));
            }
            items.push(Value::Obj(item));
        }
    }
    if let Some(set) = set {
        let changes = match set {
            Value::Arr(a) => a.clone(),
            other => vec![other.clone()],
        };
        for r in &changes {
            let id = text(r.get("id"), 120);
            let new = state(either(r, "state", "status"));
            let ids = items.iter().map(|i| field(i, "id")).collect::<Vec<_>>().join(", ");
            let Some(Value::Obj(members)) = items.iter_mut().find(|i| field(i, "id") == id) else {
                let ids = if ids.is_empty() { "(none yet: send items)".to_string() } else { ids };
                return Err(format!("todo: there is no step \"{id}\". Steps: {ids}."));
            };
            let Some(new) = new else { return Err(format!("todo: step \"{id}\" needs a state: pending, in_progress or done.")) };
            if let Some((_, v)) = members.iter_mut().find(|(k, _)| k == "state") {
                *v = Value::text(new);
            }
        }
    }
    if list.is_none() && set.is_none() {
        return Err("todo needs \"items\" (the whole list) or \"set\" (state changes by id).".to_string());
    }
    Ok(items)
}

/// The list in the newest `todo` event.
pub fn latest_todo(events: &[Event]) -> Option<Vec<Value>> {
    events.iter().rev().filter(|e| e.kind() == "todo").find_map(|e| match e.get("items") {
        Some(Value::Arr(a)) => Some(a.clone()),
        _ => None,
    })
}

fn open(items: &[Value]) -> Vec<&Value> {
    items.iter().filter(|i| field(i, "state") != "done").collect()
}

/// What the `todo` tool answers.
pub fn todo_reply(items: &[Value]) -> String {
    if items.is_empty() {
        return "The list is cleared.".to_string();
    }
    let done = items.len() - open(items).len();
    let list: Vec<String> = items
        .iter()
        .map(|i| {
            let mark = match field(i, "state") {
                "done" => "[x]",
                "in_progress" => "[>]",
                _ => "[ ]",
            };
            format!("{mark} {}. {}", field(i, "id"), field(i, "title"))
        })
        .collect();
    let next = if done == items.len() {
        "All steps are done: give the user a short summary.".to_string()
    } else if let Some(current) = items.iter().find(|i| field(i, "state") == "in_progress") {
        format!("Now: {}. Mark it done as soon as it is finished.", field(current, "id"))
    } else {
        "Mark the next step in_progress before you start it.".to_string()
    };
    format!("{done}/{} done.\n{}\n{next}", items.len(), list.join("\n"))
}

/// The short line for the end of a tool result while steps are open.
pub fn todo_open_line(items: &[Value]) -> Option<String> {
    let open = open(items);
    if open.is_empty() {
        return None;
    }
    let titles: Vec<&str> = open.iter().map(|i| field(i, "title")).collect();
    let line = format!("Open steps: {}/{} — {}", open.len(), items.len(), titles.join("; "));
    Some(if len(&line) <= 120 { line } else { format!("{}…", head(&line, 119)) })
}

/// The message sent once when the answer comes while steps are open.
pub fn todo_open_nudge(items: &[Value]) -> Option<String> {
    let steps: Vec<String> = open(items).iter().map(|i| format!("{}. {}", field(i, "id"), field(i, "title"))).collect();
    (!steps.is_empty()).then(|| format!("[KesherAI] These steps are still open: {}. Continue, or mark them done/dropped with a reason.", steps.join("; ")))
}
