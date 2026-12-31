//! math_evals.rs against the TypeScript (packages/core/src/math-evals.identity.test.ts).

mod golden;

use std::cell::{Cell, RefCell};

use kesher_core::json::Value;
use kesher_core::math_evals::*;

const FIXTURE: &str = include_str!("fixtures/math_evals.jsonl");

fn text(s: &str) -> Value {
    Value::text(s)
}

fn strings(v: &[String]) -> Value {
    Value::Arr(v.iter().map(|s| text(s)).collect())
}

fn numbers(v: &Value) -> Vec<f64> {
    match v {
        Value::Arr(a) => a.iter().map(|n| n.as_f64().unwrap()).collect(),
        _ => panic!("not an array"),
    }
}

fn texts(v: &Value) -> Vec<String> {
    match v {
        Value::Arr(a) => a.iter().map(|s| s.as_str().unwrap().to_string()).collect(),
        _ => panic!("not an array"),
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The model of the TypeScript's identity test: one entry per question.
struct Scripted<'a> {
    script: &'a Value,
    calls: RefCell<Vec<Value>>,
}

impl ModelTurn for Scripted<'_> {
    fn ask(&self, system: &str, user: &str, _: u64) -> Result<ModelReply, String> {
        self.calls.borrow_mut().push(Value::Arr(vec![text(system), text(user), Value::number(0.0)]));
        let entry = self.script.get(user).expect("a scripted question");
        if let Some(message) = entry.get("throw").and_then(Value::as_str) {
            return Err(message.to_string());
        }
        let n = |v: &Value, k: &str| v.get(k).and_then(Value::as_f64);
        let usage = entry.get("usage").map(|u| Usage { input: n(u, "inputTokens"), output: n(u, "outputTokens") });
        Ok(ModelReply { text: entry.get("text").and_then(Value::as_str).unwrap_or("").to_string(), usage })
    }
}

/// `Date.now` as the TypeScript's test replaces it: 1500 more at each call.
struct Steps(Cell<f64>);

impl Clock for Steps {
    fn now_ms(&self) -> f64 {
        self.0.set(self.0.get() + 1500.0);
        self.0.get()
    }
}

struct NoDisk;

impl MathEvalsEnv for NoDisk {
    fn read_file(&self, _: &str) -> Result<String, String> {
        Err("no disk".to_string())
    }
    fn model_turn(&self, _: &str, _: &str) -> Box<dyn ModelTurn> {
        panic!("no model")
    }
    fn now_ms(&self) -> f64 {
        0.0
    }
    fn out(&self, _: &str) {}
    fn err(&self, line: &str) {
        ERRORS.with(|e| e.borrow_mut().push(line.to_string()));
    }
}

thread_local! {
    static ERRORS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

fn shown(problems: Vec<MathProblem>) -> Value {
    Value::Arr(
        problems
            .into_iter()
            .map(|p| {
                let mut members = vec![("id", text(&p.id))];
                members.extend(p.lang.map(|l| ("lang", text(&l))));
                members.extend(p.level.map(|l| ("level", text(&l))));
                members.push(("question", text(&p.question)));
                members.push(("answer", strings(&p.answer)));
                obj(members)
            })
            .collect(),
    )
}

#[test]
fn same_as_typescript() {
    assert_eq!(golden::cases("math_evals").len(), FIXTURE.lines().count());
    for (line, case) in golden::cases("math_evals") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "prompt" => text(MATH_PROMPT),
            "readAnswer" => Value::Arr(read_answer(input.as_str().unwrap()).into_iter().map(Value::number).collect()),
            "rightAnswer" => Value::Bool(right_answer(&texts(input.get("expected").unwrap()), &numbers(input.get("got").unwrap()))),
            "parse" => match parse_math_problems(input.as_str().unwrap()) {
                Ok(p) => obj(vec![("ok", shown(p))]),
                Err(e) => obj(vec![("error", text(&e))]),
            },
            "run" => {
                let problems = parse_math_problems(input.get("problems").and_then(Value::as_str).unwrap()).unwrap();
                let turn = Scripted { script: input.get("script").unwrap(), calls: RefCell::new(Vec::new()) };
                let (mut errors, mut seen) = (Vec::new(), Vec::new());
                let results = run_math_evals(&problems, &turn, &Steps(Cell::new(0.0)), &mut |e| errors.push(text(e)), &mut |r| seen.push(text(&r.id)));
                obj(vec![
                    ("results", Value::Arr(results.iter().map(MathResult::to_value).collect())),
                    ("errors", Value::Arr(errors)),
                    ("calls", Value::Arr(turn.calls.into_inner())),
                    ("seen", Value::Arr(seen)),
                ])
            }
            "main" => {
                ERRORS.with(|e| e.borrow_mut().clear());
                let argv = texts(input);
                let code = math_evals_main(&argv, &NoDisk).unwrap();
                obj(vec![("code", Value::number(f64::from(code))), ("errors", Value::Arr(ERRORS.with(|e| e.borrow().iter().map(|s| text(s)).collect())))])
            }
            "summary" => {
                let results: Vec<MathResult> = match input {
                    Value::Arr(a) => a
                        .iter()
                        .map(|r| MathResult {
                            id: r.get("id").and_then(Value::as_str).unwrap().to_string(),
                            pass: r.get("pass") == Some(&Value::Bool(true)),
                            got: numbers(r.get("got").unwrap()),
                            tokens: r.get("tokens").and_then(Value::as_f64),
                            ms: r.get("ms").and_then(Value::as_f64).unwrap(),
                        })
                        .collect(),
                    _ => panic!("not an array"),
                };
                text(&math_summary(&results))
            }
            other => panic!("unknown function {other}"),
        };
        assert_eq!(got.write(), out.write(), "{line}");
    }
}
