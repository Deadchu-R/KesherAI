//! GE5.1: who may become an editor's socket, over loopback with a made-up editor.

use std::io::{Read, Write};
use std::net::{IpAddr, TcpListener, TcpStream};
use std::time::Duration;

use kesher_core::protocol::{parse_request, Request};
use kesher_games::editor_link::{EditorLink, Note};
use kesher_games::editor_upgrade::{check, take, Socket};

const TOKEN: &str = "made-up-editor-token";
const UPGRADE: &str = "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==";

fn head(path: &str, headers: &str) -> Request {
    parse_request(format!("GET {path} HTTP/1.1\r\n{headers}{UPGRADE}").as_bytes()).unwrap()
}

fn status(socket: Socket, headers: &str) -> u16 {
    let here: IpAddr = "127.0.0.1".parse().unwrap();
    check(socket, &head(socket.path(), headers), here, "my-pc").map_or_else(|e| e.0, |_| 101)
}

#[test]
fn only_an_editor_on_this_computer_is_let_in() {
    let host = "Host: 127.0.0.1:7420\r\n";
    for good in ["", host, "Host: localhost\r\n", "Host: [::1]:7420\r\n", "Host: My-PC.local:7420\r\n", "Host: 127.0.0.1:7420\r\nOrigin: http://127.0.0.1:7420\r\n"] {
        assert_eq!((status(Socket::Godot, good), status(Socket::Unreal, good)), (101, 101), "{good}");
    }
    for bad in [
        "Host: example.com\r\n",
        "Host: localhost.example.com\r\n",
        "X-Forwarded-For: 192.0.2.1\r\n",
        "Cf-Connecting-Ip: 192.0.2.1\r\n",
        "Host: 127.0.0.1:7420\r\nOrigin: https://example.com\r\n",
        "Origin: null\r\n",
        "Origin: capacitor://localhost\r\n",
        "Sec-Fetch-Site: cross-site\r\n",
    ] {
        assert!(status(Socket::Godot, bad) >= 400 && status(Socket::Unreal, bad) >= 400, "{bad}");
    }
    // A header that could be read two ways never becomes a request.
    assert!(parse_request(format!("GET /api/godot/ws HTTP/1.1\r\nHost: 127.0.0.1\r\nHost: example.com\r\n{UPGRADE}").as_bytes()).is_err());
    // Unreal's library sends a loopback address as its Origin; Godot's does not get that allowance.
    for origin in ["127.0.0.1", "ws://127.0.0.1:7420", "http://localhost:3000"] {
        let headers = format!("Host: 127.0.0.1:7420\r\nOrigin: {origin}\r\n");
        assert_eq!((status(Socket::Unreal, &headers), status(Socket::Godot, &headers)), (101, 403), "{origin}");
    }
    assert_eq!(status(Socket::Unreal, "Origin: http://127.0.0.1.example.com\r\n"), 403);
}

#[test]
fn a_far_peer_and_another_path_are_refused() {
    let far: IpAddr = "192.0.2.7".parse().unwrap();
    assert_eq!(check(Socket::Godot, &head(Socket::Godot.path(), ""), far, "").map_err(|e| e.0), Err(403));
    let here: IpAddr = "::ffff:127.0.0.1".parse().unwrap();
    assert!(check(Socket::Godot, &head(Socket::Godot.path(), ""), here, "").is_ok());
    for path in ["/api/unreal/ws", "/api/godot/ws/", "/api/godot/%77s"] {
        assert_eq!(check(Socket::Godot, &head(path, ""), here, "").map_err(|e| e.0), Err(404), "{path}");
    }
}

fn pair() -> (TcpStream, TcpStream) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let editor = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    editor.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    (editor, listener.accept().unwrap().0)
}

#[test]
fn an_accepted_editor_is_linked_and_a_refused_one_is_not() {
    let link = EditorLink::new("Godot editor", &["hello"]);
    let (mut editor, server) = pair();
    let refused = take(Socket::Godot, &head(Socket::Godot.path(), "Origin: https://example.com\r\n"), server, &[], &link, "", TOKEN);
    assert!(refused.is_err() && link.next_note().is_none());
    let mut answer = String::new();
    editor.read_to_string(&mut answer).unwrap();
    assert!(answer.starts_with("HTTP/1.1 403"), "{answer}");

    let (mut editor, server) = pair();
    let generation = take(Socket::Godot, &head(Socket::Godot.path(), &format!("x-kesher-editor: {TOKEN}\r\n")), server, &[], &link, "", TOKEN).unwrap();
    let mut answer = [0; 12];
    editor.read_exact(&mut answer).unwrap();
    assert_eq!(&answer, b"HTTP/1.1 101");
    assert_eq!(link.next_note(), Some(Note::Attached(generation)));
    // A masked text frame, as a client sends it (mask of zeros).
    let text = br#"{"event":"hello"}"#;
    let mut frame = vec![0x81, 0x80 | text.len() as u8, 0, 0, 0, 0];
    frame.extend_from_slice(text);
    editor.write_all(&frame).unwrap();
    assert!(link.wait_note(Duration::from_secs(5)));
    assert_eq!(link.next_note(), Some(Note::Message(generation, String::from_utf8_lossy(text).into_owned())));
}
