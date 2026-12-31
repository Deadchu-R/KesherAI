use kesher_base::json::Value;
use kesher_core::phone_model_use::{
    ask_phone_use, phone_model_use_tools, phone_use_report, phone_use_text, read_phone_use,
    PhoneModelUse, PhoneUseIo, PHONE_USE_WAIT_MS,
};
use std::{
    io,
    path::{Path, PathBuf},
    sync::{atomic::{AtomicUsize, Ordering}, Mutex},
    thread,
};

struct FakeIo {
    root: PathBuf,
    data: Mutex<Option<String>>,
    turn: Mutex<()>,
    ids: AtomicUsize,
    now: f64,
}

impl FakeIo {
    fn new(initial: Option<&str>) -> Self {
        Self {
            root: PathBuf::from("phone-model-use-test"),
            data: Mutex::new(initial.map(str::to_owned)),
            turn: Mutex::new(()),
            ids: AtomicUsize::new(0),
            now: 0.0,
        }
    }

    fn check_path(&self, path: &Path) {
        assert_eq!(path, self.root.join("phone-model-use.json"));
    }
}

impl PhoneUseIo for FakeIo {
    fn read(&self, path: &Path) -> io::Result<String> {
        self.check_path(path);
        self.data.lock().unwrap().clone().ok_or(io::ErrorKind::NotFound.into())
    }

    fn write_atomic(&self, path: &Path, text: &str) -> io::Result<()> {
        self.check_path(path);
        *self.data.lock().unwrap() = Some(text.into());
        Ok(())
    }

    fn random_uuid(&self) -> String {
        let index = self.ids.fetch_add(1, Ordering::Relaxed);
        format!("{index:08x}-abcd-4000-8000-000000000000")
    }

    fn now_ms(&self) -> f64 {
        self.now
    }

    fn in_turn<T>(&self, root: &Path, change: impl FnOnce(&Self) -> io::Result<T>) -> io::Result<T> {
        assert_eq!(root, self.root);
        let _turn = self.turn.lock().unwrap();
        change(self)
    }
}

fn obj<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Obj(members.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap()
}

fn setting(step: &Value) -> PhoneModelUse {
    match field(step, "use").as_str().unwrap() {
        "off" => PhoneModelUse::Off,
        "offline" => PhoneModelUse::Offline,
        "always" => PhoneModelUse::Always,
        other => panic!("unknown setting: {other}"),
    }
}

fn race(io: &FakeIo, now: f64) -> io::Result<()> {
    let root = &io.root;
    let body = obj([("use", Value::text("offline"))]);
    // Establish the first member's order, then overlap the remaining mutations.
    ask_phone_use(io, root, PhoneModelUse::Always, now)?;
    for index in 0..20 {
        let at = now + f64::from(index);
        let (setting, expected) = if index % 2 == 0 {
            (PhoneModelUse::Always, "always")
        } else {
            (PhoneModelUse::Off, "off")
        };
        thread::scope(|scope| {
            if index > 0 {
                scope.spawn(move || ask_phone_use(io, root, setting, at).unwrap());
            }
            scope.spawn(|| phone_use_report(io, root, &body, at).unwrap());
            scope.spawn(|| phone_use_report(io, root, &body, at).unwrap());
        });
        let state = read_phone_use(io, root);
        let wanted = field(&state, "wanted");
        assert_eq!(field(wanted, "at").as_f64(), Some(at));
        assert_eq!(field(wanted, "use").as_str(), Some(expected));
        assert_eq!(field(field(&state, "report"), "at").as_f64(), Some(at));
    }
    Ok(())
}

fn run(io: &FakeIo, step: &Value) -> io::Result<Value> {
    let root = &io.root;
    let now = io.now;
    match field(step, "op").as_str().unwrap() {
        "wait" => Ok(Value::Num(PHONE_USE_WAIT_MS.to_string())),
        "read" => Ok(read_phone_use(io, root)),
        "ask" => {
            ask_phone_use(io, root, setting(step), now)?;
            Ok(Value::Null)
        }
        "report" => {
            let mut body = field(step, "body").clone();
            if step.get("ack") == Some(&Value::Bool(true)) {
                let state = read_phone_use(io, root);
                let id = field(field(&state, "wanted"), "id").clone();
                let Value::Obj(members) = &mut body else { panic!("ack body") };
                members.push(("seen".into(), id));
            }
            Ok(phone_use_report(io, root, &body, now)?.unwrap_or(Value::Null))
        }
        "text" => phone_use_text(&read_phone_use(io, root), now).map(Value::text),
        "tools" => Ok(Value::Arr(phone_model_use_tools(root).into_iter().map(|tool| {
            obj([("risk", Value::text(tool.risk)), ("spec", tool.spec)])
        }).collect())),
        "tool" => {
            let index = field(step, "index").as_f64().unwrap() as usize;
            phone_model_use_tools(root)[index].run(io, field(step, "input"))
        }
        "race" => {
            race(io, now)?;
            Ok(Value::Null)
        }
        other => panic!("unknown step: {other}"),
    }
}

#[test]
fn matches_typescript_phone_model_use() {
    let fixture = include_str!("fixtures/phone_model_use.jsonl");
    assert!(!fixture.is_empty());
    for line in fixture.lines() {
        let case = Value::parse(line).expect("golden JSON");
        assert_eq!(case.write(), line, "fixture round trip");
        let mut io = FakeIo::new(case.get("initial").and_then(Value::as_str));
        let Value::Arr(steps) = field(&case, "steps") else { panic!("steps") };
        let Value::Arr(outputs) = field(&case, "outputs") else { panic!("outputs") };
        assert_eq!(steps.len(), outputs.len());
        for (index, (step, expected)) in steps.iter().zip(outputs).enumerate() {
            if let Some(now) = step.get("now").and_then(Value::as_f64) {
                io.now = now;
            }
            let result = run(&io, step).unwrap_or_else(|error| {
                obj([("error", Value::text(error.to_string()))])
            });
            let actual = obj([("result", result), ("state", read_phone_use(&io, &io.root))]);
            assert_eq!(actual.write(), expected.write(), "{} step {index}", field(&case, "name").write());
        }
    }
}
