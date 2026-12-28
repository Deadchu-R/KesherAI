//! The encoder benchmark's pure parts: `core/encoder-bench.ts`. Library only: nothing calls it; FFmpeg is run by the
//! caller.

use crate::json::Value;

/// One processor core's counters (ms).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct CpuTimes {
    pub user: f64,
    pub nice: f64,
    pub sys: f64,
    pub idle: f64,
    pub irq: f64,
}

/// `Math.round`.
fn round(x: f64) -> f64 {
    (x + 0.5).floor()
}

/// A number as JavaScript puts it into a text.
fn shown(x: Option<f64>) -> String {
    match x {
        None => "undefined".to_string(),
        Some(x) if x.is_nan() => "NaN".to_string(),
        Some(x) if x.is_infinite() => format!("{}Infinity", if x < 0.0 { "-" } else { "" }),
        Some(x) => Value::number(x).write(),
    }
}

/// `cpuPercent`: the whole processor's busy share between two readings, 0-100.
pub fn cpu_percent(before: &[CpuTimes], after: &[CpuTimes]) -> f64 {
    if before.is_empty() || before.len() != after.len() {
        return 0.0;
    }
    let (mut busy, mut total) = (0.0, 0.0);
    for (b, a) in before.iter().zip(after) {
        let idle = a.idle - b.idle;
        let all = a.user - b.user + (a.nice - b.nice) + (a.sys - b.sys) + (a.irq - b.irq) + idle;
        total += all;
        busy += all - idle;
    }
    if total > 0.0 {
        round((100.0 * busy) / total)
    } else {
        0.0
    }
}

/// `benchSource`: FFmpeg's input arguments for the test clip.
pub fn bench_source(seconds: f64) -> Vec<String> {
    vec!["-f".into(), "lavfi".into(), "-i".into(), format!("testsrc2=size=1920x1080:rate=30:duration={}", shown(Some(seconds)))]
}

/// One encoder's result.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Row {
    pub encoder: String,
    pub seconds: Option<f64>,
    pub speed: Option<f64>,
    pub cpu_percent: Option<f64>,
    pub error: Option<String>,
}

impl Row {
    /// The object the TypeScript makes.
    pub fn to_value(&self) -> Value {
        let mut members = vec![("encoder".to_string(), Value::text(self.encoder.as_str()))];
        for (key, value) in [("seconds", self.seconds), ("speed", self.speed), ("cpuPercent", self.cpu_percent)] {
            if let Some(value) = value {
                members.push((key.to_string(), Value::number(value)));
            }
        }
        if let Some(error) = &self.error {
            members.push(("error".to_string(), Value::text(error.as_str())));
        }
        Value::Obj(members)
    }
}

/// `benchRow`.
pub fn bench_row(encoder: &str, clip_seconds: f64, ms: f64, cpu: f64) -> Row {
    let speed = if ms > 0.0 { round((clip_seconds * 1000.0 * 10.0) / ms) / 10.0 } else { 0.0 };
    Row { encoder: encoder.to_string(), seconds: Some(round(ms / 100.0) / 10.0), speed: Some(speed), cpu_percent: Some(cpu), error: None }
}

/// `benchLines`: one line per encoder; `name` maps an id to its shown name.
pub fn bench_lines(rows: &[Row], clip_seconds: f64, name: impl Fn(&str) -> String) -> Vec<String> {
    rows.iter()
        .map(|r| match r.error.as_deref().filter(|e| !e.is_empty()) {
            Some(error) => format!("{}: {error}", name(&r.encoder)),
            None => format!("{}: {} s for {} s of 1080p ({}x real time), CPU {} %", name(&r.encoder), shown(r.seconds), shown(Some(clip_seconds)), shown(r.speed), shown(r.cpu_percent)),
        })
        .collect()
}
