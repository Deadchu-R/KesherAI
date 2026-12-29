//! What a Telegram chat is shown: long texts in parts, approvals and questions as buttons (each request answered once,
//! within fifteen minutes, only from the chat it was shown in), and the pictures made.

use super::{number, object, text_of, truthy, Host, Telegram};
use crate::appauth::pairing::random_below;
use crate::json::Value;
use kesher_base::js;

/// Telegram's limit is 4096; the parts stay under it.
const LIMIT: usize = 4000;
const BUTTON_MS: u64 = 15 * 60_000;

/// What one button answers.
pub(super) struct Button {
    key: String,
    conversation: String,
    approval: bool,
    id: String,
    value: String,
    expires: u64,
}

/// `splitText`: parts of at most `limit` UTF-16 units, cut at a paragraph, a line or a space where one is near enough.
pub fn split_text(text: &str, limit: usize) -> Vec<String> {
    let mut rest: Vec<u16> = js::trim(text).encode_utf16().collect();
    let trimmed = |units: &[u16]| js::trim(&String::from_utf16_lossy(units)).to_string();
    let mut out = Vec::new();
    while rest.len() > limit.max(1) {
        let last = |sep: &[u16]| (0..=limit.min(rest.len() - sep.len())).rev().find(|&i| rest[i..i + sep.len()] == *sep);
        let near = |at: Option<usize>| at.filter(|i| *i * 2 >= limit && *i > 0);
        let mut cut = near(last(&[10, 10])).or_else(|| near(last(&[10]))).or_else(|| near(last(&[32]))).unwrap_or(limit.max(1));
        // Not between the two halves of one character.
        if cut > 1 && (0xD800..0xDC00).contains(&rest[cut - 1]) {
            cut -= 1;
        }
        out.push(trimmed(&rest[..cut]));
        rest = trimmed(&rest[cut..]).encode_utf16().collect();
    }
    if !rest.is_empty() {
        out.push(String::from_utf16_lossy(&rest));
    }
    out
}

/// Tools that act on the computer itself.
pub fn acts_on_computer(name: &str) -> bool {
    ["run_command", "build_executable", "learn_skill", "computer_", "browser_click", "browser_type", "browser_open"].iter().any(|p| name.starts_with(p))
}

fn keyboard(rows: Vec<Vec<(String, String)>>) -> Value {
    let button = |(text, data): (String, String)| object(vec![("text", Value::text(text)), ("callback_data", Value::text(data))]);
    let rows = rows.into_iter().map(|row| Value::Arr(row.into_iter().map(button).collect()));
    object(vec![("inline_keyboard", Value::Arr(rows.collect()))])
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

/// A card of several questions, written out to be answered in one message.
fn written_out(items: &[Value]) -> String {
    let question = |(i, q): (usize, &Value)| {
        let options: Vec<String> = list(q, "options")
            .iter()
            .map(|o| {
                let about = text_of(o, "description").filter(|d| !d.is_empty()).map_or_else(String::new, |d| format!(" — {d}"));
                format!("   • {}{about}", text_of(o, "label").unwrap_or(""))
            })
            .collect();
        format!("{}. {}\n{}", i + 1, text_of(q, "question").unwrap_or(""), options.join("\n"))
    };
    items.iter().enumerate().map(question).collect::<Vec<_>>().join("\n\n")
}

impl Telegram {
    pub(super) fn say(&self, chat: i64, text: &str, buttons: Option<Value>, host: &mut Host) -> Result<(), String> {
        let parts = split_text(text, LIMIT);
        for (i, part) in parts.iter().enumerate() {
            let mut body = vec![("chat_id", number(chat)), ("text", Value::text(part.clone()))];
            if let Some(buttons) = buttons.as_ref().filter(|_| i == parts.len() - 1) {
                body.push(("reply_markup", buttons.clone()));
            }
            self.call("sendMessage", body, host)?;
        }
        Ok(())
    }

    /// Sends a message to every paired chat (a routine's result, when the user asked for it).
    pub fn broadcast(&self, text: &str, host: &mut Host) {
        if !self.running {
            return;
        }
        for chat in self.chats() {
            let _ = self.say(chat, text, None, host);
        }
    }

    /// Whether a KesherAI chat belongs to a Telegram chat (it gets fewer tools).
    pub fn is_telegram_conversation(&self, conversation: &str) -> bool {
        matches!(self.config.get("conversations"), Some(Value::Obj(all)) if all.iter().any(|(_, c)| c.as_str() == Some(conversation)))
    }

    fn chat_of(&self, conversation: &str) -> Option<i64> {
        let Some(Value::Obj(all)) = self.config.get("conversations") else { return None };
        let chat: i64 = all.iter().find(|(_, c)| c.as_str() == Some(conversation))?.0.parse().ok()?;
        self.chats().contains(&chat).then_some(chat)
    }

    fn button(&mut self, conversation: &str, approval: bool, id: &str, value: &str, now: u64) -> String {
        const URL_CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        self.buttons.retain(|b| b.expires >= now);
        let key: String = (0..16).map(|_| char::from(URL_CHARS[random_below(64) as usize])).collect();
        self.buttons.push(Button { key: key.clone(), conversation: conversation.into(), approval, id: id.into(), value: value.into(), expires: now + BUTTON_MS });
        key
    }

    pub(super) fn button_pressed(&mut self, press: &Value, host: &mut Host) {
        let chat = press.get("message").and_then(|m| m.get("chat")).and_then(|c| c.get("id")).and_then(Value::as_f64).map(|n| n as i64);
        let data = text_of(press, "data").unwrap_or("");
        let now = host.app.now();
        let from_bot = truthy(press.get("from").and_then(|f| f.get("is_bot")));
        let query = press.get("id").cloned().unwrap_or(Value::Null);
        let valid = self.buttons.iter().find(|b| b.key == data).filter(|b| {
            !from_bot && b.expires >= now && chat.is_some_and(|chat| self.chats().contains(&chat) && self.chat_of(&b.conversation) == Some(chat))
        });
        let (Some(b), Some(chat)) = (valid, chat) else {
            let _ = self.call("answerCallbackQuery", vec![("callback_query_id", query), ("text", Value::text("This button is no longer valid."))], host);
            return;
        };
        let (conversation, approval, id, value) = (b.conversation.clone(), b.approval, b.id.clone(), b.value.clone());
        // One answer per request: the other buttons of the same message stop working too.
        self.buttons.retain(|b| b.id != id);
        let allow = value == "allow";
        let ok = if approval { host.app.decide(&conversation, &id, allow) } else { host.app.answer(&conversation, &id, &value) };
        let label = match approval {
            true if allow => "✅ Approved".to_string(),
            true => "⛔ Denied".to_string(),
            false => format!("➡ {value}"),
        };
        if ok && approval {
            self.note(if allow { "Approved from Telegram" } else { "Denied from Telegram" }, host);
        }
        let told = if ok { label.clone() } else { "Already answered.".to_string() };
        let _ = self.call("answerCallbackQuery", vec![("callback_query_id", query), ("text", Value::text(told))], host);
        if let Some(message) = press.get("message").and_then(|m| m.get("message_id")) {
            let done = keyboard(vec![vec![(if ok { label } else { "Answered".into() }, "x".into())]]);
            let _ = self.call("editMessageReplyMarkup", vec![("chat_id", number(chat)), ("message_id", message.clone()), ("reply_markup", done)], host);
        }
    }

    /// What a chat of Telegram should see of its KesherAI chat's event. A send that fails is dropped.
    pub fn event(&mut self, conversation: &str, event: &Value, host: &mut Host) {
        if !self.running {
            return;
        }
        let Some(chat) = self.chat_of(conversation) else { return };
        let now = host.app.now();
        match text_of(event, "type").unwrap_or("") {
            "approval_request" => self.approval(chat, conversation, event, host),
            "question" => {
                let items = list(event, "items");
                if items.len() > 1 || items.first().is_some_and(|q| truthy(q.get("multiSelect"))) {
                    let _ = self.say(chat, &format!("{}\n\n(Reply with your answers in one message.)", written_out(items)), None, host);
                    return;
                }
                let options: Vec<String> = match items.first() {
                    Some(q) => list(q, "options").iter().map(|o| text_of(o, "label").unwrap_or("").to_string()).collect(),
                    None => list(event, "options").iter().filter_map(Value::as_str).map(Into::into).collect(),
                };
                let id = text_of(event, "questionId").unwrap_or("");
                let rows: Vec<_> = options.iter().take(8).map(|o| vec![(js::head(o, 60).to_string(), self.button(conversation, false, id, o, now))]).collect();
                let buttons = (!rows.is_empty()).then(|| keyboard(rows));
                let _ = self.say(chat, text_of(event, "question").unwrap_or(""), buttons, host);
            }
            "tool_result" if truthy(event.get("ok")) => self.pictures(chat, list(event, "assetIds"), host),
            "assistant" => {
                let text = text_of(event, "text").unwrap_or("");
                if !js::trim(text).is_empty() {
                    self.pending.retain(|(c, _)| c != conversation);
                    self.pending.push((conversation.into(), text.into()));
                }
            }
            "status" => match text_of(event, "status").unwrap_or("") {
                "running" => {
                    let _ = self.call("sendChatAction", vec![("chat_id", number(chat)), ("action", Value::text("typing"))], host);
                }
                "idle" => {
                    let text = self.pending.iter().position(|(c, _)| c == conversation).map(|at| self.pending.remove(at).1);
                    if let Some(text) = text.as_deref().map(js::trim).filter(|t| !t.is_empty()) {
                        let _ = self.say(chat, text, None, host);
                    }
                }
                "error" => {
                    let why = text_of(event, "message").unwrap_or("open KesherAI to see what happened.");
                    let _ = self.say(chat, &format!("Stopped with an error: {why}"), None, host);
                }
                _ => {}
            },
            _ => {}
        }
    }

    fn approval(&mut self, chat: i64, conversation: &str, event: &Value, host: &mut Host) {
        let preview = text_of(event, "preview").map(|p| js::head(p, 600)).unwrap_or("");
        let what = [text_of(event, "reason").unwrap_or(""), preview].iter().filter(|p| !p.is_empty()).copied().collect::<Vec<_>>().join("\n\n");
        let name = text_of(event, "name").unwrap_or("");
        if acts_on_computer(name) && !truthy(self.config.get("approveCommands")) {
            // Acting on the computer itself: only the person at the computer (or the app) approves it.
            let _ = self.say(chat, &format!("⚠ Needs your approval on the computer or in the KesherAI app: {name}\n\n{what}\n\nCommands cannot be approved from Telegram (a setting on the computer can allow it)."), None, host);
            return;
        }
        let request = text_of(event, "requestId").unwrap_or("");
        let now = host.app.now();
        let allow = self.button(conversation, true, request, "allow", now);
        let deny = self.button(conversation, true, request, "deny", now);
        let buttons = keyboard(vec![vec![("✅ Approve".into(), allow), ("⛔ Deny".into(), deny)]]);
        let _ = self.say(chat, &format!("Needs your approval: {name}\n\n{what}\n\nCheck it before approving."), Some(buttons), host);
    }

    fn pictures(&mut self, chat: i64, assets: &[Value], host: &mut Host) {
        let found: Vec<_> = assets.iter().take(4).filter_map(Value::as_str).filter_map(|id| host.app.image(id)).collect();
        for (data, mime) in found {
            let Some(token) = self.token() else { return };
            let name = format!("kesher.{}", mime.split('/').nth(1).unwrap_or("png"));
            let _ = Self::result(host.api.post_photo(token, chat, &name, &mime, &data));
        }
    }
}
