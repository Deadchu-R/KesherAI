//! K36, projects and code environments (routes/library.ts). kesherd answers the two reads of code environments from
//! `config.json`, and only while none of them holds variables: a variable's value never leaves kesherd, the app answers
//! those itself. The rest is a library nothing asks for: the project list lives in the app's memory and the app is the
//! one writer of the settings file.
#![allow(dead_code)] // the library part: the app does not call it yet

use crate::agent_rules::js_space;
use crate::api::{Host, Request, Response};
use crate::json::Value;
use crate::store_files::parse_json;

use super::pipelines::sort_key;
use super::Route;
use crate::store::library::{Library, Owner};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/code-environments", handle: |_, host| named_list(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/code-environment", handle: |req, host| of_folder(req, host).unwrap_or_else(Response::declined) },
];

/// One section of the settings file; never the file.
fn section(host: &dyn Host, key: &str) -> Option<Value> {
    parse_json(&host.data_dir()?.join("config.json"))?.get(key).cloned()
}

/// Whether an environment may be answered: only the members `cleanEnvironment` writes, each of its kind, and no `env`.
/// `named` also allows the `id` and `name` of the named list.
fn may_leave(environment: &Value, named: bool) -> bool {
    let Value::Obj(members) = environment else { return false };
    let action = |a: &Value| matches!(a, Value::Obj(m) if m.iter().all(|(k, v)| matches!(k.as_str(), "name" | "command") && v.as_str().is_some()));
    members.iter().all(|(key, value)| match key.as_str() {
        "setup" | "setupWindows" => value.as_str().is_some(),
        "id" | "name" => named && value.as_str().is_some(),
        "actions" => matches!(value, Value::Arr(list) if list.iter().all(action)),
        _ => false,
    })
}

/// `GET /api/code-environments`.
fn named_list(host: &dyn Host) -> Option<Response> {
    let list = section(host, "namedEnvironments")?;
    matches!(&list, Value::Arr(items) if items.iter().all(|e| may_leave(e, true))).then(|| Response::ok(&list))
}

/// `GET /api/code-environment?folder=`. A folder with none is `{}`; a name that is no path is the app's to look up
/// (JavaScript also finds what every object has).
fn of_folder(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let folder = req.query("folder").ok()?.unwrap_or_default();
    let all = section(host, "codeEnvironments")?;
    if !matches!(all, Value::Obj(_)) || !(folder.is_empty() || folder.contains(['/', '\\'])) {
        return None;
    }
    match all.get(&folder) {
        Some(environment) => may_leave(environment, false).then(|| Response::ok(environment)),
        None => Some(Response::ok(&Value::Obj(Vec::new()))),
    }
}

fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

/// A member's text, trimmed and cut; `None` when there is none.
fn text(value: &Value, key: &str, max: usize) -> Option<String> {
    let t = value.get(key).and_then(Value::as_str)?.trim_matches(js_space);
    (!t.is_empty()).then(|| String::from_utf16_lossy(&t.encode_utf16().take(max).collect::<Vec<_>>()))
}

fn pair(key: &str, value: Value) -> (String, Value) {
    (key.to_string(), value)
}

fn variable(name: &str) -> bool {
    let first = name.bytes().next().is_some_and(|b| b.is_ascii_alphabetic() || b == b'_');
    first && name.len() <= 64 && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

/// `cleanEnvironment`: short texts, up to 10 actions, plain variable names; `None` when nothing is left.
pub(super) fn clean_environment(x: &Value) -> Option<Value> {
    let mut out = Vec::new();
    for key in ["setup", "setupWindows"] {
        if let Some(t) = text(x, key, 2000) {
            out.push(pair(key, Value::Str(t)));
        }
    }
    if let Some(Value::Arr(list)) = x.get("actions") {
        let actions: Vec<Value> = list
            .iter()
            .filter_map(|a| Some(Value::Obj(vec![pair("name", Value::Str(text(a, "name", 40)?)), pair("command", Value::Str(text(a, "command", 2000)?))])))
            .take(10)
            .collect();
        if !actions.is_empty() {
            out.push(pair("actions", Value::Arr(actions)));
        }
    }
    if let Some(Value::Obj(members)) = x.get("env") {
        let env: Vec<(String, Value)> =
            members.iter().filter(|(k, v)| variable(k) && v.as_str().is_some_and(|t| units(t) <= 4000)).take(50).cloned().collect();
        if !env.is_empty() {
            out.push(pair("env", Value::Obj(env)));
        }
    }
    (!out.is_empty()).then_some(Value::Obj(out))
}

/// JavaScript's `n.toString(36)` for a whole number.
fn base36(mut n: u64) -> String {
    let mut digits = Vec::new();
    loop {
        digits.push(char::from_digit((n % 36) as u32, 36).unwrap_or('0'));
        n /= 36;
        if n == 0 {
            break;
        }
    }
    digits.iter().rev().collect()
}

/// `PUT /api/code-environments/:id`: the new list and the saved item, or the status and error.
pub(super) fn save_named(list: &[Value], id: &str, body: &Value, now: u64) -> Result<(Vec<Value>, Value), (u16, &'static str)> {
    let name = text(body, "name", 40).ok_or((400, "Give the environment a name."))?;
    let new = id == "new";
    let id = if new { format!("env-{}", base36(now)) } else { id.to_string() };
    let same = |e: &Value| e.get("id").and_then(Value::as_str) == Some(&id);
    if !new && !list.iter().any(same) {
        return Err((404, "No such environment."));
    }
    if new && list.len() >= 20 {
        return Err((400, "Up to 20 environments."));
    }
    let mut members = vec![pair("id", Value::Str(id.clone())), pair("name", Value::Str(name))];
    if let Some(Value::Obj(env)) = clean_environment(body) {
        members.extend(env);
    }
    let item = Value::Obj(members);
    let saved = if new {
        list.iter().cloned().chain([item.clone()]).collect()
    } else {
        list.iter().map(|e| if same(e) { item.clone() } else { e.clone() }).collect()
    };
    Ok((saved, item))
}

/// `DELETE /api/code-environments/:id`.
pub(super) fn delete_named(list: &[Value], id: &str) -> Vec<Value> {
    list.iter().filter(|e| e.get("id").and_then(Value::as_str) != Some(id)).cloned().collect()
}

/// `{ ...record, key: value }`: a member keeps its place.
fn set(record: &mut Vec<(String, Value)>, key: &str, value: Value) {
    match record.iter_mut().find(|(k, _)| k == key) {
        Some(member) => member.1 = value,
        None => record.push(pair(key, value)),
    }
}

/// `PUT /api/code-environment?folder=`: every folder's environments after it, and the answer.
pub(super) fn save_folder(all: &Value, folder: &str, body: &Value) -> Option<(Value, Value)> {
    if folder.is_empty() {
        return None;
    }
    let mut members = match all {
        Value::Obj(m) => m.clone(),
        _ => Vec::new(),
    };
    let env = clean_environment(body);
    match &env {
        Some(env) => set(&mut members, folder, env.clone()),
        None => members.retain(|(k, _)| k != folder),
    }
    Some((Value::Obj(members), env.unwrap_or(Value::Obj(Vec::new()))))
}

/// A new project's record (`POST /api/projects`), its folder already checked; `None` without a name.
pub(super) fn new_project(id: &str, body: &Value, now: &str) -> Option<Value> {
    let name = body.get("name").and_then(Value::as_str)?.trim_matches(js_space);
    if name.is_empty() {
        return None;
    }
    let mut members = vec![pair("id", Value::Str(id.into())), pair("name", Value::Str(name.into()))];
    for key in ["workspace", "instructions"] {
        if let Some(t) = body.get(key).and_then(Value::as_str).filter(|t| !t.is_empty()) {
            members.push(pair(key, Value::Str(t.into())));
        }
    }
    members.push(pair("createdAt", Value::Str(now.into())));
    members.push(pair("updatedAt", Value::Str(now.into())));
    Some(Value::Obj(members))
}

/// A project after `PATCH /api/projects/:id` and its save, the folder already checked.
pub(super) fn patched_project(project: &Value, body: &Value, now: &str) -> Value {
    let mut members = match project {
        Value::Obj(m) => m.clone(),
        _ => Vec::new(),
    };
    if let Value::Obj(changes) = body {
        for (key, value) in changes.iter().filter(|(k, v)| k != "environment" && PATCHABLE.contains(&k.as_str()) && v.as_str().is_some()) {
            set(&mut members, key, value.clone());
        }
    }
    if let Some(environment) = body.get("environment") {
        match clean_environment(environment) {
            Some(env) => set(&mut members, "environment", env),
            None => members.retain(|(k, _)| k != "environment"),
        }
    }
    set(&mut members, "updatedAt", Value::Str(now.into()));
    Value::Obj(members)
}

/// A route's refusal: the app's status and words, or the request left to the app.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Denied {
    Answer(u16, String),
    Leave(&'static str),
}

/// What a project's `PATCH` may change: `id` or `createdAt` from a request could write over another project. A request
/// with any other member is left to the app, which drops it.
const PATCHABLE: [&str; 4] = ["name", "workspace", "instructions", "environment"];

/// `assertFolder`.
pub(super) fn assert_folder(folder: &str) -> Result<(), Denied> {
    let path = std::path::Path::new(folder);
    if !path.is_absolute() {
        return Err(Denied::Answer(400, "Use the full path of the folder, e.g. C:\\Users\\you\\Projects\\game.".to_string()));
    }
    if !path.is_dir() {
        return Err(Denied::Answer(400, format!("{folder} is not a folder on this computer.")));
    }
    Ok(())
}

/// The `workspace` a request names, checked whenever it names one.
fn checked_workspace(body: &Value) -> Result<(), Denied> {
    match body.get("workspace") {
        None | Some(Value::Null) => Ok(()),
        Some(Value::Str(folder)) if folder.is_empty() => Ok(()),
        Some(Value::Str(folder)) => assert_folder(folder),
        Some(_) => Err(Denied::Leave("a workspace that is not text")),
    }
}

/// `POST /api/projects`.
pub(super) fn create_project<O: Owner>(library: &mut Library<O>, id: &str, body: &Value, now: &str) -> Result<Value, Denied> {
    let project = new_project(id, body, now).ok_or_else(|| Denied::Answer(400, "A project needs a name".to_string()))?;
    checked_workspace(body)?;
    library.save_project(&project, now).map_err(|why| Denied::Answer(500, why))
}

/// `PATCH /api/projects/:id`.
pub(super) fn patch_project<O: Owner>(library: &mut Library<O>, id: &str, body: &Value, now: &str) -> Result<Value, Denied> {
    let project = library.project(id).ok_or_else(|| Denied::Answer(404, "Project not found".to_string()))?;
    let Value::Obj(changes) = body else { return Err(Denied::Leave("a body that is not an object")) };
    if changes.iter().any(|(k, _)| !PATCHABLE.contains(&k.as_str())) {
        return Err(Denied::Leave("a member a project does not take"));
    }
    checked_workspace(body)?;
    let next = patched_project(project, body, now);
    library.save_project(&next, now).map_err(|why| Denied::Answer(500, why))
}

/// `GET /api/projects`: by name, where the order of `localeCompare` is certain.
pub(super) fn list_projects<O: Owner>(library: &Library<O>) -> Result<Vec<Value>, Denied> {
    let mut all = library.projects().to_vec();
    if all.len() < 2 {
        return Ok(all);
    }
    let key = |p: &Value| p.get("name").and_then(Value::as_str).and_then(sort_key);
    let mut keys: Vec<String> = all.iter().map(|p| key(p).ok_or(Denied::Leave("a name only the app can place"))).collect::<Result<_, _>>()?;
    keys.sort();
    if keys.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(Denied::Leave("names only the app can order"));
    }
    all.sort_by_cached_key(|p| key(p));
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_environment_with_variables_is_never_answered() {
        let may = |json: &str, named: bool| may_leave(&Value::parse(json).expect("json"), named);
        assert!(may(r#"{"setup":"a","setupWindows":"b","actions":[{"name":"n","command":"c"}]}"#, false));
        assert!(may(r#"{"id":"env-1","name":"n","setup":"a"}"#, true));
        for held in [r#"{"env":{"A":"1"}}"#, r#"{"setup":"a","env":{}}"#, r#"{"other":1}"#, r#"{"actions":[{"env":"x"}]}"#, r#"{"setup":{"env":1}}"#, r#"{"id":"x"}"#, "[]"] {
            assert!(!may(held, false), "{held}");
        }
    }

    #[test]
    fn the_records_are_those_of_the_typescript() {
        let mut count = 0;
        for (function, input, out, line) in super::super::golden(include_str!("../../tests/fixtures/library-projects.jsonl")) {
            count += 1;
            let get = |k: &str| input.get(k).cloned().unwrap_or(Value::Null);
            let t = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("");
            let list = |k: &str| match get(k) {
                Value::Arr(a) => a,
                _ => Vec::new(),
            };
            let got = match function.as_str() {
                "clean" => clean_environment(&get("x")).unwrap_or(Value::Null),
                "named" => match save_named(&list("list"), t("id"), &get("body"), get("now").as_f64().expect("now") as u64) {
                    Ok((saved, item)) => Value::Arr(vec![item, Value::Arr(saved)]),
                    Err((status, error)) => Value::Arr(vec![Value::number(status.into()), Value::Str(error.into())]),
                },
                "deleteNamed" => Value::Arr(delete_named(&list("list"), t("id"))),
                "folder" => save_folder(&get("all"), t("folder"), &get("body")).map_or(Value::Null, |(all, env)| Value::Arr(vec![env, all])),
                "create" => new_project("id-1", &get("body"), t("now")).unwrap_or(Value::Null),
                "patch" => patched_project(&get("project"), &get("body"), t("now")),
                other => panic!("unknown function {other}"),
            };
            assert_eq!(got.write(), out.write(), "{line}");
        }
        assert!(count > 25, "{count}");
    }
}
