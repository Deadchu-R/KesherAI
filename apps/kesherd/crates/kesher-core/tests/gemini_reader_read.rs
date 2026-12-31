//! R262: replays the steps of `gemini-reader-read.identity.test.ts`.

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::AtomicBool;

use kesher_base::json::Value;
use kesher_core::gemini_reader_2::GeminiChat;
use kesher_core::gemini_reader_4::Page;
use kesher_core::gemini_reader_pick::PickedChat;
use kesher_core::gemini_reader_read::{ReadOutcome, ReaderSaves};
use kesher_core::gemini_reader_state::{GeminiReader, ReaderStore};
use kesher_core::gemini_reader_tab::{ReaderBrowser, ReaderTab, TabPage};
use kesher_core::gemini_small::AgentDesign;
use kesher_core::local_time::Zone;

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

fn chat(v: &Value) -> GeminiChat {
    GeminiChat { id: text(v, "id"), title: text(v, "title"), url: text(v, "url") }
}

fn strings(l: &[String]) -> Value {
    Value::Arr(l.iter().map(|s| Value::text(s.clone())).collect())
}

#[derive(Default)]
struct Disk {
    file: Option<String>,
    logs: Vec<String>,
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
        true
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
    fn read_hidden(&mut self, _url: &str) -> Result<Option<TabPage>, String> {
        Ok(self.0.get("url").is_some().then(|| TabPage { page: page(&self.0), ..TabPage::default() }))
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

struct Saves(Vec<Value>);

impl Saves {
    fn call(&mut self, parts: &[&str]) {
        self.0.push(strings(&parts.iter().map(|p| (*p).to_owned()).collect::<Vec<_>>()));
    }
}

impl ReaderSaves<Store> for Saves {
    fn zone(&self) -> &dyn Zone {
        &Winter
    }
    fn save_research(&mut self, _r: &mut GeminiReader<Store>, title: &str, text: &str, by_agent: bool) -> Result<String, String> {
        if title.contains("THROW") {
            return Err("disk full".to_owned());
        }
        self.call(&["research", title, text, &by_agent.to_string()]);
        Ok(format!("saved {title}"))
    }
    fn save_batch(&mut self, _r: &mut GeminiReader<Store>, ids: &[i64], answer: &str) -> Result<(Vec<String>, bool), String> {
        let joined: Vec<String> = ids.iter().map(ToString::to_string).collect();
        self.call(&["batch", &joined.join(","), answer]);
        Ok((ids.iter().map(|n| format!("made {n}")).collect(), answer.contains("LATER")))
    }
    fn save_plan(&mut self, _r: &mut GeminiReader<Store>, title: &str, text: &str) -> Result<Option<String>, String> {
        self.call(&["plan", title, text]);
        Ok((!title.contains("nomodel")).then(|| format!("plan {title}")))
    }
    fn save_design(&mut self, _r: &mut GeminiReader<Store>, title: &str, report: &str) -> Result<(), String> {
        self.call(&["design", title, report]);
        Ok(())
    }
    fn mark_agent_done(&mut self, _r: &mut GeminiReader<Store>, agent: &str, id: u32, title: &str) -> Result<(), String> {
        self.call(&["done", agent, &id.to_string(), title]);
        Ok(())
    }
    fn design_from_chat(&mut self, d: &AgentDesign) -> bool {
        let mut parts = vec!["design from chat", d.id.as_str(), d.title.as_str(), d.notes.as_str()];
        parts.extend(d.pages.iter().map(String::as_str));
        self.call(&parts);
        d.id != "bad"
    }
}

fn outcome<T>(r: Result<ReadOutcome<T>, String>, value: impl FnOnce(T) -> Value) -> Value {
    match r {
        Ok(ReadOutcome::SignedOut) => Value::text("signed-out".to_owned()),
        Ok(ReadOutcome::Read(x)) => value(x),
        Err(e) => Value::text(format!("error: {e}")),
    }
}

#[test]
fn replays_the_typescript_cases() {
    let fixture = include_str!("fixtures/gemini_reader_read.jsonl");
    let mut count = 0;
    for line in fixture.lines().filter(|l| !l.is_empty()) {
        let c = Value::parse(line).expect("a case");
        let name = text(&c, "name");
        let disk = Rc::new(RefCell::new(Disk { file: c.get("state").map(Value::write), logs: Vec::new() }));
        let mut reader = GeminiReader::new(Store(disk.clone()), PathBuf::from("/nowhere/reader.json"), PathBuf::from("/nowhere"));
        reader.view();
        for (i, (step, seen)) in list(c.get("steps")).iter().zip(list(c.get("seen"))).enumerate() {
            let stop = AtomicBool::new(matches!(step.get("stopped"), Some(Value::Bool(true))));
            let mut browser = Browser(step.get("hidden").cloned().unwrap_or(Value::Null));
            let mut saves = Saves(Vec::new());
            let raw = step.get("chat").expect("a chat");
            let target: GeminiChat = chat(raw);
            let result = match text(step, "op").as_str() {
                "chat" => {
                    let own = raw.get("page").map(|p| TabPage { page: page(p), ..TabPage::default() });
                    let picked = PickedChat { chat: target, sidebar: text(raw, "sidebar"), page: own };
                    let plan = matches!(step.get("plan"), Some(Value::Bool(true)));
                    outcome(reader.read_chat(&mut browser, &mut saves, &picked, plan, &stop), |l| l.map_or(Value::Null, Value::text))
                }
                "mega" => outcome(reader.read_mega(&mut browser, &mut saves, &target, &stop), |l| strings(&l)),
                _ => outcome(reader.read_agent_chat(&mut browser, &mut saves, &target, &stop), |l| strings(&l)),
            };
            let at = format!("{name} step {i}");
            let mut logs = std::mem::take(&mut disk.borrow_mut().logs);
            if let Some(n) = logs.iter().position(|l| l == "agents changed") {
                logs.remove(n);
                saves.call(&["agents changed"]);
            }
            assert_eq!(result.write(), text(seen, "result"), "{at}: result");
            assert_eq!(Value::Arr(saves.0).write(), seen.get("calls").expect("calls").write(), "{at}: calls");
            assert_eq!(reader.view().write(), text(seen, "view"), "{at}: view");
            assert_eq!(strings(&logs).write(), seen.get("logs").expect("logs").write(), "{at}: logs");
            count += 1;
        }
    }
    assert!(count >= 40);
}
