//! The vision test answers as the TypeScript does: replays `fixtures/vision_bench.jsonl`, which
//! packages/core/src/vision-bench.identity.test.ts writes and checks. A fake host stands in for the model.

use kesher_core::json::Value;
use kesher_core::vision_bench::*;

fn num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn numbers(v: &Value) -> Vec<f64> {
    match v {
        Value::Arr(items) => items.iter().map(|n| n.as_f64().expect("a number")).collect(),
        _ => panic!("not a list"),
    }
}

fn rect(v: &Value) -> Rect {
    let n = numbers(v);
    [n[0], n[1], n[2], n[3]]
}

/// The scenario's fake: what each model says for each query, and what drawing does.
struct Fake<'a> {
    scenario: &'a Value,
    progress: Vec<(usize, usize, String)>,
}

impl BenchHost for Fake<'_> {
    fn load(&mut self, model: &BenchModel) -> Result<f64, String> {
        let m = list(self.scenario, "models").iter().find(|m| text(m, "id").as_deref() == Some(&model.id)).expect("a model");
        match text(m, "loadError") {
            Some(e) => Err(e),
            None => Ok(num(m, "loadMs").unwrap_or(0.0)),
        }
    }

    fn ground(&mut self, model: &BenchModel, _drawn: &Drawn, query: &str) -> Result<GroundResult, String> {
        let says = self.scenario.get("says").expect("says");
        let Some(say) = says.get(&format!("{}|{query}", model.id)) else {
            return Ok(GroundResult::NotFound { why: "no answer".into(), ms: 0.0 });
        };
        if let Some(e) = text(say, "throws") {
            return Err(e);
        }
        let r = say.get("result").expect("a result");
        let ms = num(r, "ms").expect("ms");
        Ok(match text(r, "why") {
            Some(why) => GroundResult::NotFound { why, ms },
            None => GroundResult::Found { x: num(r, "x").unwrap(), y: num(r, "y").unwrap(), confidence: num(r, "confidence"), ms },
        })
    }

    fn draw(&mut self, task: &BenchTask) -> Result<Drawn, String> {
        // A task with no drawing in the scenario fails to draw (the TypeScript's fake throws; no model reads it).
        let Some(d) = self.scenario.get("draws").and_then(|d| d.get(&task.id)) else { return Err("no drawing".into()) };
        match text(d, "error") {
            Some(e) => Err(e),
            None => Ok(Drawn { width: num(d, "width").unwrap(), height: num(d, "height").unwrap(), target: rect(d.get("target").unwrap()) }),
        }
    }

    fn progress(&mut self, done: usize, of: usize, model: &str) {
        self.progress.push((done, of, model.to_string()));
    }
}

#[test]
fn matches_the_typescript() {
    let all = bench_tasks();
    let mut seen = [0usize; 4];
    for line in include_str!("fixtures/vision_bench.jsonl").lines() {
        let case = Value::parse(line).expect("JSON");
        let out = case.get("out").expect("out");
        let input = case.get("in");
        match case.get("fn").and_then(Value::as_str).expect("fn") {
            "task" => {
                let id = text(out, "id").unwrap();
                let t = all.iter().find(|t| t.id == id).unwrap_or_else(|| panic!("no task {id}"));
                assert_eq!(Some(t.kind.to_string()), text(out, "kind"), "{id}");
                assert_eq!(Some(t.query.clone()), text(out, "query"), "{id}");
                assert_eq!(Some(t.html.clone()), text(out, "html"), "{id}");
                seen[0] += 1;
            }
            "inBox" => {
                let Some(Value::Arr(a)) = input else { panic!("in") };
                let got = in_box(a[0].as_f64().unwrap(), a[1].as_f64().unwrap(), &rect(&a[2]));
                assert_eq!(Value::Bool(got).write(), out.write(), "{line}");
                seen[1] += 1;
            }
            "median" => {
                let got = median(&numbers(input.unwrap()));
                assert_eq!(Value::number(got).write(), out.write(), "{line}");
                seen[2] += 1;
            }
            "run" => {
                let s = input.unwrap();
                let models: Vec<BenchModel> = list(s, "models").iter().map(|m| BenchModel { id: text(m, "id").unwrap(), name: text(m, "name").unwrap() }).collect();
                let ids: Vec<String> = list(s, "taskIds").iter().map(|i| i.as_str().unwrap().to_string()).collect();
                let tasks: Vec<BenchTask> = all.iter().filter(|t| ids.contains(&t.id)).cloned().collect();
                let mut fake = Fake { scenario: s, progress: Vec::new() };
                let run = run_vision_bench(&mut fake, &models, &tasks, &text(s, "at").unwrap()).expect("a run");
                let steps = fake.progress.iter().map(|(d, o, m)| Value::Arr(vec![Value::number(*d as f64), Value::number(*o as f64), Value::text(m)]));
                let got = Value::Obj(vec![("run".into(), run.to_json()), ("progress".into(), Value::Arr(steps.collect()))]);
                assert_eq!(got.write(), out.write(), "{line}");
                seen[3] += 1;
            }
            other => panic!("unknown case {other}"),
        }
    }
    assert_eq!(seen[0], 10);
    assert!(seen[1] == 40 && seen[2] == 13 && seen[3] == 4);
}

/// The runner stops with `Stopped.` when the host aborts (the TypeScript throws the same message).
#[test]
fn an_abort_stops_the_run() {
    struct Stop;
    impl BenchHost for Stop {
        fn load(&mut self, _: &BenchModel) -> Result<f64, String> {
            Ok(1.0)
        }
        fn ground(&mut self, _: &BenchModel, _: &Drawn, _: &str) -> Result<GroundResult, String> {
            unreachable!()
        }
        fn draw(&mut self, _: &BenchTask) -> Result<Drawn, String> {
            Ok(Drawn { width: 1.0, height: 1.0, target: [0.0; 4] })
        }
        fn aborted(&self) -> bool {
            true
        }
    }
    let model = BenchModel { id: "a".into(), name: "A".into() };
    let err = run_vision_bench(&mut Stop, &[model], &bench_tasks(), "t").unwrap_err();
    assert_eq!(err, "Stopped.");
}
