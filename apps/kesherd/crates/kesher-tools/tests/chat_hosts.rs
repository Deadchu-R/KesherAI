//! CP9-c: the tools of a hosted chat over their real hosts, and under the run's permission gate. Only this computer is
//! touched: temporary folders, a scripted model, and no program is installed and no page is asked.

use std::collections::VecDeque;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

use kesher_core::agent::api::{Event, ModelReply, ModelRequest, ToolCall, UndoStore};
use kesher_core::agent::safety::UNTAINTED;
use kesher_core::model_hosts::records::RunRecords;
use kesher_core::json::Value;
use kesher_core::model_hosts::tools::HostedSource;
use kesher_core::session_host::drive::ToolSource;
use kesher_core::turns::chat_run::{run_chat, ChatModel, RunPort, RunStart, RunTools};
use kesher_tools::chat_hosts::{chat_runners, SystemWeb};
use kesher_tools::system_tools::{Url, Web, WebPrefs};

fn call(name: &str, arguments: &str) -> ToolCall {
    ToolCall { id: "1".into(), name: name.into(), arguments: Value::parse(arguments).unwrap() }
}

fn names(tools: &dyn RunTools) -> Vec<String> {
    tools.specs().into_iter().map(|s| s.name).collect()
}

#[test]
fn a_folder_gets_the_tools_and_each_says_what_it_takes() {
    let folder = std::env::temp_dir().join(format!("kesher-chat-hosts-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("a.txt"), "x").unwrap();
    let path = folder.display().to_string();
    let source = HostedSource::new(chat_runners(|chat| (chat == "web").then(WebPrefs::default), |_| None));
    let mut tools = source.tools("plain", Some(&path));
    let read = ["list_files", "read_file", "read_document", "code_map", "find_symbol", "find_assets", "search"];
    let rest = ["view_image", "send_file", "open_in_chat", "ask_user", "run_command", "check_tools", "install_tool", "build_executable"];
    // Without run records there is no writing.
    assert_eq!(names(tools.as_ref()), [read.as_slice(), &rest].concat());
    assert!(names(source.tools("web", Some(&path)).as_ref()).contains(&"web_fetch".to_string()));
    let stop = AtomicBool::new(false);
    // Neither an unknown tool, nor one this host leaves to the app, nor a page without the chat's web settings.
    for name in ["write_file", "edit_file", "download_file", "web_fetch"] {
        let asked = call(name, r#"{"url":"https://example.com/","path":"b"}"#);
        assert!(tools.info(&asked).is_none() && tools.run(&asked, &stop).is_err(), "{name}");
    }
    let sent = tools.run(&call("send_file", r#"{"path":"a.txt"}"#), &stop).unwrap();
    assert!(sent.output.contains("a.txt"), "{}", sent.output);
    assert!(tools.run(&call("send_file", r#"{"path":"../a.txt"}"#), &stop).is_err());
    let risk = |name: &str| tools.info(&call(name, r#"{"name":"git","entry":"a.py","path":"a.txt"}"#)).map(|i| i.risk);
    for name in ["view_image", "read_file", "search", "find_symbol"] {
        assert_eq!(risk(name).as_deref(), Some("read"), "{name}");
    }
    assert_eq!(risk("install_tool").as_deref(), Some("exec"));
    assert_eq!(risk("build_executable").as_deref(), Some("exec"));
    assert_eq!(risk("run_command").as_deref(), Some("exec"));
    assert_eq!(risk("ask_user").as_deref(), Some("safe"));
    // A command is shown as it is on its card, and one with no command line is refused there.
    let shown = tools.info(&call("run_command", r#"{"command":"git status"}"#)).unwrap();
    assert_eq!((shown.command.as_deref(), shown.preview), (Some("git status"), Some(Ok("git status".to_string()))));
    assert!(matches!(tools.info(&call("run_command", "{}")).unwrap().preview, Some(Err(_))));
    assert!(tools.run(&call("run_command", r#"{"command":"ls","background":true}"#), &stop).unwrap_err().contains("Background"));
    for none in [None, Some("relative/folder"), Some("/no/such/folder/here")] {
        assert!(source.tools("web", none).specs().is_empty(), "{none:?}");
    }
    std::fs::remove_dir_all(&folder).unwrap();
}

#[test]
fn the_web_host_asks_only_public_https() {
    let stop = AtomicBool::new(false);
    let get = |url: &str, address: &str| SystemWeb.get(&Url::parse(url).unwrap(), &[address.to_string()], &[], 2000, &stop).map(|r| r.status);
    assert_eq!(get("http://example.com/", "93.184.216.34"), Err("only https pages are opened here".to_string()));
    for private in ["127.0.0.1", "10.0.0.1", "192.168.1.1", "169.254.169.254", "::1"] {
        assert!(get("https://example.com/", private).is_err(), "{private}");
    }
}

/// A project, a data folder and a folder outside both.
struct Places {
    root: PathBuf,
    work: PathBuf,
    data: PathBuf,
}

impl Places {
    fn new(name: &str) -> Places {
        let root = std::env::temp_dir().join(format!("kesher-chat-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (work, data) = (root.join("work"), root.join("app"));
        for folder in [&work, &data, &root.join("outside")] {
            fs::create_dir_all(folder).unwrap();
        }
        Places { root, work, data }
    }

    fn tools(&self) -> Box<dyn RunTools> {
        let data = self.data.clone();
        HostedSource::new(chat_runners(|_| None, move |chat| RunRecords::new(&data, chat))).tools("c1", Some(&self.work.display().to_string()))
    }

    fn text(&self, name: &str) -> String {
        fs::read_to_string(self.work.join(name)).unwrap()
    }
}

impl Drop for Places {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

/// The receipt's run id and what the record keeps: each file's name and its text before.
fn recorded(places: &Places, receipt: &[(String, Value)]) -> Vec<(String, Option<String>)> {
    let receipt = Value::Obj(receipt.to_vec());
    let run = receipt.get("run").and_then(Value::as_str).unwrap();
    let kept = RunRecords::new(&places.data, "c1").unwrap().load(run).unwrap().unwrap();
    kept.files.into_iter().map(|f| (PathBuf::from(f.path).file_name().unwrap().to_string_lossy().into_owned(), f.before.0)).collect()
}

#[test]
fn writes_are_refused_as_in_the_app_and_recorded_for_undo() {
    let places = Places::new("writes");
    fs::write(places.work.join("a.txt"), "one\ntwo\n").unwrap();
    fs::write(places.work.join("big.txt"), "x\n".repeat(400)).unwrap();
    let mut tools = places.tools();
    assert!(names(tools.as_ref()).windows(2).any(|w| w == ["write_file", "edit_file"]));
    let stop = AtomicBool::new(false);
    #[cfg(unix)]
    std::os::unix::fs::symlink(places.root.join("outside"), places.work.join("link")).unwrap();
    let mut refused = vec![
        ("write_file", r#"{"path":"../outside/b.txt","content":"x"}"#, "outside the project folder"),
        ("write_file", r#"{"path":"big.txt","content":"x"}"#, "would replace big.txt"),
        ("write_file", r#"{"path":"a.txt","content":"[key hidden]"}"#, "privacy guard hid"),
        ("edit_file", r#"{"path":"a.txt","old_text":"three","new_text":"x"}"#, "was not found"),
        ("edit_file", r#"{"path":"none.txt","old_text":"a","new_text":"b"}"#, "does not exist"),
    ];
    if cfg!(unix) {
        refused.push(("write_file", r#"{"path":"link/b.txt","content":"x"}"#, "outside the project folder"));
    }
    for (name, arguments, why) in refused {
        let asked = call(name, arguments);
        let info = tools.info(&asked).unwrap();
        assert_eq!(info.risk, "write");
        // Refused on the card and again when run.
        assert!(info.preview.unwrap().unwrap_err().contains(why), "{arguments}");
        assert!(tools.run(&asked, &stop).unwrap_err().contains(why), "{arguments}");
    }
    assert!(tools.receipt().is_none());
    assert_eq!(fs::read_dir(places.root.join("outside")).unwrap().count(), 0);
    let edit = call("edit_file", r#"{"path":"a.txt","old_text":"two","new_text":"2"}"#);
    assert!(tools.info(&edit).unwrap().preview.unwrap().unwrap().contains("+2"));
    assert_eq!(places.text("a.txt"), "one\ntwo\n", "a preview writes nothing");
    assert!(tools.run(&edit, &stop).unwrap().output.starts_with("Edited a.txt."));
    tools.run(&call("write_file", r#"{"path":"a.txt","content":"three\n"}"#), &stop).unwrap();
    tools.run(&call("write_file", r#"{"path":"new/c.txt","content":"c"}"#), &stop).unwrap();
    assert!(tools.run(&call("write_file", r#"{"path":"d.txt","content":"d"}"#), &AtomicBool::new(true)).is_err());
    let receipt = tools.receipt().unwrap();
    assert_eq!(recorded(&places, &receipt), [("a.txt".to_string(), Some("one\ntwo\n".to_string())), ("c.txt".to_string(), None)]);
    assert!(Value::Obj(receipt).write().contains(r#""path":"new/c.txt","kind":"new""#));
    assert!(tools.receipt().is_none(), "told once");
    assert!(RunRecords::new(&places.data, "../c1").is_none() && RunRecords::new(&places.root.join("no"), "c1").is_none());
}

#[test]
fn the_undo_record_is_saved_while_the_run_goes() {
    let places = Places::new("saved");
    fs::write(places.work.join("a.txt"), "one").unwrap();
    let mut tools = places.tools();
    let saved = || fs::read_dir(places.data.join("undo").join("c1")).unwrap().map(|e| fs::read_to_string(e.unwrap().path()).unwrap()).collect::<Vec<_>>();
    let stop = AtomicBool::new(false);
    tools.run(&call("write_file", r#"{"path":"a.txt","content":"two"}"#), &stop).unwrap();
    let after_one = saved();
    assert!(after_one.len() == 1 && after_one[0].contains(r#""before":"one""#), "{after_one:?}");
    tools.run(&call("write_file", r#"{"path":"b.txt","content":"new"}"#), &stop).unwrap();
    assert!(saved()[0].contains("b.txt"));
    // Put back by the run itself: nothing is left to undo.
    tools.run(&call("write_file", r#"{"path":"a.txt","content":"one"}"#), &stop).unwrap();
    assert!(!saved()[0].contains("a.txt"));
    fs::remove_file(places.work.join("b.txt")).unwrap();
    tools.run(&call("write_file", r#"{"path":"a.txt","content":"one"}"#), &stop).unwrap();
    assert!(saved().is_empty());
    assert!(tools.receipt().is_none());
}

#[test]
fn a_search_only_the_app_can_do_is_refused() {
    let places = Places::new("search");
    fs::write(places.work.join("a.txt"), "made-up marker\n").unwrap();
    let mut tools = places.tools();
    let stop = AtomicBool::new(false);
    assert!(tools.run(&call("search", r#"{"pattern":"mark.r"}"#), &stop).unwrap().output.contains("a.txt:1:"));
    assert!(tools.run(&call("read_file", r#"{"path":"a.txt"}"#), &stop).unwrap().output.contains("made-up marker"));
    let why = tools.run(&call("search", r#"{"pattern":"a(?=b)"}"#), &stop).unwrap_err();
    assert!(why.contains("cannot be searched here"), "{why}");
}

/// A model that makes the calls it was given, then ends.
struct Scripted(Mutex<VecDeque<ToolCall>>);

impl ChatModel for Scripted {
    fn turn(&self, _: &ModelRequest, _: &AtomicBool) -> Result<ModelReply, String> {
        let calls: Vec<ToolCall> = self.0.lock().unwrap().pop_front().into_iter().collect();
        let text = if calls.is_empty() { "Done.".to_string() } else { String::new() };
        Ok(ModelReply { text, tool_calls: calls, usage: None, truncated: None })
    }
}

/// Answers every card the same way and keeps the events.
struct Person {
    answer: &'static str,
    events: Mutex<Vec<Event>>,
}

impl RunPort for Person {
    fn event(&self, event: Event, _: bool) {
        self.events.lock().unwrap().push(event);
    }
    fn approval(&self, _: &str) -> (String, String) {
        (self.answer.to_string(), String::new())
    }
    fn answer(&self, _: &str) -> String {
        String::new()
    }
    fn steers(&self) -> Vec<String> {
        Vec::new()
    }
}

/// One run with one call: the events of it.
fn ran(places: &Places, mode: &str, answer: &'static str, asked: ToolCall) -> Vec<Event> {
    let model = Scripted(Mutex::new(VecDeque::from([asked])));
    let person = Person { answer, events: Mutex::default() };
    let now: fn() -> String = || "2027-01-02T00:00:00.000Z".to_string();
    let start = RunStart { mode: mode.into(), messages: Vec::new(), events: Vec::new(), turns: 0, now, workspace: Some(places.work.clone()), taint: UNTAINTED };
    run_chat(start, &model, places.tools(), &person, &AtomicBool::new(false));
    person.events.into_inner().unwrap()
}

#[test]
fn a_run_writes_only_past_the_gate() {
    let places = Places::new("gate");
    let write = |path: &str| call("write_file", &format!(r#"{{"path":"{path}","content":"new"}}"#));
    let kinds = |events: &[Event]| events.iter().map(|e| e.kind().to_string()).collect::<Vec<_>>();
    let has = |events: &[Event], kind: &str| kinds(events).iter().any(|k| k == kind);
    // Ask mode: a card, and nothing on "deny".
    let events = ran(&places, "ask", "deny", write("a.txt"));
    assert!(has(&events, "approval_request") && !has(&events, "receipt") && !places.work.join("a.txt").exists());
    // Plan mode: no card, no file.
    let events = ran(&places, "plan", "allow", write("a.txt"));
    assert!(!has(&events, "approval_request") && !places.work.join("a.txt").exists());
    let events = ran(&places, "ask", "allow", write("a.txt"));
    assert!(has(&events, "approval_request") && has(&events, "receipt"), "{:?}", kinds(&events));
    assert_eq!(places.text("a.txt"), "new");
    // A hosted change gets a card also where the chat's mode would not ask, and so does a command.
    for mode in ["auto", "auto-edit"] {
        let events = ran(&places, mode, "deny", write("b.txt"));
        assert!(has(&events, "approval_request") && !places.work.join("b.txt").exists(), "{mode}");
        let events = ran(&places, mode, "deny", call("run_command", r#"{"command":"echo x > e.txt"}"#));
        assert!(has(&events, "approval_request") && !places.work.join("e.txt").exists(), "{mode}");
    }
    // The version check runs programs: a card in every mode, and nothing on "deny".
    for mode in ["ask", "auto", "plan"] {
        let events = ran(&places, mode, "deny", call("check_tools", r#"{"names":["git"]}"#));
        let card = events.iter().find(|e| e.kind() == "approval_request").unwrap_or_else(|| panic!("{mode}"));
        assert_eq!(card.get("noAlways"), Some(&Value::Bool(true)), "{mode}");
        assert!(events.iter().any(|e| e.kind() == "tool_result" && e.get("ok") == Some(&Value::Bool(false))), "{mode}");
    }
    // KesherAI's own rules files are asked about with no "always".
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(places.work.join("AGENTS.md"), places.work.join("notes.txt")).unwrap();
        fs::write(places.work.join("AGENTS.md"), "rules").unwrap();
    }
    let mut guarded = vec!["AGENTS.md", ".kesher/permissions.json", ".claude/settings.json"];
    if cfg!(unix) {
        guarded.push("notes.txt");
    }
    for path in guarded {
        let events = ran(&places, "auto", "deny", write(path));
        let card = events.iter().find(|e| e.kind() == "approval_request").unwrap_or_else(|| panic!("{path}"));
        assert_eq!(card.get("noAlways"), Some(&Value::Bool(true)), "{path}");
        assert!(!has(&events, "receipt"), "{path}");
    }
    assert!(!places.work.join(".kesher").exists() && !places.work.join(".claude").exists());
}
