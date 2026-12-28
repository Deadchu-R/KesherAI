//! End to end: the background mode (`--detach-dir`). The key comes from the owner-only file, kesherd says where it
//! listens, proves it holds the key, refuses a second copy, and ends when asked.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use kesher_core::detach::{proof, KEY, RECORD};

const TOKEN: &str = "test-token-0123456789abcdef";

struct Daemon(Child);

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

struct Folder(PathBuf);

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn folder(name: &str) -> Folder {
    let dir = std::env::temp_dir().join(format!("kesherd-detach-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(KEY), TOKEN).unwrap();
    #[cfg(unix)]
    {
        set_mode(&dir, 0o700);
        set_mode(&dir.join(KEY), 0o600);
    }
    Folder(dir)
}

#[cfg(unix)]
fn set_mode(path: &Path, mode: u32) {
    std::fs::set_permissions(path, std::os::unix::fs::PermissionsExt::from_mode(mode)).unwrap();
}

fn start(dir: &Path) -> (Daemon, SocketAddr) {
    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let child = Command::new(env!("CARGO_BIN_EXE_kesherd"))
        .args(["--port", &port.to_string(), "--build", "abcd", "--detach-dir"])
        .arg(dir)
        // The environment's token is not the background mode's.
        .env("KESHERD_TOKEN", "another-token-0123456789")
        .env_remove("KESHERD_DATA_DIR")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    (Daemon(child), SocketAddr::from(([127, 0, 0, 1], port)))
}

fn ask(addr: SocketAddr, head: &str) -> String {
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_secs(1)) else { return String::new() };
    let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = s.write_all(format!("{head}\r\n\r\n").as_bytes());
    let mut out = String::new();
    let _ = s.read_to_string(&mut out);
    out
}

fn until(mut done: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + Duration::from_secs(20);
    while Instant::now() < end {
        if done() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    false
}

#[test]
fn runs_from_its_key_file_proves_and_stops_when_asked() {
    let dir = folder("run");
    let (mut daemon, addr) = start(&dir.0);
    assert!(until(|| dir.0.join(RECORD).exists()), "no record");
    let record = std::fs::read_to_string(dir.0.join(RECORD)).unwrap();
    assert!(record.contains(&format!("\"port\":{}", addr.port())) && record.contains("\"build\":\"abcd\""), "{record}");
    assert!(!record.contains(TOKEN));
    let nonce = "nonce-nonce-nonce";
    let mut answer = String::new();
    assert!(until(|| {
        answer = ask(addr, &format!("GET /v1/detach/proof?nonce={nonce} HTTP/1.1"));
        answer.contains("200 OK")
    }));
    assert!(answer.contains(&proof(TOKEN, addr.port(), "abcd", nonce)) && !answer.contains(TOKEN), "{answer}");
    assert!(ask(addr, "GET /v1/health HTTP/1.1\r\nAuthorization: Bearer another-token-0123456789").starts_with("HTTP/1.1 401"));
    assert!(ask(addr, &format!("GET /v1/health HTTP/1.1\r\nAuthorization: Bearer {TOKEN}")).starts_with("HTTP/1.1 200"));

    let (mut second, _) = start(&dir.0);
    let mut code = None;
    assert!(until(|| {
        code = second.0.try_wait().unwrap();
        code.is_some()
    }));
    assert_eq!(code.and_then(|c| c.code()), Some(4), "a second copy must not start");

    assert!(ask(addr, "POST /v1/detach/stop?mode=now HTTP/1.1\r\nContent-Length: 0").starts_with("HTTP/1.1 401"));
    assert!(ask(addr, &format!("POST /v1/detach/stop?mode=drain HTTP/1.1\r\nContent-Length: 0\r\nAuthorization: Bearer {TOKEN}")).starts_with("HTTP/1.1 200"));
    assert!(until(|| daemon.0.try_wait().unwrap().is_some()), "did not end");
    assert!(!dir.0.join(RECORD).exists());
}

#[cfg(unix)]
#[test]
fn refuses_a_key_other_users_can_read() {
    let dir = folder("open");
    set_mode(&dir.0.join(KEY), 0o644);
    let (mut daemon, _) = start(&dir.0);
    let mut code = None;
    assert!(until(|| {
        code = daemon.0.try_wait().unwrap();
        code.is_some()
    }));
    assert_eq!(code.and_then(|c| c.code()), Some(2));
}
