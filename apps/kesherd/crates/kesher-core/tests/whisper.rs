//! MD4.3: the engine status, the model choice and the server of the speech engine, with a fake computer and the
//! hand-made answers in `fixtures/whisper-server.json` (no program runs, no network).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use kesher_core::engines::whisper::*;
use kesher_core::json::Value;

#[derive(Clone, Default)]
struct Fake {
    nvidia: bool,
    apple: bool,
    windows: bool,
    files: Vec<(String, u64)>,
    programs: Vec<String>,
}

impl Machine for Fake {
    fn nvidia(&self) -> bool {
        self.nvidia
    }
    fn apple_silicon(&self) -> bool {
        self.apple
    }
    fn windows(&self) -> bool {
        self.windows
    }
    fn size(&self, file: &Path) -> Option<u64> {
        self.files.iter().find(|(f, _)| Path::new(f) == file).map(|(_, n)| *n)
    }
    fn exists(&self, file: &Path) -> bool {
        self.size(file).is_some()
    }
    fn program(&self, name: &str) -> Option<PathBuf> {
        self.programs.iter().find(|p| p.ends_with(name)).map(PathBuf::from)
    }
    fn parallelism(&self) -> usize {
        12
    }
}

fn engine(machine: Fake) -> Whisper<Fake> {
    Whisper::new(machine, PathBuf::from("models"))
}

#[test]
fn the_switch_is_off_by_default() {
    assert!(!engine(Fake::default()).enabled);
}

#[test]
fn the_model_follows_the_card_and_the_language() {
    let mut w = engine(Fake::default());
    assert_eq!(w.model_key().key, "small");
    w.language = "he".into();
    assert_eq!(w.model_key().key, "small");
    let mut strong = engine(Fake { nvidia: true, ..Fake::default() });
    assert_eq!(strong.model_key().key, "turbo");
    strong.language = "he".into();
    assert_eq!(strong.model_key().key, "he");
    assert_eq!(engine(Fake { apple: true, ..Fake::default() }).model_key().key, "turbo");
}

#[test]
fn the_status_has_the_keys_in_order_and_the_engine_size_on_windows() {
    let w = engine(Fake { windows: true, ..Fake::default() });
    assert_eq!(w.status(true).to_value().write(), r#"{"engine":false,"recommended":{"label":"Whisper small","sizeGb":0.5900000000000001},"localPossible":true}"#);
    let w = engine(Fake { windows: true, nvidia: true, programs: vec!["e/whisper-cli.exe".into()], files: vec![("models/ggml-small-q5_1.bin".into(), 5)], ..Fake::default() });
    let shown = Path::new("models").join("ggml-small-q5_1.bin").to_string_lossy().replace('\\', "\\\\");
    assert_eq!(
        w.status(true).to_value().write(),
        format!(r#"{{"engine":true,"model":"{shown}","recommended":{{"label":"Whisper large-v3 turbo","sizeGb":0.55}},"localPossible":true,"gpuUpgrade":0.65}}"#)
    );
}

#[test]
fn an_empty_model_file_is_not_a_model_and_the_cuda_part_ends_the_upgrade() {
    let w = engine(Fake { windows: true, nvidia: true, programs: vec!["e/whisper-cli.exe".into()], files: vec![("models/ggml-small-q5_1.bin".into(), 0), ("e/ggml-cuda.dll".into(), 1)], ..Fake::default() });
    let status = w.status(false);
    assert_eq!(status.model, None);
    assert_eq!(status.gpu_upgrade, None);
    assert!(!status.local_possible);
}

#[test]
fn busy_and_error_come_before_local_possible() {
    let mut w = engine(Fake::default());
    w.busy = Some("downloading".into());
    w.error = Some("no space".into());
    assert!(w.status(true).to_value().write().contains(r#""busy":"downloading","error":"no space","localPossible":true"#));
}

#[test]
fn the_server_gets_its_arguments_and_port() {
    let w = engine(Fake::default());
    assert_eq!(w.server_args(Path::new("m.bin"), 27001), ["-m", "m.bin", "--host", "127.0.0.1", "--port", "27001", "-t", "8"]);
    assert_eq!(Whisper::<Fake>::server_port(0.0), 27000);
    assert_eq!(Whisper::<Fake>::server_port(0.9999999), 28999);
    assert_eq!(Whisper::<Fake>::server_language("he"), "he");
    assert_eq!(Whisper::<Fake>::server_language("Hebrew"), "auto");
}

#[test]
fn idle_servers_are_those_unused_for_over_ten_minutes() {
    let used = HashMap::from([("a".to_string(), 0u64), ("b".to_string(), 500_000), ("c".to_string(), 600_000)]);
    assert_eq!(Whisper::<Fake>::idle_servers(&used, 600_000), Vec::<String>::new());
    assert_eq!(Whisper::<Fake>::idle_servers(&used, 600_001), ["a"]);
    assert_eq!(Whisper::<Fake>::idle_servers(&used, 1_100_001), ["a", "b"]);
}

#[test]
fn the_server_answers_are_read_from_the_fixture() {
    let text = std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/whisper-server.json")).expect("the fixture");
    let Some(Value::Arr(cases)) = Value::parse(&text) else { panic!("cases") };
    for case in &cases {
        let status = case.get("status").and_then(Value::as_f64).expect("status") as u16;
        let body = case.get("body").and_then(Value::as_str).expect("body");
        let got = match Whisper::<Fake>::server_answer(status, body) {
            Ok((t, l)) => Value::Arr(vec![Value::text(&t), l.map_or(Value::Null, Value::Str)]),
            Err(e) => Value::text(&e),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write());
    }
}

#[test]
fn detection_reads_the_server_answer_and_the_program_output() {
    let probs = |v: Option<Vec<(String, f64)>>| v.map(|v| v.iter().map(|(c, p)| format!("{c}={p}")).collect::<Vec<_>>().join(","));
    let d = Whisper::<Fake>::detect_answer;
    assert_eq!(probs(d(r#"{"language_probabilities":{"hebrew":0.9,"English":0.05,"klingon":0.5,"fr":2}}"#)).as_deref(), Some("he=0.9,en=0.05,fr=1"));
    assert_eq!(probs(d(r#"{"detected_language":"he","detected_language_probability":0.8}"#)).as_deref(), Some("he=0.8"));
    assert_eq!(probs(d(r#"{"language_probabilities":{}}"#)), None);
    assert_eq!(probs(d("nope")), None);
    let o = Whisper::<Fake>::detect_output;
    assert_eq!(probs(o("x\nwhisper_full: auto-detected language: he (p = 0.970000)\n")).as_deref(), Some("he=0.97"));
    assert_eq!(probs(o("Auto-Detected Language: en\n")).as_deref(), Some("en=0.5"));
    assert_eq!(probs(o("auto-detected language: english")), None);
    assert_eq!(probs(o("nothing")), None);
}

#[test]
fn detection_arguments_and_fields() {
    let w = engine(Fake::default());
    let args = w.detect_args(Path::new("m.bin"), Path::new("w.wav"));
    assert_eq!(&args[..7], ["-m", "m.bin", "-f", "w.wav", "-dl", "-np", "-t"]);
    assert_eq!(Whisper::<Fake>::detect_fields()[3], ("temperature", "0"));
}

#[test]
fn the_language_is_trusted_after_three_equal_pieces() {
    let mut w = engine(Fake::default());
    let mut asked = 0;
    for _ in 0..8 {
        w.auto_language(&mut || {
            asked += 1;
            "he".to_string()
        });
    }
    // Three detections, four trusted, then one more.
    assert_eq!(asked, 4);
}

#[test]
fn three_hebrew_pieces_skip_the_next_detections() {
    let mut w = engine(Fake::default());
    // Each piece: auto_language leaves its own place ("auto"), then what the model heard replaces it.
    for _ in 0..3 {
        w.auto_language(&mut || "auto".to_string());
        assert!(w.heard(Some("he")));
    }
    assert!(!w.heard(Some("en")));
    w.auto_language(&mut || "auto".to_string());
    w.heard(Some("he"));
    w.auto_language(&mut || "auto".to_string());
    w.heard(Some("he"));
    w.auto_language(&mut || "auto".to_string());
    w.heard(Some("he"));
    let mut asked = 0;
    assert_eq!(
        w.auto_language(&mut || {
            asked += 1;
            "x".into()
        }),
        "he"
    );
    assert_eq!(asked, 0);
}
