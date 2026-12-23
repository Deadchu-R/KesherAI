//! The program watch (K129): which programs are heavy and why, and the detector with its hysteresis, as
//! packages/core/src/heavy-app.ts has them: change them together. `tests/engine_heavy.rs` replays what the TypeScript
//! writes. Reading the processes and the card, the light profile itself and the settings merge are not ported.

use std::collections::HashMap;

use crate::agent_rules::js_space;
use crate::json::Value;

/// Programs that never count when they fill the screen or use the card.
const NOT_HEAVY: &str = "explorer dwm searchhost shellexperiencehost applicationframehost textinputhost lockapp chrome msedge firefox brave opera vivaldi arc code devenv cursor windowsterminal powershell pwsh cmd kesherai kesher electron llama-server comfyui python python3 ollama node losslessscaling wallpaper32 wallpaper64 wallpaperservice32 wallpaperservice64 system idle registry memcompression svchost msmpeng searchindexer tiworker xorg gnome-shell systemd";

/// What counts as a game by how much a program takes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Thresholds {
    /// Video memory, MB.
    pub vram_mb: f64,
    /// 3D use with it, percent.
    pub gpu_pct: f64,
    /// 3D use alone when the memory is not reported.
    pub gpu_pct_alone: f64,
    /// Whether the processor rule is on.
    pub cpu_on: bool,
    /// Share of the processor.
    pub cpu_pct: f64,
    /// For at least these seconds.
    pub cpu_seconds: f64,
    /// Whether the memory rule is on.
    pub ram_on: bool,
    /// Memory held, GB.
    pub ram_gb: f64,
}

impl Default for Thresholds {
    fn default() -> Self {
        Thresholds { vram_mb: 500.0, gpu_pct: 15.0, gpu_pct_alone: 30.0, cpu_on: false, cpu_pct: 50.0, cpu_seconds: 60.0, ram_on: false, ram_gb: 8.0 }
    }
}

/// JavaScript's `Math.round`.
fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// The saved thresholds with the defaults filled in and each number held to its range.
pub fn resolve_thresholds(saved: &Value) -> Thresholds {
    let mut t = Thresholds::default();
    let set = |key: &str, field: &mut f64, min: f64, max: f64| {
        if let Some(v) = saved.get(key).and_then(Value::as_f64).filter(|v| v.is_finite()) {
            *field = round(v).clamp(min, max);
        }
    };
    set("vramMb", &mut t.vram_mb, 0.0, 262_144.0);
    set("gpuPct", &mut t.gpu_pct, 1.0, 100.0);
    set("gpuPctAlone", &mut t.gpu_pct_alone, 1.0, 100.0);
    set("cpuPct", &mut t.cpu_pct, 1.0, 100.0);
    set("cpuSeconds", &mut t.cpu_seconds, 10.0, 3600.0);
    set("ramGb", &mut t.ram_gb, 1.0, 1024.0);
    t.cpu_on = saved.get("cpuOn") == Some(&Value::Bool(true));
    t.ram_on = saved.get("ramOn") == Some(&Value::Bool(true));
    t
}

/// One program on the card.
#[derive(Debug, Clone)]
pub struct GpuProcess {
    /// Its name.
    pub name: String,
    /// Video memory, MB; 0 when not reported.
    pub vram_mb: f64,
    /// 3D use, percent.
    pub gpu_pct: f64,
}

/// One program's use of the processor and memory.
#[derive(Debug, Clone)]
pub struct ProgramUsage {
    /// Its name.
    pub name: String,
    /// Share of the processor.
    pub cpu_pct: f64,
    /// Seconds at or over the limit.
    pub cpu_for_s: f64,
    /// Memory held, MB.
    pub ram_mb: f64,
}

/// One look at the computer.
#[derive(Debug, Clone, Default)]
pub struct Snapshot {
    /// Known games running.
    pub games: Vec<String>,
    /// Running process names.
    pub programs: Vec<String>,
    /// The app covering the screen.
    pub fullscreen: Option<String>,
    /// Programs on the card.
    pub gpu: Vec<GpuProcess>,
    /// Processor and memory use.
    pub usage: Vec<ProgramUsage>,
}

/// Why one program counts.
#[derive(Debug, Clone, PartialEq)]
pub struct Reason {
    /// The program, as shown.
    pub app: String,
    /// `game`, `list`, `fullscreen`, `gpu`, `cpu` or `ram`.
    pub kind: &'static str,
    /// The number that tripped it.
    pub value: Option<f64>,
    /// The limit passed.
    pub limit: Option<f64>,
    /// `gpu`: the video memory.
    pub vram_mb: Option<f64>,
    /// `cpu`: the seconds.
    pub seconds: Option<f64>,
}

/// The name without a last `.exe` (in any case) or one of `endings`.
fn without<'a>(name: &'a str, endings: &[&str]) -> &'a str {
    for end in endings {
        if let Some(at) = name.len().checked_sub(end.len()) {
            if name.get(at..).is_some_and(|tail| tail.eq_ignore_ascii_case(end)) {
                return &name[..at];
            }
        }
    }
    name
}

/// A program's key: lower case without the folder or `.exe` (which `nvidia-smi` may cut to `.ex` or `.e`).
pub fn program_key(name: &str) -> String {
    let name = name.trim_matches(js_space);
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    without(base, &[".exe", ".ex", ".e"]).to_lowercase()
}

fn never(key: &str) -> bool {
    NOT_HEAVY.split(' ').any(|n| n == key)
}

/// Which programs are heavy and why; the first rule that fits each wins. `rules` maps a key to `light` or `ignore`.
pub fn heavy_reasons(s: &Snapshot, rules: &HashMap<String, String>, t: &Thresholds) -> Vec<Reason> {
    let mut keys: Vec<String> = Vec::new();
    let mut out: Vec<Reason> = Vec::new();
    let rule = |key: &str| rules.get(key).map(String::as_str);
    let mut add = |name: &str, kind: &'static str, numbers: [Option<f64>; 4]| {
        let k = program_key(name);
        if !k.is_empty() && rule(&k) != Some("ignore") && (rule(&k) == Some("light") || !never(&k)) && !keys.contains(&k) {
            keys.push(k);
            let [value, limit, vram_mb, seconds] = numbers;
            out.push(Reason { app: without(name, &[".exe"]).to_string(), kind, value, limit, vram_mb, seconds });
        }
    };
    let none = [None; 4];
    for g in &s.games {
        add(g, "game", none);
    }
    for p in &s.programs {
        if rule(&program_key(p)) == Some("light") {
            add(p, "list", none);
        }
    }
    if let Some(app) = s.fullscreen.as_deref().filter(|a| !a.is_empty() && !never(&program_key(a))) {
        add(app, "fullscreen", none);
    }
    for g in &s.gpu {
        let known = g.vram_mb > 0.0;
        let heavy = if known { g.vram_mb > t.vram_mb && g.gpu_pct > t.gpu_pct } else { g.gpu_pct >= t.gpu_pct_alone };
        if heavy && !never(&program_key(&g.name)) {
            let limit = if known { t.gpu_pct } else { t.gpu_pct_alone };
            add(&g.name, "gpu", [Some(round(g.gpu_pct)), Some(limit), Some(round(g.vram_mb)), None]);
        }
    }
    for u in &s.usage {
        if t.cpu_on && u.cpu_pct >= t.cpu_pct && u.cpu_for_s >= t.cpu_seconds {
            add(&u.name, "cpu", [Some(round(u.cpu_pct)), Some(t.cpu_pct), None, Some(round(u.cpu_for_s))]);
        }
        if t.ram_on && u.ram_mb >= t.ram_gb * 1024.0 {
            add(&u.name, "ram", [Some(round(u.ram_mb / 102.4) / 10.0), Some(t.ram_gb), None, None]);
        }
    }
    out
}

/// Turns looks into heavy and light: heavy after two looks in a row, light after a quiet time.
#[derive(Debug, Default)]
pub struct Detector {
    streak: u32,
    quiet_since: Option<u64>,
    heavy: bool,
    why: Vec<Reason>,
}

impl Detector {
    /// Takes one look. Answers whether it is heavy, why, and `Some(on)` on the look where it changed.
    pub fn feed(&mut self, why: Vec<Reason>, now_ms: u64, quiet_ms: u64) -> (bool, &[Reason], Option<bool>) {
        let mut changed = None;
        if !why.is_empty() {
            self.streak += 1;
            self.quiet_since = None;
            if !self.heavy && self.streak >= 2 {
                self.heavy = true;
                changed = Some(true);
            }
            if self.heavy {
                self.why = why;
            }
        } else {
            self.streak = 0;
            let since = *self.quiet_since.get_or_insert(now_ms);
            if self.heavy && now_ms.saturating_sub(since) >= quiet_ms {
                self.heavy = false;
                self.why.clear();
                changed = Some(false);
            }
        }
        (self.heavy, &self.why, changed)
    }

    /// Forgets everything. Answers whether it was heavy.
    pub fn reset(&mut self) -> bool {
        std::mem::take(self).heavy
    }
}
