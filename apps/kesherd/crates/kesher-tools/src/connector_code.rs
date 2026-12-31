//! connector-code.ts, connector-compat-tool.ts, connector-tools-tool.ts and figma.ts (R179). Library only, nothing calls
//! it yet. Here and not in kesher-core because planning a code task asks [`chat_code_eligible`]. The network is the
//! caller's ([`Figma`]). `tests/connector_code.rs` compares with the TypeScript.

use kesher_base::js;
use kesher_base::json::Value;
use kesher_core::connector_compat::{check_compat, compat_text, Report};
use kesher_core::net::url::Url;
use kesher_core::tasks::policy::matches_any;

use crate::chat_code::{chat_code_eligible, MAX_FILES};

const DEFAULT_MAX_FILES: u32 = 15;
const API: &str = "https://api.figma.com/v1";
const MAX_IMAGE: usize = 12 * 1024 * 1024;
const NO_FILE: &str = "Figma has no such file, or this token cannot open it.";
const TOO_MANY: &str = "Figma says too many requests: wait a minute and try again.";
const TOO_BIG: &str = "The frame's picture is too big (over 12 MB): pick a smaller frame.";

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The value, unless it is missing or `null` (`??`).
fn some<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.get(key).filter(|v| **v != Value::Null)
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(v @ Value::Num(_)) => v.as_f64().is_some_and(|n| n != 0.0),
        _ => true,
    }
}

/// `.slice(0, units)` in UTF-16 units (a split pair is left out).
fn head(text: &str, units: usize) -> String {
    let mut left = units;
    text.chars().take_while(|c| left.checked_sub(c.len_utf16()).map(|n| left = n).is_some()).collect()
}

/// `codeLimitsOf`: the inbox's allowed and forbidden paths.
pub fn code_limits_of(inbox: &Value) -> Value {
    let list = |k| some(inbox, k).cloned().unwrap_or(Value::Arr(Vec::new()));
    object(vec![("allowedPaths", list("allowedPaths")), ("forbiddenPaths", list("forbiddenPaths"))])
}

fn secret_file(path: &str) -> bool {
    let p = path.to_ascii_lowercase();
    p.starts_with(".env") || p.contains("/.env") || p.ends_with(".pem") || p.ends_with(".key")
}

/// `p.replace(/\*+/g, "x")`.
fn probe(path: &str) -> String {
    let mut out = String::new();
    let mut star = false;
    for c in path.chars() {
        if c != '*' {
            out.push(c);
        } else if !star {
            out.push('x');
        }
        star = c == '*';
    }
    out
}

/// `planCodeTask`: what `kesher_add_code` queues, or why not.
pub fn plan_code_task(q: &Value, limits: &Value) -> Value {
    let no = |why: String| object(vec![("ok", Value::Bool(false)), ("text", Value::Str(why))]);
    let strings = |k| items(limits.get(k)).iter().filter_map(Value::as_str).map(str::to_string).collect::<Vec<_>>();
    let (allowed, forbidden) = (strings("allowedPaths"), strings("forbiddenPaths"));
    let paths = items(q.get("paths"));
    for p in paths {
        // Stricter than the TypeScript: a path that is not a text is refused.
        let Some(p) = p.as_str() else { return no("A path is not a text.".into()) };
        if matches_any(&probe(p), &forbidden) || secret_file(p) {
            return no(format!("The path \"{p}\" is a forbidden path in KesherAI's task inbox settings, so no task may change it."));
        }
        if !matches_any(&probe(p), &allowed) {
            return no(format!("The path \"{p}\" is outside the task inbox's allowed paths ({}).", head(&allowed.join(", "), 200)));
        }
    }
    let risk = match text(q, "risk") {
        Some("low") => "low",
        Some("high") => "high",
        _ => "medium",
    };
    let max_files = some(q, "maxFiles").cloned().unwrap_or_else(|| Value::number(f64::from(DEFAULT_MAX_FILES)));
    let title = some(q, "title").cloned().unwrap_or_else(|| Value::text(""));
    let goal = some(q, "goal").cloned().unwrap_or_else(|| title.clone());
    let executor = some(q, "executor").cloned().unwrap_or_else(|| Value::text("auto"));
    let mut input = vec![("title", title.clone()), ("goal", goal.clone()), ("executor", executor.clone()), ("kind", Value::text("code")), ("risk", Value::text(risk))];
    if truthy(q.get("check")) {
        input.push(("check", q.get("check").cloned().unwrap_or(Value::Null)));
    }
    if !paths.is_empty() {
        input.push(("paths", Value::Arr(paths.to_vec())));
    }
    input.push(("maxFiles", max_files.clone()));
    let draft_paths = if paths.is_empty() { limits.get("allowedPaths").cloned().unwrap_or(Value::Arr(Vec::new())) } else { Value::Arr(paths.to_vec()) };
    let draft = object(vec![
        ("id", Value::text("draft")),
        ("title", title),
        ("goal", goal),
        ("kind", Value::text("code")),
        ("status", Value::text("waiting")),
        ("risk", Value::text(risk)),
        ("allowedPaths", draft_paths),
        ("forbiddenPaths", limits.get("forbiddenPaths").cloned().unwrap_or(Value::Arr(Vec::new()))),
        ("maxFiles", max_files),
        ("check", some(q, "check").cloned().unwrap_or_else(|| Value::text(""))),
    ]);
    let gemini = match chat_code_eligible(&draft) {
        Ok(()) => object(vec![("eligible", Value::Bool(true))]),
        Err(why) if executor.as_str() == Some("gemini-code") => {
            return no(format!("Not queued: this task is not eligible for the Gemini code chat ({why}). Change the task (risk low, at most {MAX_FILES} files, narrow paths, no security or private-data topics) or pick another executor."));
        }
        Err(why) => object(vec![("eligible", Value::Bool(false)), ("why", Value::Str(why))]),
    };
    object(vec![("ok", Value::Bool(true)), ("input", object(input)), ("gemini", gemini)])
}

/// `geminiNote`: the tool's answer about the Gemini code chat.
pub fn gemini_note(why: Option<&str>, executor: &str) -> String {
    match why {
        Some(why) => format!("Not eligible for the Gemini code chat: {why}."),
        None if executor == "gemini-code" => "Eligible for the Gemini code chat: a chat agent takes it with kesher_next_code and answers with kesher_submit_code.".into(),
        None => "Eligible for the Gemini code chat (executor gemini-code, via kesher_next_code and kesher_submit_code); it runs on the executor you chose.".into(),
    }
}

/// `compatInputFrom`: a store that cannot be read counts as empty.
pub fn compat_input(plugins: Result<Vec<Value>, String>, extensions: Result<Vec<Value>, String>, connectors: Vec<Value>) -> Value {
    object(vec![("plugins", Value::Arr(plugins.unwrap_or_default())), ("extensions", Value::Arr(extensions.unwrap_or_default())), ("connectors", Value::Arr(connectors))])
}

/// `compatReport` of such an input.
pub fn compat_report(input: &Value) -> Report {
    check_compat(items(input.get("plugins")), items(input.get("extensions")), items(input.get("connectors")))
}

fn read_tool(name: &str, description: &str) -> Vec<(&'static str, Value)> {
    let schema = object(vec![("type", Value::text("object")), ("properties", object(Vec::new()))]);
    vec![("risk", Value::text("read")), ("spec", object(vec![("name", Value::text(name)), ("description", Value::text(description)), ("inputSchema", schema)]))]
}

fn result(mut tool: Vec<(&'static str, Value)>, output: String, kind: &str, at: f64) -> Value {
    let surface = object(vec![("kind", Value::text(kind)), ("data", object(vec![("at", Value::number(at))]))]);
    tool.push(("result", object(vec![("output", Value::Str(output)), ("surface", surface)])));
    object(tool)
}

/// The `connector_compat` tool with its answer at `at`: `{risk, spec, result}`.
pub fn connector_compat_tool(input: &Value, at: f64) -> Value {
    let tool = read_tool("connector_compat", "Checks every online connector, Claude Desktop extension (.mcpb) and Claude Code plugin installed here and says for each whether it works, works partly or does not work in KesherAI, why, and what the owner still has to do (sign in, approve, fill a setting, install a needed plugin). The card shows the same list live.");
    result(tool, compat_text(&compat_report(input)), "connector-compat", at)
}

/// The `connector_tools_status` tool with its answer at `at`: `{risk, spec, result}`.
pub fn connector_tools_status_tool(at: f64) -> Value {
    let tool = read_tool("connector_tools_status", "Shows the Connector page as a card: which areas of KesherAI's tools (design, 3D, sound, pictures, video, game engines, study) other AI apps such as Claude or Gemini may use through MCP, with an on/off switch per area, the calls waiting for the owner's yes, and the live log of what they asked. Use it when the user asks what other apps can do in KesherAI or wants to let one in.");
    result(tool, "The card shows the areas with their switches, the calls waiting for the owner's yes (Allow / Deny) and the log. The owner changes them there; nothing was changed.".into(), "connector-tools", at)
}

/// A file (and a frame) named by a Figma link.
#[derive(Debug, PartialEq)]
pub struct FigmaLink {
    /// The file or branch key.
    pub key: String,
    /// The frame, as `1:2`.
    pub node: Option<String>,
}

fn form_decode(s: &str) -> String {
    let b = s.as_bytes();
    let hex = |i: usize| b.get(i).and_then(|c| char::from(*c).to_digit(16));
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        match (b[i], hex(i + 1), hex(i + 2)) {
            (b'%', Some(h), Some(l)) => {
                out.push((h * 16 + l) as u8);
                i += 2;
            }
            (b'+', ..) => out.push(b' '),
            (c, ..) => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn key_of(segment: Option<&&str>) -> Option<String> {
    let s = segment?;
    let n = s.bytes().take_while(u8::is_ascii_alphanumeric).count();
    (n >= 10).then(|| s[..n.min(64)].to_string())
}

/// `parseFigmaLink`. Only an `https` address of figma.com.
pub fn parse_figma_link(link: &str) -> Option<FigmaLink> {
    let u = Url::parse(js::trim(link))?;
    if u.protocol != "https:" || !(u.host == "figma.com" || u.host.ends_with(".figma.com")) {
        return None;
    }
    let (path, query) = u.path.split_once('?').unwrap_or((&u.path, ""));
    let parts: Vec<&str> = path.split('/').collect();
    if !matches!(parts.get(1), Some(&("design" | "file" | "proto" | "board"))) {
        return None;
    }
    let mut key = key_of(parts.get(2))?;
    // A branch counts only when the file key before it is the whole segment.
    if parts.get(2).is_some_and(|s| *s == key) && parts.get(3) == Some(&"branch") {
        key = key_of(parts.get(4)).unwrap_or(key);
    }
    let node = query.split('&').map(|p| p.split_once('=').unwrap_or((p, ""))).find(|(k, _)| form_decode(k) == "node-id").map(|(_, v)| form_decode(v).replace('-', ":"));
    let node = node.filter(|n| (1..=80).contains(&n.len()) && n.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b':' | b';')));
    Some(FigmaLink { key, node })
}

/// One request for the caller to send.
#[derive(Debug)]
pub struct Request<'a> {
    /// The address.
    pub url: String,
    /// `GET` or `POST`.
    pub method: &'static str,
    /// The `x-figma-token` header; `None` for the picture's own address. It must never reach another host.
    pub token: Option<&'a str>,
    /// False: a redirect is an error.
    pub follow: bool,
    /// The JSON body of a `POST`.
    pub body: Option<String>,
}

/// What came back.
#[derive(Debug, Default)]
pub struct Answer {
    /// The status.
    pub status: u16,
    /// The `content-length` header.
    pub content_length: Option<String>,
    /// The body (the caller may stop reading past 12 MB and a byte).
    pub body: Vec<u8>,
}

impl Answer {
    fn ok(&self) -> bool {
        (200..300).contains(&self.status)
    }
    fn json(&self) -> Option<Value> {
        Value::parse(&String::from_utf8_lossy(&self.body))
    }
}

/// The network.
pub trait Figma {
    /// Sends one request, with a time limit (30 seconds; 60 for a picture).
    ///
    /// # Errors
    /// When nothing answered or a redirect was refused.
    fn send(&self, request: Request<'_>) -> Result<Answer, String>;
}

fn get(net: &dyn Figma, path: &str, token: &str) -> Result<(u16, Option<Value>), String> {
    let res = net.send(Request { url: format!("{API}{path}"), method: "GET", token: Some(token), follow: true, body: None })?;
    if res.status == 403 && String::from_utf8_lossy(&res.body).to_ascii_lowercase().contains("invalid token") {
        return Err("Figma refused the token: make a new personal access token (Figma → Settings → Security).".into());
    }
    if res.status == 429 {
        return Err(TOO_MANY.into());
    }
    let body = if res.ok() { Some(res.json().ok_or("Figma's answer could not be read.")?) } else { None };
    Ok((res.status, body))
}

/// A file or frame key that cannot change the address it is put in (stricter than the TypeScript).
fn file_key(key: &str) -> Result<&str, String> {
    if !key.is_empty() && key.bytes().all(|c| c.is_ascii_alphanumeric()) {
        Ok(key)
    } else {
        Err(NO_FILE.into())
    }
}

fn encode_component(text: &str) -> String {
    text.bytes().map(|c| if c.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&c) { char::from(c).to_string() } else { format!("%{c:02X}") }).collect()
}

fn hex(color: &Value) -> String {
    let part = |k| {
        let x = color.get(k).and_then(Value::as_f64);
        x.map_or_else(|| "NaN".to_string(), |x| format!("{:02x}", (x.clamp(0.0, 1.0) * 255.0).round() as u8))
    };
    format!("#{}{}{}", part("r"), part("g"), part("b"))
}

fn token_of(name: Value, value: String) -> Value {
    object(vec![("name", name), ("$value", Value::Str(value))])
}

fn members(v: Option<&Value>) -> &[(String, Value)] {
    match v {
        Some(Value::Obj(m)) => m,
        _ => &[],
    }
}

/// `figmaTokens`: the file's colors and type, from its variables or else its styles.
///
/// # Errors
/// The text the TypeScript throws.
pub fn figma_tokens(net: &dyn Figma, token: &str, key: &str) -> Result<Value, String> {
    let key = file_key(key)?;
    let (status, meta) = get(net, &format!("/files/{key}?depth=1"), token)?;
    if status == 404 {
        return Err(NO_FILE.into());
    }
    let meta = meta.filter(|m| truthy(Some(m))).ok_or_else(|| format!("Figma answered {status}."))?;
    let name = some(&meta, "name").map_or_else(|| "Figma file".to_string(), |n| n.as_str().map_or_else(|| n.write(), str::to_string));
    let answer = |from: &str, tokens: Vec<Value>| object(vec![("name", Value::text(name.as_str())), ("from", Value::text(from)), ("tokens", Value::Arr(tokens))]);
    // A file without variables (or a plan without the API) still has styles.
    let vars = get(net, &format!("/files/{key}/variables/local"), token).ok().and_then(|(_, body)| body);
    let mut from_vars = Vec::new();
    for (_, v) in members(vars.as_ref().and_then(|b| b.get("meta")).and_then(|m| m.get("variables"))) {
        let value = members(v.get("valuesByMode")).first().map(|(_, v)| v);
        let kind = text(v, "resolvedType");
        let name = v.get("name").cloned().unwrap_or(Value::Null);
        match value {
            Some(color @ Value::Obj(_)) if kind == Some("COLOR") && color.get("r").is_some() => from_vars.push(token_of(name, hex(color))),
            Some(Value::Str(s)) if matches!(kind, Some("FLOAT" | "STRING")) => from_vars.push(token_of(name, s.clone())),
            Some(n @ Value::Num(_)) if matches!(kind, Some("FLOAT" | "STRING")) => from_vars.push(token_of(name, n.as_f64().map(Value::number).unwrap_or(Value::Null).write())),
            _ => {}
        }
    }
    if !from_vars.is_empty() {
        from_vars.truncate(400);
        return Ok(answer("variables", from_vars));
    }
    let (_, styles) = get(net, &format!("/files/{key}/styles"), token)?;
    let list: Vec<&Value> = items(styles.as_ref().and_then(|b| b.get("meta")).and_then(|m| m.get("styles"))).iter().filter(|s| matches!(text(s, "style_type"), Some("FILL" | "TEXT"))).take(200).collect();
    if list.is_empty() {
        return Ok(answer("styles", Vec::new()));
    }
    let ids = list.iter().map(|s| text(s, "node_id").unwrap_or("")).collect::<Vec<_>>().join(",");
    let (_, nodes) = get(net, &format!("/files/{key}/nodes?ids={}", encode_component(&ids)), token)?;
    let mut out = Vec::new();
    for s in list {
        let d = text(s, "node_id").and_then(|id| nodes.as_ref()?.get("nodes")?.get(id)?.get("document"));
        let name = s.get("name").cloned().unwrap_or(Value::Null);
        let solid = items(d.and_then(|d| d.get("fills"))).iter().find(|x| text(x, "type") == Some("SOLID") && truthy(x.get("color")));
        if text(s, "style_type") == Some("FILL") {
            if let Some(color) = solid.and_then(|x| x.get("color")) {
                out.push(token_of(name.clone(), hex(color)));
            }
        }
        let family = d.and_then(|d| d.get("style")).and_then(|s| text(s, "fontFamily")).filter(|f| !f.is_empty());
        if let (Some("TEXT"), Some(family)) = (text(s, "style_type"), family) {
            out.push(token_of(Value::Str(format!("{} font-family", name.as_str().unwrap_or(""))), family.to_string()));
        }
    }
    Ok(answer("styles", out))
}

/// `figmaFrame`: the PNG of one frame, from Figma's own hosts only.
///
/// # Errors
/// The text the TypeScript throws.
pub fn figma_frame(net: &dyn Figma, token: &str, key: &str, node: &str) -> Result<Vec<u8>, String> {
    let key = file_key(key)?;
    let (_, body) = get(net, &format!("/images/{key}?ids={}&format=png&scale=2", encode_component(node)), token)?;
    let url = body.as_ref().and_then(|b| b.get("images")).and_then(|i| text(i, node)).filter(|u| !u.is_empty());
    let Some(url) = url else {
        let err = body.as_ref().and_then(|b| text(b, "err"));
        return Err(err.unwrap_or("Figma could not make a picture of that frame. Copy the link of a frame (right-click → Copy link to selection).").to_string());
    };
    let u = Url::parse(url).filter(|u| u.protocol == "https:" && (u.host.ends_with(".amazonaws.com") || u.host.ends_with(".figma.com"))).ok_or("Figma gave an unexpected picture address.")?;
    let res = net.send(Request { url: u.href(), method: "GET", token: None, follow: false, body: None })?;
    if !res.ok() {
        return Err(format!("The picture answered {}.", res.status));
    }
    let said = res.content_length.as_deref().and_then(|n| n.trim().parse::<f64>().ok()).unwrap_or(0.0);
    if said > MAX_IMAGE as f64 || res.body.len() > MAX_IMAGE {
        return Err(TOO_BIG.into());
    }
    if !res.body.starts_with(&[0x89, 0x50, 0x4e, 0x47]) {
        return Err("Figma's answer was not a picture.".into());
    }
    Ok(res.body)
}

/// `figmaComments`: the newest 200, oldest first.
///
/// # Errors
/// The text the TypeScript throws.
pub fn figma_comments(net: &dyn Figma, token: &str, key: &str) -> Result<Value, String> {
    let key = file_key(key)?;
    let (status, body) = get(net, &format!("/files/{key}/comments"), token)?;
    if status == 404 {
        return Err(NO_FILE.into());
    }
    if status == 403 {
        return Err("This token may not read comments: make a token with the \"file comments\" scope.".into());
    }
    let body = body.filter(|b| truthy(Some(b))).ok_or_else(|| format!("Figma answered {status}."))?;
    let mut out: Vec<(String, Value)> = Vec::new();
    for c in items(body.get("comments")) {
        let (Some(id), Some(message)) = (text(c, "id"), text(c, "message")) else { continue };
        let at = text(c, "created_at").unwrap_or("").to_string();
        let author = c.get("user").and_then(|u| text(u, "handle")).map(|h| head(h, 80)).unwrap_or_default();
        let mut one = vec![("id", Value::text(id)), ("message", Value::Str(head(message, 2000))), ("author", Value::Str(author)), ("createdAt", Value::text(at.as_str())), ("resolved", Value::Bool(text(c, "resolved_at").is_some()))];
        if let Some(parent) = text(c, "parent_id").filter(|p| !p.is_empty()) {
            one.push(("replyTo", Value::text(parent)));
        }
        if let Some(node) = c.get("client_meta").and_then(|m| text(m, "node_id")) {
            one.push(("node", Value::text(node)));
        }
        out.push((at, object(one)));
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    let skip = out.len().saturating_sub(200);
    Ok(Value::Arr(out.into_iter().skip(skip).map(|(_, c)| c).collect()))
}

/// `figmaPostComment`: the new comment's id.
///
/// # Errors
/// The text the TypeScript throws.
pub fn figma_post_comment(net: &dyn Figma, token: &str, key: &str, message: &str, reply_to: Option<&str>) -> Result<String, String> {
    let message = head(js::trim(message), 2000);
    if message.is_empty() {
        return Err("Write the comment first.".into());
    }
    let key = file_key(key)?;
    let mut body = vec![("message", Value::Str(message))];
    if let Some(id) = reply_to.filter(|r| !r.is_empty()) {
        body.push(("comment_id", Value::text(id)));
    }
    let res = net.send(Request { url: format!("{API}/files/{key}/comments"), method: "POST", token: Some(token), follow: true, body: Some(object(body).write()) })?;
    match res.status {
        403 => Err("This token may not write comments: make a token with the \"file comments\" write scope.".into()),
        429 => Err(TOO_MANY.into()),
        _ if !res.ok() => Err(format!("Figma answered {}.", res.status)),
        _ => Ok(res.json().as_ref().and_then(|b| text(b, "id")).unwrap_or("").to_string()),
    }
}

/// `figmaNodeTree`: one frame's layers.
///
/// # Errors
/// The text the TypeScript throws.
pub fn figma_node_tree(net: &dyn Figma, token: &str, key: &str, node: &str) -> Result<Value, String> {
    let key = file_key(key)?;
    let (status, body) = get(net, &format!("/files/{key}/nodes?ids={}", encode_component(node)), token)?;
    if status == 404 {
        return Err(NO_FILE.into());
    }
    let doc = body.as_ref().and_then(|b| b.get("nodes")?.get(node)?.get("document")).filter(|d| truthy(Some(d)));
    doc.cloned().ok_or_else(|| "That frame was not found: in Figma right-click the frame → Copy link to selection, and paste that link.".into())
}
