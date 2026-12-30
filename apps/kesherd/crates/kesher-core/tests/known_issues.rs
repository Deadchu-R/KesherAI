//! known_issues.rs against the TypeScript (packages/core/src/known-issues.identity.test.ts writes the fixture).

mod golden;

use std::cell::RefCell;
use std::collections::BTreeMap;

use kesher_core::json::Value;
use kesher_core::known_issues::*;

struct Mem(RefCell<BTreeMap<String, String>>);

impl ProjectFiles for Mem {
    fn read(&self, _: &str, rel: &str) -> Result<Option<String>, String> {
        Ok(self.0.borrow().get(rel).cloned())
    }
    fn write(&self, _: &str, rel: &str, text: &str) -> Result<(), String> {
        self.0.borrow_mut().insert(rel.into(), text.into());
        Ok(())
    }
}

struct Cached {
    text: String,
    now: f64,
}

impl IssueSource for Cached {
    fn read_cache(&self) -> Option<String> {
        Some(self.text.clone())
    }
    fn write_cache(&self, _: &str) -> Result<(), String> {
        panic!("a fresh cache is not written");
    }
    fn fetch(&self) -> Option<String> {
        panic!("a fresh cache needs no network");
    }
    fn now_ms(&self) -> f64 {
        self.now
    }
}

fn text(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn list(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Arr(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

fn issue(v: &Value) -> KnownIssue {
    KnownIssue::from_value(v).expect("a valid issue")
}

#[test]
fn same_as_typescript() {
    let mut seen = std::collections::BTreeSet::new();
    for (line, case) in golden::cases("known_issues") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let name = text(&case, "fn");
        seen.insert(name.clone());
        match name.as_str() {
            "compare" => {
                let d = compare_versions(&text(input, "a"), &text(input, "b"));
                assert_eq!(Value::number(d.signum() * f64::from(d != 0.0)), *out, "{line}");
            }
            "applies" => {
                let got = applies(&issue(input.get("issue").unwrap()), &text(input, "engine"), &text(input, "version"), &text(input, "platform"), &list(input.get("gpus")));
                assert_eq!(Value::Bool(got), *out, "{line}");
            }
            "iniValue" => {
                let got = ini_value(&text(input, "text"), &text(input, "section"), &text(input, "key"));
                assert_eq!(got.map_or(Value::Null, Value::Str), *out, "{line}");
            }
            "builtin" => assert_eq!(Value::Arr(builtin_issues().iter().map(KnownIssue::to_value).collect()), *out, "{line}"),
            "known" => {
                let at = input.get("at").and_then(Value::as_f64).unwrap();
                let stored = Value::Obj(vec![("at".to_string(), Value::number(at)), ("issues".to_string(), input.get("issues").unwrap().clone())]);
                let got = known_issues(&Cached { text: stored.write(), now: input.get("now").and_then(Value::as_f64).unwrap() });
                let rows = got
                    .iter()
                    .map(|i| {
                        let opt = |v: &Option<String>| v.clone().map_or(Value::Null, Value::Str);
                        let gpus = i.gpus.as_ref().map_or(Value::Null, |g| Value::Arr(g.iter().map(Value::text).collect()));
                        Value::Obj(vec![("id".into(), Value::text(&i.id)), ("title".into(), Value::text(&i.title)), ("fix".into(), opt(&i.fix)), ("gpus".into(), gpus)])
                    })
                    .collect();
                assert_eq!(Value::Arr(rows), *out, "{line}");
            }
            "preflight" => {
                let files = match input.get("files") {
                    Some(Value::Obj(m)) => m.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect(),
                    _ => BTreeMap::new(),
                };
                let mem = Mem(RefCell::new(files));
                let issues = match input.get("issues") {
                    Some(Value::Arr(a)) => a.iter().map(issue).collect::<Vec<_>>(),
                    _ => Vec::new(),
                };
                let got = preflight(&mem, "project", &text(input, "engine"), &text(input, "version"), &text(input, "platform"), &issues, &list(input.get("gpus"))).unwrap();
                let want_files: BTreeMap<String, String> = match out.get("files") {
                    Some(Value::Obj(m)) => m.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect(),
                    _ => BTreeMap::new(),
                };
                assert_eq!(*mem.0.borrow(), want_files, "{line}");
                assert_eq!(Value::Arr(got.iter().map(Value::text).collect()), *out.get("messages").unwrap(), "{line}");
            }
            other => panic!("unknown case {other}"),
        }
    }
    assert_eq!(seen.len(), 6);
}
