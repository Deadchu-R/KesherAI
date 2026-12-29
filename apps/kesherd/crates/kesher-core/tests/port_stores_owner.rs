//! SD-43 over loopback: who may ask `/store/owners`, and that each store's files come out the same under either owner.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

const TOKEN: &str = "test-token-0123456789";

fn send(at: SocketAddr, method: &str, target: &str, headers: &str, body: &str) -> (u16, String) {
    let mut s = TcpStream::connect(at).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    s.write_all(format!("{method} {target} HTTP/1.1\r\n{headers}Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).unwrap();
    let (head, body) = out.split_once("\r\n\r\n").unwrap();
    (head.split(' ').nth(1).unwrap().parse().unwrap(), body.to_string())
}

/// Every file of the data folder but the settings and the owner locks, with its bytes.
fn files(root: &Path, at: &Path, out: &mut BTreeMap<PathBuf, Vec<u8>>) {
    for entry in std::fs::read_dir(at).unwrap().map(Result::unwrap) {
        let path = entry.path();
        let name = path.strip_prefix(root).unwrap().to_path_buf();
        if name == Path::new("owners") || name == Path::new("config.json") {
            continue;
        }
        if path.is_dir() {
            files(root, &path, out);
        } else {
            out.insert(name, std::fs::read(path).unwrap());
        }
    }
}

#[test]
fn the_files_are_the_same_under_each_owner_and_only_the_app_may_ask() {
    let dir = std::env::temp_dir().join(format!("kesher-stores-owner-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    for folder in ["canvases", "sheets", "decks", "pages", "ideas", "design-proposals/d-20260101-abcdef"] {
        std::fs::create_dir_all(dir.join(folder)).unwrap();
    }
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(dir.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    let auth = format!("Authorization: Bearer {TOKEN}\r\n");
    let named = |d: &Path| format!("{auth}x-kesher-data: {}\r\n", d.display().to_string().replace('%', "%25").replace(' ', "%20"));
    let with = named(&dir);

    let ready = ["sd-prompts", "sd-canvases", "sd-design-proposals", "sd-sheets", "sd-decks", "sd-pages", "sd-ideas"];
    let owners: Vec<String> = ready.iter().map(|s| format!(r#""{s}":"kesherd""#)).collect();
    let config = format!(r#"{{"kesherd":{{"enabled":true,"owners":{{{}}}}}}}"#, owners.join(","));
    std::fs::write(dir.join("config.json"), &config).unwrap();

    // No sign-in, a wrong one, and another data folder are refused, and take no lock.
    for method in ["GET", "POST"] {
        assert_eq!(send(at, method, "/store/owners", "", "").0, 401);
        assert_eq!(send(at, method, "/store/owners", "Authorization: Bearer other-token-0123456789\r\n", "").0, 401);
        assert_ne!(send(at, method, "/store/owners", &named(&std::env::temp_dir()), "").0, 200);
    }
    assert!(!dir.join("owners").exists());

    let write = || {
        let text = r#"{"was":null,"text":"{\"id\":\"a\",\"title\":\"A\"}"}"#;
        for item in ["canvas/a", "design-proposal/d-20260101-abcdef", "sheet/a", "deck/a", "page/a", "idea/a"] {
            assert_eq!(send(at, "POST", &format!("/store/{item}"), &with, text).0, 200, "{item}");
        }
        let prompt = r#"{"prompt":{"id":"a","command":"c","title":"T","text":"x","updatedAt":"2026-03-01T10:00:00.000Z"}}"#;
        assert_eq!(send(at, "POST", "/store/prompts", &with, prompt).0, 200);
        let mut all = BTreeMap::new();
        files(&dir, &dir, &mut all);
        all
    };
    let by_app = write();
    for file in by_app.keys() {
        std::fs::remove_file(dir.join(file)).unwrap();
    }

    let (status, body) = send(at, "POST", "/store/owners", &with, "");
    assert_eq!(status, 200);
    assert_eq!(body.matches(r#""owner":"kesherd","ready":true,"held":true"#).count(), ready.len(), "{body}");
    assert_eq!(by_app.len(), ready.len());
    assert_eq!(write(), by_app);

    // Back to the app: the locks are let go and the files stay as they are.
    std::fs::write(dir.join("config.json"), "{}").unwrap();
    let (status, body) = send(at, "GET", "/store/owners", &with, "");
    assert_eq!((status, body.matches(r#""held":false"#).count()), (200, 9), "{body}");
    let mut after = BTreeMap::new();
    files(&dir, &dir, &mut after);
    assert_eq!(after, by_app);
    std::fs::remove_dir_all(&dir).unwrap();
}
