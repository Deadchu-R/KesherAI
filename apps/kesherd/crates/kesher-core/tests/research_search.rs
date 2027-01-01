//! MD-30: the research search and the report sync give what the TypeScript gave
//! (packages/core/src/research-search.identity.test.ts).

use std::path::Path;

use kesher_core::json::Value;
use kesher_core::research_search::*;

const CASES: &str = include_str!("fixtures/research_search.jsonl");

fn cases(name: &str) -> Vec<Value> {
    let all: Vec<Value> = CASES.lines().map(|l| Value::parse(l).expect("JSON")).filter(|c| c.get("name").and_then(Value::as_str) == Some(name)).collect();
    assert!(!all.is_empty(), "{name}");
    all
}

fn at<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or_else(|| panic!("{key}"))
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    at(v, key).as_str().expect("text")
}

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => panic!("a list"),
    }
}

fn reports(v: &Value) -> Vec<Report> {
    list(v).iter().map(|r| Report { name: text(r, "name").into(), text: text(r, "text").into() }).collect()
}

struct Fake {
    step: Value,
    to_web: String,
}

impl Fake {
    fn answer(&self, which: &str) -> Result<Vec<Value>, SearchFailure> {
        let a = at(&self.step, which);
        if let Some(hits) = a.get("hits") {
            return Ok(list(hits).to_vec());
        }
        let strings = |f: &Value| match f {
            Value::Arr(a) => a.iter().map(|x| x.as_str().map(str::to_string)).collect::<Option<Vec<_>>>(),
            _ => None,
        };
        Err(SearchFailure { message: text(a, "message").into(), failures: a.get("failures").and_then(strings) })
    }
}

impl Searches for Fake {
    fn web(&mut self, query: &str) -> Result<Vec<Value>, SearchFailure> {
        self.to_web = query.into();
        self.answer("web")
    }
    fn has_grounded(&mut self) -> bool {
        self.step.get("grounded").is_some()
    }
    fn grounded(&mut self, _: &str) -> Result<Vec<Value>, SearchFailure> {
        self.answer("grounded")
    }
    fn redact(&mut self, query: &str) -> String {
        query.replace("secret", "[hidden]")
    }
    fn now(&mut self) -> f64 {
        at(&self.step, "at").as_f64().expect("at")
    }
    fn aborted(&self) -> bool {
        false
    }
}

#[test]
fn searches() {
    let mut search = ResearchSearch::default();
    for case in cases("search") {
        let step = at(&case, "step").clone();
        let times = step.get("repeat").and_then(Value::as_f64).unwrap_or(1.0) as u32;
        let query = text(&step, "q").to_string();
        let mut fake = Fake { step, to_web: String::new() };
        let mut result = Value::Null;
        for _ in 0..times {
            let strings = |v: Vec<String>| Value::Arr(v.into_iter().map(Value::text).collect());
            result = match search.search(&query, &mut fake) {
                Ok(hits) => Value::Obj(vec![("hits".into(), Value::Arr(hits))]),
                Err(e) => {
                    let failures = match &e {
                        ResearchError::Failed(f) => f.clone(),
                        ResearchError::Aborted(f) => failures_of(f),
                    };
                    Value::Obj(vec![("error".into(), Value::text(e.message())), ("failures".into(), strings(failures))])
                }
            };
        }
        assert_eq!(fake.to_web, text(&case, "toWeb"));
        assert_eq!(&result, at(&case, "result"));
    }
}

#[test]
fn constants_paths_times_hashes_and_scrubbing() {
    let constants = Value::Arr(vec![
        Value::text(NO_SEARCH_START),
        Value::number(f64::from(GROUNDED_DAILY_CAP)),
        Value::number(GROUNDED_COOLDOWN_MS),
        Value::text(REPORT_DIR),
        Value::number(SYNC_GAP_MS),
        Value::number(MAX_BATCH as f64),
    ]);
    assert_eq!(&constants, at(&cases("constants")[0], "value"));
    for c in cases("path") {
        assert_eq!(Value::Bool(report_path_allowed(text(&c, "path"))), *at(&c, "allowed"), "{:?}", text(&c, "path"));
    }
    for c in cases("due") {
        let now = at(&c, "now").as_f64().expect("now");
        let gap = at(&c, "gap").as_f64().unwrap_or(SYNC_GAP_MS);
        assert_eq!(Value::Bool(sync_due(now, at(&c, "last").as_f64(), gap)), *at(&c, "due"));
    }
    for c in cases("hash") {
        assert_eq!(report_hash(text(&c, "text")), text(&c, "hash"));
    }
    for c in cases("scrub") {
        let who = at(&c, "who");
        let name = |key| who.get(key).and_then(Value::as_str);
        assert_eq!(scrub_report(text(&c, "text"), name("username"), name("home")), text(&c, "out"));
    }
}

#[test]
fn only_new_reports_in_order() {
    for c in cases("new") {
        let Value::Obj(sent) = at(&c, "sent") else { panic!("sent") };
        let sent: Vec<(String, String)> = sent.iter().map(|(k, v)| (k.clone(), v.as_str().expect("hash").into())).collect();
        let got = new_reports(&reports(at(&c, "files")), &sent);
        let want = list(at(&c, "out"));
        assert_eq!(got.len(), want.len());
        for ((report, hash), want) in got.iter().zip(want) {
            assert_eq!((report.name.as_str(), report.text.as_str(), hash.as_str()), (text(want, "name"), text(want, "text"), text(want, "hash")));
        }
    }
}

struct Repo {
    replies: Value,
    calls: Vec<Value>,
}

impl ReportRepo for Repo {
    fn git(&mut self, _: &Path, args: &[&str], timeout_ms: Option<u64>) -> Result<GitOutput, String> {
        let sent = Value::Arr(args.iter().map(|a| Value::text(*a)).collect());
        self.calls.push(Value::Arr(vec![sent, timeout_ms.map_or(Value::Null, |t| Value::number(t as f64))]));
        let key = if args.contains(&"commit") { "commit" } else { args[0] };
        Ok(self.replies.get(key).map_or_else(GitOutput::default, |r| GitOutput { code: at(r, "code").as_f64().expect("code") as i32, out: text(r, "out").into() }))
    }
    fn write(&mut self, path: &str, written: &str) -> Result<(), String> {
        self.calls.push(Value::Arr(vec![Value::text(path), Value::text(written)]));
        Ok(())
    }
}

#[test]
fn syncs() {
    for c in cases("sync") {
        let mut repo = Repo { replies: at(&c, "replies").clone(), calls: Vec::new() };
        let result = match sync_reports(&mut repo, Path::new("/wt"), &reports(at(&c, "reports")), &["-c", "user.name=n"]) {
            Ok(commit) => Value::Obj(vec![("commit".into(), commit.map_or(Value::Null, Value::text))]),
            Err(e) => Value::Obj(vec![("error".into(), Value::text(e))]),
        };
        assert_eq!(&result, at(&c, "result"), "{}", text(&c, "why"));
        assert_eq!(Value::Arr(repo.calls), *at(&c, "calls"), "{}", text(&c, "why"));
    }
}
