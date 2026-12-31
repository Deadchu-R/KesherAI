//! Which games run right now (port of `game-watch.ts`), the Godot addon's text (`godot-addon.ts`) and the
//! `.kesher3d` file's name and size rules (`kesher3d-file.ts`). Nothing calls this yet.
//!
//! The zip itself (`packKesher3d`, `unpackKesher3d`) is not ported: it needs a zip library and the crate has none.
//! What is ported is what decides which parts are read and how big they may be.

use grep_matcher::Matcher;
use kesher_base::js::pattern;

/// The most bytes all wanted parts of a `.kesher3d` file may unpack to.
pub const KESHER3D_MAX_UNZIPPED: u64 = 512 * 1024 * 1024;

/// The words the TypeScript throws when the parts are too big, and what the caller shows.
pub const KESHER3D_TOO_BIG: &str = "the .kesher3d file unpacks to more than 512 MB";

/// The KesherAI Bridge addon for Godot, as text (written into a project by godot_connect): file name and content.
pub const GODOT_ADDON: [(&str, &str); 2] = [
    ("plugin.cfg", include_str!("../../../../../integrations/godot/addons/kesher_bridge/plugin.cfg")),
    ("kesher_bridge.gd", include_str!("../../../../../integrations/godot/addons/kesher_bridge/kesher_bridge.gd")),
];

/// Whether a zip entry is one the format names (manifest, ops log, preview, `meshes/<id>.bin`); others are never unpacked.
pub fn kesher3d_wanted(name: &str) -> bool {
    let wanted = pattern(r"^(manifest\.json|ops\.jsonl|preview\.glb|meshes/[A-Za-z0-9_-]{1,64}\.bin)$", false);
    wanted.is_match(name.as_bytes()).unwrap_or(false)
}

/// The running total of the wanted parts' sizes, refusing the archive once it passes the limit (before inflating).
#[derive(Debug, Default)]
pub struct Kesher3dBudget {
    total: u64,
}

impl Kesher3dBudget {
    /// Counts one entry. `Ok(true)` when it is wanted and fits, `Ok(false)` when it is skipped, `Err` when the
    /// wanted parts together are over the limit.
    pub fn take(&mut self, name: &str, original_size: u64) -> Result<bool, &'static str> {
        if !kesher3d_wanted(name) {
            return Ok(false);
        }
        self.total = self.total.saturating_add(original_size);
        if self.total > KESHER3D_MAX_UNZIPPED {
            return Err(KESHER3D_TOO_BIG);
        }
        Ok(true)
    }
}

/// An installed game: its name and install folder.
#[derive(Clone, Debug, PartialEq)]
pub struct Game {
    pub name: String,
    pub folder: String,
}

/// A running program, as the process list gives it.
#[derive(Clone, Debug, PartialEq)]
pub struct Program {
    pub name: String,
    pub path: Option<String>,
    pub pid: Option<u64>,
    pub cpu_sec: Option<f64>,
    pub ram_mb: Option<f64>,
}

/// What the watch reads (tests pass fakes); `None` is a failed read, which counts as an empty list.
pub trait GameSource {
    /// The installed games.
    fn games(&mut self) -> Option<Vec<Game>>;
    /// The running programs.
    fn programs(&mut self) -> Option<Vec<Program>>;
    /// The clock, in milliseconds.
    fn now(&mut self) -> u64;
}

/// The last read of the process list and when it was read.
#[derive(Clone, Debug, PartialEq)]
pub struct ProgramSample {
    pub at: u64,
    pub list: Vec<Program>,
}

/// Which games the programs belong to (the TypeScript's `busyPrograms(...).games`), given in by the caller.
pub type BusyFn = Box<dyn Fn(&[Program], &[Game]) -> Vec<String>>;

/// Answers "is a game running", cached so callers can ask often (games 10 minutes, programs 30 seconds).
pub struct GameWatch<S: GameSource> {
    source: S,
    busy: BusyFn,
    games: (u64, Vec<Game>),
    programs: ProgramSample,
}

impl<S: GameSource> GameWatch<S> {
    /// A watch over `source`; `busy` decides which games the programs belong to.
    pub fn new(source: S, busy: BusyFn) -> Self {
        GameWatch { source, busy, games: (0, Vec::new()), programs: ProgramSample { at: 0, list: Vec::new() } }
    }

    /// The names of the games running now (empty when none, or when they could not be read). The TypeScript shares
    /// one look among callers that ask at the same moment; here calls are one after another, so each is one look.
    pub fn running(&mut self) -> Vec<String> {
        let now = self.source.now();
        if now.saturating_sub(self.games.0) > 10 * 60_000 {
            self.games = (now, self.source.games().unwrap_or_default());
        }
        if now.saturating_sub(self.programs.at) > 30_000 {
            self.programs = ProgramSample { at: now, list: self.source.programs().unwrap_or_default() };
        }
        (self.busy)(&self.programs.list, &self.games.1)
    }

    /// How many installed games the last look knew.
    pub fn installed_count(&self) -> usize {
        self.games.1.len()
    }

    /// The names of the programs in the last look.
    pub fn program_names(&self) -> Vec<String> {
        self.programs.list.iter().map(|p| p.name.clone()).collect()
    }

    /// The last read of the process list and when it was read.
    pub fn program_sample(&self) -> &ProgramSample {
        &self.programs
    }

    /// Process id and name for the programs in the last look (a missing or zero id is left out; like a JavaScript
    /// `Map`, a repeated id keeps its first place and takes the last name).
    pub fn program_pids(&self) -> Vec<(u64, String)> {
        let mut out: Vec<(u64, String)> = Vec::new();
        for p in &self.programs.list {
            let Some(id) = p.pid.filter(|&id| id != 0) else { continue };
            match out.iter_mut().find(|(known, _)| *known == id) {
                Some(entry) => entry.1 = p.name.clone(),
                None => out.push((id, p.name.clone())),
            }
        }
        out
    }
}
