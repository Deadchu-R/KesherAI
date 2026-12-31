//! Integration tests for `speeds_disk::DiskSpeedFile` in a temporary folder.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use kesher_core::speeds::{SpeedFile, Speeds};
use kesher_core::speeds_disk::DiskSpeedFile;

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(name: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("kesherd-speeds-disk-{name}-{}-{id}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        TempDir { path }
    }

    fn join(&self, name: &str) -> PathBuf {
        self.path.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn dir_names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn missing_file_reads_as_none_and_empty_speeds() {
    let dir = TempDir::new("missing");
    let file = dir.join("speeds.json");
    let disk = DiskSpeedFile::new(&file);
    assert_eq!(disk.path(), file.as_path());
    assert_eq!(disk.read(), None);

    let mut speeds = Speeds::new(disk);
    assert_eq!(speeds.get("llamacpp/Qwen3-8B-Q4_K_M"), None);
    speeds.flush();
    assert!(!file.exists(), "flush without records must not create the file");
}

#[test]
fn write_then_read_round_trips_and_leaves_no_temp_file() {
    let dir = TempDir::new("roundtrip");
    let file = dir.join("speeds.json");

    let mut speeds = Speeds::new(DiskSpeedFile::new(&file));
    speeds.record("llamacpp/Qwen3-8B-Q4_K_M", 120.0, 2000.0, "2026-12-31T10:00:00.000Z");
    speeds.flush();

    assert_eq!(dir_names(&dir.path), vec!["speeds.json"]);

    let raw = fs::read_to_string(&file).unwrap();
    let expected = concat!(
        "{\n",
        "  \"llamacpp/Qwen3-8B-Q4_K_M\": {\n",
        "    \"tps\": 60,\n",
        "    \"n\": 1,\n",
        "    \"at\": \"2026-12-31T10:00:00.000Z\"\n",
        "  },\n",
        "  \"qwen3-8b-q4_k_m\": {\n",
        "    \"tps\": 60,\n",
        "    \"n\": 1,\n",
        "    \"at\": \"2026-12-31T10:00:00.000Z\"\n",
        "  }\n",
        "}"
    );
    assert_eq!(raw, expected);

    // A fresh Speeds instance reads the saved file back.
    let mut reloaded = Speeds::new(DiskSpeedFile::new(&file));
    assert_eq!(reloaded.get("Qwen3-8B-Q4_K_M.gguf"), Some((60.0, 1.0)));

    // Updating overwrites cleanly and leaves no temporary file behind.
    reloaded.record("llamacpp/Qwen3-8B-Q4_K_M", 100.0, 1000.0, "2026-12-31T10:01:00.000Z");
    reloaded.flush();
    assert_eq!(dir_names(&dir.path), vec!["speeds.json"]);

    let mut third = Speeds::new(DiskSpeedFile::new(&file));
    // 60 * 0.7 + 100 * 0.3 = 72.0
    assert_eq!(third.get("llamacpp/Qwen3-8B-Q4_K_M"), Some((72.0, 2.0)));
}

#[test]
fn broken_file_is_treated_as_empty_and_invalid_utf8_returns_none() {
    let dir = TempDir::new("broken");
    let file = dir.join("speeds.json");

    fs::write(&file, "{not valid json").unwrap();
    let disk = DiskSpeedFile::new(&file);
    assert_eq!(disk.read().as_deref(), Some("{not valid json"));
    let mut speeds = Speeds::new(disk);
    assert_eq!(speeds.get("model"), None);
    // `keys("model")` is ["model", "model"] in both ports, so one record counts twice.
    speeds.record("model", 40.0, 1000.0, "2026-12-31T10:00:00.000Z");
    speeds.flush();
    assert_eq!(Speeds::new(DiskSpeedFile::new(&file)).get("model"), Some((40.0, 2.0)));

    // Non-object JSON is also ignored as empty.
    fs::write(&file, "[1, 2, 3]").unwrap();
    assert_eq!(Speeds::new(DiskSpeedFile::new(&file)).get("model"), None);

    // Invalid UTF-8 cannot be decoded as text: read returns None and Speeds starts empty.
    fs::write(&file, [0xff, 0xfe, 0xfd]).unwrap();
    assert_eq!(DiskSpeedFile::new(&file).read(), None);
    assert_eq!(Speeds::new(DiskSpeedFile::new(&file)).get("model"), None);
}

#[test]
fn hebrew_text_matches_byte_for_byte() {
    let dir = TempDir::new("hebrew");
    let file = dir.join("speeds.json");
    let sample = "{\n  \"מודל-עברית/בדיקה\": {\n    \"tps\": 25,\n    \"n\": 1,\n    \"at\": \"שלום עולם\"\n  }\n}";

    let mut disk = DiskSpeedFile::new(&file);
    disk.write(sample);
    assert_eq!(fs::read(&file).unwrap(), sample.as_bytes());
    assert_eq!(disk.read().as_deref(), Some(sample));

    let mut speeds = Speeds::new(DiskSpeedFile::new(&file));
    assert_eq!(speeds.get("מודל-עברית/בדיקה"), Some((25.0, 1.0)));
    speeds.record("מודל-חדש/שיחה", 50.0, 1000.0, "תאריך-בדיקה");
    speeds.flush();

    let saved = fs::read_to_string(&file).unwrap();
    assert!(saved.contains("\"מודל-עברית/בדיקה\""));
    assert!(saved.contains("\"מודל-חדש/שיחה\""));
    assert!(saved.contains("\"תאריך-בדיקה\""));
    assert_eq!(Speeds::new(DiskSpeedFile::new(&file)).get("מודל-חדש/שיחה"), Some((50.0, 1.0)));
}

#[test]
fn failed_write_leaves_old_file_whole() {
    let dir = TempDir::new("failed-write");

    // 1. Writing into a missing folder fails silently and creates nothing.
    let missing_folder_file = dir.join("no-such-folder").join("speeds.json");
    let mut missing_disk = DiskSpeedFile::new(&missing_folder_file);
    missing_disk.write("{\"a\":1}");
    assert!(!missing_folder_file.exists());
    assert_eq!(dir_names(&dir.path), Vec::<String>::new());

    // 2. Writing when the target path is a folder leaves the folder and its contents intact.
    let folder_target = dir.join("speeds.json");
    fs::create_dir(&folder_target).unwrap();
    let inside = folder_target.join("keep.txt");
    fs::write(&inside, "original").unwrap();
    let mut folder_disk = DiskSpeedFile::new(&folder_target);
    folder_disk.write("{\"replaced\":true}");
    assert!(folder_target.is_dir());
    assert_eq!(fs::read_to_string(&inside).unwrap(), "original");
    assert_eq!(dir_names(&dir.path), vec!["speeds.json"], "no leftover temp file beside target");

    // 3. Writing over a locked/unreplaceable file leaves the old bytes intact and cleans up temp files.
    let sub = dir.join("existing");
    fs::create_dir(&sub).unwrap();
    let file = sub.join("speeds.json");
    let original = "{\"old\":{\"tps\":10,\"n\":1,\"at\":\"2026-01-01T00:00:00.000Z\"}}";
    fs::write(&file, original).unwrap();

    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Hold the file exclusively so renaming the temporary file over it fails.
        let _guard = fs::OpenOptions::new().read(true).share_mode(0).open(&file).unwrap();
        let mut disk = DiskSpeedFile::new(&file);
        disk.write("{\"new\":{\"tps\":99,\"n\":1,\"at\":\"2026-12-31T00:00:00.000Z\"}}");
        drop(_guard);
        assert_eq!(fs::read_to_string(&file).unwrap(), original);
        assert_eq!(dir_names(&sub), vec!["speeds.json"], "no leftover temp file after failed write");
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // Make the folder read-only so creating the temporary file fails (when not running as root).
        let is_root = fs::metadata(&sub).is_ok() && std::process::Command::new("id").arg("-u").output().is_ok_and(|o| o.stdout.trim_ascii() == b"0");
        if !is_root {
            fs::set_permissions(&sub, fs::Permissions::from_mode(0o555)).unwrap();
            let mut disk = DiskSpeedFile::new(&file);
            disk.write("{\"new\":{\"tps\":99,\"n\":1,\"at\":\"2026-12-31T00:00:00.000Z\"}}");
            fs::set_permissions(&sub, fs::Permissions::from_mode(0o755)).unwrap();
            assert_eq!(fs::read_to_string(&file).unwrap(), original);
            assert_eq!(dir_names(&sub), vec!["speeds.json"], "no leftover temp file after failed write");
        }
    }
}
