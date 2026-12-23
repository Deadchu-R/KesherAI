//! `GET /api/docs`, `/api/sheets`, `/api/decks`, `/api/pages` and each one's `/:id` (K49), as
//! packages/core/src/routes/{docs,sheets,decks,pages}.ts answer them from their folders; read-only. Change both sides
//! together. A missing item, a bad id or a file the app could read otherwise is declined.

use crate::api::{Host, Json, Request, Response};
use crate::store_files::{is_id, newest_first, read_folder, read_json, words};

use super::Route;

/// One kind of item: its folder, its longest id, the member its list is under, and what the list shows of one.
struct Kind {
    folder: &'static str,
    max_id: usize,
    wrap: Option<&'static str>,
    summary: fn(&Json) -> Option<Json>,
}

const DOCS: Kind = Kind { folder: "docs", max_id: 80, wrap: Some("docs"), summary: |d| summary(d, "words", words(d.get("body")?.as_str()?)) };
const SHEETS: Kind = Kind {
    folder: "sheets",
    max_id: 80,
    wrap: Some("sheets"),
    summary: |d| match d.get("cells")? {
        Json::Obj(cells) => summary(d, "cells", cells.len()),
        _ => None,
    },
};
const DECKS: Kind = Kind {
    folder: "decks",
    max_id: 80,
    wrap: Some("decks"),
    summary: |d| match d.get("slides")? {
        Json::Arr(slides) => summary(d, "slides", slides.len()),
        _ => None,
    },
};
const PAGES: Kind = Kind { folder: "pages", max_id: 64, wrap: None, summary: page_summary };

macro_rules! routes {
    ($($kind:ident $list:literal $one:literal),*) => {
        &[$(
            Route { method: "GET", pattern: $list, handle: |_, host| list(&$kind, host).unwrap_or_else(Response::declined) },
            Route { method: "GET", pattern: $one, handle: |req, host| item(&$kind, req, host).unwrap_or_else(Response::declined) },
        )*]
    };
}

pub(super) static ROUTES: &[Route] = routes!(DOCS "/api/docs" "/api/docs/:id", SHEETS "/api/sheets" "/api/sheets/:id", DECKS "/api/decks" "/api/decks/:id", PAGES "/api/pages" "/api/pages/:id");

/// `{id, title, <count>, convId?, updatedAt}`, as the three stores' `list` builds it.
fn summary(d: &Json, count: &str, n: usize) -> Option<Json> {
    let text = |name: &str| d.get(name)?.as_str().map(|s| (name.to_string(), Json::text(s)));
    let mut out = vec![text("id")?, text("title")?, (count.to_string(), Json::number(n as f64))];
    match d.get("convId") {
        None => {}
        Some(Json::Str(s)) if s.is_empty() => {}
        Some(Json::Str(_)) => out.push(text("convId")?),
        Some(_) => return None,
    }
    out.push(text("updatedAt")?);
    Some(Json::Obj(out))
}

/// `({ content, ...rest }) => ({ ...rest, words })`.
fn page_summary(page: &Json) -> Option<Json> {
    let Json::Obj(members) = page else { return None };
    if page.get("words").is_some() {
        return None;
    }
    let n = words(page.get("content")?.as_str()?);
    let mut rest: Vec<_> = members.iter().filter(|(k, _)| k != "content").cloned().collect();
    rest.push(("words".into(), Json::number(n as f64)));
    Some(Json::Obj(rest))
}

fn list(kind: &Kind, host: &dyn Host) -> Option<Response> {
    let mut items = read_folder(&host.data_dir()?.join(kind.folder), kind.max_id)?;
    newest_first(&mut items)?;
    let shown = Json::Arr(items.iter().map(kind.summary).collect::<Option<_>>()?);
    Some(Response::ok(&match kind.wrap {
        Some(name) => Json::Obj(vec![(name.into(), shown)]),
        None => shown,
    }))
}

fn item(kind: &Kind, req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let id = req.param("id").filter(|id| is_id(id, kind.max_id))?;
    let item = read_json(&host.data_dir()?.join(kind.folder).join(format!("{id}.json")))?;
    matches!(item, Json::Obj(_)).then(|| Response::ok(&item))
}
