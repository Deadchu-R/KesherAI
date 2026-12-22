//! A kesherd told to stop (`SIGTERM`, as the app sends) leaves nothing its terminals started.
#![cfg(target_os = "linux")]

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

const TOKEN: &str = "test-token-0123456789";

fn running(pid: &str) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|s| !s.rsplit(')').next().unwrap().trim_start().starts_with('Z'))
}

#[test]
fn a_stopped_kesherd_kills_its_terminals() {
    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let mut kesherd = Command::new(env!("CARGO_BIN_EXE_kesherd"))
        .args(["--port", &port.to_string(), "--allow-pty"])
        .env("KESHERD_TOKEN", TOKEN)
        .env_remove("KESHERD_DATA_DIR")
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut s = loop {
        match TcpStream::connect(("127.0.0.1", port)) {
            Ok(s) => break s,
            Err(e) => assert!(Instant::now() < deadline, "{e}"),
        }
        thread::sleep(Duration::from_millis(20));
    };
    s.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
    // A shell that ignores the hang-up, so only a kill ends it: sh -c "trap '' HUP; echo job=$$.; exec sleep 60".
    let script = "trap%20%27%27%20HUP%3B%20echo%20job%3D%24%24.%3B%20exec%20sleep%2060";
    let upgrade = "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==";
    let head = format!("GET /v1/pty?program=sh&arg=-c&arg={script}&cwd=%2F HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\n{upgrade}\r\n\r\n");
    s.write_all(head.as_bytes()).unwrap();
    let mut seen = Vec::new();
    let pid = loop {
        let mut chunk = [0u8; 256];
        let n = s.read(&mut chunk).unwrap();
        assert!(n > 0, "closed: {}", String::from_utf8_lossy(&seen));
        seen.extend_from_slice(&chunk[..n]);
        let text = String::from_utf8_lossy(&seen);
        if let Some((pid, _)) = text.split_once("job=").and_then(|(_, rest)| rest.split_once('.')) {
            break pid.to_string();
        }
    };
    assert!(running(&pid));
    assert!(Command::new("kill").args(["-TERM", &kesherd.id().to_string()]).status().unwrap().success());
    kesherd.wait().unwrap();
    while running(&pid) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(20));
    }
    assert!(!running(&pid), "left after kesherd stopped");
}
