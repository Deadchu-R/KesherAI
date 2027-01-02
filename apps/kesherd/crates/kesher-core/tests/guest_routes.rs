//! The guest front against `tests/fixtures/guest-routes.jsonl`, recorded from the TypeScript
//! (tools/identity/fixtures/guest-routes.ts), and its boundaries. A fake host; made-up data only.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::appauth::app_auth::AuthState;
use kesher_core::appauth::device_keys::DeviceKeys;
use kesher_core::guest_front::*;
use kesher_core::json::Value;

const FIXTURE: &str = include_str!("fixtures/guest-routes.jsonl");
const DAY: f64 = 86_400_000.0;

/// (chat, text, the guest turn's (name, tools)).
type Sent = (String, String, Option<(String, bool)>);

struct Fake {
    root: PathBuf,
    now: f64,
    seed: u64,
    keys: DeviceKeys,
    guests: GuestSettings,
    projects: HashMap<String, Project>,
    chats: Vec<(Chat, Vec<Event>)>,
    made: u32,
    told: Vec<Notice>,
    dropped: Vec<String>,
    sent: Vec<Sent>,
    create_error: Option<String>,
    send_error: Option<String>,
    google: Vec<(bool, Value)>,
}

impl Fake {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!("kesher-guest-front-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let ws = root.join("example");
        fs::create_dir_all(ws.join("game/art")).unwrap();
        fs::create_dir_all(root.join("data")).unwrap();
        for (file, text) in [(".env", "PRIVATE=made-up"), ("game/project.godot", "config_version=5\n"), ("game/a.tscn", "[gd_scene format=3]\n"), ("game/art/p.png", "picture"), ("game/server.pem", "made-up")] {
            fs::write(ws.join(file), text).unwrap();
        }
        let projects = [("ID1", "Example", Some(ws)), ("ID2", "Other", None)];
        Self {
            root,
            now: 1_800_000_000_000.0,
            seed: 1,
            keys: DeviceKeys::default(),
            guests: GuestSettings { daily_limit: 100, ..GuestSettings::default() },
            projects: projects.into_iter().map(|(id, name, workspace)| (id.to_string(), Project { name: name.into(), workspace })).collect(),
            chats: Vec::new(),
            made: 0,
            told: Vec::new(),
            dropped: Vec::new(),
            sent: Vec::new(),
            create_error: None,
            send_error: None,
            google: Vec::new(),
        }
    }

    fn chat(&mut self, id: &str, project: Option<&str>) {
        let chat = Chat { id: id.into(), project_id: project.map(Into::into), kind: "chat".into(), updated_at: "2027-01-15T00:00:00.000Z".into(), ..Chat::default() };
        self.chats.push((chat, Vec::new()));
    }

    /// A message and an echo's answer; three numbers a turn, as the app's events.
    fn turn(&mut self, id: &str, text: &str) {
        let at = "2027-01-15T00:00:00.000Z".to_string();
        let (chat, events) = self.chats.iter_mut().find(|c| c.0.id == id).expect("a chat");
        let seq = events.last().map_or(1, |e| e.seq + 1);
        if chat.title.is_empty() {
            chat.title = text.into();
        }
        let answer = format!("Echo: {}", text.rsplit('\n').next().unwrap());
        events.push(Event { seq, kind: "user".into(), text: text.into(), at: at.clone() });
        events.push(Event { seq: seq + 2, kind: "assistant".into(), text: answer, at });
    }
}

impl Drop for Fake {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

impl System for Fake {
    fn now(&self) -> f64 {
        self.now
    }
    fn local_hour(&self) -> u32 {
        12
    }
    fn random(&mut self, out: &mut [u8]) {
        for b in out {
            self.seed = self.seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            *b = (self.seed >> 33) as u8;
        }
    }
    fn data_dir(&self) -> PathBuf {
        self.root.join("data")
    }
    fn home(&self) -> String {
        self.root.to_string_lossy().into_owned()
    }
}

impl Settings for Fake {
    fn auth(&self) -> AuthState {
        AuthState { hostname: "made-up-pc".into(), ..AuthState::default() }
    }
    fn devices(&mut self) -> &mut DeviceKeys {
        &mut self.keys
    }
    fn guests(&mut self) -> &mut GuestSettings {
        &mut self.guests
    }
    fn save(&mut self) {}
    fn drop_device(&mut self, id: &str) {
        self.dropped.push(id.into());
    }
}

impl Projects for Fake {
    fn project(&self, id: &str) -> Option<Project> {
        self.projects.get(id).cloned()
    }
}

impl Chats for Fake {
    fn summary(&self, id: &str) -> Option<Chat> {
        self.chats.iter().find(|c| c.0.id == id).map(|c| c.0.clone())
    }
    // Every chat, of every project: the front filters.
    fn list(&self, _project_id: &str) -> Vec<Chat> {
        self.chats.iter().map(|c| c.0.clone()).collect()
    }
    fn events(&mut self, id: &str) -> Option<Vec<Event>> {
        self.chats.iter().find(|c| c.0.id == id).map(|c| c.1.clone())
    }
    fn status(&self, _id: &str) -> String {
        "idle".into()
    }
    fn queued(&self, _id: &str) -> usize {
        0
    }
    fn writing(&self, _id: &str) -> String {
        String::new()
    }
    fn create(&mut self, new: NewChat<'_>) -> Result<String, String> {
        if let Some(e) = &self.create_error {
            return Err(e.clone());
        }
        self.made += 1;
        let id = format!("guest-chat-{}", self.made);
        self.chat(&id, Some(new.project_id));
        let chat = &mut self.chats.last_mut().unwrap().0;
        chat.source = Some("guest".into());
        chat.guest_id = Some(new.guest_id.into());
        chat.incognito = true;
        chat.title = new.title.into();
        Ok(id)
    }
    fn send(&mut self, id: &str, text: &str, turn: Option<GuestTurn<'_>>) -> Result<Option<u32>, String> {
        if let Some(e) = &self.send_error {
            return Err(e.clone());
        }
        self.sent.push((id.into(), text.into(), turn.map(|t| (t.name.to_string(), t.tools))));
        self.turn(id, text);
        Ok(None)
    }
    fn remove_guest_message(&mut self, _id: &str, _seq: u64) -> bool {
        false
    }
}

impl Owner for Fake {
    fn notify(&mut self, notice: Notice) {
        self.told.push(notice);
    }
    fn words(&self, _he: String, en: String) -> String {
        en
    }
}

fn not_a_project(dir: &Path) -> Result<(), ReadError> {
    if dir.join("project.godot").exists() {
        Ok(())
    } else {
        Err(ReadError { status: Some(400), message: "That folder has no project.godot.".into() })
    }
}

impl Scenes for Fake {
    fn scene_list(&mut self, _engine: &str, _dir: &Path) -> Vec<String> {
        vec!["res://a.tscn".into()]
    }
    fn scene(&mut self, _engine: &str, dir: &Path, _scene: &str) -> Result<Value, ReadError> {
        not_a_project(dir)?;
        Ok(Value::Obj(vec![("nodes".into(), Value::Arr(Vec::new()))]))
    }
    fn asset(&mut self, _engine: &str, dir: &Path, path: &str) -> Result<(String, Vec<u8>), ReadError> {
        let bytes = fs::read(dir.join(path.trim_start_matches("res://"))).map_err(|_| ReadError { status: Some(404), message: "No such file.".into() })?;
        Ok(("application/octet-stream".into(), bytes))
    }
    fn editor(&mut self, _guest_id: &str) -> Value {
        Value::Null
    }
}

impl Google for Fake {
    fn post(&mut self, _url: &str, _form: &[(&str, &str)]) -> Option<(bool, Value)> {
        (!self.google.is_empty()).then(|| self.google.remove(0))
    }
}

/// One request: from this computer, or from the network with `key` (or none).
fn call(front: &mut GuestFront, fake: &mut Fake, method: &str, url: &str, who: Option<&str>, body: &str) -> Option<Reply> {
    fake.now += 1.0;
    let (ip, host) = if who.is_some() { ("192.168.1.30", "pc:7423") } else { ("127.0.0.1", "localhost:7423") };
    let mut headers = vec![("host".to_string(), host.to_string())];
    if let Some(key) = who.filter(|k| !k.is_empty()) {
        headers.push(("authorization".into(), format!("Bearer {key}")));
    }
    front.handle(fake, Request { method, url, ip, headers: &headers, body })
}

fn answer(reply: &Reply) -> &Value {
    match &reply.body {
        Body::Json(v) => v,
        other => panic!("not JSON: {other:?}"),
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

// ---- The recording. ----

/// The placeholder at the start of `t` (`ID3`, `KEY1`, …), as the generator writes what is new in every run.
fn placeholder(t: &str) -> Option<&str> {
    let kind = ["SHARE", "SID", "ID", "KEY", "TOKEN", "ROOM", "MEMBER", "TAG"].into_iter().find(|k| t.starts_with(k))?;
    let digits = t[kind.len()..].bytes().take_while(u8::is_ascii_digit).count();
    (digits > 0).then(|| &t[..kind.len() + digits])
}

/// Splits into (literal before, placeholder).
fn split(t: &str) -> (Vec<(&str, &str)>, &str) {
    let (mut out, mut from, mut at) = (Vec::new(), 0, 0);
    while at < t.len() {
        match t.is_char_boundary(at).then(|| placeholder(&t[at..])).flatten() {
            Some(p) => {
                out.push((&t[from..at], p));
                at += p.len();
                from = at;
            }
            None => at += 1,
        }
    }
    (out, &t[from..])
}

type Bound = HashMap<String, String>;

fn fill(t: &str, bound: &Bound) -> String {
    let (parts, tail) = split(t);
    parts.into_iter().map(|(lit, p)| format!("{lit}{}", bound.get(p).map_or(p, String::as_str))).collect::<String>() + tail
}

fn unify_text(want: &str, got: &str, bound: &mut Bound) -> bool {
    let (parts, tail) = split(want);
    let mut rest = got;
    for (i, (lit, name)) in parts.iter().enumerate() {
        let Some(after) = rest.strip_prefix(lit) else { return false };
        let value = match bound.get(*name) {
            Some(v) if after.starts_with(v.as_str()) => v.clone(),
            Some(_) => return false,
            None => {
                let next = parts.get(i + 1).map_or(tail, |p| p.0);
                let end = if next.is_empty() { after.len() } else { after.find(next).unwrap_or(after.len()) };
                bound.insert((*name).to_string(), after[..end].to_string());
                after[..end].to_string()
            }
        };
        rest = &after[value.len()..];
    }
    rest == tail
}

fn unify(want: &Value, got: &Value, bound: &mut Bound) -> bool {
    match (want, got) {
        (Value::Str(w), _) if w == "TIME" => got.as_f64().is_some_and(|n| n > 1e12) || got.as_str().is_some_and(|t| t.len() == 24 && t.ends_with('Z')),
        (Value::Str(w), Value::Str(g)) => unify_text(w, g, bound),
        (Value::Arr(w), Value::Arr(g)) => w.len() == g.len() && w.iter().zip(g).all(|(w, g)| unify(w, g, bound)),
        (Value::Obj(w), Value::Obj(g)) => w.len() == g.len() && w.iter().all(|(k, w)| got.get(k).is_some_and(|g| unify(w, g, bound))),
        _ => want.write() == got.write(),
    }
}

/// Filled into a request's body.
fn fill_value(v: &Value, bound: &Bound) -> Value {
    match v {
        Value::Str(t) => Value::Str(fill(t, bound)),
        Value::Arr(a) => Value::Arr(a.iter().map(|v| fill_value(v, bound)).collect()),
        Value::Obj(m) => Value::Obj(m.iter().map(|(k, v)| (k.clone(), fill_value(v, bound))).collect()),
        other => other.clone(),
    }
}

/// What the replayed body is, in the recording's shape.
fn recorded_shape(reply: &Reply) -> Value {
    match &reply.body {
        Body::Json(v) => v.clone(),
        Body::File { content_type, bytes } => Value::Obj(vec![("type".into(), Value::text(content_type)), ("length".into(), Value::number(bytes.len() as f64))]),
        // The page's HTML is the app's; what it shows is the share's messages.
        Body::Page(share) => {
            let page = share.as_ref().map_or_else(String::new, Value::write);
            let shows = ["a question in the project", "a second question", "PRIVATE=made-up"].into_iter().filter(|t| page.contains(t)).map(Value::text);
            Value::Obj(vec![("shows".into(), Value::Arr(shows.collect()))])
        }
    }
}

#[test]
fn every_recorded_step_is_answered_as_the_typescript_answers_it() {
    let (mut total, mut setup, mut replayed, mut status_only, mut without_alert) = (0, 0, 0, 0, 0);
    for (number, line) in FIXTURE.lines().enumerate() {
        let recorded = Value::parse(line).expect("a JSON line");
        let part = text(&recorded, "part").to_string();
        let Some(Value::Arr(steps)) = recorded.get("steps") else { panic!("steps") };
        let mut fake = Fake::new(&format!("replay-{number}"));
        let mut front = GuestFront::new(&mut fake);
        let mut bound: Bound = [("ID1", "ID1"), ("ID2", "ID2")].into_iter().map(|(a, b)| (a.to_string(), b.to_string())).collect();
        let mut next_chat = 3;
        for (index, step) in steps.iter().enumerate() {
            total += 1;
            let why = text(step, "why");
            let at = format!("{part} step {index} ({why})");
            // The TypeScript's own setup: projects and the owner's chats are the host's.
            if matches!(why, "the project" | "another project" | "the owner's chat" | "the owner asks" | "a chat in no project") {
                setup += 1;
                if why.ends_with("chat") || why == "a chat in no project" {
                    let project = step.get("body").and_then(|b| b.get("projectId")).and_then(Value::as_str);
                    fake.chat(&format!("ID{next_chat}"), project);
                    next_chat += 1;
                } else if why == "the owner asks" {
                    let id = text(step, "url").split('/').nth(3).unwrap().to_string();
                    fake.turn(&id, text(step.get("body").unwrap(), "text"));
                }
                continue;
            }
            fake.now += match why {
                "after the hour" => 3_600_000.0,
                "a minute later" | "muted" => 60_000.0,
                "after its day" => 2.0 * DAY,
                "the owner opens it" | "a beat with no tab" => 1000.0,
                _ => 0.0,
            };
            let status = step.get("status").and_then(Value::as_f64).unwrap() as u16;
            replayed += 1;
            if why == "the owner opens it" {
                let game = fs::canonicalize(fake.root.join("example/game")).unwrap();
                let room = Value::text(format!("godot|{}|res://a.tscn", game.display())).write();
                let reply = call(&mut front, &mut fake, "POST", "/api/rooms/beat", None, &format!(r#"{{"room":{room},"tab":"o1"}}"#)).unwrap();
                assert_eq!(reply.status, status, "{at}");
                continue;
            }
            let who = match text(step, "as") {
                "" => None,
                "no key" => Some(String::new()),
                key => Some(fill(key, &bound)),
            };
            let body = step.get("body").map_or_else(String::new, |b| fill_value(b, &bound).write());
            let url = fill(text(step, "url"), &bound);
            let reply = call(&mut front, &mut fake, text(step, "method"), &url, who.as_deref(), &body).unwrap_or_else(|| panic!("{at}: not answered"));
            assert_eq!(reply.status, status, "{at}: {:?}", reply.body);
            match step.get("reply") {
                Some(want) => {
                    let got = recorded_shape(&reply);
                    assert!(unify(want, &got, &mut bound), "{at}:\n want {}\n got  {}", want.write(), got.write());
                }
                None => status_only += 1,
            }
            let told: Vec<Value> = std::mem::take(&mut fake.told).into_iter().map(|n| Value::Obj(vec![("title".into(), Value::text(n.title)), ("body".into(), Value::text(n.body))])).collect();
            let want = step.get("told").cloned().unwrap_or(Value::Arr(Vec::new()));
            // The notice of a device refused several times is the access log's (access_log.rs), not these routes'.
            if want.write().contains("A device was refused a few times") {
                without_alert += 1;
                assert!(told.is_empty(), "{at}");
                continue;
            }
            let got = Value::Arr(told);
            assert!(unify(&want, &got, &mut bound), "{at}:\n want {}\n got  {}", want.write(), got.write());
        }
    }
    // Every step is accounted for: a change of the recording fails here.
    assert_eq!(total, 153);
    assert_eq!(setup, 15, "projects and the owner's chats, made by the fake host");
    assert_eq!(replayed, 138);
    assert_eq!(status_only, STATUS_ONLY, "steps the recording holds to a status only");
    assert_eq!(without_alert, 1, "the lockout's notice");
}

const STATUS_ONLY: i32 = 11;

// ---- The boundaries. ----

/// A guest who joins through an invite: the key.
fn guest(front: &mut GuestFront, fake: &mut Fake, project: &str, name: &str, role: &str) -> String {
    let invite = call(front, fake, "POST", &format!("/api/projects/{project}/invites"), None, &format!(r#"{{"role":"{role}","hours":1}}"#)).unwrap();
    let token = text(answer(&invite), "token").to_string();
    let joined = call(front, fake, "POST", &format!("/api/join/{token}"), Some(""), &format!(r#"{{"name":"{name}"}}"#)).unwrap();
    text(answer(&joined), "key").to_string()
}

fn status(front: &mut GuestFront, fake: &mut Fake, method: &str, url: &str, who: Option<&str>, body: &str) -> u16 {
    call(front, fake, method, url, who, body).map_or(0, |r| r.status)
}

#[test]
fn a_guest_key_opens_no_owner_route_and_answers_no_approval() {
    let mut fake = Fake::new("owner-routes");
    let mut front = GuestFront::new(&mut fake);
    fake.chat("mine", Some("ID1"));
    let key = guest(&mut front, &mut fake, "ID1", "Noa", "edit");
    let routes = [
        ("POST", "/api/projects/ID1/invites"),
        ("GET", "/api/projects/ID1/guests"),
        ("PUT", "/api/guests/settings"),
        ("PUT", "/api/guests/google"),
        ("DELETE", "/api/guests/banned/a@example.com"),
        ("DELETE", "/api/projects/ID1/guests/x"),
        ("POST", "/api/projects/ID1/guests/x/ban"),
        ("DELETE", "/api/projects/ID1/invites/x"),
        ("PUT", "/api/conversations/mine/share/replies"),
        ("GET", "/api/conversations/mine/share/room"),
        ("POST", "/api/conversations/mine/share/mute"),
        ("POST", "/api/conversations/mine/typing"),
        ("DELETE", "/api/conversations/mine/guest-messages/1"),
        ("POST", "/api/conversations/mine/share"),
        ("DELETE", "/api/shares/x"),
        ("POST", "/api/rooms/beat"),
        ("POST", "/api/rooms/edit"),
        ("POST", "/api/rooms/leave"),
        ("GET", "/api/projects/ID1/locks"),
        ("POST", "/api/projects/ID1/locks/take"),
        // Approvals and questions, of the chats and of the watch.
        ("POST", "/api/conversations/mine/approvals/a1"),
        ("POST", "/api/conversations/mine/questions/q1"),
        ("GET", "/api/watch/approvals"),
        ("POST", "/api/watch/approvals/mine/abcdefgh1/approve"),
        ("POST", "/api/guest/../conversations/mine/approvals/a1"),
        ("POST", "/api/guest/%2e%2e/rooms/beat"),
        ("POST", "/api/guest%2F..%2Fshares"),
    ];
    for (method, url) in routes {
        for who in [key.as_str(), "kd_not-a-key"] {
            let got = status(&mut front, &mut fake, method, url, Some(who), "{}");
            // Many wrong keys from one address are locked out.
            assert!(matches!(got, 401 | 403 | 429), "{method} {url}: {got}");
        }
        let in_query = if url.contains('?') { url.to_string() } else { format!("{url}?token={key}") };
        assert_eq!(status(&mut front, &mut fake, method, &in_query, Some(""), "{}"), 403, "{method} {url} with the key in the query");
    }
    // There is no approval or question route among the guest's.
    for url in ["/api/guest/chats/mine/approve", "/api/guest/approvals/a1", "/api/guest/chats/mine/questions/q1"] {
        assert_eq!(status(&mut front, &mut fake, "POST", url, Some(&key), "{}"), 404, "{url}");
    }
    assert!(fake.sent.is_empty() && fake.made == 0);
    // A guest key used from this computer is not a guest: the guest routes refuse it.
    let headers = [("host".to_string(), "localhost".to_string()), ("authorization".to_string(), format!("Bearer {key}"))];
    let local = front.handle(&mut fake, Request { method: "GET", url: "/api/guest/me", ip: "127.0.0.1", headers: &headers, body: "" });
    assert_eq!(local.map(|r| r.status), Some(403));
}

#[test]
fn a_guest_stays_in_their_project_and_their_own_chats() {
    let mut fake = Fake::new("boundary");
    let mut front = GuestFront::new(&mut fake);
    fake.chat("here", Some("ID1"));
    fake.turn("here", "hello");
    fake.chat("there", Some("ID2"));
    fake.turn("there", "another project's words");
    fake.chat("hidden", Some("ID1"));
    fake.chats.last_mut().unwrap().0.incognito = true;
    let noa = guest(&mut front, &mut fake, "ID1", "Noa", "edit");
    let dana = guest(&mut front, &mut fake, "ID1", "Dana", "edit");
    let listed = call(&mut front, &mut fake, "GET", "/api/guest/chats", Some(&noa), "").unwrap();
    assert!(answer(&listed).write().contains(r#""id":"here""#));
    assert!(!answer(&listed).write().contains("there") && !answer(&listed).write().contains("hidden"));
    for chat in ["there", "hidden", "nothing"] {
        for (method, tail) in [("GET", ""), ("GET", "/live"), ("POST", "/typing"), ("POST", "/reply")] {
            assert_eq!(status(&mut front, &mut fake, method, &format!("/api/guest/chats/{chat}{tail}"), Some(&noa), r#"{"text":"x"}"#), 404, "{chat}{tail}");
        }
        assert_eq!(status(&mut front, &mut fake, "POST", &format!("/api/guest/chats/{chat}/messages"), Some(&noa), r#"{"text":"x"}"#), 403, "{chat}");
    }
    let made = call(&mut front, &mut fake, "POST", "/api/guest/chats", Some(&dana), "").unwrap();
    let theirs = text(answer(&made), "id").to_string();
    for (method, tail, want) in [("GET", "", 404), ("GET", "/live", 404), ("POST", "/messages", 403), ("POST", "/reply", 404)] {
        assert_eq!(status(&mut front, &mut fake, method, &format!("/api/guest/chats/{theirs}{tail}"), Some(&noa), r#"{"text":"x"}"#), want, "{tail}");
    }
    assert!(fake.sent.is_empty());
    // An error that names a folder never reaches the guest.
    fake.create_error = Some(format!("ENOENT: {}/example/x", fake.root.display()));
    fake.now += 60_000.0;
    let failed = call(&mut front, &mut fake, "POST", "/api/guest/chats", Some(&noa), "").unwrap();
    assert_eq!((failed.status, text(answer(&failed), "error")), (400, GUEST_ERROR));
    // Private files and other folders, in the spellings the recording does not try.
    let scene = "engine=godot&project=game&scene=res%3A%2F%2Fa.tscn";
    for path in ["res%3A%2F%2F.env", "res%3A%2F%2Fserver.pem.", "res%3A%2F%2Fserver.pem%20", "..%5C..%5C.env", "%2Fetc%2Fhosts"] {
        let got = status(&mut front, &mut fake, "GET", &format!("/api/guest/scene/asset?{scene}&path={path}"), Some(&noa), "");
        assert!(matches!(got, 403 | 404), "{path}: {got}");
    }
    #[cfg(unix)]
    {
        let game = fake.root.join("example/game");
        std::os::unix::fs::symlink(game.join("server.pem"), game.join("plain.png")).unwrap();
        std::os::unix::fs::symlink(&fake.root, game.join("out")).unwrap();
        for path in ["res%3A%2F%2Fplain.png", "res%3A%2F%2Fout%2Fexample%2F.env"] {
            assert_eq!(status(&mut front, &mut fake, "GET", &format!("/api/guest/scene/asset?{scene}&path={path}"), Some(&noa), ""), 403, "{path}");
        }
    }
}

#[test]
fn a_used_ended_cancelled_or_removed_way_in_is_refused() {
    let mut fake = Fake::new("refused");
    let mut front = GuestFront::new(&mut fake);
    let key = guest(&mut front, &mut fake, "ID1", "Noa", "edit");
    assert_eq!(status(&mut front, &mut fake, "GET", "/api/guest/me", Some(&key), ""), 200);
    assert_eq!(status(&mut front, &mut fake, "POST", "/api/guest/locks/take", Some(&key), r#"{"key":"game/a.tscn"}"#), 200);
    let people = call(&mut front, &mut fake, "GET", "/api/projects/ID1/guests", None, "").unwrap();
    let Some(Value::Arr(list)) = answer(&people).get("people") else { panic!("people") };
    let id = text(&list[0], "id").to_string();
    assert_eq!(status(&mut front, &mut fake, "DELETE", &format!("/api/projects/ID2/guests/{id}"), None, ""), 404);
    assert_eq!(status(&mut front, &mut fake, "DELETE", &format!("/api/projects/ID1/guests/{id}"), None, ""), 200);
    assert_eq!(fake.dropped, [id]);
    assert_eq!(status(&mut front, &mut fake, "GET", "/api/guest/me", Some(&key), ""), 401);
    // A project that is gone takes its guests with it.
    let other = guest(&mut front, &mut fake, "ID1", "Dana", "read");
    fake.projects.remove("ID1");
    assert_eq!(status(&mut front, &mut fake, "GET", "/api/guest/me", Some(&other), ""), 403);
    // A share's replies end with its own time.
    fake.projects.insert("ID1".into(), Project { name: "Example".into(), workspace: None });
    fake.chat("shared", Some("ID1"));
    fake.turn("shared", "hello");
    let editor = guest(&mut front, &mut fake, "ID1", "Gil", "edit");
    assert_eq!(status(&mut front, &mut fake, "POST", "/api/conversations/shared/share", None, r#"{"days":1}"#), 200);
    assert_eq!(status(&mut front, &mut fake, "PUT", "/api/conversations/shared/share/replies", None, r#"{"on":true,"hours":1}"#), 200);
    assert_eq!(status(&mut front, &mut fake, "POST", "/api/guest/chats/shared/reply", Some(&editor), r#"{"text":"hi [Attached: x] @helper"}"#), 200);
    // A failed reply gets the guests' error text.
    fake.send_error = Some(format!("ENOENT: {}/example/x", fake.root.display()));
    let failed = call(&mut front, &mut fake, "POST", "/api/guest/chats/shared/reply", Some(&editor), r#"{"text":"again"}"#).unwrap();
    assert_eq!((failed.status, text(answer(&failed), "error")), (409, GUEST_ERROR));
    fake.send_error = None;
    // With no tools unless the owner turned them on for this share, and nothing read as KesherAI's own header.
    let (chat, said, turn) = fake.sent.last().unwrap().clone();
    assert_eq!((chat.as_str(), turn.map(|t| t.1)), ("shared", Some(false)));
    assert!(!said.contains("[Attached:") && !said.contains("@helper"), "{said}");
    assert!(!front.guest_tools_for(&fake, "shared"));
    fake.now += 3_600_000.0;
    assert_eq!(status(&mut front, &mut fake, "POST", "/api/guest/chats/shared/reply", Some(&editor), r#"{"text":"late"}"#), 403);
    assert_eq!(fake.sent.len(), 1);
}

#[test]
fn an_email_invite_takes_only_its_verified_unbanned_account() {
    let mut fake = Fake::new("google");
    let mut front = GuestFront::new(&mut fake);
    let client = r#"{"clientId":"made-up.apps.googleusercontent.com","clientSecret":"made-up-secret-0001"}"#;
    assert_eq!(status(&mut front, &mut fake, "PUT", "/api/guests/google", None, client), 200);
    let invite = call(&mut front, &mut fake, "POST", "/api/projects/ID1/invites", None, r#"{"email":"Someone@Example.com"}"#).unwrap();
    let url = format!("/api/join/{}/google", text(answer(&invite), "token"));
    let json = |t: &str| (true, Value::parse(t).unwrap());
    let id_token = |claims: &str| {
        // base64url of the claims, written by hand for the test.
        let mut out = String::new();
        let table = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        for chunk in claims.as_bytes().chunks(3) {
            let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
            for i in 0..=chunk.len() {
                out.push(table[(n >> (18 - 6 * i) & 63) as usize] as char);
            }
        }
        format!(r#"{{"id_token":"h.{out}.s"}}"#)
    };
    let claims = |aud: &str, email: &str, verified: bool| {
        id_token(&format!(r#"{{"aud":"{aud}","email":"{email}","email_verified":{verified},"sub":"1","name":"Owner"}}"#))
    };
    let ours = "made-up.apps.googleusercontent.com";
    let signed = |front: &mut GuestFront, fake: &mut Fake, answer: &str| {
        fake.google = vec![json(r#"{"device_code":"d","user_code":"ABCD","interval":5}"#), json(answer)];
        assert_eq!(status(front, fake, "POST", &url, Some(""), r#"{"op":"start"}"#), 200);
        call(front, fake, "POST", &url, Some(""), r#"{"op":"check"}"#).unwrap()
    };
    for (answer_of, want) in [
        (claims("another.apps.googleusercontent.com", "someone@example.com", true), 410),
        (claims(ours, "someone@example.com", false), 410),
        (claims(ours, "else@example.com", true), 403),
        (r#"{"error":"access_denied"}"#.to_string(), 410),
    ] {
        assert_eq!(signed(&mut front, &mut fake, &answer_of).status, want, "{answer_of}");
    }
    fake.guests.banned = vec!["someone@example.com".into()];
    assert_eq!(signed(&mut front, &mut fake, &claims(ours, "someone@example.com", true)).status, 403);
    assert!(fake.keys.list.is_empty());
    fake.guests.banned.clear();
    let joined = signed(&mut front, &mut fake, &claims(ours, "Someone@Example.com", true));
    assert_eq!(joined.status, 200);
    // A Google name that reads as the owner is not taken.
    assert_eq!(text(&fake.keys.list[0], "name"), "Guest (guest)");
    assert_eq!(status(&mut front, &mut fake, "POST", &url, Some(""), r#"{"op":"check"}"#), 404, "used once");
    // A ban removes the guest and keeps the account out.
    let id = text(&fake.keys.list[0], "id").to_string();
    assert_eq!(status(&mut front, &mut fake, "POST", &format!("/api/projects/ID1/guests/{id}/ban"), None, ""), 200);
    assert_eq!(status(&mut front, &mut fake, "GET", "/api/guest/me", Some(text(answer(&joined), "key")), ""), 401);
    assert_eq!(status(&mut front, &mut fake, "POST", "/api/projects/ID1/invites", None, r#"{"email":"someone@example.com"}"#), 400);
}
