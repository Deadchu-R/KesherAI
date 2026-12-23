//! End to end: `kesherd --supervise` restarts a child that fails, and `/v1/status` shows it, also after kesherd
//! itself was restarted with the same data directory.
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
        .env_remove("KESHERD_DATA_DIR")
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

#[test]
fn the_restart_count_outlives_kesherd_with_a_data_dir() {
    let exe = env!("CARGO_BIN_EXE_kesherd");
    let dir = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("state-{}", std::process::id()));
    let data = ["--data-dir", dir.to_str().unwrap()];
    let (daemon, addr) = start(&[&data[..], &["--supervise", exe, "--no-such-flag"]].concat());
    wait_for(addr, "\"restarts\":2,");
    drop(daemon); // Killed, not closed: the count must already be on disk.
    let (daemon, addr) = start(&data);
    let s = wait_for(addr, "\"launcher\":\"idle\"");
    assert!(!s.contains("\"restarts\":0,"), "{s}");
    drop(daemon);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_damaged_state_file_does_not_keep_kesherd_down() {
    let dir = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("damaged-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("kesherd.sqlite"), "not a database ".repeat(100)).unwrap();
    let (daemon, addr) = start(&["--data-dir", dir.to_str().unwrap()]);
    wait_for(addr, "\"restarts\":0,\"launcher\":\"idle\"");
    drop(daemon);
    let _ = std::fs::remove_dir_all(&dir);
}

const REPORT: &str = "KESHERD_TEST_TOKEN_REPORT";

/// Does nothing in a normal run: as the supervised program it writes whether it can see the service's token.
#[test]
fn helper_reports_the_token_it_sees() {
    if let Some(file) = std::env::var_os(REPORT) {
        let seen = if std::env::var_os("KESHERD_TOKEN").is_some() { "present" } else { "absent" };
        std::fs::write(file, seen).unwrap();
    }
}

#[test]
fn the_supervised_program_does_not_get_the_token() {
    let report = std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("token-{}", std::process::id()));
    let _ = std::fs::remove_file(&report);
    let me = std::env::current_exe().unwrap();
    let port = free_port();
    let child = Command::new(env!("CARGO_BIN_EXE_kesherd"))
        .args(["--port", &port.to_string(), "--supervise", me.to_str().unwrap(), "--exact", "helper_reports_the_token_it_sees"])
        .env("KESHERD_TOKEN", TOKEN)
        .env(REPORT, &report)
        .env_remove("KESHERD_DATA_DIR")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let _daemon = Daemon(child);
    let end = Instant::now() + Duration::from_secs(20);
    let mut seen = String::new();
    while seen.is_empty() && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(100));
        seen = std::fs::read_to_string(&report).unwrap_or_default();
    }
    let _ = std::fs::remove_file(&report);
    assert_eq!(seen, "absent");
}
