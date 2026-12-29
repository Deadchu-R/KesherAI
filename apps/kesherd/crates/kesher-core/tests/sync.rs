//! CX4.3: the Drive and OneDrive sync goes as recorded (CX4.1, tools/identity/fixtures/sync.ts): the same calls, the
//! same library and cloud afterwards, the same requests. A real library in a temporary folder, a cloud in memory, and
//! a Google and Microsoft of this test's own on 127.0.0.1. Made-up data and tokens only.

use std::collections::BTreeSet;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use kesher_core::json::Value;
use kesher_core::net::loopback::{HttpResponse, Limits, Loopback};
use kesher_core::sync::clouds::{Account, Client, DriveAccount, GoogleCloud, GoogleEndpoints, OneDriveCloud, OneDriveEndpoints, Transport};
use kesher_core::sync::files::FileLibrary;
use kesher_core::sync::{CloudStore, Counts, DriveSync, Kind, LocalLibrary, RemoteItem, StatusStore, SyncStatus};

const SAVED_NOW: &str = "2001-02-03T04:05:06.000Z";

fn s(text: impl Into<String>) -> Value {
    Value::Str(text.into())
}
fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}
fn texts(items: impl IntoIterator<Item = String>) -> Value {
    Value::Arr(items.into_iter().map(Value::Str).collect())
}
fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}
fn at(second: u32) -> String {
    format!("2000-01-01T00:00:{second:02}.000Z")
}
fn at_ms(second: u32, ms: u32) -> String {
    format!("2000-01-01T00:00:{second:02}.{ms:03}Z")
}

fn item(kind: Kind, id: &str, updated: &str, title: &str) -> Value {
    match kind {
        Kind::Projects => obj(vec![("id", s(id)), ("name", s(title)), ("createdAt", s(at(0))), ("updatedAt", s(updated))]),
        Kind::Conversations => obj(vec![("id", s(id)), ("title", s(title)), ("projectId", Value::Null), ("createdAt", s(at(0))), ("updatedAt", s(updated)), ("messages", Value::Arr(vec![]))]),
    }
}

fn line_of(kind: Kind, id: &str, value: &Value) -> String {
    let title = value.get("title").or_else(|| value.get("name")).and_then(Value::as_str).unwrap_or_default();
    format!("{}/{id} {} {title}", kind.as_str(), str_of(value, "updatedAt"))
}

// --- the cloud in memory -----------------------------------------------------------------------------------------

#[derive(Default)]
struct MemoryState {
    files: Vec<(String, Kind, String, Value)>,
    calls: Vec<String>,
    fail: BTreeSet<String>,
    next: u32,
    away: bool,
}

type During = Box<dyn FnOnce() + Send>;

#[derive(Default, Clone)]
struct Memory {
    state: Arc<Mutex<MemoryState>>,
    /// Runs inside the named call, once.
    during: Arc<Mutex<Vec<(String, During)>>>,
}

impl Memory {
    fn put(&self, kind: Kind, id: &str, updated: &str, title: &str) {
        let mut m = self.state.lock().unwrap();
        m.next += 1;
        let file = format!("f{}", m.next);
        m.files.push((file, kind, id.to_string(), item(kind, id, updated, title)));
    }
    fn fail(&self, call: &str) {
        self.state.lock().unwrap().fail.insert(call.to_string());
    }
    fn away(&self, away: bool) {
        self.state.lock().unwrap().away = away;
    }
    fn during(&self, call: &str, what: impl FnOnce() + Send + 'static) {
        self.during.lock().unwrap().push((call.to_string(), Box::new(what)));
    }
    fn hit(&self, call: String) -> Result<(), String> {
        let found = {
            let mut during = self.during.lock().unwrap();
            during.iter().position(|(c, _)| *c == call).map(|i| during.remove(i).1)
        };
        if let Some(what) = found {
            what();
        }
        let mut m = self.state.lock().unwrap();
        m.calls.push(call.clone());
        if m.fail.remove(&call) {
            return Err(format!("made-up failure: {call}"));
        }
        Ok(())
    }
    fn state(&self) -> Vec<String> {
        let mut out: Vec<String> = self.state.lock().unwrap().files.iter().map(|(_, k, id, v)| line_of(*k, id, v)).collect();
        out.sort();
        out
    }
}

impl CloudStore for Memory {
    fn connected(&self) -> bool {
        !self.state.lock().unwrap().away
    }
    fn list(&self) -> Result<Vec<RemoteItem>, String> {
        self.hit("list".into())?;
        Ok(self.state.lock().unwrap().files.iter().map(|(f, k, id, v)| RemoteItem { file_id: f.clone(), kind: *k, id: id.clone(), updated_at: str_of(v, "updatedAt").into() }).collect())
    }
    fn download(&self, file_id: &str) -> Result<Value, String> {
        let (id, value) = self.state.lock().unwrap().files.iter().find(|f| f.0 == file_id).map(|f| (f.2.clone(), f.3.clone())).ok_or("gone")?;
        self.hit(format!("download {id}"))?;
        Ok(value)
    }
    fn upload(&self, kind: Kind, id: &str, value: &Value) -> Result<(), String> {
        self.hit(format!("upload {id}"))?;
        let mut m = self.state.lock().unwrap();
        match m.files.iter().position(|f| f.1 == kind && f.2 == id) {
            Some(i) => m.files[i].3 = value.clone(),
            None => {
                m.next += 1;
                let file = format!("f{}", m.next);
                m.files.push((file, kind, id.to_string(), value.clone()));
            }
        }
        Ok(())
    }
    fn remove(&self, kind: Kind, id: &str) -> Result<(), String> {
        self.hit(format!("remove {id}"))?;
        self.state.lock().unwrap().files.retain(|f| !(f.1 == kind && f.2 == id));
        Ok(())
    }
}

// --- one computer --------------------------------------------------------------------------------------------------

#[derive(Default, Clone)]
struct Saves(Arc<AtomicUsize>);
impl StatusStore for Saves {
    fn save(&self, _: &SyncStatus) -> Result<(), String> {
        self.0.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }
}

struct Folder(PathBuf);
impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

type Sync = DriveSync<Memory, FileLibrary, Saves>;

struct World {
    sync: Arc<Sync>,
    cloud: Memory,
    saves: Saves,
    dir: Folder,
}

impl World {
    fn new() -> World {
        static MADE: AtomicU64 = AtomicU64::new(0);
        let dir = Folder(std::env::temp_dir().join(format!("kesher-sync-{}-{}", std::process::id(), MADE.fetch_add(1, Ordering::SeqCst))));
        let cloud = Memory::default();
        let saves = Saves::default();
        let library = FileLibrary::open(&dir.0).unwrap();
        let sync = Arc::new(DriveSync::new(cloud.clone(), library, saves.clone(), SyncStatus::default(), || "2001-01-01T00:00:00.000Z".into()));
        World { sync, cloud, saves, dir }
    }

    /// Local items made without a change event.
    fn seed(&self, items: &[(Kind, &str, String, &str)]) {
        for (kind, id, updated, title) in items {
            assert!(self.sync.library().apply_remote(*kind, &item(*kind, id, updated, title), &mut |_| true).unwrap());
        }
    }

    fn save(&self, id: &str, title: &str, now: &str) {
        self.sync.library().save_chat(&item(Kind::Conversations, id, &at(1), title), now).unwrap();
        self.sync.changed(Kind::Conversations, id, false, Instant::now());
    }

    fn delete(&self, id: &str) {
        self.sync.library().delete_chat(id, || self.sync.changed(Kind::Conversations, id, true, Instant::now())).unwrap();
    }

    fn pushed(&self) {
        self.sync.push_due(Instant::now() + Duration::from_secs(3));
    }

    fn local(&self) -> Vec<String> {
        let library = self.sync.library();
        let mut out: Vec<String> = library.items().iter().map(|i| line_of(i.kind, &i.id, &library.read(i.kind, &i.id).unwrap())).collect();
        out.sort();
        out
    }

    fn pass(&self, mut before: Vec<(&str, Value)>) -> Value {
        before.insert(0, ("result", attempt(self.sync.sync_now().map(counts))));
        before.extend(self.snapshot());
        obj(before)
    }

    fn snapshot(&self) -> Vec<(&'static str, Value)> {
        let files = |kind: &str| {
            let mut names: Vec<String> = fs::read_dir(self.dir.0.join(kind)).map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default();
            names.sort();
            texts(names)
        };
        let status = self.sync.status();
        let mut shown = Vec::new();
        if status.last_sync.is_some() {
            shown.push(("lastSync", s("(time)")));
        }
        if let Some(e) = status.last_error {
            shown.push(("lastError", s(e)));
        }
        if !status.pending_deletes.is_empty() {
            shown.push(("pendingDeletes", texts(status.pending_deletes)));
        }
        let calls = std::mem::take(&mut self.cloud.state.lock().unwrap().calls);
        vec![
            ("calls", texts(calls)),
            ("local", texts(self.local())),
            ("cloud", texts(self.cloud.state())),
            ("files", obj(vec![("projects", files("projects")), ("conversations", files("conversations"))])),
            ("status", obj(shown)),
            ("saves", Value::number(self.saves.0.load(Ordering::SeqCst) as f64)),
        ]
    }
}

fn counts(c: Counts) -> Value {
    obj(vec![("downloaded", Value::number(c.downloaded as f64)), ("uploaded", Value::number(c.uploaded as f64))])
}

fn attempt(result: Result<Value, String>) -> Value {
    match result {
        Ok(v) => obj(vec![("ok", v)]),
        Err(e) => obj(vec![("refused", s(e))]),
    }
}

fn recorded(part: &str) -> String {
    let all = fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/sync.jsonl")).unwrap();
    all.lines().find(|l| l.starts_with(&format!("{{\"t\":\"{part}\""))).expect("the part").to_string()
}

/// Member by member, so a difference is readable.
fn same(mine: &Value, part: &str) {
    let theirs = Value::parse(&recorded(part)).unwrap();
    let (Value::Obj(m), Value::Obj(t)) = (mine, &theirs) else { panic!("not objects") };
    for ((mk, mv), (tk, tv)) in m.iter().zip(t) {
        assert_eq!((mk, mv.write()), (tk, tv.write()), "{part}");
    }
    assert_eq!(m.len(), t.len(), "{part}");
}

/// Two callers at once: one pass, one list, the same answer.
fn two_at_once(w: &World) -> Value {
    let gate = Arc::new((Mutex::new((false, false)), Condvar::new()));
    let inside = gate.clone();
    w.cloud.during("list", move || {
        let (lock, signal) = &*inside;
        let mut g = lock.lock().unwrap();
        g.0 = true;
        signal.notify_all();
        while !g.1 {
            g = signal.wait(g).unwrap();
        }
    });
    let run = || {
        let sync = w.sync.clone();
        std::thread::spawn(move || attempt(sync.sync_now().map(counts)))
    };
    let first = run();
    {
        let (lock, signal) = &*gate;
        let mut g = lock.lock().unwrap();
        while !g.0 {
            g = signal.wait(g).unwrap();
        }
    }
    let second = run();
    std::thread::sleep(Duration::from_millis(300));
    gate.0.lock().unwrap().1 = true;
    gate.1.notify_all();
    let mut out = vec![("both", Value::Arr(vec![first.join().unwrap(), second.join().unwrap()]))];
    out.extend(w.snapshot());
    obj(out)
}

#[test]
fn passes_go_as_recorded() {
    use Kind::{Conversations as C, Projects as P};
    let mut out = vec![("t", s("passes"))];
    let w = World::new();
    w.seed(&[(C, "c-local", at(1), "local only"), (C, "c-newer-here", at(9), "here"), (C, "c-newer-there", at(1), "old here"), (C, "c-same-second", at_ms(5, 100), "here"), (P, "p-local", at(2), "project here")]);
    w.cloud.put(C, "c-remote", &at(3), "remote only");
    w.cloud.put(C, "c-newer-here", &at(2), "old there");
    w.cloud.put(C, "c-newer-there", &at(8), "there");
    w.cloud.put(C, "c-same-second", &at_ms(5, 900), "there");
    w.cloud.put(P, "p-remote", &at(4), "project there");
    out.push(("first", w.pass(vec![])));
    out.push(("again", w.pass(vec![])));
    out.push(("twoAtOnce", two_at_once(&w)));
    for (name, broken) in [("listFails", "list"), ("downloadFails", "download c-2"), ("uploadFails", "upload c-4")] {
        let w = World::new();
        w.seed(&[(C, "c-3", at(3), "three"), (C, "c-4", at(4), "four")]);
        w.cloud.put(C, "c-1", &at(1), "one");
        w.cloud.put(C, "c-2", &at(2), "two");
        w.cloud.fail(broken);
        let failed = w.pass(vec![]);
        out.push((name, obj(vec![("failed", failed), ("retry", w.pass(vec![]))])));
    }
    let w = World::new();
    w.cloud.put(C, "c-twice", &at(2), "first copy");
    w.cloud.put(C, "c-twice", &at(6), "second copy");
    out.push(("sameIdTwiceThere", w.pass(vec![])));
    same(&obj(out), "passes");
}

#[test]
fn changes_are_pushed_as_recorded() {
    let one = |w: &World| {
        w.seed(&[(Kind::Conversations, "c-1", at(1), "one")]);
        w.cloud.put(Kind::Conversations, "c-1", &at(1), "one");
    };
    let mut out = vec![("t", s("changes"))];
    for name in ["twoSavesOnePush", "notConnected", "delete", "saveThenDelete", "deleteFails", "pushFails"] {
        let w = World::new();
        match name {
            "twoSavesOnePush" => {
                w.save("c-1", "first", SAVED_NOW);
                w.save("c-1", "second", SAVED_NOW);
            }
            "notConnected" => {
                w.cloud.away(true);
                w.save("c-1", "first", SAVED_NOW);
                w.pushed();
                w.cloud.away(false);
            }
            "delete" => {
                one(&w);
                w.delete("c-1");
            }
            "saveThenDelete" => {
                w.save("c-1", "one", SAVED_NOW);
                w.delete("c-1");
            }
            "deleteFails" => {
                one(&w);
                w.cloud.fail("remove c-1");
                w.delete("c-1");
            }
            _ => {
                w.cloud.fail("upload c-1");
                w.save("c-1", "one", SAVED_NOW);
            }
        }
        w.pushed();
        let push = obj(w.snapshot());
        out.push((name, obj(vec![("push", push), ("nextPass", w.pass(vec![]))])));
    }
    let mine = Value::parse(&obj(out).write().replace(SAVED_NOW, "(saved now)")).unwrap();
    same(&mine, "changes");
}

// --- what the recording does not reach ------------------------------------------------------------------------------

#[test]
fn a_save_during_the_download_is_kept_and_sent() {
    let w = World::new();
    w.cloud.put(Kind::Conversations, "c-1", &at(5), "there");
    let sync = w.sync.clone();
    w.cloud.during("download c-1", move || {
        sync.library().save_chat(&item(Kind::Conversations, "c-1", &at(1), "typed meanwhile"), &at(9)).unwrap();
    });
    assert_eq!(w.sync.sync_now(), Ok(Counts { downloaded: 0, uploaded: 1 }));
    let line = format!("conversations/c-1 {} typed meanwhile", at(9));
    assert_eq!((w.local(), w.cloud.state()), (vec![line.clone()], vec![line]));
}

#[test]
fn a_delete_made_while_signed_out_is_kept() {
    let w = World::new();
    w.seed(&[(Kind::Conversations, "c-1", at(1), "one")]);
    w.cloud.put(Kind::Conversations, "c-1", &at(1), "one");
    // Synced once, then signed out.
    assert_eq!(w.sync.sync_now(), Ok(Counts::default()));
    w.cloud.away(true);
    w.delete("c-1");
    w.cloud.away(false);
    assert_eq!(w.sync.sync_now(), Ok(Counts::default()));
    assert!(w.local().is_empty() && w.cloud.state().is_empty() && w.sync.status().pending_deletes.is_empty());
}

#[test]
fn a_delete_during_the_pass_does_not_come_back() {
    let w = Arc::new(World::new());
    w.seed(&[(Kind::Conversations, "c-1", at(1), "one")]);
    w.cloud.put(Kind::Conversations, "c-1", &at(5), "newer there");
    let inside = w.clone();
    w.cloud.during("download c-1", move || inside.delete("c-1"));
    assert_eq!(w.sync.sync_now(), Ok(Counts::default()));
    assert!(w.local().is_empty());
    assert_eq!(w.sync.status().pending_deletes, ["conversations/c-1"]);
    w.pushed();
    assert!(w.cloud.state().is_empty() && w.sync.status().pending_deletes.is_empty());
}

#[test]
fn a_cloud_time_newer_than_its_content_does_not_overwrite_a_newer_chat() {
    struct Late(Memory);
    impl CloudStore for Late {
        fn connected(&self) -> bool {
            true
        }
        fn list(&self) -> Result<Vec<RemoteItem>, String> {
            Ok(self.0.list()?.into_iter().map(|r| RemoteItem { updated_at: at(30), ..r }).collect())
        }
        fn download(&self, f: &str) -> Result<Value, String> {
            self.0.download(f)
        }
        fn upload(&self, k: Kind, id: &str, v: &Value) -> Result<(), String> {
            self.0.upload(k, id, v)
        }
        fn remove(&self, k: Kind, id: &str) -> Result<(), String> {
            self.0.remove(k, id)
        }
    }
    let w = World::new();
    w.seed(&[(Kind::Conversations, "c-1", at(9), "newer here")]);
    w.cloud.put(Kind::Conversations, "c-1", &at(5), "older content");
    let sync = DriveSync::new(Late(w.cloud.clone()), FileLibrary::open(&w.dir.0).unwrap(), Saves::default(), SyncStatus::default(), || at(40));
    assert_eq!(sync.sync_now(), Ok(Counts { downloaded: 0, uploaded: 1 }));
    let line = format!("conversations/c-1 {} newer here", at(9));
    assert_eq!((w.local(), w.cloud.state()), (vec![line.clone()], vec![line]));
}

// --- the two clouds over HTTP ----------------------------------------------------------------------------------------

#[derive(Clone)]
struct Stored {
    id: String,
    name: String,
    folder: String,
    properties: Option<Value>,
    modified: Option<String>,
    content: Value,
    trashed: bool,
}

#[derive(Default)]
struct Server {
    files: Vec<Stored>,
    seen: Vec<String>,
    bodies: Vec<String>,
    ids: u32,
    page: usize,
    refuse: u16,
    rotate: Option<String>,
}

fn decode(text: &str) -> String {
    let b = text.as_bytes();
    let (mut out, mut i) = (Vec::new(), 0);
    while i < b.len() {
        match (b[i] == b'%').then(|| u8::from_str_radix(text.get(i + 1..i + 3)?, 16).ok()).flatten() {
            Some(byte) => (out.push(byte), i += 3),
            None => (out.push(b[i]), i += 1),
        };
    }
    String::from_utf8(out).unwrap()
}

/// The first `'...'` after `before`, or before `after`.
fn quoted(q: &str, before: &str, after: &str) -> Option<String> {
    if before.is_empty() {
        let head = &q[..q.find(after)?];
        return head.strip_suffix('\'')?.rsplit('\'').next().map(str::to_string);
    }
    let tail = q.split_once(before)?.1;
    tail.split('\'').next().map(str::to_string)
}

impl Server {
    fn new_file(&mut self, prefix: &str, name: &str, folder: &str) -> usize {
        self.ids += 1;
        self.files.push(Stored { id: format!("{prefix}{}", self.ids), name: name.into(), folder: folder.into(), properties: None, modified: None, content: Value::Null, trashed: false });
        self.files.len() - 1
    }

    /// Trashed itself, or with its folder.
    fn trashed(&self, file: &Stored) -> bool {
        file.trashed || self.files.iter().any(|f| f.id == file.folder && f.trashed)
    }

    fn live(&self) -> usize {
        self.files.iter().filter(|f| f.name.ends_with(".json") && !self.trashed(f)).count()
    }

    fn answer(&mut self, base: &str, method: &str, target: &str, content_type: &str, body: &str) -> (u16, Value) {
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        let params: Vec<(String, String)> = query.split('&').filter(|p| !p.is_empty()).map(|p| p.split_once('=').map(|(k, v)| (decode(k), decode(v))).unwrap()).collect();
        let param = |name: &str| params.iter().find(|p| p.0 == name).map(|p| p.1.clone());
        if path.ends_with("/token") {
            self.seen.push("token".into());
            self.bodies.push(body.into());
            let refresh = self.rotate.clone().unwrap_or_else(|| "example-refresh".into());
            return (200, obj(vec![("access_token", s("example-access")), ("refresh_token", s(refresh)), ("expires_in", Value::number(3600.0))]));
        }
        let shown: Vec<String> = params.iter().filter(|p| !["fields", "$select", "pageSize", "$top"].contains(&p.0.as_str())).map(|p| format!("{}={}", p.0, p.1)).collect();
        let tail = if shown.is_empty() { String::new() } else { format!(" {}", shown.join(" ")) };
        self.seen.push(format!("{method} {}{tail}", decode(path)));
        if self.refuse != 0 {
            return (self.refuse, obj(vec![("error", s("made-up"))]));
        }
        let id_of = |id: &str| obj(vec![("id", s(id))]);
        let none = (404, obj(vec![]));
        let page = self.page;
        if path == "/drive/files" && method == "GET" {
            let q = param("q").unwrap();
            let name = quoted(&q, "name='", "");
            let parent = quoted(&q, "", " in parents");
            let found: Vec<&Stored> = self.files.iter().filter(|f| !f.trashed && name.as_ref().is_none_or(|n| *n == f.name) && parent.as_ref().is_none_or(|p| *p == f.folder)).collect();
            let from: usize = param("pageToken").map_or(0, |p| p.parse().unwrap());
            let files = found.iter().skip(from).take(page).map(|f| {
                let mut m = vec![("id", s(f.id.clone())), ("name", s(f.name.clone()))];
                m.extend(f.properties.clone().map(|p| ("appProperties", p)));
                obj(m)
            });
            let mut out = vec![("files", Value::Arr(files.collect()))];
            if from + page < found.len() {
                out.push(("nextPageToken", s((from + page).to_string())));
            }
            return (200, obj(out));
        }
        if path == "/drive/files" && method == "POST" {
            let meta = Value::parse(body).unwrap();
            let i = self.new_file("g", str_of(&meta, "name"), "root");
            return (200, id_of(&self.files[i].id));
        }
        if let Some(rest) = path.strip_prefix("/upload/files") {
            let boundary = format!("--{}", content_type.split_once("boundary=").unwrap().1);
            let parts: Vec<Value> = body.split(&boundary).skip(1).take(2).map(|p| Value::parse(p.split_once("\r\n\r\n").unwrap().1.trim()).unwrap()).collect();
            let existing = self.files.iter().position(|f| rest.strip_prefix('/') == Some(f.id.as_str()));
            if existing.is_none() && method == "PATCH" {
                return none;
            }
            let parent = match parts[0].get("parents") {
                Some(Value::Arr(p)) => p[0].as_str().unwrap().to_string(),
                _ => "root".into(),
            };
            let i = existing.unwrap_or_else(|| self.new_file("g", str_of(&parts[0], "name"), &parent));
            self.files[i].properties = parts[0].get("appProperties").cloned();
            self.files[i].content = parts[1].clone();
            let trashed = self.trashed(&self.files[i]);
            return (200, obj(vec![("id", s(self.files[i].id.clone())), ("trashed", Value::Bool(trashed))]));
        }
        if let Some(rest) = path.strip_prefix("/drive/files/") {
            if method == "GET" && param("fields").as_deref() == Some("trashed") {
                return self.files.iter().find(|f| f.id == rest).map_or(none, |f| (200, obj(vec![("trashed", Value::Bool(f.trashed))])));
            }
            let Some(f) = self.files.iter_mut().find(|f| f.id == rest) else { return none };
            if method == "GET" {
                return (200, f.content.clone());
            }
            f.trashed = Value::parse(body).unwrap().get("trashed") == Some(&Value::Bool(true));
            return (200, id_of(&f.id));
        }
        let approot = "/graph/me/drive/special/approot:/";
        if let Some(rest) = path.strip_prefix(approot) {
            if let Some(kind) = rest.strip_suffix(":/children") {
                let found: Vec<&Stored> = self.files.iter().filter(|f| !f.trashed && f.folder == kind).collect();
                if found.is_empty() {
                    return none;
                }
                let from: usize = param("skip").map_or(0, |p| p.parse().unwrap());
                let value = found.iter().skip(from).take(page).map(|f| obj(vec![("id", s(f.id.clone())), ("name", s(f.name.clone())), ("fileSystemInfo", obj(vec![("lastModifiedDateTime", s(f.modified.clone().unwrap_or_default()))]))]));
                let mut out = vec![("value", Value::Arr(value.collect()))];
                if from + page < found.len() {
                    out.push(("@odata.nextLink", s(format!("{base}{approot}{kind}:/children?skip={}", from + page))));
                }
                return (200, obj(out));
            }
            let rest = if method == "PUT" { rest.strip_suffix(":/content").unwrap() } else { rest };
            let (kind, name) = rest.split_once('/').unwrap();
            let name = decode(name);
            let existing = self.files.iter().position(|f| !f.trashed && f.folder == kind && f.name == name);
            if method == "DELETE" {
                let Some(i) = existing else { return none };
                self.files[i].trashed = true;
                return (204, Value::Null);
            }
            let i = existing.unwrap_or_else(|| self.new_file("o", &name, kind));
            self.files[i].content = Value::parse(body).unwrap();
            self.files[i].modified = Some(at(59));
            return (200, id_of(&self.files[i].id));
        }
        if let Some(rest) = path.strip_prefix("/graph/me/drive/items/") {
            let (id, tail) = rest.split_once('/').unwrap_or((rest, ""));
            let Some(f) = self.files.iter_mut().find(|f| f.id == id) else { return none };
            if tail == "content" {
                return (200, f.content.clone());
            }
            f.modified = Value::parse(body).unwrap().get("fileSystemInfo").map(|i| str_of(i, "lastModifiedDateTime").to_string());
            return (200, id_of(id));
        }
        none
    }

    fn listed(&self) -> Vec<String> {
        let line = |f: &Stored| {
            let time = f.properties.as_ref().map(|p| str_of(p, "updatedAt").to_string()).or_else(|| f.modified.clone()).map(|t| format!(" {t}")).unwrap_or_default();
            format!("{} {}/{}{time}{}", f.id, f.folder, f.name, if f.trashed { " (trashed)" } else { "" })
        };
        self.files.iter().map(line).collect()
    }
}

fn handle(stream: TcpStream, base: &str, server: &Mutex<Server>) {
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    let mut words = line.split(' ');
    let (method, target) = (words.next().unwrap().to_string(), words.next().unwrap().to_string());
    let (mut length, mut content_type) = (0, String::new());
    loop {
        line.clear();
        reader.read_line(&mut line).unwrap();
        let Some((name, value)) = line.trim_end().split_once(": ") else { break };
        if name.eq_ignore_ascii_case("content-length") {
            length = value.parse().unwrap();
        } else if name.eq_ignore_ascii_case("content-type") {
            content_type = value.to_string();
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body).unwrap();
    let (status, value) = server.lock().unwrap().answer(base, &method, &target, &content_type, &String::from_utf8(body).unwrap());
    let text = if status == 204 { String::new() } else { value.write() };
    let mut stream = stream;
    write!(stream, "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{text}", text.len()).unwrap();
}

fn start() -> (String, Arc<Mutex<Server>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = Arc::new(Mutex::new(Server { page: 1000, ..Server::default() }));
    let (shared, root) = (server.clone(), base.clone());
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            handle(stream, &root, &shared);
        }
    });
    (base, server)
}

/// Loopback only: an address outside the fake server is refused.
struct Local(String);
impl Transport for Local {
    fn send(&self, method: &str, url: &str, headers: &[(&str, &str)], body: &[u8]) -> Result<HttpResponse, String> {
        let path = url.strip_prefix(&self.0).ok_or("outside the test")?;
        Loopback::parse(&self.0)?.request(method, path, headers, body, Limits::default())
    }
}

#[derive(Default, Clone)]
struct Saved {
    token: Arc<Mutex<Option<String>>>,
    folder: Arc<Mutex<Option<String>>>,
    full: Arc<Mutex<bool>>,
}
impl Saved {
    fn new() -> Saved {
        let saved = Saved::default();
        *saved.token.lock().unwrap() = Some("example-refresh".into());
        saved
    }
}
impl Account for Saved {
    fn refresh_token(&self) -> Option<String> {
        self.token.lock().unwrap().clone()
    }
    fn keep_refresh_token(&self, token: &str) -> Result<(), String> {
        if *self.full.lock().unwrap() {
            return Err("made-up: the disk is full".into());
        }
        *self.token.lock().unwrap() = Some(token.into());
        Ok(())
    }
}
impl DriveAccount for Saved {
    fn folder(&self) -> Option<String> {
        self.folder.lock().unwrap().clone()
    }
    fn keep_folder(&self, id: &str) -> Result<(), String> {
        *self.folder.lock().unwrap() = Some(id.into());
        Ok(())
    }
}

fn client() -> Client {
    Client { id: "example-client".into(), secret: None }
}

fn google(base: &str, account: Saved) -> GoogleCloud<Local, Saved> {
    let endpoints = GoogleEndpoints { token: format!("{base}/token"), api: format!("{base}/drive"), upload: format!("{base}/upload") };
    GoogleCloud::new(Local(base.into()), account, client(), endpoints)
}

fn onedrive(base: &str, account: Saved) -> OneDriveCloud<Local, Saved> {
    let endpoints = OneDriveEndpoints { login: base.into(), graph: format!("{base}/graph") };
    OneDriveCloud::new(Local(base.into()), account, client(), endpoints)
}

fn over_http(name: &str, make: &dyn Fn(&str) -> Box<dyn CloudStore>) {
    let (base, server) = start();
    let mut out = vec![("t", s(name))];
    let mut step = |label: &'static str, result: Result<Value, String>| {
        let mut server = server.lock().unwrap();
        let asked = texts(std::mem::take(&mut server.seen));
        out.push((label, obj(vec![("result", attempt(result)), ("asked", asked), ("files", texts(server.listed()))])));
    };
    let list = |c: &dyn CloudStore| {
        c.list().map(|items| Value::Arr(items.into_iter().map(|r| obj(vec![("fileId", s(r.file_id)), ("kind", s(r.kind.as_str())), ("id", s(r.id)), ("updatedAt", s(r.updated_at))])).collect()))
    };
    let upload = |c: &dyn CloudStore, kind: Kind, id: &str, second: u32, title: &str| c.upload(kind, id, &item(kind, id, &at(second), title)).map(|()| Value::Null);
    let chats = Kind::Conversations;
    let a = make(&base);
    step("emptyList", list(&*a));
    step("create", upload(&*a, chats, "c-1", 1, "one"));
    step("update", upload(&*a, chats, "c-1", 2, "one, changed"));
    let b = make(&base);
    step("updateFromAnotherStart", upload(&*b, chats, "c-1", 3, "one again"));
    step("createProject", upload(&*b, Kind::Projects, "p 1/é", 4, "project"));
    server.lock().unwrap().page = 1;
    step("pagedList", list(&*b));
    server.lock().unwrap().page = 1000;
    let found = b.list().and_then(|items| b.download(&items.iter().find(|i| i.id == "c-1").unwrap().file_id));
    step("download", found);
    step("remove", b.remove(chats, "c-1").map(|()| Value::Null));
    step("removeAgain", b.remove(chats, "c-1").map(|()| Value::Null));
    step("createAfterRemove", upload(&*b, chats, "c-1", 5, "one, back"));
    server.lock().unwrap().refuse = 500;
    step("serverError", upload(&*b, chats, "c-2", 6, "two"));
    server.lock().unwrap().refuse = 0;
    step("afterError", upload(&*b, chats, "c-2", 6, "two"));
    same(&obj(out), name);
}

#[test]
fn google_drive_is_asked_as_recorded() {
    over_http("google", &|base| Box::new(google(base, Saved::new())));
}

#[test]
fn onedrive_is_asked_as_recorded() {
    over_http("onedrive", &|base| Box::new(onedrive(base, Saved::new())));
}

#[test]
fn a_delete_trashes_every_file_of_that_name() {
    let (base, server) = start();
    let cloud = google(&base, Saved::new());
    cloud.list().unwrap();
    for _ in 0..2 {
        server.lock().unwrap().new_file("x", "conversations-c-1.json", "g1");
    }
    cloud.remove(Kind::Conversations, "c-1").unwrap();
    assert_eq!(server.lock().unwrap().live(), 0);
}

#[test]
fn a_file_another_computer_took_away_is_made_again() {
    for how in ["trashed", "deleted for good", "trashed with its folder"] {
        let (base, server) = start();
        let cloud = google(&base, Saved::new());
        let upload = |second| cloud.upload(Kind::Conversations, "c-1", &item(Kind::Conversations, "c-1", &at(second), "one")).unwrap();
        upload(1);
        {
            let mut server = server.lock().unwrap();
            match how {
                "trashed" => server.files[1].trashed = true,
                "deleted for good" => drop(server.files.remove(1)),
                _ => server.files[0].trashed = true,
            }
        }
        for second in [2, 3] {
            upload(second);
            assert_eq!(server.lock().unwrap().live(), 1, "{how}");
        }
    }
}

#[test]
fn a_rotated_token_is_saved_and_kept_while_it_cannot_be() {
    let (base, server) = start();
    server.lock().unwrap().rotate = Some("example-second".into());
    let account = Saved::new();
    google(&base, account.clone()).list().unwrap();
    assert_eq!(account.refresh_token().as_deref(), Some("example-second"));
    server.lock().unwrap().rotate = Some("example-third".into());
    *account.full.lock().unwrap() = true;
    onedrive(&base, account.clone()).list().unwrap();
    assert_eq!(account.refresh_token().as_deref(), Some("example-second"));
    let bodies = server.lock().unwrap().bodies.clone();
    assert!(bodies[0].contains("refresh_token=example-refresh") && bodies[1].contains("refresh_token=example-second"));
    *account.token.lock().unwrap() = None;
    assert_eq!(onedrive(&base, account.clone()).list(), Err("Not connected to OneDrive.".into()));
    assert_eq!(google(&base, account).list(), Err("Not connected to Google Drive.".into()));
}

#[test]
fn a_whole_pass_over_http_loses_and_doubles_nothing() {
    for name in ["google", "onedrive"] {
        let (base, server) = start();
        let dir = Folder(std::env::temp_dir().join(format!("kesher-sync-http-{}-{name}", std::process::id())));
        let library = FileLibrary::open(&dir.0).unwrap();
        library.save_chat(&item(Kind::Conversations, "c-1", &at(1), "one"), &at(1)).unwrap();
        let cloud: Box<dyn CloudStore> = if name == "google" { Box::new(google(&base, Saved::new())) } else { Box::new(onedrive(&base, Saved::new())) };
        let sync = DriveSync::new(Boxed(cloud), library, Saves::default(), SyncStatus::default(), || at(40));
        assert_eq!(sync.sync_now(), Ok(Counts { downloaded: 0, uploaded: 1 }), "{name}");
        assert_eq!(sync.sync_now(), Ok(Counts::default()), "{name}");
        assert_eq!(server.lock().unwrap().files.iter().filter(|f| f.name.contains("c-1")).count(), 1, "{name}");
    }
}

struct Boxed(Box<dyn CloudStore>);
impl CloudStore for Boxed {
    fn connected(&self) -> bool {
        self.0.connected()
    }
    fn list(&self) -> Result<Vec<RemoteItem>, String> {
        self.0.list()
    }
    fn download(&self, f: &str) -> Result<Value, String> {
        self.0.download(f)
    }
    fn upload(&self, k: Kind, id: &str, v: &Value) -> Result<(), String> {
        self.0.upload(k, id, v)
    }
    fn remove(&self, k: Kind, id: &str) -> Result<(), String> {
        self.0.remove(k, id)
    }
}
