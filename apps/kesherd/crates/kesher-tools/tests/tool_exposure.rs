use kesher_base::json::Value;
use kesher_tools::tool_exposure::{ExposureHost, Tool, ToolExposure, ToolOutput, hide_local_details, needs_owner_yes};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/tool_exposure.jsonl");
const CATALOG: &[(&str, &str, &str)] = &[
    ("generate_image", "safe", ""),
    ("design_canvas_status", "read", ""),
    ("unity_blockout", "write", ""),
    ("run_command", "exec", ""),
    ("unity_script_eval", "exec", ""),
    ("make_3d", "safe", ""),
    ("computer_look", "read", ""),
    ("remote_capture_status", "read", ""),
    ("remote_capture_set", "safe", ""),
    ("remote_capture_measure", "safe", ""),
    ("design_gated", "read", "gate"),
    ("design_ask", "read", "ask"),
    ("design_canvas_status", "write", ""),
];

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

fn prompt(args: &Value) -> &str {
    args.get("prompt").map(text).unwrap_or_default()
}

fn tool(name: &str, risk: &str, condition: &str) -> Tool {
    Tool {
        name: name.into(),
        risk: risk.into(),
        description: format!("תיאור {name}.\nMore words."),
        input_schema: Value::parse(r#"{"type":"object","properties":{"prompt":{"type":"string"}},"required":["prompt"],"additionalProperties":false}"#).unwrap(),
        gate: condition == "gate",
        ask_first: (condition == "ask").then_some(|args: &Value| prompt(args) == "ask"),
    }
}

struct State {
    clock: f64,
    next: usize,
    allowed: bool,
    count: usize,
    off: Vec<String>,
    switches: Value,
    saved: Option<Value>,
    runs: HashMap<String, (String, String)>,
    released: HashSet<String>,
}

#[derive(Clone)]
struct Host(Rc<RefCell<State>>);

impl ExposureHost for Host {
    fn catalog(&self) -> Vec<Tool> {
        CATALOG.iter().take(self.0.borrow().count)
            .map(|(name, risk, condition)| tool(name, risk, condition)).collect()
    }

    fn switches(&self) -> Value { self.0.borrow().switches.clone() }
    fn allowed(&self) -> bool { self.0.borrow().allowed }
    fn now(&self) -> f64 { self.0.borrow().clock }
    fn off(&self) -> Vec<String> { self.0.borrow().off.clone() }
    fn restore(&mut self) -> Option<Value> { self.0.borrow().saved.clone() }
    fn scrub(&self, text: &str) -> String { text.replace("HIDE", "~") }

    fn next_id(&mut self) -> String {
        let mut state = self.0.borrow_mut();
        state.next += 1;
        format!("xj-{}", state.next)
    }

    fn preview(&mut self, tool: &Tool, args: &Value) -> Option<String> {
        (tool.name == "unity_blockout" && prompt(args) == "preview").then(|| "טיוטה HIDE".into())
    }

    fn start(&mut self, id: &str, tool: &Tool, args: &Value) {
        self.0.borrow_mut().runs.insert(id.into(), (tool.name.clone(), prompt(args).into()));
    }

    fn wait(&mut self, id: &str, _: u64) -> Option<Result<ToolOutput, String>> {
        let mut state = self.0.borrow_mut();
        let (_, prompt) = state.runs.get(id)?;
        if prompt == "slow" && !state.released.contains(id) {
            return None;
        }
        let (name, prompt) = state.runs.remove(id).unwrap();
        Some(match prompt.as_str() {
            "fail" => Err("שגיאה\nHIDE".into()),
            _ => Ok(ToolOutput {
                text: if prompt == "long" { "א".repeat(6010) } else { format!("{name}:{prompt}") },
                asset_ids: vec![Value::text("asset")],
                video_ids: vec![Value::text("video")],
                audio_ids: vec![Value::text("audio")],
            }),
        })
    }

    fn save(&mut self, views: &Value) -> Result<(), String> {
        self.0.borrow_mut().saved = Some(views.clone());
        Ok(())
    }
}

#[test]
fn matches_typescript_tool_exposure() {
    let state = Rc::new(RefCell::new(State {
        clock: 1_000_000.0, next: 0, allowed: false, count: 0, off: Vec::new(),
        switches: Value::Obj(Vec::new()), saved: None, runs: HashMap::new(), released: HashSet::new(),
    }));
    let mut exposure = ToolExposure::new(Host(state.clone()));
    for (i, line) in FIXTURE.lines().enumerate() {
        let row = Value::parse(line).unwrap();
        let op = text(row.get("op").unwrap());
        let Value::Arr(args) = row.get("input").unwrap() else { panic!("fixture input must be an array") };
        let output = match op {
            "hide" => Value::text(hide_local_details(text(&args[0]), &Default::default())),
            "approval" => Value::Bool(needs_owner_yes(&tool(text(&args[0]), text(&args[1]), text(&args[2])), &args[3])),
            "configure" => {
                let mut state = state.borrow_mut();
                state.allowed = args[0] == Value::Bool(true);
                state.switches = args[1].clone();
                let Value::Arr(off) = &args[2] else { panic!("off must be an array") };
                state.off = off.iter().map(|item| text(item).into()).collect();
                state.count = args[3].as_f64().unwrap() as usize;
                Value::Null
            }
            "tick" => {
                state.borrow_mut().clock += args[0].as_f64().unwrap();
                Value::Null
            }
            "release" => {
                state.borrow_mut().released.insert(text(&args[0]).into());
                Value::Null
            }
            "restart" => {
                state.borrow_mut().runs.clear();
                exposure = ToolExposure::new(Host(state.clone()));
                Value::Null
            }
            "areas" => exposure.areas(),
            "list" => exposure.list(text(&args[0]), text(&args[1]), text(&args[2])),
            "call" => exposure.call(text(&args[0]), args[1].clone(), Some(0)),
            "job" => exposure.job(text(&args[0])).unwrap_or(Value::Null),
            "cancel" => exposure.cancel(text(&args[0])).unwrap_or(Value::Null),
            "decide" => exposure.decide(text(&args[0]), args[1] == Value::Bool(true), args[2].as_f64()).unwrap_or(Value::Null),
            "ask" => exposure.ask_owner(tool("settings_change", "write", ""), Value::Obj(vec![("prompt".into(), args[0].clone())]), "הגדרות").unwrap_or(Value::Null),
            "withdraw" => {
                exposure.withdraw("settings_change");
                Value::Null
            }
            "status" => exposure.status(),
            _ => panic!("unknown operation {op}"),
        };
        assert_eq!(output.write(), row.get("output").unwrap().write(), "fixture line {} ({op})", i + 1);
    }
    assert!(!FIXTURE.is_empty());
}
