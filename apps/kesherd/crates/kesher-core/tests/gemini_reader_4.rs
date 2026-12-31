use kesher_base::json::Value;
use kesher_core::gemini_reader_3::Prefixes;
use kesher_core::gemini_reader_4::*;

fn text<'a>(case: &'a Value, key: &str) -> &'a str {
    case.get(key).and_then(Value::as_str).expect("a text")
}

fn page(case: &Value, key: &str) -> Page {
    let elements = match case.get("elements") {
        Some(Value::Arr(items)) => items.iter().filter_map(|e| e.as_str().map(str::to_owned)).collect(),
        _ => Vec::new(),
    };
    Page { url: "https://gemini.google.com/app/abc123".into(), text: text(case, key).into(), elements }
}

fn result(case: &Value) -> Value {
    match text(case, "kind") {
        "page" => {
            let p = page(case, "text");
            let plan_on = matches!(case.get("planOn"), Some(Value::Bool(true)));
            let s = Prefixes { prefix: text(case, "prefix"), plan_on, plan_prefix: text(case, "planPrefix") };
            Value::Arr(vec![
                Value::Bool(deep_research_seen(&p)),
                Value::Bool(deep_research_pending(&p)),
                Value::Bool(not_ready_yet(&p)),
                Value::text(first_user_message(&p)),
                Value::text(page_hash(&p)),
                Value::Arr(user_messages(&p).into_iter().map(Value::text).collect()),
                Value::Bool(mixed_conversations(&p, &s)),
                Value::text(latest_answer(&p, "")),
                Value::text(latest_answer(&p, " first  line ")),
                Value::Bool(chat_loaded(&p, "abc123", None)),
            ])
        }
        "loaded" => Value::Bool(chat_loaded(&page(case, "text"), "abc123", Some(&page(case, "before")))),
        "confirmation" => Value::Bool(schedule_confirmation(text(case, "answer"))),
        "path" => Value::Bool(chat_path_ok(text(case, "url"), text(case, "id"))),
        kind => panic!("unexpected case: {kind}"),
    }
}

#[test]
fn matches_the_typescript() {
    for line in include_str!("fixtures/gemini_reader_4.jsonl").lines() {
        let case = Value::parse(line).expect("valid JSON fixture");
        assert_eq!(result(&case).write(), case.get("result").expect("a result").write(), "{line}");
    }
}
