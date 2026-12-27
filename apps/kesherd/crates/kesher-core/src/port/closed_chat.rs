//! Reads of a chat that is not open in the app (stage E of D5): `GET /api/watch/chats/:id` (K89, the last messages
//! only; the app adds the title and whether it works), `GET /api/runs/:id/transcript` (K90),
//! `GET /api/conversations/:id/peek` and `/handoff` (K37; the app adds the handoff's title), as `watchChatMessages`
//! (packages/core/src/routes/watch-chats.ts), `transcriptOf` / `runActivity` (packages/core/src/runs.ts),
//! `peekMessages` and `handoffMessages` (routes/library.ts) answer them from `library/conversations/<id>.json`, and
//! `GET /api/conversations/:id/export` (K39; the app writes the date, in both languages, and the headers). Read-only: the app stays the one writer. Change both sides together. The app asks
//! only when the chat has no events in memory, so no approval of it is waiting. A multi-MB chat is then parsed here and
//! not on the app's event loop. Anything JavaScript could answer otherwise is declined.
//!
//! The one path from the request is the app's data folder, and the chat's file in it is asked of [`guard::readable`].

use std::io::Read;

use crate::api::{Host, Json, Request, Response};
use crate::chat_export;
use crate::guard;
use crate::store_files::{as_javascript, is_id};

use super::{header_text, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/watch/chats/:id", handle: |req, host| watch(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/runs/:id/transcript", handle: |req, host| transcript(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/conversations/:id/peek", handle: |req, host| peek(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/conversations/:id/handoff", handle: |req, host| handoff(req, host).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/conversations/:id/export", handle: |req, host| export(req, host).unwrap_or_else(Response::declined) },
];

/// The most a chat file may be, packed and unpacked.
const MAX_CHAT: usize = 256 * 1024 * 1024;

/// A saved chat (gzip or plain, as `readJson` of library.ts reads it).
fn chat(req: &Request<'_>, host: &dyn Host) -> Option<Vec<(String, Json)>> {
    let id = req.param("id").filter(|id| is_id(id, 100))?;
    let data = host.data_dir()?;
    let file = data.join("library").join("conversations").join(format!("{id}.json"));
    if !guard::readable(Some(data), &file) {
        return None;
    }
    let mut bytes = Vec::new();
    std::fs::File::open(file).ok()?.take(MAX_CHAT as u64 + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() > MAX_CHAT {
        return None;
    }
    if bytes.starts_with(&[0x1f, 0x8b]) {
        bytes = crate::gzip::gunzip(&bytes, MAX_CHAT)?;
    }
    match Json::parse(std::str::from_utf8(&bytes).ok()?)? {
        Json::Obj(members) => Some(members),
        _ => None,
    }
}

/// The events of a saved chat.
pub(super) fn events(req: &Request<'_>, host: &dyn Host) -> Option<Vec<Json>> {
    match chat(req, host)?.into_iter().find(|(k, _)| k == "events")?.1 {
        Json::Arr(events) if events.iter().all(|e| matches!(e, Json::Obj(_))) => Some(events),
        _ => None,
    }
}

/// `text.slice(0, max)`: `None` when the cut would split a character.
pub(super) fn slice(text: &str, max: usize) -> Option<String> {
    String::from_utf16(&text.encode_utf16().take(max).collect::<Vec<_>>()).ok()
}

pub(super) fn text<'a>(value: &'a Json, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

fn line(role: &str, text: String) -> Json {
    Json::Obj(vec![("role".into(), Json::text(role)), ("text".into(), Json::text(text))])
}

/// An answer, unless it holds U+FFFD, which may stand for half a surrogate pair.
pub(super) fn answer(members: Vec<(&str, Json)>) -> Option<Response> {
    let response = Response::ok(&Json::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect()));
    (!response.body.contains('\u{fffd}')).then_some(response)
}

/// What `trim()` and `\s` count as space in JavaScript.
pub(super) fn space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

/// `text.replace(/```[\s\S]*?```/g, " [code] ").replace(/\s+/g, " ").trim()`.
fn one_line(text: &str) -> String {
    let mut plain = String::new();
    let mut rest = text;
    while let Some(open) = rest.find("```") {
        let Some(close) = rest[open + 3..].find("```") else { break };
        plain.push_str(&rest[..open]);
        plain.push_str(" [code] ");
        rest = &rest[open + 3 + close + 3..];
    }
    plain.push_str(rest);
    plain.split(space).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ")
}

/// The last three messages, as `peekMessages` gives them.
fn peek_messages(events: &[Json]) -> Option<Vec<Json>> {
    let mut out = Vec::new();
    for e in events.iter().rev() {
        if out.len() >= 3 {
            break;
        }
        let Some(who @ ("user" | "assistant")) = text(e, "type") else { continue };
        let said = text(e, "text")?;
        if said.trim_matches(space).is_empty() {
            continue;
        }
        out.push(Json::Obj(vec![("who".into(), Json::text(who)), ("text".into(), Json::text(slice(&one_line(said), 240)?))]));
    }
    out.reverse();
    Some(out)
}

/// The last messages, as `handoffMessages` gives them: at most 12, within 12000 UTF-16 units.
fn handoff_messages(events: &[Json]) -> Option<Vec<Json>> {
    let mut out = Vec::new();
    let mut room: usize = 12_000;
    for e in events.iter().rev() {
        if out.len() >= 12 || room <= 200 {
            break;
        }
        let Some(role @ ("user" | "assistant")) = text(e, "type") else { continue };
        let said = text(e, "text")?.trim_matches(space);
        if said.is_empty() {
            continue;
        }
        let said = slice(said, room.min(4000))?;
        room -= said.encode_utf16().count();
        out.push(Json::Obj(vec![("role".into(), Json::text(role)), ("content".into(), Json::text(said))]));
    }
    out.reverse();
    Some(out)
}

/// `WATCH_MESSAGES` and `WATCH_MESSAGE_CHARS`.
const WATCH_MESSAGES: usize = 6;
const WATCH_CHARS: usize = 600;

fn watch_messages(events: &[Json]) -> Option<Vec<Json>> {
    let mut out = Vec::new();
    for e in events.iter().rev() {
        if out.len() >= WATCH_MESSAGES {
            break;
        }
        let Some(role @ ("user" | "assistant")) = text(e, "type") else { continue };
        let said = text(e, "text")?.trim_matches(space);
        if said.is_empty() {
            continue;
        }
        let said = if said.encode_utf16().count() > WATCH_CHARS { slice(said, WATCH_CHARS - 1)? + "…" } else { said.to_string() };
        out.push(line(role, said));
    }
    out.reverse();
    Some(out)
}

/// `TRANSCRIPT_LINES`.
const TRANSCRIPT_LINES: usize = 300;

/// `[i.path, …].find((v) => typeof v === "string")`.
const TARGETS: [&str; 6] = ["path", "file", "command", "query", "pattern", "url"];

fn input(event: &Json) -> Option<&Json> {
    event.get("input").filter(|i| matches!(i, Json::Obj(_)))
}

fn transcript_lines(events: &[Json]) -> Option<Vec<Json>> {
    let mut out = Vec::new();
    // Newest first, so only the lines that are sent are cut.
    for e in events.iter().rev() {
        if out.len() >= TRANSCRIPT_LINES {
            break;
        }
        out.push(match text(e, "type") {
            Some("user") => line("user", slice(text(e, "text")?, 4000)?),
            Some("assistant") => line("assistant", slice(text(e, "text")?, 8000)?),
            Some("tool_call") => {
                let i = input(e)?;
                let name = text(e, "name")?;
                match TARGETS.iter().find_map(|k| text(i, k)).filter(|t| !t.is_empty()) {
                    Some(target) => line("tool", format!("{name} {}", slice(target, 200)?)),
                    None => line("tool", name.to_string()),
                }
            }
            Some("status") if text(e, "status") == Some("error") => {
                let message = match e.get("message") {
                    None | Some(Json::Null) => "",
                    Some(m) => m.as_str()?,
                };
                line("error", slice(message, 1000)?)
            }
            _ => continue,
        });
    }
    out.reverse();
    Some(out)
}

/// The first match of `/^\+\+\+ (?:b\/)?([^\r\n\t]+)/m` in a diff.
fn diff_path(diff: &str) -> Option<&str> {
    let taken = |s: &'_ str| s.find(['\r', '\n', '\t']).unwrap_or(s.len());
    diff.split(['\n', '\r', '\u{2028}', '\u{2029}']).filter_map(|l| l.strip_prefix("+++ ")).find_map(|rest| {
        let short = rest.strip_prefix("b/").filter(|s| taken(s) > 0).unwrap_or(rest);
        Some(&short[..taken(short)]).filter(|p| !p.is_empty())
    })
}

/// `runActivity(events, new Set())`.
fn activity(events: &[Json]) -> Option<Json> {
    // In the order a `Map` keeps: by first insertion.
    let mut calls: Vec<Option<(&str, &str, Option<&str>)>> = Vec::new();
    let mut open = std::collections::HashMap::new();
    let mut edits: Vec<(&str, f64, f64)> = Vec::new();
    let mut edited = std::collections::HashMap::new();
    let mut changes: Option<&Json> = None;
    for e in events {
        match text(e, "type") {
            Some("tool_call") => {
                let i = input(e)?;
                let path = i.get("path").filter(|p| !matches!(p, Json::Null)).or_else(|| i.get("file"));
                let (id, name) = (text(e, "callId")?, text(e, "name")?);
                let call = Some((id, name, path.and_then(Json::as_str)));
                match open.get(id) {
                    Some(&at) => calls[at] = call,
                    None => {
                        open.insert(id, calls.len());
                        calls.push(call);
                    }
                }
            }
            Some("tool_result") => {
                let call = open.remove(text(e, "callId")?).and_then(|at| calls[at].take());
                let ok = match e.get("ok") {
                    Some(Json::Bool(ok)) => *ok,
                    _ => return None,
                };
                let diff = match e.get("diff") {
                    None | Some(Json::Null) => "",
                    Some(d) => d.as_str()?,
                };
                if !ok || diff.is_empty() {
                    continue;
                }
                let path = match call.and_then(|c| c.2).or_else(|| diff_path(diff)) {
                    Some(path) => path,
                    None => text(e, "name")?,
                };
                let at = *edited.entry(path).or_insert_with(|| {
                    edits.push((path, 0.0, 0.0));
                    edits.len() - 1
                });
                let mut hunk = false;
                for l in diff.split('\n') {
                    if l.starts_with("@@") {
                        hunk = true;
                    } else if hunk && l.starts_with('+') {
                        edits[at].1 += 1.0;
                    } else if hunk && l.starts_with('-') {
                        edits[at].2 += 1.0;
                    }
                }
                changes = None;
            }
            Some("receipt") => changes = Some(e.get("files").filter(|f| matches!(f, Json::Arr(_)) && as_javascript(f))?),
            _ => {}
        }
    }
    let receipt = changes.is_some();
    let changes = changes.cloned().unwrap_or_else(|| {
        let edit = |&(path, added, removed): &(&str, f64, f64)| Json::Obj(vec![("path".into(), Json::text(path)), ("added".into(), Json::number(added)), ("removed".into(), Json::number(removed))]);
        Json::Arr(edits.iter().map(edit).collect())
    });
    let mut out = vec![("approvals".to_string(), Json::Arr(Vec::new())), ("changes".to_string(), changes), ("receipt".to_string(), Json::Bool(receipt))];
    if let Some((_, name, path)) = calls.iter().rev().flatten().next() {
        let current = [Some(*name), *path].into_iter().flatten().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ");
        out.push(("current".into(), Json::text(current)));
    }
    Some(Json::Obj(out))
}

fn watch(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    answer(vec![("messages", Json::Arr(watch_messages(&events(req, host)?)?))])
}

fn peek(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    answer(vec![("messages", Json::Arr(peek_messages(&events(req, host)?)?))])
}

fn handoff(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    answer(vec![("messages", Json::Arr(handoff_messages(&events(req, host)?)?))])
}

fn transcript(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let events = events(req, host)?;
    answer(vec![("lines", Json::Arr(transcript_lines(&events)?)), ("activity", activity(&events)?)])
}

/// The chat as Markdown or a page, as chat-export.ts writes it. The body only: the app sends its own headers.
fn export(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let en = header_text(req.head, "x-kesher-date-en")?;
    let he = header_text(req.head, "x-kesher-date-he")?;
    let format = req.query("format").ok()?;
    let print = req.query("print").ok()?;
    let chat = Json::Obj(chat(req, host)?);
    // The app writes a title or events of another kind its own way.
    if chat.get("title").and_then(Json::as_str).is_none() || !matches!(chat.get("events"), Some(Json::Arr(_))) {
        return None;
    }
    let date = |hebrew| if hebrew { he.clone() } else { en.clone() };
    let body = if format.as_deref() == Some("html") { chat_export::html(&chat, print.is_some_and(|p| !p.is_empty()), &date) } else { chat_export::markdown(&chat, &date) };
    // U+FFFD may stand for half a surrogate pair.
    (!body.contains('\u{fffd}')).then(|| Response::bytes("text/plain; charset=utf-8", body.into_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_closed_code_block_is_folded() {
        assert_eq!(one_line(" a\n```js\nx\n```\u{a0}b ``` c "), "a [code] b ``` c");
        assert_eq!(one_line("``````````"), "[code] ````");
    }

    #[test]
    fn a_diff_names_its_file_as_the_apps_pattern_does() {
        assert_eq!(diff_path("--- a/x\n+++ b/src/x.ts\t2026\n@@"), Some("src/x.ts"));
        assert_eq!(diff_path("+++ \n+++ y\r\n"), Some("y"));
        assert_eq!(diff_path("+++ b/\n"), Some("b/"));
        assert_eq!(diff_path(" +++ z"), None);
    }
}
