//! The moved document (K49), canvas (K50) share (K44) and study settings (K57) read routes over loopback: the answers, and what is left to the app. The
//! comparison with the TypeScript itself is packages/core/src/kesherd-port-stores.test.ts.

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
fn the_store_routes_answer_as_the_app_does() {
    let dir = std::env::temp_dir().join(format!("kesher-port-stores-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    for folder in ["docs", "pages", "canvases"] {
        std::fs::create_dir_all(dir.join(folder)).unwrap();
    }
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    // The data folder comes from kesherd's own start: a request may name only that one.
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(dir.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    let auth = format!("Authorization: Bearer {TOKEN}\r\n");
    let with = format!("{auth}x-kesher-data: {}\r\n", dir.display().to_string().replace('%', "%25").replace(' ', "%20"));
    let put = |path: &str, text: &str| std::fs::write(dir.join(path), text).unwrap();

    assert_eq!(get(at, "/api/sheets", &with), (200, r#"{"sheets":[]}"#.to_string()), "no folder yet");
    let a = r#"{"id":"a","title":"A","body":"one two","rev":0,"updatedAt":"2026-03-01T10:00:00.000Z"}"#;
    put("docs/a.json", a);
    put("docs/b.json", r#"{"id":"b","title":"B","body":"","convId":"c","rev":1,"updatedAt":"2026-03-02T10:00:00.000Z"}"#);
    put("docs/not an id.json", "left out");
    let list = r#"{"docs":[{"id":"b","title":"B","words":0,"convId":"c","updatedAt":"2026-03-02T10:00:00.000Z"},{"id":"a","title":"A","words":2,"updatedAt":"2026-03-01T10:00:00.000Z"}]}"#;
    assert_eq!(get(at, "/api/docs", &with), (200, list.to_string()));
    assert_eq!(get(at, "/api/docs/a", &with), (200, a.to_string()));
    put("pages/p.json", r#"{"id":"p","title":"P","content":"x y z","createdAt":"2026-03-01T10:00:00.000Z","updatedAt":"2026-03-01T10:00:00.000Z"}"#);
    let pages = r#"[{"id":"p","title":"P","createdAt":"2026-03-01T10:00:00.000Z","updatedAt":"2026-03-01T10:00:00.000Z","words":3}]"#;
    assert_eq!(get(at, "/api/pages", &with), (200, pages.to_string()));
    put("canvases/k.json", r#"{"id":"k","title":"K","elements":[{"type":"box"},{"type":"text"},{"type":"box","isDeleted":true}],"pending":[{"type":"arrow"},{"type":"note"}],"rev":2,"updatedAt":"2026-03-01T10:00:00.000Z"}"#);
    let canvases = r#"{"canvases":[{"id":"k","title":"K","shapes":2,"updatedAt":"2026-03-01T10:00:00.000Z"}]}"#;
    assert_eq!(get(at, "/api/canvases", &with), (200, canvases.to_string()));

    assert_eq!(get(at, "/api/shares", &with), (200, r#"{"shares":[]}"#.to_string()));
    put("shares.json", r#"[{"id":"s","token":"abc","convId":"c","title":"T","messages":[{"role":"user","text":"hi"}],"updatedAt":"2026-03-01T10:00:00.000Z","views":0}]"#);
    let share = r#"{"id":"s","convId":"c","title":"T","messages":1,"updatedAt":"2026-03-01T10:00:00.000Z","views":0,"path":"/s/abc"}"#;
    assert_eq!(get(at, "/api/shares", &with), (200, format!(r#"{{"shares":[{share}]}}"#)));
    assert_eq!(get(at, "/api/conversations/c/share", &with), (200, format!(r#"{{"share":{share}}}"#)));
    assert_eq!(get(at, "/api/conversations/none/share", &with), (200, r#"{"share":null}"#.to_string()));
    assert_eq!(get(at, "/api/shares", "").0, 401);

    std::fs::create_dir_all(dir.join("study")).unwrap();
    assert_eq!(get(at, "/api/study/grades", &with), (200, r#"{"rows":[]}"#.to_string()));
    let table = r#"{"slots":[{"id":"s1","courseId":"c","day":2,"start":"09:00","end":"10:30","room":"A 1","kind":"lab"}],"remind":true,"t":5,"attendance":{"s1@2026-03-10":"here","s1@2026-03-03":"absent"},"limits":{"c":{"percent":80}}}"#;
    put("study/_timetable.json", table);
    assert_eq!(get(at, "/api/study/timetable", &with), (200, table.to_string()));
    for unclean in [r#"{"slots":[],"remind":false}"#, r#"{"slots":[{"id":"s1","courseId":"c","day":2,"start":"11:00","end":"10:30"}]}"#, r#"{"slots":[],"extra":1}"#] {
        put("study/_timetable.json", unclean);
        assert_eq!(get(at, "/api/study/timetable", &with).0, 503, "{unclean}");
    }
    for (name, unclean) in [("prefs", r#"{"simple":true}"#), ("grades", r#"{"rows":[{"id":"g","name":" x","credits":1,"parts":[]}]}"#), ("grades", r#"{"rows":[],"target":80.55}"#)] {
        put(&format!("study/_{name}.json"), unclean);
        assert_eq!(get(at, &format!("/api/study/{name}"), &with).0, 503, "{unclean}");
    }

    put("docs/spaced.json", "{ \"id\": \"spaced\" }");
    put("docs/keys.json", r#"{"b":1,"2":3}"#);
    put("docs/number.json", r#"{"rev":1.0}"#);
    put("canvases/old.json", r#"{"id":"old","title":"O","updatedAt":"2026-03-01T10:00:00.000Z"}"#);
    for left in ["/api/docs", "/api/docs/spaced", "/api/docs/keys", "/api/docs/number", "/api/docs/none", "/api/docs/..%2Fdocs%2Fa", "/api/pages/a.b", "/api/canvases", "/api/canvases/old"] {
        assert_eq!(get(at, left, &with).0, 503, "{left}");
    }
    assert_eq!(get(at, "/api/docs/a", &auth).0, 503, "no data folder");
    assert_eq!(get(at, "/api/docs/a", "").0, 401);
    assert_eq!(get(at, "/api/docs/a", &format!("{with}Origin: http://127.0.0.1\r\n")).0, 403);
    let _ = std::fs::remove_dir_all(&dir);
}

/// Over the wire: what a request names is checked whatever the token, and the app is left to answer.
#[test]
fn a_path_outside_the_roots_is_left_to_the_app() {
    let top = std::env::temp_dir().join(format!("kesher-guard-wire-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&top);
    let (app, project, outside) = (top.join("app"), top.join("project"), top.join("outside"));
    for folder in [&app, &project, &outside] {
        std::fs::create_dir_all(folder).unwrap();
        std::fs::write(folder.join("a.txt"), "needle").unwrap();
    }
    std::fs::write(project.join(".env"), "needle=TOKEN").unwrap();
    let text = |p: &std::path::Path| kesher_core::json::Value::text(p.to_str().unwrap()).write();
    std::fs::write(app.join("kesherd-roots.json"), format!("{{\"roots\":[{}]}}", text(&project))).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(app.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    let enc = |p: &std::path::Path| p.to_str().unwrap().bytes().map(|b| format!("%{b:02X}")).collect::<String>();
    let auth = format!("Authorization: Bearer {TOKEN}\r\n");
    let search = |root: &std::path::Path| get(at, &format!("/v1/folder-search?root={}&text=needle&limit=9", enc(root)), &auth);
    let download = |folder: &std::path::Path, file: &str| get(at, &format!("/api/conversations/c/files/download?path={file}"), &format!("{auth}x-kesher-folder: {}\r\n", enc(folder)));

    let (status, body) = search(&project);
    assert_eq!(status, 200);
    assert!(body.contains("a.txt") && !body.contains("TOKEN"), "{body}");
    assert_eq!(download(&project, "a.txt"), (200, "needle".to_string()));
    for (status, body) in [search(&outside), search(&top), search(&app), download(&outside, "a.txt"), download(&project, ".env"), download(&app, "kesherd-roots.json")] {
        assert_eq!((status, body.as_str()), (503, r#"{"error":"left to the app"}"#));
    }
    std::fs::remove_dir_all(&top).unwrap();
}
