//! `GET /api/games/checkpoints` (K146) over loopback: the rows of an index as the app writes it, and what is left to the app.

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
    let base = std::env::temp_dir().join(format!("kesher-port-game-checkpoints-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    let (app, dir) = (base.join("app"), base.join("store"));
    std::fs::create_dir_all(&app).unwrap();
    std::fs::create_dir_all(&dir).unwrap();
    // The store's folder is a project the user added: kesherd reads the allowed folders from its roots file.
    let roots = dir.display().to_string().replace('\\', "\\\\");
    std::fs::write(app.join("kesherd-roots.json"), format!(r#"{{"roots":["{roots}"]}}"#)).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(app).games(Arc::new(kesher_core::games::service::KesherGames)));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    let auth = format!("Authorization: Bearer {TOKEN}\r\n");
    let folder = dir.display().to_string().replace('%', "%25").replace(' ', "%20");
    let with = format!("{auth}x-kesher-folder: {folder}\r\n");

    // No index yet: an empty list, as the module answers.
    assert_eq!(get(at, "/api/games/checkpoints", &with), (200, r#"{"checkpoints":[],"count":0,"bytes":0}"#.to_string()), "no index yet");

    // An index as game-checkpoints.ts writes it (oldest first): a chat checkpoint with one stored file and one
    // skipped file, and a sync checkpoint with no chat, whose file has no blob (restoring removes it).
    let blob_a = "ab".repeat(32);
    let blob_b = "cd".repeat(32);
    let index = format!(
        r#"[{{"id":"cp-1","engine":"unity","name":"Game","project":"/games/one","source":"chat","label":"Before the change","at":"2026-03-01T10:00:00.000Z","chatId":"chat-7","files":[{{"rel":"Assets/a.cs","size":10,"blob":"{blob_a}"}},{{"rel":"Assets/big.bin","size":900,"skipped":true}}]}},{{"id":"cp-2","engine":"godot","name":"Other","project":"/games/two","source":"sync","label":"Synced","at":"2026-03-02T10:00:00.000Z","chatId":"","files":[{{"rel":"scene.tscn","size":4,"blob":"{blob_b}"}},{{"rel":"new.gd","size":7,"blob":null}}]}}]"#
    );
    std::fs::write(dir.join("index.json"), index).unwrap();

    let row1 = r#"{"id":"cp-1","engine":"unity","name":"Game","project":"/games/one","source":"chat","label":"Before the change","at":"2026-03-01T10:00:00.000Z","chatId":"chat-7","files":[{"rel":"Assets/a.cs","size":10},{"rel":"Assets/big.bin","size":900,"added":true,"skipped":true}]}"#;
    let row2 = r#"{"id":"cp-2","engine":"godot","name":"Other","project":"/games/two","source":"sync","label":"Synced","at":"2026-03-02T10:00:00.000Z","files":[{"rel":"scene.tscn","size":4},{"rel":"new.gd","size":7,"added":true}]}"#;
    // The bytes are the stored blobs' sizes, each blob once: 10 + 4.
    assert_eq!(
        get(at, "/api/games/checkpoints", &with),
        (200, format!(r#"{{"checkpoints":[{row1},{row2}],"count":2,"bytes":14}}"#)),
    );

    // An index in another shape (an object, not the app's list) leaves the whole list to the app.
    std::fs::write(dir.join("index.json"), r#"{"checkpoints":[]}"#).unwrap();
    assert_eq!(get(at, "/api/games/checkpoints", &with), (503, r#"{"error":"left to the app"}"#.to_string()));

    // No folder header, and no token, are refused.
    assert_eq!(get(at, "/api/games/checkpoints", &auth).0, 503, "no folder");
    assert_eq!(get(at, "/api/games/checkpoints", "").0, 401);

    let _ = std::fs::remove_dir_all(&base);
}
