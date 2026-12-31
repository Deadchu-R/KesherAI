use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

use kesher_base::json::Value;
use kesher_core::gate_plan::AskJson;
use kesher_core::gemini_reader_4::{answer_blocks, hash_text, scrub, Page};
use kesher_core::gemini_reader_5::*;

fn text<'a>(case: &'a Value, key: &str) -> &'a str {
    case.get(key).and_then(Value::as_str).expect("a text")
}

fn list(v: Option<&Value>) -> Option<Vec<String>> {
    let Some(Value::Arr(items)) = v else { return None };
    Some(items.iter().filter_map(|e| e.as_str().map(str::to_owned)).collect())
}

fn texts(items: Vec<String>) -> Value {
    Value::Arr(items.into_iter().map(Value::text).collect())
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
}

struct Fake {
    answer: String,
    calls: Mutex<Vec<Value>>,
}

impl AskJson for Fake {
    fn ask(&self, system: &str, user: &str, schema: &Value, strict: bool, _stop: &AtomicBool) -> Result<String, String> {
        self.calls.lock().unwrap().push(Value::Arr(vec![Value::text(system), Value::text(user), schema.clone(), Value::Bool(strict)]));
        Ok(self.answer.clone())
    }
}

fn asked(case: &Value, plan: bool) -> Value {
    let answer = text(case, "answer");
    let fake = Fake { answer: answer.into(), calls: Mutex::new(Vec::new()) };
    let body = format!("body {}", "z".repeat(13_000));
    let body = &body[..if answer == "broken" { 20 } else { 13_000 }];
    let stop = AtomicBool::new(false);
    let items = if plan { plan_items(&fake, "T", body, &stop) } else { split_tasks(&fake, "T", body, &stop) };
    let items = items
        .into_iter()
        .map(|i| {
            let mut members = vec![("title", Value::text(i.title)), ("size", Value::text(i.size)), ("category", Value::text(i.category))];
            if plan {
                members.push(("why", Value::text(i.why)));
            }
            obj(members)
        })
        .collect();
    Value::Arr(vec![Value::Arr(fake.calls.into_inner().unwrap()), Value::Arr(items)])
}

fn result(case: &Value) -> Value {
    match text(case, "kind") {
        "words" => {
            let (title, prefix) = (text(case, "title"), text(case, "prefix"));
            Value::Arr(vec![texts(distinctive_words(title, prefix)), Value::Bool(content_matches(title, text(case, "report"), prefix))])
        }
        "page" => {
            let page = Page { url: "https://gemini.google.com/app/abc123".into(), text: text(case, "text").into(), elements: list(case.get("elements")).unwrap() };
            Value::Arr(vec![texts(answer_blocks(&page)), Value::text(report_of(&page, "")), Value::text(report_of(&page, "first line")), probe_view(&page)])
        }
        "newLines" => {
            let known = list(case.get("known"));
            let (fresh, lines) = new_lines(text(case, "text"), known.as_deref());
            obj(vec![("text", Value::text(fresh)), ("lines", texts(lines))])
        }
        "scrub" => Value::Arr(vec![Value::text(scrub(text(case, "text"))), Value::text(hash_text(text(case, "text")))]),
        "links" => Value::Arr(vec![texts(top_links(text(case, "text"), 5)), texts(top_links(text(case, "text"), 2))]),
        "split" => asked(case, false),
        "plan" => asked(case, true),
        kind => panic!("unexpected case: {kind}"),
    }
}

#[test]
fn matches_the_typescript() {
    for line in include_str!("fixtures/gemini_reader_5.jsonl").lines() {
        let case = Value::parse(line).expect("valid JSON fixture");
        assert_eq!(result(&case).write(), case.get("result").expect("a result").write(), "{:.300}", line);
    }
}
