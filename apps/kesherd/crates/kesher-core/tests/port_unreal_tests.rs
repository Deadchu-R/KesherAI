//! `GET /api/unreal/play-tests` (K65) over loopback, on a hand-made project. The expected list follows `listPlans` and
//! `parsePlan` in packages/core/src/play-test.ts: what the plan checks keep, and what they refuse.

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

#[test]
fn the_list_is_what_list_plans_gives() {
    let dir = std::env::temp_dir().join(format!("kesher-port-unreal-tests-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let app = dir.join("app");
    let projects = dir.join("projects");
    let p = projects.join("Game");
    let bare = projects.join("Bare");
    touch(&p, "Game.uproject", "{}");
    touch(&bare, "Bare.uproject", "{}");
    let t = "Content/KesherTests/";
    touch(&p, &format!("{t}Jump.json"), r#"{"name":"Jump over the wall","description":" Hops. ","map":"/Game/Maps/T","steps":[{"do":"input","action":"/Game/Input/IA_Jump"},{"do":"wait","seconds":1},{"do":"assert","actor":"player","property":"location.z","op":">","value":10}]}"#);
    touch(&p, &format!("{t}Plain.json"), r#"{"steps":[{"do":"screenshot"},{"do":"key","key":"SpaceBar"},{"do":"wait","until":{"actor":"player","property":"Health","op":"exists"}}]}"#);
    touch(&p, &format!("{t}NoSteps.json"), r#"{"name":"x","steps":[]}"#);
    touch(&p, &format!("{t}BadMap.json"), r#"{"map":"Maps/T","steps":[{"do":"screenshot"}]}"#);
    touch(&p, &format!("{t}BadStep.json"), r#"{"steps":[{"do":"spawn","class":"BP_Enemy"}]}"#);
    touch(&p, &format!("{t}NeedsValue.json"), r#"{"steps":[{"do":"assert","actor":"player","property":"Health","op":">"}]}"#);
    touch(&p, &format!("{t}Broken.json"), "{not json");
    touch(&p, &format!("{t}notes.txt"), "ignored");
    // A name the slug changes reads another file (here none), as loadPlan does.
    touch(&p, &format!("{t}Has Space.json"), r#"{"steps":[{"do":"screenshot"}]}"#);
    let root = kesher_core::json::Value::text(std::fs::canonicalize(&projects).unwrap().to_str().unwrap()).write();
    touch(&app, "kesherd-roots.json", &format!("{{\"roots\":[{root}]}}"));

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(app.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    let auth = format!("Authorization: Bearer {TOKEN}\r\n");
    let ask = |folder: &Path| {
        let enc = folder.display().to_string().replace('%', "%25").replace('\\', "%5C").replace(':', "%3A").replace('/', "%2F").replace(' ', "%20");
        get(at, &format!("/api/unreal/play-tests?project={enc}"), &auth)
    };

    let (code, body) = ask(&p);
    assert_eq!(code, 200, "{body}");
    assert_eq!(body, r#"{"tests":[{"name":"Jump_over_the_wall","description":"Hops.","steps":3,"map":"/Game/Maps/T"},{"name":"PlayTest","steps":3}]}"#);
    assert_eq!(ask(&bare), (200, r#"{"tests":[]}"#.to_string()), "no KesherTests folder");
    assert_ne!(ask(&dir).0, 200, "not a project");
    assert_ne!(get(at, "/api/unreal/play-tests", &auth).0, 200, "no project");
    assert_eq!(get(at, "/api/unreal/play-tests", "").0, 401);
    let _ = std::fs::remove_dir_all(&dir);
}
