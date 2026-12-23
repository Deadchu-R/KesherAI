//! The contract test: `rpc-v1.json` and the router agree. The endpoint list is read from the spec, never hard-coded.

use kesher_core::{route, Reply, Request, SPEC};

const TOKEN: &str = "contract-token-0123456789";

fn req(method: &str, path: &str, authorized: bool) -> Request {
    let mut headers = Vec::new();
    if authorized {
        headers.push(("authorization".to_string(), format!("Bearer {TOKEN}")));
    }
    Request { method: method.into(), path: path.into(), query: String::new(), headers }
}

fn status(reply: &Reply) -> Option<u16> {
    match reply {
        Reply::Json(code, _) => Some(*code),
        _ => None,
    }
}

/// The value of a line like `"key": "value",` (the line must start with the key).
fn string_value<'a>(line: &'a str, key: &str) -> Option<&'a str> {
    let rest = line.trim().strip_prefix(&format!("\"{key}\":"))?.trim_start().strip_prefix('"')?;
    rest.split('"').next()
}

/// `(method, path)` of every endpoint: an endpoint's `"method"` line comes before its `"path"` line, each on its own line.
fn endpoints() -> Vec<(String, String)> {
    let mut found = Vec::new();
    let mut method: Option<&str> = None;
    for line in SPEC.lines() {
        if let Some(m) = string_value(line, "method") {
            method = Some(m);
        } else if let Some(p) = string_value(line, "path") {
            let m = method.take().unwrap_or_else(|| panic!("endpoint {p} has no method before its path"));
            found.push((m.to_string(), p.to_string()));
        }
    }
    found
}

#[test]
fn every_spec_endpoint_is_routed_and_needs_the_token() {
    let list = endpoints();
    assert!(list.len() >= 3, "the spec lists endpoints: {list:?}");
    for (method, path) in &list {
        let with_token = route(&req(method, path, true), TOKEN);
        assert_ne!(status(&with_token), Some(404), "{method} {path} is in the spec but the router answers 404");
        assert_ne!(status(&with_token), Some(405), "{method} {path} is in the spec but the router refuses the method");
        assert_ne!(status(&with_token), Some(401), "{method} {path} is refused with a valid token");
        let without = route(&req(method, path, false), TOKEN);
        assert_eq!(status(&without), Some(401), "{method} {path} answers without a token");
    }
}

#[test]
fn a_path_not_in_the_spec_is_404() {
    let list = endpoints();
    for path in ["/v1/not-in-the-spec", "/v1", "/", "/v2/health"] {
        assert!(!list.iter().any(|(_, p)| p == path), "{path} is in the spec");
        assert_eq!(status(&route(&req("GET", path, true), TOKEN)), Some(404), "{path}");
    }
}
