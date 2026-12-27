//! `GET /api/unreal/play-tests` (K64): the gameplay tests kept in a project (`Content/KesherTests/<name>.json`), as
//! `listPlans` and `parsePlan` of packages/core/src/play-test.ts read them; read-only. Change both sides together.
//! The answer holds `tests` only: whether the editor is connected is the app's to say, and it adds it. What needs the
//! editor link (blueprints, graph, edit, apply, vars, widget, play runs) stays in the app (D5). A plan this file cannot
//! judge the way JavaScript does (not plain ASCII, a value of another type, a file over 1 MB) leaves the whole list to
//! the app.

use std::path::Path;

use crate::api::{Host, Json, Request, Response};
use crate::store_files::list_folder;
use crate::unreal_plan::{self, member, short, slug, Kept};

use super::unreal_files::project;
use super::Route;

pub(super) static ROUTES: &[Route] = &[Route {
    method: "GET",
    pattern: "/api/unreal/play-tests",
    handle: |req, host| tests(req, host).unwrap_or_else(Response::declined),
}];

const MAX_LISTED: usize = 200;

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
        let text = match unreal_plan::read(dir, &name[..name.len() - 5]) {
            Kept::Missing => continue,
            Kept::Unsure => return None,
            Kept::Text(text) => text,
        };
        let Some(plan) = Json::parse(&text) else { continue };
        if unreal_plan::valid(&plan)? {
            out.push(summary(&plan)?);
        }
    }
    Some(Json::Obj(vec![("tests".into(), Json::Arr(out))]))
}

/// A valid plan's line in the list: name, description (if any), step count and map (if any).
fn summary(plan: &Json) -> Option<Json> {
    let mut one = vec![("name".to_string(), Json::text(slug(&short(member(plan, "name"), 80)?)))];
    if truthy(member(plan, "description")) {
        let description = short(member(plan, "description"), 400)?;
        if !description.is_empty() {
            one.push(("description".into(), Json::text(description)));
        }
    }
    let Some(Json::Arr(steps)) = member(plan, "steps") else { return None };
    one.push(("steps".into(), Json::number(steps.len() as f64)));
    let map = short(member(plan, "map"), 200)?;
    if !map.is_empty() {
        one.push(("map".into(), Json::text(map)));
    }
    Some(Json::Obj(one))
}

fn truthy(v: Option<&Json>) -> bool {
    match v {
        None | Some(Json::Null) | Some(Json::Bool(false)) => false,
        Some(Json::Str(s)) => !s.is_empty(),
        Some(Json::Num(n)) => n.parse::<f64>().is_ok_and(|x| x != 0.0),
        Some(_) => true,
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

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
        assert_eq!(kept(&[("a.json", r#"{"name":"a","description":"\u00a0x","steps":[{"do":"screenshot"}]}"#)]), "declined");
    }
}
