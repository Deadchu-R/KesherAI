//! CP9-c: the model a hosted chat asks. Made-up keys and scripted servers: nothing leaves this test.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use kesher_core::agent::api::{AgentMessage, ModelReply, ModelRequest, Role};
use kesher_core::json::{Value, Wire};
use kesher_core::model_hosts::chat::{Env, HostModel, LocalGate, NoGate, Transports};
use kesher_core::model_hosts::choice::NOT_ASKABLE;
use kesher_core::providers::api::{HttpRequest, Transport};
use kesher_core::tasks::app_link::AppLink;
use kesher_core::tasks::keys::{APP_CLOSED, NO_KEY};
use kesher_core::turns::chat_run::ChatModel;

const KEY: &str = "made-up-key-0123456789";

#[derive(Default, Clone)]
struct Net {
    sent: Arc<Mutex<Vec<HttpRequest>>>,
    answers: Arc<Mutex<VecDeque<(u16, String)>>>,
}

impl Transport for Net {
    fn send(&mut self, request: &HttpRequest, _: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        self.sent.lock().unwrap().push(request.clone());
        let (status, body) = self.answers.lock().unwrap().pop_front().ok_or("no answer was scripted")?;
        on_bytes(body.as_bytes());
        Ok(status)
    }
}

impl Transports for Net {
    fn open(&self, _: &str) -> Result<Box<dyn Transport>, String> {
        Ok(Box::new(self.clone()))
    }
}

struct Open;

impl LocalGate for Open {
    fn enter(&self, _: &str, _: &AtomicBool) -> Result<Box<dyn Send>, String> {
        Ok(Box::new(()))
    }
}

fn openai(text: &str) -> (u16, String) {
    (200, format!("data: {{\"choices\":[{{\"delta\":{{\"content\":\"{text}\"}},\"finish_reason\":\"stop\"}}]}}\n\ndata: [DONE]\n\n"))
}

const CONNECTIONS: &str = r#"[
 {"id":"cloud","type":"openai-compatible","baseUrl":"https://api.example.com/v1","apiKey":"sealed:xyz"},
 {"id":"gemini","type":"openai-compatible","baseUrl":"https://g.example.com/v1","apiKey":"sealed:xyz"},
 {"id":"claude","type":"anthropic","apiKey":"sealed:xyz"},
 {"id":"engine","type":"local-engine","baseUrl":"http://127.0.0.1:8080/v1"}
]"#;

/// A request as it left: the address, the headers and the body.
type Sent = (String, Vec<(String, String)>, String);

/// An app data folder, an app that handed over a key for each cloud connection, and a scripted network.
struct Setup {
    app: PathBuf,
    link: &'static AppLink,
    net: Net,
}

impl Setup {
    fn new(privacy: &str) -> Setup {
        static N: AtomicU64 = AtomicU64::new(0);
        let app = std::env::temp_dir().join(format!("kesher-model-hosts-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&app).unwrap();
        std::fs::write(app.join("config.json"), format!(r#"{{"providers":{CONNECTIONS},"privacy":{privacy}}}"#)).unwrap();
        let link: &'static AppLink = Box::leak(Box::new(AppLink::new()));
        let key = |id: &str, kind: &str, url: Option<&str>| {
            let url = url.map_or(String::new(), |u| format!(r#""baseUrl":"{u}","#));
            format!(r#"{{"id":"{id}","type":"{kind}",{url}"key":"{KEY}"}}"#)
        };
        let keys = [key("cloud", "openai-compatible", Some("https://api.example.com/v1")), key("gemini", "openai-compatible", Some("https://g.example.com/v1")), key("claude", "anthropic", None)];
        let hello = Value::parse(&format!(r#"{{"hello":true,"keys":[{}]}}"#, keys.join(","))).unwrap();
        link.exchange(&hello, Duration::ZERO);
        Setup { app, link, net: Net::default() }
    }

    fn model(&self, record: &str, gate: Box<dyn LocalGate>) -> Arc<dyn ChatModel> {
        let env = Env { app: self.app.clone(), username: Some("dana".into()), home: Some("/home/dana".into()), keys: Box::new(self.link), transports: Box::new(self.net.clone()), gate };
        HostModel::new(env).for_chat(&Value::parse(record).unwrap()).unwrap()
    }

    fn ask(&self, record: &str, said: &str, answers: &[(u16, String)]) -> Result<ModelReply, String> {
        self.net.answers.lock().unwrap().extend(answers.iter().cloned());
        let message = AgentMessage::from_value(&Value::parse(&format!(r#"{{"role":"user","content":{}}}"#, Value::text(said).write())).unwrap()).unwrap();
        assert_eq!(message.role, Role::User);
        let request = ModelRequest { messages: vec![message], tools: vec![], max_tokens: None, json_schema: None, thinking_budget: None, temperature: None };
        self.model(record, Box::new(NoGate)).turn(&request, &AtomicBool::new(false))
    }

    fn sent(&self) -> Vec<Sent> {
        self.net.sent.lock().unwrap().drain(..).map(|r| (r.url, r.headers, String::from_utf8(r.body).unwrap())).collect()
    }
}

impl Drop for Setup {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.app);
    }
}

fn header<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
}

#[test]
fn the_chats_model_is_asked_with_the_handed_over_key() {
    let s = Setup::new("{}");
    let reply = s.ask(r#"{"modelId":"cloud/org/model"}"#, "hi", &[openai("hello")]).unwrap();
    assert_eq!(reply.text, "hello");
    let sent = s.sent();
    assert_eq!(sent[0].0, "https://api.example.com/v1/chat/completions");
    assert_eq!(header(&sent[0].1, "authorization"), Some(format!("Bearer {KEY}").as_str()));
    assert!(sent[0].2.contains(r#""model":"org/model""#) && !sent[0].2.contains("sealed") && !sent[0].2.contains(KEY));
}

#[test]
fn an_anthropic_connection_is_asked_in_its_own_words() {
    let s = Setup::new("{}");
    let events = [r#"{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}"#, r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"shalom"}}"#, r#"{"type":"message_stop"}"#];
    let body: String = events.iter().map(|e| format!("data: {e}\n\n")).collect();
    assert_eq!(s.ask(r#"{"modelId":"claude/m"}"#, "hi", &[(200, body)]).unwrap().text, "shalom");
    let sent = s.sent();
    assert_eq!(sent[0].0, "https://api.anthropic.com/v1/messages");
    assert_eq!(header(&sent[0].1, "x-api-key"), Some(KEY));
}

#[test]
fn nothing_is_sent_without_the_app_or_with_another_address() {
    let s = Setup::new("{}");
    let changed = CONNECTIONS.replace("api.example.com", "elsewhere.example.com");
    std::fs::write(s.app.join("config.json"), format!(r#"{{"providers":{changed}}}"#)).unwrap();
    assert_eq!(s.ask(r#"{"modelId":"cloud/m"}"#, "hi", &[]).unwrap_err(), NO_KEY);
    std::fs::write(s.app.join("config.json"), format!(r#"{{"providers":{CONNECTIONS}}}"#)).unwrap();
    s.link.exchange(&Value::parse(r#"{"bye":true}"#).unwrap(), Duration::ZERO);
    for id in ["cloud/m", "claude/m"] {
        assert_eq!(s.ask(&format!(r#"{{"modelId":"{id}"}}"#), "hi", &[]).unwrap_err(), APP_CLOSED, "{id}");
    }
    for record in ["{}", r#"{"modelId":"other/m"}"#, r#"{"modelId":"freecloud/pool"}"#] {
        assert_eq!(s.ask(record, "hi", &[]).unwrap_err(), NOT_ASKABLE, "{record}");
    }
    assert!(s.sent().is_empty());
}

#[test]
fn an_error_never_repeats_the_key() {
    let s = Setup::new("{}");
    let long = "x".repeat(290);
    for said in [format!("bad key {KEY}!"), format!("{long}{KEY}")] {
        for (id, _) in [("cloud/m", 0), ("claude/m", 1)] {
            let error = s.ask(&format!(r#"{{"modelId":"{id}"}}"#), "hi", &[(401, said.clone())]).unwrap_err();
            assert!(error.contains("401") && !error.contains("made-up-k"), "{id}: {error}");
        }
    }
}

#[test]
fn a_service_that_trains_gets_what_the_privacy_guard_lets() {
    let secret = "password: hunter2-Zebra!9 ok";
    let s = Setup::new(r#"{"mode":"block-training-providers","neverSend":["project zebra"]}"#);
    let error = s.ask(r#"{"modelId":"gemini/m"}"#, "about project zebra", &[]).unwrap_err();
    assert!(error.starts_with("Privacy guard: blocked."), "{error}");
    assert!(s.sent().is_empty());
    let s = Setup::new(r#"{"mode":"auto-hide","neverSend":["project zebra"]}"#);
    s.ask(r#"{"modelId":"gemini/m"}"#, &format!("{secret}\nabout project zebra"), &[openai("ok")]).unwrap();
    let body = s.sent().remove(0).2;
    assert!(!body.to_lowercase().contains("zebra") && !body.contains("hunter2"), "{body}");
    // A code folder without the user's yes does not go to it at all.
    let code = r#"{"modelId":"gemini/m","kind":"code","workspace":"/p"}"#;
    assert!(s.ask(code, "hi", &[]).unwrap_err().starts_with("Privacy guard: blocked."));
    assert!(s.sent().is_empty());
    // A service that does not train gets the words as they are.
    s.ask(r#"{"modelId":"cloud/m"}"#, "project zebra", &[openai("ok")]).unwrap();
    assert!(s.sent().remove(0).2.contains("project zebra"));
}

#[test]
fn a_model_of_this_computer_waits_for_a_gate() {
    let s = Setup::new("{}");
    let error = s.ask(r#"{"modelId":"engine/m"}"#, "hi", &[]).unwrap_err();
    assert!(error.contains("Open KesherAI"), "{error}");
    assert!(s.sent().is_empty());
    s.net.answers.lock().unwrap().push_back(openai("local"));
    let request = ModelRequest { messages: vec![], tools: vec![], max_tokens: None, json_schema: None, thinking_budget: None, temperature: None };
    let model = s.model(r#"{"modelId":"engine/m"}"#, Box::new(Open));
    assert_eq!(model.turn(&request, &AtomicBool::new(false)).unwrap().text, "local");
    // No key is sent where the connection has none.
    assert_eq!(header(&s.sent()[0].1, "authorization"), None);
}

#[test]
fn business_mode_and_an_unread_code_folder_hold_here_too() {
    let s = Setup::new("{}");
    std::fs::write(s.app.join("policy.json"), r#"{"business":{"enabled":true,"allowed":["claude"]}}"#).unwrap();
    let error = s.ask(r#"{"modelId":"cloud/m"}"#, "hi", &[]).unwrap_err();
    assert!(error.contains("business mode"), "{error}");
    std::fs::remove_file(s.app.join("policy.json")).unwrap();
    // The folder is the project's, which is not read here: nothing goes to a service that trains, whatever is allowed.
    let s = Setup::new(r#"{"codeToTraining":true}"#);
    let error = s.ask(r#"{"modelId":"gemini/m","kind":"code","projectId":"p"}"#, "hi", &[]).unwrap_err();
    assert!(error.starts_with("Privacy guard: blocked."), "{error}");
    assert!(s.sent().is_empty());
}
