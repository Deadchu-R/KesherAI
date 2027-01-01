//! Share links (routes/shares.ts, shares.ts `ShareStore`): making, revoking and opening one. The owner's lists are
//! `port/shared_chat.rs`; the file's changes are `port/share_writes.rs`.

use kesher_base::date::iso;

use crate::json::Value;
use crate::port::{share_command, to_number};
use crate::sessions_usage::iso_ms;
use crate::store_files::read_json;
use crate::websocket::base64;

use super::{clean_for_share, error, member, num, obj, ok, s, snapshot_of, Asked, Body, GuestFront, Host, Reply};

fn all(host: &dyn Host) -> Vec<Value> {
    match read_json(&host.data_dir().join("shares.json")) {
        Some(Value::Arr(list)) => list,
        _ => Vec::new(),
    }
}

/// Whether a share's link still works; a time that cannot be read has ended.
fn live(share: &Value, now: f64) -> bool {
    match member(share, "expiresAt").filter(|t| !t.is_empty()) {
        Some(t) => iso_ms(t.as_bytes()).is_some_and(|ms| ms > now),
        None => true,
    }
}

/// A chat's share, if it has one that has not ended.
pub(super) fn live_share(host: &dyn Host, chat: &str) -> Option<Value> {
    all(host).into_iter().find(|sh| member(sh, "convId") == Some(chat)).filter(|sh| live(sh, host.now()))
}

pub(super) fn shares_change(host: &dyn Host, change: Vec<(&str, Value)>) -> bool {
    share_command(&host.data_dir(), &obj(change)).is_some()
}

fn random<const N: usize>(host: &mut dyn Host) -> [u8; N] {
    let mut out = [0; N];
    host.random(&mut out);
    out
}

/// A page token: 22 base64url characters.
fn token_shaped(token: &str) -> bool {
    token.len() == 22 && token.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

impl GuestFront {
    pub(super) fn shares(&mut self, host: &mut dyn Host, a: &Asked<'_>) -> Option<Reply> {
        Some(match (a.method, a.parts.as_slice()) {
            ("POST", ["api", "conversations", id, "share"]) => share(host, id, &a.body),
            ("DELETE", ["api", "shares", id]) => {
                let there = all(host).iter().any(|sh| member(sh, "id") == Some(id) || member(sh, "convId") == Some(id));
                if !there {
                    error(404, "No such share.")
                } else if shares_change(host, vec![("op", s("revoke")), ("id", s(*id))]) {
                    ok(vec![("ok", Value::Bool(true))])
                } else {
                    error(503, "The shares could not be saved.")
                }
            }
            ("GET", ["s", token]) => open(host, token),
            _ => return None,
        })
    }
}

/// Shares the chat as it is now, or updates its share (same link).
fn share(host: &mut dyn Host, chat: &str, body: &Value) -> Reply {
    let refused = || error(404, "This chat cannot be shared.");
    let Some(c) = host.summary(chat).filter(|c| !c.incognito) else { return refused() };
    let Some(events) = host.events(chat) else { return refused() };
    let days = body.get("days").map(to_number).filter(|d| [0.0, 1.0, 7.0, 30.0].contains(d)).unwrap_or(7.0);
    let home = host.home();
    let messages = snapshot_of(events.iter().map(|e| (e.kind.as_str(), e.text.as_str())), &home);
    if messages.is_empty() {
        return error(400, "There is nothing to share in this chat yet.");
    }
    let now = host.now();
    let old = all(host).into_iter().find(|sh| member(sh, "convId") == Some(chat));
    let expires = if days > 0.0 { Value::Str(iso(now + days * 86_400_000.0)) } else { Value::Null };
    let title = clean_for_share(&c.title, &home);
    let title = s(kesher_base::js::head(&title, 200));
    let lang = s(if member(body, "lang") == Some("he") { "he" } else { "en" });
    let count = messages.len();
    let mut record = match old {
        Some(Value::Obj(members)) => members,
        _ => {
            let id: [u8; 6] = random(host);
            let token: [u8; 16] = random(host);
            let token = base64(&token).trim_end_matches('=').replace('+', "-").replace('/', "_");
            let fresh = [("id", s(id.iter().map(|b| format!("{b:02x}")).collect::<String>())), ("token", s(token)), ("convId", s(chat)), ("createdAt", s(iso(now))), ("views", num(0))];
            fresh.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
        }
    };
    for (key, value) in [("title", title), ("messages", Value::Arr(messages)), ("updatedAt", s(iso(now))), ("expiresAt", expires), ("lang", lang)] {
        match record.iter_mut().find(|(k, _)| k == key) {
            Some((_, old)) => *old = value,
            None => record.push((key.to_string(), value)),
        }
    }
    let record = Value::Obj(record);
    let text = |k: &str| record.get(k).cloned().unwrap_or(Value::Null);
    let path = s(format!("/s/{}", member(&record, "token").unwrap_or("")));
    let answer = obj(vec![("id", text("id")), ("title", text("title")), ("messages", num(count as f64)), ("expiresAt", text("expiresAt")), ("views", text("views")), ("path", path)]);
    if !shares_change(host, vec![("op", s("put")), ("share", record)]) {
        return error(503, "The shares could not be saved.");
    }
    ok(vec![("share", answer)])
}

/// The shared page: the share the link names, with its view counted.
fn open(host: &mut dyn Host, token: &str) -> Reply {
    let now = host.now();
    let found = token_shaped(token).then(|| all(host).into_iter().find(|sh| member(sh, "token") == Some(token))).flatten().filter(|sh| live(sh, now));
    if let Some(id) = found.as_ref().and_then(|sh| member(sh, "id")) {
        shares_change(host, vec![("op", s("view")), ("id", s(id))]);
    }
    Reply { status: if found.is_some() { 200 } else { 404 }, body: Body::Page(found), retry_after: None }
}
