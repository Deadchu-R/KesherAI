//! The terminal page's routes (MC4.2) through the real server, up to the settings' switch: who is refused, and which file
//! `/api/ides/open` may name. The switch stays off, so no program is ever started. An answer of 501 means the request
//! passed the token and the guard; 503 that the guard declined it.

use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use kesher_core::server::{serve_with, ServiceStatus};

const TOKEN: &str = "test-token-0123456789";

fn encode(text: &str) -> String {
    text.bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

/// The status of one request.
fn status(addr: std::net::SocketAddr, request: &str) -> u16 {
    let mut stream = TcpStream::connect(addr).unwrap();
    stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    stream.write_all(request.as_bytes()).unwrap();
    let mut out = String::new();
    let _ = stream.read_to_string(&mut out);
    out.split(' ').nth(1).and_then(|s| s.parse().ok()).unwrap_or_else(|| panic!("no answer: {out}"))
}

fn write(file: &Path, text: &str) {
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, text).unwrap();
}

const ROUTES: [(&str, &str); 9] = [
    ("GET", "/api/agent-clis"),
    ("GET", "/api/ssh"),
    ("POST", "/api/ssh/key"),
    ("POST", "/api/ssh/check"),
    ("POST", "/api/ssh/install"),
    ("POST", "/api/ssh/path"),
    ("GET", "/api/ides"),
    ("GET", "/api/ides/look"),
    ("POST", "/api/ides/open"),
];

#[test]
fn refused_without_the_token_from_a_page_or_with_a_file_outside() {
    let top: PathBuf = std::env::temp_dir().join(format!("kesher-machine-guard-{}", std::process::id()));
    let (app, project, outside) = (top.join("app"), top.join("project"), top.join("outside"));
    write(&project.join("a.txt"), "a");
    write(&project.join(".env"), "a");
    write(&outside.join("b.txt"), "b");
    write(&app.join("config.json"), "{}");
    write(&app.join("kesherd-roots.json"), &format!("{{\"roots\":[{:?}]}}", project.to_str().unwrap()));
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let service = Arc::new(ServiceStatus::default().app_dir(app.clone()));
    thread::spawn(move || serve_with(listener, Arc::from(TOKEN), Duration::from_secs(1), service));

    let data = format!("x-kesher-data: {}\r\n", encode(app.to_str().unwrap()));
    let send = |method: &str, path: &str, headers: &str, body: &str| {
        status(addr, &format!("{method} {path} HTTP/1.1\r\n{headers}Content-Length: {}\r\n\r\n{body}", body.len()))
    };
    let auth = format!("Authorization: Bearer {TOKEN}\r\n");
    for (method, path) in ROUTES {
        let local = format!("{data}x-kesher-local: 1\r\n");
        assert_eq!(send(method, path, &local, "{}"), 401, "no token: {path}");
        assert_eq!(send(method, path, &format!("Authorization: Bearer other\r\n{local}"), "{}"), 401, "a wrong token: {path}");
        assert_eq!(send(method, path, &format!("{auth}{local}Origin: http://127.0.0.1\r\n"), "{}"), 403, "a web page: {path}");
        assert_eq!(send(method, path, &format!("{auth}{local}"), "{}"), 501, "off: {path}");
    }
    // Another data folder, one that could turn the group on, is not believed.
    write(&outside.join("config.json"), r#"{"kesherd":{"enabled":true,"owners":{"machine":"kesherd"}}}"#);
    let other = format!("{auth}x-kesher-data: {}\r\n", encode(outside.to_str().unwrap()));
    assert_eq!(send("GET", "/api/ssh", &other, ""), 503);

    let open = |file: &Path| send("POST", "/api/ides/open", &format!("{auth}{data}"), &format!("{{\"id\":\"vscode\",\"file\":{:?}}}", file.to_str().unwrap()));
    assert_eq!(open(&project.join("a.txt")), 501);
    for file in [outside.join("b.txt"), project.join(".env"), project.join("..").join("outside").join("b.txt"), app.join("config.json"), PathBuf::from("//host/share/x")] {
        assert_eq!(open(&file), 503, "{file:?}");
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&outside, project.join("out")).unwrap();
        assert_eq!(open(&project.join("out/b.txt")), 503);
    }
    assert_eq!(send("POST", "/api/ides/open", &format!("{auth}{data}"), r#"{"file":1}"#), 503);
    fs::remove_dir_all(top).unwrap();
}
