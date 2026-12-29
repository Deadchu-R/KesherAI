//! W-8: the sync's real host on a made-up library and sync folder in a temporary place, with a cloud in memory. Its own
//! timer pushes; no file is lost or doubled.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kesher_core::json::Value;
use kesher_core::sync::host::{CloudSync, HostLibrary, SyncHost};
use kesher_core::sync::{CloudStore, DriveSync, Kind, LocalLibrary, RemoteItem, StatusStore, SyncStatus};

const NOW: &str = "2001-02-03T04:05:06.000Z";

fn chat(id: &str, updated: &str, title: &str, project: &str) -> Value {
    Value::parse(&format!(r#"{{"id":"{id}","title":"{title}","projectId":"{project}","createdAt":"2000-01-01T00:00:00.000Z","updatedAt":"{updated}","messages":[]}}"#)).unwrap()
}

fn of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// One file per id, as a cloud that never doubles would hold.
#[derive(Default, Clone)]
struct Memory {
    files: Arc<Mutex<BTreeMap<String, (Kind, Value)>>>,
    signed_out: Arc<AtomicBool>,
}

impl Memory {
    fn titles(&self) -> Vec<String> {
        self.files.lock().unwrap().iter().map(|(k, (_, v))| format!("{k} {}{}", of(v, "title"), of(v, "name"))).collect()
    }
    fn put(&self, id: &str, value: Value) {
        self.files.lock().unwrap().insert(format!("conversations/{id}"), (Kind::Conversations, value));
    }
}

impl CloudStore for Memory {
    fn connected(&self) -> bool {
        !self.signed_out.load(Ordering::SeqCst)
    }
    fn list(&self) -> Result<Vec<RemoteItem>, String> {
        Ok(self.files.lock().unwrap().iter().map(|(key, (kind, v))| RemoteItem { file_id: key.clone(), kind: *kind, id: of(v, "id").into(), updated_at: of(v, "updatedAt").into() }).collect())
    }
    fn download(&self, file: &str) -> Result<Value, String> {
        self.files.lock().unwrap().get(file).map(|f| f.1.clone()).ok_or_else(|| "gone".into())
    }
    fn upload(&self, kind: Kind, id: &str, value: &Value) -> Result<(), String> {
        self.files.lock().unwrap().insert(format!("{}/{id}", kind.as_str()), (kind, value.clone()));
        Ok(())
    }
    fn remove(&self, kind: Kind, id: &str) -> Result<(), String> {
        self.files.lock().unwrap().remove(&format!("{}/{id}", kind.as_str()));
        Ok(())
    }
}

#[derive(Default, Clone)]
struct Status(Arc<Mutex<SyncStatus>>);

impl StatusStore for Status {
    fn save(&self, status: &SyncStatus) -> Result<(), String> {
        *self.0.lock().unwrap() = status.clone();
        Ok(())
    }
}

struct Dir(PathBuf);

impl Dir {
    fn new() -> Dir {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!("kesher-sync-host-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::SeqCst)));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("cloud-folder")).unwrap();
        Dir(dir)
    }
    fn library(&self) -> HostLibrary {
        let folder = self.0.join("cloud-folder");
        HostLibrary::open(&self.0.join("library"), Box::new(move || Some(folder.clone()))).unwrap()
    }
    fn copy(&self, id: &str) -> PathBuf {
        self.0.join("cloud-folder/KesherAI/conversations").join(format!("{id}.json"))
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn host(dir: &Dir, clouds: &[Memory]) -> SyncHost {
    let library = dir.library();
    let syncs = clouds
        .iter()
        .map(|cloud| Arc::new(DriveSync::new(cloud.clone(), library.clone(), Status::default(), SyncStatus::default(), || NOW.to_string())) as Arc<dyn CloudSync>)
        .collect();
    SyncHost::start(library, syncs).unwrap()
}

fn until(what: &str, done: impl Fn() -> bool) {
    let end = Instant::now() + Duration::from_secs(20);
    while !done() {
        assert!(Instant::now() < end, "never: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn saves_and_deletes_are_pushed_by_the_timer_to_every_cloud() {
    let (dir, clouds) = (Dir::new(), [Memory::default(), Memory::default()]);
    let host = host(&dir, &clouds);
    host.save_chat(&chat("a", "", "first", ""), "2000-01-01T00:00:01.000Z").unwrap();
    host.save_chat(&chat("a", "", "second", ""), "2000-01-01T00:00:02.000Z").unwrap();
    until("the save", || clouds.iter().all(|c| c.titles() == ["conversations/a second"]));
    assert!(fs::read_to_string(dir.copy("a")).unwrap().contains("second"));
    host.delete_chat("a").unwrap();
    assert!(!dir.copy("a").exists());
    until("the delete", || clouds.iter().all(|c| c.titles().is_empty()));
    assert_eq!(host.sync_now().unwrap().downloaded, 0);
}

#[test]
fn the_pass_at_start_takes_and_sends() {
    let (dir, cloud) = (Dir::new(), Memory::default());
    cloud.put("there", chat("there", "2000-01-01T00:00:03.000Z", "from the cloud", ""));
    dir.library();
    fs::create_dir_all(dir.0.join("library/conversations")).unwrap();
    fs::write(dir.0.join("library/conversations/here.json"), chat("here", "2000-01-01T00:00:04.000Z", "local", "").write()).unwrap();
    let host = host(&dir, std::slice::from_ref(&cloud));
    until("the first pass", || cloud.titles().len() == 2 && host.library().items().len() == 2);
}

#[test]
fn the_sync_folder_is_taken_in_and_filled() {
    let dir = Dir::new();
    let folder = dir.0.join("cloud-folder/KesherAI/conversations");
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("o.json"), chat("o", "2000-01-01T00:00:05.000Z", "older", "").write()).unwrap();
    // A sync conflict's copy: the newer one wins, and no second file is made here.
    fs::write(folder.join("o (1).json"), chat("o", "2000-01-01T00:00:06.000Z", "newer", "").write()).unwrap();
    fs::write(folder.join("bad.json"), chat("../x", "2000-01-01T00:00:06.000Z", "no", "").write()).unwrap();
    let host = host(&dir, &[]);
    assert_eq!(of(&host.library().read(Kind::Conversations, "o").unwrap(), "title"), "newer");
    assert_eq!(fs::read_dir(dir.0.join("library/conversations")).unwrap().count(), 1);
    assert!(!dir.0.join("library/x.json").exists());
    assert_eq!(host.library().import_from_folder().unwrap(), 0);
    fs::remove_dir_all(dir.0.join("cloud-folder/KesherAI")).unwrap();
    assert_eq!(host.library().export_to_folder().unwrap(), 1);
    assert!(dir.copy("o").exists());
}

#[test]
fn a_deleted_project_moves_its_chats_out() {
    let (dir, cloud) = (Dir::new(), Memory::default());
    let host = host(&dir, std::slice::from_ref(&cloud));
    let project = Value::parse(r#"{"id":"p","name":"made up"}"#).unwrap();
    host.save_project(&project, "2000-01-01T00:00:01.000Z").unwrap();
    host.save_chat(&chat("c", "", "kept", "p"), "2000-01-01T00:00:02.000Z").unwrap();
    until("both", || cloud.titles().len() == 2);
    host.delete_project("p", "2000-01-01T00:00:07.000Z").unwrap();
    until("the move", || cloud.titles() == ["conversations/c kept"] && cloud.files.lock().unwrap().values().all(|(_, v)| v.get("projectId") == Some(&Value::Null)));
}

#[test]
fn a_held_chat_is_left_to_its_owner_and_its_writes_are_pushed() {
    let (dir, cloud) = (Dir::new(), Memory::default());
    let host = host(&dir, std::slice::from_ref(&cloud));
    host.save_chat(&chat("h", "", "mine", ""), "2000-01-01T00:00:01.000Z").unwrap();
    until("the save", || !cloud.titles().is_empty());
    host.hold("h", true);
    assert!(host.save_chat(&chat("h", "", "no", ""), NOW).is_err() && host.delete_chat("h").is_err());
    cloud.put("h", chat("h", "2000-01-01T00:00:09.000Z", "from another computer", ""));
    assert_eq!(host.sync_now().unwrap().downloaded, 0);
    // The owner's write.
    fs::write(dir.0.join("library/conversations/h.json"), chat("h", "2000-01-01T00:00:10.000Z", "owner's", "").write()).unwrap();
    host.noted(Kind::Conversations, "h").unwrap();
    until("the owner's write", || cloud.titles() == ["conversations/h owner's"]);
    host.hold("h", false);
    host.delete_chat("h").unwrap();
    until("the delete", || cloud.titles().is_empty());
}

#[test]
fn stopping_does_not_wait_for_what_is_not_due_and_the_next_start_sends_it() {
    let (dir, cloud) = (Dir::new(), Memory::default());
    let first = host(&dir, std::slice::from_ref(&cloud));
    first.save_chat(&chat("s", "", "late", ""), "2000-01-01T00:00:01.000Z").unwrap();
    let before = Instant::now();
    drop(first);
    assert!(before.elapsed() < Duration::from_secs(1));
    let _again = host(&dir, std::slice::from_ref(&cloud));
    until("the next pass", || cloud.titles() == ["conversations/s late"]);
}
