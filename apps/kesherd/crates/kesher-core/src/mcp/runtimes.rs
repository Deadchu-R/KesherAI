//! KesherAI's own Node.js and uv for program servers (runtimes.ts): where their programs are, the PATH that puts them
//! first, which download fits this computer and the install, with the network and the unpacking behind [`Fetch`].
//! `tests/mcp_catalog.rs` compares with the TypeScript. Nothing calls it yet.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};

use crate::json::Value;

const NODE_DIST: &str = "https://nodejs.org/dist";
const UV_LATEST: &str = "https://api.github.com/repos/astral-sh/uv/releases/latest";

/// The two runtimes.
pub const TOOLS: [&str; 2] = ["node", "uv"];

/// What to download.
#[derive(Debug, Clone, PartialEq)]
pub struct Download {
    /// The address.
    pub url: String,
    /// The file's name, without a folder.
    pub file: String,
    /// The size, when the service says it.
    pub size: Option<u64>,
    /// The version.
    pub version: String,
}

/// The network, the download manager and the unpacking.
pub trait Fetch {
    /// A `GET` answered with a status and, when it is 200, its JSON.
    ///
    /// # Errors
    /// When nothing answered.
    fn json(&self, url: &str) -> Result<(u16, Value), String>;
    /// Downloads to `archive` under `label` and unpacks into `folder`.
    ///
    /// # Errors
    /// When either did not happen.
    fn fetch_and_extract(&self, download: &Download, label: &str, archive: &Path, folder: &Path) -> Result<(), String>;
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

/// `nodeDownload`: the newest long-term release that has a build for this computer.
pub fn node_download(index: &Value, platform: &str, arch: &str) -> Option<Download> {
    let a = if arch == "arm64" { "arm64" } else { "x64" };
    let want = match platform {
        "win32" => format!("win-{a}-zip"),
        "darwin" => format!("osx-{a}-tar"),
        _ => format!("linux-{a}"),
    };
    let release = items(Some(index)).iter().find(|r| {
        let lts = text(r, "lts").is_some_and(|l| !l.is_empty());
        lts && items(r.get("files")).iter().any(|f| f.as_str() == Some(&want))
    })?;
    let version = text(release, "version")?;
    // Stricter than the TypeScript: the version becomes a file name, so it may not name a folder.
    if version.contains(['/', '\\']) {
        return None;
    }
    let name = match platform {
        "win32" => format!("node-{version}-win-{a}.zip"),
        "darwin" => format!("node-{version}-darwin-{a}.tar.gz"),
        _ => format!("node-{version}-linux-{a}.tar.gz"),
    };
    Some(Download { url: format!("{NODE_DIST}/{version}/{name}"), file: name, size: None, version: version.to_string() })
}

/// `uvAsset`: the release asset for this computer.
pub fn uv_asset<'a>(assets: &'a [Value], platform: &str, arch: &str) -> Option<&'a Value> {
    let cpu = if arch == "arm64" { "aarch64" } else { "x86_64" };
    let target = match platform {
        "win32" => format!("uv-{cpu}-pc-windows-msvc.zip"),
        "darwin" => format!("uv-{cpu}-apple-darwin.tar.gz"),
        _ => format!("uv-{cpu}-unknown-linux-gnu.tar.gz"),
    };
    assets.iter().find(|a| text(a, "name") == Some(&target))
}

#[derive(Default)]
struct State {
    busy: Vec<String>,
    errors: HashMap<String, String>,
}

/// The runtimes kept under one folder.
pub struct Runtimes {
    dir: PathBuf,
    state: Mutex<State>,
    done: Condvar,
}

impl Runtimes {
    /// The runtimes under `dir`.
    pub fn new(dir: &Path) -> Runtimes {
        Runtimes { dir: dir.to_path_buf(), state: Mutex::default(), done: Condvar::new() }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn walk(dir: &Path, markers: [&str; 2], depth: u8, out: &mut Vec<PathBuf>) {
        let Ok(read) = std::fs::read_dir(dir) else { return };
        let mut entries: Vec<_> = read.flatten().collect();
        entries.sort_by_key(std::fs::DirEntry::file_name);
        if entries.iter().any(|e| markers.contains(&e.file_name().to_string_lossy().to_lowercase().as_str())) {
            out.push(dir.to_path_buf());
        }
        if depth < 3 {
            for e in entries.iter().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())) {
                Self::walk(&e.path(), markers, depth + 1, out);
            }
        }
    }

    /// The folders that hold `npx` (`node`) or `uvx` (`uv`).
    pub fn bin_dirs(&self, tool: &str) -> Vec<PathBuf> {
        let markers = if tool == "node" { ["npx.cmd", "npx"] } else { ["uvx.exe", "uvx"] };
        let mut out = Vec::new();
        Self::walk(&self.dir.join(tool), markers, 0, &mut out);
        out
    }

    /// `env`: the variables with the runtimes first on the path.
    pub fn env(&self, env: &[(String, String)]) -> Vec<(String, String)> {
        let mut out = env.to_vec();
        let mut extra: Vec<String> = TOOLS.iter().flat_map(|t| self.bin_dirs(t)).map(|p| p.to_string_lossy().into_owned()).collect();
        if extra.is_empty() {
            return out;
        }
        let at = out.iter().position(|(k, _)| k.to_lowercase() == "path");
        if let Some(old) = at.map(|i| out[i].1.clone()).filter(|v| !v.is_empty()) {
            extra.push(old);
        }
        let joined = extra.join(if cfg!(windows) { ";" } else { ":" });
        match at {
            Some(i) => out[i].1 = joined,
            None => out.push(("PATH".to_string(), joined)),
        }
        out
    }

    /// The answer of `GET /api/runtimes`.
    pub fn status(&self) -> Value {
        let one = |tool: &str| {
            let installed = !self.bin_dirs(tool).is_empty();
            let state = self.state();
            let mut out = vec![("installed".to_string(), Value::Bool(installed)), ("busy".to_string(), Value::Bool(state.busy.iter().any(|t| t == tool)))];
            if let Some(error) = state.errors.get(tool) {
                out.push(("error".to_string(), Value::text(error.as_str())));
            }
            (tool.to_string(), Value::Obj(out))
        };
        Value::Obj(TOOLS.iter().map(|t| one(t)).collect())
    }

    /// `install`: one run per tool at a time; who asks during a run gets that run's result.
    ///
    /// # Errors
    /// The text `GET /api/runtimes` then shows.
    pub fn install(&self, tool: &str, platform: &str, arch: &str, fetch: &dyn Fetch) -> Result<(), String> {
        // Stricter than the TypeScript (its route checks this): the name becomes a folder.
        if !TOOLS.contains(&tool) {
            return Err("node or uv".into());
        }
        let mut state = self.state();
        if state.busy.iter().any(|t| t == tool) {
            while state.busy.iter().any(|t| t == tool) {
                state = self.done.wait(state).unwrap_or_else(PoisonError::into_inner);
            }
            return state.errors.get(tool).map_or(Ok(()), |e| Err(e.clone()));
        }
        state.errors.remove(tool);
        state.busy.push(tool.to_string());
        drop(state);
        // A panic in the seam must not leave the tool busy for good.
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.run(tool, platform, arch, fetch))).unwrap_or_else(|_| Err(format!("The {tool} install stopped unexpectedly.")));
        let mut state = self.state();
        state.busy.retain(|t| t != tool);
        if let Err(e) = &result {
            state.errors.insert(tool.to_string(), e.clone());
        }
        self.done.notify_all();
        result
    }

    fn run(&self, tool: &str, platform: &str, arch: &str, fetch: &dyn Fetch) -> Result<(), String> {
        if !self.bin_dirs(tool).is_empty() {
            return Ok(());
        }
        let program = if tool == "node" { "Node.js" } else { "uv" };
        let found = if tool == "node" {
            let (status, index) = fetch.json(&format!("{NODE_DIST}/index.json"))?;
            if !(200..300).contains(&status) {
                return Err(format!("nodejs.org answered {status}."));
            }
            node_download(&index, platform, arch)
        } else {
            let (status, release) = fetch.json(UV_LATEST)?;
            if !(200..300).contains(&status) {
                return Err(format!("GitHub answered {status} while looking for uv."));
            }
            uv_asset(items(release.get("assets")), platform, arch).and_then(|a| {
                let size = match a.get("size") {
                    Some(Value::Num(n)) => n.parse::<u64>().ok().filter(|n| *n > 0),
                    _ => None,
                };
                Some(Download { url: text(a, "browser_download_url")?.to_string(), file: text(a, "name")?.to_string(), size, version: text(&release, "tag_name").unwrap_or("").to_string() })
            })
        };
        let download = found.ok_or_else(|| format!("There is no {program} download for this computer."))?;
        let archive = self.dir.join(&download.file);
        fetch.fetch_and_extract(&download, &format!("{program} {} (for MCP servers)", download.version), &archive, &self.dir.join(tool))?;
        let _ = std::fs::remove_file(&archive);
        if self.bin_dirs(tool).is_empty() {
            return Err(format!("The {tool} download did not contain the expected programs."));
        }
        Ok(())
    }
}
