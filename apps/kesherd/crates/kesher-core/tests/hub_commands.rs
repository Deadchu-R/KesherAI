//! DH4.3: the hub's commands and board snapshot do what the TypeScript does (tools/identity/fixtures/hub-commands.ts
//! writes the fixture; made-up data only).

mod golden;
mod same;

use kesher_core::hub_commands as h;
use kesher_core::json::Value;
use kesher_core::local_time::Zone;
use same::{flag, list, object, s, strings, text};

struct Utc;

impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

struct Inbox<'a> {
    script: &'a Value,
    has: Vec<String>,
    log: Vec<Value>,
}

impl Inbox<'_> {
    fn call<T>(&mut self, name: &str, value: T, args: Vec<Value>) -> h::Outcome<T> {
        self.log.push(Value::Arr(std::iter::once(s(name)).chain(args).collect()));
        match self.script.get("fail").and_then(|f| f.get(name)).and_then(Value::as_str) {
            Some(error) => Err(error.to_string()),
            None => Ok(value),
        }
    }
    fn maybe(&mut self, name: &str, args: Vec<Value>) -> Option<h::Outcome> {
        self.has.iter().any(|h| h == name).then(|| self.call(name, (), args))
    }
}

impl h::Inbox for Inbox<'_> {
    fn ids(&mut self) -> h::Outcome<Vec<String>> {
        self.call("ids", vec!["t1".to_string(), "t2".to_string()], vec![])
    }
    fn drive_id(&mut self, record: &str) -> h::Outcome<Option<String>> {
        if !self.has.iter().any(|h| h == "fromDrive") {
            return Ok(None);
        }
        let id = self.script.get("drive").and_then(|d| d.get(record)).and_then(Value::as_str).map(str::to_string);
        self.call("fromDrive", id, vec![s(record)])
    }
    fn run(&mut self, id: &str, by: &str) -> h::Outcome<Option<String>> {
        let note = self.script.get("note").and_then(Value::as_str).map(str::to_string);
        self.call("run", note, vec![s(id), s(by)])
    }
    fn running(&mut self, id: &str) -> h::Outcome<bool> {
        let yes = flag(self.script, "running");
        self.call("running", yes, vec![s(id)])
    }
    fn stop(&mut self, id: &str) -> h::Outcome<bool> {
        let yes = flag(self.script, "stops");
        self.call("stop", yes, vec![s(id)])
    }
    fn skip(&mut self, id: &str) -> h::Outcome {
        self.call("skip", (), vec![s(id)])
    }
    fn ask(&mut self, id: &str) -> Option<h::Outcome> {
        self.maybe("ask", vec![s(id)])
    }
    fn queue(&mut self, id: &str, by: &str) -> Option<h::Outcome> {
        self.maybe("queue", vec![s(id), s(by)])
    }
    fn unqueue(&mut self, id: &str) -> Option<h::Outcome> {
        self.maybe("unqueue", vec![s(id)])
    }
    fn ask_next(&mut self, executor: &str, on: bool) -> Option<h::Outcome> {
        self.maybe("askNext", vec![s(executor), Value::Bool(on)])
    }
    fn built(&mut self, id: &str, note: Option<&str>) -> Option<h::Outcome> {
        self.maybe("built", vec![s(id), note.map_or(Value::Null, s)])
    }
}

fn reply(r: &h::Reply) -> Value {
    object(vec![("ok", Value::Bool(r.ok)), ("text", s(&r.text))])
}

fn answered(r: Value, log: Vec<Value>) -> Value {
    object(vec![("reply", r), ("log", Value::Arr(log))])
}

fn inbox(input: &Value) -> Value {
    let mut inbox = Inbox { script: input, has: strings(input, "has"), log: Vec::new() };
    let action = h::Action::parse(text(input, "action")).expect("an action");
    let note = input.get("said").and_then(Value::as_str);
    let got = h::inbox_command(&mut inbox, action, text(input, "task"), "dev1", flag(input, "on"), note);
    let got = got.map_or_else(|error| object(vec![("error", Value::Str(error))]), |r| reply(&r));
    answered(got, inbox.log)
}

struct Agents<'a> {
    input: &'a Value,
    log: Vec<Value>,
}

impl h::Agents for Agents<'_> {
    fn known(&mut self, _: &str) -> h::Outcome<bool> {
        match self.input.get("known") {
            Some(Value::Bool(known)) => Ok(*known),
            _ => Err("x".to_string()),
        }
    }
    fn set(&mut self, _: &str, label: &Value) -> Option<Value> {
        self.log.push(label.clone());
        match text(self.input, "kept") {
            "same" => Some(label.clone()),
            "empty" => Some(Value::Obj(Vec::new())),
            _ => None,
        }
    }
}

struct Board {
    tasks: Vec<Value>,
    log: Vec<Value>,
}

impl h::Board for Board {
    fn tasks(&mut self) -> h::Outcome<Vec<Value>> {
        Ok(self.tasks.clone())
    }
    fn change(&mut self, by: &str, changes: &[Value]) -> h::Outcome {
        self.log.push(Value::Arr(vec![s(by), Value::Arr(changes.to_vec())]));
        Ok(())
    }
}

#[test]
fn the_hub_commands_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("hub-commands") {
        let input = case.get("in").expect("in");
        let got = match text(&case, "fn") {
            "inbox" => inbox(input),
            "label" => {
                let mut agents = Agents { input, log: Vec::new() };
                let r = h::agent_label_command(&mut agents, "run1", input.get("label").expect("label"));
                answered(reply(&r), agents.log)
            }
            "snapshot" => {
                let Value::Arr(tasks) = input else { panic!("tasks") };
                h::hub_board_snapshot(tasks, &Utc)
            }
            "board" => {
                let mut board = Board { tasks: list(input, "tasks").to_vec(), log: Vec::new() };
                let r = h::board_command(&mut board, text(input, "id"), input.get("command").expect("command")).expect("a board");
                answered(reply(&r), board.log)
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 500, "{checked}");
}

#[test]
fn an_action_that_is_not_a_command_is_not_read() {
    assert!(["", "inbox-delete", "Inbox-run", "cancel"].iter().all(|name| h::Action::parse(name).is_none()));
}
