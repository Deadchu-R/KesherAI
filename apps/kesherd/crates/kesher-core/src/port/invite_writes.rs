//! Changes of `guest-invites.json` (K45), for packages/core/src/guests.ts `GuestInvites`; change both sides together.
//! The app decides who asks, makes the record and keeps the token: only its hash arrives here. Nothing is a path.

use std::time::{SystemTime, UNIX_EPOCH};

use crate::api::{Host, Json, Request, Response};
use crate::sessions_usage::iso_ms;

use super::guests::Invites;
use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/store/invites", handle: |req, host| change(req, host).unwrap_or_else(Response::declined) }];

/// The longest an invite works (an email invite: a year; a link: 7 days), and a minute for two clocks.
const YEAR_MS: f64 = 8760.0 * 3_600_000.0 + 60_000.0;
const WEEK_MS: f64 = 168.0 * 3_600_000.0 + 60_000.0;

fn hex64(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn word(text: &str) -> bool {
    (1..=80).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// A record the app could have made: nothing else is added to the file.
fn record(invite: &Json, now: f64) -> bool {
    const KEYS: [&str; 7] = ["id", "hash", "projectId", "role", "createdAt", "expiresAt", "email"];
    let Json::Obj(members) = invite else { return false };
    let text = |k: &str| invite.get(k).and_then(Json::as_str);
    let ends = text("expiresAt").and_then(|t| iso_ms(t.as_bytes()));
    let longest = if text("email").is_some() { YEAR_MS } else { WEEK_MS };
    members.iter().all(|(k, v)| KEYS.contains(&k.as_str()) && v.as_str().is_some_and(|v| v.len() <= 300 && !v.contains('\u{fffd}')))
        && text("id").is_some_and(word)
        && text("projectId").is_some_and(word)
        && text("hash").is_some_and(hex64)
        && matches!(text("role"), Some("read" | "edit"))
        && text("createdAt").is_some_and(|t| iso_ms(t.as_bytes()).is_some())
        && ends.is_some_and(|ms| ms > now && ms <= now + longest)
}

/// `{"op": "add", "invite"}`, `{"op": "use", "hash", "name"}` or `{"op": "cancel", "id"}`.
fn change(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let body = req.json()?;
    let text = |k: &str| body.get(k).and_then(Json::as_str).filter(|t| !t.contains('\u{fffd}'));
    let invites = Invites::new(&host.data_dir().filter(|d| d.is_dir())?.join("guest-invites.json"));
    let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_millis() as f64;
    let answer = match text("op")? {
        "add" => {
            invites.add(body.get("invite").filter(|i| record(i, now))?.clone(), now)?;
            ("ok", Json::Bool(true))
        }
        "use" => ("invite", invites.take_hash(text("hash").filter(|h| hex64(h))?, text("name")?, now)?.unwrap_or(Json::Null)),
        "cancel" => ("cancelled", Json::Bool(invites.cancel(text("id")?, now)?)),
        _ => return None,
    };
    Some(Response::ok(&Json::Obj(vec![(answer.0.to_string(), answer.1)])))
}
