//! SD3.4: the lecture reader does what the TypeScript does (tools/identity/fixtures/youtube-lecture.ts writes the
//! fixture; made-up captions, and no program is started).

mod golden;

use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::json::Value;
use kesher_core::youtube_lecture as y;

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

fn maybe(v: Option<String>) -> Value {
    v.map_or(Value::Null, Value::Str)
}

/// A host whose programs answer from the case.
struct Fake<'a> {
    answers: std::slice::Iter<'a, Value>,
    calls: Vec<Value>,
    folder: Option<PathBuf>,
}

impl<'a> Fake<'a> {
    fn new(answers: &'a Value) -> Fake<'a> {
        Fake { answers: items(answers).iter(), calls: Vec::new(), folder: None }
    }
    fn hide(&self, s: &str) -> String {
        let folder = self.folder.as_ref().map(|f| f.to_string_lossy().into_owned());
        folder.map_or_else(|| s.to_string(), |f| s.replace(&f, "<tmp>")).replace('\\', "/")
    }
}

impl y::YtHost for Fake<'_> {
    fn run(&mut self, program: &str, args: &[&str], timeout_ms: u64) -> Result<String, String> {
        if let Some(at) = args.iter().position(|a| *a == "-o") {
            self.folder = Path::new(args[at + 1]).parent().map(Path::to_path_buf);
        }
        let shown = args.iter().map(|a| Value::Str(self.hide(a))).collect();
        self.calls.push(obj(vec![("file", Value::Str(self.hide(program))), ("args", Value::Arr(shown)), ("timeout", Value::number(timeout_ms as f64))]));
        let Some(answer) = self.answers.next() else { return Err("failed".to_string()) };
        if let Some(files) = answer.get("files") {
            for file in items(files) {
                fs::write(self.folder.as_ref().unwrap().join(text(&items(file)[0])), text(&items(file)[1])).unwrap();
            }
        }
        if answer.get("fail").is_some() {
            return Err("failed".to_string());
        }
        Ok(answer.get("stdout").map_or_else(String::new, |v| text(v).to_string()))
    }
    fn download(&mut self, _: &str, _: &Path, _: &str) -> Result<(), String> {
        panic!("nothing is downloaded")
    }
    fn fetch_text(&mut self, _: &str) -> Option<String> {
        panic!("nothing is fetched")
    }
}

fn fetched(input: &Value, web: bool) -> Value {
    let mut host = Fake::new(of(input, "answers"));
    let got = if web {
        y::web_lecture_video("yt-dlp", text(of(input, "url")), of(input, "cookies").as_str(), &mut host)
    } else {
        let prefer: Vec<&str> = match of(input, "prefer") {
            Value::Arr(a) => a.iter().map(text).collect(),
            _ => Vec::new(),
        };
        y::youtube_lecture("yt-dlp", "abcdefghijk", &prefer, &mut host)
    };
    let out = match got {
        Ok(l) => {
            let media = l.media.map(|m| m.file_name().unwrap().to_string_lossy().into_owned());
            y::clean_youtube(&l.tmp);
            obj(vec![("title", Value::Str(l.title)), ("text", maybe(l.text)), ("media", maybe(media))])
        }
        Err(_) => Value::text("failed"),
    };
    let left = host.folder.as_ref().is_some_and(|f| f.exists());
    obj(vec![("calls", Value::Arr(host.calls)), ("out", out), ("left", Value::Bool(left))])
}

/// The host of one "get yt-dlp" case.
struct Getter<'a> {
    case: &'a Value,
    dir: PathBuf,
    works: std::slice::Iter<'a, Value>,
    did: Vec<String>,
}

impl Getter<'_> {
    /// The folder as "<dir>"; the download's own name is the program's, which it gets once it is checked.
    fn short(&self, s: &str) -> String {
        s.replace(&*self.dir.to_string_lossy(), "<dir>").replace('\\', "/").replace("new-yt-dlp", "yt-dlp")
    }
}

impl y::YtHost for Getter<'_> {
    fn run(&mut self, program: &str, _: &[&str], _: u64) -> Result<String, String> {
        let line = format!("run {}", self.short(program));
        self.did.push(line);
        match self.works.next() {
            Some(Value::Bool(true)) => Ok("1".to_string()),
            _ => Err("no".to_string()),
        }
    }
    fn download(&mut self, url: &str, dest: &Path, label: &str) -> Result<(), String> {
        let line = format!("download {url} {} {label}", self.short(&dest.to_string_lossy()));
        self.did.push(line);
        fs::write(dest, "made-up program").map_err(|e| e.to_string())
    }
    fn fetch_text(&mut self, url: &str) -> Option<String> {
        self.did.push(format!("fetch {url}"));
        of(self.case, "sums").as_str().map(str::to_string)
    }
    fn platform(&self) -> &'static str {
        ["linux", "darwin", "win32", "freebsd"].into_iter().find(|p| *p == text(of(self.case, "platform"))).unwrap()
    }
}

fn got_program(input: &Value, number: usize) -> Value {
    let dir = std::env::temp_dir().join(format!("kesher-ytdlp-{}-{number}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let exe = dir.join("yt-dlp").join(if text(of(input, "platform")) == "win32" { "yt-dlp.exe" } else { "yt-dlp" });
    if let Some(kept) = of(input, "kept").as_str() {
        fs::create_dir_all(exe.parent().unwrap()).unwrap();
        fs::write(&exe, kept).unwrap();
    }
    let mut host = Getter { case: input, dir: dir.clone(), works: items(of(input, "answers")).iter(), did: Vec::new() };
    let got = y::ensure_yt_dlp(&dir, &mut host);
    let out = match got {
        Ok(path) => host.short(&path),
        Err(why) => why,
    };
    let kept = fs::read_to_string(&exe).ok();
    let did = host.did.into_iter().map(Value::Str).collect();
    let _ = fs::remove_dir_all(&dir);
    obj(vec![("did", Value::Arr(did)), ("out", Value::Str(out)), ("kept", maybe(kept))])
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("youtube-lecture") {
        let input = of(&case, "in");
        let got = match text(of(&case, "fn")) {
            "id" => maybe(y::youtube_id(text(input))),
            "vtt" => Value::Str(y::vtt_text(text(input))),
            "search-parse" => Value::Arr(y::parse_video_search(text(input))),
            "lecture" => fetched(input, false),
            "web" => fetched(input, true),
            "search" => {
                let stdout = golden::cases("youtube-lecture").into_iter().find(|(_, c)| text(of(c, "fn")) == "search-parse").unwrap().1;
                let answer = Value::Arr(vec![obj(vec![("stdout", of(&stdout, "in").clone())])]);
                let mut host = Fake::new(&answer);
                let found = y::youtube_search("yt-dlp", text(&items(input)[0]), items(input)[1].as_f64().unwrap() as usize, &mut host).unwrap();
                obj(vec![("found", Value::Arr(found)), ("calls", Value::Arr(host.calls))])
            }
            "get" => got_program(input, checked),
            other => panic!("unknown case {other}"),
        };
        let mut want = of(&case, "out").clone();
        // Stricter here than the TypeScript: a download that does not start is not kept under the program's name.
        let unstarted = want.get("out").and_then(Value::as_str) == Some("yt-dlp did not start after downloading.");
        if let (true, Value::Obj(members)) = (unstarted, &mut want) {
            members.iter_mut().filter(|m| m.0 == "kept").for_each(|m| m.1 = Value::Null);
        }
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 70, "{checked}");
}

#[test]
fn only_its_own_folders_are_removed_and_no_option_is_taken_for_an_address() {
    let other = std::env::temp_dir().join(format!("kesher-other-{}", std::process::id()));
    fs::create_dir_all(&other).unwrap();
    y::clean_youtube(&other);
    assert!(other.exists());
    fs::remove_dir_all(&other).unwrap();
    let answers = Value::Arr(Vec::new());
    let mut host = Fake::new(&answers);
    assert!(y::web_lecture_video("yt-dlp", "--exec=x", None, &mut host).is_err());
    assert!(host.calls.is_empty());
}
