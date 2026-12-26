//! Tests of the part split run: what a request may not name, and (on Unix, with a shell script in Python's place) what
//! is run: the same argument and environment as the app's `PartSegmenter`.

use super::*;

struct App(PathBuf);

impl App {
    fn new(name: &str) -> App {
        let top = std::env::temp_dir().join(format!("kesherd-part-seg-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        fs::create_dir_all(top.join("app/engines/p3sam/work/w1")).unwrap();
        fs::create_dir_all(top.join("app/engines/p3sam/code")).unwrap();
        fs::write(top.join("app/engines/p3sam/work/w1/in.glb"), "glTF").unwrap();
        fs::write(top.join("outside.pt"), "x").unwrap();
        App(top)
    }
    fn dir(&self) -> PathBuf {
        self.0.join("app")
    }
    fn engine(&self) -> PathBuf {
        self.dir().join("engines/p3sam")
    }
    fn paths(&self, code: &Path, ckpt: Option<&Path>) {
        let text = |p: &Path| Value::text(p.to_string_lossy().into_owned());
        let said = Value::Obj(vec![("code".into(), text(code)), ("ckpt".into(), ckpt.map_or(Value::Null, text))]).write();
        fs::write(self.engine().join("paths.json"), said).unwrap();
    }
    /// A stand-in for the engine's Python that prints its arguments and the variables the app sets.
    #[cfg(unix)]
    fn python(&self) {
        use std::os::unix::fs::PermissionsExt;
        let bin = self.engine().join("venv/bin");
        fs::create_dir_all(&bin).unwrap();
        let python = bin.join("python");
        fs::write(&python, "#!/bin/sh\necho \"$#\"\necho \"$1\"\necho \"$2\"\necho \"$HF_HOME|$PYTHONIOENCODING|$PYTHONUNBUFFERED|$KESHERD_TOKEN\"\n").unwrap();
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
        r#"{"kind":"part-seg"}"#,
        r#"{"kind":"part-seg","work":"w1","program":"sh"}"#,
        r#"{"kind":"part-seg","work":"../w1"}"#,
        r#"{"kind":"part-seg","work":"none"}"#,
    ] {
        assert_eq!(refused(Some(&dir), bad), 400, "{bad}");
    }
    let fine = r#"{"kind":"part-seg","work":"w1"}"#;
    assert_eq!(refused(None, fine), 400);
    assert_eq!(refused(Some(&dir), fine), 503, "not set up");
    // Code or weights outside the engine's folder are not run.
    app.paths(&app.0, None);
    assert!(fetched(&app.engine()).is_none());
    app.paths(&app.engine().join("code"), Some(&app.0.join("outside.pt")));
    assert!(fetched(&app.engine()).is_none());
    app.paths(&app.engine().join("code"), None);
    assert!(fetched(&app.engine()).is_some());
}

#[cfg(unix)]
#[test]
fn the_runner_gets_the_apps_argument_and_environment() {
    use crate::runs::{Runs, State};
    static TABLE: Runs = Runs::new();
    let app = App::new("run");
    app.python();
    app.paths(&app.engine().join("code"), None);
    let body = Value::parse(r#"{"kind":"part-seg","work":"w1"}"#).unwrap();
    let job = parse(&body, Some(&app.dir())).ok().unwrap();
    assert_eq!(refused(Some(&app.dir()), r#"{"kind":"part-seg","work":"w1"}"#), 409, "one split at a time");
    let id = TABLE.start("part-seg", move |control| job.run(control)).unwrap();
    let State::Done(result) = TABLE.follow(id, Duration::from_secs(10)).unwrap().state else { panic!("not done") };
    assert_eq!(result.get("code").and_then(Value::as_f64), Some(0.0));
    let said: Vec<&str> = result.get("tail").and_then(Value::as_str).unwrap().lines().collect();
    let engine = app.engine();
    let at = |rest: &str| engine.join(rest).to_string_lossy().into_owned();
    assert_eq!(said[0], "2");
    assert_eq!(said[1], app.dir().join("kesherd/scripts/kesher_part_seg.py").to_str().unwrap());
    // The same keys in the same order as `JSON.stringify` in the app.
    let want = format!(r#"{{"code":"{}","ckpt":null,"mesh":"{}","out":"{}","sonata":"{}"}}"#, at("code"), at("work/w1/in.glb"), at("work/w1/out"), at("sonata"));
    assert_eq!(said[2], want);
    assert_eq!(said[3], format!("{}|utf-8|1|", at("hf")));
}
