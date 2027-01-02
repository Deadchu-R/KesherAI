//! The chat turns switch, through the routes of `kesherd`: a chat in `auto` mode changes files without a card only with
//! a pass the caller gives for each call; the mode switched during a run counts at the next call; "Always" is answered
//! with the rule the app saves, and a saved rule still needs a pass; a background command runs, and its end is told to
//! the chat only when the run is checked. The model's network is scripted; no web page is opened.
// The commands are shell ones.
#![cfg(unix)]

use std::collections::VecDeque;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use kesher_core::json::Value;
use kesher_core::model_hosts::app_rules::AppRules;
use kesher_core::model_hosts::background::with_background;
use kesher_core::model_hosts::chat::{Env, HostModel, NoGate, Transports};
use kesher_core::model_hosts::records::RunRecords;
use kesher_core::model_hosts::tools::HostedSource;
use kesher_core::providers::api::{HttpRequest, Transport};
use kesher_core::session_host::drive::{FolderAttachments, NoDocuments, Parts};
use kesher_core::tasks::app_link::AppLink;
use kesher_core::{seat_turns, serve_with, ServiceStatus};
use kesher_tools::chat_hosts::chat_runners;
use kesher_tools::chat_web::with_web;
const TOKEN: &str = "test-token-0123456789";

#[derive(Default, Clone)]
struct Net {
    sent: Arc<Mutex<Vec<String>>>,
    answers: Arc<Mutex<VecDeque<String>>>,
    /// Held by the test to keep a run going.
    hold: Arc<Mutex<()>>,
}

impl Transport for Net {
    fn send(&mut self, request: &HttpRequest, _: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        self.sent.lock().unwrap().push(String::from_utf8_lossy(&request.body).into_owned());
        let body = self.answers.lock().unwrap().pop_front().ok_or("no answer was scripted")?;
        drop(self.hold.lock().unwrap());
        on_bytes(body.as_bytes());
        Ok(200)
    }
}

impl Transports for Net {
    fn open(&self, _: &str) -> Result<Box<dyn Transport>, String> {
        Ok(Box::new(self.clone()))
    }
}

fn stream(delta: &str, finish: &str) -> String {
    format!("data: {{\"choices\":[{{\"delta\":{delta},\"finish_reason\":\"{finish}\"}}]}}\n\ndata: [DONE]\n\n")
}

fn encoded(text: &str) -> String {
    text.bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

fn ask(server: SocketAddr, data: &Path, method: &str, path: &str, headers: &str, body: &str) -> (u16, Value) {
    let mut s = TcpStream::connect(server).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(30))).unwrap();
    let data = encoded(&data.to_string_lossy());
    s.write_all(format!("{method} {path} HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\nx-kesher-data: {data}\r\n{headers}Content-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).unwrap();
    let mut out = String::new();
    let _ = s.read_to_string(&mut out);
    let status = out.split(' ').nth(1).and_then(|s| s.parse().ok()).unwrap_or_default();
    (status, out.split_once("\r\n\r\n").and_then(|(_, b)| Value::parse(b)).unwrap_or(Value::Null))
}

#[test]
fn modes_rules_and_background_commands_keep_the_apps_checks() {
    let root = std::env::temp_dir().join(format!("kesher-turn-switch-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let (data, work) = (root.join("app"), root.join("work"));
    fs::create_dir_all(data.join("library/conversations")).unwrap();
    fs::create_dir_all(&work).unwrap();
    let providers = r#"[{"id":"cloud","type":"openai-compatible","baseUrl":"https://api.example.com/v1","apiKey":"sealed:xyz"}]"#;
    let config = |rules: &str| fs::write(data.join("config.json"), format!(r#"{{"providers":{providers},"permissions":{rules}}}"#)).unwrap();
    config("[]");
    fs::write(data.join("kesherd-roots.json"), format!(r#"{{"roots":[{}]}}"#, Value::Str(work.to_string_lossy().into_owned()).write())).unwrap();
    let folder = Value::Str(work.to_string_lossy().into_owned()).write();
    let file = data.join("library/conversations/c1.json");
    fs::write(&file, format!(r#"{{"id":"c1","projectId":null,"title":"T","kind":"chat","createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z","modelId":"cloud/m","mode":"auto","workspace":{folder},"events":[],"messages":[]}}"#)).unwrap();

    std::env::set_var("KESHERD_TOKEN", TOKEN);
    let link: &'static AppLink = Box::leak(Box::new(AppLink::new()));
    let hello = r#"{"hello":true,"keys":[{"id":"cloud","type":"openai-compatible","baseUrl":"https://api.example.com/v1","key":"made-up-key-0123456789"}]}"#;
    link.exchange(&Value::parse(hello).unwrap(), Duration::ZERO);
    let net = Net::default();
    let (seated, app) = (net.clone(), data.clone());
    seat_turns(Box::new(move |data| Parts {
        model: Arc::new(HostModel::new(Env { app: app.clone(), username: None, home: None, keys: Box::new(link), transports: Box::new(seated.clone()), gate: Box::new(NoGate) })),
        tools: Box::new(HostedSource::new(with_web(
            with_background(
                chat_runners(|_| None, {
                    let data = data.to_path_buf();
                    move |chat| RunRecords::new(&data, chat)
                }),
                data,
            ),
            data,
        ))),
        rules: Arc::new(AppRules::new(data)),
        attachments: Box::new(FolderAttachments(Box::new(NoDocuments))),
        checkpoints: data.join("checkpoints"),
    }));
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let server = listener.local_addr().unwrap();
    let status = Arc::new(ServiceStatus::default().app_dir(data.clone()));
    thread::spawn(move || serve_with(listener, Arc::from(TOKEN), Duration::from_secs(60), status));
    let ask = |method: &str, path: &str, headers: &str, body: &str| ask(server, &data, method, path, headers, body);
    let all = format!("x-kesher-clear: hooks,guard,gate\r\nx-kesher-folder: {}\r\nx-kesher-pass: 1\r\n", encoded(&work.to_string_lossy()));
    let base = "/api/turns/chats/c1";
    let call = |id: &str, name: &str, arguments: &str| {
        let arguments = Value::Str(arguments.to_string()).write();
        stream(&format!(r#"{{"tool_calls":[{{"index":0,"id":"{id}","type":"function","function":{{"name":"{name}","arguments":{arguments}}}}}]}}"#), "tool_calls")
    };
    let until = |what: &str| {
        let end = Instant::now() + Duration::from_secs(30);
        loop {
            let (status, view) = ask("GET", base, "", "");
            assert_eq!(status, 200, "{view:?}");
            let found = match view.get(what) {
                Some(Value::Arr(ids)) => ids.first().and_then(Value::as_str).map(str::to_string),
                Some(Value::Bool(true)) => Some(String::new()),
                _ => view.get("status").and_then(Value::as_str).filter(|s| *s == what).map(str::to_string),
            };
            if let Some(found) = found {
                return (found, view);
            }
            assert!(Instant::now() < end, "{what}: {view:?}");
            thread::sleep(Duration::from_millis(10));
        }
    };
    let send = |text: &str| assert_eq!(ask("POST", &format!("{base}/messages"), &all, &format!(r#"{{"text":"{text}"}}"#)).0, 200);
    let pass = |id: &str, ok: bool| ask("POST", &format!("{base}/passes/{id}"), if ok { &all } else { "" }, &format!(r#"{{"ok":{ok}}}"#)).0;

    assert_eq!(ask("POST", "/api/turns/owner", "", r#"{"owner":"kesherd"}"#).0, 200);

    // Auto: no card, but nothing is written before the caller's pass, and a pass needs the run checked.
    net.answers.lock().unwrap().extend([call("k1", "write_file", r#"{"path":"a.txt","content":"one"}"#), call("k2", "write_file", r#"{"path":"b.txt","content":"two"}"#), stream(r#"{"content":"wrote"}"#, "stop")]);
    send("write");
    let (first, view) = until("pendingPasses");
    assert!(!work.join("a.txt").exists() && view.get("pendingApprovals") == Some(&Value::Arr(Vec::new())), "{view:?}");
    assert_eq!(ask("POST", &format!("{base}/passes/{first}"), "", r#"{"ok":true}"#).0, 503);
    assert_eq!(pass(&first, true), 200);
    // The check of the second call fails (a hook was switched on): it keeps its card.
    let second = loop {
        let (id, _) = until("pendingPasses");
        if id != first {
            break id;
        }
    };
    assert_eq!(pass(&second, false), 200);
    let (card, _) = until("pendingApprovals");
    assert!(work.join("a.txt").exists() && !work.join("b.txt").exists());
    assert_eq!(ask("POST", &format!("{base}/approvals/{card}"), "", r#"{"decision":"deny"}"#).0, 200);
    until("idle");

    // The mode switched while a run goes counts at its next call.
    net.answers.lock().unwrap().extend([call("k3", "write_file", r#"{"path":"c.txt","content":"x"}"#), stream(r#"{"content":"asked"}"#, "stop")]);
    {
        let held = net.hold.lock().unwrap();
        send("again");
        assert_eq!(ask("POST", &format!("{base}/settings"), "", r#"{"mode":"ask"}"#).0, 200);
        assert_eq!(ask("POST", &format!("{base}/settings"), "", r#"{"mode":"auto"}"#).0, 503, "a looser mode needs the check");
        assert_eq!(ask("POST", &format!("{base}/settings"), &all, r#"{"title":"x"}"#).0, 400);
        drop(held);
    }
    let (card, view) = until("pendingApprovals");
    assert_eq!(view.get("pendingPasses"), Some(&Value::Arr(Vec::new())));
    // "Always": answered with the rule for the app to save; the settings file is not written here.
    let (status, body) = ask("POST", &format!("{base}/approvals/{card}"), &all, r#"{"decision":"always","scope":"conversation","local":true}"#);
    assert_eq!(status, 200, "{body:?}");
    assert!(body.write().contains(r#""tool":"write_file""#) && body.write().contains("keep"), "{body:?}");
    assert!(!fs::read_to_string(data.join("config.json")).unwrap().contains("write_file"));
    until("idle");
    assert!(work.join("c.txt").exists());

    // A saved rule lets the call through without a card, still only with a pass.
    config(r#"[{"tool":"write_file","scope":"conversation","conversationId":"c1","createdAt":"2026-01-01T00:00:00.000Z"}]"#);
    net.answers.lock().unwrap().extend([call("k4", "write_file", r#"{"path":"d.txt","content":"x"}"#), stream(r#"{"content":"ruled"}"#, "stop")]);
    send("once more");
    let (id, view) = until("pendingPasses");
    assert!(!work.join("d.txt").exists() && view.get("pendingApprovals") == Some(&Value::Arr(Vec::new())));
    assert_eq!(pass(&id, true), 200);
    until("idle");
    assert!(work.join("d.txt").exists());

    // A background command, on a card in `ask`; its end reaches the chat only with the run checked.
    net.answers.lock().unwrap().extend([call("k5", "run_command", r#"{"command":"echo made-up-end","background":true}"#), stream(r#"{"content":"started"}"#, "stop")]);
    send("start it");
    let (card, _) = until("pendingApprovals");
    assert_eq!(ask("POST", &format!("{base}/approvals/{card}"), &all, r#"{"decision":"allow","local":true}"#).0, 200);
    until("idle");
    until("commandsEnded");
    let (_, listed) = ask("GET", &format!("{base}/commands"), "", "");
    assert!(listed.write().contains("echo made-up-end"), "{listed:?}");
    let tools = net.sent.lock().unwrap().last().unwrap().clone();
    assert!(tools.contains("command_output") && tools.contains("web_search") && tools.contains("web_fetch"), "{tools}");
    assert_eq!(ask("POST", &format!("{base}/wake"), "", "{}").0, 503);
    net.answers.lock().unwrap().push_back(stream(r#"{"content":"it ended"}"#, "stop"));
    assert_eq!(ask("POST", &format!("{base}/wake"), &all, "{}").0, 200);
    let (_, view) = until("idle");
    assert!(view.write().contains("Background command finished") && view.write().contains("made-up-end"), "{view:?}");
    assert_eq!(ask("POST", &format!("{base}/wake"), &all, "{}").0, 409);

    // Giving the turns back ends what still runs.
    net.answers.lock().unwrap().extend([call("k6", "run_command", r#"{"command":"sleep 30","background":true}"#), stream(r#"{"content":"sleeping"}"#, "stop")]);
    send("sleep");
    let (card, _) = until("pendingApprovals");
    assert_eq!(ask("POST", &format!("{base}/approvals/{card}"), &all, r#"{"decision":"allow","local":true}"#).0, 200);
    until("idle");
    until("commandsRunning");
    assert_eq!(ask("POST", "/api/turns/owner", "", r#"{"owner":"app"}"#).0, 200);
    assert_eq!(kesher_core::model_hosts::background::active(&data, "c1"), (false, false));
    assert_eq!(ask("GET", &format!("{base}/commands"), "", "").0, 503);
    let _ = fs::remove_dir_all(&root);
}
