//! MC1.4: the live view answers as `control-live.ts` recorded (tools/identity/fixtures/control-live.ts), and its routes.

use std::path::Path;

use kesher_core::browser_safety::BrowserAction;
use kesher_core::control::actions::Entry;
use kesher_core::control::live::{self, control_note_delay, is_control_tool, merge_control_log, Asked, Now, Screens, Watchers};
use kesher_core::json::Value;

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn num(v: &Value, key: &str) -> f64 {
    match v.get(key) {
        Some(Value::Num(n)) => n.parse().unwrap(),
        _ => panic!("no number {key}"),
    }
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => panic!("no list {key}"),
    }
}

fn flag(v: &Value, key: &str) -> bool {
    matches!(v.get(key), Some(Value::Bool(true)))
}

#[test]
fn answers_as_recorded() {
    let file = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/control-live.jsonl");
    let recorded = std::fs::read_to_string(file).unwrap();
    let mut watchers = Watchers::default();
    let mut cases = 0;
    for line in recorded.lines() {
        let case = Value::parse(line).unwrap();
        let owned = |v: &Value, k: &str| text(v, k).map(str::to_string);
        cases += 1;
        match text(&case, "part").unwrap() {
            "merge" => {
                let browser: Vec<BrowserAction> = list(&case, "browser")
                    .iter()
                    .map(|a| BrowserAction { at: num(a, "at"), tool: owned(a, "tool").unwrap(), site: owned(a, "site"), target: owned(a, "target"), ok: flag(a, "ok"), note: owned(a, "note") })
                    .collect();
                let computer: Vec<Entry> = list(&case, "computer")
                    .iter()
                    .map(|a| Entry { at: num(a, "at"), chat: owned(a, "conversationId").unwrap(), action: owned(a, "action").unwrap(), app: owned(a, "app").unwrap(), ok: flag(a, "ok"), note: owned(a, "note") })
                    .collect();
                let out = Value::Arr(merge_control_log(&browser, &computer, num(&case, "n") as usize));
                assert_eq!(out.write(), case.get("out").unwrap().write(), "{line}");
            }
            "tool" => assert_eq!(is_control_tool(text(&case, "name").unwrap()), flag(&case, "out"), "{line}"),
            "delay" => assert_eq!(control_note_delay(num(&case, "waiting")), num(&case, "out"), "{line}"),
            "mark" => {
                let chats: Vec<&str> = list(&case, "chats").iter().filter_map(Value::as_str).collect();
                watchers.mark(&chats, num(&case, "now"));
            }
            "watching" => assert_eq!(watchers.watching(text(&case, "chat").unwrap(), num(&case, "now")), flag(&case, "out"), "{line}"),
            part => panic!("unknown part {part}"),
        }
    }
    assert_eq!(cases, 28);
}

#[derive(Default)]
struct Fake {
    paused: bool,
    seen: Vec<String>,
}

impl Screens for Fake {
    fn now_state(&self) -> Now {
        let click = |at| BrowserAction { at, tool: "browser_click".into(), ok: true, ..BrowserAction::default() };
        Now { paused: self.paused, mode: "auto".into(), browser_log: vec![click(1.0), click(2.0)], approvals: vec![Value::text("card")], ..Now::default() }
    }
    fn set_paused(&mut self, on: bool) {
        self.paused = on;
    }
    fn bubble_seen(&mut self, bubble: &str) {
        self.seen.push(bubble.to_string());
    }
}

#[test]
fn the_routes_mark_watchers_pause_and_shorten_the_lite_view() {
    let (mut watchers, mut screens) = (Watchers::default(), Fake::default());
    let mut ask = |watchers: &mut Watchers, method: &str, path: &str, query: &'static str, body: &str| {
        let body = Value::parse(body).unwrap();
        let query = move |name: &str| (name == query).then(|| "1".to_string());
        live::handle(watchers, &mut screens, &Asked { method, path, query: &query, body: &body }, 100.0).map(|(code, v)| (code, v.write()))
    };
    let (code, lite) = ask(&mut watchers, "GET", "/api/control/live", "lite", "null").unwrap();
    assert!(code == 200 && lite.contains("\"approvals\":[]") && lite.matches("browser_click").count() == 1 && lite.ends_with("\"task\":null}"), "{lite}");
    assert!(!watchers.watching("c1", 100.0));
    let full = ask(&mut watchers, "GET", "/api/control/live", "watch", "null").unwrap().1;
    assert!(full.contains("\"approvals\":[\"card\"]") && full.matches("browser_click").count() == 2);
    assert!(watchers.watching("c1", 100.0));
    assert_eq!(ask(&mut watchers, "POST", "/api/control/seen", "", r#"{"chats":["c9",7],"bubbleId":"b1"}"#).unwrap().0, 200);
    assert_eq!(ask(&mut watchers, "POST", "/api/control/pause", "", r#"{"on":true}"#), Some((200, r#"{"paused":true}"#.to_string())));
    assert_eq!(ask(&mut watchers, "POST", "/api/control/pause", "", r#"{"on":"yes"}"#).unwrap().0, 400);
    assert_eq!(ask(&mut watchers, "GET", "/api/control/decisions", "", "null"), None);
    assert!(screens.paused);
    assert_eq!(screens.seen, ["b1"]);
}
