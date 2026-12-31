use kesher_base::json::Value;
use kesher_tools::chat_code::{QueueInput, build_chat_code_queue, chat_code_eligible, chat_code_files, chat_code_prompt, check_chat_diff, gemini_chat_room};

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn strings(v: &Value, key: &str) -> Vec<String> {
    list(v, key).iter().map(|s| s.as_str().unwrap().to_string()).collect()
}

fn pairs(v: &Value, key: &str) -> Vec<(String, String)> {
    list(v, key)
        .iter()
        .map(|p| {
            let Value::Arr(p) = p else { panic!("pair") };
            (p[0].as_str().unwrap().to_string(), p[1].as_str().unwrap().to_string())
        })
        .collect()
}

fn obj(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn strs<'a>(items: impl IntoIterator<Item = &'a String>) -> Value {
    Value::Arr(items.into_iter().map(|s| Value::Str(s.clone())).collect())
}

#[test]
fn matches_the_golden_cases() {
    let mut count = 0;
    for line in include_str!("../../kesher-core/tests/fixtures/chat_code.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        let t = case.get("t").cloned().unwrap_or(Value::Null);
        let made = match text(&case, "kind").unwrap() {
            "eligible" => match chat_code_eligible(&t) {
                Ok(()) => obj(vec![("ok", Value::Bool(true))]),
                Err(why) => obj(vec![("ok", Value::Bool(false)), ("why", Value::Str(why))]),
            },
            "files" => {
                let texts = case.get("texts").unwrap();
                let read = |p: &str| match texts.get(p)? {
                    Value::Str(s) => Some(s.clone()),
                    n => Some("z".repeat(n.as_f64().unwrap() as usize)),
                };
                chat_code_files(&t, &strings(&case, "tree"), read).map_or(Value::Null, |files| Value::Arr(files.iter().map(|(p, s)| strs([p, s])).collect()))
            }
            "prompt" => Value::Str(chat_code_prompt(&t, &pairs(&case, "files"), "abc1234")),
            "room" => Value::number(gemini_chat_room(case.get("cap").and_then(Value::as_f64).unwrap(), case.get("used").and_then(Value::as_f64).unwrap())),
            "diff" => {
                let me = case.get("me").unwrap();
                match check_chat_diff(&text(&case, "raw").unwrap().replace("<long>", &"y".repeat(60_000)), &t, text(me, "username"), text(me, "home")) {
                    Ok((diff, files)) => {
                        let files = files.iter().map(|f| obj(vec![("path", Value::Str(f.path.clone())), ("status", Value::text(f.status)), ("added", strs(&f.added))]));
                        obj(vec![("diff", Value::Str(diff)), ("files", Value::Arr(files.collect()))])
                    }
                    Err(reason) => obj(vec![("reason", Value::Str(reason))]),
                }
            }
            "queue" => {
                let (done, unseen) = (strings(&case, "done"), strings(&case, "unseen"));
                let input = QueueInput {
                    tasks: list(&case, "tasks"),
                    blocked: text(&case, "blocked"),
                    sha: "abc1234",
                    done: &done,
                    room: case.get("room").and_then(Value::as_f64),
                };
                let files = |t: &Value| (!unseen.iter().any(|id| Some(id.as_str()) == text(t, "id"))).then(Vec::new);
                let leaks = |prompt: &str| text(&case, "leak").is_some_and(|id| prompt.contains(&format!("task {id}:")));
                let (codes, ending) = build_chat_code_queue(&input, files, leaks);
                obj(vec![("codes", Value::Arr(codes)), ("ending", Value::Str(ending))])
            }
            kind => panic!("unknown case {kind}"),
        };
        assert_eq!(made.write(), case.get("made").unwrap().write(), "{line}");
        count += 1;
    }
    assert!(count > 60);
}
