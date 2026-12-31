//! Identity test for `lazy_deps`: every case of the fixture the TypeScript wrote (`packages/core/src/lazy-deps.identity.test.ts`)
//! gives the same JSON text here.

use std::collections::HashMap;

use kesher_core::json::Value;
use kesher_core::lazy_deps::*;

const FIXTURE: &str = include_str!("fixtures/lazy_deps.jsonl");

fn s(v: &Value) -> &str {
    v.as_str().expect("a string")
}

fn opt<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => panic!("an array"),
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The fake native binding of the TypeScript test.
#[derive(Default)]
struct Fake {
    version: Option<f64>,
    callbacks: HashMap<u32, SyncCallback>,
    next: u32,
    deltas: Vec<Vec<u8>>,
}

impl SyncBinding for Fake {
    fn sync_api_version(&self) -> Result<f64, Thrown> {
        self.version.ok_or(Thrown)
    }
    fn subscribe(&mut self, _thread_id: &str, callback: SyncCallback) -> u32 {
        self.next += 1;
        self.callbacks.insert(self.next, callback);
        self.next
    }
    fn unsubscribe(&mut self, sub_id: u32) -> bool {
        self.callbacks.remove(&sub_id).is_some()
    }
    fn apply_delta(&mut self, thread_id: &str, hlc: &str, delta: &[u8]) -> SyncUpdate {
        self.deltas.push(delta.to_vec());
        SyncUpdate { thread_id: thread_id.to_string(), seq: 1.0, hlc: hlc.to_string(), messages: vec!["from-native".to_string()] }
    }
    fn thread_state(&self, _thread_id: &str) -> Option<SyncUpdate> {
        None
    }
    fn subscription_count(&self) -> usize {
        self.callbacks.len()
    }
    fn thread_count(&self) -> usize {
        0
    }
    fn sync_reset(&mut self) -> usize {
        let n = self.callbacks.len();
        self.callbacks.clear();
        n
    }
}

/// What the case's `load` describes, as the loader's answer.
fn loaded(spec: &Value) -> Result<Loaded<Fake>, ()> {
    match s(spec.get("kind").expect("kind")) {
        "throws" => Err(()),
        "null" | "text" => Ok(Loaded::NotObject),
        _ => {
            let names = |key: &str| spec.get(key).map(|a| items(a).iter().map(|n| s(n).to_string()).collect::<Vec<_>>()).unwrap_or_default();
            let version = match spec.get("version") {
                Some(Value::Num(_)) => spec.get("version").and_then(Value::as_f64),
                Some(Value::Str(t)) if t == "throws" => None,
                // Text or nothing: a version that is not a number never equals ours.
                _ => Some(f64::NAN),
            };
            Ok(Loaded::Object { functions: names("functions"), binding: Fake { version, ..Fake::default() } })
        }
    }
}

fn file_of(case_in: &Value) -> Option<String> {
    case_in.get("file").and_then(Value::as_str).map(str::to_string)
}

fn error_of(e: &ErrCase) -> Value {
    MissingDependencyError::new(&e.pkg, &e.feature, e.feature_he.as_deref()).to_value()
}

struct ErrCase {
    pkg: String,
    feature: String,
    feature_he: Option<String>,
}

fn err_case(v: &Value) -> ErrCase {
    ErrCase { pkg: s(v.get("pkg").unwrap()).to_string(), feature: s(v.get("feature").unwrap()).to_string(), feature_he: opt(v, "featureHe").map(str::to_string) }
}

/// A package that is not there: the loader says "not found" and nothing is installed.
fn missing_for(e: &ErrCase) -> Value {
    let not_found = LoadError { code: Some("MODULE_NOT_FOUND".to_string()), message: Some(format!("Cannot find module '{}'", e.pkg)) };
    match lazy_load::<()>(&e.pkg, &e.feature, e.feature_he.as_deref(), || Err(not_found), || None) {
        Err(LazyError::Missing(m)) => m.to_value(),
        other => panic!("{other:?}"),
    }
}

fn run_scenario(ops: &[Value]) -> Value {
    use std::cell::RefCell;
    use std::rc::Rc;
    let mut adapter = sync_adapter(Fake { version: Some(1.0), ..Fake::default() });
    // The adapter owns the binding; callbacks are reached through the fake's table, so keep a handle to fire them.
    let seen: Rc<RefCell<Vec<(String, f64)>>> = Rc::new(RefCell::new(Vec::new()));
    let mut log = vec![Value::text(NapiAdapter::<Fake>::MODE)];
    for op in ops {
        let a = items(op);
        match s(&a[0]) {
            "subscribe" => {
                let sink = seen.clone();
                let id = adapter.subscribe(s(&a[1]), Box::new(move |u| sink.borrow_mut().push((u.thread_id.clone(), u.seq))));
                log.push(obj(vec![("subscribe", Value::number(f64::from(id)))]));
            }
            "callback" => {
                let before = seen.borrow().len();
                let update = SyncUpdate { thread_id: s(&a[4]).to_string(), seq: a[3].as_f64().unwrap(), hlc: format!("H:{}", a[3].write()), messages: vec!["a".to_string()] };
                let id = a[1].as_f64().unwrap() as u32;
                let error = (a[2] == Value::Bool(true)).then_some("native failed");
                let taken = adapter.binding_mut().callbacks.remove(&id);
                if let Some(mut cb) = taken {
                    cb(error, &update);
                    adapter.binding_mut().callbacks.insert(id, cb);
                }
                let got: Vec<Value> = seen.borrow()[before..].iter().map(|(t, q)| obj(vec![("threadId", Value::text(t)), ("seq", Value::number(*q))])).collect();
                log.push(obj(vec![("callback", Value::Arr(got))]));
            }
            "applyDelta" => {
                let bytes: Vec<u8> = match &a[3] {
                    Value::Str(t) => t.as_bytes().to_vec(),
                    Value::Arr(b) => b.iter().map(|n| n.as_f64().unwrap() as u8).collect(),
                    _ => panic!("delta"),
                };
                let update = adapter.apply_delta(s(&a[1]), s(&a[2]), &bytes);
                let sent = adapter.binding_mut().deltas.last().cloned().unwrap_or_default();
                log.push(obj(vec![("applied", update.to_value()), ("bytes", Value::Arr(sent.iter().map(|b| Value::number(f64::from(*b))).collect()))]));
            }
            "unsubscribe" => log.push(obj(vec![("unsubscribe", Value::Bool(adapter.unsubscribe(a[1].as_f64().unwrap() as u32)))])),
            "threadState" => log.push(obj(vec![("threadState", adapter.thread_state(s(&a[1])).map_or(Value::Null, |u| u.to_value()))])),
            "subscriptionCount" => log.push(obj(vec![("subscriptionCount", Value::number(adapter.subscription_count() as f64))])),
            "threadCount" => log.push(obj(vec![("threadCount", Value::number(adapter.thread_count() as f64))])),
            "reset" => log.push(obj(vec![("reset", Value::number(adapter.reset() as f64))])),
            other => panic!("{other}"),
        }
    }
    Value::Arr(log)
}

fn lines() -> impl Iterator<Item = (String, Value)> {
    FIXTURE.lines().map(|l| (l.to_string(), Value::parse(l).expect("JSON")))
}

#[test]
fn every_case_gives_the_same_text() {
    let mut n = 0;
    for (line, case) in lines() {
        let name = s(case.get("fn").unwrap());
        let input = case.get("in");
        let out = match name {
            "depIdOf" => {
                // A name that is not text is not any package.
                let id = input.and_then(Value::as_str).and_then(dep_id_of);
                obj(id.map(|i| vec![("id", Value::text(i))]).unwrap_or_default())
            }
            "OPTIONAL_DEPS" => Value::Arr(OPTIONAL_DEPS.iter().map(OptionalDep::to_value).collect()),
            "OPTIONAL_LOCK" => Value::Arr(OPTIONAL_LOCK.iter().map(LockRoot::to_value).collect()),
            "LEAN_EXCLUDES" => Value::Arr(LEAN_EXCLUDES.iter().map(|n| Value::text(*n)).collect()),
            "SYNC_FFI_VERSION" => Value::number(f64::from(SYNC_FFI_VERSION)),
            "MissingDependencyError" => error_of(&err_case(input.unwrap())),
            "lazyRequire" | "lazyImport" => missing_for(&err_case(input.unwrap())),
            "loadSyncBinding" | "loadSync" => {
                let i = input.unwrap();
                let file = file_of(i);
                let load = |_: &str| loaded(i.get("load").unwrap());
                if name == "loadSync" {
                    obj(vec![("mode", Value::text(load_sync(file.as_deref(), load).mode()))])
                } else {
                    obj(vec![("binding", Value::Bool(load_sync_binding(file.as_deref(), load).is_some()))])
                }
            }
            "syncAdapter" => run_scenario(items(input.unwrap())),
            other => panic!("unknown case {other}"),
        };
        let expected = Value::parse(&line).unwrap();
        assert_eq!(out.write(), expected.get("out").unwrap().write(), "case {n} ({name}): {line}");
        n += 1;
    }
    assert!(n > 50);
}

#[test]
fn lazy_load_follows_the_typescript_rules() {
    let nf = |m: &str| LoadError { code: Some("ERR_MODULE_NOT_FOUND".to_string()), message: Some(m.to_string()) };
    // Found: the module.
    assert_eq!(lazy_load("p", "F", None, || Ok(1), || None), Ok(1));
    // Not found, but the one-tap install has it.
    assert_eq!(lazy_load("zzz", "F", None, || Err(nf("Cannot find package 'zzz'")), || Some(2)), Ok(2));
    // Not found for another package (a bug inside p): passed on.
    let other = nf("Cannot find package 'q'");
    assert_eq!(lazy_load::<i32>("zzz", "F", None, || Err(other.clone()), || Some(2)), Err(LazyError::Other(other)));
    // A different code, or no message.
    let odd = LoadError { code: Some("EACCES".to_string()), message: Some("p".to_string()) };
    assert!(!is_not_found(&odd, "p"));
    assert!(!is_not_found(&LoadError { code: Some("MODULE_NOT_FOUND".to_string()), message: None }, "p"));
    assert!(is_not_found(&LoadError { code: Some("MODULE_NOT_FOUND".to_string()), message: Some("חבילה-x".to_string()) }, "חבילה"));
    // lazyRequire loads once.
    let mut lazy = LazyRequire::new("p", "F", Some("ת"));
    assert_eq!(lazy.get(|| Ok(7), || None), Ok(7));
    assert_eq!(lazy.get(|| panic!("loaded twice"), || None), Ok(7));
}
