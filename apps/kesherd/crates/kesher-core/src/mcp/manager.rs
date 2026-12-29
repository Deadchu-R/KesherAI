//! The configured servers, their connections, the approved tool lists and the calls (`McpManager` in mcp.ts).
//!
//! Every call blocks. One lock guards the state and is not held while the network is read; a connection made for a
//! server that was changed or removed meanwhile is dropped (`generation`), and a call checks off, pin and tool under
//! the same lock that hands it the connection.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use super::http::{self, Http, UNREACHABLE};
use super::stdio::{self, Busy, Events, Program, ProgramHost};
use super::{refused, tools, Error};
use crate::json::Value;
use crate::mcp_pin::{check_pin, make_pin, tools_sha256, McpPin, PinCheck};
use crate::net::url::Url;
use crate::store::chats::write_atomic;

/// Why a call to a server whose tool list changed is refused.
pub const PIN_CHANGED_TEXT: &str = "This connector's tools changed since you approved them. Review and approve them again in Settings › Connectors before they can run.";
/// Why a call to a turned-off server is refused.
pub const TURNED_OFF_TEXT: &str = "This connector is turned off. Turn it on in Settings › Connectors.";
const TOOL_OFF_TEXT: &str = "This tool is turned off for this connector. Turn it on in Settings › Connectors.";
/// What a masked secret is sent back as.
const MASK: &str = "••••";

/// The sign-ins, which are not ported (CX3.2): the default has none and keeps no secret.
pub trait SignIns: Send + Sync {
    /// The saved access token for this server, only if it was issued for this address.
    fn token(&self, _id: &str, _url: &str) -> Option<String> {
        None
    }
    /// Renews the token a 401 came with; true when a new one is there.
    fn refresh(&self, _id: &str, _stale: &str) -> bool {
        false
    }
    /// The GitHub token of "Connect with GitHub" (asked only for GitHub's own server).
    fn github_token(&self) -> Option<String> {
        None
    }
    /// The server was removed or now points elsewhere: its sign-in must not be used again.
    fn forget(&self, _id: &str) {}
    /// Seals the client secret the user typed (`Some("")` removes it; `None` removes it with the client id).
    ///
    /// # Errors
    /// When a secret was typed and cannot be kept.
    fn client_secret(&self, _id: &str, secret: Option<&str>) -> Result<(), String> {
        match secret {
            Some(s) if !s.is_empty() && s != MASK => Err("Client secrets cannot be saved yet.".into()),
            _ => Ok(()),
        }
    }
}

/// No sign-ins at all.
impl SignIns for () {}

/// How a server is doing.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum State {
    /// Turned off.
    Off,
    /// Not connected yet, or connecting.
    Connecting,
    /// Connected.
    Ready,
    /// The service wants a sign-in.
    NeedsSignIn,
    /// It could not connect.
    Error,
}

/// The tool list differs from the approved one.
#[derive(Debug, Clone, PartialEq)]
pub struct PinChanged {
    /// Names not in the pin.
    pub added: Vec<String>,
    /// Pinned names now gone.
    pub removed: Vec<String>,
    /// When the pinned list was approved (ms).
    pub approved_at: f64,
    /// The SHA-256 of the list as it is now: what the owner looks at, and approves by.
    pub sha256: String,
}

/// A server's status.
#[derive(Debug, Clone, PartialEq)]
pub struct Status {
    /// How it is doing.
    pub state: State,
    /// Why it is in error.
    pub error: Option<String>,
    /// The tools as the service listed them.
    pub tools: Vec<Value>,
    /// The service's name and version.
    pub server: Option<String>,
    /// The scopes a call needed beyond the sign-in's.
    pub needs_scope: Option<String>,
    /// Set while the tools are blocked until approved again.
    pub pin_changed: Option<PinChanged>,
    /// A packaged server that is stopped until its next call; its tools stay listed.
    pub asleep: bool,
    /// The list holds text that cannot be hashed.
    unhashable: bool,
}

impl Status {
    fn new(state: State) -> Status {
        Status { state, error: None, tools: Vec::new(), server: None, needs_scope: None, pin_changed: None, asleep: false, unhashable: false }
    }

    /// As the routes send it.
    pub fn json(&self, id: &str) -> Value {
        let state = match self.state {
            State::Off => "off",
            State::Connecting => "connecting",
            State::Ready => "ready",
            State::NeedsSignIn => "needs-sign-in",
            State::Error => "error",
        };
        let mut out = vec![("id".to_string(), Value::text(id)), ("state".to_string(), Value::text(state))];
        let mut add = |key: &str, value: Value| out.push((key.to_string(), value));
        if let Some(error) = &self.error {
            add("error", Value::text(error.as_str()));
        }
        add("tools", Value::Arr(self.tools.clone()));
        if let Some(server) = &self.server {
            add("server", Value::text(server.as_str()));
        }
        if let Some(scope) = &self.needs_scope {
            add("needsScope", Value::text(scope.as_str()));
        }
        if self.asleep {
            add("asleep", Value::Bool(true));
        }
        if let Some(p) = &self.pin_changed {
            let names = |list: &[String]| Value::Arr(list.iter().map(Value::text).collect());
            add("pinChanged", Value::Obj(vec![("added".into(), names(&p.added)), ("removed".into(), names(&p.removed)), ("approvedAt".into(), Value::number(p.approved_at)), ("sha256".into(), Value::text(p.sha256.as_str()))]));
        }
        Value::Obj(out)
    }
}

/// A tool the model may be given.
pub(super) struct Offered {
    pub server: String,
    pub server_name: String,
    pub tool: Value,
}

/// A server that is being spoken to.
#[derive(Clone)]
enum Connection {
    Online(Arc<Http>),
    Program(Arc<Program>),
}

impl Connection {
    fn request(&self, method: &str, params: Value, stop: Option<&AtomicBool>) -> Result<(Value, bool), Error> {
        match self {
            Connection::Online(c) => c.request(method, params, stop),
            Connection::Program(c) => c.request(method, params, stop),
        }
    }

    fn notify(&self, method: &str) {
        match self {
            Connection::Online(c) => c.notify(method),
            Connection::Program(c) => c.notify(method),
        }
    }

    fn close(&self) {
        match self {
            Connection::Online(c) => http::close(c),
            Connection::Program(c) => c.close(),
        }
    }
}

struct Live {
    generation: u64,
    connection: Option<Connection>,
    status: Status,
}

struct Inner {
    /// As saved in `mcp.json` (members this does not know are kept).
    servers: Vec<Value>,
    live: HashMap<String, Live>,
    pins: Vec<(String, McpPin)>,
    generation: u64,
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn enabled(server: &Value) -> bool {
    !matches!(server.get("enabled"), None | Some(Value::Bool(false) | Value::Null))
}

fn tool_off(server: &Value, tool: &str) -> bool {
    matches!(server.get("disabledTools"), Some(Value::Arr(off)) if off.iter().any(|t| t.as_str() == Some(tool)))
}

fn pairs(value: Option<&Value>) -> Vec<(String, String)> {
    match value {
        Some(Value::Obj(members)) => members.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect(),
        _ => Vec::new(),
    }
}

impl Inner {
    fn server(&self, id: &str) -> Option<&Value> {
        self.servers.iter().find(|s| text(s, "id") == Some(id))
    }

    fn pin(&self, id: &str) -> Option<&McpPin> {
        self.pins.iter().find(|(i, _)| i == id).map(|(_, p)| p)
    }

    fn drop_pin(&mut self, id: &str) {
        self.pins.retain(|(i, _)| i != id);
    }

    fn set_pin(&mut self, id: &str, pin: McpPin) {
        match self.pins.iter_mut().find(|(i, _)| i == id) {
            Some(slot) => slot.1 = pin,
            None => self.pins.push((id.to_string(), pin)),
        }
    }

    fn status(&self, id: &str) -> Status {
        self.live.get(id).map_or_else(|| Status::new(if self.server(id).is_some_and(enabled) { State::Connecting } else { State::Off }), |l| l.status.clone())
    }

    fn disconnect(&mut self, id: &str) {
        if let Some(c) = self.live.remove(id).and_then(|l| l.connection) {
            c.close();
        }
    }

    /// The live entry of this connection attempt, while it is still the server's.
    fn live_of(&mut self, id: &str, generation: u64) -> Option<&mut Live> {
        self.live.get_mut(id).filter(|l| l.generation == generation)
    }
}

/// Whether a server starts only when a tool of it is first called, and stops again when idle (`isLazy`).
fn lazy(server: &Value) -> bool {
    text(server, "transport") == Some("stdio") && (matches!(server.get("managed"), Some(Value::Obj(_))) || text(server, "preset") == Some("unity"))
}

/// Starts a program server; `inner` is told when it ends or has been idle.
fn start_program(host: &Arc<dyn ProgramHost>, inner: &Arc<Mutex<Inner>>, id: &str, generation: u64, server: &Value) -> Result<Connection, Error> {
    let start = stdio::plan(host.as_ref(), server)?;
    let timing = host.timing();
    let (weak, id_of) = (Arc::downgrade(inner), id.to_string());
    let ended = move |why: String| {
        let Some(inner) = weak.upgrade() else { return };
        let mut inner = inner.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(live) = inner.live_of(&id_of, generation).filter(|l| l.status.state == State::Ready && !l.status.asleep) {
            live.connection = None;
            live.status = Status { error: Some(why), ..Status::new(State::Error) };
        }
    };
    let idle = lazy(server).then(|| {
        let (weak, id_of, after) = (Arc::downgrade(inner), id.to_string(), timing.idle);
        let stop = move || {
            let Some(inner) = weak.upgrade() else { return };
            let mut inner = inner.lock().unwrap_or_else(PoisonError::into_inner);
            let Some(live) = inner.live_of(&id_of, generation).filter(|l| l.status.state == State::Ready && !l.status.asleep) else { return };
            if let Some(Connection::Program(program)) = &live.connection {
                // Checked under the lock every call takes to get the connection.
                if program.idle_for(after) {
                    program.close();
                    live.connection = None;
                    live.status.asleep = true;
                }
            }
        };
        (after, Box::new(stop) as Box<dyn Fn() + Send>)
    });
    let server = server.clone();
    let events = Events { help: Box::new(move |error| preset_help(&server, error)), ended: Box::new(ended), idle };
    Ok(Connection::Program(Arc::new(Program::start(&start, timing, events)?)))
}

/// Runs the configured servers: online ones, and programs where a [`ProgramHost`] is given.
pub struct Manager {
    file: PathBuf,
    sign_ins: Arc<dyn SignIns>,
    programs: Option<Arc<dyn ProgramHost>>,
    inner: Arc<Mutex<Inner>>,
    /// One connection attempt at a time per server.
    connecting: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

/// The pins of `mcp-pins.json`. A file or an entry that is there and cannot be read gives a pin nothing matches, so
/// those servers stay blocked until approved.
fn read_pins(file: &Path, servers: &[Value]) -> Vec<(String, McpPin)> {
    let broken = || McpPin { sha256: String::new(), at: 0.0, tools: Vec::new() };
    let bytes = match std::fs::read(file) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Vec::new(),
        Err(_) => Vec::new(),
    };
    let Some(Value::Obj(members)) = Value::parse(&String::from_utf8_lossy(&bytes)) else {
        return servers.iter().filter_map(|s| Some((text(s, "id")?.to_string(), broken()))).collect();
    };
    members
        .iter()
        .map(|(id, p)| {
            let read = || {
                let Some(Value::Arr(tools)) = p.get("tools") else { return None };
                let tools = tools.iter().filter_map(|t| t.as_str().map(str::to_string)).collect();
                Some(McpPin { sha256: text(p, "sha256")?.to_string(), at: p.get("at")?.as_f64()?, tools })
            };
            (id.clone(), read().unwrap_or_else(broken))
        })
        .collect()
}

/// The origin an online server's sign-in and keys belong to (empty for a program; an address that cannot be read is
/// its own).
fn origin(server: &Value) -> String {
    if text(server, "transport") != Some("http") {
        return String::new();
    }
    let url = text(server, "url").unwrap_or("").trim();
    Url::parse(url).map_or_else(|| url.to_string(), |u| format!("{}//{}:{:?}", u.protocol, u.host, u.port))
}

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
}

/// The usual reason a game-engine server is not answering.
fn preset_help(server: &Value, error: &str) -> Option<String> {
    let lower = error.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| lower.contains(w));
    match text(server, "preset") {
        Some("unreal") if has(&["fetch failed", "econnrefused", "could not reach"]) => Some("Unreal is not answering on 127.0.0.1:8000. Open your project in Unreal Engine 5.8 or newer, enable the Unreal MCP plugin and All Toolsets (Edit → Plugins), and turn on Auto Start Server (Editor Preferences → General → Model Context Protocol). Then press Reconnect.".into()),
        Some("unreal") if has(&["unknown tool", "method not found", "-32601", "-32602"]) || lower.find("tool").is_some_and(|at| lower[at..].contains("not found")) => Some("The Unreal MCP tool you called is not available on this editor version. Experimental tools change between Unreal releases: run list_toolsets then describe_toolset on the toolset you need to see what this version offers, and use the exact names it returns.".into()),
        Some("unity-mcp") if has(&["unity", "connect", "refused", "bridge"]) && !has(&["not recognized as an internal", "enoent", "command not found"]) => Some("MCP for Unity is not reaching the editor. Open your project in Unity with the MCP for Unity package installed (Window → MCP for Unity shows it connected), then press Reconnect.".into()),
        _ => None,
    }
}

/// `old`'s value for a masked one, with names trimmed and empty names dropped.
fn kept(next: Option<&Value>, old: Option<&Value>) -> Value {
    let old = pairs(old);
    let previous = |name: &str| old.iter().find(|(k, _)| k == name).map_or(String::new(), |(_, v)| v.clone());
    let out = pairs(next).into_iter().filter(|(k, _)| !k.trim().is_empty()).map(|(k, v)| {
        let value = if v == MASK { previous(&k) } else { v };
        (k.trim().to_string(), Value::Str(value))
    });
    Value::Obj(out.collect())
}

fn id_allowed(id: &str) -> bool {
    let ok = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    (1..=31).contains(&id.len()) && id.bytes().next().is_some_and(ok) && id.bytes().all(|b| ok(b) || b == b'-')
}

impl Manager {
    /// Loads `mcp.json` and `mcp-pins.json` from a folder. Nothing is connected until asked.
    pub fn open(folder: &Path, sign_ins: Arc<dyn SignIns>) -> Manager {
        let file = folder.join("mcp.json");
        let saved = std::fs::read(&file).ok().and_then(|b| Value::parse(&String::from_utf8_lossy(&b)));
        let servers = match saved.as_ref().and_then(|s| s.get("servers")) {
            Some(Value::Arr(servers)) => servers.clone(),
            _ => Vec::new(),
        };
        let pins = read_pins(&folder.join("mcp-pins.json"), &servers);
        let inner = Arc::new(Mutex::new(Inner { servers, live: HashMap::new(), pins, generation: 0 }));
        Manager { file, sign_ins, programs: None, inner, connecting: Mutex::new(HashMap::new()) }
    }

    /// Lets program servers be started. Without this they are refused.
    #[must_use]
    pub fn with_programs(mut self, host: Arc<dyn ProgramHost>) -> Manager {
        self.programs = Some(host);
        self
    }

    fn inner(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn write(&self, name: &str, body: &str) -> std::io::Result<()> {
        let folder = self.file.parent().unwrap_or(Path::new("."));
        std::fs::create_dir_all(folder)?;
        write_atomic(&folder.join(name), body.as_bytes())
    }

    /// Saves the pins (best effort, as the TypeScript).
    fn save_pins(&self, inner: &Inner) {
        let pins = inner.pins.iter().map(|(id, p)| {
            let tools = Value::Arr(p.tools.iter().map(Value::text).collect());
            (id.clone(), Value::Obj(vec![("sha256".into(), Value::text(p.sha256.as_str())), ("at".into(), Value::number(p.at)), ("tools".into(), tools)]))
        });
        let _ = self.write("mcp-pins.json", &Value::Obj(pins.collect()).write());
    }

    fn save_servers(&self, inner: &Inner) -> Result<(), Error> {
        let mut body = String::new();
        crate::personas::indented(&Value::Obj(vec![("servers".into(), Value::Arr(inner.servers.clone()))]), 0, &mut body);
        self.write("mcp.json", &body).map_err(|e| refused(format!("Could not save the servers: {e}")))
    }

    /// Whether a server with this id is saved.
    pub fn has(&self, id: &str) -> bool {
        self.inner().server(id).is_some()
    }

    /// The saved servers, with their secrets.
    pub(super) fn saved(&self) -> Vec<Value> {
        self.inner().servers.clone()
    }

    /// The status of one server.
    pub fn status(&self, id: &str) -> Status {
        self.inner().status(id)
    }

    /// Adds or replaces a server; a secret sent back as `••••` keeps its saved value. It is not connected yet.
    ///
    /// # Errors
    /// A config that cannot be saved.
    pub fn upsert(&self, config: &Value) -> Result<Value, Error> {
        let id = text(config, "id").unwrap_or("");
        if !id_allowed(id) {
            return Err(refused("The id must be short: lowercase letters, digits and dashes."));
        }
        let program = text(config, "transport") == Some("stdio");
        let command = text(config, "command").unwrap_or("").trim();
        let url = text(config, "url").unwrap_or("");
        if program && command.is_empty() {
            return Err(refused("Enter the program to run."));
        }
        if !program && !(text(config, "transport") == Some("http") && (url.starts_with("http://") || url.starts_with("https://"))) {
            return Err(refused("Enter the server's address (https://…)."));
        }
        let mut inner = self.inner();
        let old = inner.server(id).cloned();
        let old_member = |key: &str| old.as_ref().and_then(|o| o.get(key));
        let name = text(config, "name").map(str::trim).filter(|n| !n.is_empty()).unwrap_or(id);
        // Another origin (or a program in between): the saved sign-in and keys stay behind.
        let next = Value::Obj(vec![("transport".into(), Value::text(if program { "stdio" } else { "http" })), ("url".into(), Value::text(url.trim()))]);
        let moved = old.as_ref().is_some_and(|o| origin(o) != origin(&next));
        let mut out: Vec<(String, Value)> = Vec::new();
        let mut add = |key: &str, value: Value| out.push((key.to_string(), value));
        add("id", Value::text(id));
        add("name", Value::text(name));
        add("transport", Value::text(if program { "stdio" } else { "http" }));
        add("enabled", Value::Bool(config.get("enabled") != Some(&Value::Bool(false))));
        if program {
            add("command", Value::text(command));
            add("args", config.get("args").filter(|a| matches!(a, Value::Arr(_))).cloned().unwrap_or(Value::Arr(Vec::new())));
            add("env", kept(config.get("env"), old_member("env")));
        } else {
            add("url", Value::text(url.trim()));
            let mut headers = config.get("headers").cloned();
            if let (true, Some(Value::Obj(all))) = (moved, &mut headers) {
                all.retain(|(_, v)| v.as_str() != Some(MASK));
            }
            add("headers", kept(headers.as_ref(), old_member("headers")));
        }
        let oauth = config.get("oauth").filter(|_| !program);
        let client = oauth.and_then(|o| text(o, "clientId")).map(str::trim).filter(|c| !c.is_empty());
        if let Some(client) = client {
            let mut entry = vec![("clientId".to_string(), Value::text(client.chars().take(200).collect::<String>()))];
            if let Some(scope) = oauth.and_then(|o| text(o, "scope")).map(str::trim).filter(|s| !s.is_empty()) {
                entry.push(("scope".to_string(), Value::text(scope.chars().take(500).collect::<String>())));
            }
            add("oauth", Value::Obj(entry));
        }
        if let Some(preset) = text(config, "preset").filter(|p| !p.is_empty()) {
            add("preset", Value::text(preset));
        }
        if let Some(off @ Value::Arr(list)) = config.get("disabledTools") {
            if !list.is_empty() {
                add("disabledTools", off.clone());
            }
        }
        if let Some(managed @ Value::Obj(_)) = config.get("managed") {
            add("managed", managed.clone());
        }
        let merged = Value::Obj(out);
        let secret = client.and_then(|_| oauth.and_then(|o| text(o, "clientSecret"))).map(|s| s.trim().chars().take(500).collect::<String>());
        if client.is_none() || (moved && secret.as_deref().is_none_or(|s| s == MASK)) {
            self.sign_ins.client_secret(id, None).map_err(refused)?;
        } else if let Some(secret) = &secret {
            self.sign_ins.client_secret(id, Some(secret)).map_err(refused)?;
        }
        match inner.servers.iter_mut().find(|s| text(s, "id") == Some(id)) {
            Some(slot) => *slot = merged.clone(),
            None => inner.servers.push(merged.clone()),
        }
        // The user changed what runs: saving it approves the list it offers next.
        let what = |s: &Value| ["command", "args", "url", "managed", "preset"].map(|k| s.get(k).map(Value::write));
        if old.as_ref().is_none_or(|o| what(o) != what(&merged)) {
            inner.drop_pin(id);
            self.save_pins(&inner);
        }
        if moved {
            self.sign_ins.forget(id);
        }
        inner.disconnect(id);
        self.save_servers(&inner)?;
        Ok(merged)
    }

    /// Removes a server, its pin and its sign-in.
    ///
    /// # Errors
    /// When the list cannot be saved.
    pub fn remove(&self, id: &str) -> Result<(), Error> {
        let mut inner = self.inner();
        inner.disconnect(id);
        inner.servers.retain(|s| text(s, "id") != Some(id));
        inner.drop_pin(id);
        self.sign_ins.forget(id);
        self.save_pins(&inner);
        self.save_servers(&inner)
    }

    fn gate(&self, id: &str) -> Arc<Mutex<()>> {
        let mut all = self.connecting.lock().unwrap_or_else(PoisonError::into_inner);
        Arc::clone(all.entry(id.to_string()).or_default())
    }

    /// Connects (or reconnects) a server and reads its tools.
    ///
    /// # Errors
    /// Why it did not connect (also in its status).
    pub fn connect(&self, id: &str) -> Result<(), Error> {
        let gate = self.gate(id);
        let _one = gate.lock().unwrap_or_else(PoisonError::into_inner);
        self.connect_now(id)
    }

    fn connect_now(&self, id: &str) -> Result<(), Error> {
        let (server, generation) = {
            let mut inner = self.inner();
            let server = inner.server(id).cloned().ok_or_else(|| refused("No such server."))?;
            if !enabled(&server) {
                return Err(refused(TURNED_OFF_TEXT));
            }
            inner.disconnect(id);
            inner.generation += 1;
            let generation = inner.generation;
            inner.live.insert(id.to_string(), Live { generation, connection: None, status: Status::new(State::Connecting) });
            (server, generation)
        };
        // Built outside the lock: starting a program asks the host.
        let built = match (text(&server, "transport"), &self.programs) {
            (Some("stdio"), Some(host)) => start_program(host, &self.inner, id, generation, &server),
            (Some("http"), _) if server.get("managed").is_none() => {
                let url = text(&server, "url").unwrap_or("");
                Ok(Connection::Online(Arc::new(Http::new(id, url, pairs(server.get("headers")), Arc::clone(&self.sign_ins)))))
            }
            _ => Err(refused("Program servers cannot be started here yet.")),
        };
        let (connection, read) = match built {
            Ok(connection) => {
                let current = self.inner().live_of(id, generation).map(|l| l.connection = Some(connection.clone())).is_some();
                let read = if current { hello_and_tools(&connection) } else { Err(refused("stopped")) };
                (Some(connection), read)
            }
            Err(e) => (None, Err(e)),
        };
        let mut inner = self.inner();
        if inner.live.get(id).is_none_or(|l| l.generation != generation) {
            if let Some(c) = &connection {
                c.close();
            }
            return Err(refused("The connector was changed while it was connecting. Try again."));
        }
        let (status, result) = match read {
            Ok((tools, name, unhashable)) => {
                let mut status = Status { tools, server: name, unhashable, ..Status::new(State::Ready) };
                status.pin_changed = self.apply_pin(&mut inner, id, &status);
                let gone = match &connection {
                    Some(Connection::Program(program)) => {
                        program.touch();
                        program.ended()
                    }
                    _ => None,
                };
                match gone {
                    // It ended between the last answer and now.
                    Some(why) => (Status { error: Some(why.clone()), ..Status::new(State::Error) }, Err(refused(why))),
                    None => (status, Ok(())),
                }
            }
            Err(e) => {
                if let Some(c) = &connection {
                    c.close();
                }
                let status = match &e {
                    Error::NeedsSignIn { .. } => Status::new(State::NeedsSignIn),
                    Error::Refused(why) | Error::NotSent(why) => {
                        let why = preset_help(&server, why).unwrap_or_else(|| why.clone());
                        let why = if why == UNREACHABLE { format!("Could not reach {}. Check the address and your internet connection.", text(&server, "url").unwrap_or("")) } else { why };
                        Status { error: Some(why), ..Status::new(State::Error) }
                    }
                };
                (status, Err(e))
            }
        };
        if let Some(live) = inner.live.get_mut(id) {
            live.status = status;
        }
        result
    }

    /// Checks a list against the server's pin; the first list is pinned (adding the server was the approval).
    fn apply_pin(&self, inner: &mut Inner, id: &str, status: &Status) -> Option<PinChanged> {
        let list = Value::Arr(status.tools.clone()).write();
        let approved_at = inner.pin(id).map_or(0.0, |p| p.at);
        let sha256 = tools_sha256(&list).unwrap_or_default();
        let changed = |added, removed| Some(PinChanged { added, removed, approved_at, sha256 });
        if status.unhashable {
            return changed(Vec::new(), Vec::new());
        }
        match check_pin(inner.pin(id), &list) {
            PinCheck::Same => None,
            PinCheck::New => match make_pin(&list, now_ms()) {
                Some(pin) => {
                    inner.set_pin(id, pin);
                    self.save_pins(inner);
                    None
                }
                None => changed(Vec::new(), Vec::new()),
            },
            PinCheck::Changed { added, removed } => changed(added, removed),
        }
    }

    /// Approves a ready server's current list, if it is still the one the owner looked at (`reviewed`, its SHA-256): it
    /// becomes the pin and its tools are offered again.
    ///
    /// # Errors
    /// A server that is not connected, a list that changed since it was looked at, or one that cannot be pinned.
    pub fn approve_tools(&self, id: &str, reviewed: &str) -> Result<Status, Error> {
        let mut inner = self.inner();
        let status = inner.live.get(id).map(|l| l.status.clone()).filter(|s| s.state == State::Ready);
        let status = status.ok_or_else(|| refused("Connect the server first, then approve its tools."))?;
        let pin = make_pin(&Value::Arr(status.tools).write(), now_ms()).filter(|_| !status.unhashable);
        if pin.as_ref().is_some_and(|p| p.sha256 != reviewed) {
            return Err(refused("The tool list changed since you looked at it. Check it and approve again."));
        }
        inner.set_pin(id, pin.ok_or_else(|| refused("This tool list cannot be approved."))?);
        self.save_pins(&inner);
        if let Some(live) = inner.live.get_mut(id) {
            live.status.pin_changed = None;
        }
        Ok(inner.status(id))
    }

    /// Every tool of every ready, turned-on server whose list is the approved one.
    pub(super) fn offered(&self) -> Vec<Offered> {
        let inner = self.inner();
        let mut out = Vec::new();
        for server in inner.servers.iter().filter(|s| enabled(s)) {
            let Some(id) = text(server, "id") else { continue };
            let Some(status) = inner.live.get(id).map(|l| &l.status) else { continue };
            if status.state != State::Ready || status.pin_changed.is_some() {
                continue;
            }
            for tool in status.tools.iter().filter(|t| tools::for_model(t) && !text(t, "name").is_some_and(|n| tool_off(server, n))) {
                out.push(Offered { server: id.to_string(), server_name: text(server, "name").unwrap_or(id).to_string(), tool: tool.clone() });
            }
        }
        out
    }

    /// The tools as the model is told of them.
    pub fn specs(&self) -> Vec<crate::agent::api::ToolSpec> {
        self.offered().iter().filter_map(|o| tools::spec(&o.server, &o.server_name, &o.tool)).collect()
    }

    /// Refuses a server that is turned off.
    fn refuse_if_off(&self, id: &str) -> Result<(), Error> {
        match self.inner().server(id) {
            Some(server) if !enabled(server) => Err(refused(TURNED_OFF_TEXT)),
            _ => Ok(()),
        }
    }

    /// The connection of a ready server, after every check, under one lock.
    fn usable(&self, id: &str, tool: Option<&str>) -> Result<(Connection, Option<Busy>), Error> {
        let inner = self.inner();
        let server = inner.server(id).ok_or_else(|| refused("No such server."))?;
        if !enabled(server) {
            return Err(refused(TURNED_OFF_TEXT));
        }
        if tool.is_some_and(|t| tool_off(server, t)) {
            return Err(refused(TOOL_OFF_TEXT));
        }
        let live = inner.live.get(id).filter(|l| l.status.state == State::Ready);
        let live = live.ok_or_else(|| Error::NotSent("The connector is not connected.".into()))?;
        if live.status.pin_changed.is_some() {
            return Err(refused(PIN_CHANGED_TEXT));
        }
        let connection = live.connection.clone().ok_or_else(|| Error::NotSent("The connector is not connected.".into()))?;
        let busy = match &connection {
            Connection::Program(program) => Some(program.hold()),
            Connection::Online(_) => None,
        };
        Ok((connection, busy))
    }

    /// Whether the connected server says this tool only reads.
    fn reads(&self, id: &str, tool: &str) -> bool {
        let inner = self.inner();
        inner.live.get(id).and_then(|l| l.status.tools.iter().find(|t| text(t, "name") == Some(tool))).is_some_and(tools::read_only)
    }

    /// Connects a server that is not ready or is asleep (another caller may just have done it).
    fn ensure(&self, id: &str) -> Result<(), Error> {
        let gate = self.gate(id);
        let _one = gate.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(live) = self.inner().live.get(id).filter(|l| l.status.state == State::Ready && !l.status.asleep) {
            if let Some(Connection::Program(program)) = &live.connection {
                program.touch();
            }
            return Ok(());
        }
        self.connect_now(id)
    }

    /// Calls a tool and gives the server's result.
    ///
    /// # Errors
    /// A turned-off server or tool, a changed tool list, a sign-in that is needed, the service's error.
    pub fn call(&self, id: &str, tool: &str, arguments: Value, stop: Option<&AtomicBool>) -> Result<Value, Error> {
        self.refuse_if_off(id)?;
        let stopped = || stop.is_some_and(|s| s.load(Ordering::SeqCst));
        if stopped() {
            return Err(refused("stopped"));
        }
        self.ensure(id)?;
        let reads = self.reads(id, tool);
        let params = Value::Obj(vec![("name".into(), Value::text(tool)), ("arguments".into(), arguments)]);
        let once = || {
            let (connection, _busy) = self.usable(id, Some(tool))?;
            connection.request("tools/call", params.clone(), stop).map(|(result, _)| result)
        };
        let error = match once() {
            Ok(result) => return Ok(result),
            Err(e) => e,
        };
        match &error {
            // Step-up: the sign-in stays and the other tools keep working.
            Error::NeedsSignIn { scope, insufficient: true } => {
                if let Some(live) = self.inner().live.get_mut(id) {
                    let had = live.status.needs_scope.take().unwrap_or_default();
                    let mut all: Vec<&str> = Vec::new();
                    for part in had.split_whitespace().chain(scope.iter().flat_map(|s| s.split_whitespace())) {
                        if !all.contains(&part) {
                            all.push(part);
                        }
                    }
                    live.status.needs_scope = Some(all.join(" "));
                }
                return Err(error);
            }
            Error::NeedsSignIn { .. } => {
                if let Some(live) = self.inner().live.get_mut(id) {
                    live.status = Status::new(State::NeedsSignIn);
                }
                return Err(error);
            }
            Error::Refused(why) if stopped() || [TURNED_OFF_TEXT, TOOL_OFF_TEXT, PIN_CHANGED_TEXT].contains(&why.as_str()) => return Err(error),
            Error::Refused(_) | Error::NotSent(_) => {}
        }
        // The service may have restarted or forgotten the session: reconnect once. The call goes again only when it
        // certainly did not reach the server, or the tool only reads: a change must not run twice.
        let unsent = matches!(error, Error::NotSent(_));
        self.refuse_if_off(id)?;
        if !unsent && !reads {
            // An online session is renewed for the next call; a program is not restarted under a change still running.
            if self.inner().server(id).is_some_and(|s| text(s, "transport") == Some("http")) {
                let _ = self.connect(id);
            }
            return Err(error);
        }
        self.connect(id)?;
        self.usable(id, Some(tool))?;
        if !unsent && !self.reads(id, tool) {
            return Err(error);
        }
        once()
    }

    /// Reads a resource of a server (a view), as `{text, mimeType?, meta?}`; `None` when it has none.
    ///
    /// # Errors
    /// As [`Manager::call`].
    pub fn read_resource(&self, id: &str, uri: &str) -> Result<Option<Value>, Error> {
        self.refuse_if_off(id)?;
        self.ensure(id)?;
        let params = Value::Obj(vec![("uri".into(), Value::text(uri))]);
        let (connection, _busy) = self.usable(id, None)?;
        let (result, _) = connection.request("resources/read", params, None)?;
        let Some(Value::Arr(contents)) = result.get("contents") else { return Ok(None) };
        let Some(found) = contents.iter().find(|c| c.get("text").is_some() || c.get("blob").is_some()) else { return Ok(None) };
        let body = text(found, "text").map(str::to_string).unwrap_or_else(|| decoded(text(found, "blob").unwrap_or("")));
        let mut out = vec![("text".to_string(), Value::Str(body))];
        if let Some(mime) = text(found, "mimeType").filter(|m| !m.is_empty()) {
            out.push(("mimeType".to_string(), Value::text(mime)));
        }
        if let Some(meta @ Value::Obj(_)) = found.get("_meta") {
            out.push(("meta".to_string(), meta.clone()));
        }
        Ok(Some(Value::Obj(out)))
    }

    /// A tool of a connected, turned-on server, by its own name (for calls from that server's view).
    pub fn tool_of(&self, id: &str, name: &str) -> Option<Value> {
        let inner = self.inner();
        inner.server(id).filter(|s| enabled(s) && !tool_off(s, name))?;
        inner.live.get(id)?.status.tools.iter().find(|t| text(t, "name") == Some(name)).cloned()
    }

    /// The names of the tools the server's own view may call.
    pub fn app_tool_names(&self, id: &str) -> Vec<String> {
        let inner = self.inner();
        let Some(server) = inner.server(id).filter(|s| enabled(s)) else { return Vec::new() };
        let Some(live) = inner.live.get(id) else { return Vec::new() };
        live.status.tools.iter().filter(|t| tools::for_app(t)).filter_map(|t| text(t, "name")).filter(|n| !tool_off(server, n)).map(str::to_string).collect()
    }

    /// Ends every session.
    pub fn close(&self) {
        let mut inner = self.inner();
        let ids: Vec<String> = inner.live.keys().cloned().collect();
        for id in ids {
            inner.disconnect(&id);
        }
    }
}

/// Base64 as `Buffer.from` reads it: what is not of the alphabet is skipped.
fn decoded(data: &str) -> String {
    let (mut bits, mut have, mut out) = (0u32, 0u32, Vec::new());
    for b in data.bytes().take_while(|b| *b != b'=') {
        let six = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => continue,
        };
        bits = (bits << 6) | u32::from(six);
        have += 6;
        if have >= 8 {
            have -= 8;
            out.push((bits >> have) as u8);
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The hello and every page of the tool list: the tools, the service's name, and whether the list cannot be hashed.
fn hello_and_tools(connection: &Connection) -> Result<(Vec<Value>, Option<String>, bool), Error> {
    let fixed = |json: &str| Value::parse(json).unwrap_or(Value::Null);
    let params = fixed(r#"{"protocolVersion":"2025-06-18","capabilities":{"roots":{"listChanged":false},"extensions":{"io.modelcontextprotocol/ui":{"mimeTypes":["text/html;profile=mcp-app"]}}},"clientInfo":{"name":"KesherAI","version":"1"}}"#);
    let (hello, _) = connection.request("initialize", params, None)?;
    connection.notify("notifications/initialized");
    let mut tools = Vec::new();
    let (mut cursor, mut unhashable): (Option<String>, bool) = (None, false);
    // At most 500 tools, and as many pages (a service could hand out empty ones without end).
    for _ in 0..500 {
        let params = Value::Obj(cursor.iter().map(|c| ("cursor".to_string(), Value::text(c.as_str()))).collect());
        let (page, half) = connection.request("tools/list", params, None)?;
        unhashable |= half;
        if let Some(Value::Arr(more)) = page.get("tools") {
            tools.extend(more.iter().cloned());
        }
        cursor = text(&page, "nextCursor").filter(|c| !c.is_empty()).map(str::to_string);
        if cursor.is_none() || tools.len() >= 500 {
            break;
        }
    }
    let info = |key: &str| hello.get("serverInfo").and_then(|i| text(i, key)).filter(|s| !s.is_empty());
    let name = [info("name"), info("version")].into_iter().flatten().collect::<Vec<_>>().join(" ");
    Ok((tools, (!name.is_empty()).then_some(name), unhashable))
}
