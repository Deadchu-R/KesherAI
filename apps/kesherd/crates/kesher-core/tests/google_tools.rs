//! `google_tools` gives what packages/core/src/google-tools.ts gives.

use std::cell::{Cell, RefCell};

use kesher_base::json::Value;
use kesher_core::docx_read::data_url_image;
use kesher_core::google_tools::*;
use kesher_core::local_time::Zone;

struct Utc;
impl Zone for Utc {
    fn offset_minutes(&self, _: f64) -> f64 {
        0.0
    }
}

struct Fake<'a> {
    case: &'a Value,
    has: Vec<String>,
    connected: bool,
    calls: RefCell<Vec<Value>>,
    answered: Cell<usize>,
    failed: Cell<usize>,
}

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or(&Value::Null)
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    get(v, key).as_str().unwrap_or("")
}

fn arr(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => &[],
    }
}

fn row(items: &[&str]) -> Vec<Value> {
    items.iter().map(|s| Value::text(*s)).collect()
}

impl Google for Fake<'_> {
    fn has(&self, service: &str) -> bool {
        self.has.iter().any(|s| s == service)
    }
    fn connected(&self) -> bool {
        self.connected
    }
    fn base(&self, service: &str) -> String {
        format!("https://{service}.test")
    }
    fn upload_base(&self) -> String {
        "https://up.test".into()
    }
    fn api(&self, url: &str, body: Option<(&str, &str)>) -> Result<Value, String> {
        let mut call = row(&["api", url]);
        if let Some((kind, text)) = body {
            call.extend(row(&[kind, text]));
        }
        self.calls.borrow_mut().push(Value::Arr(call));
        let n = self.answered.replace(self.answered.get() + 1);
        Ok(arr(get(self.case, "answers"))[n].clone())
    }
    fn raw(&self, url: &str) -> Result<Vec<u8>, String> {
        self.calls.borrow_mut().push(Value::Arr(row(&["raw", url])));
        let data = str_of(self.case, "raw");
        Ok(data_url_image(&format!("data:image/x;base64,{data}")).map(|i| i.data).unwrap_or_default())
    }
    fn pages(&self, _: &[u8], name: &str, budget: usize) -> Result<Pages, String> {
        assert_eq!((name, budget), ("Report.docx", 40_000));
        let p = get(self.case, "pages");
        let n = |key| get(p, key).as_f64().unwrap() as usize;
        let pdf = matches!(get(p, "pdf"), Value::Bool(true));
        Ok(Pages { text: str_of(p, "text").into(), last: n("last"), total: n("total"), pdf })
    }
    fn ensure_folder(&self, name: &str, fresh: bool) -> Result<String, String> {
        let mut call = row(&["folder", name]);
        call.push(Value::Bool(fresh));
        self.calls.borrow_mut().push(Value::Arr(call));
        Ok(if fresh { "new" } else { "old" }.into())
    }
    fn upload_file(&self, path: &str, folder: &str, progress: &mut dyn FnMut(f64, f64)) -> Result<(f64, String), String> {
        self.calls.borrow_mut().push(Value::Arr(row(&["upload", path, folder])));
        let n = self.failed.replace(self.failed.get() + 1);
        if let Some(error) = arr(get(self.case, "fails")).get(n) {
            return Err(error.as_str().unwrap_or("").into());
        }
        for sent in [1.0, 2_000_000.0, 2_100_000.0, 20_971_520.0] {
            progress(sent, 20_971_520.0);
        }
        Ok((20_971_520.0, "LINK".into()))
    }
    fn now_ms(&self) -> f64 {
        get(self.case, "now").as_f64().unwrap_or(0.0)
    }
    fn zone(&self) -> &dyn Zone {
        &Utc
    }
    fn zone_name(&self) -> String {
        str_of(self.case, "zone").into()
    }
}

#[test]
fn same_as_typescript() {
    for (n, line) in include_str!("fixtures/google_tools.jsonl").lines().enumerate() {
        let case = Value::parse(line).unwrap();
        let expected = get(&case, "expected");
        let tools = str_of(&case, "op") == "tools";
        let all = ["gmail", "calendar", "drive"].map(String::from).to_vec();
        let fake = Fake {
            case: &case,
            has: if tools { arr(get(&case, "has")).iter().filter_map(|s| s.as_str().map(Into::into)).collect() } else { all },
            connected: !tools || matches!(get(&case, "connected"), Value::Bool(true)),
            calls: RefCell::default(),
            answered: Cell::new(0),
            failed: Cell::new(0),
        };
        let got = match str_of(&case, "op") {
            "text" => Value::text(gmail_text(case.get("part"))),
            "mail" => {
                let m = get(&case, "mail");
                let some = |key| m.get(key).and_then(Value::as_str);
                Value::text(raw_email(str_of(m, "to"), str_of(m, "subject"), str_of(m, "body"), some("cc"), some("inReplyTo")))
            }
            "tools" => google_tools(&fake),
            _ => {
                let (name, input) = (str_of(&case, "name"), get(&case, "input"));
                let shown = preview(name, input).map_or(Value::Null, Value::text);
                assert_eq!(shown.write(), get(&case, "preview").write(), "case {n}");
                let mut progress = Vec::new();
                let result = run(&fake, name, input, &mut |s| progress.push(Value::text(s))).unwrap();
                let first = match result {
                    Ok(text) => ("ok".to_string(), Value::text(text)),
                    Err(e) => ("error".to_string(), Value::text(e)),
                };
                let calls = Value::Arr(fake.calls.borrow().clone());
                Value::Obj(vec![first, ("progress".into(), Value::Arr(progress)), ("calls".into(), calls)])
            }
        };
        assert_eq!(got.write(), expected.write(), "case {n}");
    }
}
