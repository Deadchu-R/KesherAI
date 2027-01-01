//! R338: the Gemini batch route answers match the TypeScript routes
//! (`packages/core/src/gemini-batch-answers.identity.test.ts` writes `fixtures/gemini_batch_answers.jsonl`).
//! Made-up data only.

use kesher_core::gemini_batch_2::{BatchStore, Entry, KindRules, Offered};
use kesher_core::gemini_batch_answers::{self as answers, ListInput};
use kesher_core::json::Value;

struct Memory(Value);

impl BatchStore for Memory {
    fn load(&mut self) -> Value {
        self.0.clone()
    }
    fn save(&mut self, state: Value) {
        self.0 = state;
    }
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("no list {key}"),
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("no text {key}"))
}

fn entry(v: &Value) -> Entry {
    Entry {
        kind: text(v, "kind").to_owned(),
        id: text(v, "id").to_owned(),
        title: text(v, "title").to_owned(),
        prompt: text(v, "prompt").to_owned(),
        category: text(v, "category").to_owned(),
        sent_at: v.get("sentAt").and_then(Value::as_str).map(str::to_owned),
    }
}

#[test]
fn the_gemini_batch_answers_match_the_fixture() {
    let mut seen = 0;
    for line in include_str!("fixtures/gemini_batch_answers.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        let offered = Offered { entries: list(&case, "entries").iter().map(entry).collect(), ..Offered::default() };
        let rules = case.get("rules").unwrap();
        let context = text(rules, "context");
        let held = text(&case, "heldWord");
        let now = case.get("now").and_then(Value::as_f64).unwrap();
        let remote = case.get("remote") == Some(&Value::Bool(true));
        let held_context = format!("{context} {held}");
        let mut store = Memory(case.get("initial").unwrap().clone());
        let mut events = Vec::new();
        for (at, call) in list(&case, "answers").iter().enumerate() {
            let blocked = call.get("blockGem") == Some(&Value::Bool(true));
            let leaks = move |t: &str| t.contains(held);
            let kinds = KindRules {
                design: text(rules, "design"),
                research: Some((if blocked { &held_context } else { context }, text(rules, "rule"))),
                code: text(rules, "code"),
            };
            let done = |_: &[i64]| Vec::new();
            let input = ListInput { offered: &offered, remote, now, leaks: &leaks, research_done: &done };
            let body = call.get("body").unwrap_or(&Value::Null);
            let route = format!("{} {}", text(call, "method"), text(call, "path"));
            let mut research = |sent: bool, ids: &[i64]| {
                events.push(Value::Obj(vec![
                    ("sent".to_owned(), Value::Bool(sent)),
                    ("ids".to_owned(), Value::Arr(ids.iter().map(|id| Value::Num(id.to_string())).collect())),
                ]));
            };
            let (status, json) = match route.as_str() {
                "GET " => answers::list(&mut store, &input),
                "POST /state" => answers::state(&mut store, body, &input, &mut research),
                "GET /limits" => answers::limits(&mut store),
                "PUT /limits" => answers::set_limits(&mut store, body),
                "PUT /mode" => answers::set_mode(&mut store, body),
                "PUT /order" => answers::set_order(&mut store, body),
                "GET /gem" => answers::gem(&mut store, &kinds, &leaks),
                "PUT /gem" => answers::set_gem(&mut store, body, &kinds, &leaks),
                other => panic!("unknown route {other}"),
            };
            let expected_status = call.get("status").and_then(Value::as_f64).unwrap();
            assert_eq!(f64::from(status), expected_status, "call {at} {route}");
            assert_eq!(json.write(), call.get("json").unwrap().write(), "call {at} {route}");
            seen += 1;
        }
        assert_eq!(Value::Arr(events).write(), case.get("researchEvents").unwrap().write());
    }
    assert!(seen >= 30, "only {seen} calls");
}
