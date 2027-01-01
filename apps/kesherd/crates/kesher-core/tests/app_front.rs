//! FG-01, FG-02: the whole front through a real loopback socket. The requests are those the TypeScript recorded
//! (app-auth.jsonl, auth-refusals.jsonl, cors-answers.jsonl) and those of auth.test.ts; each keeps the socket address it
//! was recorded with, given to the front beside the connection. Where the front is stricter than the app (not this
//! computer, a path with two readings) it must say exactly that.

mod golden;

use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use kesher_core::appauth::app_auth::{AuthState, Device, Watch};
use kesher_core::appauth::front::{Admitted, AuthSource, Front, Limits};
use kesher_core::appauth::guards::Headers;
use kesher_core::appauth::pairing::Pairing;
use kesher_core::appauth::watch_tokens::WatchTokens;
use kesher_core::hash::sha256;
use kesher_core::json::Value;

const HERE_ONLY: &str = "Only this computer can connect here.";
/// 2027, between the app-auth fixture's year 2000 and year 2999.
const NOW: u64 = 1_800_000_000_000;

#[derive(Clone)]
struct Shared(Arc<Mutex<AuthState>>);

impl AuthSource for Shared {
    fn current(&self) -> AuthState {
        self.0.lock().unwrap().clone()
    }
}

/// A front behind a loopback listener. Each connection is admitted with the address and time set in `next`.
struct Rig {
    addr: std::net::SocketAddr,
    state: Shared,
    front: Arc<Front<Shared>>,
    next: Arc<Mutex<(String, u64)>>,
}

/// An admitted request is answered with its caller's name; `?hold` keeps the answer open and hands it to the test.
fn rig(state: AuthState, limits: Limits, held: Option<Sender<Admitted>>) -> Rig {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let state = Shared(Arc::new(Mutex::new(state)));
    let front = Arc::new(Front::new(state.clone(), limits));
    let next = Arc::new(Mutex::new(("127.0.0.1".to_string(), NOW)));
    let (serving, at) = (Arc::clone(&front), Arc::clone(&next));
    thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let (front, held) = (Arc::clone(&serving), held.clone());
            let (peer, now) = at.lock().unwrap().clone();
            thread::spawn(move || {
                let Some(admitted) = front.admit(&mut stream, &peer, now) else { return };
                let body = Value::Obj(vec![("device".into(), Value::text(admitted.name.clone())), ("body".into(), Value::text(String::from_utf8_lossy(&admitted.body).into_owned()))]).write();
                match held.filter(|_| admitted.head.url.contains("hold")) {
                    Some(held) => {
                        stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n").unwrap();
                        held.send(admitted).unwrap();
                        // Until the front or the client ends it.
                        stream.set_read_timeout(None).unwrap();
                        let _ = stream.read(&mut [0u8; 1]);
                    }
                    None => {
                        let _ = stream.write_all(format!("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{body}").as_bytes());
                    }
                }
            });
        }
    });
    Rig { addr, state, front, next }
}

impl Rig {
    fn connect(&self) -> TcpStream {
        let s = TcpStream::connect(self.addr).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        s
    }

    /// Sends bytes and reads the whole answer: the status and the JSON.
    fn send(&self, bytes: &[u8]) -> (u16, Value) {
        let mut s = self.connect();
        let _ = s.write_all(bytes);
        let mut out = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            match s.read(&mut chunk) {
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Ok(0) | Err(_) => break,
                Ok(n) => out.extend_from_slice(&chunk[..n]),
            }
        }
        let out = String::from_utf8_lossy(&out).into_owned();
        let status = out.split(' ').nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
        let body = out.split_once("\r\n\r\n").and_then(|(_, b)| Value::parse(b)).unwrap_or(Value::Null);
        (status, body)
    }

    /// One request from `ip` at `now`: status, error and device.
    fn ask(&self, ip: &str, now: u64, method: &str, url: &str, headers: &[(String, String)]) -> (u16, String, String) {
        *self.next.lock().unwrap() = (ip.to_string(), now);
        let mut head = format!("{method} {url} HTTP/1.1\r\n");
        if !headers.iter().any(|(k, _)| k == "host") {
            head.push_str("host: localhost:80\r\n");
        }
        headers.iter().for_each(|(k, v)| head.push_str(&format!("{k}: {v}\r\n")));
        head.push_str("\r\n");
        let (status, body) = self.send(head.as_bytes());
        (status, text(&body, "error").to_string(), text(&body, "device").to_string())
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("no list {key}"),
    }
}

fn pairs(v: Option<&Value>) -> Vec<(String, String)> {
    match v {
        Some(Value::Obj(members)) => members.iter().map(|(k, v)| (k.clone(), v.as_str().expect("text").to_string())).collect(),
        _ => Vec::new(),
    }
}

/// Whether the front's answer is the app's, or one of the two narrowings of what the app lets in. Returns which.
fn judge(got: &(u16, String, String), want: (u16, &str, &str), url: &str, written: &str) -> usize {
    let (status, error, device) = got;
    if want.0 == 200 {
        match (*status, error.as_str()) {
            (200, _) => assert_eq!(device, want.2, "{written}"),
            (403, HERE_ONLY) => return 1,
            (400, "Bad address") => {
                let path = url.split('?').next().unwrap().to_ascii_lowercase();
                assert!(["#", "\\", "//", "%2f", "%5c", "%2e", "/.."].iter().any(|s| path.contains(s)), "{written}");
                return 2;
            }
            _ => panic!("{got:?}: {written}"),
        }
        return 0;
    }
    assert_eq!(*status, want.0, "{written}");
    // A 400's words are the router's or the hook's.
    if want.0 != 400 {
        assert_eq!(error, want.1, "{written}");
    }
    0
}

fn status_of(v: &Value) -> u16 {
    v.get("status").and_then(Value::as_f64).unwrap() as u16
}

#[test]
fn app_auth_recording_through_the_socket() {
    let cases = golden::cases("app-auth");
    let keys = &cases[0].1;
    let devices: Vec<Device> = list(keys, "devices")
        .iter()
        .map(|d| Device {
            id: Some(text(d, "id").into()),
            name: text(d, "name").into(),
            hash: text(d, "hash").into(),
            scope: Some(text(d, "scope").to_string()).filter(|s| !s.is_empty()),
            last_seen: match text(d, "lastSeen").get(..4) {
                Some("2000") => Some(Some(946_684_800_000)),
                Some(_) => Some(Some(32_472_144_000_000)),
                None => None,
            },
        })
        .collect();
    let rig = rig(AuthState::default(), Limits::default(), None);
    let mut count = [0usize; 3];
    for (_, group) in &cases[1..] {
        let set = group.get("state").unwrap();
        *rig.state.0.lock().unwrap() = AuthState {
            token: Some(text(set, "token").into()),
            require_key_locally: set.get("requireKeyLocally") == Some(&Value::Bool(true)),
            hostname: text(keys, "hostname").into(),
            devices: devices.clone(),
            devices_only: set.get("devicesOnly") == Some(&Value::Bool(true)),
            idle_days: set.get("idleDays").and_then(Value::as_f64).unwrap(),
            watches: vec![Watch { name: "wrist".into(), hash: text(keys, "watch").into(), until: None }],
            api_key_hashes: vec![text(keys, "apiKey").into()],
            plugin_files_key: "made-up-plugin-key".into(),
        };
        for r in list(group, "requests") {
            let url = text(r, "url").replace("PLUGIN_KEY", "made-up-plugin-key");
            let got = rig.ask(text(r, "ip"), NOW, text(r, "method"), &url, &pairs(r.get("headers")));
            let device = if status_of(r) == 200 { text(r, "device") } else { "" };
            count[judge(&got, (status_of(r), text(r, "error"), device), &url, &r.write())] += 1;
        }
    }
    let [same, not_here, two_ways] = count;
    eprintln!("app-auth: {same} the same, {not_here} not this computer, {two_ways} two readings");
    assert!(same > 500 && not_here > 0, "{count:?}");
}

#[test]
fn refusal_recording_through_the_socket() {
    let cases = golden::cases("auth-refusals");
    let keys = &cases[0].1;
    let devices: Vec<Device> = list(keys, "devices")
        .iter()
        .map(|d| Device {
            id: Some(text(d, "id").into()),
            name: text(d, "name").into(),
            hash: sha256(text(d, "key").as_bytes()),
            scope: Some(text(d, "scope").to_string()).filter(|s| !s.is_empty()),
            // The recording's two dates.
            last_seen: match text(d, "lastSeen").get(..7) {
                Some("2026-12") => Some(Some(1_798_455_600_000)),
                Some(_) => Some(Some(1_793_491_200_000)),
                None => None,
            },
        })
        .collect();
    let t0 = keys.get("now").and_then(Value::as_f64).unwrap() as u64;
    let rig = rig(AuthState::default(), Limits::default(), None);
    let (mut count, mut seen) = ([0usize; 3], 0);
    for (_, group) in &cases[1..] {
        let set = group.get("state").unwrap();
        *rig.state.0.lock().unwrap() = AuthState {
            token: Some(text(set, "token").into()),
            require_key_locally: set.get("requireKeyLocally") == Some(&Value::Bool(true)),
            hostname: "made-up-pc".into(),
            devices: devices.clone(),
            devices_only: set.get("devicesOnly") == Some(&Value::Bool(true)),
            idle_days: set.get("idleDays").and_then(Value::as_f64).unwrap(),
            watches: vec![Watch { name: "wrist".into(), hash: sha256(text(keys, "watch").as_bytes()), until: None }],
            api_key_hashes: vec![sha256(text(keys, "appKey").as_bytes())],
            plugin_files_key: "made-up-plugin-key".into(),
        };
        // As in the app, one count of wrong tokens: the recording keeps the groups' addresses apart.
        for r in list(group, "requests") {
            let at = t0 + r.get("at").and_then(Value::as_f64).unwrap() as u64;
            let url = text(r, "url").replace("PLUGIN_KEY", "made-up-plugin-key");
            let headers: Vec<_> = pairs(r.get("headers")).into_iter().map(|(k, v)| (k, v.replace("PLUGIN_KEY", "made-up-plugin-key"))).collect();
            let got = rig.ask(text(r, "ip"), at, text(r, "method"), &url, &headers);
            let device = if status_of(r) == 200 { text(r, "device") } else { "" };
            count[judge(&got, (status_of(r), text(r, "error"), device), &url, &r.write())] += 1;
            seen += 1;
        }
    }
    eprintln!("auth-refusals: {count:?} of {seen}");
    assert!(seen > 90 && count[0] > 90, "{count:?} of {seen}");
}

#[test]
fn other_websites_are_refused_as_recorded() {
    let rig = rig(AuthState { hostname: "made-up-pc".into(), ..AuthState::default() }, Limits::default(), None);
    let mut refused = 0;
    for (written, case) in golden::cases("cors-answers") {
        if status_of(&case) != 403 {
            continue;
        }
        let got = rig.ask(text(&case, "from"), NOW, text(&case, "method"), text(&case, "url"), &pairs(case.get("sent")));
        assert_eq!((got.0, got.1.as_str()), (403, "Requests from other websites are not allowed."), "{written}");
        refused += 1;
    }
    assert!(refused > 60, "{refused}");
}

/// The requests of packages/core/src/auth.test.ts and the statuses it asserts.
#[test]
fn auth_test_rows() {
    const T: &str = "secret-token-123";
    let guest = "kd_guest-made-up";
    let state = AuthState {
        token: Some(T.into()),
        hostname: "made-up-pc".into(),
        devices: vec![Device { name: "Noa".into(), hash: sha256(guest.as_bytes()), scope: Some("project:p1:edit".into()), ..Device::default() }],
        plugin_files_key: "made-up-plugin-key".into(),
        ..AuthState::default()
    };
    let rig = rig(state, Limits::default(), None);
    let ask = |ip: &str, method: &str, url: &str, headers: &[(&str, &str)]| {
        let headers: Vec<(String, String)> = headers.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect();
        rig.ask(ip, NOW, method, url, &headers)
    };
    let local = |url: &str, more: &[(&str, &str)]| ask("127.0.0.1", "GET", url, &[&[("host", "localhost:7420")], more].concat()).0;
    assert_eq!(local("/api/settings", &[("origin", "http://localhost:7420"), ("sec-fetch-site", "same-origin")]), 200);
    assert_eq!(ask("127.0.0.1", "POST", "/api/settings", &[("host", "localhost:7420"), ("origin", "https://evil.example")]).0, 403);
    assert_eq!(local("/api/settings", &[("sec-fetch-site", "cross-site")]), 403);
    let back = "/api/google/callback?code=c&state=s";
    assert_eq!(local(back, &[("sec-fetch-site", "cross-site"), ("sec-fetch-mode", "navigate")]), 200);
    assert_eq!(local(back, &[("sec-fetch-site", "cross-site"), ("sec-fetch-mode", "no-cors")]), 403);
    assert_eq!(local("/api/settings", &[("sec-fetch-site", "cross-site"), ("sec-fetch-mode", "navigate")]), 403);
    assert_eq!(local("/api/settings", &[("origin", "null")]), 403);
    assert_eq!(local("/api/plugin-files/made-up-plugin-key/x.js", &[("origin", "null")]), 200);
    for origin in ["http://localhost:3000", "http://localhost", "https://localhost"] {
        assert_eq!(local("/api/settings", &[("origin", origin)]), 403, "{origin}");
    }
    assert_eq!(local("/api/settings", &[("origin", "http://localhost"), ("authorization", "Bearer secret-token-123")]), 403);
    assert_eq!(local("/api/settings", &[("origin", "capacitor://localhost")]), 200);
    // Another device: the app's answer first; what it lets in is then refused here.
    let far = |url: &str, key: Option<&str>| {
        let bearer = key.map(|k| format!("Bearer {k}"));
        let mut headers = vec![("host", "100.64.1.1:7420")];
        headers.extend(bearer.as_deref().map(|b| ("authorization", b)));
        let got = ask("100.64.1.2", "GET", url, &headers);
        (got.0, got.1 == HERE_ONLY)
    };
    assert_eq!(far("/api/settings", None), (401, false));
    assert_eq!(far("/api/settings", Some(T)), (403, true));
    assert_eq!(far("/api/plugin-files/made-up-plugin-key/x.js", None), (403, true));
    assert_eq!(far("/api/settings?token=made-up-plugin-key", None), (401, false));
    assert_eq!(far("/api/plugin-files/wrong-key-123/x.js", None), (401, false));
    assert_eq!(far("/api/guest/me", Some(guest)), (403, true));
    for url in ["/api/settings", "/api/conversations", "/api/guest/../settings", "/api/%67uest/../settings"] {
        assert_eq!(far(url, Some(guest)), (403, false), "{url}");
    }
    assert_eq!(far("/api/join/short", None), (401, false));
    // DNS rebinding, and what a tunnel brings over loopback.
    assert_eq!(ask("127.0.0.1", "GET", "/api/settings", &[("host", "evil.example:7420")]).0, 401);
    let token = format!("Bearer {T}");
    for extra in [("x-forwarded-for", "203.0.113.9"), ("cf-ray", "1"), ("tailscale-user-login", "a@b")] {
        let got = ask("127.0.0.1", "GET", "/api/settings", &[("host", "localhost:7420"), ("authorization", &token), extra]);
        assert_eq!((got.0, got.1.as_str()), (403, HERE_ONLY), "{extra:?}");
    }
    // One reading of the path only.
    for url in ["/api/a%2Fb", "/api//settings", "/api/x/%2e%2e/y", "/api/x#y", "/api/x%5cy", "/api/x\\y", "/api/%00"] {
        assert_eq!(local(url, &[]), 400, "{url}");
    }
    assert_eq!(local("/api/%73ettings?q=a%2Fb//..", &[]), 200);
}

#[test]
fn head_and_body_limits() {
    let limits = Limits { head_time: Duration::from_millis(400), body_time: Duration::from_millis(600), pending: 2, open: 1 };
    let state = AuthState { token: Some("secret-token-123".into()), hostname: "pc".into(), ..AuthState::default() };
    let (tx, rx) = channel();
    let rig = rig(state, limits, Some(tx));
    let post = |length: usize, body: &str| format!("POST /api/x HTTP/1.1\r\nHost: localhost\r\nContent-Length: {length}\r\n\r\n{body}");
    let got = rig.send(post(5, "hello").as_bytes());
    assert_eq!((got.0, text(&got.1, "body")), (200, "hello"));
    assert_eq!(rig.send(post(25 * 1024 * 1024 + 1, "").as_bytes()).0, 413);
    assert_eq!(rig.send(format!("GET / HTTP/1.1\r\nHost: localhost\r\nX: {}\r\n\r\n", "a".repeat(20_000)).as_bytes()).0, 431);
    // A body that never ends, and a head sent a byte at a time.
    let start = Instant::now();
    assert_eq!(rig.send(post(10, "abc").as_bytes()).0, 408);
    let mut slow = rig.connect();
    while start.elapsed() < Duration::from_secs(8) && slow.write_all(b"G").is_ok() {
        thread::sleep(Duration::from_millis(100));
        slow.set_read_timeout(Some(Duration::from_millis(1))).unwrap();
        if slow.read(&mut [0u8; 64]).is_ok() {
            break;
        }
    }
    assert!(start.elapsed() < Duration::from_secs(5), "the slow head was held");
    // The refusal is decided before the body is read.
    let far = "POST /api/x HTTP/1.1\r\nHost: localhost\r\nOrigin: https://evil.example\r\nContent-Length: 1000\r\n\r\n";
    assert_eq!(rig.send(far.as_bytes()).0, 403);
    // One place for those let in: a second is turned away, a caller without a key still gets its own answer.
    let mut first = rig.connect();
    first.write_all(b"GET /api/hold HTTP/1.1\r\nHost: localhost\r\n\r\n").unwrap();
    let held = rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(rig.send(b"GET /api/x HTTP/1.1\r\nHost: localhost\r\n\r\n").0, 503);
    assert_eq!(rig.send(b"GET /api/x HTTP/1.1\r\nHost: evil.example\r\n\r\n").0, 401);
    drop(held);
    assert_eq!(rig.send(b"GET /api/x HTTP/1.1\r\nHost: localhost\r\n\r\n").0, 200);
}

#[test]
fn a_newer_connection_takes_the_oldest_waiting_place() {
    let state = AuthState { hostname: "pc".into(), ..AuthState::default() };
    let rig = rig(state, Limits { pending: 2, ..Limits::default() }, None);
    let mut idle: Vec<TcpStream> = (0..2)
        .map(|_| {
            let s = rig.connect();
            thread::sleep(Duration::from_millis(200));
            s
        })
        .collect();
    assert_eq!(rig.send(b"GET /api/x HTTP/1.1\r\nHost: localhost\r\n\r\n").0, 200);
    let mut answer = String::new();
    idle[0].set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    idle[0].read_to_string(&mut answer).unwrap();
    assert!(answer.starts_with("HTTP/1.1 503"), "{answer}");
    idle[1].set_read_timeout(Some(Duration::from_millis(100))).unwrap();
    assert!(idle[1].read(&mut [0u8; 64]).is_err(), "the newer one still waits");
}

#[test]
fn a_body_is_asked_for_only_after_the_request_is_let_in() {
    let state = AuthState { token: Some("secret-token-123".into()), hostname: "pc".into(), ..AuthState::default() };
    let rig = rig(state, Limits::default(), None);
    let head = |extra: &str| format!("POST /api/x HTTP/1.1\r\nHost: localhost\r\n{extra}Expect: 100-continue\r\nContent-Length: 5\r\n\r\n");
    let mut s = rig.connect();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    s.write_all(head("").as_bytes()).unwrap();
    let mut first = [0u8; 25];
    s.read_exact(&mut first).unwrap();
    assert_eq!(&first, b"HTTP/1.1 100 Continue\r\n\r\n");
    s.write_all(b"hello").unwrap();
    let mut answer = String::new();
    s.read_to_string(&mut answer).unwrap();
    assert!(answer.starts_with("HTTP/1.1 200"), "{answer}");
    let mut refused = rig.connect();
    refused.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    refused.write_all(head("Origin: https://evil.example\r\n").as_bytes()).unwrap();
    let mut answer = String::new();
    refused.read_to_string(&mut answer).unwrap();
    assert!(answer.starts_with("HTTP/1.1 403"), "{answer}");
}

#[test]
fn no_key_is_printed() {
    let headers = vec![("authorization".to_string(), "Bearer secret-token-123".to_string())];
    assert_eq!(format!("{:?}", Headers(&headers)), "[\"authorization\"]");
    let mut watches = WatchTokens::default();
    let (code, _) = watches.start_pairing(NOW);
    assert!(!format!("{watches:?}").contains(&code));
    let mut pairing = Pairing::default();
    pairing.watches = watches;
    assert!(!format!("{pairing:?}").contains(&code));
}

/// Whether the other side ended the connection within the time.
fn ended(s: &mut TcpStream, within: Duration) -> bool {
    s.set_read_timeout(Some(within)).unwrap();
    let mut chunk = [0u8; 256];
    loop {
        match s.read(&mut chunk) {
            Ok(0) => return true,
            Ok(_) => {}
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(e) => return !matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut),
        }
    }
}

#[test]
fn a_removed_key_ends_its_streams_and_is_refused() {
    let (phone, other, watch, token) = ("kd_phone", "kd_other", "kw_wrist", "secret-token-123");
    let device = |name: &str, key: &str| Device { name: name.into(), hash: sha256(key.as_bytes()), ..Device::default() };
    let state = AuthState {
        token: Some(token.into()),
        hostname: "pc".into(),
        devices: vec![device("phone", phone), device("other", other)],
        watches: vec![Watch { name: "wrist".into(), hash: sha256(watch.as_bytes()), until: None }],
        ..AuthState::default()
    };
    let (tx, rx) = channel();
    let rig = rig(state, Limits::default(), Some(tx));
    let mut held = Vec::new();
    let mut open = |url: &str, key: &str| {
        let mut s = rig.connect();
        s.write_all(format!("GET {url} HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {key}\r\n\r\n").as_bytes()).unwrap();
        held.push(rx.recv_timeout(Duration::from_secs(5)).unwrap());
        s
    };
    let mut phones = open("/api/hold", phone);
    let mut others = open("/api/hold", other);
    let mut watches = open("/api/hold", watch);
    let mut shared = open("/api/hold", token);
    let mut none = open("/api/hold", "not-a-key");
    let (short, long) = (Duration::from_millis(100), Duration::from_secs(5));
    assert_eq!(rig.front.refresh(), 0);
    assert!(!ended(&mut phones, short));
    // The next request of the removed device closes its streams, with no call from anyone.
    rig.state.0.lock().unwrap().devices.remove(0);
    let gone = vec![("authorization".to_string(), format!("Bearer {phone}"))];
    assert_eq!(rig.ask("192.168.1.9", NOW, "GET", "/api/x", &gone).0, 401);
    assert!(ended(&mut phones, long));
    assert!(!ended(&mut others, short));
    // A scope that changed, a revoked watch and a new token, on the signal.
    {
        let mut state = rig.state.0.lock().unwrap();
        state.devices[0].scope = Some("mcp".into());
        state.watches.clear();
    }
    assert_eq!(rig.front.refresh(), 2);
    assert!(ended(&mut others, long) && ended(&mut watches, long));
    assert!(!ended(&mut shared, short));
    rig.state.0.lock().unwrap().token = Some("another-token-4567".into());
    assert_eq!(rig.front.refresh(), 1);
    assert!(ended(&mut shared, long));
    assert!(!ended(&mut none, short), "no key, nothing to remove");
}

/// pairing.jsonl: what the auth hook refused there is refused with the same words; every other step (pairing, redeeming,
/// a route's own refusal) reaches its route, or is turned away as not this computer. The recording does not list the keys
/// it made, so a step's key is known to the front unless the recording shows it refused as no key.
#[test]
fn pairing_recording_through_the_socket() {
    const NO_KEY: &str = "Remote access needs a valid token";
    const WATCH_ONLY: &str = "A watch key opens only the watch's approvals.";
    let rig = rig(AuthState::default(), Limits::default(), None);
    let (mut hook, mut through) = (0, 0);
    for (_, part) in golden::cases("pairing") {
        for step in list(&part, "steps") {
            let headers = pairs(step.get("headers"));
            let error = step.get("reply").map_or("", |r| text(r, "error"));
            let by_hook = error == NO_KEY || error == WATCH_ONLY;
            let key = headers.iter().find(|(k, _)| k == "authorization").and_then(|(_, v)| v.strip_prefix("Bearer "));
            let mut state = AuthState { token: Some("made-up-shared-token".into()), hostname: "made-up-pc".into(), ..AuthState::default() };
            if let Some(key) = key.filter(|_| error != NO_KEY) {
                let (name, hash) = ("made up".to_string(), sha256(key.as_bytes()));
                if key.starts_with("kw_") {
                    state.watches.push(Watch { name, hash, until: None });
                } else {
                    state.devices.push(Device { name, hash, ..Device::default() });
                }
            }
            *rig.state.0.lock().unwrap() = state;
            let from = Some(text(step, "from")).filter(|f| !f.is_empty()).unwrap_or("127.0.0.1");
            // The recording names a pairing's id by its order; the hook opens only the id's real shape.
            let url = text(step, "url").replace("/ID", "/00000000-0000-4000-8000-00000000000");
            let got = rig.ask(from, NOW, text(step, "method"), &url, &headers);
            if by_hook {
                assert_eq!((got.0, got.1.as_str()), (status_of(step), error), "{}", step.write());
                hook += 1;
            } else {
                assert!(got.0 == 200 || (got.0, got.1.as_str()) == (403, HERE_ONLY), "{got:?}: {}", step.write());
                through += 1;
            }
        }
    }
    assert!(hook > 5 && through > 30, "{hook} {through}");
}

#[test]
fn a_watchs_connection_ends_by_itself_when_its_key_expires() {
    let (watch, phone) = ("kw_wrist", "kd_phone");
    let state = AuthState {
        hostname: "pc".into(),
        devices: vec![Device { name: "phone".into(), hash: sha256(phone.as_bytes()), ..Device::default() }],
        watches: vec![Watch { name: "wrist".into(), hash: sha256(watch.as_bytes()), until: Some(NOW + 1_500) }],
        ..AuthState::default()
    };
    let (tx, rx) = channel();
    let rig = rig(state, Limits::default(), Some(tx));
    let mut held = Vec::new();
    let mut open = |key: &str| {
        let mut s = rig.connect();
        s.write_all(format!("GET /api/watch/approvals?hold HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {key}\r\n\r\n").as_bytes()).unwrap();
        held.push(rx.recv_timeout(Duration::from_secs(5)).unwrap());
        s
    };
    let mut watches = open(watch);
    let mut phones = open(phone);
    assert!(!ended(&mut watches, Duration::from_millis(200)));
    // Used again meanwhile: the end moves later.
    rig.state.0.lock().unwrap().watches[0].until = Some(NOW + 3_000);
    assert_eq!(rig.front.refresh(), 0);
    assert!(!ended(&mut watches, Duration::from_millis(1_800)));
    // No further request and no signal.
    assert!(ended(&mut watches, Duration::from_secs(8)));
    assert!(!ended(&mut phones, Duration::from_millis(100)));
}
