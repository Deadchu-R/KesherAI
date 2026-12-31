use grep_matcher::Matcher;
use kesher_base::json::Value;
use kesher_core::gemini_reader_2::{parse_chats, GeminiChat};
use kesher_core::gemini_reader_3::*;

fn text<'a>(case: &'a Value, key: &str) -> &'a str {
    case.get(key).and_then(Value::as_str).expect("a text")
}

fn list(case: &Value, key: &str) -> Vec<String> {
    let Some(Value::Arr(items)) = case.get(key) else { panic!("a list") };
    items.iter().filter_map(|e| e.as_str().map(str::to_owned)).collect()
}

fn num(n: Option<u64>) -> Value {
    n.map_or(Value::Null, |n| Value::Num(n.to_string()))
}

fn result(case: &Value) -> Value {
    match text(case, "kind") {
        "names" => Value::text(RESEARCH_DOC),
        "buttonNames" => {
            let label = text(case, "label").as_bytes();
            Value::Arr([&*RECENT_HEADER, &*EXPAND_TEXT, &*OPEN_REPORT].iter().map(|re| Value::Bool(re.is_match(label).unwrap())).collect())
        }
        "elements" => {
            let e = list(case, "elements");
            let one = [GeminiChat { id: "a".into(), title: "a".into(), url: "a".into() }];
            Value::Arr(vec![
                num(find_button(&e, &EXPAND_TEXT)),
                num(find_button(&e, &OPEN_REPORT)),
                num(chat_link_ref(&e, "abc123")),
                num(chat_link_ref(&e, "def456")),
                Value::Bool(account_seen(&e)),
                Value::Bool(still_writing(&e)),
                Value::Bool(signed_out("https://gemini.google.com/app", &e, &[])),
                Value::Bool(signed_out("https://gemini.google.com/app", &e, &one)),
                Value::Bool(signed_out("HTTPS://accounts.google.com/x", &e, &parse_chats(&e))),
            ])
        }
        "messageKind" => {
            let flag = |key: &str| matches!(case.get(key), Some(Value::Bool(true)));
            let s = Prefixes { prefix: text(case, "prefix"), plan_on: flag("planOn"), plan_prefix: text(case, "planPrefix") };
            match message_kind(text(case, "text"), &list(case, "elements"), &s, flag("strict")) {
                None => Value::Null,
                Some((kind, title)) => {
                    let mut members = vec![("kind".to_owned(), Value::text(if kind.plan { "plan" } else { "research" }))];
                    members.extend(kind.id.map(|id| ("id".to_owned(), Value::Num(id.to_string()))));
                    members.push(("title".to_owned(), Value::text(title)));
                    Value::Obj(members)
                }
            }
        }
        "document" => Value::text(research_document(text(case, "text"))),
        kind => panic!("unexpected case: {kind}"),
    }
}

#[test]
fn matches_the_typescript() {
    for line in include_str!("fixtures/gemini_reader_3.jsonl").lines() {
        let case = Value::parse(line).expect("valid JSON fixture");
        assert_eq!(result(&case).write(), case.get("result").expect("a result").write(), "{line}");
    }
}
