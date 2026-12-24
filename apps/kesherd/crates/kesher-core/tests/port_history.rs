//! The moved history routes over loopback, against the answers the TypeScript's store gave (`fixtures/history.jsonl`):
//! the bodies are what packages/core/src/routes/history.ts sends for them.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::Arc;
use std::time::Duration;

use kesher_core::api::Json;
use kesher_core::store::api::HistoryStore;
use kesher_core::store::history::SqliteHistory;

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
fn the_history_routes_answer_as_the_app_does() {
    let dir = std::env::temp_dir().join(format!("kesher port history {}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    // The data folder comes from kesherd's own start: a request may name only that one.
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(dir.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    let data = dir.display().to_string().replace('%', "%25").replace(' ', "%20");
    let auth = format!("Authorization: Bearer {TOKEN}\r\n");
    let with = format!("{auth}x-kesher-data: {data}\r\n");

    assert_eq!(get(at, "/api/history", &with).0, 503, "no history.db yet");
    let mut store = SqliteHistory::open(&dir.join("history.db")).unwrap();
    let item = |id: &str, title: &str| {
        let json = format!(r#"{{"kind":"chat","id":"{id}","title":"{title}","updatedAt":"2026-03-0{}T10:00:00.000Z","text":"User: hi","meta":{{"messages":1}}}}"#, id.len());
        <kesher_core::store::api::HistoryItem as kesher_core::json::Wire>::from_value(&Json::parse(&json).unwrap()).unwrap()
    };
    store.put(item("a", "one")).unwrap();
    store.put(item("b b", "two")).unwrap();

    let one = r#"{"kind":"chat","id":"a","title":"one","updatedAt":"2026-03-01T10:00:00.000Z","snippet":"User: hi","meta":{"messages":1}}"#;
    assert_eq!(get(at, "/api/history?q=one&kind=chat&limit=", &with), (200, format!(r#"{{"backend":"sqlite","items":[{one}]}}"#)));
    let full = r#"{"kind":"chat","id":"b b","title":"two","updatedAt":"2026-03-03T10:00:00.000Z","text":"User: hi","meta":{"messages":1}}"#;
    assert_eq!(get(at, "/api/history/chat/b%20b", &with), (200, full.to_string()));
    let page = format!(r#"{{"backend":"sqlite","changes":[{{"seq":2,"kind":"chat","id":"b b","item":{full}}}],"next":2,"more":false,"last":2}}"#);
    assert_eq!(get(at, "/api/history/changes?since=1", &with), (200, page));
    assert_eq!(get(at, "/api/history/chat/none", &with), (404, r#"{"error":"Not in the history."}"#.to_string()));
    for left in ["/api/history?kind=x", "/api/history?limit=-1", "/api/history?q=a&q=b", "/api/history/changes?since=1.5", "/api/history/nope/a"] {
        assert_eq!(get(at, left, &with).0, 503, "{left}");
    }
    assert_eq!(get(at, "/api/history", &auth).0, 503, "no data folder");
    assert_eq!(get(at, "/api/history", "").0, 401);
    assert_eq!(get(at, "/api/history", &format!("{with}Origin: http://127.0.0.1\r\n")).0, 403);
    let _ = std::fs::remove_dir_all(&dir);
}
