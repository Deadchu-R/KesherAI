//! R263: replays the steps of `gemini-reader-run.identity.test.ts`.

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::AtomicBool;

use kesher_base::json::Value;
use kesher_core::gemini_reader_4::Page;
use kesher_core::gemini_reader_read::ReaderSaves;
use kesher_core::gemini_reader_run::ReaderRunHooks;
use kesher_core::gemini_reader_state::{GeminiReader, ReaderStore};
use kesher_core::gemini_reader_tab::{ReaderBrowser, ReaderTab, TabPage};
use kesher_core::gemini_small::AgentDesign;
use kesher_core::local_time::Zone;
use kesher_core::research_notify::{Lang, Note};

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_owned()
}

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn page(v: &Value) -> Page {
    let elements = list(v.get("elements")).iter().filter_map(Value::as_str).map(str::to_owned).collect();
    Page { url: text(v, "url"), text: text(v, "text"), elements }
}



fn strings(l: &[String]) -> Value {
    Value::Arr(l.iter().map(|s| Value::text(s.clone())).collect())
}

#[derive(Default)]
struct Disk {
    file: Option<String>,
    logs: Vec<String>,
    no_pane: bool,
}

struct Store(Rc<RefCell<Disk>>);

impl ReaderStore for Store {
    fn now(&self) -> f64 {
        1_768_003_200_000.0
    }
    fn read(&self, path: &Path) -> Option<String> {
        path.ends_with("reader.json").then(|| self.0.borrow().file.clone()).flatten()
    }
    fn is_dir(&self, _path: &Path) -> bool {
        false
    }
    fn write(&mut self, _path: &Path, text: &str) -> Result<(), String> {
        self.0.borrow_mut().file = Some(text.to_owned());
        Ok(())
    }
    fn pane(&self) -> bool {
        !self.0.borrow().no_pane
    }
    fn log(&mut self, line: &str) {
        self.0.borrow_mut().logs.push(line.to_owned());
    }
    fn agents_changed(&mut self) {
        self.0.borrow_mut().logs.push("agents changed".to_owned());
    }
    fn notify(&mut self, title: &str, body: &str) {
        self.0.borrow_mut().logs.push(format!("notify {title} | {body}"));
    }
}

struct Browser(Value);

impl ReaderBrowser for Browser {
    fn read_hidden(&mut self, url: &str) -> Result<Option<TabPage>, String> {
        let found = self.0.get(url).or_else(|| self.0.get(url.rsplit('/').next().unwrap_or_default()));
        if found.and_then(Value::as_str) == Some("fail") {
            return Err("no network ".repeat(30));
        }
        Ok(found.filter(|p| p.get("url").is_some()).map(|p| TabPage { page: page(p), ..TabPage::default() }))
    }
    fn open(&mut self, _url: &str) -> Option<Box<dyn ReaderTab>> {
        None
    }
    fn sleep(&mut self, _ms: u64) {}
}

/// Israel in January.
struct Winter;

impl Zone for Winter {
    fn offset_minutes(&self, _utc_ms: f64) -> f64 {
        120.0
    }
}

const NOW: f64 = 1_768_003_200_000.0;

struct Hooks(Rc<RefCell<Disk>>, String);

impl Hooks {
    fn log(&self, line: String) {
        self.0.borrow_mut().logs.push(line);
    }
}

/// A saved result goes into the state as R258 will put it there.
fn add(reader: &mut GeminiReader<Store>, key: &str, value: Value) {
    reader.put_for_test(key, value);
}

impl ReaderSaves<Store> for Hooks {
    fn zone(&self) -> &dyn Zone {
        &Winter
    }
    fn save_research(&mut self, reader: &mut GeminiReader<Store>, title: &str, _text: &str, _by_agent: bool) -> Result<String, String> {
        if title.contains("THROW") {
            return Err("disk full".to_owned());
        }
        let tasks = title.len() % 3;
        let view = reader.view();
        let mut results = list(view.get("results")).to_vec();
        results.push(Value::Obj([("title", Value::text(title.to_owned())), ("at", Value::number(NOW)), ("tasks", Value::number(tasks as f64))].map(|(k, v)| (k.to_owned(), v)).into()));
        add(reader, "results", Value::Arr(results));
        Ok(format!("saved {title}"))
    }
    fn save_batch(&mut self, _r: &mut GeminiReader<Store>, _ids: &[i64], _answer: &str) -> Result<(Vec<String>, bool), String> {
        Ok((Vec::new(), false))
    }
    fn save_plan(&mut self, reader: &mut GeminiReader<Store>, title: &str, _text: &str) -> Result<Option<String>, String> {
        add(reader, "plan", Value::Obj([("title", Value::text(title.to_owned())), ("at", Value::number(NOW)), ("items", Value::number(2.0))].map(|(k, v)| (k.to_owned(), v)).into()));
        Ok(Some(format!("plan {title}")))
    }
    fn save_design(&mut self, _r: &mut GeminiReader<Store>, _title: &str, _report: &str) -> Result<(), String> {
        Ok(())
    }
    fn mark_agent_done(&mut self, _r: &mut GeminiReader<Store>, _agent: &str, _id: u32, _title: &str) -> Result<(), String> {
        Ok(())
    }
    fn design_from_chat(&mut self, _d: &AgentDesign) -> bool {
        false
    }
}

impl ReaderRunHooks<Store> for Hooks {
    fn check_notes(&mut self, _r: &mut GeminiReader<Store>) -> Result<bool, String> {
        self.log("check notes".to_owned());
        Ok(self.1.contains("told"))
    }
    fn refill(&mut self, _r: &mut GeminiReader<Store>) -> Result<(), String> {
        self.log("refill".to_owned());
        if self.1.contains("fails") {
            return Err("no model".to_owned());
        }
        Ok(())
    }
    fn lang(&self) -> Option<Lang> {
        None
    }
    fn tell(&mut self, _r: &mut GeminiReader<Store>, n: &Note) {
        self.log(format!("tell {} | {} | {}", n.title, n.body, n.path));
    }
}

#[test]
fn replays_the_typescript_cases() {
    let fixture = include_str!("fixtures/gemini_reader_run.jsonl");
    let mut count = 0;
    for line in fixture.lines().filter(|l| !l.is_empty()) {
        let c = Value::parse(line).expect("a case");
        let name = text(&c, "name");
        let no_pane = matches!(c.get("pane"), Some(Value::Bool(false)));
        let disk = Rc::new(RefCell::new(Disk { file: c.get("state").map(Value::write), logs: Vec::new(), no_pane }));
        let mut reader = GeminiReader::new(Store(disk.clone()), PathBuf::from("/nowhere/reader.json"), PathBuf::from("/nowhere"));
        reader.view();
        for (i, (step, seen)) in list(c.get("steps")).iter().zip(list(c.get("seen"))).enumerate() {
            let stop = AtomicBool::new(matches!(step.get("stopped"), Some(Value::Bool(true))));
            let mut browser = Browser(step.get("pages").cloned().expect("pages"));
            let mut hooks = Hooks(disk.clone(), name.clone());
            if text(step, "op") == "due" {
                reader.due(&mut browser, &mut hooks, &stop);
            } else {
                reader.run_now(&mut browser, &mut hooks, &stop);
            }
            let at = format!("{name} step {i}");
            assert_eq!(reader.view().write(), text(seen, "view"), "{at}: view");
            assert_eq!(strings(&std::mem::take(&mut disk.borrow_mut().logs)).write(), seen.get("logs").expect("logs").write(), "{at}: logs");
            count += 1;
        }
    }
    assert!(count >= 20);
}
