//! The stored-chat part of the chat routes (K37), packages/core/src/routes/library.ts over [`ChatStore`]: the list,
//! which test chats the cleanup removes, and a chat's `PATCH` (its checks and what it changes in the file). Change
//! both sides together.
//!
//! No route here. The chat owner calls [`patch_text`] for a chat with no open session (`port/chat_owner.rs`); the rest
//! answers from the app's memory and moves with the sessions (D5, docs/KESHERD.md). The owner keeps what is not in the file: it stamps `updatedAt`, changes the
//! open session (model, prompt, tools), and deletes a chat with its runs, checkpoints and worktree. It must also make
//! a change to an open chat through its session, never from the file alone.
//!
//! [`Refusal::Leave`] means "leave it to the TypeScript"; nothing was written.
#![allow(dead_code)]

use super::Route;
use crate::agent::js;
use crate::json::Value;
use crate::sessions_usage::iso_ms;
use crate::store::api::{ChatRecord, ChatStore};
use crate::store::summaries::members;

pub(super) static ROUTES: &[Route] = &[];

/// Why an operation was not done.
#[derive(Debug, Clone, PartialEq)]
pub(super) enum Refusal {
    /// The app's own 400, with its message.
    Bad(&'static str),
    /// The TypeScript answers: something here would not be done as it does it.
    Leave(String),
}

pub(super) fn leave(why: impl Into<String>) -> Refusal {
    Refusal::Leave(why.into())
}

/// JavaScript's truthiness.
pub(super) fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Num(n)) => n.parse::<f64>().is_ok_and(|n| n != 0.0),
        Some(Value::Str(s)) => !s.is_empty(),
        Some(Value::Arr(_) | Value::Obj(_)) => true,
    }
}

fn is_true(chat: &Value, key: &str) -> bool {
    chat.get(key) == Some(&Value::Bool(true))
}

/// The query of `GET /api/conversations`.
#[derive(Debug, Default, Clone, Copy)]
pub(super) struct ListQuery<'a> {
    pub project_id: Option<&'a str>,
    pub runs: Option<&'a str>,
    pub test: Option<&'a str>,
    pub limit: Option<&'a str>,
}

/// `GET /api/conversations`.
pub(super) fn list(store: &dyn ChatStore, query: ListQuery<'_>) -> Result<Vec<Value>, Refusal> {
    let project = query.project_id.map(|p| (p != "none").then_some(p));
    shown(store.summaries(project).map_err(Refusal::Leave)?, query)
}

/// What the list route keeps of the chats of the asked project, already newest first.
pub(super) fn shown(mut chats: Vec<Value>, query: ListQuery<'_>) -> Result<Vec<Value>, Refusal> {
    let only_runs = query.runs == Some("only");
    let limit = match query.limit.filter(|_| only_runs) {
        None => None,
        Some(raw) => {
            let digits = !raw.is_empty() && raw.bytes().all(|b| b.is_ascii_digit());
            let limit = raw.parse::<usize>().ok().filter(|n| digits && (1..=500).contains(n));
            Some(limit.ok_or(Refusal::Bad("limit must be a whole number from 1 to 500."))?)
        }
    };
    chats.retain(|c| {
        let run = truthy(c.get("run"));
        let listed = if only_runs { run && !truthy(c.get("archived")) } else { query.runs == Some("1") || !run };
        listed && (query.test != Some("1") || is_true(c, "test"))
    });
    chats.truncate(limit.unwrap_or(usize::MAX));
    Ok(chats)
}

/// `cleanupHours` of packages/core/src/test-chats.ts.
fn cleanup_hours(value: Option<&Value>) -> Result<f64, Refusal> {
    let hours = match value {
        None | Some(Value::Null) => Some(12.0),
        Some(v) => v.as_f64().filter(|h| h.is_finite() && *h >= 0.0 && *h <= 24.0 * 365.0),
    };
    hours.ok_or(Refusal::Bad("olderThanHours is a number of hours (0 or more)."))
}

/// Which chats `POST /api/conversations/cleanup-tests` removes (`testChatsToClean`): the ids only, as deleting a chat
/// is the owner's. `now` is in milliseconds. A creation time not written as `toISOString` writes it keeps the chat.
pub(super) fn cleanup_plan(store: &dyn ChatStore, body: Option<&Value>, now: f64) -> Result<Vec<String>, Refusal> {
    let before = now - cleanup_hours(body.and_then(|b| b.get("olderThanHours")))? * 3_600_000.0;
    let old = |c: &Value| {
        let at = c.get("createdAt").and_then(Value::as_str).filter(|t| t.ends_with('Z'));
        at.and_then(|t| iso_ms(t.as_bytes())).is_some_and(|at| at <= before)
    };
    let chats = store.summaries(None).map_err(leave)?;
    Ok(chats
        .iter()
        .filter(|c| is_true(c, "test") && !is_true(c, "pinned") && old(c))
        .filter_map(|c| c.get("id").and_then(Value::as_str).map(str::to_string))
        .collect())
}

/// A chat's `PATCH` body that passed the route's checks.
#[derive(Debug)]
pub(super) struct Patch<'a>(&'a [(String, Value)]);

impl<'a> Patch<'a> {
    fn get(&self, key: &str) -> Option<&'a Value> {
        self.0.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }
}

fn one_of(value: Option<&Value>, allowed: &[&str]) -> bool {
    value.and_then(Value::as_str).is_some_and(|v| allowed.contains(&v))
}

fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `^(mcp:)?[\w.-]{1,64}$`.
fn tool_switch(value: &Value) -> bool {
    let Some(text) = value.as_str() else { return false };
    let name = text.strip_prefix("mcp:").unwrap_or(text);
    (1..=64).contains(&name.len()) && name.chars().all(|c| word(c) || c == '.' || c == '-')
}

/// `cleanRunChoice` of packages/shared/src/cluster-choice.ts.
fn run_choice(value: &Value) -> bool {
    let device = |d: &str| (1..=80).contains(&d.len()) && d.chars().all(|c| word(c) || c == '-');
    value.as_str().is_some_and(|v| v == "here" || v.strip_prefix("device-").is_some_and(device))
}

/// The checks of `PATCH /api/conversations/:id`, in the route's order. A new model is left to the app: it needs the
/// model registry.
pub(super) fn check_patch(body: &Value) -> Result<Patch<'_>, Refusal> {
    let Value::Obj(members) = body else { return Err(leave("the body is not an object")) };
    if members.iter().enumerate().any(|(i, (k, _))| members[..i].iter().any(|(other, _)| other == k)) {
        return Err(leave("a member twice"));
    }
    let patch = Patch(members);
    let bad = |wrong: bool, message: &'static str| if wrong { Err(Refusal::Bad(message)) } else { Ok(()) };
    let mode = patch.get("mode");
    bad(truthy(mode) && !one_of(mode, &["plan", "ask", "auto-edit", "auto"]), "Unknown mode")?;
    let teammate = |m: &Value| m.get("modelId").and_then(Value::as_str).is_some() && one_of(m.get("role"), &["planner", "reviewer"]);
    let team = patch.get("team").filter(|t| truthy(Some(t)));
    bad(team.is_some_and(|t| !matches!(t, Value::Arr(all) if all.iter().all(teammate))), "A teammate needs a modelId and the role planner or reviewer.")?;
    let group = patch.get("group").filter(|g| truthy(Some(g)));
    bad(group.is_some_and(|g| !matches!(g, Value::Arr(all) if all.len() <= 8 && all.iter().all(|x| x.as_str().is_some()))), "A group is a list of up to 8 persona ids.")?;
    let tools_off = patch.get("toolsOff");
    bad(tools_off.is_some_and(|t| !matches!(t, Value::Arr(all) if all.len() <= 64 && all.iter().all(tool_switch))), "toolsOff is a list of tool group ids and mcp:<server> keys.")?;
    let unless_null = |key| patch.get(key).filter(|v| **v != Value::Null);
    bad(unless_null("thinking").is_some_and(|v| !one_of(Some(v), &["off", "low", "high"])), "thinking is off, low, high or null.")?;
    bad(unless_null("debate").is_some_and(|v| !one_of(Some(v), &["on", "off"])), "debate is on, off or null.")?;
    bad(unless_null("runOn").is_some_and(|v| !run_choice(v)), "runOn is here, a device-… id or null.")?;
    for (key, message) in [
        ("archived", "archived is true or false."),
        ("test", "test is true or false."),
        ("pinned", "pinned is true or false."),
        ("auto", "auto is true or false."),
        ("gate", "gate is true or false."),
    ] {
        bad(patch.get(key).is_some_and(|v| !matches!(v, Value::Bool(_))), message)?;
    }
    bad(patch.get("title").is_some_and(|v| v.as_str().is_none()), "title must be text")?;
    if truthy(patch.get("modelId")) {
        return Err(leave("a new model"));
    }
    if patch.get("personaId").is_some_and(|p| truthy(Some(p)) && p.as_str().is_none()) {
        return Err(leave("a persona id that is not text"));
    }
    Ok(patch)
}

/// Changes a member where it is, or adds it last.
pub(super) fn set(members: &mut Vec<(String, Value)>, key: &str, value: Value) {
    match members.iter_mut().find(|(k, _)| k == key) {
        Some(member) => member.1 = value,
        None => members.push((key.to_string(), value)),
    }
}

fn remove(members: &mut Vec<(String, Value)>, key: &str) {
    members.retain(|(k, _)| k != key);
}

/// Takes a member off and, when there is a value, adds it last (`const { key, ...without } = next`).
fn move_last(members: &mut Vec<(String, Value)>, key: &str, value: Option<Value>) {
    remove(members, key);
    members.extend(value.map(|v| (key.to_string(), v)));
}

/// `cleanWebPrefs`'s list of sites.
fn sites(value: Option<&Value>) -> Result<Vec<Value>, Refusal> {
    let raw: Vec<String> = match value {
        Some(Value::Arr(all)) => all
            .iter()
            .map(|d| match d {
                Value::Str(s) => Ok(s.clone()),
                Value::Null | Value::Bool(_) | Value::Num(_) => Ok(String::new()), // never a site
                _ => Err(leave("a site that is not text")),
            })
            .collect::<Result<_, _>>()?,
        // `/[\s,]+/`: the empty pieces are never sites.
        Some(Value::Str(s)) => s.split(|c: char| c == ',' || js::trim(c.encode_utf8(&mut [0; 4])).is_empty()).map(str::to_string).collect(),
        _ => Vec::new(),
    };
    let mut out: Vec<Value> = Vec::new();
    for d in raw {
        let d = js::trim(&d).to_lowercase();
        let d = d.strip_prefix("https://").or_else(|| d.strip_prefix("http://")).unwrap_or(&d);
        let mut d = d.strip_prefix("www.").unwrap_or(d);
        if let Some((host, path)) = d.split_once('/') {
            if !path.contains(['\n', '\r', '\u{2028}', '\u{2029}']) {
                d = host;
            }
        }
        let fine = d.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '-')
            && d.rsplit_once('.').is_some_and(|(name, end)| !name.is_empty() && end.len() >= 2 && end.bytes().all(|b| b.is_ascii_lowercase()));
        let site = Value::text(d);
        if fine && out.len() < 30 && !out.contains(&site) {
            out.push(site);
        }
    }
    Ok(out)
}

/// `cleanWebPrefs`; `None` when nothing is left.
fn web_prefs(value: &Value) -> Result<Option<Value>, Refusal> {
    let mut out = Vec::new();
    for key in ["only", "never"] {
        let list = sites(value.get(key))?;
        if !list.is_empty() {
            out.push((key.to_string(), Value::Arr(list)));
        }
    }
    if one_of(value.get("depth"), &["quick", "deep"]) {
        out.extend(value.get("depth").map(|d| ("depth".to_string(), d.clone())));
    }
    if value.get("tor") == Some(&Value::Bool(false)) {
        out.push(("tor".to_string(), Value::Bool(false)));
    }
    Ok((!out.is_empty()).then_some(Value::Obj(out)))
}

/// `cleanBar`; `None` when nothing is left.
fn bar(value: &Value) -> Result<Option<Value>, Refusal> {
    let Value::Obj(members) = value else { return Ok(None) };
    // JavaScript moves number-like keys to the front.
    if members.iter().any(|(k, _)| !k.is_empty() && k.bytes().all(|b| b.is_ascii_digit())) {
        return Err(leave("a numbered bar key"));
    }
    let name = |k: &str| (1..=60).contains(&k.len()) && k.chars().all(|c| word(c) || c == '/' || c == '-');
    let out: Vec<(String, Value)> = members.iter().filter(|(k, v)| name(k) && matches!(v, Value::Bool(_))).take(40).cloned().collect();
    Ok((!out.is_empty()).then_some(Value::Obj(out)))
}

/// What `ConversationManager.update` and the route change in the chat's file. `updatedAt` is the caller's to stamp.
pub(super) fn apply_patch(chat: &ChatRecord, patch: &Patch<'_>) -> Result<ChatRecord, Refusal> {
    let Value::Obj(members) = &chat.0 else { return Err(leave("a chat that is not an object")) };
    let mut m = members.clone();
    // An empty mode keeps the session's.
    for key in ["title", "mode", "projectId", "team", "group"] {
        if let Some(value) = patch.get(key).filter(|v| key != "mode" || truthy(Some(v))) {
            set(&mut m, key, value.clone());
        }
    }
    for (key, clean) in [("web", web_prefs as fn(&Value) -> _), ("bar", bar)] {
        if let Some(value) = patch.get(key) {
            match clean(value)? {
                Some(value) => set(&mut m, key, value),
                None => remove(&mut m, key),
            }
        }
    }
    if let Some(Value::Arr(all)) = patch.get("toolsOff") {
        let mut once: Vec<Value> = Vec::new();
        for tool in all {
            if !once.contains(tool) {
                once.push(tool.clone());
            }
        }
        set(&mut m, "toolsOff", Value::Arr(once));
    }
    let on = |key| patch.get(key).map(|v| (*v == Value::Bool(true)).then_some(Value::Bool(true)));
    if let Some(auto) = on("auto") {
        let off = auto.is_none();
        move_last(&mut m, "auto", auto);
        if off {
            remove(&mut m, "gate");
        }
    }
    if let Some(gate) = on("gate") {
        let is_on = gate.is_some();
        move_last(&mut m, "gate", gate);
        if is_on {
            set(&mut m, "auto", Value::Bool(true));
        }
    }
    for key in ["thinking", "debate", "runOn"] {
        if let Some(value) = patch.get(key) {
            move_last(&mut m, key, truthy(Some(value)).then(|| value.clone()));
        }
    }
    for key in ["test", "pinned", "archived"] {
        if let Some(value) = on(key) {
            move_last(&mut m, key, value);
        }
    }
    if let Some(persona) = patch.get("personaId") {
        move_last(&mut m, "personaId", truthy(Some(persona)).then(|| persona.clone()));
    }
    Ok(ChatRecord(Value::Obj(m)))
}

/// The route's check and `ConversationManager.update` for a whole chat: [`check_patch`] and [`apply_patch`], and the
/// model, which the app sets in its place. A live session's model, prompt and tools are the sessions' to change.
pub(super) fn update_chat(chat: &Value, body: &Value) -> Result<Value, Refusal> {
    let Value::Obj(members) = body else { return Err(leave("a body that is not an object")) };
    let model = match body.get("modelId") {
        Some(Value::Str(id)) if !id.is_empty() => Some(id.clone()),
        Some(value) if truthy(Some(value)) => return Err(leave("a model that is not text")),
        _ => None,
    };
    let rest = Value::Obj(members.iter().filter(|(k, _)| k != "modelId").cloned().collect());
    let mut next = apply_patch(&ChatRecord(chat.clone()), &check_patch(&rest)?)?.0;
    if let (Some(model), Value::Obj(m)) = (model, &mut next) {
        set(m, "modelId", Value::Str(model));
    }
    Ok(next)
}

/// [`check_patch`] and [`apply_patch`] over the chat file's own text: only what the patch changes is written anew,
/// every other member keeps its bytes. `updatedAt` is the caller's to stamp.
pub(super) fn patch_text(text: &str, body: &str) -> Result<String, Refusal> {
    // Half a surrogate pair would be read as U+FFFD; the NUL marks the file's own values below.
    if ["\\ud", "\\uD", "\\u0000"].iter().any(|escape| body.contains(escape)) {
        return Err(leave("a character only the app writes"));
    }
    let body = Value::parse(body).ok_or_else(|| leave("a body that is not JSON"))?;
    let patch = check_patch(&body)?;
    let members = members(text).ok_or_else(|| leave("not a chat's text"))?;
    let marks = members.iter().enumerate().map(|(i, (key, _))| (key.to_string(), Value::Str(format!("\0{i}"))));
    let Value::Obj(next) = apply_patch(&ChatRecord(Value::Obj(marks.collect())), &patch)?.0 else { return Err(leave("not an object")) };
    let mut out = String::from("{");
    for (i, (key, value)) in next.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.extend(["\"", key, "\":"]);
        match value.as_str().and_then(|v| v.strip_prefix('\0')).and_then(|n| n.parse::<usize>().ok()) {
            Some(n) => out.push_str(members.get(n).ok_or_else(|| leave("an unknown member"))?.1),
            None => out.push_str(&value.write()),
        }
    }
    out.push('}');
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::api::FakeChatStore;

    fn parse(text: &str) -> Value {
        Value::parse(text).unwrap()
    }

    #[test]
    fn a_cleanup_keeps_what_it_cannot_date() {
        let mut store = FakeChatStore::default();
        for text in [
            r#"{"id":"old","test":true,"createdAt":"2020-01-01T00:00:00.000Z"}"#,
            r#"{"id":"pinned","test":true,"pinned":true,"createdAt":"2020-01-01T00:00:00.000Z"}"#,
            r#"{"id":"mine","createdAt":"2020-01-01T00:00:00.000Z"}"#,
            r#"{"id":"local","test":true,"createdAt":"2020-01-01T00:00:00"}"#,
            r#"{"id":"none","test":true}"#,
        ] {
            store.save(ChatRecord(parse(text))).unwrap();
        }
        assert_eq!(cleanup_plan(&store, None, 1.9e12).unwrap(), ["old"]);
    }

    #[test]
    fn a_patch_of_the_text_keeps_every_other_byte() {
        let chat = r#"{"id":"c","title":"a","messages":[{"text":"\ud800 }\"","n":1.50e1}],"archived":true,"updatedAt":"old"}"#;
        let next = patch_text(chat, r#"{"title":"b","archived":false,"pinned":true}"#).unwrap();
        assert_eq!(next, r#"{"id":"c","title":"b","messages":[{"text":"\ud800 }\"","n":1.50e1}],"updatedAt":"old","pinned":true}"#);
        for body in [r#"{"title":"\ud800"}"#, r#"{"modelId":"x/y"}"#, "nope"] {
            assert!(matches!(patch_text(chat, body), Err(Refusal::Leave(_))), "{body}");
        }
    }

    #[test]
    fn a_patch_that_needs_the_app_is_left_to_it() {
        for text in [r#"{"modelId":"x/y"}"#, r#"{"title":"a","title":"b"}"#, r#"[1]"#] {
            assert!(matches!(check_patch(&parse(text)), Err(Refusal::Leave(_))), "{text}");
        }
        let chat = ChatRecord(parse(r#"{"id":"c"}"#));
        let body = parse(r#"{"bar":{"1":true}}"#);
        assert!(matches!(apply_patch(&chat, &check_patch(&body).unwrap()), Err(Refusal::Leave(_))));
    }
}
