//! CX2.5: `POST /api/connectors/plugins`, asked over loopback as the app asks it, with a made-up plugin under the app's
//! own runner when this computer's Node can run it.

use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use kesher_core::api::Json;

const TOKEN: &str = "test-token-0123456789";
const ROUTE: &str = "/api/connectors/plugins";

fn encode(path: &Path) -> String {
    path.to_str().unwrap().bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

struct Served {
    at: SocketAddr,
    app: PathBuf,
}

impl Served {
    fn post(&self, target: &str, headers: &str, body: &str) -> (u16, String) {
        let mut s = TcpStream::connect(self.at).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(60))).unwrap();
        let head = format!("POST {target} HTTP/1.1\r\nx-kesher-data: {}\r\n{headers}Content-Length: {}\r\n\r\n", encode(&self.app), body.len());
        s.write_all(format!("{head}{body}").as_bytes()).unwrap();
        let mut out = String::new();
        let _ = s.read_to_string(&mut out);
        let (head, body) = out.split_once("\r\n\r\n").unwrap();
        (head.split(' ').nth(1).unwrap().parse().unwrap(), body.to_string())
    }

    fn send(&self, target: &str, extra: &str, body: &str) -> (u16, String) {
        self.post(target, &format!("Authorization: Bearer {TOKEN}\r\n{extra}"), body)
    }

    fn ask(&self, members: &[(&str, Json)]) -> (u16, String) {
        self.send(ROUTE, "", &Json::Obj(members.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()).write())
    }

    fn lock(&self, owner: &str) {
        assert_eq!(self.send("/api/connectors/owner", "", &format!(r#"{{"owner":"{owner}"}}"#)).0, 200);
    }
}

#[test]
fn only_the_app_holding_the_group_runs_approved_installed_plugins() {
    let on_path = std::env::var_os("PATH").and_then(|p| std::env::split_paths(&p).map(|d| d.join("node")).find(|n| n.is_file()));
    let runs = |n: &PathBuf| std::process::Command::new(n).args(["--experimental-strip-types", "-e", "0"]).output().is_ok_and(|o| o.status.success());
    let Some(node) = on_path.filter(runs) else {
        eprintln!("skipped: no Node that runs the runner's source");
        return;
    };
    let runner = fs::canonicalize(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../packages/core/src/plugin-runner.ts")).unwrap();
    // The one test of this file, before any other thread starts.
    std::env::set_var("KESHER_PLUGIN_NODE", &node);
    std::env::set_var("KESHER_PLUGIN_RUNNER", &runner);

    let app = std::env::temp_dir().join(format!("kesherd-plugins-{}", std::process::id()));
    let _ = fs::remove_dir_all(&app);
    let make = |dir: &Path| {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join("kesher-plugin.json"), r#"{"id":"one","name":"Made up","version":"1.0.0","main":"main.mjs","kesher":{"apiVersion":1}}"#).unwrap();
        fs::write(dir.join("main.mjs"), r#"export default { activate(ctx) { ctx.registerTool({ name: "say", description: "made up", inputSchema: { type: "object" }, run: async (i) => i.word }); } };"#).unwrap();
        Json::text(dir.to_str().unwrap())
    };
    let dir = make(&app.join("plugins").join("one"));
    let elsewhere = make(&app.join("elsewhere").join("one"));
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(app.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    let s = Served { at, app: app.clone() };

    let op = |op: &'static str| ("op", Json::text(op));
    let approve = || s.ask(&[op("approve"), ("dir", dir.clone())]);
    let stop_all = r#"{"op":"stopAll"}"#;
    // No token, a wrong one, a browser, a relay.
    assert_eq!(s.post(ROUTE, "", stop_all).0, 401);
    assert_eq!(s.post(ROUTE, "Authorization: Bearer no\r\n", stop_all).0, 401);
    assert_eq!(s.send(ROUTE, "Origin: http://evil.example\r\n", stop_all).0, 403);
    assert_eq!(s.send(ROUTE, "x-forwarded-for: 10.0.0.9\r\n", stop_all).0, 403);
    assert_eq!(s.send(ROUTE, "cf-connecting-ip: 10.0.0.9\r\n", stop_all).0, 403);
    // Ending needs no lock; anything else does.
    assert_eq!(s.send(ROUTE, "", stop_all).0, 200);
    assert_eq!(approve().0, 503);
    s.lock("kesherd");
    assert_eq!(s.ask(&[op("approve"), ("dir", elsewhere.clone())]).0, 400);
    assert_eq!(s.send(ROUTE, "", r#"{"op":"stopAll","op":"approve"}"#).0, 400);
    let (code, approval) = approve();
    assert_eq!(code, 200, "{approval}");
    let approval = Json::parse(&approval).unwrap();

    // The data folder the command names is not used.
    let start = |dir: &Json, approval: Json| s.ask(&[op("start"), ("id", Json::text("one")), ("dir", dir.clone()), ("dataDir", Json::text(app.join("elsewhere").to_str().unwrap())), ("settings", Json::Obj(vec![])), ("approval", approval)]);
    assert!(start(&dir, Json::Null).1.contains("not approved"));
    assert_eq!(start(&elsewhere, approval.clone()).0, 400);
    let (code, started) = start(&dir, approval.clone());
    assert!(code == 200 && started.contains(r#""name":"say""#), "{code} {started}");
    assert!(app.join("plugin-data").join("one").is_dir());
    let call = || s.ask(&[op("call"), ("id", Json::text("one")), ("callId", Json::text("c1")), ("name", Json::text("say")), ("input", Json::Obj(vec![("word".into(), Json::text("made up"))]))]);
    assert!(call().1.contains(r#""value":"made up""#));

    // Giving the group back ends the plugins.
    s.lock("app");
    assert_eq!(call().0, 503);
    s.lock("kesherd");
    assert!(call().1.contains("not running"));
    assert!(start(&dir, approval).1.contains(r#""ok":true"#));
    s.lock("app");
    let _ = fs::remove_dir_all(&app);
}
