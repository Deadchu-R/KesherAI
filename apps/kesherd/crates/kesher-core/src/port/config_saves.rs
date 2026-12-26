//! Plain settings saves (design D3, docs/KESHERD.md): the request's body becomes a patch the app applies and saves.
//! kesherd reads and writes nothing here. A save is one line of the table: each body field, where it goes in the config
//! and what the route takes. Anything the app would refuse, ignore or read otherwise is declined, so the app answers it.

use crate::api::{Json, Request, Response};

use super::settings::body_of;
use super::settings_changes::{answer, number, round, whole};
use super::Route;

/// What a body's field may hold, and what the patch then says.
#[derive(Clone, Copy)]
enum Rule {
    Bool,
    OneOf(&'static [&'static str]),
    /// A whole number within these two.
    Whole(f64, f64),
    /// A number within these two.
    Within(f64, f64),
    /// Any number, rounded and held within these two.
    Clamped(f64, f64),
    /// Text kept as it is; `null` removes the setting.
    Text,
    /// The user's name: controls, `<` and `>` dropped, trimmed; empty removes it.
    Name,
    /// `f`, `m` or `p`; empty removes it.
    Address,
    /// Role ids joined with commas.
    Roles,
}

/// The body's field, the setting it changes (`section.field`), its rule, and whether the route refuses without it.
struct Field(&'static str, &'static str, Rule, bool);

const fn may(from: &'static str, to: &'static str, rule: Rule) -> Field {
    Field(from, to, rule, false)
}

const fn must(from: &'static str, to: &'static str, rule: Rule) -> Field {
    Field(from, to, rule, true)
}

const ENCODERS: &[&str] = &["auto", "libx264", "h264_nvenc", "h264_amf", "h264_qsv", "h264_videotoolbox", "h264_vaapi"];
const ENGINES: &[&str] = &["auto", "tavily", "brave", "duckduckgo", "duckduckgo-lite", "yahoo", "startpage", "mojeek", "ecosia", "bing"];
/// routes/vision.ts `CHOICES`. A newer id is declined, so the app takes it.
const VISION: &[&str] = &["auto", "qwen3-vl-8b", "ui-tars-1.5-7b"];

const BUSY: &[Field] = &[may("on", "downloadSlowWhenBusy", Rule::Bool), may("share", "downloadBusyShare", Rule::Within(0.1, 1.0))];
const CONCURRENCY: &[Field] = &[must("max", "maxConcurrentDownloads", Rule::Whole(1.0, 6.0))];
const LIMIT: &[Field] = &[must("mbps", "downloadLimitMBps", Rule::Within(0.0, 10_000.0))];
const PARTS: &[Field] = &[must("parts", "downloadParts", Rule::Whole(1.0, 8.0))];
const VERIFY: &[Field] = &[must("on", "downloadVerifyBig", Rule::Bool)];
const NOTIFY: &[Field] = &[must("on", "notifications.bigDownloads", Rule::Bool)];
const OVERLAY: &[Field] = &[may("on", "agentOverlay", Rule::Bool), may("autoMinSec", "agentOverlayAutoMin", Rule::Clamped(0.0, 3600.0)), may("pcMin", "agentOverlayPcMin", Rule::Bool)];
const API_AUTH: &[Field] = &[must("requireKeyLocally", "apiAuth.requireKeyLocally", Rule::Bool)];
const COACH: &[Field] = &[may("learn", "coach.learn", Rule::Bool), may("modelId", "coach.modelId", Rule::Text)];
const GUESTS: &[Field] = &[may("dailyLimit", "remote.guestDailyLimit", Rule::Whole(1.0, 10_000.0)), may("nightAlert", "remote.guestNightAlert", Rule::Bool)];
const DEVICES: &[Field] = &[may("devicesOnly", "remote.anywhereDevicesOnly", Rule::Bool), may("idleDays", "remote.anywhereIdleDays", Rule::Clamped(0.0, 365.0))];
const IDEAS: &[Field] = &[may("keepAudio", "ideas.keepAudio", Rule::OneOf(&["days", "forever", "off"])), may("keepAudioDays", "ideas.keepAudioDays", Rule::Whole(1.0, 3650.0)), may("audioCapGb", "ideas.audioCapGb", Rule::Within(0.1, 2000.0))];
const ENCODER: &[Field] = &[must("encoder", "videoEncoder", Rule::OneOf(ENCODERS))];
const VISION_CHOICE: &[Field] = &[must("model", "computer.visionModel", Rule::OneOf(VISION))];
const MCP: &[Field] = &[may("enabled", "mcpServer.enabled", Rule::Bool), may("allowApprovals", "mcpServer.allowApprovals", Rule::Bool)];
const USER: &[Field] = &[may("name", "user.name", Rule::Name), may("address", "user.address", Rule::Address)];
const ONBOARDING: &[Field] = &[may("done", "onboarding.done", Rule::Bool), may("simple", "onboarding.simple", Rule::Bool), may("role", "onboarding.role", Rule::Roles)];
const SIMPLE: &[Field] = &[must("simple", "onboarding.simple", Rule::Bool)];
const WEB_ENGINE: &[Field] = &[must("engine", "webEngine", Rule::OneOf(ENGINES))];

pub(super) static ROUTES: &[Route] = &[
    Route { method: "PUT", pattern: "/api/downloads/busy", handle: |req, _| save(req, BUSY) },
    Route { method: "PUT", pattern: "/api/downloads/concurrency", handle: |req, _| save(req, CONCURRENCY) },
    Route { method: "PUT", pattern: "/api/downloads/limit", handle: |req, _| save(req, LIMIT) },
    Route { method: "PUT", pattern: "/api/downloads/parts", handle: |req, _| save(req, PARTS) },
    Route { method: "PUT", pattern: "/api/downloads/verify-auto", handle: |req, _| save(req, VERIFY) },
    Route { method: "PUT", pattern: "/api/downloads/notify", handle: |req, _| save(req, NOTIFY) },
    Route { method: "PUT", pattern: "/api/agent-overlay/settings", handle: |req, _| save(req, OVERLAY) },
    Route { method: "PUT", pattern: "/api/api-keys/settings", handle: |req, _| save(req, API_AUTH) },
    Route { method: "PUT", pattern: "/api/coach/settings", handle: |req, _| save(req, COACH) },
    Route { method: "PUT", pattern: "/api/guests/settings", handle: |req, _| save(req, GUESTS) },
    Route { method: "PUT", pattern: "/api/remote/devices", handle: |req, _| save(req, DEVICES) },
    Route { method: "PUT", pattern: "/api/ideas/audio-settings", handle: |req, _| save(req, IDEAS) },
    Route { method: "PUT", pattern: "/api/media/encoders", handle: |req, _| save(req, ENCODER) },
    Route { method: "PUT", pattern: "/api/vision/choice", handle: |req, _| save(req, VISION_CHOICE) },
    Route { method: "PUT", pattern: "/api/mcp-server", handle: |req, _| save(req, MCP) },
    Route { method: "PUT", pattern: "/api/user", handle: |req, _| save(req, USER) },
    Route { method: "PUT", pattern: "/api/onboarding", handle: |req, _| save(req, ONBOARDING) },
    Route { method: "PUT", pattern: "/api/parts/simple", handle: |req, _| save(req, SIMPLE) },
    Route { method: "PUT", pattern: "/api/web-engine", handle: |req, _| save(req, WEB_ENGINE) },
];

/// `value` as the patch says it (`null`: remove), or `None` for the app to answer.
fn taken(rule: Rule, value: &Json) -> Option<Json> {
    let text = value.as_str();
    let kept = |s: &str| if s.is_empty() { Json::Null } else { Json::text(s) };
    match rule {
        Rule::Bool => matches!(value, Json::Bool(_)).then(|| value.clone()),
        Rule::OneOf(all) => text.filter(|s| all.contains(s)).map(Json::text),
        Rule::Whole(low, high) => whole(value, low, high),
        Rule::Within(low, high) => number(value).filter(|n| (low..=high).contains(n)).map(Json::number),
        Rule::Clamped(low, high) => number(value).map(|n| Json::number(round(n).clamp(low, high))),
        Rule::Text => (matches!(value, Json::Null) || text.is_some()).then(|| value.clone()),
        Rule::Name => {
            let name: String = text?.chars().filter(|&c| c >= ' ' && c != '<' && c != '>').collect();
            // JavaScript trims and cuts by its own rules beyond ASCII spaces and 60 units.
            if name.chars().any(|c| (!c.is_ascii() && c.is_whitespace()) || c == '\u{feff}' || c == '\u{fffd}') {
                return None;
            }
            let name = name.trim_matches(' ');
            (name.encode_utf16().count() <= 60).then(|| kept(name))
        }
        Rule::Address => text.filter(|s| matches!(*s, "" | "f" | "m" | "p")).map(kept),
        Rule::Roles => text
            .filter(|s| s.len() <= 200 && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b',' | b'-')))
            .map(Json::text),
    }
}

/// `{"patch": {setting or section: value}}`; `None` when there is nothing to change or the app must answer.
fn patch_of(body: &Json, fields: &[Field]) -> Option<Response> {
    let mut patch: Vec<(&str, Json)> = Vec::new();
    for &Field(from, to, rule, required) in fields {
        let Some(value) = body.get(from) else {
            if required {
                return None;
            }
            continue;
        };
        let value = taken(rule, value)?;
        let Some((section, field)) = to.split_once('.') else {
            patch.push((to, value));
            continue;
        };
        match patch.iter_mut().find(|(key, _)| *key == section) {
            Some((_, Json::Obj(members))) => members.push((field.into(), value)),
            _ => patch.push((section, Json::Obj(vec![(field.into(), value)]))),
        }
    }
    (!patch.is_empty()).then(|| answer(patch))
}

/// The app's own checks of the caller ran before it asked.
fn save(req: &Request<'_>, fields: &[Field]) -> Response {
    body_of(req).and_then(|body| patch_of(&body, fields)).unwrap_or_else(Response::declined)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(fields: &[Field], body: &str) -> Option<String> {
        patch_of(&Json::parse(body).unwrap(), fields).map(|r| r.body)
    }

    #[test]
    fn a_save_is_a_patch_of_the_fields_given() {
        assert_eq!(ask(BUSY, r#"{"share":0.5,"x":1}"#).as_deref(), Some(r#"{"patch":{"downloadBusyShare":0.5}}"#));
        assert_eq!(ask(GUESTS, r#"{"dailyLimit":5,"nightAlert":false}"#).as_deref(), Some(r#"{"patch":{"remote":{"guestDailyLimit":5,"guestNightAlert":false}}}"#));
        assert_eq!(ask(OVERLAY, r#"{"autoMinSec":-7.4}"#).as_deref(), Some(r#"{"patch":{"agentOverlayAutoMin":0}}"#));
        assert_eq!(ask(USER, r#"{"name":" <רון> ","address":""}"#).as_deref(), Some(r#"{"patch":{"user":{"name":"רון","address":null}}}"#));
        assert_eq!(ask(COACH, r#"{"modelId":null}"#).as_deref(), Some(r#"{"patch":{"coach":{"modelId":null}}}"#));
    }

    #[test]
    fn what_the_app_would_refuse_or_ignore_is_left_to_it() {
        for (fields, body) in [
            (CONCURRENCY, r#"{"max":7}"#),
            (CONCURRENCY, r#"{"max":"2"}"#),
            (CONCURRENCY, "{}"),
            (BUSY, "{}"),
            (BUSY, r#"{"on":1}"#),
            (VISION_CHOICE, r#"{"model":"other"}"#),
            (USER, r#"{"address":"x"}"#),
            (ONBOARDING, r#"{"role":"A B"}"#),
        ] {
            assert!(ask(fields, body).is_none(), "{body}");
        }
    }
}
