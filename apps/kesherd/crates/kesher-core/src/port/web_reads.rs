//! The app's fetch-only reads of public lists, over `net::https`: kesherd does the transport and hands the body back
//! as it came; the app reads it as it reads its own `fetch` (`kesherdWeb` of packages/core/src/kesherd-web.ts). Only the
//! addresses below are asked (`web-read-cases.json` is read by both test suites), so an address a page sent never
//! leaves this computer. A token comes with the app's request for that one call, goes only to the one address that
//! takes it, follows no redirect and is never logged, kept or answered. Anything but a 2xx JSON answer is left to the
//! app, which then asks itself and tells the error in its own words.

use std::time::Duration;

use crate::api::{Request, Response};
use crate::json::Value;
use crate::net::https::{Https, Limits};

use super::{header_text, Route};

pub(super) static ROUTES: &[Route] =
    &[Route { method: "GET", pattern: "/api/web-read", handle: |req, _| read(req, Https::system().ok()).unwrap_or_else(Response::declined) }];

/// The header the app sends the key in.
const TOKEN_HEADER: &str = "x-kesher-web-token";

/// The only address a key goes to: the repositories of the signed-in GitHub account.
const WITH_TOKEN: &str = "https://api.github.com/user/repos?per_page=100&sort=pushed";

/// Asked without a key, exactly as written.
const OPEN: [&str; 5] = [
    "https://raw.githubusercontent.com/Deadchu-R/KesherAI/main/community/library.json",
    "https://raw.githubusercontent.com/Deadchu-R/KesherAI/main/plugins/index.json",
    "https://raw.githubusercontent.com/Deadchu-R/KesherAI/main/community/official.json",
    "https://api.github.com/search/repositories?q=topic:kesherai-plugin&sort=stars&per_page=60",
    "https://api.github.com/search/repositories?q=topic:kesherai-skill&sort=stars&per_page=50",
];

/// A repository's owner or name.
fn name(s: &str) -> bool {
    !s.is_empty() && s.len() <= 100 && s != "." && s != ".." && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
}

/// A GitHub repository, its releases, or its plugin manifest.
fn of_a_repository(url: &str) -> bool {
    if let Some(rest) = url.strip_prefix("https://api.github.com/repos/") {
        let (path, query) = rest.split_once('?').map_or((rest, None), |(p, q)| (p, Some(q)));
        let parts: Vec<&str> = path.split('/').collect();
        let page = |q: &str| q.strip_prefix("per_page=").is_some_and(|n| !n.is_empty() && n.len() <= 3 && n.bytes().all(|b| b.is_ascii_digit()));
        return match parts.as_slice() {
            [owner, repo] | [owner, repo, "releases", "latest"] => name(owner) && name(repo) && query.is_none(),
            [owner, repo, "releases"] => name(owner) && name(repo) && query.is_none_or(page),
            _ => false,
        };
    }
    let parts: Option<Vec<&str>> = url.strip_prefix("https://raw.githubusercontent.com/").map(|rest| rest.split('/').collect());
    matches!(parts.as_deref(), Some([owner, repo, "HEAD", "kesher-plugin.json"]) if name(owner) && name(repo))
}

fn read(req: &Request<'_>, https: Option<&Https>) -> Option<Response> {
    let url = req.query("url").ok()??;
    let token = header_text(req.head, TOKEN_HEADER).filter(|t| !t.is_empty()).map(|t| format!("Bearer {t}"));
    let listed = match token {
        Some(_) => url == WITH_TOKEN,
        None => OPEN.contains(&url.as_str()) || of_a_repository(&url),
    };
    if !listed {
        return None;
    }
    let mut headers = vec![("accept", "application/vnd.github+json"), ("user-agent", "KesherAI")];
    let mut limits = Limits { timeout: Duration::from_secs(10), ..Limits::default() };
    if let Some(token) = &token {
        headers.push(("authorization", token.as_str()));
        limits.redirects = 0;
    }
    let answer = https?.get(&url, &headers, limits).ok().filter(|r| (200..300).contains(&r.status))?;
    Value::parse(std::str::from_utf8(&answer.body).ok()?)?;
    Some(Response::bytes("application/json", answer.body))
}

#[cfg(test)]
mod tests {
    use super::super::civitai::test_head;
    use super::*;
    use crate::net::https::testing::{answer, serve};

    fn ask(https: &Https, url: &str, header: &str) -> Option<Vec<u8>> {
        let encoded: String = url.bytes().map(|b| format!("%{b:02X}")).collect();
        let head = test_head(&format!("/api/web-read?url={encoded}"), header);
        read(&Request { head: &head, params: Vec::new(), body: Vec::new() }, Some(https))?.bytes.map(|b| b.1)
    }

    /// The same cases as packages/core/src/kesherd-web.test.ts.
    #[test]
    fn only_the_listed_addresses_are_asked() {
        let cases = Value::parse(include_str!("../web-read-cases.json")).unwrap();
        let list = |key: &str| match cases.get(key) {
            Some(Value::Arr(items)) => items.iter().map(|v| v.as_str().unwrap().to_string()).collect::<Vec<_>>(),
            _ => panic!("{key}"),
        };
        for url in list("open") {
            assert!(OPEN.contains(&url.as_str()) || of_a_repository(&url), "{url}");
        }
        assert_eq!(list("token"), [WITH_TOKEN]);
        for url in list("refused") {
            assert!(!OPEN.contains(&url.as_str()) && url != WITH_TOKEN && !of_a_repository(&url), "{url}");
        }
    }

    #[test]
    fn the_body_comes_back_as_it_came() {
        let body = br#"{ "plugins" : ["a/b"] }"#;
        let moved = answer("301 Moved", "Location: https://api.github.com/repos/c/d\r\n", b"");
        let server = serve(&["api.github.com"], vec![answer("200 OK", "", body), moved, answer("200 OK", "", body), answer("404 No", "", b"{}"), answer("200 OK", "", b"<p>")]);
        let https = server.client();
        assert_eq!(ask(&https, "https://api.github.com/repos/a/b", "").unwrap(), body);
        assert_eq!(ask(&https, "https://api.github.com/repos/a/b", "").unwrap(), body, "a renamed repository");
        assert!(ask(&https, "https://api.github.com/repos/a/b", "").is_none(), "an error is the app's to tell");
        assert!(ask(&https, "https://api.github.com/repos/a/b", "").is_none(), "not JSON");
        assert!(ask(&https, "https://evil.example/x", "").is_none());
        let seen = server.seen.lock().unwrap();
        assert_eq!(seen.len(), 5);
        assert!(seen.iter().all(|r| !r.contains("authorization")));
    }

    #[test]
    fn a_token_goes_to_one_address_and_follows_nothing() {
        let moved = answer("302 Found", "Location: https://api.github.com/elsewhere\r\n", b"");
        let server = serve(&["api.github.com"], vec![answer("200 OK", "", b"[]"), moved]);
        let https = server.client();
        let key = "x-kesher-web-token: t%2Bk";
        assert_eq!(ask(&https, WITH_TOKEN, key).unwrap(), b"[]");
        assert!(ask(&https, WITH_TOKEN, key).is_none(), "a redirect");
        for url in [OPEN[0], "https://api.github.com/repos/a/b", "https://api.github.com/user/repos", "https://evil.example/user/repos?per_page=100&sort=pushed"] {
            assert!(ask(&https, url, key).is_none(), "{url}");
        }
        assert!(ask(&https, WITH_TOKEN, "").is_none(), "without a key it is the app's");
        let seen = server.seen.lock().unwrap();
        assert_eq!(seen.len(), 2);
        assert!(seen[0].contains("authorization: Bearer t+k\r\n"), "{}", seen[0]);
    }
}
