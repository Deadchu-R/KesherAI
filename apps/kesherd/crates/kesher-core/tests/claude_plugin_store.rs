//! R183: claude-plugin-store.ts (part 1) gives in Rust what the TypeScript gives
//! (packages/core/src/claude-plugin-store.identity.test.ts).

use std::cell::RefCell;
use std::path::Path;

use kesher_core::claude_plugin_store as s;
use kesher_core::json::Value;

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn source(input: &Value) -> Value {
    let src = input.get("src").unwrap_or(&Value::Null);
    match s::parse_marketplace_source(src, input.get("pluginRoot").and_then(Value::as_str)) {
        Ok(found) => obj(vec![("source", found.to_value())]),
        Err(reason) => obj(vec![("reason", Value::text(reason))]),
    }
}

fn market(input: &Value) -> Value {
    match s::parse_marketplace(input) {
        Ok(found) => found.to_value(),
        Err(e) => obj(vec![("error", Value::text(e.0))]),
    }
}

fn big_inline(input: &Value) -> Value {
    let length = input.get("length").and_then(Value::as_f64).unwrap() as usize;
    let skills = text(input, "fill").repeat(length - "{\"skills\":\"\"}".len());
    let entry = obj(vec![("name", Value::text("big")), ("source", Value::text("./a")), ("skills", Value::Str(skills))]);
    let json = obj(vec![("name", Value::text("m")), ("plugins", Value::Arr(vec![entry]))]);
    Value::Bool(s::parse_marketplace(&json).unwrap().plugins[0].inline.is_some())
}

/// Answers with the case's outcome and keeps what was asked, in the shape of the fixture.
struct Fake<'a> {
    outcome: &'a Value,
    asked: &'a RefCell<Value>,
}

impl s::Exec for Fake<'_> {
    fn exec(&self, call: s::ProgramCall<'_>) -> Result<String, s::ProgramFailure> {
        let mut asked = vec![("program", Value::text(call.program)), ("args", Value::Arr(call.args.iter().map(|a| Value::text(*a)).collect()))];
        if let Some(cwd) = call.cwd {
            asked.push(("cwd", Value::text(cwd.to_str().unwrap())));
        }
        asked.push(("timeout", Value::number(call.timeout.as_millis() as f64)));
        asked.push(("maxBuffer", Value::number(call.max_buffer as f64)));
        asked.push(("prompt", Value::text(call.env.iter().find(|(k, _)| *k == "GIT_TERMINAL_PROMPT").unwrap().1)));
        asked.push(("windowsHide", Value::Bool(call.hide_window)));
        *self.asked.borrow_mut() = obj(asked);
        match self.outcome.get("error").and_then(Value::as_str) {
            Some(message) => Err(s::ProgramFailure { message: message.into(), stderr: text(self.outcome, "stderr").into() }),
            None => Ok(text(self.outcome, "out").into()),
        }
    }
}

fn git(case: &Value) {
    use s::GitRun;
    let input = case.get("in").unwrap();
    let Some(Value::Arr(args)) = input.get("args") else { panic!("args") };
    let args: Vec<&str> = args.iter().map(|a| a.as_str().unwrap()).collect();
    let asked = RefCell::new(Value::Null);
    let run = s::RunGit(Fake { outcome: input.get("outcome").unwrap(), asked: &asked });
    let out = match run.run(&args, input.get("cwd").and_then(Value::as_str).map(Path::new)) {
        Ok(ok) => obj(vec![("ok", Value::Str(ok))]),
        Err(e) => obj(vec![("error", Value::text(e.0)), ("plugin", Value::Bool(true))]),
    };
    assert_eq!(asked.borrow().write(), case.get("call").unwrap().write());
    assert_eq!(out.write(), case.get("out").unwrap().write(), "{}", input.write());
}

#[test]
fn the_plugin_store_answers_as_the_typescript() {
    let mut seen = std::collections::BTreeMap::new();
    for line in include_str!("fixtures/claude_plugin_store.jsonl").lines() {
        let case = Value::parse(line).expect("a case");
        let name = text(&case, "fn").to_string();
        let input = case.get("in").unwrap_or(&Value::Null);
        *seen.entry(name.clone()).or_insert(0) += 1;
        let got = match name.as_str() {
            "gitAddress" => s::git_address(input.as_str().unwrap()).map_or(Value::Null, Value::Str),
            "isCloneUrl" => Value::Bool(s::is_clone_url(input.as_str().unwrap())),
            "parseMarketplaceSource" => source(input),
            "parseMarketplace" => market(input),
            "bigInline" => big_inline(input),
            "runGit" => {
                git(&case);
                continue;
            }
            other => panic!("an unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").unwrap().write(), "{name} {}", input.write());
    }
    assert_eq!(seen.len(), 6, "every kind of case is there");
}
