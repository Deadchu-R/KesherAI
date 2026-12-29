//! `loadConfig` of packages/core/src/config.ts after the file is read (KS-02): the old defaults an installed user keeps
//! (`config_keep`), the schema, and the changes made once: Auto's old cloud kinds, a provider on the internet saved as
//! a server, the safe processor limits, the full game mode and the two tokens. Reading and writing the file is
//! `settings_store`'s. Nothing calls it yet.
//!
//! Stricter than the TypeScript in two places:
//! - A provider stays the user's own only when its address's host is written plainly. A host that needs the URL
//!   standard's rewriting (`127.1`, percent escapes, non-ASCII letters) is marked as cloud.
//! - A token the file holds sealed and this run cannot open is left alone: a new one would replace it on the next save.

use crate::config_keep::{keep_installed_values, kept_defaults};
use crate::json::Value;
use crate::own_network::parse_tailnet;
use crate::providers::registry::is_own_network_url;
use crate::settings_schema::check;

/// What a load gives.
#[derive(Debug)]
pub struct Loaded {
    /// The settings with every default, after the one-time changes.
    pub config: Value,
    /// Whether the file must be written again.
    pub save: bool,
    /// The user's own tailnet (`setOwnTailnet`), or empty.
    pub tailnet: String,
}

/// A new token: this many random bytes as URL-safe base64.
#[must_use]
pub fn random_token(bytes: usize) -> String {
    use aws_lc_rs::rand::{SecureRandom, SystemRandom};
    let mut raw = vec![0u8; bytes];
    SystemRandom::new().fill(&mut raw).expect("the system's random source");
    crate::websocket::base64(&raw).replace('+', "-").replace('/', "_").trim_end_matches('=').to_string()
}

pub(crate) fn get_mut<'a>(value: &'a mut Value, key: &str) -> Option<&'a mut Value> {
    match value {
        Value::Obj(members) => members.iter_mut().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

/// Changes a member where it is, or adds it at the end.
pub(crate) fn set(value: &mut Value, key: &str, new: Value) {
    let Value::Obj(members) = value else { return };
    match members.iter_mut().find(|(k, _)| k == key) {
        Some((_, held)) => *held = new,
        None => members.push((key.to_string(), new)),
    }
}

pub(crate) fn remove(value: &mut Value, key: &str) {
    if let Value::Obj(members) = value {
        members.retain(|(k, _)| k != key);
    }
}

/// JavaScript's truthiness of a text setting.
fn filled(value: Option<&Value>) -> bool {
    value.and_then(Value::as_str).is_some_and(|s| !s.is_empty())
}

/// The host of an address that reads the same without the URL standard's rewriting; `None` for any other.
fn plain_host(url: &str) -> Option<String> {
    if url.chars().any(|c| c <= ' ') {
        return None;
    }
    let (_, rest) = url.split_once("://")?;
    let authority = rest.split(['/', '?', '#', '\\']).next().unwrap_or_default();
    let host_port = authority.rsplit('@').next().unwrap_or_default();
    let port_ok = |p: &str| p.bytes().all(|b| b.is_ascii_digit()) && (p.is_empty() || p.parse::<u16>().is_ok());
    if let Some(six) = host_port.strip_prefix('[') {
        let (host, after) = six.split_once(']')?;
        let written = host.bytes().all(|b| b.is_ascii_hexdigit() || b":.".contains(&b));
        let ends = after.is_empty() || after.strip_prefix(':').is_some_and(port_ok);
        return (written && ends && host.contains(':')).then(|| host.to_ascii_lowercase());
    }
    let (host, port) = host_port.split_once(':').unwrap_or((host_port, ""));
    let host = host.to_ascii_lowercase();
    if host.is_empty() || !port_ok(port) || !host.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"-._".contains(&b)) {
        return None;
    }
    // A last part that is a number makes the whole host an IPv4 address, written in any of several ways.
    let last = host.strip_suffix('.').unwrap_or(&host).rsplit('.').next().unwrap_or_default();
    let numeric = last.strip_prefix("0x").is_some_and(|h| h.bytes().all(|b| b.is_ascii_hexdigit())) || (!last.is_empty() && last.bytes().all(|b| b.is_ascii_digit()));
    let dotted = || {
        let parts: Vec<&str> = host.split('.').collect();
        parts.len() == 4 && parts.iter().all(|p| p.parse::<u8>().is_ok_and(|n| n.to_string() == *p))
    };
    (!numeric || dotted()).then_some(host)
}

/// Providers on the internet are the cloud, whatever an older version saved.
fn relabel(config: &mut Value, tailnet: &str) -> bool {
    let named = filled(config.get("privacy").and_then(|p| p.get("ownTailnet")));
    let Some(Value::Arr(providers)) = get_mut(config, "providers") else { return false };
    let mut changed = false;
    for p in providers {
        let location = p.get("location").and_then(Value::as_str);
        if !matches!(location, None | Some("server")) {
            continue;
        }
        let Some(url) = p.get("baseUrl").and_then(Value::as_str) else { continue };
        let http = ["http:", "https:"].iter().any(|s| url.get(..s.len()).is_some_and(|head| head.eq_ignore_ascii_case(s)));
        let host = plain_host(url);
        if !http || (host.is_some() && is_own_network_url(url, tailnet)) {
            continue;
        }
        // A `*.ts.net` address is own only inside the tailnet the user named; with none named, a saved "server" stays.
        let ts_net = host.is_some_and(|h| h.strip_suffix('.').unwrap_or(&h).ends_with(".ts.net"));
        if location == Some("server") && !named && ts_net {
            continue;
        }
        set(p, "location", Value::text("cloud"));
        changed = true;
    }
    changed
}

/// `migrateCpuSafety`: once (`resumeCpuTemp` marks it), a limit of 0 becomes the safe value.
fn cpu_safety(config: &mut Value) -> bool {
    let Some(guard) = get_mut(config, "guard") else { return false };
    if guard.get("resumeCpuTemp").is_some() {
        return false;
    }
    for (key, safe) in [("maxCpuPercent", 85.0), ("maxCpuTemp", 90.0)] {
        if guard.get(key).and_then(Value::as_f64).is_none_or(|n| n == 0.0) {
            set(guard, key, Value::number(safe));
        }
    }
    let max = guard.get("maxCpuTemp").and_then(Value::as_f64).unwrap_or(90.0);
    set(guard, "resumeCpuTemp", Value::number((max - 7.0).min(80.0)));
    if let Some(pool) = get_mut(config, "cpuPool") {
        if pool.get("pinCcd") == Some(&Value::Bool(false)) {
            remove(pool, "pinCcd");
        }
    }
    true
}

/// `migrateGameMode`: saved settings that still equal the old defaults move to the full game mode.
fn game_mode(config: &mut Value) -> bool {
    let Some(light) = get_mut(config, "lightProfile") else { return false };
    let version = light.get("v").and_then(Value::as_f64);
    if version.is_some_and(|v| v >= 3.0) {
        return false;
    }
    if version != Some(2.0) {
        let old = [("enabled", true), ("unloadGpu", true), ("keepCpuPool", true), ("pauseInbox", false), ("reloadWhenDone", false)];
        if old.iter().all(|&(k, v)| light.get(k) == Some(&Value::Bool(v))) {
            for (k, v) in [("keepCpuPool", false), ("pauseInbox", true), ("reloadWhenDone", true)] {
                set(light, k, Value::Bool(v));
            }
        }
    }
    if light.get("chatOnCpu") == Some(&Value::Bool(true)) {
        set(light, "chatOnCpu", Value::Bool(false));
    }
    set(light, "v", Value::number(3.0));
    true
}

/// Once: a saved `cloudKinds` equal to the old default was never a choice.
fn cloud_kinds(config: &mut Value) -> bool {
    let Some(route) = get_mut(config, "autoRoute") else { return false };
    if route.get("cloudKindsReset") == Some(&Value::Bool(true)) {
        return false;
    }
    if route.get("cloudKinds") == Some(&Value::Arr(vec![Value::text("research")])) {
        set(route, "cloudKinds", Value::Arr(Vec::new()));
    }
    set(route, "cloudKindsReset", Value::Bool(true));
    true
}

/// `loadConfig` from the stored file on. `stored` is what the file holds with its secrets opened, or `None` for a new
/// install; `sealed` names the token slots (`remote:token`, `browserKey`) this run holds sealed and cannot open.
///
/// # Errors
/// A setting does not fit the schema; nothing may then be written.
pub fn load_settings(stored: Option<Value>, sealed: &[&str], token: &mut dyn FnMut(usize) -> String) -> Result<Loaded, String> {
    let found = stored.is_some();
    let mut stored = stored.unwrap_or_else(|| Value::Obj(Vec::new()));
    let kept = keep_installed_values(&mut stored, found, &kept_defaults());
    let mut config = check(&stored)?;
    let mut save = kept && found;
    save |= cloud_kinds(&mut config);
    let tailnet = config.get("privacy").and_then(|p| p.get("ownTailnet")).and_then(Value::as_str).and_then(parse_tailnet).unwrap_or_default();
    save |= relabel(&mut config, &tailnet);
    let safety = cpu_safety(&mut config);
    save |= game_mode(&mut config) || safety;
    if !filled(config.get("remote").and_then(|r| r.get("token"))) && !sealed.contains(&"remote:token") {
        if let Some(remote) = get_mut(&mut config, "remote") {
            set(remote, "token", Value::Str(token(24)));
            save = true;
        }
    }
    if !filled(config.get("browserKey")) && !sealed.contains(&"browserKey") {
        set(&mut config, "browserKey", Value::Str(token(12)));
        save = true;
    }
    Ok(Loaded { config, save, tailnet })
}
