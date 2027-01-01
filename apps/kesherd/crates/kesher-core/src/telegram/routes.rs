//! `/api/telegram` (routes/telegram.ts): the status anywhere, without the pairing code; the token, pairing and every
//! setting only on this computer. Whether a request comes from this computer, and who may reach the routes at all, is
//! the caller's check. When a change starts the bot ([`Telegram::generation`]), the caller starts its polling.

use super::{object, Host, Telegram};
use crate::json::Value;
use kesher_base::js;

const DENY: &str = "Telegram is set up on the computer that runs KesherAI.";

fn error(status: u16, what: &str) -> (u16, Value) {
    (status, object(vec![("error", Value::text(what))]))
}

/// JavaScript's `Number(id)` for a chat's id written in digits; anything else is no chat.
fn chat_id(id: &str) -> Option<i64> {
    let n: f64 = js::trim(id).parse().ok()?;
    (n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0).then_some(n as i64)
}

impl Telegram {
    /// One request of the settings page; `None` when it is not one of these routes. `path` is without its query, and
    /// `local` says the request comes from this computer.
    pub fn route(&mut self, method: &str, path: &str, body: &Value, local: bool, host: &mut Host) -> Option<(u16, Value)> {
        let rest = path.strip_prefix("/api/telegram")?;
        let chat = rest.strip_prefix("/chats/").filter(|id| !id.contains('/'));
        let known = matches!((method, rest), ("GET" | "PUT" | "DELETE", "") | ("POST" | "DELETE", "/pair")) || (method == "DELETE" && chat.is_some());
        if !known {
            return None;
        }
        if method == "GET" {
            let mut status = self.status(host);
            if let Value::Obj(members) = &mut status {
                members.retain(|(k, _)| local || k != "pairing");
                members.push(("local".into(), Value::Bool(local)));
            }
            return Some((200, status));
        }
        if !local {
            return Some(error(403, DENY));
        }
        match (method, rest) {
            ("PUT", _) => {
                if let Some(token) = body.get("token").and_then(Value::as_str) {
                    if let Err(said) = self.set_token(token, host) {
                        return Some(error(400, &said));
                    }
                }
                if let Some(Value::Bool(on)) = body.get("enabled") {
                    self.set_enabled(*on, host);
                }
                if let Some(Value::Bool(on)) = body.get("approveCommands") {
                    self.set_approve_commands(*on, host);
                }
            }
            ("POST", _) => return Some((200, self.start_pairing(host))),
            ("DELETE", "/pair") => self.stop_pairing(),
            ("DELETE", "") => self.forget(host),
            _ => {
                if let Some(id) = chat.and_then(chat_id) {
                    self.unpair(id, host);
                }
            }
        }
        Some((200, self.status(host)))
    }
}
