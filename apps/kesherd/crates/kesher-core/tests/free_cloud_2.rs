//! KS-05: the free cloud pool and its providers do what the TypeScript does
//! (packages/core/src/free-cloud-2.identity.test.ts writes `free_cloud_2.jsonl`), with scripted connections.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};

use kesher_core::agent::api::{AgentMessage, ModelReply, Role, ToolSpec, Usage};
use kesher_core::free_cloud_2::*;
use kesher_core::json::{Value, Wire};
use kesher_core::leak_guard::Context;
use kesher_core::providers::api::{ChatMessage, ChatRequest, FakeProvider, FakeTransport, Provider, ProviderConfig, StreamEvent, ToolChatRequest, ToolChatResult};

const RECORDED: &str = include_str!("fixtures/free_cloud_2.jsonl");
const KEY: &str = "example-key-000000";

fn parse(text: &str) -> Value {
    Value::parse(text).expect("JSON")
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("{key} in {}", v.write()))
}

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn strings(v: Option<&Value>) -> Vec<String> {
    list(v).iter().map(|x| x.as_str().expect("a string").to_string()).collect()
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn texts(items: Vec<String>) -> Value {
    Value::Arr(items.into_iter().map(Value::Str).collect())
}

fn read_settings(v: &Value, s: &mut Settings) {
    if v.get("order").is_some() {
        s.order = strings(v.get("order"));
    }
    if v.get("disabled").is_some() {
        s.disabled = strings(v.get("disabled"));
    }
    if let Some(Value::Bool(b)) = v.get("chatFallback") {
        s.chat_fallback = *b;
    }
    if let Some(Value::Bool(b)) = v.get("backgroundFallback") {
        s.background_fallback = *b;
    }
    if let Some(Value::Obj(models)) = v.get("models") {
        s.models = models.iter().map(|(k, v)| (k.clone(), v.as_str().expect("a model").to_string())).collect();
    }
}

struct Scripted<'a> {
    now: f64,
    settings: Settings,
    keys: Vec<String>,
    mode: String,
    script: VecDeque<Value>,
    calls: Vec<Value>,
    stored: Value,
    stop: &'a AtomicBool,
}

impl PoolHost for Scripted<'_> {
    fn now(&mut self) -> f64 {
        self.now
    }
    fn settings(&mut self) -> Settings {
        self.settings.clone()
    }
    fn api_key(&mut self, id: &str) -> Option<String> {
        self.keys.iter().any(|k| k == id).then(|| KEY.to_string())
    }
    fn connected(&mut self, id: &str) -> bool {
        self.keys.iter().any(|k| k == id)
    }
    fn call(&mut self, id: &str, request: &ToolChatRequest, _stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, CallError> {
        self.calls.push(obj(vec![
            ("id", Value::text(id)),
            ("model", Value::text(&*request.provider_model_id)),
            ("messages", Value::Arr(request.messages.iter().map(Wire::to_value).collect())),
            ("tools", Value::number(request.tools.len() as f64)),
            ("maxTokens", request.max_tokens.map_or(Value::Null, Value::number)),
        ]));
        let answer = self.script.pop_front().unwrap_or_else(|| parse(r#"{"error":{"message":"nothing scripted"}}"#));
        if let Some(shown) = answer.get("show").and_then(Value::as_str) {
            on_text(shown);
        }
        if answer.get("stop") == Some(&Value::Bool(true)) {
            self.stop.store(true, Ordering::Relaxed);
        }
        if let Some(e) = answer.get("error") {
            let headers = match e.get("rateHeaders") {
                Some(Value::Obj(h)) => h.iter().map(|(k, v)| (k.clone(), v.as_str().expect("a header").to_string())).collect(),
                _ => Vec::new(),
            };
            return Err(CallError { message: text(e, "message").to_string(), status: e.get("status").and_then(Value::as_f64).map(|s| s as u16), headers, no_fallback: false });
        }
        let usage = answer.get("usage").map(|u| Usage::from_value(u).expect("usage"));
        Ok(ModelReply { text: answer.get("text").and_then(Value::as_str).unwrap_or_default().to_string(), tool_calls: Vec::new(), usage, truncated: None })
    }
    fn privacy(&mut self) -> (String, Context) {
        (self.mode.clone(), Context::default())
    }
    fn save(&mut self, state: &Value) {
        self.stored = state.clone();
    }
}

fn messages() -> Vec<AgentMessage> {
    let recorded = r#"[{"role":"user","content":"My mail is dana@made-up.co.il"},{"role":"assistant","content":"","toolCalls":[{"id":"t1","name":"read_file","arguments":{"path":"a.txt"}}]},{"role":"tool","content":"הסיסמה: password = hunter2hunter2","toolCallId":"t1"}]"#;
    list(Some(&parse(recorded))).iter().map(|m| AgentMessage::from_value(m).expect("a message")).collect()
}

fn pool_answer(input: &Value) -> Value {
    let stop = AtomicBool::new(false);
    let mut settings = Settings::default();
    read_settings(input.get("settings").expect("settings"), &mut settings);
    let host = Scripted {
        now: input.get("now").and_then(Value::as_f64).expect("now"),
        settings,
        keys: strings(input.get("keys")),
        mode: text(input, "mode").to_string(),
        script: VecDeque::new(),
        calls: Vec::new(),
        stored: input.get("saved").expect("saved").clone(),
        stop: &stop,
    };
    let saved = host.stored.clone();
    let mut pool = FreeCloudPool::new(host, Some(&saved));
    let tools = [ToolSpec { name: "read_file".into(), description: "Reads.".into(), input_schema: parse(r#"{"type":"object"}"#), defer_loading: None }];
    let mut out = Vec::new();
    for step in list(input.get("steps")) {
        pool.host.script = list(step.get("script")).iter().cloned().collect();
        pool.host.calls.clear();
        let mut shown = String::new();
        let mut result = Value::Null;
        match text(step, "do") {
            "turn" => {
                let use_for = match text(step, "use") {
                    "pick" => FreeUse::Pick,
                    "chat" => FreeUse::Chat,
                    _ => FreeUse::Background,
                };
                result = match pool.turn(use_for, &messages(), &tools, &stop, &mut |t| shown.push_str(t)) {
                    Ok(reply) => {
                        let mut r = vec![("text", Value::Str(reply.text)), ("toolCalls", Value::Arr(Vec::new()))];
                        r.extend(reply.usage.map(|u| ("usage", u.to_value())));
                        obj(r)
                    }
                    Err(e) => {
                        let (unavailable, retry) = match &e {
                            PoolError::Unavailable { retry_in_ms, .. } => (true, *retry_in_ms),
                            PoolError::Call(_) => (false, None),
                        };
                        obj(vec![("error", Value::text(e.message())), ("unavailable", Value::Bool(unavailable)), ("retryInMs", retry.map_or(Value::Null, Value::number))])
                    }
                };
            }
            "test" => result = pool.test(text(step, "id"), &stop),
            "later" => pool.host.now += step.get("ms").and_then(Value::as_f64).expect("ms"),
            "settings" => read_settings(step.get("set").expect("set"), &mut pool.host.settings),
            "stop" => stop.store(false, Ordering::Relaxed),
            _ => {}
        }
        let calls = Value::Arr(pool.host.calls.clone());
        let status = Value::Arr(pool.status());
        let candidates = Value::Arr([FreeUse::Pick, FreeUse::Chat, FreeUse::Background].map(|u| texts(pool.candidates(u))).to_vec());
        out.push(obj(vec![("result", result), ("shown", Value::Str(shown)), ("calls", calls), ("status", status), ("candidates", candidates), ("stored", pool.host.stored.clone())]));
    }
    Value::Arr(out)
}

fn tried(result: Result<Value, String>) -> Value {
    match result {
        Ok(v) => obj(vec![("ok", v)]),
        Err(e) => obj(vec![("error", Value::Str(e))]),
    }
}

fn config(v: &Value) -> ProviderConfig {
    ProviderConfig::from_value(v).expect("a connection")
}

fn capabilities() -> Value {
    obj(vec![("chat", Value::Bool(true)), ("tools", Value::Bool(true))])
}

fn created(input: &Value) -> Value {
    tried(FreeOnlyProvider::new(&config(input), FakeProvider::default(), FakeTransport::default()).map(|p| {
        assert_eq!(p.capabilities().to_value(), capabilities());
        obj(vec![("id", Value::text(p.id())), ("name", Value::text(p.name())), ("location", p.location().to_value()), ("capabilities", p.capabilities().to_value())])
    }))
}

/// Answers every turn with `ok`, or fails with the given words.
struct Inner(Option<String>);

impl Provider for Inner {
    fn id(&self) -> &str {
        "inner"
    }
    fn location(&self) -> kesher_core::providers::api::Location {
        kesher_core::providers::api::Location::Cloud
    }
    fn capabilities(&self) -> kesher_core::providers::api::Capabilities {
        FakeProvider::default().capabilities()
    }
    fn check_health(&mut self, _: &AtomicBool) -> bool {
        true
    }
    fn list_models(&mut self, _: &AtomicBool) -> Result<Vec<kesher_core::providers::api::ModelInfo>, String> {
        Ok(Vec::new())
    }
    fn chat(&mut self, _: &ChatRequest, _: &AtomicBool, on_event: &mut dyn FnMut(StreamEvent)) {
        on_event(self.0.clone().map_or(StreamEvent::Done(None), StreamEvent::Error));
    }
    fn chat_with_tools(&mut self, _: &ToolChatRequest, _: &AtomicBool, _: &mut dyn FnMut(&str)) -> Result<ToolChatResult, String> {
        match &self.0 {
            Some(e) => Err(e.clone()),
            None => Ok(ModelReply { text: "ok".into(), tool_calls: Vec::new(), usage: None, truncated: None }),
        }
    }
}

fn request(model: &str) -> ToolChatRequest {
    ToolChatRequest::from_value(&obj(vec![("providerModelId", Value::text(model)), ("messages", Value::Arr(Vec::new())), ("tools", Value::Arr(Vec::new()))])).expect("a request")
}

fn provider(input: &Value) -> Value {
    let stop = AtomicBool::new(false);
    let connection = config(&obj(vec![("id", Value::text(text(input, "id"))), ("type", Value::text("free-cloud")), ("baseUrl", Value::text("https://api.example.com/v1/")), ("apiKey", Value::text(KEY))]));
    let mut transport = FakeTransport::default();
    let status = input.get("status").and_then(Value::as_f64).expect("status") as u16;
    for _ in 0..2 {
        transport.answers.push_back((status, vec![text(input, "body").as_bytes().to_vec()]));
    }
    let mut p = FreeOnlyProvider::new(&connection, Inner(None), transport).expect("a provider");
    let listed = tried(p.list_models(&stop).map(|m| Value::Arr(m.iter().map(Wire::to_value).collect())));
    let healthy = p.check_health(&stop);
    let mut calls = Vec::new();
    let mut ask = |p: &mut FreeOnlyProvider<Inner, FakeTransport>, model: &str| {
        let Value::Obj(mut r) = tried(p.chat_with_tools(&request(model), &stop, &mut |_| {}).map(|r| Value::Str(r.text))) else { panic!("an object") };
        r.insert(0, ("model".to_string(), Value::text(model)));
        calls.push(Value::Obj(r));
    };
    for model in ["a/b:free", "c/d", "e/f:free", "some/paid", "openrouter/free"] {
        ask(&mut p, model);
    }
    // The same connection with an inner provider that echoes the key: the priced marks do not matter for this model.
    let mut echo = FreeOnlyProvider::new(&connection, Inner(Some(format!("echo {KEY} and Bearer {}", "z".repeat(16)))), FakeTransport::default()).expect("a provider");
    let mut events = Vec::new();
    let chat = ChatRequest { provider_model_id: "openrouter/free".into(), messages: vec![ChatMessage { role: Role::User, content: "hi".into(), tool_call_id: None }], temperature: None, max_tokens: None, thinking: None };
    echo.chat(&chat, &stop, &mut |e| events.push(e));
    assert_eq!(events, [StreamEvent::Error("echo [key] and Bearer [key]".into())]);
    let Value::Obj(mut r) = tried(echo.chat_with_tools(&request("openrouter/free"), &stop, &mut |_| {}).map(|r| Value::Str(r.text))) else { panic!("an object") };
    r.insert(0, ("model".to_string(), Value::text("openrouter/free")));
    calls.push(Value::Obj(r));
    // The list's address and header, from a transport of its own.
    let mut seen = FreeOnlyProvider::new(&connection, Inner(None), Recording).expect("a provider");
    let _ = seen.list_free(&stop);
    let sent = SENT.with(|s| s.take()).expect("a request");
    obj(vec![("sent", sent), ("listed", listed), ("healthy", Value::Bool(healthy)), ("calls", Value::Arr(calls))])
}

thread_local!(static SENT: std::cell::RefCell<Option<Value>> = const { std::cell::RefCell::new(None) });

#[derive(Default)]
struct Recording;

impl kesher_core::providers::api::Transport for Recording {
    fn send(&mut self, r: &kesher_core::providers::api::HttpRequest, _: &AtomicBool, _: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        let authorization = r.headers.iter().find(|(n, _)| n == "authorization").map_or(Value::Null, |(_, v)| Value::text(&**v));
        SENT.with(|s| *s.borrow_mut() = Some(obj(vec![("url", Value::text(&*r.url)), ("authorization", authorization)])));
        Err("not sent".into())
    }
}

fn pool_provider(input: &Value) -> Value {
    let stop = AtomicBool::new(false);
    let settings = Settings { order: vec!["fc-groq".into(), "fc-openrouter".into(), "fc-zhipu".into()], disabled: strings(input.get("disabled")), chat_fallback: true, background_fallback: false, models: Vec::new() };
    let script = VecDeque::from([parse(r#"{"text":"hello","usage":{"inputTokens":1,"outputTokens":2}}"#)]);
    let host = Scripted { now: input.get("now").and_then(Value::as_f64).expect("now"), settings, keys: strings(input.get("keys")), mode: "ask".into(), script, calls: Vec::new(), stored: Value::Null, stop: &stop };
    let mut pool = FreeCloudPool::new(host, None);
    let mut p = FreeCloudPoolProvider { pool: &mut pool };
    let healthy = p.check_health(&stop);
    let models = Value::Arr(p.list_models(&stop).expect("models").iter().map(Wire::to_value).collect());
    let mut events = Vec::new();
    p.chat(&ChatRequest { provider_model_id: "auto".into(), messages: vec![ChatMessage { role: Role::User, content: "hi".into(), tool_call_id: None }], temperature: None, max_tokens: None, thinking: None }, &stop, &mut |e| events.push(e));
    let events = tried(match events.as_slice() {
        [StreamEvent::Error(e)] => Err(e.clone()),
        all => Ok(Value::Arr(all.iter().map(Wire::to_value).collect())),
    });
    obj(vec![("id", Value::text(p.id())), ("name", Value::text("Free cloud helpers")), ("healthy", Value::Bool(healthy)), ("models", models), ("events", events)])
}

#[test]
fn the_pool_and_its_providers_do_what_the_typescript_does() {
    let mut count = 0;
    for line in RECORDED.lines().filter(|l| !l.is_empty()) {
        let case = parse(line);
        let (input, expected) = (case.get("in").expect("in"), case.get("out").expect("out"));
        let got = match text(&case, "fn") {
            "pool" => pool_answer(input),
            "isFree" => Value::Bool(is_free_cloud_model(text(input, "id"))),
            "create" => created(input),
            "factory" => obj(vec![("type", Value::text(FACTORY_TYPE)), ("displayName", Value::text(FACTORY_NAME)), ("categories", texts(FACTORY_CATEGORIES.map(String::from).to_vec())), ("pool", Value::text(FREE_POOL_PROVIDER))]),
            "provider" => provider(input),
            "poolProvider" => pool_provider(input),
            other => panic!("unknown function {other}"),
        };
        count += 1;
        match (&got, expected) {
            (Value::Arr(a), Value::Arr(b)) if a.len() == b.len() => {
                for (step, (g, e)) in a.iter().zip(b).enumerate() {
                    assert_eq!(g.write(), e.write(), "{}: step {step}", text(&case, "name"));
                }
            }
            _ => assert_eq!(got.write(), expected.write(), "{}", input.write()),
        }
    }
    assert!(count > 20, "only {count} cases");
}

#[test]
fn a_failed_call_does_not_hand_the_key_back() {
    let stop = AtomicBool::new(false);
    let settings = Settings { chat_fallback: true, ..Default::default() };
    let answer = obj(vec![("error", obj(vec![("message", Value::Str(format!("refused: {KEY}"))), ("status", Value::number(500.0))])), ("show", Value::text("a"))]);
    let host = Scripted { now: 1_000_000.0, settings, keys: vec!["fc-groq".into()], mode: String::new(), script: VecDeque::from([answer]), calls: Vec::new(), stored: Value::Null, stop: &stop };
    let mut pool = FreeCloudPool::new(host, None);
    let failed = pool.turn(FreeUse::Pick, &messages(), &[], &stop, &mut |_| {}).expect_err("the call fails");
    assert_eq!(failed.message(), "refused: [key]");
}
