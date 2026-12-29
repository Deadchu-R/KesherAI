use kesher_base::json::Value;
use kesher_core::roll_midi_tool::*;
use std::{collections::HashMap, path::{Component, Path, PathBuf}};

const FIXTURES: &str = include_str!("fixtures/roll_midi_tool.jsonl");

fn obj(members: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.into(), v)).collect())
}

fn num(n: impl Into<f64>) -> Value {
    Value::number(n.into())
}

fn text(v: &Value) -> &str {
    v.as_str().expect("string")
}

fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or_else(|| panic!("missing {key}"))
}

fn notes_json(notes: Vec<RollNote>) -> Value {
    Value::Arr(notes.into_iter().map(RollNote::to_json).collect())
}

fn bytes_json(bytes: &[u8]) -> Value {
    Value::Arr(bytes.iter().copied().map(num).collect())
}

#[derive(Default)]
struct Fake {
    files: HashMap<PathBuf, Vec<u8>>,
    dirs: Vec<PathBuf>,
    calls: Vec<Value>,
    decoded: Option<Value>,
    available: bool,
    loaded: Vec<PathBuf>,
    lookups: Vec<Value>,
}

impl Fake {
    fn insert(&mut self, root: &str, file: &str, bytes: impl Into<Vec<u8>>) {
        self.files.insert(Path::new(root).join(file), bytes.into());
    }

    fn capture(&mut self, result: Value) -> Vec<(&'static str, Value)> {
        let mut fields = vec![("result", result)];
        if text(get(&fields[0].1, "output")).contains("/roll/r0123456789") {
            let path = Path::new("root").join("sound-editor").join("storage").join("roll-r0123456789.json");
            let saved = self.files.remove(&path).expect("saved roll");
            fields.push(("saved", Value::text(String::from_utf8(saved).unwrap())));
        }
        fields
    }
}

impl RollStorage for Fake {
    fn resolve(&mut self, workspace: &Path, relative: &str) -> Option<PathBuf> {
        let mut path = workspace.to_path_buf();
        for part in Path::new(relative).components() {
            match part {
                Component::Normal(name) => path.push(name),
                Component::CurDir => {}
                Component::ParentDir if path != workspace => { path.pop(); }
                _ => return None,
            }
        }
        Some(path)
    }

    fn stat(&mut self, path: &Path) -> Option<FileInfo> {
        let bytes = self.files.get(path)?;
        let size = match path.file_name()?.to_str()? {
            "huge.mid" => 4 * 1024 * 1024 + 1,
            "huge.wav" => 200 * 1024 * 1024 + 1,
            _ => bytes.len() as u64,
        };
        Some(FileInfo { is_file: true, size })
    }

    fn read(&mut self, path: &Path) -> Result<Vec<u8>, String> {
        self.files.get(path).cloned().ok_or_else(|| "missing file".into())
    }

    fn mkdir(&mut self, path: &Path) -> Result<(), String> {
        self.dirs.push(path.to_owned());
        Ok(())
    }

    fn write_new(&mut self, path: &Path, bytes: &[u8]) -> Result<(), String> {
        assert!(self.dirs.iter().any(|dir| Some(dir.as_path()) == path.parent()));
        assert!(!self.files.contains_key(path), "overwriting {}", path.display());
        self.files.insert(path.to_owned(), bytes.to_vec());
        Ok(())
    }

    fn roll_id_bytes(&mut self) -> Result<[u8; 5], String> {
        Ok([0x01, 0x23, 0x45, 0x67, 0x89])
    }
}

impl MidiHost for Fake {
    fn load_midi(&mut self, module: Option<&Path>) -> Result<(), String> {
        self.calls.push(Value::text("load"));
        self.loaded.extend(module.map(Path::to_owned));
        Ok(())
    }

    fn encode_midi(&mut self, notes: &[RollNote], options: MidiOptions<'_>) -> Result<Vec<u8>, String> {
        self.calls.push(obj([
            ("notes", notes_json(notes.to_vec())),
            ("options", obj([
                ("bpm", num(options.bpm)), ("name", Value::text(options.name)),
                ("drums", Value::Bool(options.drums)),
            ])),
        ]));
        Ok(b"MThd".to_vec())
    }

    fn decode_midi(&mut self, bytes: &[u8]) -> Result<DecodedMidi, String> {
        self.calls.push(bytes_json(bytes));
        if bytes.first() != Some(&b'M') {
            return Err("bad header".into());
        }
        let one = bytes.get(1) == Some(&0);
        let decoded = self.decoded.as_ref().expect("decoded MIDI setup");
        let Value::Arr(notes) = get(decoded, "notes") else { panic!("notes array") };
        Ok(DecodedMidi {
            notes: notes.iter().map(|note| RollNote {
                at: get(note, "at").as_f64().unwrap(), len: get(note, "len").as_f64().unwrap(),
                note: get(note, "note").as_f64().unwrap(), vel: get(note, "vel").as_f64().unwrap(),
            }).collect(),
            bpm: get(decoded, "bpm").as_f64().unwrap(),
            tracks: if one { 1 } else { get(decoded, "tracks").as_f64().unwrap() as usize },
            drums: one || get(decoded, "drums") == &Value::Bool(true),
            dropped: if one { 0 } else { get(decoded, "dropped").as_f64().unwrap() as usize },
        })
    }
}

impl AlignHost for Fake {
    fn read_wav(&mut self, bytes: &[u8]) -> Result<Pcm, String> {
        if bytes != b"clip" {
            return Err("not a WAV file".into());
        }
        Ok(Pcm { rate: 1000, channels: vec![vec![0.0, 0.5, -0.5, 0.0]] })
    }

    fn load_align(&mut self, module: Option<&Path>) -> Result<f64, String> {
        self.calls.push(Value::text("load"));
        self.loaded.extend(module.map(Path::to_owned));
        Ok(1000.0)
    }

    fn move_sound(&mut self, channels: Vec<Vec<f32>>, samples: i64, rate: u32) -> Result<Vec<Vec<f32>>, String> {
        self.calls.push(obj([("samples", num(samples as f64)), ("rate", num(rate))]));
        Ok(channels.into_iter().map(|channel| {
            if samples > 0 {
                let mut shifted = vec![0.0; samples as usize];
                shifted.extend(channel);
                shifted
            } else {
                channel.into_iter().skip(samples.unsigned_abs() as usize).collect()
            }
        }).collect())
    }

    fn write_wav(&mut self, pcm: Pcm) -> Result<Vec<u8>, String> {
        // The identity setup uses a single PCM16 channel.
        let [channel]: [Vec<f32>; 1] = pcm.channels.try_into().expect("one channel");
        let size = 2 * channel.len() as u32;
        let mut out = b"RIFF".to_vec();
        out.extend((36 + size).to_le_bytes());
        out.extend(b"WAVEfmt ");
        out.extend(16_u32.to_le_bytes());
        out.extend(1_u16.to_le_bytes());
        out.extend(1_u16.to_le_bytes());
        out.extend(pcm.rate.to_le_bytes());
        out.extend((pcm.rate * 2).to_le_bytes());
        out.extend(2_u16.to_le_bytes());
        out.extend(16_u16.to_le_bytes());
        out.extend(b"data");
        out.extend(size.to_le_bytes());
        for sample in channel {
            let encoded = match sample {
                0.0 => 0_i16,
                0.5 => 16384,
                -0.5 => -16384,
                _ => panic!("unexpected sample {sample}"),
            };
            out.extend(encoded.to_le_bytes());
        }
        Ok(out)
    }
}

impl PluginFiles for Fake {
    fn file_of(&mut self, id: &str, relative: &str) -> Option<PathBuf> {
        self.lookups.push(Value::Arr(vec![Value::text(id), Value::text(relative)]));
        self.available.then(|| PathBuf::from("plugin.mjs"))
    }
}

fn workspace(input: &Value) -> Option<&'static Path> {
    (get(input, "workspace") == &Value::Bool(true)).then(|| Path::new("workspace"))
}

fn tool_result(fake: &mut Fake, setup: &Value, preview: String, result: Value) -> Value {
    let mut fields = vec![("preview", Value::text(preview))];
    fields.extend(fake.capture(result));
    fields.push(("calls", Value::Arr(std::mem::take(&mut fake.calls))));
    if let Some(written) = setup.get("written").and_then(Value::as_str) {
        fields.push(("bytes", bytes_json(&fake.files[&Path::new("workspace").join(written)])));
    }
    obj(fields)
}

#[test]
fn typescript_identity() {
    let mut fake = Fake::default();
    let root = Path::new("root");
    let store = root.join("sound-editor").join("storage");
    let [piano] = roll_tools(root);
    let midi = roll_midi_tool(root);
    let align = sound_align_tool();
    fake.insert("workspace", "bad.mid", [0]);
    fake.insert("workspace", "one.MIDI", [77, 0]);
    fake.insert("workspace", "huge.mid", []);
    fake.insert("workspace", "take.WAV", b"clip");
    fake.insert("workspace", "bad.wav", []);
    fake.files.insert(store.join("roll-empty.json"), b"{}".to_vec());
    fake.files.insert(store.join("roll-invalid.json"), b"{".to_vec());
    for (line, row) in FIXTURES.lines().enumerate() {
        let row = Value::parse(row).expect("valid fixture JSON");
        let kind = text(get(&row, "kind"));
        let input = get(&row, "input");
        let expected = get(&row, "expected");
        let actual = match kind {
            "limits" => obj([
                ("minNote", num(ROLL_LIMITS.min_note)), ("maxNote", num(ROLL_LIMITS.max_note)),
                ("maxBeats", num(ROLL_LIMITS.max_beats)), ("maxNotes", num(ROLL_LIMITS.max_notes as f64)),
                ("step", num(ROLL_LIMITS.step)),
            ]),
            "waves" => Value::Arr(ROLL_WAVES.into_iter().map(Value::text).collect()),
            "drum_names" => obj(DRUM_NAMES.into_iter().map(|(name, pitch)| (name, num(pitch)))),
            "id" => roll_id_of(input).map_or(Value::Null, Value::text),
            "pitch" => parse_pitch(input).map_or(Value::Null, num),
            "pattern" => notes_json(parse_pattern(text(input))),
            "steps" => notes_json(parse_steps(input)),
            "clean" => notes_json(clean_roll_notes(input)),
            "clean_limit" => {
                let items = (0..input.as_f64().unwrap() as u32)
                    .map(|i| obj([("note", num(60)), ("at", num(i % 500))])).collect();
                num(clean_roll_notes(&Value::Arr(items)).len() as f64)
            }
            "step_limit" => {
                let row = obj([("kick", Value::text("x".repeat(input.as_f64().unwrap() as usize)))]);
                num(parse_steps(&row).len() as f64)
            }
            "pattern_limit" => num(parse_pattern(&"C4 ".repeat(input.as_f64().unwrap() as usize)).len() as f64),
            "piano_spec" => piano.metadata(),
            "midi_spec" => midi.metadata(),
            "align_spec" => align.metadata(),
            "piano" => {
                let result = piano.run(input, &mut fake).unwrap();
                obj(fake.capture(result))
            }
            "midi_plugins" | "align_plugins" => {
                fake.available = *input == Value::Bool(true);
                let specs: Vec<_> = if kind == "midi_plugins" {
                    roll_midi_tools(&mut fake, root).iter().map(RollMidiTool::metadata).collect()
                } else {
                    sound_align_tools(&mut fake).iter().map(SoundAlignTool::metadata).collect()
                };
                let names = specs.iter().map(|meta| get(get(meta, "spec"), "name").clone()).collect();
                obj([("names", Value::Arr(names)), ("lookups", Value::Arr(std::mem::take(&mut fake.lookups)))])
            }
            "midi" => {
                let args = get(input, "args");
                fake.files.insert(store.join("roll-demo.json"), get(input, "savedRoll").write().into_bytes());
                fake.decoded = Some(get(input, "decoded").clone());
                let result = midi.run(args, workspace(input), &mut fake).unwrap();
                tool_result(&mut fake, input, midi.preview(args), result)
            }
            "align" => {
                let args = get(input, "args");
                let result = align.run(args, workspace(input), &mut fake).unwrap();
                tool_result(&mut fake, input, align.preview(args), result)
            }
            _ => panic!("unknown fixture kind {kind}"),
        };
        assert_eq!(actual.write(), expected.write(), "fixture {} ({kind}): {}", line + 1, input.write());
    }
}

#[test]
fn activation_passes_module_paths_to_lazy_loaders() {
    let mut host = Fake { available: true, ..Fake::default() };
    let workspace = Some(Path::new("workspace"));
    let midi = roll_midi_tools(&mut host, Path::new("root")).pop().unwrap();
    let align = sound_align_tools(&mut host).pop().unwrap();
    assert!(host.loaded.is_empty());
    midi.run(&obj([]), workspace, &mut host).unwrap();
    host.insert("workspace", "huge.wav", []);
    host.insert("workspace", "take.wav", b"clip");
    let too_big = align.run(&obj([("file", Value::text("huge.wav")), ("ms", num(5))]), workspace, &mut host).unwrap();
    assert_eq!(text(get(&too_big, "output")), "That file is too big to read here.");
    assert_eq!(host.loaded.len(), 1);
    align.run(&obj([("file", Value::text("take.wav")), ("ms", num(5))]), workspace, &mut host).unwrap();
    assert_eq!(host.loaded, [PathBuf::from("plugin.mjs"), PathBuf::from("plugin.mjs")]);
}
