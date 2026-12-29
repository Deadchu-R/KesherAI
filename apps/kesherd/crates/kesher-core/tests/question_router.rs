//! R14: the question router answers as the TypeScript does (packages/core/src/question-router.identity.test.ts records it).

mod golden;

use std::collections::HashMap;

use kesher_core::json::Value;
use kesher_core::question_router::*;

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("no text {key}"))
}

fn flag(v: &Value, key: &str) -> bool {
    matches!(v.get(key), Some(Value::Bool(true)))
}

fn strings(v: &Value, key: &str) -> Vec<String> {
    match v.get(key) {
        Some(Value::Arr(items)) => items.iter().map(|i| i.as_str().expect("a string").to_string()).collect(),
        _ => panic!("no list {key}"),
    }
}

fn optional(v: &Value, key: &str) -> Option<String> {
    match v.get(key) {
        Some(Value::Null) => None,
        Some(Value::Str(s)) => Some(s.clone()),
        _ => panic!("no text or null {key}"),
    }
}

fn rows(v: &Value) -> Vec<AskRow> {
    let Some(Value::Arr(items)) = v.get("rows") else { panic!("no rows") };
    items
        .iter()
        .map(|r| AskRow { id: text(r, "id").into(), title: text(r, "title").into(), status: text(r, "status").into(), run_by: r.get("runBy").and_then(Value::as_str).map(str::to_string) })
        .collect()
}

#[test]
fn every_recorded_case_is_answered_the_same() {
    let mut sets: HashMap<String, Vec<AskRow>> = HashMap::new();
    let mut seen: HashMap<String, usize> = HashMap::new();
    for (line, v) in golden::cases("question_router") {
        let kind = text(&v, "fn").to_string();
        *seen.entry(kind.clone()).or_default() += 1;
        let q = v.get("q").and_then(Value::as_str).unwrap_or("");
        let class = classify_question(q);
        match kind.as_str() {
            "rows" => {
                sets.insert(text(&v, "name").to_string(), rows(&v));
            }
            "classify" => {
                assert_eq!(class.intent.as_str(), text(&v, "intent"), "{line}");
                assert_eq!(class.lang.as_str(), text(&v, "lang"), "{line}");
                assert_eq!(class.ids, strings(&v, "ids"), "{line}");
            }
            "status" => assert_eq!(answer_status(&class, &sets[text(&v, "rows")]), optional(&v, "out"), "{line}"),
            "context" => {
                let got = context_for(&class, q, &sets[text(&v, "rows")]);
                assert_eq!(got.text, text(&v, "text"), "{line}");
                assert_eq!(got.ids, strings(&v, "ids"), "{line}");
            }
            "plan" => {
                let env = AskEnv { cpu_ready: flag(&v, "cpuReady"), gpu_loaded: flag(&v, "gpuLoaded"), game_running: flag(&v, "gameRunning") };
                let plan = plan_route(&class, flag(&v, "answered"), env, flag(&v, "stronger"));
                assert_eq!((plan.route.as_str(), plan.why_he, plan.why_en), (text(&v, "route"), text(&v, "he"), text(&v, "en")), "{line}");
            }
            "prompt" => {
                let (system, user) = prompt_for(q, text(&v, "data"), flag(&v, "open"));
                assert_eq!((system.as_str(), user.as_str()), (text(&v, "system"), text(&v, "user")), "{line}");
            }
            "task" => {
                let (title, goal) = task_from_question(q);
                assert_eq!((title.as_str(), goal.as_str()), (text(&v, "title"), text(&v, "goal")), "{line}");
            }
            "vet" => assert_eq!(vet_answer(text(&v, "text"), &strings(&v, "ids"), flag(&v, "open")), optional(&v, "out"), "{line}"),
            other => panic!("unknown case {other}"),
        }
    }
    for kind in ["rows", "classify", "status", "context", "plan", "prompt", "task", "vet"] {
        assert!(seen.get(kind).copied().unwrap_or(0) > 0, "no {kind} cases");
    }
}

#[test]
fn constants_match_the_typescript() {
    assert_eq!(CONTEXT_ROWS, 15);
    assert_eq!(NO_DATA, "NOT_IN_DATA");
}
