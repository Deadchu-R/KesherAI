//! speakers.rs against what the TypeScript does (packages/core/src/speakers.identity.test.ts).
//! The fake host records every call, so the test checks the decisions and texts, not the disk.

mod golden;

use std::cell::RefCell;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use kesher_core::json::Value;
use kesher_core::speakers::{meeting_audio_dir, Files, Host, Speakers, SpeakerTurn, Status};

#[derive(Default)]
struct Fake {
    files: BTreeSet<PathBuf>,
    enqueued: Vec<(String, PathBuf, String)>,
    extracted: Vec<(PathBuf, PathBuf)>,
    removed: Vec<PathBuf>,
    renamed: Vec<(PathBuf, PathBuf)>,
    mkdirs: Vec<PathBuf>,
    ids: usize,
    diarize_calls: Vec<usize>,
    platform: String,
    arch: String,
}

impl Fake {
    fn new() -> Self {
        Self { platform: "linux".to_string(), arch: "x64".to_string(), ..Default::default() }
    }

    fn seed(&mut self, dir: &Path, which: &[&str]) {
        let pkg = format!("sherpa-onnx-{}-{}", if self.platform == "win32" { "win" } else { self.platform.as_str() }, self.arch);
        let files: Vec<(&str, PathBuf)> = vec![
            ("addon", dir.join("node_modules").join("sherpa-onnx-node").join("sherpa-onnx.js")),
            ("native", dir.join("node_modules").join(pkg).join("sherpa-onnx.node")),
            ("segmentation", dir.join("models").join("segmentation.onnx")),
            ("embedding", dir.join("models").join("embedding.onnx")),
        ];
        for name in which {
            if let Some((_, path)) = files.iter().find(|(n, _)| n == name) {
                self.files.insert(path.clone());
                if *name == "addon" {
                    self.files.insert(path.parent().unwrap().join("package.json"));
                }
            }
        }
    }
}

struct FakeHost(Rc<RefCell<Fake>>);

impl Host for FakeHost {
    fn exists(&self, path: &Path) -> bool {
        self.0.borrow().files.contains(path)
    }
    fn mkdir_all(&self, path: &Path) -> Result<(), String> {
        self.0.borrow_mut().mkdirs.push(path.to_path_buf());
        Ok(())
    }
    fn remove(&self, path: &Path) -> Result<(), String> {
        let mut fake = self.0.borrow_mut();
        fake.removed.push(path.to_path_buf());
        fake.files.remove(path);
        Ok(())
    }
    fn rename(&self, from: &Path, to: &Path) -> Result<(), String> {
        let mut fake = self.0.borrow_mut();
        fake.renamed.push((from.to_path_buf(), to.to_path_buf()));
        if fake.files.remove(from) {
            fake.files.insert(to.to_path_buf());
        }
        Ok(())
    }
    fn first_entry(&self, _dir: &Path) -> Result<Option<String>, String> {
        Ok(Some("sherpa-onnx-pyannote-segmentation-3-0".to_string()))
    }
    fn enqueue(&self, url: &str, dest: &Path, label: &str) -> String {
        let mut fake = self.0.borrow_mut();
        fake.enqueued.push((url.to_string(), dest.to_path_buf(), label.to_string()));
        format!("job-{}", fake.enqueued.len())
    }
    fn wait(&self, _id: &str) -> Result<(), String> {
        Ok(())
    }
    fn extract(&self, archive: &Path, dest: &Path) -> Result<(), String> {
        self.0.borrow_mut().extracted.push((archive.to_path_buf(), dest.to_path_buf()));
        Ok(())
    }
    fn new_id(&self) -> String {
        let mut fake = self.0.borrow_mut();
        fake.ids += 1;
        format!("id-{}", fake.ids)
    }
    fn platform(&self) -> String {
        self.0.borrow().platform.clone()
    }
    fn arch(&self) -> String {
        self.0.borrow().arch.clone()
    }
    fn diarize(&self, _samples: &[f32], _files: &Files, threads: usize) -> Result<Vec<SpeakerTurn>, String> {
        self.0.borrow_mut().diarize_calls.push(threads);
        Ok(vec![SpeakerTurn { start: 0.0, end: 1.5, speaker: 0 }])
    }
}

fn status_value(s: &Status) -> Value {
    Value::Obj(vec![
        ("ready".into(), Value::Bool(s.ready)),
        ("busy".into(), Value::Bool(s.busy)),
        ("sizeMb".into(), Value::Num(s.size_mb.to_string())),
    ])
}

fn input_str(input: &[(String, Value)], key: &str) -> String {
    input.iter().find(|(k, _)| k == key).and_then(|(_, v)| v.as_str()).unwrap_or("").to_string()
}

fn input_files(input: &[(String, Value)]) -> Vec<String> {
    match input.iter().find(|(k, _)| k == "files").map(|(_, v)| v) {
        Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

#[test]
fn speakers() {
    for (line, value) in golden::cases("speakers") {
        let input: Vec<(String, Value)> = match value.get("in") {
            Some(Value::Obj(members)) => members.clone(),
            _ => panic!("no in in {line}"),
        };
        let out = value.get("out").cloned().unwrap_or(Value::Null);
        let fn_name = value.get("fn").and_then(Value::as_str).unwrap_or("").to_string();
        let dir = PathBuf::from("/data/speakers");
        let host = Rc::new(RefCell::new(Fake::new()));
        let mut speakers = Speakers::new(dir.clone(), Box::new(FakeHost(host.clone())));
        let got = match fn_name.as_str() {
            "meetingAudioDir" => Value::text(meeting_audio_dir(&input_str(&input, "journalDir"), &input_str(&input, "id"))),
            "status" => {
                host.borrow_mut().seed(&dir, &input_files(&input).iter().map(String::as_str).collect::<Vec<_>>());
                status_value(&speakers.status())
            }
            "addonReady" => {
                host.borrow_mut().seed(&dir, &input_files(&input).iter().map(String::as_str).collect::<Vec<_>>());
                Value::Bool(speakers.addon_ready())
            }
            "addonPath" => Value::text(speakers.addon_path().to_string_lossy().into_owned()),
            "diarizeNotReady" => {
                let err = speakers.diarize(&[0.0; 16000]).unwrap_err();
                Value::Obj(vec![("error".into(), Value::text(err))])
            }
            "prepareReady" => {
                host.borrow_mut().seed(&dir, &input_files(&input).iter().map(String::as_str).collect::<Vec<_>>());
                speakers.prepare().unwrap();
                Value::Obj(vec![("enqueued".into(), Value::Num(host.borrow().enqueued.len().to_string()))])
            }
            other => panic!("unknown case {other}"),
        };
        // Recorded with `/`: each side joins with its platform's separator.
        let got = match got {
            Value::Str(text) => Value::text(text.replace('\\', "/")),
            other => other,
        };
        assert_eq!(&got, &out, "{line}");
    }
}
