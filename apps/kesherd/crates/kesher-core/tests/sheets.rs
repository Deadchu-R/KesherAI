use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use kesher_base::json::Value;
use kesher_core::sheets::{SheetDisk, SheetEdit, SheetError, SheetRuntime, sheet_store_for, sheet_tools};

type Result<T> = std::result::Result<T, SheetError>;

#[derive(Default)]
struct Disk {
    files: RefCell<BTreeMap<PathBuf, String>>,
}

impl SheetDisk for Disk {
    fn list(&self, dir: &Path) -> Result<Vec<String>> {
        Ok(self.files.borrow().keys().filter(|path| path.parent() == Some(dir))
            .map(|path| path.file_name().unwrap().to_str().unwrap().to_owned()).collect())
    }

    fn read(&self, dir: &Path, name: &str) -> Result<Option<String>> {
        Ok(self.files.borrow().get(&dir.join(name)).cloned())
    }

    fn edit(&self, dir: &Path, name: &str, change: &mut SheetEdit<'_>) -> Result<Value> {
        let mut files = self.files.borrow_mut();
        let path = dir.join(name);
        let (text, result) = change(files.get(&path).map(String::as_str))?;
        if let Some(text) = text {
            files.insert(path, text);
        }
        Ok(result)
    }

    fn remove(&self, dir: &Path, name: &str) -> Result<()> {
        let path = dir.join(name);
        assert_eq!(path.parent(), Some(dir));
        self.files.borrow_mut().remove(&path);
        Ok(())
    }
}

#[derive(Default)]
struct Runtime(Cell<f64>);

impl SheetRuntime for Runtime {
    fn now_ms(&self) -> f64 {
        self.0.get()
    }

    fn random_uuid(&self) -> String {
        "standalone".to_owned()
    }
}

fn field<'a>(value: &'a Value, name: &str) -> &'a Value {
    value.get(name).unwrap_or(&Value::Null)
}

fn object<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
}

#[test]
fn sheets_match_typescript() {
    let disk = Disk::default();
    let runtime = Runtime::default();
    let store = sheet_store_for("sheets");
    let [tool] = sheet_tools(&store, "c1", || "שם הצ׳אט".to_owned());
    let ids = ["chat-c1", "chat-empty", "chat-history", "standalone"];
    let listeners = ids.map(|id| store.subscribe(id));
    let mut count = 0;

    for (index, line) in include_str!("fixtures/sheets.jsonl").lines().enumerate() {
        let case = Value::parse(line).expect("golden JSON");
        let get = |key| field(&case, key);
        let op = get("op").as_str().unwrap();
        let id = get("id").as_str().unwrap();
        let input = get("input");
        runtime.0.set(get("ms").as_f64().unwrap());
        let result = match op {
            "storeFor" => Ok(Value::Arr(vec![
                Value::Bool(Arc::ptr_eq(&store, &sheet_store_for("sheets"))),
                Value::Bool(Arc::ptr_eq(&store, &sheet_store_for("sheets/elsewhere"))),
            ])),
            "create" => store.create(&disk, &runtime, field(input, "title").as_str().unwrap(),
                field(input, "cells"), field(input, "convId").as_str()),
            "save" => store.save(&disk, &runtime, id, input),
            "update" => store.update(&disk, &runtime, id, |sheet| {
                let Value::Obj(members) = sheet else { panic!("sheet object") };
                let (_, title) = members.iter_mut().find(|(key, _)| key == "title").unwrap();
                *title = field(input, "title").clone();
                Ok(())
            }, field(input, "force") == &Value::Bool(true)),
            "restore" => store.restore(&disk, &runtime, id, field(input, "rev")),
            "remove" => store.remove(&disk, id).map(|()| Value::Null),
            "get" => store.get(&disk, id).map(|sheet| sheet.unwrap_or(Value::Null)),
            "list" => store.list(&disk),
            "tool" => tool.run(&disk, &runtime, input),
            "toolDefinition" => Ok(tool.definition()),
            _ => panic!("unknown operation {op}"),
        };
        let result = result.unwrap_or_else(|error| {
            let mut members = vec![("error".to_owned(), Value::text(error.message))];
            if let Some(status) = error.status {
                members.push(("status".to_owned(), Value::number(f64::from(status))));
            }
            Value::Obj(members)
        });
        let mut events = Vec::new();
        for (id, listener) in ids.iter().zip(&listeners) {
            events.extend(listener.try_iter().map(|rev| Value::Arr(vec![Value::text(*id), Value::number(rev as f64)])));
        }
        let actual = object([
            ("op", Value::text(op)), ("id", Value::text(id)), ("input", input.clone()),
            ("ms", get("ms").clone()), ("result", result), ("events", Value::Arr(events)),
        ]);
        assert_eq!(actual.write(), line, "case {} ({op} {id})", index + 1);
        count += 1;
    }
    assert!(count > 0);
}
