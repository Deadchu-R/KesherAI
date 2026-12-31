use kesher_base::json::Value;
use kesher_core::kesher_spec_store::{
    KESHER_TASK_STATES, KesherSpecStore, RecordInput, SpecDatabase, SpecStoreHost,
    open_kesher_spec_store,
};
use rusqlite::{Connection, OpenFlags};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

const ROOT: &str = "data";
const DB: &str = "kesher-specs.db";
const JSON: &str = "kesher-specs.json";
type TestResult<T> = Result<T, String>;

#[derive(Default)]
struct Host {
    files: RefCell<HashMap<PathBuf, String>>,
    keeper: RefCell<Option<Connection>>,
    sqlite: Cell<bool>,
    loads: Cell<usize>,
    clock: Cell<i64>,
    renames: Cell<usize>,
    busy_renames: Cell<usize>,
    fail_write: Cell<bool>,
    waits: RefCell<Vec<Duration>>,
}

impl SpecStoreHost for Host {
    fn exists(&self, path: &Path) -> bool {
        self.files.borrow().contains_key(path)
    }

    fn sqlite_available(&self) -> bool {
        self.loads.set(self.loads.get() + 1);
        self.sqlite.get()
    }

    fn open_sqlite(&self, path: &Path) -> TestResult<Box<dyn SpecDatabase>> {
        assert_eq!(path, Path::new(ROOT).join(DB));
        let open = || {
            Connection::open_with_flags(
                "file:kesher-spec-store-test?mode=memory&cache=shared",
                OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE | OpenFlags::SQLITE_OPEN_URI,
            ).map_err(|err| err.to_string())
        };
        if self.keeper.borrow().is_none() {
            *self.keeper.borrow_mut() = Some(open()?);
        }
        self.files.borrow_mut().insert(path.to_owned(), String::new());
        Ok(Box::new(open()?))
    }

    fn read_utf8(&self, path: &Path) -> io::Result<String> {
        assert_eq!(path, Path::new(ROOT).join(JSON));
        self.files.borrow().get(path).cloned().ok_or(io::ErrorKind::NotFound.into())
    }

    fn write_utf8(&self, path: &Path, text: &str, mode: u32) -> io::Result<()> {
        assert_eq!(path.parent(), Some(Path::new(ROOT)));
        let name = path.file_name().unwrap().to_str().unwrap();
        let counter = name.strip_prefix("kesher-specs.json.7-").unwrap().strip_suffix(".tmp").unwrap();
        assert!(counter.parse::<u64>().is_ok());
        assert_eq!(mode, 0o600);
        if self.fail_write.replace(false) {
            return Err(io::Error::other("disk full"));
        }
        assert!(self.files.borrow_mut().insert(path.to_owned(), text.into()).is_none());
        Ok(())
    }

    fn rename(&self, from: &Path, to: &Path) -> io::Result<()> {
        assert_eq!(from.parent(), Some(Path::new(ROOT)));
        assert_eq!(to, Path::new(ROOT).join(JSON));
        self.renames.set(self.renames.get() + 1);
        let busy = self.busy_renames.get();
        if busy > 0 {
            self.busy_renames.set(busy - 1);
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let mut files = self.files.borrow_mut();
        let text = files.remove(from).expect("temporary file exists");
        files.insert(to.to_owned(), text);
        Ok(())
    }

    fn wait(&self, duration: Duration) {
        self.waits.borrow_mut().push(duration);
    }

    fn now_ms(&self) -> i64 {
        self.clock.get()
    }

    fn process_id(&self) -> u32 {
        7
    }
}

fn execute(store: &mut KesherSpecStore<'_>, args: &[Value]) -> TestResult<Value> {
    let arg = args.get(1).unwrap_or(&Value::Null);
    let second = args.get(2).unwrap_or(&Value::Null);
    let third = args.get(3).unwrap_or(&Value::Null);
    match args[0].as_str().unwrap() {
        "kind" => return Ok(Value::text(store.kind())),
        "preflight" => return store.preflight(arg),
        "circularMeta" => {
            let input = Value::parse(r#"{"id":"a","kind":"spec","title":"example","state":"draft"}"#).unwrap();
            return store.preflight(RecordInput::UnserializableMeta(&input));
        }
        "upsert" => store.upsert(arg)?,
        "get" => return Ok(store.get(arg)?.unwrap_or(Value::Null)),
        "list" => return store.list(args.get(1)).map(Value::Arr),
        "setState" => store.set_state(arg, second)?,
        "addEdge" => store.add_edge(arg)?,
        "removeEdge" => store.remove_edge(arg, second, third)?,
        "edgesOf" => return store.edges_of(arg).map(Value::Arr),
        "addInputToken" => store.add_input_token(arg)?,
        "resolveInputToken" => store.resolve_input_token(arg)?,
        "inputTokens" => return store.input_tokens(args.get(1)).map(Value::Arr),
        op => panic!("unknown operation: {op}"),
    }
    Ok(Value::Null)
}

fn replay<'a>(store: &mut Option<KesherSpecStore<'a>>, host: &'a Host, args: &[Value]) -> TestResult<Value> {
    match args[0].as_str().unwrap() {
        "at" => {
            host.clock.set(args[1].as_f64().unwrap() as i64);
            Ok(Value::Null)
        }
        "disk" => host.read_utf8(&Path::new(ROOT).join(JSON)).map(Value::text).map_err(|err| err.to_string()),
        "seedJson" => {
            host.files.borrow_mut().insert(Path::new(ROOT).join(JSON), "{}".into());
            Ok(Value::Null)
        }
        "reopen" => {
            store.take().unwrap().close()?;
            host.sqlite.set(args[1] == Value::Bool(true));
            let opened = open_kesher_spec_store(Path::new(ROOT), host)?;
            let result = Value::text(opened.kind());
            *store = Some(opened);
            Ok(result)
        }
        _ => execute(store.as_mut().unwrap(), args),
    }
}

fn array(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else { panic!("expected an array") };
    items
}

#[test]
fn typescript_golden() {
    let mut lines = include_str!("fixtures/kesher_spec_store.jsonl").lines();
    let states = Value::Obj(vec![("states".into(), Value::Arr(KESHER_TASK_STATES.into_iter().map(Value::text).collect()))]);
    assert_eq!(states.write(), lines.next().unwrap());
    for (i, line) in lines.enumerate() {
        let case = Value::parse(line).unwrap();
        let host = Host::default();
        host.sqlite.set(case.get("sqlite") == Some(&Value::Bool(true)));
        if let Some(seed) = case.get("seed").and_then(Value::as_str) {
            host.files.borrow_mut().insert(Path::new(ROOT).join(JSON), seed.into());
        }
        let (mut store, open_error) = match open_kesher_spec_store(Path::new(ROOT), &host) {
            Ok(store) => (Some(store), Value::Null),
            Err(err) => (None, Value::text(err)),
        };
        assert_eq!(open_error.write(), case.get("openError").unwrap().write(), "case {i}");
        let steps = array(case.get("steps").unwrap());
        let expected = array(case.get("out").unwrap());
        assert_eq!(steps.len(), expected.len());
        for (step, expected) in steps.iter().zip(expected) {
            let (key, value) = match replay(&mut store, &host, array(step)) {
                Ok(value) => ("value", value),
                Err(err) => ("error", Value::text(err)),
            };
            let result = Value::Obj(vec![(key.into(), value)]);
            assert_eq!(result.write(), expected.write(), "case {i}, step {}", step.write());
        }
        if let Some(store) = store {
            store.close().unwrap();
        }
    }
}

#[test]
fn json_write_retries_and_recovers_without_leaving_the_folder() {
    let host = Host::default();
    let mut store = open_kesher_spec_store(Path::new(ROOT), &host).unwrap();
    let first = Value::parse(r#"{"id":"../outside","kind":"spec","title":"first","state":"draft"}"#).unwrap();
    let second = Value::parse(r#"{"id":"second","kind":"change","title":"second","state":"draft"}"#).unwrap();
    host.fail_write.set(true);
    assert_eq!(store.upsert(&first).unwrap_err(), "disk full");
    assert_eq!(host.renames.get(), 0);
    host.busy_renames.set(2);
    store.upsert(&second).unwrap();
    assert_eq!(host.renames.get(), 3);
    assert_eq!(*host.waits.borrow(), [Duration::from_millis(25), Duration::from_millis(50)]);

    host.sqlite.set(true);
    let before = host.loads.get();
    assert_eq!(open_kesher_spec_store(Path::new(ROOT), &host).unwrap().kind(), "json");
    assert_eq!(host.loads.get(), before);
    let contents = host.read_utf8(&Path::new(ROOT).join(JSON)).unwrap();
    assert!(contents.contains("../outside"));
    assert!(contents.contains("second"));
    assert_eq!(host.files.borrow().len(), 1);

    store.remove_edge(&Value::text("../outside"), &Value::text("/foreign"), &Value::text("blocks")).unwrap();
    assert_eq!(host.files.borrow().len(), 1);
}
