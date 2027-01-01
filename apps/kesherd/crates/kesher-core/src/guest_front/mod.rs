//! The guests, shares and shared scenes of a project as one front (routes/guests.ts, routes/shared-chat.ts,
//! routes/rooms.ts, routes/collab-locks.ts and the changing half of routes/shares.ts), as a library: nothing listens
//! and nothing calls it. Change both sides together.
//!
//! Who is let in is decided by [`crate::appauth::app_auth::decide`]; the rules are the ones already ported in `port`
//! (invites, engine folders, locks, rooms, typing, replies). Every effect goes through the [`Host`] traits.
//!
//! [`GuestFront::handle`] answers one request. It takes `&mut self`, so a cap that is checked and then used holds for
//! requests that arrive together; a caller keeps one front behind one lock.
//!
//! No route here answers an approval or a question, and [`Host`] has no way to: only the owner's own routes do, which a
//! guest key never reaches, and a request nobody answers stays unanswered.

mod chats;
mod clean;
mod people;
mod scenes;
mod shares;

use std::collections::HashMap;
use std::path::PathBuf;

use crate::appauth::app_auth::{decide, AuthRequest, AuthState, Caller, Decision, Device};
use crate::appauth::device_keys::DeviceKeys;
use crate::appauth::guards::{client_address, guest_of, read_path, GuestQuota, GuestRequest, GuestWatch, Headers, Lockout};
use crate::json::Value;
use crate::port::{Rooms, ReplyLimit, Typing};
use crate::sessions_usage::iso_ms;

pub use clean::{clean_for_share, public_error, snapshot_of, GUEST_ERROR};

/// The clock, the random bytes and this computer's folders.
pub trait System {
    /// Milliseconds since 1970.
    fn now(&self) -> f64;
    /// The hour of this computer's clock (0 to 23).
    fn local_hour(&self) -> u32;
    /// Fills `out` from the system's random generator.
    fn random(&mut self, out: &mut [u8]);
    /// KesherAI's data folder.
    fn data_dir(&self) -> PathBuf;
    /// The user's home folder, hidden in what is shown to others.
    fn home(&self) -> String;
}

/// The owner's guest settings (`config.remote`).
#[derive(Clone, Default)]
pub struct GuestSettings {
    /// Answers a guest a day.
    pub daily_limit: u32,
    /// Tell the owner about guests at night.
    pub night_alert: bool,
    /// Google sign-in for email invites: the client's id and secret.
    pub google: Option<(String, String)>,
    /// Emails that may not join.
    pub banned: Vec<String>,
}

// No derive: the secret is never printed.
impl std::fmt::Debug for GuestSettings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "GuestSettings {{ daily_limit: {}, banned: {} }}", self.daily_limit, self.banned.len())
    }
}

/// The app's configuration.
pub trait Settings {
    /// What the app's auth hook knows, without the paired devices.
    fn auth(&self) -> AuthState;
    /// The paired devices.
    fn devices(&mut self) -> &mut DeviceKeys;
    /// The guest settings.
    fn guests(&mut self) -> &mut GuestSettings;
    /// Writes the configuration.
    fn save(&mut self);
    /// Closes a removed device's open requests and connections.
    fn drop_device(&mut self, id: &str);
}

/// A project of the library.
#[derive(Debug, Clone)]
pub struct Project {
    /// Its name.
    pub name: String,
    /// Its folder, when it has one.
    pub workspace: Option<PathBuf>,
}

/// The projects.
pub trait Projects {
    /// The project with this id.
    fn project(&self, id: &str) -> Option<Project>;
}

/// A chat as the library lists it.
#[derive(Debug, Clone, Default)]
pub struct Chat {
    pub id: String,
    pub title: String,
    pub project_id: Option<String>,
    /// `chat`, or another kind.
    pub kind: String,
    /// `guest` for a chat a guest started.
    pub source: Option<String>,
    pub guest_id: Option<String>,
    pub incognito: bool,
    pub updated_at: String,
}

/// One event of a chat.
#[derive(Debug, Clone)]
pub struct Event {
    pub seq: u64,
    /// `user`, `assistant`, or another type.
    pub kind: String,
    pub text: String,
    pub at: String,
}

/// A new chat of a guest: kind `chat`, source `guest`, incognito, no tools but the read-only file tools.
pub struct NewChat<'a> {
    pub project_id: &'a str,
    pub guest_id: &'a str,
    pub title: &'a str,
    pub workspace: Option<&'a std::path::Path>,
}

/// A turn a guest starts in the owner's chat: labelled with `name`, with no tools unless `tools`, and then every action
/// waits for the owner's approval (shared-chat.ts `guestTurnTools`).
pub struct GuestTurn<'a> {
    pub name: &'a str,
    pub tools: bool,
}

/// The chats and the model behind them.
pub trait Chats {
    fn summary(&self, id: &str) -> Option<Chat>;
    fn list(&self, project_id: &str) -> Vec<Chat>;
    /// The chat's events, opening it; `None` when it cannot be opened.
    fn events(&mut self, id: &str) -> Option<Vec<Event>>;
    /// `idle`, `running`, `error` or another state of the chat's session.
    fn status(&self, id: &str) -> String;
    /// Messages waiting behind the one being answered.
    fn queued(&self, id: &str) -> usize;
    /// The answer being written.
    fn writing(&self, id: &str) -> String;
    fn create(&mut self, chat: NewChat<'_>) -> Result<String, String>;
    /// Sends a message; `turn` is set for a guest's message in the owner's chat. A chat of source `guest` runs with no
    /// tools that write, run or reach the network, `turn` or not. Returns the place in the queue when it waits.
    fn send(&mut self, id: &str, text: &str, turn: Option<GuestTurn<'_>>) -> Result<Option<u32>, String>;
    /// Replaces a guest's message with "removed by the owner"; false when there is no such guest message.
    fn remove_guest_message(&mut self, id: &str, seq: u64) -> bool;
}

/// A notification for the owner.
#[derive(Debug, Clone, PartialEq)]
pub struct Notice {
    pub title: String,
    pub body: String,
    pub tag: &'static str,
    pub priority: Option<u8>,
}

/// The owner: told things in their language.
pub trait Owner {
    fn notify(&mut self, notice: Notice);
    /// The Hebrew or the English words, by the interface's language.
    fn words(&self, he: String, en: String) -> String;
}

/// A scene that could not be read: a status when the words are meant for the caller.
#[derive(Debug, Clone)]
pub struct ReadError {
    pub status: Option<u16>,
    pub message: String,
}

/// The engine readers (the owner's own), called with a folder and a file checked here.
pub trait Scenes {
    /// The scenes of an engine project.
    fn scene_list(&mut self, engine: &str, dir: &std::path::Path) -> Vec<String>;
    fn scene(&mut self, engine: &str, dir: &std::path::Path, scene: &str) -> Result<Value, ReadError>;
    /// A model file or picture: its media type and bytes, sent as an attachment.
    fn asset(&mut self, engine: &str, dir: &std::path::Path, path: &str) -> Result<(String, Vec<u8>), ReadError>;
    /// The 3D editor's page with this guest's own files key, or null.
    fn editor(&mut self, guest_id: &str) -> Value;
}

/// Google's sign-in.
pub trait Google {
    /// POSTs a form, following no redirect: whether the status is a success, and the JSON (null when none); `None` when
    /// it did not arrive.
    fn post(&mut self, url: &str, form: &[(&str, &str)]) -> Option<(bool, Value)>;
}

/// Everything the front needs of the app.
pub trait Host: System + Settings + Projects + Chats + Owner + Scenes + Google {}
impl<T: System + Settings + Projects + Chats + Owner + Scenes + Google> Host for T {}

/// One request.
#[derive(Clone, Copy)]
pub struct Request<'a> {
    pub method: &'a str,
    /// The path and query, as sent.
    pub url: &'a str,
    /// The socket's address.
    pub ip: &'a str,
    pub headers: &'a [(String, String)],
    pub body: &'a str,
}

/// What is sent back.
#[derive(Debug, Clone, PartialEq)]
pub enum Body {
    Json(Value),
    /// A file, as an attachment.
    File { content_type: String, bytes: Vec<u8> },
    /// The shared page of `/s/:token` for this share (`None`: "no longer shared"), with the app's page headers.
    Page(Option<Value>),
}

/// The answer.
#[derive(Debug, Clone, PartialEq)]
pub struct Reply {
    pub status: u16,
    pub body: Body,
    /// `retry-after`, in seconds.
    pub retry_after: Option<u32>,
}

fn ok(members: Vec<(&str, Value)>) -> Reply {
    json(200, obj(members))
}

fn json(status: u16, body: Value) -> Reply {
    Reply { status, body: Body::Json(body), retry_after: None }
}

fn error(status: u16, message: impl Into<String>) -> Reply {
    json(status, obj(vec![("error", s(message))]))
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn s(text: impl Into<String>) -> Value {
    Value::Str(text.into())
}

fn num(n: impl Into<f64>) -> Value {
    Value::number(n.into())
}

fn member<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

/// `String(value ?? "")` of a request's member; a list or an object reads as nothing.
fn text_of(value: &Value, key: &str) -> String {
    match value.get(key) {
        Some(Value::Str(t)) => t.clone(),
        Some(v @ (Value::Num(_) | Value::Bool(_))) => v.write(),
        _ => String::new(),
    }
}

/// A guest's name without the " (guest)" the key carries.
fn bare(name: &str) -> &str {
    name.strip_suffix(" (guest)").unwrap_or(name)
}

/// The guest behind a request: a guest key that was let in from the network, whose project is there.
struct Guest {
    id: String,
    /// The key's name, with " (guest)".
    name: String,
    project_id: String,
    edit: bool,
}

impl Guest {
    fn role(&self) -> &'static str {
        if self.edit {
            "edit"
        } else {
            "read"
        }
    }
}

fn refuse_guest() -> Reply {
    error(403, "Only a guest of a shared project can use this.")
}

/// The refusal of a guest key that reached for something else; only this one marks the request as the guest's.
const OUTSIDE: &str = "A guest key opens only the shared project.";

/// At most `max` of something in any `window` milliseconds, per key.
#[derive(Default)]
struct Rate {
    times: HashMap<String, Vec<f64>>,
}

impl Rate {
    fn allow(&mut self, key: &str, max: usize, window: f64, now: f64) -> bool {
        if self.times.len() > 500 {
            self.times.retain(|_, v| v.iter().any(|t| now - t < window));
        }
        let times = self.times.entry(key.to_string()).or_default();
        times.retain(|t| now - t < window);
        if times.len() >= max {
            return false;
        }
        times.push(now);
        true
    }
}

/// A Google sign-in that was started for an invite.
struct SignIn {
    device_code: String,
    interval: f64,
    expires_at: f64,
    asked: f64,
}

/// The live state of the routes (all of it in memory, as the app keeps it).
pub struct GuestFront {
    lockout: Lockout,
    watch: GuestWatch,
    quota: GuestQuota,
    chat_rate: Rate,
    message_rate: Rate,
    beats: Rate,
    replies: ReplyLimit,
    polls: ReplyLimit,
    rooms: Rooms,
    typing: Typing,
    /// When the owner was last told that each guest entered a scene.
    entered: HashMap<String, f64>,
    sign_ins: HashMap<String, SignIn>,
}

/// The parts of one request a handler reads.
struct Asked<'a> {
    method: &'a str,
    url: &'a str,
    parts: Vec<&'a str>,
    body: Value,
    guest: Option<Guest>,
    /// The paired device the request came in with.
    device: Option<(String, String)>,
    hebrew: bool,
}

/// The largest body a route takes.
fn body_limit(parts: &[&str]) -> usize {
    match parts {
        ["api", "join", _] => 2048,
        ["api", "join", _, "google"] => 1024,
        ["api", "guests", "google"] => 4096,
        ["api", "conversations", _, "share", "replies"] => 2048,
        ["api", "conversations", _, "share", "mute"] => 1024,
        ["api", "conversations", _, "typing"] | ["api", "guest", "chats", _, "typing"] => 256,
        ["api", "guest", "chats", _, "messages"] => 64 * 1024,
        ["api", "guest", "chats", _, "reply"] => 16 * 1024,
        ["api", "guest", "rooms", "beat"] | ["api", "rooms", ..] => 32 * 1024,
        ["api", "guest", "rooms", "leave"] => 4096,
        ["api", "guest", "locks", _] | ["api", "projects", _, "locks", _] => 2048,
        _ => 1024 * 1024,
    }
}

/// A scene's beats and models and a shared chat's live view are limited on their own: they never make "busy".
fn counted(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("/api/guest/") else { return true };
    if rest.starts_with("rooms/") || rest.starts_with("scene/asset") {
        return false;
    }
    let after = rest.strip_prefix("chats/").and_then(|r| r.split_once('/'));
    !after.is_some_and(|(id, what)| !id.is_empty() && (what.starts_with("live") || what.starts_with("typing")))
}

impl GuestFront {
    /// A front with nothing remembered.
    pub fn new(host: &mut dyn Host) -> Self {
        let mut salt = [0; 16];
        host.random(&mut salt);
        Self {
            lockout: Lockout::default(),
            watch: GuestWatch::default(),
            quota: GuestQuota::default(),
            chat_rate: Rate::default(),
            message_rate: Rate::default(),
            beats: Rate::default(),
            replies: ReplyLimit::default(),
            polls: ReplyLimit::default(),
            rooms: Rooms::salted(salt.iter().map(|b| format!("{b:02x}")).collect()),
            typing: Typing::default(),
            entered: HashMap::new(),
            sign_ins: HashMap::new(),
        }
    }

    /// Answers one request: the auth hook's decision, the route, and what the owner is told. `None` when the request
    /// was let in and is none of these routes.
    pub fn handle(&mut self, host: &mut dyn Host, req: Request<'_>) -> Option<Reply> {
        let headers = Headers(req.headers);
        let now = host.now();
        let mut state = host.auth();
        state.devices = paired(host.devices());
        let auth = AuthRequest { method: req.method, url: req.url, ip: req.ip, headers, now: now as u64 };
        let who = client_address(req.ip, headers).to_string();
        let (reply, marked) = match decide(auth, &state, &mut self.lockout) {
            Decision::Refuse(status, message) => {
                // A guest who reached outside is named to the owner's alerts.
                let marked = if message == OUTSIDE { presented_device(host, &req) } else { None };
                (error(status, message), marked)
            }
            Decision::Allow(caller) => {
                let device = match caller {
                    Caller::Device(i) => {
                        host.devices().seen(i, &who, now as u64);
                        host.devices().list.get(i).and_then(|d| Some((member(d, "id")?.to_string(), member(d, "name").unwrap_or("").to_string())))
                    }
                    _ => None,
                };
                let marked = device.as_ref().map(|d| d.0.clone());
                (self.route(host, &req, device)?, marked)
            }
        };
        if let Some(id) = marked {
            self.see(host, &id, &who, reply.status, req.url);
        }
        Some(reply)
    }

    fn route(&mut self, host: &mut dyn Host, req: &Request<'_>, device: Option<(String, String)>) -> Option<Reply> {
        let path = read_path(req.url)?;
        let parts: Vec<&str> = path.strip_prefix('/')?.split('/').collect();
        if req.body.len() > body_limit(&parts) {
            return Some(error(413, "Request body is too large"));
        }
        let body = if req.body.trim().is_empty() { Value::Null } else { match Value::parse(req.body) {
            Some(v) => v,
            None => return Some(error(400, "Body is not valid JSON")),
        } };
        let guest = device.as_ref().and_then(|(id, name)| {
            let record = host.devices().list.iter().find(|d| member(d, "id") == Some(id))?;
            let (project, edit) = guest_of(member(record, "scope")?)?;
            let project_id = project.to_string();
            host.project(&project_id)?;
            Some(Guest { id: id.clone(), name: name.clone(), project_id, edit })
        });
        let hebrew = Headers(req.headers).get("accept-language").is_some_and(|l| l.starts_with("he"));
        let asked = Asked { method: req.method, url: req.url, parts, body, guest, device, hebrew };
        let found = self
            .people(host, &asked)
            .or_else(|| self.chats(host, &asked))
            .or_else(|| self.scenes(host, &asked))
            .or_else(|| self.shares(host, &asked));
        // Anything else a guest key asks for under /api/guest/ is still the guest's request.
        found.or_else(|| (asked.parts.starts_with(&["api", "guest"])).then(|| error(404, "Not Found")))
    }

    /// The owner hears about a guest trying to go outside the project, coming from a new address, or flooding.
    fn see(&mut self, host: &mut dyn Host, id: &str, address: &str, status: u16, url: &str) {
        let found = host.devices().list.iter().find(|d| member(d, "id") == Some(id));
        let found = found.and_then(|d| Some((guest_of(member(d, "scope")?)?.0.to_string(), bare(member(d, "name").unwrap_or("")).to_string())));
        let Some((project, who)) = found else { return };
        let project = host.project(&project).map_or_else(String::new, |p| p.name);
        let seen = GuestRequest { guest: id, address, status, now: host.now() as u64, hour: host.local_hour(), night: host.guests().night_alert, counted: counted(url) };
        for kind in self.watch.see(seen) {
            let body = match kind {
                "outside" => host.words(
                    format!("{who} ניסה להגיע למשהו מחוץ לפרויקט המשותף \"{project}\" (נדחה)."),
                    format!("{who} tried to reach something outside the shared project \"{project}\" (refused)."),
                ),
                "new-address" => host.words(format!("{who} נכנס אל \"{project}\" מכתובת רשת חדשה."), format!("{who} came into \"{project}\" from a new network address.")),
                "busy" => host.words(format!("{who} שלח הרבה מאוד בקשות בדקה אל \"{project}\"."), format!("{who} sent very many requests in a minute to \"{project}\".")),
                _ => host.words(
                    format!("{who} משתמש ב-\"{project}\" בשעות השקט שלך (23:00–07:00)."),
                    format!("{who} is using \"{project}\" during your quiet hours (23:00–07:00)."),
                ),
            };
            let title = host.words("KesherAI: אורח".into(), "KesherAI: a guest".into());
            host.notify(Notice { title, body, tag: "warning", priority: Some(if kind == "outside" { 4 } else { 3 }) });
        }
    }
}

/// The devices as the auth decision reads them (`DeviceKeys::for_auth`).
fn paired(devices: &DeviceKeys) -> Vec<Device> {
    let seen = |at: &Value| at.as_str().and_then(|t| iso_ms(t.as_bytes())).map(|ms| ms.max(0.0) as u64);
    devices
        .list
        .iter()
        .map(|d| Device {
            id: member(d, "id").map(Into::into),
            name: member(d, "name").unwrap_or("").into(),
            hash: member(d, "hash").unwrap_or("").into(),
            scope: member(d, "scope").map(Into::into),
            last_seen: d.get("lastSeen").map(seen),
        })
        .collect()
}

/// The guest device whose key a refused request carried.
fn presented_device(host: &mut dyn Host, req: &Request<'_>) -> Option<String> {
    let headers = Headers(req.headers);
    let header = headers.get("authorization").map(|v| v.split_once(' ').filter(|(w, _)| w.eq_ignore_ascii_case("bearer")).map_or(v, |(_, k)| k.trim_start()));
    let query = req.url.split_once('?').and_then(|(_, q)| q.split('&').find_map(|p| p.strip_prefix("token=")));
    let key = header.or_else(|| headers.get("x-api-key")).or(query)?;
    let devices = host.devices();
    let at = devices.find(key)?;
    let device = devices.list.get(at)?;
    member(device, "scope").is_some_and(|s| s.starts_with("project:")).then(|| member(device, "id").map(str::to_string))?
}
