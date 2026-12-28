//! The Agent Client Protocol client against a shell script as `agy`. The turns and the calls expected are the TR0
//! scenarios (tools/identity/fixtures/inbox), which record what the app's runner sends today.
#![cfg(unix)]

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant};

use kesher_core::json::Value;
use kesher_core::tasks::acp::{Agent, Handlers, Limits, Permission, Program, Tool, Update};

/// A new folder, removed at the end.
struct Folder(PathBuf);

impl Folder {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("kesher-acp-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
    fn path(&self) -> &str {
        self.0.to_str().unwrap()
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[derive(Default)]
struct Record {
    updates: Vec<Update>,
    asked: Vec<Permission>,
    answers: VecDeque<Option<String>>,
}

impl Handlers for Record {
    fn update(&mut self, update: Update) {
        self.updates.push(update);
    }
    fn permission(&mut self, question: &Permission) -> Option<String> {
        self.asked.push(question.clone());
        self.answers.pop_front().flatten()
    }
}

fn start(script: &str, dir: &Folder, limits: Limits, record: &mut Record) -> Result<Agent, String> {
    // Every line received is kept in `log`.
    let all = format!(
        "take() {{ IFS= read -r line || exit 0; printf '%s\\n' \"$line\" >> log; id=$(printf '%s' \"$line\" | sed -n 's/^{{\"jsonrpc\":\"2.0\",\"id\":\\([0-9]*\\).*/\\1/p'); }}\n\
         say() {{ printf '%s\\n' \"$1\"; }}\n\
         ok() {{ printf '{{\"jsonrpc\":\"2.0\",\"id\":%s,\"result\":%s}}\\n' \"$id\" \"$1\"; }}\n{script}"
    );
    let args = ["-c".to_string(), all];
    Agent::start(&Program { command: "/bin/sh", args: &args, cwd: dir.path(), env: &[] }, limits, record)
}

fn quoted(json: &str) -> String {
    format!("'{}'", json.replace('\'', r"'\''"))
}

fn text(s: &str) -> Value {
    Value::text(s)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn update(body: Value) -> String {
    let params = object(vec![("sessionId", text("s1")), ("update", body)]);
    format!("say {}\n", quoted(&object(vec![("jsonrpc", text("2.0")), ("method", text("session/update")), ("params", params)]).write()))
}

fn choices(current: &str) -> String {
    format!(
        r#"[{{"type":"select","id":"model","name":"Model","category":"model","currentValue":"{current}","options":[{{"value":"m-opus","name":"Claude Opus 5.5 (Thinking)"}},{{"value":"m-flash","name":"Gemini 4 Flash"}}]}}]"#
    )
}

/// The shell for one turn of the scenario.
fn turn_script(turn: &Value) -> String {
    let mut out = String::from("prompt=$id\n");
    for (i, p) in items(turn.get("permissions")).iter().enumerate() {
        let mut call = vec![("toolCallId", text(&format!("c{}", i + 1))), ("title", text(str_of(p, "title"))), ("kind", text(str_of(p, "kind")))];
        if let Some(input) = p.get("input") {
            call.push(("rawInput", input.clone()));
        }
        let mut shown = vec![("sessionUpdate", text("tool_call"))];
        shown.extend(call.clone());
        out.push_str(&update(object(shown)));
        let option = |id: &str, name: &str, kind: &str| object(vec![("optionId", text(id)), ("name", text(name)), ("kind", text(kind))]);
        let options = Value::Arr(vec![option("yes", "Allow", "allow_once"), option("no", "Reject", "reject_once")]);
        let params = object(vec![("sessionId", text("s1")), ("toolCall", object(call)), ("options", options)]);
        let ask = object(vec![("jsonrpc", text("2.0")), ("id", Value::number(100.0 + i as f64)), ("method", text("session/request_permission")), ("params", params)]);
        out.push_str(&format!("say {}\ntake\n", quoted(&ask.write())));
    }
    if let Some(said) = turn.get("say") {
        let content = object(vec![("type", text("text")), ("text", said.clone())]);
        out.push_str(&update(object(vec![("sessionUpdate", text("agent_message_chunk")), ("content", content)])));
    }
    let stop = turn.get("stop").and_then(Value::as_str).unwrap_or("end_turn");
    let stop = if turn.get("hang") == Some(&Value::Bool(true)) {
        // Waits for the cancel.
        out.push_str("take\n");
        "cancelled"
    } else {
        stop
    };
    out.push_str(&format!("id=$prompt\nok {}\n", quoted(&object(vec![("stopReason", text(stop))]).write())));
    out
}

/// A fake `agy acp` with the scenario's turns from `first` on.
fn fake_agy(turns: &[Value], first: usize) -> String {
    let mut script = format!(
        "turn=0\nwhile take; do\ncase \"$line\" in\n\
         *'\"method\":\"initialize\"'*) ok {};;\n\
         *'\"method\":\"session/new\"'*) ok {};;\n\
         *'\"method\":\"session/set_mode\"'*) ok '{{}}';;\n\
         *'\"method\":\"session/set_config_option\"'*) ok {};;\n\
         *'\"method\":\"session/prompt\"'*)\nturn=$((turn+1))\ncase $turn in\n",
        quoted(r#"{"protocolVersion":1,"agentInfo":{"name":"fake-agy","version":"1"},"authMethods":[]}"#),
        quoted(&format!(r#"{{"sessionId":"s1","modes":{{"currentModeId":"default","availableModes":[{{"id":"default","name":"Default"}},{{"id":"accept-edits","name":"Accept edits"}}]}},"configOptions":{}}}"#, choices("m-opus"))),
        quoted(&format!(r#"{{"configOptions":{}}}"#, choices("m-flash"))),
    );
    // As the app's fake: after the last turn, the last again.
    for n in 1..=8 {
        let turn = &turns[(first + n - 1).min(turns.len() - 1)];
        script.push_str(&format!("{n})\n{};;\n", turn_script(turn)));
    }
    script.push_str("esac;;\nesac\ndone\n");
    script
}

/// The log as the scenarios record it.
fn calls(log: &str) -> Vec<Value> {
    log.lines()
        .map(|line| {
            let m = Value::parse(line).unwrap();
            assert_eq!(str_of(&m, "jsonrpc"), "2.0");
            match m.get("method") {
                Some(method) => object(vec![("agy", method.clone()), ("params", m.get("params").unwrap().clone())]),
                None => object(vec![("agy", text("permission answer")), ("params", m.get("result").unwrap().get("outcome").unwrap().clone())]),
            }
        })
        .collect()
}

/// The same value whatever the order of members.
fn sorted(v: &Value) -> Value {
    match v {
        Value::Arr(items) => Value::Arr(items.iter().map(sorted).collect()),
        Value::Obj(members) => {
            let mut members: Vec<(String, Value)> = members.iter().map(|(k, v)| (k.clone(), sorted(v))).collect();
            members.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Obj(members)
        }
        other => other.clone(),
    }
}

/// Drives the client through one recorded run (the calls after a `start`) and compares what the fake received.
fn replay(name: &str, run: &[Value], turns: &[Value], first: usize) -> usize {
    let dir = Folder::new(&format!("{name}-{first}"));
    let mut record = Record::default();
    for c in run.iter().filter(|c| str_of(c, "agy") == "permission answer") {
        let outcome = c.get("params").unwrap();
        record.answers.push_back(outcome.get("optionId").and_then(Value::as_str).map(str::to_string));
    }
    let mut agent = start(&fake_agy(turns, first), &dir, Limits::default(), &mut record).unwrap();
    let mut prompts = 0;
    for (i, call) in run.iter().enumerate().skip(1) {
        let params = call.get("params");
        let of = |key: &str| params.map(|p| str_of(p, key)).unwrap_or_default();
        match str_of(call, "agy") {
            "session/new" => assert_eq!(agent.new_session(of("cwd"), &mut record).unwrap(), "s1"),
            "session/set_mode" => assert!(agent.set_mode(of("modeId"), &mut record).unwrap()),
            "session/set_config_option" => assert_eq!(agent.set_model(of("value"), &mut record).unwrap().as_deref(), Some(of("value"))),
            "session/prompt" => {
                let turn = &turns[(first + prompts).min(turns.len() - 1)];
                prompts += 1;
                let stopped = run.get(i + 1).is_some_and(|c| str_of(c, "agy") == "session/cancel");
                // A turn that hangs with no cancel after it is one the engine was killed in (`restart`).
                let killed = !stopped && turn.get("hang") == Some(&Value::Bool(true));
                let stopper = (stopped || killed).then(|| {
                    let link = agent.link();
                    thread::spawn(move || {
                        thread::sleep(Duration::from_millis(300));
                        if stopped {
                            link.cancel().unwrap();
                        } else {
                            link.close();
                        }
                    })
                });
                let before = record.updates.len();
                let stop = agent.prompt(str_of(&items(params.unwrap().get("prompt"))[0], "text"), &mut record);
                assert_eq!(stop.ok().as_deref(), (!killed).then_some(if stopped { "cancelled" } else { "end_turn" }), "{name}");
                if let Some(said) = turn.get("say").and_then(Value::as_str) {
                    assert!(record.updates[before..].contains(&Update::Text(said.to_string())), "{name}");
                }
                if let Some(t) = stopper {
                    t.join().unwrap();
                }
            }
            "session/cancel" | "permission answer" => {}
            other => panic!("{name}: a call the client does not know: {other}"),
        }
    }
    agent.close();
    let got = calls(&std::fs::read_to_string(dir.0.join("log")).unwrap_or_default());
    assert_eq!(got.iter().map(sorted).collect::<Vec<_>>(), run.iter().map(sorted).collect::<Vec<_>>(), "{name}");
    for (question, asked) in record.asked.iter().zip(turns.iter().skip(first).flat_map(|t| items(t.get("permissions")))) {
        assert_eq!(question.title, str_of(asked, "title"));
        assert_eq!(question.tool_kind.as_deref(), Some(str_of(asked, "kind")));
        let command = asked.get("input").map(|i| str_of(i, "command")).unwrap_or_default();
        assert!(question.raw_input.as_deref().unwrap_or_default().contains(command));
        assert!(record.updates.contains(&Update::Tool(Tool { id: question.tool_call_id.clone(), title: Some(question.title.clone()), kind: question.tool_kind.clone(), ..Tool::default() })));
    }
    prompts
}

#[test]
fn the_recorded_agy_calls_are_the_same() {
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../tools/identity/fixtures/inbox");
    let mut runs = 0;
    for entry in std::fs::read_dir(fixtures).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_stem().unwrap().to_string_lossy().into_owned();
        let scenario = Value::parse(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let turns = items(scenario.get("agy").and_then(|a| a.get("turns")));
        let Some(Value::Obj(recorded)) = scenario.get("expect").and_then(|e| e.get("calls")) else { continue };
        let all: Vec<Value> = recorded.iter().filter(|(k, _)| k.starts_with("agy")).flat_map(|(_, v)| items(Some(v)).to_vec()).collect();
        let mut first = 0;
        // Each run begins with `start`, which is the process itself.
        for run in all.split(|c| str_of(c, "agy") == "start").filter(|r| !r.is_empty()) {
            first += replay(&name, run, turns, first);
            runs += 1;
        }
    }
    assert!(runs >= 12, "{runs} runs replayed");
}

fn alive(pid: &str) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/stat")).is_ok_and(|s| s.rsplit_once(')').is_some_and(|(_, rest)| !rest.trim_start().starts_with('Z')))
}

#[cfg(target_os = "linux")]
#[test]
fn close_and_drop_end_the_program_and_what_it_started() {
    for close in [true, false] {
        let dir = Folder::new(if close { "close" } else { "drop" });
        let script = "sleep 60 & echo $! > child; echo $$ > self\ntake; ok '{}'\nwhile take; do :; done\n";
        let agent = start(script, &dir, Limits::default(), &mut Record::default()).unwrap();
        let pids = ["child", "self"].map(|f| std::fs::read_to_string(dir.0.join(f)).unwrap().trim().to_string());
        assert!(pids.iter().all(|p| alive(p)));
        if close {
            agent.close();
        }
        drop(agent);
        let end = Instant::now() + Duration::from_secs(5);
        while pids.iter().any(|p| alive(p)) && Instant::now() < end {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(!pids.iter().any(|p| alive(p)), "still running after close = {close}");
    }
}

/// An agent that answers `initialize` and `session/new`, then does `then` with the prompt.
fn one_session(then: &str) -> String {
    format!("take; ok '{{}}'\ntake; ok '{{\"sessionId\":\"s1\"}}'\ntake\n{then}\n")
}

fn prompted(name: &str, then: &str, limits: Limits, record: &mut Record) -> (Result<String, String>, String) {
    let dir = Folder::new(name);
    let mut agent = start(&one_session(then), &dir, limits, record).unwrap();
    agent.new_session("/", record).unwrap();
    let answer = agent.prompt("go", record);
    agent.close();
    (answer, std::fs::read_to_string(dir.0.join("log")).unwrap_or_default())
}

#[test]
fn what_is_not_understood_is_skipped_or_refused() {
    let then = r#"echo 'not json'; printf '\377\n'; say '{"jsonrpc":"2.0","method":"session/other"}'
say '{"jsonrpc":"2.0","id":"a","method":"fs/read_text_file","params":{}}'; take
say '{"jsonrpc":"2.0","id":7,"method":"session/request_permission","params":{}}'; take
say '{"jsonrpc":"2.0","id":8,"method":"session/request_permission","params":{"toolCall":{"toolCallId":"c"},"options":[{"optionId":"y","name":"Allow","kind":"allow_once"}]}}'; take
say '{"jsonrpc":"2.0","id":99,"result":{"stopReason":"refusal"}}'
say '{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"Individual quota reached."}}'
take"#;
    let mut record = Record::default();
    // An answer that was not offered counts as none.
    record.answers.push_back(Some("made-up".into()));
    let (answer, log) = prompted("odd", then, Limits::default(), &mut record);
    assert_eq!(answer, Err("Individual quota reached.".into()));
    assert!(log.contains(r#""id":"a","error":{"code":-32601"#), "{log}");
    assert!(log.contains(r#""id":7,"error":{"code":-32602"#), "{log}");
    assert!(log.contains(r#""id":8,"result":{"outcome":{"outcome":"cancelled"}}"#), "{log}");
    assert_eq!(record.asked.len(), 1);
}

#[test]
fn a_program_that_ends_floods_or_goes_silent_does_not_hold_the_client() {
    let limits = Limits { line: 1000, request: Duration::from_millis(500) };
    let mut record = Record::default();
    let (answer, _) = prompted("ends", "exit 0", limits, &mut record);
    assert_eq!(answer, Err("The agent closed the connection.".into()));
    let (answer, _) = prompted("holds", "sleep 60 & exit 0", limits, &mut record);
    assert!(answer.is_err(), "{answer:?}");
    let (answer, _) = prompted("flood", "while :; do printf xxxxxxxxxxxxxxxx; done", limits, &mut record);
    assert_eq!(answer, Err("The agent sent a message over 1000 bytes.".into()));
    let dir = Folder::new("silent");
    let from = Instant::now();
    let silent = start("while take; do :; done", &dir, limits, &mut record);
    assert_eq!(silent.err(), Some("The agent did not answer initialize.".into()));
    assert!(from.elapsed() < Duration::from_secs(10));
    let args: [String; 0] = [];
    assert!(Agent::start(&Program { command: "/no/such", args: &args, cwd: "/", env: &[] }, limits, &mut record).is_err());
}

#[test]
fn close_from_another_thread_ends_a_hung_turn_and_only_what_was_offered_is_sent() {
    let dir = Folder::new("hung");
    let mut record = Record::default();
    let mut agent = start(&one_session("while take; do :; done"), &dir, Limits::default(), &mut record).unwrap();
    assert_eq!(agent.set_model("m-opus", &mut record), Err("No session yet.".into()));
    agent.new_session("/", &mut record).unwrap();
    assert!(agent.set_model("m-opus", &mut record).is_err());
    assert!(agent.set_option("model", "x", &mut record).is_err());
    assert_eq!(agent.set_mode("accept-edits", &mut record), Ok(false));
    let link = agent.link();
    let closer = thread::spawn(move || {
        thread::sleep(Duration::from_millis(200));
        link.close();
    });
    assert_eq!(agent.prompt("go", &mut record), Err("The connection to the agent was closed.".into()));
    closer.join().unwrap();
}
