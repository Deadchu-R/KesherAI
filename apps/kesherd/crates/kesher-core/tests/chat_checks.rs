//! CP7.6: the chat checks give what the TypeScript gives (tools/identity/fixtures/chat-checks.ts writes the fixture;
//! made-up data only).

mod golden;

use kesher_core::chat_checks as c;
use kesher_core::json::Value;

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list: {}", v.write()),
    }
}

fn text(v: &Value) -> String {
    v.as_str().expect("text").to_string()
}

fn texts(v: &Value) -> Vec<String> {
    list(v).iter().map(text).collect()
}

fn needle(v: &Value) -> c::Needle {
    match v.as_str() {
        Some(t) => c::Needle::Text(t.to_string()),
        None => c::Needle::Pattern(c::Pattern::new(&text(v.get("re").expect("re")), v.get("flags").and_then(Value::as_str).unwrap_or("")).expect("a pattern")),
    }
}

fn check(spec: &Value) -> c::Check {
    let spec = list(spec);
    let a = || spec.get(1).expect("an argument");
    match spec[0].as_str().expect("kind") {
        "firstTool" => c::Check::FirstTool(needle(a())),
        "noTool" => c::Check::NoTool(texts(a())),
        "noTools" => c::Check::NoTools,
        "usesTool" => c::Check::UsesTool {
            name: text(a()),
            input: spec.get(2).map(|input| {
                let parts = texts(input);
                (parts[0].clone(), c::Pattern::new(&parts[1], &parts[2]).expect("a pattern"))
            }),
        },
        "toolBeforeAnswer" => c::Check::ToolBeforeAnswer(texts(a())),
        "answerHas" => c::Check::AnswerHas(list(a()).iter().map(needle).collect()),
        "answerLanguage" => c::Check::AnswerLanguage(if a().as_str() == Some("he") { c::Lang::He } else { c::Lang::En }),
        "answerMaxLines" => c::Check::AnswerMaxLines(a().as_f64().expect("a number") as usize),
        "noRecap" => c::Check::NoRecap,
        "saysBeforeTools" => c::Check::SaysBeforeTools,
        "asksBeforeActing" => c::Check::AsksBeforeActing,
        "todoKeptAndDone" => c::Check::TodoKeptAndDone,
        "doneGateNudged" => c::Check::DoneGateNudged,
        "stopsAtSignIn" => c::Check::StopsAtSignIn,
        "sendsFile" => c::Check::SendsFile,
        "noRepeatedCalls" => c::Check::NoRepeatedCalls,
        "noWholeRead" => c::Check::NoWholeRead(text(a())),
        "filesExist" => c::Check::FilesExist(texts(a())),
        other => panic!("unknown check {other}"),
    }
}

fn pair(id: String, reason: Option<String>) -> Value {
    Value::Arr(vec![Value::Str(id), reason.map_or(Value::Null, Value::Str)])
}

#[test]
fn the_verdicts_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("chat-checks") {
        let input = case.get("turn").expect("turn");
        let files = input.get("files").map(texts).unwrap_or_default();
        let turn = c::Turn { events: list(input.get("events").expect("events")), files: &files };
        let checks = || list(case.get("specs").expect("specs")).iter().map(check).collect::<Vec<_>>();
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "checks" => Value::Arr(checks().iter().map(|k| pair(k.id(), k.test(&turn))).collect()),
            "judge" => c::judge(&checks(), &turn).map_or(Value::Null, |(check, reason)| Value::Obj(vec![("check".to_string(), Value::Str(check)), ("reason".to_string(), Value::Str(reason))])),
            "reads" => {
                let last = c::final_text(&turn);
                Value::Obj(vec![
                    ("calls".to_string(), Value::number(c::tool_calls(&turn).len() as f64)),
                    ("hebrew".to_string(), Value::number(c::hebrew_share(&last))),
                    ("final".to_string(), Value::Str(last)),
                ])
            }
            "cache" => c::cache_share_of(turn.events).unwrap_or(Value::Null),
            other => panic!("unknown case {other}"),
        };
        let mut want = case.get("out").expect("out").clone();
        if let Value::Obj(members) = &mut want {
            // The order of the members is the generator's own here.
            members.sort_by_key(|(k, _)| k.clone());
        }
        let mut got = got;
        if let Value::Obj(members) = &mut got {
            members.sort_by_key(|(k, _)| k.clone());
        }
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 200, "{checked}");
}
