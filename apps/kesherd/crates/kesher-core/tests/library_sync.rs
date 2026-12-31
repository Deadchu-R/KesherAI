use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use kesher_base::json::Value;
use kesher_core::gzip::{gunzip, gzip};
use kesher_core::library_sync::{sync_root, ChatOwner, Kind, LibrarySync, OwnerSave, SYNC_SUBFOLDER};

const GOLDEN: &str = include_str!("fixtures/library_sync.jsonl");

struct Temp(PathBuf);

impl Temp {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let time = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let path = std::env::temp_dir().join(format!(
            "kesher-library-sync-{}-{time}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[derive(Default)]
struct Owner<'a> {
    response: Option<&'a str>,
    elsewhere: Option<&'a str>,
    calls: Vec<Value>,
}

impl ChatOwner for Owner<'_> {
    fn holds(&self) -> bool {
        self.response.is_some()
    }

    fn elsewhere(&self, id: &str) -> bool {
        self.elsewhere == Some(id)
    }

    fn save_remote(&mut self, id: &str, chat: &Value) -> io::Result<OwnerSave> {
        self.calls.push(Value::text(format!("{id}:false:{}", chat.write())));
        Ok(match self.response {
            Some("confirmed") => OwnerSave::Confirmed,
            Some("reject") => OwnerSave::Unconfirmed,
            _ => OwnerSave::Local,
        })
    }
}

fn put(root: &Path, path: &str, bytes: &[u8]) {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, bytes).unwrap();
}

fn snapshot(root: &Path) -> Value {
    let dirs = ["local/conversations", "local/projects", "local/unsaved", "sync/KesherAI/conversations", "sync/KesherAI/projects"];
    let mut files = Vec::new();
    for dir in dirs {
        for entry in fs::read_dir(root.join(dir)).into_iter().flatten() {
            let entry = entry.unwrap();
            let name = entry.file_name().into_string().unwrap();
            let bytes = fs::read(entry.path()).unwrap();
            let bytes = if bytes.starts_with(&[0x1f, 0x8b]) { gunzip(&bytes, 1_000_000).unwrap() } else { bytes };
            let value = if bytes.is_empty() { Value::text("") } else { Value::parse(std::str::from_utf8(&bytes).unwrap()).unwrap() };
            files.push((format!("{dir}/{name}"), value));
        }
    }
    files.sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
    Value::Obj(files)
}

fn save(root: &Path, sync: &mut LibrarySync, kind: Kind, id: &str, value: &Value) {
    let json = value.write();
    let body = if json.encode_utf16().count() > 65536 { gzip(json.as_bytes()) } else { json.into_bytes() };
    let folder = if kind == Kind::Projects { "projects" } else { "conversations" };
    put(root, &format!("local/{folder}/{id}.json"), &body);
    sync.copy_save(kind, id, &body).unwrap();
}

fn run(input: &Value) -> Value {
    let temp = Temp::new();
    let root = &temp.0;
    let mut owner = Owner {
        response: input.get("owner").and_then(Value::as_str),
        elsewhere: input.get("elsewhere").and_then(Value::as_str),
        ..Owner::default()
    };
    let sync_dir = root.join("sync");
    let folder = match input.get("folder").and_then(Value::as_str) {
        Some("off") => None,
        Some("empty") => Some(Path::new("")),
        _ => Some(sync_dir.as_path()),
    };
    let mut sync = LibrarySync::new(&root.join("local"), folder);
    if let Some(Value::Obj(files)) = input.get("files") {
        for (path, value) in files {
            let body = if value.as_str() == Some("") { String::new() } else { value.write() };
            put(root, path, body.as_bytes());
        }
    }

    let mut counts = Vec::new();
    let mut states = Vec::new();
    let Some(Value::Arr(steps)) = input.get("steps") else { panic!("missing steps") };
    for step in steps {
        let Value::Arr(step) = step else { panic!("invalid step") };
        let id = step.get(1).and_then(Value::as_str).unwrap_or_default();
        match step[0].as_str().unwrap() {
            "import" => {
                counts.push(Value::Num(sync.import_from_sync(&mut owner).unwrap().to_string()));
                states.push(snapshot(root));
            }
            "save" => {
                let title = step[2].as_str().map_or_else(
                    || "x".repeat(step[2].get("repeat").unwrap().write().parse().unwrap()), str::to_owned,
                );
                let value = Value::Obj(vec![
                    ("id".into(), Value::text(id)),
                    ("title".into(), Value::text(title)),
                    ("updatedAt".into(), Value::text("saved")),
                    ("messages".into(), Value::Arr(vec![])),
                    ("events".into(), Value::Arr(vec![])),
                ]);
                save(root, &mut sync, Kind::Conversations, id, &value);
            }
            "saveProject" => {
                let value = Value::Obj(vec![
                    ("id".into(), Value::text(id)),
                    ("name".into(), Value::text("פרויקט")),
                    ("updatedAt".into(), Value::text("saved")),
                ]);
                save(root, &mut sync, Kind::Projects, id, &value);
            }
            op @ ("delete" | "deleteProject") => {
                let (kind, folder) = if op == "delete" { (Kind::Conversations, "conversations") } else { (Kind::Projects, "projects") };
                fs::remove_file(root.join(format!("local/{folder}/{id}.json"))).unwrap();
                sync.delete_copy(kind, id).unwrap();
            }
            op => panic!("unknown operation {op}"),
        }
    }
    Value::Obj(vec![
        ("counts".into(), Value::Arr(counts)),
        ("calls".into(), Value::Arr(owner.calls)),
        ("states".into(), Value::Arr(states)),
    ])
}

#[test]
fn matches_typescript() {
    for line in GOLDEN.lines() {
        let row = Value::parse(line).unwrap();
        let input = row.get("input").unwrap();
        let output = run(input);
        let actual = Value::Obj(vec![("input".into(), input.clone()), ("output".into(), output)]);
        assert_eq!(actual.write(), line, "{}", input.get("name").unwrap().write());
    }
}

#[test]
fn confines_paths_and_keeps_newer_local_files_during_replay() {
    let temp = Temp::new();
    let root = &temp.0;
    let folder = root.join("sync");
    assert_eq!(sync_root(Some(&folder)), Some(folder.join(SYNC_SUBFOLDER)));
    assert_eq!(sync_root(Some(Path::new(""))), None);
    assert_eq!(sync_root(None), None);
    let mut sync = LibrarySync::new(&root.join("local"), Some(&folder));
    let newer = br#"{"id":"chat","updatedAt":"2026-02"}"#;
    let older = br#"{"id":"chat","updatedAt":"2026-01"}"#;
    put(root, "local/conversations/chat.json", newer);
    put(root, "local/unsaved/chat.json", older);
    put(root, "sync/KesherAI/conversations/conflict.json", br#"{"id":"../other","updatedAt":"2026-03"}"#);
    assert!(sync.copy_save(Kind::Conversations, "../other", older).is_err());
    assert!(sync.delete_copy(Kind::Conversations, "..\\other").is_err());
    assert_eq!(sync.import_from_sync(&mut Owner::default()).unwrap(), 0);
    assert_eq!(fs::read(root.join("local/conversations/chat.json")).unwrap(), newer);
    assert_eq!(fs::read(root.join("local/unsaved/chat.replaced.json")).unwrap(), older);
    assert!(!root.join("local/conversations/conflict.json").exists());
}

#[test]
fn rechecks_conflict_copy_after_consulting_the_owner() {
    struct UpdatingOwner<'a>(&'a Path);

    impl ChatOwner for UpdatingOwner<'_> {
        fn holds(&self) -> bool {
            put(self.0, "local/conversations/chat copy.json", NEWER);
            true
        }

        fn elsewhere(&self, _: &str) -> bool {
            false
        }

        fn save_remote(&mut self, _: &str, _: &Value) -> io::Result<OwnerSave> {
            panic!("a conflict copy should not be delegated")
        }
    }

    const NEWER: &[u8] = br#"{"id":"chat","updatedAt":"2026-02"}"#;
    let temp = Temp::new();
    let root = &temp.0;
    let folder = root.join("sync");
    put(root, "sync/KesherAI/conversations/chat copy.json", br#"{"id":"chat","updatedAt":"2026-01"}"#);
    let mut sync = LibrarySync::new(&root.join("local"), Some(&folder));

    assert_eq!(sync.import_from_sync(&mut UpdatingOwner(root)).unwrap(), 0);
    assert_eq!(fs::read(root.join("local/conversations/chat copy.json")).unwrap(), NEWER);
}

#[test]
fn delegates_canonical_scalar_ids_to_the_owner() {
    let temp = Temp::new();
    let root = &temp.0;
    let folder = root.join("sync");
    put(root, "sync/KesherAI/conversations/7.json", br#"{"id":7,"updatedAt":true}"#);
    put(root, "sync/KesherAI/conversations/true.json", br#"{"id":true,"updatedAt":true}"#);
    put(root, "sync/KesherAI/conversations/false.json", br#"{"id":false}"#);
    put(root, "sync/KesherAI/conversations/0.json", br#"{"id":0}"#);
    let newer = br#"{"0":"extra","id":"newer","updatedAt":"2026-02"}"#;
    put(root, "local/conversations/newer.json", newer);
    put(root, "sync/KesherAI/conversations/newer.json", br#"{"id":"newer","updatedAt":"2026-01"}"#);
    let mut sync = LibrarySync::new(&root.join("local"), Some(&folder));
    let mut owner = Owner { response: Some("reject"), ..Owner::default() };

    assert_eq!(sync.import_from_sync(&mut owner).unwrap(), 0);
    assert_eq!(owner.calls, [
        Value::text(r#"7:false:{"id":7,"updatedAt":true}"#),
        Value::text(r#"true:false:{"id":true,"updatedAt":true}"#),
    ]);
    assert!(!root.join("local/conversations/7.json").exists());
    assert!(!root.join("local/conversations/true.json").exists());
    assert_eq!(fs::read(root.join("local/conversations/newer.json")).unwrap(), newer);
}

#[test]
fn imports_gzipped_conflict_without_changing_file_bytes() {
    let temp = Temp::new();
    let root = &temp.0;
    let folder = root.join("sync");
    let bytes = gzip(r#"{ "id": "chat", "updatedAt": "2026-01", "title": "שלום" }"#.as_bytes());
    put(root, "sync/KesherAI/conversations/chat copy.json", &bytes);
    let mut sync = LibrarySync::new(&root.join("local"), Some(&folder));
    let mut owner = Owner { response: Some("confirmed"), ..Owner::default() };
    assert_eq!(sync.import_from_sync(&mut owner).unwrap(), 1);
    assert_eq!(fs::read(root.join("local/conversations/chat copy.json")).unwrap(), bytes);
    assert!(owner.calls.is_empty());
}

#[cfg(unix)]
#[test]
fn refuses_linked_sync_directories() {
    let temp = Temp::new();
    let root = &temp.0;
    let folder = root.join("sync");
    put(root, "outside/chat.json", b"outside");
    fs::create_dir_all(folder.join(SYNC_SUBFOLDER)).unwrap();
    std::os::unix::fs::symlink(root.join("outside"), folder.join(SYNC_SUBFOLDER).join("conversations")).unwrap();
    let mut sync = LibrarySync::new(&root.join("local"), Some(&folder));
    assert!(sync.copy_save(Kind::Conversations, "chat", b"inside").is_err());
    assert!(sync.delete_copy(Kind::Conversations, "chat").is_err());
    assert_eq!(fs::read(root.join("outside/chat.json")).unwrap(), b"outside");
}

#[test]
fn refuses_local_directory_replaced_by_owner() {
    struct ReplacingOwner<'a>(&'a Path);

    impl ChatOwner for ReplacingOwner<'_> {
        fn holds(&self) -> bool {
            true
        }

        fn elsewhere(&self, _: &str) -> bool {
            false
        }

        fn save_remote(&mut self, _: &str, _: &Value) -> io::Result<OwnerSave> {
            let chats = self.0.join("local/conversations");
            fs::remove_dir(&chats)?;
            #[cfg(unix)]
            std::os::unix::fs::symlink(self.0.join("outside"), &chats)?;
            #[cfg(not(unix))]
            fs::write(&chats, b"replacement")?;
            Ok(OwnerSave::Local)
        }
    }

    let temp = Temp::new();
    let root = &temp.0;
    let folder = root.join("sync");
    put(root, "outside/chat.json", b"outside");
    put(root, "sync/KesherAI/conversations/chat.json", br#"{"id":"chat","updatedAt":"2026-01"}"#);
    let mut sync = LibrarySync::new(&root.join("local"), Some(&folder));

    let error = sync.import_from_sync(&mut ReplacingOwner(root)).unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
    assert_eq!(fs::read(root.join("outside/chat.json")).unwrap(), b"outside");
}
