//! Integration tests for [`FsSavedDisk`] over real temporary files (R322).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use kesher_base::json::Value;
use kesher_core::travel_saved::{SavedDisk, SavedTravel};
use kesher_core::travel_saved_disk::FsSavedDisk;

struct TempDir(PathBuf);

impl TempDir {
    fn new(name: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("kesher-travel-saved-disk-{name}-{}-{n}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn flight_body() -> Value {
    Value::parse(
        r#"{"kind":"flight","query":{"from":"tlv","to":"FCO","depart":"2027-03-10","return":"2027-03-17","adults":2},"card":{"name":"Wizz Air","source":"google","price":327,"currency":"USD","ils":1184,"perPerson":true,"people":2}}"#,
    )
    .unwrap()
}

fn hebrew_stay_body() -> Value {
    Value::parse(
        r#"{"kind":"stay","query":{"city":"ירושלים","checkin":"2027-05-01","checkout":"2027-05-04","guests":2},"card":{"name":"מלון המלך דוד","source":"booking","price":2400,"currency":"ILS","people":2,"nights":3}}"#,
    )
    .unwrap()
}

#[test]
fn missing_file_returns_none_and_empty_store() {
    let dir = TempDir::new("missing");
    let file = dir.path().join("nested").join("travel-saved.json");
    let file_str = file.to_str().unwrap();

    let disk = FsSavedDisk::new();
    assert_eq!(disk.read(file_str), None);

    let mut store = SavedTravel::new(file_str, disk, Box::new(|| 1000.0), None);
    assert_eq!(store.all().unwrap(), Vec::new());
    assert!(!file.exists());
}

#[test]
fn write_then_read_creates_parent_dirs_and_replaces_tmp() {
    let dir = TempDir::new("roundtrip");
    let file = dir.path().join("a").join("b").join("travel-saved.json");
    let file_str = file.to_str().unwrap();
    let tmp = PathBuf::from(format!("{file_str}.tmp"));

    let mut store = SavedTravel::new(file_str, FsSavedDisk::new(), Box::new(|| 1234.0), None);
    let added = store.add(&flight_body()).unwrap();
    let id = added.get("id").and_then(Value::as_str).unwrap().to_string();

    assert!(file.exists());
    assert!(!tmp.exists());

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    }

    let raw = FsSavedDisk::new().read(file_str).unwrap();
    let raw_bytes = fs::read(&file).unwrap();
    assert_eq!(raw.as_bytes(), raw_bytes.as_slice());
    let parsed = Value::parse(&raw).unwrap();
    assert!(matches!(parsed.get("saved"), Some(Value::Arr(items)) if items.len() == 1));

    let mut reloaded = SavedTravel::new(file_str, FsSavedDisk::new(), Box::new(|| 2000.0), None);
    let got = reloaded.get(&id).unwrap().unwrap();
    assert_eq!(got, added);
    assert!(reloaded.remove(&id).unwrap());
    assert_eq!(reloaded.all().unwrap(), Vec::new());
}

#[test]
fn broken_json_file_is_rejected_and_left_untouched() {
    let dir = TempDir::new("broken-json");
    let file = dir.path().join("travel-saved.json");
    let file_str = file.to_str().unwrap();
    fs::write(&file, "{broken").unwrap();

    assert_eq!(FsSavedDisk::new().read(file_str).as_deref(), Some("{broken"));

    let mut store = SavedTravel::new(file_str, FsSavedDisk::new(), Box::new(|| 1.0), None);
    assert_eq!(store.all().unwrap_err(), "The saved options file cannot be read.");
    assert_eq!(store.add(&flight_body()).unwrap_err(), "The saved options file cannot be read.");
    assert_eq!(fs::read_to_string(&file).unwrap(), "{broken");
}

#[test]
fn invalid_utf8_file_is_rejected_and_left_untouched() {
    let dir = TempDir::new("broken-utf8");
    let file = dir.path().join("travel-saved.json");
    let file_str = file.to_str().unwrap();
    let bad_bytes = [0xff_u8, 0xfe, 0x00, 0x80];
    fs::write(&file, bad_bytes).unwrap();

    assert!(FsSavedDisk::new().read(file_str).is_some());

    let mut store = SavedTravel::new(file_str, FsSavedDisk::new(), Box::new(|| 1.0), None);
    assert_eq!(store.all().unwrap_err(), "The saved options file cannot be read.");
    assert_eq!(store.add(&flight_body()).unwrap_err(), "The saved options file cannot be read.");
    assert_eq!(fs::read(&file).unwrap(), bad_bytes);
}

#[test]
fn hebrew_text_survives_byte_for_byte() {
    let dir = TempDir::new("hebrew");
    let file = dir.path().join("travel-saved.json");
    let file_str = file.to_str().unwrap();

    let mut store = SavedTravel::new(file_str, FsSavedDisk::new(), Box::new(|| 5000.0), None);
    let added = store.add(&hebrew_stay_body()).unwrap();
    let id = added.get("id").and_then(Value::as_str).unwrap().to_string();
    let label = "חופשה בירושלים — עם הילדים";
    let renamed = store.rename(&id, &Value::text(label)).unwrap().unwrap();
    assert_eq!(renamed.get("label").and_then(Value::as_str), Some(label));

    let bytes = fs::read(&file).unwrap();
    let text = String::from_utf8(bytes.clone()).unwrap();
    assert_eq!(text.as_bytes(), bytes.as_slice());
    assert!(text.contains("ירושלים"));
    assert!(text.contains("מלון המלך דוד"));
    assert!(text.contains(label));

    let mut reloaded = SavedTravel::new(file_str, FsSavedDisk::new(), Box::new(|| 5000.0), None);
    let got = reloaded.get(&id).unwrap().unwrap();
    assert_eq!(got.get("title").and_then(Value::as_str), Some("ירושלים · 2027-05-01 – 2027-05-04"));
    assert_eq!(got.get("card").and_then(|c| c.get("name")).and_then(Value::as_str), Some("מלון המלך דוד"));
    assert_eq!(got.get("label").and_then(Value::as_str), Some(label));
}

#[test]
fn failed_write_and_failed_replace_leave_old_file_whole() {
    let dir = TempDir::new("failed-write");
    let file = dir.path().join("travel-saved.json");
    let file_str = file.to_str().unwrap();
    let tmp = PathBuf::from(format!("{file_str}.tmp"));

    let mut store = SavedTravel::new(file_str, FsSavedDisk::new(), Box::new(|| 1000.0), None);
    store.add(&flight_body()).unwrap();
    let original = fs::read(&file).unwrap();

    // Block writing the `.tmp` sibling by putting a directory there.
    fs::create_dir(&tmp).unwrap();
    assert!(store.add(&hebrew_stay_body()).is_err());
    assert_eq!(fs::read(&file).unwrap(), original);
    fs::remove_dir(&tmp).unwrap();

    // Replacing from a missing `.tmp` sibling must fail and keep the old file intact.
    let missing_tmp = dir.path().join("does-not-exist.tmp");
    assert!(FsSavedDisk::new().replace(missing_tmp.to_str().unwrap(), file_str).is_err());
    assert_eq!(fs::read(&file).unwrap(), original);
}
