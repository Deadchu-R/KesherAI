//! agent/system_tools.rs: addresses and specs against the TypeScript (tools/identity/fixtures/agent-system.ts), and
//! the tools with a made-up network and programs.

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::collections::VecDeque;
use std::fs;
use std::sync::atomic::AtomicBool;

use kesher_core::agent::api::ToolCall;
use kesher_core::agent::command_api::{FakeCommandHost, ShellResult};
use kesher_core::agent::safety::private_host_name;
use kesher_tools::system_tools::*;
use kesher_core::agent_files::Roots;
use kesher_base::json::{Nullable, Value, Wire};

#[test]
fn same_as_typescript() {
    for (line, case) in golden::cases("agent-system") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "specs" => system_specs().to_value(),
            "url" => {
                let url = Url::parse(input.as_str().unwrap()).expect(&line);
                Value::Obj(vec![("href".into(), Value::text(url.href())), ("private".into(), Value::Bool(private_host_name(&url.host)))])
            }
            "join" => Value::text(Url::parse("https://example.com/a/b/c?d=1").unwrap().join(input.as_str().unwrap()).unwrap().href()),
            "site" => Value::text(site_name(input.as_str().unwrap())),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, out, "{line}");
    }
}

#[test]
fn doubtful_addresses_are_not_read() {
    for bad in ["file:///etc/passwd", "http://user@example.com/", "http://exa%6dple.com/", "http:\\\\example.com", "http://ｌocalhost/", "http://1.2.3.4.5/", "http://999.1.1.1/", "http://a.com:x/", "http://[::1%25eth0]/"] {
        assert_eq!(Url::parse(bad), None, "{bad}");
    }
}

#[derive(Default)]
struct Net {
    /// status, location
    answers: VecDeque<(u16, Option<&'static str>)>,
    asked: Vec<String>,
}

impl Web for Net {
    fn resolve(&mut self, host: &str) -> Vec<String> {
        match host {
            "inside.example.com" => vec!["93.184.216.34".into(), "10.0.0.7".into()],
            "gone.example.com" => vec![],
            _ => vec!["93.184.216.34".into()],
        }
    }
    fn get(&mut self, url: &Url, _addresses: &[String], _headers: &[(&str, &str)], _timeout_ms: u64, _stop: &AtomicBool) -> Result<Response, String> {
        self.asked.push(url.href());
        let (status, location) = self.answers.pop_front().expect("an answer");
        Ok(Response { status, status_text: "X".into(), location: location.map(str::to_string), content_type: "text/plain".into(), body: Box::new(std::io::Cursor::new(b"the page".to_vec())) })
    }
}

fn call(name: &str, arguments: &str) -> ToolCall {
    ToolCall::from_value(&Value::parse(&format!(r#"{{"id":"1","name":"{name}","arguments":{arguments}}}"#)).unwrap()).unwrap()
}

#[test]
fn tools_run_and_refuse() {
    let folder = std::env::temp_dir().join(format!("kesher-system-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).unwrap();
    let stop = AtomicBool::new(false);
    let mut host = FakeCommandHost::default();
    host.results.push_back(ShellResult { output: "git version 2.1\nmore".into(), code: Nullable(Some(0.0)), status: String::new() });
    let mut net = Net::default();
    let mut changed = Vec::new();
    let mut tools = SystemTools {
        roots: Roots { workspace: Some(folder.clone()), extra: vec![] },
        platform: "linux",
        cwd: "/".into(),
        commands: &mut host,
        web: &mut net,
        prefs: WebPrefs { never: vec!["bad.org".into()], ..WebPrefs::default() },
        changed: &mut |path, before| changed.push((path, before)),
    };
    let text = |r: Result<kesher_core::agent::api::ToolOutput, String>| r.map(|o| o.output);
    assert_eq!(text(tools.call(&call("check_tools", r#"{"names":["git"]}"#), &stop)).unwrap(), "git: git version 2.1\n\nTo install one, call install_tool.");

    let info = tools.info(&call("install_tool", r#"{"name":"git"}"#)).unwrap();
    assert_eq!((info.risk.as_str(), info.command.as_deref()), ("exec", Some("sudo apt-get install -y git")));
    assert!(info.danger.is_some());
    assert!(tools.info(&call("download_file", r#"{"url":"https://a.com/x","path":"AGENTS.md"}"#)).unwrap().ask_first.is_some());

    let refused = |tools: &mut SystemTools, url: &str| tools.call(&call("web_fetch", &format!(r#"{{"url":"{url}"}}"#)), &stop).map(|o| o.output).unwrap_err();
    for url in ["http://127.0.0.1/", "http://inside.example.com/", "http://bad.org/x"] {
        refused(&mut tools, url);
    }
    assert_eq!(refused(&mut tools, "http://gone.example.com/"), "The page did not open (ENOTFOUND).");
    assert!(tools.call(&call("download_file", r#"{"url":"https://a.com/x","path":"../out"}"#), &stop).is_err());
    drop(tools);
    assert!(net.asked.is_empty(), "{:?}", net.asked);

    // A redirect to this computer is refused; a good one is followed and saved.
    net.answers.extend([(302, Some("http://localhost:7429/")), (301, Some("/y")), (200, None), (302, Some("https://bad.org/"))]);
    net.answers.push_back((200, None));
    let mut tools = SystemTools {
        roots: Roots { workspace: Some(folder.clone()), extra: vec![] },
        platform: "linux",
        cwd: "/".into(),
        commands: &mut host,
        web: &mut net,
        prefs: WebPrefs { never: vec!["bad.org".into()], ..WebPrefs::default() },
        changed: &mut |path, before| changed.push((path, before)),
    };
    assert!(refused(&mut tools, "https://a.com/").contains("public web pages"));
    let saved = tools.call(&call("download_file", r#"{"url":"https://a.com/x","path":"d/f.txt"}"#), &stop).unwrap();
    assert_eq!(saved.output, "Saved 0.00 MB to d/f.txt.");
    assert!(refused(&mut tools, "https://a.com/").contains("never reads"));
    drop(tools);
    assert_eq!(fs::read_to_string(folder.join("d/f.txt")).unwrap(), "the page");
    assert_eq!(changed.len(), 1);
    fs::remove_dir_all(&folder).unwrap();
}
