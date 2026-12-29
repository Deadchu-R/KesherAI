//! The task engine's routes and the host channel over loopback (WORK_PARTS TR8), with a made-up engine in the seat.
//! One test: the seat and the channel are the server's own, one of each in a process.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use kesher_core::json::Value;
use kesher_core::tasks::app_link::APP;
use kesher_core::tasks::engine_api::{seat, Call, Engine, Refusal, RunDecision, StepDecision};

const TOKEN: &str = "test-token-0123456789";

/// Keeps what it was asked and answers as the real one would in the plain case.
#[derive(Default)]
struct Fake {
    calls: Mutex<Vec<Call>>,
}

impl Engine for Fake {
    fn call(&self, call: Call) -> Result<Value, Refusal> {
        self.calls.lock().unwrap().push(call.clone());
        let json = |text: &str| Ok(Value::parse(text).unwrap());
        match call {
            Call::Task { id } if id == "gone" => Err(Refusal::new(404, "No such task")),
            Call::Stop { .. } | Call::RemoveStepRule { .. } => Ok(Value::Bool(true)),
            Call::AnswerMessage { request, .. } => Ok(Value::Bool(request == "message")),
            Call::AnswerStep { request, .. } => Ok(Value::Bool(request == "open")),
            Call::AnswerRun { .. } | Call::CheckCodex => Ok(Value::Null),
            Call::Cleanup { .. } => json(r#"{"dryRun":true,"kept":2,"removed":[{"path":"/home/u/w/task-1","reason":"merged","branch":"codex/t1"}]}"#),
            _ => json(r#"{"id":"t1"}"#),
        }
    }
}

struct Server {
    at: SocketAddr,
}

impl Server {
    fn ask(&self, method: &str, path: &str, by: Option<&str>, body: &str) -> (u16, String) {
        self.with(method, path, by, body, TOKEN)
    }

    fn with(&self, method: &str, path: &str, by: Option<&str>, body: &str, token: &str) -> (u16, String) {
        let mut s = TcpStream::connect(self.at).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let by = by.map(|b| format!("x-kesher-by: {b}\r\n")).unwrap_or_default();
        let request = format!("{method} {path} HTTP/1.1\r\nAuthorization: Bearer {token}\r\n{by}Content-Length: {}\r\n\r\n{body}", body.len());
        s.write_all(request.as_bytes()).unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        let (head, body) = out.split_once("\r\n\r\n").unwrap();
        (head.split(' ').nth(1).unwrap().parse().unwrap(), body.to_string())
    }
}

fn refused(words: &str) -> String {
    format!("{{\"error\":\"{words}\"}}")
}

fn server(data: &Path) -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(data.to_path_buf()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    Server { at }
}

#[test]
fn the_engines_routes_guard_and_answer_as_the_apps_do() {
    let top = std::env::temp_dir().join(format!("kesher-task-engine-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&top);
    let (data, project, outside) = (top.join("app"), top.join("project"), top.join("outside"));
    for dir in [&data, &project, &outside] {
        std::fs::create_dir_all(dir).unwrap();
    }
    let text = |p: &Path| Value::text(p.display().to_string()).write();
    std::fs::write(data.join("kesherd-roots.json"), format!("{{\"roots\":[{}]}}", text(&project))).unwrap();
    let server = server(&data);
    let pc = Some("pc");
    let phone = Some("device-1");

    // Off: no engine, so every route is the app's and the channel takes nothing.
    for (method, path) in [("GET", "/api/task-engine"), ("POST", "/api/task-engine/tasks/t1/run"), ("PUT", "/api/task-engine/settings")] {
        assert_eq!(server.ask(method, path, pc, "").0, 503, "{path}");
    }
    assert_eq!(server.ask("POST", "/v1/task-engine", pc, r#"{"github":"made-up"}"#).0, 503);
    assert!(APP.github_token().is_none());

    let fake = Arc::new(Fake::default());
    seat(Some(Arc::clone(&fake) as Arc<dyn Engine>));
    assert_eq!(server.with("GET", "/api/task-engine", pc, "", "wrong-token-0123456789").0, 401);

    // What the app's route refuses without a verified caller is refused, and the engine is never asked.
    for (method, path, words) in [
        ("POST", "/api/task-engine/tasks/t1/release", "Only your paired phone or this computer can release a task."),
        ("POST", "/api/task-engine/tasks/t1/queue", "Only your paired phone or this computer can queue a task."),
        ("POST", "/api/task-engine/run-answer", "Only your paired phone or this computer can answer."),
        ("POST", "/api/task-engine/tasks/t1/answer", "Only your paired phone or this computer can answer."),
        ("POST", "/api/task-engine/tasks/t1/review/approve", "Only your paired phone or this computer can answer a review."),
        ("PUT", "/api/task-engine/tasks/t1/paths", "Only on this computer or a paired device."),
        ("DELETE", "/api/task-engine/step-rules?key=k", "Only your paired phone or this computer can change this."),
        ("POST", "/api/task-engine/worktree-cleanup", "Only your paired phone or this computer can clean worktrees."),
        ("POST", "/api/task-engine/call/stopAll", "Only the app on this computer calls this."),
    ] {
        assert_eq!(server.ask(method, path, None, ""), (403, refused(words)), "{path}");
        assert_eq!(server.ask(method, path, Some("a%20b"), "").0, 403, "{path}");
    }
    assert_eq!(server.ask("POST", "/api/task-engine/call/stopAll", phone, "").0, 403);
    assert!(fake.calls.lock().unwrap().is_empty());

    let task = r#"{"id":"t1"}"#.to_string();
    let ok = r#"{"ok":true}"#.to_string();
    assert_eq!(server.ask("GET", "/api/task-engine?tz=-120", pc, ""), (200, task.clone()));
    assert_eq!(server.ask("GET", "/api/task-engine/tasks/gone", None, ""), (404, refused("No such task")));
    assert_eq!(server.ask("POST", "/api/task-engine/tasks", None, r#"{"title":"a","goal":"b","executor":""}"#), (200, task.clone()));
    // What narrows or holds a task is the app's own: refused from anyone else, never dropped.
    for by in [None, phone] {
        assert_eq!(server.ask("POST", "/api/task-engine/tasks", by, r#"{"title":"a","goal":"b","held":true}"#), (403, refused("Only the app on this computer adds a task with these fields.")));
    }
    assert_eq!(server.ask("POST", "/api/task-engine/tasks", pc, r#"{"title":"a","goal":"b","paths":"apps/x.ts"}"#), (400, refused("paths is not as a task takes it.")));
    assert_eq!(server.ask("POST", "/api/task-engine/tasks", pc, r#"{"title":"c","goal":"d","paths":["apps/x.ts"],"maxFiles":3,"held":true}"#), (200, task.clone()));
    // An answered ask is not a press: it needs the device that answered, and is never "here".
    let approved = r#"{"approved":true}"#;
    for by in [None, Some("queue"), Some("auto")] {
        assert_eq!(server.ask("POST", "/api/task-engine/tasks/t1/run", by, approved).0, 403, "{by:?}");
    }
    assert_eq!(server.ask("POST", "/api/task-engine/tasks/t2/run", phone, approved), (200, task.clone()));
    assert_eq!(server.ask("POST", "/api/task-engine/tasks/t3/run", pc, approved), (200, task.clone()));
    assert_eq!(server.ask("POST", "/api/task-engine/tasks/t1/skip", phone, r#"{"note":"x"}"#), (403, refused("Only the app on this computer words a skip.")));
    assert_eq!(server.ask("POST", "/api/task-engine/tasks/t1/skip", pc, r#"{"note":"Replaced by t2."}"#), (200, task.clone()));
    assert_eq!(server.ask("POST", "/api/task-engine/call/recheckSensitivity", phone, "").0, 403);
    assert_eq!(server.ask("POST", "/api/task-engine/call/recheckSensitivity", pc, ""), (200, task.clone()));
    assert_eq!(server.ask("POST", "/api/task-engine/tasks/t1/run", phone, ""), (200, task.clone()));
    assert_eq!(server.ask("POST", "/api/task-engine/tasks/t1/stop", None, ""), (200, r#"{"stopped":true}"#.to_string()));
    assert_eq!(server.ask("POST", "/api/task-engine/tasks/t1/queue", phone, ""), (200, task.clone()));
    assert_eq!(server.ask("POST", "/api/task-engine/run-answer", phone, r#"{"requestId":"message","decision":"allow"}"#), (200, ok.clone()));
    assert_eq!(server.ask("POST", "/api/task-engine/run-answer", pc, r#"{"requestId":"old","decision":"yes"}"#), (410, refused("That ask has expired or was already answered. Ask again.")));
    assert_eq!(server.ask("POST", "/api/task-engine/tasks/t1/answer", pc, r#"{"requestId":"open","decision":"sure"}"#), (200, ok.clone()));
    assert_eq!(server.ask("POST", "/api/task-engine/tasks/t1/answer", pc, r#"{"requestId":"late","decision":"allow"}"#), (410, refused("That step is no longer waiting.")));
    assert_eq!(server.ask("POST", "/api/task-engine/tasks/t1/answer", pc, r#"{"decision":"deny","decision":"allow"}"#).0, 400);
    assert_eq!(server.ask("POST", "/api/task-engine/tasks/t1/reassign", None, r#"{"to":"root"}"#).0, 400);
    assert_eq!(server.ask("POST", "/api/task-engine/codex/check", None, ""), (404, refused("Codex is not available here.")));
    assert_eq!(server.ask("DELETE", "/api/task-engine/step-rules", pc, ""), (400, refused("Which rule?")));
    let cleaned = r#"{"dryRun":true,"kept":2,"removed":[{"name":"task-1","reason":"merged","branch":"codex/t1"}]}"#;
    assert_eq!(server.ask("POST", "/api/task-engine/worktree-cleanup", phone, "{}"), (200, cleaned.to_string()));
    let whole = r#"{"dryRun":true,"kept":2,"removed":[{"name":"task-1","reason":"merged","branch":"codex/t1","path":"/home/u/w/task-1"}]}"#;
    assert_eq!(server.ask("POST", "/api/task-engine/worktree-cleanup", pc, "{}"), (200, whole.to_string()));
    assert_eq!(server.ask("POST", "/api/task-engine/call/fromDrive", pc, r#"{"id":"d1"}"#), (200, task.clone()));
    assert_eq!(server.ask("POST", "/api/task-engine/call/answerRun", pc, "").0, 404);

    {
        let calls = fake.calls.lock().unwrap();
        assert!(calls.contains(&Call::State { here: true, tz: Some(-120.0) }));
        assert!(calls.contains(&Call::Add { input: Value::Obj(vec![("title".into(), Value::text("a")), ("goal".into(), Value::text("b"))]) }));
        assert!(calls.contains(&Call::Run { id: "t1".into(), here: false }), "a phone's Run is not this computer's");
        let made = Value::parse(r#"{"title":"c","goal":"d","paths":["apps/x.ts"],"maxFiles":3,"held":true}"#).unwrap();
        assert!(calls.contains(&Call::Add { input: made }));
        assert_eq!(calls.iter().filter(|c| matches!(c, Call::Add { .. })).count(), 2, "a refused add never reaches the engine");
        assert!(calls.contains(&Call::RunApproved { id: "t2".into(), by: "device-1".into() }));
        assert!(calls.contains(&Call::RunApproved { id: "t3".into(), by: "pc".into() }));
        assert!(!calls.iter().any(|c| matches!(c, Call::Run { id, .. } if id != "t1")), "an answered ask is never a press");
        assert!(calls.contains(&Call::Skip { id: "t1".into(), note: Some("Replaced by t2.".into()) }));
        assert!(calls.iter().any(|c| matches!(c, Call::Method { name: "recheckSensitivity", .. })));
        assert!(calls.contains(&Call::QueueAdd { id: "t1".into(), by: "device-1".into() }));
        assert!(calls.contains(&Call::AnswerRun { request: "old".into(), decision: RunDecision::Deny, by: "pc".into() }), "an unknown word is no");
        assert!(calls.contains(&Call::AnswerStep { id: "t1".into(), request: "open".into(), decision: StepDecision::Deny }));
    }

    // The settings copy: folders held to the app's roots, the project chosen on the computer, never a main branch.
    let copy = |repo: &Path| format!("{{\"settings\":{{\"repo\":{},\"branch\":\"kesher-inbox\"}},\"me\":\"pc-a\"}}", text(repo));
    assert_eq!(server.ask("PUT", "/api/task-engine/settings", phone, &copy(&project)), (403, refused("The project folder is chosen on the computer.")));
    assert!(APP.copy().is_none());
    assert_eq!(server.ask("PUT", "/api/task-engine/settings", pc, &copy(&outside)).0, 503, "outside the roots");
    assert_eq!(server.ask("PUT", "/api/task-engine/settings", pc, &format!("{{\"settings\":{{}},\"worktreesRoot\":{}}}", text(&outside))).0, 503);
    assert_eq!(server.ask("PUT", "/api/task-engine/settings", pc, r#"{"settings":{"branch":"main"}}"#).0, 400);
    for twice in [r#"{"settings":{"branch":"kesher-inbox","branch":"main"}}"#, r#"{"settings":{"claude":{"askRun":true,"askRun":false}}}"#] {
        assert_eq!(server.ask("PUT", "/api/task-engine/settings", pc, twice), (400, refused("settings names each of its members once")), "{twice}");
    }
    assert!(APP.copy().is_none());
    assert_eq!(server.ask("PUT", "/api/task-engine/settings", pc, &copy(&project)), (200, task.clone()));
    assert_eq!(server.ask("PUT", "/api/task-engine/settings", phone, &copy(&project)), (200, task.clone()), "the same project");
    assert_eq!(server.ask("PUT", "/api/task-engine/settings", phone, r#"{"settings":{}}"#).0, 403, "taking it away too");

    // The host channel: a note goes out, the token is held and never echoed.
    assert!(APP.tell("notify", Value::parse(r#"{"title":"x"}"#).unwrap()));
    let (status, answer) = server.ask("POST", "/v1/task-engine", None, r#"{"hello":true,"github":"made-up-token","wait":5}"#);
    assert_eq!((status, answer.as_str()), (200, r#"{"calls":[{"id":1,"name":"notify","args":{"title":"x"}}]}"#));
    assert_eq!(APP.github_token().unwrap().reveal(), "made-up-token");
    assert_eq!(server.ask("POST", "/v1/task-engine", None, r#"{"done":[{"id":1}]}"#), (200, r#"{"calls":[]}"#.to_string()));
    assert_eq!(server.ask("POST", "/v1/task-engine", None, "[]").0, 400);

    seat(None);
    let _ = std::fs::remove_dir_all(&top);
}
