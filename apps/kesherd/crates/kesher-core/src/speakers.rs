//! `Speakers` from packages/core/src/speakers.ts: speaker diarization with sherpa-onnx, as a library
//! nothing calls yet. The TypeScript touches the disk, the download queue and an archive extractor, so those
//! calls sit behind [`Host`]; a test fakes them, and no test runs a real network or program. Change both
//! sides together.

use std::path::{Path, PathBuf};

/// The sherpa-onnx addon version, from npm.
pub const SHERPA_VERSION: &str = "2.0.1";
/// pyannote segmentation 3.0 (MIT) and 3D-Speaker ERes2Net (Apache-2.0), as sherpa-onnx publishes them.
pub const SEGMENTATION: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2";
pub const EMBEDDING: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx";

/// Who spoke when, in seconds; speakers are numbered from 0.
#[derive(Debug, Clone, PartialEq)]
pub struct SpeakerTurn {
    pub start: f64,
    pub end: f64,
    pub speaker: u32,
}

/// The addon's package for this computer, e.g. `sherpa-onnx-win-x64`.
pub fn platform_package(platform: &str, arch: &str) -> String {
    format!("sherpa-onnx-{}-{arch}", if platform == "win32" { "win" } else { platform })
}

/// The files the engine and its models go in.
#[derive(Debug, Clone, PartialEq)]
pub struct Files {
    pub addon: PathBuf,
    pub native: PathBuf,
    pub segmentation: PathBuf,
    pub embedding: PathBuf,
}

/// What [`Speakers::status`] reports.
#[derive(Debug, Clone, PartialEq)]
pub struct Status {
    pub ready: bool,
    pub busy: bool,
    pub size_mb: u32,
}

/// The disk, downloads and programs [`Speakers`] works through. The TypeScript uses `node:fs`,
/// `DownloadManager` and `extractArchive` from llamacpp.ts; a fake stands in for all of them in a test.
pub trait Host {
    fn exists(&self, path: &Path) -> bool;
    fn mkdir_all(&self, path: &Path) -> Result<(), String>;
    /// `rm` with `recursive` and `force`.
    fn remove(&self, path: &Path) -> Result<(), String>;
    fn rename(&self, from: &Path, to: &Path) -> Result<(), String>;
    /// The first entry of a folder, as `readdir` gives it, or `None` when it is empty.
    fn first_entry(&self, dir: &Path) -> Result<Option<String>, String>;
    /// Queues a download and returns its id.
    fn enqueue(&self, url: &str, dest: &Path, label: &str) -> String;
    /// Waits for a queued download.
    fn wait(&self, id: &str) -> Result<(), String>;
    /// Extracts an archive into a folder.
    fn extract(&self, archive: &Path, dest: &Path) -> Result<(), String>;
    /// A fresh id, as `randomUUID` gives one.
    fn new_id(&self) -> String;
    /// `node:os`'s `platform()`.
    fn platform(&self) -> String;
    /// `node:os`'s `arch()`.
    fn arch(&self) -> String;
    /// Runs the diarization worker on 16 kHz mono samples.
    fn diarize(&self, samples: &[f32], files: &Files, threads: usize) -> Result<Vec<SpeakerTurn>, String>;
}

/// Tells speakers apart in a recording (speaker diarization), on this computer: sherpa-onnx with a small
/// segmentation model and a voice fingerprint model, about 75 MB in all, downloaded the first time.
pub struct Speakers {
    dir: PathBuf,
    host: Box<dyn Host>,
    preparing: bool,
}

impl Speakers {
    /// @param dir - Where the engine and its models go.
    /// @param host - The disk, downloads and programs it works through.
    pub fn new(dir: impl Into<PathBuf>, host: Box<dyn Host>) -> Self {
        // Node's `join` turns every `/` into `\` on Windows; do the same so paths match byte for byte.
        let dir: PathBuf = dir.into().to_string_lossy().replace('/', "\\").into();
        Self { dir, host, preparing: false }
    }

    fn files(&self) -> Files {
        let dir = &self.dir;
        Files {
            addon: dir.join("node_modules").join("sherpa-onnx-node").join("sherpa-onnx.js"),
            native: dir.join("node_modules").join(platform_package(&self.host.platform(), &self.host.arch())).join("sherpa-onnx.node"),
            segmentation: dir.join("models").join("segmentation.onnx"),
            embedding: dir.join("models").join("embedding.onnx"),
        }
    }

    /// Whether it can run, and what is still to download.
    pub fn status(&self) -> Status {
        let f = self.files();
        let ready = self.host.exists(&f.addon)
            && self.host.exists(&f.native)
            && self.host.exists(&f.segmentation)
            && self.host.exists(&f.embedding);
        Status { ready, busy: self.preparing, size_mb: if ready { 0 } else { 75 } }
    }

    /// Downloads what is missing (follow it in the downloads circle). A second call while one runs
    /// returns at once, as the TypeScript's shared promise does.
    pub fn prepare(&mut self) -> Result<(), String> {
        if self.preparing {
            return Ok(());
        }
        self.preparing = true;
        let result = self.download();
        self.preparing = false;
        result
    }

    /// The sherpa-onnx addon's script, for other engines that use it (text to speech).
    pub fn addon_path(&self) -> PathBuf {
        self.files().addon
    }

    /// Whether the sherpa-onnx addon is installed.
    pub fn addon_ready(&self) -> bool {
        let f = self.files();
        self.host.exists(&f.addon) && self.host.exists(&f.native)
    }

    /// Installs the sherpa-onnx addon (from npm) when it is missing.
    ///
    /// @param label - What the downloads circle shows it as.
    pub fn install_addon(&self, label: Option<&str>) -> Result<(), String> {
        let label = label.unwrap_or("Speaker separation");
        self.npm("sherpa-onnx-node", &self.dir.join("node_modules").join("sherpa-onnx-node").join("package.json"), label)?;
        let native = self.files().native;
        self.npm(&platform_package(&self.host.platform(), &self.host.arch()), &native, label)
    }

    fn npm(&self, pkg: &str, target: &Path, label: &str) -> Result<(), String> {
        if self.host.exists(target) {
            return Ok(());
        }
        let tgz = self.get(
            &format!("https://registry.npmjs.org/{pkg}/-/{pkg}-{SHERPA_VERSION}.tgz"),
            &format!("{pkg}.tgz"),
            &format!("{label} · {pkg}"),
        )?;
        let tmp = self.dir.join(format!("tmp-{}", self.host.new_id()));
        self.host.extract(&tgz, &tmp)?;
        self.host.mkdir_all(&self.dir.join("node_modules"))?;
        self.host.remove(&self.dir.join("node_modules").join(pkg))?;
        self.host.rename(&tmp.join("package"), &self.dir.join("node_modules").join(pkg))?;
        self.host.remove(&tmp)?;
        self.host.remove(&tgz)
    }

    fn get(&self, url: &str, name: &str, label: &str) -> Result<PathBuf, String> {
        let dest = self.dir.join("downloads").join(name);
        if !self.host.exists(&dest) {
            let id = self.host.enqueue(url, &dest, label);
            self.host.wait(&id)?;
        }
        Ok(dest)
    }

    fn download(&self) -> Result<(), String> {
        let f = self.files();
        self.install_addon(None)?;
        self.host.mkdir_all(&self.dir.join("models"))?;
        if !self.host.exists(&f.segmentation) {
            let archive = self.get(SEGMENTATION, "segmentation.tar.bz2", "Speaker separation · pyannote segmentation")?;
            let tmp = self.dir.join(format!("tmp-{}", self.host.new_id()));
            self.host.extract(&archive, &tmp)?;
            let folder = self.host.first_entry(&tmp)?.unwrap_or_default();
            self.host.rename(&tmp.join(folder).join("model.int8.onnx"), &f.segmentation)?;
            self.host.remove(&tmp)?;
        }
        if !self.host.exists(&f.embedding) {
            let source = self.get(EMBEDDING, "embedding.onnx", "Speaker separation · voice fingerprints")?;
            self.host.rename(&source, &f.embedding)?;
        }
        self.host.remove(&self.dir.join("downloads"))
    }

    /// Finds who spoke when, in a worker thread (it takes a while on long recordings).
    ///
    /// @param samples - 16 kHz mono audio.
    /// @returns The turns, in order.
    pub fn diarize(&self, samples: &[f32]) -> Result<Vec<SpeakerTurn>, String> {
        if !self.status().ready {
            return Err("Speaker separation is not set up yet.".to_string());
        }
        let threads = std::thread::available_parallelism().map_or(1, |n| n.get());
        let threads = threads.saturating_sub(2).clamp(2, 8);
        self.host.diarize(samples, &self.files(), threads)
    }
}

/// Where a meeting's call audio waits until the write-up (deleted after).
pub fn meeting_audio_dir(journal_dir: &str, id: &str) -> String {
    // `/[^\w-]/g`, without the `u` flag: `\w` is ASCII only, so Hebrew and other letters go too.
    let clean: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect();
    // `join` on Windows: a leading `/` becomes a rooted `\`, and an empty id drops out.
    let base = journal_dir.replace('/', "\\").trim_end_matches('\\').to_string();
    let mut out = String::new();
    if !base.is_empty() {
        out.push_str(&base);
        out.push('\\');
    }
    out.push_str("meeting-audio");
    if !clean.is_empty() {
        out.push('\\');
        out.push_str(&clean);
    }
    out
}
