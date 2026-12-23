//! Sections of the app's `config.json` (design D3, docs/KESHERD.md): `GET /api/chat-bar`, `/api/web-filter` and
//! `/api/settings/keyboard` read one, and `PUT /api/chat-bar` answers its change as a patch the app applies and saves.
//! kesherd writes nothing. The file holds keys and tokens, so only the sections named here ever leave it, each in the
//! exact shape of the config's schema; anything else is declined. Change both sides together
//! (packages/core/src/routes/library.ts and system.ts).

use crate::api::{Host, Json, Request, Response};
use crate::store_files::parse_json;

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/chat-bar", handle: |_, host| chat_bar(host).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/chat-bar", handle: |req, _| change_chat_bar(req).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/web-filter", handle: |_, host| web_filter(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/settings/keyboard", handle: |_, host| keyboard(host).unwrap_or_else(Response::declined) },
];

/// One named section of the settings file. Never the file: the caller names the key.
fn section(host: &dyn Host, key: &str) -> Option<Json> {
    parse_json(&host.data_dir()?.join("config.json"))?.get(key).cloned()
}

/// An object whose values all pass `fits`.
fn object_of(value: Json, fits: fn(&Json) -> bool) -> Option<Json> {
    match &value {
        Json::Obj(pairs) if pairs.iter().all(|(_, v)| fits(v)) => Some(value),
        _ => None,
    }
}

fn is_bool(value: &Json) -> bool {
    matches!(value, Json::Bool(_))
}

fn chat_bar(host: &dyn Host) -> Option<Response> {
    Some(Response::ok(&object_of(section(host, "chatBar")?, is_bool)?))
}

/// `{ safeSearch, onion, blocked }`, those three keys in the schema's order and no other.
fn web_filter(host: &dyn Host) -> Option<Response> {
    let value = section(host, "webFilter")?;
    let Json::Obj(pairs) = &value else { return None };
    let [(a, safe), (b, onion), (c, blocked)] = pairs.as_slice() else { return None };
    let shape = a == "safeSearch" && b == "onion" && c == "blocked";
    let safe = matches!(safe.as_str(), Some("strict" | "moderate" | "off"));
    let blocked = matches!(blocked, Json::Arr(sites) if sites.len() <= 200 && sites.iter().all(|s| s.as_str().is_some_and(|s| s.encode_utf16().count() <= 200)));
    (shape && safe && is_bool(onion) && blocked).then(|| Response::ok(&value))
}

/// `{ shortcuts, off }`, as the app's route names the two settings.
fn keyboard(host: &dyn Host) -> Option<Response> {
    let shortcuts = object_of(section(host, "keyboardShortcuts")?, |v| matches!(v, Json::Null) || v.as_str().is_some())?;
    let off = section(host, "keyboardOff").filter(is_bool)?;
    Some(Response::ok(&Json::Obj(vec![("shortcuts".into(), shortcuts), ("off".into(), off)])))
}

/// `^[\w/-]{1,60}$` with at least one character that is not a digit: a number-like key would change JavaScript's key
/// order, so the app takes those itself.
fn is_button(key: &str) -> bool {
    (1..=60).contains(&key.len())
        && key.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'/' | b'-'))
        && !key.bytes().all(|b| b.is_ascii_digit())
        && key != "__proto__"
}

/// `cleanBar(body) ?? {}`: the buttons with a true or false value, the first 40.
fn change_chat_bar(req: &Request<'_>) -> Option<Response> {
    let Json::Obj(pairs) = req.json()? else { return None };
    let mut bar: Vec<(String, Json)> = Vec::new();
    for (key, value) in &pairs {
        // A repeated or number-like key: `JSON.parse` reads those otherwise.
        if pairs.iter().filter(|(k, _)| k == key).count() > 1 || (!key.is_empty() && key.bytes().all(|b| b.is_ascii_digit())) {
            return None;
        }
        if bar.len() < 40 && is_button(key) && is_bool(value) {
            bar.push((key.clone(), value.clone()));
        }
    }
    let patch = Json::Obj(vec![("chatBar".into(), Json::Obj(bar))]);
    Some(Response::ok(&Json::Obj(vec![("patch".into(), patch)])))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;

    /// A data folder with this `config.json`.
    fn host(name: &str, config: &str) -> FakeHost {
        let dir = std::env::temp_dir().join(format!("kesherd-settings-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.json"), config).unwrap();
        FakeHost { data: Some(dir), ..FakeHost::default() }
    }

    #[test]
    fn only_the_named_sections_leave_the_file() {
        let host = host(
            "read",
            r#"{
  "browserKey": "SECRET-1",
  "providers": [{ "apiKey": "SECRET-2" }],
  "chatBar": { "goal": false, "web/search": true },
  "webFilter": { "safeSearch": "moderate", "onion": false, "blocked": ["a.example"] },
  "keyboardShortcuts": { "new-chat": "Ctrl+K", "send": null },
  "keyboardOff": false
}
"#,
        );
        let answers = [chat_bar(&host), web_filter(&host), keyboard(&host)].map(|r| r.unwrap().body);
        assert_eq!(answers[0], r#"{"goal":false,"web/search":true}"#);
        assert_eq!(answers[1], r#"{"safeSearch":"moderate","onion":false,"blocked":["a.example"]}"#);
        assert_eq!(answers[2], r#"{"shortcuts":{"new-chat":"Ctrl+K","send":null},"off":false}"#);
        assert!(answers.iter().all(|a| !a.contains("SECRET")));
        std::fs::remove_dir_all(host.data.unwrap()).unwrap();
    }

    #[test]
    fn another_shape_is_left_to_the_app() {
        let host = host(
            "shape",
            r#"{"chatBar":{"goal":"SECRET"},"webFilter":{"safeSearch":"moderate","onion":false,"blocked":[],"key":"SECRET"},"keyboardOff":false}"#,
        );
        assert!(chat_bar(&host).is_none());
        assert!(web_filter(&host).is_none());
        assert!(keyboard(&host).is_none(), "a missing section has the app's default");
        std::fs::remove_dir_all(host.data.unwrap()).unwrap();
    }

    #[test]
    fn a_change_is_a_patch() {
        let change = |body: &str| {
            let head = crate::protocol::parse_request(b"PUT /api/chat-bar HTTP/1.1").unwrap();
            change_chat_bar(&Request { head: &head, params: Vec::new(), body: body.as_bytes().to_vec() }).map(|r| r.body)
        };
        assert_eq!(change(r#"{"goal":false,"x y":true,"web":"no"}"#).as_deref(), Some(r#"{"patch":{"chatBar":{"goal":false}}}"#));
        assert_eq!(change("{}").as_deref(), Some(r#"{"patch":{"chatBar":{}}}"#));
        for left in [r#"{"1":true}"#, r#"{"a":true,"a":false}"#, "[]", "nonsense"] {
            assert!(change(left).is_none(), "{left}");
        }
    }
}
