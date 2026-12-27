//! The game inspector's file list (K67) over loopback, on a hand-made project: what it lists and what is left to the
//! app. The expected rows follow `inspectableFiles` in packages/core/src/routes/game-inspector.ts.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::Path;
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

fn touch(root: &Path, rel: &str, text: &str) {
    let path = root.join(rel);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// The rows of a `{"files":[…]}` body, sorted (the app orders them itself).
fn sorted(body: &str) -> Vec<String> {
    let inner = body.trim_start_matches("{\"files\":[").trim_end_matches("]}");
    let mut rows: Vec<String> = inner.split("},{").filter(|r| !r.is_empty()).map(|r| r.trim_matches(['{', '}']).to_string()).collect();
    rows.sort();
    rows
}

#[test]
fn the_inspector_lists_what_the_app_lists() {
    let dir = std::env::temp_dir().join(format!("kesher-port-games-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let app = dir.join("app");
    let projects = dir.join("projects");
    let unity = projects.join("u");
    let godot = projects.join("g");
    touch(&unity, "Assets/Main.unity", "abc");
    touch(&unity, "Assets/Sub/Hero.PREFAB", "ab");
    touch(&unity, "Assets/Sub/readme.txt", "no");
    touch(&unity, "Assets/Library/Cache.asset", "skipped folder");
    touch(&unity, "Assets/.hidden/x.asset", "hidden folder");
    touch(&unity, "Assets/.dot.asset", "hidden file");
    touch(&unity, "Library/Outside.asset", "not under Assets");
    touch(&godot, "main.tscn", "a");
    touch(&godot, "res/mat.tres", "ab");
    touch(&godot, "Build/old.tscn", "skipped");
    touch(&godot, "Assets/Main.unity", "not a godot kind");
    let empty = projects.join("e");
    std::fs::create_dir_all(&empty).unwrap();
    // A request may name only the folders the app has found (kesherd's roots file in its data folder).
    let text = kesher_core::json::Value::text(std::fs::canonicalize(&projects).unwrap().to_str().unwrap()).write();
    touch(&app, "kesherd-roots.json", &format!("{{\"roots\":[{text}]}}"));

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(app.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    let auth = format!("Authorization: Bearer {TOKEN}\r\n");
    let with = |folder: &Path| format!("{auth}x-kesher-folder: {}\r\n", folder.display().to_string().replace('%', "%25").replace(' ', "%20"));

    let (code, body) = get(at, "/api/games/inspect/files?engine=unity", &with(&unity));
    assert_eq!(code, 200);
    assert_eq!(sorted(&body), ["\"path\":\"Assets/Main.unity\",\"size\":3", "\"path\":\"Assets/Sub/Hero.PREFAB\",\"size\":2"]);
    let (code, body) = get(at, "/api/games/inspect/files?engine=godot", &with(&godot));
    assert_eq!(code, 200);
    assert_eq!(sorted(&body), ["\"path\":\"main.tscn\",\"size\":1", "\"path\":\"res/mat.tres\",\"size\":2"]);
    assert_eq!(get(at, "/api/games/inspect/files?engine=unity", &with(&empty)), (200, "{\"files\":[]}".to_string()), "no Assets folder");

    // Left to the app (declined): Unreal, an unknown engine, no engine, no folder named.
    for target in ["/api/games/inspect/files?engine=unreal", "/api/games/inspect/files?engine=x", "/api/games/inspect/files"] {
        assert_ne!(get(at, target, &with(&unity)).0, 200, "{target}");
    }
    assert_ne!(get(at, "/api/games/inspect/files?engine=unity", &auth).0, 200, "no folder");
    assert_eq!(get(at, "/api/games/inspect/files?engine=unity", "").0, 401);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_inspector_reads_what_the_app_reads() {
    let dir = std::env::temp_dir().join(format!("kesher-port-inspect-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let app = dir.join("app");
    let projects = dir.join("projects");
    let unity = projects.join("u");
    let godot = projects.join("g");
    touch(&unity, "Assets/Main.unity", "%YAML 1.1\n--- !u!1 &1\nGameObject:\n  m_Component:\n  - component: {fileID: 2}\n  m_Name: Hero\n--- !u!4 &2\nTransform:\n  m_GameObject: {fileID: 1}\n  m_LocalPosition: {x: 0, y: 1, z: 2}\n");
    touch(&unity, "Assets/Plain.asset", "not yaml");
    touch(&unity, "Assets/.hidden/x.asset", "%YAML 1.1\n--- !u!21 &1\nMaterial:\n");
    touch(&godot, "main.tscn", "[gd_scene format=3]\n\n[node name=\"Root\" type=\"Node2D\"]\nposition = Vector2(1, 2)\n");
    let text = kesher_core::json::Value::text(std::fs::canonicalize(&projects).unwrap().to_str().unwrap()).write();
    touch(&app, "kesherd-roots.json", &format!("{{\"roots\":[{text}]}}"));

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(app.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    let auth = format!("Authorization: Bearer {TOKEN}\r\n");
    let with = |folder: &Path| format!("{auth}x-kesher-folder: {}\r\n", folder.display().to_string().replace('%', "%25").replace(' ', "%20"));

    let (code, body) = get(at, "/api/games/inspect?engine=unity&path=Assets%2FMain.unity", &with(&unity));
    assert_eq!(code, 200);
    assert_eq!(
        body,
        r#"{"path":"Assets/Main.unity","objects":[{"id":"1","name":"Hero","components":[{"target":"1","type":"GameObject","fields":[]},{"target":"2","type":"Transform","fields":[{"name":"m_LocalPosition","value":"{x: 0, y: 1, z: 2}","editable":true}]}]}]}"#
    );
    let (code, body) = get(at, "/api/games/inspect?engine=godot&path=main.tscn", &with(&godot));
    assert_eq!(code, 200);
    assert_eq!(body, r#"{"path":"main.tscn","objects":[{"id":".","name":"Root","components":[{"target":".","type":"Node2D","fields":[{"name":"position","value":"Vector2(1, 2)","editable":true}]}]}]}"#);

    // Left to the app (it gives the error): not a Unity text file, a hidden folder, another kind, a path out, no file.
    for (engine, path, folder) in [
        ("unity", "Assets%2FPlain.asset", &unity),
        ("unity", "Assets%2F.hidden%2Fx.asset", &unity),
        ("unity", "Main.unity", &unity),
        ("godot", "main.tscn", &unity),
        ("unity", "..%2Fg%2Fmain.tscn", &unity),
        ("unity", "Assets%2FNone.unity", &unity),
        ("unreal", "a.uasset", &unity),
    ] {
        assert_ne!(get(at, &format!("/api/games/inspect?engine={engine}&path={path}"), &with(folder)).0, 200, "{engine} {path}");
    }
    assert_ne!(get(at, "/api/games/inspect?engine=unity&path=Assets%2FMain.unity", &auth).0, 200, "no folder");
    assert_eq!(get(at, "/api/games/inspect?engine=unity&path=Assets%2FMain.unity", "").0, 401);
    let _ = std::fs::remove_dir_all(&dir);
}
