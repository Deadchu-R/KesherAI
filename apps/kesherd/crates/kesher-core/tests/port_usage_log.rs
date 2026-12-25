//! `POST /api/usage-log` over loopback: the filtered entries, the daily totals, and what is left to the app. The
//! comparison with the TypeScript itself is packages/core/src/kesherd-usage-log.test.ts.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::Arc;
use std::time::Duration;

const TOKEN: &str = "test-token-0123456789";

fn post(at: SocketAddr, data: &std::path::Path, body: &str) -> (u16, String) {
    let mut s = TcpStream::connect(at).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let data = data.display().to_string().replace('%', "%25").replace(' ', "%20");
    let request = format!("POST /api/usage-log HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\nx-kesher-data: {data}\r\nContent-Length: {}\r\n\r\n{body}", body.len());
    s.write_all(request.as_bytes()).unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).unwrap();
    let (head, body) = out.split_once("\r\n\r\n").unwrap();
    (head.split(' ').nth(1).unwrap().parse().unwrap(), body.to_string())
}

#[test]
fn the_usage_log_is_filtered_totalled_and_declined() {
    let dir = std::env::temp_dir().join(format!("kesher-port-usage-log-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let folder = dir.join("usage-log");
    std::fs::create_dir_all(&folder).unwrap();
    let run = r#"{"at":86400000,"level":"info","executor":"local","event":"run-end","numbers":{"requests":3,"tokens":10}}"#;
    let warn = r#"{"at":86400001,"level":"warning","executor":"local","event":"anomaly","why":"Over The Limit"}"#;
    std::fs::write(folder.join("usage-1970-01-02.jsonl"), format!("{run}\n\n{{\"at\":1,\n{warn}\n")).unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(dir.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));

    let totals = r#""totals":[{"day":"1970-01-02","executor":"local","runs":1,"requests":3,"tokens":10,"minutes":0,"warnings":1,"errors":0,"suggestions":0}]}"#;
    assert_eq!(post(at, &dir, "{}"), (200, format!("{{\"entries\":[{run},{warn}],{totals}")));
    // The filters narrow the entries, not the totals.
    assert_eq!(post(at, &dir, r#"{"grep":"the limit"}"#), (200, format!("{{\"entries\":[{warn}],{totals}")));
    assert_eq!(post(at, &dir, r#"{"limit":1}"#), (200, format!("{{\"entries\":[{warn}],{totals}")));
    assert_eq!(post(at, &dir, r#"{"since":172800000}"#), (200, r#"{"entries":[],"totals":[]}"#.to_string()));
    // Not an entry as the app writes it: the app reads it.
    std::fs::write(folder.join("usage-1970-01-03.jsonl"), "null\n").unwrap();
    assert_eq!(post(at, &dir, "{}").0, 503);

    let _ = std::fs::remove_dir_all(&dir);
}
