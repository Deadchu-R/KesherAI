//! Replays the fixture `gemini-reader-save.identity.test.ts` writes from the TypeScript class.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::AtomicBool;

use kesher_base::json::Value;
use kesher_core::gemini_reader_6::Submission;
use kesher_core::gemini_reader_files::FilesStore;
use kesher_core::gemini_reader_refill::RefillStore;
use kesher_core::gemini_reader_repair::RepairStore;
use kesher_core::gemini_reader_save::{SaveStore, Sent};
use kesher_core::gemini_reader_state::{GeminiReader, ReaderStore};
use kesher_core::research_adopt::AdoptTask;
use kesher_core::research_tasks::PlanItem;

type Files = Rc<RefCell<BTreeMap<String, String>>>;
type Notes = Rc<RefCell<Vec<String>>>;

fn key(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

fn text(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or_default().to_owned()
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

fn sent(v: &Value) -> Sent {
    Sent {
        title: text(v, "title"),
        research_id: v.get("research_id").and_then(Value::as_str).map(str::to_owned),
        body: Submission {
            report_markdown: text(v, "report_markdown"),
            sources: items(v.get("sources")).iter().map(|s| (text(s, "title"), text(s, "url"))).collect(),
            tasks: items(v.get("tasks")).iter().map(|t| (text(t, "size"), text(t, "task"), Some(text(t, "done_check")))).collect(),
            language_and_weight: None,
        },
    }
}

#[test]
fn same_as_typescript() {
    let mut cases = 0;
    for line in include_str!("fixtures/gemini_reader_save.jsonl").lines().filter(|l| !l.is_empty()) {
        let case = Value::parse(line).expect("a case");
        let name = case.get("name").and_then(Value::as_str).expect("name");
        let Some(Value::Obj(given)) = case.get("files") else { panic!("{name}: files") };
        let files: Files = Rc::new(RefCell::new(given.iter().map(|(k, v)| (k.clone(), v.as_str().expect("text").to_owned())).collect()));
        let notes = Notes::default();
        let tasks = items(case.get("tasks"))
            .iter()
            .map(|t| AdoptTask { id: text(t, "id"), title: text(t, "title"), kind: Some(text(t, "kind")), executor: t.get("executor").and_then(Value::as_str).map(str::to_owned), status: text(t, "status") })
            .collect();
        let fake = Fake { files: files.clone(), notes: notes.clone(), now: case.get("now").and_then(Value::as_f64).expect("now"), tasks };
        let mut reader = GeminiReader::new(fake, PathBuf::from("/R/data/reader.json"), PathBuf::from("/R/data"));
        reader.view();
        for (i, (step, want)) in items(case.get("steps")).iter().zip(items(case.get("seen"))).enumerate() {
            let step = items(Some(step));
            let arg = |n: usize| step.get(n).and_then(Value::as_str).unwrap_or_default();
            let result = match arg(0) {
                "save" => {
                    let title = reader.save_research(arg(1), arg(2), &AtomicBool::new(false), step.len() > 3).expect("save");
                    reader.configure(&Value::Obj(Vec::new())).expect("kept");
                    Value::text(title)
                }
                "sent" => reader.submitted(&sent(&step[1])).expect("sent"),
                _ => {
                    reader.adopt_inbox_tasks();
                    Value::Null
                }
            };
            let after = Value::Obj(files.borrow().iter().map(|(k, v)| (k.clone(), Value::text(v.clone()))).collect());
            let got = Value::Arr(vec![result, after]).write();
            assert_eq!(got, want.as_str().expect("seen"), "{name} step {i}");
        }
        let want: Vec<String> = items(case.get("notes")).iter().map(|v| v.as_str().expect("note").to_owned()).collect();
        assert_eq!(*notes.borrow(), want, "{name} notes");
        cases += 1;
    }
    assert!(cases >= 4);
}
