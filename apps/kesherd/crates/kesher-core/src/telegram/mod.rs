//! The user's own Telegram bot, as packages/core/src/telegram.ts (DH6.2): paired private chats only, a code made on
//! this computer that works once for ten minutes and five wrong tries, twenty messages in ten minutes, and commands
//! never approved from Telegram unless the user turned that on. Held to the recording `tests/fixtures/bots.jsonl`.
//! Library only: the network ([`Api`]) and the rest of KesherAI ([`App`]) are the caller's. Change both sides together.
//!
//! - this module: the settings, what a chat sends, and the polling;
//! - [`outbound`]: what a chat is shown (answers, approvals, questions, pictures) and its buttons;
//! - `routes`: the settings page's routes (`/api/telegram`).
//!
//! After `/lock` nothing is obeyed until the computer starts the bot again. A failed call's words never hold the token.

mod outbound;
mod routes;

pub use outbound::{acts_on_computer, split_text};

use crate::appauth::pairing::random_below;
use crate::js_coerce;
use crate::json::Value;
use kesher_base::{date::iso, js};

/// The most a bot may download from Telegram.
const MAX_FILE: f64 = 20.0 * 1024.0 * 1024.0;
const PAIR_MS: u64 = 10 * 60_000;
const PAIR_TRIES: u32 = 5;
const RATE_COUNT: usize = 20;
const RATE_MS: u64 = 10 * 60_000;
const ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/// Telegram's Bot API. The host keeps the token out of what it says when a call fails.
pub trait Api {
    /// `POST /bot<token>/<method>` with a JSON body: the HTTP status and the answer, when it is JSON.
    fn post(&mut self, token: &str, method: &str, body: &Value) -> Result<(u16, Option<Value>), String>;
    /// `sendPhoto` as a form.
    fn post_photo(&mut self, token: &str, chat: i64, name: &str, mime: &str, data: &[u8]) -> Result<(u16, Option<Value>), String>;
    /// `GET /file/bot<token>/<path>`: the HTTP status and the bytes.
    fn get_file(&mut self, token: &str, path: &str) -> Result<(u16, Vec<u8>), String>;
}

/// What the bot needs from the rest of KesherAI.
pub trait App {
    /// Milliseconds since 1970.
    fn now(&self) -> u64;
    /// Writes the `telegram` settings.
    fn save(&mut self, config: &Value);
    /// A new chat for Telegram: asks before every change, no computer control. Its id.
    fn new_conversation(&mut self, title: &str) -> Result<String, String>;
    /// Sends the user's text into a chat.
    fn send(&mut self, conversation: &str, text: &str) -> Result<(), String>;
    /// Answers an approval; false when it no longer waits.
    fn decide(&mut self, conversation: &str, request: &str, allow: bool) -> bool;
    /// Answers the agent's question; false when it no longer waits.
    fn answer(&mut self, conversation: &str, question: &str, text: &str) -> bool;
    /// A picture a chat made: its bytes and kind.
    fn image(&mut self, asset: &str) -> Option<(Vec<u8>, String)>;
    /// Tells the user on this computer and the phone.
    fn alert(&mut self, title: &str, body: &str);
    /// Whether Telegram is allowed (business mode can forbid it).
    fn allowed(&self) -> bool;
    /// Whether a chat's files can be saved; nothing is downloaded otherwise.
    fn saves_files(&self) -> bool;
    /// Saves a file of the chat in its folder: its path there.
    fn save_file(&mut self, conversation: &str, name: &str, data: &[u8]) -> Result<String, String>;
    /// Whether there is speech to text on this computer; nothing is downloaded otherwise.
    fn transcribes(&self) -> bool;
    /// Speech to text on this computer.
    fn transcribe(&mut self, data: &[u8], extension: &str) -> Result<String, String>;
}

/// The bot's two sides, borrowed for one call.
pub struct Host<'a> {
    /// Telegram.
    pub api: &'a mut dyn Api,
    /// KesherAI.
    pub app: &'a mut dyn App,
}

struct Pairing {
    code: String,
    expires: u64,
    tries: u32,
}

/// The bot.
pub struct Telegram {
    /// The `telegram` section of config.json; members this code does not know are kept.
    config: Value,
    running: bool,
    /// Set by `/lock`, cleared by the next start.
    locked: bool,
    /// Counts the starts, so the caller starts one polling loop for each.
    generation: u64,
    asked_name: bool,
    wait: u64,
    offset: i64,
    bot: Option<String>,
    error: Option<String>,
    pairing: Option<Pairing>,
    pending: Vec<(String, String)>,
    buttons: Vec<outbound::Button>,
    recent: Vec<(i64, Vec<u64>)>,
    log: Vec<(u64, String)>,
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn number(n: i64) -> Value {
    Value::number(n as f64)
}

/// Sets a member in its place, or adds it last.
fn set(target: &mut Value, key: &str, value: Value) {
    let Value::Obj(members) = target else { return };
    match members.iter_mut().find(|(k, _)| k == key) {
        Some((_, v)) => *v = value,
        None => members.push((key.into(), value)),
    }
}

fn unset(target: &mut Value, key: &str) {
    if let Value::Obj(members) = target {
        members.retain(|(k, _)| k != key);
    }
}

fn text_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// JavaScript's truthiness.
fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(n @ Value::Num(_)) => n.as_f64() != Some(0.0),
        Some(_) => true,
    }
}

/// A failure's words without the bot token, should a host leave it in.
fn without(said: &str, token: &str) -> String {
    said.replace(token, "<token>")
}

/// `/start <eight letters or digits>`, any case: the code, in capitals.
fn start_code(text: &str) -> Option<String> {
    let rest = text.get(..6).filter(|w| w.eq_ignore_ascii_case("/start")).map(|_| &text[6..])?;
    let code = js::trim(rest);
    (rest.starts_with(char::is_whitespace) && rest.ends_with(code) && code.len() == 8 && code.bytes().all(|b| b.is_ascii_alphanumeric())).then(|| code.to_ascii_uppercase())
}

impl Telegram {
    /// The bot with its saved settings.
    pub fn new(config: Value) -> Telegram {
        Telegram { config, running: false, locked: false, generation: 0, asked_name: false, wait: 1000, offset: 0, bot: None, error: None, pairing: None, pending: Vec::new(), buttons: Vec::new(), recent: Vec::new(), log: Vec::new() }
    }

    /// Whether the bot is on and polling.
    pub fn running(&self) -> bool {
        self.running
    }

    /// Changes with every start.
    pub fn generation(&self) -> u64 {
        self.generation
    }

    fn token(&self) -> Option<&str> {
        text_of(&self.config, "token").filter(|t| !t.is_empty())
    }

    fn chats(&self) -> Vec<i64> {
        match self.config.get("chats") {
            Some(Value::Arr(list)) => list.iter().filter_map(Value::as_f64).map(|n| n as i64).collect(),
            _ => Vec::new(),
        }
    }

    fn conversation_of(&self, chat: i64) -> Option<String> {
        self.config.get("conversations").and_then(|c| text_of(c, &chat.to_string())).filter(|c| !c.is_empty()).map(Into::into)
    }

    /// Sets or removes one entry of a table of the settings (`conversations`, `chatInfo`).
    fn entry(&mut self, table: &str, key: &str, value: Option<Value>) {
        let mut entries = self.config.get(table).cloned().unwrap_or(Value::Obj(Vec::new()));
        match value {
            Some(value) => set(&mut entries, key, value),
            None => unset(&mut entries, key),
        }
        set(&mut self.config, table, entries);
    }

    /// Forgets every paired chat.
    fn drop_chats(&mut self) {
        set(&mut self.config, "chats", Value::Arr(Vec::new()));
        set(&mut self.config, "chatInfo", Value::Obj(Vec::new()));
        set(&mut self.config, "conversations", Value::Obj(Vec::new()));
    }

    fn save(&mut self, host: &mut Host) {
        self.config = js_coerce::as_parsed(std::mem::replace(&mut self.config, Value::Null));
        host.app.save(&self.config);
    }

    fn note(&mut self, what: &str, host: &Host) {
        self.log.insert(0, (host.app.now(), what.into()));
        self.log.truncate(30);
    }

    /// Telegram's answer to a method, or its own words about why not.
    fn result(answer: Result<(u16, Option<Value>), String>) -> Result<Value, String> {
        let (status, body) = answer?;
        let body = body.unwrap_or(Value::Null);
        if truthy(body.get("ok")) {
            return Ok(body.get("result").cloned().unwrap_or(Value::Null));
        }
        Err(text_of(&body, "description").map_or_else(|| format!("Telegram answered {status}"), Into::into))
    }

    fn call(&self, method: &str, body: Vec<(&str, Value)>, host: &mut Host) -> Result<Value, String> {
        let token = self.token().ok_or("No bot token yet.")?;
        Self::result(host.api.post(token, method, &object(body))).map_err(|said| without(&said, token))
    }

    /// What Settings shows: never the token, never a message's text.
    pub fn status(&self, host: &Host) -> Value {
        let chats = self.chats().into_iter().map(|id| {
            let info = self.config.get("chatInfo").and_then(|i| i.get(&id.to_string()));
            let name = info.and_then(|i| text_of(i, "name")).map_or_else(|| id.to_string(), Into::into);
            let mut row = vec![("id", number(id)), ("name", Value::text(name))];
            if let Some(at) = info.and_then(|i| i.get("pairedAt")) {
                row.push(("pairedAt", at.clone()));
            }
            object(row)
        });
        let mut out = vec![
            ("enabled", Value::Bool(truthy(self.config.get("enabled")))),
            ("configured", Value::Bool(self.token().is_some())),
            ("running", Value::Bool(self.running)),
            ("allowed", Value::Bool(host.app.allowed())),
        ];
        if let Some(bot) = self.bot.as_ref().filter(|b| !b.is_empty()) {
            out.push(("bot", Value::text(bot.clone())));
        }
        out.push(("chats", Value::Arr(chats.collect())));
        if let Some(p) = self.pairing.as_ref().filter(|p| p.expires > host.app.now()) {
            out.push(("pairing", object(vec![("code", Value::text(p.code.clone())), ("expiresAt", Value::text(iso(p.expires as f64)))])));
        }
        out.push(("approveCommands", Value::Bool(truthy(self.config.get("approveCommands")))));
        let log = self.log.iter().map(|(at, what)| object(vec![("at", Value::text(iso(*at as f64))), ("what", Value::text(what.clone()))]));
        out.push(("log", Value::Arr(log.collect())));
        if let Some(error) = self.error.as_ref().filter(|e| !e.is_empty()) {
            out.push(("error", Value::text(error.clone())));
        }
        object(out)
    }

    /// Keeps a bot token after Telegram accepts it, and starts the bot. Returns the bot's name.
    pub fn set_token(&mut self, token: &str, host: &mut Host) -> Result<String, String> {
        let token = js::trim(token).to_string();
        let shaped = token.split_once(':').is_some_and(|(id, secret)| {
            id.len() >= 5 && id.bytes().all(|b| b.is_ascii_digit()) && secret.len() >= 30 && secret.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        });
        if !shaped {
            return Err("That does not look like a bot token (it looks like 123456789:AA…, from @BotFather).".into());
        }
        let old = self.config.get("token").cloned();
        set(&mut self.config, "token", Value::text(token.clone()));
        match self.call("getMe", Vec::new(), host) {
            Ok(me) => self.bot = text_of(&me, "username").map(Into::into),
            Err(said) => {
                match old {
                    Some(old) => set(&mut self.config, "token", old),
                    None => unset(&mut self.config, "token"),
                }
                return Err(format!("Telegram did not accept that token: {said}"));
            }
        }
        // A new bot: chats paired with the old one are not this bot's.
        if old.as_ref().and_then(Value::as_str) != Some(token.as_str()) {
            self.drop_chats();
        }
        set(&mut self.config, "enabled", Value::Bool(true));
        self.save(host);
        self.note("Bot connected", host);
        self.restart(host);
        Ok(self.bot.clone().unwrap_or_default())
    }

    /// Turns the bot on or off.
    pub fn set_enabled(&mut self, on: bool, host: &mut Host) {
        set(&mut self.config, "enabled", Value::Bool(on));
        self.save(host);
        self.note(if on { "Turned on" } else { "Turned off" }, host);
        self.restart(host);
    }

    /// Whether commands may be approved from Telegram (set on this computer only).
    pub fn set_approve_commands(&mut self, on: bool, host: &mut Host) {
        set(&mut self.config, "approveCommands", Value::Bool(on));
        self.save(host);
        self.note(if on { "Commands may be approved from Telegram" } else { "Commands need the computer or the app" }, host);
    }

    /// Opens pairing for ten minutes: one code, one chat.
    pub fn start_pairing(&mut self, host: &mut Host) -> Value {
        let code: String = (0..8).map(|_| char::from(ALPHABET[random_below(ALPHABET.len() as u32) as usize])).collect();
        let expires = host.app.now() + PAIR_MS;
        self.pairing = Some(Pairing { code: code.clone(), expires, tries: 0 });
        self.note("Pairing opened for 10 minutes", host);
        object(vec![("code", Value::text(code)), ("expiresAt", Value::text(iso(expires as f64)))])
    }

    /// Closes pairing.
    pub fn stop_pairing(&mut self) {
        self.pairing = None;
    }

    /// Removes a paired chat. Returns whether there was one.
    pub fn unpair(&mut self, chat: i64, host: &mut Host) -> bool {
        let chats = self.chats();
        if !chats.contains(&chat) {
            return false;
        }
        set(&mut self.config, "chats", Value::Arr(chats.into_iter().filter(|c| *c != chat).map(number).collect()));
        self.entry("chatInfo", &chat.to_string(), None);
        self.entry("conversations", &chat.to_string(), None);
        self.save(host);
        self.note("A chat was unpaired", host);
        true
    }

    /// Forgets the token and every paired chat.
    pub fn forget(&mut self, host: &mut Host) {
        self.stop();
        unset(&mut self.config, "token");
        self.drop_chats();
        set(&mut self.config, "enabled", Value::Bool(false));
        self.bot = None;
        self.pairing = None;
        self.save(host);
        self.note("Bot removed", host);
    }

    /// Starts when on, configured and allowed. The caller then runs [`Telegram::poll`] while it is running.
    pub fn start(&mut self, host: &Host) {
        if self.running || !truthy(self.config.get("enabled")) || self.token().is_none() || !host.app.allowed() {
            return;
        }
        (self.running, self.locked) = (true, false);
        self.generation += 1;
        (self.asked_name, self.wait) = (false, 1000);
    }

    /// Stops polling.
    pub fn stop(&mut self) {
        self.running = false;
    }

    fn restart(&mut self, host: &Host) {
        self.stop();
        self.start(host);
    }

    /// One turn of the long polling: how long to wait before the next, or `None` when the bot stopped.
    pub fn poll(&mut self, host: &mut Host) -> Option<u64> {
        if !self.running {
            return None;
        }
        if !std::mem::replace(&mut self.asked_name, true) && self.bot.is_none() {
            self.bot = self.call("getMe", Vec::new(), host).ok().and_then(|me| text_of(&me, "username").map(Into::into));
        }
        if !host.app.allowed() {
            self.note("Stopped: the organisation's business mode does not allow Telegram", host);
            self.running = false;
            return None;
        }
        let wanted = Value::Arr(vec![Value::text("message"), Value::text("callback_query")]);
        match self.call("getUpdates", vec![("offset", number(self.offset)), ("timeout", number(50)), ("allowed_updates", wanted)], host) {
            Ok(Value::Arr(updates)) => {
                (self.error, self.wait) = (None, 1000);
                for update in &updates {
                    if let Some(id) = update.get("update_id").and_then(Value::as_f64) {
                        self.offset = id as i64 + 1;
                    }
                    // One update that fails does not stop the others.
                    let _ = self.handle(update, host);
                }
                Some(0)
            }
            answer => {
                self.error = Some(answer.err().unwrap_or_else(|| "Telegram sent no list of updates".into()));
                let wait = self.wait;
                self.wait = (wait * 2).min(60_000);
                Some(wait)
            }
        }
    }

    fn limited(&mut self, chat: i64, now: u64) -> usize {
        let at = self.recent.iter().position(|(c, _)| *c == chat).unwrap_or_else(|| {
            self.recent.push((chat, Vec::new()));
            self.recent.len() - 1
        });
        let times = &mut self.recent[at].1;
        times.retain(|t| now.saturating_sub(*t) < RATE_MS);
        // Past the limit the count no longer matters, so the list stays short under a flood.
        if times.len() > RATE_COUNT + 1 {
            times.remove(0);
        }
        times.push(now);
        times.len()
    }

    /// One update from Telegram.
    pub fn handle(&mut self, update: &Value, host: &mut Host) -> Result<(), String> {
        if self.locked {
            return Ok(());
        }
        if let Some(press) = update.get("callback_query").filter(|q| truthy(Some(q))) {
            self.button_pressed(press, host);
            return Ok(());
        }
        // Only a person, in a private chat, writing it themselves.
        let Some(m) = update.get("message") else { return Ok(()) };
        let private = m.get("chat").and_then(|c| text_of(c, "type")) == Some("private");
        let bot = truthy(m.get("from").and_then(|f| f.get("is_bot")));
        if !private || bot || ["forward_origin", "forward_from", "via_bot"].iter().any(|k| truthy(m.get(k))) {
            return Ok(());
        }
        let Some(chat) = m.get("chat").and_then(|c| c.get("id")).and_then(Value::as_f64).map(|n| n as i64) else { return Ok(()) };
        let text = js::trim(text_of(m, "text").or_else(|| text_of(m, "caption")).unwrap_or("")).to_string();
        if !self.chats().contains(&chat) {
            return self.try_pair(chat, &text, m.get("from"), host);
        }
        let count = self.limited(chat, host.app.now());
        if count > RATE_COUNT {
            return if count == RATE_COUNT + 1 { self.say(chat, "Too many messages. Wait a few minutes.", None, host) } else { Ok(()) };
        }
        match text.as_str() {
            "/lock" => self.lock(chat, host),
            "/new" => {
                self.entry("conversations", &chat.to_string(), None);
                self.save(host);
                self.say(chat, "Started a fresh chat. Write your message.", None, host)
            }
            t if t == "/help" || t == "/start" || t.starts_with("/start ") => self.say(chat, "Connected to KesherAI. Write anything.\n/new — a fresh chat\n/lock — turn the bot off at once (only the computer turns it on again)", None, host),
            _ => self.forward(chat, m, &text, host),
        }
    }

    fn lock(&mut self, chat: i64, host: &mut Host) -> Result<(), String> {
        set(&mut self.config, "enabled", Value::Bool(false));
        self.save(host);
        // Stops even when Telegram cannot be told.
        let said = self.say(chat, "🔒 Locked. The bot is off; turn it on again on the computer (Settings → Phone → Telegram).", None, host);
        self.note("Locked from Telegram", host);
        host.app.alert("Telegram locked", "The bot was turned off from the Telegram chat. Turn it on again in Settings → Phone → Telegram.");
        self.stop();
        self.locked = true;
        said
    }

    /// A paired chat's message goes into its KesherAI chat.
    fn forward(&mut self, chat: i64, m: &Value, text: &str, host: &mut Host) -> Result<(), String> {
        let document = m.get("document");
        let kind = document.and_then(|d| text_of(d, "mime_type")).unwrap_or("");
        let photo = match m.get("photo") {
            Some(Value::Arr(sizes)) => sizes.last(),
            _ => None,
        };
        let picture = photo.or_else(|| document.filter(|_| matches!(kind, "image/png" | "image/jpeg" | "image/webp")));
        let sound = m.get("voice").or_else(|| m.get("audio"));
        if text.is_empty() && picture.is_none() && sound.is_none() {
            return self.say(chat, "Text, pictures and voice messages work here.", None, host);
        }
        let extension = match kind {
            "image/png" => "png",
            "image/webp" => "webp",
            _ => "jpg",
        };
        if let Err(said) = self.deliver(chat, text, picture.map(|p| (p, extension)), sound, host) {
            if said.to_lowercase().contains("not found") {
                self.entry("conversations", &chat.to_string(), None);
                self.save(host);
            }
            return self.say(chat, &format!("Could not send that: {said}"), None, host);
        }
        Ok(())
    }

    fn deliver(&mut self, chat: i64, text: &str, picture: Option<(&Value, &str)>, sound: Option<&Value>, host: &mut Host) -> Result<(), String> {
        let conversation = match self.conversation_of(chat) {
            Some(known) => known,
            None => {
                let about = if !text.is_empty() { text } else if picture.is_some() { "picture" } else { "voice message" };
                let made = host.app.new_conversation(&format!("Telegram: {}", js::head(about, 40)))?;
                self.entry("conversations", &chat.to_string(), Some(Value::text(made.clone())));
                self.save(host);
                made
            }
        };
        let _ = self.call("sendChatAction", vec![("chat_id", number(chat)), ("action", Value::text("typing"))], host);
        let mut message = text.to_string();
        if let Some(sound) = sound {
            // Written down on this computer, sent as text, and shown back so it can be checked.
            if !host.app.transcribes() {
                return Err("Speech to text is not available.".into());
            }
            let data = self.download(sound, host)?;
            let heard = host.app.transcribe(&data, ".ogg")?;
            let heard = js::trim(&heard).to_string();
            if heard.is_empty() {
                return Err("Could not make out any words.".into());
            }
            self.say(chat, &format!("🎙 {heard}"), None, host)?;
            message = [text, heard.as_str()].iter().filter(|p| !p.is_empty()).copied().collect::<Vec<_>>().join("\n\n");
        }
        if let Some((picture, extension)) = picture {
            if !host.app.saves_files() {
                return Err("Pictures are not available.".into());
            }
            let data = self.download(picture, host)?;
            let name = format!("telegram-{}.{extension}", host.app.now());
            let path = host.app.save_file(&conversation, &name, &data)?;
            let asked = if message.is_empty() { "What is in this picture?" } else { &message };
            message = format!("{asked}\n\n(The user sent a picture from Telegram: {path} — look at it with your file tools.)");
        }
        host.app.send(&conversation, &message)
    }

    /// A file the chat sent: only from Telegram's own file address, at most 20 MB.
    fn download(&self, file: &Value, host: &mut Host) -> Result<Vec<u8>, String> {
        const TOO_BIG: &str = "That file is too big (over 20 MB).";
        let too_big = |v: &Value| v.get("file_size").and_then(Value::as_f64).is_some_and(|s| s > MAX_FILE);
        if too_big(file) {
            return Err(TOO_BIG.into());
        }
        let found = self.call("getFile", vec![("file_id", file.get("file_id").cloned().unwrap_or(Value::Null))], host)?;
        let plain = |p: &&str| !p.is_empty() && !p.contains("..") && p.bytes().all(|b| b.is_ascii_alphanumeric() || b"_./-".contains(&b));
        let path = text_of(&found, "file_path").filter(plain).ok_or("Telegram did not give the file.")?;
        if too_big(&found) {
            return Err(TOO_BIG.into());
        }
        let token = self.token().ok_or("No bot token yet.")?;
        let (status, data) = host.api.get_file(token, path).map_err(|said| without(&said, token))?;
        if !(200..300).contains(&status) {
            return Err(format!("Telegram answered {status}"));
        }
        if data.len() as f64 > MAX_FILE {
            return Err(TOO_BIG.into());
        }
        Ok(data)
    }

    /// An unknown chat: only `/start <the code>` while pairing is open pairs it; everything else gets no answer.
    fn try_pair(&mut self, chat: i64, text: &str, from: Option<&Value>, host: &mut Host) -> Result<(), String> {
        let now = host.app.now();
        let Some(open) = self.pairing.as_mut().filter(|p| p.expires >= now) else { return Ok(()) };
        let Some(code) = start_code(text) else { return Ok(()) };
        if code != open.code {
            open.tries += 1;
            if open.tries >= PAIR_TRIES {
                self.pairing = None;
                self.note("Pairing closed after wrong codes", host);
                host.app.alert("Telegram: pairing closed", "Someone sent wrong pairing codes to your bot five times, so pairing was closed. If it was not you, nothing was paired; you can open pairing again in Settings.");
            }
            return Ok(());
        }
        self.pairing = None;
        let part = |k| from.and_then(|f| text_of(f, k)).filter(|s| !s.is_empty());
        let mut name = [part("first_name"), part("last_name")].into_iter().flatten().collect::<Vec<_>>().join(" ");
        if let Some(user) = part("username") {
            name = format!("{name} (@{user})");
        }
        if name.is_empty() {
            name = chat.to_string();
        }
        let mut chats: Vec<Value> = self.chats().into_iter().map(number).collect();
        chats.push(number(chat));
        set(&mut self.config, "chats", Value::Arr(chats));
        self.entry("chatInfo", &chat.to_string(), Some(object(vec![("name", Value::text(name.clone())), ("pairedAt", Value::text(iso(now as f64)))])));
        self.save(host);
        self.note(&format!("Paired: {name}"), host);
        host.app.alert("Telegram chat paired", &format!("{name} can now talk to KesherAI from Telegram. If this was not you, remove it in Settings → Phone → Telegram."));
        self.say(chat, "✅ Connected to KesherAI on your computer.\n\nWrite anything. Changes on the computer always ask you first.\n/new — a fresh chat\n/lock — turn the bot off at once\n\nKeep your Telegram account safe (turn on Telegram's two-step verification): whoever has this chat can talk to your computer.", None, host)
    }
}
