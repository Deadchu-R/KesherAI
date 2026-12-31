//! MD4.3: the engine status, the model choice and the server of the speech engine, with a fake computer and the
//! hand-made answers in `fixtures/whisper-server.json` (no program runs, no network).

use std::cell::RefCell;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use kesher_core::engines::speech::{wav_from, Part};
use kesher_core::engines::speech_tools::Ran;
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

// ---------- the MD4.1 recording ----------

#[derive(Default)]
struct World {
    files: Vec<String>,
    log: Vec<Value>,
    said: (&'static str, &'static str),
    fails: bool,
    kesherd: bool,
    ids: u32,
    ports: u32,
}

#[derive(Clone, Default)]
struct Recorded {
    world: Rc<RefCell<World>>,
    nvidia: bool,
}

fn shown(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn words(list: &[String]) -> Value {
    Value::Arr(list.iter().map(|a| Value::text(a.replace('\\', "/"))).collect())
}

struct Server(Rc<RefCell<World>>, String);
impl Proc for Server {
    fn alive(&mut self) -> bool {
        true
    }
    fn kill(&mut self) {
        let line = obj(vec![("kill", Value::text(&self.1))]);
        self.0.borrow_mut().log.push(line);
    }
}

impl Machine for Recorded {
    fn nvidia(&self) -> bool {
        self.nvidia
    }
    fn apple_silicon(&self) -> bool {
        false
    }
    fn windows(&self) -> bool {
        false
    }
    fn size(&self, file: &Path) -> Option<u64> {
        self.world.borrow().files.contains(&shown(file)).then_some(8)
    }
    fn exists(&self, file: &Path) -> bool {
        self.size(file).is_some()
    }
    fn program(&self, name: &str) -> Option<PathBuf> {
        let file = PathBuf::from(format!("ROOT/engines/v1/{name}"));
        self.exists(&file).then_some(file)
    }
    fn parallelism(&self) -> usize {
        12
    }
}

impl Host for Recorded {
    fn run(&mut self, program: &Path, args: &[String], timeout_ms: u64) -> Ran {
        let mut w = self.world.borrow_mut();
        w.log.push(obj(vec![("run", Value::text(shown(program))), ("args", words(args)), ("timeout", Value::number(timeout_ms as f64))]));
        if w.fails {
            return Ran { err: "one\ntwo\nthree\nfour\n".into(), failed: Some("exit 1".into()), ..Ran::default() };
        }
        if args.iter().any(|a| a == "--help") {
            Ran { out: "--max-len N --split-on-word".into(), ..Ran::default() }
        } else if args.iter().any(|a| a == "-dl") {
            Ran { err: format!("auto-detected language: {} (p = 0.91)", w.said.1), ..Ran::default() }
        } else {
            Ran { out: w.said.0.into(), ..Ran::default() }
        }
    }
    fn spawn(&mut self, program: &Path, args: &[String]) -> Option<Box<dyn Proc>> {
        let line = obj(vec![("spawn", Value::text(shown(program))), ("args", words(args))]);
        self.world.borrow_mut().log.push(line);
        Some(Box::new(Server(self.world.clone(), shown(program))))
    }
    fn ready(&mut self, port: u16) -> bool {
        self.world.borrow_mut().log.push(obj(vec![("fetch", Value::text(format!("http://127.0.0.1:{port}/")))]));
        true
    }
    fn post(&mut self, port: u16, file_name: &str, wav: &[u8], fields: &[(&str, &str)], _: u64) -> Result<(u16, String), String> {
        let file = obj(vec![("name", Value::text(file_name)), ("type", Value::text("audio/wav")), ("bytes", Value::number(wav.len() as f64))]);
        let mut form = vec![Value::Arr(vec![Value::text("file"), file])];
        form.extend(fields.iter().map(|(k, v)| Value::Arr(vec![Value::text(*k), Value::text(*v)])));
        let line = obj(vec![("fetch", Value::text(format!("http://127.0.0.1:{port}/inference"))), ("method", Value::text("POST")), ("body", obj(vec![("form", Value::Arr(form))]))]);
        self.world.borrow_mut().log.push(line);
        Ok((200, r#"{"text":"  from the server ","detected_language":"EN","language_probabilities":{"en":0.8,"he":0.2}}"#.into()))
    }
    fn sleep(&mut self, _: u64) {}
    fn now(&mut self) -> u64 {
        0
    }
    fn random(&mut self) -> f64 {
        let mut w = self.world.borrow_mut();
        w.ports += 1;
        f64::from(w.ports - 1) / 2000.0 + 0.0001
    }
    fn temp_dir(&mut self) -> PathBuf {
        PathBuf::from("TMP")
    }
    fn new_id(&mut self) -> String {
        let mut w = self.world.borrow_mut();
        w.ids += 1;
        format!("<id{}>", w.ids)
    }
    fn write(&mut self, _: &Path, _: &[u8]) -> Result<(), String> {
        Ok(())
    }
    fn remove(&mut self, _: &Path) {}
    fn kesherd(&mut self, wav: &[u8], ext: &str, model: &str, mode: &str, language: Option<&str>) -> Option<(String, String)> {
        let mut w = self.world.borrow_mut();
        if !w.kesherd {
            return None;
        }
        let mut ask = vec![("model", Value::text(model)), ("mode", Value::text(mode))];
        ask.extend(language.map(|l| ("language", Value::text(l))));
        w.log.push(obj(vec![("kesherd", obj(vec![("bytes", Value::number(wav.len() as f64)), ("ext", Value::text(ext)), ("ask", obj(ask))]))]));
        Some(("from kesherd".into(), "auto-detected language: he".into()))
    }
}

fn recorded(world: &Rc<RefCell<World>>, nvidia: bool, language: &str) -> Whisper<Recorded> {
    let mut w = Whisper::new(Recorded { world: world.clone(), nvidia }, PathBuf::from("ROOT/models/speech-to-text/ggml-org"));
    w.language = language.into();
    w
}

fn text(result: Result<String, String>) -> Value {
    match result {
        Ok(t) => Value::text(t),
        Err(e) => obj(vec![("error", Value::text(e))]),
    }
}

fn status(w: &Whisper<Recorded>) -> Value {
    let s = w.status(true);
    let model = s.model.as_ref().map_or(Value::Null, |m| Value::text(shown(m)));
    obj(vec![("engine", Value::Bool(s.engine)), ("model", model), ("recommended", s.to_value().get("recommended").expect("recommended").clone())])
}

fn probs(found: Result<Option<Vec<(String, f64)>>, String>) -> Value {
    Value::Obj(found.expect("written").expect("found").into_iter().map(|(c, p)| (c, Value::number(p))).collect())
}

fn parts(list: Vec<(Part, Vec<Part>)>) -> Value {
    let one = |p: &Part| vec![("start", Value::number(p.start)), ("end", Value::number(p.end)), ("text", Value::text(&p.text))];
    Value::Arr(list.iter().map(|(p, inner)| {
        let mut m = one(p);
        if !inner.is_empty() {
            m.push(("words", Value::Arr(inner.iter().map(|w| obj(one(w))).collect())));
        }
        obj(m)
    }).collect())
}

#[test]
fn the_recording_of_the_typescript_replays() {
    let recording = std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/media-runs.jsonl")).expect("the recording");
    let line = recording.lines().find(|l| l.starts_with(r#"{"part":"whisper""#)).expect("the whisper part");
    let line = line.replace("<threads>", "8").replace("<port1>", "27000").replace("<port2>", "27001");
    let Some(Value::Arr(steps)) = Value::parse(&line).and_then(|v| v.get("steps").cloned()) else { panic!("steps") };

    let world = Rc::new(RefCell::new(World::default()));
    let add = |f: &str| world.borrow_mut().files.push(f.to_string());
    let say = |heard: &'static str, lang: &'static str| world.borrow_mut().said = (heard, lang);
    add("ROOT/engines/v1/whisper-cli");
    say("[00:00:00.000 --> 00:00:01.000]  Example words\n", "en");
    let wav = wav_from(&[0.0; 1600], 16000);
    let mut got: Vec<Value> = Vec::new();
    let step = |what: &str, result: Value, got: &mut Vec<Value>| {
        let log = std::mem::take(&mut world.borrow_mut().log);
        got.push(obj(vec![("what", Value::text(what)), ("result", result), ("log", Value::Arr(log))]));
    };
    let mut w = recorded(&world, false, "auto");
    step("status with no model", status(&w), &mut got);
    step("no model yet", text(w.transcribe(&wav, "auto", ".wav", false)), &mut got);
    add("ROOT/models/speech-to-text/ggml-org/ggml-small-q5_1.bin");
    step("status, strong card, Hebrew", status(&recorded(&world, true, "he")), &mut got);
    step("status, strong card", status(&recorded(&world, true, "auto")), &mut got);
    step("auto, one model", text(w.transcribe(&wav, "auto", ".wav", false)), &mut got);
    step("English, with times", text(w.transcribe(&wav, "en", ".wav", true)), &mut got);
    step("an odd language code", text(w.transcribe(&wav, "not a code", ".mp3", false)), &mut got);
    step("an odd file type", text(w.transcribe(&wav, "en", ".m4a", false)), &mut got);
    add("ROOT/models/speech-to-text/ggml-org/ivrit-ai-large-v3-turbo.bin");
    say("שלום", "he");
    step("auto hears Hebrew", text(w.transcribe(&wav, "auto", ".wav", false)), &mut got);
    say("hello", "en");
    step("auto hears English", text(w.transcribe(&wav, "auto", ".wav", false)), &mut got);
    say("[00:00:00.000 --> 00:00:01.000]  Hello example\n", "en");
    step("parts with words", parts(w.transcribe_parts(&wav, "en", true).expect("parts")), &mut got);
    step("languages of a window", probs(w.detect_languages(&wav)), &mut got);
    world.borrow_mut().fails = true;
    step("the engine fails", text(w.transcribe(&wav, "en", ".mp3", false)), &mut got);
    world.borrow_mut().fails = false;
    world.borrow_mut().kesherd = true;
    step("kesherd runs it", text(w.transcribe(&wav, "auto", ".mp3", false)), &mut got);
    step("kesherd, with times", text(w.transcribe(&wav, "en", ".wav", true)), &mut got);
    world.borrow_mut().kesherd = false;

    add("ROOT/engines/v1/whisper-server");
    let mut served = recorded(&world, false, "auto");
    step("the speech server", text(served.transcribe(&wav, "en", ".wav", false)), &mut got);
    step("the speech server, Hebrew", text(served.transcribe(&wav, "he", ".wav", false)), &mut got);
    step("the speech server, auto", text(served.transcribe(&wav, "auto", ".wav", false)), &mut got);
    step("languages by the server", probs(served.detect_languages(&wav)), &mut got);
    step("quick", served.quick(&wav, "en").map_or(Value::Null, Value::Str), &mut got);
    served.close_servers();
    step("close", Value::Null, &mut got);

    assert_eq!(got.len(), steps.len());
    for (got, want) in got.iter().zip(&steps) {
        assert_eq!(got.write(), want.write());
    }
}
