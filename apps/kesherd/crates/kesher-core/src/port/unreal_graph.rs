//! `GET /api/unreal/play-tests` (K64): the gameplay tests kept in a project (`Content/KesherTests/<name>.json`), as
//! `listPlans` and `parsePlan` of packages/core/src/play-test.ts read them; read-only. Change both sides together.
//! The answer holds `tests` only: whether the editor is connected is the app's to say, and it adds it. What needs the
//! editor link (blueprints, graph, edit, apply, vars, widget, play runs) stays in the app (D5). A plan this file cannot
//! judge the way JavaScript does (not plain ASCII, a value of another type, a file over 1 MB) leaves the whole list to
//! the app.

use std::fs;
use std::path::Path;

use crate::api::{Host, Json, Request, Response};
use crate::store_files::list_folder;

use super::unreal_files::project;
use super::Route;

pub(super) static ROUTES: &[Route] = &[Route {
    method: "GET",
    pattern: "/api/unreal/play-tests",
    handle: |req, host| tests(req, host).unwrap_or_else(Response::declined),
}];

const MAX_STEPS: usize = 40;
const MAX_LISTED: usize = 200;
const MAX_PLAN: u64 = 1024 * 1024;
const OPS: [&str; 9] = ["==", "!=", ">", "<", ">=", "<=", "contains", "exists", "near"];

/// What reading one plan found.
enum Plan {
    /// `parsePlan` throws: the list leaves it out.
    Invalid,
    /// A valid plan: name, description (empty: none), step count and map (empty: none).
    Valid(String, String, usize, String),
}

fn tests(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let (_, dir) = project(req)?;
    Some(Response::ok(&list(&dir)?))
}

/// `{"tests": [...]}` of the project folder; `None` when the app must read them.
fn list(dir: &Path) -> Option<Json> {
    let folder = dir.join("Content").join("KesherTests");
    let mut names = Vec::new();
    for (name, _) in list_folder(&folder)? {
        if !name.is_ascii() {
            return None;
        }
        if name.ends_with(".json") {
            names.push(name);
        }
    }
    let mut out = Vec::new();
    for name in names.iter().take(MAX_LISTED) {
        // `loadPlan` goes by the slug of the name, not the file's own name.
        let file = folder.join(format!("{}.json", slug(&name[..name.len() - 5])));
        let Ok(meta) = fs::metadata(&file) else { continue };
        if !meta.is_file() {
            continue;
        }
        if meta.len() > MAX_PLAN {
            return None;
        }
        let real = fs::canonicalize(&file).ok()?;
        if !real.starts_with(fs::canonicalize(dir).ok()?) || crate::guard::secret(&real) {
            return None;
        }
        let bytes = fs::read(&real).ok()?;
        if !bytes.is_ascii() {
            return None;
        }
        if let Plan::Valid(name, description, steps, map) = parse(std::str::from_utf8(&bytes).ok()?)? {
            let mut one = vec![("name".to_string(), Json::text(name))];
            if !description.is_empty() {
                one.push(("description".into(), Json::text(description)));
            }
            one.push(("steps".into(), Json::number(steps as f64)));
            if !map.is_empty() {
                one.push(("map".into(), Json::text(map)));
            }
            out.push(Json::Obj(one));
        }
    }
    Some(Json::Obj(vec![("tests".into(), Json::Arr(out))]))
}

fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `testSlug`: letters, digits, `-` and `_`, at most 64.
fn slug(name: &str) -> String {
    let mut out = String::new();
    let mut gap = false;
    for c in name.trim_matches(js_space).chars() {
        if word(c) || c == '-' {
            if gap {
                out.push('_');
                gap = false;
            }
            out.push(c);
        } else {
            gap = true;
        }
    }
    if gap {
        out.push('_');
    }
    let trimmed: String = out.trim_matches('_').chars().take(64).collect();
    if trimmed.is_empty() { "PlayTest".into() } else { trimmed }
}

fn js_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '\u{b}' | '\u{c}')
}

/// The last member of that name (as `JSON.parse` keeps a repeated key).
fn member<'a>(o: &'a Json, key: &str) -> Option<&'a Json> {
    match o {
        Json::Obj(members) => members.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

/// `short`: a string trimmed and cut to `max`. `None` for a value that is not a string, a missing one being "".
fn short(v: Option<&Json>, max: usize) -> Option<String> {
    match v {
        None | Some(Json::Null) => Some(String::new()),
        Some(Json::Str(s)) => Some(s.trim_matches(js_space).chars().take(max).collect()),
        Some(_) => None,
    }
}

fn truthy(v: Option<&Json>) -> bool {
    match v {
        None | Some(Json::Null) | Some(Json::Bool(false)) => false,
        Some(Json::Str(s)) => !s.is_empty(),
        Some(Json::Num(n)) => n.parse::<f64>().is_ok_and(|x| x != 0.0),
        Some(_) => true,
    }
}

/// `ASSET`: `/Game|Script|Engine/` and 1 to 200 of letters, digits, `_`, `.`, `/` and `-`.
fn asset(s: &str) -> bool {
    ["/Game/", "/Script/", "/Engine/"].iter().any(|p| s.strip_prefix(p).is_some_and(|r| (1..=200).contains(&r.len()) && r.chars().all(|c| word(c) || "./-".contains(c))))
}

/// `KEY`: a letter, then up to 40 letters, digits or `_`.
fn key(s: &str) -> bool {
    let mut chars = s.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic()) && s.len() <= 41 && chars.all(word)
}

/// `condition`: whether it is valid; `None` for a value this cannot judge.
fn condition(raw: &Json) -> Option<bool> {
    let actor = short(member(raw, "actor"), 120)?;
    let property = short(member(raw, "property"), 120)?;
    let op = member(raw, "op").and_then(Json::as_str).filter(|o| OPS.contains(o)).unwrap_or("==");
    if actor.is_empty() || property.is_empty() || !property.chars().all(|c| word(c) || c == '.') {
        return Some(false);
    }
    let has_value = matches!(member(raw, "value"), Some(Json::Str(_) | Json::Num(_) | Json::Bool(_) | Json::Arr(_)));
    Some(op == "exists" || has_value)
}

/// One step; `Some(false)` when `parsePlan` throws on it.
fn step(s: &Json) -> Option<bool> {
    if !matches!(s, Json::Obj(_)) {
        return Some(false);
    }
    let Some(Json::Str(what)) = member(s, "do") else { return Some(false) };
    Some(match what.as_str() {
        "spawn" => asset(&short(member(s, "class"), 200)?),
        "possess" => !short(member(s, "actor"), 120)?.is_empty(),
        "input" => asset(&short(member(s, "action"), 200)?),
        "key" | "axis" => key(&short(member(s, "key"), 200)?),
        "wait" => match member(s, "until") {
            Some(until @ (Json::Obj(_) | Json::Arr(_))) => condition(until)?,
            _ => matches!(member(s, "seconds"), Some(Json::Num(_))),
        },
        "assert" => condition(s)?,
        "screenshot" => true,
        _ => false,
    })
}

/// `parsePlan` on a file's text; `None` for what this cannot judge.
fn parse(text: &str) -> Option<Plan> {
    let Some(o @ Json::Obj(_)) = Json::parse(text) else { return Some(Plan::Invalid) };
    let steps = match member(&o, "steps") {
        Some(Json::Arr(list)) if !list.is_empty() && list.len() <= MAX_STEPS => list,
        _ => return Some(Plan::Invalid),
    };
    let map = short(member(&o, "map"), 200)?;
    if !map.is_empty() && !asset(&map) {
        return Some(Plan::Invalid);
    }
    for s in steps {
        if !step(s)? {
            return Some(Plan::Invalid);
        }
    }
    let name = short(member(&o, "name"), 80)?;
    let description = if truthy(member(&o, "description")) { short(member(&o, "description"), 400)? } else { String::new() };
    Some(Plan::Valid(slug(&name), description, steps.len(), map))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kept(files: &[(&str, &str)]) -> String {
        let dir = std::env::temp_dir().join(format!("kesherd-plays-{}-{:?}", std::process::id(), std::thread::current().id()).replace(['(', ')'], ""));
        let _ = fs::remove_dir_all(&dir);
        let folder = dir.join("Content").join("KesherTests");
        fs::create_dir_all(&folder).unwrap();
        for (name, text) in files {
            fs::write(folder.join(name), text).unwrap();
        }
        let answer = list(&dir).map(|j| j.write()).unwrap_or_else(|| "declined".into());
        let _ = fs::remove_dir_all(&dir);
        answer
    }

    #[test]
    fn names_are_slugs() {
        assert_eq!(slug("Jump over the wall"), "Jump_over_the_wall");
        assert_eq!(slug("  "), "PlayTest");
        assert_eq!(slug("--a b--"), "--a_b--");
        assert_eq!(slug(&"x".repeat(80)).len(), 64);
    }

    #[test]
    fn a_valid_plan_is_listed_and_a_bad_one_is_left_out() {
        let good = r#"{"name":"Jump it","description":" up ","map":"/Game/Maps/T","steps":[{"do":"key","key":"SpaceBar"},{"do":"wait","seconds":1},{"do":"assert","actor":"player","property":"location.z","op":">","value":5}]}"#;
        let no_steps = r#"{"name":"A","steps":[]}"#;
        let bad_key = r#"{"name":"B","steps":[{"do":"key","key":"1x"}]}"#;
        let bad_do = r#"{"name":"C","steps":[{"do":"fly"}]}"#;
        let answer = kept(&[("Jump_it.json", good), ("A.json", no_steps), ("B.json", bad_key), ("C.json", bad_do), ("D.json", "{"), ("notes.txt", "x")]);
        assert_eq!(answer, r#"{"tests":[{"name":"Jump_it","description":"up","steps":3,"map":"/Game/Maps/T"}]}"#);
    }

    #[test]
    fn a_name_in_the_file_wins_and_exists_needs_no_value() {
        let plan = r#"{"name":"Real name","steps":[{"do":"wait","until":{"actor":"a","property":"p","op":"exists"}}]}"#;
        assert_eq!(kept(&[("a.json", plan)]), r#"{"tests":[{"name":"Real_name","steps":1}]}"#);
        let no_value = r#"{"name":"x","steps":[{"do":"assert","actor":"a","property":"p","op":"=="}]}"#;
        assert_eq!(kept(&[("x.json", no_value)]), r#"{"tests":[]}"#);
    }

    #[test]
    fn what_it_cannot_judge_is_left_to_the_app() {
        assert_eq!(kept(&[("a.json", r#"{"name":"é","steps":[{"do":"screenshot"}]}"#)]), "declined");
        assert_eq!(kept(&[("a.json", r#"{"name":5,"steps":[{"do":"screenshot"}]}"#)]), "declined");
        assert_eq!(kept(&[("é.json", "{}")]), "declined");
    }
}
