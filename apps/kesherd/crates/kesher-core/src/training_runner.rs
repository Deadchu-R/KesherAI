//! A safe runner for training jobs of any kind, from `packages/core/src/training-runner.ts` (a library nothing calls yet).
//!
//! The runner knows what each kind needs ([`KIND_SPECS`]), whether this computer can do it now ([`support_for`]) and how to
//! run a job safely: one at a time, a dry run that changes nothing, and a result copied into the category's folder only
//! when it is a file of the expected type inside the job's own work folder. The disk is behind [`Files`] and the rest of
//! the computer (hardware, folders, trainers) behind [`Host`], so a test uses fakes and no program ever starts here.
//! The runner never deletes anything.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

/// Lines of log kept per job.
pub const LOG_LINES: usize = 40;

/// A place where a trained result shows up as something to pick.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Category {
    Images,
    Chat,
    Knowledge,
    Audio,
}

impl Category {
    /// The name the page uses.
    pub fn as_str(self) -> &'static str {
        match self {
            Category::Images => "images",
            Category::Chat => "chat",
            Category::Knowledge => "knowledge",
            Category::Audio => "audio",
        }
    }
}

/// The kinds this runner can describe.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    ImageLora,
    ChatLora,
    Embeddings,
    MusicLora,
}

impl Kind {
    /// The kind named `id`; only the four exact names are kinds.
    pub fn parse(id: &str) -> Option<Kind> {
        KIND_SPECS.iter().map(|s| s.id).find(|k| k.as_str() == id)
    }

    /// The name the page uses.
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::ImageLora => "image-lora",
            Kind::ChatLora => "chat-lora",
            Kind::Embeddings => "embeddings",
            Kind::MusicLora => "music-lora",
        }
    }

    fn index(self) -> usize {
        self as usize
    }

    /// What this kind needs.
    pub fn spec(self) -> &'static KindSpec {
        &KIND_SPECS[self.index()]
    }
}

/// What one kind needs, and where its result goes.
#[derive(Debug, PartialEq)]
pub struct KindSpec {
    pub id: Kind,
    pub category: Category,
    /// Graphics memory (NVIDIA), in GB.
    pub min_vram_gb: f64,
    /// What the training learns from.
    pub dataset: &'static str,
    /// File types the result may have (lower case, with the dot).
    pub ext: &'static [&'static str],
    /// Steps shown in a dry run.
    pub steps: &'static [&'static str],
}

/// The kinds and what they need, in the TypeScript's key order.
pub const KIND_SPECS: [KindSpec; 4] = [
    KindSpec { id: Kind::ImageLora, category: Category::Images, min_vram_gb: 8.0, dataset: "pictures", ext: &[".safetensors"], steps: &["prepare", "train", "plug"] },
    KindSpec { id: Kind::ChatLora, category: Category::Chat, min_vram_gb: 8.0, dataset: "chat-jsonl", ext: &[".gguf"], steps: &["prepare", "train", "export", "plug"] },
    KindSpec { id: Kind::Embeddings, category: Category::Knowledge, min_vram_gb: 6.0, dataset: "pairs-jsonl", ext: &[".gguf", ".safetensors"], steps: &["prepare", "train", "export", "plug"] },
    KindSpec { id: Kind::MusicLora, category: Category::Audio, min_vram_gb: 12.0, dataset: "audio", ext: &[".safetensors"], steps: &["prepare", "train", "plug"] },
];

/// What this computer offers right now.
#[derive(Debug, Clone, Default)]
pub struct Hardware {
    /// Graphics memory of the biggest NVIDIA card, in GB (0 when none).
    pub vram_gb: f64,
    /// A game is running.
    pub game_running: bool,
    /// Which trainers are installed and ready, by kind (`None`: not said).
    pub engines: [Option<bool>; 4],
}

/// Why a kind cannot run now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Blocker {
    Gpu,
    Engine,
    Game,
}

impl Blocker {
    /// The code the page words.
    pub fn as_str(self) -> &'static str {
        match self {
            Blocker::Gpu => "gpu",
            Blocker::Engine => "engine",
            Blocker::Game => "game",
        }
    }
}

/// One look at whether a kind can run here.
#[derive(Debug, Clone, PartialEq)]
pub struct Support {
    pub supported: bool,
    pub blockers: Vec<Blocker>,
    /// Graphics memory the kind needs.
    pub need_vram_gb: f64,
}

/// Whether a kind can run on this computer now.
pub fn support_for(spec: &KindSpec, hw: &Hardware) -> Support {
    let mut blockers = Vec::new();
    if hw.vram_gb < spec.min_vram_gb {
        blockers.push(Blocker::Gpu);
    }
    if hw.engines[spec.id.index()] != Some(true) {
        blockers.push(Blocker::Engine);
    }
    if hw.game_running {
        blockers.push(Blocker::Game);
    }
    Support { supported: blockers.is_empty(), blockers, need_vram_gb: spec.min_vram_gb }
}

/// A job request.
#[derive(Debug, Clone)]
pub struct RunRequest {
    /// The kind's name (anything but the four names is refused).
    pub kind: String,
    /// The name of the result (made safe for a file name).
    pub name: String,
    /// The dataset path.
    pub dataset: String,
    pub steps: Option<f64>,
    /// Check everything and say what would happen, change nothing.
    pub dry_run: bool,
}

/// What a dry run says.
#[derive(Debug, Clone, PartialEq)]
pub struct RunPlan {
    pub kind: Kind,
    pub name: String,
    pub category: Category,
    /// The folder the result is copied into.
    pub destination: String,
    pub steps: Vec<&'static str>,
    pub support: Support,
    /// Problems with the request itself ("name", "dataset").
    pub problems: Vec<&'static str>,
}

/// How a job stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Running,
    Done,
    Error,
    Stopped,
}

impl Status {
    /// The name the page uses.
    pub fn as_str(self) -> &'static str {
        match self {
            Status::Running => "running",
            Status::Done => "done",
            Status::Error => "error",
            Status::Stopped => "stopped",
        }
    }
}

/// One job.
#[derive(Debug, Clone, PartialEq)]
pub struct RunJob {
    pub id: String,
    pub kind: Kind,
    pub name: String,
    pub category: Category,
    pub status: Status,
    pub started_at: String,
    pub finished_at: Option<String>,
    /// The result, as a file name in the category's folder.
    pub file: Option<String>,
    pub message: Option<String>,
    /// Last lines the trainer said (at most [`LOG_LINES`]).
    pub log: Vec<String>,
}

/// What `start` gives back.
#[derive(Debug, Clone, PartialEq)]
pub enum Started {
    Plan(RunPlan),
    Job(RunJob),
}

/// What a trainer gets.
pub struct TrainCtx<'a> {
    pub dataset: String,
    /// A folder only for this job; the result must be inside it.
    pub work_dir: String,
    pub name: String,
    pub steps: u32,
    /// Set by stop.
    pub stop: &'a AtomicBool,
}

/// A trainer: runs the real training (a fake in tests) and returns the path of the file it made.
pub trait Trainer {
    fn run(&mut self, ctx: &TrainCtx, log: &mut dyn FnMut(&str)) -> Result<String, String>;
}

/// The disk, as the runner needs it.
pub trait Files {
    /// The real path (links resolved) of something that exists.
    fn real_path(&self, path: &str) -> Result<String, String>;
    /// Whether something exists at `path`.
    fn exists(&self, path: &str) -> bool;
    /// Makes a folder and the ones above it.
    fn make_dir(&self, path: &str) -> Result<(), String>;
    /// Copies a file to a place where nothing exists yet; an error when something does.
    fn copy_new(&self, from: &str, to: &str) -> Result<(), String>;
}

/// What the runner needs from the rest of the computer.
pub trait Host {
    fn hardware(&self) -> Hardware;
    /// The folder a category's results go into.
    fn category_dir(&self, category: Category) -> String;
    /// The folder of datasets; a request may only name something inside it.
    fn dataset_root(&self) -> String;
    /// A scratch folder for jobs.
    fn work_root(&self) -> String;
    /// A new unique id.
    fn new_id(&self) -> String;
    /// The time now, as text.
    fn now(&self) -> String;
    /// The trainer for a kind; a kind without one is "engine missing".
    fn trainer(&mut self, kind: Kind) -> Option<&mut dyn Trainer>;
}

/// A file name made of letters and digits (the TypeScript's `slug`): lower case, runs of anything else become one dash,
/// none at the ends, then cut to 40 (a dash at the cut stays), "lora" when nothing is left.
pub fn slug(s: &str) -> String {
    let mut out = slug_full(s);
    out.truncate(40);
    if out.is_empty() {
        "lora".to_string()
    } else {
        out
    }
}

/// `toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")`, before the cut.
fn slug_full(s: &str) -> String {
    let mut out = String::new();
    let mut dash = false;
    for c in s.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            if dash && !out.is_empty() {
                out.push('-');
            }
            dash = false;
            out.push(c);
        } else {
            dash = true;
        }
    }
    out
}

/// Is `child` inside `parent` (both already resolved)?
fn inside(parent: &str, child: &str) -> bool {
    Path::new(child).starts_with(Path::new(parent))
}

/// The file type with its dot, lower case (Node's `extname`: none for a leading dot only).
fn ext_of(path: &str) -> String {
    let base = path.rsplit(['/', '\\']).next().unwrap_or("");
    match base.rfind('.') {
        Some(i) if i > 0 => base[i..].to_lowercase(),
        _ => String::new(),
    }
}

fn base_of(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or("")
}

/// A line of log cut to 300 UTF-16 units (a pair of units is never split).
fn cut_line(line: &str) -> String {
    let mut units = 0;
    let mut out = String::new();
    for c in line.chars() {
        units += c.len_utf16();
        if units > 300 {
            break;
        }
        out.push(c);
    }
    out
}

/// The steps a trainer gets: 600 when not a finite number, else rounded and kept between 10 and 20000.
pub fn clamp_steps(steps: Option<f64>) -> u32 {
    let n = match steps {
        Some(n) if n.is_finite() => n,
        _ => 600.0,
    };
    (n + 0.5).floor().clamp(10.0, 20_000.0) as u32
}

fn join(dir: &str, name: &str) -> String {
    let sep = if dir.contains('\\') && !dir.contains('/') { '\\' } else { '/' };
    format!("{}{sep}{name}", dir.trim_end_matches(['/', '\\']))
}

/// Runs training jobs one at a time and plugs each result into its category.
pub struct TrainingRunner<F: Files, H: Host> {
    files: F,
    host: H,
    jobs: Vec<RunJob>,
    stop: AtomicBool,
}

impl<F: Files, H: Host> TrainingRunner<F, H> {
    pub fn new(files: F, host: H) -> Self {
        TrainingRunner { files, host, jobs: Vec::new(), stop: AtomicBool::new(false) }
    }

    /// The jobs, newest first.
    pub fn list(&self) -> Vec<RunJob> {
        self.jobs.iter().rev().cloned().collect()
    }

    /// Every kind with whether it can run here now.
    pub fn catalog(&mut self) -> Vec<(&'static KindSpec, Support, String)> {
        let hw = self.hardware();
        KIND_SPECS.iter().map(|s| (s, support_for(s, &hw), self.host.category_dir(s.category))).collect()
    }

    /// The hardware, with "has a trainer" filled from the trainers given (an engine without a trainer cannot run).
    fn hardware(&mut self) -> Hardware {
        let mut hw = self.host.hardware();
        let given = hw.engines;
        for spec in &KIND_SPECS {
            let i = spec.id.index();
            hw.engines[i] = Some(self.host.trainer(spec.id).is_some() && given[i] != Some(false));
        }
        hw
    }

    /// Checks a request and says what would happen. Changes nothing, starts nothing.
    pub fn plan(&mut self, req: &RunRequest) -> Result<RunPlan, String> {
        let kind = Kind::parse(&req.kind).ok_or("Unknown kind of training.")?;
        let spec = kind.spec();
        let mut problems = Vec::new();
        let name = slug(&req.name);
        if req.name.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}').is_empty() {
            problems.push("name");
        }
        if self.check_dataset(&req.dataset).is_err() {
            problems.push("dataset");
        }
        let hw = self.hardware();
        Ok(RunPlan {
            kind,
            name,
            category: spec.category,
            destination: self.host.category_dir(spec.category),
            steps: spec.steps.to_vec(),
            support: support_for(spec, &hw),
            problems,
        })
    }

    /// The dataset path when it exists and is inside the dataset folder (links resolved), else an error.
    fn check_dataset(&self, path: &str) -> Result<String, String> {
        let root = self.files.real_path(&self.host.dataset_root())?;
        let real = self.files.real_path(path)?;
        if !inside(&root, &real) {
            return Err("The dataset must be inside the datasets folder.".to_string());
        }
        Ok(real)
    }

    /// Starts a job (or only plans it when `req.dry_run`) and runs it to its end.
    pub fn start(&mut self, req: &RunRequest) -> Result<Started, String> {
        let plan = self.plan(req)?;
        if req.dry_run {
            return Ok(Started::Plan(plan));
        }
        if !plan.problems.is_empty() {
            return Err(format!("Check the {}.", plan.problems.join(" and ")));
        }
        if !plan.support.supported {
            let blockers: Vec<&str> = plan.support.blockers.iter().map(|b| b.as_str()).collect();
            return Err(format!("This computer cannot train this now ({}).", blockers.join(", ")));
        }
        if self.jobs.iter().any(|j| j.status == Status::Running) {
            return Err("A training is already running; wait for it to finish.".to_string());
        }
        let dataset = self.check_dataset(&req.dataset)?;
        let spec = plan.kind.spec();
        let work_dir = join(&self.host.work_root(), &self.host.new_id());
        self.files.make_dir(&work_dir)?;
        let id = self.host.new_id();
        self.jobs.push(RunJob {
            id,
            kind: spec.id,
            name: plan.name.clone(),
            category: spec.category,
            status: Status::Running,
            started_at: self.host.now(),
            finished_at: None,
            file: None,
            message: None,
            log: Vec::new(),
        });
        self.stop.store(false, Ordering::SeqCst);
        let ctx = TrainCtx { dataset, work_dir: work_dir.clone(), name: plan.name.clone(), steps: clamp_steps(req.steps), stop: &self.stop };
        let mut log: Vec<String> = Vec::new();
        let result = {
            let trainer = self.host.trainer(plan.kind).ok_or("The trainer is missing.")?;
            trainer.run(&ctx, &mut |line| {
                log.push(cut_line(line));
                if log.len() > LOG_LINES {
                    log.drain(0..log.len() - LOG_LINES);
                }
            })
        };
        let result = result.and_then(|made| self.plug(spec, &made, &work_dir, &plan.name));
        let finished = self.host.now();
        let stopped = self.stop.load(Ordering::SeqCst);
        let job = self.jobs.last_mut().expect("the job just pushed");
        job.log = log;
        job.finished_at = Some(finished);
        match result {
            Ok(file) => {
                job.file = Some(file);
                job.status = Status::Done;
            }
            Err(message) => {
                job.status = if stopped { Status::Stopped } else { Status::Error };
                job.message = Some(message);
            }
        }
        Ok(Started::Job(job.clone()))
    }

    /// Copies a trainer's result into its category. Only a file of an allowed type inside the job's own work folder
    /// goes in, and an existing file is never overwritten (a number is added).
    fn plug(&self, spec: &KindSpec, made: &str, work_dir: &str, name: &str) -> Result<String, String> {
        let real = self.files.real_path(made)?;
        if !inside(&self.files.real_path(work_dir)?, &real) {
            return Err("The trainer's result is outside its work folder; not used.".to_string());
        }
        let ext = ext_of(&real);
        if !spec.ext.contains(&ext.as_str()) {
            return Err(format!("The trainer made a {}, expected {}.", base_of(&real), spec.ext.join(" or ")));
        }
        let dir = self.host.category_dir(spec.category);
        self.files.make_dir(&dir)?;
        let mut file = format!("{name}{ext}");
        let mut n = 2;
        while self.files.exists(&join(&dir, &file)) {
            file = format!("{name}-{n}{ext}");
            n += 1;
        }
        self.files.copy_new(&real, &join(&dir, &file))?;
        Ok(file)
    }

    /// Stops the running job (the trainer reads the flag in its context).
    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}
