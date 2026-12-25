//! Sections of the app's `config.json` (design D3, docs/KESHERD.md): the settings pages' reads, and the changes that
//! answer a patch the app applies and saves (`{"patch": {key: value}}`). kesherd writes nothing. The file holds keys and
//! tokens, so only the sections and fields named here ever leave it, each in the shape of the config's schema; anything
//! else is declined. Change both sides together (packages/core/src/routes/library.ts, shortcuts.ts, text-helper.ts,
//! self-work.ts and plugins.ts).

use crate::api::{Host, Json, Request, Response};
use crate::store_files::parse_json;

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/chat-bar", handle: |_, host| chat_bar(host).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/chat-bar", handle: |req, _| change_chat_bar(req).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/web-filter", handle: |_, host| web_filter(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/settings/keyboard", handle: |_, host| keyboard(host).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/web-filter", handle: |req, _| change_web_filter(req).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/permissions", handle: |_, host| permissions(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/permissions/auto-review", handle: |_, host| auto_review(host).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/permissions/auto-review", handle: |req, _| change_auto_review(req).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/chat/debate", handle: |_, host| debate(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/chat/effort", handle: |_, host| effort(host).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/chat/effort", handle: |req, _| change_effort(req).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/model-team", handle: |_, host| model_team(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/settings", handle: |_, host| general(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/pins", handle: |_, host| pins(host).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/pins", handle: |req, _| change_pins(req).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/shortcuts", handle: |_, host| shortcuts(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/text-helper/actions", handle: |_, host| text_actions(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/self-work/folder", handle: |_, host| self_work_folder(host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/plugins/dev", handle: |_, host| plugin_dev(host).unwrap_or_else(Response::declined) },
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

/// A field's kind in the config's schema.
#[derive(Clone, Copy)]
pub(super) enum Kind {
    Bool,
    Int,
    /// Any number.
    Number,
    /// An array of texts.
    Texts,
    Text,
    OneOf(&'static [&'static str]),
    /// An object of numbers.
    Numbers,
}

pub(super) fn is_kind(value: &Json, kind: Kind) -> bool {
    match kind {
        Kind::Bool => is_bool(value),
        Kind::Int => matches!(value, Json::Num(_)) && value.as_f64().is_some_and(|n| n.fract() == 0.0),
        Kind::Text => value.as_str().is_some(),
        Kind::Number => matches!(value, Json::Num(_)),
        Kind::Texts => matches!(value, Json::Arr(items) if items.iter().all(|i| i.as_str().is_some())),
        Kind::OneOf(all) => value.as_str().is_some_and(|s| all.contains(&s)),
        Kind::Numbers => matches!(value, Json::Obj(pairs) if pairs.iter().all(|(_, v)| is_kind(v, Kind::Int))),
    }
}

/// An object with only these fields, each of its kind, and every required one (`true`) there. An unknown field could
/// hold anything, so the whole object is declined.
pub(super) fn shaped(value: &Json, fields: &[(&str, Kind, bool)]) -> bool {
    let Json::Obj(pairs) = value else { return false };
    let known = pairs.iter().all(|(key, v)| fields.iter().any(|(name, kind, _)| name == key && is_kind(v, *kind)));
    known && fields.iter().all(|(name, _, required)| !required || value.get(name).is_some())
}

/// An array whose items are all shaped so.
fn list_of(value: Json, fields: &[(&str, Kind, bool)]) -> Option<Json> {
    matches!(&value, Json::Arr(items) if items.iter().all(|item| shaped(item, fields))).then_some(value)
}

fn texts(value: Json) -> Option<Json> {
    matches!(&value, Json::Arr(items) if items.iter().all(|item| item.as_str().is_some())).then_some(value)
}

/// The whole file, for an answer put together from several settings. It never leaves as it is.
pub(super) fn settings(host: &dyn Host) -> Option<Json> {
    let all = parse_json(&host.data_dir()?.join("config.json"))?;
    matches!(all, Json::Obj(_)).then_some(all)
}

pub(super) fn object(pairs: Vec<(&str, Json)>) -> Json {
    Json::Obj(pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn patch(key: &str, value: Json) -> Response {
    Response::ok(&object(vec![("patch", object(vec![(key, value)]))]))
}

fn permissions(host: &dyn Host) -> Option<Response> {
    let fields = [
        ("tool", Kind::Text, true),
        ("scope", Kind::OneOf(&["conversation", "model", "everywhere"]), true),
        ("conversationId", Kind::Text, false),
        ("modelId", Kind::Text, false),
        ("createdAt", Kind::Text, false),
        ("until", Kind::Text, false),
        ("command", Kind::Text, false),
        ("target", Kind::Text, false),
    ];
    Some(Response::ok(&list_of(section(host, "permissions")?, &fields)?))
}

fn auto_review(host: &dyn Host) -> Option<Response> {
    let on = section(host, "autoReview").filter(is_bool)?;
    Some(Response::ok(&object(vec![("on", on)])))
}

fn debate(host: &dyn Host) -> Option<Response> {
    let value = section(host, "debate")?;
    let fields = [("on", Kind::Bool, true), ("model", Kind::Text, true), ("tokenBudget", Kind::Int, true), ("maxRevisions", Kind::Int, true)];
    shaped(&value, &fields).then(|| Response::ok(&value))
}

fn effort(host: &dyn Host) -> Option<Response> {
    let value = section(host, "effortCalibration")?;
    shaped(&value, &[("on", Kind::Bool, true)]).then(|| Response::ok(&value))
}

/// The route's `team()`: each setting or its default (`DEFAULT_TOOL_CAP` is 24, packages/agent/src/budget.ts).
fn model_team(host: &dyn Host) -> Option<Response> {
    let all = settings(host)?;
    // The value when it is there and of its kind, the default when it is not there.
    let or = |from: Option<&Json>, key: &str, kind: Kind, default: Json| match from.and_then(|f| f.get(key)) {
        None => Some(default),
        Some(v) => is_kind(v, kind).then(|| v.clone()),
    };
    let top = Some(&all);
    let group = |key: &str| match all.get(key) {
        None => Some(None),
        Some(v @ Json::Obj(_)) => Some(Some(v)),
        Some(_) => None,
    };
    let (chat, distill) = (group("chat")?, group("distill")?);
    let distill_on = or(distill, "on", Kind::Bool, Json::Bool(false))?;
    Some(Response::ok(&object(vec![
        ("translator", or(top, "translator", Kind::Text, Json::text("main"))?),
        ("toolCap", or(top, "toolCap", Kind::Int, Json::number(24.0))?),
        ("smallTurns", or(top, "smallTurns", Kind::Bool, Json::Bool(true))?),
        ("shortAnswers", or(top, "shortAnswers", Kind::Bool, Json::Bool(true))?),
        ("shortAnswerLines", or(top, "shortAnswerLines", Kind::Int, Json::number(25.0))?),
        ("stopOnLowMemory", or(top, "stopOnLowMemory", Kind::Bool, Json::Bool(true))?),
        ("runGuardAdvise", or(chat, "runGuardAdvise", Kind::Bool, Json::Bool(true))?),
        ("outputFilter", or(chat, "outputFilter", Kind::OneOf(&["off", "light", "normal", "strict"]), Json::text("light"))?),
        ("distill", distill_on),
        ("distillModel", or(distill, "model", Kind::Text, Json::text(""))?),
    ])))
}

/// `GET /api/settings`. Of `remote` only its two switches: the rest of it holds the access token.
fn general(host: &dyn Host) -> Option<Response> {
    let all = settings(host)?;
    let models = object_of(all.get("activeModels")?.clone(), |v| v.as_str().is_some())?;
    let sync = match all.get("syncFolder") {
        None => Json::Null,
        Some(v) => v.as_str().map(|_| v.clone())?,
    };
    let remote = all.get("remote")?;
    let switch = |key: &str| remote.get(key).filter(|v| is_bool(v)).cloned();
    let flag = |key: &str| all.get(key).filter(|v| is_bool(v)).cloned();
    let quick = all.get("quickAsk")?;
    let fields = [
        ("localModel", Kind::Text, false),
        ("device", Kind::OneOf(&["gpu", "cpu"]), true),
        ("largeUntil", Kind::Int, false),
        ("daytime", Kind::Bool, true),
        ("idleMinutes", Kind::Int, true),
        ("parallel", Kind::Int, true),
        ("providerCap", Kind::Int, true),
        ("providerCaps", Kind::Numbers, true),
    ];
    if !shaped(quick, &fields) {
        return None;
    }
    Some(Response::ok(&object(vec![
        ("activeModels", models),
        ("syncFolder", sync),
        ("remote", object(vec![("enabled", switch("enabled")?), ("keepAwake", switch("keepAwake")?)])),
        ("numberMatch", flag("numberMatchAsk")?),
        ("blockHighRiskPhone", flag("blockHighRiskPhone")?),
        ("quickAsk", quick.clone()),
    ])))
}

fn pins(host: &dyn Host) -> Option<Response> {
    let value = match settings(host)?.get("pins") {
        None => Json::Null,
        Some(v) => texts(v.clone())?,
    };
    Some(Response::ok(&object(vec![("pins", value)])))
}

fn shortcuts(host: &dyn Host) -> Option<Response> {
    let fields = [("id", Kind::Text, true), ("label", Kind::Text, true), ("icon", Kind::Text, false), ("image", Kind::Text, false), ("href", Kind::Text, true)];
    let value = list_of(section(host, "shortcuts")?, &fields)?;
    Some(Response::ok(&object(vec![("shortcuts", value)])))
}

fn text_actions(host: &dyn Host) -> Option<Response> {
    let value = list_of(section(host, "textActions")?, &[("label", Kind::Text, true), ("prompt", Kind::Text, true)])?;
    Some(Response::ok(&object(vec![("actions", value)])))
}

fn self_work_folder(host: &dyn Host) -> Option<Response> {
    let value = match settings(host)?.get("selfWorkDir") {
        None => Json::Null,
        Some(v) => v.as_str().map(|_| v.clone())?,
    };
    Some(Response::ok(&object(vec![("folder", value)])))
}

fn plugin_dev(host: &dyn Host) -> Option<Response> {
    let value = texts(section(host, "pluginDevFolders")?)?;
    Some(Response::ok(&object(vec![("folders", value)])))
}

/// A body's fields, only when `JSON.parse` would read them as this reader does (no name twice).
pub(super) fn body_of(req: &Request<'_>) -> Option<Json> {
    let value = req.json()?;
    let Json::Obj(pairs) = &value else { return None };
    let twice = pairs.iter().enumerate().any(|(i, (key, _))| pairs[..i].iter().any(|(k, _)| k == key));
    (!twice).then_some(value)
}

/// `body.on === true`.
fn asks_on(body: &Json) -> Json {
    Json::Bool(body.get("on") == Some(&Json::Bool(true)))
}

/// The app has refused a phone turning it on before it asks here.
fn change_auto_review(req: &Request<'_>) -> Option<Response> {
    Some(patch("autoReview", asks_on(&body_of(req)?)))
}

fn change_effort(req: &Request<'_>) -> Option<Response> {
    Some(patch("effortCalibration", object(vec![("on", asks_on(&body_of(req)?))])))
}

/// `cleanWebPrefs({ never }).never`: host names, without scheme, `www.` and path; the first 30 different ones. Text
/// that JavaScript may trim or lower-case otherwise (beyond ASCII, control characters) is left to the app.
fn sites(value: Option<&Json>) -> Option<Vec<String>> {
    let given: Vec<&str> = match value {
        Some(Json::Arr(items)) => items.iter().map(Json::as_str).collect::<Option<_>>()?,
        Some(Json::Str(text)) => text.split(|c: char| c.is_ascii_whitespace() || c == ',').collect(),
        _ => Vec::new(),
    };
    let mut out: Vec<String> = Vec::new();
    for entry in given {
        if !entry.is_ascii() {
            return None;
        }
        let lower = entry.trim_matches([' ', '\t', '\r', '\n']).to_ascii_lowercase();
        if lower.bytes().any(|b| b.is_ascii_control()) {
            return None;
        }
        let rest = lower.strip_prefix("https://").or_else(|| lower.strip_prefix("http://")).unwrap_or(&lower);
        let rest = rest.strip_prefix("www.").unwrap_or(rest);
        let name = rest.split('/').next().unwrap_or("");
        // `^[a-z0-9.-]+\.[a-z]{2,}$`
        let fits = name.rsplit_once('.').is_some_and(|(head, end)| {
            !head.is_empty() && head.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-') && end.len() >= 2 && end.bytes().all(|b| b.is_ascii_lowercase())
        });
        if fits && out.len() < 30 && !out.iter().any(|seen| seen == name) {
            out.push(name.to_string());
        }
    }
    Some(out)
}

/// The app has refused a caller from another device before it asks here.
fn change_web_filter(req: &Request<'_>) -> Option<Response> {
    let body = body_of(req)?;
    let safe = body.get("safeSearch").and_then(Json::as_str).filter(|s| matches!(*s, "strict" | "off")).unwrap_or("moderate");
    let blocked = sites(body.get("blocked"))?.into_iter().map(Json::text).collect();
    let onion = Json::Bool(body.get("onion") == Some(&Json::Bool(true)));
    Some(patch("webFilter", object(vec![("safeSearch", Json::text(safe)), ("onion", onion), ("blocked", Json::Arr(blocked))])))
}

/// `^#\/[\w\-/]{1,98}$`, up to 40; a list the app would refuse is its to answer.
fn change_pins(req: &Request<'_>) -> Option<Response> {
    let body = body_of(req)?;
    let Some(Json::Arr(pins)) = body.get("pins") else { return None };
    let page = |p: &str| p.strip_prefix("#/").is_some_and(|rest| (1..=98).contains(&rest.len()) && rest.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'/')));
    if pins.len() > 40 || !pins.iter().all(|p| p.as_str().is_some_and(page)) {
        return None;
    }
    let mut once: Vec<Json> = Vec::new();
    for pin in pins {
        if !once.contains(pin) {
            once.push(pin.clone());
        }
    }
    Some(patch("pins", Json::Arr(once)))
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

    #[test]
    fn the_settings_pages_never_get_a_secret() {
        let host = host(
            "pages",
            r#"{"activeModels":{"chat":"a"},"remote":{"enabled":true,"keepAwake":false,"token":"SECRET-1"},"numberMatchAsk":false,"blockHighRiskPhone":true,"quickAsk":{"device":"gpu","daytime":true,"idleMinutes":30,"parallel":2,"providerCap":300,"providerCaps":{}},"chat":{"runGuardAdvise":false,"other":"SECRET-2"},"distill":{"on":true},"permissions":[{"tool":"run","scope":"model","key":"SECRET-3"}],"shortcuts":[]}"#,
        );
        assert_eq!(
            general(&host).unwrap().body,
            r#"{"activeModels":{"chat":"a"},"syncFolder":null,"remote":{"enabled":true,"keepAwake":false},"numberMatch":false,"blockHighRiskPhone":true,"quickAsk":{"device":"gpu","daytime":true,"idleMinutes":30,"parallel":2,"providerCap":300,"providerCaps":{}}}"#
        );
        let team = model_team(&host).unwrap().body;
        assert_eq!(team, r#"{"translator":"main","toolCap":24,"smallTurns":true,"shortAnswers":true,"shortAnswerLines":25,"stopOnLowMemory":true,"runGuardAdvise":false,"outputFilter":"light","distill":true,"distillModel":""}"#);
        assert!(permissions(&host).is_none(), "an unknown field declines the list");
        assert_eq!(shortcuts(&host).unwrap().body, r#"{"shortcuts":[]}"#);
        assert_eq!(pins(&host).unwrap().body, r#"{"pins":null}"#);
        assert!(debate(&host).is_none() && effort(&host).is_none() && auto_review(&host).is_none(), "a missing section has the app's default");
        std::fs::remove_dir_all(host.data.unwrap()).unwrap();
    }

    #[test]
    fn blocked_sites_are_cleaned_as_the_app_cleans_them() {
        let list = Json::parse(r#"[" HTTPS://www.A.example/x ","a.example","no dot","b.co.il","x.1",""]"#).unwrap();
        assert_eq!(sites(Some(&list)).unwrap(), ["a.example", "b.co.il"]);
        assert_eq!(sites(Some(&Json::text("a.org, b.org\nc.org"))).unwrap(), ["a.org", "b.org", "c.org"]);
        assert!(sites(Some(&Json::parse(r#"["שלום.com"]"#).unwrap())).is_none());
    }
}
