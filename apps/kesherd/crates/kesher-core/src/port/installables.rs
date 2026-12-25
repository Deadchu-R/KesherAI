//! What K75 moves of `routes/installables.ts` and `routes/parts.ts`: the answers that need only the settings file or the
//! request (design D3, docs/KESHERD.md). The installables' live side (is it here, is it installing, how big), the
//! installs, the parts switch (it starts and stops programs), the part segmenter and the update in parts need the app's
//! running state, and downloads stay in TypeScript, so they are not here. Change both sides together.

use crate::api::{Host, Json, Request, Response};
use crate::store_files::parse_json;

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/installables", handle: |req, _| list(req) },
    Route { method: "GET", pattern: "/api/user", handle: |_, host| user(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/figma", handle: |_, host| figma(host).unwrap_or_else(Response::declined) },
];

/// `GET /api/installables`: only `?folder=deps` is a list, and that list holds live state, so it stays with the app.
/// Anything else is the app's own 400.
fn list(req: &Request<'_>) -> Response {
    match req.query("folder") {
        Ok(Some(folder)) if folder == "deps" => Response::declined(),
        Ok(_) => Response::error(400, "Use ?folder=deps"),
        Err(declined) => declined,
    }
}

fn section(host: &dyn Host, key: &str) -> Option<Json> {
    parse_json(&host.data_dir()?.join("config.json"))?.get(key).cloned()
}

/// `{ name?, address? }` of the settings' `user`, only in the shape the app writes (name text, address `f`, `m` or `p`).
fn user(host: &dyn Host) -> Option<Response> {
    let value = section(host, "user")?;
    let Json::Obj(pairs) = &value else { return None };
    let fits = pairs.iter().all(|(k, v)| match k.as_str() {
        "name" => v.as_str().is_some(),
        "address" => v.as_str().is_some_and(|a| matches!(a, "f" | "m" | "p")),
        _ => false,
    });
    (fits && pairs.iter().enumerate().all(|(i, (k, _))| pairs[..i].iter().all(|(o, _)| o != k))).then(|| Response::ok(&value))
}

/// `{ connected }`: whether a token is saved, never the token itself.
fn figma(host: &dyn Host) -> Option<Response> {
    let Json::Obj(pairs) = section(host, "figma")? else { return None };
    let connected = match pairs.iter().find(|(k, _)| k == "token") {
        None => false,
        Some((_, token)) => !token.as_str()?.is_empty(),
    };
    Some(Response::ok(&Json::Obj(vec![("connected".into(), Json::Bool(connected))])))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;
    use crate::protocol::parse_request;

    fn host(name: &str, config: &str) -> FakeHost {
        let dir = std::env::temp_dir().join(format!("kesherd-installables-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.json"), config).unwrap();
        FakeHost { data: Some(dir), ..FakeHost::default() }
    }

    fn ask(target: &str) -> Response {
        let head = parse_request(format!("GET {target} HTTP/1.1\r\nHost: x").as_bytes()).unwrap();
        list(&Request { head: &head, params: vec![], body: vec![] })
    }

    #[test]
    fn the_list_answers_its_own_400_and_leaves_the_live_one() {
        let bad = ask("/api/installables");
        assert_eq!((bad.status, bad.body.as_str()), (400, r#"{"error":"Use ?folder=deps"}"#));
        assert_eq!(ask("/api/installables?folder=models").status, 400);
        assert_eq!(ask("/api/installables?folder=deps"), Response::declined());
        assert_eq!(ask("/api/installables?folder=deps&folder=x"), Response::declined());
    }

    #[test]
    fn the_user_leaves_only_in_the_apps_shape() {
        let h = host("user", r#"{"user":{"name":"Dana","address":"f"},"figma":{"token":"SECRET-TOKEN-0123456789"}}"#);
        assert_eq!(user(&h).unwrap().body, r#"{"name":"Dana","address":"f"}"#);
        assert_eq!(figma(&h).unwrap().body, r#"{"connected":true}"#);
        for config in [r#"{"user":{"address":"x"}}"#, r#"{"user":{"name":"a","key":"SECRET"}}"#, r#"{"user":[]}"#, "{}"] {
            assert!(user(&host("bad", config)).is_none(), "{config}");
        }
        assert_eq!(user(&host("empty", r#"{"user":{}}"#)).unwrap().body, "{}");
        std::fs::remove_dir_all(h.data.unwrap()).unwrap();
    }

    #[test]
    fn figma_says_connected_without_the_token() {
        for (config, want) in [(r#"{"figma":{}}"#, Some(false)), (r#"{"figma":{"token":""}}"#, Some(false)), (r#"{"figma":{"token":5}}"#, None)] {
            let got = figma(&host("figma", config)).map(|r| r.body.contains("true"));
            assert_eq!(got, want, "{config}");
        }
    }
}
