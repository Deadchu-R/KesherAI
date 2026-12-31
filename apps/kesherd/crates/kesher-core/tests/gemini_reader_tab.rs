//! R260: replays the scripted tab of `gemini-reader-tab.identity.test.ts`.

use std::cell::RefCell;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};

use kesher_base::json::Value;
use kesher_core::gemini_reader_2::GeminiChat;
use kesher_core::gemini_reader_4::Page;
use kesher_core::gemini_reader_state::{GeminiReader, ReaderStore};
use kesher_core::gemini_reader_tab::{open_list, read_opened, wait_loaded, ReaderBrowser, ReaderTab, Scroll, TabPage};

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
    TabPage { page: Page { url: text(v, "url"), text: text(v, "text"), elements }, tab_id: v.get("tabId").and_then(Value::as_f64), wc: v.get("wc").and_then(Value::as_f64) }
}

fn page_value(p: &TabPage) -> Value {
    let mut m = vec![
        ("url".to_owned(), Value::text(p.page.url.clone())),
        ("text".to_owned(), Value::text(p.page.text.clone())),
        ("elements".to_owned(), Value::Arr(p.page.elements.iter().map(|e| Value::text(e.clone())).collect())),
    ];
    m.extend(p.tab_id.map(|n| ("tabId".to_owned(), Value::number(n))));
    m.extend(p.wc.map(|n| ("wc".to_owned(), Value::number(n))));
    Value::Obj(m)
}

#[derive(Default)]
struct Script {
    calls: Vec<String>,
    logs: Vec<String>,
    replies: VecDeque<Value>,
    stop: Rc<AtomicBool>,
}

type Shared = Rc<RefCell<Script>>;

struct Tab(Shared, Value);

impl Tab {
    fn next(&mut self, call: String) -> Option<TabPage> {
        let mut s = self.0.borrow_mut();
        s.calls.push(call);
        let reply = s.replies.pop_front()?;
        if reply.get("stop").is_some() {
            s.stop.store(true, Ordering::Relaxed);
        }
        reply.get("url").is_some().then(|| tab_page(&reply))
    }
}

impl ReaderTab for Tab {
    fn page(&self) -> TabPage {
        tab_page(&self.1)
    }
    fn click(&mut self, element: u64) -> Option<TabPage> {
        self.next(format!("click {element}"))
    }
    fn scroll(&mut self, to: Scroll) -> Option<TabPage> {
        let to = match to {
            Scroll::List => "list",
            Scroll::Top => "top",
            Scroll::Bottom => "bottom",
        };
        self.next(format!("scroll {to}"))
    }
    fn read(&mut self) -> Option<TabPage> {
        self.next("read".to_owned())
    }
    fn close(&mut self) {
        self.0.borrow_mut().calls.push("close".to_owned());
    }
}

struct Browser(Shared, Value);

impl ReaderBrowser for Browser {
    fn read_hidden(&mut self, url: &str) -> Result<Option<TabPage>, String> {
        self.0.borrow_mut().calls.push(format!("hidden {url}"));
        let reply = self.1.get("hidden").cloned().unwrap_or(Value::Null);
        match reply.get("fail").and_then(Value::as_str) {
            Some(e) => Err(e.to_owned()),
            None => Ok(reply.get("url").is_some().then(|| tab_page(&reply))),
        }
    }
    fn open(&mut self, url: &str) -> Option<Box<dyn ReaderTab>> {
        let how = text(&self.1, "open");
        if how == "none" {
            return None;
        }
        self.0.borrow_mut().calls.push(format!("open {url}"));
        let page = self.1.get("page").cloned().unwrap_or(Value::Null);
        (how != "fail").then(|| Box::new(Tab(self.0.clone(), page)) as Box<dyn ReaderTab>)
    }
    fn sleep(&mut self, _ms: u64) {}
}

struct Store(Shared);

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
        true
    }
    fn log(&mut self, line: &str) {
        self.0.borrow_mut().logs.push(line.to_owned());
    }
}

#[test]
fn replays_the_typescript_cases() {
    let fixture = include_str!("fixtures/gemini_reader_tab.jsonl");
    let mut count = 0;
    for line in fixture.lines().filter(|l| !l.is_empty()) {
        let c = Value::parse(line).expect("a case");
        let name = text(&c, "name");
        let stopped = matches!(c.get("stopped"), Some(Value::Bool(true)));
        let stop = Rc::new(AtomicBool::new(stopped));
        let script: Shared = Rc::new(RefCell::new(Script { replies: list(c.get("replies")).iter().cloned().collect(), stop: stop.clone(), ..Script::default() }));
        let page = c.get("page").map(tab_page).unwrap_or_default();
        let start = c.get("page").cloned().unwrap_or(Value::Null);
        let mut tab = Tab(script.clone(), start);
        let mut browser = Browser(script.clone(), c.clone());
        let mut reader = GeminiReader::new(Store(script.clone()), PathBuf::from("/nowhere/reader.json"), PathBuf::from("/nowhere"));
        let tail = matches!(c.get("tail"), Some(Value::Bool(true)));
        let id = "abcdef123456";
        let opens = c.get("plainOpens").and_then(Value::as_f64).unwrap_or_default() as usize;
        reader.set_plain_opens(opens);
        let result = match text(&c, "op").as_str() {
            "openList" => {
                let (p, clicked) = open_list(&mut tab, page, &stop);
                Some(Value::Obj(vec![("page".to_owned(), page_value(&p)), ("clicked".to_owned(), Value::Bool(clicked))]))
            }
            "openChat" => {
                let chat = c.get("chat").expect("a chat");
                let chat = GeminiChat { id: text(chat, "id"), title: text(chat, "title"), url: text(chat, "url") };
                reader.open_chat(&mut browser, &chat, c.get("sidebarTitle").and_then(Value::as_str), tail, &stop).map(|p| page_value(&p))
            }
            "readOpened" => read_opened(&mut tab, &mut browser, id, tail, &stop).map(|p| page_value(&p)),
            _ => {
                let before = c.get("before").map(tab_page);
                wait_loaded(&mut tab, &mut browser, id, before.as_ref().map(|b| &b.page), Some(page), &stop).map(|p| page_value(&p))
            }
        };
        let strings = |l: &[String]| Value::Arr(l.iter().map(|s| Value::text(s.clone())).collect()).write();
        let s = script.borrow();
        assert_eq!(result.unwrap_or(Value::Null).write(), c.get("result").expect("a result").write(), "{name}: result");
        assert_eq!(strings(&s.calls), c.get("calls").expect("calls").write(), "{name}: calls");
        assert_eq!(strings(&s.logs), c.get("logs").expect("logs").write(), "{name}: logs");
        assert_eq!(reader.plain_opens() as f64, c.get("opens").and_then(Value::as_f64).unwrap_or_default(), "{name}: opens");
        count += 1;
    }
    assert!(count >= 30);
}
