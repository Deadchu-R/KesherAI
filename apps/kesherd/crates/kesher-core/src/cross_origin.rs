//! SH5.2: what the app's server does with a page of another origin before a route runs: the refusal, the preflight
//! answer and the echoed origin (packages/core/src/auth.ts and the CORS plugin in server.ts). The rules themselves are
//! [`crate::appauth::guards`]. A library: nothing serves with it yet, and it does not replace the key checks.

use crate::appauth::guards::{self, Headers};

/// The refusal's body.
pub const REFUSED: &str = r#"{"error":"Requests from other websites are not allowed."}"#;
const METHODS: &str = "GET,HEAD,PUT,PATCH,POST,DELETE";

/// One request. `headers` have lower-case names.
pub struct Ask<'a> {
    pub method: &'a str,
    /// The path and query as sent.
    pub url: &'a str,
    pub ip: &'a str,
    pub headers: Headers<'a>,
    /// This computer's name.
    pub hostname: &'a str,
}

/// What to do; header names are lower-case.
#[derive(Debug, PartialEq, Eq)]
pub enum CrossOrigin {
    /// Answer 403 with [`REFUSED`] and these headers.
    Refused(Vec<(&'static str, String)>),
    /// Answer 204 with these headers.
    Preflight(Vec<(&'static str, String)>),
    /// Go on; the answer echoes this origin when there is one.
    Pass { allow_origin: Option<String> },
}

/// `None` for a bad address and for a preflight that names no method (the app answers those).
pub fn check(ask: &Ask) -> Option<CrossOrigin> {
    let path = guards::read_path(ask.url)?;
    if guards::refuses_other_site(ask.method, &path, ask.ip, ask.headers, ask.hostname) {
        return Some(CrossOrigin::Refused(vec![
            ("content-length", REFUSED.len().to_string()),
            ("content-type", "application/json; charset=utf-8".to_string()),
            ("vary", "Origin".to_string()),
        ]));
    }
    let origin = ask.headers.get("origin").filter(|o| !o.is_empty() && guards::cors_allows(ask.url, ask.ip, ask.headers, ask.hostname));
    let Some(origin) = origin.filter(|_| ask.method == "OPTIONS") else {
        // A preflight with no origin at all is the plugin's own case on the model API.
        if ask.method == "OPTIONS" && guards::cors_allows(ask.url, ask.ip, ask.headers, ask.hostname) {
            return None;
        }
        return Some(CrossOrigin::Pass { allow_origin: origin.map(str::to_string) });
    };
    ask.headers.get("access-control-request-method").filter(|m| !m.is_empty())?;
    let mut headers = Vec::new();
    if let Some(asked) = ask.headers.get("access-control-request-headers") {
        headers.push(("access-control-allow-headers", asked.to_string()));
    }
    headers.extend([
        ("access-control-allow-methods", METHODS.to_string()),
        ("access-control-allow-origin", origin.to_string()),
        ("content-length", "0".to_string()),
        ("vary", "Origin, Access-Control-Request-Headers".to_string()),
    ]);
    Some(CrossOrigin::Preflight(headers))
}
