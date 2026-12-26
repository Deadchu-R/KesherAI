//! The moved conversion route over loopback, on a hand-made project folder: what `revertConvertedCopy` of
//! packages/core/src/engine-conversion.ts and the revert route of routes/engine-conversion.ts answer with a 200, and
//! what is left to the app (any other status).

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

const TOKEN: &str = "test-token-0123456789";

fn post(at: SocketAddr, target: &str, headers: &str, body: &str) -> (u16, String) {
    let mut s = TcpStream::connect(at).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    s.write_all(format!("POST {target} HTTP/1.1\r\n{headers}Content-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).unwrap();
    let (head, body) = out.split_once("\r\n\r\n").unwrap();
    (head.split(' ').nth(1).unwrap().parse().unwrap(), body.to_string())
}

fn encoded(path: &Path) -> String {
    path.display().to_string().replace('%', "%25").replace(' ', "%20")
}

#[test]
fn the_revert_route_removes_only_a_converted_copy() {
    let dir = std::env::temp_dir().join(format!("kesher port conversion {}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let top = dir.clone();
    let (app, dir) = (top.join("app"), top.join("projects"));
    std::fs::create_dir_all(&app).unwrap();
    std::fs::create_dir_all(&dir).unwrap();
    // The app names the folders a request may use (`kesherd-roots.json`); the projects below are inside the second one.
    let root = kesher_core::json::Value::text(dir.to_str().unwrap()).write();
    std::fs::write(app.join("kesherd-roots.json"), format!("{{\"roots\":[{root}]}}")).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(app.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    let path = "/api/engine-plugins/converted/revert";
    let with = |project: &Path| format!("Authorization: Bearer {TOKEN}\r\nx-kesher-folder: {}\r\nContent-Type: application/json\r\n", encoded(project));

    let unity = dir.join("My Unity Project");
    let plugin = unity.join("Packages").join("com.kesherai.bridge");
    std::fs::create_dir_all(&plugin).unwrap();
    std::fs::create_dir_all(unity.join("Temp")).unwrap();
    std::fs::write(plugin.join("a.cs"), "x").unwrap();
    std::fs::write(unity.join("Temp").join("KesherBridge.ok"), "").unwrap();
    let unity_body = r#"{"engine":"unity","project":"ignored"}"#;

    // KesherAI's own plugin has no marker: left to the app (its 404).
    assert_eq!(post(at, path, &with(&unity), unity_body).0, 503);
    assert!(plugin.join("a.cs").exists());
    std::fs::write(plugin.join(".kesher-converted.json"), r#"{"taskId":"t1","engine":"unity","version":"2020.3.48f1","sha":"abc","at":1}"#).unwrap();
    // Odd requests are left to the app, and nothing is removed.
    assert_eq!(post(at, path, &with(&unity), r#"{"engine":"godot"}"#).0, 503);
    assert_eq!(post(at, path, &with(&unity), "not json").0, 503);
    assert_eq!(post(at, path, &format!("Authorization: Bearer {TOKEN}\r\n"), unity_body).0, 503, "no folder");
    assert_eq!(post(at, path, &with(&dir.join("nowhere")), unity_body).0, 503);
    assert!(plugin.join("a.cs").exists());
    // A marked copy goes, with the compile mark.
    assert_eq!(post(at, path, &with(&unity), unity_body), (200, r#"{"reverted":true}"#.to_string()));
    assert!(!plugin.exists());
    assert!(!unity.join("Temp").join("KesherBridge.ok").exists());
    assert!(unity.join("Packages").exists(), "only the plugin's folder goes");
    assert_eq!(post(at, path, &with(&unity), unity_body).0, 503, "already gone");

    let unreal = dir.join("Game");
    let plugin = unreal.join("Plugins").join("KesherAIBridge");
    std::fs::create_dir_all(&plugin).unwrap();
    std::fs::write(plugin.join(".kesher-converted.json"), r#"{"taskId":"t2","version":"5.3"}"#).unwrap();
    assert_eq!(post(at, path, &with(&unreal), r#"{"engine":"unity"}"#).0, 503, "the other engine's folder");
    assert_eq!(post(at, path, &with(&unreal), r#"{"engine":"unreal"}"#), (200, r#"{"reverted":true}"#.to_string()));
    assert!(!plugin.exists());

    assert_eq!(post(at, path, "", unity_body).0, 401);
    assert_eq!(post(at, path, &format!("{}Origin: http://127.0.0.1\r\n", with(&unity)), unity_body).0, 403);
    let _ = std::fs::remove_dir_all(&top);
}
