//! A project's chats for its guests (routes/guests.ts) and a shared chat with replies (routes/shared-chat.ts).

use kesher_base::date::iso;
use kesher_base::js;

use crate::appauth::guards::guest_of;
use crate::json::Value;
use crate::port::{guest_label_name, guest_message, guest_tag, replies_ended, reply_denial, update_replies, Replies, ShareTimes};

use super::shares::{live_share, shares_change};
use super::{bare, error, member, num, obj, ok, public_error, refuse_guest, s, text_of, Asked, Chat, Event, Guest, GuestFront, GuestTurn, Host, NewChat, Reply};

/// Chats one guest may keep in a project.
const MAX_CHATS: usize = 30;
/// Messages waiting in a chat.
const MAX_WAITING: usize = 3;
/// Live polls a guest may make in a minute.
const LIVE_POLLS: usize = 100;
/// The typing key of the chat's owner.
const OWNER_TYPING: &str = "owner:";
/// What a guest message says once the owner deleted it.
const REMOVED: &str = "(removed by the owner)";
const NO_CHAT: &str = "No such chat in this project.";
const READ_ONLY: &str = "You can read this project, not write in it.";

/// A guest message's sender and words: `[Guest: Name]` on the first line.
fn label_of(text: &str) -> Option<(&str, &str)> {
    let (name, rest) = text.strip_prefix("[Guest: ")?.split_once("]\n")?;
    ((1..=40).contains(&js::len(name)) && !name.contains([']', '\n'])).then_some((name, rest))
}

/// An owner's chat a guest may ask about: in the guest's project, a chat, not one of the guests' own.
fn chat_for(host: &dyn Host, g: &Guest, id: &str) -> Option<Chat> {
    host.summary(id).filter(|c| c.project_id.as_deref() == Some(&g.project_id) && c.kind == "chat" && c.source.as_deref() != Some("guest") && !c.incognito)
}

/// What a share says about replies.
struct Shared {
    expires_at: Option<String>,
    replies: Option<Replies>,
}

impl Shared {
    fn of(host: &dyn Host, chat: &str) -> Option<Self> {
        let share = live_share(host, chat)?;
        let replies = share.get("replies").filter(|r| **r != Value::Null).map(|r| Replies::from_value(Some(r)));
        Some(Self { expires_at: member(&share, "expiresAt").map(str::to_string), replies })
    }

    fn times(&self) -> ShareTimes<'_> {
        ShareTimes { expires_at: self.expires_at.as_deref(), replies: self.replies.as_ref() }
    }
}

/// Why this guest cannot write in this chat, if they cannot.
fn denial(shared: Option<&Shared>, g: &Guest, chat: &Chat, now: f64) -> Option<&'static str> {
    let times = shared.map(Shared::times);
    reply_denial(times.as_ref(), (&g.id, &g.project_id, g.role()), chat.project_id.as_deref(), now)
}

fn denial_text(why: &str) -> (&'static str, &'static str) {
    match why {
        "not-shared" => ("הצ'אט הזה לא משותף לתגובות.", "This chat is not shared for replies."),
        "off" => ("הבעלים לא פתח את הצ'אט לתגובות.", "The owner has not opened this chat for replies."),
        "ended" => ("זמן התגובות בצ'אט הזה נגמר.", "Replies in this chat have ended."),
        "read-only" => ("יש לך הרשאת צפייה בלבד.", "You can read only."),
        "muted" => ("הבעלים השתיק אותך בצ'אט הזה. אפשר להמשיך לצפות.", "The owner muted you in this chat. You can still watch."),
        _ => ("הצ'אט הזה לא בפרויקט שלך.", "This chat is not in your project."),
    }
}

fn spoken(events: &[Event]) -> impl Iterator<Item = &Event> {
    events.iter().filter(|e| e.kind == "user" || e.kind == "assistant")
}

impl GuestFront {
    pub(super) fn chats(&mut self, host: &mut dyn Host, a: &Asked<'_>) -> Option<Reply> {
        let guest = |run: &mut dyn FnMut(&Guest) -> Reply| a.guest.as_ref().map_or_else(refuse_guest, run);
        Some(match (a.method, a.parts.as_slice()) {
            ("GET", ["api", "guest", "chats"]) => guest(&mut |g| list(host, g)),
            ("GET", ["api", "guest", "chats", id]) => guest(&mut |g| read(host, g, id)),
            ("POST", ["api", "guest", "chats"]) => guest(&mut |g| self.create(host, g)),
            ("POST", ["api", "guest", "chats", id, "messages"]) => guest(&mut |g| self.message(host, g, id, &a.body)),
            ("GET", ["api", "guest", "chats", id, "live"]) => guest(&mut |g| self.live(host, g, id, a.url)),
            ("POST", ["api", "guest", "chats", id, "typing"]) => guest(&mut |g| self.typing_beat(host, g, id)),
            ("POST", ["api", "guest", "chats", id, "reply"]) => guest(&mut |g| self.reply(host, g, id, &a.body, a.hebrew)),
            ("PUT", ["api", "conversations", id, "share", "replies"]) => set_replies(host, id, &a.body),
            ("GET", ["api", "conversations", id, "share", "room"]) => self.room(host, id),
            ("POST", ["api", "conversations", id, "share", "mute"]) => self.mute(host, id, &a.body),
            ("POST", ["api", "conversations", id, "typing"]) => self.owner_typing(host, id),
            ("DELETE", ["api", "conversations", id, "guest-messages", seq]) => {
                if seq.parse().is_ok_and(|seq| host.remove_guest_message(id, seq)) {
                    ok(vec![("ok", Value::Bool(true))])
                } else {
                    error(404, "No such guest message.")
                }
            }
            _ => return None,
        })
    }

    /// Whether "another answer" on a guest's message may still use tools.
    pub fn guest_tools_for(&self, host: &dyn Host, chat: &str) -> bool {
        Shared::of(host, chat).is_some_and(|sh| sh.replies.as_ref().is_some_and(|r| r.on && r.tools) && !replies_ended(&sh.times(), host.now()))
    }

    /// The owner's message was sent in this chat: their typing ends with it.
    pub fn owner_sent(&mut self, host: &dyn Host, chat: &str) {
        self.typing_command(host, "stop", chat, vec![("who", s(OWNER_TYPING))]);
    }

    fn typing_command(&mut self, host: &dyn Host, op: &str, chat: &str, more: Vec<(&str, Value)>) -> Option<Value> {
        let mut body = vec![("op", s(op)), ("chat", s(chat))];
        body.extend(more);
        self.typing.command(&obj(body), host.now())
    }

    /// The names typing in a chat (without `except`) and whether the owner is.
    fn typists(&mut self, host: &dyn Host, chat: &str, except: Option<&str>) -> (Value, Value) {
        let more = except.map(|e| vec![("except", s(e))]).unwrap_or_default();
        let got = self.typing_command(host, "read", chat, more);
        let of = |k: &str, otherwise: Value| got.as_ref().and_then(|g| g.get(k).cloned()).unwrap_or(otherwise);
        (of("typing", Value::Arr(Vec::new())), of("owner", Value::Bool(false)))
    }

    fn create(&mut self, host: &mut dyn Host, g: &Guest) -> Reply {
        if !g.edit {
            return error(403, READ_ONLY);
        }
        if host.list(&g.project_id).iter().filter(|c| c.guest_id.as_deref() == Some(&g.id)).count() >= MAX_CHATS {
            return error(429, "That is the most chats one guest can have here.");
        }
        if !self.chat_rate.allow(&g.id, 5, 60_000.0, host.now()) {
            return error(429, "Too many new chats. Wait a minute.");
        }
        let folder = host.project(&g.project_id).and_then(|p| p.workspace);
        let title = format!("{}: new chat", bare(&g.name));
        match host.create(NewChat { project_id: &g.project_id, guest_id: &g.id, title: &title, workspace: folder.as_deref() }) {
            Ok(id) => ok(vec![("id", s(id))]),
            Err(e) => error(400, public_error(&e, &host.home())),
        }
    }

    /// One answer of the guest's day, or `None` when none is left.
    fn take_answer(&mut self, host: &mut dyn Host, g: &Guest) -> Option<u32> {
        let limit = host.guests().daily_limit;
        let day = iso(host.now());
        self.quota.take(&g.id, limit, &day[..10])
    }

    fn message(&mut self, host: &mut dyn Host, g: &Guest, id: &str, body: &Value) -> Reply {
        if !g.edit {
            return error(403, READ_ONLY);
        }
        let own = |c: &Chat| c.project_id.as_deref() == Some(&g.project_id) && c.source.as_deref() == Some("guest") && c.guest_id.as_deref() == Some(&g.id);
        let Some(c) = host.summary(id).filter(own) else { return error(403, "You can write only in chats you started in this project.") };
        let text = text_of(body, "text");
        let text = js::head(js::trim(&text), 20_000);
        if text.is_empty() {
            return error(400, "Empty message");
        }
        if !self.message_rate.allow(&g.id, 10, 60_000.0, host.now()) {
            return error(429, "Too many messages. Wait a minute.");
        }
        host.events(&c.id);
        if host.queued(&c.id) >= MAX_WAITING {
            return error(429, "Wait for the answers to your earlier messages.");
        }
        let Some(left) = self.take_answer(host, g) else {
            let limit = host.guests().daily_limit;
            return error(429, format!("That is today's {limit} answers. More tomorrow."));
        };
        match host.send(&c.id, text, None) {
            Ok(_) => ok(vec![("ok", Value::Bool(true)), ("left", num(left))]),
            Err(e) => error(409, public_error(&e, &host.home())),
        }
    }

    fn live(&mut self, host: &mut dyn Host, g: &Guest, id: &str, url: &str) -> Reply {
        let wait = self.polls.take(&g.id, LIVE_POLLS, host.now());
        if wait > 0 {
            return Reply { retry_after: Some(wait), ..error(429, "Too many updates asked for. Wait a moment.") };
        }
        let Some(c) = chat_for(host, g, id) else { return error(404, NO_CHAT) };
        let Some(events) = host.events(&c.id) else { return error(404, NO_CHAT) };
        let after = url.split_once('?').and_then(|(_, q)| q.split('&').find_map(|p| p.strip_prefix("after="))).and_then(|v| v.parse::<f64>().ok());
        let after = after.filter(|n| n.is_finite()).unwrap_or(0.0).max(0.0);
        let home = host.home();
        let name = bare(&g.name);
        let me = guest_label_name(name, Some(&guest_tag(&g.id)));
        let newer: Vec<&Event> = spoken(&events).filter(|e| e.seq as f64 > after).collect();
        let messages = newer[newer.len().saturating_sub(200)..]
            .iter()
            .map(|e| {
                let label = (e.kind == "user").then(|| label_of(&e.text)).flatten();
                let from = if e.kind == "assistant" { "ai" } else { label.map_or("owner", |l| l.0) };
                obj(vec![
                    ("seq", num(e.seq as f64)),
                    ("role", s(&e.kind)),
                    ("from", s(from)),
                    ("guest", Value::Bool(label.is_some())),
                    ("mine", Value::Bool(label.is_some_and(|l| l.0 == me))),
                    ("text", s(super::clean_for_share(js::head(label.map_or(&e.text, |l| l.1), 40_000), &home))),
                ])
            })
            .collect();
        let deleted: Vec<Value> =
            events.iter().filter(|e| e.kind == "user" && e.seq as f64 <= after && label_of(&e.text).is_some_and(|l| l.1 == REMOVED)).map(|e| num(e.seq as f64)).collect();
        let deleted = Value::Arr(deleted[deleted.len().saturating_sub(200)..].to_vec());
        let last = spoken(&events).last().map_or(0, |e| e.seq);
        let shared = Shared::of(host, &c.id);
        let replies = match denial(shared.as_ref(), g, &c, host.now()) {
            None => {
                let r = shared.and_then(|sh| sh.replies).unwrap_or_default();
                obj(vec![("canSend", Value::Bool(true)), ("tools", Value::Bool(r.tools)), ("perMinute", num(r.per_minute))])
            }
            Some(why) => {
                let (he, en) = denial_text(why);
                obj(vec![("canSend", Value::Bool(false)), ("why", obj(vec![("he", s(he)), ("en", s(en))]))])
            }
        };
        let status = host.status(&c.id);
        let busy = status != "idle" && status != "error";
        let writing = if busy { super::clean_for_share(&host.writing(&c.id), &home) } else { String::new() };
        let (typing, owner) = self.typists(host, &c.id, Some(&g.id));
        ok(vec![
            ("id", s(&c.id)),
            ("title", s(&c.title)),
            ("busy", Value::Bool(busy)),
            ("messages", Value::Arr(messages)),
            // Text only: approvals, questions and tool steps never come here.
            ("writing", s(writing)),
            ("typing", typing),
            ("ownerTyping", owner),
            ("deleted", deleted),
            ("lastSeq", num(last as f64)),
            ("replies", replies),
        ])
    }

    fn typing_beat(&mut self, host: &mut dyn Host, g: &Guest, id: &str) -> Reply {
        let Some(c) = chat_for(host, g, id) else { return error(404, NO_CHAT) };
        if denial(Shared::of(host, &c.id).as_ref(), g, &c, host.now()).is_some() {
            return error(403, "You cannot write in this chat.");
        }
        let got = self.typing_command(host, "beat", &c.id, vec![("who", s(&g.id)), ("name", s(bare(&g.name)))]);
        if got.as_ref().and_then(|v| v.get("ok")) != Some(&Value::Bool(true)) {
            return error(429, "At most one a second.");
        }
        ok(vec![("ok", Value::Bool(true))])
    }

    /// A guest's message in the owner's chat: checked, limited, labelled, and run under the owner's rules.
    fn reply(&mut self, host: &mut dyn Host, g: &Guest, id: &str, body: &Value, hebrew: bool) -> Reply {
        let Some(c) = chat_for(host, g, id) else { return error(404, NO_CHAT) };
        let shared = Shared::of(host, &c.id);
        let say = |he: String, en: String| if hebrew { he } else { en };
        if let Some(why) = denial(shared.as_ref(), g, &c, host.now()) {
            let (he, en) = denial_text(why);
            return error(403, say(he.into(), en.into()));
        }
        let replies = shared.and_then(|sh| sh.replies).unwrap_or_default();
        let (name, tag) = (bare(&g.name), guest_tag(&g.id));
        let text = guest_message(name, &text_of(body, "text"), Some(&tag));
        if text.is_empty() {
            return error(400, "Empty message");
        }
        let wait = self.replies.take(&g.id, replies.per_minute as usize, host.now());
        if wait > 0 {
            return error(429, say(format!("לאט יותר: אפשר לשלוח שוב בעוד {wait} שניות."), format!("Slow down: you can send again in {wait} seconds.")));
        }
        let Some(left) = self.take_answer(host, g) else {
            let limit = host.guests().daily_limit;
            return error(429, say("נגמרו התשובות להיום. מחר יהיו עוד.".into(), format!("That is today's {limit} answers. More tomorrow.")));
        };
        self.typing_command(host, "stop", &c.id, vec![("who", s(&g.id))]);
        host.events(&c.id);
        let label = guest_label_name(name, Some(&tag));
        match host.send(&c.id, &text, Some(GuestTurn { name: &label, tools: replies.tools })) {
            Ok(queued) => {
                let mut answer = vec![("ok", Value::Bool(true)), ("left", num(left))];
                if let Some(place) = queued.filter(|p| *p > 0) {
                    answer.push(("queued", num(place)));
                }
                ok(answer)
            }
            Err(e) => error(409, public_error(&e, &host.home())),
        }
    }

    /// The room as the owner sees it: settings, the project's guests, and the guests' messages.
    fn room(&mut self, host: &mut dyn Host, id: &str) -> Reply {
        let Some(c) = host.summary(id) else { return error(404, "No such chat.") };
        let share = live_share(host, &c.id);
        let project = c.project_id.as_ref().and_then(|p| Some((p.clone(), host.project(p)?.name)));
        let (typing, _) = self.typists(host, &c.id, None);
        let replies = share.as_ref().and_then(|sh| sh.get("replies")).cloned().unwrap_or(Value::Null);
        let muted = Replies::from_value(Some(&replies).filter(|r| **r != Value::Null)).muted;
        let mut guests = Vec::new();
        for d in &host.devices().list {
            let found = member(d, "scope").and_then(guest_of).filter(|(of, _)| project.as_ref().is_some_and(|p| p.0 == *of));
            let (Some((_, edit)), Some(gid)) = (found, member(d, "id")) else { continue };
            let name = bare(member(d, "name").unwrap_or(""));
            let typing = matches!(&typing, Value::Arr(names) if names.iter().any(|n| n.as_str() == Some(name)));
            guests.push(obj(vec![
                ("id", s(gid)),
                ("name", s(name)),
                ("role", s(if edit { "edit" } else { "read" })),
                ("muted", Value::Bool(muted.iter().any(|m| m == gid))),
                ("typing", Value::Bool(typing)),
                ("lastSeen", d.get("lastSeen").cloned().unwrap_or(Value::Null)),
            ]));
        }
        let events = host.events(&c.id).unwrap_or_default();
        let messages: Vec<Value> = events
            .iter()
            .filter(|e| e.kind == "user")
            .filter_map(|e| label_of(&e.text).filter(|l| l.1 != REMOVED).map(|l| obj(vec![("seq", num(e.seq as f64)), ("name", s(l.0)), ("text", s(js::head(l.1, 400))), ("at", s(&e.at))])))
            .collect();
        let messages = messages.into_iter().rev().take(30).collect();
        let ended = share.is_some() && Shared::of(host, &c.id).is_some_and(|sh| replies_ended(&sh.times(), host.now()));
        ok(vec![
            ("project", project.map_or(Value::Null, |(id, name)| obj(vec![("id", s(id)), ("name", s(name))]))),
            ("replies", replies),
            ("ended", Value::Bool(ended)),
            ("guests", Value::Arr(guests)),
            ("messages", Value::Arr(messages)),
        ])
    }

    fn mute(&mut self, host: &mut dyn Host, id: &str, body: &Value) -> Reply {
        let guest = text_of(body, "guest");
        let known = host.devices().list.iter().any(|d| member(d, "id") == Some(&guest) && member(d, "scope").and_then(guest_of).is_some());
        if !known {
            return error(404, "No such guest.");
        }
        let Some(share) = live_share(host, id) else { return error(404, "Share this chat first.") };
        let mut next = Replies::from_value(share.get("replies").filter(|r| **r != Value::Null));
        let had = next.muted.contains(&guest);
        if body.get("muted") == Some(&Value::Bool(false)) {
            next.muted.retain(|m| *m != guest);
        } else if !had {
            next.muted.push(guest.clone());
        }
        let over = next.muted.len().saturating_sub(200);
        next.muted.drain(..over);
        if !shares_change(host, vec![("op", s("replies")), ("convId", s(id)), ("replies", next.value())]) {
            return error(503, "The shares could not be saved.");
        }
        self.typing_command(host, "stop", id, vec![("who", s(guest))]);
        super::json(200, next.value())
    }

    /// The owner is typing: shown to the guests only while replies are on.
    fn owner_typing(&mut self, host: &mut dyn Host, id: &str) -> Reply {
        let Some(c) = host.summary(id) else { return error(404, "No such chat.") };
        let on = Shared::of(host, &c.id).is_some_and(|sh| sh.replies.as_ref().is_some_and(|r| r.on) && !replies_ended(&sh.times(), host.now()));
        if on {
            self.typing_command(host, "beat", &c.id, vec![("who", s(OWNER_TYPING)), ("name", s(""))]);
        }
        ok(vec![("on", Value::Bool(on))])
    }
}

fn list(host: &mut dyn Host, g: &Guest) -> Reply {
    let chats = host
        .list(&g.project_id)
        .into_iter()
        .filter(|c| c.project_id.as_deref() == Some(&g.project_id) && c.kind == "chat" && !c.incognito)
        .map(|c| obj(vec![("id", s(&c.id)), ("title", s(&c.title)), ("updatedAt", s(&c.updated_at)), ("mine", Value::Bool(c.guest_id.as_deref() == Some(&g.id)))]))
        .collect();
    ok(vec![("chats", Value::Arr(chats))])
}

/// One chat of the project: its messages, text only.
fn read(host: &mut dyn Host, g: &Guest, id: &str) -> Reply {
    let found = host.summary(id).filter(|c| c.project_id.as_deref() == Some(&g.project_id) && c.kind == "chat" && !c.incognito);
    let Some(c) = found else { return error(404, NO_CHAT) };
    let Some(events) = host.events(&c.id) else { return error(404, NO_CHAT) };
    let home = host.home();
    let messages = spoken(&events)
        .map(|e| obj(vec![("seq", num(e.seq as f64)), ("role", s(&e.kind)), ("text", s(super::clean_for_share(js::head(&e.text, 40_000), &home)))]))
        .collect();
    let busy = host.status(&c.id) == "running";
    ok(vec![("id", s(&c.id)), ("title", s(&c.title)), ("mine", Value::Bool(c.guest_id.as_deref() == Some(&g.id))), ("busy", Value::Bool(busy)), ("messages", Value::Arr(messages))])
}

/// Turns replies on or off, and sets how long, tools and messages a minute.
fn set_replies(host: &mut dyn Host, id: &str, body: &Value) -> Reply {
    let Some(c) = host.summary(id) else { return error(404, "No such chat.") };
    if body.get("on") == Some(&Value::Bool(true)) && c.project_id.as_deref().is_none_or(str::is_empty) {
        return error(400, "Put this chat in a project and invite people to it first: only the project's guests can reply.");
    }
    let Some(share) = live_share(host, id) else { return error(404, "Share this chat first.") };
    let old = share.get("replies").filter(|r| **r != Value::Null).map(|r| Replies::from_value(Some(r)));
    match update_replies(old.as_ref(), body, member(&share, "expiresAt"), host.now()) {
        Ok(next) => {
            if !shares_change(host, vec![("op", s("replies")), ("convId", s(id)), ("replies", next.value())]) {
                return error(503, "The shares could not be saved.");
            }
            ok(vec![("replies", next.value())])
        }
        Err(e) => error(400, e),
    }
}
