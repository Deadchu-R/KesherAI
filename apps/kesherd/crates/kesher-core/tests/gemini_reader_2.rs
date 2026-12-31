use grep_matcher::Matcher;
use kesher_base::json::Value;
use kesher_core::gemini_reader_2::*;

fn text<'a>(case: &'a Value, key: &str) -> &'a str {
    case.get(key).and_then(Value::as_str).expect("a text")
}

fn num<T: ToString>(n: T) -> Value {
    Value::Num(n.to_string())
}

fn result(case: &Value) -> Value {
    let obj = |members: Vec<(&str, Value)>| Value::Obj(members.into_iter().map(|(k, v)| (k.into(), v)).collect());
    match text(case, "kind") {
        "limits" => obj(vec![
            ("MAX_PLAIN_PROBES_PER_RUN", num(MAX_PLAIN_PROBES_PER_RUN)),
            ("SEEN_STOP", num(SEEN_STOP)),
            ("PROBE_DELAY_MS", num(PROBE_DELAY_MS)),
            ("LOAD_WAIT_MS", num(LOAD_WAIT_MS)),
            ("MAX_WAITING_PROMPTS", num(MAX_WAITING_PROMPTS)),
            ("GEMINI_HOME", Value::text(GEMINI_HOME)),
        ]),
        "hasPrefix" => Value::Bool(has_prefix(text(case, "title"), text(case, "prefix"))),
        "chatKind" => {
            let plan_on = matches!(case.get("planOn"), Some(Value::Bool(true)));
            match chat_kind(text(case, "title"), text(case, "prefix"), plan_on, text(case, "planPrefix")) {
                None => Value::Null,
                Some(kind) => {
                    let mut members = vec![("kind", Value::text(if kind.plan { "plan" } else { "research" }))];
                    members.extend(kind.id.map(|id| ("id", num(id))));
                    obj(members)
                }
            }
        }
        "parseChats" => {
            let Some(Value::Arr(elements)) = case.get("elements") else { panic!("elements") };
            let elements: Vec<String> = elements.iter().filter_map(|e| e.as_str().map(str::to_owned)).collect();
            Value::Arr(parse_chats(&elements).into_iter().map(|c| obj(vec![("id", Value::text(c.id)), ("title", Value::text(c.title)), ("url", Value::text(c.url))])).collect())
        }
        "buttons" => {
            let label = text(case, "label").as_bytes();
            Value::Arr([&*MENU_BUTTON, &*MORE_CHATS].iter().map(|re| Value::Bool(re.is_match(label).unwrap())).collect())
        }
        kind => panic!("unexpected case: {kind}"),
    }
}

#[test]
fn matches_the_typescript() {
    for line in include_str!("fixtures/gemini_reader_2.jsonl").lines() {
        let case = Value::parse(line).expect("valid JSON fixture");
        assert_eq!(result(&case).write(), case.get("result").expect("a result").write(), "{line}");
    }
}
