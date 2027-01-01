//! MD4.3 (MD-13): the real speech and vision hosts start their programs with the given arguments. The programs are
//! fakes.

#[cfg(unix)]
use std::fs;
#[cfg(unix)]
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use kesher_core::comfy_smoke::{Endpoint, LlamaFactory, LlamaHandle, LlamaSpec};
#[cfg(unix)]
use kesher_core::engines::speech::{whisper_args, Stt};
use kesher_core::engines::speech_hosts::LlamaVisionHost;
#[cfg(unix)]
use kesher_core::engines::speech_hosts::SystemSpeechHost;
#[cfg(unix)]
use kesher_core::engines::speech_tools::SpeechHost;
use kesher_core::engines::vision_service::{VisionHost, VisionLoad};

#[cfg(unix)]
fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
    fs::create_dir_all(&dir).expect("folder");
    dir
}

#[cfg(unix)]
#[test]
fn the_programs_get_the_arguments() {
    use std::os::unix::fs::PermissionsExt;
    let dir = folder("speech-hosts");
    let exe = dir.join("fake-whisper");
    fs::write(&exe, "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$0.args\"\necho ' hello '\n").expect("script");
    fs::set_permissions(&exe, fs::Permissions::from_mode(0o755)).expect("mode");
    let mut host = SystemSpeechHost { stt: Stt::new(exe.clone(), dir.clone(), dir.clone(), 4), engines: dir.clone() };

    assert!(!host.local_ready());
    fs::write(dir.join("ggml-small-q5_1.bin"), b"m").expect("model");
    assert!(host.local_ready());
    assert_eq!(host.transcribe(b"RIFF", "en", ".wav", false).as_deref(), Ok("hello"));
    let said = fs::read_to_string(dir.join("fake-whisper.args")).expect("args");
    let got: Vec<&str> = said.lines().collect();
    let file = got.iter().find(|a| a.ends_with(".wav")).expect("the recording").to_string();
    let model = dir.join("ggml-small-q5_1.bin").to_string_lossy().into_owned();
    assert_eq!(got, whisper_args(&model, &file, "en", false, &[], 4));

    let ran = host.run(&exe.to_string_lossy(), &["-v".into(), "a b".into()], 10_000, &[]);
    assert_eq!((ran.out.as_str(), ran.failed, ran.missing), (" hello \n", None, false));
    assert_eq!(fs::read_to_string(dir.join("fake-whisper.args")).expect("args"), "-v\na b\n");
    assert!(host.run("/nonexistent/program", &[], 10_000, &[]).missing);
    fs::remove_dir_all(&dir).expect("own folder");
}

#[derive(Default)]
struct Fake(Arc<Mutex<Vec<String>>>);
struct Server(Arc<Mutex<Vec<String>>>);

impl LlamaHandle for Server {
    fn load(&self, model: &str, by: &str) -> Result<Endpoint, String> {
        self.0.lock().expect("log").push(format!("load {model} {by}"));
        Ok(Endpoint { base_url: "http://127.0.0.1:7/v1".into(), api_key: "k".into() })
    }
    fn stop(&self, why: &str) -> Result<(), String> {
        self.0.lock().expect("log").push(format!("stop {why}"));
        Ok(())
    }
}

impl LlamaFactory for Fake {
    fn free_port(&self) -> Result<u16, String> {
        Ok(7)
    }
    fn create(&self, spec: LlamaSpec) -> Arc<dyn LlamaHandle> {
        self.0.lock().expect("log").push(format!("{} {} {} {} {}", spec.label, spec.binary_path, spec.port, spec.parallel, spec.args.join(" ")));
        Arc::new(Server(self.0.clone()))
    }
}

#[test]
fn the_vision_server_gets_the_arguments_and_a_pinned_card_is_refused() {
    let fake = Fake::default();
    let mut host = LlamaVisionHost::new(&fake, "engines".into(), Some("llama-server".into()), None);
    let mut load = VisionLoad { model: "m.gguf".into(), args: vec!["--mmproj".into(), "p.gguf".into()], card: Some(1) };
    assert!(host.load(&load).is_err());
    load.card = None;
    assert_eq!(host.load(&load), Ok(("http://127.0.0.1:7/v1".into(), "k".into())));
    host.stop("vision model unused");
    assert_eq!(*fake.0.lock().expect("log"), ["vision llama-server 7 1 --mmproj p.gguf", "load m.gguf reading a picture", "stop vision model unused"]);
}
