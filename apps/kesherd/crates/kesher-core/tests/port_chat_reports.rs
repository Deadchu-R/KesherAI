//! `GET /api/chat-reports` (K46) over loopback: one row per readable report, and what is left to the app.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::Arc;
use std::time::Duration;

const TOKEN: &str = "test-token-0123456789";

fn get(at: SocketAddr, target: &str, headers: &str) -> (u16, String) {
    let mut s = TcpStream::connect(at).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    s.write_all(format!("GET {target} HTTP/1.1\r\n{headers}\r\n").as_bytes()).unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).unwrap();
    let (head, body) = out.split_once("\r\n\r\n").unwrap();
    (head.split(' ').nth(1).unwrap().parse().unwrap(), body.to_string())
}

#[test]
fn chat_reports_list_rows_and_decline() {
    let dir = std::env::temp_dir().join(format!("kesher-port-chat-reports-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    // A route reads only under the app's data folder, which comes from kesherd's own start.
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(dir.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    let auth = format!("Authorization: Bearer {TOKEN}\r\n");
    let with = format!("{auth}x-kesher-data: {}\r\n", dir.display().to_string().replace('%', "%25").replace(' ', "%20"));
    let put = |path: &str, text: &str| {
        let file = dir.join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, text).unwrap();
    };

    // No chat-reports folder yet: an empty list, as the module answers.
    assert_eq!(get(at, "/api/chat-reports", &with), (200, r#"{"reports":[]}"#.to_string()), "no folder yet");

    // A full report: every field the row takes, plus ones it does not.
    put(
        "chat-reports/report-1/report.json",
        r#"{"id":"report-1","title":"A chat","kind":"friends","status":"done","createdAt":"2026-03-01T10:00:00.000Z","source":"whatsapp","hasChat":true,"voice":"friend","numbers":{"messages":12,"from":"2026-02-01","to":"2026-02-20","people":[{"name":"A"},{"name":"B"}]}}"#,
    );
    // A minimal report: only the fields the row needs, and no from/to.
    put(
        "chat-reports/report-2/report.json",
        r#"{"id":"report-2","title":"Another","kind":"couple","status":"reading","createdAt":"2026-03-02T10:00:00.000Z","numbers":{"messages":3,"people":[]}}"#,
    );
    // A folder with no report.json is skipped, and so is a name that is no report id.
    std::fs::create_dir_all(dir.join("chat-reports/report-3")).unwrap();
    put("chat-reports/short/report.json", r#"{"id":"short"}"#);

    let row1 = r#"{"id":"report-1","title":"A chat","kind":"friends","status":"done","createdAt":"2026-03-01T10:00:00.000Z","source":"whatsapp","hasChat":true,"messages":12,"from":"2026-02-01","to":"2026-02-20","people":2}"#;
    let row2 = r#"{"id":"report-2","title":"Another","kind":"couple","status":"reading","createdAt":"2026-03-02T10:00:00.000Z","messages":3,"people":0}"#;
    assert_eq!(get(at, "/api/chat-reports", &with), (200, format!(r#"{{"reports":[{row1},{row2}]}}"#)));

    // A report.json that is not valid JSON leaves the whole list to the app.
    put("chat-reports/report-1/report.json", "{not json");
    assert_eq!(get(at, "/api/chat-reports", &with), (503, r#"{"error":"left to the app"}"#.to_string()));

    // A report the row cannot read (no numbers.people) also leaves it to the app.
    put(
        "chat-reports/report-1/report.json",
        r#"{"id":"report-1","title":"A chat","kind":"friends","status":"done","createdAt":"2026-03-01T10:00:00.000Z","numbers":{"messages":12}}"#,
    );
    assert_eq!(get(at, "/api/chat-reports", &with).0, 503);

    assert_eq!(get(at, "/api/chat-reports", &auth).0, 503, "no data folder");
    assert_eq!(get(at, "/api/chat-reports", "").0, 401);

    let _ = std::fs::remove_dir_all(&dir);
}
