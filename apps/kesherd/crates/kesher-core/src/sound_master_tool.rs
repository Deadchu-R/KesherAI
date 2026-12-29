//! Sound editor master-bus tool decisions.

use grep_matcher::Matcher;
use kesher_base::{js::pattern, json::Value};
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;

pub struct Pcm {
    pub rate: f64,
    pub channels: Vec<Vec<f32>>,
}

#[derive(Clone, Copy)]
pub enum BusKind {
    Master,
    Ceiling,
    Width,
    Chorus,
}

impl BusKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Master => "master",
            Self::Ceiling => "ceiling",
            Self::Width => "width",
            Self::Chorus => "chorus",
        }
    }
}

pub struct Point {
    pub t: f64,
    pub v: f64,
    pub ease: bool,
}

pub struct Limit {
    pub rate: f64,
    pub limiter: bool,
    pub ceiling_db: Option<f64>,
    pub release_ms: Option<f64>,
    pub width: Option<f64>,
    pub chorus: Option<f64>,
    pub auto: Vec<(BusKind, Vec<Point>)>,
}

pub trait MasterApi {
    fn user_points(&self, list: Option<&Value>, kind: BusKind, rate: f64, len: usize) -> Vec<Point>;
    /// Run the editor's mixer with this base, no tracks, and master gain 1.
    fn mix(&self, base: Vec<Vec<f32>>, limit: Limit) -> Vec<Vec<f32>>;
}

pub struct Mastered {
    pub pcm: Pcm,
    pub counts: Vec<(BusKind, usize)>,
    pub limiter: bool,
}

/// Validate the lanes and fixed settings, then run the editor's master bus.
pub fn master_pcm(api: &dyn MasterApi, pcm: &Pcm, input: &Value) -> Result<Mastered, &'static str> {
    let len = pcm.channels.first().map_or(0, Vec::len);
    if len == 0 {
        return Err("that sound is empty");
    }
    let mut auto = Vec::new();
    let mut counts = Vec::new();
    for kind in [BusKind::Master, BusKind::Ceiling, BusKind::Width, BusKind::Chorus] {
        let points = api.user_points(input.get(kind.as_str()), kind, pcm.rate, len);
        if !points.is_empty() {
            counts.push((kind, points.len()));
            auto.push((kind, points));
        }
    }

    let number = |key| input.get(key).and_then(Value::as_f64).filter(|x| x.is_finite());
    let ceiling_db = number("ceilingDb");
    let release_ms = number("releaseMs").map(|ms| ms.clamp(10.0, 500.0));
    let width = number("widthPct").map(|pct| pct / 100.0);
    let chorus = number("chorusPct").map(|pct| pct / 100.0);
    if auto.is_empty() && ceiling_db.is_none() && release_ms.is_none() && width.is_none() && chorus.is_none() {
        return Err("give at least one lane (`master`, `ceiling`, `width`, `chorus`: { t: seconds, v }) or a fixed `ceilingDb`, `releaseMs`, `widthPct` or `chorusPct`");
    }
    if (width.is_some() || auto.iter().any(|(kind, _)| matches!(kind, BusKind::Width)))
        && pcm.channels.len() != 2
    {
        return Err("width needs a stereo (two channel) sound");
    }
    let limiter = ceiling_db.is_some()
        || release_ms.is_some()
        || auto.iter().any(|(kind, _)| matches!(kind, BusKind::Ceiling));
    let channels = api.mix(
        pcm.channels.clone(),
        Limit { rate: pcm.rate, limiter, ceiling_db, release_ms, width, chorus, auto },
    );
    Ok(Mastered { pcm: Pcm { rate: pcm.rate, channels }, counts, limiter })
}

pub const MAX_BYTES: u64 = 200 * 1024 * 1024;

pub struct FileInfo {
    pub size: u64,
    pub is_file: bool,
}

/// Workspace resolution, file I/O and the WAV codec supplied by the caller.
pub trait Workspace {
    /// Resolve a path within the workspace, rejecting escapes (including through symlinks).
    fn resolve(&self, workspace: &str, relative: &str) -> io::Result<PathBuf>;
    fn stat(&self, path: &Path) -> io::Result<FileInfo>;
    /// Read and decode the WAV, keeping codec messages separate from I/O errors.
    fn read_wav(&self, path: &Path) -> io::Result<Result<Pcm, String>>;
    fn mkdir_all(&self, directory: &Path) -> io::Result<()>;
    /// Encode as 16-bit PCM and write the target after the tool's existence check.
    fn write_wav(&self, path: &Path, pcm: &Pcm) -> io::Result<()>;
}

pub trait PluginHost {
    fn file_of(&self, id: &str, relative: &str) -> Option<PathBuf>;
    /// Load the mixer followed by automation and expose their master-bus operations.
    fn load_master(&self, mixer: &Path, automation: &Path) -> io::Result<Box<dyn MasterApi>>;
}

type LoadMaster<'a> = dyn Fn() -> io::Result<Box<dyn MasterApi>> + 'a;

pub struct SoundMasterTool<'a> {
    load: Box<LoadMaster<'a>>,
}

/// Create the tool with a loader that runs only after reading a valid WAV.
pub fn sound_master_tool<'a>(
    load: impl Fn() -> io::Result<Box<dyn MasterApi>> + 'a,
) -> SoundMasterTool<'a> {
    SoundMasterTool { load: Box::new(load) }
}

/// Offer the tool when both Sound editor modules are available.
pub fn sound_master_tools(plugins: &dyn PluginHost) -> Vec<SoundMasterTool<'_>> {
    let mixer = plugins.file_of("sound-editor", "ui/mixer.js");
    let automation = plugins.file_of("sound-editor", "ui/automation.js");
    match (mixer, automation) {
        (Some(mixer), Some(automation)) if !mixer.as_os_str().is_empty() && !automation.as_os_str().is_empty() => {
            vec![sound_master_tool(move || plugins.load_master(&mixer, &automation))]
        }
        _ => Vec::new(),
    }
}

impl SoundMasterTool<'_> {
    pub const RISK: &'static str = "write";

    /// The tool description and input schema, in the editor's key order.
    pub fn spec(&self) -> Value {
        Value::parse(r#"{
          "name": "sound_master",
          "description": "Master-bus automation over a WAV file, like the Sound editor's Mix panel, written as a NEW .wav. Lanes (points { t: seconds, v }, straight lines or ease:true S curves, held before the first and after the last point): `master` volume in percent (0-200, 100 = as is; a fade-out is [{t:10,v:100},{t:14,v:0}]), `ceiling` the limiter's ceiling in dB (-24 to 0; turns the limiter on), `width` stereo width in percent (0 = mono, 100 = as is, 200 = twice; stereo files only), `chorus` chorus amount in percent (0-100). Or fixed values: `ceilingDb`, `releaseMs` (how long the limiter takes to let go, 10-500, default 80; turns the limiter on), `widthPct`, `chorusPct`. The limiter stops any peak passing the ceiling. The original is never changed.",
          "inputSchema": {
            "type": "object",
            "properties": {
              "file": { "type": "string", "description": "A .wav file in this chat's folder." },
              "master": { "type": "array", "description": "Master volume, v = percent 0-200.", "items": { "type": "object", "properties": { "t": { "type": "number", "description": "Seconds from the start." }, "v": { "type": "number" }, "ease": { "type": "boolean", "description": "A smooth S up to the next point (default straight)." } }, "required": ["t", "v"] } },
              "ceiling": { "type": "array", "description": "Limiter ceiling, v = dB -24 to 0.", "items": { "type": "object", "properties": { "t": { "type": "number", "description": "Seconds from the start." }, "v": { "type": "number" }, "ease": { "type": "boolean", "description": "A smooth S up to the next point (default straight)." } }, "required": ["t", "v"] } },
              "width": { "type": "array", "description": "Stereo width, v = percent 0-200.", "items": { "type": "object", "properties": { "t": { "type": "number", "description": "Seconds from the start." }, "v": { "type": "number" }, "ease": { "type": "boolean", "description": "A smooth S up to the next point (default straight)." } }, "required": ["t", "v"] } },
              "chorus": { "type": "array", "description": "Chorus amount, v = percent 0-100.", "items": { "type": "object", "properties": { "t": { "type": "number", "description": "Seconds from the start." }, "v": { "type": "number" }, "ease": { "type": "boolean", "description": "A smooth S up to the next point (default straight)." } }, "required": ["t", "v"] } },
              "ceilingDb": { "type": "number", "description": "A fixed limiter ceiling in dB (turns the limiter on)." },
              "releaseMs": { "type": "number", "description": "The limiter's release in ms, 10-500 (default 80; turns the limiter on)." },
              "widthPct": { "type": "number", "description": "A fixed stereo width in percent." },
              "chorusPct": { "type": "number", "description": "A fixed chorus amount in percent." },
              "out": { "type": "string", "description": "Name of the new .wav (default: the name with .master.wav)." }
            },
            "required": ["file"]
          }
        }"#).expect("fixed tool schema is valid JSON")
    }

    pub fn preview(&self, input: &Value) -> String {
        let file = match input.get("file") {
            None | Some(Value::Null) => "a .wav file".into(),
            Some(value) => js_string(value),
        };
        format!("Apply master-bus automation (volume, limiter ceiling and release, width, chorus) to {file} into a new file.")
    }

    /// Apply the tool, returning its output or an I/O error that JavaScript would propagate.
    pub fn run(&self, fs: &dyn Workspace, workspace: Option<&str>, input: &Value) -> io::Result<Value> {
        let output = |text: String| Ok(Value::Obj(vec![("output".into(), Value::text(text))]));
        let Some((workspace, file)) = workspace.filter(|root| !root.is_empty()).zip(wav_field(input, "file")) else {
            return output("sound_master needs a .wav file in this chat's folder.".into());
        };
        let found = fs.resolve(workspace, file).ok().and_then(|path| {
            let info = fs.stat(&path).ok()?;
            info.is_file.then_some((path, info.size))
        });
        let Some((path, size)) = found else {
            return output(format!("Could not find {file} in this chat's folder."));
        };
        if size > MAX_BYTES {
            return output("That file is too big to read here.".into());
        }
        let pcm = match fs.read_wav(&path)? {
            Ok(pcm) => pcm,
            Err(error) => return output(format!("Could not read that WAV ({error}).")),
        };
        let api = (self.load)()?;
        let result = match master_pcm(api.as_ref(), &pcm, input) {
            Ok(result) => result,
            Err(error) => return output(format!("Nothing written: {error}.")),
        };
        let rel = wav_field(input, "out").map_or_else(|| default_output(file), str::to_owned);
        let target = fs.resolve(workspace, &rel).ok().filter(|target| {
            target.as_os_str() != path.as_os_str() && fs.stat(target).is_err()
        });
        let Some(target) = target else {
            return output("Could not write the new file there (it must be a new .wav inside this chat's folder).".into());
        };
        fs.mkdir_all(target.parent().filter(|parent| !parent.as_os_str().is_empty()).unwrap_or(Path::new(".")))?;
        fs.write_wav(&target, &result.pcm)?;
        let parts = result.counts.into_iter().map(|(kind, n)| {
            let plural = if n == 1 { "" } else { "s" };
            format!("{n} {} point{plural}", kind.as_str())
        }).collect::<Vec<_>>().join(", ");
        let applied = if parts.is_empty() { "the fixed settings" } else { &parts };
        let limiter = if result.limiter { " (limiter on)" } else { "" };
        output(format!("Applied {applied}{limiter}. Saved as {rel}."))
    }
}

fn wav_field<'a>(input: &'a Value, key: &str) -> Option<&'a str> {
    static WAV: LazyLock<grep_regex::RegexMatcher> = LazyLock::new(|| pattern(r"\.wav$", true));
    input.get(key).and_then(Value::as_str).filter(|s| WAV.is_match(s.as_bytes()).unwrap_or(false))
}

fn default_output(file: &str) -> String {
    let file = Path::new(file);
    let stem = file.file_stem().expect("a WAV path has a basename");
    let joined = file.with_file_name(stem);
    let mut normalized = PathBuf::new();
    for part in joined.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir if normalized.file_name().is_some_and(|name| name != "..") => {
                normalized.pop();
            }
            Component::ParentDir if normalized.has_root() => {}
            _ => normalized.push(part),
        }
    }
    let normalized = normalized.to_string_lossy();
    let base = if normalized.is_empty() { "." } else { &normalized };
    format!("{base}.master.wav")
}

fn js_string(value: &Value) -> String {
    match value {
        Value::Str(text) => text.clone(),
        Value::Obj(_) => "[object Object]".into(),
        Value::Arr(items) => items.iter().map(|item| match item {
            Value::Null => String::new(),
            item => js_string(item),
        }).collect::<Vec<_>>().join(","),
        Value::Num(n) => match n.parse::<f64>() {
            Ok(f64::INFINITY) => "Infinity".into(),
            Ok(f64::NEG_INFINITY) => "-Infinity".into(),
            Ok(number) => Value::number(number).write(),
            Err(_) => n.clone(),
        },
        _ => value.write(),
    }
}
