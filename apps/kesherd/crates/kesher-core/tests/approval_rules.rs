//! CP4.1: the approval rules and the answers log give what the TypeScript gives (tools/identity/fixtures/approval-rules.ts
//! writes the fixture; made-up data only).

mod golden;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use kesher_core::approval_rules as a;
use kesher_core::json::Value;

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn number(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).expect("a number")
}

fn item(v: &Value, at: usize) -> Option<&str> {
    match v {
        Value::Arr(items) => items[at].as_str(),
        _ => None,
    }
}

fn rule(v: &Value) -> a::Rule {
    a::Rule {
        tool: text(v, "tool").expect("a tool"),
        scope: text(v, "scope").expect("a scope"),
        conversation_id: text(v, "conversationId"),
        model_id: text(v, "modelId"),
        until: text(v, "until"),
        command: text(v, "command"),
        target: text(v, "target"),
    }
}

fn call(v: &Value) -> a::Call {
    a::Call {
        tool: text(v, "tool").expect("a tool"),
        model_id: text(v, "modelId").expect("a model"),
        conversation_id: text(v, "conversationId").expect("a chat"),
        command: text(v, "command"),
        target: text(v, "target"),
    }
}

const ACTIONS: [a::AskAction; 6] = [
    a::AskAction::QuickRun,
    a::AskAction::QuickCancel,
    a::AskAction::QuickApprove { allow: true },
    a::AskAction::QuickApprove { allow: false },
    a::AskAction::QuickAnswer,
    a::AskAction::QuickStop,
];

/// A record as the TypeScript holds it before it has a time: its member order, no `at`.
fn untimed(r: &a::AnswerRecord) -> Value {
    let Value::Obj(mut members) = r.to_value() else { unreachable!() };
    members.remove(0);
    Value::Obj(members)
}

fn list(records: &[a::AnswerRecord]) -> Value {
    Value::Arr(records.iter().map(a::AnswerRecord::to_value).collect())
}

#[test]
fn the_rules_and_the_log_match_the_typescript() {
    let folder = std::env::temp_dir().join(format!("kesher-approval-rules-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&folder);
    let clock = Arc::new(AtomicU64::new(0));
    let mut log: Option<a::AskAnswers> = None;
    let (mut logs, mut checked) = (0, 0);
    for (line, case) in golden::cases("approval-rules") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let got = match text(&case, "fn").expect("fn").as_str() {
            "tool" => Value::Bool(a::tool_matches(item(input, 0).unwrap(), item(input, 1).unwrap())),
            "target" => Value::Bool(a::target_matches(item(input, 0), item(input, 1))),
            "rule" => Value::Bool(a::rule_allows(&rule(input.get("rule").unwrap()), &call(input.get("call").unwrap()), number(input, "now"))),
            "via" => {
                let Value::Arr(pair) = input else { panic!("{line}") };
                Value::text(a::ask_answer_via(pair[0].as_str(), pair[1] == Value::Bool(true)))
            }
            "kind" => Value::text(a::answer_kind_of(ACTIONS[input.as_f64().unwrap() as usize])),
            "record" => {
                let meta = input.get("meta").filter(|m| **m != Value::Null).map(|m| a::AskMeta { title: text(m, "title"), high_risk: text(m, "risk").as_deref() == Some("high") });
                let from = input.get("from").unwrap();
                let from = a::AnswerSource { via: text(from, "via").unwrap(), device: text(from, "device") };
                let ok = input.get("ok") == Some(&Value::Bool(true));
                untimed(&a::answer_record_of(ACTIONS[number(input, "action") as usize], meta.as_ref(), &from, ok))
            }
            "clean" => list(&a::clean_ask_answers(input.get("list").unwrap(), number(input, "now"))),
            "open" => {
                let file = folder.join(format!("{logs}/ask-answers.json"));
                logs += 1;
                if let Some(start) = input.get("start").and_then(Value::as_str) {
                    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
                    std::fs::write(&file, start).unwrap();
                }
                clock.store(number(input, "now") as u64, Ordering::SeqCst);
                let shared = clock.clone();
                let log = log.insert(a::AskAnswers::new(&file, Box::new(move || shared.load(Ordering::SeqCst) as f64)));
                list(&log.recent())
            }
            "press" => {
                clock.store(number(input, "now") as u64, Ordering::SeqCst);
                let answer = input.get("answer").unwrap();
                let log = log.as_mut().expect("an open log");
                log.record(a::AnswerRecord {
                    at: 0.0,
                    kind: text(answer, "kind").unwrap(),
                    via: text(answer, "via").unwrap(),
                    device: text(answer, "device"),
                    high_risk: text(answer, "risk").as_deref() == Some("high"),
                    title: text(answer, "title").unwrap(),
                    ok: answer.get("ok") == Some(&Value::Bool(true)),
                });
                let written = std::fs::read_to_string(folder.join(format!("{}/ask-answers.json", logs - 1))).expect("a written log");
                Value::Obj(vec![("file".to_string(), Value::Str(written)), ("recent".to_string(), list(&log.recent()))])
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 1500, "{checked}");
    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn an_end_time_that_is_not_understood_allows_nothing() {
    // `Date.parse` answers NaN for some of these and the TypeScript then keeps the rule: stricter here.
    let call = a::Call { tool: "read_file".into(), ..a::Call::default() };
    for until in ["soon", "2099", "2099-01-01T00:00:00", "Jan 1, 2099", "2099-13-01T00:00:00Z"] {
        let rule = a::Rule { tool: "read_file".into(), scope: "everywhere".into(), until: Some(until.into()), ..a::Rule::default() };
        assert!(!a::rule_allows(&rule, &call, 0.0), "{until}");
    }
}

#[test]
fn a_sites_call_is_covered_only_by_a_rule_that_names_a_site() {
    let call = a::Call { tool: "browser_click".into(), target: Some("site:example.org".into()), ..a::Call::default() };
    let any = a::Rule { tool: "browser_click".into(), scope: "everywhere".into(), ..a::Rule::default() };
    let named = a::Rule { target: Some("site:example.org".into()), ..any.clone() };
    assert!(!a::any_allows(std::slice::from_ref(&any), &call, Some("site:example.org"), 0.0));
    assert!(a::any_allows(std::slice::from_ref(&any), &call, None, 0.0));
    assert!(a::any_allows(&[any, named], &call, Some("site:example.org"), 0.0));
}
