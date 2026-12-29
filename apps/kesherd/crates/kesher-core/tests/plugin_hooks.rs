//! JSH-04: the plugin hooks, held to the calls recorded in `fixtures/plugin-hooks.jsonl`, and the command runner with
//! made-up commands.

mod golden;

use std::cell::RefCell;

use kesher_core::json::Value;
use kesher_core::plugins::hooks::{
    claude_tool_name, matches_tool, prompt_hook_text, read_prompt_verdict, read_verdict, Chat, HookCommand, HookHost, HookResult, HookStart, PreTool, Prompted, Session, Verdict,
};

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn flag(v: &Value, key: &str) -> bool {
    v.get(key) == Some(&Value::Bool(true))
}

fn items<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("no {key}"),
    }
}

fn pairs(v: Option<&Value>) -> Vec<(String, String)> {
    match v {
        Some(Value::Obj(members)) => members.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect(),
        _ => Vec::new(),
    }
}

fn result(v: &Value) -> HookResult {
    HookResult {
        code: v.get("code").and_then(Value::as_f64).map(|n| n as i32),
        stdout: str_of(v, "stdout").to_string(),
        stderr: str_of(v, "stderr").to_string(),
        timed_out: flag(v, "timedOut"),
    }
}

fn verdict(v: Verdict) -> Value {
    let members = [("block", v.block.map(Value::text)), ("context", v.context.map(Value::text)), ("input", v.input)];
    Value::Obj(members.into_iter().filter_map(|(k, v)| Some((k.to_string(), v?))).collect())
}

/// The recorded fake runner and model.
struct Recorded<'a> {
    case: &'a Value,
    calls: RefCell<Vec<Value>>,
}

impl HookHost for Recorded<'_> {
    fn run(&self, s: &HookStart) -> HookResult {
        let env = Value::Obj(s.env.iter().map(|(k, v)| (k.clone(), Value::text(v))).collect());
        self.calls.borrow_mut().push(Value::Obj(vec![
            ("command".into(), Value::text(&s.command)),
            ("cwd".into(), Value::text(&s.cwd)),
            ("env".into(), env),
            ("stdin".into(), Value::text(&s.stdin)),
            ("timeoutMs".into(), Value::number(s.timeout_ms as f64)),
        ]));
        let given = self.case.get("results").and_then(|r| r.get(&s.command));
        given.map_or(HookResult { code: Some(0), ..HookResult::default() }, result)
    }

    fn ask(&self, _: &HookCommand, _: &str, user: &str, _: Option<&str>, _: u64) -> Option<String> {
        let said = self.case.get("said").filter(|s| **s != Value::Null)?;
        self.calls.borrow_mut().push(Value::Obj(vec![("user".into(), Value::text(user))]));
        said.get(user.split('\n').next().unwrap()).and_then(Value::as_str).map(str::to_string)
    }
}

fn command(v: &Value) -> HookCommand {
    HookCommand {
        plugin: str_of(v, "plugin").into(),
        root: str_of(v, "root").into(),
        event: str_of(v, "event").into(),
        matcher: str_of(v, "matcher").into(),
        command: str_of(v, "command").into(),
        prompt: str_of(v, "type") == "prompt",
        agent: flag(v, "agent"),
        timeout_ms: v.get("timeoutMs").and_then(Value::as_f64).unwrap() as u64,
        block_on_failure: str_of(v, "onFailure") == "block",
        env: pairs(v.get("env")),
    }
}

fn session(line: &str, case: &Value) {
    let host = Recorded { case, calls: RefCell::default() };
    let commands: Vec<HookCommand> = items(case, "commands").iter().map(command).collect();
    let mut chat = Session::new(&host, Chat { session_id: "s1", cwd: case.get("cwd").and_then(Value::as_str) });
    let object = |key: &str, v: Value| Value::Obj(vec![(key.to_string(), v)]);
    let empty = Value::Obj(vec![]);
    let mut answers = Vec::new();
    for s in items(case, "steps") {
        let (name, input) = (str_of(s, "name"), s.get("input").unwrap_or(&empty));
        let text = |t: Option<String>| t.map_or(Value::Null, Value::text);
        answers.push(match str_of(s, "do") {
            "userPrompt" => match chat.user_prompt(&commands, str_of(s, "text")) {
                Prompted::Go => Value::Null,
                Prompted::Block(why) => object("block", Value::text(why)),
                Prompted::Context(c) => object("context", Value::text(c)),
            },
            "preTool" => match chat.pre_tool(&commands, name, input) {
                PreTool::Go => Value::Null,
                PreTool::Block(why) => Value::text(why),
                PreTool::Input(input, by) => Value::Obj(vec![("input".into(), input), ("by".into(), Value::text(by))]),
            },
            "postTool" => text(chat.post_tool(&commands, name, input, flag(s, "ok"), str_of(s, "output"))),
            "stop" => text(chat.stop(&commands, flag(s, "active"))),
            "helperStop" => text(chat.helper_stop(&commands, flag(s, "active"))),
            "notification" => {
                chat.notification(&commands, str_of(s, "text"), "approval");
                Value::Null
            }
            _ => {
                chat.pre_compact(&commands, "auto");
                Value::Null
            }
        });
    }
    let label = str_of(case, "label");
    assert_eq!(Value::Arr(host.calls.into_inner()).write(), case.get("calls").unwrap().write(), "{label}: {line}");
    assert_eq!(Value::Arr(answers).write(), case.get("answers").unwrap().write(), "{label}");
}

#[test]
fn the_recorded_hook_calls_give_the_same_answers() {
    let mut seen = 0;
    for (line, case) in golden::cases("plugin-hooks") {
        let out = || case.get("out").unwrap().write();
        match str_of(&case, "t") {
            "name" => assert_eq!(Value::text(claude_tool_name(str_of(&case, "name"))).write(), out(), "{line}"),
            "match" => assert_eq!(Value::Bool(matches_tool(str_of(&case, "matcher"), str_of(&case, "tool"))).write(), out(), "{line}"),
            "verdict" => assert_eq!(verdict(read_verdict(&result(case.get("r").unwrap()), str_of(&case, "event"))).write(), out(), "{line}"),
            "prompt" => assert_eq!(Value::text(prompt_hook_text(str_of(&case, "prompt"), str_of(&case, "input"))).write(), out(), "{line}"),
            "answer" => assert_eq!(verdict(read_prompt_verdict(str_of(&case, "text"))).write(), out(), "{line}"),
            "session" => session(&line, &case),
            other => panic!("unknown case {other}"),
        }
        seen += 1;
    }
    assert!(seen > 100);
}

#[cfg(unix)]
#[test]
fn a_command_gets_the_event_and_is_stopped_at_its_limit() {
    use kesher_core::plugins::hooks::ShellHooks;
    let env = [("PATH", "/usr/bin:/bin"), ("KESHERD_TOKEN", "made-up")].map(|(k, v)| (k.to_string(), v.to_string())).to_vec();
    let host = ShellHooks { env };
    let start = |command: &str, timeout_ms| HookStart { command: command.into(), cwd: "/".into(), env: vec![("CLAUDE_PLUGIN_ROOT".into(), "/made".into())], stdin: "{\"a\":1}".into(), timeout_ms, launch: None };
    let r = host.run(&start(r#"cat; echo " $CLAUDE_PLUGIN_ROOT [$KESHERD_TOKEN]"; echo why >&2; exit 2"#, 5000));
    assert_eq!((r.code, r.stdout.as_str(), r.stderr.as_str(), r.timed_out), (Some(2), "{\"a\":1} /made []\n", "why\n", false));
    let slow = std::time::Instant::now();
    let r = host.run(&start("echo begun; sleep 30", 1000));
    assert_eq!((r.code, r.stdout.as_str(), r.timed_out), (None, "begun\n", true));
    assert!(slow.elapsed() < std::time::Duration::from_secs(5));
    let wrapped = HookStart { launch: Some(("/bin/echo".into(), vec!["wrapped".into()])), ..start("ignored", 5000) };
    assert_eq!(host.run(&wrapped).stdout, "wrapped\n");
    let missing = HookStart { launch: Some(("/made/nothing".into(), vec![])), ..start("x", 5000) };
    let r = host.run(&missing);
    assert!(r.code.is_none() && !r.stderr.is_empty() && !r.timed_out);
}
