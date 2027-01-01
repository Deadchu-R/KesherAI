//! CP9-c: the tools of a hosted chat over their real hosts. Only this computer is touched: a temporary folder, and no
//! program is installed and no page is asked.

use std::sync::atomic::AtomicBool;

use kesher_core::agent::api::ToolCall;
use kesher_core::json::Value;
use kesher_core::model_hosts::tools::HostedSource;
use kesher_core::session_host::drive::ToolSource;
use kesher_core::turns::chat_run::RunTools;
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
    let source = HostedSource::new(chat_runners(|chat| (chat == "web").then(WebPrefs::default)));
    let mut tools = source.tools("plain", Some(&path));
    assert_eq!(names(tools.as_ref()), ["view_image", "send_file", "open_in_chat", "check_tools", "install_tool", "build_executable"]);
    assert!(names(source.tools("web", Some(&path)).as_ref()).contains(&"web_fetch".to_string()));
    let stop = AtomicBool::new(false);
    // Neither an unknown tool, nor one this host leaves to the app, nor a page without the chat's web settings.
    for name in ["write_file", "download_file", "web_fetch"] {
        let asked = call(name, r#"{"url":"https://example.com/","path":"b"}"#);
        assert!(tools.info(&asked).is_none() && tools.run(&asked, &stop).is_err(), "{name}");
    }
    let sent = tools.run(&call("send_file", r#"{"path":"a.txt"}"#), &stop).unwrap();
    assert!(sent.output.contains("a.txt"), "{}", sent.output);
    assert!(tools.run(&call("send_file", r#"{"path":"../a.txt"}"#), &stop).is_err());
    let risk = |name: &str| tools.info(&call(name, r#"{"name":"git","entry":"a.py","path":"a.txt"}"#)).map(|i| i.risk);
    assert_eq!(risk("view_image").as_deref(), Some("read"));
    assert_eq!(risk("install_tool").as_deref(), Some("exec"));
    assert_eq!(risk("build_executable").as_deref(), Some("exec"));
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
