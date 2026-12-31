//! Replays the fixture `gemini-reader-files.identity.test.ts` writes from the TypeScript class.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use kesher_base::json::Value;
use kesher_core::gemini_reader_files::FilesStore;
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
    queue: bool,
    next: u32,
}

impl ReaderStore for Fake {
    fn now(&self) -> f64 {
        1000.0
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
    fn remove(&mut self, path: &Path) {
        self.files.borrow_mut().remove(&key(path));
    }
}

impl FilesStore for Fake {
    fn exists(&self, path: &Path) -> bool {
        self.files.borrow().contains_key(&key(path)) || self.is_dir(path)
    }
    fn has_queue(&self) -> bool {
        self.queue
    }
    fn inbox_titles(&mut self) -> Vec<String> {
        vec!["build the export of every chat".to_owned()]
    }
    fn queue(&mut self, items: &[PlanItem], source: Option<&str>, category: Option<&str>) -> Result<Vec<String>, String> {
        let text = |t: &Option<&str>| t.map_or(Value::Null, Value::text);
        let rows = items.iter().map(|i| Value::Arr([i.title.as_str(), &i.goal, &i.check, &i.size, i.kind, i.executor].map(Value::text).to_vec())).collect();
        self.notes.borrow_mut().push(Value::Arr(vec![text(&source), text(&category), Value::Arr(rows)]).write());
        Ok(items
            .iter()
            .map(|_| {
                self.next += 1;
                format!("t{}", self.next)
            })
            .collect())
    }
}

#[test]
fn same_as_typescript() {
    let mut cases = 0;
    for line in include_str!("fixtures/gemini_reader_files.jsonl").lines().filter(|l| !l.is_empty()) {
        let case = Value::parse(line).expect("a case");
        let name = case.get("name").and_then(Value::as_str).expect("name");
        let Some(Value::Obj(given)) = case.get("files") else { panic!("{name}: files") };
        let files: Files = Rc::new(RefCell::new(given.iter().map(|(k, v)| (k.clone(), v.as_str().expect("text").to_owned())).collect()));
        let notes = Notes::default();
        let fake = Fake { files: files.clone(), notes: notes.clone(), queue: case.get("queue") == Some(&Value::Bool(true)), next: 0 };
        let mut reader = GeminiReader::new(fake, PathBuf::from("/R/data/reader.json"), PathBuf::from("/R/data"));
        reader.view();
        let (Some(Value::Arr(steps)), Some(Value::Arr(seen))) = (case.get("steps"), case.get("seen")) else { panic!("{name}: steps") };
        for (i, (step, want)) in steps.iter().zip(seen).enumerate() {
            let Value::Arr(step) = step else { panic!("{name}: a step") };
            let arg = |n: usize| step.get(n).and_then(Value::as_str).unwrap_or_default();
            let result = match arg(0) {
                "dir" => Value::text(key(&reader.research_dir())),
                "save" => Value::Bool(reader.save_inbox_report(arg(1), arg(2)).expect("save")),
                "links" => reader.report_links(arg(1)).unwrap_or(Value::Null),
                "all" => reader.all_report_links(),
                _ => Value::number(reader.backfill_tasks().expect("backfill") as f64),
            };
            assert_eq!(result.write(), want.as_str().expect("seen"), "{name} step {i}");
        }
        let Some(Value::Obj(after)) = case.get("after") else { panic!("{name}: after") };
        let after: BTreeMap<String, String> = after.iter().map(|(k, v)| (k.clone(), v.as_str().expect("text").to_owned())).collect();
        assert_eq!(*files.borrow(), after, "{name} files");
        let Some(Value::Arr(want)) = case.get("notes") else { panic!("{name}: notes") };
        assert_eq!(*notes.borrow(), want.iter().map(|v| v.as_str().expect("note").to_owned()).collect::<Vec<_>>(), "{name} notes");
        cases += 1;
    }
    assert!(cases >= 5);
}
