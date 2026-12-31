//! The ffmpeg module gives what packages/core's ffmpeg.ts, meeting-recording.ts, meeting-speakers.ts
//! and ocr.ts give (packages/core/src/ffmpeg.identity.test.ts writes the fixture).

mod golden;

use std::path::{Path, PathBuf};

use kesher_core::ffmpeg::*;
use kesher_core::json::Value;

fn num(value: &Value) -> f64 {
    value.as_f64().unwrap_or(0.0)
}

fn text(value: &Value) -> String {
    value.as_str().unwrap_or("").to_string()
}

fn opt_text(value: &Value) -> Option<String> {
    value.as_str().map(str::to_string)
}

fn arr(value: &Value) -> Vec<Value> {
    match value {
        Value::Arr(items) => items.clone(),
        _ => Vec::new(),
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn segments(value: &Value) -> Vec<Segment> {
    arr(value)
        .into_iter()
        .map(|item| Segment {
            t: num(item.get("t").unwrap_or(&Value::Null)),
            text: text(item.get("text").unwrap_or(&Value::Null)),
            who: text(item.get("who").unwrap_or(&Value::Null)),
            speaker: item.get("speaker").and_then(Value::as_f64).map(|n| n as i64),
            parts: arr(item.get("parts").unwrap_or(&Value::Null))
                .into_iter()
                .map(|part| Part {
                    start: num(part.get("start").unwrap_or(&Value::Null)),
                    end: num(part.get("end").unwrap_or(&Value::Null)),
                    text: text(part.get("text").unwrap_or(&Value::Null)),
                })
                .collect(),
        })
        .collect()
}

fn segment_value(segment: &Segment) -> Value {
    let mut members: Vec<(&str, Value)> = vec![
        ("t", Value::number(segment.t)),
        ("text", Value::text(segment.text.clone())),
        ("who", Value::text(segment.who.clone())),
    ];
    if let Some(speaker) = segment.speaker {
        members.push(("speaker", Value::number(speaker as f64)));
    }
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn pieces(value: &Value) -> Vec<CallPiece> {
    arr(value)
        .into_iter()
        .map(|item| CallPiece {
            t: num(item.get("t").unwrap_or(&Value::Null)),
            offset: num(item.get("offset").unwrap_or(&Value::Null)),
            duration: num(item.get("duration").unwrap_or(&Value::Null)),
        })
        .collect()
}

fn turns(value: &Value) -> Vec<SpeakerTurn> {
    arr(value)
        .into_iter()
        .map(|item| SpeakerTurn {
            start: num(item.get("start").unwrap_or(&Value::Null)),
            end: num(item.get("end").unwrap_or(&Value::Null)),
            speaker: num(item.get("speaker").unwrap_or(&Value::Null)) as i64,
        })
        .collect()
}

fn answer(name: &str, input: &Value) -> Value {
    match name {
        "buildFor" => {
            let platform = text(input.get("platform").unwrap_or(&Value::Null));
            let arch = text(input.get("arch").unwrap_or(&Value::Null));
            match build_for(&platform, &arch) {
                Some(build) => Value::text(build),
                None => Value::Null,
            }
        }
        "buildUrl" => Value::text(build_url(&text(input.get("build").unwrap_or(&Value::Null)))),
        "exeName" => Value::text(exe_name(&text(input.get("platform").unwrap_or(&Value::Null)))),
        "ffmpegInstalled" => {
            let host = FakeHost {
                on_path: matches!(input.get("onPath"), Some(Value::Bool(true))),
                home_file: matches!(input.get("homeFile"), Some(Value::Bool(true))),
                home_works: matches!(input.get("homeWorks"), Some(Value::Bool(true))),
                platform: "win32".to_string(),
                arch: "x64".to_string(),
            };
            Value::Bool(ffmpeg_installed(&host, Path::new("engines")))
        }
        "findFfmpeg" => {
            let host = FakeHost {
                on_path: matches!(input.get("onPath"), Some(Value::Bool(true))),
                home_file: matches!(input.get("homeFile"), Some(Value::Bool(true))),
                home_works: matches!(input.get("homeWorks"), Some(Value::Bool(true))),
                platform: "win32".to_string(),
                arch: "x64".to_string(),
            };
            match find_ffmpeg(&host, Path::new("engines")) {
                Some(path) => Value::text(path),
                None => Value::Null,
            }
        }
        "ensureFfmpeg" => {
            let host = FakeHost {
                on_path: matches!(input.get("onPath"), Some(Value::Bool(true))),
                home_file: matches!(input.get("homeFile"), Some(Value::Bool(true))),
                home_works: matches!(input.get("homeWorks"), Some(Value::Bool(true))),
                platform: input.get("platform").and_then(Value::as_str).unwrap_or("win32").to_string(),
                arch: input.get("arch").and_then(Value::as_str).unwrap_or("x64").to_string(),
            };
            match ensure_ffmpeg(&host, Path::new("engines")) {
                Ok(path) => Value::text(path),
                Err(why) => Value::text(why),
            }
        }
        "recordingDir" => Value::text(
            recording_dir(Path::new(&text(input.get("journalDir").unwrap_or(&Value::Null))), &text(input.get("id").unwrap_or(&Value::Null)))
                .to_string_lossy()
                .replace('\\', "/"),
        ),
        "pieceName" => Value::text(piece_name(
            num(input.get("t").unwrap_or(&Value::Null)),
            input.get("who").and_then(Value::as_str),
        )),
        "callPieceName" => Value::text(call_piece_name(num(input.get("t").unwrap_or(&Value::Null)))),
        "encodeWav" => {
            let samples: Vec<f32> = arr(input.get("samples").unwrap_or(&Value::Null))
                .into_iter()
                .map(|value| num(&value) as f32)
                .collect();
            let rate = num(input.get("rate").unwrap_or(&Value::Null)) as u32;
            Value::Arr(encode_wav(&samples, rate).into_iter().map(|byte| Value::number(byte as f64)).collect())
        }
        "wavSamples" => {
            let bytes: Vec<u8> = arr(input.get("bytes").unwrap_or(&Value::Null))
                .into_iter()
                .map(|value| num(&value) as u8)
                .collect();
            Value::Arr(wav_samples(&bytes).into_iter().map(|sample| Value::number(sample as f64)).collect())
        }
        "recordingResponse" => {
            let size = input.get("size").and_then(Value::as_f64).map(|n| n as u64);
            let range = input.get("range").and_then(Value::as_str);
            match recording_response(size, range) {
                Some(response) => obj(vec![
                    ("status", Value::number(response.status as f64)),
                    (
                        "headers",
                        Value::Obj(response.headers.into_iter().map(|(key, value)| (key.to_string(), Value::text(value))).collect()),
                    ),
                ]),
                None => Value::Null,
            }
        }
        "pruneRecordings" => {
            let fs = FakeFs::default();
            for entry in arr(input.get("entries").unwrap_or(&Value::Null)) {
                let id = text(entry.get("id").unwrap_or(&Value::Null));
                let mtime = num(entry.get("mtime").unwrap_or(&Value::Null));
                fs.files.borrow_mut().push((format!("journal/recordings/{id}/recording.wav"), mtime));
                fs.dirs.borrow_mut().push((format!("journal/recordings/{id}"), mtime));
            }
            let gone = prune_recordings(&fs, Path::new("journal"), num(input.get("keepDays").unwrap_or(&Value::Null)), num(input.get("now").unwrap_or(&Value::Null)));
            Value::Arr(gone.into_iter().map(Value::text).collect())
        }
        "buildRecording" => {
            let fs = MemFs::default();
            for piece in arr(input.get("pieces").unwrap_or(&Value::Null)) {
                let samples: Vec<f32> = arr(piece.get("samples").unwrap_or(&Value::Null)).iter().map(|v| num(v) as f32).collect();
                keep_recording_piece(&fs, Path::new("m"), num(piece.get("t").unwrap_or(&Value::Null)), piece.get("who").and_then(Value::as_str), &encode_wav(&samples, RATE));
            }
            match build_recording(&fs, Path::new("m")) {
                Some(info) => {
                    let wav = fs.read_file(Path::new("m/recording.wav")).expect("recording");
                    obj(vec![
                        ("info", obj(vec![("start", Value::number(info.start)), ("seconds", Value::number(info.seconds))])),
                        ("wav", Value::Arr(wav.into_iter().map(|byte| Value::number(byte as f64)).collect())),
                    ])
                }
                None => Value::Null,
            }
        }
        "separateSpeakers" => {
            let fs = MemFs::default();
            for piece in arr(input.get("pieces").unwrap_or(&Value::Null)) {
                let silence = vec![0.0f32; (num(piece.get("seconds").unwrap_or(&Value::Null)) as usize) * RATE as usize];
                keep_call_piece(&fs, Path::new("call"), num(piece.get("t").unwrap_or(&Value::Null)), &encode_wav(&silence, RATE));
            }
            let engine = FakeEngine(turns(input.get("turns").unwrap_or(&Value::Null)));
            match separate_speakers(&fs, &engine, Path::new("call"), &segments(input.get("segments").unwrap_or(&Value::Null))) {
                Some(found) => Value::Arr(found.iter().map(segment_value).collect()),
                None => Value::Null,
            }
        }
        "assignSpeakers" => {
            let segments = segments(input.get("segments").unwrap_or(&Value::Null));
            let pieces = pieces(input.get("pieces").unwrap_or(&Value::Null));
            let turns = turns(input.get("turns").unwrap_or(&Value::Null));
            Value::Arr(assign_speakers(&segments, &pieces, &turns).iter().map(segment_value).collect())
        }
        "parseOcr" => match parse_ocr(&text(input.get("out").unwrap_or(&Value::Null))) {
            Some(lines) => Value::Arr(
                lines
                    .into_iter()
                    .map(|line| {
                        obj(vec![
                            ("t", Value::text(line.t)),
                            ("x", Value::number(line.x)),
                            ("y", Value::number(line.y)),
                            ("w", Value::number(line.w)),
                            ("h", Value::number(line.h)),
                        ])
                    })
                    .collect(),
            ),
            None => Value::Null,
        },
        "ocrScript" => Value::text(ocr_script(matches!(input.get("he"), Some(Value::Bool(true))))),
        "windowsOcr" => {
            let host = FakeOcr {
                windows: matches!(input.get("windows"), Some(Value::Bool(true))),
                out: text(input.get("out").unwrap_or(&Value::Null)),
                error: opt_text(input.get("error").unwrap_or(&Value::Null)),
            };
            let (lines, why) = windows_ocr(&host, &[], matches!(input.get("he"), Some(Value::Bool(true))));
            let mut members: Vec<(&str, Value)> = Vec::new();
            if let Some(lines) = lines {
                members.push((
                    "lines",
                    Value::Arr(
                        lines
                            .into_iter()
                            .map(|line| {
                                obj(vec![
                                    ("t", Value::text(line.t)),
                                    ("x", Value::number(line.x)),
                                    ("y", Value::number(line.y)),
                                    ("w", Value::number(line.w)),
                                    ("h", Value::number(line.h)),
                                ])
                            })
                            .collect(),
                    ),
                ));
            }
            members.push(("why", Value::text(why)));
            Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
        }
        "ocrText" => {
            let host = FakeOcr {
                windows: matches!(input.get("windows"), Some(Value::Bool(true))),
                out: text(input.get("out").unwrap_or(&Value::Null)),
                error: opt_text(input.get("error").unwrap_or(&Value::Null)),
            };
            let (text, why) = ocr_text(&host, &[], matches!(input.get("he"), Some(Value::Bool(true))));
            let mut members: Vec<(&str, Value)> = Vec::new();
            if let Some(text) = text {
                members.push(("text", Value::text(text)));
            }
            members.push(("why", Value::text(why)));
            Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
        }
        other => panic!("unknown function {other}"),
    }
}

struct FakeHost {
    on_path: bool,
    home_file: bool,
    home_works: bool,
    platform: String,
    arch: String,
}

impl FfmpegHost for FakeHost {
    fn platform(&self) -> &str {
        &self.platform
    }
    fn arch(&self) -> &str {
        &self.arch
    }
    fn works(&self, cmd: &str) -> bool {
        if cmd == "ffmpeg" {
            self.on_path
        } else {
            self.home_works
        }
    }
    fn exists(&self, _path: &Path) -> bool {
        self.home_file
    }
    fn find_exe(&self, _dir: &Path, _name: &str) -> Option<PathBuf> {
        self.home_file.then(|| PathBuf::from("engines/ffmpeg/ffmpeg.exe"))
    }
    fn download(&self, _url: &str, _dest: &Path, _label: &str) -> Result<(), String> {
        Ok(())
    }
    fn extract(&self, _archive: &Path, _dest: &Path) -> Result<(), String> {
        Ok(())
    }
    fn chmod_755(&self, _path: &Path) {}
    fn remove_dir_all(&self, _path: &Path) {}
    fn mkdir_all(&self, _path: &Path) {}
    fn remove_file(&self, _path: &Path) {}
}

#[derive(Default)]
struct FakeFs {
    files: std::cell::RefCell<Vec<(String, f64)>>,
    dirs: std::cell::RefCell<Vec<(String, f64)>>,
}

impl Fs for FakeFs {
    fn read_dir(&self, dir: &Path) -> Vec<String> {
        let prefix = format!("{}/", dir.to_string_lossy().replace('\\', "/"));
        let mut names: Vec<String> = self
            .files
            .borrow()
            .iter()
            .chain(self.dirs.borrow().iter())
            .filter_map(|(key, _)| key.strip_prefix(&prefix).and_then(|rest| rest.split('/').next()).map(str::to_string))
            .collect();
        names.dedup();
        names
    }
    fn read_file(&self, _path: &Path) -> Option<Vec<u8>> {
        None
    }
    fn write_file(&self, _path: &Path, _data: &[u8]) {}
    fn mkdir_all(&self, _path: &Path) {}
    fn remove_dir_all(&self, path: &Path) {
        let key = path.to_string_lossy().replace('\\', "/");
        self.files.borrow_mut().retain(|(k, _)| !k.starts_with(&format!("{key}/")));
        self.dirs.borrow_mut().retain(|(k, _)| k != &key);
    }
    fn stat_mtime_ms(&self, path: &Path) -> Option<f64> {
        let key = path.to_string_lossy().replace('\\', "/");
        self.files.borrow().iter().chain(self.dirs.borrow().iter()).find(|(k, _)| *k == key).map(|(_, mtime)| *mtime)
    }
}

/// Files in memory, by their `/` paths.
#[derive(Default)]
struct MemFs(std::cell::RefCell<std::collections::BTreeMap<String, Vec<u8>>>);

fn key(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

impl Fs for MemFs {
    fn read_dir(&self, dir: &Path) -> Vec<String> {
        let prefix = format!("{}/", key(dir));
        self.0.borrow().keys().filter_map(|k| k.strip_prefix(&prefix).filter(|rest| !rest.contains('/')).map(str::to_string)).collect()
    }
    fn read_file(&self, path: &Path) -> Option<Vec<u8>> {
        self.0.borrow().get(&key(path)).cloned()
    }
    fn write_file(&self, path: &Path, data: &[u8]) {
        self.0.borrow_mut().insert(key(path), data.to_vec());
    }
    fn mkdir_all(&self, _path: &Path) {}
    fn remove_dir_all(&self, path: &Path) {
        let prefix = format!("{}/", key(path));
        self.0.borrow_mut().retain(|k, _| !k.starts_with(&prefix));
    }
    fn stat_mtime_ms(&self, _path: &Path) -> Option<f64> {
        None
    }
}

struct FakeEngine(Vec<SpeakerTurn>);

impl SpeakerEngine for FakeEngine {
    fn diarize(&self, _samples: &[f32]) -> Vec<SpeakerTurn> {
        self.0.clone()
    }
}

struct FakeOcr {
    windows: bool,
    out: String,
    error: Option<String>,
}

impl OcrHost for FakeOcr {
    fn is_windows(&self) -> bool {
        self.windows
    }
    fn run_powershell(&self, _script: &str, _file: &Path) -> Result<String, String> {
        match &self.error {
            Some(error) => Err(error.clone()),
            None => Ok(self.out.clone()),
        }
    }
}

#[test]
fn ffmpeg_gives_what_the_typescript_gives() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("ffmpeg") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        let expected = case.get("out").cloned().unwrap_or(Value::Null);
        if got != expected {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}
