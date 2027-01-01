//! KesherAI as an MCP server (`routes/mcp-server.ts`): the `/mcp` protocol, its own tools, and the rules of who may
//! answer an approval card. The chats, models and files are behind [`Host`]. Nothing calls it yet.
//!
//! The status and the `.mcpb` download of the app's `/api/mcp-server` routes are in [`super::own_app`]. Not here: the
//! settings save (`PUT /api/mcp-server`, with the settings' owner: it turns on approvals by other apps).

use std::path::Path;

use crate::approval_grants::user_only;
use crate::json::Value;
use kesher_base::js::trim;

/// The protocol versions answered, newest first.
pub const PROTOCOLS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/// The server's own tools as `tools/list` gives them, taken from the TypeScript's answer.
const OWN_TOOLS: &str = include_str!("own_tools.json");
const INSTRUCTIONS: &str = include_str!("own_instructions.txt");

/// What `GET /mcp` and `DELETE /mcp` answer.
pub const METHOD_NOT_ALLOWED: (u16, &str) = (405, "KesherAI's MCP server answers POST requests (Streamable HTTP).");

/// A chat after waiting for it.
pub struct Snapshot {
    /// `running`, `idle`, `waiting` or `error`.
    pub status: String,
    /// The ids of the approval cards waiting.
    pub pending: Vec<String>,
    /// The chat's events.
    pub events: Vec<Value>,
}

/// The app behind the tools.
pub trait Host {
    /// The running version.
    fn version(&self) -> String;
    /// Whether the person lets other apps answer cards.
    fn allow_approvals(&self) -> bool;
    /// The specs of the tools that are not this server's own (travel, exposure, the connector's tasks).
    fn other_tools(&self) -> Vec<Value>;
    /// Runs a tool that is not handled here (also `list_models`, `ask_model`, `generate_image` and the rest of
    /// `transcribe_audio`): its content parts.
    ///
    /// # Errors
    /// The words the caller is shown.
    fn run(&self, name: &str, args: &Value) -> Result<Vec<Value>, String>;
    /// A lead session works through these tools (a life sign).
    fn lead_seen(&self);
    /// A new chat's id.
    ///
    /// # Errors
    /// It could not be made.
    fn create(&self, model: Option<&str>, title: &str) -> Result<String, String>;
    /// The chat's events, when there is such a chat.
    fn events(&self, id: &str) -> Option<Vec<Value>>;
    /// Sends a message and gives the chat a moment to start.
    ///
    /// # Errors
    /// It could not be sent.
    fn send(&self, id: &str, text: &str) -> Result<(), String>;
    /// Waits until the chat stops running (or waits for the person), at most `seconds`.
    fn settle(&self, id: &str, seconds: f64) -> Option<Snapshot>;
    /// Allows once or denies a waiting card; false when it no longer waits.
    fn approve(&self, id: &str, request: &str, allow: bool, feedback: Option<&str>) -> bool;
    /// The connected app's edit of a card: the edited step is checked again before it is allowed once.
    ///
    /// # Errors
    /// Why not (the card is gone, or the edited step is not allowed).
    fn approve_edited(&self, id: &str, request: &str, edited: &str, feedback: Option<&str>) -> Result<(), String>;
    /// The chats as `(id, title, updated at, working or waiting)`.
    fn chats(&self) -> Vec<(String, String, String, Option<String>)>;
    /// The passages found and the knowledge bases' names; a passage is `(source, page, base, text)`.
    ///
    /// # Errors
    /// The search failed.
    fn search(&self, query: &str, base: Option<&str>) -> Result<(Vec<Passage>, Vec<String>), String>;
}

/// A passage of a knowledge base.
pub struct Passage {
    pub source: String,
    pub page: u64,
    pub base: String,
    pub text: String,
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn part(text: impl Into<String>) -> Value {
    obj(vec![("type", Value::text("text")), ("text", Value::text(text))])
}

/// `String(value)` for the values an event holds.
fn js_str(v: Option<&Value>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(Value::Str(s)) => s.clone(),
        Some(v) => v.write(),
    }
}

/// `Number(value) || fallback` for a tool argument.
fn number(v: Option<&Value>, fallback: f64) -> f64 {
    let n = match v {
        Some(Value::Str(s)) => trim(s).parse().ok(),
        Some(Value::Bool(true)) => Some(1.0),
        v => v.and_then(Value::as_f64),
    };
    n.filter(|n: &f64| *n != 0.0 && !n.is_nan()).unwrap_or(fallback)
}

/// The first `units` UTF-16 units (a pair is not split).
fn head(s: &str, units: usize) -> &str {
    let mut used = 0;
    for (at, c) in s.char_indices() {
        used += c.len_utf16();
        if used > units {
            return &s[..at];
        }
    }
    s
}

fn space(c: char) -> bool {
    trim(c.encode_utf8(&mut [0; 4])).is_empty()
}

/// Each run of white space as one space.
fn one_line(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if !space(c) {
            out.push(c);
        } else if !out.ends_with(' ') {
            out.push(' ');
        }
    }
    out
}

/// Without the `<think>` blocks and the space after each.
pub fn without_thinking(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    while let Some(start) = rest.find("<think>") {
        let Some(end) = rest[start..].find("</think>") else { break };
        out.push_str(&rest[..start]);
        rest = rest[start + end + "</think>".len()..].trim_start_matches(space);
    }
    out.push_str(rest);
    out
}

fn kind(e: &Value) -> &str {
    e.get("type").and_then(Value::as_str).unwrap_or_default()
}

fn seq(e: &Value) -> f64 {
    e.get("seq").and_then(Value::as_f64).unwrap_or(f64::NAN)
}

/// `summarizeEvents`: what happened in a chat after `since`.
pub fn summarize_events(events: &[Value], since: f64, pending: &[String]) -> String {
    let mut lines = Vec::new();
    for e in events.iter().filter(|e| seq(e) > since) {
        match kind(e) {
            "tool_call" => {
                let call = js_str(e.get("callId"));
                let result = events.iter().rev().find(|r| seq(r) > since && kind(r) == "tool_result" && js_str(r.get("callId")) == call);
                let (mark, out) = match result {
                    Some(r) => {
                        let ok = matches!(r.get("ok"), Some(Value::Bool(true)));
                        let output = r.get("output").filter(|v| **v != Value::Null).map(|v| js_str(Some(v))).unwrap_or_default();
                        (if ok { "✓" } else { "✗" }, head(&one_line(&output), 300).to_string())
                    }
                    None => ("…", "(running or waiting)".to_string()),
                };
                lines.push(format!("• {} {mark} {out}", js_str(e.get("name"))));
            }
            "assistant" => lines.push(format!("\nKesherAI: {}", without_thinking(&js_str(e.get("text"))))),
            "approval_request" if pending.contains(&js_str(e.get("requestId"))) => {
                let preview = js_str(e.get("preview"));
                lines.push(format!("\n⏸ WAITING FOR APPROVAL (request_id {}): {} — {}\n{}", js_str(e.get("requestId")), js_str(e.get("name")), js_str(e.get("reason")), head(&preview, 1500)));
            }
            "question" if !events.iter().any(|x| kind(x) == "answer" && x.get("questionId") == e.get("questionId")) => lines.push(format!("\n❓ KesherAI asks the user: {}", js_str(e.get("question")))),
            "note" => lines.push(format!("({})", js_str(e.get("text")))),
            "status" if e.get("status").and_then(Value::as_str) == Some("error") => {
                let message = e.get("message").filter(|v| **v != Value::Null).map(|v| js_str(Some(v))).unwrap_or_default();
                lines.push(format!("Error: {message}"));
            }
            _ => {}
        }
    }
    trim(&lines.join("\n")).to_string()
}

fn report(id: &str, chat: &Snapshot, since: f64) -> Vec<Value> {
    let body = summarize_events(&chat.events, since, &chat.pending);
    let state = match chat.status.as_str() {
        "running" => "STILL WORKING — call kesher_read again to follow it.".to_string(),
        _ if !chat.pending.is_empty() => format!("WAITING: {} approval card(s) in KesherAI.", chat.pending.len()),
        "waiting" => "WAITING for an answer from the user.".to_string(),
        "error" => "STOPPED WITH AN ERROR.".to_string(),
        _ => "DONE.".to_string(),
    };
    let body = if body.is_empty() { "(nothing yet)" } else { &body };
    vec![part(format!("conversation_id: {id}\nstatus: {state}\n\n{body}"))]
}

fn missing(id: &str) -> String {
    format!("No KesherAI conversation {id}.")
}

fn follow(host: &dyn Host, id: &str, seconds: f64) -> Result<Snapshot, String> {
    host.settle(id, seconds.clamp(1.0, 600.0)).ok_or_else(|| missing(id))
}

fn last_seq(events: &[Value]) -> f64 {
    events.last().map(seq).filter(|s| !s.is_nan()).unwrap_or(0.0)
}

fn text_of<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str)
}

/// A string argument that is more than white space, trimmed.
fn given<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    text_of(args, key).map(trim).filter(|s| !s.is_empty())
}

fn chat(host: &dyn Host, args: &Value) -> Result<Vec<Value>, String> {
    let text = given(args, "text").ok_or("Give the text.")?;
    let id = match given(args, "conversation_id") {
        Some(id) => id.to_string(),
        None => host.create(given(args, "model"), &format!("From Claude: {}", head(text, 50)))?,
    };
    let since = last_seq(&host.events(&id).ok_or_else(|| missing(&id))?);
    host.send(&id, text)?;
    let after = follow(host, &id, number(args.get("wait_seconds"), 120.0))?;
    Ok(report(&id, &after, since))
}

fn read(host: &dyn Host, args: &Value) -> Result<Vec<Value>, String> {
    let id = text_of(args, "conversation_id").unwrap_or_default();
    let chat = follow(host, id, number(args.get("wait_seconds"), 0.0))?;
    let user = chat.events.iter().rev().find(|e| kind(e) == "user").map(seq).unwrap_or(0.0);
    Ok(report(id, &chat, user - 1.0))
}

fn approve(host: &dyn Host, args: &Value) -> Result<Vec<Value>, String> {
    if !host.allow_approvals() {
        return Err("The user has not let other apps approve KesherAI's cards (KesherAI → Settings → Use KesherAI from other apps). Ask the user to approve it in KesherAI.".to_string());
    }
    let id = text_of(args, "conversation_id").unwrap_or_default();
    let events = host.events(id).ok_or_else(|| missing(id))?;
    let request = text_of(args, "request_id").ok_or("No such approval card.")?;
    let card = events
        .iter()
        .find(|e| kind(e) == "approval_request" && text_of(e, "requestId") == Some(request))
        .ok_or("No such approval card.")?;
    let decision = text_of(args, "decision").unwrap_or_default();
    if decision != "deny" {
        let reason = js_str(card.get("reason"));
        if reason.to_ascii_lowercase().contains("always needs your approval") {
            return Err("This command always needs the user's own approval in KesherAI.".to_string());
        }
        let why: Vec<String> = match card.get("control").and_then(|c| c.get("why")) {
            Some(Value::Arr(list)) => list.iter().map(|w| js_str(Some(w))).collect(),
            _ => Vec::new(),
        };
        if user_only(&js_str(card.get("name")), &reason, &why.iter().map(String::as_str).collect::<Vec<_>>()) {
            return Err("This one is approved only by the user, in KesherAI (screen control or a sensitive step).".to_string());
        }
    }
    let since = last_seq(&events);
    let feedback = text_of(args, "feedback");
    if decision == "edit" {
        let edited = args.get("edited").filter(|v| **v != Value::Null).map(|v| js_str(Some(v))).unwrap_or_default();
        host.approve_edited(id, request, &edited, feedback)?;
    } else if !host.approve(id, request, decision == "allow", feedback) {
        return Err("That card is no longer waiting.".to_string());
    }
    let after = follow(host, id, 120.0)?;
    Ok(report(id, &after, since))
}

fn list_chats(host: &dyn Host, args: &Value) -> Vec<Value> {
    let mut chats = host.chats();
    chats.sort_by(|a, b| b.2.cmp(&a.2));
    let limit = number(args.get("limit"), 15.0).clamp(1.0, 50.0) as usize;
    let lines: Vec<String> = chats
        .iter()
        .take(limit)
        .map(|(id, title, at, state)| {
            let when = head(at, 16).replacen('T', " ", 1);
            let state = state.as_ref().map(|s| format!(", {s}")).unwrap_or_default();
            format!("{id} — {title} ({when}{state})")
        })
        .collect();
    vec![part(if lines.is_empty() { "No chats yet.".to_string() } else { lines.join("\n") })]
}

fn search(host: &dyn Host, args: &Value) -> Result<Vec<Value>, String> {
    let (hits, bases) = host.search(text_of(args, "query").unwrap_or_default(), text_of(args, "base"))?;
    if bases.is_empty() {
        return Ok(vec![part("The user has no knowledge bases yet (KesherAI → Knowledge).")]);
    }
    if hits.is_empty() {
        return Ok(vec![part(format!("Nothing found. Knowledge bases: {}.", bases.join(", ")))]);
    }
    let found: Vec<String> = hits
        .iter()
        .enumerate()
        .map(|(i, h)| {
            let web = h.source.starts_with("http:") || h.source.starts_with("https:");
            let page = if web { String::new() } else { format!(", p. {}", h.page) };
            format!("[{}] {}{page} ({})\n{}", i + 1, h.source, h.base, h.text)
        })
        .collect();
    Ok(vec![part(found.join("\n\n"))])
}

pub(super) fn tools(host: &dyn Host) -> Vec<Value> {
    let mut tools = match Value::parse(trim(OWN_TOOLS)) {
        Some(Value::Arr(own)) => own,
        _ => Vec::new(),
    };
    tools.extend(host.other_tools());
    tools
}

fn run(host: &dyn Host, name: &str, args: &Value) -> Result<Vec<Value>, String> {
    match name {
        "kesher_chat" => chat(host, args),
        "kesher_read" => read(host, args),
        "kesher_approve" => approve(host, args),
        "kesher_list_chats" => Ok(list_chats(host, args)),
        "search_knowledge" => search(host, args),
        "transcribe_audio" if !Path::new(text_of(args, "path").unwrap_or_default()).is_absolute() => Err("Give the file's full path.".to_string()),
        _ => host.run(name, args),
    }
}

fn failed(id: Value, code: i32, message: &str) -> Value {
    let error = obj(vec![("code", Value::number(f64::from(code))), ("message", Value::text(message))]);
    obj(vec![("jsonrpc", Value::text("2.0")), ("id", id), ("error", error)])
}

/// `POST /mcp`: the status and the JSON answered (`None`: no body). The host has let the request in already (this
/// computer, or the remote access token).
pub fn handle(host: &dyn Host, enabled: bool, body: &str) -> (u16, Option<Value>) {
    if !enabled {
        let error = obj(vec![("error", Value::text("KesherAI's MCP server is turned off (Settings → Use KesherAI from other apps)."))]);
        return (403, Some(error));
    }
    let Some(message @ Value::Obj(_)) = Value::parse(body) else {
        return (400, Some(failed(Value::Null, -32600, "Send one JSON-RPC message.")));
    };
    // A notification.
    let Some(id) = message.get("id").cloned() else { return (202, None) };
    let ok = |result: Value| (200, Some(obj(vec![("jsonrpc", Value::text("2.0")), ("id", id.clone()), ("result", result)])));
    let params = message.get("params");
    let method = message.get("method");
    match method.and_then(Value::as_str) {
        Some("initialize") => {
            let asked = params.and_then(|p| text_of(p, "protocolVersion"));
            let protocol = asked.filter(|a| PROTOCOLS.contains(a)).unwrap_or(PROTOCOLS[0]);
            let listed = obj(vec![("listChanged", Value::Bool(false))]);
            let info = obj(vec![("name", Value::text("KesherAI")), ("title", Value::text("KesherAI")), ("version", Value::text(host.version()))]);
            ok(obj(vec![("protocolVersion", Value::text(protocol)), ("capabilities", obj(vec![("tools", listed)])), ("serverInfo", info), ("instructions", Value::text(INSTRUCTIONS))]))
        }
        Some("ping") => ok(obj(Vec::new())),
        Some("tools/list") => ok(obj(vec![("tools", Value::Arr(tools(host)))])),
        Some("tools/call") => {
            let name = params.and_then(|p| p.get("name"));
            let Some(name) = name.and_then(Value::as_str).filter(|n| tools(host).iter().any(|t| text_of(t, "name") == Some(n))) else {
                return (200, Some(failed(id, -32602, &format!("Unknown tool: {}", js_str(name)))));
            };
            // Quick answers come from outside programs (a game's players), not from a lead.
            if name != "kesher_ask" {
                host.lead_seen();
            }
            let none = obj(Vec::new());
            let args = params.and_then(|p| p.get("arguments")).filter(|a| **a != Value::Null).unwrap_or(&none);
            let (content, error) = match run(host, name, args) {
                Ok(content) => (content, false),
                Err(why) => (vec![part(why)], true),
            };
            ok(obj(vec![("content", Value::Arr(content)), ("isError", Value::Bool(error))]))
        }
        _ => (200, Some(failed(id, -32601, &format!("Method not found: {}", js_str(method))))),
    }
}
