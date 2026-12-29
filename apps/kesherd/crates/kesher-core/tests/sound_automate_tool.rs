use kesher_base::json::Value;
use kesher_core::sound_automate_tool::*;
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::ops::Range;
use std::path::{Component, Path, PathBuf};

fn object(members: &[(&str, Value)]) -> Value {
    Value::Obj(members.iter().map(|(key, value)| ((*key).into(), value.clone())).collect())
}

fn get<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap()
}

fn array(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else { panic!("expected array: {value:?}") };
    items
}

fn number(n: usize) -> Value {
    Value::number(n as f64)
}

fn bytes(values: &Value) -> Vec<u8> {
    array(values).iter().map(|item| item.as_f64().unwrap() as u8).collect()
}

fn byte_values(values: Vec<u8>) -> Value {
    Value::Arr(values.into_iter().map(|byte| number(byte.into())).collect())
}

fn input_pcm(value: &Value) -> Pcm {
    Pcm {
        rate: get(value, "rate").as_f64().unwrap() as u32,
        channels: array(get(value, "channels")).iter().map(|channel| {
            array(channel).iter().map(|sample| sample.as_f64().unwrap() as f32).collect()
        }).collect(),
    }
}

fn samples(channels: &[Vec<f32>]) -> Value {
    Value::Arr(channels.iter().map(|channel| {
        Value::Arr(channel.iter().map(|sample| Value::number(f64::from(*sample))).collect())
    }).collect())
}

fn pcm_value(pcm: &Pcm) -> Value {
    object(&[("rate", Value::number(pcm.rate.into())), ("channels", samples(&pcm.channels))])
}

fn error_value(error: String) -> Value {
    object(&[("error", Value::text(error))])
}

#[derive(Default)]
struct Calls(RefCell<Vec<Value>>);

impl Calls {
    fn push(&self, values: Vec<Value>) {
        self.0.borrow_mut().push(Value::Arr(values));
    }

    fn value(&self) -> Value {
        Value::Arr(self.0.borrow().clone())
    }
}

struct FakeApi<'a>(&'a Calls);

impl AutomateApi for FakeApi<'_> {
    fn points_from_user(&self, list: Option<&Value>, kind: &str, rate: u32, len: usize) -> Vec<Value> {
        self.0.push(vec![
            Value::text("points"), list.unwrap_or(&Value::Null).clone(), Value::text(kind),
            Value::number(rate.into()), number(len),
        ]);
        let Some(Value::Arr(points)) = list else { return Vec::new() };
        points.iter().filter(|point| {
            ["t", "v"].iter().all(|key| point.get(key).and_then(Value::as_f64).is_some())
        }).cloned().collect()
    }

    fn mix(&self, base: Vec<Vec<f32>>, track: AutomationTrack<'_>) -> Vec<Vec<f32>> {
        let auto = [("vol", track.vol), ("pan", track.pan)].into_iter().filter_map(|(key, points)| {
            points.map(|points| (key.into(), Value::Arr(points.to_vec())))
        }).collect();
        self.0.push(vec![Value::text("mix"), samples(&base), object(&[
            ("samples", samples(track.samples)), ("at", number(track.at)), ("auto", Value::Obj(auto)),
        ])]);
        let mut mixed = track.samples.to_vec();
        for channel in &mut mixed {
            if let Some(first) = channel.first_mut() {
                *first = (f64::from(*first) + 0.25) as f32;
            }
        }
        mixed
    }
}

impl EffectsApi for FakeApi<'_> {
    fn effects(&self) -> &[&str] {
        &["lowCut", "highCut", "bass", "treble", "voice", "compress", "reverb", "gate", "deess", "limiter", "chorus", "widen"]
    }

    fn apply_effect(
        &self, name: &str, channels: &mut [Vec<f32>], stretch: Range<usize>, rate: u32, options: &Value,
    ) -> bool {
        self.0.push(vec![
            Value::text("effect"), Value::text(name), number(stretch.start), number(stretch.end),
            Value::number(rate.into()), options.clone(),
        ]);
        for channel in channels {
            for sample in channel.iter_mut().take(stretch.end).skip(stretch.start) {
                *sample = -*sample;
            }
        }
        false
    }
}

impl SoundLoader for Calls {
    fn load_automation(&self, paths: Option<(&str, &str)>) -> Result<Box<dyn AutomateApi + '_>, String> {
        if let Some((mixer, auto)) = paths {
            assert_eq!((mixer, auto), ("plugin/ui/mixer.js", "plugin/ui/automation.js"));
        }
        self.push(vec![Value::text("load")]);
        Ok(Box::new(FakeApi(self)))
    }

    fn load_effects(&self, path: Option<&str>) -> Result<Box<dyn EffectsApi + '_>, String> {
        if let Some(path) = path {
            assert_eq!(path, "plugin/ui/effects.js");
        }
        self.push(vec![Value::text("load")]);
        Ok(Box::new(FakeApi(self)))
    }
}

struct FakePlugins<'a> {
    available: &'a [Value],
    calls: &'a Calls,
}

impl SoundPluginFiles for FakePlugins<'_> {
    fn file_of(&self, id: &str, relative: &str) -> Option<String> {
        self.calls.push(vec![Value::text(id), Value::text(relative)]);
        self.available.iter().any(|path| path.as_str() == Some(relative)).then(|| format!("plugin/{relative}"))
    }
}

struct FakeWorkspace {
    files: BTreeMap<PathBuf, Vec<u8>>,
    directories: RefCell<Vec<PathBuf>>,
    written: RefCell<Option<(PathBuf, Vec<u8>)>>,
}

impl FakeWorkspace {
    fn new() -> Self {
        let source = Pcm {
            rate: 1000,
            channels: vec![vec![0.5, -0.5, 0.0, 1.0], vec![-0.25, 0.25, 0.125, -1.0]],
        };
        let stereo = write_wav(&source);
        let mono = write_wav(&Pcm { rate: source.rate, channels: source.channels[..1].to_vec() });
        let empty = write_wav(&Pcm { rate: source.rate, channels: vec![vec![]] });
        let files = [
            (".wav", mono.clone()), ("a.wav", mono), ("b.WAV", stereo), ("empty.wav", empty),
            ("x.wav", vec![0; 60]), ("exists.wav", vec![42]),
        ].map(|(name, bytes)| (Path::new("workspace").join(name), bytes)).into();
        Self {
            files,
            directories: RefCell::new(vec![PathBuf::from("workspace"), Path::new("workspace").join("folder.wav")]),
            written: RefCell::new(None),
        }
    }
}

impl SoundWorkspace for FakeWorkspace {
    fn resolve(&self, workspace: &str, relative: &str) -> Option<PathBuf> {
        let root = Path::new(workspace);
        let mut resolved = root.to_owned();
        for part in Path::new(relative).components() {
            match part {
                Component::CurDir => {}
                Component::Normal(name) => resolved.push(name),
                Component::ParentDir if resolved != root => { resolved.pop(); }
                _ => return None,
            }
        }
        Some(resolved)
    }

    fn stat(&self, path: &Path) -> Option<FileInfo> {
        self.files.get(path).map(|bytes| FileInfo { size: bytes.len() as u64, is_file: true })
            .or_else(|| self.directories.borrow().iter().any(|dir| dir == path)
                .then_some(FileInfo { size: 0, is_file: false }))
    }

    fn read(&self, path: &Path) -> Result<Vec<u8>, String> {
        Ok(self.files[path].clone())
    }

    fn mkdir_recursive(&self, path: &Path) -> Result<(), String> {
        self.directories.borrow_mut().push(path.to_owned());
        Ok(())
    }

    fn write_new(&self, path: &Path, bytes: &[u8]) -> Result<(), String> {
        assert!(self.stat(path).is_none());
        assert!(self.directories.borrow().iter().any(|dir| Some(dir.as_path()) == path.parent()));
        assert!(self.written.borrow_mut().replace((path.to_owned(), bytes.to_vec())).is_none());
        Ok(())
    }
}

fn strings(values: Vec<String>) -> Value {
    Value::Arr(values.into_iter().map(Value::text).collect())
}

fn evaluate(op: &str, args: &Value) -> Value {
    let calls = Calls::default();
    let api = FakeApi(&calls);
    match op {
        "MAX_BYTES" => Value::number(MAX_BYTES as f64),
        "writeWav" => byte_values(write_wav(&input_pcm(args))),
        "readWav" => match read_wav(&bytes(args)) {
            Ok(pcm) => pcm_value(&pcm),
            Err(WavError::Invalid(error)) => error_value(error),
            Err(WavError::TruncatedFormat) => object(&[("thrown", Value::text("Offset is outside the bounds of the DataView"))]),
        },
        "automatePcm" | "effectPcm" => {
            let pcm = input_pcm(get(args, "pcm"));
            let input = get(args, "input");
            let result = if op == "automatePcm" {
                automate_pcm(&api, &pcm, input).map(|result| object(&[
                    ("pcm", pcm_value(&result.pcm)), ("vol", number(result.vol)), ("pan", number(result.pan)),
                ]))
            } else {
                effect_pcm(&api, &pcm, input).map(|result| object(&[
                    ("pcm", pcm_value(&result.pcm)), ("applied", strings(result.applied)), ("notes", strings(result.notes)),
                ]))
            };
            object(&[("value", result.unwrap_or_else(error_value)), ("calls", calls.value())])
        }
        "soundAutomateTools" | "soundEffectTools" => {
            let plugins = FakePlugins { available: array(args), calls: &calls };
            let tools = if op == "soundAutomateTools" { sound_automate_tools(&plugins) } else { sound_effect_tools(&plugins) };
            let tools = tools.iter().map(|tool| object(&[("risk", Value::text(tool.risk())), ("spec", tool.spec())])).collect();
            object(&[("tools", Value::Arr(tools)), ("calls", calls.value())])
        }
        "soundAutomateTool" | "soundEffectTool" => {
            let tool = if op == "soundAutomateTool" { sound_automate_tool() } else { sound_effect_tool() };
            let input = get(args, "input");
            let workspace = (*get(args, "workspace") == Value::Bool(true)).then_some("workspace");
            let io = FakeWorkspace::new();
            let output = tool.run(input, workspace, &io, &calls).unwrap();
            let written = io.written.into_inner().map_or(Value::Null, |(path, bytes)| {
                let relative = path.strip_prefix("workspace").unwrap();
                assert!(output.contains(&format!(" Saved as {}.", relative.display().to_string().replace('\\', "/"))));
                byte_values(bytes)
            });
            object(&[
                ("preview", Value::text(tool.preview(input))), ("output", Value::text(output)),
                ("written", written), ("calls", calls.value()),
            ])
        }
        _ => panic!("unexpected operation: {op}"),
    }
}

#[test]
fn matches_typescript_including_json_order() {
    let cases = include_str!("fixtures/sound_automate_tool.jsonl");
    assert!(!cases.is_empty());
    for line in cases.lines() {
        let case = Value::parse(line).unwrap();
        let op = get(&case, "op").as_str().unwrap();
        let result = evaluate(op, get(&case, "args"));
        assert_eq!(result.write(), get(&case, "result").write(), "{op}: {}", get(&case, "id").write());
    }
}

#[test]
fn offered_tools_use_the_selected_plugin_scripts() {
    let calls = Calls::default();
    let available = ["ui/mixer.js", "ui/automation.js", "ui/effects.js"].map(Value::text);
    let plugins = FakePlugins { calls: &calls, available: &available };
    let input = Value::parse(r#"{"file":"a.wav","volume":[{"t":0,"v":100}],"effects":"limiter"}"#).unwrap();
    for tool in sound_automate_tools(&plugins).into_iter().chain(sound_effect_tools(&plugins)) {
        let result = tool.run(&input, Some("workspace"), &FakeWorkspace::new(), &calls).unwrap();
        assert!(result.starts_with("Applied "), "{result}");
    }
}
