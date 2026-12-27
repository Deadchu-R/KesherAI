//! `POST /api/games/checkpoints` (K146): the index behind `GET /api/games/checkpoints` (games.ts, `GameCheckpoints` in
//! game-checkpoints.ts); read-only. The app names the store's folder, then filters by project, orders and cuts the list
//! itself. Change both sides together. An index that is not written as the app writes it is declined.

use std::path::Path;

use crate::api::{Host, Json, Request, Response};
use crate::store_files::{as_javascript, read_text};

use super::{header_path, Route};

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/games/checkpoints", handle: |req, host| list(req, host).unwrap_or_else(Response::declined) }];

/// The largest index read.
const MAX_INDEX: u64 = 32 * 1024 * 1024;

/// `cpView` of games.ts.
fn view(c: &Json) -> Option<Json> {
    let mut out = Vec::new();
    for key in ["id", "engine", "name", "project", "source", "label", "at"] {
        out.push((key.to_string(), Json::text(c.get(key)?.as_str()?)));
    }
    match c.get("chatId") {
        None | Some(Json::Null) => {}
        Some(Json::Str(s)) if s.is_empty() => {}
        Some(Json::Str(s)) => out.push(("chatId".into(), Json::text(s.as_str()))),
        Some(_) => return None,
    }
    let Json::Arr(files) = c.get("files")? else { return None };
    let mut list = Vec::new();
    for f in files {
        let size @ Json::Num(_) = f.get("size")? else { return None };
        let mut m = vec![("rel".to_string(), Json::text(f.get("rel")?.as_str()?)), ("size".to_string(), size.clone())];
        match f.get("blob") {
            None | Some(Json::Null) => m.push(("added".into(), Json::Bool(true))),
            Some(Json::Str(s)) if s.is_empty() => m.push(("added".into(), Json::Bool(true))),
            Some(Json::Str(_)) => {}
            Some(_) => return None,
        }
        match f.get("skipped") {
            None | Some(Json::Null | Json::Bool(false)) => {}
            Some(Json::Bool(true)) => m.push(("skipped".into(), Json::Bool(true))),
            Some(_) => return None,
        }
        list.push(Json::Obj(m));
    }
    out.push(("files".into(), Json::Arr(list)));
    Some(Json::Obj(out))
}

/// The index's entries; a store without an index has none.
fn index(dir: &Path) -> Option<Vec<Json>> {
    let file = dir.join("index.json");
    if std::fs::metadata(&file).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) {
        return Some(Vec::new());
    }
    let value = Json::parse(&read_text(&file, MAX_INDEX)?)?;
    match value {
        Json::Arr(list) if list.iter().all(as_javascript) => Some(list),
        _ => None,
    }
}

fn list(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let all = index(&header_path(req.head, "x-kesher-folder")?)?;
    let shown: Option<Vec<Json>> = all.iter().map(view).collect();
    Some(Response::ok(&Json::Obj(vec![
        ("checkpoints".into(), Json::Arr(shown?)),
        ("count".into(), Json::number(all.len() as f64)),
        ("bytes".into(), Json::number(host.games()?.checkpoint_bytes(&all))),
    ])))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(text: &str) -> Json {
        Json::parse(text).expect("the test entry is JSON")
    }

    #[test]
    fn written_entry_is_shown() {
        let c = entry(r#"{"id":"g1","engine":"e","name":"n","project":"p","source":"s","label":"l","at":"2026-01-01T00:00:00Z","chatId":"c1","files":[{"rel":"a.png","size":3,"blob":"abc"}]}"#);
        let shown = view(&c).expect("a written entry is shown");
        assert_eq!(shown.write(), r#"{"id":"g1","engine":"e","name":"n","project":"p","source":"s","label":"l","at":"2026-01-01T00:00:00Z","chatId":"c1","files":[{"rel":"a.png","size":3}]}"#);
    }

    #[test]
    fn missing_field_is_declined() {
        let c = entry(r#"{"id":"g1","engine":"e","name":"n","project":"p","source":"s","at":"2026-01-01T00:00:00Z","files":[]}"#);
        assert!(view(&c).is_none());
    }

    #[test]
    fn wrong_type_is_declined() {
        let c = entry(r#"{"id":"g1","engine":"e","name":"n","project":"p","source":"s","label":"l","at":"2026-01-01T00:00:00Z","files":[{"rel":"a.png","size":"3"}]}"#);
        assert!(view(&c).is_none());
    }
}
