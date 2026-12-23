//! The side engine, the quick engines and the runtimes (K132), as packages/core/src/side-engine.ts, quick-engines.ts
//! and runtimes.ts have them: change them together. `tests/engine_side.rs` replays what the TypeScript writes. The
//! engines are started through [`EngineStarter`]; downloading and unpacking a runtime stays in the app.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use crate::agent_rules::js_space;

/// The provider of the model beside the main one.
pub const SIDE_PROVIDER: &str = "llamacpp-beside";
/// The context of a quick engine, per question at once.
pub const QUICK_CTX: u64 = 32768;

/// Where a quick engine runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Device {
    /// The graphics card.
    Gpu,
    /// The processor.
    Cpu,
}

impl Device {
    /// Its provider id.
    pub fn provider(self) -> &'static str {
        match self {
            Device::Gpu => "quick-gpu",
            Device::Cpu => "quick-cpu",
        }
    }
}

/// A file's name without `.gguf`, with runs of white space (and `/` when `slashes`) as one `-`.
fn dashed(name: &str, slashes: bool) -> String {
    let cut = name.len().checked_sub(5).filter(|&at| name.get(at..).is_some_and(|end| end.eq_ignore_ascii_case(".gguf")));
    let mut out = String::new();
    let mut gap = false;
    for c in name[..cut.unwrap_or(name.len())].chars() {
        if js_space(c) || (slashes && c == '/') {
            gap = true;
            continue;
        }
        if std::mem::take(&mut gap) {
            out.push('-');
        }
        out.push(c);
    }
    if gap {
        out.push('-');
    }
    out
}

/// The model id of the side engine for a model file.
pub fn side_model_id(model_path: &str) -> String {
    let name = Path::new(model_path).file_name().and_then(|n| n.to_str()).unwrap_or_default();
    format!("{SIDE_PROVIDER}/{}", dashed(name, true))
}

/// The model id of a quick engine.
pub fn quick_model_id(device: Device, model_path: &str) -> String {
    let name = model_path.rsplit(['/', '\\']).next().unwrap_or_default();
    format!("{}/{}", device.provider(), dashed(name, false))
}

/// The llama-server arguments of a quick engine. On the processor: no layer on the card, a low priority and the given
/// threads.
pub fn quick_args(device: Device, parallel: u64, threads: i64) -> Vec<String> {
    let mut args: Vec<String> = match device {
        Device::Gpu => vec!["-ngl".into(), "99".into()],
        Device::Cpu => ["-ngl", "0", "--prio", "-1", "-t", &threads.max(1).to_string()].map(str::to_string).to_vec(),
    };
    args.extend(["-c".to_string(), (QUICK_CTX * parallel).to_string()]);
    args
}

/// The side model's id when it is at most 60% of the main model's size, so light jobs go to it. `size_of` gives a
/// file's size.
pub fn smaller_beside(running: bool, side_path: Option<&str>, side_id: Option<&str>, main_path: Option<&str>, size_of: &dyn Fn(&str) -> Option<u64>) -> Option<String> {
    let (path, id, main) = (side_path?, side_id?, main_path?);
    if !running || path.is_empty() || id.is_empty() || main.is_empty() {
        return None;
    }
    let (small, big) = (size_of(path).filter(|s| *s > 0)?, size_of(main).filter(|s| *s > 0)?);
    (small as f64 <= big as f64 * 0.6).then(|| id.to_string())
}

/// Starts and stops the quick engines.
pub trait EngineStarter {
    /// Starts one and waits until its model is loaded; answers a handle.
    fn start(&mut self, device: Device, model_path: &str, parallel: u64) -> Result<u64, String>;
    /// Whether it still runs with its model.
    fn running(&self, handle: u64) -> bool;
    /// Stops it.
    fn stop(&mut self, handle: u64);
}

/// The quick engines: one model per device, kept loaded. Calls are one at a time (`&mut self`).
#[derive(Debug, Default)]
pub struct QuickEngines(HashMap<Device, (u64, String)>);

impl QuickEngines {
    /// Loads the model on the device (keeping it when it is already there) and answers its model id. When several at
    /// once do not load, it loads for one.
    pub fn ensure(&mut self, engines: &mut dyn EngineStarter, device: Device, model_path: &str, parallel: u64) -> Result<String, String> {
        if self.0.get(&device).is_some_and(|(handle, path)| path.to_lowercase() == model_path.to_lowercase() && engines.running(*handle)) {
            return Ok(quick_model_id(device, model_path));
        }
        self.stop(engines, device);
        let want = if device == Device::Cpu { 1 } else { parallel.max(1) };
        let handle = match engines.start(device, model_path, want) {
            Err(_) if want > 1 => engines.start(device, model_path, 1)?,
            other => other?,
        };
        self.0.insert(device, (handle, model_path.to_string()));
        Ok(quick_model_id(device, model_path))
    }

    /// The model loaded on the device.
    pub fn loaded(&self, engines: &dyn EngineStarter, device: Device) -> Option<&str> {
        self.0.get(&device).filter(|(handle, _)| engines.running(*handle)).map(|(_, path)| path.as_str())
    }

    /// Stops the device's engine.
    pub fn stop(&mut self, engines: &mut dyn EngineStarter, device: Device) {
        if let Some((handle, _)) = self.0.remove(&device) {
            engines.stop(handle);
        }
    }
}

/// The file of the newest long-term-support Node for this computer, of the versions in nodejs.org's index (newest
/// first) as `(version, is LTS, files)`; `platform` and `arch` are Node's names. Answers `(url, file, version)`.
pub fn node_download(index: &[(String, bool, Vec<String>)], platform: &str, arch: &str) -> Option<(String, String, String)> {
    let a = if arch == "arm64" { "arm64" } else { "x64" };
    let (want, end) = match platform {
        "win32" => (format!("win-{a}-zip"), format!("win-{a}.zip")),
        "darwin" => (format!("osx-{a}-tar"), format!("darwin-{a}.tar.gz")),
        _ => (format!("linux-{a}"), format!("linux-{a}.tar.gz")),
    };
    let (version, ..) = index.iter().find(|(_, lts, files)| *lts && files.contains(&want))?;
    let file = format!("node-{version}-{end}");
    Some((format!("https://nodejs.org/dist/{version}/{file}"), file, version.clone()))
}

/// The name of uv's release file for this computer.
pub fn uv_asset_name(platform: &str, arch: &str) -> String {
    let cpu = if arch == "arm64" { "aarch64" } else { "x86_64" };
    match platform {
        "win32" => format!("uv-{cpu}-pc-windows-msvc.zip"),
        "darwin" => format!("uv-{cpu}-apple-darwin.tar.gz"),
        _ => format!("uv-{cpu}-unknown-linux-gnu.tar.gz"),
    }
}

/// The folders under `root` (at most 3 deep) that hold a runtime's launcher (`npx` for Node, `uvx` for uv).
pub fn runtime_bin_dirs(root: &Path, node: bool) -> Vec<PathBuf> {
    fn walk(dir: &Path, depth: u8, markers: &[&str], out: &mut Vec<PathBuf>) {
        let Ok(entries) = fs::read_dir(dir) else { return };
        let mut entries: Vec<_> = entries.filter_map(Result::ok).collect();
        entries.sort_by_key(|e| e.file_name());
        if entries.iter().any(|e| markers.contains(&e.file_name().to_string_lossy().to_lowercase().as_str())) {
            out.push(dir.to_path_buf());
        }
        if depth < 3 {
            for e in entries.iter().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())) {
                walk(&e.path(), depth + 1, markers, out);
            }
        }
    }
    let mut out = Vec::new();
    walk(root, 0, if node { &["npx.cmd", "npx"] } else { &["uvx.exe", "uvx"] }, &mut out);
    out
}
