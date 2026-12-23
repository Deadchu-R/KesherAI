//! The program watch (K129): which programs are heavy and why, and the detector with its hysteresis, as
//! packages/core/src/heavy-app.ts has them: change them together. `tests/engine_heavy.rs` replays what the TypeScript
//! writes. The settings merge and the counters' reading are here; running the readers of the processes and the card
//! and the light profile itself are not ported.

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

fn set(fields: &mut Vec<(String, Value)>, key: &str, value: Value) {
    match fields.iter_mut().find(|f| f.0 == key) {
        Some(f) => f.1 = value,
        None => fields.push((key.to_string(), value)),
    }
}

fn members(v: Option<&Value>) -> Vec<(String, Value)> {
    match v {
        Some(Value::Obj(fields)) => fields.clone(),
        _ => Vec::new(),
    }
}

/// Moves saved settings to the full game mode when they still equal the old defaults; whether they changed.
pub fn migrate_game_mode(saved: &mut Value) -> bool {
    let Value::Obj(fields) = saved else { return false };
    let get = |fields: &[(String, Value)], k: &str| fields.iter().find(|f| f.0 == k).map(|f| f.1.clone());
    let version = get(fields, "v").and_then(|v| v.as_f64());
    if version.is_some_and(|v| v >= 3.0) {
        return false;
    }
    if version != Some(2.0) {
        let old = [("enabled", true), ("unloadGpu", true), ("keepCpuPool", true), ("pauseInbox", false), ("reloadWhenDone", false)];
        if old.iter().all(|(k, v)| get(fields, k) == Some(Value::Bool(*v))) {
            for (k, v) in [("keepCpuPool", false), ("pauseInbox", true), ("reloadWhenDone", true)] {
                set(fields, k, Value::Bool(v));
            }
        }
        set(fields, "v", Value::number(3.0));
    }
    if get(fields, "chatOnCpu") == Some(Value::Bool(true)) {
        set(fields, "chatOnCpu", Value::Bool(false));
    }
    set(fields, "v", Value::number(3.0));
    true
}

/// The settings with what the page sent (`body`) merged in; anything of the wrong shape is left as it was.
pub fn merge_settings(current: &Value, body: &Value) -> Value {
    let mut out = members(Some(current));
    let programs = members(current.get("programs"));
    set(&mut out, "programs", Value::Obj(programs));
    for k in ["enabled", "unloadGpu", "keepCpuPool", "pauseInbox", "reloadWhenDone", "chatOnCpu", "stopRuns"] {
        if let Some(v @ Value::Bool(_)) = body.get(k) {
            set(&mut out, k, v.clone());
        }
    }
    if let Some(v) = body.get("releaseMinutes") {
        let n = match v {
            Value::Bool(b) => f64::from(u8::from(*b)),
            Value::Str(s) => s.trim_matches(js_space).parse().unwrap_or(0.0),
            other => other.as_f64().unwrap_or(0.0),
        };
        let n = (n + 0.5).floor();
        set(&mut out, "releaseMinutes", Value::number(if n.is_finite() && n >= 1.0 { n.min(30.0) } else { 3.0 }));
    }
    if let Some(sent @ Value::Obj(_)) = body.get("thresholds") {
        let mut next = members(current.get("thresholds"));
        for (k, low, high) in [("vramMb", 0.0, 262_144.0), ("gpuPct", 1.0, 100.0), ("gpuPctAlone", 1.0, 100.0), ("cpuPct", 1.0, 100.0), ("cpuSeconds", 10.0, 3600.0), ("ramGb", 1.0, 1024.0)] {
            if let Some(n) = sent.get(k).and_then(Value::as_f64).filter(|n| n.is_finite()) {
                set(&mut next, k, Value::number((n + 0.5).floor().clamp(low, high)));
            }
        }
        for k in ["cpuOn", "ramOn"] {
            if let Some(v @ Value::Bool(_)) = sent.get(k) {
                set(&mut next, k, v.clone());
            }
        }
        set(&mut out, "thresholds", Value::Obj(next));
    }
    if let Some(Value::Arr(off)) = body.get("fullscreenOff") {
        let kept = ["windows", "macos", "linux"].iter().filter(|p| off.iter().any(|o| o.as_str() == Some(p))).map(|p| Value::text(*p)).collect();
        set(&mut out, "fullscreenOff", Value::Arr(kept));
    }
    if let Some(Value::Obj(sent)) = body.get("programs") {
        let mut next: Vec<(String, Value)> = Vec::new();
        for (name, rule) in sent {
            let key = program_key(crate::engines::js::head(name, 120));
            if !key.is_empty() && matches!(rule.as_str(), Some("light" | "ignore")) && next.len() < 200 {
                set(&mut next, &key, rule.clone());
            }
        }
        set(&mut out, "programs", Value::Obj(next));
    }
    Value::Obj(out)
}

/// Per-process graphics use from the Windows counters' `instance<TAB>value` lines (memory in bytes, engines in
/// percent); `names` gives a process id its name.
pub fn parse_gpu_counters(memory: &[&str], engines: &[&str], names: &HashMap<u32, String>) -> Vec<GpuProcess> {
    fn pid(instance: &str) -> Option<u32> {
        let at = instance.to_ascii_lowercase().match_indices("pid_").map(|(i, _)| i + 4).find(|i| instance[*i..].starts_with(|c: char| c.is_ascii_digit()))?;
        instance[at..].chars().take_while(char::is_ascii_digit).collect::<String>().parse().ok()
    }
    let mut ids: Vec<u32> = Vec::new();
    let mut out: Vec<GpuProcess> = Vec::new();
    let lines = memory.iter().map(|l| (l, true)).chain(engines.iter().map(|l| (l, false)));
    for (line, is_memory) in lines {
        let mut parts = line.split('\t');
        let instance = parts.next().unwrap_or_default();
        let value = parts.next().unwrap_or_default().trim_matches(js_space).parse::<f64>().ok().filter(|v| v.is_finite()).unwrap_or(0.0);
        let Some(id) = pid(instance).filter(|_| is_memory || instance.to_ascii_lowercase().contains("engtype_3d")) else { continue };
        let at = ids.iter().position(|x| *x == id).unwrap_or_else(|| {
            ids.push(id);
            out.push(GpuProcess { name: names.get(&id).cloned().unwrap_or_else(|| format!("pid {id}")), vram_mb: 0.0, gpu_pct: 0.0 });
            out.len() - 1
        });
        if is_memory {
            out[at].vram_mb += value / (1024.0 * 1024.0);
        } else {
            out[at].gpu_pct += value;
        }
    }
    out
}

/// The one line written when a game turns the light profile on.
pub fn game_log_line(why: &[Reason], unloaded: &[String], unload_on: bool) -> String {
    let first = why.first();
    let number = |v: Option<f64>| Value::number(v.unwrap_or(0.0)).write();
    let used = match first {
        Some(r) if r.kind == "gpu" => format!(" (gpu {}%, vram {} MB)", number(r.value), number(r.vram_mb)),
        Some(r) => format!(" ({})", r.kind),
        None => String::new(),
    };
    let after = if !unload_on {
        "local models kept (unload is off)".to_string()
    } else if unloaded.is_empty() {
        "local models unloaded (none were loaded)".to_string()
    } else {
        format!("local models unloaded ({})", unloaded.join(", "))
    };
    format!("game: {}{used} → {after}", first.map_or("?", |r| r.app.as_str()))
}
