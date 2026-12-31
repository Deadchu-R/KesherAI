//! Replays the fixture `gemini-reader-repair.identity.test.ts` writes from the TypeScript class.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use kesher_base::json::Value;
use kesher_core::gemini_reader_repair::RepairStore;
use kesher_core::gemini_reader_state::{GeminiReader, ReaderStore};

type Files = Rc<RefCell<BTreeMap<String, String>>>;
type Notes = Rc<RefCell<Vec<String>>>;

fn key(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

struct Fake(Files, Notes);

impl ReaderStore for Fake {
    fn now(&self) -> f64 {
        1000.0
    }
    fn read(&self, path: &Path) -> Option<String> {
        self.0.borrow().get(&key(path)).cloned()
    }
    fn is_dir(&self, path: &Path) -> bool {
        let under = format!("{}/", key(path));
        self.0.borrow().keys().any(|k| k.starts_with(&under))
    }
    fn write(&mut self, path: &Path, text: &str) -> Result<(), String> {
        self.0.borrow_mut().insert(key(path), text.to_owned());
        Ok(())
    }
    fn pane(&self) -> bool {
        true
    }
    fn log(&mut self, line: &str) {
        self.1.borrow_mut().push(line.to_owned());
    }
}

impl RepairStore for Fake {
    fn list(&self, dir: &Path) -> Vec<String> {
        let under = format!("{}/", key(dir));
        self.0.borrow().keys().filter_map(|k| k.strip_prefix(&under)).filter(|n| !n.contains('/')).map(str::to_owned).collect()
    }
    fn remove(&mut self, path: &Path) {
        self.0.borrow_mut().remove(&key(path));
    }
    fn unrecord(&mut self, files: &[String]) -> u64 {
        self.1.borrow_mut().push(format!("unrecord {}", files.join(" ")));
        files.len() as u64
    }
}

#[test]
fn same_as_typescript() {
    let mut cases = 0;
    for line in include_str!("fixtures/gemini_reader_repair.jsonl").lines().filter(|l| !l.is_empty()) {
        let case = Value::parse(line).expect("a case");
        let name = case.get("name").and_then(Value::as_str).expect("name");
        let Some(Value::Obj(given)) = case.get("files") else { panic!("{name}: files") };
        let files: Files = Rc::new(RefCell::new(given.iter().map(|(k, v)| (k.clone(), v.as_str().expect("text").to_owned())).collect()));
        let notes = Notes::default();
        let mut reader = GeminiReader::new(Fake(files.clone(), notes.clone()), PathBuf::from("/R/data/reader.json"), PathBuf::from("/R/data"));
        reader.view();
        let (Some(Value::Arr(steps)), Some(Value::Arr(after))) = (case.get("steps"), case.get("after")) else { panic!("{name}: steps") };
        for (i, (step, want)) in steps.iter().zip(after).enumerate() {
            match step.as_str().expect("op") {
                "reset" => reader.reset_reader_data().expect("reset"),
                _ => reader.drop_stale_duplicates().expect("stale"),
            }
            let Value::Obj(want) = want else { panic!("{name}: after") };
            let want: BTreeMap<String, String> = want.iter().map(|(k, v)| (k.clone(), v.as_str().expect("text").to_owned())).collect();
            assert_eq!(*files.borrow(), want, "{name} step {i}");
        }
        let Some(Value::Arr(want)) = case.get("notes") else { panic!("{name}: notes") };
        assert_eq!(*notes.borrow(), want.iter().map(|v| v.as_str().expect("note").to_owned()).collect::<Vec<_>>(), "{name} notes");
        cases += 1;
    }
    assert!(cases >= 5);
}
