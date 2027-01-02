//! CP9: a hosted chat from end to end over the real hosts, only while kesherd holds `turns.owner`, and nothing lost
//! when the lock goes off, on, off and on again. The model's network is scripted: nothing leaves this test.

use std::collections::VecDeque;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use kesher_core::json::Value;
use kesher_core::model_hosts::chat::{Env, HostModel, NoGate, Transports};
use kesher_core::model_hosts::tools::HostedSource;
use kesher_core::providers::api::{HttpRequest, Transport};
use kesher_core::session_host::drive::{FolderAttachments, NoDocuments, OwnedSessions, Parts, SavedRules, Sessions};
use kesher_core::tasks::app_link::AppLink;
use kesher_core::{serve_with, ServiceStatus};
use kesher_tools::chat_hosts::chat_runners;

const TOKEN: &str = "test-token-0123456789";

#[derive(Default, Clone)]
struct Net {
    sent: Arc<Mutex<Vec<String>>>,
    answers: Arc<Mutex<VecDeque<String>>>,
}

impl Transport for Net {
    fn send(&mut self, request: &HttpRequest, _: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        self.sent.lock().unwrap().push(String::from_utf8_lossy(&request.body).into_owned());
        let body = self.answers.lock().unwrap().pop_front().ok_or("no answer was scripted")?;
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

fn says(text: &str) -> String {
    stream(&format!(r#"{{"content":"{text}"}}"#), "stop")
}

fn builds() -> String {
    stream(r#"{"tool_calls":[{"index":0,"id":"call1","type":"function","function":{"name":"build_executable","arguments":"{\"entry\":\"main.py\"}"}}]}"#, "tool_calls")
}

struct NoRules;

impl SavedRules for NoRules {
    fn list(&self) -> Vec<Value> {
        Vec::new()
    }
    fn change(&self, _: &dyn Fn(&[Value]) -> Vec<Value>) -> Result<(), String> {
        Ok(())
    }
}

struct Setup {
    root: PathBuf,
    data: PathBuf,
    work: PathBuf,
    server: SocketAddr,
    link: &'static AppLink,
    net: Net,
}

impl Setup {
    fn new() -> Setup {
        let root = std::env::temp_dir().join(format!("kesher-turns-owned-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (data, work) = (root.join("app"), root.join("work"));
        fs::create_dir_all(data.join("library/conversations")).unwrap();
        fs::create_dir_all(&work).unwrap();
        fs::write(work.join("main.py"), "print('made-up marker')\n").unwrap();
        let providers = r#"[{"id":"cloud","type":"openai-compatible","baseUrl":"https://api.example.com/v1","apiKey":"sealed:xyz"}]"#;
        fs::write(data.join("config.json"), format!(r#"{{"providers":{providers}}}"#)).unwrap();
        let chat = format!(
            r#"{{"id":"c1","projectId":null,"title":"T","kind":"chat","createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z","modelId":"cloud/m","mode":"ask","workspace":{},"later":{{"kept":true}},"events":[],"messages":[]}}"#,
            Value::Str(work.to_string_lossy().into_owned()).write()
        );
        fs::write(data.join("library/conversations/c1.json"), chat).unwrap();
        let link: &'static AppLink = Box::leak(Box::new(AppLink::new()));
        let hello = r#"{"hello":true,"keys":[{"id":"cloud","type":"openai-compatible","baseUrl":"https://api.example.com/v1","key":"made-up-key-0123456789"}]}"#;
        link.exchange(&Value::parse(hello).unwrap(), Duration::ZERO);
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let server = listener.local_addr().unwrap();
        let status = Arc::new(ServiceStatus::default().app_dir(data.clone()));
        thread::spawn(move || serve_with(listener, Arc::from(TOKEN), Duration::from_secs(60), status));
        Setup { root, data, work, server, link, net: Net::default() }
    }

    fn owner(&self, owner: &str) {
        let data: String = self.data.to_string_lossy().bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect();
        let body = format!(r#"{{"owner":"{owner}"}}"#);
        let mut s = TcpStream::connect(self.server).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(30))).unwrap();
        s.write_all(format!("POST /api/turns/owner HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\nx-kesher-data: {data}\r\nContent-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).unwrap();
        let mut out = String::new();
        let _ = s.read_to_string(&mut out);
        assert!(out.starts_with("HTTP/1.1 200") && out.contains(&format!(r#""owner":"{owner}""#)), "{out}");
    }

    fn chats(&self) -> Option<Arc<OwnedSessions>> {
        let env = Env { app: self.data.clone(), username: None, home: None, keys: Box::new(self.link), transports: Box::new(self.net.clone()), gate: Box::new(NoGate) };
        OwnedSessions::open(&self.data, Parts {
            model: Arc::new(HostModel::new(env)),
            tools: Box::new(HostedSource::new(chat_runners(|_| None, |_| None))),
            rules: Arc::new(NoRules),
            attachments: Box::new(FolderAttachments(Box::new(NoDocuments))),
            checkpoints: self.data.join("checkpoints"),
        })
    }

    fn file(&self) -> Value {
        Value::parse(&fs::read_to_string(self.data.join("library/conversations/c1.json")).unwrap()).unwrap()
    }

    /// The chat as the app writes it: the whole file, with another `updatedAt`.
    fn app_adds(&self, said: &str) {
        let mut chat = self.file();
        let Value::Obj(members) = &mut chat else { panic!("no chat") };
        for (key, value) in members {
            match (key.as_str(), value) {
                ("messages", Value::Arr(messages)) => messages.push(Value::parse(&format!(r#"{{"role":"user","content":"{said}"}}"#)).unwrap()),
                ("updatedAt", value) => *value = Value::text("2030-01-01T00:00:00.000Z"),
                _ => {}
            }
        }
        fs::write(self.data.join("library/conversations/c1.json"), chat.write()).unwrap();
    }
}

impl Drop for Setup {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn message(chats: &Sessions, body: &str) -> u16 {
    chats.message("c1", &Value::parse(body).unwrap()).0
}

/// The members of each event of one type.
fn events<'a>(chat: &'a Value, kind: &str) -> Vec<&'a Value> {
    let Some(Value::Arr(all)) = chat.get("events") else { return Vec::new() };
    all.iter().filter(|e| e.get("type").and_then(Value::as_str) == Some(kind)).collect()
}

fn until<T>(mut look: impl FnMut() -> Option<T>) -> T {
    let end = Instant::now() + Duration::from_secs(20);
    loop {
        if let Some(found) = look() {
            return found;
        }
        assert!(Instant::now() < end, "it never came");
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_chat_runs_only_while_kesherd_holds_the_turns_and_nothing_is_lost() {
    let s = Setup::new();
    let before = s.file();
    assert!(s.chats().is_none(), "the app has the turns");
    s.owner("kesherd");
    let first = s.chats().unwrap();

    // A turn with an attached file and a tool that needs a card, which is refused.
    s.net.answers.lock().unwrap().extend([builds(), says("not built")]);
    assert_eq!(first.with(|c| message(c, r#"{"text":"build it [Attached: main.py]"}"#)), Some(200));
    let card = until(|| events(&s.file(), "approval_request").first().map(|e| e.get("requestId").and_then(Value::as_str).unwrap().to_string()));
    let deny = Value::parse(r#"{"decision":"deny"}"#).unwrap();
    assert_eq!(first.with(|c| c.approval("c1", &card, &deny, true, &Value::Obj(Vec::new())).0), Some(200));
    assert_eq!(first.with(|c| c.wait("c1", Duration::from_secs(20))), Some(true));
    assert!(s.net.sent.lock().unwrap()[0].contains("made-up marker"), "the attached file went with the message");
    assert!(!s.work.join("dist").exists(), "the refused tool did not run");

    // What only the app can do is not taken.
    let held = s.file().write();
    assert_eq!(first.with(|c| message(c, r#"{"text":"weather in Haifa today","web":true}"#)), Some(503));
    assert_eq!(first.with(|c| message(c, r#"{"text":"read [Attached: ../app/config.json]"}"#)), Some(503));
    assert_eq!(s.file().write(), held);

    // Off: kesherd does nothing more, and what the app writes stays.
    s.owner("app");
    assert!(first.with(|c| message(c, r#"{"text":"late"}"#)).is_none() && s.chats().is_none());
    s.app_adds("written by the app");

    // On again: the chat goes on from the app's file. Off again.
    s.owner("kesherd");
    let second = s.chats().unwrap();
    s.net.answers.lock().unwrap().push_back(says("still here"));
    assert_eq!(second.with(|c| message(c, r#"{"text":"and now"}"#)), Some(200));
    assert_eq!(second.with(|c| c.wait("c1", Duration::from_secs(20))), Some(true));
    s.owner("app");
    assert!(first.with(|_| ()).is_none() && second.with(|_| ()).is_none());

    let chat = s.file();
    for key in ["id", "title", "kind", "createdAt", "modelId", "mode", "workspace", "later"] {
        assert_eq!(chat.get(key), before.get(key), "{key}");
    }
    let said: Vec<_> = events(&chat, "user").iter().filter_map(|e| e.get("text").and_then(Value::as_str)).collect();
    assert_eq!(said, ["build it [Attached: main.py]", "and now"]);
    let messages = chat.get("messages").unwrap().write();
    for part in ["build it", "made-up marker", "not built", "written by the app", "and now", "still here"] {
        assert!(messages.contains(part), "{part}: {messages}");
    }
    assert!(!chat.write().contains("made-up-key"));
}
