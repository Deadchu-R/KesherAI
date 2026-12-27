//! The read-only `GET /api/control/settings` (RT-39): the browser and computer control settings, as
//! `controlSettings` in packages/core/src/routes/browser.ts answers them. The PUT stays in TypeScript.
//!
//! The answer is made only from `config.json` fields the schema gives a default for, each checked to be of the
//! kind the app reads; a field of another kind, or a missing data folder, declines the answer, so the app gives it.
//! `skipActs` is on only when `skipAllowed` is on too, as the TypeScript says.

use crate::api::{Host, Json, Response};
use crate::store_files::parse_json;

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route {
    method: "GET",
    pattern: "/api/control/settings",
    handle: |_, host| control_settings(host).unwrap_or_else(Response::declined),
}];

/// The default of a field the config schema gives, when the file has no value of the right kind.
fn default_of(key: &str) -> Option<Json> {
    Some(match key {
        "controlMode" | "controlHelperMode" | "controlJs" | "browserPreferred" => Json::text(match key {
            "controlMode" => "manual",
            "controlHelperMode" => "manual",
            "controlJs" => "ask",
            _ => "auto",
        }),
        "controlStepBudget" => Json::number(40.0),
        _ => return None,
    })
}

/// The value of `key` from the config, or its default when absent; `None` when present but of another kind.
fn field(config: &Json, key: &str) -> Option<Json> {
    match config.get(key) {
        None => default_of(key),
        Some(value) => {
            let ok = if key == "controlStepBudget" {
                matches!(value, Json::Num(_))
            } else {
                matches!(value, Json::Str(_))
            };
            ok.then(|| value.clone())
        }
    }
}

/// `GET /api/control/settings` with an empty config (the defaults) and with one changed value.
fn control_settings(host: &dyn Host) -> Option<Response> {
    let config = parse_json(&host.data_dir()?.join("config.json"))?;
    let mode = field(&config, "controlMode")?;
    let helper_mode = field(&config, "controlHelperMode")?;
    let js = field(&config, "controlJs")?;
    let browser_preferred = field(&config, "browserPreferred")?;
    let step_budget = field(&config, "controlStepBudget")?;
    let skip_allowed = matches!(config.get("controlSkipAllowed"), Some(Json::Bool(true)));
    let skip_acts = skip_allowed && matches!(config.get("controlSkipActs"), Some(Json::Bool(true)));
    let sensitive = match config.get("controlSensitive") {
        None => Json::Arr(vec![]),
        Some(Json::Arr(items)) if items.iter().all(|item| matches!(item, Json::Str(_))) => config.get("controlSensitive").unwrap().clone(),
        _ => return None,
    };
    let blocked = match config.get("controlBlocked") {
        None => Json::Arr(vec![]),
        Some(Json::Arr(items)) if items.iter().all(|item| matches!(item, Json::Str(_))) => config.get("controlBlocked").unwrap().clone(),
        _ => return None,
    };
    let body = Json::Obj(vec![
        ("mode".into(), mode),
        ("helperMode".into(), helper_mode),
        ("skipAllowed".into(), Json::Bool(skip_allowed)),
        ("skipActs".into(), Json::Bool(skip_acts)),
        ("js".into(), js),
        ("stepBudget".into(), step_budget),
        ("sensitive".into(), sensitive),
        ("blocked".into(), blocked),
        ("helperAlways".into(), Json::Bool(matches!(config.get("browserHelperAlways"), Some(Json::Bool(true))))),
        ("browserPreferred".into(), browser_preferred),
    ]);
    Some(Response::ok(&body))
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
}
