//! engine_agent_evals.rs against what the TypeScript answers (packages/core/src/engine-agent-evals.identity.test.ts).

use std::collections::HashMap;

use kesher_core::engine_agent_evals::*;
use kesher_core::json::Value;

const CASES: &str = include_str!("fixtures/engine_agent_evals.jsonl");

fn text(v: &Value) -> String {
    v.as_str().unwrap().to_string()
}

fn list(v: &Value) -> Vec<Value> {
    match v {
        Value::Arr(a) => a.clone(),
        _ => panic!("not a list"),
    }
}

fn texts(v: &Value) -> Vec<String> {
    list(v).iter().map(text).collect()
}

fn flag(v: Option<&Value>) -> bool {
    matches!(v, Some(Value::Bool(true)))
}

fn opt_text(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).map(str::to_string)
}

fn opt_flag(v: Option<&Value>) -> Option<bool> {
    match v {
        Some(Value::Bool(b)) => Some(*b),
        _ => None,
    }
}

fn opt_num(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn strings(v: Vec<String>) -> Value {
    Value::Arr(v.into_iter().map(Value::text).collect())
}

fn sample_result(pass: bool, retried: bool) -> EvalResult {
    EvalResult { id: "x".into(), pass, reasons: vec![], routed: None, retried, calls: vec![], ms: 1.0 }
}

#[test]
fn same_as_typescript() {
    let mut seen = 0;
    for line in CASES.lines() {
        let case = Value::parse(line).unwrap();
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let got = match text(case.get("fn").unwrap()).as_str() {
            "parse" => match parse_eval_jobs(input.as_str().unwrap()) {
                Ok(jobs) => object(vec![("jobs", Value::Arr(jobs))]),
                Err(e) => object(vec![("error", Value::text(if e.starts_with("Line ") { e } else { "throws".into() }))]),
            },
            "fake" => {
                let console = input.get("console").map_or(vec![], |c| if matches!(c, Value::Null) { vec![] } else { texts(c) });
                let mut fake = FakeEngine::new(&text(input.get("engine").unwrap()), &console).unwrap();
                let tools = fake.tools().into_iter().map(|t| object(vec![("name", Value::text(t.name)), ("risk", Value::text(t.risk))])).collect();
                let outputs = texts(input.get("calls").unwrap()).iter().map(|n| fake.call(n).map_or(Value::Null, Value::text)).collect();
                object(vec![("tools", Value::Arr(tools)), ("outputs", Value::Arr(outputs)), ("calls", strings(fake.calls.clone()))])
            }
            "summary" => {
                let results: Vec<EvalResult> = list(input).iter().map(|p| sample_result(flag(list(p).first()), flag(list(p).get(1)))).collect();
                Value::text(eval_summary(&results))
            }
            "main" => {
                let argv = texts(input);
                match parse_args(&argv) {
                    Err(usage) => object(vec![("code", Value::number(2.0)), ("stderr", strings(vec![usage.to_string()]))]),
                    Ok(_) => panic!("the fixture only has usage cases"),
                }
            }
            "bundled" => {
                let files: HashMap<String, Option<String>> = match input.get("files").unwrap() {
                    Value::Obj(m) => m.iter().map(|(k, v)| (k.clone(), v.as_str().map(str::to_string))).collect(),
                    _ => panic!("files"),
                };
                let found = find_bundled_engine(opt_text(input.get("resources")).as_deref(), &text(input.get("platform").unwrap()), &MapFs(files));
                found.map_or(Value::Null, |e| object(vec![("binaryPath", Value::text(e.binary_path.replace('\\', "/"))), ("version", Value::text(e.version))]))
            }
            "upgrade" => Value::Bool(bundled_upgrade_due(opt_text(input.get("build")).as_deref(), flag(input.get("gpu")))),
            "engine" => Value::Bool(auto_engine_due(&AutoEngineState {
                installed: flag(input.get("installed")),
                auto_install: opt_flag(input.get("autoInstall")),
                busy: flag(input.get("busy")),
                failed_before: flag(input.get("failedBefore")),
            })),
            "model" => Value::Bool(auto_model_due(&AutoModelState {
                consent_gb: opt_num(input.get("consentGb")),
                has_chat_model: flag(input.get("hasChatModel")),
                engine_installed: flag(input.get("engineInstalled")),
                busy: flag(input.get("busy")),
                failed_before: flag(input.get("failedBefore")),
                model_gb: opt_num(input.get("modelGb")).unwrap(),
                free_gb: opt_num(input.get("freeGb")),
                game_running: flag(input.get("gameRunning")),
            })),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), out.write(), "{line}");
        seen += 1;
    }
    assert_eq!(seen, CASES.lines().count());
    assert!(seen > 90);
}

#[test]
fn grading_and_the_command_line() {
    let expect = Expect { agent: "vfx".into(), calls: vec!["a".into()], forbid: vec!["b".into()], verified: None };
    assert!(grade(&expect, Some(&Card { agent: "vfx", state: "done" }), None, &["a".into()]).is_empty());
    let calls = vec!["b".to_string()];
    assert_eq!(
        grade(&expect, Some(&Card { agent: "level", state: "failed" }), None, &calls),
        ["routed to level, expected vfx", "did not call a", "called forbidden b", "verification failed, expected a pass"]
    );
    let long = "é".repeat(300);
    assert_eq!(grade(&expect, None, Some(&long), &["a".into()]), [format!("error: {}", "é".repeat(200))]);
    let wants_failure = Expect { verified: Some(false), ..Expect::default() };
    assert_eq!(grade(&wants_failure, Some(&Card { agent: "", state: "done" }), None, &[]), ["verification passed, expected a failure"]);

    let mut r = sample_result(false, true);
    r.reasons = vec!["x".into(), "y".into()];
    r.ms = 2500.0;
    assert_eq!(result_line(&r), "FAIL x (retried) 3 s — x; y");
    assert_eq!(result_line(&sample_result(true, false)), "PASS x 0 s");
    assert_eq!((exit_code(&[sample_result(true, false)]), exit_code(&[sample_result(false, false)])), (0, 1));

    let argv: Vec<String> = ["--model", "m", "--agent", "vfx", "--dir", "d"].iter().map(|s| s.to_string()).collect();
    let args = parse_args(&argv).unwrap();
    assert_eq!((args.model.as_str(), args.base.as_str(), args.only.as_deref(), args.dir.as_str()), ("m", "http://127.0.0.1:8080/v1", Some("vfx"), "d"));

    let job = r#"{"id":"j","agent":"vfx","engine":"godot","job":"גלים","expect":{}}"#;
    let files = MapFs(HashMap::from([("d/vfx.jsonl".to_string(), Some(job.to_string()))]));
    assert_eq!(load_jobs(&args, &files).unwrap().len(), 1);
    let all = EvalArgs { only: None, ..args };
    assert!(load_jobs(&all, &files).is_err());
}
