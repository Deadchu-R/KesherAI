//! SD6.7: the short video reader does what the TypeScript does (packages/core/src/travel-social-video.identity.test.ts
//! writes the fixture; made-up posts, and no program is started).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use kesher_core::engines::speech_tools::{Ran, SpeechHost, SpeechSettings};
use kesher_core::json::Value;
use kesher_core::providers::api::{HttpRequest, Transport};
use kesher_core::travel_social_video as s;
use kesher_core::youtube_lecture::YtHost;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => panic!("not a list"),
    }
}

fn of<'a>(v: &'a Value, k: &str) -> &'a Value {
    v.get(k).unwrap_or_else(|| panic!("no {k}"))
}

fn text(v: &Value) -> &str {
    v.as_str().expect("text")
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// A host whose yt-dlp answers from the case.
struct Fake<'a> {
    input: &'a Value,
    calls: Vec<Value>,
    heard: Vec<Value>,
    folder: Option<PathBuf>,
    aborted: Option<String>,
}

impl<'a> Fake<'a> {
    fn new(input: &'a Value) -> Fake<'a> {
        Fake { input, calls: Vec::new(), heard: Vec::new(), folder: None, aborted: None }
    }
    fn hide(&self, s: &str) -> Value {
        let folder = self.folder.as_ref().map(|f| f.to_string_lossy().into_owned());
        Value::Str(folder.map_or_else(|| s.to_string(), |f| s.replace(&f, "<tmp>").replace('\\', "/")))
    }
}

impl s::VideoRunner for Fake<'_> {
    fn run(&mut self, program: &str, args: &[String], timeout_ms: u64) -> Result<String, String> {
        let at = args.iter().position(|a| a == "-o").expect("an output");
        self.folder = Path::new(&args[at + 1]).parent().map(Path::to_path_buf);
        let answer = items(of(self.input, "answers")).get(self.calls.len());
        let shown = Value::Arr(args.iter().map(|a| self.hide(a)).collect());
        self.calls.push(obj(vec![("file", Value::Str(program.to_string())), ("args", shown), ("timeout", Value::number(timeout_ms as f64))]));
        let Some(answer) = answer else { return Ok(String::new()) };
        for file in answer.get("files").map_or(&[][..], items) {
            fs::write(self.folder.as_ref().unwrap().join(text(&items(file)[0])), text(&items(file)[1])).unwrap();
        }
        if let Some(why) = answer.get("abort") {
            self.aborted = Some(text(why).to_string());
        }
        if let Some(said) = answer.get("fail") {
            return Err(text(said).to_string());
        }
        Ok(answer.get("stdout").map_or_else(String::new, |v| text(v).to_string()))
    }
    fn aborted(&self) -> Option<String> {
        self.aborted.clone()
    }
}

impl s::SocialVideoHost for Fake<'_> {
    fn yt_dlp(&mut self) -> Result<String, String> {
        self.input.get("noYtDlp").map_or_else(|| Ok("yt-dlp".to_string()), |why| Err(text(why).to_string()))
    }
    fn hear(&mut self, file: &Path) -> Result<String, String> {
        let shown = self.hide(&file.to_string_lossy());
        self.heard.push(shown);
        self.input.get("speech").map(|v| text(v).to_string()).ok_or_else(|| "no speech engine".to_string())
    }
}

#[test]
fn every_case_is_the_typescripts() {
    let (mut urls, mut reads) = (0, 0);
    for line in include_str!("fixtures/travel_social_video.jsonl").lines() {
        let case = Value::parse(line).expect("a case");
        if text(of(&case, "kind")) == "url" {
            urls += 1;
            let got = s::social_video_url(text(of(&case, "input"))).map_or(Value::Null, Value::Str);
            assert_eq!(got.write(), of(&case, "output").write(), "{}", of(&case, "input").write());
            continue;
        }
        reads += 1;
        let input = of(&case, "input");
        let mut host = Fake::new(input);
        let got = s::read_social_video("https://www.tiktok.com/@a.b/video/123", &mut host);
        let want = of(&case, "output");
        match got {
            Ok(v) => assert_eq!(obj(vec![("text", Value::Str(v.text)), ("heard", Value::Bool(v.heard))]).write(), want.write(), "{}", input.write()),
            Err(_) if want.get("threw").is_some() => {}
            Err(why) => assert_eq!(obj(vec![("error", Value::Str(why))]).write(), want.write(), "{}", input.write()),
        }
        assert_eq!(Value::Arr(host.calls).write(), of(&case, "calls").write(), "{}", input.write());
        assert_eq!(Value::Arr(host.heard).write(), of(&case, "heard").write(), "{}", input.write());
        let left = host.folder.is_some_and(|f| f.exists());
        assert_eq!(Value::Bool(left).write(), of(&case, "left").write(), "the folder is deleted");
    }
    assert!(urls > 0 && reads > 0);
}

/// The app's parts, faked: yt-dlp is on the PATH, and it writes only a sound file that the speech engine hears.
struct App;

impl YtHost for App {
    fn run(&mut self, _: &str, _: &[&str], _: u64) -> Result<String, String> {
        Ok(String::new())
    }
    fn download(&mut self, _: &str, _: &Path, _: &str) -> Result<(), String> {
        panic!("nothing is downloaded")
    }
    fn fetch_text(&mut self, _: &str) -> Option<String> {
        panic!("nothing is fetched")
    }
}

impl s::VideoRunner for App {
    fn run(&mut self, _: &str, args: &[String], _: u64) -> Result<String, String> {
        if args.iter().any(|a| a == "--print") {
            return Ok(r#"{"title":"Three spots"}"#.to_string());
        }
        if args.iter().any(|a| a == "-f") {
            let at = args.iter().position(|a| a == "-o").unwrap();
            fs::write(args[at + 1].replace("%(ext)s", "wav"), "x").unwrap();
        }
        Ok(String::new())
    }
}

impl Transport for App {
    fn send(&mut self, _: &HttpRequest, _: &AtomicBool, _: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        panic!("no network")
    }
}

impl SpeechHost for App {
    fn run(&mut self, _: &str, _: &[String], _: u64, _: &[(&str, String)]) -> Ran {
        panic!("no program")
    }
    fn ffmpeg(&mut self) -> Option<Result<String, String>> {
        None
    }
    fn local_ready(&mut self) -> bool {
        true
    }
    fn transcribe(&mut self, _: &[u8], _: &str, _: &str, _: bool) -> Result<String, String> {
        Ok(" the Trevi fountain ".to_string())
    }
    fn detect_and_transcribe(&mut self, _: &[u8], _: bool) -> Option<String> {
        None
    }
    fn cloud_transcribe(&mut self, _: &str, _: &str, _: &str, _: &[u8], _: &str) -> Result<String, String> {
        panic!("no network")
    }
    fn own_voice(&mut self, _: &str, _: &Path) -> Option<PathBuf> {
        None
    }
    fn new_id(&mut self) -> String {
        "id".to_string()
    }
    fn temp_dir(&mut self) -> PathBuf {
        panic!("nothing is written")
    }
}

#[test]
fn the_apps_reader_uses_its_yt_dlp_and_speech_engine() {
    let settings = SpeechSettings { stt: "local".to_string(), language: "he".to_string(), connections: Vec::new() };
    let (mut yt, mut runner, mut speech) = (App, App, App);
    let app = s::AppReader { engines: Path::new("unused"), yt: &mut yt, runner: &mut runner, speech: &mut speech, settings: &settings };
    let got = s::social_video_reader("https://vm.tiktok.com/x", app).expect("read");
    assert_eq!(got.text, "Three spots\nSpoken in the video: the Trevi fountain");
    assert!(got.heard);
}
