//! Routes of the app that kesherd can answer too (K30). Each keeps the app's own path (`/api/…`); the app asks only
//! while `kesherd.enabled` is on, and answers itself on anything but a 200 (packages/core/src/kesherd-port.ts). A file
//! here holds `pub(super) static ROUTES: &[Route]`; `build.rs` finds it, so no list is edited.

use std::path::{Path, PathBuf};

use crate::api::{Host, Request, Response, DATA_HEADER};
use crate::protocol;
use crate::routing::Reply;

include!(concat!(env!("OUT_DIR"), "/port.rs"));

/// The largest request body.
pub const MAX_BODY: usize = 1024 * 1024;

/// One moved route.
pub struct Route {
    /// `GET`, `POST`, `PUT` or `DELETE`.
    pub method: &'static str,
    /// The app's path; a `:name` segment matches any one segment.
    pub pattern: &'static str,
    /// Answers it.
    pub handle: fn(&Request<'_>, &dyn Host) -> Response,
}

type Params = Vec<(&'static str, String)>;

/// The `:name` values when the path fits the pattern.
fn fits(pattern: &'static str, path: &str) -> Option<Params> {
    let mut params = Vec::new();
    let mut segments = path.split('/');
    for want in pattern.split('/') {
        let got = segments.next()?;
        match want.strip_prefix(':') {
            Some(name) if !got.is_empty() => params.push((name, protocol::form_decode(&got.replace('+', "%2B"))?)),
            _ if want == got => {}
            _ => return None,
        }
    }
    segments.next().is_none().then_some(params)
}

/// The route for a request: of the patterns that fit, the one with the fewest `:name` segments. `Err(true)` when the path
/// is known with other methods only.
fn find<'a>(routes: impl Iterator<Item = &'a Route>, method: &str, path: &str) -> Result<(&'a Route, Params), bool> {
    let mut known = false;
    let mut best: Option<(&Route, Params)> = None;
    for route in routes {
        let Some(params) = fits(route.pattern, path) else { continue };
        known = true;
        if route.method == method && best.as_ref().is_none_or(|(_, b)| params.len() < b.len()) {
            best = Some((route, params));
        }
    }
    best.ok_or(known)
}

/// The app's data folder of this request.
struct RequestHost(Option<PathBuf>);

impl Host for RequestHost {
    fn data_dir(&self) -> Option<&Path> {
        self.0.as_deref()
    }
}

/// The answer of a moved route; `None` when no route has this path. The caller has checked the browser and the token.
pub(crate) fn reply(head: &protocol::Request) -> Option<Reply> {
    let routes = ROUTES.iter().flat_map(|module| module.iter());
    let (route, params) = match find(routes, &head.method, &head.path) {
        Ok(found) => found,
        Err(false) => return None,
        Err(true) => return Some(crate::routing::error_json(405, "not this method")),
    };
    // A chunked body is not read here: the route must not take it for an empty one (the app's server reads it).
    if head.header("transfer-encoding").is_some() {
        return Some(crate::routing::error_json(400, "a Content-Length is required"));
    }
    let length = match head.header("content-length").map(str::parse::<usize>) {
        None => 0,
        Some(Ok(length)) if length <= MAX_BODY => length,
        _ => return Some(crate::routing::error_json(400, "the body is too long")),
    };
    let data = head.header(DATA_HEADER).and_then(|v| protocol::form_decode(&v.replace('+', "%2B"))).map(PathBuf::from).filter(|p| p.is_absolute());
    let host = RequestHost(data);
    let head = head.clone();
    let answer = move |body: &[u8]| {
        let response = (route.handle)(&Request { head: &head, params, body: body.to_vec() }, &host);
        (response.status, response.body)
    };
    Some(if length == 0 { Reply::work(move |_| answer(&[])) } else { Reply::body(length, move |body, _| answer(body)) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn none(_: &Request<'_>, _: &dyn Host) -> Response {
        Response::declined()
    }

    #[test]
    fn a_chunked_body_is_never_taken_for_an_empty_one() {
        let head = protocol::parse_request(b"GET /api/history HTTP/1.1\r\nTransfer-Encoding: chunked").unwrap();
        assert!(matches!(reply(&head), Some(Reply::Json(400, _))));
    }

    #[test]
    fn paths_fit_their_patterns() {
        static TABLE: [Route; 2] = [Route { method: "GET", pattern: "/api/x/:kind", handle: none }, Route { method: "GET", pattern: "/api/x/all", handle: none }];
        let found = |method, path| find(TABLE.iter(), method, path).map(|(r, p)| (r.pattern, p));
        assert_eq!(found("GET", "/api/x/all"), Ok(("/api/x/all", vec![])), "the literal one wins");
        assert_eq!(found("GET", "/api/x/a%20b+c"), Ok(("/api/x/:kind", vec![("kind", "a b+c".to_string())])));
        assert_eq!(found("POST", "/api/x/all"), Err(true));
        for path in ["/api/x", "/api/x/", "/api/x/a/b", "/api/x/%zz", "/api/y/a"] {
            assert_eq!(found("GET", path), Err(false), "{path}");
        }
    }
}
