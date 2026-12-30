//! The gameplay tests an Unreal project keeps (`Content/KesherTests/<name>.json`), read for the two routes that answer
//! from them: the list (`port/unreal_graph.rs`, K64) and the Functional Test stub (`port/unreal_tests.rs`, K65). One
//! judge of what is a plan, as `parsePlan` of packages/core/src/play-test.ts has it; change both sides together. What
//! cannot be judged the way JavaScript does (not plain ASCII, a value of another type, a file over 1 MB or outside the
//! project) is "unsure": the route leaves it to the app.

use std::fs;
use std::path::Path;

use crate::api::Json;

const MAX_STEPS: usize = 40;
const MAX_PLAN: u64 = 1024 * 1024;
pub(crate) const OPS: [&str; 9] = ["==", "!=", ">", "<", ">=", "<=", "contains", "exists", "near"];

/// What is kept under a test's name.
pub(crate) enum Kept {
    /// No such file.
    Missing,
    /// The app must read it.
    Unsure,
    /// Its ASCII text.
    Text(String),
}

/// The kept file of a test, by its name (`loadPlan` goes by the name's slug, not by the file's own name).
pub(crate) fn read(project: &Path, name: &str) -> Kept {
    let file = project.join("Content").join("KesherTests").join(format!("{}.json", slug(name)));
    let Ok(meta) = fs::metadata(&file) else { return Kept::Missing };
    if !meta.is_file() {
        return Kept::Missing;
    }
    if meta.len() > MAX_PLAN {
        return Kept::Unsure;
    }
    // The file must really be inside the project (not a link out of it).
    let (Ok(real), Ok(root)) = (fs::canonicalize(&file), fs::canonicalize(project)) else { return Kept::Unsure };
    if !real.starts_with(root) || crate::guard::secret(&real) {
        return Kept::Unsure;
    }
    match fs::read(&real) {
        Ok(bytes) if bytes.is_ascii() => String::from_utf8(bytes).map_or(Kept::Unsure, Kept::Text),
        _ => Kept::Unsure,
    }
}

/// Whether `parsePlan` accepts it; `None` for what this cannot judge.
pub(crate) fn valid(plan: &Json) -> Option<bool> {
    if !matches!(plan, Json::Obj(_)) {
        return Some(false);
    }
    let steps = match member(plan, "steps") {
        Some(Json::Arr(list)) if !list.is_empty() && list.len() <= MAX_STEPS => list,
        _ => return Some(false),
    };
    let map = short(member(plan, "map"), 200)?;
    if !map.is_empty() && !asset(&map) {
        return Some(false);
    }
    for s in steps {
        if !step(s)? {
            return Some(false);
        }
    }
    Some(true)
}

fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `testSlug`: letters, digits, `-` and `_`, at most 64.
pub(crate) fn slug(name: &str) -> String {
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
pub(crate) fn member<'a>(o: &'a Json, key: &str) -> Option<&'a Json> {
    match o {
        Json::Obj(members) => members.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

/// `short`: a string trimmed and cut to `max`, a missing one being "". `None` for a value that is not a string, or one
/// with non-ASCII text from an escape (`\u00a0`): JavaScript trims and cuts that its own way.
pub(crate) fn short(v: Option<&Json>, max: usize) -> Option<String> {
    match v {
        None | Some(Json::Null) => Some(String::new()),
        Some(Json::Str(s)) if s.is_ascii() => Some(s.trim_matches(js_space).chars().take(max).collect()),
        Some(_) => None,
    }
}

/// `ASSET`: `/Game|Script|Engine/` and 1 to 200 of letters, digits, `_`, `.`, `/` and `-`.
pub(crate) fn asset(s: &str) -> bool {
    ["/Game/", "/Script/", "/Engine/"].iter().any(|p| s.strip_prefix(p).is_some_and(|r| (1..=200).contains(&r.len()) && r.chars().all(|c| word(c) || "./-".contains(c))))
}

/// `KEY`: a letter, then up to 40 letters, digits or `_`.
pub(crate) fn key(s: &str) -> bool {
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

#[cfg(test)]
mod tests {
    use super::{asset, key, short, slug, Json};

    #[test]
    fn slug_normalizes_names() {
        assert_eq!(slug("Level1"), "Level1");
        assert_eq!(slug("First  !?  Map"), "First_Map");
        assert_eq!(slug(" !?First Map?! "), "First_Map");
        let prefix = "a".repeat(64);
        assert_eq!(slug(&format!("{prefix}tail")), prefix);
        assert_eq!(slug(""), "PlayTest");
        assert_eq!(slug("!?@"), "PlayTest");
    }

    #[test]
    fn short_handles_optional_ascii_strings() {
        assert_eq!(short(None, 3).as_deref(), Some(""));
        assert_eq!(short(Some(&Json::Null), 3).as_deref(), Some(""));
        let ascii = Json::Str(" \tLevel \n".into());
        assert_eq!(short(Some(&ascii), 10).as_deref(), Some("Level"));
        assert_eq!(short(Some(&ascii), 3).as_deref(), Some("Lev"));
        assert_eq!(short(Some(&Json::Str("caf\u{e9}".into())), 3), None);
        assert_eq!(short(Some(&Json::Bool(true)), 3), None);
    }

    #[test]
    fn asset_validates_prefix_and_rest() {
        assert!(asset("/Game/Maps/Level_1"));
        assert!(asset("/Script/Engine.Actor"));
        assert!(asset("/Engine/x"));
        assert!(!asset("Maps/Level_1"));
        assert!(!asset("/Game/"));
        assert!(asset(&format!("/Game/{}", "a".repeat(200))));
        assert!(!asset(&format!("/Game/{}", "a".repeat(201))));
        assert!(!asset("/Game/Maps/Level 1"));
    }

    #[test]
    fn key_validates_name() {
        assert!(key("a"));
        assert!(key("Abc_1"));
        assert!(!key(""));
        assert!(!key("1abc"));
        assert!(key(&"a".repeat(41)));
        assert!(!key(&"a".repeat(42)));
        assert!(!key("a-b"));
    }
}
