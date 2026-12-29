//! MD4.3: replays the program arguments, requests and answers of the TypeScript's media runs
//! (`fixtures/media-runs.jsonl`, tools/identity/fixtures/media-runs.ts) against the Rust code, with a scripted host.
//! No program is run and nothing leaves this computer; every file is made up.

mod golden;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use kesher_core::engines::comfy_jobs::Platform;
use kesher_core::engines::speech::*;
use kesher_core::engines::speech_tools::*;
use kesher_core::json::Value;
use kesher_core::providers::api::{HttpRequest, Secret, Transport};

fn t(s: impl Into<String>) -> Value {
    Value::text(s.into())
}

fn n(v: f64) -> Value {
    Value::number(v)
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn part(name: &str) -> Value {
    golden::cases("media-runs").into_iter().map(|(_, v)| v).find(|v| str_of(v, "part") == name).expect("the part")
}

fn base64(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in data.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | u32::from(*b) << (16 - 8 * i));
        (0..4).for_each(|i| out.push(if i <= chunk.len() { char::from(TABLE[(n >> (18 - 6 * i) & 63) as usize]) } else { '=' }));
    }
    out
}

fn span(p: &Part) -> Vec<(&'static str, Value)> {
    vec![("start", n(p.start)), ("end", n(p.end)), ("text", t(p.text.clone()))]
}

fn spans(parts: &[Part]) -> Value {
    Value::Arr(parts.iter().map(|p| obj(span(p))).collect())
}

#[test]
fn the_speech_engines_words() {
    let case = part("words");
    let out = str_of(&case, "out");
    let same = |key: &str, got: Value| assert_eq!(got.write(), case.get(key).unwrap().write(), "{key}");
    same("clean", t(clean_transcript(out)));
    same("timed", t(timed_transcript(out)));
    let parts = speech_parts(out);
    same("parts", spans(&parts));
    let words = r#"{"words":[{"word":"Hello","start":0,"end":1},{"word":",","start":1,"end":1.1}],"segments":[{"words":[{"text":"world","start":63,"end":64},{"text":"bad","start":5,"end":4}]}]}"#;
    same("words", Value::Arr(vec![spans(&parse_words(out)), spans(&parse_words(words)), spans(&parse_words("{broken"))]));
    let attached = attach_words(&parts, &parse_words(words));
    let attached = attached.iter().map(|(p, w)| {
        let mut row = span(p);
        if !w.is_empty() {
            row.push(("words", spans(w)));
        }
        obj(row)
    });
    same("attached", Value::Arr(attached.collect()));
    same("supports", Value::Arr(["--max-len N --split-on-word", "--max-len N"].map(|h| Value::Bool(supports_word_times(h))).to_vec()));
    same("detected", Value::Arr(["x auto-detected language: HE (p = 0.9)", "nothing"].map(|s| detected_language(s).map_or(Value::Null, t)).to_vec()));
    same("wav", t(base64(&wav_from(&[0.0, 0.5, -0.5, 2.0, -2.0], 16_000))));
    let assets = ["whisper-bin-x64.zip", "whisper-blas-bin-x64.zip", "whisper-cublas-11.8.0-bin-x64.zip", "whisper-cublas-12.4.0-bin-x64.zip", "whisper-bin-Win32.zip"];
    let picks = [pick_whisper_asset(&assets, true), pick_whisper_asset(&assets, false), pick_whisper_asset(&assets[1..2], false), pick_whisper_asset(&[], true)];
    same("assets", Value::Arr(picks.map(|a| a.map_or(Value::Null, t)).to_vec()));
}

/// What the recorder's stand-ins answer.
struct Host {
    log: Vec<Value>,
    temp: PathBuf,
    /// Every program fails as one that is not there.
    missing: bool,
    own_voice: bool,
    /// The HTTP status of the OpenAI voice and what it sends.
    voice: (u16, Vec<u8>),
}

impl Transport for Host {
    fn send(&mut self, request: &HttpRequest, _stop: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        let headers = Value::Obj(request.headers.iter().map(|(k, v)| (k.clone(), t(v.clone()))).collect());
        let body = Value::parse(std::str::from_utf8(&request.body).unwrap()).unwrap();
        self.log.push(obj(vec![("fetch", t(request.url.clone())), ("method", t(request.method)), ("headers", headers), ("body", body)]));
        on_bytes(&self.voice.1);
        Ok(self.voice.0)
    }
}

impl SpeechHost for Host {
    fn run(&mut self, program: &str, args: &[String], timeout_ms: u64, env: &[(&str, String)]) -> Ran {
        let mut call = vec![("run", t(program)), ("args", Value::Arr(args.iter().map(|a| t(a.clone())).collect())), ("timeout", n(timeout_ms as f64))];
        if !env.is_empty() {
            call.push(("env", obj(env.iter().map(|(k, v)| (*k, t(v.clone()))).collect())));
        }
        self.log.push(obj(call));
        let mut ran = Ran::default();
        let has = |a: &str| args.iter().any(|x| x == a);
        if self.missing {
            (ran.failed, ran.missing) = (Some("spawn ENOENT".into()), true);
        } else if args.iter().any(|a| a.contains("scene")) {
            ran.err = "pts_time:4.0\npts_time:4.2\npts_time:30\n".into();
        } else if has("-frames:v") {
            fs::write(args.last().unwrap(), "jpg").unwrap();
        } else if args.len() == 3 {
            (ran.failed, ran.err) = (Some("exit 1".into()), "  Duration: 00:01:00.00".into());
        } else if has("-ar") {
            fs::write(args.last().unwrap(), "RIFF made").unwrap();
        }
        ran
    }
    fn ffmpeg(&mut self) -> Option<Result<String, String>> {
        Some(Ok("ffmpeg".into()))
    }
    fn local_ready(&mut self) -> bool {
        true
    }
    fn transcribe(&mut self, audio: &[u8], language: &str, ext: &str, timestamps: bool) -> Result<String, String> {
        let ask = vec![("bytes", n(audio.len() as f64)), ("language", t(language)), ("ext", t(ext)), ("timestamps", Value::Bool(timestamps))];
        self.log.push(obj(vec![("whisper", obj(ask))]));
        Ok("local words".into())
    }
    fn detect_and_transcribe(&mut self, _wav: &[u8], _timestamps: bool) -> Option<String> {
        None
    }
    fn cloud_transcribe(&mut self, base: &str, key: &str, model: &str, audio: &[u8], language: &str) -> Result<String, String> {
        let file = obj(vec![("name", t("speech.wav")), ("type", t("audio/wav")), ("bytes", n(audio.len() as f64))]);
        let mut form = vec![Value::Arr(vec![t("file"), file]), Value::Arr(vec![t("model"), t(model)])];
        if language != "auto" {
            form.push(Value::Arr(vec![t("language"), t(language)]));
        }
        let headers = obj(vec![("authorization", t(format!("Bearer {key}")))]);
        self.log.push(obj(vec![("fetch", t(format!("{base}/audio/transcriptions"))), ("method", t("POST")), ("headers", headers), ("body", obj(vec![("form", Value::Arr(form))]))]));
        Ok("cloud words".into())
    }
    fn own_voice(&mut self, said: &str, path: &Path) -> Option<PathBuf> {
        if !self.own_voice {
            return None;
        }
        self.log.push(obj(vec![("kesherd", obj(vec![("said", t(said)), ("path", t(path.to_string_lossy()))]))]));
        Some(PathBuf::from(format!("{}.wav", path.to_string_lossy())))
    }
    fn new_id(&mut self) -> String {
        "<id>".into()
    }
    fn temp_dir(&mut self) -> PathBuf {
        self.temp.clone()
    }
}

/// A made-up folder of recordings, and its host.
fn folder(name: &str) -> (PathBuf, Host) {
    let root = std::env::temp_dir().join(format!("kesher-media-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(root.join("speech")).unwrap();
    fs::create_dir_all(root.join("tmp")).unwrap();
    for file in ["example.mp3", "example.m4a", "example.mp4", "notes.txt"] {
        fs::write(root.join("speech").join(file), "made-up sound").unwrap();
    }
    let host = Host { log: Vec::new(), temp: root.join("tmp"), missing: false, own_voice: false, voice: (200, vec![0; 6]) };
    (root, host)
}

/// One step as the recorder writes it: the temporary folders are named, and its numbered ids are not.
fn check(step: &Value, root: &Path, got: Result<Value, String>, log: &mut Vec<Value>) {
    let (temp, top) = (root.join("tmp").to_string_lossy().into_owned(), root.to_string_lossy().into_owned());
    let clean = |s: String| s.replace(&temp, "TMP").replace(&top, "ROOT");
    let result = got.unwrap_or_else(|e| obj(vec![("error", t(e))]));
    let what = str_of(step, "what");
    let recorded = step.get("log").unwrap().write();
    let mut pieces = recorded.split("<id");
    let first = pieces.next().unwrap().to_string();
    let recorded = pieces.fold(first, |all, p| all + "<id" + p.trim_start_matches(|c: char| c.is_ascii_digit()));
    assert_eq!(clean(result.write()), step.get("result").unwrap().write(), "{what}: result");
    assert_eq!(clean(Value::Arr(std::mem::take(log)).write()), recorded, "{what}: calls");
}

fn settings(stt: &str, connections: &[&str]) -> SpeechSettings {
    let connection = |id: &&str| Connection {
        id: (*id).to_string(),
        api_key: Some(Secret("example-made-up-key".into())),
        base_url: (*id == "openai").then(|| "http://speech.example.test/v1/".to_string()),
    };
    SpeechSettings { stt: stt.into(), language: "auto".into(), connections: connections.iter().map(connection).collect() }
}

#[test]
fn a_recording_is_read_as_text() {
    let case = part("speech");
    assert_eq!(Value::parse(SPECS).unwrap().write(), case.get("spec").unwrap().write());
    for row in list(case.get("frameTimes")) {
        let (seconds, count) = (row.get("seconds").and_then(Value::as_f64).unwrap(), row.get("n").and_then(Value::as_f64).unwrap());
        let scenes: Vec<f64> = list(row.get("scenes")).iter().map(|v| v.as_f64().unwrap()).collect();
        let at = Value::Arr(frame_times(seconds, &scenes, count as usize).into_iter().map(n).collect());
        assert_eq!(at.write(), row.get("at").unwrap().write(), "{}", row.write());
    }
    let (root, mut host) = folder("speech");
    let steps = list(case.get("steps"));
    assert_eq!(steps.len(), 7);
    for step in steps {
        let what = str_of(step, "what");
        let (stt, file, language, times) = match what {
            "local, mp3" => ("auto", "example.mp3", Some("he"), true),
            "through FFmpeg" => ("auto", "example.m4a", None, false),
            "not a recording" => ("auto", "notes.txt", None, false),
            "auto keeps local when it is ready" => ("auto", "example.mp3", None, false),
            "cloud chosen" => ("cloud:groq", "example.mp3", Some("en"), false),
            "cloud with no key" => ("cloud:openai", "example.mp3", None, false),
            "read a video" => ("auto", "example.mp4", None, false),
            _ => panic!("a step with no replay: {what}"),
        };
        let settings = settings(stt, if what.starts_with("auto keeps") || stt.starts_with("cloud") { &["groq"] } else { &[] });
        let path = root.join("speech").join(file);
        let got = if what == "read a video" {
            read_media(&mut host, &settings, &path, 3).map(|m| obj(vec![("transcript", t(m.transcript)), ("frames", n(m.frames.len() as f64)), ("engine", t(m.engine.unwrap_or_default()))]))
        } else {
            transcribe_audio(&mut host, &settings, &path, language, times).map(|output| obj(vec![("output", t(output))]))
        };
        check(step, &root, got, &mut host.log);
    }
    let _ = fs::remove_dir_all(root);
}

#[test]
fn text_is_said_into_a_file() {
    let case = part("speak");
    let (root, mut host) = folder("speak");
    let workspace = root.join("speech");
    let steps = list(case.get("steps"));
    assert_eq!(steps.len(), 10);
    let go = AtomicBool::new(false);
    for step in steps {
        let what = str_of(step, "what");
        let platform = match str_of(step, "platform") {
            "win32" => Platform::Windows,
            "darwin" => Platform::Mac,
            _ => Platform::Linux,
        };
        host.missing = what == "no voice installed" || what == "no FFmpeg";
        host.own_voice |= what == "kesherd's voice";
        let openai = what.starts_with("OpenAI");
        if what == "OpenAI refuses" {
            host.voice = (500, vec![b'e'; 300]);
        }
        if what == "no FFmpeg" {
            let got = to_wav(&mut host, &workspace.join("example.m4a")).map(|_| Value::Null);
            check(step, &root, got, &mut host.log);
            continue;
        }
        let long = "y".repeat(4100);
        let ten = "x".repeat(10);
        let (text, name, voice) = match what {
            "own voice" => ("Hello from an example", "greeting!?", None),
            "no voice installed" => ("Hello", "a", None),
            "kesherd's voice" => (ten.as_str(), "b", None),
            "OpenAI voice" => ("Hello", "c", Some("onyx")),
            "OpenAI voice, long text" => (long.as_str(), "d", None),
            "OpenAI refuses" => ("Hello", "e", None),
            "nothing to say" => ("  ", "", None),
            _ => panic!("a step with no replay: {what}"),
        };
        let settings = settings("auto", if openai { &["openai"] } else { &[] });
        let got = speak_text(&mut host, &settings, platform, Some(&workspace), &Speak { text, name, voice }, &go)
            .map(|(output, file)| obj(vec![("output", t(output)), ("files", Value::Arr(vec![t(file)]))]));
        check(step, &root, got, &mut host.log);
    }
    let _ = fs::remove_dir_all(root);
}
