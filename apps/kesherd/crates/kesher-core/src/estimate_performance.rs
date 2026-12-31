//! `estimateFit`, `appleBandwidth`, `gpuBandwidth` and `estimatePerformance` from
//! `packages/downloads/src/hardware.ts` (R332), library only: the hardware facts are an input, nothing is
//! detected. The TypeScript's `Math.round(n * 10) / 10` is kept as a helper, and the GPU table keeps its order:
//! the first pattern that matches the best card's name wins.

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
    /// The TypeScript's `Fit` text.
    pub fn as_str(self) -> &'static str {
        match self {
            Fit::Fits => "fits",
            Fit::Tight => "tight",
            Fit::TooBig => "too-big",
        }
    }
}

/// How well a model will run here.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rating {
    Good,
    Ok,
    Slow,
    TooBig,
}

impl Rating {
    /// The TypeScript's `Rating` text.
    pub fn as_str(self) -> &'static str {
        match self {
            Rating::Good => "good",
            Rating::Ok => "ok",
            Rating::Slow => "slow",
            Rating::TooBig => "too-big",
        }
    }
}

/// One GPU as `detectHardware` reports it: only the name and its memory are needed here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Gpu {
    /// The card's name, as `nvidia-smi` reports it.
    pub name: String,
    /// Total VRAM in bytes.
    pub vram_total: u64,
}

/// The hardware facts `estimateFit`, `gpuBandwidth` and `estimatePerformance` read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Hardware {
    /// The CPU name, as `os.cpus()` reports it.
    pub cpu: String,
    /// Total system RAM in bytes.
    pub ram_total: u64,
    /// The GPUs found, in PCI bus order.
    pub gpus: Vec<Gpu>,
    /// On Apple Silicon, GPU and CPU share memory, so RAM is also the model budget.
    pub unified_memory: bool,
}

/// Rough guess of whether a model fits in memory.
///
/// Rule of thumb: weights plus ~20% for context and activations. "fits" means it fits in VRAM (or unified
/// memory); "tight" means it needs CPU offload or nearly all of VRAM; "too-big" means not even RAM + VRAM.
pub fn estimate_fit(file_bytes: f64, hw: &Hardware) -> Fit {
    let needed = file_bytes * 1.2;
    let vram = if hw.unified_memory {
        hw.ram_total as f64 * 0.75
    } else {
        hw.gpus.iter().map(|g| g.vram_total as f64).fold(0.0, f64::max)
    };
    if needed <= vram * 0.9 {
        Fit::Fits
    } else if needed <= vram + hw.ram_total as f64 * 0.7 {
        Fit::Tight
    } else {
        Fit::TooBig
    }
}

/// Apple Silicon unified memory bandwidth (GB/s) by chip name.
fn apple_bandwidth(cpu: &str) -> f64 {
    let lower = cpu.to_lowercase();
    if lower.contains("ultra") {
        800.0
    } else if lower.contains("max") {
        400.0
    } else if lower.contains("pro") {
        200.0
    } else if lower.contains("m4") {
        120.0
    } else {
        100.0
    }
}

/// Memory bandwidth (GB/s) of common GPUs, matched against the name `nvidia-smi` reports, in the
/// TypeScript's table order: the first pattern that matches wins. Unknown NVIDIA cards fall back to a
/// mid-range value.
const GPU_BANDWIDTH: &[(&str, f64)] = &[
    ("5090", 1792.0),
    ("5080", 960.0),
    ("5070 ti", 896.0),
    ("5070", 672.0),
    ("5060 ti", 448.0),
    ("5060", 448.0),
    ("4090", 1008.0),
    ("4080", 717.0),
    ("4070 ti super", 672.0),
    ("4070 ti", 504.0),
    ("4070 super", 504.0),
    ("4070", 504.0),
    ("4060 ti", 288.0),
    ("4060", 272.0),
    ("3090", 936.0),
    ("3080 ti", 912.0),
    ("3080", 760.0),
    ("3070 ti", 608.0),
    ("3070", 448.0),
    ("3060 ti", 448.0),
    ("3060", 360.0),
    ("3050", 224.0),
    ("2080 ti", 616.0),
    ("2080", 448.0),
    ("2070", 448.0),
    ("2060", 336.0),
    ("1660", 192.0),
    ("1080 ti", 484.0),
    ("1080", 320.0),
    ("1070", 256.0),
    ("gb10", 273.0),
    ("spark", 273.0),
    ("a100", 1555.0),
    ("h100", 3350.0),
    ("l40", 864.0),
    ("a6000", 768.0),
    ("a4000", 448.0),
    // AMD Radeon.
    ("9070 xt", 640.0),
    ("9070", 640.0),
    ("9060 xt", 322.0),
    ("7900 xtx", 960.0),
    ("7900 xt", 800.0),
    ("7900 gre", 576.0),
    ("7800 xt", 624.0),
    ("7700 xt", 432.0),
    ("7600 xt", 288.0),
    ("7600", 288.0),
    ("6950 xt", 576.0),
    ("6900 xt", 512.0),
    ("6800 xt", 512.0),
    ("6800", 512.0),
    ("6750 xt", 432.0),
    ("6700 xt", 384.0),
    ("6700", 320.0),
    ("6650 xt", 280.0),
    ("6600 xt", 256.0),
    ("6600", 224.0),
    ("6500 xt", 144.0),
    ("5700 xt", 448.0),
    ("5700", 448.0),
    ("5600 xt", 288.0),
    ("radeon vii", 1024.0),
    ("vega 64", 484.0),
    ("vega 56", 410.0),
    ("mi300", 5300.0),
    ("mi250", 3200.0),
    ("w7900", 864.0),
    ("w7800", 576.0),
    // Intel Arc.
    ("b580", 456.0),
    ("b570", 380.0),
    ("a770", 560.0),
    ("a750", 512.0),
    ("a580", 512.0),
    ("a380", 186.0),
];

/// Bandwidth of the computer's best GPU, or of unified memory on a Mac.
pub fn gpu_bandwidth(hw: &Hardware) -> f64 {
    if hw.unified_memory {
        return if hw.gpus.iter().any(|g| {
            let lower = g.name.to_lowercase();
            lower.contains("gb10") || lower.contains("spark")
        }) {
            273.0
        } else {
            apple_bandwidth(&hw.cpu)
        };
    }
    // The best card is the one with the most VRAM; the TypeScript sorts a copy (stable), so equal
    // cards keep their order and the first of them wins.
    let mut best: Option<&Gpu> = None;
    for gpu in &hw.gpus {
        if best.is_none_or(|b: &Gpu| gpu.vram_total > b.vram_total) {
            best = Some(gpu);
        }
    }
    // Built-in graphics with little or no memory of their own are no faster than the processor.
    let Some(best) = best else { return 0.0 };
    if best.vram_total < 2 * 1024 * 1024 * 1024 {
        return 0.0;
    }
    let lower = best.name.to_lowercase();
    GPU_BANDWIDTH.iter().find(|(pattern, _)| lower.contains(pattern)).map(|(_, bw)| *bw).unwrap_or(300.0)
}

/// Typical system RAM bandwidth (GB/s) when the CPU does the work.
const CPU_BANDWIDTH: f64 = 50.0;

/// A time estimate for one everyday task.
#[derive(Debug, Clone, PartialEq)]
pub struct TaskEstimate {
    /// Key for the UI's translations: `short-answer`, `long-answer`, `load`, `read-file`.
    pub task: &'static str,
    pub seconds: f64,
}

/// Everything the UI shows about how a model will run on this computer.
#[derive(Debug, Clone, PartialEq)]
pub struct PerformanceEstimate {
    pub rating: Rating,
    pub fit: Fit,
    /// Expected writing speed.
    pub tokens_per_second: f64,
    /// Roughly words per second (a token is about ¾ of an English word).
    pub words_per_second: f64,
    /// Share of the model that fits on the GPU, 0–1.
    pub gpu_share: f64,
    pub tasks: Vec<TaskEstimate>,
}

/// JavaScript's `Math.round(n * 10) / 10`: halves go toward +∞ (so `-0.5` rounds to `0`, not `-1`).
fn round(n: f64) -> f64 {
    (n * 10.0 + 0.5).floor() / 10.0
}

/// JavaScript's `Math.min`: NaN in, NaN out (Rust's `f64::min` returns the other operand).
fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

/// JavaScript's `Math.max`: NaN in, NaN out (Rust's `f64::max` returns the other operand).
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.max(b)
    }
}

/// Estimates how fast a model will run on this computer.
///
/// Writing speed ≈ efficiency × bandwidth ÷ bytes read per token. The part of the model in VRAM is read
/// at GPU speed, the rest at RAM speed. For mixture-of-experts models only the active experts are read per
/// token, so pass `active_fraction` (e.g. 0.1 for a 30B model with 3B active). Prompt reading (prefill) is
/// compute-bound and much faster than writing; it is estimated as a multiple of writing speed.
pub fn estimate_performance(file_bytes: f64, hw: &Hardware, active_fraction: Option<f64>) -> PerformanceEstimate {
    let fit = estimate_fit(file_bytes, hw);
    let gb = 1024.0 * 1024.0 * 1024.0;
    let size_gb = file_bytes / gb;
    let active = size_gb * active_fraction.unwrap_or(1.0).clamp(0.02, 1.0);
    let gpu_bw = gpu_bandwidth(hw);
    let vram_gb = if hw.unified_memory {
        (hw.ram_total as f64 * 0.75) / gb
    } else {
        hw.gpus.iter().map(|g| g.vram_total as f64).fold(0.0, f64::max) / gb
    };
    // Leave room for the context (KV cache) and the desktop.
    let usable_vram = (vram_gb * 0.9 - 1.0).max(0.0);
    let gpu_share = if gpu_bw > 0.0 { js_min(usable_vram / (size_gb * 1.1), 1.0) } else { 0.0 };
    let efficiency = 0.6;
    let seconds_per_token = (active * gpu_share) / (if gpu_bw == 0.0 { 1.0 } else { gpu_bw }) + (active * (1.0 - gpu_share)) / CPU_BANDWIDTH;
    let tokens_per_second = if fit == Fit::TooBig { 0.0 } else { js_max(efficiency / seconds_per_token, 0.1) };
    let prefill_per_second = tokens_per_second * (if gpu_share > 0.9 {
        40.0
    } else if gpu_share > 0.0 {
        10.0
    } else {
        6.0
    });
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
