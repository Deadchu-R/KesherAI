//! The `calibrate-bench` run (K62, part; D5): one llama-bench measurement of a calibration, as `LlamaEngine.bench` in
//! packages/core/src/llamacpp.ts runs it: change both together. The app keeps the rest of the calibration (the busy
//! checks, unloading and loading the chat model, reading the rows, saving them). kesherd builds the command line: the
//! program is the llama-bench beside the engine the app's `config.json` names, inside the app's `engines` folder, and a
//! request gives only the model, the context memory type and the depths.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use crate::engines::run::run;
use crate::json::Value;
use crate::runs::Control;

/// The TypeScript's time limit of one measurement.
const LIMIT: Duration = Duration::from_secs(15 * 60);
/// The most depths one measurement takes, and the deepest.
const MAX_DEPTHS: usize = 8;
const MAX_DEPTH: f64 = 1_000_000.0;

/// One measurement at a time: it needs the whole card.
static BUSY: AtomicBool = AtomicBool::new(false);

/// Frees [`BUSY`] when the run's work is over, however it ends.
struct Turn;

impl Drop for Turn {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
    }
}

/// Whether a path a request names may be used: for now only inside kesherd's own data folder (`<app>/kesherd`), links
/// followed. The general check of allowed folders replaces this.
fn allowed_path(path: &str, app: &Path) -> bool {
    let inside = || Some(fs::canonicalize(path).ok()?.starts_with(fs::canonicalize(app.join("kesherd")).ok()?));
    Path::new(path).is_absolute() && inside() == Some(true)
}

/// The llama-bench beside the engine in use: `llama-server` as the app saved it, only inside the app's `engines`.
fn tool(app: &Path) -> Option<PathBuf> {
    let config = Value::parse(&fs::read_to_string(app.join("config.json")).ok()?)?;
    let server = PathBuf::from(config.get("engines")?.get("llamaServerPath")?.as_str()?);
    let name = server.file_name()?.to_str()?;
    name.contains("llama-server").then_some(())?;
    let tool = server.with_file_name(name.replacen("llama-server", "llama-bench", 1));
    let engines = fs::canonicalize(app.join("engines")).ok()?;
    fs::canonicalize(&tool).ok()?.starts_with(engines).then_some(tool)
}

/// One checked request.
#[derive(Debug, Clone, PartialEq)]
pub struct Job {
    program: PathBuf,
    args: Vec<String>,
}

/// The arguments of one measurement.
fn bench_args(model: &str, kv: &str, depths: &[u64]) -> Vec<String> {
    let depths = depths.iter().map(u64::to_string).collect::<Vec<_>>().join(",");
    ["-m", model, "-p", "512", "-n", "64", "-r", "2", "-fa", "1", "-ctk", kv, "-ctv", kv, "-d", &depths, "-o", "json"].map(str::to_string).to_vec()
}

/// Reads `{"kind": "calibrate-bench", "model", "kv", "depths"}`; any other member is refused.
pub fn parse(body: &Value, app: Option<&Path>) -> Result<Job, &'static str> {
    let Value::Obj(members) = body else { return Err("the body is an object") };
    if !members.iter().all(|(k, _)| ["kind", "model", "kv", "depths"].contains(&k.as_str())) {
        return Err("a measurement takes model, kv and depths only");
    }
    let app = app.ok_or("a measurement needs the app's data folder")?;
    let model = body.get("model").and_then(Value::as_str).filter(|m| allowed_path(m, app)).ok_or("model is not a file kesherd may use")?;
    let kv = body.get("kv").and_then(Value::as_str).filter(|k| ["f16", "q8_0"].contains(k)).ok_or("kv is f16 or q8_0")?;
    let depths = match body.get("depths") {
        Some(Value::Arr(a)) if (1..=MAX_DEPTHS).contains(&a.len()) => a.iter().map(|d| d.as_f64().filter(|n| *n >= 0.0 && n.fract() == 0.0 && *n <= MAX_DEPTH).map(|n| n as u64)).collect::<Option<Vec<_>>>(),
        _ => None,
    }
    .ok_or("depths is 1 to 8 whole numbers up to a million")?;
    let program = tool(app).ok_or("no llama-bench beside the app's engine")?;
    Ok(Job { program, args: bench_args(model, kv, &depths) })
}

/// Takes the one turn to measure; `None` while another measurement is at work.
pub fn claim() -> Option<impl Send + 'static> {
    (!BUSY.swap(true, Ordering::SeqCst)).then_some(Turn)
}

/// Runs the measurement. The result is `{"code": <exit code or null when stopped>, "stdout": "…"}`, and the app judges
/// it as it judges its own run.
pub fn measure(job: &Job, control: &Control) -> Option<Value> {
    let mut command = Command::new(&job.program);
    command.args(&job.args).env_remove("KESHERD_TOKEN");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let ended = run(&mut command, Some(LIMIT), control.cancel_flag(), &mut |_| {}).ok()?;
    let code = ended.code.map_or(Value::Null, |c| Value::number(f64::from(c)));
    Some(Value::Obj(vec![("code".into(), code), ("stdout".into(), Value::text(&ended.stdout))]))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The argument list the TypeScript test captures from `LlamaEngine.bench`.
    const CASE: &str = include_str!("calibrate-bench-case.json");

    #[test]
    fn the_arguments_are_the_apps() {
        let case = Value::parse(CASE).unwrap();
        let Some(Value::Arr(args)) = case.get("args") else { panic!("args") };
        let args: Vec<&str> = args.iter().filter_map(Value::as_str).collect();
        assert_eq!(bench_args(case.get("model").unwrap().as_str().unwrap(), "q8_0", &[0, 16384, 49152]), args);
    }

    #[cfg(unix)]
    #[test]
    fn only_the_apps_engine_and_a_model_in_the_data_folder() {
        use std::os::unix::fs::PermissionsExt as _;
        let app = std::env::temp_dir().join(format!("kesherd-bench-{}", std::process::id()));
        let (engines, data) = (app.join("engines/b1"), app.join("kesherd"));
        fs::create_dir_all(&engines).unwrap();
        fs::create_dir_all(&data).unwrap();
        for (file, text) in [("llama-server", ""), ("llama-bench", "#!/bin/sh\necho \"[$2]${KESHERD_TOKEN:-}\"\nexit 3\n")] {
            fs::write(engines.join(file), text).unwrap();
            fs::set_permissions(engines.join(file), fs::Permissions::from_mode(0o755)).unwrap();
        }
        let config = Value::Obj(vec![("engines".into(), Value::Obj(vec![("llamaServerPath".into(), Value::text(engines.join("llama-server").to_str().unwrap()))]))]);
        fs::write(app.join("config.json"), config.write()).unwrap();
        let (inside, outside) = (data.join("m.gguf"), app.join("m.gguf"));
        fs::write(&inside, "GGUF").unwrap();
        fs::write(&outside, "GGUF").unwrap();
        std::os::unix::fs::symlink(&outside, data.join("link.gguf")).unwrap();
        let body = |model: &Path, extra: &str| Value::parse(&format!(r#"{{"kind":"calibrate-bench","model":"{}","kv":"f16","depths":[0]{extra}}}"#, model.display())).unwrap();
        for refused in [body(&outside, ""), body(&data.join("link.gguf"), ""), body(&data.join("../m.gguf"), ""), body(&inside, r#","program":"sh""#), body(&inside, r#","args":[]"#)] {
            assert!(parse(&refused, Some(&app)).is_err(), "{}", refused.write());
        }
        let job = parse(&body(&inside, ""), Some(&app)).unwrap();
        assert_eq!(job.program, engines.join("llama-bench"));
        static TABLE: crate::runs::Runs = crate::runs::Runs::new();
        let ran = job.clone();
        let id = TABLE.start("test", move |control| measure(&ran, control)).unwrap();
        let Some(crate::runs::State::Done(result)) = TABLE.follow(id, Duration::from_secs(10)).map(|r| r.state) else { panic!("not done") };
        assert_eq!(result.write(), format!(r#"{{"code":3,"stdout":"[{}]\n"}}"#, inside.display()));
        // An engine outside `engines` is not run.
        fs::write(app.join("config.json"), config.write().replace("engines/b1", "kesherd")).unwrap();
        assert!(parse(&body(&inside, ""), Some(&app)).is_err());
        let _ = fs::remove_dir_all(&app);
    }
}
