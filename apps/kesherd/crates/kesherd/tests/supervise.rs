//! End to end: `kesherd --supervise` restarts a child that fails, and `/v1/status` shows it.
//! The child is kesherd itself with an unknown flag: it exits with code 2 at once, on every system.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const TOKEN: &str = "test-token-0123456789abcdef";

struct Daemon(Child);

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

fn status(addr: SocketAddr) -> Option<String> {
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_secs(1)).ok()?;
    s.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
    s.write_all(format!("GET /v1/status HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\n\r\n").as_bytes()).ok()?;
    let mut out = String::new();
    let _ = s.read_to_string(&mut out);
    out.contains("200 OK").then_some(out)
}

fn start(extra: &[&str]) -> (Daemon, SocketAddr) {
    let port = free_port();
    let exe = env!("CARGO_BIN_EXE_kesherd");
    let child = Command::new(exe)
        .args(["--port", &port.to_string()])
        .args(extra)
        .env("KESHERD_TOKEN", TOKEN)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    (Daemon(child), SocketAddr::from(([127, 0, 0, 1], port)))
}

fn wait_for(addr: SocketAddr, want: &str) -> String {
    let end = Instant::now() + Duration::from_secs(20);
    let mut last = String::new();
    while Instant::now() < end {
        if let Some(s) = status(addr) {
            if s.contains(want) {
                return s;
            }
            last = s;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    panic!("never saw {want}; last status: {last}");
}

#[test]
fn a_failing_child_is_restarted_and_status_shows_it() {
    let exe = env!("CARGO_BIN_EXE_kesherd");
    let (_daemon, addr) = start(&["--supervise", exe, "--no-such-flag"]);
    // The first crash is counted as a restart straight away; the backoff after it is one second.
    let s = wait_for(addr, "\"restarts\":1,");
    assert!(s.contains("\"launcher\":\"backing-off\"") || s.contains("\"launcher\":\"running\""), "{s}");
    wait_for(addr, "\"restarts\":2,");
}

#[test]
fn without_supervise_the_launcher_stays_idle() {
    let (_daemon, addr) = start(&[]);
    wait_for(addr, "\"restarts\":0,\"launcher\":\"idle\"");
}
