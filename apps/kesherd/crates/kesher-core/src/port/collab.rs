//! K44, the rules of shared projects and chats (collab-locks.ts, collab-lock-store.ts, shared-chat.ts), as a library.
//! The lock book is kept in its file and written by `scene_locks.rs`. Rooms and reply counts are live state of the
//! app, so those routes stay in TypeScript. The clock is an argument of every call.
#![allow(dead_code)] // the lock book is used (scene_locks.rs); the reply rules are not yet

use std::fs;
use std::path::Path;

use crate::agent::tools_write::sha256;
use crate::agent_rules::js_space;
use crate::chat_search::is_letter;
use crate::games::unreal_bridge::iso;
use crate::json::{Value, Wire};
use crate::sessions_usage::iso_ms;

use super::Route;

pub(super) static ROUTES: &[Route] = &[];

const TTL_MS: f64 = 30_000.0;
const MAX_TTL_MS: f64 = 600_000.0;
const MAX_LOCKS: usize = 500;

fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn s(text: impl Into<String>) -> Value {
    Value::Str(text.into())
}

/// Folders the engine or a tool owns, and files that may never travel (collab-packet.ts).
const BLOCKED_DIRS: [&str; 11] = ["library", "binaries", "intermediate", "saved", "deriveddatacache", ".git", ".godot", ".import", "node_modules", "plugins", "kesherai"];
const BLOCKED_EXTS: [&str; 18] = ["exe", "dll", "so", "dylib", "bat", "cmd", "ps1", "sh", "msi", "com", "scr", "jar", "lnk", "vbs", "js", "mjs", "cjs", "py"];
const BLOCKED_KEYS: [&str; 5] = ["uplugin", "pem", "key", "pfx", "env"];

/// `packetPathProblem`: why a project-relative path is refused.
pub(super) fn path_problem(path: &str) -> Option<&'static str> {
    if path.is_empty() {
        return Some("a path is missing");
    }
    if units(path) > 260 {
        return Some("a path is too long");
    }
    if path.contains(['\\', ':']) || path.starts_with('/') || path.chars().any(|c| c < ' ') {
        return Some("a path must be project-relative with / only");
    }
    if path.split('/').any(|p| matches!(p, ".." | "." | "")) {
        return Some("a path must not leave the project");
    }
    let low = path.to_ascii_lowercase();
    if low.split('/').any(|p| BLOCKED_DIRS.contains(&p) || p == ".kesher") {
        return Some("a path is in a folder the engine or KesherAI owns");
    }
    if low.rsplit_once('.').is_some_and(|(_, e)| BLOCKED_EXTS.contains(&e) || BLOCKED_KEYS.contains(&e)) {
        return Some("a program or script file is not allowed in a packet");
    }
    None
}

/// Why a lock key is refused: a scene path, optionally `#object`.
pub(super) fn lock_key_problem(key: &str) -> Option<&'static str> {
    if key.is_empty() || units(key) > 300 {
        return Some("the lock key is empty or too long");
    }
    let mut parts = key.split('#');
    let path = parts.next().unwrap_or("");
    let object = parts.next();
    if parts.next().is_some() {
        return Some("the lock key has more than one #");
    }
    if let Some(o) = object {
        let ok = o.chars().next().is_some_and(|c| !js_space(c)) && units(o) <= 120 && !o.contains('\0');
        if !ok {
            return Some("the object name is not allowed");
        }
    }
    path_problem(path)
}

/// `[\p{L}\p{N} ._-]`.
pub(super) fn label_char(c: char) -> bool {
    is_letter(c) || " ._-".contains(c)
}

fn plain_label(owner: &str) -> bool {
    (1..=60).contains(&owner.chars().count()) && owner.chars().all(label_char)
}

/// The owner's colour, 0 to 7.
pub(super) fn owner_color(owner: &str) -> u32 {
    let first = |c: char| u32::from(c.encode_utf16(&mut [0; 2])[0]);
    owner.chars().fold(7u32, |h, c| h.wrapping_mul(31).wrapping_add(first(c))) % 8
}

/// One lock.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Lock {
    pub key: String,
    pub owner: String,
    pub taken_at: f64,
    pub expires_at: f64,
    /// Who holds it (a device id), when that is not the label.
    pub holder: Option<String>,
}

impl Lock {
    /// Who the lock belongs to.
    fn holder(&self) -> &str {
        self.holder.as_deref().unwrap_or(&self.owner)
    }

    pub(super) fn value(&self) -> Value {
        let mut value = obj(vec![
            ("key", s(&self.key)),
            ("owner", s(&self.owner)),
            ("color", Value::number(owner_color(&self.owner).into())),
            ("takenAt", Value::number(self.taken_at)),
            ("expiresAt", Value::number(self.expires_at)),
        ]);
        if let (Value::Obj(members), Some(holder)) = (&mut value, &self.holder) {
            members.push(("holder".to_string(), s(holder)));
        }
        value
    }

    /// The lock as everyone sees it: without the holder's id.
    pub(super) fn shown(&self) -> Value {
        Lock { holder: None, ..self.clone() }.value()
    }
}

/// The answer of [`LockBook::take`].
#[derive(Debug, PartialEq)]
pub(super) enum Take {
    Ok { lock: Lock, renewed: bool },
    Taken { held_by: String, expires_at: f64 },
    Invalid(&'static str),
}

/// The live locks of one project, in the order their keys were first taken.
#[derive(Default)]
pub(super) struct LockBook {
    locks: Vec<Lock>,
}

impl LockBook {
    fn at(&self, key: &str) -> Option<usize> {
        self.locks.iter().position(|l| l.key == key)
    }

    /// Drops the locks that ran out.
    fn sweep(&mut self, now: f64) {
        self.locks.retain(|l| l.expires_at > now);
    }

    /// Takes or renews a lock; `takeover` is the project owner's.
    pub(super) fn take(&mut self, key: &str, owner: &str, holder: &str, ttl_ms: Option<f64>, takeover: bool, now: f64) -> Take {
        if let Some(problem) = lock_key_problem(key).or_else(|| (!plain_label(owner)).then_some("the owner is not a plain label")) {
            return Take::Invalid(problem);
        }
        self.sweep(now);
        let at = self.at(key);
        let held = at.map(|i| &self.locks[i]);
        if let Some(h) = held.filter(|h| h.holder() != holder && !takeover) {
            return Take::Taken { held_by: h.owner.clone(), expires_at: h.expires_at };
        }
        if held.is_none() && self.locks.len() >= MAX_LOCKS {
            return Take::Invalid("too many locks are held");
        }
        let ttl = ttl_ms.unwrap_or(TTL_MS);
        let ttl = if ttl.is_finite() { ttl.floor() } else { TTL_MS };
        let kept = held.filter(|h| h.holder() == holder).map(|h| h.taken_at);
        let lock = Lock { key: key.to_string(), owner: owner.to_string(), taken_at: kept.unwrap_or(now), expires_at: now + ttl.clamp(1000.0, MAX_TTL_MS), holder: (holder != owner).then(|| holder.to_string()) };
        match at {
            Some(i) => self.locks[i] = lock.clone(),
            None => self.locks.push(lock.clone()),
        }
        Take::Ok { lock, renewed: kept.is_some() }
    }

    /// Releases a lock of `holder`, or anyone's with `takeover`.
    pub(super) fn release(&mut self, key: &str, holder: &str, takeover: bool, now: f64) -> bool {
        self.sweep(now);
        let Some(i) = self.at(key).filter(|&i| takeover || self.locks[i].holder() == holder) else { return false };
        self.locks.remove(i);
        true
    }

    /// Drops every lock of one holder and returns their keys.
    pub(super) fn release_all(&mut self, holder: &str) -> Vec<String> {
        let keys: Vec<String> = self.locks.iter().filter(|l| l.holder() == holder).map(|l| l.key.clone()).collect();
        self.locks.retain(|l| l.holder() != holder);
        keys
    }

    /// Who keeps `owner` from writing to `key`: the holder of the object's or the scene's lock.
    pub(super) fn held_by_another(&mut self, key: &str, holder: &str, now: f64) -> Option<String> {
        self.sweep(now);
        let scene = key.split('#').next().unwrap_or(key);
        [key, scene].iter().find_map(|k| self.at(k).map(|i| &self.locks[i]).filter(|l| l.holder() != holder).map(|l| l.owner.clone()))
    }

    /// Every live lock, oldest first. Locks of one moment are in code point order (the app uses the locale's).
    pub(super) fn list(&mut self, now: f64) -> Vec<Lock> {
        self.sweep(now);
        let mut list = self.locks.clone();
        list.sort_by(|a, b| a.taken_at.total_cmp(&b.taken_at).then_with(|| a.key.cmp(&b.key)));
        list
    }

    fn snapshot(&mut self, now: f64) -> Value {
        obj(vec![("v", Value::number(1.0)), ("locks", Value::Arr(self.list(now).iter().map(Lock::value).collect()))])
    }

    /// Loads a snapshot, keeping the well-formed locks that are still alive.
    pub(super) fn restore(&mut self, snapshot: &Value, now: f64) -> usize {
        self.locks.clear();
        let Some(Value::Arr(list)) = snapshot.get("locks") else { return 0 };
        for raw in list.iter().take(MAX_LOCKS) {
            let text = |k: &str| raw.get(k).and_then(Value::as_str);
            let num = |k: &str| raw.get(k).and_then(Value::as_f64);
            let (Some(key), Some(owner), Some(taken_at), Some(expires_at)) = (text("key"), text("owner"), num("takenAt"), num("expiresAt")) else { continue };
            if lock_key_problem(key).is_some() || !plain_label(owner) || expires_at <= now || expires_at - now > MAX_TTL_MS {
                continue;
            }
            let holder = text("holder").filter(|h| *h != owner && units(h) <= 100).map(str::to_string);
            let lock = Lock { key: key.to_string(), owner: owner.to_string(), taken_at, expires_at, holder };
            match self.at(key) {
                Some(i) => self.locks[i] = lock,
                None => self.locks.push(lock),
            }
        }
        self.locks.len()
    }
}

/// The locks of every shared project and their one file. Its writer must be the only one.
#[derive(Default)]
pub(super) struct LockStore {
    books: Vec<(String, LockBook)>,
}

impl LockStore {
    /// Reads the file; a missing or damaged one means no locks.
    pub(super) fn load(file: &Path, now: f64) -> Self {
        let data = fs::read_to_string(file).ok().and_then(|t| Value::parse(&t));
        Self::from_value(data.as_ref(), now)
    }

    /// The books of the file's JSON; anything else means no locks.
    pub(super) fn from_value(data: Option<&Value>, now: f64) -> Self {
        let mut store = Self::default();
        if let Some(Value::Obj(projects)) = data.and_then(|d| d.get("projects")) {
            for (id, snapshot) in projects.iter().take(200) {
                let mut book = LockBook::default();
                if book.restore(snapshot, now) > 0 {
                    store.books.push((id.clone(), book));
                }
            }
        }
        store
    }

    pub(super) fn book(&mut self, project: &str) -> &mut LockBook {
        let at = self.books.iter().position(|(id, _)| id == project).unwrap_or_else(|| {
            self.books.push((project.to_string(), LockBook::default()));
            self.books.len() - 1
        });
        &mut self.books[at].1
    }

    /// Drops every lock of one holder in every project, and says how many.
    pub(super) fn release_all(&mut self, holder: &str) -> usize {
        self.books.iter_mut().map(|(_, book)| book.release_all(holder).len()).sum()
    }

    /// The file's text: live locks only.
    pub(super) fn text(&mut self, now: f64) -> String {
        let projects: Vec<(String, Value)> =
            self.books.iter_mut().filter_map(|(id, book)| (!book.list(now).is_empty()).then(|| (id.clone(), book.snapshot(now)))).collect();
        obj(vec![("v", Value::number(1.0)), ("projects", Value::Obj(projects))]).write()
    }
}

/// A share's reply settings.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Replies {
    pub on: bool,
    pub until: Option<String>,
    pub tools: bool,
    pub per_minute: f64,
    pub muted: Vec<String>,
}

impl Default for Replies {
    fn default() -> Self {
        Self { on: false, until: None, tools: false, per_minute: 6.0, muted: Vec::new() }
    }
}

impl Replies {
    /// `replies` of a share; a member that is missing keeps the default.
    pub(super) fn from_value(value: Option<&Value>) -> Self {
        let mut r = Self::default();
        let Some(v) = value else { return r };
        r.on = v.get("on") == Some(&Value::Bool(true));
        r.until = v.get("until").and_then(Value::as_str).map(str::to_string);
        r.tools = v.get("tools") == Some(&Value::Bool(true));
        r.per_minute = v.get("perMinute").and_then(Value::as_f64).unwrap_or(r.per_minute);
        r.muted = v.get("muted").and_then(Vec::<String>::from_value).unwrap_or_default();
        r
    }

    pub(super) fn value(&self) -> Value {
        obj(vec![
            ("on", Value::Bool(self.on)),
            ("until", self.until.clone().map_or(Value::Null, Value::Str)),
            ("tools", Value::Bool(self.tools)),
            ("perMinute", Value::number(self.per_minute)),
            ("muted", self.muted.to_value()),
        ])
    }
}

/// The part of a share the reply rules read.
pub(super) struct ShareTimes<'a> {
    pub expires_at: Option<&'a str>,
    pub replies: Option<&'a Replies>,
}

/// Whether replies have ended (their own time or the share's). A time that cannot be read has ended.
pub(super) fn replies_ended(share: &ShareTimes<'_>, now: f64) -> bool {
    let until = share.replies.and_then(|r| r.until.as_deref());
    [share.expires_at, until].into_iter().flatten().filter(|t| !t.is_empty()).any(|t| !iso_ms(t.as_bytes()).is_some_and(|ms| ms > now))
}

/// Why a guest cannot write in a chat (`None`: they can). `guest` is (device id, project, role).
pub(super) fn reply_denial(share: Option<&ShareTimes<'_>>, guest: (&str, &str, &str), chat_project: Option<&str>, now: f64) -> Option<&'static str> {
    let (id, project, role) = guest;
    if !chat_project.is_some_and(|p| !p.is_empty() && p == project) {
        return Some("other-project");
    }
    let Some(share) = share else { return Some("not-shared") };
    let Some(replies) = share.replies.filter(|r| r.on) else { return Some("off") };
    if replies_ended(share, now) {
        return Some("ended");
    }
    if role != "edit" {
        return Some("read-only");
    }
    replies.muted.iter().any(|m| m == id).then_some("muted")
}

/// JavaScript's `Number(x)` for what a request's body can hold.
fn to_number(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Num(_) => value.as_f64().unwrap_or(f64::NAN),
        Value::Str(t) => {
            let t = t.trim_matches(js_space);
            if t.is_empty() {
                0.0
            } else {
                t.parse().unwrap_or(f64::NAN)
            }
        }
        _ => f64::NAN,
    }
}

/// New reply settings from what the owner sent, or the error to show.
pub(super) fn update_replies(old: Option<&Replies>, body: &Value, share_expires_at: Option<&str>, now: f64) -> Result<Replies, &'static str> {
    let mut next = old.cloned().unwrap_or_default();
    let flag = |k: &str, wrong: &'static str| match body.get(k) {
        None => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(_) => Err(wrong),
    };
    if let Some(on) = flag("on", "on: true or false.")? {
        next.on = on;
    }
    if let Some(tools) = flag("tools", "tools: true or false.")? {
        next.tools = tools;
    }
    if let Some(v) = body.get("perMinute") {
        let n = to_number(v);
        if ![2.0, 6.0, 12.0].contains(&n) {
            return Err("Messages a minute: 2, 6, 12.");
        }
        next.per_minute = n;
    }
    if let Some(v) = body.get("hours") {
        let h = to_number(v);
        if ![0.0, 1.0, 24.0, 168.0].contains(&h) {
            return Err("Replies work 1 hour, 1 day, 7 days or as long as the link.");
        }
        let own = if h > 0.0 { now + h * 3_600_000.0 } else { f64::INFINITY };
        let share = share_expires_at.filter(|t| !t.is_empty()).map_or(f64::INFINITY, |t| iso_ms(t.as_bytes()).unwrap_or(f64::NAN));
        let end = if share.is_nan() { f64::NAN } else { own.min(share) };
        next.until = end.is_finite().then(|| iso(end));
    }
    if !next.on {
        next.tools = false;
    }
    Ok(next)
}

/// Messages a guest sent in the last minute.
#[derive(Default)]
pub(super) struct ReplyLimit {
    times: Vec<(String, Vec<f64>)>,
}

impl ReplyLimit {
    /// Takes one message: 0 when it may go, else the seconds to wait.
    pub(super) fn take(&mut self, key: &str, per_minute: usize, now: f64) -> u32 {
        let at = self.times.iter().position(|(k, _)| k == key).unwrap_or_else(|| {
            self.times.push((key.to_string(), Vec::new()));
            self.times.len() - 1
        });
        let recent = &mut self.times[at].1;
        recent.retain(|t| now - t < 60_000.0);
        if recent.len() >= per_minute {
            return recent.first().map_or(1.0, |first| ((first + 60_000.0 - now) / 1000.0).ceil().max(1.0)) as u32;
        }
        recent.push(now);
        if self.times.len() > 500 {
            self.times.retain(|(_, v)| v.iter().any(|t| now - t < 60_000.0));
        }
        0
    }
}

/// A short tag for a guest, from their device id.
pub(super) fn guest_tag(device: &str) -> String {
    sha256(device.as_bytes()).chars().take(4).collect()
}

/// The name in a guest's label, then their tag.
pub(super) fn guest_label_name(name: &str, tag: Option<&str>) -> String {
    let tag: String = tag.unwrap_or("").chars().filter(char::is_ascii_hexdigit).take(8).collect();
    let room = if tag.is_empty() { 40 } else { 38 - tag.len() };
    let bare: String = name.chars().filter(|c| !matches!(c, '[' | ']' | '\n' | ':' | '#')).collect();
    let cut = String::from_utf16_lossy(&bare.trim_matches(js_space).encode_utf16().take(room).collect::<Vec<_>>());
    let who = Some(cut.trim_matches(js_space)).filter(|w| !w.is_empty()).unwrap_or("Guest");
    if tag.is_empty() {
        who.to_string()
    } else {
        format!("{who} #{tag}")
    }
}

/// A guest's message for the owner's chat: labelled, with nothing KesherAI reads as its own header or as `@helper`.
pub(super) fn guest_message(name: &str, text: &str, tag: Option<&str>) -> String {
    let unified = text.replace("\r\n", "\n").replace('\r', "\n");
    let cut = String::from_utf16_lossy(&unified.trim_matches(js_space).encode_utf16().take(4000).collect::<Vec<_>>());
    let chars: Vec<char> = cut.chars().collect();
    // "[something:" within 60 units could be a header: its bracket becomes a round one.
    let header = |i: usize| {
        let mut seen = 0;
        chars[i + 1..].iter().take_while(|&&c| c != ']' && c != '\n').any(|&c| {
            let found = c == ':' && seen <= 60;
            seen += c.len_utf16();
            found
        })
    };
    let name_char = |c: char| label_char(c) && c != ' ';
    let body: String = (0..chars.len())
        .map(|i| match chars[i] {
            '[' if header(i) => '(',
            '@' if (i == 0 || js_space(chars[i - 1])) && chars.get(i + 1..i + 3).is_some_and(|n| n.iter().all(|&c| name_char(c))) => '＠',
            c => c,
        })
        .collect();
    if body.is_empty() {
        return String::new();
    }
    format!("[Guest: {}]\n{body}", guest_label_name(name, tag))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn replay(function: &str, input: &Value) -> Value {
        let t = |k: &str| input.get(k).and_then(Value::as_str).unwrap_or("");
        let text = |k: &str| input.get(k).and_then(Value::as_str);
        let num = |k: &str| input.get(k).and_then(Value::as_f64);
        let opt = |p: Option<&str>| p.map_or(Value::Null, s);
        let replies = input.get("replies").filter(|r| **r != Value::Null).map(|r| Replies::from_value(Some(r)));
        let share = ShareTimes { expires_at: text("expiresAt"), replies: replies.as_ref() };
        match function {
            "key" => opt(lock_key_problem(t("key"))),
            "color" => Value::number(owner_color(t("owner")).into()),
            "book" => {
                let mut book = LockBook::default();
                let Some(Value::Arr(steps)) = input.get("steps") else { panic!("steps") };
                let answers = steps.iter().map(|step| {
                    let t = |k: &str| step.get(k).and_then(Value::as_str).unwrap_or("");
                    let now = step.get("now").and_then(Value::as_f64).expect("now");
                    let takeover = step.get("override") == Some(&Value::Bool(true));
                    match t("op") {
                        "take" => match book.take(t("key"), t("owner"), t("owner"), step.get("ttl").and_then(Value::as_f64), takeover, now) {
                            Take::Ok { lock, renewed } => obj(vec![("ok", Value::Bool(true)), ("lock", lock.value()), ("renewed", Value::Bool(renewed))]),
                            Take::Taken { held_by, expires_at } => obj(vec![("ok", Value::Bool(false)), ("reason", s("taken")), ("heldBy", s(held_by)), ("expiresAt", Value::number(expires_at))]),
                            Take::Invalid(problem) => obj(vec![("ok", Value::Bool(false)), ("reason", s("invalid")), ("problem", s(problem))]),
                        },
                        "release" => Value::Bool(book.release(t("key"), t("owner"), takeover, now)),
                        "releaseAll" => book.release_all(t("owner")).to_value(),
                        "canWrite" => book.held_by_another(t("key"), t("owner"), now).map_or(Value::Null, s),
                        "list" => Value::Arr(book.list(now).iter().map(Lock::value).collect()),
                        "restore" => Value::number(book.restore(&Value::parse(t("text")).unwrap_or(Value::Null), now) as f64),
                        "snapshot" => s(book.snapshot(now).write()),
                        other => panic!("unknown step {other}"),
                    }
                });
                Value::Arr(answers.collect())
            }
            "canReply" => {
                let guest = (t("id"), t("project"), t("role"));
                let shared = input.get("shared") == Some(&Value::Bool(true));
                opt(reply_denial(shared.then_some(&share), guest, text("chatProject"), num("now").expect("now")))
            }
            "update" => match update_replies(replies.as_ref(), input.get("body").expect("body"), text("expiresAt"), num("now").expect("now")) {
                Ok(r) => r.value(),
                Err(e) => obj(vec![("error", s(e))]),
            },
            "limit" => {
                let mut limit = ReplyLimit::default();
                let Some(Value::Arr(times)) = input.get("times") else { panic!("times") };
                Value::Arr(times.iter().map(|now| Value::number(limit.take("g", 2, now.as_f64().expect("a time")).into())).collect())
            }
            "tag" => s(guest_tag(t("device"))),
            "message" => Value::Arr(vec![s(guest_message(t("name"), t("text"), text("tag"))), s(guest_label_name(t("name"), text("tag")))]),
            other => panic!("unknown function {other}"),
        }
    }

    #[test]
    fn a_label_is_letters_and_numbers_only() {
        // Also marks that std counts as alphabetic, which `\p{L}` and `\p{N}` do not hold.
        assert!(['a', 'ש', '7', 'Ⅻ', ' ', '.', '_', '-'].into_iter().all(label_char));
        assert!(!['\u{93e}', '\u{345}', '\u{5b4}', '@', '/', '\u{24b6}'].into_iter().any(label_char));
    }

    #[test]
    fn the_rules_are_those_of_the_typescript() {
        let mut count = 0;
        for (function, input, out, line) in super::super::golden(include_str!("../../tests/fixtures/collab.jsonl")) {
            count += 1;
            let got = replay(&function, &input);
            assert_eq!(got.write(), out.write(), "{line}");
        }
        assert!(count > 50, "{count}");
    }

    #[test]
    fn the_store_keeps_live_locks() {
        let file = std::env::temp_dir().join(format!("kesherd-locks-{}.json", std::process::id()));
        let mut store = LockStore::default();
        store.book("p").take("a.tscn", "Dana", "Dana", None, false, 1000.0);
        store.book("empty");
        fs::write(&file, store.text(1000.0)).expect("a file");
        let mut read = LockStore::load(&file, 2000.0);
        assert_eq!(read.book("p").list(2000.0).len(), 1);
        assert_eq!(read.books.len(), 1);
        assert_eq!(LockStore::load(&file, 100_000.0).text(100_000.0), r#"{"v":1,"projects":{}}"#);
        let _ = fs::remove_file(file);
    }
}
