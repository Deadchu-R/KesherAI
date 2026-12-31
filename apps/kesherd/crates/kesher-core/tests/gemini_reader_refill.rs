//! Replays the fixture `gemini-reader-refill.identity.test.ts` writes from the TypeScript class.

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

type Files = Rc<RefCell<BTreeMap<String, String>>>;
type Notes = Rc<RefCell<Vec<String>>>;

fn key(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

struct Fake {
    files: Files,
    notes: Notes,
    now: f64,
    work_list: String,
    waits: Vec<String>,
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
        180.0
    }
    fn work_list(&mut self) -> String {
        self.work_list.clone()
    }
    fn research_waits(&mut self) -> Vec<String> {
        self.waits.clone()
    }
}

#[test]
fn same_as_typescript() {
    let mut cases = 0;
    for line in include_str!("fixtures/gemini_reader_refill.jsonl").lines().filter(|l| !l.is_empty()) {
        let case = Value::parse(line).expect("a case");
        let name = case.get("name").and_then(Value::as_str).expect("name");
        let Some(Value::Obj(given)) = case.get("files") else { panic!("{name}: files") };
        let files: Files = Rc::new(RefCell::new(given.iter().map(|(k, v)| (k.clone(), v.as_str().expect("text").to_owned())).collect()));
        let notes = Notes::default();
        let strings = |v: Option<&Value>| match v {
            Some(Value::Arr(a)) => a.iter().map(|x| x.as_str().expect("text").to_owned()).collect(),
            _ => Vec::new(),
        };
        let fake = Fake {
            files: files.clone(),
            notes: notes.clone(),
            now: case.get("now").and_then(Value::as_f64).expect("now"),
            work_list: case.get("workList").and_then(Value::as_str).unwrap_or_default().to_owned(),
            waits: strings(case.get("waits")),
        };
        let state = "/R/data/reader.json";
        let mut reader = GeminiReader::new(fake, PathBuf::from(state), PathBuf::from("/R/data"));
        reader.view();
        let seen: Vec<String> = strings(case.get("seen"));
        let waiting = reader.waiting_prompts().into_iter().map(|w| Value::Arr(vec![Value::number(w.id as f64), Value::text(w.title), Value::text(w.prompt), w.category.map_or(Value::Null, Value::text)])).collect();
        assert_eq!(Value::Arr(waiting).write(), seen[0], "{name} waiting");
        let topics = reader.library_topics().into_iter().map(|t| Value::Arr(vec![Value::text(t.topic), t.done_at.map_or(Value::Null, Value::number)])).collect();
        assert_eq!(Value::Arr(topics).write(), seen[1], "{name} topics");
        assert_eq!(Value::text(reader.output_rule()).write(), seen[2], "{name} rule");
        for (i, pair) in seen[3..].chunks(2).enumerate() {
            assert_eq!(reader.refill().expect("refill").to_string(), pair[0], "{name} made {i}");
            assert_eq!(files.borrow().get(state).map(String::as_str), Some(pair[1].as_str()), "{name} state {i}");
        }
        assert_eq!(*notes.borrow(), strings(case.get("notes")), "{name} notes");
        cases += 1;
    }
    assert!(cases >= 9);
}
