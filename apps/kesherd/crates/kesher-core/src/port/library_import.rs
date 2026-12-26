//! The stored-chat part of the chat import routes (K40), packages/core/src/routes/library.ts over [`ChatStore`]:
//! saving chats read from another app (`ConversationManager.importChats`), the counts, which chats "remove this
//! import" takes, and a chat sent by the phone. Change both sides together.
//!
//! No route here yet, and nothing calls it: saving chats is the live-chat owner's (D5, docs/KESHERD.md), who also
//! keeps what is not in the file (the list in memory, the sync folder's copy, the listeners) and does the removals.
//! The readers of the export files are [`super::library_readers`].
//!
//! An import never writes over a chat: one that is there is skipped, one that cannot be read stops the whole import
//! before anything is written.
#![allow(dead_code)]

use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::path::{Component, Path};

use aws_lc_rs::digest::{digest, SHA256};

use super::library_chats::{leave, set, truthy, Refusal};
use super::Route;
use crate::agent::js;
use crate::json::Value;
use crate::store::api::{ChatRecord, ChatStore};

pub(super) static ROUTES: &[Route] = &[];

/// `EXPORT_SOURCES`.
const SOURCES: [&str; 6] = ["chatgpt", "claude", "gemini", "openwebui", "lmstudio", "jan"];

/// `importedChatId`: the same id for the same chat of the same app, so importing again skips it.
pub(super) fn imported_chat_id(source: &str, original: &str) -> String {
    let mut h = String::new();
    for b in digest(&SHA256, format!("{source}:{original}").as_bytes()).as_ref() {
        let _ = write!(h, "{b:02x}");
    }
    format!("{}-{}-4{}-a{}-{}", &h[..8], &h[8..12], &h[13..16], &h[17..20], &h[20..32])
}

/// `s.slice(0, n)`; a cut through a pair is left to the app, which keeps the half.
fn cut(s: &str, n: usize) -> Result<&str, Refusal> {
    let head = js::head(s, n);
    if head.len() < s.len() && js::len(head) < n {
        return Err(leave("a cut through an emoji"));
    }
    Ok(head)
}

/// What the importing chats become.
#[derive(Debug, Clone, Copy)]
pub(super) struct Target<'a> {
    /// The project the chats go to (the caller has checked it is there).
    pub project_id: Option<&'a str>,
    /// The default chat model, or `""`.
    pub model_id: &'a str,
    /// The user's home folder: a session that ran there, or in a drive's root, is a plain chat.
    pub home: &'a Path,
}

#[derive(Debug, PartialEq)]
pub(super) struct Imported {
    pub added: usize,
    pub skipped: usize,
    pub ids: Vec<String>,
}

fn text<'a>(value: &'a Value, key: &str) -> Result<&'a str, Refusal> {
    value.get(key).and_then(Value::as_str).ok_or_else(|| leave(format!("an imported chat's {key}")))
}

/// The folder a coding session continues in, when it has one that is still there.
fn code_folder<'a>(chat: &'a Value, home: &Path) -> Result<Option<&'a str>, Refusal> {
    let Some(folder) = chat.get("workspace").filter(|w| truthy(Some(w))) else { return Ok(None) };
    let folder = folder.as_str().ok_or_else(|| leave("a folder that is not text"))?;
    let path = Path::new(folder);
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::CurDir | Component::ParentDir)) {
        return Err(leave("a folder not written in full"));
    }
    let broad = path.parent().is_none() || path == home;
    Ok((!broad && path.is_dir()).then_some(folder))
}

/// One chat as `importChats` saves it, without `updatedAt`'s value.
fn record(chat: &Value, id: &str, title: &str, titles: &HashMap<&str, String>, target: Target<'_>) -> Result<Vec<(String, Value)>, Refusal> {
    let (source, created) = (text(chat, "source")?, text(chat, "createdAt")?);
    let Some(Value::Arr(said)) = chat.get("messages") else { return Err(leave("an imported chat's messages")) };
    let mut events = Vec::new();
    let mut messages: Vec<(&str, String)> = Vec::new();
    let mut turn = 0;
    for m in said {
        if matches!(m.get("files"), Some(Value::Arr(files)) if !files.is_empty()) {
            return Err(leave("attached files")); // copying them is the app's
        }
        let (role, said) = (text(m, "role")?, text(m, "text")?);
        let at = match m.get("at") {
            None | Some(Value::Null) => created,
            Some(_) => text(m, "at")?,
        };
        let mut event = vec![("seq".to_string(), Value::number((events.len() + 1) as f64)), ("at".to_string(), Value::text(at))];
        event.push(("type".to_string(), Value::text(match role {
            "user" => "user",
            "assistant" => "assistant",
            _ => return Err(leave("a role")),
        })));
        if role == "assistant" {
            turn += 1;
            event.push(("turn".to_string(), Value::number(f64::from(turn))));
        }
        event.push(("text".to_string(), Value::text(said)));
        events.push(Value::Obj(event));
        match messages.last_mut() {
            Some((last, content)) if *last == role => {
                content.push_str("\n\n");
                content.push_str(said);
            }
            _ => messages.push((role, said.to_string())),
        }
    }
    let folder = code_folder(chat, target.home)?;
    let mut out = Vec::new();
    set(&mut out, "id", Value::text(id));
    set(&mut out, "projectId", target.project_id.map_or(Value::Null, Value::text));
    set(&mut out, "title", Value::text(title));
    set(&mut out, "kind", Value::text(if folder.is_some() { "code" } else { "chat" }));
    if let Some(folder) = folder {
        set(&mut out, "workspace", Value::text(folder));
    }
    set(&mut out, "modelId", Value::text(target.model_id));
    set(&mut out, "mode", Value::text(if folder.is_some() { "ask" } else { "auto-edit" }));
    set(&mut out, "importedFrom", Value::text(source));
    if let Some(branch) = chat.get("branchOf").filter(|b| truthy(Some(b))) {
        let original = text(branch, "originalId")?;
        let parent_title = match titles.get(original) {
            Some(title) => title.clone(),
            None => cut(text(chat, "title")?, 120)?.to_string(),
        };
        let seq = branch.get("seq").ok_or_else(|| leave("a branch without its place"))?;
        set(&mut out, "branchOf", Value::Obj(vec![
            ("id".to_string(), Value::text(imported_chat_id(source, original))),
            ("seq".to_string(), seq.clone()),
            ("title".to_string(), Value::text(parent_title)),
        ]));
    }
    let message = |(role, content): (&str, String)| Value::Obj(vec![("role".to_string(), Value::text(role)), ("content".to_string(), Value::text(content))]);
    set(&mut out, "messages", Value::Arr(messages.into_iter().map(message).collect()));
    set(&mut out, "events", Value::Arr(events));
    set(&mut out, "createdAt", Value::text(created));
    Ok(out)
}

/// `importChats`. Every chat is checked and built before the first is written. `stamp` gives the `updatedAt` of a chat
/// being saved (the app stamps the time of the save).
pub(super) fn import_chats(store: &mut dyn ChatStore, chats: &[Value], target: Target<'_>, stamp: &mut dyn FnMut(&str) -> String) -> Result<Imported, Refusal> {
    let mut done = Imported { added: 0, skipped: 0, ids: Vec::new() };
    let mut titles: HashMap<&str, String> = HashMap::new();
    let mut new: Vec<(String, Vec<(String, Value)>)> = Vec::new();
    let mut taken = HashSet::new();
    for chat in chats {
        let original = text(chat, "originalId")?;
        let id = imported_chat_id(text(chat, "source")?, original);
        done.ids.push(id.clone());
        let title = if truthy(chat.get("branchOf")) { format!("{} ↳", cut(text(chat, "title")?, 116)?) } else { cut(text(chat, "title")?, 120)?.to_string() };
        titles.insert(original, title.clone());
        if !taken.insert(id.clone()) || store.get(&id).map_err(leave)?.is_some() {
            done.skipped += 1;
            continue;
        }
        let members = record(chat, &id, &title, &titles, target)?;
        new.push((id, members));
    }
    for (id, mut members) in new {
        set(&mut members, "updatedAt", Value::text(stamp(&id)));
        store.save(ChatRecord(Value::Obj(members))).map_err(leave)?;
        done.added += 1;
    }
    Ok(done)
}

/// `GET /api/import/chats/counts`: the chats of each app, in the list's order.
pub(super) fn counts(store: &dyn ChatStore) -> Result<Value, Refusal> {
    let mut counts: Vec<(String, u32)> = Vec::new();
    for chat in store.summaries(None).map_err(leave)? {
        let Some(from) = chat.get("importedFrom").filter(|f| truthy(Some(f))) else { continue };
        let from = from.as_str().ok_or_else(|| leave("an import source that is not text"))?;
        match counts.iter_mut().find(|(name, _)| name == from) {
            Some((_, n)) => *n += 1,
            None => counts.push((from.to_string(), 1)),
        }
    }
    let counts = counts.into_iter().map(|(name, n)| (name, Value::number(f64::from(n)))).collect();
    Ok(Value::Obj(vec![("counts".to_string(), Value::Obj(counts))]))
}

/// Which chats `DELETE /api/import/chats?source=` removes. That it came from this computer is the app's check.
pub(super) fn imported_from(store: &dyn ChatStore, source: &str) -> Result<Vec<String>, Refusal> {
    if !SOURCES.contains(&source) {
        return Err(Refusal::Bad("Which import?"));
    }
    let chats = store.summaries(None).map_err(leave)?;
    Ok(chats
        .iter()
        .filter(|c| c.get("importedFrom").and_then(Value::as_str) == Some(source))
        .filter_map(|c| c.get("id").and_then(Value::as_str).map(str::to_string))
        .collect())
}

/// `POST /api/import/phone-chat`: the chat to hand to [`import_chats`]. `now` is the time, as `toISOString` writes it.
pub(super) fn phone_chat(body: &Value, now: &str) -> Result<Value, Refusal> {
    let optional = |key| match body.get(key) {
        None | Some(Value::Null) => Ok(""),
        Some(Value::Str(s)) => Ok(s.as_str()),
        Some(_) => Err(leave(format!("a {key} that is not text"))),
    };
    let all = match body.get("messages") {
        Some(Value::Arr(all)) => all.as_slice(),
        _ => &[],
    };
    let mut said = Vec::new();
    for m in all {
        if *m == Value::Null {
            return Err(leave("an empty message"));
        }
        let role = m.get("role").and_then(Value::as_str).filter(|r| matches!(*r, "user" | "assistant"));
        let content = m.get("content").and_then(Value::as_str).filter(|c| !js::trim(c).is_empty());
        if let (Some(role), Some(content)) = (role, content) {
            said.push((role, content));
        }
    }
    let said = &said[said.len().saturating_sub(200)..];
    if said.is_empty() {
        return Err(Refusal::Bad("The chat has no messages."));
    }
    let messages = said
        .iter()
        .map(|(role, content)| Ok(Value::Obj(vec![("role".to_string(), Value::text(*role)), ("text".to_string(), Value::text(cut(content, 20_000)?))])))
        .collect::<Result<Vec<_>, Refusal>>()?;
    let original = format!("{}:{}", cut(optional("id")?, 80)?, said.len());
    let title = cut(js::trim(optional("title")?), 120)?;
    let mut chat = Vec::new();
    set(&mut chat, "source", Value::text("phone"));
    set(&mut chat, "originalId", Value::text(original));
    set(&mut chat, "title", Value::text(if title.is_empty() { "From the phone" } else { title }));
    set(&mut chat, "createdAt", Value::text(now));
    set(&mut chat, "messages", Value::Arr(messages));
    Ok(Value::Obj(chat))
}

#[cfg(test)]
#[path = "../library_replay_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "../library_import_tests.rs"]
mod import_tests;
