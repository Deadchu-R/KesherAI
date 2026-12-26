//! Plain settings reads (design D3, docs/KESHERD.md): an answer made of named fields of `config.json`, each of its
//! kind. A read is one line of the table. A field that is not there (and has no default) or is of another kind declines
//! the answer, so the app gives it. No field of the table holds a secret.

use crate::api::{Host, Json, Response};

use super::settings::{is_kind, object, settings, shaped, Kind};
use super::Route;

/// The answer's name, the setting (`section.field`), its kind, and the JSON the app says when it is not there.
struct Field(&'static str, &'static str, Kind, Option<&'static str>);

const fn set(name: &'static str, at: &'static str, kind: Kind) -> Field {
    Field(name, at, kind, None)
}

const BUSY: &[Field] = &[set("on", "downloadSlowWhenBusy", Kind::Bool), set("share", "downloadBusyShare", Kind::Number)];
const CONCURRENCY: &[Field] = &[set("max", "maxConcurrentDownloads", Kind::Int)];
const LIMIT: &[Field] = &[set("mbps", "downloadLimitMBps", Kind::Number)];
const PARTS: &[Field] = &[set("parts", "downloadParts", Kind::Int)];
const VERIFY: &[Field] = &[set("on", "downloadVerifyBig", Kind::Bool)];
const NOTIFY: &[Field] = &[Field("on", "notifications.bigDownloads", Kind::Bool, Some("true"))];
const IDEAS: &[Field] = &[
    set("keepAudio", "ideas.keepAudio", Kind::OneOf(&["days", "forever", "off"])),
    set("keepAudioDays", "ideas.keepAudioDays", Kind::Int),
    set("audioCapGb", "ideas.audioCapGb", Kind::Number),
];
const PRIVACY: &[Field] = &[set("mode", "privacy.mode", Kind::OneOf(&["ask", "auto-hide", "block-training-providers"])), set("neverSend", "privacy.neverSend", Kind::Texts)];
const OWN_NETWORK: &[Field] = &[Field("tailnet", "privacy.ownTailnet", Kind::Text, Some("\"\""))];

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/downloads/busy", handle: |_, host| read(host, BUSY) },
    Route { method: "GET", pattern: "/api/downloads/concurrency", handle: |_, host| read(host, CONCURRENCY) },
    Route { method: "GET", pattern: "/api/downloads/limit", handle: |_, host| read(host, LIMIT) },
    Route { method: "GET", pattern: "/api/downloads/parts", handle: |_, host| read(host, PARTS) },
    Route { method: "GET", pattern: "/api/downloads/verify-auto", handle: |_, host| read(host, VERIFY) },
    Route { method: "GET", pattern: "/api/downloads/notify", handle: |_, host| read(host, NOTIFY) },
    Route { method: "GET", pattern: "/api/ideas/audio-settings", handle: |_, host| read(host, IDEAS) },
    Route { method: "GET", pattern: "/api/privacy", handle: |_, host| read(host, PRIVACY) },
    Route { method: "GET", pattern: "/api/own-network", handle: |_, host| read(host, OWN_NETWORK) },
    Route { method: "GET", pattern: "/api/user", handle: |_, host| user(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/figma", handle: |_, host| figma(host).unwrap_or_else(Response::declined) },
];

/// The setting, or its default; `None` for another shape.
fn value(all: &Json, &Field(_, at, kind, default): &Field) -> Option<Json> {
    let found = match at.split_once('.') {
        None => all.get(at),
        Some((section, field)) => match all.get(section) {
            None => None,
            Some(inside @ Json::Obj(_)) => inside.get(field),
            Some(_) => return None,
        },
    };
    match found {
        Some(v) => is_kind(v, kind).then(|| v.clone()),
        None => default.and_then(Json::parse),
    }
}

fn answer(all: &Json, fields: &[Field]) -> Option<Response> {
    let pairs = fields.iter().map(|f| Some((f.0, value(all, f)?))).collect::<Option<Vec<_>>>()?;
    Some(Response::ok(&object(pairs)))
}

fn read(host: &dyn Host, fields: &[Field]) -> Response {
    settings(host).and_then(|all| answer(&all, fields)).unwrap_or_else(Response::declined)
}

/// `GET /api/user`: the whole section, only a name and a form of address.
fn user(host: &dyn Host) -> Option<Response> {
    let value = settings(host)?.get("user")?.clone();
    shaped(&value, &[("name", Kind::Text, false), ("address", Kind::OneOf(&["f", "m", "p"]), false)]).then(|| Response::ok(&value))
}

/// `GET /api/figma`: whether a token is saved (K75), never the token itself.
fn figma(host: &dyn Host) -> Option<Response> {
    connected(&settings(host)?)
}

fn connected(all: &Json) -> Option<Response> {
    let token = match all.get("figma") {
        None => None,
        Some(section @ Json::Obj(_)) => section.get("token"),
        Some(_) => return None,
    };
    let saved = match token {
        None => false,
        Some(token) => !token.as_str()?.is_empty(),
    };
    Some(Response::ok(&object(vec![("connected", Json::Bool(saved))])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_named_fields_leave_the_file() {
        let all = Json::parse(r#"{"notifications":{"ntfy":{"topic":"SECRET"}},"downloadBusyShare":0.5,"downloadSlowWhenBusy":true,"privacy":{"mode":"ask","neverSend":["a"]}}"#).unwrap();
        let body = |fields| answer(&all, fields).map(|r| r.body);
        assert_eq!(body(BUSY).as_deref(), Some(r#"{"on":true,"share":0.5}"#));
        assert_eq!(body(NOTIFY).as_deref(), Some(r#"{"on":true}"#));
        assert_eq!(body(OWN_NETWORK).as_deref(), Some(r#"{"tailnet":""}"#));
        assert_eq!(body(PRIVACY).as_deref(), Some(r#"{"mode":"ask","neverSend":["a"]}"#));
        assert!(body(PARTS).is_none() && body(IDEAS).is_none(), "a missing setting has the app's default");
        assert!(answer(&Json::parse(r#"{"privacy":"SECRET"}"#).unwrap(), OWN_NETWORK).is_none());
    }

    #[test]
    fn figma_says_connected_without_the_token() {
        let said = |config: &str| connected(&Json::parse(config).unwrap()).map(|r| r.body);
        assert_eq!(said(r#"{"figma":{"token":"SECRET-TOKEN"}}"#).as_deref(), Some(r#"{"connected":true}"#));
        for none in ["{}", r#"{"figma":{}}"#, r#"{"figma":{"token":""}}"#] {
            assert_eq!(said(none).as_deref(), Some(r#"{"connected":false}"#), "{none}");
        }
        assert!(said(r#"{"figma":{"token":5}}"#).is_none() && said(r#"{"figma":"SECRET"}"#).is_none());
    }
}
