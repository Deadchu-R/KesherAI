//! `GET /api/unreal/play-tests` (K65), the kept gameplay tests of a project: `listPlans` of packages/core/src/play-test.ts,
//! which reads `Content/KesherTests/*.json` and keeps the plans `parsePlan` accepts. Read-only. Only the list is here: the
//! app adds what only it knows (`connected`, `headless`) and answers itself on anything but a 200. Change both sides
//! together.

use std::fs;

use crate::api::{Host, Json, Request, Response};
use crate::store_files::{list_folder, read_text};

use super::unreal_files::project;
use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/unreal/play-tests", handle: |req, host| list(req, host).unwrap_or_else(Response::declined) }];

const MAX_STEPS: usize = 40;
const MAX_TESTS: usize = 200;
const MAX_PLAN: u64 = 1024 * 1024;
const OPS: [&str; 9] = ["==", "!=", ">", "<", ">=", "<=", "contains", "exists", "near"];

/// `testSlug`: a run of other characters becomes one `_`; letters, digits, `_` and `-` stay; at most 64; `PlayTest` when
/// nothing is left.
fn slug(name: &str) -> String {
    let mut out = String::new();
    let mut gap = false;
    for c in name.trim().chars() {
        if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
            out.push(c);
            gap = false;
        } else if !gap {
            out.push('_');
            gap = true;
        }
    }
    let cut: String = out.trim_matches('_').chars().take(64).collect();
    if cut.is_empty() { "PlayTest".into() } else { cut }
}

/// JavaScript's `String(v ?? "").trim().slice(0, max)`; `None` for a value this port does not spell (an array).
fn short(v: Option<&Json>, max: usize) -> Option<String> {
    let text = match v {
        None | Some(Json::Null) => String::new(),
        Some(Json::Str(s)) => s.clone(),
        Some(Json::Num(n)) => n.clone(),
        Some(Json::Bool(b)) => b.to_string(),
        Some(Json::Obj(_)) => "[object Object]".into(),
        Some(Json::Arr(_)) => return None,
    };
    Some(text.trim().chars().take(max).collect())
}

fn truthy(v: Option<&Json>) -> bool {
    match v {
        None | Some(Json::Null) | Some(Json::Bool(false)) => false,
        Some(Json::Str(s)) => !s.is_empty(),
        Some(Json::Num(n)) => n.parse::<f64>().is_ok_and(|x| x != 0.0),
        Some(_) => true,
    }
}

/// `/^\/(Game|Script|Engine)\/[\w./-]{1,200}$/`.
fn asset(s: &str) -> bool {
    let Some(tail) = ["/Game/", "/Script/", "/Engine/"].iter().find_map(|p| s.strip_prefix(p)) else { return false };
    (1..=200).contains(&tail.chars().count()) && tail.chars().all(|c| c.is_ascii_alphanumeric() || "_./-".contains(c))
}

/// `/^[A-Za-z][\w]{0,40}$/`.
fn key(s: &str) -> bool {
    s.chars().next().is_some_and(|c| c.is_ascii_alphabetic()) && s.len() <= 41 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// `condition`: whether the actor, property, operator and value are acceptable (`None`: not spelled here).
fn condition(raw: &Json) -> Option<bool> {
    let actor = short(raw.get("actor"), 120)?;
    let property = short(raw.get("property"), 120)?;
    let op = match raw.get("op") {
        Some(Json::Str(s)) if OPS.contains(&s.as_str()) => s.as_str(),
        _ => "==",
    };
    if actor.is_empty() || property.is_empty() || !property.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.') {
        return Some(false);
    }
    let has_value = matches!(raw.get("value"), Some(Json::Str(_) | Json::Num(_) | Json::Bool(_) | Json::Arr(_)));
    Some(op == "exists" || has_value)
}

/// One step: whether `parsePlan` accepts it.
fn step(s: &Json) -> Option<bool> {
    let Json::Obj(_) = s else { return Some(false) };
    let Some(Json::Str(what)) = s.get("do") else { return Some(false) };
    Some(match what.as_str() {
        "spawn" => asset(&short(s.get("class"), 200)?),
        "possess" => !short(s.get("actor"), 120)?.is_empty(),
        "input" => asset(&short(s.get("action"), 200)?),
        "key" | "axis" => key(&short(s.get("key"), 200)?),
        "wait" => match s.get("until") {
            Some(u) if truthy(Some(u)) && matches!(u, Json::Obj(_) | Json::Arr(_)) => condition(u)?,
            _ => matches!(s.get("seconds"), Some(Json::Num(_))),
        },
        "assert" => condition(s)?,
        "screenshot" => true,
        _ => false,
    })
}

/// `parsePlan` on the file's text: `Some(Some(row))` for a plan it accepts, `Some(None)` for one it refuses, `None`
/// when this port cannot tell.
fn row(text: &str) -> Option<Option<Json>> {
    let Some(plan @ Json::Obj(_)) = Json::parse(text) else { return Some(None) };
    let Some(Json::Arr(steps)) = plan.get("steps") else { return Some(None) };
    if steps.is_empty() || steps.len() > MAX_STEPS {
        return Some(None);
    }
    let map = short(plan.get("map"), 200)?;
    if !map.is_empty() && !asset(&map) {
        return Some(None);
    }
    for s in steps {
        if !step(s)? {
            return Some(None);
        }
    }
    let name = short(plan.get("name"), 80)?;
    let mut out = vec![("name".to_string(), Json::text(slug(&name)))];
    if truthy(plan.get("description")) {
        let d = short(plan.get("description"), 400)?;
        if !d.is_empty() {
            out.push(("description".into(), Json::text(d)));
        }
    }
    out.push(("steps".into(), Json::number(steps.len() as f64)));
    if !map.is_empty() {
        out.push(("map".into(), Json::text(map)));
    }
    Some(Some(Json::Obj(out)))
}

fn list(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let (_, dir) = project(req)?;
    let tests = dir.join("Content").join("KesherTests");
    let root = fs::canonicalize(&dir).ok()?;
    let mut names: Vec<String> = list_folder(&tests)?.into_iter().map(|(n, _)| n).filter(|n| n.ends_with(".json")).collect();
    names.sort();
    let mut rows = Vec::new();
    for name in names.iter().take(MAX_TESTS) {
        // `loadPlan` reads the file named by the slug of the stem, which may be another file or none.
        let file = tests.join(format!("{}.json", slug(&name[..name.len() - 5])));
        let Ok(real) = fs::canonicalize(&file) else { continue };
        if !real.starts_with(&root) || crate::guard::secret(&real) {
            return None;
        }
        let Some(text) = read_text(&real, MAX_PLAN) else { continue };
        if let Some(r) = row(&text)? {
            rows.push(r);
        }
    }
    Some(Response::ok(&Json::Obj(vec![("tests".into(), Json::Arr(rows))])))
}
