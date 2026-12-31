//! Replays what the TypeScript `Journal` did with a fake model (`fixtures/journal-summarize.gen.mjs`).

use kesher_core::journal_summarize::{JournalModel, Summarizer, SummaryHost};
use kesher_core::json::Value;
use std::cell::{Cell, RefCell};
use std::sync::atomic::AtomicBool;

struct Fake<'a> {
    case: &'a Value,
    now: f64,
    ids: Cell<u32>,
    calls: RefCell<Vec<Value>>,
    entities: RefCell<Value>,
    insights: RefCell<Option<String>>,
    meeting: RefCell<Option<String>>,
}

fn string(case: &Value, key: &str) -> Option<String> {
    case.get(key).and_then(Value::as_str).map(String::from)
}

impl SummaryHost for Fake<'_> {
    fn captures(&self, _: &str) -> Vec<Value> {
        match self.case.get("caps") {
            Some(Value::Arr(caps)) => caps.clone(),
            _ => vec![],
        }
    }
    fn read_insights(&self, _: &str) -> Option<String> {
        self.insights.borrow().clone()
    }
    fn write_insights(&self, _: &str, text: &str) -> Result<(), String> {
        *self.insights.borrow_mut() = Some(text.into());
        Ok(())
    }
    fn meeting(&self, _: &str, _: &str) -> Option<Value> {
        self.meeting.borrow().as_deref().and_then(Value::parse)
    }
    fn save_meeting(&self, _: &str, meeting: &Value) -> Result<(), String> {
        *self.meeting.borrow_mut() = Some(meeting.write());
        Ok(())
    }
    fn add_entities(&self, _: &str, found: &[Value], t: f64) -> Result<(), String> {
        *self.entities.borrow_mut() = Value::Obj(vec![("found".into(), Value::Arr(found.to_vec())), ("t".into(), Value::number(t))]);
        Ok(())
    }
    fn model(&self) -> Option<JournalModel> {
        let m = self.case.get("model")?;
        Some(JournalModel { id: string(m, "id")?, local: m.get("local") == Some(&Value::Bool(true)) })
    }
    fn turn(&self, system: &str, user: &str, _: u64) -> Result<String, String> {
        self.calls.borrow_mut().push(Value::Arr(vec![Value::text(system), Value::text(user)]));
        match string(self.case, "fail") {
            Some(error) => Err(error),
            None => Ok(string(self.case, "answer").unwrap_or_default()),
        }
    }
    fn new_id(&self) -> String {
        self.ids.set(self.ids.get() + 1);
        format!("id-{}", self.ids.get())
    }
    fn now_ms(&self) -> f64 {
        self.now
    }
    fn offset(&self, _: f64) -> i32 {
        120
    }
}

/// The same JSON value, whatever its spacing.
fn same(got: Option<&str>, want: Option<&Value>, name: &str) {
    let want = want.and_then(Value::as_str).map(|t| Value::parse(t).unwrap().write());
    assert_eq!(got.map(|t| Value::parse(t).unwrap().write()), want, "{name}");
}

#[test]
fn matches_the_typescript() {
    let fixture = Value::parse(include_str!("fixtures/journal-summarize.json")).unwrap();
    let now = fixture.get("now").and_then(Value::as_f64).unwrap();
    let Some(Value::Arr(cases)) = fixture.get("cases") else { panic!("no cases") };
    for case in cases {
        let name = string(case, "name").unwrap();
        let meeting = case.get("meeting").filter(|m| **m != Value::Null).map(Value::write);
        let host = Fake {
            case,
            now,
            ids: Cell::new(0),
            calls: RefCell::default(),
            entities: RefCell::new(Value::Null),
            insights: RefCell::new(string(case, "insights")),
            meeting: RefCell::new(meeting),
        };
        let busy = AtomicBool::new(false);
        let journal = Summarizer { host: &host, allow_cloud: case.get("allowCloud") == Some(&Value::Bool(true)), busy: &busy };
        let done = if string(case, "op").as_deref() == Some("summarize") {
            journal.summarize("2030-03-17", case.get("force") == Some(&Value::Bool(true)))
        } else {
            journal.finish_meeting("2030-03-17", &"a".repeat(36))
        };
        match done {
            // Byte for byte: the order of the members too.
            Ok(v) => assert_eq!(Some(v.write()), string(case, "result"), "{name}"),
            Err(e) => assert_eq!(Some(e), string(case, "error"), "{name}"),
        }
        assert_eq!(case.get("calls"), Some(&Value::Arr(host.calls.take())), "{name}");
        assert_eq!(case.get("entities"), Some(&*host.entities.borrow()), "{name}");
        assert_eq!(host.insights.borrow().clone(), string(case, "after"), "{name}");
        same(host.meeting.borrow().as_deref(), case.get("meetingAfter"), &name);
    }
}
