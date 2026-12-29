//! K98, the part that can move: Settings > Task inbox, for the fields that only set a limit, a time or a model, as a
//! patch the app applies and saves (design D3, docs/KESHERD.md; `settings_changes.rs` is the pattern). Run and stop are
//! not here: a run's slot, line and stop handle are the app's memory, and a second place that starts or stops would be a
//! second runner.
//!
//! A field that decides whether a task may start, what it may touch, whether it asks first or which service may train
//! on it is never answered: a body that names one, or anything else not listed, is declined as a whole, and so is a
//! value the app would refuse or rewrite (a number as text, spaces to trim, a list to sort). The app then does the
//! whole change itself, with its own checks.

use crate::api::{Json, Request, Response};

use super::settings::{body_of, object};
use super::settings_changes::{answer, members, whole};
use super::Route;
use crate::tasks::schedule::NO_DAILY_LIMIT;

pub(super) static ROUTES: &[Route] = &[Route { method: "PUT", pattern: "/api/task-inbox/settings", handle: |req, _| settings(req).unwrap_or_else(Response::declined) }];

/// The value as the app would save it, or `None` when the app must look itself.
type Check = fn(&Json) -> Option<Json>;

/// JavaScript's `\w`, or one of `more`.
fn made_of(text: &str, more: &str) -> bool {
    text.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || more.contains(c))
}

/// A text value that passes `fits`, as it is.
fn text_if(value: &Json, fits: impl Fn(&str) -> bool) -> Option<Json> {
    value.as_str().filter(|s| fits(s)).map(|_| value.clone())
}

/// `low`, `high` or empty.
fn thinking(value: &Json) -> Option<Json> {
    text_if(value, |s| matches!(s, "low" | "high" | ""))
}

/// `hangMinutes`: 0 (off) or 10 to 240.
fn hang(value: &Json) -> Option<Json> {
    whole(value, 0.0, 0.0).or_else(|| whole(value, 10.0, 240.0))
}

/// `moveStaleHours`: any number up to a week.
fn stale_hours(value: &Json) -> Option<Json> {
    value.as_f64().filter(|n| (0.0..=168.0).contains(n)).map(Json::number)
}

/// The inbox's own model label: no space at either end, so the app's `trim` changes nothing.
fn inbox_model(value: &Json) -> Option<Json> {
    text_if(value, |s| s.len() <= 80 && made_of(s, " .:/()-") && s == s.trim_matches(' '))
}

fn claude_model(value: &Json) -> Option<Json> {
    text_if(value, |s| s.len() <= 80 && made_of(s, ".:[]-"))
}

fn claude_effort(value: &Json) -> Option<Json> {
    text_if(value, |s| matches!(s, "low" | "medium" | "high" | ""))
}

fn opencode_model(value: &Json) -> Option<Json> {
    text_if(value, |s| s.len() <= 120 && s.strip_prefix("opencode-go/").is_some_and(|m| !m.is_empty() && made_of(m, ".:-")))
}

fn gemini_model(value: &Json) -> Option<Json> {
    text_if(value, |s| s.strip_prefix("gemini/").is_some_and(|m| (1..=100).contains(&m.len()) && made_of(m, ".:-")))
}

/// At most 10 `ghostcli/…` ids, none twice.
fn ghostcli_models(value: &Json) -> Option<Json> {
    let Json::Arr(items) = value else { return None };
    let ids: Vec<&str> = items.iter().map(Json::as_str).collect::<Option<_>>()?;
    let fits = |m: &&str| m.len() <= 120 && m.strip_prefix("ghostcli/").is_some_and(|rest| !rest.is_empty() && made_of(rest, "./:-"));
    let once = ids.iter().enumerate().all(|(i, m)| !ids[..i].contains(m));
    (ids.len() <= 10 && once && ids.iter().all(fits)).then(|| value.clone())
}

/// At most 8 bands from 0 to 7, already in order and none twice.
fn bands(value: &Json) -> Option<Json> {
    let Json::Arr(items) = value else { return None };
    let numbers: Vec<f64> = items.iter().map(|v| whole(v, 0.0, 7.0).and_then(|n| n.as_f64())).collect::<Option<_>>()?;
    (numbers.len() <= 8 && numbers.windows(2).all(|w| w[0] < w[1])).then(|| value.clone())
}

/// A daily threshold: a whole number up to `max`, or "no limit" (the app's `NO_DAILY_LIMIT`).
fn day_cap(value: &Json, max: f64) -> Option<Json> {
    whole(value, 0.0, max).or_else(|| whole(value, NO_DAILY_LIMIT, NO_DAILY_LIMIT))
}

/// The top-level fields that move.
const FIELDS: &[(&str, Check)] = &[
    ("fetchMinutes", |v| whole(v, 1.0, 120.0)),
    ("maxMinutes", |v| whole(v, 1.0, 480.0)),
    ("stallMinutes", |v| whole(v, 1.0, 120.0)),
    ("maxRequests", |v| whole(v, 1.0, 1000.0)),
    ("gpuBusyPercent", |v| whole(v, 0.0, 100.0)),
    ("hangMinutes", hang),
    ("moveStaleHours", stale_hours),
    ("localThinking", thinking),
    ("model", inbox_model),
];

/// The sections the app merges field by field, and their fields that move.
const SECTIONS: &[(&str, &[(&str, Check)])] = &[
    ("stuckStop", &[("minutes", |v| whole(v, 1.0, 120.0))]),
    ("opencode", &[("small", opencode_model), ("strong", opencode_model), ("dailyCap", |v| day_cap(v, 100.0)), ("thinking", thinking)]),
    ("ghostcli", &[("parallel", |v| whole(v, 1.0, 12.0)), ("hours", bands), ("dailyCap", |v| day_cap(v, 1000.0)), ("models", ghostcli_models), ("thinking", thinking)]),
    ("geminiCode", &[("dailyCap", |v| day_cap(v, 500.0)), ("model", gemini_model), ("thinking", thinking)]),
    ("geminiChat", &[("dailyCap", |v| day_cap(v, 200.0))]),
    (
        "claude",
        &[
            ("fiveHourMax", |v| whole(v, 10.0, 100.0)),
            ("weekMax", |v| whole(v, 10.0, 100.0)),
            ("maxTurns", |v| whole(v, 5.0, 500.0)),
            ("maxTokens", |v| whole(v, 0.0, 2_000_000_000.0)),
            ("sameFailureStop", |v| whole(v, 0.0, 10.0)),
            ("model", claude_model),
            ("effort", claude_effort),
        ],
    ),
];

/// Every member of `value` checked by its rule in `rules`; `None` for an empty object, another name or a refused value.
fn checked<'a>(value: &'a Json, rules: &[(&str, Check)]) -> Option<Vec<(&'a str, Json)>> {
    let pairs = members(value).filter(|p| !p.is_empty())?;
    pairs.iter().map(|(name, v)| rules.iter().find(|(n, _)| n == name).and_then(|(_, check)| check(v)).map(|v| (name.as_str(), v))).collect()
}

fn settings(req: &Request<'_>) -> Option<Response> {
    let body = body_of(req)?;
    let pairs = members(&body).filter(|p| !p.is_empty())?;
    let mut out = Vec::new();
    for (name, value) in pairs {
        let saved = match SECTIONS.iter().find(|(n, _)| n == name) {
            Some((_, rules)) => object(checked(value, rules)?),
            None => FIELDS.iter().find(|(n, _)| n == name).and_then(|(_, check)| check(value))?,
        };
        out.push((name.as_str(), saved));
    }
    Some(answer(vec![("taskInbox", object(out))]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(body: &str) -> Option<String> {
        let head = crate::protocol::parse_request(b"PUT /api/task-inbox/settings HTTP/1.1").unwrap();
        settings(&Request { head: &head, params: Vec::new(), body: body.as_bytes().to_vec() }).map(|r| r.body)
    }

    #[test]
    fn a_limit_a_time_or_a_model_is_answered_as_asked() {
        for body in [
            r#"{"fetchMinutes":5,"maxMinutes":480,"stallMinutes":1,"maxRequests":1000,"gpuBusyPercent":0,"hangMinutes":0}"#,
            r#"{"hangMinutes":240,"moveStaleHours":1.5,"localThinking":"","model":"Gemini 3 (High)"}"#,
            r#"{"stuckStop":{"minutes":15},"geminiChat":{"dailyCap":0}}"#,
            r#"{"ghostcli":{"dailyCap":1000000000},"geminiChat":{"dailyCap":1000000000}}"#,
            r#"{"opencode":{"small":"opencode-go/a-1","strong":"opencode-go/b:2","dailyCap":100,"thinking":"low"}}"#,
            r#"{"ghostcli":{"parallel":12,"hours":[0,3,7],"dailyCap":1000,"models":["ghostcli/x/y"],"thinking":"high"}}"#,
            r#"{"geminiCode":{"dailyCap":500,"model":"gemini/flash-2","thinking":""}}"#,
            r#"{"claude":{"fiveHourMax":10,"weekMax":100,"maxTurns":5,"maxTokens":0,"sameFailureStop":10,"model":"opus[1m]","effort":"medium"}}"#,
        ] {
            assert_eq!(ask(body), Some(format!(r#"{{"patch":{{"taskInbox":{body}}}}}"#)), "{body}");
        }
    }

    #[test]
    fn what_decides_who_runs_or_what_it_may_touch_is_left_to_the_app() {
        for name in ["enabled", "paused", "loop", "feeder", "notWhileGame", "notWhileEditor", "leadAutoResume", "nightSelfCheck", "batchApi", "askBeforeNext", "autonomousHours", "dailyCap", "allowedPaths", "forbiddenPaths", "commands", "failover", "leadAlerts", "leadMorning", "dispatch", "handoff", "autoDesign", "staleChain", "codex", "branch", "repo", "__proto__"] {
            assert_eq!(ask(&format!(r#"{{"{name}":true}}"#)), None, "{name}");
            assert_eq!(ask(&format!(r#"{{"fetchMinutes":5,"{name}":true}}"#)), None, "{name} beside a moved field");
        }
        for body in [
            r#"{"stuckStop":{"enabled":true}}"#,
            r#"{"stuckStop":{"today":true}}"#,
            r#"{"opencode":{"enabled":true}}"#,
            r#"{"opencode":{"useFree":true}}"#,
            r#"{"opencode":{"useRelay":true}}"#,
            r#"{"opencode":{"freeTrainingOk":true}}"#,
            r#"{"ghostcli":{"enabled":true}}"#,
            r#"{"ghostcli":{"takeHeavy":true}}"#,
            r#"{"ghostcli":{"goodHoursOnly":false}}"#,
            r#"{"geminiCode":{"freeTrainingOk":true}}"#,
            r#"{"geminiChat":{"enabled":true}}"#,
            r#"{"claude":{"askRun":false}}"#,
            r#"{"claude":{"dailyCap":1,"enabled":true}}"#,
            r#"{"claude":{"pullUnstarted":true}}"#,
            r#"{"claude":{"cheapSmall":true}}"#,
        ] {
            assert_eq!(ask(body), None, "{body}");
        }
    }

    #[test]
    fn what_the_app_refuses_or_rewrites_is_left_to_it() {
        for body in [
            "",
            "[]",
            "{}",
            r#"{"claude":{}}"#,
            r#"{"claude":[]}"#,
            r#"{"claude":null}"#,
            r#"{"fetchMinutes":0}"#,
            r#"{"fetchMinutes":"5"}"#,
            r#"{"fetchMinutes":1.5}"#,
            r#"{"fetchMinutes":5,"fetchMinutes":6}"#,
            r#"{"hangMinutes":5}"#,
            r#"{"moveStaleHours":169}"#,
            r#"{"model":" a"}"#,
            r#"{"model":"a\nb"}"#,
            r#"{"claude":{"model":"a b"}}"#,
            r#"{"opencode":{"small":"opencode-go/"}}"#,
            r#"{"opencode":{"small":"other/a"}}"#,
            r#"{"geminiCode":{"model":"gemini/a/b"}}"#,
            r#"{"ghostcli":{"hours":[3,0]}}"#,
            r#"{"ghostcli":{"hours":[1,1]}}"#,
            r#"{"ghostcli":{"hours":[8]}}"#,
            r#"{"ghostcli":{"models":["ghostcli/a","ghostcli/a"]}}"#,
            r#"{"ghostcli":{"models":["a"]}}"#,
        ] {
            assert_eq!(ask(body), None, "{body}");
        }
    }
}
