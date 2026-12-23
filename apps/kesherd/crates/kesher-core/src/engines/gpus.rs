//! The graphics cards (K127), as packages/core/src/gpus.ts (how llama.cpp uses them) and gpu-watch.ts (who uses them
//! now) have it: change them together. `tests/engine_gpus.rs` replays what the TypeScript writes. Nothing in the
//! service uses it yet.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use crate::agent_rules::{found, js_space, pattern};

/// One NVIDIA card, as detected.
#[derive(Debug, Clone, PartialEq)]
pub struct Gpu {
    /// Its number in PCI bus order.
    pub index: u32,
    /// Its name.
    pub name: String,
    /// Memory, bytes.
    pub vram_total: f64,
    /// Free memory, bytes.
    pub vram_free: f64,
    /// Compute capability, when known.
    pub compute_cap: Option<f64>,
}

/// `auto`, one card, or always split.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum GpuMode {
    /// The fastest card alone when the model fits it, else all.
    Auto,
    /// Always one card.
    Fastest,
    /// Always split.
    All,
}

/// The user's choice.
#[derive(Debug, Clone)]
pub struct GpuPrefs {
    /// The mode.
    pub mode: GpuMode,
    /// Cards to use (default all).
    pub used: Option<Vec<u32>>,
    /// Shares per used card.
    pub split: Option<Vec<f64>>,
    /// The card that leads.
    pub main: Option<u32>,
}

/// What to start an engine with.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct GpuPlan {
    /// Extra llama-server arguments.
    pub args: Vec<String>,
    /// Environment for the engine.
    pub env: Vec<(&'static str, String)>,
    /// The cards used, leader first.
    pub cards: Vec<u32>,
    /// Each card's share in percent, in PCI order.
    pub parts: Vec<(u32, f64)>,
    /// One line for the user.
    pub summary: String,
}

macro_rules! is {
    ($text:expr, $source:expr, $any_case:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        found(CELL.get_or_init(|| pattern($source, $any_case)), $text)
    }};
}

fn speed_of(g: &Gpu) -> f64 {
    let n = g.name.as_str();
    let cap = g.compute_cap.unwrap_or_else(|| {
        if is!(n, r"{B}50[0-9]0{B}", false) {
            12.0
        } else if is!(n, r"{B}40[0-9]0{B}", false) {
            8.9
        } else if is!(n, r"{B}30[0-9]0{B}", false) {
            8.6
        } else if is!(n, r"{B}20[0-9]0{B}", false) {
            7.5
        } else {
            6.0
        }
    });
    cap * 1000.0 + g.vram_total / f64::from(1u32 << 30)
}

/// Plans how llama.cpp uses the cards for one model of `model_bytes`, keeping `context_bytes` for the context.
pub fn plan_gpus(gpus: &[Gpu], prefs: &GpuPrefs, model_bytes: f64, context_bytes: f64) -> GpuPlan {
    let mut pool: Vec<&Gpu> = gpus.iter().filter(|g| prefs.used.as_ref().is_none_or(|u| u.contains(&g.index))).collect();
    pool.sort_by_key(|g| g.index);
    let fastest = pool.iter().copied().reduce(|best, g| if speed_of(g) > speed_of(best) { g } else { best });
    let Some(leader) = pool.iter().copied().find(|g| Some(g.index) == prefs.main).or(fastest) else { return GpuPlan::default() };
    let mut env = vec![("CUDA_DEVICE_ORDER", "PCI_BUS_ID".to_string())];
    let fits = model_bytes > 0.0 && model_bytes + context_bytes <= leader.vram_free * 0.92;
    if pool.len() == 1 || prefs.mode == GpuMode::Fastest || (prefs.mode == GpuMode::Auto && fits) {
        env.push(("CUDA_VISIBLE_DEVICES", leader.index.to_string()));
        let summary = if pool.len() > 1 { format!("Using {} only (the model fits on it, which is faster than splitting)", leader.name) } else { format!("Using {}", leader.name) };
        return GpuPlan { args: vec![], env, cards: vec![leader.index], parts: vec![(leader.index, 100.0)], summary };
    }
    env.push(("CUDA_VISIBLE_DEVICES", pool.iter().map(|g| g.index.to_string()).collect::<Vec<_>>().join(",")));
    let raw: Vec<f64> = match &prefs.split {
        Some(s) if s.len() == pool.len() && s.iter().all(|x| *x > 0.0) => s.clone(),
        _ => pool.iter().map(|g| g.vram_free.max(1.0)).collect(),
    };
    let total: f64 = raw.iter().sum();
    let shares: Vec<f64> = raw.iter().map(|x| (x / total * 100.0 + 0.5).floor()).collect();
    let main_at = pool.iter().position(|g| g.index == leader.index).unwrap_or(0);
    let join = shares.iter().map(|s| s.to_string()).collect::<Vec<_>>().join(",");
    let names = pool.iter().zip(&shares).map(|(g, s)| format!("{} ({s}%)", g.name)).collect::<Vec<_>>().join(" and ");
    let mut cards = vec![leader.index];
    cards.extend(pool.iter().map(|g| g.index).filter(|i| *i != leader.index));
    GpuPlan {
        args: ["--split-mode", "layer", "--tensor-split", &join, "--main-gpu", &main_at.to_string()].map(str::to_string).to_vec(),
        env,
        cards,
        parts: pool.iter().map(|g| g.index).zip(shares.iter().copied()).collect(),
        summary: format!("Split across {names}; {} leads", leader.name),
    }
}

/// Whether the user's own llama-server arguments already choose the cards.
pub fn user_chose_gpus(args: &[String]) -> bool {
    args.iter().any(|a| ["--tensor-split", "-ts", "--main-gpu", "-mg", "--split-mode", "-sm", "--device", "-dev"].contains(&a.as_str()))
}

/// One row of `nvidia-smi pmon`.
#[derive(Debug, Clone, PartialEq)]
pub struct PmonRow {
    /// The process.
    pub pid: f64,
    /// `G`, `C`, `C+G` or empty.
    pub kind: String,
    /// Processor use of the card, percent.
    pub sm_pct: f64,
    /// Memory, MB.
    pub fb_mb: f64,
    /// The program's name as printed.
    pub command: String,
}

/// `Number(x)` of a cell, when it is a plain number.
fn num(s: &str) -> Option<f64> {
    let s = s.trim_matches(js_space);
    if s.is_empty() {
        return Some(0.0);
    }
    s.parse::<f64>().ok().filter(|n| n.is_finite())
}

fn cell(s: Option<&str>) -> f64 {
    s.and_then(num).filter(|n| *n > 0.0).unwrap_or(0.0)
}

fn words(s: &str) -> Vec<&str> {
    s.split(js_space).filter(|w| !w.is_empty()).collect()
}

/// The rows of `nvidia-smi pmon -c 1 -s um`, with columns found by the header line.
pub fn parse_pmon(out: &str) -> Vec<PmonRow> {
    let lines: Vec<&str> = out.split('\n').map(|l| l.trim_matches(js_space)).collect();
    let Some(head) = lines.iter().find(|l| is!(l, r"\A#{S}*gpu{S}+pid{B}", true)) else { return Vec::new() };
    let head = head.trim_start_matches('#').to_lowercase();
    let cols = words(&head);
    let at = |name: &str| cols.iter().position(|c| *c == name);
    let (Some(pid_at), Some(command_at)) = (at("pid"), at("command")) else { return Vec::new() };
    lines
        .iter()
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .filter_map(|l| {
            let f = words(l);
            let pid = f.get(pid_at).and_then(|v| num(v)).filter(|p| p.fract() == 0.0 && *p > 0.0)?;
            if f.len() <= command_at {
                return None;
            }
            let get = |name: &str| at(name).and_then(|i| f.get(i).copied());
            let kind = get("type").filter(|t| *t != "-").unwrap_or_default().to_string();
            Some(PmonRow { pid, kind, sm_pct: cell(get("sm")), fb_mb: cell(get("fb")), command: f[command_at..].join(" ") })
        })
        .collect()
}

/// A program on the card as the compute list names it.
#[derive(Debug, Clone, PartialEq)]
pub struct GpuApp {
    /// The process.
    pub pid: f64,
    /// Its path or name.
    pub name: String,
    /// Memory, bytes.
    pub bytes: f64,
}

/// The rows of `--query-compute-apps=pid,process_name,used_memory`.
pub fn parse_gpu_apps(out: &str) -> Vec<GpuApp> {
    out.split('\n')
        .filter_map(|line| {
            let p: Vec<&str> = line.split(',').map(|x| x.trim_matches(js_space)).collect();
            if p.len() < 3 || p[0].is_empty() || !p[0].bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            Some(GpuApp { pid: p[0].parse().ok()?, name: p[1..p.len() - 1].join(","), bytes: num(p[p.len() - 1]).unwrap_or(0.0) * 1024.0 * 1024.0 })
        })
        .collect()
}

/// A program's name without folder and ending, lower case.
pub fn program_key(name: &str) -> String {
    let name = name.trim_matches(js_space);
    let name = name.rsplit(['/', '\\']).next().unwrap_or_default().to_lowercase();
    [".exe", ".ex", ".e"].iter().find_map(|end| name.strip_suffix(end)).unwrap_or(&name).to_string()
}

/// What one program uses of the card.
#[derive(Debug, Clone, PartialEq)]
pub struct GpuProcess {
    /// Its name.
    pub name: String,
    /// Memory, MB.
    pub vram_mb: f64,
    /// 3D use, percent.
    pub gpu_pct: f64,
}

/// The process id in a counter's path (`pid_123`).
fn counter_pid(path: &str) -> Option<u64> {
    let lower = path.to_ascii_lowercase();
    lower.match_indices("pid_").find_map(|(i, _)| {
        let digits: String = lower[i + 4..].chars().take_while(char::is_ascii_digit).collect();
        (!digits.is_empty()).then(|| digits.parse().unwrap_or(u64::MAX))
    })
}

/// Windows' own counters (`typeperf` CSV) as use per program: the last sample, KesherAI's own processes left out.
pub fn parse_typeperf_gpu(out: &str, names: &HashMap<u64, String>, own: &HashSet<u64>) -> Vec<GpuProcess> {
    let rows: Vec<Vec<&str>> = out
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .filter(|l| l.starts_with('"'))
        .map(|l| {
            l.split("\",\"")
                .map(|c| {
                    let c = c.strip_prefix('"').unwrap_or(c);
                    c.strip_suffix('"').unwrap_or(c)
                })
                .collect()
        })
        .collect();
    let [head, .., last] = rows.as_slice() else { return Vec::new() };
    let mut order: Vec<u64> = Vec::new();
    let mut by: HashMap<u64, GpuProcess> = HashMap::new();
    // Memory first, then use, as the TypeScript adds them.
    for memory in [true, false] {
        for (i, path) in head.iter().enumerate().skip(1) {
            let Some(pid) = counter_pid(path).filter(|p| !own.contains(p)) else { continue };
            let lower = path.to_ascii_lowercase();
            let is_memory = lower.contains("dedicated usage");
            if is_memory != memory || (!is_memory && !lower.contains("utilization percentage")) {
                continue;
            }
            if !is_memory && !lower.contains("engtype_3d") {
                continue;
            }
            let value = last.get(i).and_then(|v| num(v)).unwrap_or(0.0);
            let entry = by.entry(pid).or_insert_with(|| {
                order.push(pid);
                GpuProcess { name: names.get(&pid).cloned().unwrap_or_else(|| format!("pid {pid}")), vram_mb: 0.0, gpu_pct: 0.0 }
            });
            if memory {
                entry.vram_mb += value / (1024.0 * 1024.0);
            } else {
                entry.gpu_pct += value;
            }
        }
    }
    order.iter().filter_map(|p| by.remove(p)).filter(|g| g.vram_mb > 0.0 || g.gpu_pct > 0.0).collect()
}

/// Why `nvidia-smi` gave nothing.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SmiError {
    /// There is no such program: never asked again.
    Missing,
    /// It failed or took too long.
    Failed,
}

/// What the reader asks of the system.
pub trait GpuSystem {
    /// Runs `nvidia-smi` with the arguments.
    fn smi(&mut self, args: &[&str]) -> Result<String, SmiError>;
    /// Windows' counters (`typeperf` CSV), `None` where there are none.
    fn counters(&mut self) -> Option<String>;
}

/// Minimum time between two looks, ms.
pub const GPU_LOOK_MS: f64 = 10_000.0;
/// Time between looks while nothing heavy was seen and nothing of ours runs.
pub const GPU_IDLE_LOOK_MS: f64 = 60_000.0;

/// Says whether a list shows nothing worth watching.
pub type Calm<'a> = &'a dyn Fn(&[GpuProcess]) -> bool;

/// Reads the use of the card per program.
pub struct GpuReader {
    at: f64,
    list: Vec<GpuProcess>,
    absent: bool,
    pmon: bool,
}

impl Default for GpuReader {
    fn default() -> Self {
        GpuReader { at: f64::NEG_INFINITY, list: Vec::new(), absent: false, pmon: true }
    }
}

impl GpuReader {
    /// The programs on the card, at most every 10 s; with `calm` saying the last list shows nothing, every minute.
    pub fn read(&mut self, system: &mut dyn GpuSystem, now: f64, names: &HashMap<u64, String>, own: &HashSet<u64>, calm: Option<Calm<'_>>) -> Vec<GpuProcess> {
        let gap = if calm.is_some_and(|c| c(&self.list)) { GPU_IDLE_LOOK_MS } else { GPU_LOOK_MS };
        if now - self.at < gap {
            return self.list.clone();
        }
        let mut list = self.look_smi(system, names, own);
        if !list.iter().any(|g| g.vram_mb > 0.0 || g.gpu_pct > 0.0) {
            if let Some(out) = system.counters() {
                let counted = parse_typeperf_gpu(&out, names, own);
                if !counted.is_empty() {
                    list = counted;
                }
            }
        }
        self.at = now;
        self.list = list.clone();
        list
    }

    fn look_smi(&mut self, system: &mut dyn GpuSystem, names: &HashMap<u64, String>, own: &HashSet<u64>) -> Vec<GpuProcess> {
        if self.absent {
            return Vec::new();
        }
        let name = |pid: f64, fallback: &str| names.get(&(pid as u64)).cloned().unwrap_or_else(|| program_key(fallback));
        if self.pmon {
            match system.smi(&["pmon", "-c", "1", "-s", "um"]) {
                Ok(out) => {
                    let rows = parse_pmon(&out).into_iter().filter(|r| !own.contains(&(r.pid as u64)));
                    return rows.map(|r| GpuProcess { name: name(r.pid, &r.command), vram_mb: r.fb_mb, gpu_pct: r.sm_pct }).collect();
                }
                Err(SmiError::Missing) => {
                    self.absent = true;
                    return Vec::new();
                }
                // An old driver or a card pmon does not cover: the compute list instead.
                Err(SmiError::Failed) => self.pmon = false,
            }
        }
        let asked = system.smi(&["--query-compute-apps=pid,process_name,used_memory", "--format=csv,noheader,nounits"]).and_then(|apps| Ok((apps, system.smi(&["--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"])?)));
        let (apps, total) = match asked {
            Ok(out) => out,
            Err(e) => {
                self.absent |= e == SmiError::Missing;
                return Vec::new();
            }
        };
        let total = cell(total.split('\n').next().map(|l| l.trim_matches(js_space)));
        let apps: Vec<GpuApp> = parse_gpu_apps(&apps).into_iter().filter(|a| !own.contains(&(a.pid as u64))).collect();
        // The card's use cannot be split by process: it goes to the one holding most memory.
        let top = apps.iter().enumerate().reduce(|best, x| if x.1.bytes > best.1.bytes { x } else { best }).map(|(i, _)| i);
        apps.iter().enumerate().map(|(i, a)| GpuProcess { name: name(a.pid, &a.name), vram_mb: a.bytes / (1024.0 * 1024.0), gpu_pct: if Some(i) == top { total } else { 0.0 } }).collect()
    }
}
