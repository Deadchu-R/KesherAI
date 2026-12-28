//! GE2.2: whether Unity is in Play Mode, told by the KesherAI Unity package's small file (`unity-play.ts`). Library
//! only; the open-editor decision is [`crate::unity_cli::editor_open`].

use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::json::Value;

use crate::unity_cli::{Processes, editor_open, running_unity};

/// Where the package writes it, inside the project folder.
pub const PLAY_FILE_PARTS: [&str; 2] = ["Temp", "KesherPlay.json"];

/// `parsePlayFile`: what the package said, `None` when the text is not its format.
pub fn parse_play_file(text: &str) -> Option<bool> {
    let Value::Obj(members) = Value::parse(text)? else { return None };
    // As `JSON.parse`, the last of a repeated key counts.
    let member = |key: &str| members.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v);
    if member("event")?.as_str()? != "play" {
        return None;
    }
    match member("on")? {
        Value::Bool(on) => Some(*on),
        _ => None,
    }
}

/// What [`unity_in_play`] reads.
pub trait PlayHost {
    /// The file's text, `None` when it cannot be read.
    fn read(&mut self, file: &Path) -> Option<String>;
    /// Whether the project's lock file is there.
    fn lockfile(&mut self, project: &str) -> bool;
    /// The running editors.
    fn processes(&mut self) -> Option<Processes>;
}

/// The real files and process list.
pub struct RealPlayHost;

impl PlayHost for RealPlayHost {
    fn read(&mut self, file: &Path) -> Option<String> {
        fs::read(file).ok().map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
    }
    fn lockfile(&mut self, project: &str) -> bool {
        Path::new(project).join("Temp").join("UnityLockfile").exists()
    }
    fn processes(&mut self) -> Option<Processes> {
        running_unity()
    }
}

/// `unityInPlay`: whether any of the projects has its editor in Play. A "Play on" left by a crash does not count.
pub fn unity_in_play(projects: &[&str], host: &mut dyn PlayHost) -> bool {
    projects.iter().any(|project| {
        let file: PathBuf = [*project].iter().chain(&PLAY_FILE_PARTS).collect();
        if host.read(&file).and_then(|text| parse_play_file(&text)) != Some(true) {
            return false;
        }
        let lock = host.lockfile(project);
        let processes = if lock { host.processes() } else { None };
        editor_open(project, lock, processes.as_ref())
    })
}
