//! The working and interrupted lists (conversations.ts `recover`, `interrupted`): a chat on the working list at start
//! was cut by the last close and may be continued.

use crate::json::Value;

use super::ports::RunLists;

const WORKING: &str = "working";
const INTERRUPTED: &str = "interrupted";
const MOST: usize = 50;

fn id_of(entry: &Value) -> &str {
    entry.get("id").and_then(Value::as_str).unwrap_or_default()
}

fn read(lists: &dyn RunLists, name: &str) -> Vec<Value> {
    let Some(Value::Arr(list)) = lists.read(name).and_then(|text| Value::parse(&text)) else { return Vec::new() };
    let whole = |x: &Value| x.get("id").and_then(Value::as_str).is_some() && x.get("at").and_then(Value::as_str).is_some();
    list.into_iter().filter(whole).take(MOST).collect()
}

fn write(lists: &dyn RunLists, name: &str, list: Vec<Value>) {
    lists.write(name, &Value::Arr(list).write());
}

/// Moves what the last run left working to the interrupted list.
pub(super) fn recover(lists: &dyn RunLists) {
    let left = read(lists, WORKING);
    if left.is_empty() {
        return;
    }
    let mut all = read(lists, INTERRUPTED);
    all.retain(|x| !left.iter().any(|l| id_of(l) == id_of(x)));
    all.extend(left);
    write(lists, INTERRUPTED, all);
    write(lists, WORKING, Vec::new());
}

/// Adds a chat to the working list, or takes it off.
pub(super) fn working(lists: &dyn RunLists, id: &str, at: Option<&str>) {
    let mut list = read(lists, WORKING);
    list.retain(|x| id_of(x) != id);
    if let Some(at) = at {
        list.push(Value::Obj(vec![("id".into(), Value::text(id)), ("at".into(), Value::text(at))]));
    }
    write(lists, WORKING, list);
}

/// A chat's entry on the interrupted list.
pub(super) fn interrupted(lists: &dyn RunLists, id: &str) -> Option<Value> {
    read(lists, INTERRUPTED).into_iter().find(|x| id_of(x) == id)
}

/// Takes a chat off the interrupted list.
pub(super) fn take(lists: &dyn RunLists, id: &str) {
    let mut list = read(lists, INTERRUPTED);
    list.retain(|x| id_of(x) != id);
    write(lists, INTERRUPTED, list);
}
