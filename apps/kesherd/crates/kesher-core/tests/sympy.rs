//! sympy.rs against the TypeScript (packages/core/src/sympy.identity.test.ts writes the fixture).

use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use kesher_core::json::Value;
use kesher_core::sympy::*;

/// Written on Windows and on Linux: the paths differ, and every case says which platform it is.
const FIXTURES: [&str; 2] = [include_str!("fixtures/sympy.jsonl"), include_str!("fixtures/sympy_posix.jsonl")];

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn arr_of(v: &Value, key: &str) -> Vec<Value> {
    match v.get(key) {
        Some(Value::Arr(items)) => items.clone(),
        _ => Vec::new(),
    }
}

/// The fake disk: `existing` holds the paths that are there, `files` what was written.
#[derive(Clone)]
struct FakeFs {
    existing: Arc<Mutex<HashSet<String>>>,
    files: Arc<Mutex<Vec<(String, String)>>>,
}

impl FakeFs {
    fn new(existing: Vec<String>) -> Self {
        FakeFs { existing: Arc::new(Mutex::new(existing.into_iter().collect())), files: Arc::new(Mutex::new(Vec::new())) }
    }

    fn written(&self, path: &str) -> Option<String> {
        self.files.lock().unwrap().iter().find(|(p, _)| p == path).map(|(_, text)| text.clone())
    }
}

impl Fs for FakeFs {
    fn exists(&self, path: &str) -> bool {
        self.existing.lock().unwrap().contains(path) || self.files.lock().unwrap().iter().any(|(p, _)| p == path)
    }

    fn mkdir(&self, _path: &str) -> Result<(), String> {
        Ok(())
    }

    fn write_file(&self, path: &str, text: &str) -> Result<(), String> {
        self.files.lock().unwrap().push((path.to_string(), text.to_string()));
        Ok(())
    }

    fn remove_file(&self, path: &str) -> Result<(), String> {
        self.files.lock().unwrap().retain(|(p, _)| p != path);
        self.existing.lock().unwrap().remove(path);
        Ok(())
    }
}

/// The fake runtimes: the paths the TypeScript gave, and an install that does nothing.
struct FakeRuntimes {
    paths: Vec<String>,
}

impl Runtimes for FakeRuntimes {
    fn install(&self, _tool: &str) -> Result<(), String> {
        Ok(())
    }

    fn paths(&self) -> Result<Vec<String>, String> {
        Ok(self.paths.clone())
    }
}

/// The fake program runner: records each call the way the TypeScript test does, and answers with a fixed text.
#[derive(Clone)]
struct FakeRun {
    calls: Arc<Mutex<Vec<Value>>>,
    answer: String,
    /// `install` records only the two UV keys, `solve` the whole environment.
    uv_keys_only: bool,
}

impl FakeRun {
    fn new(answer: &str, uv_keys_only: bool) -> Self {
        FakeRun { calls: Arc::new(Mutex::new(Vec::new())), answer: answer.to_string(), uv_keys_only }
    }

    fn recorded(&self) -> Vec<Value> {
        self.calls.lock().unwrap().clone()
    }
}

impl Run for FakeRun {
    fn run(&self, cmd: &str, args: &[String], opts: &RunOptions) -> Result<String, String> {
        let env = if self.uv_keys_only {
            let lookup = |key: &str| opts.env.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone()).unwrap_or_default();
            vec![
                ("UV_PYTHON_INSTALL_DIR".to_string(), Value::text(lookup("UV_PYTHON_INSTALL_DIR"))),
                ("UV_CACHE_DIR".to_string(), Value::text(lookup("UV_CACHE_DIR"))),
            ]
        } else {
            opts.env.iter().map(|(k, v)| (k.clone(), Value::text(v.clone()))).collect()
        };
        let mut call = vec![
            ("cmd".to_string(), Value::text(cmd.to_string())),
            ("args".to_string(), Value::Arr(args.iter().map(|a| Value::text(a.clone())).collect())),
        ];
        if !self.uv_keys_only {
            call.push(("input".to_string(), Value::text(opts.input.clone().unwrap_or_default())));
        }
        call.push(("env".to_string(), Value::Obj(env)));
        call.push(("timeoutMs".to_string(), Value::number(opts.timeout_ms as f64)));
        if !self.uv_keys_only {
            call.push(("signal".to_string(), Value::Bool(opts.signal)));
        }
        self.calls.lock().unwrap().push(Value::Obj(call));
        Ok(self.answer.clone())
    }
}

#[test]
fn same_as_typescript() {
    for line in FIXTURES.iter().flat_map(|f| f.lines()) {
        let case = Value::parse(line).expect("a case");
        let expected = case.get("out").unwrap().write();
        let windows = case.get("in").and_then(|i| i.get("windows")) == Some(&Value::Bool(true));
        match str_of(&case, "fn").unwrap() {
            "requirements" => assert_eq!(SYMPY_REQUIREMENTS, case.get("out").unwrap().as_str().unwrap(), "{line}"),
            "solverScript" => assert_eq!(SOLVER_SCRIPT, case.get("out").unwrap().as_str().unwrap(), "{line}"),
            "uvFrom" => {
                let input = case.get("in").unwrap();
                let runtimes = FakeRuntimes {
                    paths: arr_of(input, "paths").iter().filter_map(Value::as_str).map(str::to_string).collect(),
                };
                let existing: Vec<String> = arr_of(input, "existing").iter().filter_map(Value::as_str).map(str::to_string).collect();
                let got = uv_from(&runtimes, windows, &FakeFs::new(existing)).unwrap_or_else(|e| e);
                assert_eq!(got, case.get("out").unwrap().as_str().unwrap(), "{line}");
            }
            "install" => {
                let out = case.get("out").unwrap();
                // The folder the TypeScript used is in the recorded calls: the venv call ends in `<dir>\venv`.
                let calls = arr_of(out, "calls");
                let first = calls.first().expect("an install call");
                let args = arr_of(first, "args");
                let venv_arg = args.last().expect("the venv folder").as_str().expect("a path");
                let sep = if windows { '\\' } else { '/' };
                let dir = venv_arg.strip_suffix(&format!("{sep}venv")).expect("the install folder").to_string();
                let run = FakeRun::new("", true);
                let fs = FakeFs::new(Vec::new());
                let mut sympy = Sympy::new(dir.clone(), windows, Box::new(|| Ok("/uv".to_string())), Box::new(run.clone()), Box::new(fs.clone()));
                sympy.install(&[]).unwrap();
                assert_eq!(Value::Arr(run.recorded()).write(), out.get("calls").unwrap().write(), "{line}");
                let requirements = join_path(&[&dir, "requirements.txt"], windows);
                assert_eq!(fs.written(&requirements).as_deref(), Some(SYMPY_REQUIREMENTS), "{line}");
                assert_eq!(fs.written(&join_path(&[&dir, "ready"], windows)).is_some(), out.get("ready") == Some(&Value::Bool(true)), "{line}");
            }
            "solve" => {
                let input = case.get("in").unwrap();
                let out = case.get("out").unwrap();
                let problem = input.get("problem").unwrap().clone();
                let system_root = str_of(input, "systemRoot");
                // The folder the TypeScript used is in the recorded call: its cmd ends in `<dir>\venv\Scripts\python.exe`.
                let calls = arr_of(out, "calls");
                let first = calls.first().expect("a solve call");
                let cmd = str_of(first, "cmd").expect("the python path");
                let sep = if windows { '\\' } else { '/' };
                let suffix = if windows { format!("{sep}venv{sep}Scripts{sep}python.exe") } else { format!("{sep}venv{sep}bin{sep}python") };
                let dir = cmd.strip_suffix(&suffix).expect("the solve folder").to_string();
                let run = FakeRun::new(r#"{"solutions":[{"x":{"exact":"1","approx":"1.0"}}]}"#, false);
                let sympy = Sympy::new(dir, windows, Box::new(|| Ok("/uv".to_string())), Box::new(run.clone()), Box::new(FakeFs::new(Vec::new())));
                let answer = sympy.solve(&problem, false, system_root).unwrap();
                assert_eq!(answer.to_value().write(), out.get("answer").unwrap().write(), "{line}");
                assert_eq!(Value::Arr(run.recorded()).write(), out.get("calls").unwrap().write(), "{line}");
            }
            "answer" => {
                let text = str_of(case.get("in").unwrap(), "text").unwrap();
                assert_eq!(parse_answer(text).unwrap().to_value().write(), expected, "{line}");
            }
            other => panic!("unknown case {other}"),
        }
    }
}
