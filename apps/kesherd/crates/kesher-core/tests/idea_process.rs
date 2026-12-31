//! Replays what the TypeScript `Ideas` did with a fake model and speech (`fixtures/idea-process.gen.mjs`). The text
//! helpers answer from the recorded calls, and their arguments are compared too.

use kesher_core::idea_process::{ChatHit, IdeaWorld, Job, Processor, Redo, Start};
use kesher_core::idea_store::{IdeaHost, IdeaStore, Recordings};
use kesher_core::ideas_audio::{AudioMode, AudioPolicy};
use kesher_core::json::Value;
use kesher_core::owned_file::{Answer, OwnedHost};
use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashSet, VecDeque};

fn items(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(items)) => items.clone(),
        _ => Vec::new(),
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn some<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.get(key).filter(|v| **v != Value::Null)
}

fn strings(v: &[Value]) -> Vec<String> {
    v.iter().filter_map(Value::as_str).map(String::from).collect()
}

fn opt(v: Option<&str>) -> Value {
    v.map_or(Value::Null, Value::text)
}

struct World<'c> {
    case: &'c Value,
    clock: &'c Cell<u64>,
    ids: Cell<u32>,
    answers: RefCell<VecDeque<Value>>,
    helpers: RefCell<VecDeque<Value>>,
    asks: RefCell<Vec<Value>>,
    heard: RefCell<Vec<Value>>,
    searches: RefCell<Vec<Value>>,
    marks: RefCell<Vec<Value>>,
}

impl World<'_> {
    /// The next recorded helper call: its name and arguments must be these.
    fn helper(&self, name: &str, args: Vec<Value>) -> Value {
        let call = items(Some(&self.helpers.borrow_mut().pop_front().unwrap_or_else(|| panic!("no more calls: {name}"))));
        assert_eq!(call[0].as_str(), Some(name), "{}", text(self.case, "name"));
        let recorded = call[1].as_str().and_then(Value::parse).unwrap();
        assert_eq!(recorded.write(), Value::Arr(args).write(), "{}: {name}", text(self.case, "name"));
        self.ids.set(self.ids.get() + call[3].as_f64().unwrap() as u32);
        call[2].as_str().and_then(Value::parse).unwrap()
    }
}

impl IdeaWorld for World<'_> {
    fn ask(&self, system: &str, user: &str, on_text: Option<&mut dyn FnMut(&str)>, strong: bool) -> Result<String, String> {
        self.asks.borrow_mut().push(Value::Arr(vec![Value::text(system), Value::text(user), Value::Bool(on_text.is_some()), Value::Bool(strong)]));
        self.clock.set(self.clock.get() + 1000);
        let answer = self.answers.borrow_mut().pop_front().unwrap_or_else(|| Value::text(""));
        if let Some(error) = answer.get("error").and_then(Value::as_str) {
            return Err(error.into());
        }
        let answer = answer.as_str().unwrap().to_string();
        if let Some(on_text) = on_text {
            let chars: Vec<char> = answer.chars().collect();
            for chunk in chars.chunks(chars.len().div_ceil(3).max(1)) {
                on_text(&chunk.iter().collect::<String>());
            }
        }
        Ok(answer)
    }
    fn transcribe(&self, _: &str, lang: Option<&str>, language: Option<&str>) -> Result<(String, Option<String>), String> {
        self.heard.borrow_mut().push(Value::Arr(vec![opt(lang), opt(language)]));
        self.clock.set(self.clock.get() + 20_000);
        let heard = self.case.get("heard").unwrap();
        if let Some(error) = heard.get("error").and_then(Value::as_str) {
            return Err(error.into());
        }
        Ok(match heard.as_str() {
            Some(words) => (words.into(), None),
            None => (text(heard, "text").into(), heard.get("language").and_then(Value::as_str).map(String::from)),
        })
    }
    fn delete_upload(&self, _: &str) {}
    fn adopt(&self, _: &str, _: &str) -> Result<String, String> {
        Ok("/data/kept.m4a".into())
    }
    fn projects(&self) -> Vec<String> {
        strings(&items(self.case.get("projects")))
    }
    fn search(&self, query: &str) -> Vec<ChatHit> {
        self.searches.borrow_mut().push(Value::text(query));
        items(self.case.get("hits"))
            .iter()
            .map(|h| ChatHit { id: text(h, "id").into(), title: text(h, "title").into(), snippet: text(h, "snippet").into(), score: h.get("score").and_then(Value::as_f64).unwrap() })
            .collect()
    }
    fn new_id(&self) -> String {
        self.ids.set(self.ids.get() + 1);
        format!("id-{}", self.ids.get())
    }
    fn progress(&self, _: &str, progress: &Value) {
        self.marks.borrow_mut().push(Value::Str(progress.write()));
    }
    fn trim_loops(&self, t: &str) -> String {
        self.helper("trimLoops", vec![Value::text(t)]).as_str().unwrap().into()
    }
    fn looks_like_garbage(&self, t: &str) -> bool {
        self.helper("looksLikeGarbage", vec![Value::text(t)]) == Value::Bool(true)
    }
    fn split_transcript(&self, t: &str, max: usize) -> Vec<String> {
        strings(&items(Some(&self.helper("splitTranscript", vec![Value::text(t), Value::number(max as f64)]))))
    }
    fn peek_ideas(&self, written: &str) -> Value {
        self.helper("peekIdeas", vec![Value::text(written)])
    }
    fn json_in(&self, answer: &str) -> Value {
        self.helper("jsonIn", vec![Value::text(answer)])
    }
    fn clean_ideas(&self, raw: Option<&Value>, projects: &[String], transcript: &str) -> Vec<Value> {
        // A missing value is written as null by `JSON.stringify` of the arguments.
        let projects = Value::Arr(projects.iter().map(Value::text).collect());
        let args = vec![raw.cloned().unwrap_or(Value::Null), projects, Value::text(transcript)];
        items(Some(&self.helper("cleanIdeas", args)))
    }
    fn fallback_directions(&self, transcript: &str) -> (String, Vec<Value>) {
        let out = self.helper("fallbackDirections", vec![Value::text(transcript)]);
        (text(&out, "summary").into(), items(out.get("ideas")))
    }
    fn idea_query(&self, idea: &Value) -> String {
        self.helper("ideaQuery", vec![idea.clone()]).as_str().unwrap().into()
    }
}

struct Disk<'c> {
    files: RefCell<BTreeMap<String, String>>,
    writes: RefCell<Vec<Value>>,
    clock: &'c Cell<u64>,
}

impl OwnedHost for Disk<'_> {
    fn ask(&self, _: &str, _: &str, _: Option<&str>, _: &str) -> Result<Option<Answer>, String> {
        Ok(None)
    }
    fn read_file(&self, file: &str) -> Result<Option<String>, String> {
        Ok(self.files.borrow().get(&file.replace('\\', "/")).cloned())
    }
    fn make_dir(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn lock(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn unlock(&self, _: &str) {}
    fn write_durable(&self, file: &str, text: &str, _: Option<u32>) -> Result<(), String> {
        self.writes.borrow_mut().push(Value::text(text));
        self.files.borrow_mut().insert(file.replace('\\', "/"), text.into());
        Ok(())
    }
    fn remove_file(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn copy_file(&self, _: &str, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn now_ms(&self) -> u64 {
        self.clock.get()
    }
}

impl IdeaHost for Disk<'_> {
    fn names(&self, _: &str) -> Result<Vec<String>, String> {
        Ok(Vec::new())
    }
}

struct Kept;

impl Recordings for Kept {
    fn find(&mut self, _: &str) -> Option<(f64, f64)> {
        Some((3.0, 1_899_999_000_000.0))
    }
    fn remove(&mut self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn cleanup(&mut self, _: &AudioPolicy, _: &HashSet<String>) -> Result<(), String> {
        Ok(())
    }
}

fn policy() -> AudioPolicy {
    AudioPolicy { mode: AudioMode::Days, days: 7.0, cap_bytes: 1000.0 }
}

#[test]
fn matches_the_typescript() {
    let fixture = Value::parse(include_str!("fixtures/idea-process.json")).unwrap();
    for case in items(fixture.get("cases")) {
        let name = text(&case, "name");
        let clock = Cell::new(1_900_000_000_000);
        let world = World {
            case: &case,
            clock: &clock,
            ids: Cell::new(0),
            answers: RefCell::new(items(case.get("answers")).into()),
            helpers: RefCell::new(items(case.get("helpers")).into()),
            asks: RefCell::default(),
            heard: RefCell::default(),
            searches: RefCell::default(),
            marks: RefCell::default(),
        };
        let disk = Disk { files: RefCell::default(), writes: RefCell::default(), clock: &clock };
        if let Some(session) = some(&case, "session").and_then(Value::as_str) {
            disk.files.borrow_mut().insert(format!("/data/ideas/{}.json", text(&case, "id")), session.into());
        }
        let mut kept = Kept;
        let audio = case.get("audio") == Some(&Value::Bool(true));
        let mut store = IdeaStore {
            dir: "/data/ideas".into(),
            host: &disk,
            audio: audio.then_some(&mut kept as &mut dyn Recordings),
            policy: audio.then_some(&policy as &dyn Fn() -> AudioPolicy),
            live: Vec::new(),
        };
        let mut speed = 0.25;
        let mut run = Processor { store: &mut store, world: &world, speed: &mut speed };
        let level = case.get("level").and_then(Value::as_f64).unwrap() as u32;
        let done = match text(&case, "op") {
            "start" => {
                let p = case.get("start").unwrap();
                let start = Start {
                    file: (p.get("file") == Some(&Value::Bool(true))).then_some("/data/up.m4a"),
                    text: p.get("text").and_then(Value::as_str),
                    seconds: p.get("seconds").and_then(Value::as_f64).unwrap_or(0.0),
                    lang: p.get("lang").and_then(Value::as_str),
                    incognito: p.get("incognito") == Some(&Value::Bool(true)),
                };
                let (s, job) = run.start(&start).unwrap();
                assert_eq!(s.write(), text(&case, "started"), "{name}");
                let want = case.get("job").unwrap();
                let want = Job { file: want.get("file").and_then(Value::as_str).map(String::from), keep_audio: want.get("keepAudio") == Some(&Value::Bool(true)) };
                assert_eq!(job, want, "{name}");
                run.process("id-1", &job, 1, start.lang, None)
            }
            "process" => {
                let redo = some(&case, "redo").map(|r| Redo {
                    language: text(r, "language").into(),
                    snapshot: r.get("snapshot").unwrap().clone(),
                    keep: items(r.get("keep")),
                });
                let job = Job { file: redo.as_ref().map(|_| "/data/kept.m4a".into()), keep_audio: redo.is_some() };
                run.process(text(&case, "id"), &job, level, None, redo.as_ref())
            }
            _ => {
                let lines = strings(&items(case.get("lines")));
                run.split(text(&case, "id"), text(&case, "ideaId"), &lines.iter().map(String::as_str).collect::<Vec<_>>())
            }
        };
        match done {
            Ok(s) => assert_eq!(Some(s.write().as_str()), case.get("result").and_then(Value::as_str), "{name}"),
            Err(failure) => {
                let want = some(&case, "error").unwrap_or_else(|| panic!("{name}: {failure:?}"));
                assert_eq!(failure.message, text(want, "message"), "{name}");
                assert_eq!(&failure.status.map_or(Value::Null, |s| Value::number(s.into())), want.get("status").unwrap(), "{name}");
            }
        }
        for (key, got) in [("asks", &world.asks), ("heardAs", &world.heard), ("searches", &world.searches), ("marks", &world.marks), ("writes", &disk.writes)] {
            assert_eq!(Value::Arr(got.borrow().clone()).write(), case.get(key).unwrap().write(), "{name}: {key}");
        }
        assert!(world.helpers.borrow().is_empty(), "{name}: helper calls left");
    }
}
