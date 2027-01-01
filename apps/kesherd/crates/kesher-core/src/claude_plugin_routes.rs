//! `/api/claude-plugins…` (routes/extensions.ts). Everyone with access may look and may record a skipped version;
//! installing and changing are for this computer. A library: nothing here is mounted. The sandbox and auto-update
//! settings are answered elsewhere.

use crate::claude_plugin_store_2::ClaudePluginStore;
use crate::json::Value;
use crate::mcp::Caller;
use crate::providers::local::percent_decode;

const LOCAL_ONLY: &str = "Install and change extensions and plugins from the computer that runs KesherAI.";

/// What the TypeScript does not answer with its own 400: its server's 500.
const NOT_OWN: [&str; 2] = ["The marketplace file is not valid JSON.", "The secret cannot be saved safely on this computer."];

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn error(status: u16, text: &str) -> (u16, Value) {
    (status, object(vec![("error", Value::text(text))]))
}

fn crashed(message: &str) -> (u16, Value) {
    (500, object(vec![("statusCode", Value::parse("500").unwrap_or(Value::Null)), ("error", Value::text("Internal Server Error")), ("message", Value::text(message))]))
}

fn ok() -> Value {
    object(vec![("ok", Value::Bool(true))])
}

/// `guarded`: the store's refusals are a 400 with their text.
fn guarded(result: Result<Value, String>) -> (u16, Value) {
    match result {
        Ok(value) => (200, value),
        Err(e) if NOT_OWN.contains(&e.as_str()) => crashed(&e),
        Err(e) => error(400, &e),
    }
}

/// For changes whose only refusal is an unknown plugin; anything else is a failure to save or to update the servers.
fn changed(result: Result<(), String>) -> (u16, Value) {
    match result {
        Ok(()) => (200, ok()),
        Err(e) if e == "No such plugin." => error(400, &e),
        Err(e) => crashed(&e),
    }
}

/// `String(value ?? "")`, for a member of a request's body.
fn coerced(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Arr(a)) => a.iter().map(|v| coerced(Some(v))).collect::<Vec<_>>().join(","),
        Some(Value::Obj(_)) => "[object Object]".into(),
        Some(other) => other.write(),
    }
}

/// JavaScript's truthiness.
fn truthy(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(false) => false,
        Value::Str(s) => !s.is_empty(),
        v @ Value::Num(_) => v.as_f64().is_some_and(|n| n != 0.0),
        _ => true,
    }
}

fn install(store: &mut ClaudePluginStore, body: &Value) -> (u16, Value) {
    let filled = |key: &str| body.get(key).and_then(Value::as_str).filter(|s| !kesher_base::js::trim(s).is_empty());
    let result = if let Some(git) = filled("git") {
        let opts = match body.get("ref").filter(|r| truthy(r)) {
            Some(r) => {
                let units: Vec<u16> = coerced(Some(r)).encode_utf16().take(100).collect();
                object(vec![("ref", Value::Str(String::from_utf16_lossy(&units)))])
            }
            None => object(Vec::new()),
        };
        store.install_git(git, &opts)
    } else if let Some(folder) = filled("folder") {
        store.install_folder(kesher_base::js::trim(folder))
    } else {
        Err("Give a folder on this computer, or a git address.".into())
    };
    guarded(result.map(|plugin| object(vec![("plugin", plugin)])))
}

fn hooks(store: &mut ClaudePluginStore, name: &str, body: &Value) -> (u16, Value) {
    if body.get("approve") == Some(&Value::Bool(false)) {
        return changed(store.revoke_hooks(name).and_then(|()| store.revoke_mcp(name)));
    }
    let mut result = Ok(());
    if let Some(hash) = body.get("hash").and_then(Value::as_str) {
        result = store.approve_hooks(name, hash);
    }
    if let Some(hash) = body.get("mcpHash").and_then(Value::as_str) {
        result = result.and_then(|()| store.approve_mcp(name, hash));
    }
    guarded(result.map(|()| ok()))
}

fn skip(store: &mut ClaudePluginStore, name: &str, body: &Value) -> (u16, Value) {
    let version = match body.get("version") {
        Some(Value::Null) => None,
        Some(Value::Str(v)) if !v.is_empty() && v.encode_utf16().count() <= 100 => Some(v.as_str()),
        _ => return error(400, "version must be a text or null."),
    };
    changed(store.set_skipped(name, version))
}

/// Answers a route of this module, or `None` for one it does not serve (`sandbox`, `auto-update` and its `run`).
/// `target` is the path with its query. The caller has already passed the server's access checks.
pub fn handle(store: &mut ClaudePluginStore, caller: Caller, method: &str, target: &str, body: &Value) -> Option<(u16, Value)> {
    let path = target.split_once('?').map_or(target, |x| x.0);
    let parts: Vec<&str> = path.strip_prefix("/api/claude-plugins")?.split('/').collect();
    // The empty first part is what precedes the slash; `/api/claude-pluginsX` is another path.
    let parts = parts.strip_prefix(&[""])?;
    if parts.iter().any(|p| p.is_empty()) {
        return None;
    }
    // Which route this is, and the name in it; the caller check comes before anything else.
    let (route, name) = match (method, parts) {
        ("GET", []) => ("list", ""),
        ("POST", ["install"]) => ("install", ""),
        ("POST", ["auto-update", "run"]) => return None,
        ("POST", ["marketplaces"]) => ("add", ""),
        ("POST", ["marketplaces", name, "refresh"]) => ("refresh", *name),
        ("POST", ["marketplaces", name, "install"]) => ("from", *name),
        ("DELETE", ["marketplaces", name]) => ("remove", *name),
        ("POST", [name, action @ ("network" | "enable" | "hooks" | "pin" | "skip" | "update")]) => (*action, *name),
        ("PUT", [name, "config"]) => ("config", *name),
        ("DELETE", [name]) => ("uninstall", *name),
        _ => return None,
    };
    if !matches!(route, "list" | "skip") && !caller.local {
        return Some(error(403, LOCAL_ONLY));
    }
    let name = percent_decode(name);
    let name = name.as_str();
    let member = |key: &str| body.get(key);
    let off = |key: &str| member(key) == Some(&Value::Bool(false));
    let wrapped = |key: &'static str| move |v: Value| object(vec![(key, v)]);
    Some(match route {
        "list" => (200, object(vec![("plugins", Value::Arr(store.list())), ("marketplaces", Value::Arr(store.marketplaces()))])),
        "install" => install(store, body),
        "network" => match member("network") {
            Some(Value::Bool(on)) => changed(store.set_network(name, *on)),
            _ => error(400, "network: true or false."),
        },
        "enable" => changed(store.set_enabled(name, !off("enabled"))),
        "hooks" => hooks(store, name, body),
        "config" => {
            let values = member("values").filter(|v| **v != Value::Null).cloned().unwrap_or(Value::Obj(Vec::new()));
            guarded(store.configure(name, &values))
        }
        "pin" => changed(store.set_pinned(name, !off("pinned"))),
        "skip" => skip(store, name, body),
        "update" => guarded(store.update(name).map(|p| wrapped("plugin")(p.unwrap_or(Value::Null)))),
        "uninstall" => changed(store.uninstall(name)),
        "add" => guarded(store.add_marketplace(&coerced(member("source"))).map(wrapped("marketplace"))),
        "refresh" => guarded(store.refresh_marketplace(name).map(wrapped("marketplace"))),
        "from" => guarded(store.install_from_marketplace(name, &coerced(member("plugin"))).map(wrapped("plugin"))),
        // Not `guarded` in the TypeScript: any failure is the server's.
        "remove" => match store.remove_marketplace(name) {
            Ok(()) => (200, ok()),
            Err(e) => crashed(&e),
        },
        _ => return None,
    })
}
