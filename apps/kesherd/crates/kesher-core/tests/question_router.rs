//! R14: the question router answers as the TypeScript does (packages/core/src/question-router.identity.test.ts writes
//! the fixture).

mod golden;

use kesher_core::json::Value;
use kesher_core::question_router::{answer_status, classify_question, context_for, plan_route, prompt_for, task_from_question, vet_answer, AskClass, AskEnv, AskIntent, AskLang, AskRow};

fn text(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or_else(|| panic!("no text {k}")).to_string()
}

fn flag(v: &Value, k: &str) -> bool {
    matches!(v.get(k), Some(Value::Bool(true)))
}

fn list<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    match v.get(k) {
        Some(Value::Arr(items)) => items,
        _ => panic!("no list {k}"),
    }
}

fn rows(v: &Value) -> Vec<AskRow> {
    list(v, "rows").iter().map(|r| AskRow { id: text(r, "id"), title: text(r, "title"), status: text(r, "status"), run_by: r.get("runBy").and_then(Value::as_str).map(str::to_string) }).collect()
}

fn intent(s: &str) -> AskIntent {
    [AskIntent::Running, AskIntent::Finished, AskIntent::Stuck, AskIntent::Queue, AskIntent::Quota, AskIntent::Task, AskIntent::Code, AskIntent::Decision, AskIntent::Judgment, AskIntent::Unclear]
        .into_iter()
        .find(|i| i.as_str() == s)
        .unwrap_or_else(|| panic!("intent {s}"))
}

fn class_of(v: &Value) -> AskClass {
    AskClass { intent: intent(&text(v, "intent")), lang: if text(v, "lang") == "he" { AskLang::He } else { AskLang::En }, ids: list(v, "ids").iter().map(|i| i.as_str().unwrap().to_string()).collect() }
}

fn strings(v: &Value, k: &str) -> Vec<String> {
    list(v, k).iter().map(|i| i.as_str().unwrap().to_string()).collect()
}

#[test]
fn every_fixture_case_matches() {
    let mut seen = std::collections::HashMap::<String, usize>::new();
    for (line, case) in golden::cases("question_router") {
        let f = text(&case, "fn");
        let input = case.get("in").expect("in");
        let out = case.get("out").expect("out");
        *seen.entry(f.clone()).or_default() += 1;
        match f.as_str() {
            "classify" => {
                let got = classify_question(&text(input, "q"));
                assert_eq!(got, class_of(out), "{line}");
            }
            "status" => {
                let q = text(input, "q");
                let want = out.as_str().map(str::to_string);
                assert_eq!(answer_status(&classify_question(&q), &rows(input)), want, "{line}");
            }
            "context" => {
                let q = text(input, "q");
                let (data, ids) = context_for(&classify_question(&q), &q, &rows(input));
                assert_eq!(data, text(out, "text"), "{line}");
                assert_eq!(ids, strings(out, "ids"), "{line}");
            }
            "task" => {
                let (title, goal) = task_from_question(&text(input, "q"));
                assert_eq!((title, goal), (text(out, "title"), text(out, "goal")), "{line}");
            }
            "prompt" => {
                let (system, user) = prompt_for(&text(input, "q"), &text(input, "data"), flag(input, "open"));
                assert_eq!((system, user), (text(out, "system"), text(out, "user")), "{line}");
            }
            "plan" => {
                let env = input.get("env").unwrap();
                let env = AskEnv { cpu_ready: flag(env, "cpuReady"), gpu_loaded: flag(env, "gpuLoaded"), game_running: flag(env, "gameRunning") };
                let plan = plan_route(&class_of(input.get("c").unwrap()), flag(input, "answered"), env, flag(input, "stronger"));
                let why = out.get("why").unwrap();
                assert_eq!(plan.route.as_str(), text(out, "route"), "{line}");
                assert_eq!((plan.why_he, plan.why_en), (text(why, "he").as_str(), text(why, "en").as_str()), "{line}");
            }
            "vet" => {
                let got = vet_answer(&text(input, "text"), &strings(input, "ids"), flag(input, "open"));
                assert_eq!(got, out.as_str().map(str::to_string), "{line}");
            }
            other => panic!("unknown fn {other}"),
        }
    }
    for f in ["classify", "status", "context", "task", "prompt", "plan", "vet"] {
        assert!(seen.get(f).copied().unwrap_or(0) > 10, "{f} is covered");
    }
}
