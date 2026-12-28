//! `mcp-import.ts`: the MCP servers other apps on this computer already set up. Their files are only read; what is
//! imported starts turned off, and values of environment variables and headers are copied only when asked for. Nothing
//! calls it yet (CX1.3).

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use crate::js_coerce::as_parsed;
use crate::json::Value;
use crate::page_address::Address;

/// One app's config file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpSource {
    /// The app.
    pub app: String,
    /// Its file.
    pub file: PathBuf,
}

/// The online connector behind a bridge program (`npx -y mcp-remote <url>`).
#[derive(Debug, Clone, PartialEq)]
pub struct Bridge {
    /// The address.
    pub url: String,
    /// The literal headers it passes.
    pub headers: Vec<(String, String)>,
}

/// The address and headers of a bridge program, or `None` when it is not one.
pub fn remote_bridge(command: &str, args: &[String]) -> Option<Bridge> {
    let cut = command.len().checked_sub(4).filter(|at| command.is_char_boundary(*at) && [".cmd", ".exe"].iter().any(|e| command[*at..].eq_ignore_ascii_case(e)));
    let prog = command[..cut.unwrap_or(command.len())].rsplit(['\\', '/']).next().unwrap_or_default().to_lowercase();
    let rest: Vec<&str> = match prog.as_str() {
        "npx" | "pnpx" | "bunx" => args.iter().map(String::as_str).filter(|a| *a != "-y" && *a != "--yes").collect(),
        "mcp-remote" => std::iter::once("mcp-remote").chain(args.iter().map(String::as_str)).collect(),
        _ => Vec::new(),
    };
    let tag = rest.first()?.strip_prefix("mcp-remote")?;
    let tag_ok = |t: &str| !t.is_empty() && t.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.^~-".contains(&b));
    if !(tag.is_empty() || tag.strip_prefix('@').is_some_and(tag_ok)) {
        return None;
    }
    let url = *rest.get(1)?;
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return None;
    }
    if Address::read(url)?.path.trim_end_matches('/').ends_with("/sse") {
        return None;
    }
    let mut headers: Vec<(String, String)> = Vec::new();
    for pair in rest.get(2..).unwrap_or_default().windows(2) {
        if pair[0] != "--header" {
            continue;
        }
        let Some((name, value)) = pair[1].split_once(':') else { continue };
        let value = value.trim_start_matches(crate::agent_rules::js_space);
        if name.is_empty() || name.contains(crate::agent_rules::js_space) || value.contains(['\n', '\r', '\u{2028}', '\u{2029}']) || value.contains("${") {
            continue;
        }
        match headers.iter_mut().find(|(n, _)| n == name) {
            Some(h) => h.1 = value.to_string(),
            None => headers.push((name.to_string(), value.to_string())),
        }
    }
    Some(Bridge { url: url.to_string(), headers })
}

/// Where apps keep their MCP config; the files may not exist. `appdata` is `APPDATA` (an empty one counts as unset).
pub fn mcp_sources(home: &Path, appdata: Option<&Path>) -> Vec<McpSource> {
    let appdata = appdata.filter(|p| !p.as_os_str().is_empty()).map_or_else(|| home.join("AppData").join("Roaming"), Path::to_path_buf);
    let mac = home.join("Library").join("Application Support");
    let at = |app: &str, base: &Path, parts: &[&str]| McpSource { app: app.to_string(), file: parts.iter().fold(base.to_path_buf(), |p, part| p.join(part)) };
    let jan = ["Jan", "data", "extensions", "mcp", "servers.json"];
    vec![
        at("Claude Desktop", &appdata, &["Claude", "claude_desktop_config.json"]),
        at("Claude Desktop", &mac, &["Claude", "claude_desktop_config.json"]),
        at("Claude Code", home, &[".claude.json"]),
        at("Cursor", home, &[".cursor", "mcp.json"]),
        at("VS Code", &appdata, &["Code", "User", "mcp.json"]),
        at("VS Code", &mac, &["Code", "User", "mcp.json"]),
        at("Windsurf", home, &[".codeium", "windsurf", "mcp_config.json"]),
        at("Gemini CLI", home, &[".gemini", "settings.json"]),
        at("Jan", &appdata, &jan),
        at("Jan", &mac, &jan),
        at("Copilot CLI", home, &[".copilot", "mcp-config.json"]),
        at("Antigravity", home, &[".gemini", "antigravity", "mcp_config.json"]),
        at("Antigravity CLI", home, &[".gemini", "antigravity-cli", "mcp_config.json"]),
        at("LM Studio", home, &[".lmstudio", "mcp.json"]),
    ]
}

/// The Microsoft Store's Claude Desktop keeps its config inside its package folder. `local` is `LOCALAPPDATA`.
pub fn store_app_sources(home: &Path, local: Option<&Path>) -> Vec<McpSource> {
    let local = local.filter(|p| !p.as_os_str().is_empty()).map_or_else(|| home.join("AppData").join("Local"), Path::to_path_buf);
    let packages = local.join("Packages");
    let Ok(entries) = fs::read_dir(&packages) else { return Vec::new() };
    let mut names: Vec<String> = entries.filter_map(|e| e.ok()?.file_name().into_string().ok()).filter(|n| n.to_ascii_lowercase().starts_with("claude_")).collect();
    names.sort();
    let file = |n: String| McpSource { app: "Claude Desktop".into(), file: ["LocalCache", "Roaming", "Claude", "claude_desktop_config.json"].iter().fold(packages.join(n), |p, part| p.join(part)) };
    names.into_iter().map(file).collect()
}

/// The string members of an object.
fn record(v: Option<&Value>) -> Vec<(String, String)> {
    match v {
        Some(Value::Obj(members)) => members.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect(),
        _ => Vec::new(),
    }
}

fn strings(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Arr(items)) => items.iter().filter_map(|x| x.as_str().map(str::to_string)).collect(),
        _ => Vec::new(),
    }
}

const URL_KEYS: [&str; 3] = ["url", "serverUrl", "httpUrl"];

fn first_url(e: &Value) -> Option<&str> {
    URL_KEYS.iter().find_map(|k| e.get(k).and_then(Value::as_str))
}

/// The servers in one config file's JSON (`mcpServers`, or `servers` as VS Code has it): name and entry.
pub fn servers_in(json: &Value) -> Vec<(String, Value)> {
    let set = |k| json.get(k).filter(|v| **v != Value::Null);
    let Some(Value::Obj(map)) = set("mcpServers").or_else(|| set("servers")) else { return Vec::new() };
    let usable = |e: &Value| {
        let url = URL_KEYS.iter().find_map(|k| e.get(k).filter(|v| **v != Value::Null));
        e.get("command").and_then(Value::as_str).is_some() || url.and_then(Value::as_str).is_some()
    };
    map.iter().filter(|(name, e)| !name.is_empty() && usable(e)).cloned().collect()
}

fn keys(pairs: &[(String, String)]) -> Value {
    Value::Arr(pairs.iter().map(|(k, _)| Value::text(k)).collect())
}

fn pairs(all: Vec<(String, String)>) -> Value {
    Value::Obj(all.into_iter().map(|(k, v)| (k, Value::Str(v))).collect())
}

fn put(out: &mut Vec<(String, Value)>, key: &str, value: Value) {
    out.push((key.to_string(), value));
}

/// One found server as the page reads it: names of variables and headers, never their values.
fn describe(source: &McpSource, name: &str, e: &Value) -> Value {
    let command = e.get("command").and_then(Value::as_str);
    let args = strings(e.get("args"));
    let bridge = command.and_then(|c| remote_bridge(c, &args));
    let mut out = Vec::new();
    put(&mut out, "app", Value::text(&source.app));
    put(&mut out, "file", Value::text(source.file.to_string_lossy()));
    put(&mut out, "name", Value::text(name));
    put(&mut out, "transport", Value::text(if bridge.is_none() && command.is_some() { "stdio" } else { "http" }));
    match (&bridge, command) {
        (Some(b), _) => put(&mut out, "url", Value::text(&b.url)),
        (None, Some(command)) => {
            put(&mut out, "command", Value::text(command));
            put(&mut out, "args", Value::Arr(args.iter().map(Value::text).collect()));
        }
        (None, None) => {
            if let Some(url) = first_url(e).filter(|u| !u.is_empty()) {
                put(&mut out, "url", Value::text(url));
            }
        }
    }
    put(&mut out, "envNames", keys(&record(e.get("env"))));
    put(&mut out, "headerNames", keys(&bridge.as_ref().map_or_else(|| record(e.get("headers")), |b| b.headers.clone())));
    if bridge.is_some() {
        put(&mut out, "via", Value::text("mcp-remote"));
    }
    Value::Obj(out)
}

fn read_json(file: &Path) -> Option<Value> {
    Value::parse(&String::from_utf8_lossy(&fs::read(file).ok()?)).map(as_parsed)
}

/// What the files hold, per server. A file that is missing or not JSON is skipped.
pub fn find_mcp_servers(sources: &[McpSource]) -> Vec<Value> {
    let in_one = |s: &McpSource| read_json(&s.file).map_or_else(Vec::new, |json| servers_in(&json).iter().map(|(name, e)| describe(s, name, e)).collect());
    sources.iter().flat_map(in_one).collect()
}

/// `name.toLowerCase().replace(/[^a-z0-9]+/g, "-")`, one `-` cut from each end, 24 at most.
fn id_base(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let cut = out.strip_prefix('-').unwrap_or(&out);
    let cut: String = cut.strip_suffix('-').unwrap_or(cut).chars().take(24).collect();
    if cut.is_empty() { "server".to_string() } else { cut }
}

/// The KesherAI server for one found server, read again from its file and turned off; `None` when it is not there.
pub fn import_mcp_server(app: &str, name: &str, with_secrets: bool, taken: &HashSet<String>, sources: &[McpSource]) -> Option<Value> {
    for source in sources.iter().filter(|s| s.app == app) {
        let Some(json) = read_json(&source.file) else { continue };
        let Some((_, e)) = servers_in(&json).into_iter().find(|(n, _)| n == name) else { continue };
        let base = id_base(name);
        let mut id = base.clone();
        let mut i = 2;
        while taken.contains(&id) {
            id = format!("{base}-{i}");
            i += 1;
        }
        let command = e.get("command").and_then(Value::as_str);
        let args = strings(e.get("args"));
        let url = first_url(&e);
        let mut out = Vec::new();
        put(&mut out, "id", Value::Str(id));
        put(&mut out, "name", Value::Str(format!("{name} ({app})")));
        let secrets = |out: &mut Vec<(String, Value)>, key, all: Vec<(String, String)>| {
            if with_secrets && !all.is_empty() {
                put(out, key, pairs(all));
            }
        };
        if let Some(b) = command.and_then(|c| remote_bridge(c, &args)) {
            put(&mut out, "transport", Value::text("http"));
            put(&mut out, "url", Value::Str(b.url));
            secrets(&mut out, "headers", b.headers);
        } else if let Some(command) = command {
            put(&mut out, "transport", Value::text("stdio"));
            put(&mut out, "command", Value::text(command));
            put(&mut out, "args", Value::Arr(args.iter().map(Value::text).collect()));
            secrets(&mut out, "env", record(e.get("env")));
        } else {
            let url = url.filter(|u| {
                let u = u.to_ascii_lowercase();
                u.starts_with("http://") || u.starts_with("https://")
            })?;
            put(&mut out, "transport", Value::text("http"));
            put(&mut out, "url", Value::text(url));
            secrets(&mut out, "headers", record(e.get("headers")));
        }
        put(&mut out, "enabled", Value::Bool(false));
        return Some(Value::Obj(out));
    }
    None
}
