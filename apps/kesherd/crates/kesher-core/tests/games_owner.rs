//! `/api/games/owner` through a real loopback server (GE5.1, switch a): the `games.owner` lock, and what is refused.
//! The editors' sockets are as any other path here, where the server has no game tools.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use kesher_core::{serve_with, ServiceStatus};

const TOKEN: &str = "test-token-0123456789";

/// A made-up app data folder, removed at the end.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!("kesherd-games-owner-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("app")).unwrap();
        fs::create_dir_all(dir.join("other")).unwrap();
        Scratch(dir)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn server(app: &Path) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let status = Arc::new(ServiceStatus::default().app_dir(app.to_path_buf()));
    thread::spawn(move || serve_with(listener, Arc::from(TOKEN), Duration::from_secs(60), status));
    addr
}

fn encode(path: &Path) -> String {
    path.to_string_lossy().bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

/// The status line's code and the whole answer.
fn send(addr: SocketAddr, line: &str, headers: &str, body: &str) -> (u16, String) {
    let mut s = TcpStream::connect(addr).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let length = if body.is_empty() { String::new() } else { format!("Content-Length: {}\r\n", body.len()) };
    s.write_all(format!("{line} HTTP/1.1\r\n{headers}{length}\r\n{body}").as_bytes()).unwrap();
    let mut out = String::new();
    let _ = s.read_to_string(&mut out);
    (out.split(' ').nth(1).and_then(|c| c.parse().ok()).unwrap_or(0), out)
}

fn signed(data: &Path) -> String {
    format!("Authorization: Bearer {TOKEN}\r\nx-kesher-data: {}\r\n", encode(data))
}

fn ask(addr: SocketAddr, data: &Path, owner: &str) -> (u16, String) {
    send(addr, "POST /api/games/owner", &signed(data), &format!("{{\"owner\":\"{owner}\"}}"))
}

/// Whether someone else could take the lock now.
fn free(app: &Path) -> bool {
    File::options().write(true).open(app.join("games.owner.lock")).unwrap().try_lock().is_ok()
}

#[test]
fn kesherd_takes_and_gives_back_the_lock() {
    let s = Scratch::new("take");
    let app = s.0.join("app");
    let addr = server(&app);
    let read = || send(addr, "GET /api/games/owner", &signed(&app), "");
    let closed = r#""closed":["/api/godot/connect","/api/unreal","/api/unity","/api/games"]"#;
    let (code, out) = read();
    assert!(code == 200 && out.ends_with(&format!(r#"{{"owner":"app",{closed}}}"#)), "{out}");
    assert!(!app.join("games.owner.lock").exists(), "reading makes nothing");
    for _ in 0..2 {
        let (code, out) = ask(addr, &app, "kesherd");
        assert!(code == 200 && out.contains(r#""owner":"kesherd""#), "{out}");
    }
    assert!(!free(&app));
    assert!(read().1.contains(r#""owner":"kesherd""#));
    let (code, out) = ask(addr, &app, "app");
    assert!(code == 200 && out.contains(r#""owner":"app""#), "{out}");
    assert!(free(&app) && app.join("games.owner.lock").is_file());
}

#[test]
fn a_lock_held_elsewhere_is_not_taken() {
    let s = Scratch::new("held");
    let app = s.0.join("app");
    let addr = server(&app);
    let other = File::create(app.join("games.owner.lock")).unwrap();
    other.try_lock().unwrap();
    assert_eq!(ask(addr, &app, "kesherd").0, 409);
    assert!(send(addr, "GET /api/games/owner", &signed(&app), "").1.contains(r#""owner":"app""#));
    drop(other);
    assert_eq!(ask(addr, &app, "kesherd").0, 200);
}

#[test]
fn no_sign_in_another_site_or_another_folder_takes_nothing() {
    let s = Scratch::new("refused");
    let (app, other) = (s.0.join("app"), s.0.join("other"));
    let addr = server(&app);
    let body = r#"{"owner":"kesherd"}"#;
    let data = format!("x-kesher-data: {}\r\n", encode(&app));
    for (headers, want) in [
        (data.clone(), 401),
        (format!("{data}Authorization: Bearer wrong-token-0123456789\r\n"), 401),
        (format!("{}Origin: http://example.test\r\n", signed(&app)), 403),
        (signed(&other), 503),
        (signed(&app.join("..").join("other")), 503),
        (format!("Authorization: Bearer {TOKEN}\r\n"), 503),
    ] {
        let (code, out) = send(addr, "POST /api/games/owner", &headers, body);
        assert_eq!(code, want, "{headers}{out}");
    }
    for bad in ["", "{}", r#"{"owner":"phone"}"#, "not json"] {
        assert_eq!(send(addr, "POST /api/games/owner", &signed(&app), bad).0, 400, "{bad}");
    }
    assert!(!app.join("games.owner.lock").exists() && !other.join("games.owner.lock").exists());
}

#[cfg(unix)]
#[test]
fn a_link_in_the_locks_place_is_not_followed() {
    let s = Scratch::new("link");
    let app = s.0.join("app");
    let addr = server(&app);
    let outside = s.0.join("other").join("made-by-a-link");
    std::os::unix::fs::symlink(&outside, app.join("games.owner.lock")).unwrap();
    assert_eq!(ask(addr, &app, "kesherd").0, 503);
    assert!(!outside.exists());
}

/// Without the game tools (`games_editor_sockets.rs` runs with them and the lock), the editors' paths are as any other.
#[test]
fn the_editor_sockets_stay_closed() {
    let s = Scratch::new("sockets");
    let addr = server(&s.0.join("app"));
    let upgrade = "Host: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n";
    for path in ["/api/godot/ws", "/api/unreal/ws"] {
        assert_eq!(send(addr, &format!("GET {path}"), upgrade, "").0, 401, "{path}");
        assert_eq!(send(addr, &format!("GET {path}"), &format!("{upgrade}Authorization: Bearer {TOKEN}\r\n"), "").0, 404, "{path}");
    }
}

/// Review: the folder spelled through a link is the same folder, with the same lock.
#[cfg(unix)]
#[test]
fn another_spelling_of_the_folder_sees_the_same_lock() {
    let s = Scratch::new("spelling");
    let (app, linked) = (s.0.join("app"), s.0.join("linked"));
    std::os::unix::fs::symlink(&app, &linked).unwrap();
    let addr = server(&app);
    assert_eq!(ask(addr, &app, "kesherd").0, 200);
    assert!(send(addr, "GET /api/games/owner", &signed(&linked), "").1.contains(r#""owner":"kesherd""#));
    assert_eq!(ask(addr, &linked, "kesherd").0, 200);
    assert_eq!(ask(addr, &linked, "app").0, 200);
    assert!(free(&app));
}
