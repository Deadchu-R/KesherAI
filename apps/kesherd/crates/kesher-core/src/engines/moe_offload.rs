//! The plan for a mixture-of-experts model (K124): packages/shared's gguf-moe.ts and moe-offload.ts, and llamacpp.ts's
//! `launchProfileArgs`: change them together. `tests/engine_moe.rs` replays what the TypeScript writes. A header is
//! read, never loaded; the plan is arithmetic on it and the machine's numbers.

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;

const GIB: f64 = (1u64 << 30) as f64;
const MAX_KV: u64 = 100_000;
const MAX_TENSORS: u64 = 200_000;
const MAX_STRING: u64 = 1 << 20;
const MAX_DIMS: u32 = 8;
const MAX_SAFE: u64 = (1 << 53) - 1;
/// How much of the file the header is looked for in.
const HEAD_BYTES: u64 = 4 << 20;
const MOE_CACHE_MIN_MIB: f64 = 256.0;
const GPU_RESERVE_GB: f64 = 2.0;
const RAM_RESERVE_GB: f64 = 6.0;

/// What the header says about a model (bytes unless the name says otherwise).
#[derive(Debug, Clone, PartialEq)]
pub struct MoeHeader {
    pub arch: String,
    pub block_count: f64,
    pub expert_count: f64,
    pub expert_used_count: f64,
    pub context_length: f64,
    pub embedding_length: f64,
    pub head_count: f64,
    pub head_count_kv: f64,
    pub tensor_count: u64,
    pub total_bytes: u64,
    pub expert_bytes: u64,
    pub non_expert_bytes: u64,
}

/// Why a header could not be read; the value is the TypeScript's name for it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MoeError {
    NotGguf,
    Truncated,
    UnsupportedVersion,
    Malformed,
}

impl MoeError {
    pub fn name(self) -> &'static str {
        match self {
            MoeError::NotGguf => "not-gguf",
            MoeError::Truncated => "truncated",
            MoeError::UnsupportedVersion => "unsupported-version",
            MoeError::Malformed => "malformed",
        }
    }
}

enum Kv {
    Number(f64),
    Text(String),
}

struct Reader<'a> {
    b: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: u64) -> Result<&'a [u8], MoeError> {
        if n > (self.b.len() - self.pos) as u64 {
            return Err(MoeError::Truncated);
        }
        let out = &self.b[self.pos..self.pos + n as usize];
        self.pos += n as usize;
        Ok(out)
    }

    fn u32(&mut self) -> Result<u32, MoeError> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().expect("four bytes")))
    }

    fn u64(&mut self) -> Result<u64, MoeError> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().expect("eight bytes")).min(MAX_SAFE))
    }

    fn string(&mut self) -> Result<String, MoeError> {
        let n = self.u64()?;
        if n > MAX_STRING {
            return Err(MoeError::Malformed);
        }
        Ok(String::from_utf8_lossy(self.take(n)?).into_owned())
    }

    /// A number or string value of type `t`; any other is skipped.
    fn value(&mut self, t: u32) -> Result<Option<Kv>, MoeError> {
        let size = |t: u32| match t {
            0 | 1 | 7 => Some(1u64),
            2 | 3 => Some(2),
            4..=6 => Some(4),
            10..=12 => Some(8),
            _ => None,
        };
        if t == 8 {
            return Ok(Some(Kv::Text(self.string()?)));
        }
        if t == 9 {
            let element = self.u32()?;
            let n = self.u64()?;
            if let Some(size) = size(element) {
                self.take(n.saturating_mul(size))?;
            } else if element == 8 {
                for _ in 0..n {
                    let len = self.u64()?;
                    self.take(len)?;
                }
            } else {
                return Err(MoeError::Malformed);
            }
            return Ok(None);
        }
        let size = size(t).ok_or(MoeError::Malformed)?;
        Ok(match t {
            4 => Some(Kv::Number(f64::from(self.u32()?))),
            5 => Some(Kv::Number(f64::from(self.u32()? as i32))),
            10 | 11 => Some(Kv::Number(self.u64()? as f64)),
            _ => {
                self.take(size)?;
                None
            }
        })
    }
}

/// The facts of a model from the first bytes of its file; `file_size` makes the byte counts exact.
pub fn read_moe_header(buf: &[u8], file_size: Option<u64>) -> Result<MoeHeader, MoeError> {
    if !buf.starts_with(b"GGUF") {
        return Err(MoeError::NotGguf);
    }
    let mut r = Reader { b: buf, pos: 4 };
    let version = r.u32()?;
    if !(2..=3).contains(&version) {
        return Err(MoeError::UnsupportedVersion);
    }
    let tensor_count = r.u64()?;
    let kv_count = r.u64()?;
    if kv_count > MAX_KV || tensor_count > MAX_TENSORS {
        return Err(MoeError::Malformed);
    }
    let mut kv: HashMap<String, Kv> = HashMap::new();
    for _ in 0..kv_count {
        let key = r.string()?;
        let t = r.u32()?;
        if let Some(v) = r.value(t)? {
            kv.insert(key, v);
        }
    }
    let mut tensors: Vec<(u64, bool)> = Vec::new();
    for _ in 0..tensor_count {
        let name = r.string()?;
        let dims = r.u32()?;
        if dims > MAX_DIMS {
            return Err(MoeError::Malformed);
        }
        r.take(u64::from(dims) * 8 + 4)?;
        tensors.push((r.u64()?, name.contains("_exps.")));
    }
    let arch = match kv.get("general.architecture") {
        Some(Kv::Text(s)) => s.clone(),
        Some(Kv::Number(n)) => n.to_string(),
        None => String::new(),
    };
    let num = |k: &str| match kv.get(&format!("{arch}.{k}")) {
        Some(Kv::Number(n)) => *n,
        _ => 0.0,
    };
    let align = match kv.get("general.alignment") {
        Some(Kv::Number(n)) if *n != 0.0 => *n,
        Some(Kv::Text(s)) => s.trim().parse().ok().filter(|n: &f64| n.is_finite() && *n != 0.0).unwrap_or(32.0),
        _ => 32.0,
    }
    .max(1.0);
    let data_start = ((r.pos as f64 / align).ceil() * align) as u64;

    // A tensor's size is the gap to the next one's offset (the last one: to the end of the file, when known).
    tensors.sort_by_key(|t| t.0);
    let end = file_size.map(|size| size.saturating_sub(data_start));
    let (mut expert_bytes, mut total_bytes) = (0u64, 0u64);
    for (i, &(offset, expert)) in tensors.iter().enumerate() {
        let next = tensors.get(i + 1).map(|t| t.0).or(end);
        let size = next.map_or(0, |n| n.saturating_sub(offset));
        total_bytes = total_bytes.saturating_add(size);
        if expert {
            expert_bytes = expert_bytes.saturating_add(size);
        }
    }
    let head_count = num("attention.head_count");
    let kv_heads = num("attention.head_count_kv");
    Ok(MoeHeader {
        block_count: num("block_count"),
        expert_count: num("expert_count"),
        expert_used_count: num("expert_used_count"),
        context_length: num("context_length"),
        embedding_length: num("embedding_length"),
        head_count,
        head_count_kv: if kv_heads != 0.0 { kv_heads } else { head_count },
        tensor_count,
        total_bytes,
        expert_bytes,
        non_expert_bytes: total_bytes - expert_bytes,
        arch,
    })
}

/// Several experts per layer: the offload plan applies.
pub fn is_moe(h: &MoeHeader) -> bool {
    h.expert_count > 1.0 && h.block_count > 0.0
}

/// What the model runs on; `Apple` and `Cpu` cannot split.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MoeKind {
    Nvidia,
    Amd,
    Apple,
    Cpu,
}

/// The machine: free video and system memory in GiB and logical processor threads.
#[derive(Debug, Clone, Copy)]
pub struct MoeMachine {
    pub kind: MoeKind,
    pub vram_gb: f64,
    pub ram_gb: f64,
    pub cpu_threads: f64,
}

/// What to plan for.
#[derive(Debug, Clone, Copy)]
pub struct MoeOptions {
    pub ctx: u64,
    /// `-ot` with a tensor pattern instead of `--n-cpu-moe`.
    pub use_override: bool,
    /// The engine build takes `--moe-cache-mib`.
    pub moe_cache: bool,
}

impl Default for MoeOptions {
    fn default() -> Self {
        MoeOptions { ctx: 16384, use_override: false, moe_cache: false }
    }
}

/// The plan: flags ready to append and why, in Hebrew and English.
#[derive(Debug, Clone, PartialEq)]
pub struct MoePlan {
    pub moe: bool,
    pub n_cpu_moe: u64,
    pub flags: Vec<String>,
    pub fits: bool,
    pub he: String,
    pub en: String,
}

/// Whether `llama-server --help` lists `--moe-cache-mib`.
pub fn supports_moe_cache(help: &str) -> bool {
    const FLAG: &str = "--moe-cache-mib";
    help.match_indices(FLAG).any(|(at, _)| {
        let before = help[..at].chars().next_back();
        let after = help[at + FLAG.len()..].chars().next();
        before.is_none_or(|c| c == ',' || c.is_whitespace()) && after.is_none_or(|c| !(c.is_ascii_alphanumeric() || c == '_'))
    })
}

/// `x.toFixed(1)`: an exact half goes away from zero.
fn fixed1(x: f64) -> String {
    let m = x.abs();
    let m = if (m * 4.0).fract() == 0.0 && (m * 2.0).fract() != 0.0 { format!("{:.1}", (m * 10.0 + 0.5).floor() / 10.0) } else { format!("{m:.1}") };
    if x < 0.0 {
        format!("-{m}")
    } else {
        m
    }
}

fn gb(bytes: f64) -> String {
    fixed1(bytes / GIB)
}

fn kv_bytes(h: &MoeHeader, ctx: u64, per_value: f64) -> f64 {
    if h.head_count == 0.0 || h.embedding_length == 0.0 {
        return 0.0;
    }
    let head_dim = h.embedding_length / h.head_count;
    2.0 * h.block_count * h.head_count_kv * head_dim * ctx as f64 * per_value
}

/// Plans the offload of one model on one machine. A dense model, Apple and CPU-only get no split.
pub fn plan_moe_offload(h: &MoeHeader, m: &MoeMachine, o: MoeOptions) -> MoePlan {
    let moe = is_moe(h);
    let threads = (m.cpu_threads / 2.0).floor().max(1.0);
    let memory = if matches!(m.kind, MoeKind::Apple | MoeKind::Cpu) { m.ram_gb } else { m.vram_gb };
    let f16 = kv_bytes(h, o.ctx, 2.0);
    // q8_0 halves the context memory: for a long context, or when f16 would take a big share of the card.
    let q8 = f16 > 0.0 && (o.ctx >= 32768 || f16 > 0.15 * memory * GIB);
    let kv = if q8 { kv_bytes(h, o.ctx, 1.0) } else { f16 };
    let mut extra: Vec<String> = Vec::new();

    let done = |n: u64, mut extra: Vec<String>, fits: bool, he: String, en: String| {
        let mut flags: Vec<String> = Vec::new();
        let mut push = |items: &[&str]| flags.extend(items.iter().map(|s| s.to_string()));
        if m.kind == MoeKind::Cpu {
            push(&["-ngl", "0"]);
        }
        if o.ctx != 0 {
            push(&["-c", &o.ctx.to_string()]);
        }
        if q8 {
            push(&["--cache-type-k", "q8_0", "--cache-type-v", "q8_0"]);
        }
        if n > 0 {
            if !o.use_override {
                push(&["--n-cpu-moe", &n.to_string()]);
            }
        }
        if m.kind != MoeKind::Cpu {
            push(&["-fa", "on"]);
        }
        if n > 0 {
            if o.use_override {
                let layers = (0..n).map(|i| i.to_string()).collect::<Vec<_>>().join("|");
                extra.push("-ot".into());
                extra.push(format!("blk\\.({layers})\\.ffn_.*_exps\\.=CPU"));
            }
            extra.extend(["-b", "2048", "-ub", "2048"].map(String::from));
        }
        if m.kind == MoeKind::Cpu || n > 0 {
            extra.push("-t".into());
            extra.push(threads.to_string());
        }
        flags.append(&mut extra);
        MoePlan { moe, n_cpu_moe: n, flags, fits, he, en }
    };

    let ram_budget = (m.ram_gb - RAM_RESERVE_GB) * GIB;
    let total = h.total_bytes as f64;
    if matches!(m.kind, MoeKind::Cpu | MoeKind::Apple) {
        let fits = total + kv <= ram_budget;
        let apple = m.kind == MoeKind::Apple;
        let (where_he, where_en) = if apple { ("בזיכרון המשותף", "in unified memory") } else { ("על המעבד", "on the processor") };
        let (need, free) = (gb(total + kv), gb(ram_budget));
        let he = if fits {
            let why = if apple { "זיכרון משותף" } else { "אין כרטיס מסך" };
            format!("{where_he}: {need} GB מתוך {free} GB פנויים; אין פיצול ({why}).")
        } else {
            format!("המודל ({need} GB) גדול מהזיכרון הפנוי ({free} GB); יקרא מהדיסק לאט. מומלץ קוונטיזציה קטנה יותר.")
        };
        let en = if fits {
            let why = if apple { "shared memory" } else { "no GPU" };
            format!("{need} GB of {free} GB free {where_en}; no split ({why}).")
        } else {
            format!("The model ({need} GB) is bigger than the free memory ({free} GB); it would stream from disk, slowly. Try a smaller quantization.")
        };
        return done(0, extra, fits, he, en);
    }

    let gpu_budget = m.vram_gb * GIB - GPU_RESERVE_GB * GIB - kv;
    if !moe {
        let fits = total <= gpu_budget;
        let he = if fits { "מודל צפוף (לא MoE): נכנס כולו בכרטיס המסך." } else { "מודל צפוף (לא MoE): לא נכנס כולו בכרטיס; חלק מהשכבות יעברו למעבד (-ngl)." };
        let en = if fits { "Dense model (not MoE): fits entirely on the GPU." } else { "Dense model (not MoE): does not fit on the GPU; some layers go to the processor (-ngl)." };
        return done(0, extra, fits, he.into(), en.into());
    }
    if total <= gpu_budget {
        let size = gb(total);
        return done(0, extra, true, format!("כל המודל ({size} GB) נכנס בכרטיס המסך; אין צורך בפיצול."), format!("The whole model ({size} GB) fits on the GPU; no offload needed."));
    }

    // Attention and the other non-expert weights stay on the GPU; experts fill what is left, layer by layer.
    let expert = h.expert_bytes as f64;
    let rest = h.non_expert_bytes as f64;
    let per_layer = expert / h.block_count;
    let room = gpu_budget - rest;
    let on_gpu = if per_layer > 0.0 { (room / per_layer).floor().min(h.block_count).max(0.0) } else { 0.0 };
    let n = h.block_count - on_gpu;
    let cpu_bytes = n * per_layer;
    let fits = cpu_bytes <= ram_budget && room >= 0.0;
    // A tenth of the experts' size, only from the video memory no whole layer could use.
    let cache = if o.moe_cache && fits && n > 0.0 { ((expert / 10.0).min(room - on_gpu * per_layer) / (1u64 << 20) as f64).floor() } else { 0.0 };
    let (mut cached_he, mut cached_en) = (String::new(), String::new());
    if cache >= MOE_CACHE_MIN_MIB {
        extra.push("--moe-cache-mib".into());
        extra.push(cache.to_string());
        cached_he = format!(" {cache} MiB פנויים בכרטיס ישמשו מטמון למומחים.");
        cached_en = format!(" {cache} MiB of free video memory caches experts.");
    }
    let (used, waiting, free) = (gb(on_gpu * per_layer + rest), gb(cpu_bytes), gb(ram_budget));
    let blocks = h.block_count;
    let he = if fits {
        format!("{on_gpu} מתוך {blocks} שכבות מומחים בכרטיס ({used} GB), {n} בזיכרון המערכת ({waiting} GB מתוך {free} GB פנויים).")
    } else {
        format!("אין מספיק זיכרון: {waiting} GB של מומחים צריכים לשבת בזיכרון המערכת ({free} GB פנויים). המודל יקרא מהדיסק לאט.")
    };
    let en = if fits {
        format!("{on_gpu} of {blocks} expert layers on the GPU ({used} GB), {n} in system memory ({waiting} GB of {free} GB free).")
    } else {
        format!("Not enough memory: {waiting} GB of experts must sit in system memory ({free} GB free). The model would stream from disk, slowly.")
    };
    done(n as u64, extra, fits, he + &cached_he, en + &cached_en)
}

/// The arguments a model's header adds on this machine, past what is already in `args`; none when the header cannot
/// be read. A big MoE model gets the offload plan, a dense one on a 24 GB card flash attention and q8_0.
pub fn launch_profile_args(path: impl AsRef<Path>, args: &[String], machine: &MoeMachine) -> Vec<String> {
    let has_flash = args.iter().any(|a| a == "-fa" || a == "--flash-attn");
    let has_cache = args.iter().any(|a| a.starts_with("--cache-type") || a == "-ctk" || a == "-ctv");
    let header = || -> Option<MoeHeader> {
        let file = File::open(path.as_ref()).ok()?;
        let size = file.metadata().ok()?.len();
        let mut head = Vec::new();
        file.take(HEAD_BYTES).read_to_end(&mut head).ok()?;
        read_moe_header(&head, Some(size)).ok()
    };
    let Some(header) = header() else { return Vec::new() };
    if is_moe(&header) {
        let flags = plan_moe_offload(&header, machine, MoeOptions::default()).flags;
        let flash = |f: &str| f == "-fa" || f == "--flash-attn";
        let cache = |f: &str| matches!(f, "--cache-type-k" | "--cache-type-v" | "-ctk" | "-ctv");
        let drop = |f: &str| (has_flash && flash(f)) || (has_cache && cache(f));
        return flags.iter().enumerate().filter(|(i, f)| !drop(f) && !(*i > 0 && drop(&flags[i - 1]))).map(|(_, f)| f.clone()).collect();
    }
    let mut extra = Vec::new();
    if !matches!(machine.kind, MoeKind::Cpu | MoeKind::Apple) && (23.0..=25.0).contains(&machine.vram_gb) {
        if !has_flash {
            extra.extend(["-fa", "1"].map(String::from));
        }
        if !has_cache {
            extra.extend(["--cache-type-k", "q8_0", "--cache-type-v", "q8_0"].map(String::from));
        }
    }
    extra
}
