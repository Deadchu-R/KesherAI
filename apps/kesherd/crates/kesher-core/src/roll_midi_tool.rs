//! Piano-roll tools and their host boundary.

use grep_regex::RegexMatcher;
use kesher_base::{js, json::Value};
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;

/// Limits shared by the roll parsers.
pub struct RollLimits {
    pub min_note: f64,
    pub max_note: f64,
    pub max_beats: f64,
    pub max_notes: usize,
    pub step: f64,
}

pub const ROLL_LIMITS: RollLimits =
    RollLimits { min_note: 12.0, max_note: 120.0, max_beats: 512.0, max_notes: 4000, step: 0.25 };
pub const ROLL_WAVES: [&str; 5] = ["saw", "triangle", "square", "sine", "drums"];
pub const DRUM_NAMES: [(&str, u8); 20] = [
    ("kick", 36), ("snare", 38), ("stick", 37), ("clap", 39), ("hat", 42), ("hihat", 42),
    ("closedhat", 42), ("openhat", 46), ("pedalhat", 44), ("tomlow", 41), ("tomlo", 41),
    ("tom", 45), ("tommid", 45), ("tomhigh", 48), ("tomhi", 48), ("crash", 49), ("ride", 51),
    ("tambourine", 54), ("tamb", 54), ("cowbell", 56),
];

static ID: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^[A-Za-z0-9_-]{1,40}$", false));
static PITCH: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^([A-Ga-g])([#♯b♭]?)(-?[0-9])$", false));
static PITCH_NUMBER: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^[0-9]{1,3}$", false));
static STEP_NUMBER: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^[0-9]{2}$", false));
// ECMAScript's whitespace class includes BOM and excludes U+0085.
const SPACE: &str = r"\x{0009}-\x{000d}\x{0020}\x{00a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}";
static PATTERN_SPACE: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(&format!("[{SPACE}]+"), false));
static STEP_SPACE: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(&format!("[{SPACE}_-]"), false));
static NUMBER: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^[+-]?(?:Infinity|(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)$", false));

fn object<const N: usize>(pairs: [(&str, Value); N]) -> Value {
    Value::Obj(pairs.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".into(),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Obj(_)) => "[object Object]".into(),
        Some(Value::Arr(items)) => items.iter().map(|item| {
            if item == &Value::Null { String::new() } else { string(Some(item)) }
        }).collect::<Vec<_>>().join(","),
        Some(Value::Num(n)) => number_text(n.parse().unwrap_or(f64::NAN)),
        Some(other) => other.write(),
    }
}

fn number_text(n: f64) -> String {
    if n == f64::INFINITY { "Infinity".into() }
    else if n == f64::NEG_INFINITY { "-Infinity".into() }
    else if n.is_nan() { "NaN".into() }
    else { Value::number(n).write() }
}

fn number_string(s: &str) -> f64 {
    let s = js::trim(s);
    if s.is_empty() {
        return 0.0;
    }
    let radix = match s.as_bytes().get(..2) {
        Some(b"0x" | b"0X") => 16,
        Some(b"0o" | b"0O") => 8,
        Some(b"0b" | b"0B") => 2,
        _ => return if js::found(&NUMBER, s) { s.parse().unwrap_or(f64::NAN) } else { f64::NAN },
    };
    if s.len() == 2 {
        return f64::NAN;
    }
    s[2..].chars().fold(0.0, |n, c| n * f64::from(radix) + c.to_digit(radix).map_or(f64::NAN, f64::from))
}

fn number(value: Option<&Value>) -> f64 {
    match value {
        None | Some(Value::Obj(_)) => f64::NAN,
        Some(Value::Null | Value::Bool(false)) => 0.0,
        Some(Value::Bool(true)) => 1.0,
        Some(Value::Num(n)) => n.parse().unwrap_or(f64::NAN),
        Some(Value::Str(s)) => number_string(s),
        Some(Value::Arr(_)) => number_string(&string(value)),
    }
}

fn round(n: f64) -> f64 {
    let lower = n.floor();
    let rounded = if n - lower >= 0.5 { lower + 1.0 } else { lower };
    if rounded == 0.0 { rounded.copysign(n) } else { rounded }
}

fn or_default(n: f64, default: f64) -> f64 {
    if n == 0.0 || n.is_nan() { default } else { n }
}

fn nullish(value: Option<&Value>) -> Option<&Value> {
    value.filter(|v| **v != Value::Null)
}

/// Reads the last slash-separated component of an id or roll address.
pub fn roll_id_of(value: &Value) -> Option<&str> {
    let tail = js::trim(value.as_str()?).rsplit('/').next()?;
    js::found(&ID, tail).then_some(tail)
}

/// Reads a rounded MIDI number or a note name.
pub fn parse_pitch(value: &Value) -> Option<f64> {
    if let Some(n) = value.as_f64() {
        return n.is_finite().then(|| round(n));
    }
    pitch_name(value.as_str()?)
}

fn pitch_name(text: &str) -> Option<f64> {
    let text = js::trim(text);
    if !js::found(&PITCH, text) {
        return js::found(&PITCH_NUMBER, text).then(|| number_string(text));
    }
    let mut chars = text.chars();
    let semitone = match chars.next()?.to_ascii_uppercase() {
        'C' => 0, 'D' => 2, 'E' => 4, 'F' => 5, 'G' => 7, 'A' => 9, _ => 11,
    };
    let rest = chars.as_str();
    let (accidental, octave) = match rest.chars().next()? {
        c @ ('#' | '♯') => (1, &rest[c.len_utf8()..]),
        c @ ('b' | '♭') => (-1, &rest[c.len_utf8()..]),
        _ => (0, rest),
    };
    let octave: i32 = octave.parse().ok()?;
    Some(f64::from((octave + 1) * 12 + semitone + accidental))
}

/// One piano roll note in beats.
#[derive(Clone, Copy, Debug)]
pub struct RollNote {
    pub at: f64,
    pub len: f64,
    pub note: f64,
    pub vel: f64,
}

impl RollNote {
    pub fn json(self) -> Value {
        let mut fields = vec![("at".into(), Value::number(self.at)), ("len".into(), Value::number(self.len))];
        // An inherited constructor in a drum row is a function value, omitted by JSON.stringify.
        if !self.note.is_nan() {
            fields.push(("note".into(), Value::number(self.note)));
        }
        fields.push(("vel".into(), Value::number(self.vel)));
        Value::Obj(fields)
    }
}

/// Reads spaced notes, chords, and rests.
pub fn parse_pattern(text: &str) -> Vec<RollNote> {
    use grep_matcher::Matcher;
    let mut start = 0;
    let mut tokens = Vec::new();
    PATTERN_SPACE.find_iter(text.as_bytes(), |m| {
        if m.start() > start {
            tokens.push(&text[start..m.start()]);
        }
        start = m.end();
        tokens.len() < 2000
    }).expect("a string can be searched");
    if start < text.len() && tokens.len() < 2000 {
        tokens.push(&text[start..]);
    }
    let mut out = Vec::new();
    let mut at = 0.0;
    for token in tokens {
        let mut parts = token.split(':');
        let names = parts.next().unwrap_or_default();
        let len = parts.next().map_or(1.0, number_string);
        if !len.is_finite() || len <= 0.0 {
            continue;
        }
        if names != "-" {
            out.extend(names.split('+').filter_map(pitch_name).map(|note| RollNote { at, len, note, vel: 0.8 }));
        }
        at += len;
    }
    out
}

fn index_key(key: &str) -> u32 {
    key.parse::<u32>().ok().filter(|n| n.to_string() == key).unwrap_or(u32::MAX)
}

/// Reads drum rows in JavaScript object-entry order.
pub fn parse_steps(rows: &Value) -> Vec<RollNote> {
    let Value::Obj(rows) = rows else { return Vec::new() };
    let mut rows: Vec<_> = rows.iter().collect();
    rows.sort_by_key(|(key, _)| index_key(key));
    let mut out = Vec::new();
    for (key, text) in rows.into_iter().take(24) {
        let name: String = key.to_lowercase().chars().filter(|&c| !js::found(&STEP_SPACE, c.encode_utf8(&mut [0; 4]))).collect();
        let drum = DRUM_NAMES.iter().find(|(drum, _)| *drum == name).map(|(_, note)| *note)
            .or_else(|| js::found(&STEP_NUMBER, &name).then(|| name.parse().expect("two digits")));
        let note = match drum {
            Some(note @ 35..=59) => f64::from(note),
            None if name == "constructor" => f64::NAN,
            _ => continue,
        };
        let Some(text) = text.as_str() else { continue };
        for (i, ch) in char::decode_utf16(text.encode_utf16().take(128)).enumerate() {
            let vel = match ch { Ok('X') => 1.0, Ok('x') => 0.8, Ok('o') => 0.45, _ => continue };
            out.push(RollNote { at: i as f64 * ROLL_LIMITS.step, len: ROLL_LIMITS.step, note, vel });
        }
    }
    out
}

/// Validates, clamps and sorts notes for the roll grid.
pub fn clean_roll_notes(list: &Value) -> Vec<RollNote> {
    let Value::Arr(list) = list else { return Vec::new() };
    let limit = &ROLL_LIMITS;
    let mut out: Vec<_> = list.iter().filter_map(|raw| {
        let note = parse_pitch(raw.get("note")?)?;
        let at = number(raw.get("at"));
        let len = nullish(raw.get("len")).map_or(1.0, |len| number(Some(len)));
        let vel = number(raw.get("vel"));
        if !at.is_finite() || !len.is_finite() || at >= limit.max_beats {
            return None;
        }
        let at = at.max(0.0);
        Some(RollNote {
            at,
            len: (limit.max_beats - at).min(len.max(limit.step)),
            note: note.clamp(limit.min_note, limit.max_note),
            vel: if vel.is_finite() { vel.clamp(0.05, 1.0) } else { 0.8 },
        })
    }).take(limit.max_notes).collect();
    out.sort_by(|a, b| a.at.total_cmp(&b.at).then_with(|| a.note.total_cmp(&b.note)));
    out
}

static MID: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"\.mid$", true));
static MIDI: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"\.midi?$", true));
static WAV: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"\.wav$", true));
const MAX_MIDI_BYTES: u64 = 4 * 1024 * 1024;
const MAX_WAV_BYTES: u64 = 200 * 1024 * 1024;

/// Workspace file operations. The resolver checks both the spelling and symlink containment.
pub trait WorkspaceFiles {
    fn resolve(&self, root: &Path, name: &str) -> Result<PathBuf, String>;
    fn stat(&self, path: &Path) -> Result<FileInfo, String>;
    fn read(&self, path: &Path) -> Result<Vec<u8>, String>;
    fn mkdir(&self, path: &Path) -> Result<(), String>;
    /// Create the destination exclusively, including when a concurrent writer gets there first.
    fn write_new(&self, path: &Path, bytes: &[u8]) -> Result<(), String>;
}

pub struct FileInfo {
    pub is_file: bool,
    pub size: u64,
}

/// Roll storage and id generation, independent of the chat's workspace.
pub trait RollStore {
    fn roll_id_bytes(&self) -> Result<[u8; 5], String>;
    fn mkdir_store(&self, path: &Path) -> Result<(), String>;
    fn read_roll(&self, path: &Path) -> Result<String, String>;
    fn write_roll(&self, path: &Path, text: &str) -> Result<(), String>;
}

/// File discovery for an active editor plugin.
pub trait PluginFiles {
    fn file_of(&self, id: &str, relative: &str) -> Option<PathBuf>;
}

pub struct MidiOptions<'a> {
    pub bpm: f64,
    pub name: &'a str,
    pub drums: bool,
}

pub struct ImportedMidi {
    /// Plugin-provided notes, kept in their original JSON field order.
    pub notes: Vec<Value>,
    pub bpm: f64,
    pub tracks: usize,
    pub drums: bool,
    pub dropped: usize,
}

pub trait MidiApi {
    fn notes_to_midi(&self, notes: &[RollNote], options: MidiOptions<'_>) -> Result<Vec<u8>, String>;
    fn midi_to_notes(&self, bytes: &[u8]) -> Result<ImportedMidi, String>;
}

pub trait MidiHost: WorkspaceFiles + RollStore {
    fn load_midi(&self, plugin_file: Option<&Path>) -> Result<Box<dyn MidiApi + '_>, String>;
}

pub struct Pcm {
    pub rate: u32,
    pub channels: Vec<Vec<f32>>,
}

pub trait AlignApi {
    fn max_shift_ms(&self) -> f64;
    fn move_sound(&self, channels: Vec<Vec<f32>>, samples: f64, rate: u32) -> Result<Vec<Vec<f32>>, String>;
}

pub trait AlignHost: WorkspaceFiles {
    fn read_wav(&self, bytes: &[u8]) -> Result<Pcm, String>;
    fn write_wav(&self, pcm: Pcm) -> Result<Vec<u8>, String>;
    fn load_align(&self, plugin_file: Option<&Path>) -> Result<Box<dyn AlignApi + '_>, String>;
}

fn output(text: impl Into<String>) -> Result<Value, String> {
    Ok(object([("output", Value::text(text))]))
}

fn store(root: &Path) -> PathBuf {
    root.join("sound-editor").join("storage")
}

fn roll_file(store: &Path, id: &str) -> PathBuf {
    store.join(format!("roll-{id}.json"))
}

fn save_roll(host: &impl RollStore, store: &Path, notes: Vec<Value>, bpm: f64, wave: &str, title: &str) -> Result<String, String> {
    use std::fmt::Write;
    let mut id = String::from("r");
    for byte in host.roll_id_bytes()? {
        write!(id, "{byte:02x}").expect("writing to a string");
    }
    let mut fields = vec![
        ("notes".into(), Value::Arr(notes)),
        ("bpm".into(), Value::number(bpm)),
        ("wave".into(), Value::text(wave)),
    ];
    let title = js::trim(title);
    let head = js::head(title, 120);
    if !head.is_empty() {
        fields.push(("title".into(), Value::text(head)));
    }
    let mut json = Value::Obj(fields).write();
    // A JavaScript slice can end on an unpaired high surrogate, which JSON.stringify escapes.
    let next_unit = title[head.len()..].encode_utf16().next().filter(|_| js::len(head) == 119);
    if let Some(unit @ 0xd800..=0xdbff) = next_unit {
        json.truncate(json.len() - 2);
        write!(json, "\\u{unit:04x}\"}}").expect("writing to a string");
    }
    host.mkdir_store(store)?;
    host.write_roll(&roll_file(store, &id), &json)?;
    Ok(id)
}

fn field<'a>(input: &'a Value, key: &str) -> Option<&'a str> {
    input.get(key).and_then(Value::as_str)
}

fn with_extension<'a>(input: &'a Value, key: &str, extension: &RegexMatcher) -> Option<&'a str> {
    field(input, key).filter(|s| js::found(extension, s))
}

fn existing_file(host: &impl WorkspaceFiles, workspace: &Path, relative: &str) -> Option<(PathBuf, u64)> {
    let path = host.resolve(workspace, relative).ok()?;
    let info = host.stat(&path).ok()?;
    info.is_file.then_some((path, info.size))
}

fn new_target(host: &impl WorkspaceFiles, workspace: &Path, relative: &str, source: Option<&Path>) -> Option<PathBuf> {
    let path = host.resolve(workspace, relative).ok()?;
    (Some(path.as_path()) != source && host.stat(&path).is_err()).then_some(path)
}

fn parent(path: &Path) -> &Path {
    path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."))
}

fn stem(path: &Path) -> &str {
    path.file_stem().and_then(|s| s.to_str()).unwrap_or_default()
}

/// The piano-roll creation tool.
pub struct RollTool {
    store: PathBuf,
}

pub fn roll_tools(plugin_data_root: &Path) -> [RollTool; 1] {
    [RollTool { store: store(plugin_data_root) }]
}

impl RollTool {
    pub fn descriptor(&self) -> Value {
        descriptor(ROLL_SPEC)
    }

    pub fn run(&self, input: &Value, host: &impl RollStore) -> Result<Value, String> {
        let steps = input.get("steps").map_or_else(Vec::new, parse_steps);
        let wave = string(input.get("wave"));
        let wave = if ROLL_WAVES.contains(&wave.as_str()) { &wave } else if steps.is_empty() { "saw" } else { "drums" };
        let pattern = field(input, "pattern").map_or_else(Vec::new, parse_pattern);
        let mut raw: Vec<_> = pattern.into_iter().chain(steps).filter(|note| note.at.is_finite()).map(RollNote::json).collect();
        if let Some(Value::Arr(notes)) = input.get("notes") {
            raw.extend_from_slice(notes);
        }
        let notes = clean_roll_notes(&Value::Arr(raw));
        let bpm = or_default(round(number(input.get("bpm"))), 100.0).clamp(20.0, 300.0);
        let title = field(input, "title").unwrap_or_default();
        let id = save_roll(host, &self.store, notes.iter().copied().map(RollNote::json).collect(), bpm, wave, title)?;
        let end = notes.iter().map(|n| n.at + n.len).fold(0.0, f64::max);
        let beats = number_text(round(end * 10.0) / 10.0);
        output(format!("Made a piano roll with {} notes ({beats} beats, {bpm} BPM).\nThe user sees it at #/s/sound-editor/roll/{id} — open it with open_in_chat (item: that address). It needs the Sound editor tool installed.", notes.len()))
    }
}

/// MIDI import and export with a lazily loaded editor API.
pub struct MidiTool {
    store: PathBuf,
    plugin_file: Option<PathBuf>,
}

pub fn roll_midi_tool(plugin_data_root: &Path) -> MidiTool {
    MidiTool { store: store(plugin_data_root), plugin_file: None }
}

pub fn roll_midi_tools(plugins: &impl PluginFiles, plugin_data_root: &Path) -> Vec<MidiTool> {
    plugins.file_of("sound-editor", "ui/midi.js").filter(|file| !file.as_os_str().is_empty())
        .map(|file| MidiTool { plugin_file: Some(file), ..roll_midi_tool(plugin_data_root) }).into_iter().collect()
}

impl MidiTool {
    pub fn descriptor(&self) -> Value {
        descriptor(MIDI_SPEC)
    }

    pub fn preview(&self, input: &Value) -> String {
        if field(input, "op") == Some("import") {
            let file = nullish(input.get("midi")).map_or_else(|| "a .mid file".into(), |v| string(Some(v)));
            format!("Read {file} into a new piano roll.")
        } else {
            "Write a piano roll as a .mid file.".into()
        }
    }

    pub fn run(&self, input: &Value, workspace: Option<&Path>, host: &impl MidiHost) -> Result<Value, String> {
        let Some(workspace) = workspace.filter(|path| !path.as_os_str().is_empty()) else {
            return output("roll_midi needs this chat's folder.");
        };
        let midi = host.load_midi(self.plugin_file.as_deref())?;
        match field(input, "op") {
            Some("export") => self.export(input, workspace, host, midi.as_ref()),
            Some("import") => self.import(input, workspace, host, midi.as_ref()),
            _ => output("op must be export or import."),
        }
    }

    fn export(&self, input: &Value, workspace: &Path, host: &impl MidiHost, midi: &dyn MidiApi) -> Result<Value, String> {
        let Some(id) = input.get("roll").and_then(roll_id_of) else {
            return output("Give the roll's id or address (from piano_roll).");
        };
        let Some(saved) = host.read_roll(&roll_file(&self.store, id)).ok().and_then(|s| Value::parse(&s)) else {
            return output(format!("Could not find the piano roll {id}."));
        };
        if saved == Value::Null {
            return Err("Cannot read properties of null (reading 'notes')".into());
        }
        let notes = saved.get("notes").map_or_else(Vec::new, clean_roll_notes);
        if notes.is_empty() {
            return output("That piano roll has no notes.");
        }
        let options = MidiOptions {
            bpm: or_default(number(saved.get("bpm")), 100.0),
            name: field(&saved, "title").unwrap_or_default(),
            drums: field(&saved, "wave") == Some("drums"),
        };
        let bytes = midi.notes_to_midi(&notes, options)?;
        let rel = with_extension(input, "out", &MID).unwrap_or("roll.mid");
        let Some(target) = new_target(host, workspace, rel, None) else {
            return output("Could not write there: the new file must be a .mid inside this chat's folder that does not exist yet.");
        };
        host.mkdir(parent(&target))?;
        host.write_new(&target, &bytes)?;
        output(format!("Wrote {} notes as {rel} ({} bytes).", notes.len(), bytes.len()))
    }

    fn import(&self, input: &Value, workspace: &Path, host: &impl MidiHost, midi: &dyn MidiApi) -> Result<Value, String> {
        let Some(relative) = with_extension(input, "midi", &MIDI) else {
            return output("import needs a .mid file in this chat's folder (`midi`).");
        };
        let Some((path, size)) = existing_file(host, workspace, relative) else {
            return output(format!("Could not find {relative} in this chat's folder."));
        };
        if size > MAX_MIDI_BYTES {
            return output("That MIDI file is too big to read here.");
        }
        let result = match midi.midi_to_notes(&host.read(&path)?) {
            Ok(result) => result,
            Err(error) => return output(format!("Could not read that MIDI file ({error}).")),
        };
        let title = field(input, "title").unwrap_or_else(|| stem(Path::new(relative)));
        let count = result.notes.len();
        let wave = if result.drums { "drums" } else { "saw" };
        let id = save_roll(host, &self.store, result.notes, result.bpm, wave, title)?;
        let tracks = result.tracks;
        let plural = if tracks == 1 { "" } else { "s" };
        let bpm = number_text(result.bpm);
        let dropped = if result.dropped == 0 { String::new() } else { format!(", {} outside the range left out", result.dropped) };
        output(format!("Read {count} notes from {tracks} track{plural} ({bpm} BPM{dropped}).\nThe user sees the roll at #/s/sound-editor/roll/{id} — open it with open_in_chat (item: that address)."))
    }
}

/// WAV alignment with a lazily loaded editor API.
pub struct AlignTool {
    plugin_file: Option<PathBuf>,
}

pub fn sound_align_tool() -> AlignTool {
    AlignTool { plugin_file: None }
}

pub fn sound_align_tools(plugins: &impl PluginFiles) -> Vec<AlignTool> {
    plugins.file_of("sound-editor", "ui/overdub.js").filter(|file| !file.as_os_str().is_empty())
        .map(|file| AlignTool { plugin_file: Some(file) }).into_iter().collect()
}

fn aligned_name(relative: &str) -> String {
    let path = Path::new(relative);
    let mut name = PathBuf::new();
    let joined = parent(path).join(stem(path));
    for part in joined.components() {
        match part {
            Component::CurDir => (),
            Component::ParentDir if matches!(name.components().next_back(), Some(Component::Normal(_))) => { name.pop(); }
            Component::ParentDir if name.has_root() => (),
            _ => name.push(part),
        }
    }
    if name.as_os_str().is_empty() {
        name.push(".");
    }
    format!("{}.aligned.wav", name.display())
}

impl AlignTool {
    pub fn descriptor(&self) -> Value {
        descriptor(ALIGN_SPEC)
    }

    pub fn preview(&self, input: &Value) -> String {
        let file = nullish(input.get("file")).map_or_else(|| "a .wav file".into(), |v| string(Some(v)));
        let ms = nullish(input.get("ms")).map_or_else(|| "?".into(), |v| string(Some(v)));
        format!("Move {file} by {ms} ms into a new file.")
    }

    pub fn run(&self, input: &Value, workspace: Option<&Path>, host: &impl AlignHost) -> Result<Value, String> {
        let (Some(workspace), Some(file)) = (workspace.filter(|path| !path.as_os_str().is_empty()), with_extension(input, "file", &WAV)) else {
            return output("sound_align needs a .wav file in this chat's folder.");
        };
        let ms = number(input.get("ms"));
        if !ms.is_finite() || ms == 0.0 {
            return output("Nothing to do: `ms` is the number of milliseconds to move the sound (not 0).");
        }
        let Some((path, size)) = existing_file(host, workspace, file) else {
            return output(format!("Could not find {file} in this chat's folder."));
        };
        if size > MAX_WAV_BYTES {
            return output("That file is too big to read here.");
        }
        let pcm = match host.read_wav(&host.read(&path)?) {
            Ok(pcm) => pcm,
            Err(error) => return output(format!("Could not read that WAV ({error}).")),
        };
        let api = host.load_align(self.plugin_file.as_deref())?;
        let max_shift = api.max_shift_ms();
        if ms.abs() > max_shift {
            let max = number_text(max_shift);
            return output(format!("ms is a number from -{max} to {max}."));
        }
        let channels = api.move_sound(pcm.channels, round((ms / 1000.0) * f64::from(pcm.rate)), pcm.rate)?;
        if channels.first().is_none_or(Vec::is_empty) {
            return output("Nothing would be left: the sound is shorter than the move.");
        }
        let rel = with_extension(input, "out", &WAV).map_or_else(|| aligned_name(file), str::to_owned);
        let Some(target) = new_target(host, workspace, &rel, Some(&path)) else {
            return output("Could not write the new file there (it must be a new .wav inside this chat's folder).");
        };
        host.mkdir(parent(&target))?;
        host.write_new(&target, &host.write_wav(Pcm { rate: pcm.rate, channels })?)?;
        let direction = if ms > 0.0 { "later" } else { "earlier" };
        let magnitude = number_text(ms.abs());
        output(format!("Moved the sound {magnitude} ms {direction}. Saved as {rel}."))
    }
}

fn descriptor(text: &str) -> Value {
    Value::parse(text).expect("a valid tool descriptor")
}

const ROLL_SPEC: &str = r#"{"risk":"read","spec":{"name":"piano_roll","description":"Makes a piano roll the user sees and edits in the chat (tap, drag, select several notes, play with the built-in synth; no model and no file needed) and returns its address; then call open_in_chat with that address. Give the notes either as `pattern` (short text: note names with a length in beats after a colon, spaces between, - is a rest, + makes a chord: \"C4:1 E4 G4:2 -:1 C4+E4+G4:4\"; C4 is middle C) or as `notes` ([{note: \"C4\" or 60, at: beat, len: beats, vel: 0-1}]). Pitches C0-C9, at most 512 beats and 4000 notes. title: a short name in the user's language. A drum pattern can be given as `steps` instead ({\"kick\": \"x...x...x...x...\", \"snare\": \"....x.......x...\", \"hat\": \"x.x.x.x.x.x.x.x.\"}: one character per sixteenth note, x hit, X accent, o soft, . rest; names kick snare clap hat openhat tom crash ride cowbell, or a MIDI number); it sets wave drums unless you give another, and the editor shows it as the 16/32-step sequencer. bpm 20-300, wave saw/triangle/square/sine, or drums (a built-in drum kit on the General MIDI notes: 36 kick, 38 snare, 39 clap, 42 closed hat, 46 open hat, 41/43/45/47/48/50 toms, 49 crash, 51 ride; note length is ignored).","inputSchema":{"type":"object","properties":{"title":{"type":"string"},"pattern":{"type":"string"},"steps":{"type":"object","additionalProperties":{"type":"string"},"description":"A drum pattern: drum name or MIDI number -> a string of steps (x hit, X accent, o soft, . rest), one per sixteenth."},"notes":{"type":"array","items":{"type":"object","properties":{"note":{},"at":{"type":"number"},"len":{"type":"number"},"vel":{"type":"number"}}}},"bpm":{"type":"number"},"wave":{"type":"string","enum":["saw","triangle","square","sine","drums"]}}}}}"#;

const MIDI_SPEC: &str = r#"{"risk":"write","spec":{"name":"roll_midi","description":"Move a melody between a piano roll and a MIDI file. op `export`: write the roll (`roll`: its id or address from piano_roll) as a .mid file in this chat's folder (`out`, default roll.mid). op `import`: read a .mid file of this chat's folder (`midi`) into a NEW piano roll and return its address; then call open_in_chat. Every track and channel is merged; notes outside C0-C9 are left out and counted. Never changes an existing file.","inputSchema":{"type":"object","properties":{"op":{"type":"string","enum":["export","import"]},"roll":{"type":"string","description":"export: the roll's id or address."},"midi":{"type":"string","description":"import: a .mid file in this chat's folder."},"out":{"type":"string","description":"export: the new .mid file's name."},"title":{"type":"string","description":"import: a short name for the new roll."}},"required":["op"]}}}"#;

const ALIGN_SPEC: &str = r#"{"risk":"write","spec":{"name":"sound_align","description":"Move a WAV file in time by a few milliseconds to line a recording up with a backing track: a positive `ms` moves it later (silence is added in front), a negative one earlier (the start is dropped). Up to 1000 ms. The Sound editor does the same automatically for a take recorded while the sound plays. Writes a NEW .wav; the original is never changed.","inputSchema":{"type":"object","properties":{"file":{"type":"string","description":"A .wav file in this chat's folder."},"ms":{"type":"number","description":"Milliseconds to move: positive = later, negative = earlier (-1000 to 1000)."},"out":{"type":"string","description":"Name of the new .wav (default: the name with .aligned.wav)."}},"required":["file","ms"]}}}"#;
