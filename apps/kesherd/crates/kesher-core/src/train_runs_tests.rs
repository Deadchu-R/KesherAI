//! Tests of the training run: what a request may not name, and (on Unix, with a shell script in Python's place) what is
//! run: the same arguments and environment as the app's `ChatTrainer`.

use super::*;
use std::path::Path;

struct App(PathBuf);

impl App {
    fn new(name: &str) -> App {
        let top = std::env::temp_dir().join(format!("kesherd-train-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        fs::create_dir_all(top.join("app/training/datasets")).unwrap();
        fs::write(top.join("app/training/datasets/my-texts.jsonl"), "{}\n").unwrap();
        fs::write(top.join("secret.jsonl"), "x").unwrap();
        App(top)
    }
    fn dir(&self) -> PathBuf {
        self.0.join("app")
    }
    /// A stand-in for the engine's Python that prints its arguments and the two variables the app sets.
    #[cfg(unix)]
    fn python(&self) {
        use std::os::unix::fs::PermissionsExt;
        let bin = self.dir().join("engines/unsloth/venv/bin");
        fs::create_dir_all(&bin).unwrap();
        let python = bin.join("python");
        fs::write(&python, "#!/bin/sh\necho \"$#\"\necho \"$1\"\necho \"$2\"\necho \"$HF_HOME|$PYTHONUTF8|$KESHERD_TOKEN\"\nmkdir -p \"$(dirname \"$1\")/../train/r1/gguf\" && : > \"$(dirname \"$1\")/../train/r1/gguf/m.gguf\"\n").unwrap();
        fs::set_permissions(&python, fs::Permissions::from_mode(0o755)).unwrap();
    }
}

impl Drop for App {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn refused(app: Option<&Path>, json: &str) -> u16 {
    parse(&Value::parse(json).unwrap(), app).err().map_or(200, |(status, _)| status)
}

#[test]
fn a_request_names_no_program_or_path() {
    let app = App::new("refused");
    let dir = app.dir();
    for bad in [
        r#"{"kind":"chat-train","name":"r1","dataset":"my-texts","base":"unsloth/Qwen2.5-3B-Instruct-bnb-4bit","program":"sh"}"#,
        r#"{"kind":"chat-train","name":"../r1","dataset":"my-texts","base":"unsloth/Qwen2.5-3B-Instruct-bnb-4bit"}"#,
        r#"{"kind":"chat-train","name":"r1","dataset":"../../secret","base":"unsloth/Qwen2.5-3B-Instruct-bnb-4bit"}"#,
        r#"{"kind":"chat-train","name":"r1","dataset":"none","base":"unsloth/Qwen2.5-3B-Instruct-bnb-4bit"}"#,
        r#"{"kind":"chat-train","name":"r1","dataset":"my-texts","base":"someone/else"}"#,
        r#"{"kind":"chat-train","name":"r1","dataset":"my-texts","base":"unsloth/Qwen2.5-3B-Instruct-bnb-4bit","steps":"many"}"#,
    ] {
        assert_eq!(refused(Some(&dir), bad), 400, "{bad}");
    }
    let fine = r#"{"kind":"chat-train","name":"r1","dataset":"my-texts","base":"unsloth/Qwen2.5-3B-Instruct-bnb-4bit"}"#;
    assert_eq!(refused(Some(&dir), fine), 503, "no trainer set up");
    assert_eq!(refused(None, fine), 400);
}

#[cfg(unix)]
#[test]
fn the_script_gets_the_apps_arguments_and_environment() {
    use crate::runs::{Runs, State};
    static TABLE: Runs = Runs::new();
    let app = App::new("run");
    app.python();
    let body = r#"{"kind":"chat-train","name":"r1","dataset":"my-texts","base":"unsloth/Qwen2.5-3B-Instruct-bnb-4bit","steps":5,"rank":99}"#;
    let job = parse(&Value::parse(body).unwrap(), Some(&app.dir())).ok().unwrap();
    assert_eq!(refused(Some(&app.dir()), &body.replace("r1", "r2")), 409, "one training at a time");
    let id = TABLE.start("chat-train", move |control| job.run(control)).unwrap();
    let State::Done(result) = TABLE.follow(id, Duration::from_secs(10)).unwrap().state else { panic!("not done") };
    assert_eq!(result.get("code").and_then(Value::as_f64), Some(0.0));
    let said: Vec<&str> = result.get("tail").and_then(Value::as_str).unwrap().lines().collect();
    let data = app.dir().join("kesherd");
    assert_eq!(said[0], "2");
    assert_eq!(said[1], data.join("scripts/kesher_train.py").to_str().unwrap());
    // The same keys in the same order as `JSON.stringify` in the app, with steps raised to 20 and rank held to 64.
    let want = format!(
        "{{\"base\":\"unsloth/Qwen2.5-3B-Instruct-bnb-4bit\",\"dataset\":{:?},\"out\":{:?},\"steps\":20,\"rank\":64}}",
        app.dir().join("training/datasets/my-texts.jsonl").to_str().unwrap(),
        data.join("train/r1").to_str().unwrap()
    );
    assert_eq!(Value::parse(said[2]).unwrap().write(), Value::parse(&want).unwrap().write());
    assert_eq!(said[3], format!("{}|1|", app.dir().join("engines/unsloth/hf").display()));
    assert_eq!(result.get("gguf").and_then(Value::as_str), Some("m.gguf"));
    assert_eq!(fs::read_to_string(data.join("scripts/kesher_train.py")).unwrap(), SCRIPT);
    assert!(!app.dir().join("engines/unsloth").join("kesher_train.py").exists());
    // The claim is let go at the end.
    assert_eq!(refused(Some(&app.dir()), &body.replace("r1", "r3")), 200);
}
