//! Identity test for `engine_agent`: Rust gives what `packages/core/src/engine-agent.ts` gave in the fixture, which
//! `packages/core/src/engine-agent.identity.test.ts` writes.

use kesher_core::engine_agent::*;
use kesher_core::json::Value;

fn cases() -> Vec<Value> {
    include_str!("fixtures/engine_agent.jsonl").lines().map(|l| Value::parse(l).expect("JSON")).collect()
}

fn s(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn b(v: &Value, key: &str) -> bool {
    matches!(v.get(key), Some(Value::Bool(true)))
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn strings(v: &Value, key: &str) -> Vec<String> {
    list(v, key).iter().filter_map(|x| x.as_str().map(str::to_string)).collect()
}

fn texts(items: Vec<String>) -> Value {
    Value::Arr(items.into_iter().map(Value::Str).collect())
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn read_check(v: &Value) -> Check {
    let skipped = match v.get("skipped") {
        Some(Value::Bool(x)) => Some(*x),
        _ => None,
    };
    Check { step: s(v, "step"), ok: b(v, "ok"), skipped, detail: s(v, "detail") }
}

fn checks_in(v: &Value, key: &str) -> Vec<Check> {
    list(v, key).iter().map(read_check).collect()
}

fn check_out(c: &Check) -> Value {
    let mut m = vec![("step", Value::text(&c.step)), ("ok", Value::Bool(c.ok))];
    if let Some(x) = c.skipped {
        m.push(("skipped", Value::Bool(x)));
    }
    m.push(("detail", Value::text(&c.detail)));
    obj(m)
}

fn checks_out(checks: &[Check]) -> Value {
    Value::Arr(checks.iter().map(check_out).collect())
}

struct Fake {
    name: String,
    needs: bool,
    out: Option<String>,
    err: Option<String>,
    images: Vec<String>,
}

impl ReadTool for Fake {
    fn name(&self) -> &str {
        &self.name
    }
    fn needs_input(&self) -> bool {
        self.needs
    }
    fn run(&self) -> Result<ToolRun, String> {
        match &self.err {
            Some(e) => Err(e.clone()),
            None => Ok(ToolRun { output: self.out.clone().unwrap_or_default(), images: self.images.clone() }),
        }
    }
}

fn fake(v: &Value) -> Box<dyn ReadTool> {
    let needs = matches!(v.get("required"), Some(Value::Arr(a)) if !a.is_empty());
    Box::new(Fake { name: s(v, "name"), needs, out: v.get("out").and_then(Value::as_str).map(str::to_string), err: v.get("err").and_then(Value::as_str).map(str::to_string), images: strings(v, "images") })
}

fn verify_case(input: &Value) -> Value {
    let d = input.get("def").expect("def");
    let def = Def { verify: strings(d, "verify"), readback: strings(d, "readback"), compile: strings(d, "compile"), screenshot: strings(d, "screenshot") };
    let log: Vec<Change> = list(input, "log").iter().map(|c| Change { tool: s(c, "tool"), ok: b(c, "ok"), output: s(c, "output") }).collect();
    let tools: Vec<Box<dyn ReadTool>> = list(input, "tools").iter().map(fake).collect();
    let r = verify_changes(&def, &log, &tools, b(input, "screenshot"), &strings(input, "baseline"));
    obj(vec![("checks", checks_out(&r.checks)), ("images", texts(r.images))])
}

struct Scripted {
    verifies: Vec<Vec<Check>>,
    n: usize,
    can: Option<bool>,
    events: Vec<Event>,
    failures: Vec<String>,
}

impl Job for Scripted {
    fn run(&mut self) -> String {
        "first report".to_string()
    }
    fn retry(&mut self, failure: &str) -> String {
        self.failures.push(failure.to_string());
        "second report".to_string()
    }
    fn verify(&mut self) -> Vec<Check> {
        let at = self.n.min(self.verifies.len() - 1);
        self.n += 1;
        self.verifies[at].clone()
    }
    fn emit(&mut self, e: Event) {
        self.events.push(e);
    }
    fn can_retry(&mut self) -> bool {
        self.can.unwrap_or(true)
    }
}

fn run_case(input: &Value) -> Value {
    let verifies: Vec<Vec<Check>> = list(input, "verifies")
        .iter()
        .map(|v| match v {
            Value::Arr(items) => items.iter().map(read_check).collect(),
            _ => Vec::new(),
        })
        .collect();
    let can = match input.get("canRetry") {
        Some(Value::Bool(x)) => Some(*x),
        _ => None,
    };
    let mut job = Scripted { verifies, n: 0, can, events: Vec::new(), failures: Vec::new() };
    let r = run_verified(&mut job);
    let events = job
        .events
        .iter()
        .map(|e| match e {
            Event::Verify(c) => obj(vec![("type", Value::text("verify")), ("checks", checks_out(c))]),
            Event::Retry => obj(vec![("type", Value::text("retry"))]),
            Event::End(report) => obj(vec![("type", Value::text("end")), ("report", Value::text(report))]),
        })
        .collect();
    let result = obj(vec![("report", Value::text(&r.report)), ("checks", checks_out(&r.checks)), ("retried", Value::Bool(r.retried))]);
    obj(vec![("result", result), ("events", Value::Arr(events)), ("failures", texts(job.failures))])
}

#[test]
fn rust_gives_what_the_typescript_gave() {
    let all = cases();
    assert!(all.len() > 40);
    let mut seen = std::collections::HashSet::new();
    for case in &all {
        let name = s(case, "fn");
        let input = case.get("in").expect("in");
        let got = match name.as_str() {
            "artifactsOf" => texts(artifacts_of(&s(input, "output"))),
            "errorLines" => texts(error_lines(&s(input, "text"))),
            "recordingTools" => Value::Bool(records(&s(input, "name"), false)),
            "failureNote" => Value::text(failure_note(&checks_in(input, "checks"))),
            "verifyChanges" => verify_case(input),
            "runVerified" => run_case(input),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{name}: {}", input.write());
        seen.insert(name);
    }
    assert_eq!(seen.len(), 6);
}

#[test]
fn toolset_names_are_found_as_the_typescript_does() {
    assert!(has_toolsets(&["a", "unity_list_toolsets"]));
    assert!(has_toolsets(&["list_toolsets"]));
    assert!(!has_toolsets(&["xlist_toolsets", "list_toolsets_x"]));
}
