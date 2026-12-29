use kesher_base::json::Value;
use kesher_core::cooldown_handoff::{
    clock, cooling_down, handoff_goal, is_claude_model, local_date, on_claude_error, report_claude_error,
    step_handoff, with_cooldown, CooldownHandoff, HandoffDeps, HandoffInput, SelfWork, EMPTY_HANDOFF,
};
use std::sync::{Arc, Mutex};

fn object<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn get<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    get(value, key).as_str().unwrap_or_default()
}

fn number(value: &Value) -> f64 {
    value.as_f64().unwrap_or(f64::NAN)
}

fn array(value: &Value) -> &[Value] {
    match value {
        Value::Arr(rows) => rows,
        _ => panic!("expected array: {value:?}"),
    }
}

fn replace(value: &mut Value, key: &str, new: Value) {
    let Value::Obj(fields) = value else { panic!("expected object") };
    fields.iter_mut().find(|(name, _)| name == key).unwrap().1 = new;
}

type Callback = Arc<dyn Fn() + Send + Sync>;

struct Data {
    now: f64,
    raw: Option<String>,
    settings: Value,
    board: Vec<Value>,
    inbox: Vec<Value>,
    fail: Option<String>,
    run: Value,
    effects: Vec<Value>,
    timer: Option<(u64, Callback)>,
}

#[derive(Clone)]
struct Fake(Arc<Mutex<Data>>);

impl Fake {
    fn new(now: f64, scenario: &Value) -> Self {
        Self(Arc::new(Mutex::new(Data {
            now,
            raw: get(scenario, "raw").as_str().map(str::to_owned),
            settings: get(scenario, "settings").clone(),
            board: array(get(scenario, "board")).to_vec(),
            inbox: array(get(scenario, "inbox")).to_vec(),
            fail: get(scenario, "fail").as_str().map(str::to_owned),
            run: object([("running", Value::Bool(false))]),
            effects: vec![],
            timer: None,
        })))
    }
}

impl HandoffDeps for Fake {
    fn now(&self) -> f64 {
        self.0.lock().unwrap().now
    }

    fn offset_minutes(&self, _: f64) -> i32 {
        0
    }

    fn settings(&self) -> Value {
        self.0.lock().unwrap().settings.clone()
    }

    fn read_state(&mut self) -> Result<String, String> {
        self.0.lock().unwrap().raw.clone().ok_or_else(|| "missing state".into())
    }

    fn save_state(&mut self, json: &str) -> Result<(), String> {
        self.0.lock().unwrap().raw = Some(json.into());
        Ok(())
    }

    fn board(&mut self) -> Result<Vec<Value>, String> {
        Ok(self.0.lock().unwrap().board.clone())
    }

    fn inbox(&mut self) -> Result<Vec<Value>, String> {
        Ok(self.0.lock().unwrap().inbox.clone())
    }

    fn self_work(&mut self) -> Result<Value, String> {
        Ok(self.0.lock().unwrap().run.clone())
    }

    fn start_self_work(&mut self, options: &Value) -> Result<(), String> {
        let mut data = self.0.lock().unwrap();
        data.effects.push(Value::Arr(vec![Value::text("start"), options.clone()]));
        if let Some(error) = &data.fail {
            return Err(error.clone());
        }
        data.run = object([("running", Value::Bool(true)), ("goal", get(options, "goal").clone())]);
        Ok(())
    }

    fn stop_self_work(&mut self) -> Result<(), String> {
        let mut data = self.0.lock().unwrap();
        data.effects.push(Value::Arr(vec![Value::text("stop")]));
        replace(&mut data.run, "running", Value::Bool(false));
        Ok(())
    }

    fn mark(&mut self, task: &Value, to_local: bool) -> Result<(), String> {
        self.0.lock().unwrap().effects.push(Value::Arr(vec![Value::text("mark"), task.clone(), Value::Bool(to_local)]));
        Ok(())
    }

    fn notify(&mut self, title: &str, body: &str) -> Result<(), String> {
        self.0.lock().unwrap().effects.push(Value::Arr(vec![Value::text("notify"), Value::text(title), Value::text(body)]));
        Ok(())
    }

    fn set_interval(&mut self, ms: u64, tick: Box<dyn Fn() + Send + Sync>) {
        assert!(self.0.lock().unwrap().timer.replace((ms, Arc::from(tick))).is_none());
    }

    fn clear_interval(&mut self) {
        assert!(self.0.lock().unwrap().timer.take().is_some());
    }
}

fn run_scenario(now: f64, scenario: &Value) -> Value {
    let fake = Fake::new(now, scenario);
    let mut runner = CooldownHandoff::new(fake.clone());
    let mut results = Vec::new();
    for step in array(get(scenario, "script")) {
        let step = array(step);
        match step[0].as_str().unwrap() {
            "tick" => results.push(Value::Arr(runner.tick().unwrap())),
            "restart" => runner = CooldownHandoff::new(fake.clone()),
            "view" => results.push(runner.view()),
            "clear" => runner.clear().unwrap(),
            "file" => results.push(Value::text(fake.0.lock().unwrap().raw.as_ref().unwrap())),
            "now" => fake.0.lock().unwrap().now = number(&step[1]),
            "status" => replace(&mut fake.0.lock().unwrap().board[number(&step[1]) as usize], "status", step[2].clone()),
            "set" => runner.set(number(&step[1]), step[2].as_str().unwrap(), step.get(3).and_then(Value::as_str)).unwrap(),
            "error" => results.push(Value::Bool(runner.note_error(step[1].as_str(), step[2].as_str().unwrap()).unwrap())),
            other => panic!("unknown scenario command: {other}"),
        }
    }
    let effects = std::mem::take(&mut fake.0.lock().unwrap().effects);
    object([("results", Value::Arr(results)), ("effects", Value::Arr(effects))])
}

fn listener_case(reports: &[Value], repeat: usize) -> Value {
    let received = Arc::new(Mutex::new(Vec::new()));
    let listener = |name: &'static str| {
        let received = received.clone();
        Arc::new(move |model: Option<&str>, message: &str| {
            received.lock().unwrap().push(Value::Arr(vec![Value::text(name), model.map_or(Value::Null, Value::text), Value::text(message)]));
        })
    };
    let report = |row: &Value| {
        let row = array(row);
        report_claude_error(row[0].as_str(), row[1].as_str().unwrap());
    };
    on_claude_error(Some(listener("first")));
    reports.iter().for_each(report);
    on_claude_error(Some(listener("second")));
    report(&reports[repeat]);
    on_claude_error(None);
    report(&reports[repeat]);
    let received = std::mem::take(&mut *received.lock().unwrap());
    Value::Arr(received)
}

#[test]
fn matches_typescript_jsonl() {
    for (index, line) in include_str!("fixtures/cooldown_handoff.jsonl").lines().enumerate() {
        let row = Value::parse(line).unwrap();
        assert_eq!(row.write(), line);
        let args = array(get(&row, "args"));
        let actual = match text(&row, "op") {
            "empty" => EMPTY_HANDOFF.clone(),
            "time" => Value::Arr(vec![Value::text(local_date(number(&args[0]), 0)), Value::text(clock(number(&args[0]), 0))]),
            "cooling" => Value::Bool(cooling_down(&args[0], number(&args[1]))),
            "with" => with_cooldown(&args[0], &args[1], number(&args[2])),
            "step" => {
                let input = &args[1];
                let result = step_handoff(&args[0], HandoffInput {
                    now: number(get(input, "now")),
                    enabled: get(input, "enabled") == &Value::Bool(true),
                    cap: number(get(input, "cap")),
                    batch: number(get(input, "batch")),
                    candidates: array(get(input, "candidates")),
                    board_status: get(input, "boardStatus"),
                    self_work: match text(input, "selfWork") {
                        "ours" => SelfWork::Ours,
                        "other" => SelfWork::Other,
                        _ => SelfWork::Idle,
                    },
                }, |_| 0);
                object([("state", result.state), ("actions", Value::Arr(result.actions))])
            }
            "goal" => Value::text(handoff_goal(array(&args[0]), number(&args[1]), 0)),
            "model" => Value::Bool(is_claude_model(args[0].as_str())),
            "listener" => listener_case(array(&args[0]), number(&args[1]) as usize),
            "runner" => run_scenario(number(&args[0]), &args[1]),
            other => panic!("unknown fixture operation: {other}"),
        };
        assert_eq!(actual.write(), get(&row, "want").write(), "fixture line {} ({})", index + 1, text(&row, "op"));
    }
}

#[test]
fn runs_immediately_then_each_minute_until_closed() {
    let scenario = Value::parse(r#"{
        "raw":"{\"cooldown\":{\"until\":60000,\"since\":0,\"source\":\"manual\"}}",
        "settings":{"enabled":true,"repo":"demo","check":"","dailyCap":1,"batch":1},
        "board":[{"id":"t1","title":"One","status":"open","localOk":true}],"inbox":[]
    }"#).unwrap();
    let fake = Fake::new(0.0, &scenario);
    let runner = CooldownHandoff::new(fake.clone());
    runner.start();
    runner.start();
    assert_eq!(text(&runner.view(), "phase"), "working");
    let callback = {
        let mut data = fake.0.lock().unwrap();
        data.now = 60_000.0;
        let (interval, callback) = data.timer.as_ref().unwrap();
        assert_eq!(*interval, 60_000);
        callback.clone()
    };
    callback();
    assert_eq!(text(&runner.view(), "phase"), "idle");
    runner.close();
    runner.close();
    assert!(fake.0.lock().unwrap().timer.is_none());
}

#[test]
fn formats_each_instant_in_its_local_offset() {
    assert_eq!(local_date(0.0, -60), "1969-12-31");
    assert_eq!(clock(0.0, -60), "23:00");
    assert_eq!(local_date(-1.0, 330), "1970-01-01");
    assert_eq!(clock(-1.0, 330), "05:29");
}
