//! tool_router.rs against the TypeScript (packages/core/src/tool-router.identity.test.ts writes the cases): the same
//! intents, notes, routes and engine requests, byte for byte.

use std::cell::{Cell, RefCell};

use kesher_core::json::Value;
use kesher_tools::tool_router::*;

const CASES: &str = include_str!("../../kesher-core/tests/fixtures/tool_router.jsonl");

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn list<'a>(v: &'a Value, key: &str) -> Vec<&'a str> {
    match v.get(key) {
        Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).collect(),
        _ => vec![],
    }
}

fn flag(v: &Value, key: &str) -> Option<bool> {
    match v.get(key) {
        Some(Value::Bool(b)) => Some(*b),
        _ => None,
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn texts<S: AsRef<str>>(items: &[S]) -> Value {
    Value::Arr(items.iter().map(|s| Value::text(s.as_ref())).collect())
}

fn maybe(v: Option<impl Into<String>>) -> Value {
    v.map_or(Value::Null, Value::text)
}

fn route_value(r: &Route) -> Value {
    let missing = r.missing.iter().map(|m| object(vec![("group", Value::text(m.group)), ("needs", Value::text(m.needs))])).collect();
    let mut members = vec![("groups", texts(&r.groups)), ("tools", texts(&r.tools)), ("missing", Value::Arr(missing))];
    if let Some(intent) = r.intent {
        members.push(("intent", Value::text(intent.name())));
    }
    for (name, on) in [("music", r.music), ("noSearch", r.no_search), ("recurring", r.recurring)] {
        if on {
            members.push((name, Value::Bool(true)));
        }
    }
    object(members)
}

/// Answers in turn, as the TypeScript's fake model, and records what reached it.
struct Model {
    next: Cell<usize>,
    seen: RefCell<Vec<Value>>,
}

const ANSWERS: [&str; 9] = [
    r#"{"groups":["web","nonsense"]}"#,
    r#"{"groups":["images","video","web","docs"]}"#,
    r#"Sure: {"groups":["unity","unity",3,null]} bye"#,
    "not json",
    r#"{"groups":"web"}"#,
    "{}",
    r#"{"groups":[],"groups":["audio"]}"#,
    "} {",
    r#"{"groups":["web"]}"#,
];

impl AskJson for Model {
    fn ask(&self, system: &str, user: &str, schema: &Value, timeout_ms: u64) -> Result<String, String> {
        assert_eq!(timeout_ms, ASK_TIMEOUT_MS);
        let n = self.next.get();
        self.next.set(n + 1);
        let first = n == 0;
        let system = if first { Value::text(system) } else { Value::number(system.encode_utf16().count() as f64) };
        let schema = if first { schema.clone() } else { Value::Null };
        self.seen.borrow_mut().push(object(vec![("system", system), ("user", Value::text(user)), ("schema", schema)]));
        ANSWERS.get(n % (ANSWERS.len() + 1)).map(|a| (*a).to_string()).ok_or_else(|| "down".to_string())
    }
}

struct Server {
    reply: (u16, String),
    request: RefCell<Option<Value>>,
}

impl EngineHttp for Server {
    fn post(&self, url: &str, headers: &[(&str, String)], body: &str, _: u64) -> Result<(u16, String), String> {
        let headers = Value::Obj(headers.iter().map(|(k, v)| ((*k).to_string(), Value::text(v.as_str()))).collect());
        *self.request.borrow_mut() = Some(object(vec![("url", Value::text(url)), ("headers", headers), ("body", Value::text(body))]));
        Ok(self.reply.clone())
    }
}

fn engine_case(input: &Value) -> Value {
    let number = |key: &str| input.get(key).and_then(Value::as_f64);
    let server = Server { reply: (number("status").unwrap() as u16, text(input, "body").to_string()), request: RefCell::new(None) };
    let engine = Engine {
        base_url: "http://127.0.0.1:1/v1".into(),
        api_key: "made-up".into(),
        ready: flag(input, "ready").unwrap(),
        slots: number("slots").unwrap() as u32,
        max_tokens: number("maxTokens").map(|n| n as u32),
        own_slot_only: flag(input, "ownSlotOnly").unwrap(),
    };
    let Some(ask) = engine_ask(engine, &server) else { return object(vec![("made", Value::Bool(false))]) };
    let schema = object(vec![("type", Value::text("object"))]);
    let result = ask.call("s", "שאלה", &schema, flag(input, "strict").unwrap(), 2500);
    let request = server.request.borrow().clone().unwrap_or(Value::Null);
    let last = match result {
        Ok(ok) => ("ok", Value::text(ok)),
        Err(error) => ("error", Value::text(error)),
    };
    object(vec![("made", Value::Bool(true)), ("request", request), last])
}

#[test]
fn same_as_typescript() {
    let model = Model { next: Cell::new(0), seen: RefCell::new(vec![]) };
    let mut router = ToolRouter::new(ASK_TIMEOUT_MS, 3);
    let mut seen = 0;
    for line in CASES.lines().filter(|l| !l.is_empty()) {
        let case = Value::parse(line).expect("a JSON line");
        let name = text(&case, "fn");
        let (input, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let intent = match text(input, "intent") {
            "pbr" => Some(FlowIntent::Pbr),
            "sprite" => Some(FlowIntent::Sprite),
            _ => None,
        };
        let got = match name {
            "searchTools" => texts(&SEARCH_TOOLS),
            "flowIntent" => maybe(flow_intent(text(input, "text")).map(FlowIntent::name)),
            "asksRecurring" => Value::Bool(asks_recurring(text(input, "text"))),
            "isSimpleTurn" => Value::Bool(is_simple_turn(text(input, "text"), &list(input, "groups"))),
            "intentNote" => maybe(intent_note(intent, &list(input, "tools"))),
            "musicNote" => maybe(music_note(flag(input, "music"), &list(input, "tools"))),
            "scheduleNote" => maybe(schedule_note(flag(input, "recurring"), &list(input, "tools"))),
            "parseGroups" => texts(&parse_groups(text(input, "raw"))),
            "missingNote" => {
                let Some(Value::Arr(items)) = input.get("missing") else { panic!("no list") };
                let leak = |s: &str| -> &'static str { s.to_string().leak() };
                let missing: Vec<Missing> = items.iter().map(|m| Missing { group: leak(text(m, "group")), needs: leak(text(m, "needs")) }).collect();
                maybe(missing_note(&missing))
            }
            "route" => route_value(&ToolRouter::default().route(text(input, "text"), &list(input, "available"), &list(input, "off"), None)),
            "modelRoute" => {
                let route = router.route(text(input, "text"), &list(input, "available"), &[], Some(&model));
                let asked = std::mem::take(&mut *model.seen.borrow_mut());
                object(vec![("route", route_value(&route)), ("asked", Value::Arr(asked))])
            }
            "engineAsk" => engine_case(input),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{name}: {}", input.write());
        seen += 1;
    }
    assert!(seen > 1000);
}
