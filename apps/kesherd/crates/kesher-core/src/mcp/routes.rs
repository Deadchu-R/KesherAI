//! `/api/mcp…` (routes/mcp.ts). Adding or changing a server is for this computer; the owner's paired phone may only add
//! a new online one.

use super::{for_app, refused, Error, Manager};
use crate::json::Value;
use crate::mcp_import::{find_mcp_servers, import_mcp_server, remote_bridge, McpSource};

const LOCAL_ONLY: &str = "Change MCP servers from the computer that runs KesherAI.";

/// Who asks.
#[derive(Debug, Clone, Copy, Default)]
pub struct Caller {
    /// From the computer that runs KesherAI (`isLocalRequest`).
    pub local: bool,
    /// One of the owner's paired devices.
    pub paired: bool,
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn error(status: u16, text: impl Into<String>) -> (u16, Value) {
    (status, object(vec![("error", Value::Str(text.into()))]))
}

fn answer<T>(status: u16, result: Result<T, Error>, ok: impl FnOnce(T) -> Value) -> (u16, Value) {
    match result {
        Ok(value) => (200, ok(value)),
        Err(e) => error(status, e.to_string()),
    }
}

/// JavaScript's truthiness, for members of a request's body.
fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(v @ Value::Num(_)) => v.as_f64().is_some_and(|n| n != 0.0),
        _ => true,
    }
}

/// Servers of a pasted Claude Desktop or Cursor config.
fn import_pasted(manager: &Manager, json: &str) -> Result<Vec<String>, Error> {
    let parsed = Value::parse(json).ok_or_else(|| refused("That is not valid JSON."))?;
    let entries = match parsed.get("mcpServers").or_else(|| parsed.get("servers")) {
        Some(Value::Obj(entries)) if !entries.is_empty() => entries,
        _ => return Err(refused("No servers found. Paste a config with \"mcpServers\".")),
    };
    let mut added = Vec::new();
    for (name, v) in entries {
        let mut id = String::new();
        for c in name.to_lowercase().chars() {
            if c.is_ascii_lowercase() || c.is_ascii_digit() {
                id.push(c);
            } else if !id.ends_with('-') {
                id.push('-');
            }
        }
        let mut id: String = id.trim_matches('-').chars().take(30).collect();
        if id.is_empty() {
            id = format!("server-{}", added.len() + 1);
        }
        let args: Vec<String> = match v.get("args") {
            Some(Value::Arr(a)) => a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect(),
            _ => Vec::new(),
        };
        let command = v.get("command").and_then(Value::as_str);
        let bridge = command.filter(|_| v.get("args").is_some()).and_then(|c| remote_bridge(c, &args));
        let url = bridge.as_ref().map(|b| b.url.clone()).or_else(|| v.get("url").or_else(|| v.get("serverUrl")).and_then(Value::as_str).map(str::to_string)).filter(|u| !u.is_empty());
        let mut config = vec![("id", Value::Str(id.clone())), ("name", Value::text(name.as_str())), ("enabled", Value::Bool(true))];
        let member = |key: &str| v.get(key).cloned().unwrap_or(Value::Obj(Vec::new()));
        match url {
            Some(url) => {
                let headers = bridge.map(|b| Value::Obj(b.headers.into_iter().map(|(k, v)| (k, Value::Str(v))).collect()));
                config.extend([("transport", Value::text("http")), ("url", Value::Str(url)), ("headers", headers.unwrap_or_else(|| member("headers")))]);
            }
            None => config.extend([("transport", Value::text("stdio")), ("command", Value::text(command.unwrap_or(""))), ("args", Value::Arr(args.into_iter().map(Value::Str).collect())), ("env", member("env"))]),
        }
        manager.upsert(&object(config))?;
        added.push(id);
    }
    Ok(added)
}

/// A decoded query parameter.
fn query_param(query: &str, name: &str) -> String {
    let raw = query.split('&').find_map(|p| p.split_once('=').filter(|(k, _)| *k == name)).map_or("", |(_, v)| v).as_bytes();
    let mut out = Vec::new();
    let mut at = 0;
    while at < raw.len() {
        let hex = |b: u8| (b as char).to_digit(16);
        match (raw[at], raw.get(at + 1).copied().and_then(hex), raw.get(at + 2).copied().and_then(hex)) {
            (b'%', Some(h), Some(l)) => {
                out.push((h * 16 + l) as u8);
                at += 3;
                continue;
            }
            (b'+', ..) => out.push(b' '),
            (b, ..) => out.push(b),
        }
        at += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `^[a-z]+://(\*\.)?[\w-]+(\.[\w-]+)*(:\d{1,5})?$` with `https` (or `wss` where `live`).
fn origin(text: &str, live: bool) -> bool {
    let Some(rest) = text.strip_prefix("https://").or_else(|| text.strip_prefix("wss://").filter(|_| live)) else { return false };
    let rest = rest.strip_prefix("*.").unwrap_or(rest);
    let (host, port) = rest.split_once(':').map_or((rest, None), |(h, p)| (h, Some(p)));
    port.is_none_or(|p| (1..=5).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()))
        && host.split('.').all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
}

/// A server's view with what it may load: only https origins (wss too for connecting); the rest stays blocked.
fn view(manager: &Manager, id: &str, uri: &str) -> (u16, Value) {
    let rest = uri.strip_prefix("ui://").unwrap_or("");
    if rest.is_empty() || rest.encode_utf16().count() > 500 || rest.chars().any(|c| c.is_whitespace() || c == '\u{feff}') {
        return error(400, "Not a ui:// view.");
    }
    let found = match manager.read_resource(id, uri) {
        Ok(Some(found)) => found,
        Ok(None) => return error(404, "The server has no such view."),
        Err(e) => return error(502, e.to_string()),
    };
    let html = found.get("text").and_then(Value::as_str).unwrap_or("");
    if html.encode_utf16().count() > 8 * 1024 * 1024 {
        return error(413, "The view is larger than 8 MB.");
    }
    let ui = found.get("meta").and_then(|m| m.get("ui"));
    let list = |key: &str, live: bool| match ui.and_then(|u| u.get("csp")).and_then(|c| c.get(key)) {
        Some(Value::Arr(all)) => Value::Arr(all.iter().filter(|d| d.as_str().is_some_and(|d| origin(d, live))).take(20).cloned().collect()),
        _ => Value::Arr(Vec::new()),
    };
    let csp = object(vec![("connect", list("connectDomains", true)), ("resource", list("resourceDomains", false)), ("frame", list("frameDomains", false))]);
    let border = ui.and_then(|u| u.get("prefersBorder")) != Some(&Value::Bool(false));
    let tools = Value::Arr(manager.app_tool_names(id).into_iter().map(Value::Str).collect());
    (200, object(vec![("html", Value::text(html)), ("csp", csp), ("prefersBorder", Value::Bool(border)), ("tools", tools)]))
}

fn app_call(manager: &Manager, id: &str, body: &Value) -> (u16, Value) {
    let name = body.get("name").and_then(Value::as_str).unwrap_or("");
    let Some(tool) = manager.tool_of(id, name) else { return error(404, "This app's server has no such tool.") };
    if !for_app(&tool) {
        return error(403, "This tool is not offered to the app.");
    }
    if !super::tools::read_only(&tool) && body.get("confirmed") != Some(&Value::Bool(true)) {
        let title = tool.get("annotations").and_then(|a| a.get("title")).and_then(Value::as_str).unwrap_or(name);
        return (409, object(vec![("error", Value::text("needs-confirm")), ("title", Value::text(title))]));
    }
    let arguments = body.get("arguments").filter(|a| **a != Value::Null).cloned().unwrap_or(Value::Obj(Vec::new()));
    answer(502, manager.call(id, name, arguments, None), |result| result)
}

/// Answers a route of this module, or `None` for one it does not serve (sign-in from this
/// computer, sign-out, the runtimes' status and installs). `target` is the path with its query; `sources` are the other
/// apps' config files ([`crate::mcp_import::mcp_sources`]).
pub fn handle(manager: &Manager, caller: Caller, method: &str, target: &str, body: &Value, sources: &[McpSource]) -> Option<(u16, Value)> {
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let parts: Vec<&str> = path.strip_prefix("/api/")?.split('/').collect();
    let forbidden = || error(403, LOCAL_ONLY);
    Some(match (method, parts.as_slice()) {
        ("GET", ["mcp"]) => (200, super::catalog::get(manager, &|_| super::catalog::SignedIn::default())),
        ("PUT", ["mcp", "servers"]) => {
            let online = caller.paired && body.get("transport").and_then(Value::as_str) == Some("http") && !truthy(body.get("command")) && !truthy(body.get("managed"));
            let taken = body.get("id").and_then(Value::as_str).is_some_and(|id| manager.has(id));
            if !caller.local && (!online || taken) {
                return Some(forbidden());
            }
            let saved = manager.upsert(body);
            answer(400, saved, |server| server)
        }
        ("POST", ["mcp", "import"]) if caller.local => {
            let json = body.get("json").and_then(Value::as_str).unwrap_or("");
            answer(400, import_pasted(manager, json), |added| object(vec![("added", Value::Arr(added.into_iter().map(Value::Str).collect()))]))
        }
        ("GET", ["mcp", "found"]) if caller.local => {
            let mine = manager.saved();
            let list = |v: &Value| v.get("args").map_or_else(|| "[]".to_string(), Value::write);
            let found = find_mcp_servers(sources).into_iter().map(|f| {
                let have = mine.iter().any(|m| if truthy(f.get("url")) { m.get("url") == f.get("url") } else { m.get("command") == f.get("command") && list(m) == list(&f) });
                let mut members = match f {
                    Value::Obj(members) => members,
                    _ => Vec::new(),
                };
                members.retain(|(k, _)| k != "file");
                members.push(("have".to_string(), Value::Bool(have)));
                Value::Obj(members)
            });
            (200, object(vec![("found", Value::Arr(found.collect()))]))
        }
        ("POST", ["mcp", "found", "import"]) if caller.local => {
            let items = match body.get("items") {
                Some(Value::Arr(items)) => items.as_slice(),
                _ => &[],
            };
            let mut added = Vec::new();
            for item in items.iter().take(50) {
                let taken = manager.saved().iter().filter_map(|s| s.get("id").and_then(Value::as_str).map(str::to_string)).collect();
                let get = |key: &str| item.get(key).and_then(Value::as_str).unwrap_or("");
                let Some(config) = import_mcp_server(get("app"), get("name"), item.get("withSecrets") == Some(&Value::Bool(true)), &taken, sources) else { continue };
                match manager.upsert(&config) {
                    Ok(saved) => added.extend(saved.get("name").cloned()),
                    Err(e) => return Some(error(500, e.to_string())),
                }
            }
            (200, object(vec![("added", Value::Arr(added))]))
        }
        ("DELETE", ["mcp", "servers", id]) if caller.local => answer(500, manager.remove(id), |()| object(vec![("ok", Value::Bool(true))])),
        ("POST", ["mcp", "servers", id, "approve-tools"]) if caller.local => {
            let reviewed = body.get("sha256").and_then(Value::as_str).unwrap_or("");
            answer(400, manager.approve_tools(id, reviewed), |status| status.json(id))
        }
        ("POST", ["mcp", "import"] | ["mcp", "found", "import"] | ["mcp", "servers", _, "approve-tools"] | ["runtimes", _, "install"]) | ("GET", ["mcp", "found"]) | ("DELETE", ["mcp", "servers", _]) if !caller.local => forbidden(),
        ("POST", ["mcp", "servers", id, "reconnect"]) => {
            let _ = manager.connect(id);
            (200, manager.status(id).json(id))
        }
        ("GET", ["mcp", "servers", id, "ui"]) => view(manager, id, &query_param(query, "uri")),
        ("POST", ["mcp", "servers", id, "app-call"]) => app_call(manager, id, body),
        // The phone may ask only for the page to open in the PC's browser, which the owner of this call checks.
        ("POST", ["mcp", "servers", _, "sign-in"]) if !caller.local && body.get("where").and_then(Value::as_str) != Some("pc-browser") => {
            error(403, "Sign in from the computer that runs KesherAI, or open the PC's browser from the phone.")
        }
        ("POST", ["runtimes", tool, "install"]) if !matches!(*tool, "node" | "uv") => error(400, "node or uv"),
        _ => return None,
    })
}
