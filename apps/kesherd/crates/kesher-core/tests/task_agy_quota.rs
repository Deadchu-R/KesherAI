//! TR14: the cases of packages/core/src/antigravity-quota.test.ts, against made-up process lists, daemon files and
//! server answers.

use std::cell::RefCell;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::time::{Duration, SystemTime};

use kesher_core::json::Value;
use kesher_core::tasks::agy_quota::*;

const CMD: &str = "4242 C:\\Apps\\Antigravity\\resources\\app\\extensions\\antigravity\\bin\\language_server_windows_x64.exe --enable_lsp --csrf_token 1a2b-3c --extension_server_port 51000\n77 C:\\Other\\language_server_windows_x64.exe --csrf_token zzz\n9 node something";
const HUB: &str = "13900 C:\\Users\\me\\AppData\\Local\\Programs\\antigravity\\resources\\bin\\language_server.exe --standalone --override_ide_name antigravity --subclient_type hub --https_server_port 0 --read_host_bridge_token_from_stdin\n11432 C:\\Users\\me\\.gemini\\bin\\agy.exe --hub --hub-port=62528 --app_data_dir=antigravity";
const NET: &str = "  TCP    127.0.0.1:56690  0.0.0.0:0  LISTENING  13900\n  TCP    127.0.0.1:56691  0.0.0.0:0  LISTENING  13900";

/// A made-up computer that records what was run and what was sent.
#[derive(Default)]
struct Fake {
    list: String,
    net: String,
    files: Vec<String>,
    answers: Vec<(u16, &'static str)>,
    ran: RefCell<Vec<String>>,
    sent: RefCell<Vec<(u16, String)>>,
}

impl Computer for Fake {
    fn run(&self, file: &str, args: &[&str]) -> String {
        self.ran.borrow_mut().push(format!("{file} {}", args.join(" ")));
        if matches!(file, "ps" | "powershell.exe") { self.list.clone() } else { self.net.clone() }
    }

    fn post(&self, port: u16, path: &str, _body: &str, headers: &[(&str, &str)]) -> Option<String> {
        assert!(path.ends_with("/GetUserStatus"));
        let token = headers.iter().find(|(n, _)| *n == "x-codeium-csrf-token").map(|(_, v)| v.to_string());
        self.sent.borrow_mut().push((port, token.unwrap_or_default()));
        self.answers.iter().find(|(p, _)| *p == port).map(|(_, a)| a.to_string())
    }

    fn daemon_files(&self) -> Vec<String> {
        self.files.clone()
    }
}

fn daemon(pid: u32, https: u16, http: u16, token: &str) -> String {
    format!(r#"{{"pid":{pid},"httpsPort":{https},"httpPort":{http},"lsVersion":"2.39.0","csrfToken":"{token}"}}"#)
}

fn quota(json: &str) -> Option<AntigravityQuota> {
    read_quota(&Value::parse(json).unwrap(), 1.0)
}

#[test]
fn the_antigravity_language_server_is_found_with_its_token_another_programs_is_not() {
    assert_eq!(parse_servers(CMD), [LangServer { pid: 4242.0, csrf: "1a2b-3c".into(), port: Some(51000) }]);
    assert!(!format!("{:?}", parse_servers(CMD)).contains("1a2b"));
    let quoted = parse_servers("  5, /opt/agy/server --csrf_token=\"ab_c-1\"\r\n");
    assert_eq!((quoted[0].pid, quoted[0].csrf.as_str(), quoted[0].port), (5.0, "ab_c-1", None));
}

#[test]
fn listening_ports_come_from_netstat_and_lsof() {
    let net = "  TCP    127.0.0.1:51001        0.0.0.0:0              LISTENING       4242\n  TCP    0.0.0.0:445    0.0.0.0:0    LISTENING    4";
    assert_eq!(listening_ports(net, 4242.0), [51001]);
    assert_eq!(listening_ports("language_ 4242 roee 12u IPv4 0x1 0t0 TCP 127.0.0.1:51002 (LISTEN)", 4242.0), [51002]);
    assert_eq!(listening_ports("language_ 4242 me 12u IPv6 0x1 0t0 TCP [::1]:7 (LISTEN)\r\n", 4242.0), [7]);
}

#[test]
fn each_models_quota_is_read_wherever_it_sits_a_used_up_model_has_no_fraction() {
    let q = quota(r#"{"userStatus":{"cascadeModelConfigData":{"clientModelConfigs":[
        {"label":"Claude Opus 4.6 (Thinking)","quotaInfo":{"resetTime":"2026-11-26T21:00:00Z"}},
        {"label":"Gemini 3.1 Pro","quotaInfo":{"remainingFraction":0.4,"resetTime":"2026-11-26T20:00:00Z"}}]}}}"#)
    .unwrap();
    let got: Vec<(&str, f64)> = q.models.iter().map(|m| (m.name.as_str(), m.left)).collect();
    assert_eq!(got, [("Claude Opus 4.6 (Thinking)", 0.0), ("Gemini 3.1 Pro", 0.4)]);
    assert_eq!(quota_back_at(&q), None, "one model still has quota");
    let used_up = AntigravityQuota { at: 1.0, models: vec![q.models[0].clone()] };
    assert_eq!(quota_back_at(&used_up), Some(1_795_726_800_000.0));
    assert_eq!(quota(r#"{"nothing":true}"#), None);
}

#[test]
fn model_names_and_counts_in_the_answer_are_capped() {
    let many: Vec<String> = (0..100).map(|i| format!(r#"{{"label":"{}{i}","quotaInfo":{{"remainingFraction":0.5}}}}"#, "x".repeat(200))).collect();
    let q = quota(&format!(r#"{{"m":[{}]}}"#, many.join(","))).unwrap();
    assert_eq!(q.models.len(), 40);
    assert!(q.models.iter().all(|m| m.name.len() <= 80));
}

#[test]
fn keys_are_walked_as_javascript_orders_them() {
    let q = quota(r#"{"b":{"label":"B","quotaInfo":{}},"2":{"label":"Two","quotaInfo":[]},"b":{"label":"Last","quotaInfo":{"remainingFraction":7}}}"#).unwrap();
    let got: Vec<(&str, f64)> = q.models.iter().map(|m| (m.name.as_str(), m.left)).collect();
    assert_eq!(got, [("Two", 0.0), ("Last", 1.0)]);
}

#[test]
fn the_reading_asks_with_the_servers_token_and_is_none_when_antigravity_is_closed() {
    let answer = r#"{"x":[{"label":"M","quotaInfo":{"remainingFraction":1}}]}"#;
    let pc = Fake { list: CMD.into(), net: "  TCP    127.0.0.1:51001  0.0.0.0:0  LISTENING  4242".into(), answers: vec![(51001, answer)], ..Fake::default() };
    let q = read_antigravity_quota(&pc, true, 5.0).unwrap();
    assert_eq!(q, AntigravityQuota { at: 5.0, models: vec![ModelQuota { name: "M".into(), left: 1.0, reset_at: None }] });
    assert_eq!(*pc.sent.borrow(), [(51001, "1a2b-3c".to_string())]);
    let closed = Fake::default();
    let why = read_antigravity_quota(&closed, false, 5.0).unwrap_err();
    assert!(why.contains("the process list came back empty; daemon files: none in"), "{why}");
}

#[test]
fn the_token_goes_only_to_ports_the_server_itself_holds_and_only_this_users_processes_are_listed() {
    let net = "node 999 me 20u IPv4 0t0 TCP 127.0.0.1:51000 (LISTEN)\nlanguage_ 4242 me 21u IPv4 0t0 TCP 127.0.0.1:51001 (LISTEN)";
    let pc = Fake { list: "4242 /opt/antigravity/language_server_linux --csrf_token 1a2b-3c --extension_server_port 51000".into(), net: net.into(), ..Fake::default() };
    assert!(read_antigravity_quota(&pc, false, 5.0).is_err());
    assert_eq!(*pc.sent.borrow(), [(51001, "1a2b-3c".to_string())]);
    assert_eq!(pc.ran.borrow()[0], "ps -x -o pid=,command=");
}

#[test]
fn a_port_that_another_process_answers_on_127_0_0_1_is_not_asked() {
    for net in [
        "  TCP    0.0.0.0:56691  0.0.0.0:0  LISTENING  13900\n  TCP    127.0.0.1:56691  0.0.0.0:0  LISTENING  555",
        "  TCP    [::1]:56691  [::]:0  LISTENING  13900",
    ] {
        let pc = Fake { list: HUB.into(), net: net.into(), files: vec![daemon(13900, 56690, 56691, "live-token-22")], ..Fake::default() };
        assert!(read_antigravity_quota(&pc, true, 7.0).is_err());
        assert!(pc.sent.borrow().is_empty(), "{net}");
    }
}

#[test]
fn a_daemon_file_gives_the_servers_pid_ports_and_token_anything_else_is_not_one() {
    let got = parse_daemon(&daemon(13900, 56690, 56691, "aaaa-bbbb-cccc")).unwrap();
    assert_eq!(got, DaemonServer { pid: 13900.0, csrf: "aaaa-bbbb-cccc".into(), https_port: Some(56690), http_port: Some(56691) });
    assert!(!format!("{got:?}").contains("aaaa"));
    for bad in ["{}", "not json", "null", r#"{"pid":1,"httpPort":5,"csrfToken":"x y"}"#, r#"{"pid":1,"httpPort":65536,"csrfToken":"abcdefgh"}"#] {
        assert_eq!(parse_daemon(bad), None, "{bad}");
    }
}

#[test]
fn without_a_token_on_the_command_line_a_running_servers_daemon_file_is_used_over_plain_http() {
    let answer = r#"{"userStatus":{"m":[{"label":"Gemini 3.1 Pro","quotaInfo":{"remainingFraction":0.5}}]}}"#;
    // The stale file (pid 9028) comes first and names ports no process listens on.
    let files = vec![daemon(9028, 51992, 51990, "stale-token-1"), daemon(13900, 56690, 56691, "live-token-22")];
    let pc = Fake { list: HUB.into(), net: NET.into(), files, answers: vec![(56691, answer)], ..Fake::default() };
    let q = read_antigravity_quota(&pc, true, 7.0).unwrap();
    assert_eq!((q.at, q.models[0].name.as_str(), q.models[0].left), (7.0, "Gemini 3.1 Pro", 0.5));
    assert_eq!(*pc.sent.borrow(), [(56691, "live-token-22".to_string())], "the HTTPS port is not asked");
}

#[test]
fn a_daemon_file_whose_pid_does_not_own_the_port_is_not_asked() {
    let pc = Fake { list: HUB.into(), net: "  TCP    127.0.0.1:56690  0.0.0.0:0  LISTENING  555".into(), files: vec![daemon(13900, 56690, 56691, "live-token-22")], ..Fake::default() };
    let why = read_antigravity_quota(&pc, true, 7.0).unwrap_err();
    assert!(pc.sent.borrow().is_empty());
    assert!(why.starts_with("command line: a language server runs, but without a token there (language_server.exe, agy.exe); daemon files: 1 found, 0 of a running server;"), "{why}");
    assert!(why.ends_with("tasks may still run, only the quota is unknown"), "{why}");
    assert!(!why.contains("live-token"));
}

#[test]
fn the_text_says_what_each_way_found() {
    let pc = Fake { list: HUB.into(), ..Fake::default() };
    assert!(read_antigravity_quota(&pc, true, 1.0).unwrap_err().contains("; daemon files: none"));
    let deep = Box::leak(format!("{}{}", "[".repeat(100_000), "]".repeat(100_000)).into_boxed_str());
    for (answer, note) in [("{\"code\":1}", "56691: answered, but no quota in it (keys: code)"), ("<html>", "56691: not JSON"), ("null", "56691: not JSON"), (&*deep, "56691: not JSON"), ("", "56691 http: no answer")] {
        let pc = Fake { list: HUB.into(), net: NET.into(), files: vec![daemon(13900, 56690, 56691, "live-token-22")], answers: vec![(56691, answer)], ..Fake::default() };
        let why = read_antigravity_quota(&pc, true, 1.0).unwrap_err();
        assert!(why.contains("56690 https: not asked") && why.contains(note), "{why}");
    }
}

#[test]
fn daemon_files_are_read_newest_first_and_only_hub_port_json() {
    let home = std::env::temp_dir().join(format!("kesher-agq-{}", std::process::id()));
    let (a, c) = (home.join(".gemini/antigravity/daemon"), home.join(".gemini/antigravity-cli/daemon"));
    fs::create_dir_all(&a).unwrap();
    fs::create_dir_all(&c).unwrap();
    for (path, text) in [(a.join("hub_1.json"), "old".to_string()), (c.join("hub_2.json"), "new".into()), (a.join("other.json"), "no".into()), (a.join("hub_3.json"), "x".repeat(5000))] {
        fs::write(path, text).unwrap();
    }
    File::options().write(true).open(a.join("hub_1.json")).unwrap().set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(1)).unwrap();
    assert_eq!(read_daemon_files(&home, 12), ["new", "old"]);
    assert!(read_daemon_files(&home.join("nobody"), 12).is_empty());
    fs::remove_dir_all(&home).unwrap();
}

#[test]
fn the_real_call_is_a_plain_http_post_to_this_computer_and_only_a_success_counts() {
    for (status, expected) in [("200 OK", Some("{}".to_string())), ("403 No", None), ("302 Moved", None)] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let mut s = listener.accept().unwrap().0;
            let mut got = Vec::new();
            let mut chunk = [0u8; 512];
            while !got.ends_with(b"\r\n\r\nbody") {
                let n = s.read(&mut chunk).unwrap();
                assert!(n > 0);
                got.extend_from_slice(&chunk[..n]);
            }
            s.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: 2\r\n\r\n{{}}").as_bytes()).unwrap();
            String::from_utf8(got).unwrap()
        });
        assert_eq!(ThisComputer.post(port, "/x", "body", &[("x-codeium-csrf-token", "t")]), expected);
        let sent = server.join().unwrap();
        assert!(sent.starts_with("POST /x HTTP/1.1\r\n") && sent.contains("x-codeium-csrf-token: t\r\n"), "{sent}");
    }
}
