//! KS-10: kesherd sends the same requests and keeps the same limits as the TypeScript, on the recording of the model
//! connections against a scripted server (tools/identity/fixtures/provider-calls.ts): the parts `listing`, `pool` and
//! `usage`. The scripted answers are given by a transport here; nothing reaches a network.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};

use kesher_core::agent::api::{AgentMessage, ModelReply};
use kesher_core::claude_usage_watch::*;
use kesher_core::free_cloud_2::*;
use kesher_core::json::{Value, Wire};
use kesher_core::leak_guard::Context;
use kesher_core::providers::api::{HttpRequest, Location, ModelInfo, ToolChatRequest, Transport};
use kesher_core::providers::listing::{list_all, Options};
use kesher_core::providers::openai_call::{list_models, tool_turn, Endpoint};
use kesher_core::providers::openrouter_free::{fetch_free_usage, BASE_URL};
use kesher_core::providers::registry::ModelLists;
use kesher_core::tasks::claude_run::{ClaudeEvent, Quota};

const CALLS: &str = include_str!("fixtures/provider-calls.jsonl");

fn part(name: &str) -> Value {
    CALLS.lines().filter_map(Value::parse).find(|l| l.get("part").and_then(Value::as_str) == Some(name)).expect("the part")
}

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("{key} in {}", v.write()))
}

fn num(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or_else(|| panic!("{key} in {}", v.write()))
}

/// The same members in any order.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Obj(x), Value::Obj(y)) => x.len() == y.len() && x.iter().all(|(k, v)| b.get(k).is_some_and(|w| same(v, w))),
        (Value::Arr(x), Value::Arr(y)) => x.len() == y.len() && x.iter().zip(y).all(|(v, w)| same(v, w)),
        _ => a == b,
    }
}

fn check(got: Value, expected: &Value, why: &str) {
    assert!(same(&got, expected), "{why}\n  rust: {}\n  ts:   {}", got.write(), expected.write());
}

/// The recording's server also words the status (`429 Too Many Requests`); the transport gives only the number.
fn unworded(recorded: &Value) -> Value {
    let text = recorded.write().replace(" Internal Server Error:", " :").replace(" Too Many Requests:", " :").replace(" Unauthorized:", " :");
    Value::parse(&text).expect("JSON")
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// Answers from the recording's script and keeps what was sent, written as the recording writes it.
#[derive(Default)]
struct Script {
    answers: VecDeque<Value>,
    /// Model lists the app reads by itself are answered aside and not compared.
    sent: Vec<Value>,
    rate: Vec<(String, String)>,
}

fn written(request: &HttpRequest) -> Value {
    let headers = Value::Obj(request.headers.iter().map(|(n, v)| (n.clone(), Value::text(if n == "http-referer" { "<the project's page>" } else { v }))).collect());
    let mut out = vec![("method", Value::text(request.method)), ("url", Value::text(&*request.url)), ("headers", headers)];
    if !request.body.is_empty() {
        out.push(("body", Value::parse(std::str::from_utf8(&request.body).expect("UTF-8")).expect("a JSON body")));
    }
    obj(out)
}

impl Transport for Script {
    fn send(&mut self, request: &HttpRequest, _stop: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        self.sent.push(written(request));
        let a = self.answers.pop_front().unwrap_or_else(|| Value::parse(r#"{"status":404,"text":"nothing scripted"}"#).expect("JSON"));
        self.rate = match a.get("headers") {
            Some(Value::Obj(h)) => h.iter().map(|(k, v)| (k.clone(), v.as_str().expect("a header").to_string())).collect(),
            _ => Vec::new(),
        };
        let body = match (a.get("sse"), a.get("text"), a.get("json")) {
            (Some(Value::Arr(events)), _, _) => events.iter().map(|e| format!("data: {}\n\n", e.as_str().map_or_else(|| e.write(), String::from))).collect(),
            (_, Some(t), _) => t.as_str().expect("text").to_string(),
            (_, _, json) => json.map_or_else(|| "{}".to_string(), Value::write),
        };
        on_bytes(body.as_bytes());
        Ok(a.get("status").and_then(Value::as_f64).unwrap_or(200.0) as u16)
    }
    fn rate_headers(&self) -> Vec<(String, String)> {
        self.rate.clone()
    }
}

const KEY: &str = "example-key-000000";

#[test]
fn the_model_list_is_asked_for_and_kept_as_the_typescript_does() {
    let recorded = part("listing");
    let cases = list(recorded.get("cases"));
    let mut lists = ModelLists::default();
    let mut now = 1_798_459_200_000u64;
    let connections = [("cloud", "cloud", "https://api.example.com/v1"), ("server", "server", "https://lan.example.com/v1")];
    for (step, case) in cases.iter().take(4).enumerate() {
        if step == 2 {
            now += 11 * 60_000;
        }
        let disabled: &[&str] = if step == 3 {
            lists.set_away("server", Some("Asleep"));
            &["cloud"]
        } else {
            &[]
        };
        let mut script = Script { answers: list(case.get("script")).iter().cloned().collect(), ..Script::default() };
        let stop = AtomicBool::new(false);
        let pairs: Vec<(&str, &str)> = connections.iter().map(|c| (c.0, c.1)).collect();
        let all = list_all(&mut lists, &pairs, Options { disabled, live: &[] }, 5000, now, &|_| true, &mut |id, _| {
            let (_, location, base_url) = connections.iter().find(|c| c.0 == id).expect("a connection");
            let location = if *location == "server" { Location::Server } else { Location::Cloud };
            list_models(&mut script, id, location, Endpoint { base_url, headers: &[], key: Some(KEY) }, &stop)
                .map(|m: Vec<ModelInfo>| m.iter().map(Wire::to_value).collect())
                .map_err(|f| f.message)
        });
        script.sent.sort_by_key(|s| text(s, "url").to_string());
        let why = text(case, "why");
        check(Value::Arr(script.sent), case.get("sent").expect("sent"), why);
        let errors = all.errors.into_iter().map(|(id, m)| obj(vec![("providerId", Value::Str(id)), ("message", Value::Str(m))])).collect();
        let expected = unworded(case.get("result").expect("result"));
        check(obj(vec![("models", Value::Arr(all.models)), ("errors", Value::Arr(errors))]), &expected, why);
    }
}

struct Scripted<'a> {
    now: f64,
    settings: Settings,
    script: Script,
    stored: Value,
    stop: &'a AtomicBool,
}

const HOSTS: [(&str, &str); 3] = [("fc-groq", "https://api.groq.com/v1"), ("fc-openrouter", "https://api.openrouter.ai/v1"), ("fc-zhipu", "https://api.zhipu.example.com/v1")];

impl PoolHost for Scripted<'_> {
    fn now(&mut self) -> f64 {
        self.now
    }
    fn settings(&mut self) -> Settings {
        self.settings.clone()
    }
    fn api_key(&mut self, id: &str) -> Option<String> {
        HOSTS.iter().any(|h| h.0 == id).then(|| KEY.to_string())
    }
    fn connected(&mut self, id: &str) -> bool {
        HOSTS.iter().any(|h| h.0 == id)
    }
    fn call(&mut self, id: &str, request: &ToolChatRequest, _: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, CallError> {
        let base_url = HOSTS.iter().find(|h| h.0 == id).expect("a connection").1;
        let endpoint = Endpoint { base_url, headers: &[], key: Some(KEY) };
        Ok(tool_turn(&mut self.script, endpoint, request, self.stop, &mut || "new".to_string(), on_text)?)
    }
    fn privacy(&mut self) -> (String, Context) {
        ("ask".to_string(), Context::default())
    }
    fn save(&mut self, state: &Value) {
        self.stored = state.clone();
    }
}

fn reply(r: Result<ModelReply, PoolError>) -> Result<Value, String> {
    r.map(|r| r.to_value()).map_err(|e| e.message().to_string())
}

#[test]
fn the_free_cloud_sends_the_same_requests_and_keeps_the_same_limits() {
    let recorded = part("pool");
    let cases = list(recorded.get("cases"));
    let stop = AtomicBool::new(false);
    let settings = Settings { order: HOSTS.map(|h| h.0.to_string()).to_vec(), chat_fallback: true, ..Settings::default() };
    let t0 = 1_798_459_200_000.0;
    let host = Scripted { now: t0, settings, script: Script::default(), stored: Value::Obj(Vec::new()), stop: &stop };
    let mut pool = FreeCloudPool::new(host, None);
    let mail = AgentMessage::from_value(&Value::parse(r#"{"role":"user","content":"My mail is dana@made-up.co.il"}"#).expect("JSON")).expect("a message");
    let mut ran = 0;
    for case in cases {
        let case = &unworded(case);
        let why = text(case, "why");
        // The connection's own model list is another part of the recording.
        if why == "free models only in the list" {
            continue;
        }
        pool.host.now = t0 + num(case, "at");
        match why {
            "a restart keeps the day's counts" => {
                let saved = pool.host.stored.clone();
                pool = FreeCloudPool::new(pool.host, Some(&saved));
            }
            "a model that costs money is never asked" => {
                pool.host.settings.models = vec![("fc-groq".into(), "example-model".into()), ("fc-openrouter".into(), "example/paid-model".into())];
                pool.host.settings.disabled = vec!["fc-zhipu".into()];
            }
            "stopped by the user" => {
                pool.host.settings.models = Vec::new();
                stop.store(true, Ordering::Relaxed);
            }
            "chat use switched off" => {
                pool.host.settings.chat_fallback = false;
                pool.host.settings.disabled = HOSTS.map(|h| h.0.to_string()).to_vec();
            }
            _ => {}
        }
        pool.host.script = Script { answers: list(case.get("script")).iter().cloned().collect(), ..Script::default() };
        let turn = |pool: &mut FreeCloudPool<Scripted>, use_for| reply(pool.turn(use_for, std::slice::from_ref(&mail), &[], &stop, &mut |_| {}));
        let result = match why {
            "background use is not allowed" => turn(&mut pool, FreeUse::Background),
            "nothing set up" => turn(&mut pool, FreeUse::Pick),
            "three errors open the breaker" => (0..3).map(|_| turn(&mut pool, FreeUse::Chat)).collect::<Result<Vec<_>, _>>().map(Value::Arr),
            "the test button" => Ok(Value::Arr(["fc-groq", "fc-groq", "fc-openrouter", "fc-zhipu", "none"].map(|id| pool.test(id, &stop)).to_vec())),
            _ => turn(&mut pool, FreeUse::Chat),
        };
        ran += 1;
        match result {
            Ok(v) => check(v, case.get("result").unwrap_or_else(|| panic!("{why}: the TypeScript failed: {}", case.write())), why),
            Err(e) => assert_eq!(e, text(case, "error"), "{why}"),
        }
        let chats: Vec<Value> = list(case.get("sent")).iter().filter(|s| text(s, "method") == "POST").cloned().collect();
        check(Value::Arr(std::mem::take(&mut pool.host.script.sent)), &Value::Arr(chats), why);
        let status = pool.status().into_iter().filter(|s| s.get("configured") == Some(&Value::Bool(true))).collect();
        check(Value::Arr(status), case.get("status").expect("status"), why);
        check(Value::Arr(pool.candidates(FreeUse::Chat).into_iter().map(Value::Str).collect()), case.get("candidates").expect("candidates"), why);
        check(pool.host.stored.clone(), case.get("stored").expect("stored"), why);
    }
    assert_eq!(ran, cases.len() - 1);
}

#[test]
fn openrouters_free_count() {
    let recorded = part("usage");
    for case in list(recorded.get("credits")) {
        let mut script = Script { answers: list(case.get("script")).iter().cloned().collect(), ..Script::default() };
        let got = fetch_free_usage(&mut script, KEY, BASE_URL, &AtomicBool::new(false));
        check(got.unwrap_or(Value::Null), case.get("result").expect("result"), text(case, "why"));
        check(Value::Arr(script.sent), case.get("sent").expect("sent"), text(case, "why"));
    }
}

struct Claude {
    now: f64,
    found: Option<SignIn>,
    events: Vec<ClaudeEvent>,
    fails: bool,
    runs: Vec<Value>,
}

impl UsageHost for Claude {
    fn now(&mut self) -> f64 {
        self.now
    }
    fn sign_in(&mut self) -> Option<SignIn> {
        self.found
    }
    fn settings(&mut self, _: &std::path::Path) -> Result<String, String> {
        Ok("<settings.json>".to_string())
    }
    fn run(&mut self, _: &std::path::Path, args: &[String], on_event: &mut dyn FnMut(ClaudeEvent)) -> Result<(), String> {
        self.runs.push(Value::Arr(args.iter().map(|a| Value::text(&**a)).collect()));
        if self.fails {
            return Err("made-up fault".into());
        }
        self.events.iter().cloned().for_each(on_event);
        Ok(())
    }
    fn log(&mut self, line: &str) {
        self.runs.push(Value::text(line));
    }
}

fn quota(q: Quota) -> Value {
    let window = |w: kesher_core::tasks::claude_run::Window| obj(vec![("usedPercentage", Value::number(w.used_percentage)), ("resetsAt", Value::number(w.resets_at))]);
    let mut out: Vec<(&str, Value)> = Vec::new();
    out.extend(q.five_hour.map(|w| ("fiveHour", window(w))));
    out.extend(q.seven_day.map(|w| ("sevenDay", window(w))));
    out.push(("at", Value::number(q.at)));
    obj(out)
}

#[test]
fn claudes_usage_is_checked_when_the_typescript_checks_it() {
    let recorded = part("usage");
    let numbers = recorded.get("numbers").expect("numbers");
    assert_eq!((MIN_GAP_MS, EVERY_MS), (num(numbers, "MIN_GAP_MS"), num(numbers, "EVERY_MS")));
    assert_eq!(Value::Arr(probe_args("<settings.json>").into_iter().map(Value::Str).collect()), *numbers.get("probe").expect("probe"));
    let root = std::env::temp_dir().join(format!("kesher-usage-watch-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let t0 = 1_798_459_200_000.0;
    let signed_in = SignIn { installed: true, logged_in: true, api_key: false };
    let limit = |window: &str, used: f64| ClaudeEvent::Limit { window: Some(window.into()), used: Some(used), resets_at: Some(t0 / 1000.0 + 3600.0), status: None };
    let mut host = Claude { now: t0, found: None, events: Vec::new(), fails: false, runs: Vec::new() };
    let mut watch = UsageWatch::new(&root);
    for case in list(recorded.get("checks")) {
        let why = text(case, "why");
        match why {
            "not signed in" => host.found = Some(SignIn { logged_in: false, ..signed_in }),
            "an API key, not a subscription" => host.found = Some(SignIn { api_key: true, ..signed_in }),
            "no windows in the answer" => host.found = Some(signed_in),
            "too soon" => host.events = vec![limit("five_hour", 20.0), limit("seven_day", 55.0)],
            "the run fails" => host.fails = true,
            _ => {}
        }
        host.now = t0 + num(case, "at") * 60_000.0;
        host.runs.clear();
        let got = watch.check(&mut host, case.get("force") == Some(&Value::Bool(true))).expect("a check");
        let mut result = vec![("ok", Value::Bool(got.ok))];
        result.extend(got.quota.map(|q| ("quota", quota(q))));
        result.extend(got.why.map(|w| ("why", Value::text(w))));
        check(obj(result), case.get("result").expect("result"), why);
        check(Value::Arr(host.runs.clone()), case.get("runs").expect("runs"), why);
        let file = std::fs::read_to_string(root.join("claude-code").join("quota.json")).ok().and_then(|t| Value::parse(&t));
        check(file.unwrap_or(Value::Null), case.get("file").expect("file"), why);
    }
    std::fs::remove_dir_all(&root).expect("the folder is removed");
}
