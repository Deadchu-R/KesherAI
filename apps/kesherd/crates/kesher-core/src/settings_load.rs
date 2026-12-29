//! The one-time changes the settings file gets on load, as `loadConfig` in packages/core/src/config.ts makes them (library
//! only, nothing calls it yet): the kept defaults (`config-keep.ts`), the reset of Auto's cloud kinds, the relabelling of
//! providers on the internet, and the safe processor limits (`cpu-safety.ts`). The game-mode migration is
//! [`crate::engines::heavy_app::migrate_game_mode`]. The schema's defaults and the sealing of keys are not here: these work
//! on the settings as JSON, members in their order, unknown members kept.

use crate::json::Value;
use crate::providers::registry::{host_of, is_own_network_url};

/// One default that changed (`KeptDefault` in config-keep.ts).
pub struct KeptDefault {
    /// The change's number, never lower than the entry before it.
    pub since: u32,
    /// The setting's place in the file.
    pub path: &'static [&'static str],
    /// What an unset setting meant before the change.
    pub before: Value,
}

/// Every changed default, oldest first (`KEPT_DEFAULTS`).
pub fn kept_defaults() -> Vec<KeptDefault> {
    let entry = |since, path, before| KeptDefault { since, path, before };
    vec![
        entry(1, &["taskInbox", "baseCheck"][..], Value::text("pnpm -s typecheck && pnpm -s lint")),
        entry(2, &["privacy", "codeToTraining"][..], Value::Bool(true)),
        entry(2, &["taskInbox", "opencode", "freeTrainingOk"][..], Value::Bool(true)),
        entry(2, &["taskInbox", "geminiCode", "freeTrainingOk"][..], Value::Bool(true)),
        entry(2, &["taskInbox", "autonomy", "autoMerge"][..], Value::Bool(true)),
        entry(2, &["quickAsk", "daytime"][..], Value::Bool(true)),
        entry(3, &["taskInbox", "detectPaths"][..], Value::Bool(false)),
    ]
}

/// The safe limits (`CPU_SAFE` in gpu-guard.ts).
const SAFE_CPU_PERCENT: f64 = 85.0;
const SAFE_CPU_TEMP: f64 = 90.0;
const SAFE_RESUME_TEMP: f64 = 80.0;

fn set(fields: &mut Vec<(String, Value)>, key: &str, value: Value) {
    match fields.iter_mut().find(|f| f.0 == key) {
        Some(f) => f.1 = value,
        None => fields.push((key.to_string(), value)),
    }
}

fn member<'a>(fields: &'a mut [(String, Value)], key: &str) -> Option<&'a mut Value> {
    fields.iter_mut().find(|f| f.0 == key).map(|f| &mut f.1)
}

fn set_if_unset(root: &mut Vec<(String, Value)>, path: &[&str], value: &Value) {
    let Some((last, groups)) = path.split_last() else { return };
    let mut at = root;
    for key in groups {
        if !at.iter().any(|f| f.0 == *key) {
            at.push((key.to_string(), Value::Obj(Vec::new())));
        }
        match member(at, key) {
            Some(Value::Obj(next)) => at = next,
            // Something else is saved where a group is expected: leave it as the user's file has it.
            _ => return,
        }
    }
    if !at.iter().any(|f| f.0 == *last) {
        at.push((last.to_string(), value.clone()));
    }
}

/// Writes the old defaults into an installed user's settings, once per change, and records in `defaultsKept` how far the
/// file is; a new install is only marked as up to date. Whether anything changed (`keepInstalledValues`).
pub fn keep_installed_values(stored: &mut Value, installed: bool, table: &[KeptDefault]) -> bool {
    let Value::Obj(fields) = stored else { return false };
    let done = match fields.iter().find(|f| f.0 == "defaultsKept").map(|f| &f.1) {
        Some(v @ Value::Num(_)) => v.as_f64().unwrap_or(0.0),
        _ => 0.0,
    };
    let latest = table.last().map_or(0, |e| e.since);
    if f64::from(latest) <= done {
        return false;
    }
    if installed {
        for entry in table.iter().filter(|e| f64::from(e.since) > done) {
            set_if_unset(fields, entry.path, &entry.before);
        }
    }
    set(fields, "defaultsKept", Value::number(f64::from(latest)));
    true
}

/// Once: a saved `autoRoute.cloudKinds` equal to the old default `["research"]` was never a choice, so Auto goes back to
/// local only; `cloudKindsReset` is then set. Whether the settings changed.
pub fn reset_cloud_kinds(config: &mut Value) -> bool {
    let Value::Obj(fields) = config else { return false };
    let Some(Value::Obj(auto)) = member(fields, "autoRoute") else { return false };
    if !falsy(auto.iter().find(|f| f.0 == "cloudKindsReset").map(|f| &f.1)) {
        return false;
    }
    if let Some(Value::Arr(kinds)) = member(auto, "cloudKinds") {
        if kinds.len() == 1 && kinds[0] == Value::text("research") {
            kinds.clear();
        }
    }
    set(auto, "cloudKindsReset", Value::Bool(true));
    true
}

/// Whether an address is a Tailscale MagicDNS name (`isTsNetUrl`).
pub fn is_ts_net_url(url: &str) -> bool {
    host_of(url).is_some_and(|h| h.strip_suffix('.').unwrap_or(&h).ends_with(".ts.net"))
}

/// A provider on the internet is the cloud, whatever an older version saved: a provider whose `location` is `"server"` or
/// unset, with an `http(s)` address that is not the user's own network, becomes `"cloud"` (a `*.ts.net` address saved as
/// `"server"` stays while no own tailnet is named). Whether anything changed.
pub fn relabel_cloud_providers(config: &mut Value, own_tailnet: &str) -> bool {
    let Value::Obj(fields) = config else { return false };
    let Some(Value::Arr(providers)) = member(fields, "providers") else { return false };
    let mut relabeled = false;
    for p in providers {
        let Value::Obj(pf) = p else { continue };
        let location = pf.iter().find(|f| f.0 == "location").map(|f| f.1.clone());
        let base = match pf.iter().find(|f| f.0 == "baseUrl") {
            Some((_, Value::Str(s))) if !s.is_empty() => s.clone(),
            _ => continue,
        };
        let is_server = location == Some(Value::text("server"));
        let keep_saved = is_server && own_tailnet.is_empty() && is_ts_net_url(&base);
        let lower = base.to_ascii_lowercase();
        let http = lower.starts_with("http:") || lower.starts_with("https:");
        if (is_server || location.is_none()) && http && !is_own_network_url(&base, own_tailnet) && !keep_saved {
            set(pf, "location", Value::text("cloud"));
            relabeled = true;
        }
    }
    relabeled
}

fn falsy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) | Some(Value::Bool(false)) => true,
        Some(Value::Str(s)) => s.is_empty(),
        Some(n @ Value::Num(_)) => n.as_f64().is_none_or(|x| x == 0.0 || x.is_nan()),
        _ => false,
    }
}

/// Moves saved settings from the old "no limit" defaults to the safe ones, once (`guard.resumeCpuTemp` being set marks it as
/// done): a limit of 0 becomes the safe value, a limit someone chose stays; an explicit "do not pin" becomes automatic.
/// Whether anything changed (`migrateCpuSafety`).
pub fn migrate_cpu_safety(config: &mut Value) -> bool {
    let Value::Obj(fields) = config else { return false };
    let Some(Value::Obj(guard)) = member(fields, "guard") else { return false };
    if guard.iter().any(|f| f.0 == "resumeCpuTemp") {
        return false;
    }
    if falsy(guard.iter().find(|f| f.0 == "maxCpuPercent").map(|f| &f.1)) {
        set(guard, "maxCpuPercent", Value::number(SAFE_CPU_PERCENT));
    }
    if falsy(guard.iter().find(|f| f.0 == "maxCpuTemp").map(|f| &f.1)) {
        set(guard, "maxCpuTemp", Value::number(SAFE_CPU_TEMP));
    }
    let max_temp = guard.iter().find(|f| f.0 == "maxCpuTemp").and_then(|f| f.1.as_f64()).unwrap_or(SAFE_CPU_TEMP);
    set(guard, "resumeCpuTemp", Value::number(SAFE_RESUME_TEMP.min(max_temp - 7.0)));
    if let Some(Value::Obj(pool)) = member(fields, "cpuPool") {
        if pool.iter().any(|f| f.0 == "pinCcd" && f.1 == Value::Bool(false)) {
            pool.retain(|f| f.0 != "pinCcd");
        }
    }
    true
}

/// What [`migrate_loaded`] changed.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Migrated {
    /// The kept defaults were written (before the schema; the file is saved).
    pub kept: bool,
    /// Auto's cloud kinds were reset.
    pub cloud_kinds: bool,
    /// Providers were relabelled as the cloud.
    pub relabeled: bool,
    /// The safe processor limits were set.
    pub cpu_safety: bool,
    /// The full game mode was set.
    pub game_mode: bool,
}

/// The changes after the schema has filled in the defaults, in `loadConfig`'s order: cloud kinds, providers, processor
/// limits, game mode (`lightProfile`). `own_tailnet` is `privacy.ownTailnet`.
pub fn migrate_loaded(config: &mut Value, own_tailnet: &str) -> Migrated {
    let cloud_kinds = reset_cloud_kinds(config);
    let relabeled = relabel_cloud_providers(config, own_tailnet);
    let cpu_safety = migrate_cpu_safety(config);
    let game_mode = match config {
        Value::Obj(fields) => member(fields, "lightProfile").is_some_and(crate::engines::heavy_app::migrate_game_mode),
        _ => false,
    };
    Migrated { kept: false, cloud_kinds, relabeled, cpu_safety, game_mode }
}
