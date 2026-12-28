//! Two small media pieces (MD3.2): the TypeScript's `image-progress.ts` (step progress for the Images page) and the
//! parts of `lipsync.ts` that are not running programs or reading files. Library only: nothing calls them yet.

use kesher_base::js;
use kesher_base::json::Value;

/// The header a request to `POST /api/images` names its progress key with.
pub const IMAGE_JOB_HEADER: &str = "x-kesher-job";
/// The most requests kept at once.
const MAX_KEYS: usize = 64;
/// How long one is kept after its last update (ms).
const KEEP_MS: f64 = 10.0 * 60_000.0;
const MUSETALK: &str = "https://github.com/TMElyralab/MuseTalk";

fn plain_key(v: &str) -> bool {
    (8..=64).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// The progress key of a request header's value (the first of several), when it is a plain key.
pub fn image_job_key(raw: &Value) -> Option<&str> {
    let v = match raw {
        Value::Arr(items) => items.first()?,
        other => other,
    };
    v.as_str().filter(|v| plain_key(v))
}

/// The members of an object.
pub type Members = Vec<(String, Value)>;

/// Sets one member, keeping its place when it is already there.
fn set_member(members: &mut Members, key: &str, value: Value) {
    match members.iter_mut().find(|(k, _)| k == key) {
        Some(member) => member.1 = value,
        None => members.push((key.to_string(), value)),
    }
}

/// The progress of the Images requests running now, by the page's key; the oldest update first.
#[derive(Debug, Default)]
pub struct ImageProgress {
    jobs: Vec<(String, Members, f64)>,
}

impl ImageProgress {
    /// Joins an update into a request's progress at `now` (ms): what it does not name stays.
    pub fn set(&mut self, key: &str, update: &[(String, Value)], now: f64) {
        if !plain_key(key) {
            return;
        }
        self.sweep(now);
        let mut joined = match self.jobs.iter().position(|j| j.0 == key) {
            Some(at) => self.jobs.remove(at).1,
            None => Vec::new(),
        };
        for (k, v) in update {
            set_member(&mut joined, k, v.clone());
        }
        self.jobs.push((key.to_string(), joined, now));
        let over = self.jobs.len().saturating_sub(MAX_KEYS);
        self.jobs.drain(..over);
    }

    /// What is known of the request.
    pub fn get(&mut self, key: &str, now: f64) -> Option<&Members> {
        self.sweep(now);
        self.jobs.iter().find(|j| j.0 == key).map(|j| &j.1)
    }

    /// Forgets a request (it answered).
    pub fn done(&mut self, key: &str) {
        self.jobs.retain(|j| j.0 != key);
    }

    fn sweep(&mut self, now: f64) {
        let old = now - KEEP_MS;
        self.jobs.retain(|j| j.2 >= old);
    }
}

/// The self-test's measure: the mouth against the clip's own, and from frame to frame.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LipCheck {
    /// Whether the mouths moved.
    pub moving: bool,
    /// Against the clip, in pixel levels.
    pub vs_clip: f64,
    /// From frame to frame.
    pub between: f64,
    /// Frames measured.
    pub frames: f64,
    /// When (ms).
    pub at: f64,
}

/// A member as `JSON.parse` keeps it: the last of a repeated key.
fn last<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    match v {
        Value::Obj(members) => members.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

/// JavaScript's truth of a value.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Num(_) => v.as_f64().is_some_and(|x| x != 0.0),
        Value::Str(s) => !s.is_empty(),
        Value::Arr(_) | Value::Obj(_) => true,
    }
}

/// The script's `{"lipcheck": …}` line, when this line of its output is one.
pub fn parse_lip_check(line: &str, at: f64) -> Option<LipCheck> {
    let parsed = Value::parse(&line[line.find("{\"lipcheck\"")?..])?;
    let check = last(&parsed, "lipcheck").filter(|c| truthy(c))?;
    let n = |key| last(check, key).and_then(Value::as_f64).filter(|x| x.is_finite()).unwrap_or(0.0);
    Some(LipCheck { moving: last(check, "moving") == Some(&Value::Bool(true)), vs_clip: n("vsClip"), between: n("between"), frames: n("frames"), at })
}

/// The install steps as one PowerShell script, run from the engines folder `dir`. `join` puts a path together as this
/// computer does (Node's `path.join`).
pub fn install_script(dir: &str, join: &dyn Fn(&[&str]) -> String) -> String {
    // PowerShell reads the typographic single quotes as quotes too.
    let q = |p: &str| {
        p.chars().fold(String::with_capacity(p.len()), |mut out, c| {
            if matches!(c, '\'' | '\u{2018}'..='\u{201b}') {
                out.push(c);
            }
            out.push(c);
            out
        })
    };
    let mt = q(&join(&[dir, "MuseTalk"]));
    let py = q(&join(&[dir, "MuseTalk", ".venv", "Scripts", "python.exe"]));
    let uv_cache = q(&join(&[dir, "uv-cache"]));
    let uv_python = q(&join(&[dir, "python"]));
    let hf = q(&join(&[dir, "hf"]));
    let ready = q(&join(&[dir, "ready"]));
    [
        "$ErrorActionPreference = 'Stop'".to_string(),
        format!("$env:UV_CACHE_DIR = '{uv_cache}'"),
        format!("$env:UV_PYTHON_INSTALL_DIR = '{uv_python}'"),
        format!("$env:HF_HOME = '{hf}'"),
        "$env:PYTHONIOENCODING = 'utf-8'".to_string(),
        "'== tools'".to_string(),
        "python -m pip install --user --quiet uv".to_string(),
        format!("if (!(Test-Path '{mt}')) {{ git clone --quiet --depth 1 {MUSETALK} '{mt}' }}"),
        format!("Set-Location '{mt}'"),
        "'== python'".to_string(),
        "python -m uv venv -p 3.10 .venv".to_string(),
        "'== pytorch'".to_string(),
        "python -m uv pip install -p .venv torch==2.0.1 torchvision==0.15.2 torchaudio==2.0.2 --index-url https://download.pytorch.org/whl/cu118".to_string(),
        "'== packages'".to_string(),
        "python -m uv pip install -p .venv diffusers==0.30.2 accelerate==0.28.0 numpy==1.23.5 opencv-python==4.9.0.80 soundfile==0.12.1 transformers==4.39.2 huggingface_hub==0.30.2 librosa==0.11.0 einops==0.8.1 omegaconf sounddevice websockets 'setuptools<70' pip".to_string(),
        format!("& '{py}' -m pip install --quiet mmengine"),
        format!("& '{py}' -m pip install --quiet mmcv==2.0.1 -f https://download.openmmlab.com/mmcv/dist/cu118/torch2.0/index.html"),
        format!("& '{py}' -m pip install --quiet --no-build-isolation chumpy"),
        format!("& '{py}' -m pip install --quiet mmdet==3.1.0 mmpose==1.1.0"),
        "'== models'".to_string(),
        format!("& '{py}' -c \"from huggingface_hub import snapshot_download as d, hf_hub_download as h; import hashlib, os, shutil; c='models'; d('TMElyralab/MuseTalk', local_dir=c); d('stabilityai/sd-vae-ft-mse', local_dir=c+'/sd-vae', allow_patterns=['config.json','diffusion_pytorch_model.bin']); d('openai/whisper-tiny', local_dir=c+'/whisper', allow_patterns=['config.json','pytorch_model.bin','preprocessor_config.json']); d('yzd-v/DWPose', local_dir=c+'/dwpose', allow_patterns=['dw-ll_ucoco_384.pth']); d('ManyOtherFunctions/face-parse-bisent', local_dir=c+'/face-parse-bisent', allow_patterns=['79999_iter.pth','resnet18-5c106cde.pth']); p=h('chunyu-li/face-alignment','s3fd-619a316812.pth'); assert hashlib.sha256(open(p,'rb').read()).hexdigest().startswith('619a316812'); t=os.path.join(os.path.expanduser('~'),'.cache','torch','hub','checkpoints'); os.makedirs(t, exist_ok=True); shutil.copy(p, t)\""),
        "'== check'".to_string(),
        format!("& '{py}' -c \"import torch, mmpose, sounddevice, websockets; assert torch.cuda.is_available(); print('cuda ok')\""),
        "if ($LASTEXITCODE) { exit 1 }".to_string(),
        format!("Set-Content '{ready}' 'ok'"),
        "'== done'".to_string(),
    ]
    .join("\r\n")
}

/// What is known of the lip sync engine when its status is asked for.
#[derive(Debug, Clone, Default)]
pub struct LipSyncFacts<'a> {
    /// This is Windows.
    pub windows: bool,
    /// The NVIDIA card's memory (GB); 0 when there is none or it could not be read.
    pub gpu_gb: f64,
    /// The script shipped with the app was found.
    pub script: bool,
    /// The install's `ready` file and its Python are there.
    pub installed: bool,
    /// The install step now.
    pub installing: Option<&'a str>,
    /// Its process runs.
    pub running: bool,
    /// The saved settings.
    pub settings: &'a [(String, Value)],
    /// The last error.
    pub error: Option<&'a str>,
    /// The last self-test.
    pub check: Option<LipCheck>,
}

/// The status the avatar page and the wizard show.
pub fn lip_sync_status(f: &LipSyncFacts) -> Value {
    let setting = |key: &str| f.settings.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v).filter(|v| truthy(v));
    let mut out: Members = Vec::new();
    let mut put = |k: &str, v: Value| out.push((k.to_string(), v));
    put("possible", Value::Bool(f.windows && f.gpu_gb >= 8.0 && f.script));
    put("installed", Value::Bool(f.installed));
    if let Some(step) = f.installing.filter(|s| !s.is_empty()) {
        put("installing", Value::text(step));
    }
    put("running", Value::Bool(f.running));
    put("enabled", Value::Bool(setting("enabled").is_some()));
    for key in ["cable", "mic"] {
        if let Some(v) = setting(key) {
            put(key, v.clone());
        }
    }
    if let Some(e) = f.error.filter(|e| !e.is_empty()) {
        put("error", Value::text(e));
    }
    if let Some(c) = f.check {
        put(
            "check",
            Value::Obj(vec![
                ("moving".into(), Value::Bool(c.moving)),
                ("vsClip".into(), Value::number(c.vs_clip)),
                ("between".into(), Value::number(c.between)),
                ("frames".into(), Value::number(c.frames)),
                ("at".into(), Value::number(c.at)),
            ]),
        );
    }
    Value::Obj(out)
}

/// Her choices put into the saved settings: `enabled`, and the `cable` and `mic` devices ("" for none).
pub fn change_settings(settings: &mut Members, change: &Value) {
    let device = |settings: &mut Members, key: &str| match change.get(key).and_then(Value::as_str) {
        Some("") => settings.retain(|(k, _)| k != key),
        Some(name) => set_member(settings, key, Value::text(js::head(name, 120))),
        None => {}
    };
    device(settings, "mic");
    if let Some(Value::Bool(on)) = change.get("enabled") {
        set_member(settings, "enabled", Value::Bool(*on));
    }
    device(settings, "cable");
}
