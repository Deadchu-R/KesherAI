//! What the core asks of the game tools (docs/KESHERD.md, stage 6b). The core never names them: the binary passes an
//! implementation to [`crate::server::ServiceStatus::games`], and without one the routes that need it are left to the app.

use std::fmt::Debug;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::json::Value;

/// A project found on this computer.
#[derive(Debug, Clone, PartialEq)]
pub struct GameProject {
    /// `unity`, `unreal` or `godot`.
    pub kind: &'static str,
    /// Its name.
    pub name: String,
    /// Its folder.
    pub path: PathBuf,
    /// The engine version.
    pub engine: Option<String>,
}

/// What KesherAI already knows.
#[derive(Debug, Default)]
pub struct Known {
    /// Unity projects added to KesherAI.
    pub unity: Vec<PathBuf>,
    /// The `.uproject` of the connected editor.
    pub unreal_file: Option<PathBuf>,
    /// The connected Godot project.
    pub godot: Vec<PathBuf>,
}

/// The work of one run: it is given "has this been cancelled?" and returns the run's result.
pub type RunWork = Box<dyn FnOnce(&dyn Fn() -> bool) -> Value + Send>;

/// Finds game projects and their scripts.
pub trait ProjectFinder {
    /// Whether the engines' own project lists are in a form left to the app.
    fn unusual_lists(&self, home: &Path, app_data: Option<&Path>) -> bool;
    /// The projects on this computer.
    fn find_projects(&self, known: &Known, home: &Path, app_data: Option<&Path>) -> Vec<GameProject>;
    /// A Unity project's C# files, its folder count and whether the list was cut short.
    fn unity_scripts(&self, project: &Path, deadline: Instant) -> Option<(Vec<String>, usize, bool)>;
}

/// Reads what is in one game project.
pub trait ProjectContent {
    /// The class of an Unreal package, from its header.
    fn asset_class(&self, path: &Path) -> Option<String>;
    /// The answer of the project search; `None` when not every package header was read within `headers`.
    fn search(&self, root: &Path, query: &str, kind: Option<&str>, limit: usize, headers: Duration) -> Option<Value>;
    /// Where `name` is defined: file, line and symbol.
    fn definitions(&self, root: &Path, name: &str) -> Vec<(String, usize, String)>;
    /// The size of the contents a list of checkpoints keeps.
    fn checkpoint_bytes(&self, list: &[Value]) -> f64;
}

/// What kesherd does with the engines installed here.
pub trait EngineTools {
    /// The editors of `engine` (`godot`, `unity` or `unreal`), as `{godot, unity, unreal}`.
    fn editors(&self, engine: &str, app: &Path) -> Value;
    /// An editor with no window, from a `godot-script` or `unreal-headless` request.
    fn engine_run(&self, kind: &'static str, body: &Value, app: PathBuf) -> Result<RunWork, &'static str>;
    /// A game build; `None` when this build is already running.
    fn game_build(&self, body: &Value, app: PathBuf) -> Result<Option<RunWork>, &'static str>;
    /// One request of the Visual Scripting page with Unity closed, on `<data>/unity`: the status and the body.
    fn graph_page(&self, unity_dir: &Path, request: &Value) -> (u16, String);
    /// The Unreal editor program of the engine at `engine`, when this build knows it (default: none).
    fn unreal_editor(&self, _engine: &Path) -> Option<PathBuf> {
        None
    }
}

/// Everything the core asks of the game tools.
pub trait Games: ProjectFinder + ProjectContent + EngineTools + Debug + Send + Sync {}
