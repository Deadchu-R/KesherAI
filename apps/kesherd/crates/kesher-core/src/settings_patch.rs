//! Applying kesherd's patch of a settings route to the whole settings (KS-03): `changeFromKesherd` and
//! `askKesherdPatch` of packages/core/src/kesherd-settings.ts, and the approvals routes of routes/library.ts. Each route
//! names what it may change, as its TypeScript call does; anything else refuses the whole patch, and every new value
//! passes the schema. A refusal changes nothing. Nothing calls it yet: the app applies the patches.
//!
//! Members of a section the schema does not know stay when the section is replaced.

use crate::json::Value;
use crate::local_time::{iso, parse_date, Zone};
use crate::settings_load::{get_mut, remove, set};
use crate::settings_schema::{check_setting, fields};

/// Who asked, for the one change that depends on it.
pub struct Caller<'a> {
    /// The request came from this computer.
    pub local: bool,
    pub now_ms: f64,
    pub zone: &'a dyn Zone,
}

enum Rule {
    /// Laid over the current value: only the named fields change and `null` removes one (the JSON is the route's
    /// `allowed`; `*` is any name).
    Laid(&'static str),
    /// These settings are replaced, all of them.
    Replaced(&'static [&'static str]),
    Approval,
}

const fn put(route: &'static str, rule: Rule) -> (&'static str, &'static str, Rule) {
    ("PUT", route, rule)
}

/// routes/task-inbox (kesherd-inbox-settings.ts `MOVED`): limits, times and models only.
const INBOX: &str = r#"{"taskInbox":{"fetchMinutes":true,"maxMinutes":true,"stallMinutes":true,"maxRequests":true,"gpuBusyPercent":true,"hangMinutes":true,"moveStaleHours":true,"localThinking":true,"model":true,"stuckStop":{"minutes":true},"opencode":{"small":true,"strong":true,"dailyCap":true,"thinking":true},"ghostcli":{"parallel":true,"hours":true,"dailyCap":true,"models":true,"thinking":true},"geminiCode":{"dailyCap":true,"model":true,"thinking":true},"geminiChat":{"dailyCap":true},"claude":{"fiveHourMax":true,"weekMax":true,"maxTurns":true,"maxTokens":true,"sameFailureStop":true,"model":true,"effort":true}}}"#;

static RULES: &[(&str, &str, Rule)] = &[
    put("/api/downloads/busy", Rule::Laid(r#"{"downloadSlowWhenBusy":true,"downloadBusyShare":true}"#)),
    put("/api/downloads/concurrency", Rule::Laid(r#"{"maxConcurrentDownloads":true}"#)),
    put("/api/downloads/limit", Rule::Laid(r#"{"downloadLimitMBps":true}"#)),
    put("/api/downloads/parts", Rule::Laid(r#"{"downloadParts":true}"#)),
    put("/api/downloads/verify-auto", Rule::Laid(r#"{"downloadVerifyBig":true}"#)),
    put("/api/downloads/notify", Rule::Laid(r#"{"notifications":{"bigDownloads":true}}"#)),
    put("/api/agent-overlay/settings", Rule::Laid(r#"{"agentOverlay":true,"agentOverlayAutoMin":true,"agentOverlayPcMin":true}"#)),
    put("/api/api-keys/settings", Rule::Laid(r#"{"apiAuth":{"requireKeyLocally":true}}"#)),
    put("/api/coach/settings", Rule::Laid(r#"{"coach":{"learn":true,"modelId":true}}"#)),
    put("/api/guests/settings", Rule::Laid(r#"{"remote":{"guestDailyLimit":true,"guestNightAlert":true}}"#)),
    put("/api/remote/devices", Rule::Laid(r#"{"remote":{"anywhereDevicesOnly":true,"anywhereIdleDays":true}}"#)),
    put("/api/ideas/audio-settings", Rule::Laid(r#"{"ideas":{"keepAudio":true,"keepAudioDays":true,"audioCapGb":true}}"#)),
    put("/api/media/encoders", Rule::Laid(r#"{"videoEncoder":true}"#)),
    put("/api/vision/choice", Rule::Laid(r#"{"computer":{"visionModel":true}}"#)),
    put("/api/mcp-server", Rule::Laid(r#"{"mcpServer":{"enabled":true,"allowApprovals":true}}"#)),
    put("/api/user", Rule::Laid(r#"{"user":{"name":true,"address":true}}"#)),
    put("/api/onboarding", Rule::Laid(r#"{"onboarding":{"done":true,"simple":true,"role":true}}"#)),
    put("/api/parts/simple", Rule::Laid(r#"{"onboarding":{"simple":true}}"#)),
    put("/api/web-engine", Rule::Laid(r#"{"webEngine":true}"#)),
    put("/api/chat/debate", Rule::Laid(r#"{"debate":{"on":true,"model":true,"tokenBudget":true,"maxRevisions":true}}"#)),
    put("/api/model-team", Rule::Laid(r#"{"translator":true,"toolCap":true,"smallTurns":true,"shortAnswers":true,"shortAnswerLines":true,"stopOnLowMemory":true,"distill":{"on":true},"chat":{"runGuardAdvise":true,"outputFilter":true}}"#)),
    put("/api/light-jobs", Rule::Laid(r#"{"light":{"on":true,"tags":true,"query":true,"perHour":true}}"#)),
    put("/api/model-router", Rule::Laid(r#"{"autoRoute":{"defaultAuto":true,"cloudKinds":true,"strengths":{"*":true}}}"#)),
    put("/api/settings", Rule::Laid(r#"{"quickAsk":{"device":true,"largeUntil":true,"localModel":true,"daytime":true,"idleMinutes":true,"parallel":true,"providerCap":true},"blockHighRiskPhone":true,"numberMatchAsk":true,"remote":{"enabled":true,"keepAwake":true},"activeModels":true}"#)),
    put("/api/cpu-pool", Rule::Laid(r#"{"cpuPool":{"enabled":true,"pinCcd":true,"keepLoaded":true,"translatorDevice":true,"maxGenerating":true,"ramBudgetMb":true,"idleWatchdog":true,"idleChat":true,"idleGate":true},"guard":{"idleTranslator":true,"idleEmbeddings":true}}"#)),
    put("/api/light-profile", Rule::Laid(r#"{"lightProfile":{"enabled":true,"unloadGpu":true,"keepCpuPool":true,"pauseInbox":true,"reloadWhenDone":true,"chatOnCpu":true,"stopRuns":true,"releaseMinutes":true}}"#)),
    put("/api/storage/data-drive", Rule::Laid(r#"{"dataDrive":true}"#)),
    put("/api/remote/anywhere-mode", Rule::Laid(r#"{"remote":{"anywhereMode":true}}"#)),
    put("/api/remote/allow-funnel", Rule::Laid(r#"{"remote":{"allowFunnel":true}}"#)),
    put("/api/checkpoints", Rule::Laid(r#"{"checkpoints":{"retentionDays":true,"maxGb":true}}"#)),
    put("/api/claude-plugins/sandbox", Rule::Laid(r#"{"claudePlugins":{"sandbox":true}}"#)),
    put("/api/claude-plugins/auto-update", Rule::Laid(r#"{"claudePlugins":{"autoUpdate":true,"autoUpdateHours":true}}"#)),
    put("/api/plugins/:id", Rule::Laid(r#"{"plugins":{"*":{"enabled":true}}}"#)),
    put("/api/engines/load-rules", Rule::Laid(r#"{"engines":{"noDayLoads":true}}"#)),
    put("/api/engines/auto-setup", Rule::Laid(r#"{"engines":{"autoInstall":true,"autoModelGb":true}}"#)),
    put("/api/task-inbox/settings", Rule::Laid(INBOX)),
    put("/api/chat-bar", Rule::Replaced(&["chatBar"])),
    put("/api/web-filter", Rule::Replaced(&["webFilter"])),
    put("/api/pins", Rule::Replaced(&["pins"])),
    put("/api/permissions/auto-review", Rule::Replaced(&["autoReview"])),
    put("/api/chat/effort", Rule::Replaced(&["effortCalibration"])),
    put("/api/permissions/:index", Rule::Approval),
    ("DELETE", "/api/permissions/:index", Rule::Approval),
];

/// The routes a patch can be applied for.
pub fn routes() -> impl Iterator<Item = (&'static str, &'static str)> {
    RULES.iter().map(|(method, route, _)| (*method, *route))
}

fn members(value: &Value) -> Result<&[(String, Value)], String> {
    match value {
        Value::Obj(members) => Ok(members),
        _ => Err(refused("not a patch")),
    }
}

fn refused(what: &str) -> String {
    format!("the settings change is refused: {what}")
}

/// `laid`: the patch over the current value.
fn laid(current: Option<&Value>, patch: &Value, allowed: &Value) -> Result<Value, String> {
    if *allowed == Value::Bool(true) {
        return Ok(patch.clone());
    }
    let mut out = match current {
        Some(held @ Value::Obj(_)) => held.clone(),
        _ => Value::Obj(Vec::new()),
    };
    for (field, value) in members(patch)? {
        let may = allowed.get(field).or_else(|| allowed.get("*")).filter(|_| field != "__proto__").ok_or_else(|| refused("not allowed here"))?;
        if *value == Value::Null {
            remove(&mut out, field);
        } else {
            let next = laid(out.get(field), value, may)?;
            set(&mut out, field, next);
        }
    }
    Ok(out)
}

fn merge(config: &Value, patch: &Value, allowed: &Value) -> Result<Vec<(String, Value)>, String> {
    let mut next = Vec::new();
    for (key, value) in members(patch)? {
        let may = allowed.get(key).ok_or_else(|| refused("not allowed here"))?;
        let merged = laid(config.get(key), value, may)?;
        check_setting(key, Some(&merged))?;
        next.push((key.clone(), merged));
    }
    Ok(next)
}

fn replacement(config: &Value, patch: &Value, keys: &[&str]) -> Result<Vec<(String, Value)>, String> {
    if members(patch)?.iter().any(|(k, _)| !keys.contains(&k.as_str())) {
        return Err(refused("not allowed here"));
    }
    keys.iter()
        .map(|&key| {
            let mut given = patch.get(key).ok_or_else(|| refused("a setting is missing"))?.clone();
            let known = fields(key);
            // A field the schema does not know is not the patch's to add: dropped, as the app's schema drops it.
            if let (false, Value::Obj(members)) = (known.is_empty(), &mut given) {
                members.retain(|(k, _)| known.contains(&k.as_str()));
            }
            let mut new = check_setting(key, Some(&given))?.ok_or_else(|| refused("a value that does not fit"))?;
            if let (false, Some(Value::Obj(held))) = (known.is_empty(), config.get(key)) {
                for (k, v) in held.iter().filter(|(k, _)| !known.contains(&k.as_str())) {
                    set(&mut new, k, v.clone());
                }
            }
            Ok((key.to_string(), new))
        })
        .collect()
}

/// An approval is revoked, or how long it holds changes. From another device it can only get shorter.
fn approval(config: &mut Value, method: &str, patch: &Value, caller: &Caller<'_>) -> Result<(), String> {
    let change = match members(patch)? {
        [(key, change)] if key == "permissions" => change,
        _ => return Err(refused("not an approval")),
    };
    let wanted = if method == "DELETE" { "remove" } else { "forMinutes" };
    if members(change)?.iter().any(|(k, _)| k != "index" && k != wanted) {
        return Err(refused("not allowed here"));
    }
    let Some(Value::Arr(rules)) = get_mut(config, "permissions") else { return Err(refused("no such approval")) };
    let index = change.get("index").and_then(Value::as_f64).filter(|n| n.fract() == 0.0 && *n >= 0.0 && *n < rules.len() as f64).ok_or_else(|| refused("no such approval"))? as usize;
    if method == "DELETE" {
        if change.get("remove") != Some(&Value::Bool(true)) {
            return Err(refused("not an approval"));
        }
        rules.remove(index);
        return Ok(());
    }
    let minutes = change.get("forMinutes").and_then(Value::as_f64).filter(|m| m.is_finite() && *m >= 0.0).ok_or_else(|| refused("minutes must be 0 (for good) or more"))?;
    let rule = &mut rules[index];
    let until = (minutes > 0.0).then(|| iso((caller.now_ms + minutes.min(366.0 * 24.0 * 60.0) * 60_000.0).trunc()));
    let shorter = until.as_deref().is_some_and(|new| match rule.get("until").and_then(Value::as_str) {
        None | Some("") => true,
        Some(held) => parse_date(new, caller.zone).zip(parse_date(held, caller.zone)).is_some_and(|(new, held)| new <= held),
    });
    if !caller.local && !shorter {
        return Err(refused("from the phone an approval can only be shortened"));
    }
    match until {
        Some(until) => set(rule, "until", Value::Str(until)),
        None => remove(rule, "until"),
    }
    Ok(())
}

/// Applies the patch a route answered to `config`, the whole settings as loaded.
///
/// # Errors
/// The route takes no patch, the patch names something the route may not change, or a value does not fit; `config` is
/// then as it was.
pub fn apply(config: &mut Value, method: &str, route: &str, patch: &Value, caller: &Caller<'_>) -> Result<(), String> {
    let (.., rule) = RULES.iter().find(|(m, r, _)| *m == method && *r == route).ok_or_else(|| refused("no such route"))?;
    let next = match rule {
        Rule::Approval => return approval(config, method, patch, caller),
        Rule::Laid(allowed) => merge(config, patch, &Value::parse(allowed).expect("a route's allowed fields"))?,
        Rule::Replaced(keys) => replacement(config, patch, keys)?,
    };
    for (key, value) in next {
        set(config, &key, value);
    }
    Ok(())
}
