//! Replays the fixtures `test-reader-identity.ts` writes from the TypeScript class: every step's result, the state file
//! after it, and what the reader told its host.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use kesher_base::json::Value;
use kesher_core::gemini_reader_files::FilesStore;
use kesher_core::gemini_reader_refill::RefillStore;
use kesher_core::gemini_reader_repair::RepairStore;
use kesher_core::gemini_reader_state::{GeminiReader, ReaderStore};
use kesher_core::research_tasks::PlanItem;

/// The zone of the TypeScript run: UTC+3.
pub const OFFSET_MINUTES: f64 = 180.0;
const STATE: &str = "/R/data/reader.json";

pub type Calls = Rc<RefCell<Vec<Value>>>;
type Files = Rc<RefCell<BTreeMap<String, String>>>;

pub fn call(parts: Vec<Value>) -> Value {
    Value::Arr(parts)
}

fn key(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

pub struct Fake {
    now: f64,
    files: Files,
    calls: Calls,
}

impl ReaderStore for Fake {
    fn now(&self) -> f64 {
        self.now
    }
    fn read(&self, path: &Path) -> Option<String> {
        self.files.borrow().get(&key(path)).cloned()
    }
    fn is_dir(&self, path: &Path) -> bool {
        let under = format!("{}/", key(path));
        self.files.borrow().keys().any(|k| k.starts_with(&under))
    }
    fn write(&mut self, path: &Path, text: &str) -> Result<(), String> {
        self.files.borrow_mut().insert(key(path), text.to_owned());
        Ok(())
    }
    fn pane(&self) -> bool {
        true
    }
    fn agents_changed(&mut self) {
        self.calls.borrow_mut().push(call(vec![Value::text("changed")]));
    }
}

impl RepairStore for Fake {
    fn list(&self, dir: &Path) -> Vec<String> {
        let under = format!("{}/", key(dir));
        self.files.borrow().keys().filter_map(|k| k.strip_prefix(&under)).filter(|n| !n.contains('/')).map(str::to_owned).collect()
    }
    fn remove(&mut self, _: &Path) {}
}

impl FilesStore for Fake {
    fn exists(&self, path: &Path) -> bool {
        self.files.borrow().contains_key(&key(path))
    }
    fn has_queue(&self) -> bool {
        false
    }
    fn inbox_titles(&mut self) -> Vec<String> {
        Vec::new()
    }
    fn queue(&mut self, _: &[PlanItem], _: Option<&str>, _: Option<&str>) -> Result<Vec<String>, String> {
        Ok(Vec::new())
    }
}

impl RefillStore for Fake {
    fn offset_minutes(&self, _: f64) -> f64 {
        OFFSET_MINUTES
    }
}

/// An error as the TypeScript runner records it.
pub fn error(e: String) -> Value {
    Value::Obj(vec![("error".to_owned(), Value::text(e))])
}

pub fn or_error(result: Result<Value, String>) -> Value {
    result.unwrap_or_else(error)
}

pub fn done(result: Result<(), String>) -> Value {
    result.map_or_else(error, |()| Value::Null)
}

/// `assert_eq!` on long texts: shows them from just before the first difference.
fn same(got: &str, want: &str, what: &str) {
    if got != want {
        let at = got.chars().zip(want.chars()).take_while(|(a, b)| a == b).count().saturating_sub(80);
        let part = |t: &str| t.chars().skip(at).take(250).collect::<String>();
        panic!("{what} differs at {at}\n  got {}\n want {}", part(got), part(want));
    }
}

/// Runs every case of a fixture; `op` runs one step. Returns how many steps ran.
pub fn replay(fixture: &str, mut op: impl FnMut(&mut GeminiReader<Fake>, &Value, &Calls, &str, &[Value]) -> Value) -> usize {
    let mut count = 0;
    for line in fixture.lines().filter(|l| !l.is_empty()) {
        let case = Value::parse(line).expect("a case");
        let name = case.get("name").and_then(Value::as_str).expect("name");
        let Some(Value::Obj(given)) = case.get("files") else { panic!("{name}: files") };
        let files: Files = Rc::new(RefCell::new(given.iter().map(|(k, v)| (k.clone(), v.as_str().expect("text").to_owned())).collect()));
        let calls: Calls = Calls::default();
        let now = case.get("now").and_then(Value::as_f64).unwrap_or(1000.0);
        let mut reader = GeminiReader::new(Fake { now, files: files.clone(), calls: calls.clone() }, PathBuf::from(STATE), PathBuf::from("/R/data"));
        reader.view();
        let (Some(Value::Arr(steps)), Some(Value::Arr(seen))) = (case.get("steps"), case.get("seen")) else { panic!("{name}: steps") };
        assert_eq!(steps.len(), seen.len(), "{name}");
        for (i, (step, want)) in steps.iter().zip(seen).enumerate() {
            let (Value::Arr(step), Value::Arr(want)) = (step, want) else { panic!("{name}: a step") };
            calls.borrow_mut().clear();
            let result = op(&mut reader, &case, &calls, step[0].as_str().expect("op"), &step[1..]);
            same(&result.write(), want[0].as_str().expect("result"), &format!("{name} step {i} result"));
            same(files.borrow().get(STATE).map_or("", String::as_str), want[1].as_str().expect("file"), &format!("{name} step {i} file"));
            same(&Value::Arr(calls.borrow().clone()).write(), want[2].as_str().expect("calls"), &format!("{name} step {i} calls"));
            count += 1;
        }
    }
    count
}
