//! `POST /v1/uasset-summary`: the main asset, class, kind and parent of a package from its header bytes
//! ([`crate::games::uasset`]); the same answer as `uassetSummary(parseUassetHeader(bytes), name)` in the app.

use crate::games::uasset::{parse_uasset_header, uasset_summary, UassetSummary};
use crate::protocol::{error_body, json_string, Request};
use crate::routing::{error_json, Endpoint, Reply};

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/uasset-summary", accept);

const MAX_BODY: usize = 4 * 1024 * 1024;

fn accept(req: &Request) -> Reply {
    let name = req.query_value("name").filter(|n| !n.is_empty());
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, move |body, _| answer(body, name.as_deref())),
        _ => error_json(400, "a Content-Length of at most 4 MiB is required"),
    }
}

fn answer(body: &[u8], name: Option<&str>) -> (u16, String) {
    if body.is_empty() {
        return (400, error_body("the body is empty"));
    }
    (200, summary_json(&uasset_summary(&parse_uasset_header(body), name)))
}

fn summary_json(s: &UassetSummary) -> String {
    let text = |v: &Option<String>| json_string(v.as_deref().unwrap_or(""));
    format!("{{\"name\":{},\"className\":{},\"kind\":{},\"parent\":{}}}", text(&s.name), text(&s.class_name), text(&s.kind), text(&s.parent))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unreadable_bytes_give_empty_texts() {
        let (status, body) = answer(b"not a package", Some("BP_Door"));
        assert_eq!((status, body.as_str()), (200, r#"{"name":"","className":"","kind":"","parent":""}"#));
    }

    #[test]
    fn an_empty_body_is_a_400() {
        assert_eq!(answer(b"", None).0, 400);
    }

    #[test]
    fn texts_are_escaped() {
        let s = UassetSummary { name: Some("a\"b".into()), class_name: Some("Blueprint".into()), kind: None, parent: None };
        assert_eq!(summary_json(&s), r#"{"name":"a\"b","className":"Blueprint","kind":"","parent":""}"#);
    }
}
