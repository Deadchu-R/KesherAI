//! Replays the fixture `gemini-reader-prompts.identity.test.ts` writes from the TypeScript class.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use kesher_base::json::Value;
use kesher_core::gemini_reader_state::{GeminiReader, ReaderStore};

type Files = Rc<RefCell<BTreeMap<String, String>>>;

fn key(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

struct Fake(Files);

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
}

#[test]
fn same_as_typescript() {
    let mut cases = 0;
    for line in include_str!("fixtures/gemini_reader_prompts.jsonl").lines().filter(|l| !l.is_empty()) {
        let case = Value::parse(line).expect("a case");
        let name = case.get("name").and_then(Value::as_str).expect("name");
        let Some(Value::Obj(given)) = case.get("files") else { panic!("{name}: files") };
        let files: Files = Rc::new(RefCell::new(given.iter().map(|(k, v)| (k.clone(), v.as_str().expect("text").to_owned())).collect()));
        let state = "/R/data/reader.json";
        let mut reader = GeminiReader::new(Fake(files.clone()), PathBuf::from(state), PathBuf::from("/R/data"));
        reader.view();
        let (Some(Value::Arr(steps)), Some(Value::Arr(seen))) = (case.get("steps"), case.get("seen")) else { panic!("{name}: steps") };
        for (i, (step, want)) in steps.iter().zip(seen).enumerate() {
            let Value::Arr(step) = step else { panic!("{name}: a step") };
            let result = match step[0].as_str().expect("op") {
                "make" => reader.make_prompt(&step[1]).unwrap_or_else(|e| Value::Obj(vec![("error".to_owned(), Value::text(e))])),
                "recent" => reader.recent_research(&step[1], step[2].as_f64().expect("ms"), &step[3]).unwrap_or(Value::Null),
                "asked" => Value::number(reader.asked_count() as f64),
                "chats" => Value::Arr(reader.chat_records()),
                _ => {
                    let chats = reader.chat_records();
                    let file = Value::parse(case.get("files").and_then(|f| f.get(state)).and_then(Value::as_str).expect("state")).expect("json");
                    let Some(Value::Obj(requests)) = file.get("requests") else { panic!("{name}: requests") };
                    Value::Arr(requests.iter().map(|(_, r)| Value::text(reader.status_of(r, &chats))).collect())
                }
            };
            assert_eq!(result.write(), want.as_str().expect("seen"), "{name} step {i}");
        }
        assert_eq!(files.borrow().get(state).map(String::as_str), case.get("file").and_then(Value::as_str), "{name} file");
        cases += 1;
    }
    assert!(cases >= 6);
}
