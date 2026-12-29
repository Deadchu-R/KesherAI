//! Piano-roll and sound alignment decisions, independent of the host.

use grep_matcher::Matcher;
use kesher_base::{js, json::Value};
use std::{path::{Path, PathBuf}, sync::LazyLock};

/// Bounds of the editor grid.
pub struct RollLimits {
    pub min_note: f64,
    pub max_note: f64,
    pub max_beats: f64,
    pub max_notes: usize,
    pub step: f64,
}

pub const ROLL_LIMITS: RollLimits = RollLimits {
    min_note: 12.0, max_note: 120.0, max_beats: 512.0, max_notes: 4000, step: 0.25,
};

/// The editor's supported waveforms, including its drum kit.
pub const ROLL_WAVES: [&str; 5] = ["saw", "triangle", "square", "sine", "drums"];

/// Extract the final component of a roll id or address.
pub fn roll_id_of(value: &Value) -> Option<&str> {
    let tail = js::trim(value.as_str()?).rsplit('/').next()?;
    matches("^[A-Za-z0-9_-]{1,40}$", false, tail).then_some(tail)
}

fn matches(pattern: &str, any_case: bool, text: &str) -> bool {
    js::pattern(pattern, any_case).is_match(text.as_bytes()).unwrap_or(false)
}

fn object<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Obj(members.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn number_text(n: f64) -> String {
    match n {
        f64::INFINITY => "Infinity".into(),
        f64::NEG_INFINITY => "-Infinity".into(),
        n if n.is_nan() => "NaN".into(),
        n => Value::number(n).write(),
    }
}

fn string(value: &Value) -> String {
    match value {
        Value::Str(s) => s.clone(),
        Value::Num(_) => number_text(value.as_f64().unwrap_or(f64::NAN)),
        Value::Arr(a) => a.iter().map(|v| if *v == Value::Null { String::new() } else { string(v) })
            .collect::<Vec<_>>().join(","),
        Value::Obj(_) => "[object Object]".into(),
        _ => value.write(),
    }
}

fn text_number(s: &str) -> f64 {
    let s = js::trim(s);
    if s.is_empty() {
        return 0.0;
    }
    if let Some(radix) = match s.as_bytes().get(..2) {
        Some(b"0x" | b"0X") => Some(16),
        Some(b"0b" | b"0B") => Some(2),
        Some(b"0o" | b"0O") => Some(8),
        _ => None,
    } {
        if s.len() == 2 {
            return f64::NAN;
        }
        return s[2..].chars().try_fold(0.0, |n, c| {
            c.to_digit(radix).map(|digit| n * f64::from(radix) + f64::from(digit))
        }).unwrap_or(f64::NAN);
    }
    match s {
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ if s.bytes().any(|b| !b"0123456789.eE+-".contains(&b)) => f64::NAN,
        _ => s.parse().unwrap_or(f64::NAN),
    }
}

fn number(value: Option<&Value>) -> f64 {
    match value {
        Some(Value::Null | Value::Bool(false)) => 0.0,
        Some(Value::Bool(true)) => 1.0,
        Some(Value::Str(s)) => text_number(s),
        Some(v @ Value::Arr(_)) => text_number(&string(v)),
        Some(v) => v.as_f64().unwrap_or(f64::NAN),
        None => f64::NAN,
    }
}

fn round(n: f64) -> f64 {
    let floor = n.floor();
    if n - floor >= 0.5 { floor + 1.0 } else { floor }
}

fn number_or(n: f64, default: f64) -> f64 {
    if n.is_nan() || n == 0.0 { default } else { n }
}

fn non_null(value: Option<&Value>) -> Option<&Value> {
    value.filter(|v| **v != Value::Null)
}

/// One note, ordered like the editor's stored JSON.
#[derive(Clone, Copy, Debug)]
pub struct RollNote {
    pub at: f64,
    pub len: f64,
    pub note: f64,
    pub vel: f64,
}

impl RollNote {
    pub fn to_json(self) -> Value {
        object([
            ("at", Value::number(self.at)), ("len", Value::number(self.len)),
            ("note", Value::number(self.note)), ("vel", Value::number(self.vel)),
        ])
    }
}

/// Read a MIDI number or note name such as C4.
pub fn parse_pitch(value: &Value) -> Option<f64> {
    if let Some(n) = value.as_f64() {
        return n.is_finite().then(|| round(n));
    }
    static NAME: LazyLock<grep_regex::RegexMatcher> =
        LazyLock::new(|| js::pattern(r"^([A-Ga-g])([#♯b♭]?)(-?[0-9])$", false));
    static NUMBER: LazyLock<grep_regex::RegexMatcher> =
        LazyLock::new(|| js::pattern(r"^[0-9]{1,3}$", false));
    let text = js::trim(value.as_str()?);
    if !NAME.is_match(text.as_bytes()).ok()? {
        return NUMBER.is_match(text.as_bytes()).ok()?.then(|| text_number(text));
    }
    let semitone = match text.as_bytes()[0].to_ascii_uppercase() {
        b'C' => 0.0, b'D' => 2.0, b'E' => 4.0, b'F' => 5.0, b'G' => 7.0,
        b'A' => 9.0, _ => 11.0,
    };
    let mut octave = &text[1..];
    let accidental = match octave.chars().next()? {
        c @ ('#' | '♯' | 'b' | '♭') => {
            octave = &octave[c.len_utf8()..];
            if matches!(c, '#' | '♯') { 1.0 } else { -1.0 }
        }
        _ => 0.0,
    };
    Some((text_number(octave) + 1.0) * 12.0 + semitone + accidental)
}

/// Read sequential notes, chords and rests from text.
pub fn parse_pattern(text: &str) -> Vec<RollNote> {
    let mut out = Vec::new();
    let mut at = 0.0;
    for token in text.split(js::js_space).filter(|s| !s.is_empty()).take(2000) {
        let mut parts = token.split(':');
        let names = parts.next().unwrap_or_default();
        let len = parts.next().map_or(1.0, text_number);
        if !len.is_finite() || len <= 0.0 {
            continue;
        }
        if names != "-" {
            for name in names.split('+') {
                if let Some(note) = parse_pitch(&Value::text(name)) {
                    out.push(RollNote { at, len, note, vel: 0.8 });
                }
            }
        }
        at += len;
    }
    out
}

/// General MIDI aliases accepted by the drum sequencer.
pub const DRUM_NAMES: [(&str, u8); 20] = [
    ("kick", 36), ("snare", 38), ("stick", 37), ("clap", 39), ("hat", 42),
    ("hihat", 42), ("closedhat", 42), ("openhat", 46), ("pedalhat", 44),
    ("tomlow", 41), ("tomlo", 41), ("tom", 45), ("tommid", 45), ("tomhigh", 48),
    ("tomhi", 48), ("crash", 49), ("ride", 51), ("tambourine", 54), ("tamb", 54),
    ("cowbell", 56),
];

fn index_key(key: &str) -> u32 {
    key.parse::<u32>().ok().filter(|n| n.to_string() == key).unwrap_or(u32::MAX)
}

/// Read up to 24 drum rows in JavaScript property order.
pub fn parse_steps(rows: &Value) -> Vec<RollNote> {
    let mut out = Vec::new();
    let Value::Obj(members) = rows else { return out };
    let mut entries: Vec<_> = members.iter().collect();
    entries.sort_by_key(|(key, _)| index_key(key));
    for (key, value) in entries.into_iter().take(24) {
        let Some(text) = value.as_str() else { continue };
        let name: String = key.to_lowercase().chars()
            .filter(|&c| !js::js_space(c) && c != '_' && c != '-').collect();
        let Some(note) = DRUM_NAMES.iter().find(|(alias, _)| *alias == name).map(|(_, n)| *n)
            .or_else(|| if matches(r"^[0-9]{2}$", false, &name) { name.parse().ok() } else { None })
            .filter(|n| (35..=59).contains(n)) else { continue };
        for (i, c) in js::head(text, 128).chars().enumerate() {
            let vel = match c { 'X' => 1.0, 'x' => 0.8, 'o' => 0.45, _ => continue };
            out.push(RollNote {
                at: i as f64 * ROLL_LIMITS.step, len: ROLL_LIMITS.step, note: f64::from(note), vel,
            });
        }
    }
    out
}

/// Clamp and sort notes, taking the first 4000 valid notes before sorting.
pub fn clean_roll_notes(list: &Value) -> Vec<RollNote> {
    match list {
        Value::Arr(items) => clean_notes(items.iter()),
        _ => Vec::new(),
    }
}

fn clean_notes<'a>(items: impl Iterator<Item = &'a Value>) -> Vec<RollNote> {
    sorted_notes(items.filter_map(read_note))
}

fn read_note(raw: &Value) -> Option<RollNote> {
    Some(RollNote {
        note: parse_pitch(raw.get("note")?)?,
        at: number(raw.get("at")),
        len: non_null(raw.get("len")).map_or(1.0, |v| number(Some(v))),
        vel: number(raw.get("vel")),
    })
}

fn sorted_notes(items: impl Iterator<Item = RollNote>) -> Vec<RollNote> {
    let limits = &ROLL_LIMITS;
    let mut notes: Vec<_> = items
        .filter(|n| n.at.is_finite() && n.len.is_finite() && n.at < limits.max_beats)
        .take(limits.max_notes)
        .map(|n| {
            let at = n.at.max(0.0);
            RollNote {
                at,
                len: n.len.max(limits.step).min(limits.max_beats - at),
                note: n.note.clamp(limits.min_note, limits.max_note),
                vel: if n.vel.is_finite() { n.vel.clamp(0.05, 1.0) } else { 0.8 },
            }
        })
        .collect();
    notes.sort_by(|a, b| a.at.total_cmp(&b.at).then_with(|| a.note.total_cmp(&b.note)));
    notes
}

const MAX_MIDI_BYTES: u64 = 4 * 1024 * 1024;
const MAX_WAV_BYTES: u64 = 200 * 1024 * 1024;

/// The metadata the tools read from a resolved path.
pub struct FileInfo {
    pub is_file: bool,
    pub size: u64,
}

/// Storage and workspace operations. The resolver must enforce workspace containment.
pub trait RollStorage {
    fn resolve(&mut self, workspace: &Path, relative: &str) -> Option<PathBuf>;
    fn stat(&mut self, path: &Path) -> Option<FileInfo>;
    fn read(&mut self, path: &Path) -> Result<Vec<u8>, String>;
    fn mkdir(&mut self, path: &Path) -> Result<(), String>;
    fn write_new(&mut self, path: &Path, bytes: &[u8]) -> Result<(), String>;
    /// Five bytes used in the editor's random roll id.
    fn roll_id_bytes(&mut self) -> Result<[u8; 5], String>;
}

/// The roll options sent to the MIDI encoder.
pub struct MidiOptions<'a> {
    pub bpm: f64,
    pub name: &'a str,
    pub drums: bool,
}

/// A MIDI file decoded by the editor's module.
pub struct DecodedMidi {
    pub notes: Vec<RollNote>,
    pub bpm: f64,
    pub tracks: usize,
    pub drums: bool,
    pub dropped: usize,
}

/// The plugin's lazy MIDI loader and codecs.
pub trait MidiHost {
    fn load_midi(&mut self, module: Option<&Path>) -> Result<(), String>;
    fn encode_midi(&mut self, notes: &[RollNote], options: MidiOptions<'_>) -> Result<Vec<u8>, String>;
    fn decode_midi(&mut self, bytes: &[u8]) -> Result<DecodedMidi, String>;
}

/// The audio format shared with the editor's WAV reader and writer.
pub struct Pcm {
    pub rate: u32,
    pub channels: Vec<Vec<f32>>,
}

/// The WAV codec and plugin's lazy overdub loader.
pub trait AlignHost {
    fn read_wav(&mut self, bytes: &[u8]) -> Result<Pcm, String>;
    fn load_align(&mut self, module: Option<&Path>) -> Result<f64, String>;
    fn move_sound(&mut self, channels: Vec<Vec<f32>>, samples: i64, rate: u32) -> Result<Vec<Vec<f32>>, String>;
    fn write_wav(&mut self, pcm: Pcm) -> Result<Vec<u8>, String>;
}

/// Find a file of an active plugin.
pub trait PluginFiles {
    fn file_of(&mut self, id: &str, relative: &str) -> Option<PathBuf>;
}

fn roll_store(root: &Path) -> PathBuf {
    root.join("sound-editor").join("storage")
}

fn notes_json(notes: impl IntoIterator<Item = RollNote>) -> Value {
    Value::Arr(notes.into_iter().map(RollNote::to_json).collect())
}

fn title_json(text: &str) -> Option<String> {
    let text = js::trim(text);
    if text.is_empty() {
        return None;
    }
    let title = js::head(text, 120);
    let mut json = Value::text(title).write();
    // JS keeps the first UTF-16 unit of a supplementary character at the cutoff.
    let split = text[title.len()..].chars().next()
        .filter(|c| c.len_utf16() == 2 && js::len(title) == 119);
    if let Some(c) = split {
        use std::fmt::Write;
        json.pop();
        let high = c.encode_utf16(&mut [0; 2])[0];
        write!(json, "\\u{high:04x}\"").expect("writing to a string");
    }
    Some(json)
}

fn save_roll(
    host: &mut impl RollStorage, store: &Path, notes: Vec<RollNote>, bpm: f64, wave: &str, title: &str,
) -> Result<String, String> {
    let mut id = String::from("r");
    for byte in host.roll_id_bytes()? {
        use std::fmt::Write;
        write!(id, "{byte:02x}").expect("writing to a string");
    }
    let mut data = object([
        ("notes", notes_json(notes)), ("bpm", Value::number(bpm)), ("wave", Value::text(wave)),
    ]).write();
    if let Some(title) = title_json(title) {
        data.pop();
        data.push_str(",\"title\":");
        data.push_str(&title);
        data.push('}');
    }
    host.mkdir(store)?;
    host.write_new(&store.join(format!("roll-{id}.json")), data.as_bytes())?;
    Ok(id)
}

fn output(text: impl Into<String>) -> Value {
    object([("output", Value::text(text))])
}

fn metadata(json: &str) -> Value {
    Value::parse(json).expect("the tool metadata is JSON")
}

fn field<'a>(input: &'a Value, key: &str) -> Option<&'a str> {
    input.get(key).and_then(Value::as_str)
}

fn display_field(input: &Value, key: &str, fallback: &str) -> String {
    non_null(input.get(key)).map_or_else(|| fallback.to_owned(), string)
}

/// A tool that creates a piano roll in the editor's storage.
pub struct PianoRollTool {
    store: PathBuf,
}

/// Return the piano roll tool for the plugin data root.
pub fn roll_tools(plugin_data_root: &Path) -> [PianoRollTool; 1] {
    [PianoRollTool { store: roll_store(plugin_data_root) }]
}

impl PianoRollTool {
    pub fn metadata(&self) -> Value {
        metadata(PIANO_ROLL_METADATA)
    }

    pub fn run(&self, input: &Value, host: &mut impl RollStorage) -> Result<Value, String> {
        let steps = input.get("steps").map_or_else(Vec::new, parse_steps);
        let default_wave = if steps.is_empty() { "saw" } else { "drums" };
        let pattern = field(input, "pattern").map_or_else(Vec::new, parse_pattern);
        let raw = match input.get("notes") {
            Some(Value::Arr(notes)) => notes.as_slice(),
            _ => &[],
        };
        let notes = sorted_notes(pattern.into_iter().chain(steps).chain(raw.iter().filter_map(read_note)));
        let bpm = number_or(round(number(input.get("bpm"))), 100.0).clamp(20.0, 300.0);
        let wave = input.get("wave").map(string).filter(|w| ROLL_WAVES.contains(&w.as_str()));
        let end = notes.iter().map(|n| n.at + n.len).fold(0.0, f64::max);
        let count = notes.len();
        let title = field(input, "title").unwrap_or_default();
        let id = save_roll(host, &self.store, notes, bpm, wave.as_deref().unwrap_or(default_wave), title)?;
        let end = number_text(round(end * 10.0) / 10.0);
        let bpm = number_text(bpm);
        Ok(output(format!("Made a piano roll with {count} notes ({end} beats, {bpm} BPM).\nThe user sees it at #/s/sound-editor/roll/{id} — open it with open_in_chat (item: that address). It needs the Sound editor tool installed.")))
    }
}

/// The tool that imports and exports MIDI files.
pub struct RollMidiTool {
    store: PathBuf,
    module: Option<PathBuf>,
}

/// Build a tool with a directly provided MIDI loader.
pub fn roll_midi_tool(plugin_data_root: &Path) -> RollMidiTool {
    RollMidiTool { store: roll_store(plugin_data_root), module: None }
}

/// Offer MIDI only when the Sound editor plugin supplies its module.
pub fn roll_midi_tools(plugins: &mut impl PluginFiles, plugin_data_root: &Path) -> Vec<RollMidiTool> {
    plugins.file_of("sound-editor", "ui/midi.js").filter(|p| !p.as_os_str().is_empty())
        .map(|module| RollMidiTool { store: roll_store(plugin_data_root), module: Some(module) })
        .into_iter().collect()
}

impl RollMidiTool {
    pub fn metadata(&self) -> Value {
        metadata(ROLL_MIDI_METADATA)
    }

    pub fn preview(&self, input: &Value) -> String {
        if field(input, "op") == Some("import") {
            format!("Read {} into a new piano roll.", display_field(input, "midi", "a .mid file"))
        } else {
            "Write a piano roll as a .mid file.".into()
        }
    }

    pub fn run(
        &self, input: &Value, workspace: Option<&Path>, host: &mut (impl RollStorage + MidiHost),
    ) -> Result<Value, String> {
        let Some(workspace) = workspace.filter(|p| !p.as_os_str().is_empty()) else {
            return Ok(output("roll_midi needs this chat's folder."));
        };
        host.load_midi(self.module.as_deref())?;
        match field(input, "op") {
            Some("export") => self.export(input, workspace, host),
            Some("import") => self.import(input, workspace, host),
            _ => Ok(output("op must be export or import.")),
        }
    }

    fn export(
        &self, input: &Value, workspace: &Path, host: &mut (impl RollStorage + MidiHost),
    ) -> Result<Value, String> {
        let Some(id) = input.get("roll").and_then(roll_id_of) else {
            return Ok(output("Give the roll's id or address (from piano_roll)."));
        };
        let saved = host.read(&self.store.join(format!("roll-{id}.json"))).ok()
            .and_then(|bytes| Value::parse(&String::from_utf8_lossy(&bytes)));
        let Some(saved) = saved else {
            return Ok(output(format!("Could not find the piano roll {id}.")));
        };
        if saved == Value::Null {
            return Err("Cannot read properties of null (reading 'notes')".into());
        }
        let notes = saved.get("notes").map_or_else(Vec::new, clean_roll_notes);
        if notes.is_empty() {
            return Ok(output("That piano roll has no notes."));
        }
        let bytes = host.encode_midi(&notes, MidiOptions {
            bpm: number_or(number(saved.get("bpm")), 100.0),
            name: field(&saved, "title").unwrap_or_default(),
            drums: field(&saved, "wave") == Some("drums"),
        })?;
        let relative = field(input, "out").filter(|s| matches(r"\.mid$", true, s)).unwrap_or("roll.mid");
        let target = host.resolve(workspace, relative).filter(|p| host.stat(p).is_none());
        let Some(target) = target else {
            return Ok(output("Could not write there: the new file must be a .mid inside this chat's folder that does not exist yet."));
        };
        write_file(host, &target, &bytes)?;
        Ok(output(format!("Wrote {} notes as {relative} ({} bytes).", notes.len(), bytes.len())))
    }

    fn import(
        &self, input: &Value, workspace: &Path, host: &mut (impl RollStorage + MidiHost),
    ) -> Result<Value, String> {
        let Some(relative) = field(input, "midi").filter(|s| matches(r"\.midi?$", true, s)) else {
            return Ok(output("import needs a .mid file in this chat's folder (`midi`)."));
        };
        let Some((path, size)) = existing_file(host, workspace, relative) else {
            return Ok(output(format!("Could not find {relative} in this chat's folder.")));
        };
        if size > MAX_MIDI_BYTES {
            return Ok(output("That MIDI file is too big to read here."));
        }
        let bytes = host.read(&path)?;
        let decoded = match host.decode_midi(&bytes) {
            Ok(decoded) => decoded,
            Err(error) => return Ok(output(format!("Could not read that MIDI file ({error})."))),
        };
        let title = field(input, "title").unwrap_or_else(|| stem(relative));
        let count = decoded.notes.len();
        let tracks = decoded.tracks;
        let plural = if tracks == 1 { "" } else { "s" };
        let bpm = number_text(decoded.bpm);
        let dropped = if decoded.dropped == 0 { String::new() } else {
            format!(", {} outside the range left out", decoded.dropped)
        };
        let wave = if decoded.drums { "drums" } else { "saw" };
        let id = save_roll(host, &self.store, decoded.notes, decoded.bpm, wave, title)?;
        Ok(output(format!("Read {count} notes from {tracks} track{plural} ({bpm} BPM{dropped}).\nThe user sees the roll at #/s/sound-editor/roll/{id} — open it with open_in_chat (item: that address).")))
    }
}

fn existing_file(host: &mut impl RollStorage, workspace: &Path, relative: &str) -> Option<(PathBuf, u64)> {
    let path = host.resolve(workspace, relative)?;
    let info = host.stat(&path)?;
    info.is_file.then_some((path, info.size))
}

fn write_file(host: &mut impl RollStorage, path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| Path::new("."));
    host.mkdir(parent)?;
    host.write_new(path, bytes)
}

fn stem(path: &str) -> &str {
    Path::new(path).file_stem().and_then(|p| p.to_str()).unwrap_or_default()
}

fn aligned_name(file: &str) -> String {
    use std::path::Component;
    let mut clean = PathBuf::new();
    if let Some(parent) = Path::new(file).parent() {
        for part in parent.components() {
            match part {
                Component::CurDir => {}
                Component::ParentDir if matches!(clean.components().next_back(), Some(Component::Normal(_))) => {
                    clean.pop();
                }
                Component::ParentDir if clean.has_root() => {}
                _ => clean.push(part),
            }
        }
    }
    clean.push(format!("{}.aligned.wav", stem(file)));
    clean.to_string_lossy().into_owned()
}

/// The tool that shifts WAV audio in time.
pub struct SoundAlignTool {
    module: Option<PathBuf>,
}

/// Build a tool with a directly provided overdub loader.
pub fn sound_align_tool() -> SoundAlignTool {
    SoundAlignTool { module: None }
}

/// Offer alignment only when the Sound editor plugin supplies its module.
pub fn sound_align_tools(plugins: &mut impl PluginFiles) -> Vec<SoundAlignTool> {
    plugins.file_of("sound-editor", "ui/overdub.js").filter(|p| !p.as_os_str().is_empty())
        .map(|module| SoundAlignTool { module: Some(module) }).into_iter().collect()
}

impl SoundAlignTool {
    pub fn metadata(&self) -> Value {
        metadata(SOUND_ALIGN_METADATA)
    }

    pub fn preview(&self, input: &Value) -> String {
        format!("Move {} by {} ms into a new file.",
            display_field(input, "file", "a .wav file"), display_field(input, "ms", "?"))
    }

    pub fn run(
        &self, input: &Value, workspace: Option<&Path>, host: &mut (impl RollStorage + AlignHost),
    ) -> Result<Value, String> {
        let file = field(input, "file").filter(|file| matches(r"\.wav$", true, file));
        let workspace = workspace.filter(|p| !p.as_os_str().is_empty());
        let (Some(workspace), Some(file)) = (workspace, file) else {
            return Ok(output("sound_align needs a .wav file in this chat's folder."));
        };
        let ms = number(input.get("ms"));
        if !ms.is_finite() || ms == 0.0 {
            return Ok(output("Nothing to do: `ms` is the number of milliseconds to move the sound (not 0)."));
        }
        let Some((path, size)) = existing_file(host, workspace, file) else {
            return Ok(output(format!("Could not find {file} in this chat's folder.")));
        };
        if size > MAX_WAV_BYTES {
            return Ok(output("That file is too big to read here."));
        }
        let bytes = host.read(&path)?;
        let pcm = match host.read_wav(&bytes) {
            Ok(pcm) => pcm,
            Err(error) => return Ok(output(format!("Could not read that WAV ({error})."))),
        };
        let max = host.load_align(self.module.as_deref())?;
        if ms.abs() > max {
            let max = number_text(max);
            return Ok(output(format!("ms is a number from -{max} to {max}.")));
        }
        let samples = round((ms / 1000.0) * f64::from(pcm.rate)) as i64;
        let channels = host.move_sound(pcm.channels, samples, pcm.rate)?;
        if channels.first().is_none_or(Vec::is_empty) {
            return Ok(output("Nothing would be left: the sound is shorter than the move."));
        }
        let relative = field(input, "out").filter(|out| matches(r"\.wav$", true, out))
            .map_or_else(|| aligned_name(file), str::to_owned);
        let target = host.resolve(workspace, &relative).filter(|p| *p != path && host.stat(p).is_none());
        let Some(target) = target else {
            return Ok(output("Could not write the new file there (it must be a new .wav inside this chat's folder)."));
        };
        let parent = target.parent().unwrap_or_else(|| Path::new("."));
        host.mkdir(parent)?;
        let bytes = host.write_wav(Pcm { rate: pcm.rate, channels })?;
        host.write_new(&target, &bytes)?;
        let direction = if ms > 0.0 { "later" } else { "earlier" };
        Ok(output(format!("Moved the sound {} ms {direction}. Saved as {relative}.", number_text(ms.abs()))))
    }
}

const PIANO_ROLL_METADATA: &str = r#"{
    "risk": "read",
    "spec": {
        "name": "piano_roll",
        "description": "Makes a piano roll the user sees and edits in the chat (tap, drag, select several notes, play with the built-in synth; no model and no file needed) and returns its address; then call open_in_chat with that address. Give the notes either as `pattern` (short text: note names with a length in beats after a colon, spaces between, - is a rest, + makes a chord: \"C4:1 E4 G4:2 -:1 C4+E4+G4:4\"; C4 is middle C) or as `notes` ([{note: \"C4\" or 60, at: beat, len: beats, vel: 0-1}]). Pitches C0-C9, at most 512 beats and 4000 notes. title: a short name in the user's language. A drum pattern can be given as `steps` instead ({\"kick\": \"x...x...x...x...\", \"snare\": \"....x.......x...\", \"hat\": \"x.x.x.x.x.x.x.x.\"}: one character per sixteenth note, x hit, X accent, o soft, . rest; names kick snare clap hat openhat tom crash ride cowbell, or a MIDI number); it sets wave drums unless you give another, and the editor shows it as the 16/32-step sequencer. bpm 20-300, wave saw/triangle/square/sine, or drums (a built-in drum kit on the General MIDI notes: 36 kick, 38 snare, 39 clap, 42 closed hat, 46 open hat, 41/43/45/47/48/50 toms, 49 crash, 51 ride; note length is ignored).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": {
                    "type": "string"
                },
                "pattern": {
                    "type": "string"
                },
                "steps": {
                    "type": "object",
                    "additionalProperties": {
                        "type": "string"
                    },
                    "description": "A drum pattern: drum name or MIDI number -> a string of steps (x hit, X accent, o soft, . rest), one per sixteenth."
                },
                "notes": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "note": {},
                            "at": {
                                "type": "number"
                            },
                            "len": {
                                "type": "number"
                            },
                            "vel": {
                                "type": "number"
                            }
                        }
                    }
                },
                "bpm": {
                    "type": "number"
                },
                "wave": {
                    "type": "string",
                    "enum": [
                        "saw",
                        "triangle",
                        "square",
                        "sine",
                        "drums"
                    ]
                }
            }
        }
    }
}"#;

const ROLL_MIDI_METADATA: &str = r#"{
    "risk": "write",
    "spec": {
        "name": "roll_midi",
        "description": "Move a melody between a piano roll and a MIDI file. op `export`: write the roll (`roll`: its id or address from piano_roll) as a .mid file in this chat's folder (`out`, default roll.mid). op `import`: read a .mid file of this chat's folder (`midi`) into a NEW piano roll and return its address; then call open_in_chat. Every track and channel is merged; notes outside C0-C9 are left out and counted. Never changes an existing file.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "op": {
                    "type": "string",
                    "enum": [
                        "export",
                        "import"
                    ]
                },
                "roll": {
                    "type": "string",
                    "description": "export: the roll's id or address."
                },
                "midi": {
                    "type": "string",
                    "description": "import: a .mid file in this chat's folder."
                },
                "out": {
                    "type": "string",
                    "description": "export: the new .mid file's name."
                },
                "title": {
                    "type": "string",
                    "description": "import: a short name for the new roll."
                }
            },
            "required": [
                "op"
            ]
        }
    }
}"#;

const SOUND_ALIGN_METADATA: &str = r#"{
    "risk": "write",
    "spec": {
        "name": "sound_align",
        "description": "Move a WAV file in time by a few milliseconds to line a recording up with a backing track: a positive `ms` moves it later (silence is added in front), a negative one earlier (the start is dropped). Up to 1000 ms. The Sound editor does the same automatically for a take recorded while the sound plays. Writes a NEW .wav; the original is never changed.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "file": {
                    "type": "string",
                    "description": "A .wav file in this chat's folder."
                },
                "ms": {
                    "type": "number",
                    "description": "Milliseconds to move: positive = later, negative = earlier (-1000 to 1000)."
                },
                "out": {
                    "type": "string",
                    "description": "Name of the new .wav (default: the name with .aligned.wav)."
                }
            },
            "required": [
                "file",
                "ms"
            ]
        }
    }
}"#;
