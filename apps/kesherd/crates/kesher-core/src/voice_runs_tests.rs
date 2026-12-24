//! Tests of the voice runs: what a request may not name, and (on Unix, with a shell script in whisper's place) what is
//! run.

use super::*;

struct App(PathBuf);

impl App {
    fn new(name: &str) -> App {
        let top = std::env::temp_dir().join(format!("kesherd-voice-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        fs::create_dir_all(top.join("app/kesherd/voice")).unwrap();
        fs::write(top.join("app/kesherd/voice/a.wav"), "RIFF").unwrap();
        fs::create_dir_all(top.join("app/models/speech-to-text/ggml-org")).unwrap();
        fs::write(top.join("app/models/speech-to-text/ggml-org/ggml-small-q5_1.bin"), "m").unwrap();
        App(top)
    }
    fn dir(&self) -> PathBuf {
        self.0.join("app")
    }
}

impl Drop for App {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn refused(app: &App, json: &str) -> u16 {
    let body = Value::parse(json).unwrap();
    let kind = body.get("kind").and_then(Value::as_str).unwrap();
    parse(kind, &body, Some(&app.dir())).err().map_or(200, |(status, _)| status)
}

#[test]
fn a_request_names_no_program_or_path() {
    let app = App::new("refused");
    fs::write(app.0.join("secret.wav"), "x").unwrap();
    for bad in [
        r#"{"kind":"whisper","audio":"a.wav","model":"small","mode":"text","program":"sh"}"#,
        r#"{"kind":"whisper","audio":"../../../secret.wav","model":"small","mode":"text"}"#,
        r#"{"kind":"whisper","audio":"/etc/passwd","model":"small","mode":"text"}"#,
        r#"{"kind":"whisper","audio":"a.wav","model":"../x","mode":"text"}"#,
        r#"{"kind":"whisper","audio":"a.wav","model":"small","mode":"--help"}"#,
        r#"{"kind":"system-voice","text":"hi","out":"../x.wav"}"#,
        r#"{"kind":"system-voice","text":"","out":"x.wav"}"#,
        r#"{"kind":"voice-say","voice":"../x","text":"hi","lang":"he","parts":["hi"],"pauses":[0],"out":"x.wav"}"#,
        r#"{"kind":"voice-install","index":"https://evil.example"}"#,
        r#"{"kind":"voice-install","engine":"../x"}"#,
        r#"{"kind":"voice-install","engine":"f5","nvidia":"yes"}"#,
    ] {
        assert_eq!(refused(&app, bad), 400, "{bad}");
    }
    assert_eq!(refused(&app, r#"{"kind":"voice-install"}"#), 503, "no uv");
    let empty = Value::Obj(Vec::new());
    assert_eq!(parse("voice-install", &empty, None).err().map(|e| e.0), Some(400));
}

#[cfg(unix)]
#[test]
fn whisper_is_the_apps_own_with_fixed_arguments() {
    use crate::runs::{Runs, State};
    use std::os::unix::fs::PermissionsExt;
    static TABLE: Runs = Runs::new();
    let app = App::new("whisper");
    let engine = app.dir().join("engines/whisper/v1");
    fs::create_dir_all(&engine).unwrap();
    let exe = engine.join("whisper-cli");
    fs::write(&exe, "#!/bin/sh\necho \"$@\"\n").unwrap();
    fs::set_permissions(&exe, fs::Permissions::from_mode(0o755)).unwrap();
    let body = Value::parse(r#"{"kind":"whisper","audio":"a.wav","model":"small","mode":"words","language":"he; rm"}"#).unwrap();
    let job = parse("whisper", &body, Some(&app.dir())).ok().unwrap();
    let id = TABLE.start("whisper", move |control| job.run(control)).unwrap();
    let State::Done(result) = TABLE.follow(id, Duration::from_secs(10)).unwrap().state else { panic!("not done") };
    assert_eq!(result.get("code").and_then(Value::as_f64), Some(0.0));
    let said = result.get("stdout").and_then(Value::as_str).unwrap();
    assert!(said.starts_with("-m ") && said.contains("ggml-small-q5_1.bin") && said.contains("-l auto -np --max-len 1 --split-on-word -t "), "{said}");
}
