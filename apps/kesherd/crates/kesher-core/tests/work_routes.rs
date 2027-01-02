//! UA-28 over the wire: the work routes need the token, answer only the app on this computer, and decline while nothing
//! is seated (as without `--task-engine`).

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::time::Duration;

use kesher_core::launcher::LauncherStatus;
use kesher_core::{serve_with, ServiceStatus};

const TOKEN: &str = "work-routes-token-0123456789";

fn ask(port: u16, method: &str, path: &str, by: Option<&str>, token: &str, extra: &str, body: &str) -> u16 {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    let by = by.map_or_else(String::new, |by| format!("x-kesher-by: {by}\r\n"));
    let head = format!("{method} {path} HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer {token}\r\n{by}{extra}content-length: {}\r\n\r\n", body.len());
    stream.write_all(format!("{head}{body}").as_bytes()).unwrap();
    let mut answer = String::new();
    stream.read_to_string(&mut answer).unwrap();
    answer.split(' ').nth(1).and_then(|c| c.parse().ok()).unwrap_or(0)
}

#[test]
fn only_the_app_on_this_computer_may_ask_and_nothing_seated_declines() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let status = Arc::new(ServiceStatus::new(Arc::new(LauncherStatus::default())));
    std::thread::spawn(move || serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));

    let release = r#"{"loops":["night-self-check"]}"#;
    let cards = [("POST", "/api/work/lead/note", r#"{"reason":"update"}"#), ("GET", "/api/work/resume", ""), ("POST", "/api/work/resume", r#"{"op":"drop-waiting"}"#)];
    for (method, path, body) in [("GET", "/api/work/owner", ""), ("POST", "/api/work/release", release)].into_iter().chain(cards) {
        assert_eq!(ask(port, method, path, Some("pc"), "wrong-token-0123456789", "", body), 401, "{path}");
        assert_eq!(ask(port, method, path, None, TOKEN, "", body), 403, "{path}");
        assert_eq!(ask(port, method, path, Some("phone-made-up"), TOKEN, "", body), 403, "{path}");
        assert_eq!(ask(port, method, path, Some("pc"), TOKEN, "origin: http://127.0.0.1\r\n", body), 403, "{path}");
        // A data folder kesherd was not started with.
        assert_eq!(ask(port, method, path, Some("pc"), TOKEN, "x-kesher-data: elsewhere\r\n", body), 503, "{path}");
        assert_eq!(ask(port, method, path, Some("pc"), TOKEN, "", body), 503, "{path}");
    }
}
