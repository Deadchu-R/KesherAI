//! A [`SkillStore`] over real files, rooted at one folder.

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use super::builtin_skills::SkillStore;

/// A [`SkillStore`] that reads and writes real files under one root folder.
///
/// Every path the trait hands it is joined under the root; a path that is
/// absolute or climbs out with `..` is refused, so a call can never touch a
/// file outside the root. A missing or broken (not UTF-8) file reads as
/// `None`, as the TypeScript's `readFile(...).catch(() => undefined)` does.
/// Writes go to a temporary file in the same folder and are renamed over the
/// target, so a failed write leaves the old file whole.
pub struct DiskSkillStore {
    root: PathBuf,
}

impl DiskSkillStore {
    /// A store rooted at `root` (the folder itself is not created here).
    pub fn new(root: impl AsRef<Path>) -> Self {
        Self {
            root: root.as_ref().to_path_buf(),
        }
    }

    /// The root folder every path is joined under.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// `path` joined under the root, or `None` when it is absolute or climbs
    /// out with `..`.
    fn resolve(&self, path: &str) -> Option<PathBuf> {
        let path = Path::new(path);
        if path.is_absolute()
            || path
                .components()
                .any(|c| matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_)))
        {
            return None;
        }
        Some(self.root.join(path))
    }
}

impl SkillStore for DiskSkillStore {
    fn read(&mut self, path: &str) -> Option<String> {
        fs::read_to_string(self.resolve(path)?).ok()
    }

    fn mkdir(&mut self, path: &str) {
        if let Some(path) = self.resolve(path) {
            let _ = fs::create_dir_all(path);
        }
    }

    fn write(&mut self, path: &str, text: &str) {
        let Some(target) = self.resolve(path) else {
            return;
        };
        let Some(parent) = target.parent() else {
            return;
        };
        if fs::create_dir_all(parent).is_err() {
            return;
        }
        let Some(name) = target.file_name() else {
            return;
        };
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let tmp = parent.join(format!(
            ".{}.tmp-{}-{}",
            name.to_string_lossy(),
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        if fs::write(&tmp, text).is_err() {
            return;
        }
        if fs::rename(&tmp, &target).is_err() {
            let _ = fs::remove_file(&tmp);
        }
    }
}
