//! GE5.1: the editors' sockets on a running server: only while the `games.owner` lock is held, and with the editors'
//! token. Over loopback, with a made-up editor and a made-up app folder.

use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use kesher_core::{serve_with, ServiceStatus};
use kesher_games::KesherGames;

const TOKEN: &str = "test-token-0123456789";
const UPGRADE: &str = "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n";

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn server(app: &Path) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let status = Arc::new(ServiceStatus::default().app_dir(app.to_path_buf()).games(Arc::new(KesherGames)));
    thread::spawn(move || serve_with(listener, Arc::from(TOKEN), Duration::from_secs(60), status));
    addr
}

fn open(addr: SocketAddr, request: &str) -> TcpStream {
    let mut s = TcpStream::connect(addr).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    s.write_all(request.as_bytes()).unwrap();
    s
}

/// The head of the answer, read to its blank line.
fn head(s: &mut TcpStream) -> String {
    let (mut out, mut byte) = (Vec::new(), [0]);
    while !out.ends_with(b"\r\n\r\n") && matches!(s.read(&mut byte), Ok(1)) {
        out.push(byte[0]);
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn code(answer: &str) -> u16 {
    answer.split(' ').nth(1).and_then(|c| c.parse().ok()).unwrap_or(0)
}

fn call(addr: SocketAddr, data: &Path, line: &str, body: &str) -> (u16, String) {
    let path: String = data.to_string_lossy().bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect();
    let length = if body.is_empty() { String::new() } else { format!("Content-Length: {}\r\n", body.len()) };
    let mut s = open(addr, &format!("{line} HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\nx-kesher-data: {path}\r\n{length}\r\n{body}"));
    let mut out = String::new();
    let _ = s.read_to_string(&mut out);
    (code(&out), out)
}

fn upgrade(addr: SocketAddr, path: &str, headers: &str) -> (u16, TcpStream) {
    let mut s = open(addr, &format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n{headers}{UPGRADE}\r\n"));
    let status = code(&head(&mut s));
    (status, s)
}

/// A masked text frame, as a client sends it (a zero mask).
fn say(s: &mut TcpStream, text: &str) {
    let mut frame = vec![0x81, 0x80 | 126];
    frame.extend_from_slice(&u16::try_from(text.len()).unwrap().to_be_bytes());
    frame.extend_from_slice(&[0; 4]);
    frame.extend_from_slice(text.as_bytes());
    s.write_all(&frame).unwrap();
}

/// The next frame from the server: its opcode and text.
fn hear(s: &mut TcpStream) -> (u8, String) {
    let mut two = [0; 2];
    if s.read_exact(&mut two).is_err() {
        return (8, String::new());
    }
    let len = if two[1] & 0x7f == 126 {
        let mut long = [0; 2];
        s.read_exact(&mut long).unwrap();
        usize::from(u16::from_be_bytes(long))
    } else {
        usize::from(two[1] & 0x7f)
    };
    let mut payload = vec![0; len];
    s.read_exact(&mut payload).unwrap();
    (two[0] & 0x0f, String::from_utf8_lossy(&payload).into_owned())
}

fn until(what: &str, mut check: impl FnMut() -> bool) {
    for _ in 0..200 {
        if check() {
            return;
        }
        thread::sleep(Duration::from_millis(25));
    }
    panic!("timed out: {what}");
}

// One test: the editor links are the process's own.
#[test]
fn an_editor_connects_only_to_the_owner_and_with_the_token() {
    let s = Scratch(std::env::temp_dir().join(format!("kesher-editor-sockets-{}", std::process::id())));
    let app = s.0.join("app");
    fs::create_dir_all(&app).unwrap();
    let addr = server(&app);
    let token_file = app.join("editor.token");

    // Without the lock the paths are as any other, whatever the editor sends.
    for path in ["/api/godot/ws", "/api/unreal/ws"] {
        assert_eq!(upgrade(addr, path, "x-kesher-editor: guess\r\n").0, 401, "{path}");
    }
    assert_eq!(call(addr, &app, "GET /api/godot", "").0, 503);
    assert!(!token_file.exists());

    assert_eq!(call(addr, &app, "POST /api/games/owner", r#"{"owner":"kesherd"}"#).0, 200);
    let token = fs::read_to_string(&token_file).unwrap();
    assert!(token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&token_file).unwrap().permissions().mode() & 0o777, 0o600);
    }
    let auth = format!("x-kesher-editor: {token}\r\n");

    for path in ["/api/godot/ws", "/api/unreal/ws"] {
        for refused in [String::new(), "x-kesher-editor: \r\n".to_string(), format!("x-kesher-editor: {}\r\n", "0".repeat(64)), format!("Authorization: Bearer {TOKEN}\r\n")] {
            assert_eq!(upgrade(addr, path, &refused).0, 401, "{path} {refused}");
        }
        // The token does not open the door to a tunnel or another website.
        for refused in ["X-Forwarded-For: 192.0.2.1\r\n", "Origin: https://example.com\r\n"] {
            assert_eq!(upgrade(addr, path, &format!("{auth}{refused}")).0, 403, "{path} {refused}");
        }
    }
    // The token is not a key to anything else.
    assert_eq!(upgrade(addr, "/api/games/owner", &auth).0, 401);

    assert_eq!(upgrade(addr, "/api/godot/ws", &format!("{auth}{auth}")).0, 400, "a token given twice");

    let (status, mut editor) = upgrade(addr, "/api/godot/ws", &auth);
    assert_eq!(status, 101);
    say(&mut editor, r#"{"event":"hello","project":"Made up","engine":"4.3","bridge":"0.1.4","projectFile":"","pid":1,"csharp":false}"#);
    until("hello", || call(addr, &app, "GET /api/godot", "").1.contains(r#""connected":true"#));

    let playing = {
        let app = app.clone();
        thread::spawn(move || call(addr, &app, "POST /api/godot/play", r#"{"action":"stop"}"#))
    };
    let (_, command) = hear(&mut editor);
    assert!(command.contains(r#""cmd":"stop""#), "{command}");
    let id = command.split(r#""id":""#).nth(1).and_then(|rest| rest.split('"').next()).unwrap();
    say(&mut editor, &format!(r#"{{"id":"{id}","ok":true,"result":true}}"#));
    let (status, body) = playing.join().unwrap();
    assert!(status == 200 && body.ends_with(r#"{"ok":true}"#), "{body}");

    // A request that waits for the editor does not hold up the others.
    let waiting = {
        let app = app.clone();
        thread::spawn(move || call(addr, &app, "GET /api/godot/tree", ""))
    };
    let (_, command) = hear(&mut editor);
    let id = command.split(r#""id":""#).nth(1).and_then(|rest| rest.split('"').next()).unwrap();
    assert!(call(addr, &app, "GET /api/godot", "").1.contains(r#""connected":true"#));
    say(&mut editor, &format!(r#"{{"id":"{id}","ok":true,"result":{{"scene":null}}}}"#));
    assert_eq!(waiting.join().unwrap().0, 200);

    // Giving the lock back disconnects the editor and closes the paths again.
    assert_eq!(call(addr, &app, "POST /api/games/owner", r#"{"owner":"app"}"#).0, 200);
    assert_eq!(hear(&mut editor).0, 8);
    assert_eq!(upgrade(addr, "/api/godot/ws", &auth).0, 401);
    assert_eq!(call(addr, &app, "GET /api/godot", "").0, 503);
    assert!(!token_file.exists(), "no token for the addons to send while the app has the group");

    // A new take has a new token, and the earlier one is refused; asking again while holding keeps it.
    assert_eq!(call(addr, &app, "POST /api/games/owner", r#"{"owner":"kesherd"}"#).0, 200);
    let second = fs::read_to_string(&token_file).unwrap();
    assert_ne!(second, token);
    assert_eq!(upgrade(addr, "/api/godot/ws", &auth).0, 401);
    assert_eq!(call(addr, &app, "POST /api/games/owner", r#"{"owner":"kesherd"}"#).0, 200);
    assert_eq!(fs::read_to_string(&token_file).unwrap(), second);

    // A token left by a kesherd that ended while holding the lock is replaced too, and a link is not followed.
    assert_eq!(call(addr, &app, "POST /api/games/owner", r#"{"owner":"app"}"#).0, 200);
    fs::write(&token_file, &token).unwrap();
    assert_eq!(call(addr, &app, "POST /api/games/owner", r#"{"owner":"kesherd"}"#).0, 200);
    assert_ne!(fs::read_to_string(&token_file).unwrap(), token);
    #[cfg(unix)]
    {
        assert_eq!(call(addr, &app, "POST /api/games/owner", r#"{"owner":"app"}"#).0, 200);
        let elsewhere = s.0.join("elsewhere");
        fs::write(&elsewhere, &token).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &token_file).unwrap();
        assert_eq!(call(addr, &app, "POST /api/games/owner", r#"{"owner":"kesherd"}"#).0, 503);
        assert_eq!(fs::read_to_string(&elsewhere).unwrap(), token);
        fs::remove_file(&token_file).unwrap();
        assert_eq!(call(addr, &app, "POST /api/games/owner", r#"{"owner":"kesherd"}"#).0, 200);
    }

    // A folder under the token's name: the group is not taken.
    assert_eq!(call(addr, &app, "POST /api/games/owner", r#"{"owner":"app"}"#).0, 200);
    fs::create_dir(&token_file).unwrap();
    assert_eq!(call(addr, &app, "POST /api/games/owner", r#"{"owner":"kesherd"}"#).0, 503);
    assert!(call(addr, &app, "GET /api/games/owner", "").1.contains(r#""owner":"app""#));
}
