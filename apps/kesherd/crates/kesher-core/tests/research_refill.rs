//! The Rust refill rules against the cases the TypeScript wrote (packages/core/src/research-refill.identity.test.ts).

use kesher_base::json::Value;
use kesher_core::research_refill::*;

const CASES: &str = include_str!("fixtures/research_refill.jsonl");

fn strings(v: &Value) -> Vec<String> {
    match v {
        Value::Arr(items) => items.iter().map(|i| i.as_str().expect("a string").to_string()).collect(),
        _ => panic!("an array"),
    }
}

fn candidates(v: &Value) -> Vec<RefillCandidate> {
    match v {
        Value::Arr(items) => items.iter().map(|i| RefillCandidate::from_value(i).expect("a candidate")).collect(),
        _ => panic!("an array"),
    }
}

fn list(items: Vec<RefillCandidate>) -> Value {
    Value::Arr(items.iter().map(RefillCandidate::to_value).collect())
}

fn texts(items: Vec<String>) -> Value {
    Value::Arr(items.into_iter().map(Value::Str).collect())
}

fn run(name: &str, a: &[Value]) -> Value {
    let s = |i: usize| a[i].as_str().expect("a string");
    match name {
        "consts" => Value::Obj(vec![
            (
                "REFILL".into(),
                Value::Obj(vec![
                    ("low".into(), Value::number(REFILL.low)),
                    ("fill".into(), Value::number(REFILL.fill)),
                    ("dailyCap".into(), Value::number(REFILL.daily_cap)),
                    ("everyMs".into(), Value::number(REFILL.every_ms)),
                    ("doneDays".into(), Value::number(REFILL.done_days)),
                ]),
            ),
            ("NEXT_REF".into(), Value::text(NEXT_REF)),
            ("REFILL_DEFAULTS".into(), REFILL_DEFAULTS.to_value(false)),
            ("LOOK_AHEAD".into(), Value::number(LOOK_AHEAD as f64)),
        ]),
        "cleanRefill" => clean_refill(&a[0]).to_value(false),
        "dayOf" => Value::Str(day_of(a[0].as_f64().expect("a time"))),
        "refillDue" => Value::Bool(refill_due(&RefillState::from_value(&a[0]).expect("a state"), a[1].as_f64().expect("a time"))),
        "cleanTopic" => Value::Str(clean_topic(s(0))),
        "workListResearch" => list(work_list_research(s(0))),
        "skippedForResearch" => list(skipped_for_research(s(0))),
        "categoryOrder" => texts(category_order(s(0))),
        "openCategoryIds" => texts(open_category_ids(s(0))),
        "nextTopicsPrompt" => Value::Str(next_topics_prompt(&strings(&a[0]))),
        "orderCandidates" => list(order_candidates(&candidates(&a[0]), &strings(&a[1]))),
        "refillPlan" => {
            let p = &a[0];
            let state = RefillState::from_value(p.get("state").expect("state")).expect("a state");
            // A spread keeps the input's key order: `lastCheckAt` stays where it was, else it comes last.
            let check_first = match p.get("state") {
                Some(Value::Obj(m)) => m.iter().position(|(k, _)| k == "lastCheckAt").is_some_and(|c| m.iter().position(|(k, _)| k == "next").is_some_and(|n| c < n)),
                _ => false,
            };
            let taken = match p.get("taken") {
                Some(Value::Arr(items)) => items.iter().map(|t| TakenTopic { topic: t.get("topic").and_then(Value::as_str).expect("topic").to_string(), done_at: t.get("doneAt").and_then(Value::as_f64) }).collect(),
                _ => Vec::new(),
            };
            let input = PlanInput {
                waiting: p.get("waiting").and_then(Value::as_f64).expect("waiting"),
                state,
                now: p.get("now").and_then(Value::as_f64).expect("now"),
                candidates: candidates(p.get("candidates").expect("candidates")),
                taken,
                queue_on: matches!(p.get("queueOn"), Some(Value::Bool(true))),
                open_categories: p.get("openCategories").map(strings).unwrap_or_default(),
            };
            refill_plan(&input).to_value(!check_first)
        }
        other => panic!("unknown case {other}"),
    }
}

#[test]
fn every_case_matches_the_typescript() {
    let mut names = std::collections::BTreeSet::new();
    for (i, line) in CASES.lines().enumerate() {
        let case = Value::parse(line).expect("a JSON line");
        let name = case.get("fn").and_then(Value::as_str).expect("fn");
        let Some(Value::Arr(args)) = case.get("a") else { panic!("args") };
        let got = run(name, args).write();
        let want = case.get("out").expect("out").write();
        assert_eq!(got, want, "case {i} ({name}): {line}");
        names.insert(name.to_string());
    }
    assert_eq!(names.len(), 12);
}
