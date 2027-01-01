//! Replays the fixture `gemini-reader-lists.identity.test.ts` writes from the TypeScript class.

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
    for line in include_str!("fixtures/gemini_reader_lists.jsonl").lines().filter(|l| !l.is_empty()) {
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
                "prompts" => reader.prompt_list().unwrap_or_else(|e| Value::Obj(vec![("error".to_owned(), Value::text(e))])),
                "chats" => reader
                    .chat_list(step.get(1).and_then(Value::as_f64).unwrap_or(7.0))
                    .unwrap_or_else(|e| Value::Obj(vec![("error".to_owned(), Value::text(e))])),
                "cancel" => match reader.cancel_prompt(&step[1]) {
                    Ok(()) => Value::Null,
                    Err(e) => Value::Obj(vec![("error".to_owned(), Value::text(e))]),
                },
                "mark" => match reader.mark_chat(step[1].as_str().expect("id"), &step[2]) {
                    Ok(()) => Value::Null,
                    Err(e) => Value::Obj(vec![("error".to_owned(), Value::text(e))]),
                },
                _ => panic!("{name}: unknown op"),
            };
            assert_eq!(result.write(), want.as_str().expect("seen"), "{name} step {i}");
        }
        assert_eq!(files.borrow().get(state).map(String::as_str), case.get("file").and_then(Value::as_str), "{name} file");
        cases += 1;
    }
    assert!(cases >= 5);
}
