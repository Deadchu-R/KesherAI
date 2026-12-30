//! Decisions and WAV handling shared by the Sound editor's chat tools.

use kesher_base::js::{found, pattern};
use kesher_base::json::Value;
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;

pub const MAX_BYTES: u64 = 200 * 1024 * 1024;
const MAX_FRAMES: usize = 44100 * 60 * 20;

/// WAV samples stored as one array per channel.
#[derive(Clone, Debug, PartialEq)]
pub struct Pcm {
    pub rate: u32,
    pub channels: Vec<Vec<f32>>,
}

impl Pcm {
    fn frames(&self) -> usize {
        self.channels.first().map_or(0, Vec::len)
    }
}

struct Format {
    kind: u16,
    channels: usize,
    rate: u32,
    bits: u16,
}

fn le16(bytes: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes(bytes[offset..offset + 2].try_into().unwrap())
}

fn le32(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}

/// Decodes a RIFF/WAVE file with integer PCM or floating-point samples.
pub fn read_wav(bytes: &[u8]) -> Result<Pcm, WavError> {
    if bytes.len() < 44 || &bytes[..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err(WavError::Invalid("not a WAV file".into()));
    }
    let mut format = None;
    let mut offset = 12;
    while bytes.len().saturating_sub(offset) >= 8 {
        let tag = &bytes[offset..offset + 4];
        let size = le32(bytes, offset + 4) as usize;
        let body = offset + 8;
        if tag == b"fmt " && bytes.len() - body >= 16 {
            let mut kind = le16(bytes, body);
            if kind == 0xfffe && size >= 26 {
                if bytes.len() - body < 26 {
                    return Err(WavError::TruncatedFormat);
                }
                kind = le16(bytes, body + 24);
            }
            format = Some(Format {
                kind,
                channels: le16(bytes, body + 2).into(),
                rate: le32(bytes, body + 4),
                bits: le16(bytes, body + 14),
            });
        } else if let (b"data", Some(format)) = (tag, &format) {
            return decode(format, &bytes[body..body + size.min(bytes.len() - body)])
                .map_err(WavError::Invalid);
        }
        offset = body.saturating_add(size).saturating_add(size % 2);
    }
    Err(WavError::Invalid("no sound data found".into()))
}

/// A rejected WAV, or the bounds error thrown for a truncated extensible format.
#[derive(Debug, PartialEq, Eq)]
pub enum WavError {
    Invalid(String),
    TruncatedFormat,
}

fn decode(format: &Format, data: &[u8]) -> Result<Pcm, String> {
    let Format { kind, channels, rate, bits } = *format;
    let sample: fn(&[u8]) -> f32 = match (kind, bits) {
        (1, 8) => |b| (f32::from(b[0]) - 128.0) / 128.0,
        (1, 16) => |b| f32::from(i16::from_le_bytes(b.try_into().unwrap())) / 32768.0,
        (1, 24) => |b| (i32::from_le_bytes([0, b[0], b[1], b[2]]) >> 8) as f32 / 8388608.0,
        (1, 32) => |b| i32::from_le_bytes(b.try_into().unwrap()) as f32 / 2147483648.0,
        (3, 32) => |b| f32::from_le_bytes(b.try_into().unwrap()),
        (3, 64) => |b| f64::from_le_bytes(b.try_into().unwrap()) as f32,
        _ => {
            let name = match kind {
                1 => "PCM".into(),
                3 => "float".into(),
                _ => format!("type {kind}"),
            };
            return Err(format!("unsupported format ({name}, {bits} bit)"));
        }
    };
    if !(1..=8).contains(&channels) || !(1000..=400000).contains(&rate) {
        return Err("unusual channel count or rate".into());
    }
    let width = usize::from(bits / 8);
    let frames = data.len() / (width * channels);
    if frames > MAX_FRAMES {
        return Err("too long (over 20 minutes)".into());
    }
    let mut output = vec![Vec::new(); channels];
    for channel in &mut output {
        channel.reserve_exact(frames);
    }
    for frame in data.chunks_exact(width * channels) {
        for (channel, bytes) in output.iter_mut().zip(frame.chunks_exact(width)) {
            channel.push(sample(bytes));
        }
    }
    Ok(Pcm { rate, channels: output })
}

/// Writes interleaved 16-bit PCM, clipping samples to full scale.
pub fn write_wav(pcm: &Pcm) -> Vec<u8> {
    let channels = pcm.channels.len();
    let data_len = pcm.frames() * channels * 2;
    let mut out = Vec::with_capacity(44 + data_len);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36_u32.wrapping_add(data_len as u32)).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    for (value, width) in [
        (16, 4), (1, 2), (channels as u32, 2), (pcm.rate, 4),
        (pcm.rate.wrapping_mul(channels as u32).wrapping_mul(2), 4),
        ((channels * 2) as u32, 2), (16, 2),
    ] {
        out.extend_from_slice(&value.to_le_bytes()[..width]);
    }
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data_len as u32).to_le_bytes());
    for frame in 0..pcm.frames() {
        for channel in &pcm.channels {
            let x = f64::from(channel.get(frame).copied().unwrap_or(0.0)).clamp(-1.0, 1.0);
            let scaled = x * if x < 0.0 { 32768.0 } else { 32767.0 };
            out.extend_from_slice(&((scaled + 0.5).floor() as i16).to_le_bytes());
        }
    }
    out
}

/// One track passed to the editor's mixer, at frame zero.
pub struct AutomationTrack<'a> {
    pub samples: &'a [Vec<f32>],
    pub at: usize,
    pub vol: Option<&'a [Value]>,
    pub pan: Option<&'a [Value]>,
}

pub trait AutomateApi {
    fn points_from_user(&self, list: Option<&Value>, kind: &str, rate: u32, len: usize) -> Vec<Value>;

    /// Mixes the whole base range with master gain 1 and clipping disabled.
    fn mix(&self, base: Vec<Vec<f32>>, track: AutomationTrack<'_>) -> Vec<Vec<f32>>;
}

pub struct AutomationResult {
    pub pcm: Pcm,
    pub vol: usize,
    pub pan: usize,
}

/// Applies the provided volume and pan curves to a sound.
pub fn automate_pcm(api: &dyn AutomateApi, pcm: &Pcm, input: &Value) -> Result<AutomationResult, String> {
    let len = pcm.frames();
    if len == 0 {
        return Err("that sound is empty".into());
    }
    let vol = api.points_from_user(input.get("volume"), "vol", pcm.rate, len);
    let pan = api.points_from_user(input.get("pan"), "pan", pcm.rate, len);
    if vol.is_empty() && pan.is_empty() {
        return Err("give at least one point in \u{60}volume\u{60} or \u{60}pan\u{60} ({ t: seconds, v: percent })".into());
    }
    if !pan.is_empty() && pcm.channels.len() != 2 {
        return Err("pan needs a stereo (two channel) sound".into());
    }
    let channels = api.mix(
        vec![vec![0.0; len]; pcm.channels.len()],
        AutomationTrack {
            samples: &pcm.channels,
            at: 0,
            vol: (!vol.is_empty()).then_some(&vol),
            pan: (!pan.is_empty()).then_some(&pan),
        },
    );
    Ok(AutomationResult { pcm: Pcm { rate: pcm.rate, channels }, vol: vol.len(), pan: pan.len() })
}

pub trait EffectsApi {
    fn effects(&self) -> &[&str];

    fn apply_effect(
        &self, name: &str, channels: &mut [Vec<f32>], stretch: std::ops::Range<usize>,
        rate: u32, options: &Value,
    ) -> bool;
}

pub struct EffectResult {
    pub pcm: Pcm,
    pub applied: Vec<String>,
    pub notes: Vec<String>,
}

fn finite(input: &Value, name: &str) -> Option<f64> {
    input.get(name).and_then(Value::as_f64).filter(|n| n.is_finite())
}

fn effect_options(input: &Value) -> Value {
    let group = |fields: &[(&str, &str, f64)]| {
        Value::Obj(fields.iter().filter_map(|&(key, name, scale)| {
            let number = finite(input, name)?;
            Some((key.into(), Value::number(number * scale)))
        }).collect())
    };
    Value::Obj(vec![
        ("gate".into(), group(&[("threshold", "gate_threshold", 1.0)])),
        ("deess".into(), group(&[("threshold", "deess_threshold", 1.0)])),
        ("limiter".into(), group(&[("ceiling", "limiter_ceiling", 1.0)])),
        ("chorus".into(), group(&[
            ("mix", "chorus_mix", 1.0), ("rate", "chorus_rate", 10.0), ("depth", "chorus_depth", 1.0),
        ])),
        ("widen".into(), group(&[("amount", "width", 1.0)])),
    ])
}

/// Applies each requested effect once and in input order, to a copy of the sound.
pub fn effect_pcm(api: &dyn EffectsApi, pcm: &Pcm, input: &Value) -> Result<EffectResult, String> {
    let len = pcm.frames();
    if len == 0 {
        return Err("that sound is empty".into());
    }
    let asked = match input.get("effects") {
        Some(Value::Arr(items)) => items.as_slice(),
        Some(value @ Value::Str(_)) => std::slice::from_ref(value),
        _ => &[],
    };
    let mut names = Vec::new();
    for name in asked.iter().filter_map(Value::as_str) {
        if !names.contains(&name) {
            names.push(name);
        }
    }
    let known = api.effects();
    if names.is_empty() {
        return Err(format!("give at least one effect in \u{60}effects\u{60} ({})", known.join(", ")));
    }
    let unknown: Vec<_> = names.iter().copied().filter(|name| !known.contains(name)).take(3).collect();
    if !unknown.is_empty() {
        return Err(format!("unknown effect {} (choose from {})", unknown.join(", "), known.join(", ")));
    }
    let rate = f64::from(pcm.rate);
    let frame = |key, default| {
        let seconds = finite(input, key).map_or(default, |n| n.max(0.0));
        let frame = seconds * rate;
        let whole = frame.floor();
        (whole + f64::from(frame - whole >= 0.5)).min(len as f64) as usize
    };
    let stretch = frame("start", 0.0)..frame("end", len as f64 / rate);
    if stretch.is_empty() {
        return Err("the stretch is empty (check \u{60}start\u{60} and \u{60}end\u{60}, in seconds)".into());
    }
    let options = effect_options(input);
    let mut pcm = pcm.clone();
    let mut applied = Vec::new();
    let mut notes = Vec::new();
    for name in names {
        if name == "widen" && pcm.channels.len() != 2 {
            notes.push("widen needs a stereo (two channel) sound, so it was skipped".into());
        } else {
            api.apply_effect(name, &mut pcm.channels, stretch.clone(), pcm.rate, &options);
            applied.push(name.into());
        }
    }
    Ok(EffectResult { pcm, applied, notes })
}

pub struct FileInfo {
    pub size: u64,
    pub is_file: bool,
}

/// Workspace I/O. The resolver must enforce confinement, including symlinks.
pub trait SoundWorkspace {
    fn resolve(&self, workspace: &str, relative: &str) -> Option<PathBuf>;
    fn stat(&self, path: &Path) -> Option<FileInfo>;
    fn read(&self, path: &Path) -> Result<Vec<u8>, String>;
    fn mkdir_recursive(&self, path: &Path) -> Result<(), String>;
    fn write_new(&self, path: &Path, bytes: &[u8]) -> Result<(), String>;
}

/// Supplies the editor APIs, with plugin paths when an active plugin provided them.
pub trait SoundLoader {
    fn load_automation(&self, paths: Option<(&str, &str)>) -> Result<Box<dyn AutomateApi + '_>, String>;
    fn load_effects(&self, path: Option<&str>) -> Result<Box<dyn EffectsApi + '_>, String>;
}

pub trait SoundPluginFiles {
    fn file_of(&self, id: &str, relative: &str) -> Option<String>;
}

enum ToolKind {
    Automate(Option<(String, String)>),
    Effect(Option<String>),
}

pub struct SoundTool(ToolKind);

/// Builds the automation tool with an injected loader.
pub fn sound_automate_tool() -> SoundTool {
    SoundTool(ToolKind::Automate(None))
}

/// Builds the effects tool with an injected loader.
pub fn sound_effect_tool() -> SoundTool {
    SoundTool(ToolKind::Effect(None))
}

/// Offers automation when both editor scripts are available.
pub fn sound_automate_tools(plugins: &dyn SoundPluginFiles) -> Vec<SoundTool> {
    let mixer = plugins.file_of("sound-editor", "ui/mixer.js").filter(|path| !path.is_empty());
    let auto = plugins.file_of("sound-editor", "ui/automation.js").filter(|path| !path.is_empty());
    mixer.zip(auto).map(|paths| SoundTool(ToolKind::Automate(Some(paths)))).into_iter().collect()
}

/// Offers effects when the editor's effects script is available.
pub fn sound_effect_tools(plugins: &dyn SoundPluginFiles) -> Vec<SoundTool> {
    plugins.file_of("sound-editor", "ui/effects.js").filter(|path| !path.is_empty())
        .map(|path| SoundTool(ToolKind::Effect(Some(path)))).into_iter().collect()
}

fn js_string(value: &Value) -> String {
    match value {
        Value::Str(v) => v.clone(),
        Value::Arr(items) => js_join(items, ","),
        Value::Obj(_) => "[object Object]".into(),
        Value::Num(_) => value.as_f64().map_or_else(|| value.write(), |n| {
            if n.is_infinite() {
                if n.is_sign_negative() { "-Infinity".into() } else { "Infinity".into() }
            } else {
                Value::number(n).write()
            }
        }),
        _ => value.write(),
    }
}

fn js_join(items: &[Value], separator: &str) -> String {
    items.iter().map(|item| {
        if *item == Value::Null { String::new() } else { js_string(item) }
    }).collect::<Vec<_>>().join(separator)
}

fn is_wav(file: &str) -> bool {
    static WAV: LazyLock<grep_regex::RegexMatcher> = LazyLock::new(|| pattern(r"\.wav$", true));
    found(&WAV, file)
}

fn default_output(file: &str, suffix: &str) -> String {
    let file = Path::new(file);
    // Node's join normalizes the directory before the final suffix is appended.
    let mut joined = PathBuf::new();
    let stem = Path::new(file.file_stem().unwrap_or_default());
    for part in file.parent().unwrap_or_else(|| Path::new("")).components().chain(stem.components()) {
        match part {
            Component::CurDir => {}
            Component::ParentDir if joined.file_name().is_some_and(|part| part != "..") => { joined.pop(); }
            Component::ParentDir if joined.has_root() => {}
            _ => joined.push(part),
        }
    }
    format!("{}.{suffix}.wav", joined.display())
}

impl SoundTool {
    pub fn name(&self) -> &'static str {
        match self.0 {
            ToolKind::Automate(_) => "sound_automate",
            ToolKind::Effect(_) => "sound_effect",
        }
    }

    pub fn risk(&self) -> &'static str {
        "write"
    }

    /// The model-facing descriptor, with the same field order as the TypeScript tool.
    pub fn spec(&self) -> Value {
        let (description, schema) = match self.0 {
            ToolKind::Automate(_) => (AUTOMATE_DESCRIPTION, automation_schema()),
            ToolKind::Effect(_) => (EFFECT_DESCRIPTION, effect_schema()),
        };
        Value::Obj(vec![
            ("name".into(), Value::text(self.name())),
            ("description".into(), Value::text(description)),
            ("inputSchema".into(), schema),
        ])
    }

    pub fn preview(&self, input: &Value) -> String {
        let file = match input.get("file") {
            None | Some(Value::Null) => "a .wav file".into(),
            Some(file) => js_string(file),
        };
        match self.0 {
            ToolKind::Automate(_) => format!("Draw volume/pan automation over {file} into a new file."),
            ToolKind::Effect(_) => {
                let effects = match input.get("effects") {
                    Some(Value::Arr(items)) => js_join(&items[..items.len().min(4)], ", "),
                    _ => "effects".into(),
                };
                format!("Put {effects} on {file} into a new file.")
            }
        }
    }

    /// Runs the tool with confined workspace I/O and lazily loaded editor APIs.
    pub fn run(
        &self, input: &Value, workspace: Option<&str>, io: &dyn SoundWorkspace, loader: &dyn SoundLoader,
    ) -> Result<String, String> {
        let file = input.get("file").and_then(Value::as_str).filter(|name| is_wav(name));
        let (Some(workspace), Some(file)) = (workspace.filter(|path| !path.is_empty()), file) else {
            return Ok(format!("{} needs a .wav file in this chat's folder.", self.name()));
        };
        let source = io.resolve(workspace, file)
            .and_then(|path| io.stat(&path).filter(|info| info.is_file).map(|info| (path, info.size)));
        let Some((path, size)) = source else {
            return Ok(format!("Could not find {file} in this chat's folder."));
        };
        if size > MAX_BYTES {
            return Ok("That file is too big to read here.".into());
        }
        let pcm = match read_wav(&io.read(&path)?) {
            Ok(pcm) => pcm,
            Err(WavError::Invalid(error)) => return Ok(format!("Could not read that WAV ({error}).")),
            Err(WavError::TruncatedFormat) => return Err("Offset is outside the bounds of the DataView".into()),
        };
        let (suffix, result) = match &self.0 {
            ToolKind::Automate(paths) => {
                let api = loader.load_automation(paths.as_ref().map(|(mixer, auto)| (mixer.as_str(), auto.as_str())))?;
                ("auto", automate_pcm(api.as_ref(), &pcm, input).map(|result| {
                    let points = |n, label| format!("{n} {label} point{}", if n == 1 { "" } else { "s" });
                    let mut labels = Vec::new();
                    if result.vol != 0 { labels.push(points(result.vol, "volume")); }
                    if result.pan != 0 { labels.push(points(result.pan, "pan")); }
                    (result.pcm, labels.join(" and "), String::new())
                }))
            }
            ToolKind::Effect(path) => {
                let api = loader.load_effects(path.as_deref())?;
                ("fx", effect_pcm(api.as_ref(), &pcm, input).map(|result| {
                    let applied = if result.applied.is_empty() { "nothing".into() } else { result.applied.join(", ") };
                    let note = if result.notes.is_empty() { String::new() } else { format!(" Note: {}.", result.notes.join("; ")) };
                    (result.pcm, applied, note)
                }))
            }
        };
        let (pcm, applied, note) = match result {
            Ok(result) => result,
            Err(error) => return Ok(format!("Nothing written: {error}.")),
        };
        let relative = input.get("out").and_then(Value::as_str).filter(|name| is_wav(name))
            .map_or_else(|| default_output(file, suffix), str::to_owned);
        let target = io.resolve(workspace, &relative)
            .filter(|target| target != &path && io.stat(target).is_none());
        let Some(target) = target else {
            return Ok("Could not write the new file there (it must be a new .wav inside this chat's folder).".into());
        };
        io.mkdir_recursive(target.parent().unwrap_or_else(|| Path::new(".")))?;
        io.write_new(&target, &write_wav(&pcm))?;
        Ok(format!("Applied {applied}. Saved as {relative}.{note}"))
    }
}

const AUTOMATE_DESCRIPTION: &str = "Draw volume and/or pan curves over a WAV file, like the Sound editor's automation lanes, and write a NEW .wav. `volume`: points { t: seconds, v: percent 0-200 (100 = as recorded) }, e.g. a fade-in is [{t:0,v:0},{t:2,v:100}]. `pan`: points { t, v: -100 (left) … 100 (right) }, stereo files only. Between points the line is straight, or an S with ease:true; before the first and after the last point the value is held. Works on a 16/24/32-bit or float WAV in this chat's folder; the original is never changed.";
const EFFECT_DESCRIPTION: &str = "Put effects on a WAV file, as the Sound editor's Effects list does, and write a NEW .wav. `effects` is a list, applied in order: lowCut (rumble), highCut (hiss), bass, treble, voice (clearer voice), compress (even out the volume), reverb (room), gate (quiet the hiss between words), deess (soften harsh S), limiter (no peak above -1 dBFS; good last in the list), chorus (thicker sound), widen (wider stereo; stereo files only). Optional `start` and `end` (seconds) limit it to a stretch. The original is left as it is.";

fn field(kind: &str, description: &str) -> Value {
    Value::Obj(vec![("type".into(), Value::text(kind)), ("description".into(), Value::text(description))])
}

fn schema(properties: Vec<(String, Value)>, required: &[&str]) -> Value {
    Value::Obj(vec![
        ("type".into(), Value::text("object")),
        ("properties".into(), Value::Obj(properties)),
        ("required".into(), Value::Arr(required.iter().map(|name| Value::text(*name)).collect())),
    ])
}

fn automation_schema() -> Value {
    let points = Value::Obj(vec![
        ("type".into(), Value::text("array")),
        ("items".into(), schema(vec![
            ("t".into(), field("number", "Seconds from the start.")),
            ("v".into(), Value::Obj(vec![("type".into(), Value::text("number"))])),
            ("ease".into(), field("boolean", "A smooth S up to the next point (default a straight line).")),
        ], &["t", "v"])),
    ]);
    schema(vec![
        ("file".into(), field("string", "A .wav file in this chat's folder.")),
        ("volume".into(), points.clone()),
        ("pan".into(), points),
        ("out".into(), field("string", "Name of the new .wav (default: the name with .auto.wav).")),
    ], &["file"])
}

fn effect_schema() -> Value {
    let mut properties = vec![
        ("file".into(), field("string", "A .wav file in this chat's folder.")),
        ("effects".into(), Value::Obj(vec![
            ("type".into(), Value::text("array")),
            ("items".into(), Value::Obj(vec![("type".into(), Value::text("string"))])),
            ("description".into(), Value::text("Effect names, in the order to apply them.")),
        ])),
    ];
    properties.extend([
        ("start", "Where the stretch starts, in seconds (default 0)."),
        ("end", "Where it ends (default the end of the sound)."),
        ("gate_threshold", "The noise gate's level in dB, -70 to -20 (default -45)."),
        ("deess_threshold", "The de-esser's level in dB, -50 to -10 (default -30)."),
        ("limiter_ceiling", "The limiter's ceiling in dB, -12 to 0 (default -1)."),
        ("chorus_mix", "How much chorus, 0 to 100 % (default 50)."),
        ("chorus_rate", "How fast the chorus sways, 0.1 to 5 Hz (default 0.8)."),
        ("chorus_depth", "How far the chorus sways, 1 to 10 ms (default 4)."),
        ("width", "Stereo width for widen, 0 (mono) to 300 %, 100 leaves it (default 160)."),
    ].map(|(name, description)| (name.into(), field("number", description))));
    properties.push(("out".into(), field("string", "Name of the new .wav (default: the name with .fx.wav).")));
    schema(properties, &["file", "effects"])
}
