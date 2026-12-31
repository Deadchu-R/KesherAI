use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use kesher_base::json::Value;
use kesher_core::mini_app_store::{MiniAppDb, MiniAppIo, open_mini_app_store};
use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{Connection, params_from_iter};

type Result<T> = std::result::Result<T, String>;

struct FakeDb(Rc<RefCell<Connection>>);

fn sql_args(args: &[Value]) -> impl Iterator<Item = SqlValue> + '_ {
    args.iter().map(|arg| match arg {
        Value::Num(n) => SqlValue::Integer(n.parse().unwrap()),
        Value::Str(s) => SqlValue::Text(s.clone()),
        other => panic!("unexpected SQL binding: {other:?}"),
    })
}

impl MiniAppDb for FakeDb {
    fn exec(&mut self, sql: &str) -> Result<()> {
        self.0.borrow().execute_batch(sql).map_err(|e| e.to_string())
    }

    fn run(&mut self, sql: &str, args: &[Value]) -> Result<()> {
        self.0.borrow().execute(sql, params_from_iter(sql_args(args))).map(|_| ()).map_err(|e| e.to_string())
    }

    fn query(&mut self, sql: &str, args: &[Value]) -> Result<Vec<Value>> {
        let connection = self.0.borrow();
        let mut query = connection.prepare(sql).map_err(|e| e.to_string())?;
        let names: Vec<String> = query.column_names().map(str::to_owned).collect();
        let rows = query.query_map(params_from_iter(sql_args(args)), |row| {
            let mut fields = Vec::new();
            for (i, name) in names.iter().enumerate() {
                let value = match row.get_ref(i)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(n) => Value::number(n as f64),
                    ValueRef::Text(s) => Value::text(std::str::from_utf8(s).unwrap()),
                    other => panic!("unexpected column type: {other:?}"),
                };
                fields.push((name.clone(), value));
            }
            Ok(Value::Obj(fields))
        }).map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<_>>().map_err(|e| e.to_string())
    }

    fn close(&mut self) -> Result<()> {
        Ok(())
    }
}

#[derive(Default)]
struct FakeIo {
    files: RefCell<HashMap<PathBuf, String>>,
    databases: RefCell<HashMap<PathBuf, Rc<RefCell<Connection>>>>,
    removed: RefCell<Vec<PathBuf>>,
    now: Cell<u64>,
    no_sqlite: bool,
    fail_rename: bool,
}

impl MiniAppIo for FakeIo {
    fn sqlite_available(&self) -> bool {
        !self.no_sqlite
    }

    fn open_sqlite(&self, path: &Path) -> Result<Box<dyn MiniAppDb>> {
        assert_eq!(path, Path::new("sandbox").join("mini-apps.db"));
        let mut databases = self.databases.borrow_mut();
        let db = databases.entry(path.into()).or_insert_with(|| Rc::new(RefCell::new(Connection::open_in_memory().unwrap())));
        Ok(Box::new(FakeDb(Rc::clone(db))))
    }

    fn exists(&self, path: &Path) -> bool {
        self.files.borrow().contains_key(path)
    }

    fn read_utf8(&self, path: &Path) -> Result<String> {
        self.files.borrow().get(path).cloned().ok_or_else(|| "missing file".into())
    }

    fn write_utf8(&self, path: &Path, data: &str) -> Result<()> {
        self.files.borrow_mut().insert(path.into(), data.into());
        Ok(())
    }

    fn rename(&self, from: &Path, to: &Path) -> Result<()> {
        assert_eq!(from.file_name().unwrap(), "mini-apps.json.42.tmp");
        assert_eq!(to.file_name().unwrap(), "mini-apps.json");
        assert_eq!(from.parent(), to.parent());
        if self.fail_rename {
            return Err("rename failed".into());
        }
        let mut files = self.files.borrow_mut();
        let data = files.remove(from).ok_or_else(|| "missing temporary file".to_owned())?;
        files.insert(to.into(), data);
        Ok(())
    }

    fn remove_file(&self, root: &Path, name: &str) -> Result<()> {
        assert_eq!(name, "mini-apps.json.42.tmp");
        let path = root.join(name);
        self.files.borrow_mut().remove(&path);
        self.removed.borrow_mut().push(path);
        Ok(())
    }

    fn pid(&self) -> u32 {
        42
    }

    fn now_ms(&self) -> u64 {
        self.now.get()
    }
}

fn array(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else { panic!("expected an array: {value:?}") };
    items
}

#[test]
fn typescript_identity() {
    for line in include_str!("fixtures/mini_app_store.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        let io = FakeIo::default();
        let root = Path::new("sandbox");
        let file = root.join("mini-apps.json");
        let mut store = open_mini_app_store(&io, root, case.get("forceJson") == Some(&Value::Bool(true))).unwrap();
        let steps = array(case.get("steps").unwrap());
        let expected = array(case.get("results").unwrap());
        assert_eq!(steps.len(), expected.len());
        for (index, (step, expected)) in steps.iter().zip(expected).enumerate() {
            io.now.set(100 + index as u64 / 2);
            let step = array(step);
            let op = step[0].as_str().unwrap();
            let id = || step[1].as_str().unwrap();
            let actual = match op {
                "create" => store.create(&step[1]),
                "newVersion" => store.new_version(&step[1]),
                "list" => store.list().map(Value::Arr),
                "get" => store.get(id()).map(|v| v.unwrap_or(Value::Null)),
                "versions" => store.versions(id()),
                "rollback" => store.rollback(id(), &step[2]),
                "remove" => store.remove(id()).map(Value::Bool),
                "open" => {
                    store.close().unwrap();
                    store = open_mini_app_store(&io, root, step[1] == Value::Bool(true)).unwrap();
                    Ok(Value::Null)
                }
                "seed" => io.write_utf8(&file, id()).map(|()| Value::Null),
                "snapshot" => io.read_utf8(&file).map(Value::text),
                other => panic!("unknown operation: {other}"),
            };
            let (key, val) = match actual {
                Ok(value) => ("ok", value),
                Err(error) => ("error", Value::text(error)),
            };
            let actual = Value::Obj(vec![(key.into(), val)]);
            assert_eq!(actual.write(), expected.write(), "step {index}: {step:?}");
        }
        store.close().unwrap();
        assert_eq!(io.databases.borrow().is_empty(), case.get("forceJson") == Some(&Value::Bool(true)));
    }
}

#[test]
fn failed_json_rename_cleans_up_only_the_temp_file_in_the_store_folder() {
    let io = FakeIo { fail_rename: true, no_sqlite: true, ..FakeIo::default() };
    let root = Path::new("sandbox").join("nested");
    let outside = Path::new("sandbox").join("mini-apps.json.42.tmp");
    io.write_utf8(&outside, "unrelated").unwrap();
    let original = r#"{"v":1,"apps":[]}"#;
    let file = root.join("mini-apps.json");
    let mut store = open_mini_app_store(&io, &root.join("unused").join(".."), false).unwrap();
    assert!(store.list().unwrap().is_empty());
    io.write_utf8(&file, original).unwrap();
    let manifest = Value::parse(r#"{"schema":1,"id":"notes","name":"פתקים","permission":"sandboxed"}"#).unwrap();
    assert_eq!(store.create(&manifest), Err("rename failed".into()));
    assert_eq!(io.read_utf8(&file).unwrap(), original);
    assert_eq!(io.read_utf8(&outside).unwrap(), "unrelated");
    assert_eq!(*io.removed.borrow(), vec![root.join("mini-apps.json.42.tmp")]);
    assert!(!store.remove("../mini-apps.json.42.tmp").unwrap());
}
