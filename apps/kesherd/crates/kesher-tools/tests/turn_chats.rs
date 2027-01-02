//! CP9: a hosted chat through the routes of `kesherd` (`/api/turns/chats`): a message, a turn with a reading tool, then
//! changes, a command and a question answered through their cards, and nothing while the app has the turns or when the
//! caller has not checked the run. The model's network is scripted.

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
use kesher_core::model_hosts::chat::{Env, HostModel, NoGate, Transports};
use kesher_core::model_hosts::records::RunRecords;
use kesher_core::model_hosts::tools::HostedSource;
use kesher_core::providers::api::{HttpRequest, Transport};
use kesher_core::session_host::drive::{FolderAttachments, NoDocuments, NoSavedRules, Parts};
use kesher_core::tasks::app_link::AppLink;
use kesher_core::{seat_turns, serve_with, ServiceStatus};
use kesher_tools::chat_hosts::chat_runners;

const TOKEN: &str = "test-token-0123456789";

#[derive(Default, Clone)]
struct Net {
    sent: Arc<Mutex<Vec<String>>>,
    answers: Arc<Mutex<VecDeque<String>>>,
    /// Held by the test to keep a run going.
    hold: Arc<Mutex<()>>,
    /// Held by the test to keep an answer half written: at the `|` of its body.
    half: Arc<Mutex<()>>,
}

impl Transport for Net {
    fn send(&mut self, request: &HttpRequest, _: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        self.sent.lock().unwrap().push(String::from_utf8_lossy(&request.body).into_owned());
        let body = self.answers.lock().unwrap().pop_front().ok_or("no answer was scripted")?;
        drop(self.hold.lock().unwrap());
        let (first, rest) = body.split_once('|').unwrap_or((&body, ""));
        on_bytes(first.as_bytes());
        drop(self.half.lock().unwrap());
        on_bytes(rest.as_bytes());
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
fn a_message_runs_through_the_routes_only_under_the_lock() {
    let root = std::env::temp_dir().join(format!("kesher-turn-chats-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let (data, work) = (root.join("app"), root.join("work"));
    fs::create_dir_all(data.join("library/conversations")).unwrap();
    fs::create_dir_all(&work).unwrap();
    fs::write(work.join("main.py"), "print('made-up marker')\n").unwrap();
    let providers = r#"[{"id":"cloud","type":"openai-compatible","baseUrl":"https://api.example.com/v1","apiKey":"sealed:xyz"}]"#;
    fs::write(data.join("config.json"), format!(r#"{{"providers":{providers}}}"#)).unwrap();
    // The folders the app says its chats work in; the temporary folder may be under the home folder, which is fine.
    fs::write(data.join("kesherd-roots.json"), format!(r#"{{"roots":[{}]}}"#, Value::Str(work.to_string_lossy().into_owned()).write())).unwrap();
    let folder = Value::Str(work.to_string_lossy().into_owned()).write();
    let chat = format!(r#"{{"id":"c1","projectId":null,"title":"T","kind":"chat","createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z","modelId":"cloud/m","mode":"ask","workspace":{folder},"events":[],"messages":[]}}"#);
    let file = data.join("library/conversations/c1.json");
    fs::write(&file, &chat).unwrap();

    // As the app starts kesherd; this binary has one test, so nothing else reads the environment now.
    std::env::set_var("KESHERD_TOKEN", TOKEN);
    let link: &'static AppLink = Box::leak(Box::new(AppLink::new()));
    let hello = r#"{"hello":true,"keys":[{"id":"cloud","type":"openai-compatible","baseUrl":"https://api.example.com/v1","key":"made-up-key-0123456789"}]}"#;
    link.exchange(&Value::parse(hello).unwrap(), Duration::ZERO);
    let net = Net::default();
    let (seated, app) = (net.clone(), data.clone());
    seat_turns(Box::new(move |data| Parts {
        model: Arc::new(HostModel::new(Env { app: app.clone(), username: None, home: None, keys: Box::new(link), transports: Box::new(seated.clone()), gate: Box::new(NoGate) })),
        tools: Box::new(HostedSource::new(chat_runners(|_| None, {
            let data = data.to_path_buf();
            move |chat| RunRecords::new(&data, chat)
        }))),
        rules: Arc::new(NoSavedRules),
        attachments: Box::new(FolderAttachments(Box::new(NoDocuments))),
        checkpoints: data.join("checkpoints"),
    }));
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let server = listener.local_addr().unwrap();
    let status = Arc::new(ServiceStatus::default().app_dir(data.clone()));
    thread::spawn(move || serve_with(listener, Arc::from(TOKEN), Duration::from_secs(60), status));
    let ask = |method: &str, path: &str, headers: &str, body: &str| ask(server, &data, method, path, headers, body);

    let clear = "x-kesher-clear: hooks,guard,gate\r\n";
    let all = format!("{clear}x-kesher-folder: {}\r\n", encoded(&work.to_string_lossy()));
    let said = r#"{"text":"what is in main.py"}"#;
    let send = "/api/turns/chats/c1/messages";
    assert_eq!(ask("POST", send, &all, said).0, 503, "the app has the turns");
    assert_eq!(ask("GET", "/api/turns/chats/c1", "", "").0, 503);
    assert_eq!(ask("POST", "/api/turns/owner", "", r#"{"owner":"kesherd"}"#).0, 200);

    assert_eq!(ask("POST", send, &format!("x-kesher-folder: {}\r\n", encoded(&work.to_string_lossy())), said).0, 503, "nothing was checked");
    assert_eq!(ask("POST", send, clear, said).0, 503, "the chat's folder was not checked");
    assert_eq!(ask("POST", send, &all, r#"{"text":" "}"#).0, 400);
    assert_eq!(fs::read_to_string(&file).unwrap(), chat, "nothing was taken");
    // A task's run and a chat with a goal are declined whatever the caller states.
    for (id, member) in [("c2", r#""run":{"status":"working"}"#), ("c3", r#""goal":{"text":"made-up goal"}"#)] {
        let marked = chat.replace(r#""id":"c1""#, &format!(r#""id":"{id}",{member}"#));
        fs::write(data.join(format!("library/conversations/{id}.json")), marked).unwrap();
        assert_eq!(ask("POST", &format!("/api/turns/chats/{id}/messages"), &all, said).0, 503, "{id}");
    }

    let read = r#"{"tool_calls":[{"index":0,"id":"call1","type":"function","function":{"name":"read_file","arguments":"{\"path\":\"main.py\"}"}}]}"#;
    net.answers.lock().unwrap().extend([stream(read, "tool_calls"), stream(r#"{"content":"it prints"}"#, "stop")]);
    let held = net.hold.lock().unwrap();
    let (status, body) = ask("POST", send, &all, said);
    assert_eq!(status, 200, "{body:?}");
    let (status, body) = ask("POST", send, &all, said);
    assert_eq!(status, 409, "nothing waits in a queue: {body:?}");
    drop(held);
    let end = Instant::now() + Duration::from_secs(20);
    let view = loop {
        let (status, view) = ask("GET", "/api/turns/chats/c1", "", "");
        assert_eq!(status, 200, "{view:?}");
        if view.get("status").and_then(Value::as_str) == Some("idle") && view.write().contains("it prints") {
            break view;
        }
        assert!(Instant::now() < end, "{view:?}");
        thread::sleep(Duration::from_millis(20));
    };
    let sent = net.sent.lock().unwrap().clone();
    assert!(sent[1].contains("made-up marker"), "the file was read");
    assert!(!sent[0].contains("web_fetch"), "the chat's web settings are not known");
    let Some(Value::Arr(events)) = view.get("events") else { panic!("no events") };
    let last = events.iter().filter_map(|e| e.get("seq").and_then(Value::as_f64)).fold(0.0, f64::max);
    let (_, later) = ask("GET", &format!("/api/turns/chats/c1?after={last}"), "", "");
    assert_eq!(later.get("events"), Some(&Value::Arr(Vec::new())));
    assert_eq!(ask("POST", "/api/turns/chats/c1/stop", "", "").0, 200);

    // The app's prompt goes before the conversation and is not kept; the text is told while it is written.
    let delta = |text: &str| format!("data: {{\"choices\":[{{\"delta\":{{\"content\":\"{text}\"}}}}]}}\n\n");
    net.answers.lock().unwrap().push_back(format!("{}|{}", delta("half of "), stream(r#"{"content":"it"}"#, "stop")));
    let held = net.half.lock().unwrap();
    assert_eq!(ask("POST", send, &all, r#"{"text":"slowly","system":"made-up app prompt"}"#).0, 200);
    let end = Instant::now() + Duration::from_secs(20);
    loop {
        let (_, view) = ask("GET", "/api/turns/chats/c1", "", "");
        if view.get("writing").and_then(|w| w.get("text")).and_then(Value::as_str) == Some("half of ") {
            break;
        }
        assert!(Instant::now() < end, "{view:?}");
        thread::sleep(Duration::from_millis(20));
    }
    drop(held);
    loop {
        let (_, view) = ask("GET", "/api/turns/chats/c1", "", "");
        if view.get("status").and_then(Value::as_str) == Some("idle") {
            assert!(view.get("writing").is_none() && view.write().contains("half of it"), "{view:?}");
            break;
        }
        assert!(Instant::now() < end, "{view:?}");
        thread::sleep(Duration::from_millis(20));
    }
    let asked = net.sent.lock().unwrap().last().unwrap().clone();
    assert!(asked.find("made-up app prompt").unwrap() < asked.find("slowly").unwrap(), "{asked}");
    assert!(!fs::read_to_string(&file).unwrap().contains("made-up app prompt"));

    // A chat set to run everything: each change and command still gets a card.
    let auto = chat.replace(r#""id":"c1""#, r#""id":"c4""#).replace(r#""mode":"ask""#, r#""mode":"auto""#);
    fs::write(data.join("library/conversations/c4.json"), auto).unwrap();
    let call = |name: &str, arguments: &str| {
        let arguments = Value::Str(arguments.to_string()).write();
        stream(&format!(r#"{{"tool_calls":[{{"index":0,"id":"k-{name}","type":"function","function":{{"name":"{name}","arguments":{arguments}}}}}]}}"#), "tool_calls")
    };
    net.answers.lock().unwrap().extend([
        call("write_file", r#"{"path":"made.txt","content":"made-up words"}"#),
        call("run_command", r#"{"command":"echo made-up-output"}"#),
        call("run_command", r#"{"command":"echo never > refused.txt"}"#),
        call("ask_user", r#"{"question":"Which made-up color?","options":["red","blue"]}"#),
        stream(r#"{"content":"all done"}"#, "stop"),
    ]);
    assert_eq!(ask("POST", "/api/turns/chats/c4/messages", &all, r#"{"text":"make the file"}"#).0, 200);
    let base = "/api/turns/chats/c4";
    let until = |what: &str| {
        let end = Instant::now() + Duration::from_secs(20);
        loop {
            let (status, view) = ask("GET", base, "", "");
            assert_eq!(status, 200, "{view:?}");
            let first = match view.get(what) {
                Some(Value::Arr(ids)) => ids.first().and_then(Value::as_str).map(str::to_string),
                _ => view.get("status").and_then(Value::as_str).filter(|s| *s == what).map(str::to_string),
            };
            if let Some(first) = first {
                return (first, view);
            }
            assert!(Instant::now() < end, "{view:?}");
            thread::sleep(Duration::from_millis(20));
        }
    };

    let (write, view) = until("pendingApprovals");
    assert!(view.write().contains("made.txt") && !work.join("made.txt").exists(), "asked before the write");
    let path = format!("{base}/approvals/{write}");
    for refused in [r#"{"decision":"always","local":true}"#, r#"{"decision":"allow","grant":"day","local":true}"#, r#"{"decision":"allow","edit":"x","local":true}"#] {
        assert_eq!(ask("POST", &path, &all, refused).0, 400, "{refused}");
    }
    let yes = r#"{"decision":"allow","local":true}"#;
    assert_eq!(ask("POST", &path, "", yes).0, 503, "a yes needs the run checked again");
    assert_eq!(ask("POST", &path, clear, yes).0, 503, "and the chat's folder");
    assert!(!work.join("made.txt").exists());
    assert_eq!(ask("POST", &path, &all, yes).0, 200);

    // The command: high risk from another device is refused, from this computer it runs.
    let (command, _) = loop {
        let (card, view) = until("pendingApprovals");
        if card != write {
            break (card, view);
        }
        thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(fs::read_to_string(work.join("made.txt")).unwrap(), "made-up words");
    assert_eq!(ask("POST", &format!("{base}/approvals/{command}"), &all, yes).0, 200);

    // A no needs no statement, and the command does not run.
    let (refused, view) = loop {
        let (card, view) = until("pendingApprovals");
        if card != command {
            break (card, view);
        }
        thread::sleep(Duration::from_millis(20));
    };
    assert!(view.write().contains("made-up-output\\n"), "the command's output: {view:?}");
    assert_eq!(ask("POST", &format!("{base}/approvals/{refused}"), "", r#"{"decision":"deny"}"#).0, 200);

    let (question, _) = until("pendingQuestions");
    assert!(!work.join("refused.txt").exists());
    let answers = format!("{base}/answers/{question}");
    assert_eq!(ask("POST", &answers, "", r#"{"text":"blue"}"#).0, 503);
    assert_eq!(ask("POST", &answers, &all, r#"{"text":"blue"}"#).0, 200);
    let (_, view) = until("idle");
    assert!(view.write().contains("all done"), "{view:?}");
    assert!(net.sent.lock().unwrap().last().unwrap().contains("blue"));
    // The change is on record for the app's Undo.
    assert!(fs::read_dir(data.join("undo/c4")).unwrap().next().is_some());

    // Stop closes a waiting card as a no.
    net.answers.lock().unwrap().push_back(call("write_file", r#"{"path":"late.txt","content":"x"}"#));
    assert_eq!(ask("POST", "/api/turns/chats/c4/messages", &all, r#"{"text":"one more"}"#).0, 200);
    let (late, _) = until("pendingApprovals");
    assert_eq!(ask("POST", &format!("{base}/stop"), "", "").0, 200);
    until("idle");
    let (_, body) = ask("POST", &format!("{base}/approvals/{late}"), &all, yes);
    assert_eq!(body.get("decision").and_then(Value::as_str), Some("deny"), "a late yes changes nothing: {body:?}");
    assert!(!work.join("late.txt").exists());

    // Another device: a yes to a high-risk command is refused, and with that setting off it needs the number.
    fs::create_dir_all(work.join("keep")).unwrap();
    net.answers.lock().unwrap().extend([call("run_command", r#"{"command":"rm -rf keep"}"#), stream(r#"{"content":"left it"}"#, "stop")]);
    assert_eq!(ask("POST", "/api/turns/chats/c4/messages", &all, r#"{"text":"remove it"}"#).0, 200);
    let (risky, _) = until("pendingApprovals");
    let path = format!("{base}/approvals/{risky}");
    // A caller that says nothing of itself is another device, with both phone settings on.
    for remote in [r#"{"decision":"allow"}"#, r#"{"decision":"allow","local":"true"}"#, r#"{"decision":"allow","facts":{"numberMatch":false}}"#] {
        let (status, body) = ask("POST", &path, &all, remote);
        assert_eq!(status, 403, "{remote}: {body:?}");
    }
    let (status, shown) = ask("GET", &format!("{path}/match?blockHighRiskPhone=false"), "", "");
    assert_eq!(status, 200, "{shown:?}");
    assert!(shown.get("required") == Some(&Value::Bool(true)) && shown.get("code").is_none(), "the code stays on this computer: {shown:?}");
    let (status, body) = ask("POST", &path, &all, r#"{"decision":"allow","facts":{"blockHighRiskPhone":false}}"#);
    assert_eq!(status, 428, "{body:?}");
    let (status, body) = ask("POST", &path, &all, r#"{"decision":"allow","match":"no","facts":{"blockHighRiskPhone":false}}"#);
    assert_eq!(status, 403, "a wrong number is a no: {body:?}");
    let (_, view) = until("idle");
    assert!(view.write().contains("left it") && work.join("keep").is_dir(), "{view:?}");

    // kesherd's own token is not in a command's environment.
    #[cfg(unix)]
    {
        net.answers.lock().unwrap().extend([call("run_command", r#"{"command":"echo \"token[$KESHERD_TOKEN]\""}"#), stream(r#"{"content":"looked"}"#, "stop")]);
        assert_eq!(ask("POST", "/api/turns/chats/c4/messages", &all, r#"{"text":"look"}"#).0, 200);
        let (card, _) = until("pendingApprovals");
        assert_eq!(ask("POST", &format!("{base}/approvals/{card}"), &all, yes).0, 200);
        let (_, view) = until("idle");
        assert!(view.write().contains("token[]") && view.write().contains("looked"), "{view:?}");
    }

    // "Another answer" needs the run checked, as a message does.
    net.answers.lock().unwrap().push_back(stream(r#"{"content":"said again"}"#, "stop"));
    assert_eq!(ask("POST", &format!("{base}/regenerate"), "", "").0, 503);
    let (status, body) = ask("POST", &format!("{base}/regenerate"), &all, "");
    assert_eq!(status, 200, "{body:?}");
    let end = Instant::now() + Duration::from_secs(20);
    while !until("idle").1.write().contains("said again") {
        assert!(Instant::now() < end);
        thread::sleep(Duration::from_millis(20));
    }
    // Let go: the app may write the file, and kesherd's writes can still be undone.
    assert_eq!(ask("POST", &format!("{base}/release"), "", "").0, 200);
    assert!(fs::read_to_string(data.join("library/conversations/c4.json")).unwrap().contains("said again"));
    let folder_only = format!("x-kesher-folder: {}\r\n", encoded(&work.to_string_lossy()));
    let (status, body) = ask("POST", "/api/conversations/c4/undo", &folder_only, "{}");
    assert_eq!(status, 200, "{body:?}");
    assert!(!work.join("made.txt").exists(), "the write was undone");
    // The app's list of what it works on is not kesherd's.
    assert!(data.join("hosted-working.json").exists() && !data.join("working.json").exists());

    // Off: declined again, and the chat is written.
    assert_eq!(ask("POST", "/api/turns/owner", "", r#"{"owner":"app"}"#).0, 200);
    assert_eq!(ask("POST", send, &all, said).0, 503);
    assert!(fs::read_to_string(&file).unwrap().contains("it prints"));
    let _ = fs::remove_dir_all(&root);
}
