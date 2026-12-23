//! The graphics card and processor guard's decisions (K128), as packages/core/src/gpu-guard.ts has them: change both
//! together. `tests/engine_guard.rs` replays what the TypeScript writes. The guard itself (the idle clocks, unloading
//! and stopping programs) is not ported.

use crate::agent_rules::js_space;

/// One card's readings.
#[derive(Debug, Clone, PartialEq)]
pub struct GpuReading {
    /// Its number.
    pub index: f64,
    /// Its name.
    pub name: String,
    /// Temperature, °C.
    pub temp: f64,
    /// Use, percent.
    pub util: f64,
    /// Memory used, bytes.
    pub mem_used: f64,
    /// All memory, bytes.
    pub mem_total: f64,
    /// Watts drawn.
    pub power: Option<f64>,
    /// Watt limit.
    pub power_limit: Option<f64>,
}

/// The processor's limits; 0 is off.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Memory use, percent.
    pub max_ram_percent: f64,
    /// Processor use, percent.
    pub max_cpu_percent: f64,
    /// Temperature, °C.
    pub max_cpu_temp: f64,
    /// Where work goes on again.
    pub resume_cpu_temp: Option<f64>,
    /// Where the models slow down.
    pub slow_cpu_temp: Option<f64>,
}

/// One look at the computer.
#[derive(Debug, Clone, Copy)]
pub struct SystemReading {
    /// Memory used.
    pub ram_used: f64,
    /// All memory.
    pub ram_total: f64,
    /// Processor use, percent.
    pub cpu: f64,
    /// Temperature, when there is a reader.
    pub cpu_temp: Option<f64>,
}

/// JavaScript's `Math.round` of a positive number.
fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// The temperature under which work goes on again: the resume value, else 7 °C under the limit.
fn resume_at(l: &Limits) -> f64 {
    l.resume_cpu_temp.filter(|r| *r != 0.0 && *r < l.max_cpu_temp).unwrap_or(l.max_cpu_temp - 7.0)
}

/// Why new local work waits, in English and Hebrew; `was_held` gives the margins for going back.
pub fn system_hold(r: &SystemReading, l: &Limits, was_held: bool) -> Option<(String, String)> {
    let ram = if r.ram_total != 0.0 { r.ram_used / r.ram_total * 100.0 } else { 0.0 };
    let slack = |n: f64| if was_held { n } else { 0.0 };
    if l.max_ram_percent > 0.0 && ram >= l.max_ram_percent - slack(5.0) {
        let (now, max) = (round(ram), l.max_ram_percent);
        return Some((format!("memory (RAM) is {now}% used (limit {max}%)"), format!("הזיכרון (RAM) תפוס ב-{now}% (גבול {max}%)")));
    }
    if l.max_cpu_percent > 0.0 && r.cpu >= l.max_cpu_percent - slack(15.0) {
        let (now, max) = (round(r.cpu), l.max_cpu_percent);
        return Some((format!("the processor is {now}% busy (limit {max}%)"), format!("המעבד עסוק ב-{now}% (גבול {max}%)")));
    }
    let temp = r.cpu_temp.filter(|t| l.max_cpu_temp > 0.0 && *t >= l.max_cpu_temp - slack(l.max_cpu_temp - resume_at(l)))?;
    let max = l.max_cpu_temp;
    Some((format!("the processor is {temp} °C (limit {max} °C)"), format!("המעבד בטמפרטורה {temp} °C (גבול {max} °C)")))
}

/// How hard the processor limits press.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum CpuStage {
    /// Nothing.
    Ok,
    /// The processor models use half the threads.
    Slow,
    /// New local work waits.
    Hold,
}

/// The processor's stage from its use and temperature, with margins for going back down.
pub fn cpu_stage(r: &SystemReading, l: &Limits, was: CpuStage) -> CpuStage {
    let by = |value: Option<f64>, limit: f64, slow_at: f64, back_hold: f64, back_slow: f64| {
        let Some(v) = value.filter(|_| limit > 0.0) else { return CpuStage::Ok };
        if v >= limit || (was == CpuStage::Hold && v >= back_hold) {
            CpuStage::Hold
        } else if v >= slow_at || (was >= CpuStage::Slow && v >= back_slow) {
            CpuStage::Slow
        } else {
            CpuStage::Ok
        }
    };
    let (pct, temp, resume) = (l.max_cpu_percent, l.max_cpu_temp, resume_at(l));
    let slow_at = l.slow_cpu_temp.unwrap_or(temp - 5.0);
    by(Some(r.cpu), pct, pct - 10.0, pct - 15.0, pct - 20.0).max(by(r.cpu_temp, temp, slow_at, resume, resume.min(slow_at - 5.0)))
}

/// The readings in `nvidia-smi --query-gpu=index,name,temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw,power.limit`.
pub fn parse_smi(out: &str) -> Vec<GpuReading> {
    out.split('\n')
        .filter_map(|line| {
            let f: Vec<&str> = line.split(',').map(|x| x.trim_matches(js_space)).collect();
            if f.len() < 6 {
                return None;
            }
            // A missing or empty cell is 0, as `Number("")` is.
            let num = |i: usize| {
                let s = f.get(i).copied().unwrap_or_default();
                if s.is_empty() {
                    Some(0.0)
                } else {
                    s.parse::<f64>().ok().filter(|n| n.is_finite())
                }
            };
            let mb = |i: usize| num(i).unwrap_or(0.0) * 1024.0 * 1024.0;
            Some(GpuReading { index: num(0)?, name: f[1].to_string(), temp: num(2)?, util: num(3).unwrap_or(0.0), mem_used: mb(4), mem_total: mb(5), power: num(6), power_limit: num(7) })
        })
        .collect()
}

/// Whether new work waits for the cards to cool: from `max_temp`, until under `resume_temp`.
pub fn should_cool(cards: &[GpuReading], max_temp: f64, resume_temp: f64, was_cooling: bool) -> bool {
    cards.iter().map(|c| c.temp).reduce(f64::max).is_some_and(|hottest| hottest >= if was_cooling { resume_temp } else { max_temp })
}
