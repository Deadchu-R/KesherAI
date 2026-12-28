//! `GET /api/pipelines` and `/:id` (K90), as `Pipelines.list` and `get` (packages/core/src/pipelines.ts) read
//! `pipelines/`, and `DELETE /api/pipelines/:id` as `remove` does it (the app keeps no copy of these files). Change both
//! sides together. The list is answered without the templates, which the app adds. Saving, running and the runs stay in
//! the app.

use std::collections::HashSet;
use std::path::PathBuf;

use crate::api::{Host, Json, Request, Response};
use crate::store_files::{is_id, list_folder, parse_json};

use super::store_file::remove_at;
use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/pipelines", handle: |_, host| list(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/pipelines/:id", handle: |req, host| one(req, host).unwrap_or_else(Response::declined) },
    Route { method: "DELETE", pattern: "/api/pipelines/:id", handle: |req, host| file(req, host).map_or_else(Response::declined, |f| remove_at(&f)) },
];

const MAX_PIPELINES: usize = 500;

/// A key that orders names as `localeCompare` does, for the characters where that is certain: ASCII letters and digits,
/// spaces and Hebrew letters. A final Hebrew letter sorts as the letter itself (the next code point), so two names that
/// differ only there, or in case, have one key and are left to the app.
pub(super) fn sort_key(name: &str) -> Option<String> {
    name.chars()
        .map(|c| match c {
            'a'..='z' | '0'..='9' | ' ' => Some(c),
            'A'..='Z' => Some(c.to_ascii_lowercase()),
            '\u{5da}' | '\u{5dd}' | '\u{5df}' | '\u{5e3}' | '\u{5e5}' => char::from_u32(c as u32 + 1),
            '\u{5d0}'..='\u{5ea}' => Some(c),
            _ => None,
        })
        .collect()
}

fn list(host: &dyn Host) -> Option<Response> {
    let dir = host.data_dir()?.join("pipelines");
    let mut found = Vec::new();
    for (name, kind) in list_folder(&dir)? {
        if !name.ends_with(".json") {
            continue;
        }
        if !kind.is_file() || found.len() >= MAX_PIPELINES {
            return None;
        }
        let pipeline = parse_json(&dir.join(&name))?;
        match pipeline.get("id") {
            Some(Json::Str(id)) if !id.is_empty() => found.push(pipeline),
            None => {}
            _ => return None,
        }
    }
    if found.len() > 1 {
        let mut seen = HashSet::new();
        let mut keyed = Vec::new();
        for pipeline in found {
            let key = sort_key(pipeline.get("name")?.as_str()?)?;
            if !seen.insert(key.clone()) {
                return None;
            }
            keyed.push((key, pipeline));
        }
        keyed.sort_by(|a, b| a.0.cmp(&b.0));
        found = keyed.into_iter().map(|(_, p)| p).collect();
    }
    Some(Response::ok(&Json::Obj(vec![("pipelines".into(), Json::Arr(found))])))
}

/// The pipeline's file; ids the app would strip characters from are left to it.
fn file(req: &Request<'_>, host: &dyn Host) -> Option<PathBuf> {
    let id = req.param("id").filter(|id| is_id(id, 100) && !id.contains('_'))?;
    Some(host.data_dir()?.join("pipelines").join(format!("{id}.json")))
}

fn one(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let value = parse_json(&file(req, host)?)?;
    Some(Response::ok(&value))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_keyed_as_locale_compare_orders_them() {
        let key = |s| sort_key(s).unwrap();
        assert!(key("a b") < key("a1") && key("a1") < key("Ab") && key("z") < key("א"));
        assert_eq!(key("ך"), key("כ"));
        assert_eq!(sort_key("a-b"), None);
    }
}
