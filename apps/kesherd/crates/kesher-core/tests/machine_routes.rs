//! MC4.2: the routes' sign-in and local-request checks, over a made-up computer. No program is started.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use kesher_core::ide::IdeRoutes;
use kesher_core::json::Value;
use kesher_core::machine::{Machine, Platform, Programs};
use kesher_core::machine_routes::{handle, App, Asked};

struct Folder(PathBuf);

impl App for Folder {
    fn folder(&self, conversation: &str) -> Option<PathBuf> {
        (conversation == "c1").then(|| self.0.clone())
    }
    fn on_path(&self, name: &str) -> bool {
        name == "claude"
    }
}

#[derive(Default)]
struct Fake(Vec<String>);

impl Programs for Fake {
    fn run(&mut self, program: &str, _args: &[String], _limit: Duration) -> (i32, String) {
        self.0.push(program.to_string());
        (0, "kesher-ok".to_string())
    }
    fn start(&mut self, program: &str, _args: &[String]) {
        self.0.push(program.to_string());
    }
}

#[test]
fn every_route_needs_a_sign_in_and_ssh_needs_this_computer() {
    let dir = std::env::temp_dir().join(format!("kesher-routes-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let app = Folder(dir.clone());
    let (mut ides, mut programs) = (IdeRoutes::default(), Fake::default());
    let env = |_: &str| None;
    let exists = |_: &Path| false;
    let machine = Machine { platform: Platform::Windows, env: &env, home: dir.clone(), exists: &exists };
    let homeless = Machine { platform: Platform::Windows, env: &env, home: PathBuf::new(), exists: &exists };
    let mut ask = |method: &str, path: &str, body: &str, signed_in: bool, local: bool, machine: &Machine<'_>| {
        let body = Value::parse(body).unwrap();
        let query = |name: &str| (name == "path").then(|| "a.txt".to_string());
        let asked = Asked { method, path, query: &query, body: &body, signed_in, local };
        handle(&app, &mut ides, &asked, 0, machine, &mut programs).map(|(code, v)| (code, v.write()))
    };
    let routes = [("GET", "/api/agent-clis"), ("GET", "/api/ssh"), ("POST", "/api/ssh/key"), ("POST", "/api/ssh/check"), ("POST", "/api/ssh/install"), ("POST", "/api/ssh/path"), ("GET", "/api/ides"), ("GET", "/api/ides/look"), ("POST", "/api/ides/open"), ("GET", "/api/conversations/c1/files/text"), ("PUT", "/api/conversations/c1/files/text")];
    for (method, path) in routes {
        assert_eq!(ask(method, path, "{}", false, true, &machine).unwrap().0, 401, "{path}");
    }
    let login = r#"{"target":"me@host.example"}"#;
    for (method, path) in &routes[1..5] {
        assert_eq!(ask(method, path, login, true, false, &machine).unwrap().0, 403, "{path}");
    }
    assert_eq!(ask("POST", "/api/ssh/path", login, true, false, &machine).unwrap().0, 200);
    assert_eq!(ask("POST", "/api/ssh/key", "{}", true, true, &homeless).unwrap().0, 500);
    assert_eq!(ask("GET", "/api/ssh/path", "{}", true, true, &machine), None);
    assert_eq!(ask("GET", "/api/conversations/a/b/files/text", "{}", true, true, &machine), None);
    assert_eq!(ask("GET", "/api/conversations/c2/files/text", "{}", true, true, &machine).unwrap().0, 404);
    assert_eq!(ask("PUT", "/api/conversations/c1/files/text", r#"{"path":"a.txt","text":"hi"}"#, true, false, &machine).unwrap().0, 200);
    assert_eq!(ask("GET", "/api/conversations/c1/files/text", "{}", true, false, &machine), Some((200, r#"{"path":"a.txt","text":"hi"}"#.to_string())));
    assert_eq!(ask("PUT", "/api/conversations/c1/files/text", r#"{"path":"../out.txt","text":"no"}"#, true, true, &machine).unwrap().0, 400);
    assert!(!dir.parent().unwrap().join("out.txt").exists());
    assert!(ask("GET", "/api/agent-clis", "{}", true, false, &machine).unwrap().1.contains(r#""claude":{"installed":true}"#));
    for file in [r#"{"file":"\\\\host\\share\\a.txt"}"#, r#"{"file":"//host/share/a.txt"}"#] {
        assert_eq!(ask("POST", "/api/ides/open", file, true, false, &machine).unwrap().0, 403, "{file}");
    }
    // Nothing was started by a refused request.
    assert!(programs.0.is_empty());
    fs::remove_dir_all(&dir).unwrap();
}
