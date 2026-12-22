//! `/v1/pty` over loopback: off without the flag; with it, run, write, resize, kill, and nothing left running.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use kesher_core::{serve_with, ServiceStatus};

const TOKEN: &str = "test-token-0123456789";

fn start(status: ServiceStatus) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    thread::spawn(move || serve_with(listener, Arc::from(TOKEN), Duration::from_secs(60), Arc::new(status)));
    addr
}

fn encode(text: &str) -> String {
    text.bytes().map(|b| format!("%{b:02X}")).collect()
}

/// Sends the upgrade for `program` with `args`; returns the connection and the answer's head.
fn open(addr: SocketAddr, program: &str, args: &[&str], auth: &str) -> (TcpStream, String) {
    let mut query = format!("program={}&cwd={}", encode(program), encode(std::env::temp_dir().to_str().unwrap()));
    for a in args {
        query += &format!("&arg={}", encode(a));
    }
    let mut s = TcpStream::connect(addr).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
    let upgrade = "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==";
    s.write_all(format!("GET /v1/pty?{query} HTTP/1.1\r\n{auth}{upgrade}\r\n\r\n").as_bytes()).unwrap();
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        let mut b = [0u8];
        s.read_exact(&mut b).unwrap();
        head.push(b[0]);
    }
    (s, String::from_utf8(head).unwrap())
}

fn auth() -> String {
    format!("Authorization: Bearer {TOKEN}\r\n")
}

/// One client message (a zero mask leaves the payload readable).
fn send(s: &mut TcpStream, text: &str) {
    assert!(text.len() < 126);
    s.write_all(&[&[0x81, 0x80 | text.len() as u8, 0, 0, 0, 0], text.as_bytes()].concat()).unwrap();
}

/// The next server frame: its first byte and payload.
fn frame(s: &mut TcpStream) -> (u8, String) {
    let mut head = [0u8; 2];
    s.read_exact(&mut head).unwrap();
    let extra = match head[1] {
        126 => 2,
        127 => 8,
        _ => 0,
    };
    let mut long = vec![0u8; extra];
    s.read_exact(&mut long).unwrap();
    let len = if extra == 0 { usize::from(head[1]) } else { long.iter().fold(0, |n, b| n << 8 | usize::from(*b)) };
    let mut payload = vec![0u8; len];
    s.read_exact(&mut payload).unwrap();
    (head[0], String::from_utf8_lossy(&payload).into_owned())
}

/// Reads messages until what came holds `want`, answering the cursor question a Windows pseudo console asks first.
fn until(s: &mut TcpStream, want: &str) -> String {
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut seen = String::new();
    while !seen.contains(want) {
        assert!(Instant::now() < deadline, "no {want:?} in {seen:?}");
        let (first, message) = frame(s);
        assert_eq!(first, 0x81, "{seen}");
        if message.contains("\\u001b[6n") {
            send(s, "i\u{1b}[1;1R");
        }
        // The terminal's output without the JSON around it, so that a word cut between two messages is found.
        match message.strip_prefix("{\"event\":\"output\",\"data\":{\"text\":\"").and_then(|m| m.strip_suffix("\"}}")) {
            Some(text) => seen += text,
            None => seen += &message,
        }
    }
    seen
}

#[test]
fn off_without_the_flag_and_behind_the_token() {
    let addr = start(ServiceStatus::default());
    assert!(open(addr, "sh", &[], &auth()).1.starts_with("HTTP/1.1 403"));
    let addr = start(ServiceStatus::default().allow_pty());
    assert!(open(addr, "sh", &[], "").1.starts_with("HTTP/1.1 401"));
    assert!(open(addr, "sh", &[], &format!("{}Origin: http://127.0.0.1\r\n", auth())).1.starts_with("HTTP/1.1 403"));
    assert!(open(addr, "no-such-program-here", &[], &auth()).1.starts_with("HTTP/1.1 400"));
}

#[test]
fn runs_writes_resizes_and_reports_the_exit() {
    let addr = start(ServiceStatus::default().allow_pty());
    let shell = if cfg!(windows) { "cmd.exe" } else { "sh" };
    let (mut s, head) = open(addr, shell, &[], &auth());
    assert!(head.starts_with("HTTP/1.1 101 "), "{head}");
    until(&mut s, "\"event\":\"started\"");
    send(&mut s, "r120x40");
    // The answer is not the typed text: the terminal echoes what is typed.
    if cfg!(windows) {
        send(&mut s, "iset /a 6*7111\r");
        until(&mut s, "42666");
    } else {
        send(&mut s, "iecho $((6*7111)) t=$KESHERD_TOKEN. $(stty size).\r");
        until(&mut s, "42666 t=. 40 120.");
    }
    send(&mut s, "iexit 3\r");
    until(&mut s, "{\"event\":\"exit\",\"data\":{\"code\":3}}");
    assert_eq!(frame(&mut s).0, 0x88);
}

#[test]
fn kill_ends_it_and_sessions_are_limited() {
    let addr = start(ServiceStatus::default().allow_pty());
    let (shell, args): (&str, &[&str]) = if cfg!(windows) { ("cmd.exe", &[]) } else { ("sleep", &["60"]) };
    let mut sessions: Vec<TcpStream> = (0..4)
        .map(|_| {
            let (s, head) = open(addr, shell, args, &auth());
            assert!(head.starts_with("HTTP/1.1 101 "), "{head}");
            s
        })
        .collect();
    assert!(open(addr, shell, args, &auth()).1.starts_with("HTTP/1.1 503"));
    send(&mut sessions[0], "k");
    until(&mut sessions[0], "\"event\":\"exit\"");
}

/// Whether a process is running (a zombie is not).
#[cfg(target_os = "linux")]
fn running(pid: &str) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|s| !s.rsplit(')').next().unwrap().trim_start().starts_with('Z'))
}

/// Starts a shell with a background job that ignores the hang-up, and returns the connection and the job's pid.
#[cfg(target_os = "linux")]
fn with_a_stubborn_job(addr: SocketAddr) -> (TcpStream, String) {
    // `set -m`: the job gets a process group of its own, as in an interactive shell.
    let script = "set -m; (trap '' HUP; exec sleep 60) & echo job=$!.; read x";
    let (mut s, _) = open(addr, "sh", &["-c", script], &auth());
    let out = until(&mut s, ".\\u000d\\u000a");
    let pid = out.split("job=").nth(1).unwrap().split('.').next().unwrap().to_string();
    assert!(running(&pid), "{out}");
    (s, pid)
}

#[cfg(target_os = "linux")]
fn gone(pid: &str) -> bool {
    let deadline = Instant::now() + Duration::from_secs(5);
    while running(pid) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(20));
    }
    !running(pid)
}

#[cfg(target_os = "linux")]
#[test]
fn leaves_no_orphan_when_the_program_ends_or_the_client_leaves() {
    let addr = start(ServiceStatus::default().allow_pty());
    let (mut s, pid) = with_a_stubborn_job(addr);
    send(&mut s, "i\r");
    until(&mut s, "\"event\":\"exit\"");
    assert!(gone(&pid), "left after the program ended");
    let (s, pid) = with_a_stubborn_job(addr);
    drop(s);
    assert!(gone(&pid), "left after the client went away");
}
