//! Edge cases for `unity_version` (the Rust copy of `readUnityVersion` in
//! packages/core/src/engine-support.ts), on made-up projects in a temp folder.
//! Expected values were taken by running the TypeScript function on the same
//! inputs and written here as fixed values.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use kesher_core::games::projects::unity_version;

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// A fresh temp folder, removed when dropped.
struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("kesher-unity-project-edges-{}-{}", std::process::id(), n));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    /// Write `ProjectSettings/ProjectVersion.txt` with the given bytes.
    fn version_file(&self, bytes: &[u8]) -> PathBuf {
        let settings = self.0.join("ProjectSettings");
        fs::create_dir_all(&settings).unwrap();
        let file = settings.join("ProjectVersion.txt");
        fs::write(&file, bytes).unwrap();
        file
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn version_of(bytes: &[u8]) -> Option<String> {
    let dir = TempDir::new();
    dir.version_file(bytes);
    unity_version(&dir.0)
}

#[test]
fn no_settings_folder() {
    let dir = TempDir::new();
    assert_eq!(unity_version(&dir.0), None);
}

#[test]
fn missing_version_file() {
    let dir = TempDir::new();
    fs::create_dir_all(dir.0.join("ProjectSettings")).unwrap();
    assert_eq!(unity_version(&dir.0), None);
}

#[test]
fn unix_line_endings() {
    assert_eq!(version_of(b"m_EditorVersion: 2022.3.16f1\nm_EditorVersionWithRevision: 2022.3.16f1 (abc)\n"), Some("2022.3.16f1".to_string()));
}

#[test]
fn windows_line_endings() {
    assert_eq!(version_of(b"m_EditorVersion: 6000.2.0b6\r\n"), Some("6000.2.0b6".to_string()));
}

#[test]
fn missing_version_line() {
    assert_eq!(version_of(b"m_EditorVersionWithRevision: 2022.3.16f1 (abc)\n"), None);
}

#[test]
fn odd_version_line() {
    // No space after the colon, and a version that does not start with a digit.
    assert_eq!(version_of(b"m_EditorVersion:2022.3.16f1\n"), Some("2022.3.16f1".to_string()));
    assert_eq!(version_of(b"m_EditorVersion: f1\n"), None);
    assert_eq!(version_of(b"m_EditorVersion:\n"), None);
}

#[test]
fn names_with_spaces_and_hebrew() {
    let dir = TempDir::new();
    let project = dir.0.join("פרויקט שלי עם רווחים");
    fs::create_dir_all(project.join("ProjectSettings")).unwrap();
    fs::write(project.join("ProjectSettings").join("ProjectVersion.txt"), b"m_EditorVersion: 2021.3.1f1\n").unwrap();
    assert_eq!(unity_version(&project), Some("2021.3.1f1".to_string()));
}

#[test]
fn empty_file() {
    assert_eq!(version_of(b""), None);
}

#[test]
fn cut_off_file() {
    // Cut in the middle of the version: the part before the cut is still read.
    assert_eq!(version_of(b"m_EditorVersion: 2022.3.1"), Some("2022.3.1".to_string()));
    // Cut before the version starts.
    assert_eq!(version_of(b"m_EditorVersion:"), None);
    assert_eq!(version_of(b"m_Editor"), None);
}

#[test]
fn utf16_with_bom() {
    let mut bytes = vec![0xff, 0xfe];
    bytes.extend_from_slice("m_EditorVersion: 2022.3.12f1\r\n".encode_utf16().flat_map(|u| u.to_le_bytes()).collect::<Vec<u8>>().as_slice());
    assert_eq!(version_of(&bytes), Some("2022.3.12f1".to_string()));
}

#[test]
fn utf8_byte_order_mark() {
    assert_eq!(version_of(b"\xef\xbb\xbfm_EditorVersion: 6000.2.0b6\r\n"), Some("6000.2.0b6".to_string()));
}
