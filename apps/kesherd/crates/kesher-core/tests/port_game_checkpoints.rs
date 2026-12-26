//! `GET /api/games/checkpoints` (K146) over loopback: the rows of the app's index, and what is left to the app.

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
fn game_checkpoints_list_rows_and_decline() {
    // The app's data folder holds the roots file, which names the folder of the store (a project's folder).
    let base = std::env::temp_dir().join(format!("kesher-port-game-checkpoints-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    let (app, dir) = (base.join("app"), base.join("work").join("store"));
    std::fs::create_dir_all(&app).unwrap();
    std::fs::create_dir_all(&dir).unwrap();
    let json_path = |p: &std::path::Path| p.display().to_string().replace('\\', "\\\\");
    std::fs::write(app.join("kesherd-roots.json"), format!(r#"{{"roots":["{}"],"sessions":[]}}"#, json_path(&base.join("work")))).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(app.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    let auth = format!("Authorization: Bearer {TOKEN}\r\n");
    let folder = |p: &std::path::Path| p.display().to_string().replace('%', "%25").replace(' ', "%20");
    let with = format!("{auth}x-kesher-folder: {}\r\n", folder(&dir));

    // No index yet: an empty list, as the module answers.
    assert_eq!(get(at, "/api/games/checkpoints", &with), (200, r#"{"checkpoints":[],"count":0,"bytes":0}"#.to_string()), "no index yet");

    // An index as the app writes it: a JSON array of checkpoints, each with its files.
    // The first file has a blob (its size counts once, and it is not "added"), the second is new, and the
    // third checkpoint's file is skipped. The blob sizes add up to 100 + 250.
    std::fs::write(
        dir.join("index.json"),
        r#"[{"id":"c1","engine":"chess","name":"Game","project":"kesher","source":"app","label":"start","at":"2026-03-01T10:00:00.000Z","chatId":"chat-1","files":[{"rel":"a.txt","size":100,"blob":"b1"},{"rel":"b.txt","size":40,"blob":""}]},{"id":"c2","engine":"chess","name":"Game","project":"other","source":"app","label":"later","at":"2026-03-02T10:00:00.000Z","files":[{"rel":"a.txt","size":250,"blob":"b2","skipped":true}]}]"#,
    )
    .unwrap();
    let row1 = r#"{"id":"c1","engine":"chess","name":"Game","project":"kesher","source":"app","label":"start","at":"2026-03-01T10:00:00.000Z","chatId":"chat-1","files":[{"rel":"a.txt","size":100},{"rel":"b.txt","size":40,"added":true}]}"#;
    let row2 = r#"{"id":"c2","engine":"chess","name":"Game","project":"other","source":"app","label":"later","at":"2026-03-02T10:00:00.000Z","files":[{"rel":"a.txt","size":250,"skipped":true}]}"#;
    assert_eq!(get(at, "/api/games/checkpoints", &with), (200, format!(r#"{{"checkpoints":[{row1},{row2}],"count":2,"bytes":350}}"#)));

    // An index in another shape (an object, not the app's array) is declined.
    std::fs::write(dir.join("index.json"), r#"{"checkpoints":[]}"#).unwrap();
    assert_eq!(get(at, "/api/games/checkpoints", &with), (503, r#"{"error":"left to the app"}"#.to_string()), "object index");

    // A checkpoint with no files list is declined too.
    std::fs::write(dir.join("index.json"), r#"[{"id":"c1","engine":"chess","name":"Game","project":"kesher","source":"app","label":"start","at":"2026-03-01T10:00:00.000Z"}]"#).unwrap();
    assert_eq!(get(at, "/api/games/checkpoints", &with).0, 503, "no files list");

    assert_eq!(get(at, "/api/games/checkpoints", &auth).0, 503, "no folder");
    assert_eq!(get(at, "/api/games/checkpoints", "").0, 401);

    let _ = std::fs::remove_dir_all(&base);
}
