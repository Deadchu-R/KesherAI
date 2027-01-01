//! A [`SkillStore`] over real files, rooted at one folder.

use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::builtin_skills::SkillStore;
use crate::replace_file::{make_parent, read_text, write_file_safe};

/// A [`SkillStore`] that reads and writes real files under one root folder.
///
/// Every path the trait hands it is joined under the root; a path that is
/// absolute or climbs out with `..` is refused, so a call can never touch a
/// file outside the root, so `seed_builtin_skills` is given a relative folder
/// (`"."` for the root itself). A missing file reads as `None`; bytes that are
/// not UTF-8 read as U+FFFD, as in Node, so a user's damaged file is not taken
/// for a missing one and written over. Writes go to a temporary file in the same folder and are renamed over the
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
        read_text(&self.resolve(path)?)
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
        if make_parent(&target).is_ok() {
            let _ = write_file_safe(&target, text.as_bytes(), None);
        }
    }
}
