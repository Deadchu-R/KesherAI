//! The game inspector's file list and one file's read (K67) over loopback, on a hand-made project: what is answered
//! and what is left to the app. The expected rows follow `inspectableFiles` in packages/core/src/routes/game-inspector.ts.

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

    // One file's objects. The readers' answers are in tests/game_inspect.rs.
    touch(&unity, "Assets/Ball.prefab", "%YAML 1.1\n--- !u!1 &1\nGameObject:\n  m_Name: Ball\n");
    touch(&unity, "Assets/.dot/a.prefab", "%YAML 1.1\n--- !u!1 &1\n");
    touch(&unity, "Library/Ball.prefab", "%YAML 1.1\n--- !u!1 &1\n");
    touch(&godot, "ball.tscn", "[gd_scene format=3]\n[node name=\"Ball\"]\n");
    touch(&projects, "out.prefab", "%YAML 1.1\n--- !u!1 &1\n");
    let read = |engine: &str, path: &str, folder: &Path| get(at, &format!("/api/games/inspect?engine={engine}&path={path}"), &with(folder));
    let ball = "{\"objects\":[{\"id\":\"1\",\"name\":\"Ball\",\"components\":[{\"target\":\"1\",\"type\":\"GameObject\",\"fields\":[]}]}]}";
    assert_eq!(read("unity", "Assets%2FBall.prefab", &unity), (200, ball.to_string()));
    let (code, body) = read("godot", "ball.tscn", &godot);
    assert_eq!(code, 200);
    assert!(body.contains("\"name\":\"Ball\""), "{body}");
    let many: String = (0..3001).map(|i| format!("[node name=\"n{i}\" parent=\".\"]\n")).collect();
    touch(&godot, "many.tscn", &format!("[gd_scene]\n{many}"));
    assert!(read("godot", "many.tscn", &godot).1.ends_with("],\"truncated\":true}"));
    #[cfg(unix)]
    {
        // A link is not followed, even to a file inside the project; a linked folder only while it stays inside.
        std::os::unix::fs::symlink(projects.join("out.prefab"), unity.join("Assets/out.prefab")).unwrap();
        std::os::unix::fs::symlink(unity.join("Assets/Ball.prefab"), unity.join("Assets/again.prefab")).unwrap();
        std::os::unix::fs::symlink(&projects, unity.join("Assets/up")).unwrap();
        for path in ["Assets%2Fout.prefab", "Assets%2Fagain.prefab", "Assets%2Fup%2Fout.prefab"] {
            assert_ne!(read("unity", path, &unity).0, 200, "{path}");
        }
    }
    for path in [
        "Assets%2F..%2F..%2Fout.prefab", "Assets%2F.dot%2Fa.prefab", "Library%2FBall.prefab", "Assets%2FSub%2Freadme.txt", "Assets%2Fnone.prefab", "Assets%5CBall.prefab",
        "Assets%2FBall.prefab%00", "Assets%2FBall.prefab&path=Assets%2FBall.prefab", "Assets%2FMain.unity", "",
    ] {
        assert_ne!(read("unity", path, &unity).0, 200, "{path}");
    }
    assert_ne!(read("unreal", "Assets%2FBall.prefab", &unity).0, 200);
    assert_ne!(get(at, "/api/games/inspect?engine=unity", &with(&unity)).0, 200, "no path");
    assert_ne!(get(at, "/api/games/inspect?engine=unity&path=Assets%2FBall.prefab", &auth).0, 200, "no folder");
    let _ = std::fs::remove_dir_all(&dir);
}
