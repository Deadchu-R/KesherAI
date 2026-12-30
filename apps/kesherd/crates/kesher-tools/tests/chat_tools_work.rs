use std::cell::RefCell;

use kesher_base::{js, json::Value};
use kesher_tools::chat_tools_work::{
    learn_tools, split_tools, Device, DeviceModel, Skill, SkillStore, SplitBackend, SplitPart, SplitResult, SplitWorker,
};

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/chat_tools_work.jsonl");

fn obj<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn arr(value: &Value) -> &[Value] {
    let Value::Arr(values) = value else { panic!("expected an array") };
    values
}

fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or_else(|| panic!("missing {key}"))
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    field(value, key).as_str().expect("string field")
}

fn answer(result: Result<String, String>, success: &str) -> Value {
    match result {
        Ok(value) => obj([(success, Value::text(value))]),
        Err(error) => obj([("error", Value::text(error))]),
    }
}

struct Fake {
    devices: Vec<Value>,
    calls: RefCell<Vec<Value>>,
}

impl Fake {
    fn new(devices: Vec<Value>) -> Self {
        Self { devices, calls: RefCell::new(Vec::new()) }
    }

    fn call(&self, fields: &[&str]) {
        self.calls.borrow_mut().push(Value::Arr(fields.iter().map(|s| Value::text(*s)).collect()));
    }

    fn device(&self, id: &str) -> Option<&Value> {
        self.devices.iter().find(|device| text(device, "id") == id)
    }
}

impl SkillStore for Fake {
    fn save(&self, skill: &Skill) -> Result<String, String> {
        self.calls.borrow_mut().push(obj([
            ("name", Value::text(&skill.name)),
            ("description", Value::text(&skill.description)),
            ("body", Value::text(&skill.body)),
        ]));
        if skill.name == "invalid" {
            return Err("invalid name".into());
        }
        Ok("skills/חדש".into())
    }
}

impl SplitBackend for Fake {
    fn devices(&self) -> Vec<Device> {
        self.devices.iter().map(|device| Device {
            id: text(device, "id").into(),
            name: text(device, "name").into(),
            base_url: device.get("baseUrl").and_then(Value::as_str).map(str::to_owned),
            api_key: None,
        }).collect()
    }

    fn permitted(&self, id: &str) -> bool {
        self.call(&["permitted", id]);
        id != "device-denied"
    }

    fn current_model(&self, conversation_id: &str) -> Option<String> {
        self.call(&["summary", conversation_id]);
        Some("chosen".into())
    }

    fn resolves(&self, model_id: &str) -> bool {
        self.call(&["resolve", model_id]);
        self.device(model_id.split('/').next().unwrap()).is_some()
    }

    fn away(&self, id: &str) -> bool {
        self.call(&["away", id]);
        self.device(id).unwrap().get("away") == Some(&Value::Bool(true))
    }

    fn models(&self, id: &str, timeout_ms: u64, cancelled: &dyn Fn() -> bool) -> Result<Vec<DeviceModel>, String> {
        self.call(&["models", id]);
        assert_eq!(timeout_ms, 8000);
        assert!(!cancelled());
        let device = self.device(id).unwrap();
        if let Some(error) = device.get("error").and_then(Value::as_str) {
            return Err(error.into());
        }
        Ok(device.get("models").map_or(&[][..], arr).iter().map(|model| DeviceModel {
            id: text(model, "id").into(),
            provider_model_id: text(model, "providerModelId").into(),
            category: text(model, "category").into(),
        }).collect())
    }

    fn guard(&self, url: &str, authorization: Option<&str>, timeout_ms: u64, cancelled: &dyn Fn() -> bool) -> Option<Value> {
        assert_eq!(timeout_ms, 4000);
        assert!(!cancelled());
        assert_eq!(authorization, None);
        self.calls.borrow_mut().push(Value::Arr(vec![Value::text("guard"), Value::text(url), obj([])]));
        Some(obj([("paused", Value::Bool(url.contains("paused")))]))
    }

    fn pick_for_hardware(&self, models: &[&str], load: Option<&Value>, preferred: Option<&str>) -> Result<String, Option<String>> {
        assert_eq!(preferred, Some("chosen"));
        match load.and_then(|value| value.get("paused")) {
            Some(Value::Bool(true)) => {
                assert_eq!(models, ["one", "two", "three", "four", "five"]);
                Err(Some("its owner paused local work".into()))
            }
            Some(Value::Bool(false)) => {
                assert_eq!(models, ["first", "chosen", "ttſ"]);
                Ok("chosen".into())
            }
            _ => {
                assert!(models.is_empty());
                Err(None)
            }
        }
    }

    fn run_split(
        &self,
        parts: &[SplitPart],
        workers: &[SplitWorker],
        context: &str,
        cancelled: &dyn Fn() -> bool,
        on_step: &mut dyn FnMut(&str),
    ) -> Result<Vec<SplitResult>, String> {
        assert!(!cancelled());
        let [worker] = workers else { panic!("the fixture uses one ready worker per run") };
        let (provider, model) = worker.model_id.split_once('/').expect("provider/model");
        let computer = &worker.name;
        Ok(parts.iter().map(|part| {
            let title = &part.title;
            on_step(&format!("▶ {title} → {computer} ({model})"));
            assert!(self.resolves(&worker.model_id));
            self.call(&["turn", provider]);
            let prefix = if context.is_empty() { String::new() } else { format!("Shared context:\n{context}\n\n") };
            let prompt = format!("{prefix}Your part: {title}\n{}", part.task);
            let ok = part.task != "fail";
            let text = if ok { format!("תשובה {}", js::len(&prompt)) } else { "שגיאה".into() };
            let status = if ok { "✓" } else { "✗" };
            let error = if ok { String::new() } else { format!(": {text}") };
            on_step(&format!("{status} {title} — {computer}, 0 s{error}"));
            SplitResult { title: title.clone(), computer: computer.clone(), ok, text, ms: 0.0 }
        }).collect())
    }
}

fn learn(case: &Value) -> (Value, Value, Value) {
    let fake = Fake::new(Vec::new());
    let enabled = field(case, "enabled") == &Value::Bool(true);
    let tool = learn_tools(enabled.then_some(&fake));
    let mut tools = Vec::new();
    let result = tool.map_or(Value::Null, |tool| {
        tools.push(tool.metadata());
        let input = field(case, "input");
        if text(case, "label") == "UTF-16 body limit" {
            let input = obj([("instructions", Value::text("😀".repeat(10_001)))]);
            return obj([("run", answer(tool.run(&input), "output"))]);
        }
        obj([("preview", Value::text(tool.preview(input))), ("run", answer(tool.run(input), "output"))])
    });
    (Value::Arr(tools), result, Value::Arr(fake.calls.into_inner()))
}

fn limits_input() -> Value {
    let mut parts = vec![obj([("title", Value::text("ת".repeat(121))), ("task", Value::text("😀".repeat(4001)))])];
    parts.extend((0..24).map(|_| obj([("task", Value::text("א"))])));
    obj([("parts", Value::Arr(parts)), ("context", Value::text("ה".repeat(6001)))])
}

fn split(case: &Value) -> (Value, Value, Value) {
    let fake = Fake::new(arr(field(case, "devices")).to_vec());
    let local = || {
        fake.call(&["default"]);
        field(case, "local").as_str().map(str::to_owned)
    };
    let mut notes = vec!["existing".into()];
    let mut tools = Vec::new();
    let mut progress = Vec::new();
    let tool = split_tools(&fake, &local, &mut notes, Some("chat".into()));
    let result = tool.map_or(Value::Null, |tool| {
        tools.push(tool.metadata());
        let mut run = |input: &Value| answer(tool.run(input, &|| false, &mut |line| progress.push(Value::text(line))), "output");
        let input = field(case, "input");
        if field(case, "limits") == &Value::Bool(true) {
            return obj([("run", run(&limits_input()))]);
        }
        let preview = match tool.preview(input) {
            Ok(preview) => Value::text(preview),
            Err(error) => obj([("error", Value::text(error))]),
        };
        obj([("preview", preview), ("run", run(input))])
    });
    check(case, "notes", Value::Arr(notes.into_iter().map(Value::text).collect()));
    check(case, "progress", Value::Arr(progress));
    (Value::Arr(tools), result, Value::Arr(fake.calls.into_inner()))
}

fn check(case: &Value, key: &str, actual: Value) {
    assert_eq!(actual.write(), field(case, key).write(), "{}: {key}", text(case, "label"));
}

#[test]
fn matches_typescript_chat_work_tools() {
    for line in FIXTURE.lines() {
        let case = Value::parse(line).expect("golden case");
        let (tools, result, calls) = match text(&case, "kind") {
            "learn" => learn(&case),
            "split" => split(&case),
            other => panic!("unknown case {other}"),
        };
        check(&case, "tools", tools);
        check(&case, "result", result);
        check(&case, "calls", calls);
    }
}
