//! `chat_tools_quick` gives the TypeScript's answers (fixture written by chat-tools-quick.identity.test.ts).

use kesher_base::json::Value;
use kesher_tools::chat_tools_quick::*;

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn number(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or_default()
}

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => &[],
    }
}

fn item(v: &Value) -> ResumeItem {
    ResumeItem {
        id: text(v, "id"),
        title: text(v, "title"),
        kind: text(v, "kind"),
        detail: v.get("detail").and_then(Value::as_str).map(str::to_string),
        at: text(v, "at"),
        auto: v.get("auto") == Some(&Value::Bool(true)),
    }
}

fn last(v: &Value) -> LastCleanup {
    let n = |k| number(v, k);
    LastCleanup { at: n("at"), removed: n("removed"), merged: n("merged"), empty: n("empty"), duplicate: n("duplicate"), kept: n("kept") }
}

fn cleanup(v: &Value) -> CleanupResult {
    CleanupResult {
        dry_run: v.get("dryRun") == Some(&Value::Bool(true)),
        kept: number(v, "kept"),
        removed: v
            .get("removed")
            .map(list)
            .unwrap_or_default()
            .iter()
            .map(|r| Removed { path: text(r, "path"), branch: r.get("branch").and_then(Value::as_str).map(str::to_string), reason: text(r, "reason") })
            .collect(),
    }
}

fn recovery(branch: &str) -> RecoverResult {
    if branch == "gone" {
        RecoverResult::Refused { branch: branch.into(), reason: "the branch no longer exists".into() }
    } else {
        RecoverResult::Ok { branch: branch.into(), path: "/work/restored".into(), from: "remote".into() }
    }
}

fn parse(json: &str) -> Value {
    Value::parse(json).unwrap()
}

/// The fakes of the TypeScript test; `calls` records what was called, as it does there.
struct Fake {
    items: Vec<Value>,
    cleanup: Value,
    last: Value,
    state: Value,
    calls: Vec<Value>,
}

impl Fake {
    fn call(&mut self, parts: Vec<Value>) {
        self.calls.push(Value::Arr(parts));
    }
}

impl Ops for Fake {
    fn ask(&mut self, input: &Value) -> Result<Value, String> {
        self.call(vec![Value::text("ask"), input.clone()]);
        Ok(parse(if text(input, "prefer") == "ghostcli" {
            r#"{"ok":false,"error":"Daily limit reached.","ms":1}"#
        } else {
            r#"{"ok":true,"text":"כן","model":"codex/demo","ms":2}"#
        }))
    }
    fn set_model(&mut self, id: &str, model: &str) -> Result<Option<String>, String> {
        self.call(vec![Value::text("setModel"), Value::text(id), Value::text(model)]);
        Ok((!model.is_empty()).then(|| model.to_string()))
    }
    fn large(&mut self, action: &str, until: Option<&str>, hours: Option<f64>) -> Result<(bool, String), String> {
        let mut end = Vec::new();
        if let Some(until) = until {
            end.push(("until".to_string(), Value::text(until)));
        }
        if let Some(hours) = hours {
            end.push(("hours".to_string(), Value::number(hours)));
        }
        self.call(vec![Value::text("large"), Value::text(action), Value::Obj(end)]);
        Ok(if until == Some("0:00") { (false, "Already passed.".into()) } else { (true, format!("מצב {action}")) })
    }
    fn card(&mut self) -> Result<Option<Vec<ResumeItem>>, String> {
        let board = text(&self.state, "board");
        if board == "absent" {
            return Ok(None);
        }
        self.call(vec![Value::text("list")]);
        Ok(Some(if board == "empty" { Vec::new() } else { self.items.iter().map(item).collect() }))
    }
    fn act(&mut self, id: &str, action: &str) -> Result<bool, String> {
        self.call(vec![Value::text("act"), Value::text(id), Value::text(action), parse(r#"{"local":false}"#)]);
        Ok(id != "chat:c")
    }
    fn cleanup(&mut self, dry_run: bool) -> Result<CleanupResult, String> {
        self.call(vec![Value::text("cleanup"), Value::Bool(dry_run)]);
        Ok(CleanupResult { dry_run, ..cleanup(&self.cleanup) })
    }
    fn recover(&mut self, branch: &str) -> Result<RecoverResult, String> {
        self.call(vec![Value::text("recover"), Value::text(branch)]);
        Ok(recovery(branch))
    }
    fn last_cleanup(&mut self) -> Option<LastCleanup> {
        self.call(vec![Value::text("last")]);
        (self.state.get("last") != Some(&Value::Bool(false))).then(|| last(&self.last))
    }
    fn code(&mut self) -> Option<(String, bool)> {
        let code = self.state.get("code")?;
        Some((text(code, "folder"), code.get("unattended") == Some(&Value::Bool(true))))
    }
}

#[test]
fn matches_the_typescript() {
    let cases: Vec<Value> = include_str!("../../kesher-core/tests/fixtures/chat_tools_quick.jsonl").lines().map(parse).collect();
    let of = |name: &str| cases.iter().find(|c| text(c, "fn") == name && matches!(c.get("in"), Some(Value::Obj(_) | Value::Arr(_))));
    let items = cases.iter().filter(|c| text(c, "fn") == "runningWorkText").map(|c| list(c.get("in").unwrap())).max_by_key(|l| l.len()).unwrap();
    let cleanup_in = of("cleanupText").unwrap().get("in").unwrap();
    let last_in = of("lastCleanupText").unwrap().get("in").unwrap();
    let mut seen = 0;
    for case in &cases {
        let (name, input, want) = (text(case, "fn"), case.get("in").unwrap(), case.get("out").unwrap());
        seen += 1;
        let got = match name.as_str() {
            "runningWorkText" => Value::text(running_work_text(&list(input).iter().map(item).collect::<Vec<_>>())),
            "lastCleanupText" => Value::text(last_cleanup_text(&last(input))),
            "cleanupText" => Value::text(cleanup_text(&cleanup(input))),
            "recoverText" => {
                let branch = text(input, "branch");
                let ok = input.get("ok") == Some(&Value::Bool(true));
                let result = if ok || branch == "gone" { recovery(&branch) } else { RecoverResult::Refused { branch, reason: "undefined".into() } };
                Value::text(recover_text(&result))
            }
            "spec" => tool(input.as_str().unwrap()).unwrap(),
            _ => {
                let args = input.get("args").unwrap();
                let state = input.get("state").unwrap().clone();
                let mut fake = Fake { items: items.to_vec(), cleanup: cleanup_in.clone(), last: last_in.clone(), state, calls: Vec::new() };
                let approval = ask_first(&name, args).map_or(Value::Null, Value::text);
                let (key, shown) = match run(&name, args, &mut fake) {
                    Ok(output) => ("output", output),
                    Err(error) => ("error", error),
                };
                Value::Obj(vec![
                    ("approval".into(), approval),
                    ("result".into(), Value::Obj(vec![(key.into(), Value::text(shown))])),
                    ("calls".into(), Value::Arr(fake.calls)),
                ])
            }
        };
        assert_eq!(got.write(), want.write(), "{name} {}", input.write());
    }
    assert!(seen >= 70);
}
