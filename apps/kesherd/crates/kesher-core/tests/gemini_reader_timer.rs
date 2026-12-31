//! R264: replays the cases of `gemini-reader-timer.identity.test.ts`.

use std::cell::RefCell;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};

use kesher_base::json::Value;
use kesher_core::gemini_reader_4::Page;
use kesher_core::gemini_reader_7::{reader_status, ReaderViews};
use kesher_core::gemini_reader_state::{GeminiReader, ReaderStore};
use kesher_core::gemini_reader_tab::{ReaderBrowser, ReaderTab, Scroll, TabPage};
use kesher_core::gemini_reader_timer::ReaderTimers;

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_owned()
}

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn tab_page(v: &Value) -> TabPage {
    let elements = list(v.get("elements")).iter().filter_map(Value::as_str).map(str::to_owned).collect();
    TabPage { page: Page { url: text(v, "url"), text: text(v, "text"), elements }, tab_id: v.get("tabId").and_then(Value::as_f64), wc: None }
}

type Calls = Rc<RefCell<Vec<String>>>;

struct Store(Calls, bool);

impl ReaderStore for Store {
    fn now(&self) -> f64 {
        1000.0
    }
    fn read(&self, _path: &Path) -> Option<String> {
        None
    }
    fn is_dir(&self, _path: &Path) -> bool {
        false
    }
    fn write(&mut self, _path: &Path, _text: &str) -> Result<(), String> {
        Ok(())
    }
    fn pane(&self) -> bool {
        self.1
    }
    fn log(&mut self, line: &str) {
        self.0.borrow_mut().push(format!("log {line}"));
    }
}

struct Tab(Calls, TabPage, VecDeque<Value>);

impl ReaderTab for Tab {
    fn page(&self) -> TabPage {
        self.1.clone()
    }
    fn click(&mut self, _element: u64) -> Option<TabPage> {
        None
    }
    fn scroll(&mut self, _to: Scroll) -> Option<TabPage> {
        None
    }
    fn read(&mut self) -> Option<TabPage> {
        self.0.borrow_mut().push("read".to_owned());
        self.2.pop_front().filter(|r| r.get("url").is_some()).map(|r| tab_page(&r))
    }
    fn close(&mut self) {
        self.0.borrow_mut().push("close".to_owned());
    }
}

struct Browser(Calls, Value);

impl ReaderBrowser for Browser {
    fn read_hidden(&mut self, url: &str) -> Result<Option<TabPage>, String> {
        self.0.borrow_mut().push(format!("hidden {url}"));
        let reply = self.1.get("hidden").cloned().unwrap_or(Value::Null);
        match reply.get("fail").and_then(Value::as_str) {
            Some(e) => Err(e.to_owned()),
            None => Ok(reply.get("url").is_some().then(|| tab_page(&reply))),
        }
    }
    fn open(&mut self, url: &str) -> Option<Box<dyn ReaderTab>> {
        let tab = self.1.get("tab")?;
        self.0.borrow_mut().push(format!("open {url}"));
        Some(Box::new(Tab(self.0.clone(), tab_page(tab.get("page")?), list(tab.get("reads")).iter().cloned().collect())))
    }
    fn sleep(&mut self, _ms: u64) {}
    fn open_gemini(&mut self) -> Option<Result<(), String>> {
        let how = text(&self.1, "gemini");
        (how != "none").then(|| {
            self.0.borrow_mut().push("open gemini".to_owned());
            if how == "fail" {
                Err("no window".to_owned())
            } else {
                Ok(())
            }
        })
    }
}

struct Timers(Calls);

impl ReaderTimers for Timers {
    fn due_every(&mut self, ms: u64) {
        self.0.borrow_mut().push(format!("every {ms}"));
    }
    fn backfill_after(&mut self, ms: u64) {
        self.0.borrow_mut().push(format!("after {ms}"));
    }
    fn cancel_due(&mut self) {
        self.0.borrow_mut().push("cancel".to_owned());
    }
}

fn reader(calls: &Calls, pane: bool) -> GeminiReader<Store> {
    GeminiReader::new(Store(calls.clone(), pane), PathBuf::from("/nowhere/reader.json"), PathBuf::from("/nowhere"))
}

#[test]
fn replays_the_typescript_cases() {
    let fixture = include_str!("fixtures/gemini_reader_timer.jsonl");
    let mut count = 0;
    for line in fixture.lines().filter(|l| !l.is_empty()) {
        let c = Value::parse(line).expect("a case");
        let name = text(&c, "name");
        let calls: Calls = Calls::default();
        let mut browser = Browser(calls.clone(), c.clone());
        let mut reader = reader(&calls, !matches!(c.get("pane"), Some(Value::Bool(false))));
        reader.set_running_for_test(matches!(c.get("running"), Some(Value::Bool(true))));
        let stop = AtomicBool::new(false);
        let error = |status: Option<u16>, message: String| Value::Obj(vec![("status".to_owned(), status.map_or(Value::Null, |s| Value::number(f64::from(s)))), ("message".to_owned(), Value::text(message))]);
        let result = match text(&c, "op").as_str() {
            "probe" => reader.probe(&mut browser, c.get("id").unwrap_or(&Value::Null), &stop).unwrap_or_else(|e| error(e.status, e.message)),
            "openGemini" => reader.open_gemini(&mut browser).map_or_else(|e| error(e.status, e.message), |()| Value::Null),
            _ => {
                for step in list(c.get("steps")) {
                    let mut timers = Timers(calls.clone());
                    if step.as_str() == Some("start") {
                        reader.start(&mut timers);
                    } else {
                        reader.stop(&mut timers, &stop);
                        assert!(stop.load(Ordering::Relaxed));
                    }
                }
                Value::Null
            }
        };
        assert_eq!(result.write(), text(&c, "result"), "{name}: result");
        let made = Value::Arr(calls.borrow().iter().map(|s| Value::text(s.clone())).collect());
        assert_eq!(made.write(), c.get("calls").expect("calls").write(), "{name}: calls");
        count += 1;
    }
    assert!(count >= 21);
}

#[test]
fn the_reader_tool_reads_the_real_reader() {
    let shared = RefCell::new(reader(&Calls::default(), true));
    assert_eq!(shared.view().get("status").and_then(Value::as_str), Some("unknown"));
    assert!(!reader_status(&shared).write().is_empty());
}
