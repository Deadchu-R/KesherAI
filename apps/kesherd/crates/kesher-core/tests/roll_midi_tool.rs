use kesher_base::json::Value;
use kesher_core::roll_midi_tool::*;
use std::{cell::RefCell, path::{Path, PathBuf}};

const ROOT: &str = "fixture";
const DATA: &str = "fixture/data";
const WORKSPACE: &str = "fixture/ws";
const MIDI: [u8; 4] = *b"MThd";
const WAV: &[u8] = b"RIFF\x28\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\xe8\x03\0\0\xd0\x07\0\0\x02\0\x10\0data\x04\0\0\0\0\xc0\0\x20";

fn obj(fields: &[(&str, Value)]) -> Value {
    Value::Obj(fields.iter().map(|(key, value)| ((*key).into(), value.clone())).collect())
}

fn arr(values: impl IntoIterator<Item = Value>) -> Value {
    Value::Arr(values.into_iter().collect())
}

fn num(n: impl Into<f64>) -> Value {
    Value::number(n.into())
}

fn text(s: impl Into<String>) -> Value {
    Value::text(s)
}

fn bytes(data: &[u8]) -> Value {
    arr(data.iter().copied().map(num))
}

fn notes(data: Vec<RollNote>) -> Value {
    arr(data.into_iter().map(RollNote::json))
}

fn key(path: &Path) -> String {
    path.strip_prefix(ROOT).unwrap().to_str().unwrap().replace('\\', "/")
}

#[derive(Default)]
struct Trace(RefCell<Vec<Value>>);

impl Trace {
    fn add(&self, call: impl IntoIterator<Item = Value>) {
        self.0.borrow_mut().push(arr(call));
    }

    fn take(&self) -> Value {
        arr(self.0.take())
    }
}

struct Host<'a> {
    files: &'a Value,
    variant: Option<&'a str>,
    plugin_file: Option<&'a Path>,
    trace: Trace,
}

impl Host<'_> {
    fn file(&self, path: &Path) -> Result<&Value, String> {
        self.files.get(&key(path)).ok_or_else(|| "missing".into())
    }
}

impl WorkspaceFiles for Host<'_> {
    fn resolve(&self, root: &Path, name: &str) -> Result<PathBuf, String> {
        assert_eq!(root, Path::new(WORKSPACE));
        let mut target = root.to_owned();
        for part in Path::new(name).components() {
            match part {
                std::path::Component::Normal(name) => target.push(name),
                std::path::Component::CurDir => (),
                std::path::Component::ParentDir if target != root => { target.pop(); }
                _ => return Err("outside workspace".into()),
            }
        }
        Ok(target)
    }

    fn stat(&self, path: &Path) -> Result<FileInfo, String> {
        self.trace.add([text("stat"), text(key(path))]);
        let file = self.file(path)?.as_str();
        Ok(FileInfo { is_file: file != Some("dir"), size: if file == Some("big") { 201 * 1024 * 1024 } else { 4 } })
    }

    fn read(&self, path: &Path) -> Result<Vec<u8>, String> {
        self.trace.add([text("read"), text(key(path))]);
        Ok(match self.file(path)?.as_str() {
            Some("midi") => MIDI.to_vec(),
            Some("wav") => WAV.to_vec(),
            Some("invalid") => vec![0],
            _ => panic!("unexpected file type"),
        })
    }

    fn mkdir(&self, path: &Path) -> Result<(), String> {
        self.trace.add([text("mkdir"), text(key(path))]);
        Ok(())
    }

    fn write_new(&self, path: &Path, data: &[u8]) -> Result<(), String> {
        assert!(self.file(path).is_err());
        self.trace.add([text("write"), text(key(path)), bytes(data)]);
        Ok(())
    }
}

impl RollStore for Host<'_> {
    fn roll_id_bytes(&self) -> Result<[u8; 5], String> {
        self.trace.add([text("randomBytes"), num(5)]);
        Ok([1, 2, 3, 4, 5])
    }

    fn mkdir_store(&self, path: &Path) -> Result<(), String> {
        self.mkdir(path)
    }

    fn read_roll(&self, path: &Path) -> Result<String, String> {
        self.trace.add([text("read"), text(key(path))]);
        let file = self.file(path)?;
        Ok(if file.as_str() == Some("invalid") { "{".into() } else { file.write() })
    }

    fn write_roll(&self, path: &Path, json: &str) -> Result<(), String> {
        self.trace.add([text("write"), text(key(path)), text(json)]);
        Ok(())
    }
}

struct Plugin<'a> {
    file: Option<&'a str>,
    queries: Trace,
}

impl PluginFiles for Plugin<'_> {
    fn file_of(&self, id: &str, relative: &str) -> Option<PathBuf> {
        self.queries.add([text(id), text(relative)]);
        self.file.map(PathBuf::from)
    }
}

struct Api<'a>(&'a Host<'a>);

impl MidiHost for Host<'_> {
    fn load_midi(&self, plugin_file: Option<&Path>) -> Result<Box<dyn MidiApi + '_>, String> {
        self.trace.add([text("load"), text("midi")]);
        assert_eq!(plugin_file, self.plugin_file);
        Ok(Box::new(Api(self)))
    }
}

impl MidiApi for Api<'_> {
    fn notes_to_midi(&self, input: &[RollNote], options: MidiOptions<'_>) -> Result<Vec<u8>, String> {
        self.0.trace.add([text("notesToMidi"), arr(input.iter().copied().map(RollNote::json)), obj(&[
            ("bpm", num(options.bpm)), ("name", text(options.name)), ("drums", Value::Bool(options.drums)),
        ])]);
        Ok(MIDI.to_vec())
    }

    fn midi_to_notes(&self, data: &[u8]) -> Result<ImportedMidi, String> {
        self.0.trace.add([text("midiToNotes"), bytes(data)]);
        if data == [0] {
            return Err("not MIDI".into());
        }
        assert_eq!(data, MIDI);
        let multiple = self.0.variant == Some("multiple");
        Ok(ImportedMidi {
            notes: vec![RollNote { at: 0.0, len: 1.0, note: 60.0, vel: 0.8 }.json()],
            bpm: 90.0,
            tracks: if multiple { 2 } else { 1 },
            drums: multiple,
            dropped: if multiple { 3 } else { 0 },
        })
    }
}

impl AlignHost for Host<'_> {
    fn read_wav(&self, data: &[u8]) -> Result<Pcm, String> {
        if data == [0] {
            return Err("not a WAV file".into());
        }
        assert_eq!(data, WAV);
        Ok(Pcm { rate: 1000, channels: vec![vec![-0.5, 0.25]] })
    }

    fn write_wav(&self, pcm: Pcm) -> Result<Vec<u8>, String> {
        assert_eq!(pcm.rate, 1000);
        assert_eq!(pcm.channels, [vec![-0.5, 0.25]]);
        Ok(WAV.to_vec())
    }

    fn load_align(&self, plugin_file: Option<&Path>) -> Result<Box<dyn AlignApi + '_>, String> {
        self.trace.add([text("load"), text("align")]);
        assert_eq!(plugin_file, self.plugin_file);
        Ok(Box::new(Api(self)))
    }
}

impl AlignApi for Api<'_> {
    fn max_shift_ms(&self) -> f64 {
        if self.0.variant == Some("small-shift") { 2.0 } else { 1000.0 }
    }

    fn move_sound(&self, channels: Vec<Vec<f32>>, samples: f64, rate: u32) -> Result<Vec<Vec<f32>>, String> {
        let pcm = arr(channels.iter().map(|channel| arr(channel.iter().copied().map(num))));
        self.0.trace.add([text("moveSound"), pcm, num(samples), num(rate)]);
        Ok(if samples <= -2.0 { Vec::new() } else { channels })
    }
}

fn run(row: &Value) -> Value {
    let host = Host {
        files: row.get("files").unwrap_or(&Value::Null),
        variant: row.get("variant").and_then(Value::as_str),
        plugin_file: None,
        trace: Trace::default(),
    };
    let workspace = (row.get("workspace") != Some(&Value::Bool(false))).then(|| Path::new(WORKSPACE));
    let input = row.get("input").unwrap();
    let result = match row.get("tool").and_then(Value::as_str).unwrap() {
        "piano_roll" => roll_tools(Path::new(DATA))[0].run(input, &host),
        "roll_midi" => roll_midi_tool(Path::new(DATA)).run(input, workspace, &host),
        "sound_align" => sound_align_tool().run(input, workspace, &host),
        tool => panic!("unknown tool {tool}"),
    }.unwrap();
    obj(&[("result", result), ("calls", host.trace.take())])
}

fn evaluate(op: &str, input: &Value) -> Value {
    let data = Path::new(DATA);
    let count = || input.as_f64().unwrap() as usize;
    match op {
        "ROLL_LIMITS" => obj(&[
            ("minNote", num(ROLL_LIMITS.min_note)), ("maxNote", num(ROLL_LIMITS.max_note)),
            ("maxBeats", num(ROLL_LIMITS.max_beats)), ("maxNotes", num(ROLL_LIMITS.max_notes as f64)),
            ("step", num(ROLL_LIMITS.step)),
        ]),
        "ROLL_WAVES" => arr(ROLL_WAVES.map(text)),
        "DRUM_NAMES" => Value::Obj(DRUM_NAMES.iter().map(|(key, n)| ((*key).into(), num(*n))).collect()),
        "rollIdOf" => roll_id_of(input).map_or(Value::Null, text),
        "parsePitch" => parse_pitch(input).map_or(Value::Null, num),
        "pitchOverflow" => parse_pitch(&Value::Num(input.as_str().unwrap().into())).map_or(Value::Null, num),
        "parsePattern" => notes(parse_pattern(input.as_str().unwrap())),
        "parseSteps" => notes(parse_steps(input)),
        "cleanRollNotes" => notes(clean_roll_notes(input)),
        "patternLimit" => num(parse_pattern(&"C4 ".repeat(count())).len() as f64),
        "stepLimit" => num(parse_steps(&obj(&[("kick", text("x".repeat(count())))])).len() as f64),
        "noteLimit" => num(clean_roll_notes(&arr((0..count()).map(|i| obj(&[("note", num(60)), ("at", num((i % 500) as f64))])))).len() as f64),
        "rollTools" => arr(roll_tools(data).map(|tool| tool.descriptor())),
        "rollMidiTool" => roll_midi_tool(data).descriptor(),
        "soundAlignTool" => sound_align_tool().descriptor(),
        "rollMidiTools" | "soundAlignTools" => {
            let plugin = Plugin { file: input.as_str(), queries: Trace::default() };
            let tools = if op == "rollMidiTools" {
                arr(roll_midi_tools(&plugin, data).iter().map(MidiTool::descriptor))
            } else {
                arr(sound_align_tools(&plugin).iter().map(AlignTool::descriptor))
            };
            obj(&[("queries", plugin.queries.take()), ("tools", tools)])
        }
        "midiPreview" => text(roll_midi_tool(data).preview(input)),
        "alignPreview" => text(sound_align_tool().preview(input)),
        "run" => run(input),
        _ => panic!("unknown operation {op}"),
    }
}

#[test]
fn typescript_identity() {
    for (i, line) in include_str!("fixtures/roll_midi_tool.jsonl").lines().enumerate() {
        let case = Value::parse(line).unwrap();
        let op = case.get("op").and_then(Value::as_str).unwrap();
        let input = case.get("input").unwrap();
        let result = evaluate(op, input);
        assert_eq!(result.write(), case.get("result").unwrap().write(), "fixture line {} ({op})", i + 1);
    }
}

#[test]
fn plugin_factories_pass_the_selected_file_to_the_lazy_loader() {
    let plugin = Plugin { file: Some("plugin.js"), queries: Trace::default() };
    let files = obj(&[("ws/source.wav", text("wav"))]);
    let host = Host {
        files: &files,
        variant: None,
        plugin_file: Some(Path::new("plugin.js")),
        trace: Trace::default(),
    };
    let workspace = Some(Path::new(WORKSPACE));
    let midi = roll_midi_tools(&plugin, Path::new(DATA));
    let align = sound_align_tools(&plugin);
    assert_eq!(host.trace.take(), arr([]));

    midi[0].run(&obj(&[("op", text("import"))]), workspace, &host).unwrap();
    align[0].run(&obj(&[("file", text("source.wav")), ("ms", num(1))]), workspace, &host).unwrap();
}
