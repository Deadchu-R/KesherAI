//! SymPy for the equations `calculate` cannot solve itself: an optional download (its own Python through uv, and two
//! pure-Python wheels checked by hash), made only when the user presses Install. Python runs one fixed script of ours;
//! the equations go to it as the data tree of sympy-parse.ts, never as code, and nothing calls eval or sympify.
//!
//! The TypeScript's `Sympy` and `uvFrom` (packages/core/src/sympy.ts), ported as a library nothing calls yet. The
//! disk, the programs and the runtimes sit behind traits, so a test gives fakes and no real program runs.

use std::io::{Read, Write as _};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};

use kesher_base::js;
use kesher_base::json::Value;

/// The only packages installed: these exact files (PyPI's SHA-256).
pub const SYMPY_REQUIREMENTS: &str = r#"sympy==1.14.0 --hash=sha256:e091cc3e99d2141a0ba2847328f5479b05d94a6635cb96148ccb3f34671bd8f5
mpmath==1.3.0 --hash=sha256:a0b2b9fe80bbcd81a6647ff13108738cfb482d481d826cc0e02f5b35e5c88d2c
"#;

/// The fixed program: a problem as JSON on stdin, the solutions as JSON on stdout.
pub const SOLVER_SCRIPT: &str = r#"import json, sys
try:
    import resource
    resource.setrlimit(resource.RLIMIT_AS, (1 << 30, 1 << 30))
except Exception:
    pass
import sympy as sp

FUNCTIONS = {"sqrt": sp.sqrt, "abs": sp.Abs, "sin": sp.sin, "cos": sp.cos, "tan": sp.tan, "asin": sp.asin,
             "acos": sp.acos, "atan": sp.atan, "exp": sp.exp, "ln": sp.log}

def build(node):
    kind = node[0]
    if kind == "n":
        return sp.Integer(int(node[1]))
    if kind == "s":
        return sp.Symbol(node[1])
    if kind == "pi":
        return sp.pi
    if kind == "+":
        return sp.Add(build(node[1]), build(node[2]))
    if kind == "*":
        return sp.Mul(build(node[1]), build(node[2]))
    if kind == "^":
        return sp.Pow(build(node[1]), build(node[2]))
    return FUNCTIONS[node[1]](build(node[2]))

def shown(value):
    out = {"exact": str(value)}
    if not value.free_symbols and not value.is_Rational:
        out["approx"] = str(value.evalf(15))
    return out

def answer(problem):
    equations = [build(e) for e in problem["equations"]]
    if any(e.has(sp.zoo, sp.nan, sp.oo) for e in equations):
        return {"error": "Division by zero."}
    if all(e == 0 for e in equations):
        return {"all": True}
    found = sp.solve(equations, [sp.Symbol(u) for u in problem["unknowns"]], dict=True)
    return {"solutions": [{str(k): shown(v) for k, v in s.items()} for s in found[:20]]}

try:
    out = answer(json.load(sys.stdin))
except NotImplementedError:
    out = {"error": "SymPy has no exact method for this equation."}
except Exception as e:
    out = {"error": "SymPy could not solve it (" + type(e).__name__ + ")."}
print(json.dumps(out))
"#;

/// The app's downloaded programs (the TypeScript's `Runtimes`).
pub trait Runtimes {
    /// Installs a program (uv).
    fn install(&self, tool: &str) -> Result<(), String>;
    /// The folders the programs live in.
    fn paths(&self) -> Result<Vec<String>, String>;
}

/// The disk: only what `Sympy` touches.
pub trait Fs {
    fn exists(&self, path: &str) -> bool;
    /// Makes a folder and its parents.
    fn mkdir(&self, path: &str) -> Result<(), String>;
    fn write_file(&self, path: &str, text: &str) -> Result<(), String>;
    /// Removes a file; a missing file is no error (the TypeScript's `rm` with `force`).
    fn remove_file(&self, path: &str) -> Result<(), String>;
}

/// Runs a program with text on its stdin; resolves with its stdout.
pub trait Run {
    fn run(&self, cmd: &str, args: &[String], opts: &RunOptions) -> Result<String, String>;
}

/// What a run is given: the text on stdin, the whole environment, the time limit and whether a stop signal was passed.
#[derive(Debug, Clone, PartialEq)]
pub struct RunOptions {
    pub input: Option<String>,
    pub env: Vec<(String, String)>,
    pub timeout_ms: u64,
    pub signal: bool,
}

/// One solution's value: the exact text, and the approximation when SymPy gives one.
#[derive(Debug, Clone, PartialEq)]
pub struct Shown {
    pub exact: String,
    pub approx: Option<String>,
}

/// One solution: the unknowns in the order SymPy gave them.
#[derive(Debug, Clone, PartialEq)]
pub struct Solution {
    pub entries: Vec<(String, Shown)>,
}

/// What the script prints.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct SympyAnswer {
    pub error: Option<String>,
    pub all: Option<bool>,
    pub solutions: Option<Vec<Solution>>,
}

impl SympyAnswer {
    /// Reads what the script prints.
    pub fn from_value(value: &Value) -> Result<Self, String> {
        let mut out = SympyAnswer::default();
        let Value::Obj(members) = value else {
            return Err("SymPy answer is not an object".to_string());
        };
        for (key, member) in members {
            match key.as_str() {
                "error" => out.error = member.as_str().map(str::to_string),
                "all" => {
                    if let Value::Bool(b) = member {
                        out.all = Some(*b);
                    }
                }
                "solutions" => {
                    let Value::Arr(solutions) = member else {
                        return Err("solutions is not an array".to_string());
                    };
                    let mut parsed = Vec::new();
                    for solution in solutions {
                        let Value::Obj(entries) = solution else {
                            return Err("a solution is not an object".to_string());
                        };
                        let mut shown = Vec::new();
                        for (name, value) in entries {
                            let Value::Obj(fields) = value else {
                                return Err("a solution value is not an object".to_string());
                            };
                            let mut exact = None;
                            let mut approx = None;
                            for (field, field_value) in fields {
                                match field.as_str() {
                                    "exact" => exact = field_value.as_str().map(str::to_string),
                                    "approx" => approx = field_value.as_str().map(str::to_string),
                                    _ => {}
                                }
                            }
                            shown.push((name.clone(), Shown { exact: exact.ok_or("a solution value has no exact")?, approx }));
                        }
                        parsed.push(Solution { entries: shown });
                    }
                    out.solutions = Some(parsed);
                }
                _ => {}
            }
        }
        Ok(out)
    }

    /// Writes the answer as `JSON.stringify` would, members in the order the script made them.
    pub fn to_value(&self) -> Value {
        let mut members = Vec::new();
        if let Some(error) = &self.error {
            members.push(("error".to_string(), Value::text(error.clone())));
        }
        if let Some(all) = self.all {
            members.push(("all".to_string(), Value::Bool(all)));
        }
        if let Some(solutions) = &self.solutions {
            let mut arr = Vec::new();
            for solution in solutions {
                let mut entries = Vec::new();
                for (name, shown) in &solution.entries {
                    let mut fields = vec![("exact".to_string(), Value::text(shown.exact.clone()))];
                    if let Some(approx) = &shown.approx {
                        fields.push(("approx".to_string(), Value::text(approx.clone())));
                    }
                    entries.push((name.clone(), Value::Obj(fields)));
                }
                arr.push(Value::Obj(entries));
            }
            members.push(("solutions".to_string(), Value::Arr(arr)));
        }
        Value::Obj(members)
    }
}

/// Parses what the script prints.
pub fn parse_answer(out: &str) -> Result<SympyAnswer, String> {
    let value = Value::parse(out).ok_or_else(|| "invalid JSON".to_string())?;
    SympyAnswer::from_value(&value)
}

/// `path.join` for the parts used here: a separator per platform, and on Windows a `/` in a part becomes a `\`.
pub fn join_path(parts: &[&str], windows: bool) -> String {
    let sep = if windows { '\\' } else { '/' };
    parts
        .iter()
        .map(|p| if windows { p.replace('/', "\\") } else { p.to_string() })
        .collect::<Vec<_>>()
        .join(&sep.to_string())
}

/// `{ ...base, ...overrides }` as JavaScript spreads it: an overridden key keeps its place, a new one goes at the end.
fn merge_env(base: &[(String, String)], overrides: &[(String, String)]) -> Vec<(String, String)> {
    let mut out = base.to_vec();
    for (key, value) in overrides {
        if let Some(slot) = out.iter_mut().find(|(k, _)| k == key) {
            slot.1 = value.clone();
        } else {
            out.push((key.clone(), value.clone()));
        }
    }
    out
}

/// The path to uv, installing it first when needed.
pub fn uv_from(runtimes: &dyn Runtimes, windows: bool, fs: &dyn Fs) -> Result<String, String> {
    runtimes.install("uv")?;
    let exe = if windows { "uv.exe" } else { "uv" };
    for path in runtimes.paths()? {
        let candidate = join_path(&[&path, exe], windows);
        if fs.exists(&candidate) {
            return Ok(candidate);
        }
    }
    Err("uv was not found after installing it.".to_string())
}

/// Installs SymPy once and solves with it.
pub struct Sympy {
    dir: String,
    windows: bool,
    uv: Box<dyn Fn() -> Result<String, String>>,
    run: Box<dyn Run>,
    fs: Box<dyn Fs>,
    installing: bool,
}

impl Sympy {
    /// @param dir - engines/sympy.
    /// @param windows - the platform, for the program names and the path separator.
    /// @param uv - The path to uv (installs it if needed); only `install` asks for it.
    /// @param run - Runs a program (tests give a fake).
    /// @param fs - The disk (tests give a fake).
    pub fn new(
        dir: impl Into<String>,
        windows: bool,
        uv: Box<dyn Fn() -> Result<String, String>>,
        run: Box<dyn Run>,
        fs: Box<dyn Fs>,
    ) -> Self {
        Sympy { dir: dir.into(), windows, uv, run, fs, installing: false }
    }

    fn python(&self) -> String {
        join_path(&[&self.dir, "venv", if self.windows { "Scripts/python.exe" } else { "bin/python" }], self.windows)
    }

    /// Whether the download finished.
    pub fn installed(&self) -> bool {
        self.fs.exists(&join_path(&[&self.dir, "ready"], self.windows)) && self.fs.exists(&self.python())
    }

    /// Whether it is downloading now.
    pub fn busy(&self) -> bool {
        self.installing
    }

    /// Downloads Python 3.12, SymPy and mpmath into the folder.
    pub fn install(&mut self, base_env: &[(String, String)]) -> Result<(), String> {
        if self.installing {
            return Err("already installing".to_string());
        }
        self.installing = true;
        let result = self.install_inner(base_env);
        self.installing = false;
        result
    }

    fn install_inner(&self, base_env: &[(String, String)]) -> Result<(), String> {
        let uv = (self.uv)()?;
        self.fs.remove_file(&join_path(&[&self.dir, "ready"], self.windows))?;
        self.fs.mkdir(&self.dir)?;
        let env = merge_env(
            base_env,
            &[
                ("UV_PYTHON_INSTALL_DIR".to_string(), join_path(&[&self.dir, "python"], self.windows)),
                ("UV_CACHE_DIR".to_string(), join_path(&[&self.dir, "uv-cache"], self.windows)),
            ],
        );
        let opts = RunOptions { input: None, env, timeout_ms: 10 * 60_000, signal: false };
        let requirements = join_path(&[&self.dir, "requirements.txt"], self.windows);
        self.fs.write_file(&requirements, SYMPY_REQUIREMENTS)?;
        if !self.fs.exists(&self.python()) {
            self.run.run(&uv, &["venv".to_string(), "--python".to_string(), "3.12".to_string(), join_path(&[&self.dir, "venv"], self.windows)], &opts)?;
        }
        self.run.run(
            &uv,
            &[
                "pip".to_string(),
                "install".to_string(),
                "--python".to_string(),
                self.python(),
                "--require-hashes".to_string(),
                "--only-binary".to_string(),
                ":all:".to_string(),
                "-r".to_string(),
                requirements,
            ],
            &opts,
        )?;
        self.fs.write_file(&join_path(&[&self.dir, "ready"], self.windows), "")?;
        Ok(())
    }

    /// @param problem - From `parseProblem`.
    /// @param signal - Whether a stop signal was passed.
    /// @param system_root - `process.env.SystemRoot` on Windows, for the clean environment.
    /// @returns What SymPy found.
    pub fn solve(&self, problem: &Value, signal: bool, system_root: Option<&str>) -> Result<SympyAnswer, String> {
        // -I: no environment variables, user packages or current folder on Python's path. The keys stay out too.
        let env = if self.windows {
            system_root.filter(|s| !s.is_empty()).map(|s| vec![("SystemRoot".to_string(), s.to_string())]).unwrap_or_default()
        } else {
            Vec::new()
        };
        let opts = RunOptions { input: Some(problem.write()), env, timeout_ms: 30_000, signal };
        let out = self.run.run(&self.python(), &["-I".to_string(), "-c".to_string(), SOLVER_SCRIPT.to_string()], &opts)?;
        parse_answer(&out)
    }
}

/// The real disk.
pub struct StdFs;

impl Fs for StdFs {
    fn exists(&self, path: &str) -> bool {
        std::path::Path::new(path).exists()
    }

    fn mkdir(&self, path: &str) -> Result<(), String> {
        std::fs::create_dir_all(path).map_err(|e| e.to_string())
    }

    fn write_file(&self, path: &str, text: &str) -> Result<(), String> {
        std::fs::write(path, text).map_err(|e| e.to_string())
    }

    fn remove_file(&self, path: &str) -> Result<(), String> {
        match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

/// The real program runner: `execFile` with the whole environment, a time limit, at most 1 MiB of each output and
/// the last 500 units of stderr. Both outputs are read while the program runs, so a full pipe never stalls it.
pub struct StdRun;

/// The TypeScript's `maxBuffer`.
const MAX_OUTPUT: usize = 1024 * 1024;

/// Reads one pipe on its own thread; past the limit it sets `over` and stops.
fn drain(
    pipe: Option<impl Read + Send + 'static>,
    name: &'static str,
    over: Arc<Mutex<Option<&'static str>>>,
) -> Receiver<Vec<u8>> {
    let (send, receive) = channel();
    std::thread::spawn(move || {
        let mut all = Vec::new();
        if let Some(mut pipe) = pipe {
            let mut chunk = [0u8; 8192];
            while let Ok(n) = pipe.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                all.extend_from_slice(&chunk[..n]);
                if all.len() > MAX_OUTPUT {
                    if let Ok(mut o) = over.lock() {
                        o.get_or_insert(name);
                    }
                    break;
                }
            }
        }
        let _ = send.send(all);
    });
    receive
}

impl Run for StdRun {
    fn run(&self, cmd: &str, args: &[String], opts: &RunOptions) -> Result<String, String> {
        let mut child = Command::new(cmd)
            .args(args)
            .env_clear()
            .envs(opts.env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let started = Instant::now();
        let limit = Duration::from_millis(opts.timeout_ms);
        let over = Arc::new(Mutex::new(None));
        let stdout = drain(child.stdout.take(), "stdout", over.clone());
        let stderr = drain(child.stderr.take(), "stderr", over.clone());
        // The pipe is dropped (closed) after the input, or at once when there is none.
        let stdin = child.stdin.take();
        if let (Some(input), Some(mut stdin)) = (opts.input.clone(), stdin) {
            std::thread::spawn(move || {
                let _ = stdin.write_all(input.as_bytes());
            });
        }
        let too_long = || "It took too long and was stopped.".to_string();
        let too_much = || over.lock().ok().and_then(|o| *o).map(|name| format!("{name} maxBuffer length exceeded"));
        let status = loop {
            if let Some(message) = too_much() {
                let _ = child.kill();
                let _ = child.wait();
                return Err(message);
            }
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => {
                    if started.elapsed() > limit {
                        let _ = child.kill();
                        let _ = child.wait();
                        return Err(too_long());
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(e) => {
                    let _ = child.kill();
                    return Err(e.to_string());
                }
            }
        };
        // A process the program started may still hold a pipe: the same time limit covers that.
        let stdout = stdout.recv_timeout(limit.saturating_sub(started.elapsed())).map_err(|_| too_long())?;
        let stderr = stderr.recv_timeout(limit.saturating_sub(started.elapsed())).map_err(|_| too_long())?;
        if let Some(message) = too_much() {
            return Err(message);
        }
        if status.success() {
            return Ok(String::from_utf8_lossy(&stdout).into_owned());
        }
        let stderr = String::from_utf8_lossy(&stderr);
        let tail = js::tail(js::trim(&stderr), 500);
        if tail.is_empty() {
            Err(format!("Command failed: {cmd} {}", args.join(" ")))
        } else {
            Err(tail.to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashSet;

    use grep_matcher::Matcher;

    struct FakeFs {
        existing: RefCell<HashSet<String>>,
        files: RefCell<Vec<(String, String)>>,
    }

    impl FakeFs {
        fn new() -> Self {
            FakeFs { existing: RefCell::new(HashSet::new()), files: RefCell::new(Vec::new()) }
        }
    }

    impl Fs for FakeFs {
        fn exists(&self, path: &str) -> bool {
            self.existing.borrow().contains(path) || self.files.borrow().iter().any(|(p, _)| p == path)
        }

        fn mkdir(&self, _path: &str) -> Result<(), String> {
            Ok(())
        }

        fn write_file(&self, path: &str, text: &str) -> Result<(), String> {
            self.files.borrow_mut().push((path.to_string(), text.to_string()));
            Ok(())
        }

        fn remove_file(&self, path: &str) -> Result<(), String> {
            self.files.borrow_mut().retain(|(p, _)| p != path);
            self.existing.borrow_mut().remove(path);
            Ok(())
        }
    }

    #[test]
    fn the_script_has_no_eval_or_sympify() {
        let pattern = js::pattern("{B}(eval|exec|sympify|parse_expr){B}", false);
        assert!(!pattern.is_match(SOLVER_SCRIPT.as_bytes()).unwrap());
        assert!(SYMPY_REQUIREMENTS.contains("sympy==1.14.0 --hash=sha256:"));
        assert!(SYMPY_REQUIREMENTS.ends_with('\n'));
        assert!(SOLVER_SCRIPT.ends_with('\n'));
    }

    #[test]
    fn join_path_uses_the_platform_separator() {
        assert_eq!(join_path(&["a", "venv", "bin/python"], false), "a/venv/bin/python");
        assert_eq!(join_path(&["a", "venv", "Scripts/python.exe"], true), r"a\venv\Scripts\python.exe");
    }

    #[test]
    fn merge_env_replaces_in_place_and_appends() {
        let base = vec![("PATH".to_string(), "/usr/bin".to_string()), ("UV_CACHE_DIR".to_string(), "old".to_string())];
        let merged = merge_env(
            &base,
            &[("UV_PYTHON_INSTALL_DIR".to_string(), "py".to_string()), ("UV_CACHE_DIR".to_string(), "new".to_string())],
        );
        assert_eq!(
            merged,
            vec![
                ("PATH".to_string(), "/usr/bin".to_string()),
                ("UV_CACHE_DIR".to_string(), "new".to_string()),
                ("UV_PYTHON_INSTALL_DIR".to_string(), "py".to_string()),
            ]
        );
    }

    #[test]
    fn parse_answer_keeps_the_order_and_the_hebrew() {
        let answer = parse_answer(r#"{"solutions":[{"א":{"exact":"1","approx":"1.0"}}]}"#).unwrap();
        assert_eq!(answer.to_value().write(), r#"{"solutions":[{"א":{"exact":"1","approx":"1.0"}}]}"#);
        assert_eq!(parse_answer(r#"{"all":true}"#).unwrap().all, Some(true));
        assert_eq!(parse_answer(r#"{"error":"Division by zero."}"#).unwrap().error.as_deref(), Some("Division by zero."));
        assert!(parse_answer("not json").is_err());
    }

    #[test]
    fn uv_from_reports_when_no_path_has_it() {
        struct NoPaths;
        impl Runtimes for NoPaths {
            fn install(&self, _tool: &str) -> Result<(), String> {
                Ok(())
            }
            fn paths(&self) -> Result<Vec<String>, String> {
                Ok(vec!["/a".to_string()])
            }
        }
        assert_eq!(uv_from(&NoPaths, false, &FakeFs::new()).unwrap_err(), "uv was not found after installing it.");
    }

    #[cfg(unix)]
    #[test]
    fn std_run_reads_more_than_a_pipe_holds() {
        let shell = |script: &str, input: Option<String>| {
            let opts = RunOptions {
                input,
                env: vec![("PATH".to_string(), "/usr/bin:/bin".to_string())],
                timeout_ms: 20_000,
                signal: false,
            };
            StdRun.run("sh", &["-c".to_string(), script.to_string()], &opts)
        };
        let big = "a".repeat(600_000);
        assert_eq!(shell("cat", Some(big.clone())).unwrap(), big);
        assert_eq!(shell("head -c 300000 /dev/zero >&2; echo ok", None).unwrap(), "ok\n");
        assert_eq!(shell("head -c 2000000 /dev/zero", None).unwrap_err(), "stdout maxBuffer length exceeded");
    }
}
