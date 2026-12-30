//! update_feed.rs against packages/core/src/update-feed.ts (the golden cases of update-feed.identity.test.ts), and the
//! disk rules on a fake disk with made-up folders: no real file is read, written or removed.

mod golden;

use std::cell::RefCell;
use std::cmp::Ordering;
use std::collections::BTreeMap;

use kesher_core::json::Value;
use kesher_core::update_feed::*;

fn feed_value(feed: Option<Feed>) -> Value {
    let Some(feed) = feed else { return Value::Null };
    let files = feed
        .files
        .iter()
        .map(|f| {
            let mut o = vec![("name".to_string(), Value::text(&f.name)), ("size".to_string(), Value::number(f.size))];
            if let Some(s) = &f.sha512 {
                o.push(("sha512".to_string(), Value::text(s)));
            }
            Value::Obj(o)
        })
        .collect();
    Value::Obj(vec![("version".to_string(), Value::text(&feed.version)), ("files".to_string(), Value::Arr(files))])
}

#[test]
fn same_as_typescript() {
    let cases = golden::cases("update_feed");
    assert!(cases.len() > 40);
    for (line, case) in cases {
        let name = case.get("fn").and_then(Value::as_str).unwrap();
        let input = case.get("in").unwrap();
        let text = |k: &str| input.get(k).and_then(Value::as_str);
        let got = match name {
            "feedName" => Value::text(feed_name(text("platform").unwrap())),
            "parseFeed" => feed_value(parse_feed(text("yml").unwrap())),
            "safeFeedFile" => Value::Bool(safe_feed_file(text("name").unwrap())),
            "parseRange" => match parse_range(text("header"), input.get("size").and_then(Value::as_f64).unwrap()) {
                Some((a, b)) => Value::Obj(vec![("start".to_string(), Value::number(a)), ("end".to_string(), Value::number(b))]),
                None => Value::Null,
            },
            other => panic!("unknown fn {other}"),
        };
        assert_eq!(got.write(), case.get("out").unwrap().write(), "{line}");
    }
}

/// A disk in memory: (folder, name) to bytes. Its "sha512" is a hex of the real one.
#[derive(Default)]
struct Fake {
    files: RefCell<BTreeMap<(String, String), Vec<u8>>>,
}

impl Fake {
    fn put(&self, dir: &str, name: &str, data: &str) {
        self.files.borrow_mut().insert((dir.into(), name.into()), data.as_bytes().to_vec());
    }
    fn text(&self, dir: &str, name: &str) -> Option<String> {
        self.files.borrow().get(&(dir.to_string(), name.to_string())).map(|b| String::from_utf8_lossy(b).into_owned())
    }
    fn names(&self, dir: &str) -> Vec<String> {
        self.files.borrow().keys().filter(|(d, _)| d == dir).map(|(_, n)| n.clone()).collect()
    }
}

fn hex(data: &[u8]) -> String {
    sha512(data).iter().map(|b| format!("{b:02x}")).collect()
}

impl FeedDisk for Fake {
    fn path(&self, dir: &str, name: &str) -> String {
        format!("{dir}/{name}")
    }
    fn exists(&self, dir: &str, name: &str) -> bool {
        self.text(dir, name).is_some()
    }
    fn read_text(&self, dir: &str, name: &str) -> Option<String> {
        self.text(dir, name)
    }
    fn list(&self, dir: &str) -> Result<Vec<String>, String> {
        Ok(self.names(dir))
    }
    fn make_dir(&self, _dir: &str) -> Result<(), String> {
        Ok(())
    }
    fn remove(&self, dir: &str, name: &str) -> Result<(), String> {
        self.files.borrow_mut().remove(&(dir.to_string(), name.to_string()));
        Ok(())
    }
    fn copy_in(&self, from: &str, dir: &str, name: &str) -> Result<(), String> {
        let (d, n) = from.rsplit_once('/').ok_or("no folder")?;
        let data = self.files.borrow().get(&(d.to_string(), n.to_string())).cloned().ok_or("missing")?;
        self.files.borrow_mut().insert((dir.into(), name.into()), data);
        Ok(())
    }
    fn write_text(&self, dir: &str, name: &str, text: &str) -> Result<(), String> {
        self.put(dir, name, text);
        Ok(())
    }
    fn sha512_base64(&self, dir: &str, name: &str) -> Option<String> {
        self.files.borrow().get(&(dir.to_string(), name.to_string())).map(|b| hex(b))
    }
}

const FEED: &str = "version: 1.2.0\nfiles:\n  - url: Setup-1.2.0.exe\n    sha512: SHA\n    size: 10\n  - url: Setup-1.2.0.exe.blockmap\n    size: 2\n";

fn by_version(a: &str, b: &str) -> Ordering {
    a.cmp(b)
}

#[test]
fn sha512_known_answers() {
    assert_eq!(hex(b"abc"), "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f");
    assert!(hex(b"").starts_with("cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce"));
    assert_eq!(hex(&[b'a'; 200]).len(), 128);
}

#[test]
fn newest_feed_takes_the_highest_complete_one() {
    let disk = Fake::default();
    disk.put("/made-up/a", "latest.yml", FEED);
    disk.put("/made-up/a", "Setup-1.2.0.exe", "x");
    disk.put("/made-up/a", "Setup-1.2.0.exe.blockmap", "y");
    // Newer, but a file it names is missing.
    disk.put("/made-up/b", "latest.yml", &FEED.replace("1.2.0", "1.3.0"));
    disk.put("/made-up/b", "Setup-1.3.0.exe", "x");
    // Older and complete.
    disk.put("/made-up/c", "latest.yml", "version: 1.1.0\nfiles:\n  - url: o.exe\n");
    disk.put("/made-up/c", "o.exe", "x");
    let folders: Vec<String> = ["/made-up/a", "/made-up/b", "/made-up/c", "/made-up/none"].iter().map(|s| s.to_string()).collect();
    let (folder, feed) = newest_feed(&disk, &folders, &by_version, "win32").unwrap();
    assert_eq!((folder.as_str(), feed.version.as_str()), ("/made-up/a", "1.2.0"));
    assert!(newest_feed(&disk, &folders[3..], &by_version, "win32").is_none());
    assert!(newest_feed(&disk, &folders[..1], &by_version, "linux").is_none());
}

#[test]
fn keep_for_feed_keeps_one_installer_and_a_feed_that_lists_only_it() {
    let disk = Fake::default();
    disk.put("/made-up/dl", "Setup-1.2.0.exe", "bin");
    disk.put("/made-up/kept", "old.exe", "old");
    disk.put("/made-up/kept", "latest.yml", "stale");
    keep_for_feed(&disk, "/made-up/kept", "/made-up/dl/Setup-1.2.0.exe", FEED, "win32").unwrap();
    assert_eq!(disk.names("/made-up/kept"), vec!["Setup-1.2.0.exe", "latest.yml"]);
    assert_eq!(disk.text("/made-up/kept", "latest.yml").unwrap(), "version: 1.2.0\nfiles:\n  - url: Setup-1.2.0.exe\n    sha512: SHA\n    size: 10\n");
    // A feed that does not name the installer changes nothing.
    keep_for_feed(&disk, "/made-up/kept", "/made-up/dl/Other.exe", FEED, "win32").unwrap();
    keep_for_feed(&disk, "/made-up/kept", "/made-up/dl/Setup-1.2.0.exe", "nothing", "win32").unwrap();
    assert_eq!(disk.names("/made-up/kept").len(), 2);
}

#[test]
fn keep_previous_and_read_previous_check_the_fingerprint() {
    let disk = Fake::default();
    let sha = hex(b"bin");
    disk.put("/made-up/feed", "latest.yml", &FEED.replace("SHA", &sha));
    disk.put("/made-up/feed", "Setup-1.2.0.exe", "bin");
    disk.put("/made-up/prev", "older.exe", "o");
    assert!(!keep_previous(&disk, "/made-up/feed", "/made-up/prev", "1.1.0", "win32").unwrap());
    assert!(disk.exists("/made-up/prev", "older.exe"));
    assert!(keep_previous(&disk, "/made-up/feed", "/made-up/prev", "1.2.0", "win32").unwrap());
    assert_eq!(disk.names("/made-up/prev"), vec!["Setup-1.2.0.exe", "previous.json"]);
    assert_eq!(disk.text("/made-up/prev", "previous.json").unwrap(), format!("{{\"version\":\"1.2.0\",\"name\":\"Setup-1.2.0.exe\",\"sha512\":\"{sha}\"}}"));
    assert_eq!(read_previous(&disk, "/made-up/prev"), Some(("1.2.0".to_string(), "/made-up/prev/Setup-1.2.0.exe".to_string())));
    // The file changed: it is never given out.
    disk.put("/made-up/prev", "Setup-1.2.0.exe", "tampered");
    assert_eq!(read_previous(&disk, "/made-up/prev"), None);
    // A copy kept before the fingerprint existed has none to check; a bad note or name gives nothing.
    disk.put("/made-up/prev", "previous.json", "{\"version\":\"1.0\",\"name\":\"Setup-1.2.0.exe\"}");
    assert!(read_previous(&disk, "/made-up/prev").is_some());
    disk.put("/made-up/prev", "previous.json", "{\"version\":\"1.0\",\"name\":\"../x\"}");
    assert_eq!(read_previous(&disk, "/made-up/prev"), None);
    disk.put("/made-up/prev", "previous.json", "null");
    assert_eq!(read_previous(&disk, "/made-up/prev"), None);
}

#[test]
fn the_switch_is_off_unless_asked_for() {
    assert!(!UpdateFeedSwitch::default().on);
    assert!(!UpdateFeedSwitch::from_lookup(&|_| None).on);
    assert!(!UpdateFeedSwitch::from_lookup(&|_| Some("true".to_string())).on);
    assert!(UpdateFeedSwitch::from_lookup(&|k| (k == SWITCH_ENV).then(|| "1".to_string())).on);
}
