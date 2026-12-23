//! The image engine, stable-diffusion.cpp (K130), as packages/core/src/sdcpp.ts has it: change both together. The model
//! families, the download choice, the arguments of a run and its progress. `tests/engine_sdcpp.rs` replays what the
//! TypeScript writes (the run's arguments are checked there by hand: the TypeScript builds them inside the engine).
//! [`run_image`] runs the program and [`draw`] makes the second, gentler try; the downloads are
//! not ported.

use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};

use super::run::run;
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use crate::agent_rules::{found, js_space, pattern};

macro_rules! is {
    ($text:expr, $source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        found(CELL.get_or_init(|| pattern($source, true)), $text)
    }};
}

/// A model family: what a run of its models needs.
#[derive(Debug, Clone, PartialEq)]
pub struct Family {
    /// `wan`, `qwen-image`, `flux` or `checkpoint`.
    pub id: &'static str,
    /// How the model file is passed.
    pub model_flag: &'static str,
    /// The files it needs besides the model, as `(flag, path in the repository)`.
    pub companions: &'static [(&'static str, &'static str)],
    /// Extra arguments.
    pub args: &'static [&'static str],
    /// Steps.
    pub steps: u32,
    /// Guidance.
    pub cfg: f64,
    /// Video models: `(frames, frames a second)`.
    pub video: Option<(u32, u32)>,
}

const WAN: Family = Family {
    id: "wan",
    model_flag: "--diffusion-model",
    companions: &[("--vae", "split_files/vae/wan_2.1_vae.safetensors"), ("--t5xxl", "umt5-xxl-encoder-Q5_K_M.gguf")],
    args: &["--sampling-method", "euler", "--flow-shift", "3.0", "--diffusion-fa"],
    steps: 30,
    cfg: 6.0,
    video: Some((33, 16)),
};
const QWEN: Family = Family {
    id: "qwen-image",
    model_flag: "--diffusion-model",
    companions: &[("--vae", "split_files/vae/qwen_image_vae.safetensors"), ("--llm", "Qwen2.5-VL-7B-Instruct-UD-Q4_K_XL.gguf")],
    args: &["--sampling-method", "euler", "--flow-shift", "3", "--diffusion-fa"],
    steps: 20,
    cfg: 2.5,
    video: None,
};
const FLUX: Family = Family {
    id: "flux",
    model_flag: "--diffusion-model",
    companions: &[("--vae", "ae.safetensors"), ("--clip_l", "clip_l.safetensors"), ("--t5xxl", "t5xxl-Q8_0.gguf")],
    args: &["--sampling-method", "euler", "--diffusion-fa"],
    steps: 20,
    cfg: 1.0,
    video: None,
};
const CHECKPOINT: Family = Family { id: "checkpoint", model_flag: "-m", companions: &[], args: &["--sampling-method", "euler_a"], steps: 20, cfg: 7.0, video: None };

/// The family of a model file, with fewer steps for the distilled models.
pub fn family_for(file: &str) -> Family {
    let name = file.rsplit(['/', std::path::MAIN_SEPARATOR]).next().unwrap_or_default();
    let mut family = if is!(name, r"wan2[._]?[12]") {
        WAN
    } else if is!(name, r"qwen[-_ ]?image") {
        QWEN
    } else if is!(name, r"flux") {
        FLUX
    } else {
        CHECKPOINT
    };
    if is!(name, r"turbo|lightning|schnell|distill") {
        family.cfg = if family.id == "checkpoint" { 1.5 } else { 1.0 };
        family.steps = if is!(name, r"schnell") { 4 } else { 8 };
    }
    family
}

/// Whether a model is an MLX one.
pub fn is_mlx(path: &str) -> bool {
    is!(path, r"(\A|[-_./ ])mlx([-_./ ]|\z)")
}

/// The release files to download, as `(engine, CUDA runtime)`; `platform` and `arch` are Node's names.
pub fn pick_sd_assets<'a>(names: &[&'a str], platform: &str, arch: &str, nvidia: bool) -> Option<(&'a str, Option<&'a str>)> {
    let find = |test: &dyn Fn(&str) -> bool| names.iter().copied().find(|n| test(n));
    let engine = match platform {
        "win32" => {
            if let Some(cuda) = nvidia.then(|| find(&|n| is!(n, r"bin-win-cuda12-x64\.zip\z"))).flatten() {
                return Some((cuda, find(&|n| is!(n, r"cudart{D}*win{D}*cu(da)?12{D}*x64\.zip\z"))));
            }
            find(&|n| is!(n, r"bin-win-vulkan-x64\.zip\z")).or_else(|| find(&|n| is!(n, r"bin-win-avx2-x64\.zip\z"))).or_else(|| find(&|n| is!(n, r"bin-win-{D}*x64\.zip\z")))
        }
        "darwin" if arch == "arm64" => find(&|n| is!(n, r"bin-Darwin-{D}*arm64\.zip\z")),
        "darwin" => find(&|n| is!(n, r"bin-Darwin-{D}*x86_64\.zip\z")),
        _ => find(&|n| is!(n, r"bin-Linux-{D}*x86_64-vulkan\.zip\z")).or_else(|| find(&|n| is!(n, r"bin-Linux-{D}*x86_64\.zip\z"))),
    };
    engine.map(|e| (e, None))
}

/// Keeps each `--x-on-cpu` flag once.
pub fn dedupe_cpu_flags(args: Vec<String>) -> Vec<String> {
    let mut seen: Vec<String> = Vec::new();
    args.into_iter()
        .filter(|a| {
            let on_cpu = a.strip_prefix("--").and_then(|r| r.strip_suffix("-on-cpu")).is_some_and(|m| !m.is_empty() && m.bytes().all(|b| b.is_ascii_lowercase() || b == b'-'));
            if !on_cpu {
                return true;
            }
            let new = !seen.contains(a);
            seen.push(a.clone());
            new
        })
        .collect()
}

/// The memory flags: on an NVIDIA card of `vram_gb` that the files do not fit, the encoder or everything moves to the
/// processor. `sizes` are the model's bytes and then its companions'.
pub fn memory_args(vram_gb: Option<f64>, family: &Family, sizes: &[u64]) -> Vec<String> {
    let mut args = vec!["--vae-tiling".to_string()];
    let Some(vram) = vram_gb.filter(|v| *v > 0.0) else { return args };
    let gb = |s: &[u64]| s.iter().sum::<u64>() as f64 / f64::from(1u32 << 30);
    let (total, headroom) = (gb(sizes), 3.5);
    if total + headroom > vram {
        let encoders = gb(sizes.get(1..).unwrap_or_default());
        let flag = if !family.companions.is_empty() && total - encoders + headroom <= vram { "--clip-on-cpu" } else { "--offload-to-cpu" };
        args.push(flag.to_string());
    }
    args
}

/// One run.
#[derive(Debug, Clone, Default)]
pub struct Run<'a> {
    /// The model file.
    pub model: &'a str,
    /// Where each companion of the family is, in its order.
    pub companions: &'a [String],
    /// The prompt.
    pub prompt: &'a str,
    /// What to avoid.
    pub negative: Option<&'a str>,
    /// Width.
    pub width: u32,
    /// Height.
    pub height: u32,
    /// Steps, 0 for the family's.
    pub steps: u32,
    /// Seed.
    pub seed: i64,
    /// The result file.
    pub out: &'a str,
    /// Image to image: the start picture and its strength.
    pub init: Option<(&'a str, f64)>,
    /// Inpainting mask (with `init`).
    pub mask: Option<&'a str>,
    /// Video frames asked for.
    pub frames: Option<u32>,
    /// The folder of LoRA files, when it exists.
    pub lora_dir: Option<&'a str>,
}

/// The program's arguments for a run; `memory` is [`memory_args`], `gentle` the second try after a lost device.
pub fn run_args(family: &Family, run: &Run<'_>, memory: &[String], gentle: bool) -> Vec<String> {
    let mut a: Vec<String> = Vec::new();
    let mut add = |items: &[&str]| a.extend(items.iter().map(|s| s.to_string()));
    if let Some((frames, fps)) = family.video {
        // A whole number of fours plus one.
        let asked = f64::from(run.frames.unwrap_or(frames));
        let frames = (((asked - 1.0) / 4.0 + 0.5).floor() * 4.0 + 1.0).max(5.0);
        add(&["-M", "vid_gen", "--video-frames", &frames.to_string(), "--fps", &fps.to_string()]);
    }
    add(&[family.model_flag, run.model]);
    for ((flag, _), path) in family.companions.iter().zip(run.companions) {
        add(&[flag, path]);
    }
    add(family.args);
    add(&["-p", run.prompt]);
    if let Some(n) = run.negative.filter(|n| !n.is_empty()) {
        add(&["-n", n]);
    }
    let steps = if run.steps == 0 { family.steps } else { run.steps };
    add(&["-W", &run.width.to_string(), "-H", &run.height.to_string(), "--steps", &steps.to_string(), "--cfg-scale", &family.cfg.to_string(), "-s", &run.seed.to_string(), "-o", run.out]);
    if let Some((init, strength)) = run.init.filter(|_| family.video.is_none()) {
        add(&["-i", init, "--strength", &strength.to_string()]);
        if let Some(mask) = run.mask {
            add(&["--mask", mask]);
        }
    }
    if let Some(dir) = run.lora_dir.filter(|_| is!(run.prompt, r"<lora:")) {
        add(&["--lora-model-dir", dir]);
    }
    a.extend_from_slice(memory);
    if gentle {
        a.extend(["--clip-on-cpu", "--vae-on-cpu"].map(str::to_string));
    }
    dedupe_cpu_flags(a)
}

/// What the engine is doing.
#[derive(Debug, Clone, PartialEq)]
pub struct Progress {
    /// `loading`, `encoding`, `sampling` or `decoding`.
    pub phase: &'static str,
    /// The step.
    pub step: Option<f64>,
    /// All steps.
    pub steps: Option<f64>,
    /// Seconds per step.
    pub seconds_per_step: Option<f64>,
    /// `gpu` or `cpu`.
    pub device: Option<&'static str>,
}

/// The last progress bar `| 3/20 - 1.5s/it` in the text.
fn last_bar(text: &str) -> Option<(f64, f64, Option<f64>)> {
    fn digits(s: &str, more: char) -> (&str, &str) {
        let end = s.find(|c: char| !(c.is_ascii_digit() || c == more)).unwrap_or(s.len());
        s.split_at(end)
    }
    let space = |s: &'_ str| -> usize { s.len() - s.trim_start_matches(js_space).len() };
    text.match_indices('|').rev().find_map(|(at, _)| {
        let mut rest = &text[at + 1..];
        rest = &rest[space(rest)..];
        let (step, after) = digits(rest, '0');
        let (all, after) = digits(after.strip_prefix('/')?, '0');
        rest = after[space(after)..].strip_prefix('-')?;
        rest = &rest[space(rest)..];
        let (value, after) = digits(rest, '.');
        let unit = &after[space(after)..];
        let per_second = unit.starts_with("it/s");
        if step.is_empty() || all.is_empty() || value.is_empty() || !(per_second || unit.starts_with("s/it")) {
            return None;
        }
        let v = value.parse::<f64>().ok();
        let seconds = if per_second { v.filter(|v| *v > 0.0).map(|v| 1.0 / v) } else { v };
        Some((step.parse().ok()?, all.parse().ok()?, seconds))
    })
}

/// The progress after reading the output so far.
pub fn progress_from(text: &str, previous: &Progress) -> Progress {
    let mut next = previous.clone();
    if is!(text, r"ggml_cuda_init|CUDA devices|using CUDA backend") {
        next.device = Some("gpu");
    } else if next.device.is_none() && is!(text, r"using CPU backend") {
        next.device = Some("cpu");
    }
    if next.phase == "loading" && is!(text, r"get_learned_condition|text encoder|conditioner") {
        next.phase = "encoding";
    }
    if matches!(next.phase, "loading" | "encoding") && is!(text, r"sampling|generating image") {
        next.phase = "sampling";
    }
    if let Some((step, steps, seconds)) = last_bar(text) {
        next.phase = "sampling";
        next.step = Some(step);
        next.steps = Some(steps);
        next.seconds_per_step = seconds;
    }
    let tail = text.char_indices().rev().nth(599).map_or(text, |(i, _)| &text[i..]);
    if next.step.is_some_and(|s| s != 0.0) && next.step == next.steps && is!(tail, r"decode_first_stage|decoding|vae{D}*(decode|tiling)") {
        next.phase = "decoding";
    }
    next
}

/// ggml's switches for a gentler Vulkan run.
pub const GENTLE_VULKAN: [(&str, &str); 3] = [("GGML_VK_DISABLE_COOPMAT", "1"), ("GGML_VK_DISABLE_COOPMAT2", "1"), ("GGML_VK_DISABLE_INTEGER_DOT_PRODUCT", "1")];

/// Whether the error says the graphics driver reset the card.
pub fn device_lost(message: &str) -> bool {
    is!(message, r"DeviceLost|DEVICE_LOST|vk::{D}*ErrorDevice")
}

/// The last `n` UTF-8 characters.
fn tail_of(text: &str, n: usize) -> &str {
    text.char_indices().rev().nth(n - 1).map_or(text, |(at, _)| &text[at..])
}

fn last_lines(text: &str, n: usize) -> String {
    let lines: Vec<&str> = text.split('\n').collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

/// Runs the image program once: `command` has its arguments and folder, `out` is the result file it was told to write
/// (removed after reading, and after a failed or stopped run). `on` sees the progress.
pub fn run_image(command: &mut Command, out: &Path, video: bool, stop: &AtomicBool, on: &mut dyn FnMut(&Progress)) -> Result<Vec<u8>, String> {
    let mut progress = Progress { phase: "loading", step: None, steps: None, seconds_per_step: None, device: None };
    let mut text = String::new();
    let ended = run(command, None, stop, &mut |chunk| {
        text.push_str(chunk);
        text = tail_of(&text, 8000).to_string();
        progress = progress_from(&text, &progress);
        on(&progress);
    });
    let data = ended.and_then(|e| match e.code {
        Some(0) => fs::read(out).map_err(|_| format!("The image engine finished without {}:\n{}", if video { "a video" } else { "an image" }, last_lines(&text, 12))),
        code => Err(format!("The image engine failed (exit code {}):\n{}", code.map_or_else(|| "null".to_string(), |c| c.to_string()), last_lines(&text, 12))),
    });
    let _ = fs::remove_file(out);
    data
}

/// A picture, with the second, gentler try after a lost device. `gentle` is remembered for the next pictures; `once`
/// runs the program, gently or not.
pub fn draw<T>(gentle: &mut bool, stop: &AtomicBool, once: &mut dyn FnMut(bool) -> Result<T, String>) -> Result<T, String> {
    let before = *gentle;
    once(before).or_else(|e| {
        if before || stop.load(Ordering::SeqCst) || !device_lost(&e) {
            return Err(e);
        }
        *gentle = true;
        once(true).map_err(|again| format!("{again}\n\nThe graphics driver reset the card while drawing (Vulkan \"device lost\"), also in the gentler mode. This is a driver problem, not the model: update the graphics driver (on Linux, Mesa 25.1 or newer for Radeon RX 9000 cards) and try again."))
    })
}
