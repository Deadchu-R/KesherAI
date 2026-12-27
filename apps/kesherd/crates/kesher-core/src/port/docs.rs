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

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(text: &str) -> Json {
        Json::parse(text).unwrap()
    }

    fn field<'a>(value: &'a Json, name: &str) -> Option<&'a Json> {
        value.get(name)
    }

    #[test]
    fn summary_keeps_id_title_count_conv_and_updated() {
        let d = parse(r#"{"id":"a1","title":"Doc","convId":"c9","updatedAt":"2026-01-01"}"#);
        let out = summary(&d, "words", 3).unwrap();
        assert_eq!(field(&out, "id").and_then(Json::as_str), Some("a1"));
        assert_eq!(field(&out, "title").and_then(Json::as_str), Some("Doc"));
        assert_eq!(field(&out, "words").and_then(Json::as_f64), Some(3.0));
        assert_eq!(field(&out, "convId").and_then(Json::as_str), Some("c9"));
        assert_eq!(field(&out, "updatedAt").and_then(Json::as_str), Some("2026-01-01"));
        if let Json::Obj(members) = &out {
            let names: Vec<&str> = members.iter().map(|(k, _)| k.as_str()).collect();
            assert_eq!(names, ["id", "title", "words", "convId", "updatedAt"]);
        } else {
            panic!("not an object");
        }
    }

    #[test]
    fn summary_omits_missing_or_empty_conv_id() {
        let base = r#"{"id":"a1","title":"Doc","updatedAt":"2026-01-01"}"#;
        assert!(field(&summary(&parse(base), "words", 0).unwrap(), "convId").is_none());
        let empty = parse(r#"{"id":"a1","title":"Doc","convId":"","updatedAt":"2026-01-01"}"#);
        assert!(field(&summary(&empty, "words", 0).unwrap(), "convId").is_none());
    }

    #[test]
    fn summary_declines_bad_or_missing_fields() {
        for text in [
            r#"{"title":"Doc","updatedAt":"2026-01-01"}"#,          // no id
            r#"{"id":"a1","updatedAt":"2026-01-01"}"#,               // no title
            r#"{"id":"a1","title":"Doc"}"#,                          // no updatedAt
            r#"{"id":1,"title":"Doc","updatedAt":"2026-01-01"}"#,   // id not a string
            r#"{"id":"a1","title":"Doc","updatedAt":1}"#,            // updatedAt not a string
            r#"{"id":"a1","title":"Doc","convId":1,"updatedAt":"2026-01-01"}"#, // convId not a string
            r#"{"id":"a1","title":"Doc","convId":null,"updatedAt":"2026-01-01"}"#,
        ] {
            assert!(summary(&parse(text), "words", 1).is_none(), "{text}");
        }
        // A non-object has no fields at all.
        assert!(summary(&parse(r#"[1]"#), "words", 1).is_none());
    }

    #[test]
    fn summary_keeps_empty_strings_and_zero_count() {
        let d = parse(r#"{"id":"","title":"","updatedAt":""}"#);
        let out = summary(&d, "cells", 0).unwrap();
        assert_eq!(field(&out, "id").and_then(Json::as_str), Some(""));
        assert_eq!(field(&out, "title").and_then(Json::as_str), Some(""));
        assert_eq!(field(&out, "cells").and_then(Json::as_f64), Some(0.0));
        assert_eq!(field(&out, "updatedAt").and_then(Json::as_str), Some(""));
    }

    #[test]
    fn page_summary_drops_content_and_counts_words() {
        let page = parse(r#"{"id":"p1","title":"Page","content":"one two  three","updatedAt":"2026-01-01"}"#);
        let out = page_summary(&page).unwrap();
        assert!(field(&out, "content").is_none());
        assert_eq!(field(&out, "words").and_then(Json::as_f64), Some(3.0));
        assert_eq!(field(&out, "id").and_then(Json::as_str), Some("p1"));
        assert_eq!(field(&out, "title").and_then(Json::as_str), Some("Page"));
        assert_eq!(field(&out, "updatedAt").and_then(Json::as_str), Some("2026-01-01"));
    }

    #[test]
    fn page_summary_declines_missing_or_bad_content() {
        for text in [
            r#"{"id":"p1"}"#,                       // no content
            r#"{"id":"p1","content":1}"#,           // content not a string
            r#"{"id":"p1","content":null}"#,
            r#"{"id":"p1","content":"x","words":1}"#, // words already there
        ] {
            assert!(page_summary(&parse(text)).is_none(), "{text}");
        }
        assert!(page_summary(&parse(r#"[1]"#)).is_none(), "not an object");
    }

    #[test]
    fn page_summary_counts_empty_content_as_zero() {
        let page = parse(r#"{"id":"p1","content":""}"#);
        let out = page_summary(&page).unwrap();
        assert_eq!(field(&out, "words").and_then(Json::as_f64), Some(0.0));
        assert_eq!(field(&out, "id").and_then(Json::as_str), Some("p1"));
    }
}
