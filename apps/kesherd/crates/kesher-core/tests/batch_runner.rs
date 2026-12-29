//! Replays fixtures/batch_runner.jsonl (written by packages/core/src/batch-runner.identity.test.ts) against made-up
//! providers. No network.

mod golden;

use kesher_core::batch_runner::{batch_connection, clean_batch_saved, view, BatchRunner, Deps, BATCH_GIVE_UP_MS, BATCH_MODELS, BATCH_POLL_MS, BATCH_PRICE_FACTOR, BATCH_RETRY_MS, BATCH_SEND_GIVE_UP_MS, RESEARCH_SYSTEM};
use kesher_core::json::Value;

fn array(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn obj(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn set(object: &mut Value, key: &str, value: Value) {
    let Value::Obj(members) = object else { return };
    match members.iter_mut().find(|(k, _)| k == key) {
        Some((_, v)) => *v = value,
        None => members.push((key.to_string(), value)),
    }
}

struct Inbox {
    step: Value,
    tasks: Vec<Value>,
    saved: Value,
    calls: Vec<Value>,
    polls: Vec<Value>,
    sends: usize,
}

fn call(parts: &[&str]) -> Value {
    Value::Arr(parts.iter().map(|p| Value::text(*p)).collect())
}

impl Deps for Inbox {
    fn enabled(&self) -> bool {
        self.step.get("enabled") != Some(&Value::Bool(false))
    }
    fn has_provider(&self, name: &str) -> bool {
        array(self.step.get("keys")).iter().any(|k| k.as_str() == Some(name))
    }
    fn submit(&mut self, provider: &str, items: &Value) -> Result<String, String> {
        self.calls.push(Value::Arr(vec![Value::text("submit"), Value::text(provider), items.clone()]));
        if let Some(why) = self.step.get("submitFail").and_then(Value::as_str) {
            return Err(why.to_string());
        }
        self.sends += 1;
        Ok(format!("{provider}-b{}", self.sends))
    }
    fn poll(&mut self, provider: &str, id: &str) -> Result<Value, String> {
        self.calls.push(call(&["poll", provider, id]));
        if self.polls.is_empty() {
            return Ok(obj(vec![("state", Value::text("running"))]));
        }
        let next = self.polls.remove(0);
        match next.get("fail").and_then(Value::as_str) {
            Some(why) => Err(why.to_string()),
            None => Ok(next),
        }
    }
    fn cancel(&mut self, provider: &str, id: &str) -> Result<(), String> {
        self.calls.push(call(&["cancel", provider, id]));
        Ok(())
    }
    fn tasks(&mut self) -> &mut Vec<Value> {
        &mut self.tasks
    }
    fn saved(&mut self) -> &mut Value {
        &mut self.saved
    }
    fn question(&self, task: &Value) -> String {
        format!("{}\n\n{}", text(task, "title"), text(task, "goal"))
    }
    fn leaks(&self, question: &str) -> bool {
        question.contains("private")
    }
    fn finish(&mut self, id: &str, report: &str, model: &str) -> Result<(), String> {
        self.calls.push(call(&["finish", id, report, model]));
        for t in self.tasks.iter_mut().filter(|t| text(t, "id") == id) {
            set(t, "status", Value::text("done"));
        }
        Ok(())
    }
    fn save(&mut self) -> Result<(), String> {
        self.calls.push(call(&["save"]));
        Ok(())
    }
    fn hold(&mut self, decide: &mut dyn FnMut(&mut Self)) -> Result<(), String> {
        let stolen = array(self.step.get("stolen")).to_vec();
        for t in self.tasks.iter_mut().filter(|t| t.get("id").is_some_and(|id| stolen.contains(id))) {
            set(t, "status", Value::text("running"));
        }
        decide(self);
        match self.step.get("holdFail").and_then(Value::as_str) {
            Some(why) => Err(why.to_string()),
            None => Ok(()),
        }
    }
    fn notify(&mut self, title: &str, body: &str) {
        self.calls.push(call(&["notify", title, body]));
    }
    fn now_ms(&self) -> f64 {
        self.step.get("at").and_then(Value::as_f64).unwrap()
    }
}

fn run(input: &Value) -> Value {
    let steps = array(input.get("steps"));
    let mut runner = BatchRunner::new(Inbox {
        step: steps[0].clone(),
        tasks: array(input.get("tasks")).to_vec(),
        saved: clean_batch_saved(input.get("saved").unwrap_or(&Value::Null)),
        calls: Vec::new(),
        polls: Vec::new(),
        sends: 0,
    });
    let mut out = Vec::new();
    for step in steps {
        let inbox = runner.deps();
        inbox.step = step.clone();
        inbox.polls = array(step.get("polls")).to_vec();
        inbox.calls.clear();
        let changed = runner.tick();
        let inbox = runner.deps();
        let tasks = inbox
            .tasks
            .iter()
            .map(|t| {
                let mut t = t.clone();
                let short: String = text(&t, "goal").chars().take(80).collect();
                set(&mut t, "goal", Value::text(short));
                t
            })
            .collect();
        out.push(obj(vec![
            ("changed", Value::Bool(changed)),
            ("calls", Value::Arr(inbox.calls.clone())),
            ("tasks", Value::Arr(tasks)),
            ("saved", inbox.saved.clone()),
            ("view", view(&inbox.saved)),
        ]));
    }
    Value::Arr(out)
}

#[test]
fn replays_the_typescript() {
    for (number, (line, case)) in golden::cases("batch_runner").into_iter().enumerate() {
        let input = case.get("in").expect("in");
        let out = match case.get("op").and_then(Value::as_str).unwrap() {
            "constants" => {
                let models = BATCH_MODELS.iter().map(|m| Value::Arr(vec![Value::text(m.0), Value::text(m.1), Value::number(m.2), Value::number(m.3)])).collect();
                let mut all: Vec<Value> = [BATCH_POLL_MS, BATCH_RETRY_MS, BATCH_SEND_GIVE_UP_MS, BATCH_GIVE_UP_MS, BATCH_PRICE_FACTOR].map(Value::number).into();
                all.extend([Value::Arr(models), Value::text(RESEARCH_SYSTEM)]);
                Value::Arr(all)
            }
            "clean" => clean_batch_saved(input),
            "run" => run(input),
            "providers" => {
                let list = array(Some(input));
                Value::Arr(["anthropic", "gemini"].iter().map(|n| Value::Bool(batch_connection(list, n).is_some())).collect())
            }
            other => panic!("unknown op {other}"),
        };
        let want = case.get("out").unwrap();
        if let (Value::Arr(got), Value::Arr(want)) = (&out, want) {
            for (i, (g, w)) in got.iter().zip(want).enumerate() {
                assert_eq!(g.write(), w.write(), "case {number} step {i}: {}", &line[..line.floor_char_boundary(200)]);
            }
        }
        assert_eq!(out.write(), want.write(), "case {number}");
    }
}
