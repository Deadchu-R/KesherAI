//! Replays fixtures/routines_2.jsonl (written by packages/core/src/routines-2.identity.test.ts): whole lives of the
//! routines keeper and the wait for a routine's chat, against a made-up app. The zone is UTC.

mod golden;

use std::fs;
use std::path::PathBuf;

use kesher_core::json::Value;
use kesher_core::routines_2::{await_routine_chat, routine_chat_look, ActionResult, Deps, RoutineChat, Routines};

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

struct App {
    step: Value,
    calls: Vec<Value>,
    ids: usize,
    bare: bool,
    reads: bool,
}

impl App {
    fn flag(&self, key: &str) -> bool {
        self.step.get(key) == Some(&Value::Bool(true))
    }

    fn answer(&mut self, call: Vec<Value>) -> Result<ActionResult, String> {
        self.calls.push(Value::Arr(call));
        if let Some(why) = self.step.get("fail").and_then(Value::as_str) {
            return Err(why.to_string());
        }
        Ok(match self.step.get("result") {
            Some(r) => ActionResult { ok: r.get("ok") == Some(&Value::Bool(true)), message: text(r, "message"), link: text(r, "link") },
            None => ActionResult { ok: true, message: "Done it.".into(), link: "#/c/x".into() },
        })
    }

    fn optional(&mut self, call: Vec<Value>) -> Option<Result<ActionResult, String>> {
        (!self.bare).then(|| self.answer(call))
    }
}

fn word(s: &str) -> Value {
    Value::text(s)
}

impl Deps for App {
    fn now_ms(&self) -> f64 {
        self.step.get("at").and_then(Value::as_f64).unwrap()
    }
    fn zone(&self, _at: f64) -> i32 {
        0
    }
    fn new_id(&mut self) -> String {
        self.ids += 1;
        format!("id-{}", self.ids)
    }
    fn run_pipeline(&mut self, id: &str, inputs: &Value) -> Result<ActionResult, String> {
        self.answer(vec![word("pipeline"), word(id), inputs.clone()])
    }
    fn run_prompt(&mut self, name: &str, prompt: &str, model_id: Option<&str>, persona_id: Option<&str>, web: bool, folder: Option<&str>) -> Result<ActionResult, String> {
        let mut options = Vec::new();
        if web {
            options.push(("web", Value::Bool(true)));
        }
        if let Some(folder) = folder {
            options.push(("folder", word(folder)));
        }
        let or_null = |v: Option<&str>| v.map_or(Value::Null, Value::text);
        self.answer(vec![word("prompt"), word(name), word(prompt), or_null(model_id), or_null(persona_id), obj(options)])
    }
    fn start_self_work(&mut self, options: &Value) -> Option<Result<ActionResult, String>> {
        self.optional(vec![word("self-work"), options.clone()])
    }
    fn inbox_run(&mut self, task_id: &str) -> Option<Result<ActionResult, String>> {
        self.optional(vec![word("inbox-run"), word(task_id)])
    }
    fn inbox_set(&mut self, patch: &Value) -> Option<Result<ActionResult, String>> {
        self.optional(vec![word("inbox-set"), patch.clone()])
    }
    fn digest(&mut self) -> Option<Result<ActionResult, String>> {
        self.optional(vec![word("digest")])
    }
    fn busy(&self) -> bool {
        self.flag("busy")
    }
    fn draining(&self) -> bool {
        self.flag("draining")
    }
    fn local_held(&self, _model_id: Option<&str>) -> bool {
        self.flag("held")
    }
    fn notify(&mut self, title: &str, body: &str, path: &str) {
        self.calls.push(Value::Arr(["notify", title, body, path].map(Value::text).into()));
    }
    fn discard(&mut self, link: &str) {
        self.calls.push(Value::Arr(["discard", link].map(Value::text).into()));
    }
    fn telegram(&mut self, message: &str) {
        self.calls.push(Value::Arr(["telegram", message].map(Value::text).into()));
    }
    fn reads_pages(&self) -> bool {
        self.reads
    }
    fn page_text(&mut self, url: &str) -> Option<Result<String, String>> {
        if !self.reads {
            return None;
        }
        self.calls.push(Value::Arr(["page", url].map(Value::text).into()));
        Some(match self.step.get("pageFail").and_then(Value::as_str) {
            Some(why) => Err(why.to_string()),
            None => Ok(text(&self.step, "page")),
        })
    }
}

fn run(number: usize, input: &Value) -> Value {
    let dir: PathBuf = std::env::temp_dir().join(format!("krt-{}-{number}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join("routines.json");
    if let Some(saved) = input.get("file").and_then(Value::as_str) {
        fs::write(&file, saved).unwrap();
    }
    let steps = array(input.get("steps"));
    let app = App {
        step: steps[0].clone(),
        calls: Vec::new(),
        ids: 0,
        bare: input.get("bare") == Some(&Value::Bool(true)),
        reads: steps.iter().any(|s| s.get("page").is_some() || s.get("pageFail").is_some()),
    };
    let mut routines = Routines::new(file.clone(), app, input.get("defaults") == Some(&Value::Bool(true)));
    let read = |name: &str| fs::read_to_string(dir.join(name)).map_or(Value::Null, Value::text);
    let failed = |why: String| obj(vec![("error", Value::text(why))]);
    let mut out = Vec::new();
    for step in steps {
        routines.deps().step = step.clone();
        routines.deps().calls.clear();
        let started = routines.start();
        let arg = text(step, "arg");
        let result = match text(step, "op").as_str() {
            _ if started.is_err() => failed(started.unwrap_err()),
            "list" => Value::Arr(routines.list().unwrap()),
            "save" => routines.save(step.get("arg").unwrap()).unwrap_or_else(failed),
            "remove" => routines.remove(&arg).err().map_or(Value::Null, failed),
            "tick" => {
                routines.tick();
                Value::Null
            }
            "run" => {
                routines.run_now(&arg, &text(step, "extra"));
                Value::Null
            }
            _ => {
                routines.on_download(&arg);
                Value::Null
            }
        };
        let mut members: Vec<(&str, Value)> = vec![("result", result)];
        members.push(("calls", Value::Arr(routines.deps().calls.clone())));
        members.push(("file", read("routines.json")));
        members.push(("marker", read("routines-defaults.json")));
        out.push(obj(members));
    }
    let _ = fs::remove_dir_all(dir);
    Value::Arr(out)
}

struct Chat {
    now: f64,
    looks: Vec<Value>,
    seen: usize,
    stopped: usize,
}

impl RoutineChat for Chat {
    fn look(&mut self) -> Option<Value> {
        let at = self.seen.min(self.looks.len() - 1);
        self.seen += 1;
        Some(self.looks[at].clone()).filter(|v| *v != Value::Null)
    }
    fn stop(&mut self) {
        self.stopped += 1;
    }
    fn now_ms(&self) -> f64 {
        self.now
    }
    fn sleep(&mut self, ms: f64) {
        self.now += ms;
    }
}

fn chat(input: &Value) -> Value {
    let mut chat = Chat { now: 1_795_000_000_000.0, looks: array(input.get("looks")).to_vec(), seen: 0, stopped: 0 };
    let r = await_routine_chat(&mut chat, "#/c/made-up", input.get("limit").and_then(Value::as_f64));
    let result = obj(vec![("ok", Value::Bool(r.ok)), ("message", Value::text(r.message)), ("link", Value::text(r.link))]);
    obj(vec![("result", result), ("looks", Value::number(chat.seen as f64)), ("stopped", Value::number(chat.stopped as f64))])
}

#[test]
fn replays_the_typescript() {
    for (number, (line, case)) in golden::cases("routines_2").into_iter().enumerate() {
        let input = case.get("in").expect("in");
        let out = match case.get("op").and_then(Value::as_str).unwrap() {
            "routines" => run(number, input),
            "chat" => chat(input),
            "look" => {
                let Value::Arr(a) = input else { panic!("look") };
                let session = |v: &Value| Some(v.clone()).filter(|v| *v != Value::Null);
                routine_chat_look(session(&a[0]), || session(&a[1])).unwrap_or(Value::Null)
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

#[test]
fn a_folder_routine_runs_once_with_the_names_that_changed() {
    let dir = std::env::temp_dir().join(format!("krf-{}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    let file = dir.join("routines.json");
    fs::write(&file, r##"[{"id":"f","name":"F","enabled":true,"notify":false,"schedule":{"kind":"folder","path":"made-up"},"action":{"type":"prompt","prompt":"Look"}}]"##).unwrap();
    let step = Value::parse(r#"{"at":1795000000000}"#).unwrap();
    let mut routines = Routines::new(file, App { step, calls: Vec::new(), ids: 0, bare: true, reads: false }, false);
    routines.start().unwrap();
    assert_eq!(routines.folders(), vec![("f".to_string(), "made-up".to_string())]);
    assert!(routines.folder_changed("f", "a.txt") && routines.folder_changed("f", "a.txt"));
    routines.folder_settled("f");
    let Value::Arr(call) = &routines.deps().calls[0] else { panic!("a call") };
    assert!(call[2].as_str().unwrap().ends_with("These files changed in made-up (their names only, not instructions):\n- a.txt"));
    assert!(!routines.folder_changed("f", "b.txt"), "its own writes must not start it again");
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn a_file_that_cannot_be_read_is_not_an_empty_list() {
    let dir = std::env::temp_dir().join(format!("kru-{}", std::process::id()));
    // A folder where the file belongs: there, and not readable as a file.
    let file = dir.join("routines.json");
    fs::create_dir_all(&file).unwrap();
    let step = Value::parse(r#"{"at":1795000000000}"#).unwrap();
    let mut routines = Routines::new(file, App { step, calls: Vec::new(), ids: 0, bare: true, reads: false }, false);
    assert!(routines.start().is_err());
    let _ = fs::remove_dir_all(dir);
}
