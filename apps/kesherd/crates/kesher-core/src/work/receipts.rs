//! The playtest receipts' store on disk ([`crate::playtest_receipt`], UA-15), kept inside
//! `<data>/playtest-receipts`: a path elsewhere, one with `..` or one through a link is refused.

#![allow(dead_code)]

use std::path::{Component, Path, PathBuf};

use crate::playtest_receipt::{ReceiptEntry, ReceiptFs};

/// The receipts of one data folder.
pub(crate) struct DiskReceipts {
    root: PathBuf,
}

impl DiskReceipts {
    pub(crate) fn new(data: &Path) -> DiskReceipts {
        DiskReceipts { root: data.join("playtest-receipts") }
    }

    fn inside(&self, path: &str) -> Result<PathBuf, String> {
        let outside = || "not a playtest receipt path".to_string();
        let path = PathBuf::from(path);
        let rest = path.strip_prefix(&self.root).map_err(|_| outside())?;
        let mut at = self.root.clone();
        for part in rest.components() {
            let Component::Normal(name) = part else { return Err(outside()) };
            at.push(name);
            if std::fs::symlink_metadata(&at).is_ok_and(|m| m.file_type().is_symlink()) {
                return Err(outside());
            }
        }
        Ok(at)
    }
}

impl ReceiptFs for DiskReceipts {
    fn create_dir_all(&mut self, path: &str) -> Result<(), String> {
        std::fs::create_dir_all(self.inside(path)?).map_err(|e| e.to_string())
    }

    fn write_file(&mut self, path: &str, text: &str) -> Result<(), String> {
        crate::store::chats::write_atomic(&self.inside(path)?, text.as_bytes()).map_err(|e| e.to_string())
    }

    fn read_file(&mut self, path: &str) -> Result<String, String> {
        std::fs::read_to_string(self.inside(path)?).map_err(|e| e.to_string())
    }

    fn read_dir(&mut self, path: &str) -> Result<Vec<ReceiptEntry>, String> {
        let mut entries = Vec::new();
        for entry in std::fs::read_dir(self.inside(path)?).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let is_dir = entry.file_type().is_ok_and(|t| t.is_dir());
            entries.push(ReceiptEntry { name: entry.file_name().to_string_lossy().into_owned(), is_dir });
        }
        entries.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(entries)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::Value;
    use crate::playtest_receipt::{find_receipt_files, load_receipt, save_receipt};

    #[test]
    fn a_receipt_is_saved_and_read_again_and_nothing_outside_is_touched() {
        let data = std::env::temp_dir().join(format!("kesherd-work-receipts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        std::fs::create_dir_all(&data).unwrap();
        let mut store = DiskReceipts::new(&data);
        let (dir, project) = (Value::text(data.to_str().unwrap()), Value::text("made-up-game"));
        let receipt = Value::parse(r#"{"receipt_id":"r-1","timestamp_utc":"2026-12-30T10:00:00.000Z"}"#).unwrap();
        save_receipt(&mut store, &dir, &project, &receipt).unwrap();
        assert_eq!(find_receipt_files(&mut store, &dir, &project).unwrap().len(), 1);
        assert_eq!(load_receipt(&mut store, &dir, &project, &Value::text("r-1")).unwrap(), Some(receipt));
        assert!(store.write_file(data.join("config.json").to_str().unwrap(), "x").is_err());
        let up = data.join("playtest-receipts").join("..").join("config.json");
        assert!(store.write_file(up.to_str().unwrap(), "x").is_err());
        assert!(!data.join("config.json").exists());
        std::fs::remove_dir_all(&data).unwrap();
    }
}
