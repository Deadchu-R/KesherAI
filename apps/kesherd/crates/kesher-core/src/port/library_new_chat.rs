//! `POST /api/conversations` (routes/library.ts and `ConversationManager.create`) over [`Library`]. Change both sides
//! together.
//!
//! Nothing calls it: the sessions make chats. A persona, a worktree, a named environment and the words for "no model"
//! need the app, so a request with one is left to it ([`Denied::Leave`]) and nothing is written.
#![allow(dead_code)]

use super::library_projects::{assert_folder, Denied};
use super::Route;
use crate::agent::js;
use crate::json::Value;
use crate::store::library::{Library, Owner};

pub(super) static ROUTES: &[Route] = &[];

#[cfg(test)]
#[path = "../library_summaries_tests.rs"]
mod summaries;

/// The settings a new chat starts from.
pub(super) struct Defaults<'a> {
    /// The default chat model.
    pub model: Option<&'a str>,
    /// `autoRoute.defaultAuto`.
    pub auto: bool,
    /// `gate.defaultForNew`.
    pub gate: bool,
}

/// A member the app would take as set: a non-empty text.
fn text<'a>(body: &'a Value, key: &str) -> Result<Option<&'a str>, Denied> {
    match body.get(key) {
        None | Some(Value::Null | Value::Bool(false)) => Ok(None),
        Some(Value::Str(s)) => Ok(Some(s.as_str()).filter(|s| !s.is_empty())),
        Some(_) => Err(Denied::Leave("a member that is not text")),
    }
}

fn flag(body: &Value, key: &str) -> Option<bool> {
    match body.get(key) {
        Some(Value::Bool(b)) => Some(*b),
        _ => None,
    }
}

fn bad(message: &str) -> Denied {
    Denied::Answer(400, message.to_string())
}

/// The title as the route cuts it: trimmed, 200 UTF-16 units.
fn title(body: &Value) -> Result<Option<String>, Denied> {
    let Some(t) = body.get("title").and_then(Value::as_str).map(js::trim).filter(|t| !t.is_empty()) else { return Ok(None) };
    let units: Vec<u16> = t.encode_utf16().take(200).collect();
    String::from_utf16(&units).map(Some).map_err(|_| Denied::Leave("a title cut inside a character"))
}

/// Makes and saves a chat; the answer is its summary.
pub(super) fn new_chat<O: Owner>(library: &mut Library<O>, id: &str, body: &Value, now: &str, defaults: &Defaults<'_>) -> Result<Value, Denied> {
    let mode = text(body, "mode")?;
    if mode.is_some_and(|m| !matches!(m, "plan" | "ask" | "auto-edit" | "auto")) {
        return Err(bad("Unknown mode"));
    }
    let code = body.get("kind").and_then(Value::as_str) == Some("code");
    if text(body, "personaId")?.is_some() {
        return Err(Denied::Leave("a persona"));
    }
    if code && (flag(body, "worktree") == Some(true) || body.get("environment").and_then(Value::as_str).is_some()) {
        return Err(Denied::Leave("a worktree or a code environment"));
    }
    let asked = text(body, "modelId")?;
    let model = asked.or(defaults.model).ok_or(Denied::Leave("no model"))?;
    let project_id = text(body, "projectId")?;
    let project = match project_id {
        Some(p) => Some(library.project(p).ok_or_else(|| bad("That project does not exist."))?),
        None => None,
    };
    let workspace = text(body, "workspace")?;
    let folder = if code {
        let folder = workspace.or_else(|| project.and_then(|p| p.get("workspace")).and_then(Value::as_str).filter(|f| !f.is_empty()));
        let folder = folder.ok_or_else(|| bad("A code conversation needs a project folder."))?;
        assert_folder(folder)?;
        Some(folder.to_string())
    } else {
        None
    };
    let title = title(body)?.unwrap_or_else(|| if code { "New code session" } else { "New chat" }.to_string());
    let kind = if code { "code" } else { "chat" };
    let mode = mode.unwrap_or(if code { "ask" } else { "auto-edit" });
    // `projectId` stays as asked: an empty text is kept.
    let project_member = body.get("projectId").filter(|v| v.as_str().is_some()).cloned().unwrap_or(Value::Null);

    let mut members: Vec<(&str, Value)> = vec![
        ("id", Value::text(id)),
        ("projectId", project_member),
        ("title", Value::Str(title)),
        ("kind", Value::text(kind)),
        ("modelId", Value::text(model)),
        ("mode", Value::text(mode)),
    ];
    if let Some(workspace) = workspace {
        members.push(("workspace", Value::text(workspace)));
    }
    if let Some(folder) = folder {
        members.push(("envFolder", Value::Str(folder)));
    }
    for key in ["incognito", "test"] {
        if flag(body, key) == Some(true) {
            members.push((key, Value::Bool(true)));
        }
    }
    let gate = !code && flag(body, "gate").unwrap_or(defaults.gate && asked.is_none() && flag(body, "auto") != Some(false));
    let auto = !code && flag(body, "auto").unwrap_or(defaults.auto && asked.is_none());
    if auto {
        members.push(("auto", Value::Bool(true)));
    }
    // A gate chat is an `auto` chat.
    if gate {
        members.push(("gate", Value::Bool(true)));
        if !auto {
            members.push(("auto", Value::Bool(true)));
        }
    }
    members.push(("messages", Value::Arr(Vec::new())));
    members.push(("events", Value::Arr(Vec::new())));
    members.push(("createdAt", Value::text(now)));
    members.push(("updatedAt", Value::text(now)));
    let chat = Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect());
    library.save_chat(&chat, now).map_err(|why| Denied::Answer(400, why))?;
    library.summary(id).cloned().ok_or(Denied::Leave("a chat that was not listed"))
}
