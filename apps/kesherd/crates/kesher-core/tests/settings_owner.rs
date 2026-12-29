//! KS-14: kesherd as the writer of the app's `config.json` (`src/port/settings_owner.rs`), asked over loopback as the
//! app would. The text is written byte for byte (the recorded saves of KS1.1), a second owner is refused both ways, a
//! late write does nothing, the two sides never write together, and no one but the app is let in. Made-up data only.

use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use kesher_core::api::Json;
use kesher_core::group_lock::{GroupLock, Owner, Refused};

const TOKEN: &str = "test-token-0123456789";
const SEALED: &str = "enc:v1:bWFkZS11cC1zZWFsZWQ=";

struct Served {
    at: SocketAddr,
    top: PathBuf,
    app: PathBuf,
}

impl Drop for Served {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.top);
    }
}

/// A whole settings file that hands itself to kesherd, with a sealed value kesherd cannot open.
fn chosen(port: u32) -> String {
    format!("{{\n  \"port\": {port},\n  \"github\": {{\n    \"token\": \"{SEALED}\"\n  }},\n  \"kesherd\": {{\n    \"enabled\": true,\n    \"owners\": {{\n      \"settings\": \"kesherd\"\n    }}\n  }}\n}}\n")
}

fn served(name: &str, settings: &str) -> Served {
    let top = std::env::temp_dir().join(format!("kesherd-settings-owner-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&top);
    fs::create_dir_all(top.join("app")).unwrap();
    let real = fs::canonicalize(&top).unwrap();
    let top = PathBuf::from(real.to_str().unwrap().strip_prefix(r"\\?\").unwrap_or(real.to_str().unwrap()));
    let app = top.join("app");
    fs::write(app.join("config.json"), settings).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let at = listener.local_addr().unwrap();
    let status = Arc::new(kesher_core::ServiceStatus::default().app_dir(app.clone()));
    std::thread::spawn(move || kesher_core::serve_with(listener, Arc::from(TOKEN), Duration::from_secs(15), status));
    Served { at, top, app }
}

fn encode(path: &Path) -> String {
    path.to_str().unwrap().bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

impl Served {
    fn send(&self, step: &str, headers: &str, body: &str) -> (u16, String) {
        let mut s = TcpStream::connect(self.at).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
        s.write_all(format!("POST /v1/settings-owner/{step} HTTP/1.1\r\n{headers}Content-Length: {}\r\n\r\n{body}", body.len()).as_bytes()).unwrap();
        let mut out = String::new();
        let _ = s.read_to_string(&mut out);
        let (head, body) = out.split_once("\r\n\r\n").unwrap();
        (head.split(' ').nth(1).unwrap().parse().unwrap(), body.to_string())
    }

    fn app_headers(&self) -> String {
        format!("Authorization: Bearer {TOKEN}\r\nx-kesher-data: {}\r\n", encode(&self.app))
    }

    fn ask(&self, step: &str, body: &str) -> (u16, String) {
        self.send(step, &self.app_headers(), body)
    }

    fn claim(&self) -> (u16, String) {
        self.ask("claim", &format!("{{\"appPid\":{}}}", std::process::id()))
    }

    fn epoch(&self) -> String {
        let (status, body) = self.claim();
        assert_eq!(status, 200, "{body}");
        Json::parse(&body).unwrap().get("epoch").and_then(Json::as_str).unwrap().to_string()
    }

    fn write(&self, epoch: &str, text: &str) -> (u16, String) {
        self.ask("write", &Json::Obj(vec![("epoch".into(), Json::text(epoch)), ("text".into(), Json::text(text))]).write())
    }

    fn file(&self) -> PathBuf {
        self.app.join("config.json")
    }

    fn read(&self) -> String {
        fs::read_to_string(self.file()).unwrap()
    }
}

#[test]
fn every_recorded_save_is_written_byte_for_byte() {
    let s = served("replay", &chosen(1));
    let epoch = s.epoch();
    let mut saves = 0;
    for line in include_str!("fixtures/config-saves.jsonl").lines() {
        let line = Json::parse(line).unwrap();
        // What a save left on the disk ("before" also holds damaged inputs).
        for key in ["file", "after"] {
            let Some(text) = line.get(key).and_then(Json::as_str).filter(|t| t.trim_start().starts_with('{')) else { continue };
            assert_eq!(s.write(&epoch, text).0, 200);
            assert_eq!(s.read(), text);
            assert_eq!(fs::read_to_string(s.app.join("last-good").join("config.json")).unwrap(), text);
            saves += 1;
        }
    }
    assert!(saves > 0, "the recording holds no whole file");
}

#[test]
fn a_sealed_value_is_stored_as_sent_and_only_a_whole_file_is_taken() {
    let s = served("sealed", &chosen(1));
    let epoch = s.epoch();
    assert_eq!(s.write(&epoch, &chosen(2)).0, 200);
    assert_eq!(s.read(), chosen(2));
    assert!(s.read().contains(SEALED));
    for bad in ["", "[]", "{\"port\":", "null"] {
        assert_eq!(s.write(&epoch, bad).0, 400, "{bad}");
        assert_eq!(s.read(), chosen(2), "{bad}");
    }
    #[cfg(unix)]
    assert_eq!(std::os::unix::fs::PermissionsExt::mode(&fs::metadata(s.file()).unwrap().permissions()) & 0o777, 0o600);
}

#[test]
fn only_a_file_that_hands_itself_over_is_claimed() {
    for (name, text) in [
        ("off", chosen(1).replace("\"enabled\": true", "\"enabled\": false")),
        ("app", chosen(1).replace("\"settings\": \"kesherd\"", "\"settings\": \"app\"")),
        ("none", "{\n  \"port\": 1\n}\n".to_string()),
        ("broken", "{".to_string()),
    ] {
        let s = served(name, &text);
        assert_eq!(s.claim().0, 503, "{name}");
        assert_eq!(s.write("any", &chosen(2)).0, 409, "{name}");
        assert_eq!(s.read(), text, "{name}");
        assert!(!fs::read_dir(&s.app).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains(".engine.")), "{name}");
    }
}

#[test]
fn a_second_owner_is_refused_both_ways() {
    let s = served("second", &chosen(1));
    let app = GroupLock::claim(&s.file(), Owner::App).unwrap();
    assert_eq!(s.claim().0, 409);
    assert_eq!(s.write("any", &chosen(2)).0, 409);
    assert_eq!(s.read(), chosen(1));
    drop(app);
    s.epoch();
    assert!(matches!(GroupLock::claim(&s.file(), Owner::App), Err(Refused::Held(h)) if h.owner == Owner::Kesherd));
}

#[test]
fn a_write_that_arrives_after_its_claim_ended_does_nothing() {
    let s = served("late", &chosen(1));
    let old = s.epoch();
    assert_eq!(s.ask("release", "{}"), (200, r#"{"released":true}"#.to_string()));
    assert_eq!(s.write(&old, &chosen(2)).0, 409);
    let app = GroupLock::claim(&s.file(), Owner::App).unwrap();
    assert_eq!(s.write(&old, &chosen(2)).0, 409);
    drop(app);
    let new = s.epoch();
    assert_eq!(s.write(&old, &chosen(2)).0, 409);
    // Asked again without a release (an answer that was lost): only the last epoch writes.
    let last = s.epoch();
    assert_eq!(s.write(&new, &chosen(2)).0, 409);
    assert_eq!(s.read(), chosen(1));
    assert_eq!(s.write(&last, &chosen(3)).0, 200);
    assert_eq!(s.ask("release", "{}").0, 200);
    assert_eq!(s.ask("release", "{}"), (200, r#"{"released":false}"#.to_string()));
}

#[test]
fn the_two_sides_never_write_together() {
    let s = served("together", &chosen(1));
    let done = AtomicBool::new(false);
    let (kesherd_wrote, app_wrote) = (AtomicUsize::new(0), AtomicUsize::new(0));
    let end = Instant::now() + Duration::from_secs(30);
    /// Ends the app's side also when the other one fails.
    struct Done<'a>(&'a AtomicBool);
    impl Drop for Done<'_> {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }
    std::thread::scope(|scope| {
        let ending = Done(&done);
        scope.spawn(|| {
            // The app's side: under its own claim the file is its alone.
            while !done.load(Ordering::SeqCst) {
                let Ok(lock) = GroupLock::claim(&s.file(), Owner::App) else { continue };
                // A rename, as the app saves.
                fs::write(s.app.join("app.tmp"), chosen(7)).unwrap();
                fs::rename(s.app.join("app.tmp"), s.file()).unwrap();
                std::thread::sleep(Duration::from_millis(3));
                assert_eq!(s.read(), chosen(7), "kesherd wrote while the app held the file");
                drop(lock);
                app_wrote.fetch_add(1, Ordering::SeqCst);
                std::thread::sleep(Duration::from_millis(1));
            }
        });
        while (kesherd_wrote.load(Ordering::SeqCst) < 20 || app_wrote.load(Ordering::SeqCst) < 20) && Instant::now() < end {
            let (status, body) = s.claim();
            if status != 200 {
                assert_eq!(status, 409, "{body}");
                std::thread::sleep(Duration::from_millis(1));
                continue;
            }
            let epoch = Json::parse(&body).unwrap().get("epoch").and_then(Json::as_str).unwrap().to_string();
            assert_eq!(s.write(&epoch, &chosen(8)).0, 200);
            assert_eq!(s.read(), chosen(8), "the app wrote while kesherd held the file");
            kesherd_wrote.fetch_add(1, Ordering::SeqCst);
            assert_eq!(s.ask("release", "{}").0, 200);
            std::thread::sleep(Duration::from_millis(1));
        }
        drop(ending);
    });
    assert!(kesherd_wrote.load(Ordering::SeqCst) >= 20 && app_wrote.load(Ordering::SeqCst) >= 20);
}

#[test]
fn an_app_that_is_gone_no_longer_holds_the_file() {
    let s = served("gone", &chosen(1));
    // No process has this id.
    assert_eq!(s.ask("claim", "{\"appPid\":2147480000}").0, 200);
    let end = Instant::now() + Duration::from_secs(60);
    loop {
        if GroupLock::claim(&s.file(), Owner::App).is_ok() {
            break;
        }
        assert!(Instant::now() < end, "still held");
        std::thread::sleep(Duration::from_millis(500));
    }
}

#[test]
fn no_one_but_the_app_is_let_in() {
    let s = served("access", &chosen(1));
    let data = format!("x-kesher-data: {}\r\n", encode(&s.app));
    let elsewhere = format!("Authorization: Bearer {TOKEN}\r\nx-kesher-data: {}\r\n", encode(&s.top));
    for step in ["claim", "write", "release"] {
        for (headers, want) in [
            (data.clone(), 401),
            // A paired phone's key and a hub's are the app's to check: kesherd takes only its own token.
            (format!("{data}Authorization: Bearer kd_made-up-device-key\r\n"), 401),
            (format!("{}Origin: http://127.0.0.1\r\n", s.app_headers()), 403),
            (elsewhere.clone(), 503),
            // No data folder named: there is no file to speak of.
            (format!("Authorization: Bearer {TOKEN}\r\n"), 503),
        ] {
            assert_eq!(s.send(step, &headers, "{}").0, want, "{step}: {headers}");
        }
    }
    assert_eq!(s.read(), chosen(1));
}
