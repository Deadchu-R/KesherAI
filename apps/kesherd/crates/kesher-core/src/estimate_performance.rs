//! R332: `estimateFit`, `appleBandwidth`, `gpuBandwidth` and `estimatePerformance` from
//! `packages/downloads/src/hardware.ts`, ported as a library nothing calls yet.
//!
//! The hardware facts are an input; nothing is detected. `tests/estimate_performance.rs` replays
//! `tests/fixtures/estimate_performance.jsonl`, written by `packages/core/src/estimate-performance.identity.test.ts`.
//!
//! The TypeScript matches GPU names with regular expressions; the port matches the same substrings, case-insensitively
//! where the TypeScript has the `i` flag. The table order is the TypeScript's: the first match wins.

use crate::json::Value;

/// One graphics card, as `HardwareInfo["gpus"]` carries it.
#[derive(Debug, Clone, PartialEq)]
pub struct Gpu {
    /// The card name as `nvidia-smi` reports it.
    pub name: String,
    /// Total VRAM in bytes.
    pub vram_total: f64,
}

/// The hardware facts `estimate_fit`, `gpu_bandwidth` and `estimate_performance` read.
#[derive(Debug, Clone, PartialEq)]
pub struct Hardware {
    /// The CPU name (Apple chip names drive `apple_bandwidth`).
    pub cpu: String,
    /// Total system RAM in bytes.
    pub ram_total: f64,
    /// One entry per GPU; empty when none was found.
    pub gpus: Vec<Gpu>,
    /// On Apple Silicon, GPU and CPU share memory, so RAM is also the model budget.
    pub unified_memory: bool,
}

/// How well a model file fits the machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fit {
    /// Fits in VRAM (or unified memory).
    Fits,
    /// Needs CPU offload or nearly all of VRAM.
    Tight,
    /// Not even RAM + VRAM.
    TooBig,
}

impl Fit {
    /// The TypeScript `Fit` text.
    pub fn as_str(self) -> &'static str {
        match self {
            Fit::Fits => "fits",
            Fit::Tight => "tight",
            Fit::TooBig => "too-big",
        }
    }
}

/// The speed rating of a model on this computer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rating {
    /// `tokensPerSecond >= 20`.
    Good,
    /// `tokensPerSecond >= 7`.
    Ok,
    /// Slower than that.
    Slow,
    /// The model does not fit.
    TooBig,
}

impl Rating {
    /// The TypeScript `Rating` text.
    pub fn as_str(self) -> &'static str {
        match self {
            Rating::Good => "good",
            Rating::Ok => "ok",
            Rating::Slow => "slow",
            Rating::TooBig => "too-big",
        }
    }
}

/// A time estimate for one everyday task.
#[derive(Debug, Clone, PartialEq)]
pub struct TaskEstimate {
    /// Key for the UI's translations: `short-answer`, `long-answer`, `load`, `read-file`.
    pub task: &'static str,
    /// Estimated seconds.
    pub seconds: f64,
}

/// Everything the UI shows about how a model will run on this computer.
#[derive(Debug, Clone, PartialEq)]
pub struct PerformanceEstimate {
    /// The speed rating.
    pub rating: Rating,
    /// The fit badge.
    pub fit: Fit,
    /// Expected writing speed, rounded to one decimal.
    pub tokens_per_second: f64,
    /// Roughly words per second (a token is about ¾ of an English word).
    pub words_per_second: f64,
    /// Share of the model that fits on the GPU, 0–1, rounded to one decimal.
    pub gpu_share: f64,
    /// One estimate per everyday task; empty when the model does not fit.
    pub tasks: Vec<TaskEstimate>,
}

impl PerformanceEstimate {
    /// The object the TypeScript returns, keys in its order.
    pub fn to_value(&self) -> Value {
        let task = |t: &TaskEstimate| Value::Obj(vec![("task".into(), Value::text(t.task)), ("seconds".into(), Value::number(t.seconds))]);
        Value::Obj(vec![
            ("rating".into(), Value::text(self.rating.as_str())),
            ("fit".into(), Value::text(self.fit.as_str())),
            ("tokensPerSecond".into(), Value::number(self.tokens_per_second)),
            ("wordsPerSecond".into(), Value::number(self.words_per_second)),
            ("gpuShare".into(), Value::number(self.gpu_share)),
            ("tasks".into(), Value::Arr(self.tasks.iter().map(task).collect())),
        ])
    }
}

/// Rough guess of whether a model fits in memory.
///
/// Rule of thumb: weights plus ~20% for context and activations. "fits" means it fits in VRAM (or unified
/// memory); "tight" means it needs CPU offload or nearly all of VRAM; "too-big" means not even RAM + VRAM.
pub fn estimate_fit(file_bytes: f64, hw: &Hardware) -> Fit {
    let needed = file_bytes * 1.2;
    let vram = if hw.unified_memory {
        hw.ram_total * 0.75
    } else {
        largest_vram(&hw.gpus)
    };
    if needed <= vram * 0.9 {
        Fit::Fits
    } else if needed <= vram + hw.ram_total * 0.7 {
        Fit::Tight
    } else {
        Fit::TooBig
    }
}

/// Apple Silicon unified memory bandwidth (GB/s) by chip name.
pub fn apple_bandwidth(cpu: &str) -> f64 {
    if contains_ci(cpu, "ultra") {
        800.0
    } else if contains_ci(cpu, "max") {
        400.0
    } else if contains_ci(cpu, "pro") {
        200.0
    } else if contains_ci(cpu, "m4") {
        120.0
    } else {
        100.0
    }
}

/// Memory bandwidth (GB/s) of common GPUs, matched against the name `nvidia-smi` reports. Text generation speed
/// is limited mostly by how fast the weights can be read, so bandwidth is the best single predictor. Unknown
/// NVIDIA cards fall back to a mid-range value.
///
/// Each entry is `(needle, case_insensitive, bandwidth)`, in the TypeScript table's order: the first match wins.
const GPU_BANDWIDTH: &[(&str, bool, f64)] = &[
    ("5090", false, 1792.0),
    ("5080", false, 960.0),
    ("5070 Ti", true, 896.0),
    ("5070", false, 672.0),
    ("5060 Ti", true, 448.0),
    ("5060", false, 448.0),
    ("4090", false, 1008.0),
    ("4080", false, 717.0),
    ("4070 Ti Super", true, 672.0),
    ("4070 Ti", true, 504.0),
    ("4070 Super", true, 504.0),
    ("4070", false, 504.0),
    ("4060 Ti", true, 288.0),
    ("4060", false, 272.0),
    ("3090", false, 936.0),
    ("3080 Ti", true, 912.0),
    ("3080", false, 760.0),
    ("3070 Ti", true, 608.0),
    ("3070", false, 448.0),
    ("3060 Ti", true, 448.0),
    ("3060", false, 360.0),
    ("3050", false, 224.0),
    ("2080 Ti", true, 616.0),
    ("2080", false, 448.0),
    ("2070", false, 448.0),
    ("2060", false, 336.0),
    ("1660", false, 192.0),
    ("1080 Ti", true, 484.0),
    ("1080", false, 320.0),
    ("1070", false, 256.0),
    ("GB10", true, 273.0),
    ("Spark", true, 273.0),
    ("A100", false, 1555.0),
    ("H100", false, 3350.0),
    ("L40", false, 864.0),
    ("A6000", false, 768.0),
    ("A4000", false, 448.0),
    // AMD Radeon.
    ("9070 XT", true, 640.0),
    ("9070", false, 640.0),
    ("9060 XT", true, 322.0),
    ("7900 XTX", true, 960.0),
    ("7900 XT", true, 800.0),
    ("7900 GRE", true, 576.0),
    ("7800 XT", true, 624.0),
    ("7700 XT", true, 432.0),
    ("7600 XT", true, 288.0),
    ("7600", false, 288.0),
    ("6950 XT", true, 576.0),
    ("6900 XT", true, 512.0),
    ("6800 XT", true, 512.0),
    ("6800", false, 512.0),
    ("6750 XT", true, 432.0),
    ("6700 XT", true, 384.0),
    ("6700", false, 320.0),
    ("6650 XT", true, 280.0),
    ("6600 XT", true, 256.0),
    ("6600", false, 224.0),
    ("6500 XT", true, 144.0),
    ("5700 XT", true, 448.0),
    ("5700", false, 448.0),
    ("5600 XT", true, 288.0),
    ("Radeon VII", true, 1024.0),
    ("Vega 64", true, 484.0),
    ("Vega 56", true, 410.0),
    ("MI300", true, 5300.0),
    ("MI250", true, 3200.0),
    ("W7900", true, 864.0),
    ("W7800", true, 576.0),
    // Intel Arc.
    ("B580", false, 456.0),
    ("B570", false, 380.0),
    ("A770", false, 560.0),
    ("A750", false, 512.0),
    ("A580", false, 512.0),
    ("A380", false, 186.0),
];

/// Whether `haystack` contains `needle`, case-insensitively (the TypeScript's `/i` flag).
fn contains_ci(haystack: &str, needle: &str) -> bool {
    haystack.to_ascii_lowercase().contains(&needle.to_ascii_lowercase())
}

/// Bandwidth of the computer's best GPU, or of unified memory on a Mac.
///
/// Returns GB/s, or 0 when there is no usable GPU.
pub fn gpu_bandwidth(hw: &Hardware) -> f64 {
    if hw.unified_memory {
        return if hw.gpus.iter().any(|g| contains_ci(&g.name, "GB10") || contains_ci(&g.name, "Spark")) {
            273.0
        } else {
            apple_bandwidth(&hw.cpu)
        };
    }
    // The TypeScript sorts by `vramTotal` descending (a stable sort) and takes the first: of equals, the first listed.
    let best = hw.gpus.iter().reduce(|best, g| if g.vram_total > best.vram_total { g } else { best });
    // Built-in graphics with little or no memory of their own are no faster than the processor.
    let Some(best) = best else {
        return 0.0;
    };
    if best.vram_total < 2.0 * 1024.0_f64.powi(3) {
        return 0.0;
    }
    GPU_BANDWIDTH
        .iter()
        .find(|(needle, case_insensitive, _)| {
            if *case_insensitive {
                contains_ci(&best.name, needle)
            } else {
                best.name.contains(needle)
            }
        })
        .map(|(_, _, bandwidth)| *bandwidth)
        .unwrap_or(300.0)
}

/// Typical system RAM bandwidth (GB/s) when the CPU does the work.
const CPU_BANDWIDTH: f64 = 50.0;

/// Estimates how fast a model will run on this computer.
///
/// Writing speed ≈ efficiency × bandwidth ÷ bytes read per token. The part of the model in VRAM is read at GPU
/// speed, the rest at RAM speed. For mixture-of-experts models only the active experts are read per token, so pass
/// `active_fraction` (e.g. 0.1 for a 30B model with 3B active). Prompt reading (prefill) is compute-bound and much
/// faster than writing; it is estimated as a multiple of writing speed.
///
/// These are estimates, typically within a factor of two; the UI says so.
pub fn estimate_performance(file_bytes: f64, hw: &Hardware, active_fraction: Option<f64>) -> PerformanceEstimate {
    estimate_with_bandwidth(file_bytes, hw, gpu_bandwidth(hw), active_fraction)
}

/// [`estimate_performance`] for a caller that already has the bandwidth (GB/s; 0 without a usable card).
pub fn estimate_with_bandwidth(file_bytes: f64, hw: &Hardware, gpu_bw: f64, active_fraction: Option<f64>) -> PerformanceEstimate {
    let fit = estimate_fit(file_bytes, hw);
    let gb = 1024.0_f64.powi(3);
    let size_gb = file_bytes / gb;
    let active = size_gb * js_min(1.0, js_max(0.02, active_fraction.unwrap_or(1.0)));
    let vram_gb = if hw.unified_memory {
        (hw.ram_total * 0.75) / gb
    } else {
        largest_vram(&hw.gpus) / gb
    };
    // Leave room for the context (KV cache) and the desktop.
    let usable_vram = js_max(0.0, vram_gb * 0.9 - 1.0);
    let gpu_share = if gpu_bw > 0.0 { js_min(1.0, usable_vram / (size_gb * 1.1)) } else { 0.0 };
    let efficiency = 0.6;
    let seconds_per_token = (active * gpu_share) / if gpu_bw > 0.0 { gpu_bw } else { 1.0 }
        + (active * (1.0 - gpu_share)) / CPU_BANDWIDTH;
    let tokens_per_second = if fit == Fit::TooBig {
        0.0
    } else {
        js_max(0.1, efficiency / seconds_per_token)
    };
    let prefill_per_second = tokens_per_second * if gpu_share > 0.9 {
        40.0
    } else if gpu_share > 0.0 {
        10.0
    } else {
        6.0
    };
    let disk_gb_per_second = 1.2;
    let rating = if fit == Fit::TooBig {
        Rating::TooBig
    } else if tokens_per_second >= 20.0 {
        Rating::Good
    } else if tokens_per_second >= 7.0 {
        Rating::Ok
    } else {
        Rating::Slow
    };
    let tasks = if fit == Fit::TooBig {
        Vec::new()
    } else {
        vec![
            TaskEstimate { task: "short-answer", seconds: round(150.0 / tokens_per_second) },
            TaskEstimate { task: "long-answer", seconds: round(1000.0 / tokens_per_second) },
            TaskEstimate { task: "read-file", seconds: round(3000.0 / prefill_per_second) },
            TaskEstimate { task: "load", seconds: round(size_gb / disk_gb_per_second + 2.0) },
        ]
    };
    PerformanceEstimate {
        rating,
        fit,
        tokens_per_second: round(tokens_per_second),
        words_per_second: round(tokens_per_second * 0.75),
        gpu_share: round(gpu_share),
        tasks,
    }
}

/// `Math.round(n * 10) / 10`, as the TypeScript's `round` helper: halves go toward +∞.
fn round(n: f64) -> f64 {
    let n = n * 10.0;
    let floor = n.floor();
    (if n - floor >= 0.5 { floor + 1.0 } else { floor }) / 10.0
}

/// `Math.max`: `NaN` wins, unlike `f64::max`.
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else { a.max(b) }
}

/// `Math.min`: `NaN` wins, unlike `f64::min`.
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() { f64::NAN } else { a.min(b) }
}

/// `Math.max(0, ...gpus.map((g) => g.vramTotal))`.
fn largest_vram(gpus: &[Gpu]) -> f64 {
    gpus.iter().map(|g| g.vram_total).fold(0.0, js_max)
}
