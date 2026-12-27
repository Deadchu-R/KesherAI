//! The read-only `GET /api/control/settings` (RT-39): the browser and computer control settings, as
//! `controlSettings` in packages/core/src/routes/browser.ts answers them. The PUT stays in TypeScript.
//!
//! The answer is made only from named `config.json` fields, each checked to be a value the schema takes; any other,
//! or no file, declines the answer, so the app gives it. No field answered holds a secret.
//! `skipActs` is on only when `skipAllowed` is on too, as the TypeScript says.

use crate::api::{Host, Json, Response};

use super::settings::{is_kind, object, settings, Kind};
use super::Route;

pub(super) static ROUTES: &[Route] = &[Route {
    method: "GET",
    pattern: "/api/control/settings",
    handle: |_, host| control_settings(host).unwrap_or_else(Response::declined),
}];

/// The setting `key` of its kind, or the schema's default when the file has none; `None` for another shape.
fn field(config: &Json, key: &str, kind: Kind, default: &str) -> Option<Json> {
    match config.get(key) {
        Some(value) => is_kind(value, kind).then(|| value.clone()),
        None => Json::parse(default),
    }
}

/// The fields of `controlSettings`, in its order.
fn control_settings(host: &dyn Host) -> Option<Response> {
    let config = settings(host)?;
    let mode = field(&config, "controlMode", Kind::OneOf(&["manual", "auto", "skip"]), r#""manual""#)?;
    let helper_mode = field(&config, "controlHelperMode", Kind::OneOf(&["manual", "auto"]), r#""manual""#)?;
    let js = field(&config, "controlJs", Kind::OneOf(&["ask", "local", "off"]), r#""ask""#)?;
    let step_budget = field(&config, "controlStepBudget", Kind::Int, "40")?;
    let sensitive = field(&config, "controlSensitive", Kind::Texts, "[]")?;
    let blocked = field(&config, "controlBlocked", Kind::Texts, "[]")?;
    let browser_preferred = field(&config, "browserPreferred", Kind::OneOf(&["pane", "chrome", "auto"]), r#""auto""#)?;
    let on = |key: &str| matches!(config.get(key), Some(Json::Bool(true)));
    let skip_allowed = on("controlSkipAllowed");
    Some(Response::ok(&object(vec![
        ("mode", mode),
        ("helperMode", helper_mode),
        ("skipAllowed", Json::Bool(skip_allowed)),
        ("skipActs", Json::Bool(skip_allowed && on("controlSkipActs"))),
        ("js", js),
        ("stepBudget", step_budget),
        ("sensitive", sensitive),
        ("blocked", blocked),
        ("helperAlways", Json::Bool(on("browserHelperAlways"))),
        ("browserPreferred", browser_preferred),
    ])))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{FakeHost, Request};
    use crate::protocol;

    fn call(host: &FakeHost) -> Response {
        let head = protocol::parse_request(b"GET /api/control/settings HTTP/1.1\r\n").unwrap();
        let request = Request { head: &head, params: vec![], body: vec![] };
        let route = ROUTES.iter().find(|r| r.method == "GET" && r.pattern == "/api/control/settings").unwrap();
        (route.handle)(&request, host)
    }

    fn host_with_config(name: &str, text: &str) -> (FakeHost, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("kesherd-control-settings-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("config.json"), text).unwrap();
        (FakeHost { data: Some(dir.clone()), ..FakeHost::default() }, dir)
    }

    #[test]
    fn an_empty_config_answers_the_defaults() {
        let (host, dir) = host_with_config("empty", "{}");
        let r = call(&host);
        assert_eq!(
            (r.status, r.body.as_str()),
            (200, r#"{"mode":"manual","helperMode":"manual","skipAllowed":false,"skipActs":false,"js":"ask","stepBudget":40,"sensitive":[],"blocked":[],"helperAlways":false,"browserPreferred":"auto"}"#)
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn one_changed_value_is_answered_as_written() {
        let (host, dir) = host_with_config("changed", r#"{"controlStepBudget":12,"controlMode":"auto","controlSkipAllowed":true,"controlSkipActs":true,"controlSensitive":["bank.example"],"browserPreferred":"chrome"}"#);
        let r = call(&host);
        assert_eq!(
            (r.status, r.body.as_str()),
            (200, r#"{"mode":"auto","helperMode":"manual","skipAllowed":true,"skipActs":true,"js":"ask","stepBudget":12,"sensitive":["bank.example"],"blocked":[],"helperAlways":false,"browserPreferred":"chrome"}"#)
        );
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_value_of_another_kind_is_the_apps() {
        let (host, dir) = host_with_config("wrong-kind", r#"{"controlStepBudget":"40"}"#);
        assert_eq!(call(&host).status, 503);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn values_the_schema_refuses_are_the_apps() {
        for (name, text) in [("mode", r#"{"controlMode":"never"}"#), ("budget", r#"{"controlStepBudget":12.5}"#), ("sites", r#"{"controlBlocked":[1]}"#)] {
            let (host, dir) = host_with_config(name, text);
            assert_eq!(call(&host).status, 503, "{text}");
            std::fs::remove_dir_all(dir).ok();
        }
    }

    #[test]
    fn skip_acts_needs_skip_allowed_and_no_other_setting_is_answered() {
        let (host, dir) = host_with_config("acts", r#"{"controlSkipActs":true,"browserKey":"planted-secret"}"#);
        let r = call(&host);
        assert!(r.body.contains(r#""skipActs":false"#) && !r.body.contains("planted"), "{}", r.body);
        std::fs::remove_dir_all(dir).ok();
    }
}
