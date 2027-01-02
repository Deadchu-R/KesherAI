//! The connectors group's access rules (`src/guard_rules/connectors.rs`), asked over loopback as a client would: no
//! sign-in, another device's key, a browser, another data folder and paths outside the allowed folders are refused, and
//! nothing that installs, updates, signs in or syncs has a route (plugins run only through the app-only
//! `/api/connectors/plugins`, `connectors_plugins.rs`). Made-up data only.

use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use kesher_core::api::Json;

const TOKEN: &str = "test-token-0123456789";

/// Every route the group serves: an address that fits it and a body it takes.
const ROUTES: &[(&str, &str, &str)] = &[
    ("GET", "/api/connectors/owner", ""),
    ("POST", "/api/connectors/owner", r#"{"owner":"app"}"#),
    ("POST", "/api/connectors/sign-ins", r#"{"op":"changes"}"#),
    ("POST", "/api/connectors/plugins", r#"{"op":"stopAll"}"#),
    ("GET", "/api/jobs", ""),
    ("GET", "/api/updates/progress", ""),
    ("POST", "/api/skills", r#"{"roots":[]}"#),
    ("GET", "/api/mini-apps", ""),
    ("GET", "/api/mini-apps/x/versions", ""),
    ("GET", "/api/plugins/x/storage/k", ""),
    ("GET", "/api/plugins/dev", ""),
    ("PUT", "/api/storage/data-drive", r#"{"setting":"auto"}"#),
    ("PUT", "/api/claude-plugins/sandbox", r#"{"on":true}"#),
    ("PUT", "/api/claude-plugins/auto-update", r#"{"on":true}"#),
    ("PUT", "/api/plugins/x", r#"{"enabled":false}"#),
    ("PUT", "/api/mcp-server", r#"{"enabled":true}"#),
    ("PUT", "/api/parts/simple", r#"{"simple":true}"#),
];

/// What the app does and kesherd must not.
const CLOSED: &[(&str, &str)] = &[
    ("POST", "/api/updates/apply"),
    ("POST", "/api/updates/when-free"),
    ("POST", "/api/updates/build-folder"),
    ("POST", "/api/updates/stop-and-update"),
    ("POST", "/api/updates/parts/apply"),
    ("GET", "/api/updates/feed/x"),
    ("POST", "/api/plugins/install"),
    ("POST", "/api/plugins/dev"),
    ("POST", "/api/plugins/store/install"),
    ("DELETE", "/api/plugins/x"),
    ("PUT", "/api/plugins/x/storage/k"),
    ("PUT", "/api/plugins/x/files/a"),
    ("POST", "/api/claude-plugins/install"),
    ("POST", "/api/claude-plugins/x/enable"),
    ("POST", "/api/claude-plugins/x/hooks"),
    ("POST", "/api/claude-plugins/x/update"),
    ("POST", "/api/claude-plugins/auto-update/run"),
    ("POST", "/api/extensions/install"),
    ("POST", "/api/extensions/x/approve"),
    ("POST", "/api/skills/install"),
    ("DELETE", "/api/skills/x"),
    ("PUT", "/api/mcp/servers"),
    ("POST", "/api/mcp/import"),
    ("POST", "/api/mcp/found/import"),
    ("POST", "/api/mcp/servers/x/sign-in"),
    ("POST", "/api/mcp/servers/x/sign-out"),
    ("POST", "/api/mcp/servers/x/app-call"),
    ("POST", "/api/mcp/servers/x/approve-tools"),
    ("GET", "/api/mcp/callback"),
    ("POST", "/api/google/sync"),
    ("POST", "/api/google/disconnect"),
    ("POST", "/api/onedrive/connect"),
    ("GET", "/api/onedrive/callback"),
    ("POST", "/api/onedrive/sync"),
    ("POST", "/api/tasks-sync/sync"),
    ("POST", "/api/github/connect"),
];

/// A kesherd on loopback, its data folder, one allowed project and a folder beside it that is not.
struct Served {
    at: SocketAddr,
    top: PathBuf,
    app: PathBuf,
    project: PathBuf,
    outside: PathBuf,
}

impl Drop for Served {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.top);
    }
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn encode(path: &Path) -> String {
    path.to_str().unwrap().bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

fn roots_body(roots: &[&Path]) -> String {
    let list = roots.iter().map(|p| Json::text(p.to_str().unwrap()).write()).collect::<Vec<_>>();
    format!("{{\"roots\":[{}]}}", list.join(","))
}

fn served(name: &str) -> Served {
    let top = std::env::temp_dir().join(format!("kesherd-connectors-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&top);
    fs::create_dir_all(&top).unwrap();
    // A plain path, as the app sends it (on Windows without the `\\?\` of a resolved one).
    let real = fs::canonicalize(&top).unwrap();
    let top = PathBuf::from(real.to_str().unwrap().strip_prefix(r"\\?\").unwrap_or(real.to_str().unwrap()));
    let (app, project, outside) = (top.join("app"), top.join("project"), top.join("outside"));
    fs::create_dir_all(&app).unwrap();
    for folder in [&project, &outside] {
        write(&folder.join("skills/one/SKILL.md"), "---\nname: one\ndescription: made up\n---\n");
        write(&folder.join("status.json"), r#"{"running":false,"step":"Done","log":["x"]}"#);
    }
    write(&project.join(".env"), r#"{"running":false,"log":["SECRET"]}"#);
    write(&app.join("mcp-auth.json"), r#"{"running":false,"log":["SECRET"]}"#);
    write(&app.join("kesherd-roots.json"), &format!("{{\"roots\":[{}]}}", Json::text(project.to_str().unwrap()).write()));

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(app.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    Served { at, top, app, project, outside }
}

impl Served {
    /// The status and body of one request with exactly these header lines.
    fn send(&self, method: &str, target: &str, headers: &str, body: &str) -> (u16, String) {
        let mut s = TcpStream::connect(self.at).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let length = if body.is_empty() { String::new() } else { format!("Content-Length: {}\r\n", body.len()) };
        s.write_all(format!("{method} {target} HTTP/1.1\r\n{headers}{length}\r\n{body}").as_bytes()).unwrap();
        let mut out = String::new();
        // A refusal may close before the body is read; what arrived is the answer.
        let _ = s.read_to_string(&mut out);
        let (head, body) = out.split_once("\r\n\r\n").unwrap();
        (head.split(' ').nth(1).unwrap().parse().unwrap(), body.to_string())
    }

    /// The headers the app sends: its token and its data folder.
    fn app_headers(&self) -> String {
        format!("Authorization: Bearer {TOKEN}\r\nx-kesher-data: {}\r\n", encode(&self.app))
    }

    fn skills(&self, roots: &[&Path]) -> (u16, String) {
        self.send("POST", "/api/skills", &self.app_headers(), &roots_body(roots))
    }

    fn progress(&self, file: &Path) -> (u16, String) {
        let headers = format!("{}x-kesher-update-status: {}\r\nx-kesher-from-source: 1\r\n", self.app_headers(), encode(file));
        self.send("GET", "/api/updates/progress", &headers, "")
    }
}

#[test]
fn no_sign_in_another_devices_key_or_a_browser_gets_nothing() {
    let s = served("signin");
    let data = format!("x-kesher-data: {}\r\n", encode(&s.app));
    for (method, target, body) in ROUTES {
        for (headers, want) in [
            (data.clone(), 401),
            (format!("{data}Authorization: Bearer wrong-token-0123456789\r\n"), 401),
            // A paired phone's key is the app's to check: kesherd takes only its own token.
            (format!("{data}Authorization: Bearer kd_made-up-device-key\r\n"), 401),
            (format!("{}Origin: http://127.0.0.1\r\n", s.app_headers()), 403),
        ] {
            assert_eq!(s.send(method, target, &headers, body).0, want, "{method} {target}: {headers}");
        }
        assert_eq!(s.send(method, &format!("{target}?token={TOKEN}"), &data, body).0, 401, "{method} {target}: a token in the address");
    }
}

#[test]
fn another_data_folder_is_declined_on_every_route() {
    let s = served("data");
    let headers = format!("Authorization: Bearer {TOKEN}\r\nx-kesher-data: {}\r\n", encode(&s.outside));
    for (method, target, body) in ROUTES {
        assert_eq!(s.send(method, target, &headers, body), (503, r#"{"error":"left to the app"}"#.to_string()), "{method} {target}");
    }
}

#[test]
fn skills_are_read_only_from_allowed_folders() {
    let s = served("skills");
    let inside = s.project.join("skills");
    let (status, body) = s.skills(&[&inside]);
    assert!(status == 200 && body.contains(r#""name":"one""#), "{status} {body}");

    let outside = s.outside.join("skills");
    let dots = s.project.join("..").join("outside").join("skills");
    for bad in [&outside, &dots, &s.app] {
        assert_eq!(s.skills(&[bad]).0, 503, "{}", bad.display());
        assert_eq!(s.skills(&[&inside, bad]).0, 503, "beside an allowed one: {}", bad.display());
    }
    assert_eq!(s.skills(&[Path::new("skills")]).0, 503, "not a full path");
    // The app's "new skill" body on the same path does nothing.
    assert_eq!(s.send("POST", "/api/skills", &s.app_headers(), r#"{"name":"x","description":"y","body":"z"}"#).0, 503);
    assert!(!s.app.join("skills").exists());

    // Without the roots file nothing that takes a path runs.
    fs::remove_file(s.app.join("kesherd-roots.json")).unwrap();
    assert_eq!(s.skills(&[&inside]).0, 503);
}

#[cfg(unix)]
#[test]
fn a_link_does_not_lead_out_of_an_allowed_folder() {
    use std::os::unix::fs::symlink;
    let s = served("links");
    let inside = s.project.join("skills");
    symlink(s.outside.join("skills"), s.project.join("out")).unwrap();
    assert_eq!(s.skills(&[&s.project.join("out")]).0, 503);
    symlink(s.outside.join("skills/one"), inside.join("two")).unwrap();
    let (status, body) = s.skills(&[&inside]);
    assert!(status == 200 && !body.contains(r#""folder":"two""#), "a linked skill folder is passed over: {body}");
    fs::create_dir_all(inside.join("three")).unwrap();
    symlink(s.outside.join("skills/one/SKILL.md"), inside.join("three/SKILL.md")).unwrap();
    assert_eq!(s.skills(&[&inside]).0, 503, "a linked SKILL.md");
    symlink(s.outside.join("status.json"), s.project.join("linked.json")).unwrap();
    assert_eq!(s.progress(&s.project.join("linked.json")).0, 503);
}

#[test]
fn the_update_status_is_read_only_from_allowed_folders_and_never_a_secret() {
    let s = served("progress");
    assert_eq!(s.progress(&s.project.join("status.json")).0, 200);
    let dots = s.project.join("..").join("outside").join("status.json");
    for bad in [s.outside.join("status.json"), dots, s.project.join(".env"), s.app.join("mcp-auth.json")] {
        let (status, body) = s.progress(&bad);
        assert!(status == 503 && !body.contains("SECRET"), "{}: {status} {body}", bad.display());
    }
}

#[test]
fn installing_updating_running_plugins_signing_in_and_syncing_have_no_route() {
    let s = served("closed");
    for (method, target) in CLOSED {
        let (status, body) = s.send(method, target, &s.app_headers(), "{}");
        assert!(status == 404 || status == 405, "{method} {target}: {status} {body}");
    }
}

#[test]
fn the_owner_lock_is_taken_given_back_and_never_taken_from_a_living_owner() {
    use kesher_core::group_lock::{holder, GroupLock, Owner};
    let s = served("owner");
    let read = || s.send("GET", "/api/connectors/owner", &s.app_headers(), "");
    let ask = |owner: &str| s.send("POST", "/api/connectors/owner", &s.app_headers(), &format!("{{\"owner\":\"{owner}\"}}"));
    let store = s.app.join("connectors");
    let owned = |(status, body): (u16, String), by: &str| {
        assert!(status == 200 && body.contains(&format!("\"owner\":\"{by}\"")), "{status} {body}");
        assert!(body.contains("\"closed\":[\"install and remove\""), "the app keeps the group: {body}");
    };
    owned(read(), "app");
    assert_eq!(fs::read_dir(&s.app).unwrap().count(), 2, "reading makes nothing: the two files the test wrote");
    owned(ask("kesherd"), "kesherd");
    owned(ask("kesherd"), "kesherd");
    owned(read(), "kesherd");
    assert_eq!(holder(&store).unwrap().map(|h| h.owner), Some(Owner::Kesherd));
    assert!(GroupLock::claim(&store, Owner::App).is_err(), "the app cannot take it meanwhile");
    owned(ask("app"), "app");
    assert_eq!(holder(&store).unwrap(), None);
    let app = GroupLock::claim(&store, Owner::App).unwrap();
    assert_eq!(ask("kesherd").0, 409);
    owned(read(), "app");
    drop(app);
    owned(ask("kesherd"), "kesherd");
    owned(ask("app"), "app");
    assert_eq!(ask("someone").0, 400);
}
