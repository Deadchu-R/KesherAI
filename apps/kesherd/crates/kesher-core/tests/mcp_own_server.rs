//! KesherAI's own MCP server with a scripted client and a made-up app: the answers and refusals of mcp-server.ts.

use std::sync::Mutex;

use kesher_core::json::Value;
use kesher_core::mcp::own_app::{download, status, Asker, Extension, Install};
use kesher_core::mcp::own_server::{handle, summarize_events, Host, Passage, Snapshot};

#[derive(Default)]
struct App {
    allow: bool,
    events: Vec<&'static str>,
    pending: Vec<String>,
    did: Mutex<Vec<String>>,
}

impl App {
    fn note(&self, what: String) {
        self.did.lock().unwrap().push(what);
    }

    fn all(&self) -> Vec<Value> {
        self.events.iter().map(|e| Value::parse(e).unwrap()).collect()
    }
}

impl Host for App {
    fn version(&self) -> String {
        "1.2.3".into()
    }
    fn allow_approvals(&self) -> bool {
        self.allow
    }
    fn other_tools(&self) -> Vec<Value> {
        vec![Value::parse(r#"{"name":"kesher_ask"}"#).unwrap()]
    }
    fn run(&self, name: &str, _args: &Value) -> Result<Vec<Value>, String> {
        self.note(format!("run {name}"));
        Err("no model".into())
    }
    fn lead_seen(&self) {
        self.note("seen".into());
    }
    fn create(&self, _model: Option<&str>, title: &str) -> Result<String, String> {
        self.note(format!("create {title}"));
        Ok("c1".into())
    }
    fn events(&self, id: &str) -> Option<Vec<Value>> {
        (id == "c1").then(|| self.all())
    }
    fn send(&self, id: &str, text: &str) -> Result<(), String> {
        self.note(format!("send {id} {text}"));
        Ok(())
    }
    fn settle(&self, id: &str, seconds: f64) -> Option<Snapshot> {
        self.note(format!("settle {seconds}"));
        (id == "c1").then(|| Snapshot { status: "idle".into(), pending: self.pending.clone(), events: self.all() })
    }
    fn approve(&self, _id: &str, request: &str, allow: bool, _feedback: Option<&str>) -> bool {
        self.note(format!("approve {request} {allow}"));
        true
    }
    fn approve_edited(&self, _id: &str, request: &str, edited: &str, _feedback: Option<&str>) -> Result<(), String> {
        self.note(format!("edit {request} {edited}"));
        Ok(())
    }
    fn chats(&self) -> Vec<(String, String, String, Option<String>)> {
        vec![("a".into(), "Old".into(), "2026-01-01T10:00:00.000Z".into(), None), ("b".into(), "New".into(), "2026-02-01T10:00:00.000Z".into(), Some("working".into()))]
    }
    fn search(&self, _query: &str, _base: Option<&str>) -> Result<(Vec<Passage>, Vec<String>), String> {
        Ok((vec![Passage { source: "a.pdf".into(), page: 2, base: "Docs".into(), text: "words".into() }], vec!["Docs".into()]))
    }
}

fn call(app: &App, name: &str, args: &str) -> (String, bool) {
    let body = format!(r#"{{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{{"name":"{name}","arguments":{args}}}}}"#);
    let (status, answer) = handle(app, true, &body);
    assert_eq!(status, 200);
    let answer = answer.unwrap();
    let result = answer.get("result").unwrap();
    let Some(Value::Arr(parts)) = result.get("content") else { panic!("{}", answer.write()) };
    (parts[0].get("text").and_then(Value::as_str).unwrap().to_string(), result.get("isError") == Some(&Value::Bool(true)))
}

#[test]
fn the_protocol() {
    let app = App::default();
    let ask = |body: &str| handle(&app, true, body);
    assert_eq!(handle(&app, false, "{}").0, 403);
    assert_eq!(ask("[]").0, 400);
    assert_eq!(ask("not json").0, 400);
    assert_eq!(ask(r#"{"method":"notifications/initialized"}"#), (202, None));
    assert_eq!(ask(r#"{"id":1,"method":"ping"}"#).1.unwrap().write(), r#"{"jsonrpc":"2.0","id":1,"result":{}}"#);
    assert_eq!(ask(r#"{"id":"x","method":"nope"}"#).1.unwrap().write(), r#"{"jsonrpc":"2.0","id":"x","error":{"code":-32601,"message":"Method not found: nope"}}"#);
    let hello = ask(r#"{"id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}"#).1.unwrap().write();
    assert!(hello.contains(r#""protocolVersion":"2025-03-26""#) && hello.contains(r#""version":"1.2.3""#));
    let old = ask(r#"{"id":1,"method":"initialize","params":{"protocolVersion":"1999-01-01"}}"#).1.unwrap().write();
    assert!(old.contains(r#""protocolVersion":"2025-11-25""#));
    let listed = ask(r#"{"id":1,"method":"tools/list"}"#).1.unwrap();
    let Some(Value::Arr(tools)) = listed.get("result").and_then(|r| r.get("tools")) else { panic!() };
    let names: Vec<&str> = tools.iter().filter_map(|t| t.get("name").and_then(Value::as_str)).collect();
    assert_eq!(names, ["kesher_chat", "kesher_read", "kesher_list_chats", "kesher_approve", "list_models", "ask_model", "search_knowledge", "generate_image", "transcribe_audio", "kesher_ask"]);
    let unknown = ask(r#"{"id":1,"method":"tools/call","params":{"name":"rm"}}"#).1.unwrap().write();
    assert!(unknown.contains("Unknown tool: rm"));
    assert!(app.did.lock().unwrap().is_empty());
}

#[test]
fn a_card_only_the_person_may_allow() {
    let off = App::default();
    assert!(call(&off, "kesher_approve", r#"{"conversation_id":"c1","request_id":"r","decision":"allow"}"#).0.starts_with("The user has not let"));
    let app = App {
        allow: true,
        events: vec![
            r#"{"type":"approval_request","seq":1,"requestId":"danger","name":"run_command","reason":"Delete: Always needs your approval"}"#,
            r#"{"type":"approval_request","seq":2,"requestId":"screen","name":"computer_use_app","reason":"see"}"#,
            r#"{"type":"approval_request","seq":3,"requestId":"site","name":"browser_click","reason":"x","control":{"why":["sensitive"]}}"#,
            r#"{"type":"approval_request","seq":4,"requestId":"plain","name":"write_file","reason":"a change"}"#,
        ],
        ..App::default()
    };
    for card in ["danger", "screen", "site"] {
        for decision in ["allow", "edit", "always"] {
            let (said, error) = call(&app, "kesher_approve", &format!(r#"{{"conversation_id":"c1","request_id":"{card}","decision":"{decision}"}}"#));
            assert!(error && said.contains("approv"), "{card} {decision}: {said}");
        }
    }
    assert!(!app.did.lock().unwrap().iter().any(|d| d.starts_with("approve") || d.starts_with("edit")));
    assert!(!call(&app, "kesher_approve", r#"{"conversation_id":"c1","request_id":"danger","decision":"deny"}"#).1);
    assert!(!call(&app, "kesher_approve", r#"{"conversation_id":"c1","request_id":"plain","decision":"edit","edited":"new"}"#).1);
    let did = app.did.lock().unwrap();
    assert!(did.contains(&"approve danger false".to_string()) && did.contains(&"edit plain new".to_string()));
    drop(did);
    assert_eq!(call(&app, "kesher_approve", r#"{"conversation_id":"c1","request_id":"gone","decision":"deny"}"#).0, "No such approval card.");
}

#[test]
fn chats_and_the_other_tools() {
    let app = App { events: vec![r#"{"type":"user","seq":1,"text":"hi"}"#, r#"{"type":"assistant","seq":2,"text":"<think>hm</think>\nhello"}"#], ..App::default() };
    assert_eq!(call(&app, "kesher_read", r#"{"conversation_id":"c1"}"#).0, "conversation_id: c1\nstatus: DONE.\n\nKesherAI: hello");
    assert_eq!(call(&app, "kesher_chat", r#"{"text":" do it ","wait_seconds":9000}"#).0, "conversation_id: c1\nstatus: DONE.\n\n(nothing yet)");
    assert_eq!(call(&app, "kesher_chat", r#"{"text":"  "}"#), ("Give the text.".to_string(), true));
    assert_eq!(call(&app, "kesher_read", r#"{"conversation_id":"zz"}"#).0, "No KesherAI conversation zz.");
    assert_eq!(call(&app, "kesher_list_chats", r#"{"limit":1}"#).0, "b — New (2026-02-01 10:00, working)");
    assert_eq!(call(&app, "search_knowledge", r#"{"query":"w"}"#).0, "[1] a.pdf, p. 2 (Docs)\nwords");
    assert_eq!(call(&app, "transcribe_audio", r#"{"path":"a.wav"}"#).0, "Give the file's full path.");
    assert_eq!(call(&app, "ask_model", r#"{"prompt":"p"}"#), ("no model".to_string(), true));
    let did = app.did.lock().unwrap();
    assert!(did.contains(&"create From Claude: do it".to_string()) && did.contains(&"settle 600".to_string()) && did.contains(&"settle 1".to_string()));
    assert!(!did.contains(&"run transcribe_audio".to_string()));
}

#[test]
fn the_summary_of_steps() {
    let events: Vec<Value> = [
        r#"{"type":"tool_call","seq":1,"callId":"a","name":"read_file"}"#,
        r#"{"type":"tool_result","seq":2,"callId":"a","ok":true,"output":"one\n\n two"}"#,
        r#"{"type":"tool_call","seq":3,"callId":"b","name":"run_command"}"#,
        r#"{"type":"approval_request","seq":4,"requestId":"r","name":"run_command","reason":"a command","preview":"ls"}"#,
        r#"{"type":"status","seq":5,"status":"error","message":"stopped"}"#,
    ]
    .iter()
    .map(|e| Value::parse(e).unwrap())
    .collect();
    assert_eq!(summarize_events(&events, 0.0, &["r".to_string()]), "• read_file ✓ one two\n• run_command … (running or waiting)\n\n⏸ WAITING FOR APPROVAL (request_id r): run_command — a command\nls\nError: stopped");
}

fn install(electron: Option<&'static str>) -> Install<'static> {
    Install { port: 4123, enabled: true, allow_approvals: false, resources: None, repo_bridge: "/repo/mcp-bridge.cjs", electron }
}

const LOCAL: Asker = Asker { local: true, paired: false };
const PAIRED: Asker = Asker { local: false, paired: true };
const STRANGER: Asker = Asker { local: false, paired: false };

#[test]
fn the_status_says_how_to_add_the_server_to_other_apps() {
    let app = App::default();
    let (code, answer) = status(&app, &install(Some("/app/KesherAI")), PAIRED, &mut |_| true);
    assert_eq!(code, 200);
    let text = |key: &str| answer.get("snippets").and_then(|s| s.get(key)).and_then(Value::as_str).unwrap().to_string();
    assert_eq!(text("claudeCode"), "claude mcp add --transport http kesherai http://127.0.0.1:4123/mcp");
    assert_eq!(text("cursor"), "{\n  \"mcpServers\": {\n    \"kesherai\": {\n      \"url\": \"http://127.0.0.1:4123/mcp\"\n    }\n  }\n}");
    assert_eq!(text("vscode"), "{\n  \"servers\": {\n    \"kesherai\": {\n      \"type\": \"http\",\n      \"url\": \"http://127.0.0.1:4123/mcp\"\n    }\n  }\n}");
    assert_eq!(
        text("claudeDesktop"),
        "{\n  \"mcpServers\": {\n    \"kesherai\": {\n      \"command\": \"/app/KesherAI\",\n      \"args\": [\n        \"/repo/mcp-bridge.cjs\",\n        \"http://127.0.0.1:4123/mcp\"\n      ],\n      \"env\": {\n        \"ELECTRON_RUN_AS_NODE\": \"1\"\n      }\n    }\n  }\n}"
    );
    assert_eq!(answer.get("extension"), Some(&Value::Bool(true)));
    assert!(answer.get("tools").unwrap().write().contains("\"kesher_ask\""));

    let (_, bare) = status(&app, &install(None), LOCAL, &mut |_| false);
    assert_eq!(bare.get("extension"), Some(&Value::Bool(false)));
    assert_eq!(bare.get("snippets").and_then(|s| s.get("claudeDesktop")), None);
    let (code, refusal) = status(&app, &install(None), STRANGER, &mut |_| true);
    assert_eq!((code, refusal.write().as_str()), (403, r#"{"error":"Only on this computer or a paired device."}"#));
}

#[test]
fn the_extension_download_is_for_this_computer_only() {
    let app = App::default();
    let got = |asker, there: bool| download(&app, &install(None), asker, &mut |_| there, &mut |_| Some(b"bridge".to_vec()));
    let file = got(LOCAL, true).expect("a file");
    assert!(file.bytes.starts_with(b"PK"));
    assert_eq!(file.headers[1], ("content-disposition", "attachment; filename=\"KesherAI.mcpb\""));
    let refusal = |r: Result<Extension, (u16, Value)>| r.map(|_| ()).map_err(|(code, body)| (code, body.write())).unwrap_err();
    assert_eq!(refusal(got(PAIRED, true)), (403, r#"{"error":"Only on this computer."}"#.to_string()));
    assert_eq!(refusal(got(LOCAL, false)), (404, r#"{"error":"The bridge file is missing from this install."}"#.to_string()));
}
