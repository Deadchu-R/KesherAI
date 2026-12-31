//! `cloud-folders.ts` and `dep-store.ts` (R207): the sync services' folders on this computer and the packages installed
//! on demand. Library only, nothing calls it. `tests/cloud_folders.rs` compares with the TypeScript.
//!
//! `requireInstalled` runs a JavaScript package, so here [`DepStore::installed_entry`] is as far as it goes, and
//! `availableDep` is told by the caller whether the app's own packages resolve. Stricter than the TypeScript: a package
//! name or an entry that leads out of its folder is refused.

use std::path::{Component, Path, PathBuf};

use crate::dep_install::DEP_MARKER;
use crate::json::Value;

/// A sync service and the folder KesherAI would use in it.
#[derive(Debug, Clone, PartialEq)]
pub struct CloudFolder {
    /// The service's name.
    pub service: &'static str,
    /// `…/KesherAI` inside it.
    pub folder: PathBuf,
}

/// `path.join`: by text, `.` and `..` folded.
fn join(base: &Path, parts: &[&str]) -> PathBuf {
    let mut all = base.to_path_buf().into_os_string();
    for part in parts {
        all.push("/");
        all.push(part);
    }
    let mut out = PathBuf::new();
    for c in Path::new(&all).components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// `cloudFolders`: `env` reads a variable, `windows` adds Google Drive's letters.
pub fn cloud_folders(env: &dyn Fn(&str) -> Option<String>, home: &Path, windows: bool) -> Vec<CloudFolder> {
    let mut out: Vec<CloudFolder> = Vec::new();
    let mut add = |service: &'static str, root: Option<PathBuf>| {
        let Some(root) = root.filter(|r| !r.as_os_str().is_empty() && r.exists()) else { return };
        let folder = join(&root, &["KesherAI"]);
        if !out.iter().any(|x| x.folder == folder) {
            out.push(CloudFolder { service, folder });
        }
    };
    add("OneDrive", env("OneDriveConsumer").map(PathBuf::from));
    add("OneDrive", env("OneDrive").map(PathBuf::from));
    add("OneDrive (work)", env("OneDriveCommercial").map(PathBuf::from));
    add("OneDrive", Some(join(home, &["OneDrive"])));
    let cloud = join(home, &["Library", "CloudStorage"]);
    let mut names: Vec<String> = std::fs::read_dir(&cloud).map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default();
    names.sort();
    for name in names {
        let lower = name.to_ascii_lowercase();
        let here = join(&cloud, &[&name]);
        if lower.starts_with("onedrive") {
            add("OneDrive", Some(here.clone()));
        }
        if lower.starts_with("googledrive") {
            let mine = join(&here, &["My Drive"]);
            add("Google Drive", Some(if mine.exists() { mine } else { here.clone() }));
        }
        if lower.starts_with("dropbox") {
            add("Dropbox", Some(here));
        }
    }
    if windows {
        for letter in "GHIJKLMNOPQRSTUVWXYZ".chars() {
            add("Google Drive", Some(PathBuf::from(format!("{letter}:\\My Drive"))));
        }
    }
    add("Dropbox", Some(join(home, &["Dropbox"])));
    add("iCloud Drive", Some(join(home, &["Library", "Mobile Documents", "com~apple~CloudDocs"])));
    out
}

/// The first usable target of a package's `exports` (`pick`).
fn pick(target: Option<&Value>) -> Option<String> {
    match target? {
        Value::Str(s) => Some(s.clone()),
        Value::Arr(items) => items.iter().find_map(|i| pick(Some(i)).filter(|s| !s.is_empty())),
        t @ Value::Obj(_) => ["node", "import", "require", "default"].iter().find_map(|c| pick(t.get(c)).filter(|s| !s.is_empty())),
        _ => None,
    }
}

/// The on-demand packages (`setDepsDir` / `getDepsDir` are [`DepStore::new`] and [`DepStore::dir`]).
#[derive(Debug, Default, Clone)]
pub struct DepStore {
    dir: Option<PathBuf>,
}

impl DepStore {
    /// The store under `dir`; `None` or empty means the app has none.
    pub fn new(dir: Option<&Path>) -> DepStore {
        DepStore { dir: dir.filter(|d| !d.as_os_str().is_empty()).map(Path::to_path_buf) }
    }

    /// `getDepsDir`.
    pub fn dir(&self) -> Option<&Path> {
        self.dir.as_deref()
    }

    /// `depFolder`: where a package's own install lives.
    pub fn dep_folder(&self, pkg: &str) -> Option<PathBuf> {
        let parts: Vec<&str> = pkg.split('/').collect();
        if parts.iter().any(|p| *p == ".." || p.contains(['\\', ':'])) {
            return None;
        }
        Some(join(self.dir.as_deref()?, &parts))
    }

    /// `installedDep`.
    pub fn installed_dep(&self, pkg: &str) -> bool {
        self.dep_folder(pkg).is_some_and(|f| f.join(DEP_MARKER).exists())
    }

    /// `installedEntry`: the file the package is loaded from.
    pub fn installed_entry(&self, pkg: &str) -> Option<PathBuf> {
        let folder = self.dep_folder(pkg).filter(|_| self.installed_dep(pkg))?;
        let parts: Vec<&str> = ["node_modules"].into_iter().chain(pkg.split('/')).collect();
        let dir = join(&folder, &parts);
        let json = Value::parse(&String::from_utf8_lossy(&std::fs::read(dir.join("package.json")).ok()?))?;
        if json == Value::Null {
            return None;
        }
        let exports = json.get("exports");
        let root = exports.and_then(|e| e.get(".")).or(exports);
        let given = |k| json.get(k).filter(|v| **v != Value::Null);
        let rel = match pick(root) {
            Some(rel) => rel,
            None => match given("module").or_else(|| given("main")) {
                Some(v) => v.as_str()?.to_string(),
                None => "index.js".to_string(),
            },
        };
        let entry = join(&dir, &[&rel]);
        entry.starts_with(&dir).then_some(entry)
    }

    /// `availableDep`: installed here, or `bundled` (the app's own packages resolve it).
    pub fn available_dep(&self, pkg: &str, bundled: bool) -> bool {
        self.installed_dep(pkg) || bundled
    }
}
