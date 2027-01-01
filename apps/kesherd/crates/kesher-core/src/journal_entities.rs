//! `addEntities`, `listEntities`, `editEntity`, `setAction` and `openActions` of `packages/core/src/journal.ts`,
//! as value transforms: the ids and the clock are passed in, nothing is read or written. The TypeScript stays the
//! one in use; change both sides together. Nothing calls this yet (R303).
//!
//! Entities and day insights are JSON values, so members this code does not know are kept as they are. String
//! lengths and cuts are in UTF-16 units, as in JavaScript (`kesher_base::js`).

use kesher_base::js;
use kesher_base::json::Value;

const KINDS: [&str; 4] = ["person", "project", "company", "concept"];

/// `addEntities` found a name that is not a string, so `f.name.trim()` throws.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AddError;

/// The text of a member, when it is a string.
fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// The string members of a list member, in order.
fn strings(v: &Value, key: &str) -> Vec<String> {
    match v.get(key) {
        Some(Value::Arr(items)) => items.iter().filter_map(|item| item.as_str().map(str::to_string)).collect(),
        _ => Vec::new(),
    }
}

/// A list member as a `Value`, or an empty list.
fn list(v: &Value, key: &str) -> Vec<Value> {
    match v.get(key) {
        Some(Value::Arr(items)) => items.clone(),
        _ => Vec::new(),
    }
}

/// `[...xs, ...ys]` with the first copy of each kept, in order.
fn dedup(mut first: Vec<String>, second: Vec<String>) -> Vec<String> {
    first.extend(second);
    let mut seen: Vec<String> = Vec::with_capacity(first.len());
    for item in first {
        if !seen.contains(&item) {
            seen.push(item);
        }
    }
    seen
}

/// `Array.prototype.sort()` on strings: by UTF-16 code unit, which for the day keys here is the same as byte order.
fn sorted(mut days: Vec<String>) -> Vec<String> {
    days.sort();
    days
}

/// The number of a member, or `NaN` when it is not a number.
fn number(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN)
}

/// A stable sort, newest first. A record without a time counts as 0, which keeps the order total (a comparison that
/// answers "equal" for `NaN` is not, and `sort_by` may panic on it).
fn newest_first(values: &mut [Value], key: &str) {
    let time = |v: &Value| Some(number(v, key)).filter(|n| !n.is_nan()).unwrap_or(0.0);
    values.sort_by(|a, b| time(b).total_cmp(&time(a)));
}

/// `addEntities`: folds the found names into the entities, at most the first 30. A name already known (by name or
/// alias, any case) gains the day and the time, and its summary when a note came with it; a new name is added with
/// a fresh id from `next_id`. A name is cut to 80 UTF-16 units, a note to 600. [`AddError`] when a name is not a
/// string, as `f.name.trim()` throws in the TypeScript.
pub fn add_entities(entities: &mut Vec<Value>, found: &[Value], day: &str, t: f64, next_id: &mut dyn FnMut() -> String) -> Result<(), AddError> {
    for f in found.iter().take(30) {
        let Some(raw) = text(f, "name") else { return Err(AddError) };
        let name = js::head(js::trim(raw), 80).to_string();
        let key = name.to_lowercase();
        let hit = entities.iter().position(|e| {
            text(e, "name").is_some_and(|n| n.to_lowercase() == key)
                || strings(e, "aliases").iter().any(|a| a.to_lowercase() == key)
        });
        match hit {
            Some(at) => {
                let e = &mut entities[at];
                let mut days = strings(e, "days");
                if !days.contains(&day.to_string()) {
                    days.push(day.to_string());
                }
                set(e, "days", Value::Arr(days.into_iter().map(Value::text).collect()));
                set(e, "lastSeen", Value::number(t));
                if let Some(note) = text(f, "note").filter(|note| !note.is_empty()) {
                    set(e, "summary", Value::text(js::head(note, 600)));
                }
            }
            None => {
                let kind = text(f, "kind").filter(|kind| KINDS.contains(kind)).unwrap_or("concept");
                let mut members: Vec<(String, Value)> = vec![
                    ("id".into(), Value::text(next_id())),
                    ("name".into(), Value::text(name)),
                    ("kind".into(), Value::text(kind)),
                ];
                if let Some(note) = text(f, "note").filter(|note| !note.is_empty()) {
                    members.push(("summary".into(), Value::text(js::head(note, 600))));
                }
                members.push(("aliases".into(), Value::Arr(Vec::new())));
                members.push(("days".into(), Value::Arr(vec![Value::text(day)])));
                members.push(("lastSeen".into(), Value::number(t)));
                entities.push(Value::Obj(members));
            }
        }
    }
    Ok(())
}

/// `listEntities`: all entities, most recent first. The sort is stable, as JavaScript's is.
pub fn list_entities(entities: &[Value]) -> Vec<Value> {
    let mut out = entities.to_vec();
    newest_first(&mut out, "lastSeen");
    out
}

/// `editEntity`: rename, kind, hide, parent, or merge others into this one. `None` when there is no such entity.
/// The returned value is the entity as it stands after the change.
pub fn edit_entity(entities: &mut Vec<Value>, id: &str, patch: &Value) -> Option<Value> {
    let at = entities.iter().position(|e| text(e, "id") == Some(id))?;
    if let Some(name) = text(patch, "name").map(js::trim).filter(|name| !name.is_empty()) {
        set(&mut entities[at], "name", Value::text(js::head(name, 80)));
    }
    if let Some(kind) = text(patch, "kind").filter(|kind| !kind.is_empty()) {
        set(&mut entities[at], "kind", Value::text(kind));
    }
    if let Some(Value::Bool(hidden)) = patch.get("hidden") {
        set(&mut entities[at], "hidden", Value::Bool(*hidden));
    }
    match patch.get("parent") {
        Some(Value::Null) => remove(&mut entities[at], "parent"),
        Some(Value::Str(parent)) if !parent.is_empty() && parent.as_str() != id => {
            set(&mut entities[at], "parent", Value::text(parent.clone()));
        }
        _ => {}
    }
    if let Some(Value::Arr(merge)) = patch.get("merge") {
        for other in merge.iter().filter_map(Value::as_str).map(str::to_string) {
            let Some(at) = entities.iter().position(|e| text(e, "id") == Some(other.as_str()) && text(e, "id") != Some(id)) else {
                continue;
            };
            let o = entities[at].clone();
            let target = entities.iter().position(|e| text(e, "id") == Some(id))?;
            let e = &mut entities[target];
            let mut aliases = strings(e, "aliases");
            aliases.push(text(&o, "name").unwrap_or_default().to_string());
            aliases.extend(strings(&o, "aliases"));
            set(e, "aliases", Value::Arr(dedup(aliases, Vec::new()).into_iter().map(Value::text).collect()));
            let days = sorted(dedup(strings(e, "days"), strings(&o, "days")));
            set(e, "days", Value::Arr(days.into_iter().map(Value::text).collect()));
            let seen = number(e, "lastSeen");
            let other_seen = number(&o, "lastSeen");
            // `Math.max` with a missing time (NaN) is NaN; `f64::max` would keep the other one.
            let last = if seen.is_nan() || other_seen.is_nan() { f64::NAN } else { seen.max(other_seen) };
            set(e, "lastSeen", Value::number(last));
            let _ = e;
            entities.retain(|x| text(x, "id") != Some(other.as_str()));
            for x in entities.iter_mut() {
                if text(x, "parent") == Some(other.as_str()) {
                    set(x, "parent", Value::text(id));
                }
            }
        }
    }
    entities.iter().find(|e| text(e, "id") == Some(id)).cloned()
}

/// `setAction`: marks one action done, dismissed or open again, and returns the day's insights as they stand.
pub fn set_action(insights: &mut Value, id: &str, state: &str) -> Value {
    if let Value::Obj(members) = insights {
        if let Some((_, Value::Arr(actions))) = members.iter_mut().find(|(k, _)| k == "actions") {
            if let Some(action) = actions.iter_mut().find(|a| text(a, "id") == Some(id)) {
                set(action, "state", Value::text(state));
            }
        }
    }
    insights.clone()
}

/// `openActions`: the open actions of the last 30 days (newest day first, as `days()` gives them), newest first.
/// `insights` reads one day's insights; a day with none gives an empty list.
pub fn open_actions(days: &[String], insights: &dyn Fn(&str) -> Value) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for day in days.iter().take(30) {
        for action in list(&insights(day), "actions") {
            if text(&action, "state") == Some("open") {
                // `{ ...a, day: d }`: a `day` member already there is replaced in place, else appended.
                let action = match action {
                    Value::Obj(mut members) => {
                        if let Some(slot) = members.iter_mut().find(|(k, _)| k == "day") {
                            slot.1 = Value::text(day.clone());
                        } else {
                            members.push(("day".into(), Value::text(day.clone())));
                        }
                        Value::Obj(members)
                    }
                    other => other,
                };
                out.push(action);
            }
        }
    }
    newest_first(&mut out, "t");
    out
}

/// Sets a member, keeping its place when it is already there.
fn set(v: &mut Value, key: &str, value: Value) {
    if let Value::Obj(members) = v {
        if let Some(slot) = members.iter_mut().find(|(k, _)| k == key) {
            slot.1 = value;
            return;
        }
        members.push((key.to_string(), value));
    }
}

/// Drops a member when it is there.
fn remove(v: &mut Value, key: &str) {
    if let Value::Obj(members) = v {
        members.retain(|(k, _)| k != key);
    }
}
