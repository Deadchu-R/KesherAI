//! Replays the fixture `gemini-reader-designs.identity.test.ts` writes from the TypeScript class.

use std::cell::RefCell;
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::AtomicBool;

use kesher_base::json::Value;
use kesher_core::gate_plan::AskJson;
use kesher_core::gemini_reader_designs::DesignStore;
use kesher_core::gemini_reader_files::FilesStore;
use kesher_core::gemini_reader_refill::RefillStore;
use kesher_core::gemini_reader_repair::RepairStore;
use kesher_core::gemini_reader_save::SaveStore;
use kesher_core::gemini_reader_state::{GeminiReader, ReaderStore};
use kesher_core::research_adopt::{self, AdoptTask};
use kesher_core::research_tasks::PlanItem;

type Files = Rc<RefCell<BTreeMap<String, String>>>;
type Notes = Rc<RefCell<Vec<String>>>;

fn key(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

fn items(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(a)) => a.clone(),
        _ => Vec::new(),
    }
}

struct Fake {
    files: Files,
    notes: Notes,
    now: f64,
    tasks: Vec<AdoptTask>,
    cpu: Option<Fixed>,
}

struct Fixed(String);

impl AskJson for Fixed {
    fn ask(&self, _: &str, _: &str, _: &Value, _: bool, _: &AtomicBool) -> Result<String, String> {
        Ok(self.0.clone())
    }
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
    fn log(&mut self, line: &str) {
        self.notes.borrow_mut().push(line.to_owned());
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
        0.0
    }
}

impl SaveStore for Fake {
    fn append(&mut self, path: &Path, text: &str) -> Result<(), String> {
        self.files.borrow_mut().entry(key(path)).or_default().push_str(text);
        Ok(())
    }
    fn record(&mut self, title: &str, summary: &str, source: Option<&str>) -> Result<(), String> {
        let row = vec![Value::text(title), Value::text(summary), source.map_or(Value::Null, Value::text)];
        self.notes.borrow_mut().push(Value::Arr(row).write());
        Ok(())
    }
    fn inbox_research(&mut self) -> Option<Result<Vec<AdoptTask>, String>> {
        Some(Ok(self.tasks.clone()))
    }
    fn close_inbox_task(&mut self, id: &str, note: &str) {
        self.notes.borrow_mut().push(format!("close {id} {note}"));
    }
}

impl DesignStore for Fake {
    fn create(&mut self, path: &Path, text: &str) -> Result<bool, String> {
        let mut files = self.files.borrow_mut();
        let new = !files.contains_key(&key(path));
        if new {
            files.insert(key(path), text.to_owned());
        }
        Ok(new)
    }
    fn notify_design(&mut self, title: &str, body: &str, path: &str) {
        let row = [title, body, path].map(Value::text).to_vec();
        self.notes.borrow_mut().push(Value::Arr(row).write());
    }
    fn batch_ask(&mut self) -> Option<Box<research_adopt::AskJson<'static>>> {
        let answer = self.cpu.as_ref()?.0.clone();
        Some(Box::new(move |_: &str, _: &str, _: bool| Ok(answer.clone())))
    }
    fn plan_ask(&self) -> Option<(&dyn AskJson, bool)> {
        self.cpu.as_ref().map(|c| (c as &dyn AskJson, true))
    }
}

#[test]
fn same_as_typescript() {
    let mut cases = 0;
    for line in include_str!("fixtures/gemini_reader_designs.jsonl").lines().filter(|l| !l.is_empty()) {
        let case = Value::parse(line).expect("a case");
        let name = case.get("name").and_then(Value::as_str).expect("name");
        let Some(Value::Obj(given)) = case.get("files") else { panic!("{name}: files") };
        let files: Files = Rc::new(RefCell::new(given.iter().map(|(k, v)| (k.clone(), v.as_str().expect("text").to_owned())).collect()));
        let notes = Notes::default();
        let cpu = case.get("cpu").and_then(Value::as_str).map(|a| Fixed(a.to_owned()));
        let fake = Fake { files: files.clone(), notes: notes.clone(), now: case.get("now").and_then(Value::as_f64).expect("now"), tasks: Vec::new(), cpu };
        let mut reader = GeminiReader::new(fake, PathBuf::from("/R/data/reader.json"), PathBuf::from("/R/data"));
        reader.view();
        let mut run_reports = HashSet::new();
        let stop = AtomicBool::new(false);
        for (i, (step, want)) in items(case.get("steps")).iter().zip(items(case.get("seen"))).enumerate() {
            let step = items(Some(step));
            let arg = |n: usize| step.get(n).and_then(Value::as_str).unwrap_or_default();
            let number = |v: &Value| v.as_f64().expect("number") as u64;
            let result = match arg(0) {
                "design" => Value::number(reader.save_design(arg(1), arg(2)).expect("design") as f64),
                "done" => {
                    reader.mark_agent_done(arg(1), number(&step[2]), arg(3));
                    Value::Null
                }
                "batch" => {
                    let ids: Vec<u64> = items(step.get(1)).iter().map(number).collect();
                    let batch = reader.save_batch(&ids, arg(2), &stop, &mut run_reports).expect("batch");
                    Value::Obj(vec![("made".to_owned(), Value::Arr(batch.made.into_iter().map(Value::text).collect())), ("later".to_owned(), Value::Bool(batch.later))])
                }
                _ => reader.save_plan(arg(1), arg(2), &stop).expect("plan").map_or(Value::Null, Value::text),
            };
            reader.configure(&Value::Obj(Vec::new())).expect("kept");
            let after = Value::Obj(files.borrow().iter().map(|(k, v)| (k.clone(), Value::text(v.clone()))).collect());
            let got = Value::Arr(vec![result, after]).write();
            assert_eq!(got, want.as_str().expect("seen"), "{name} step {i}");
        }
        let want: Vec<String> = items(case.get("notes")).iter().map(|v| v.as_str().expect("note").to_owned()).collect();
        assert_eq!(*notes.borrow(), want, "{name} notes");
        cases += 1;
    }
    assert!(cases >= 8);
}
