//! The local engine's settings changes (K61), answered as patches (design D3, `settings_changes.rs`' rules): the day
//! rule's switch (`PUT /api/engines/load-rules`) and the engine's own set-up (`PUT /api/engines/auto-setup`). A patch is
//! made from the request alone. Starting, stopping and watching the programs is `engine_proc.rs`
//! (`POST /v1/engine`, `/v1/engine/stop`); what decides stays in the app: the answers of `GET /api/engines/*` hold its
//! memory (the last refusal, the starter model, the free disk), `/api/engines/beside*`, `llamacpp/load`, `install`,
//! `settings` and `update` choose a model, install or call the network, and the graphics-card routes read the
//! machine. Anything the app would refuse is declined, so the app answers it.

use crate::api::{Json, Request, Response};

use super::settings::{body_of, object};
use super::settings_changes::{answer, number};
use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "PUT", pattern: "/api/engines/load-rules", handle: |req, _| load_rules(req).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/engines/auto-setup", handle: |req, _| auto_setup(req).unwrap_or_else(Response::declined) },
];

/// `AUTO_MODEL_MAX_GB` (packages/shared/src/auto-setup.ts).
const AUTO_MODEL_MAX_GB: f64 = 200.0;

/// Only a boolean switch.
fn load_rules(req: &Request<'_>) -> Option<Response> {
    let on = body_of(req)?.get("noDayLoads").filter(|v| matches!(v, Json::Bool(_))).cloned()?;
    Some(answer(vec![("engines", object(vec![("noDayLoads", on)]))]))
}

/// `autoInstall`: a boolean. `autoModelGb`: `normalizeConsentGb`, 0 to 200 rounded up; 0 removes the setting.
fn auto_setup(req: &Request<'_>) -> Option<Response> {
    let body = body_of(req)?;
    let mut out = Vec::new();
    if let Some(v) = body.get("autoInstall") {
        out.push(("autoInstall", Some(v).filter(|v| matches!(v, Json::Bool(_)))?.clone()));
    }
    if let Some(v) = body.get("autoModelGb") {
        let gb = number(v).filter(|n| (0.0..=AUTO_MODEL_MAX_GB).contains(n))?.ceil();
        out.push(("autoModelGb", if gb == 0.0 { Json::Null } else { Json::number(gb) }));
    }
    Some(answer(vec![("engines", object(out))]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(handle: fn(&Request<'_>) -> Option<Response>, body: &str) -> Option<String> {
        let head = crate::protocol::parse_request(b"PUT /api/engines/x HTTP/1.1").unwrap();
        handle(&Request { head: &head, params: Vec::new(), body: body.as_bytes().to_vec() }).map(|r| r.body)
    }

    #[test]
    fn a_change_holds_only_what_was_asked_for() {
        assert_eq!(ask(load_rules, r#"{"noDayLoads":false,"x":1}"#).as_deref(), Some(r#"{"patch":{"engines":{"noDayLoads":false}}}"#));
        assert_eq!(ask(auto_setup, r#"{"autoModelGb":4.2}"#).as_deref(), Some(r#"{"patch":{"engines":{"autoModelGb":5}}}"#));
        assert_eq!(ask(auto_setup, r#"{"autoInstall":true,"autoModelGb":0}"#).as_deref(), Some(r#"{"patch":{"engines":{"autoInstall":true,"autoModelGb":null}}}"#));
    }

    #[test]
    fn a_change_the_app_would_refuse_is_left_to_it() {
        for (handle, body) in [
            (load_rules as fn(&Request<'_>) -> Option<Response>, r#"{"noDayLoads":1}"#),
            (load_rules, "{}"),
            (auto_setup, r#"{"autoInstall":"yes"}"#),
            (auto_setup, r#"{"autoModelGb":201}"#),
            (auto_setup, r#"{"autoModelGb":-1}"#),
            (auto_setup, r#"{"autoModelGb":"5"}"#),
        ] {
            assert!(ask(handle, body).is_none(), "{body}");
        }
    }
}
