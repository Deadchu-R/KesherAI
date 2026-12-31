//! resume_board.rs and resume_sources.rs against the TypeScript
//! (packages/core/src/resume-board.identity.test.ts writes the fixture).

use kesher_core::json::Value;
use kesher_core::resume_board::*;
use kesher_core::resume_sources::*;
use std::cell::RefCell;
use std::rc::Rc;

const FIXTURE: &str = include_str!("fixtures/resume_board.jsonl");

#[derive(Clone)]
struct World(Rc<RefCell<(Value, Vec<Value>)>>);

impl World {
    fn get(&self, key: &str) -> Value {
        self.0.borrow().0.get(key).cloned().unwrap_or(Value::Null)
    }
    fn call(&self, parts: Vec<Value>) {
        self.0.borrow_mut().1.push(Value::Arr(parts));
    }
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn list(v: Value) -> Vec<Value> {
    match v {
        Value::Arr(a) => a,
        _ => Vec::new(),
    }
}

fn pair(v: Value, a: &str, b: &str) -> Option<(String, String)> {
    Some((text(&v, a)?, text(&v, b)?))
}

fn t(s: &str) -> Value {
    Value::text(s)
}

impl ChatDeps for World {
    fn working(&mut self) -> Vec<String> {
        list(self.get("working")).iter().filter_map(|v| v.as_str().map(str::to_string)).collect()
    }
    fn running_tool(&mut self, id: &str) -> Option<String> {
        text(&self.get("tools"), id)
    }
    fn interrupted(&mut self) -> Result<Vec<Interrupted>, String> {
        match self.get("interrupted") {
            Value::Null => Err("no list".into()),
            v => Ok(list(v)
                .iter()
                .map(|x| Interrupted { id: text(x, "id").unwrap(), at: text(x, "at").unwrap(), stuck: x.get("why").is_some(), minutes: x.get("minutes").and_then(Value::as_f64) })
                .collect()),
        }
    }
    fn resume(&mut self, id: &str, dismiss: bool) -> Result<bool, String> {
        self.call(vec![t("resume"), t(id), Value::Bool(dismiss)]);
        Ok(self.get("resumeOk") == Value::Bool(true))
    }
    fn title(&mut self, id: &str) -> Option<String> {
        text(&self.get("titles"), id)
    }
    fn skip(&mut self) -> Option<String> {
        self.get("skip").as_str().map(str::to_string)
    }
}

impl HelperDeps for World {
    fn resumed(&mut self) -> Vec<(String, String, String)> {
        list(self.get("resumed")).iter().map(|r| (text(r, "id").unwrap(), text(r, "chatId").unwrap(), text(r, "title").unwrap())).collect()
    }
    fn state(&mut self, id: &str) -> Option<String> {
        text(&self.get("states"), id)
    }
    fn stop(&mut self, id: &str) {
        self.call(vec![t("stop-helper"), t(id)]);
    }
}

impl InboxDeps for World {
    fn running(&mut self) -> Option<(String, String)> {
        pair(self.get("running"), "id", "title")
    }
    fn status(&mut self, id: &str) -> Result<Option<String>, String> {
        match self.get("statuses") {
            Value::Null => Err("no".into()),
            v => Ok(text(&v, id)),
        }
    }
    fn run_here(&mut self, id: &str) -> Result<(), String> {
        self.call(vec![t("run"), t(id)]);
        Ok(())
    }
    fn ask(&mut self, id: &str) -> Result<(), String> {
        self.call(vec![t("ask"), t(id)]);
        Ok(())
    }
}

impl SelfWorkDeps for World {
    fn current(&mut self) -> Option<(String, String)> {
        pair(self.get("self"), "status", "goal")
    }
    fn resume(&mut self) -> Result<(), String> {
        self.call(vec![t("resume-self")]);
        Ok(())
    }
    fn stop(&mut self) -> Result<(), String> {
        self.call(vec![t("stop-self")]);
        Ok(())
    }
}

impl EngineSyncDeps for World {
    fn running(&mut self) -> Result<Vec<(String, String)>, String> {
        Ok(list(self.get("syncs")).into_iter().filter_map(|s| pair(s, "engine", "project")).collect())
    }
    fn waiting(&mut self, _: &str, _: &str) -> Result<usize, String> {
        Ok(self.get("waiting").as_f64().unwrap() as usize)
    }
    fn sync(&mut self, engine: &str, project: &str) {
        self.call(vec![t("sync"), t(engine), t(project)]);
    }
}

struct Memory(Option<String>);

impl ResumeIo for Memory {
    fn read(&mut self) -> Option<String> {
        self.0.clone()
    }
    fn write(&mut self, text: &str) {
        self.0 = Some(text.to_string());
    }
}

#[test]
fn same_as_typescript() {
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("a case");
        let field = |k: &str| case.get(k).cloned().unwrap();
        match field("fn").as_str().unwrap() {
            "items" => assert_eq!(Value::Arr(list(field("items")).iter().map(|i| Value::Bool(is_resume_item(i))).collect()), field("value")),
            "kinds" => assert_eq!(Value::Arr(list(field("tools")).iter().map(|i| t(chat_kind_for_tool(i.as_str()))).collect()), field("value")),
            _ => {
                let world = World(Rc::new(RefCell::new((field("world"), Vec::new()))));
                let mut board = ResumeBoard::default();
                board.add("chat", Box::new(ChatSource(world.clone())));
                board.add("helper", Box::new(HelperSource(world.clone())));
                board.add("inbox", Box::new(InboxSource(world.clone())));
                board.add("self-work", Box::new(SelfWorkSource(world.clone())));
                board.add("engine-sync", Box::new(EngineSyncSource(world.clone())));
                let mut io = Memory(case.get("start").and_then(Value::as_str).map(str::to_string));
                for step in list(field("steps")) {
                    if let Some(Value::Obj(changes)) = step.get("set") {
                        let Value::Obj(members) = &mut world.0.borrow_mut().0 else { panic!("a world") };
                        for (key, value) in changes {
                            members.iter_mut().find(|m| &m.0 == key).expect("a member").1 = value.clone();
                        }
                    }
                    world.0.borrow_mut().1.clear();
                    let now = step.get("now").and_then(Value::as_f64).unwrap();
                    let id = text(&step, "id").unwrap_or_default();
                    let local = step.get("local") == Some(&Value::Bool(true));
                    let value = match step.get("op").and_then(Value::as_str).unwrap() {
                        "save" => Value::number(board.save(&text(&step, "reason").unwrap(), now, &mut io) as f64),
                        "list" => board.list(now, &mut io),
                        "push" => {
                            board.push(step.get("item").cloned().unwrap(), now, &mut io);
                            Value::Null
                        }
                        "drop-waiting" => Value::number(board.drop_waiting(now, &mut io) as f64),
                        op => board.act(&id, op == "continue", local, now, &mut io).map_or_else(Value::text, Value::Bool),
                    };
                    let at = step.write();
                    assert_eq!(value.write(), step.get("value").unwrap().write(), "value of {at}");
                    assert_eq!(Value::Arr(world.0.borrow().1.clone()).write(), step.get("calls").unwrap().write(), "calls of {at}");
                    assert_eq!(io.0.clone().map_or(Value::Null, Value::text).write(), step.get("file").unwrap().write(), "file of {at}");
                }
            }
        }
    }
}

struct Unasked;

impl InboxDeps for Unasked {
    fn running(&mut self) -> Option<(String, String)> {
        Some((String::new(), "title".into()))
    }
    fn status(&mut self, _: &str) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn run_here(&mut self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn ask(&mut self, _: &str) -> Result<(), String> {
        Ok(())
    }
}

#[test]
fn a_running_task_without_an_id_is_not_offered() {
    assert!(InboxSource(Unasked).snapshot("", 0.0).unwrap().is_empty());
}
