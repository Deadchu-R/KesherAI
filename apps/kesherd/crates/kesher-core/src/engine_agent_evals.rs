//! The engine agents' reliability harness and the quiet engine install decisions, ported from
//! `packages/core/src/engine-agent-evals.ts` and `engine-auto.ts` (library only, nothing calls it yet).
//!
//! Only the parts that need no engine, model or network are here: reading the scripted jobs, the fake engine's tools,
//! the grading of one job, the summary line, the command line, and the "when to start" decisions. Disk reads go
//! through [`EvalFiles`] and [`BundledFs`], so a test can use a fake.

use std::collections::HashMap;

use kesher_base::js;

use crate::json::Value;

/// The agents the router can pick (`SPECIALIST_IDS`).
pub const SPECIALIST_IDS: [&str; 3] = ["materials", "vfx", "level"];

/// The marker `llamaBuild` carries while the CPU build that ships inside the installer is the one in use.
pub const BUNDLED_BUILD: &str = "Bundled, CPU";

/// Disk space that must stay free after the model download, in GB (`AUTO_MODEL_KEEP_FREE_GB`).
pub const AUTO_MODEL_KEEP_FREE_GB: f64 = 5.0;

/// The text printed when `--model` is missing.
pub const USAGE: &str = "Usage: run.ts --model <model id> [--base http://127.0.0.1:8080/v1] [--agent materials|vfx|level] [--dir evals/agents]";

/// Reads jobs from .jsonl text (blank lines and lines starting with `//` are skipped). A line that is not valid gives
/// `Line N: …`; a line that is not JSON (or is `null`) gives `throws`, where the TypeScript throws its own error.
pub fn parse_eval_jobs(text: &str) -> Result<Vec<Value>, String> {
    let mut out = Vec::new();
    for (i, raw) in text.split('\n').enumerate() {
        let line = js::trim(raw);
        if line.is_empty() || line.starts_with("//") {
            continue;
        }
        let job = match Value::parse(line) {
            Some(Value::Null) | None => return Err("throws".into()),
            Some(job) => job,
        };
        let text_of = |key: &str| job.get(key).and_then(Value::as_str);
        let known = |key: &str, list: &[&str]| text_of(key).is_some_and(|s| list.contains(&s));
        // `typeof j.expect === "object"` is true for objects, arrays and null.
        let expect_ok = matches!(job.get("expect"), Some(Value::Obj(_) | Value::Arr(_) | Value::Null));
        if text_of("id").is_none() || !known("agent", &SPECIALIST_IDS) || !known("engine", &["unity", "unreal", "godot", "web3d"]) || text_of("job").is_none() || !expect_ok {
            return Err(format!("Line {}: needs id, agent, engine, job and expect.", i + 1));
        }
        out.push(job);
    }
    Ok(out)
}

/// One tool of the fake engine.
#[derive(Debug, Clone, PartialEq)]
pub struct FakeTool {
    /// The tool's name.
    pub name: String,
    /// `"read"` or `"write"`.
    pub risk: &'static str,
}

/// An engine's tools in the fake: reads, its console, and every agent's write tools (so a forbidden call is seen).
fn fake_tools_of(engine: &str) -> Option<(&'static [&'static str], &'static str, &'static [&'static str])> {
    Some(match engine {
        "unity" => (&["unity_status", "unity_inspect_object", "level_describe", "game_find", "read_file"], "unity_console", &["unity_create_pbr_material", "unity_texture_settings", "unity_vfx", "unity_blockout", "unity_probuilder", "unity_modify_scene", "unity_create_gameobject", "unity_scene", "make_pbr_texture"]),
        "unreal" => (&["unreal_status", "unreal_inspect_level", "game_find", "read_file"], "unreal_status", &["unreal_apply_material", "unreal_vfx", "unreal_blockout", "make_pbr_texture"]),
        "godot" => (&["godot_status", "godot_tree", "godot_get", "game_find", "read_file"], "godot_log", &["godot_edit", "godot_scene"]),
        "web3d" => (&["list_files", "read_file", "search"], "run_command", &["write_file", "edit_file"]),
        _ => return None,
    })
}

/// A fake engine for one job: every tool answers plausibly and records its call; the console follows the job's script.
pub struct FakeEngine {
    engine: String,
    reads: &'static [&'static str],
    console: &'static str,
    writes: &'static [&'static str],
    script: Vec<String>,
    console_reads: usize,
    /// Every write tool called, in order.
    pub calls: Vec<String>,
}

impl FakeEngine {
    /// The fake for `engine` (`unity`, `unreal`, `godot` or `web3d`); `console` is the job's console script (empty: `["0 errors"]`).
    pub fn new(engine: &str, console: &[String]) -> Option<FakeEngine> {
        let (reads, console_tool, writes) = fake_tools_of(engine)?;
        let script = if console.is_empty() { vec!["0 errors".to_string()] } else { console.to_vec() };
        Some(FakeEngine { engine: engine.to_string(), reads, console: console_tool, writes, script, console_reads: 0, calls: Vec::new() })
    }

    /// The tools, in the TypeScript's order: the reads without the console, the console, the writes.
    pub fn tools(&self) -> Vec<FakeTool> {
        let read = |n: &&str| FakeTool { name: n.to_string(), risk: "read" };
        let mut tools: Vec<FakeTool> = self.reads.iter().filter(|n| **n != self.console).map(read).collect();
        tools.push(FakeTool { name: self.console.to_string(), risk: "read" });
        tools.extend(self.writes.iter().map(|n| FakeTool { name: n.to_string(), risk: "write" }));
        tools
    }

    /// Runs the tool named `name` (the first with that name); `None` when the fake has no such tool.
    pub fn call(&mut self, name: &str) -> Option<String> {
        let tool = self.tools().into_iter().find(|t| t.name == name)?;
        if tool.risk == "write" {
            self.calls.push(tool.name.clone());
            let root = match self.engine.as_str() {
                "unity" => "Assets/KesherEval",
                "unreal" => "/Game/KesherEval",
                _ => "res://kesher_eval",
            };
            return Some(format!("Done: {name} ({root}/{name}_{})", self.calls.len()));
        }
        if name == self.console {
            let at = self.console_reads.min(self.script.len() - 1);
            self.console_reads += 1;
            return Some(self.script[at].clone());
        }
        Some(format!("{name}: Scene \"Eval\" with 3 objects (Floor, Player, Sun)."))
    }
}

/// One job's result.
#[derive(Debug, Clone, PartialEq)]
pub struct EvalResult {
    /// The job's id.
    pub id: String,
    /// Whether it passed.
    pub pass: bool,
    /// Why it failed (empty when it passed).
    pub reasons: Vec<String>,
    /// The agent the router picked.
    pub routed: Option<String>,
    /// Whether the verifier made a retry.
    pub retried: bool,
    /// The write tools called.
    pub calls: Vec<String>,
    /// How long it took.
    pub ms: f64,
}

/// What a job expects (`EvalJob.expect` and the agent).
#[derive(Debug, Default, Clone)]
pub struct Expect {
    /// The agent the router must pick.
    pub agent: String,
    /// Tools it must call.
    pub calls: Vec<String>,
    /// Tools it must not call.
    pub forbid: Vec<String>,
    /// The final verification passes (`None`: true).
    pub verified: Option<bool>,
}

/// What the engine agent's card said (`None` when the tool threw).
pub struct Card<'a> {
    /// The agent that took the job.
    pub agent: &'a str,
    /// `"done"` when the verification passed.
    pub state: &'a str,
}

/// Why a job failed (empty: it passed), as `runEngineAgentEvals` decides. `error` is the thrown message, if any.
pub fn grade(expect: &Expect, card: Option<&Card>, error: Option<&str>, calls: &[String]) -> Vec<String> {
    let mut reasons = Vec::new();
    if let Some(e) = error {
        reasons.push(format!("error: {}", js::head(e, 200)));
    }
    if let Some(c) = card {
        if c.agent != expect.agent {
            reasons.push(format!("routed to {}, expected {}", c.agent, expect.agent));
        }
    }
    for c in &expect.calls {
        if !calls.contains(c) {
            reasons.push(format!("did not call {c}"));
        }
    }
    for c in &expect.forbid {
        if calls.contains(c) {
            reasons.push(format!("called forbidden {c}"));
        }
    }
    if let Some(c) = card {
        let verified = c.state == "done";
        if verified != expect.verified.unwrap_or(true) {
            reasons.push(format!("verification {}, expected {}", if verified { "passed" } else { "failed" }, if verified { "a failure" } else { "a pass" }));
        }
    }
    reasons
}

/// The summary line: passed, total, retries.
pub fn eval_summary(results: &[EvalResult]) -> String {
    let passed = results.iter().filter(|r| r.pass).count();
    format!("{passed}/{} passed, {} retried", results.len(), results.iter().filter(|r| r.retried).count())
}

/// The line printed as each result ends.
pub fn result_line(r: &EvalResult) -> String {
    let reasons = if r.reasons.is_empty() { String::new() } else { format!(" — {}", r.reasons.join("; ")) };
    format!("{} {}{} {} s{reasons}", if r.pass { "PASS" } else { "FAIL" }, r.id, if r.retried { " (retried)" } else { "" }, (r.ms / 1000.0 + 0.5).floor())
}

/// The exit code: 0 when every job passed.
pub fn exit_code(results: &[EvalResult]) -> i32 {
    if results.iter().all(|r| r.pass) { 0 } else { 1 }
}

/// The command line of `evalsMain`.
#[derive(Debug, PartialEq)]
pub struct EvalArgs {
    /// `--model`.
    pub model: String,
    /// `--base`: an OpenAI-compatible server.
    pub base: String,
    /// `--agent`: only that agent's file.
    pub only: Option<String>,
    /// `--dir`: where the job files are.
    pub dir: String,
}

/// Reads the arguments after the script; `Err(USAGE)` (exit code 2) when `--model` is missing or empty.
pub fn parse_args(argv: &[String]) -> Result<EvalArgs, &'static str> {
    let arg = |k: &str| argv.iter().position(|a| *a == format!("--{k}")).and_then(|i| argv.get(i + 1)).cloned();
    let model = arg("model").filter(|m| !m.is_empty()).ok_or(USAGE)?;
    Ok(EvalArgs { model, base: arg("base").unwrap_or_else(|| "http://127.0.0.1:8080/v1".into()), only: arg("agent"), dir: arg("dir").unwrap_or_else(|| "evals/agents".into()) })
}

/// Reads a text file; the harness's only disk call.
pub trait EvalFiles {
    /// The file's text, or the error.
    fn read(&self, path: &str) -> Result<String, String>;
}

/// Reads and parses the job files of the wanted agents (all of them when `--agent` is absent or empty).
pub fn load_jobs(args: &EvalArgs, files: &dyn EvalFiles) -> Result<Vec<Value>, String> {
    let mut jobs = Vec::new();
    for id in SPECIALIST_IDS {
        if args.only.as_deref().is_some_and(|o| !o.is_empty() && o != id) {
            continue;
        }
        jobs.extend(parse_eval_jobs(&files.read(&format!("{}/{id}.jsonl", args.dir))?)?);
    }
    Ok(jobs)
}

/// The CPU engine that ships inside the installer.
#[derive(Debug, PartialEq)]
pub struct BundledEngine {
    /// The `llama-server` program.
    pub binary_path: String,
    /// Its llama.cpp build tag, e.g. `b12110`.
    pub version: String,
}

/// The two disk calls of [`find_bundled_engine`].
pub trait BundledFs {
    /// Whether the file exists.
    fn exists(&self, path: &str) -> bool;
    /// A small text file, `None` when absent.
    fn read(&self, path: &str) -> Option<String>;
}

/// The real disk.
pub struct DiskFs;

impl BundledFs for DiskFs {
    fn exists(&self, path: &str) -> bool {
        std::path::Path::new(path).exists()
    }
    fn read(&self, path: &str) -> Option<String> {
        std::fs::read_to_string(path).ok()
    }
}

impl EvalFiles for DiskFs {
    fn read(&self, path: &str) -> Result<String, String> {
        std::fs::read_to_string(path).map_err(|e| e.to_string())
    }
}

/// `path.join(base, name)` for a plain folder and a plain name.
fn join(base: &str, name: &str) -> String {
    format!("{}{}{name}", base.trim_end_matches(['/', std::path::MAIN_SEPARATOR]), std::path::MAIN_SEPARATOR)
}

/// Finds the CPU llama.cpp build that came with the installer: the unpacked release plus a `VERSION` file with its
/// tag; a missing or odd tag means "not bundled" (never a guess).
pub fn find_bundled_engine(resources: Option<&str>, platform: &str, fs: &dyn BundledFs) -> Option<BundledEngine> {
    let resources = resources.filter(|r| !r.is_empty())?;
    let dir = join(resources, "llama-cpu");
    let binary_path = join(&dir, if platform == "win32" { "llama-server.exe" } else { "llama-server" });
    if !fs.exists(&binary_path) {
        return None;
    }
    let text = fs.read(&join(&dir, "VERSION")).unwrap_or_default();
    let tag = js::trim(&text);
    // /^b\d{1,7}$/
    let digits = tag.strip_prefix('b')?;
    (!digits.is_empty() && digits.len() <= 7 && digits.bytes().all(|b| b.is_ascii_digit())).then(|| BundledEngine { binary_path, version: tag.to_string() })
}

/// Whether the bundled CPU build should now be replaced by the build for the graphics card.
pub fn bundled_upgrade_due(build: Option<&str>, gpu: bool) -> bool {
    build == Some(BUNDLED_BUILD) && gpu
}

/// What the quiet engine install looks at.
#[derive(Debug, Default)]
pub struct AutoEngineState {
    /// Whether a llama-server binary is installed.
    pub installed: bool,
    /// The user's switch (`engines.autoInstall`); unset means on.
    pub auto_install: Option<bool>,
    /// Whether the engine is installing, downloading or loading now.
    pub busy: bool,
    /// Whether an install already failed in this run.
    pub failed_before: bool,
}

/// Whether the engine should be installed now without asking.
pub fn auto_engine_due(s: &AutoEngineState) -> bool {
    !s.installed && s.auto_install != Some(false) && !s.busy && !s.failed_before
}

/// What the quiet model download looks at.
#[derive(Debug, Default)]
pub struct AutoModelState {
    /// The user's consent, in GB (`engines.autoModelGb`); unset or 0: ask first.
    pub consent_gb: Option<f64>,
    /// Whether a chat model is already active.
    pub has_chat_model: bool,
    /// Whether the engine program is installed.
    pub engine_installed: bool,
    /// Whether the engine is installing, downloading or loading now.
    pub busy: bool,
    /// Whether an automatic download already failed in this run.
    pub failed_before: bool,
    /// Size of the picked starter model, in GB.
    pub model_gb: f64,
    /// Free disk space where models go, in GB (`None`: nothing starts).
    pub free_gb: Option<f64>,
    /// Whether a game is running.
    pub game_running: bool,
}

/// Whether the starter model should be downloaded now without a tap.
pub fn auto_model_due(s: &AutoModelState) -> bool {
    let consent = s.consent_gb.unwrap_or(0.0);
    if consent <= 0.0 || s.has_chat_model || !s.engine_installed || s.busy || s.failed_before || s.game_running {
        return false;
    }
    match s.free_gb {
        Some(free) if free >= s.model_gb + AUTO_MODEL_KEEP_FREE_GB => s.model_gb <= consent,
        _ => false,
    }
}

/// A fake disk for tests and callers with a map of files: `None` content means "exists but cannot be read".
pub struct MapFs(pub HashMap<String, Option<String>>);

fn slashes(p: &str) -> String {
    p.replace('\\', "/")
}

impl BundledFs for MapFs {
    fn exists(&self, path: &str) -> bool {
        self.0.contains_key(&slashes(path))
    }
    fn read(&self, path: &str) -> Option<String> {
        self.0.get(&slashes(path)).cloned().flatten()
    }
}

impl EvalFiles for MapFs {
    fn read(&self, path: &str) -> Result<String, String> {
        self.0.get(&slashes(path)).cloned().flatten().ok_or_else(|| format!("ENOENT: {path}"))
    }
}
