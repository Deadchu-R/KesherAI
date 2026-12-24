//! Changes of the app's settings that merge with what is there (design D3, docs/KESHERD.md), K41's part. A patch is
//! made from the request alone and holds only what was asked for: kesherd never reads `config.json` here, so a patch
//! cannot bring back something the app has just removed, and cannot carry a secret out of the file. The app applies it
//! to its current settings and saves (packages/core/src/kesherd-settings.ts, `changeFromKesherd`). A field given as
//! `null` is one to remove. Whatever the app would refuse, or could read otherwise, is declined: the app answers it.

use crate::api::{Json, Request, Response};

use super::settings::{body_of, object};
use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "PUT", pattern: "/api/chat/debate", handle: |req, _| debate(req).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/model-team", handle: |req, _| model_team(req).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/light-jobs", handle: |req, _| light_jobs(req).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/model-router", handle: |req, _| model_router(req).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/settings", handle: |req, _| general(req).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/permissions/:index", handle: |req, _| shorten(req).unwrap_or_else(Response::declined) },
    Route { method: "DELETE", pattern: "/api/permissions/:index", handle: |req, _| revoke(req).unwrap_or_else(Response::declined) },
];

/// The strengths a model can have, in the app's order (model-router.ts `STRENGTHS`).
const STRENGTHS: [&str; 6] = ["tools", "hebrew", "code", "research", "vision", "fast"];

/// `{"patch": …}`.
pub(super) fn answer(patch: Vec<(&str, Json)>) -> Response {
    Response::ok(&object(vec![("patch", object(patch))]))
}

/// The members of an object in which no name comes twice (`JSON.parse` keeps the last, this reader the first).
pub(super) fn members(value: &Json) -> Option<&[(String, Json)]> {
    let Json::Obj(pairs) = value else { return None };
    let twice = pairs.iter().enumerate().any(|(i, (key, _))| pairs[..i].iter().any(|(k, _)| k == key));
    (!twice).then_some(pairs.as_slice())
}

/// A field that the app takes only when it is a boolean, and otherwise ignores.
pub(super) fn flag<'a>(out: &mut Vec<(&'a str, Json)>, body: &Json, from: &str, to: &'a str) {
    if let Some(v @ Json::Bool(_)) = body.get(from) {
        out.push((to, v.clone()));
    }
}

/// A finite number, or `None` for anything else.
pub(super) fn number(value: &Json) -> Option<f64> {
    value.as_f64().filter(|n| n.is_finite())
}

/// JavaScript's `Math.round`.
pub(super) fn round(x: f64) -> f64 {
    let low = x.floor();
    if x - low >= 0.5 {
        low + 1.0
    } else {
        low
    }
}

/// A whole number within these two, given as a JSON number.
pub(super) fn whole(value: &Json, low: f64, high: f64) -> Option<Json> {
    let n = number(value)?;
    (n.fract() == 0.0 && n >= low && n <= high).then(|| Json::number(n))
}

/// Text of at most this many UTF-16 units.
fn text_to(value: &Json, max: usize) -> Option<&str> {
    value.as_str().filter(|s| s.encode_utf16().count() <= max)
}

fn debate(req: &Request<'_>) -> Option<Response> {
    let body = body_of(req)?;
    let mut out = Vec::new();
    flag(&mut out, &body, "on", "on");
    if let Some(v @ Json::Str(model)) = body.get("model") {
        // Longer than the app keeps: the app cuts it.
        text_to(v, 200)?;
        out.push(("model", Json::text(if model.is_empty() { "main" } else { model })));
    }
    for (name, low, high) in [("tokenBudget", 300.0, 8000.0), ("maxRevisions", 0.0, 2.0)] {
        if let Some(n) = body.get(name).and_then(number) {
            out.push((name, Json::number(round(n).clamp(low, high))));
        }
    }
    Some(answer(vec![("debate", object(out))]))
}

fn model_team(req: &Request<'_>) -> Option<Response> {
    let body = body_of(req)?;
    // A model file is checked on the disk: the app's.
    if body.get("distillModel").is_some() {
        return None;
    }
    let mut out = Vec::new();
    if let Some(v) = body.get("translator") {
        // JavaScript trims more than ASCII spaces.
        let t = text_to(v, 300).filter(|t| t.is_ascii())?.trim_matches([' ', '\t', '\r', '\n']);
        if t.is_empty() || t.bytes().any(|b| b.is_ascii_control()) {
            return None;
        }
        out.push(("translator", Json::text(t)));
    }
    if let Some(v) = body.get("toolCap") {
        out.push(("toolCap", whole(v, 8.0, 80.0)?));
    }
    for name in ["smallTurns", "shortAnswers", "stopOnLowMemory"] {
        flag(&mut out, &body, name, name);
    }
    if let Some(v @ Json::Bool(_)) = body.get("distill") {
        out.push(("distill", object(vec![("on", v.clone())])));
    }
    let mut chat = Vec::new();
    flag(&mut chat, &body, "runGuardAdvise", "runGuardAdvise");
    if let Some(v) = body.get("outputFilter") {
        let f = v.as_str().filter(|f| matches!(*f, "off" | "light" | "normal" | "strict"))?;
        chat.push(("outputFilter", Json::text(f)));
    }
    if !chat.is_empty() {
        out.push(("chat", object(chat)));
    }
    if let Some(v) = body.get("shortAnswerLines") {
        out.push(("shortAnswerLines", whole(v, 10.0, 100.0)?));
    }
    Some(answer(out))
}

fn light_jobs(req: &Request<'_>) -> Option<Response> {
    let body = body_of(req)?;
    let mut out = Vec::new();
    for (from, to) in [("title", "on"), ("tags", "tags"), ("query", "query")] {
        flag(&mut out, &body, from, to);
    }
    if let Some(v) = body.get("perHour") {
        out.push(("perHour", whole(v, 1.0, 600.0)?));
    }
    Some(answer(vec![("light", object(out))]))
}

/// A list of strengths, as the values it names.
fn strengths(value: &Json) -> Option<Vec<&str>> {
    let Json::Arr(items) = value else { return None };
    let named: Vec<&str> = items.iter().map(|s| s.as_str().filter(|s| STRENGTHS.contains(s))).collect::<Option<_>>()?;
    (named.len() <= STRENGTHS.len()).then_some(named)
}

fn model_router(req: &Request<'_>) -> Option<Response> {
    let body = body_of(req)?;
    let mut out = Vec::new();
    if let Some(v) = body.get("defaultAuto") {
        matches!(v, Json::Bool(_)).then(|| out.push(("defaultAuto", v.clone())))?;
    }
    if let Some(v) = body.get("cloudKinds") {
        let mut once: Vec<&str> = Vec::new();
        for kind in strengths(v)? {
            if !once.contains(&kind) {
                once.push(kind);
            }
        }
        out.push(("cloudKinds", Json::Arr(once.into_iter().map(Json::text).collect())));
    }
    if let Some(one) = body.get("strengths") {
        members(one)?;
        let id = one.get("modelId").and_then(|v| text_to(v, 300)).filter(|id| !id.is_empty() && *id != "__proto__")?;
        let list = match one.get("list")? {
            Json::Null => Json::Null,
            v => {
                let named = strengths(v)?;
                Json::Arr(STRENGTHS.iter().filter(|s| named.contains(s)).map(|s| Json::text(*s)).collect())
            }
        };
        out.push(("strengths", object(vec![(id, list)])));
    }
    Some(answer(vec![("autoRoute", object(out))]))
}

/// The quick-answer model's fields. The app has checked their ranges, and that the file is one it lists.
fn quick_ask(value: &Json) -> Option<Json> {
    let mut out = Vec::new();
    for (name, v) in members(value)? {
        let fits = match name.as_str() {
            "device" => matches!(v.as_str(), Some("gpu" | "cpu")),
            "largeUntil" => matches!(v, Json::Null) || number(v).is_some(),
            "localModel" => matches!(v, Json::Null | Json::Str(_)),
            "daytime" => matches!(v, Json::Bool(_)),
            "idleMinutes" | "parallel" | "providerCap" => number(v).is_some(),
            // The app keeps nothing else of it.
            _ => continue,
        };
        fits.then(|| out.push((name.as_str(), v.clone())))?;
    }
    Some(object(out))
}

/// `PUT /api/settings`, after all the app's checks. A sync folder is made and copied to, so it stays in the app.
fn general(req: &Request<'_>) -> Option<Response> {
    let body = body_of(req)?;
    if body.get("syncFolder").is_some() {
        return None;
    }
    let mut out = Vec::new();
    if let Some(v) = body.get("quickAsk") {
        out.push(("quickAsk", quick_ask(v)?));
    }
    flag(&mut out, &body, "blockHighRiskPhone", "blockHighRiskPhone");
    flag(&mut out, &body, "numberMatch", "numberMatchAsk");
    if let Some(v) = body.get("remote") {
        members(v)?;
        let mut remote = Vec::new();
        flag(&mut remote, v, "enabled", "enabled");
        flag(&mut remote, v, "keepAwake", "keepAwake");
        out.push(("remote", object(remote)));
    }
    if let Some(v) = body.get("activeModels") {
        // A number-like name changes JavaScript's key order.
        let chosen = members(v)?.iter().filter(|(k, v)| v.as_str().is_some_and(|s| !s.is_empty()) && !k.is_empty());
        let mut models = Vec::new();
        for (kind, model) in chosen {
            if kind.bytes().all(|b| b.is_ascii_digit()) || kind == "__proto__" {
                return None;
            }
            models.push((kind.clone(), model.clone()));
        }
        out.push(("activeModels", Json::Obj(models)));
    }
    Some(answer(out))
}

/// The approval's place in the app's list, written as a plain number.
fn index(req: &Request<'_>) -> Option<Json> {
    let text = req.param("index")?;
    let n: u32 = text.parse().ok().filter(|n: &u32| n.to_string() == text)?;
    Some(Json::number(f64::from(n)))
}

/// Only the place and how long: which approval that is, and whether the caller may, the app decides.
fn shorten(req: &Request<'_>) -> Option<Response> {
    let minutes = number(body_of(req)?.get("minutes")?).filter(|m| *m >= 0.0)?;
    let minutes = Json::number(minutes.min(366.0 * 24.0 * 60.0));
    Some(answer(vec![("permissions", object(vec![("index", index(req)?), ("forMinutes", minutes)]))]))
}

fn revoke(req: &Request<'_>) -> Option<Response> {
    Some(answer(vec![("permissions", object(vec![("index", index(req)?), ("remove", Json::Bool(true))]))]))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The answer's body, or `None` when the change is left to the app.
    fn ask(handle: fn(&Request<'_>) -> Option<Response>, body: &str) -> Option<String> {
        let head = crate::protocol::parse_request(b"PUT /api/x HTTP/1.1").unwrap();
        handle(&Request { head: &head, params: vec![("index", "2".into())], body: body.as_bytes().to_vec() }).map(|r| r.body)
    }

    #[test]
    fn a_patch_holds_only_what_was_asked_for() {
        assert_eq!(ask(debate, r#"{"tokenBudget":100000,"x":1}"#).as_deref(), Some(r#"{"patch":{"debate":{"tokenBudget":8000}}}"#));
        assert_eq!(ask(model_team, r#"{"outputFilter":"off"}"#).as_deref(), Some(r#"{"patch":{"chat":{"outputFilter":"off"}}}"#));
        assert_eq!(ask(light_jobs, "{}").as_deref(), Some(r#"{"patch":{"light":{}}}"#));
        assert_eq!(
            ask(model_router, r#"{"strengths":{"modelId":"a","list":null}}"#).as_deref(),
            Some(r#"{"patch":{"autoRoute":{"strengths":{"a":null}}}}"#)
        );
        assert_eq!(
            ask(general, r#"{"quickAsk":{"largeUntil":null},"numberMatch":false,"remote":{"token":"SECRET"}}"#).as_deref(),
            Some(r#"{"patch":{"quickAsk":{"largeUntil":null},"numberMatchAsk":false,"remote":{}}}"#)
        );
        assert_eq!(ask(revoke, "").as_deref(), Some(r#"{"patch":{"permissions":{"index":2,"remove":true}}}"#));
        assert_eq!(ask(shorten, r#"{"minutes":1e9}"#).as_deref(), Some(r#"{"patch":{"permissions":{"index":2,"forMinutes":527040}}}"#));
    }

    #[test]
    fn what_the_app_would_refuse_or_must_check_is_left_to_it() {
        for (handle, body) in [
            (model_team as fn(&Request<'_>) -> Option<Response>, r#"{"toolCap":7}"#),
            (model_team, r#"{"distillModel":""}"#),
            (model_team, r#"{"translator":"  "}"#),
            (model_team, r#"{"outputFilter":"loud"}"#),
            (light_jobs, r#"{"perHour":0}"#),
            (model_router, r#"{"cloudKinds":["magic"]}"#),
            (model_router, r#"{"strengths":{"modelId":"__proto__","list":[]}}"#),
            (general, r#"{"syncFolder":null}"#),
            (general, r#"{"quickAsk":{"device":"tpu"}}"#),
            (general, r#"{"activeModels":{"1":"a"}}"#),
            (shorten, r#"{"minutes":-1}"#),
            (debate, "[]"),
        ] {
            assert!(ask(handle, body).is_none(), "{body}");
        }
    }
}
