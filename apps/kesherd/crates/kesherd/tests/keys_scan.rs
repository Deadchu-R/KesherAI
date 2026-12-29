//! KEY-01: after a run of the built kesherd that was handed keys, neither its data folder nor its output holds one.

use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const TOKEN: &str = "test-token-0123456789";
const KEY: &str = "made-up-key-that-must-not-be-found";

/// The status line and body of one POST, once the server listens.
fn post(at: SocketAddr, body: &str) -> String {
    let end = Instant::now() + Duration::from_secs(20);
    let mut s = loop {
        match TcpStream::connect(at) {
            Ok(s) => break s,
            Err(e) => assert!(Instant::now() < end, "kesherd did not start: {e}"),
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    s.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
    write!(s, "POST /v1/task-engine HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\nContent-Length: {}\r\n\r\n{body}", body.len()).unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).unwrap();
    out
}

fn files(dir: &Path) -> Vec<PathBuf> {
    fs::read_dir(dir).unwrap().flat_map(|e| {
        let path = e.unwrap().path();
        if path.is_dir() { files(&path) } else { vec![path] }
    }).collect()
}

#[test]
fn no_key_reaches_the_disk_or_the_output() {
    let top = Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("keys-{}", std::process::id()));
    // The app's folder is the one above; both are scanned.
    let data = top.join("kesherd");
    fs::create_dir_all(&data).unwrap();
    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let out = |name: &str| Stdio::from(fs::File::create(top.join(name)).unwrap());
    let mut child = Command::new(env!("CARGO_BIN_EXE_kesherd"))
        .args(["--port", &port.to_string(), "--task-engine", "--data-dir", data.to_str().unwrap()])
        .env("KESHERD_TOKEN", TOKEN)
        .stdout(out("stdout"))
        .stderr(out("stderr"))
        .spawn()
        .unwrap();
    let at = SocketAddr::from(([127, 0, 0, 1], port));
    let handed = format!(r#"{{"hello":true,"keys":[{{"id":"c1","type":"openai-compatible","key":"{KEY}"}}]}}"#);
    let broken = format!(r#"{{"keys":[{{"key":"{KEY}""#);
    let answers = [post(at, &handed), post(at, &broken), post(at, r#"{"bye":true}"#)];
    let _ = child.kill();
    let _ = child.wait();

    assert!(answers[0].starts_with("HTTP/1.1 200"), "{}", answers[0]);
    assert!(answers[1].starts_with("HTTP/1.1 400"), "{}", answers[1]);
    assert!(answers.iter().all(|a| !a.contains(KEY)), "an answer holds the key");
    for file in files(&top) {
        let bytes = fs::read(&file).unwrap_or_default();
        assert!(!bytes.windows(KEY.len()).any(|w| w == KEY.as_bytes()), "the key is in {}", file.display());
    }
    let _ = fs::remove_dir_all(&top);
}
