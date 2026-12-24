//! More settings changes answered as patches (design D3): the processor and light profile (K73), the data drive (K81),
//! the internet link (K82), checkpoints and plugins (K92). The rules are `settings_changes.rs`': made from the request
//! alone, only what was asked for, anything doubtful declined. Who may change these, the app has checked first.

use crate::api::{Json, Request, Response};

use super::settings::{body_of, object};
use super::settings_changes::{answer, flag, number, round, whole};
use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "PUT", pattern: "/api/cpu-pool", handle: |req, _| cpu_pool(req).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/light-profile", handle: |req, _| light_profile(req).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/storage/data-drive", handle: |req, _| data_drive(req).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/remote/anywhere-mode", handle: |req, _| anywhere_mode(req).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/remote/allow-funnel", handle: |req, _| allow_funnel(req).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/checkpoints", handle: |req, _| checkpoints(req).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/claude-plugins/sandbox", handle: |req, _| sandbox(req).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/claude-plugins/auto-update", handle: |req, _| auto_update(req).unwrap_or_else(Response::declined) },
    Route { method: "PUT", pattern: "/api/plugins/:id", handle: |req, _| plugin(req).unwrap_or_else(Response::declined) },
];

fn cpu_pool(req: &Request<'_>) -> Option<Response> {
    let body = body_of(req)?;
    // A number within the range, rounded; anything else is ignored, as the app ignores it.
    let int = |name: &str, low: f64, high: f64| body.get(name).and_then(number).map(|n| Json::number(round(n).clamp(low, high)));
    let mut pool = Vec::new();
    for name in ["enabled", "pinCcd", "keepLoaded"] {
        flag(&mut pool, &body, name, name);
    }
    if let Some(device) = body.get("translatorDevice").and_then(Json::as_str).filter(|d| matches!(*d, "cpu" | "gpu" | "auto")) {
        pool.push(("translatorDevice", Json::text(device)));
    }
    if let Some(n) = int("maxGenerating", 1.0, 4.0) {
        pool.push(("maxGenerating", n));
    }
    // 0: a quarter of the RAM; otherwise at least 1 GB.
    let budget = match body.get("ramBudgetMb").and_then(number) {
        Some(0.0) => Some(Json::number(0.0)),
        _ => int("ramBudgetMb", 1024.0, 262_144.0),
    };
    if let Some(n) = budget {
        pool.push(("ramBudgetMb", n));
    }
    for name in ["idleWatchdog", "idleChat", "idleGate"] {
        if let Some(n) = int(name, 0.0, 1440.0) {
            pool.push((name, n));
        }
    }
    let guard: Vec<(&str, Json)> =
        ["idleTranslator", "idleEmbeddings"].into_iter().filter_map(|name| Some((name, int(name, 0.0, 1440.0)?))).collect();
    let mut patch = vec![("cpuPool", object(pool))];
    if !guard.is_empty() {
        patch.push(("guard", object(guard)));
    }
    Some(answer(patch))
}

/// The switches and the release time. Thresholds and program rules are cleaned by the app's own tables.
fn light_profile(req: &Request<'_>) -> Option<Response> {
    let body = body_of(req)?;
    if ["thresholds", "programs", "fullscreenOff"].iter().any(|name| body.get(name).is_some()) {
        return None;
    }
    let mut out = Vec::new();
    for name in ["enabled", "unloadGpu", "keepCpuPool", "pauseInbox", "reloadWhenDone", "chatOnCpu", "stopRuns"] {
        flag(&mut out, &body, name, name);
    }
    if let Some(v) = body.get("releaseMinutes") {
        // game-signal.ts `releaseMinutes`: at most 30, and 3 for less than one.
        let n = round(number(v)?);
        out.push(("releaseMinutes", Json::number(if n >= 1.0 { n.min(30.0) } else { 3.0 })));
    }
    Some(answer(vec![("lightProfile", object(out))]))
}

/// The app has checked that the drive is there.
fn data_drive(req: &Request<'_>) -> Option<Response> {
    let body = body_of(req)?;
    let setting = body.get("setting")?.as_str().filter(|s| s.encode_utf16().count() <= 80)?;
    Some(answer(vec![("dataDrive", Json::text(setting))]))
}

fn anywhere_mode(req: &Request<'_>) -> Option<Response> {
    let body = body_of(req)?;
    let mode = body.get("mode")?.as_str().filter(|m| matches!(*m, "quick" | "cloudflare" | "tailscale"))?;
    Some(answer(vec![("remote", object(vec![("anywhereMode", Json::text(mode))]))]))
}

/// `body.name` as a boolean; the app refuses anything else.
fn switch(body: &Json, name: &str) -> Option<Json> {
    body.get(name).filter(|v| matches!(v, Json::Bool(_))).cloned()
}

fn allow_funnel(req: &Request<'_>) -> Option<Response> {
    let on = switch(&body_of(req)?, "on")?;
    Some(answer(vec![("remote", object(vec![("allowFunnel", on)]))]))
}

fn checkpoints(req: &Request<'_>) -> Option<Response> {
    let body = body_of(req)?;
    let mut out = Vec::new();
    if let Some(v) = body.get("retentionDays") {
        out.push(("retentionDays", whole(v, 1.0, 365.0)?));
    }
    if let Some(v) = body.get("maxGb") {
        let n = number(v).filter(|n| (0.5..=500.0).contains(n))?;
        out.push(("maxGb", Json::number(n)));
    }
    Some(answer(vec![("checkpoints", object(out))]))
}

fn sandbox(req: &Request<'_>) -> Option<Response> {
    let on = switch(&body_of(req)?, "on")?;
    Some(answer(vec![("claudePlugins", object(vec![("sandbox", on)]))]))
}

fn auto_update(req: &Request<'_>) -> Option<Response> {
    let body = body_of(req)?;
    let mut out = Vec::new();
    if body.get("on").is_some() {
        out.push(("autoUpdate", switch(&body, "on")?));
    }
    if let Some(v) = body.get("hours") {
        out.push(("autoUpdateHours", whole(v, 1.0, 720.0)?));
    }
    Some(answer(vec![("claudePlugins", object(out))]))
}

/// Turning one plugin on or off: only its switch, so its saved values stay as the app has them.
fn plugin(req: &Request<'_>) -> Option<Response> {
    let named = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-';
    let id = req.param("id").filter(|id| !id.is_empty() && id.bytes().all(named))?;
    let enabled = switch(&body_of(req)?, "enabled")?;
    Some(answer(vec![("plugins", object(vec![(id, object(vec![("enabled", enabled)]))]))]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(handle: fn(&Request<'_>) -> Option<Response>, body: &str) -> Option<String> {
        let head = crate::protocol::parse_request(b"PUT /api/x HTTP/1.1").unwrap();
        handle(&Request { head: &head, params: vec![("id", "my-plugin".into())], body: body.as_bytes().to_vec() }).map(|r| r.body)
    }

    #[test]
    fn a_page_patch_holds_only_what_was_asked_for() {
        assert_eq!(
            ask(cpu_pool, r#"{"ramBudgetMb":1,"idleGate":2.5,"idleTranslator":-1}"#).as_deref(),
            Some(r#"{"patch":{"cpuPool":{"ramBudgetMb":1024,"idleGate":3},"guard":{"idleTranslator":0}}}"#)
        );
        assert_eq!(ask(light_profile, r#"{"releaseMinutes":0}"#).as_deref(), Some(r#"{"patch":{"lightProfile":{"releaseMinutes":3}}}"#));
        assert_eq!(ask(plugin, r#"{"enabled":false,"settings":{}}"#).as_deref(), Some(r#"{"patch":{"plugins":{"my-plugin":{"enabled":false}}}}"#));
        assert_eq!(ask(checkpoints, r#"{"maxGb":2.5}"#).as_deref(), Some(r#"{"patch":{"checkpoints":{"maxGb":2.5}}}"#));
    }

    #[test]
    fn a_page_change_the_app_would_refuse_is_left_to_it() {
        for (handle, body) in [
            (light_profile as fn(&Request<'_>) -> Option<Response>, r#"{"programs":{}}"#),
            (anywhere_mode, r#"{"mode":"open"}"#),
            (allow_funnel, r#"{"on":1}"#),
            (checkpoints, r#"{"retentionDays":0}"#),
            (auto_update, r#"{"hours":1.5}"#),
            (plugin, "{}"),
        ] {
            assert!(ask(handle, body).is_none(), "{body}");
        }
    }
}
