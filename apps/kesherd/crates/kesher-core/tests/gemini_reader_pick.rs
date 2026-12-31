//! R261: replays the steps of `gemini-reader-pick.identity.test.ts`.

use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::AtomicBool;

use kesher_base::json::Value;
use kesher_core::gemini_reader_2::GeminiChat;
use kesher_core::gemini_reader_4::Page;
use kesher_core::gemini_reader_pick::{Picked, PickedChat};
use kesher_core::gemini_reader_state::{GeminiReader, ReaderStore};
use kesher_core::gemini_reader_tab::{ReaderBrowser, ReaderTab, TabPage};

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

fn object(m: Vec<(&str, Value)>) -> Value {
    Value::Obj(m.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
}

fn strings(l: &[String]) -> Value {
    Value::Arr(l.iter().map(|s| Value::text(s.clone())).collect())
}

fn chat_value(c: &GeminiChat) -> Vec<(&'static str, Value)> {
    vec![("id", Value::text(c.id.clone())), ("title", Value::text(c.title.clone())), ("url", Value::text(c.url.clone()))]
}

fn picked_value(c: &PickedChat) -> Value {
    let mut m = chat_value(&c.chat);
    m.push(("sidebar", Value::text(c.sidebar.clone())));
    if let Some(p) = &c.page {
        m.push(("page", object(vec![("url", Value::text(p.page.url.clone())), ("text", Value::text(p.page.text.clone())), ("elements", strings(&p.page.elements))])));
    }
    object(m)
}

fn result_value(p: Option<Picked>) -> Value {
    let Some(p) = p else { return Value::text("signed-out".to_owned()) };
    let chats = |l: &[GeminiChat]| Value::Arr(l.iter().map(|c| object(chat_value(c))).collect());
    let mut m = vec![("research", Value::Arr(p.research.iter().map(picked_value).collect()))];
    m.extend(p.plan.as_ref().map(|c| ("plan", picked_value(c))));
    m.push(("mega", chats(&p.mega)));
    m.push(("agents", chats(&p.agents)));
    object(m)
}

#[derive(Default)]
struct Disk {
    file: Option<String>,
    logs: Vec<String>,
}

struct Store(Rc<RefCell<Disk>>);

impl ReaderStore for Store {
    fn now(&self) -> f64 {
        1000.0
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
    fn notify(&mut self, title: &str, body: &str) {
        self.0.borrow_mut().logs.push(format!("notify {title} | {body}"));
    }
}

struct Browser(Value);

impl ReaderBrowser for Browser {
    fn read_hidden(&mut self, url: &str) -> Result<Option<TabPage>, String> {
        let found = self.0.get(url.rsplit('/').next().unwrap_or_default()).filter(|p| p.get("url").is_some());
        Ok(found.map(|p| TabPage { page: page(p), ..TabPage::default() }))
    }
    fn open(&mut self, _url: &str) -> Option<Box<dyn ReaderTab>> {
        None
    }
    fn sleep(&mut self, _ms: u64) {}
}

#[test]
fn replays_the_typescript_cases() {
    let fixture = include_str!("fixtures/gemini_reader_pick.jsonl");
    let mut count = 0;
    for line in fixture.lines().filter(|l| !l.is_empty()) {
        let c = Value::parse(line).expect("a case");
        let name = text(&c, "name");
        let disk = Rc::new(RefCell::new(Disk { file: c.get("state").and_then(Value::as_str).map(str::to_owned), logs: Vec::new() }));
        let mut browser = Browser(c.get("pages").cloned().expect("pages"));
        let mut reader = GeminiReader::new(Store(disk.clone()), PathBuf::from("/nowhere/reader.json"), PathBuf::from("/nowhere"));
        reader.view();
        for (i, (step, seen)) in list(c.get("steps")).iter().zip(list(c.get("seen"))).enumerate() {
            let stop = AtomicBool::new(matches!(step.get("stopped"), Some(Value::Bool(true))));
            if let Some(n) = step.get("plainOpens").and_then(Value::as_f64) {
                reader.set_plain_opens(n as usize);
            }
            let why = step.get("why").and_then(Value::as_str);
            let target = step.get("chat").map(chat);
            let result = match text(step, "op").as_str() {
                "pick" => {
                    let chats: Vec<GeminiChat> = list(step.get("chats")).iter().map(chat).collect();
                    result_value(reader.pick_chats(&mut browser, &chats, &stop))
                }
                "stale" => Value::Bool(reader.stale_read(&text(step, "id"), &page(step.get("page").expect("a page")))),
                "note" => {
                    let sidebar = text(step.get("chat").expect("a chat"), "sidebar");
                    reader.note(&PickedChat { chat: target.expect("a chat"), sidebar, page: None }, why.expect("why"));
                    Value::Null
                }
                "skipped" => {
                    reader.skipped(&target.expect("a chat"), why.expect("why"));
                    Value::Null
                }
                "readState" => {
                    reader.read_state(&target.expect("a chat"), why);
                    Value::Null
                }
                "needSignIn" => reader.need_sign_in(),
                _ => reader.finish(),
            };
            let at = format!("{name} step {i}");
            assert_eq!(result.write(), text(seen, "result"), "{at}: result");
            assert_eq!(reader.view().write(), text(seen, "view"), "{at}: view");
            assert_eq!(disk.borrow().file.as_deref(), seen.get("file").and_then(Value::as_str), "{at}: file");
            assert_eq!(strings(&std::mem::take(&mut disk.borrow_mut().logs)).write(), seen.get("logs").expect("logs").write(), "{at}: logs");
            count += 1;
        }
    }
    assert!(count >= 30);
}
