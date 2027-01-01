//! The chat routes of CP9-f through a real loopback server: off, on and off again. While the app has the chat turns
//! every route is declined and no file changes; while kesherd holds them a run is undone, a chat is branched and old
//! checkpoints are cleaned, and everything else stays byte for byte for the app to read.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use kesher_core::{serve_with, ServiceStatus};

const TOKEN: &str = "test-token-0123456789";

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn encode(path: &Path) -> String {
    path.to_string_lossy().bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

fn send(addr: SocketAddr, path: &str, headers: &str, body: &str) -> (u16, String) {
    let mut s = TcpStream::connect(addr).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(60))).unwrap();
    s.write_all(format!("POST {path} HTTP/1.1\r\nAuthorization: Bearer {TOKEN}\r\n{headers}Content-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).unwrap();
    let mut out = String::new();
    let _ = s.read_to_string(&mut out);
    let code = out.split(' ').nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
    (code, out.split_once("\r\n\r\n").map_or_else(String::new, |(_, body)| body.to_string()))
}

/// Every file under a folder with its bytes, but the lock.
fn files(dir: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    let mut out = Vec::new();
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            out.extend(files(&path));
        } else if !path.ends_with("turns.owner.lock") {
            out.push((path.clone(), fs::read(&path).unwrap()));
        }
    }
    out.sort();
    out
}

fn git(dir: &Path, args: &[&str]) -> String {
    let done = Command::new("git").arg("-C").arg(dir).args(["-c", "user.name=t", "-c", "user.email=t@t.invalid", "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
    assert!(done.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&done.stderr));
    String::from_utf8_lossy(&done.stdout).trim().to_string()
}

const CHAT: &str = r#"{"id":"c1","title":"תיקון","goal":{"text":"g"},"messages":[{"role":"user","content":"שלום"}],"events":[{"type":"user","text":"שלום","seq":1,"at":"2027-01-01T00:00:00.000Z"},{"type":"assistant","text":"answer 😀","seq":2,"at":"2027-01-01T00:00:01.000Z"}],"updatedAt":"2027-01-01T00:00:01.000Z"}"#;

#[test]
fn off_on_and_off_again_loses_nothing() {
    let root = std::env::temp_dir().join(format!("kesherd-turn-routes-server-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    for folder in ["app/library/conversations", "app/undo/c1", "app/checkpoints/conv", "app/checkpoints/shared", "project"] {
        fs::create_dir_all(root.join(folder)).unwrap();
    }
    let root = fs::canonicalize(root).unwrap();
    let _scratch = Scratch(root.clone());
    let (app, project) = (root.join("app"), root.join("project"));
    let json = |p: &Path| p.to_string_lossy().replace('\\', "\\\\");
    fs::write(app.join("kesherd-roots.json"), format!(r#"{{"roots":["{}"]}}"#, json(&project))).unwrap();
    fs::write(app.join("library/conversations/c1.json"), CHAT).unwrap();
    // A run changed a.txt from "before" to "after" (its SHA-1), and made one a run may not put back.
    fs::write(project.join("a.txt"), "after").unwrap();
    let record = |file: &Path| format!(r#"{{"files":[{{"path":"{}","before":"before","after":"405906c9d5be6ae5393ca65fb0e7c38e0d585ecb"}}]}}"#, json(file));
    fs::write(app.join("undo/c1/ab.json"), record(&project.join("a.txt"))).unwrap();
    fs::write(root.join("outside.txt"), "kept").unwrap();
    fs::write(app.join("undo/c1/cd.json"), record(&root.join("outside.txt"))).unwrap();
    // A shared store with an old and a new checkpoint of the chat, and a deleted chat's.
    let store = app.join("checkpoints/shared/s1.git");
    git(&root, &["init", "--quiet", "--bare", store.to_str().unwrap()]);
    let tree = git(&store, &["mktree"]);
    let commit = |key: &str, label: &str| {
        let id = git(&store, &["commit-tree", &tree, "-m", label]);
        git(&store, &["update-ref", &format!("refs/kesher/{key}/{id}"), &id]);
        id
    };
    let (old, new, gone) = (commit("c1", "old"), commit("c1", "new"), commit("c9", "gone"));
    let entry = |id: &str, at: &str| format!(r#"{{"id":"{id}","label":"l","at":"{at}","files":1,"store":"s1"}}"#);
    let now = "2099-01-01T00:00:00.000Z";
    fs::write(app.join("checkpoints/conv/c1.json"), format!(r#"{{"workspace":"w","list":[{},{}]}}"#, entry(&old, "2020-01-01T00:00:00.000Z"), entry(&new, now))).unwrap();
    fs::write(app.join("checkpoints/conv/c9.json"), format!(r#"{{"workspace":"w","list":[{}]}}"#, entry(&gone, now))).unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let status = Arc::new(ServiceStatus::default().app_dir(app.clone()));
    thread::spawn(move || serve_with(listener, Arc::from(TOKEN), Duration::from_secs(120), status));

    let headers = format!("x-kesher-data: {}\r\nx-kesher-folder: {}\r\n", encode(&app), encode(&project));
    let call = |path: &str, body: &str| send(addr, path, &headers, body);
    let calls = [("/api/conversations/c1/runs/ab/undo", "{}"), ("/api/conversations/c1/branch", r#"{"seq":2}"#), ("/api/conversations/c1/undo", ""), ("/api/conversations/c1/compact", ""), ("/api/checkpoints/clean", "")];
    let declined = |when: &str| {
        let before = files(&root);
        for (path, body) in calls {
            assert_eq!(call(path, body).0, 503, "{path} {when}");
        }
        assert!(files(&root) == before, "a file changed {when}");
    };
    declined("before");
    assert_eq!(call("/api/turns/owner", r#"{"owner":"kesherd"}"#).0, 200);
    // Another process could not take the lock now.
    assert!(File::options().write(true).open(app.join("turns.owner.lock")).unwrap().try_lock().is_err());

    // A file outside the allowed folders, an edited message and a chat that is not there are the app's.
    for (path, body) in [("/api/conversations/c1/runs/cd/undo", "{}"), ("/api/conversations/c1/branch", r#"{"seq":1,"text":"again"}"#), ("/api/conversations/none/branch", r#"{"seq":1}"#)] {
        let before = files(&root);
        assert_eq!(call(path, body).0, 503, "{path}");
        assert!(files(&root) == before, "{path}");
    }

    let (code, out) = call("/api/conversations/c1/runs/ab/undo", "{}");
    assert_eq!((code, out.as_str()), (200, r#"{"files":["a.txt"],"conflicts":[]}"#));
    assert_eq!(fs::read_to_string(project.join("a.txt")).unwrap(), "before");
    assert!(!app.join("undo/c1/ab.json").exists(), "nothing of the run is left to undo");
    let undone = fs::read_to_string(app.join("library/conversations/c1.json")).unwrap();
    assert!(undone.contains(r#""text":"answer 😀""#) && undone.contains(r#""type":"undo_run""#) && undone.contains(r#""goal""#), "{undone}");

    let (code, out) = call("/api/conversations/c1/branch", r#"{"seq":2}"#);
    assert!(code == 200 && out.contains(r#""branchOf":{"id":"c1","seq":2"#) && !out.contains(r#""goal""#), "{code} {out}");
    let chats: Vec<_> = fs::read_dir(app.join("library/conversations")).unwrap().flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "json")).collect();
    assert_eq!(chats.len(), 2);
    assert_eq!(fs::read_to_string(app.join("library/conversations/c1.json")).unwrap(), undone, "the branch only reads");

    let (code, out) = call("/api/checkpoints/clean", "");
    assert!(code == 200 && out.contains(r#""removed":2"#) && out.contains(r#""checkpoints":1"#), "{code} {out}");
    assert_eq!(git(&store, &["for-each-ref", "--format=%(refname)"]), format!("refs/kesher/c1/{new}"));
    assert!(!app.join("checkpoints/conv/c9.json").exists());

    assert_eq!(call("/api/turns/owner", r#"{"owner":"app"}"#).0, 200);
    declined("after");
    assert_eq!(fs::read_to_string(app.join("library/conversations/c1.json")).unwrap(), undone);
}
