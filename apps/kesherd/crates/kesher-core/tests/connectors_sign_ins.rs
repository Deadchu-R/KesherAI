//! CX3.2: `POST /api/connectors/sign-ins`, asked over loopback as the app asks it, against a made-up sign-in service on
//! this computer. Made-up tokens only.

use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use kesher_core::api::Json;

const TOKEN: &str = "test-token-0123456789";
const ROUTE: &str = "/api/connectors/sign-ins";

fn encode(path: &Path) -> String {
    path.to_str().unwrap().bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

/// Whether the head and the body it names arrived: closing with bytes unread would reset the connection.
fn whole(request: &str) -> bool {
    let Some((head, body)) = request.split_once("\r\n\r\n") else { return false };
    let named = head.lines().filter_map(|l| l.split_once(':')).find(|(n, _)| n.eq_ignore_ascii_case("content-length"));
    body.len() >= named.and_then(|(_, v)| v.trim().parse().ok()).unwrap_or(0)
}

/// A token endpoint that rotates the refresh token, and counts what it was asked.
fn service() -> (String, Arc<AtomicUsize>) {
    service_answering(Duration::ZERO, r#""expires_in":3600,"#)
}

fn service_answering(after: Duration, expiry: &'static str) -> (String, Arc<AtomicUsize>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = format!("http://127.0.0.1:{}/token", listener.local_addr().unwrap().port());
    let asked = Arc::new(AtomicUsize::new(0));
    let count = Arc::clone(&asked);
    std::thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let mut read = Vec::new();
            let mut piece = [0; 2048];
            while !whole(&String::from_utf8_lossy(&read)) {
                match stream.read(&mut piece) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => read.extend_from_slice(&piece[..n]),
                }
            }
            count.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(after);
            let body = format!(r#"{{"access_token":"access-2","refresh_token":"refresh-2",{expiry}"token_type":"Bearer"}}"#);
            let _ = write!(stream, "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
        }
    });
    (at, asked)
}

struct Served {
    at: SocketAddr,
    app: PathBuf,
}

impl Drop for Served {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.app);
    }
}

fn served(name: &str) -> Served {
    let app = std::env::temp_dir().join(format!("kesherd-sign-ins-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&app);
    fs::create_dir_all(&app).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(app.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    Served { at, app }
}

impl Served {
    fn post(&self, target: &str, extra: &str, body: &str) -> (u16, String) {
        let mut s = TcpStream::connect(self.at).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(30))).unwrap();
        let head = format!("POST {target} HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\nx-kesher-data: {}\r\n{extra}Content-Length: {}\r\n\r\n", encode(&self.app), body.len());
        s.write_all(format!("{head}{body}").as_bytes()).unwrap();
        let mut out = String::new();
        let _ = s.read_to_string(&mut out);
        let (head, body) = out.split_once("\r\n\r\n").unwrap();
        (head.split(' ').nth(1).unwrap().parse().unwrap(), body.to_string())
    }

    fn ask(&self, body: &str) -> (u16, String) {
        self.post(ROUTE, "", body)
    }

    fn lock(&self, owner: &str) {
        assert_eq!(self.post("/api/connectors/owner", "", &format!(r#"{{"owner":"{owner}"}}"#)).0, 200);
    }
}

fn hand(endpoint: &str) -> String {
    hand_of(endpoint, "http://127.0.0.1:1/mcp")
}

fn hand_of(endpoint: &str, resource: &str) -> String {
    format!(r#"{{"op":"hand","signIns":{{"a":{{"accessToken":"access-1","refreshToken":"refresh-1","expiresAt":1,"tokenEndpoint":{},"clientId":"c","resource":{},"at":1}}}}}}"#, Json::text(endpoint).write(), Json::text(resource).write())
}

#[test]
fn nothing_is_taken_or_answered_without_the_lock_or_through_a_relay() {
    let s = served("lock");
    let (endpoint, asked) = service();
    for body in [hand(&endpoint), r#"{"op":"changes"}"#.into(), r#"{"op":"renew","id":"a"}"#.into(), r#"{"op":"sealed","id":"a","version":1}"#.into()] {
        assert_eq!(s.ask(&body), (503, r#"{"error":"left to the app"}"#.to_string()), "{body}");
    }
    s.lock("kesherd");
    for header in ["x-forwarded-for: 192.0.2.1\r\n", "Forwarded: for=192.0.2.1\r\n", "X-Real-IP: 192.0.2.1\r\n", "x-forwarded-host: a.example\r\n", "cf-connecting-ip: 192.0.2.1\r\n", "x-forwarded-proto: https\r\n", "tailscale-funnel-request: 1\r\n"] {
        assert_eq!(s.post(ROUTE, header, r#"{"op":"changes"}"#).0, 403, "{header}");
    }
    assert_eq!(s.ask(r#"{"op":"other"}"#).0, 400);
    assert_eq!(s.ask("not json").0, 400);
    assert_eq!(asked.load(Ordering::SeqCst), 0);
}

#[test]
fn a_server_elsewhere_cannot_make_a_renewal_ask_this_computer() {
    let s = served("reach");
    let (endpoint, asked) = service();
    s.lock("kesherd");
    assert_eq!(s.ask(&hand_of(&endpoint, "https://a.example/mcp")).0, 200);
    assert_eq!(s.ask(r#"{"op":"renew","id":"a"}"#), (200, r#"{"ok":true,"held":true,"renewed":false}"#.to_string()));
    assert_eq!(asked.load(Ordering::SeqCst), 0);
    s.ask(r#"{"op":"stop"}"#);
}

#[test]
fn hands_over_renews_once_gives_back_and_stop_empties() {
    let s = served("flow");
    let (endpoint, asked) = service();
    s.lock("kesherd");
    assert_eq!(s.ask(&hand(&endpoint)).0, 200);
    assert_eq!(s.ask(r#"{"op":"changes"}"#), (200, r#"{"ok":true,"changes":[]}"#.to_string()));

    let renewed = (200, r#"{"ok":true,"held":true,"renewed":true}"#.to_string());
    assert_eq!(s.ask(r#"{"op":"renew","id":"a","stale":"access-1"}"#), renewed);
    // The caller's token was already replaced: nothing is sent.
    assert_eq!(s.ask(r#"{"op":"renew","id":"a","stale":"access-1"}"#), renewed);
    assert_eq!(asked.load(Ordering::SeqCst), 1);
    assert_eq!(s.ask(r#"{"op":"renew","id":"b"}"#), (200, r#"{"ok":true,"held":false,"renewed":false}"#.to_string()));

    // The app's old copy does not undo the rotation.
    assert_eq!(s.ask(&hand(&endpoint)).0, 200);
    let (status, changes) = s.ask(r#"{"op":"changes"}"#);
    assert!(status == 200 && changes.contains(r#""refreshToken":"refresh-2""#), "{status} {changes}");

    // Stop works without the lock, and nothing is left when it is taken again.
    s.lock("app");
    assert_eq!(s.ask(r#"{"op":"stop"}"#).0, 200);
    s.lock("kesherd");
    assert_eq!(s.ask(r#"{"op":"changes"}"#), (200, r#"{"ok":true,"changes":[]}"#.to_string()));
    assert_eq!(s.ask(r#"{"op":"renew","id":"a"}"#), (200, r#"{"ok":true,"held":false,"renewed":false}"#.to_string()));
    assert_eq!(asked.load(Ordering::SeqCst), 1);
    assert!(fs::read_dir(&s.app).unwrap().flatten().all(|f| !fs::read_to_string(f.path()).unwrap_or_default().contains("refresh-")), "no token on disk");
}

#[test]
fn a_rotation_without_an_expiry_is_not_undone_by_the_apps_older_copy() {
    let s = served("no-expiry");
    let (endpoint, _) = service_answering(Duration::ZERO, "");
    s.lock("kesherd");
    assert_eq!(s.ask(&hand(&endpoint)).0, 200);
    assert_eq!(s.ask(r#"{"op":"renew","id":"a","stale":"access-1"}"#).0, 200);
    // The app hands over its copy with the spent token, which says it lasts longer than the new one.
    assert_eq!(s.ask(&hand(&endpoint)).0, 200);
    let (_, changes) = s.ask(r#"{"op":"changes"}"#);
    assert!(changes.contains(r#""refreshToken":"refresh-2""#) && changes.contains(r#""spent":["refresh-1"]"#), "{changes}");
    s.ask(r#"{"op":"stop"}"#);
}

#[test]
fn changes_wait_for_a_running_renewal_so_a_stop_after_them_loses_nothing() {
    let s = served("running");
    let (endpoint, asked) = service_answering(Duration::from_millis(700), r#""expires_in":3600,"#);
    s.lock("kesherd");
    assert_eq!(s.ask(&hand(&endpoint)).0, 200);
    std::thread::scope(|scope| {
        scope.spawn(|| s.ask(r#"{"op":"renew","id":"a","stale":"access-1"}"#));
        while asked.load(Ordering::SeqCst) == 0 {
            std::thread::sleep(Duration::from_millis(10));
        }
        let (status, changes) = s.ask(r#"{"op":"changes"}"#);
        assert!(status == 200 && changes.contains(r#""refreshToken":"refresh-2""#), "{status} {changes}");
    });
    s.ask(r#"{"op":"stop"}"#);
}
