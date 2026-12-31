//! Every case recorded from the TypeScript, replayed against the Rust tools with a fake behind them.

use kesher_base::json::Value;
use kesher_tools::chat_tools_quick::*;

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/chat_tools_quick.jsonl");

fn parse(text: &str) -> Value {
    Value::parse(text).expect("JSON")
}

fn get<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or_else(|| panic!("no {key}"))
}

fn str_of<'a>(value: &'a Value, key: &str) -> &'a str {
    get(value, key).as_str().unwrap_or_else(|| panic!("{key} is not text"))
}

fn list(value: &Value) -> &[Value] {
    match value {
        Value::Arr(items) => items,
        _ => panic!("not a list"),
    }
}

fn item(v: &Value) -> ResumeItem {
    ResumeItem {
        id: str_of(v, "id").into(),
        title: str_of(v, "title").into(),
        kind: str_of(v, "kind").into(),
        detail: v.get("detail").and_then(Value::as_str).map(str::to_owned),
        at: str_of(v, "at").into(),
        auto: v.get("auto") == Some(&Value::Bool(true)),
    }
}

/// The TypeScript test's fake; `calls` is written as the recorded arrays are.
struct Fake {
    state: Value,
    items: Vec<Value>,
    last: Value,
    cleanup: Value,
    calls: Vec<Value>,
}

impl Fake {
    fn call(&mut self, parts: Vec<Value>) {
        self.calls.push(Value::Arr(parts));
    }
}

impl QuickChatOps for Fake {
    fn ask(&mut self, ask: &Value) -> Result<Value, String> {
        self.call(vec![Value::text("ask"), ask.clone()]);
        Ok(parse(if ask.get("prefer").and_then(Value::as_str) == Some("ghostcli") {
            r#"{"ok":false,"error":"Daily limit reached.","ms":1}"#
        } else {
            r#"{"ok":true,"text":"כן","model":"codex/demo","ms":2}"#
        }))
    }
    fn code(&mut self) -> Option<Value> {
        self.state.get("code").cloned()
    }
    fn set_model(&mut self, id: &str, model: &str) -> Result<Option<String>, String> {
        self.call(vec![Value::text("setModel"), Value::text(id), Value::text(model)]);
        Ok((!model.is_empty()).then(|| model.to_owned()))
    }
    fn large(&mut self, action: &str, until: Option<&str>, hours: Option<f64>) -> Result<(bool, String), String> {
        let mut end = Vec::new();
        end.extend(until.map(|u| ("until".to_owned(), Value::text(u))));
        end.extend(hours.map(|h| ("hours".to_owned(), Value::number(h))));
        self.call(vec![Value::text("large"), Value::text(action), Value::Obj(end)]);
        Ok(if until == Some("0:00") { (false, "Already passed.".into()) } else { (true, format!("מצב {action}")) })
    }
    fn has_board(&mut self) -> bool {
        self.state.get("board").and_then(Value::as_str) != Some("absent")
    }
    fn list(&mut self) -> Result<Vec<ResumeItem>, String> {
        self.call(vec![Value::text("list")]);
        let empty = self.state.get("board").and_then(Value::as_str) == Some("empty");
        Ok(if empty { Vec::new() } else { self.items.iter().map(item).collect() })
    }
    fn act(&mut self, id: &str, action: &str, local: bool) -> Result<bool, String> {
        let ctx = Value::Obj(vec![("local".into(), Value::Bool(local))]);
        self.call(vec![Value::text("act"), Value::text(id), Value::text(action), ctx]);
        Ok(id != "chat:c")
    }
    fn cleanup(&mut self, dry_run: bool) -> Result<Value, String> {
        self.call(vec![Value::text("cleanup"), Value::Bool(dry_run)]);
        let Value::Obj(mut fields) = self.cleanup.clone() else { panic!("no cleanup") };
        for (key, value) in &mut fields {
            if key == "dryRun" {
                *value = Value::Bool(dry_run);
            }
        }
        Ok(Value::Obj(fields))
    }
    fn recover(&mut self, branch: &str) -> Result<Value, String> {
        self.call(vec![Value::text("recover"), Value::text(branch)]);
        Ok(if branch == "gone" {
            parse(r#"{"ok":false,"branch":"gone","reason":"the branch no longer exists"}"#)
        } else {
            let mut fields = vec![("ok".to_owned(), Value::Bool(true))];
            fields.push(("branch".into(), Value::text(branch)));
            fields.push(("path".into(), Value::text("/work/restored")));
            fields.push(("from".into(), Value::text("remote")));
            Value::Obj(fields)
        })
    }
    fn last(&mut self) -> Option<Value> {
        self.call(vec![Value::text("last")]);
        (self.state.get("last") != Some(&Value::Bool(false))).then(|| self.last.clone())
    }
}

#[test]
fn matches_the_typescript() {
    let cases: Vec<Value> = FIXTURE.lines().map(parse).collect();
    let input_of = |name: &str| get(cases.iter().find(|c| str_of(c, "fn") == name && *get(c, "in") != Value::Arr(Vec::new())).expect(name), "in").clone();
    let items = list(&input_of("runningWorkText")).to_vec();
    let last = input_of("lastCleanupText");
    let cleanup = input_of("cleanupText");
    let specs = parse(SPECS);
    let mut specs_seen = 0;
    for case in &cases {
        let (name, input, out) = (str_of(case, "fn"), get(case, "in"), get(case, "out"));
        let text = match name {
            "runningWorkText" => Some(running_work_text(&list(input).iter().map(item).collect::<Vec<_>>())),
            "lastCleanupText" => Some(last_cleanup_text(input)),
            "cleanupText" => Some(cleanup_text(input)),
            "recoverText" => Some(recover_text(input)),
            "spec" => {
                assert_eq!(list(&specs)[specs_seen].write(), out.write());
                specs_seen += 1;
                None
            }
            _ => {
                let (args, state) = (get(input, "args"), get(input, "state").clone());
                let mut fake = Fake { state, items: items.clone(), last: last.clone(), cleanup: cleanup.clone(), calls: Vec::new() };
                assert_eq!(ask_first(name, args).map_or(Value::Null, Value::text), *get(out, "approval"), "{name} {}", args.write());
                let (key, value) = match run(name, args, &mut fake) {
                    Ok(output) => ("output", output),
                    Err(error) => ("error", error),
                };
                let result = Value::Obj(vec![(key.into(), Value::text(value))]);
                assert_eq!(result.write(), get(out, "result").write(), "{name} {}", args.write());
                assert_eq!(Value::Arr(fake.calls).write(), get(out, "calls").write(), "{name} {}", args.write());
                None
            }
        };
        if let Some(text) = text {
            assert_eq!(Value::text(text), *out, "{name}");
        }
    }
    assert_eq!(specs_seen, list(&specs).len());
}
