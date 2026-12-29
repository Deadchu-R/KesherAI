//! SH2.3 (part): the processor temperature limits by model (packages/core/src/cpu-temp-limits.ts) and the one-time
//! move to the safer processor settings (cpu-safety.ts). A library: nothing calls it.

use std::sync::OnceLock;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;

use kesher_base::js;

/// The safe processor limits (`CPU_SAFE`).
pub const MAX_CPU_PERCENT: f64 = 85.0;
pub const MAX_CPU_TEMP: f64 = 90.0;
pub const RESUME_CPU_TEMP: f64 = 80.0;

/// The temperatures the guard acts at.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TempLimits {
    pub tjmax: Option<f64>,
    pub slow_at: f64,
    pub stop_at: f64,
    pub resume_at: f64,
    /// `table` when the model is known, else `default`.
    pub source: &'static str,
}

const FALLBACK: TempLimits = TempLimits { tjmax: None, slow_at: 80.0, stop_at: 84.0, resume_at: 75.0, source: "default" };

fn groups(re: &RegexMatcher, name: &str) -> Option<[Option<String>; 2]> {
    let mut caps = re.new_captures().ok()?;
    if !re.captures(name.as_bytes(), &mut caps).ok()? {
        return None;
    }
    Some([1, 2].map(|i| caps.get(i).map(|m| name[m.start()..m.end()].to_string())))
}

/// The hottest the model is made for, from its name.
fn tjmax(name: &str) -> Option<f64> {
    static PATTERNS: OnceLock<[RegexMatcher; 3]> = OnceLock::new();
    let [ryzen, core, ultra] = PATTERNS.get_or_init(|| {
        [
            js::pattern(r"Ryzen{S}+[3579]{S}+([0-9])[0-9]{3}(X3D)?", true),
            js::pattern(r"{B}i[3579]-([0-9]{2})[0-9]{3}", true),
            js::pattern(r"Core(?:\(TM\))?{S}+Ultra{S}+[3579]{S}+[0-9]{3}", true),
        ]
    });
    if let Some([series, x3d]) = groups(ryzen, name) {
        return match series?.as_str() {
            "5" => Some(90.0),
            "7" => Some(if x3d.is_some() { 89.0 } else { 95.0 }),
            "9" => Some(95.0),
            _ => None,
        };
    }
    // Intel Core 12th to 14th generation.
    if groups(core, name).and_then(|[g, _]| g?.parse::<u32>().ok()).is_some_and(|g| (12..=14).contains(&g)) {
        return Some(100.0);
    }
    ultra.is_match(name.as_bytes()).unwrap_or(false).then_some(100.0)
}

/// `cpuTempLimits`: a laptop chip or an unknown one gets the careful defaults.
pub fn temp_limits(cpu_name: &str) -> TempLimits {
    static MOBILE: OnceLock<RegexMatcher> = OnceLock::new();
    let mobile = MOBILE.get_or_init(|| {
        js::pattern(r"Ryzen{S}+AI{B}|Ryzen{S}+[3579]{S}+[0-9]{4}(?:U|H|HS|HX|HX3D|C){B}|(?:i[3579]-[0-9]{4,5}|Ultra{S}+[3579]{S}+[0-9]{3})(?:U|H|HX|HK|HS|P|V|Y|G[0-9]){B}", true)
    });
    if mobile.is_match(cpu_name.as_bytes()).unwrap_or(true) {
        return FALLBACK;
    }
    match tjmax(cpu_name) {
        Some(t) => TempLimits { tjmax: Some(t), slow_at: t - 15.0, stop_at: t - 11.0, resume_at: t - 20.0, source: "table" },
        None => FALLBACK,
    }
}

/// The settings the move reads and writes.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct CpuSettings {
    pub max_percent: Option<f64>,
    pub max_temp: Option<f64>,
    pub resume_temp: Option<f64>,
    pub pin_ccd: Option<bool>,
}

/// `migrateCpuSafety`: once, settings that never set a limit get one. Returns whether anything was written.
pub fn migrate(c: &mut CpuSettings) -> bool {
    if c.resume_temp.is_some() {
        return false;
    }
    let unset = |v: Option<f64>| v.is_none_or(|v| v == 0.0 || v.is_nan());
    if unset(c.max_percent) {
        c.max_percent = Some(MAX_CPU_PERCENT);
    }
    if unset(c.max_temp) {
        c.max_temp = Some(MAX_CPU_TEMP);
    }
    c.resume_temp = Some(RESUME_CPU_TEMP.min(c.max_temp.unwrap_or(MAX_CPU_TEMP) - 7.0));
    if c.pin_ccd == Some(false) {
        c.pin_ccd = None;
    }
    true
}
