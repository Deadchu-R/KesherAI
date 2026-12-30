//! The limits and the "large local model in the daytime" allowance of the quick answer
//! (port of `packages/core/src/quick-ask.ts`: `QUICK_ASK_LIMITS`, `QUICK_LARGE_MAX_MS`, `quickLargeEnd`, `hhmm`,
//! `changeQuickLarge`, `QUICK_SMALL_MAX_BYTES`). Library only; nothing calls it yet.
//!
//! The PC's clock is a fixed offset from UTC in minutes (`offset_min`), passed in: the TypeScript reads the system zone.
//! The identity test runs it in a zone without a clock change on its dates.

use kesher_base::js::trim;
use kesher_base::json::Value;

/// The thinking budget by level.
#[derive(Debug, Clone, Copy)]
pub struct ThinkBudget {
    /// `think: "low"`.
    pub low: u32,
    /// `think: "high"`.
    pub high: u32,
}

/// The limits of one ask.
#[derive(Debug, Clone, Copy)]
pub struct QuickAskLimits {
    /// The prompt, in characters.
    pub prompt_chars: u32,
    /// The system text, in characters.
    pub system_chars: u32,
    /// The answer's default room in tokens.
    pub max_tokens: u32,
    /// The most a caller may ask for.
    pub max_tokens_cap: u32,
    /// The most a local model may think, by level.
    pub think_budget: ThinkBudget,
    /// The most thinking a caller may set.
    pub think_tokens_cap: u32,
    /// The schema text, in characters.
    pub schema_chars: u32,
    /// The answer's text, in characters.
    pub answer_chars: u32,
    /// The default run time (ms).
    pub timeout_ms: u32,
    /// The default run time with thinking (ms).
    pub think_timeout_ms: u32,
    /// The most a caller may set (ms).
    pub timeout_cap_ms: u32,
    /// How long an ask may wait in line (ms).
    pub queue_wait_ms: u32,
    /// Asks at once on cloud models.
    pub cloud_parallel: u32,
    /// Asks at once on the local model.
    pub local_parallel: u32,
    /// Asks at once on one named provider.
    pub named_parallel: u32,
}

/// The limits of one ask.
pub const QUICK_ASK_LIMITS: QuickAskLimits = QuickAskLimits {
    prompt_chars: 120_000,
    system_chars: 40_000,
    max_tokens: 1500,
    max_tokens_cap: 8000,
    think_budget: ThinkBudget { low: 1000, high: 2500 },
    think_tokens_cap: 16_000,
    schema_chars: 8000,
    answer_chars: 40_000,
    timeout_ms: 120_000,
    think_timeout_ms: 240_000,
    timeout_cap_ms: 600_000,
    queue_wait_ms: 15 * 60_000,
    cloud_parallel: 4,
    local_parallel: 1,
    named_parallel: 2,
};

impl QuickAskLimits {
    /// The limits as the TypeScript object, in its key order.
    pub fn to_json(&self) -> Value {
        let n = |x: u32| Value::Num(x.to_string());
        let key = |k: &str, v: Value| (k.to_string(), v);
        Value::Obj(vec![
            key("promptChars", n(self.prompt_chars)),
            key("systemChars", n(self.system_chars)),
            key("maxTokens", n(self.max_tokens)),
            key("maxTokensCap", n(self.max_tokens_cap)),
            key("thinkBudget", Value::Obj(vec![key("low", n(self.think_budget.low)), key("high", n(self.think_budget.high))])),
            key("thinkTokensCap", n(self.think_tokens_cap)),
            key("schemaChars", n(self.schema_chars)),
            key("answerChars", n(self.answer_chars)),
            key("timeoutMs", n(self.timeout_ms)),
            key("thinkTimeoutMs", n(self.think_timeout_ms)),
            key("timeoutCapMs", n(self.timeout_cap_ms)),
            key("queueWaitMs", n(self.queue_wait_ms)),
            key("cloudParallel", n(self.cloud_parallel)),
            key("localParallel", n(self.local_parallel)),
            key("namedParallel", n(self.named_parallel)),
        ])
    }
}

/// The longest one-off "large models in the daytime" (ms): 12 hours.
pub const QUICK_LARGE_MAX_MS: i64 = 12 * 60 * 60_000;

/// The biggest GGUF file that counts as a small model: 8 GiB.
pub const QUICK_SMALL_MAX_BYTES: i64 = 8 * 1024 * 1024 * 1024;

const DAY_MS: i64 = 86_400_000;

/// A time as "HH:MM" on the PC's clock.
pub fn hhmm(ms: i64, offset_min: i32) -> String {
    let local = ms + i64::from(offset_min) * 60_000;
    let minutes = local.rem_euclid(DAY_MS) / 60_000;
    format!("{:02}:{:02}", minutes / 60, minutes % 60)
}

/// `^(\d{1,2}):(\d{2})$` on a trimmed text: the hour and the minute.
fn clock_parts(text: &str) -> Option<(i64, i64)> {
    let (h, m) = text.split_once(':')?;
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if !digits(h) || h.len() > 2 || !digits(m) || m.len() != 2 {
        return None;
    }
    Some((h.parse().ok()?, m.parse().ok()?))
}

/// When a one-off "large model in the daytime" turned on at `now_ms` ends: a clock time ("HH:MM", today, or tomorrow when
/// it has passed) or a number of hours. Never more than [`QUICK_LARGE_MAX_MS`] ahead.
///
/// # Errors
/// The text of why it cannot be.
pub fn quick_large_end(now_ms: i64, offset_min: i32, until: Option<&str>, hours: Option<f64>) -> Result<i64, String> {
    if let Some(h) = hours {
        if h.is_nan() || h <= 0.0 || h * 3_600_000.0 > QUICK_LARGE_MAX_MS as f64 {
            return Err("hours must be above 0 and at most 12.".to_string());
        }
        return Ok(now_ms + (h * 3_600_000.0 + 0.5).floor() as i64);
    }
    let Some((h, m)) = clock_parts(trim(until.unwrap_or(""))).filter(|&(h, m)| h <= 23 && m <= 59) else {
        return Err("until must be a clock time, \"HH:MM\".".to_string());
    };
    let shift = i64::from(offset_min) * 60_000;
    let midnight = (now_ms + shift).div_euclid(DAY_MS) * DAY_MS - shift;
    let mut end = midnight + (h * 60 + m) * 60_000;
    if end <= now_ms {
        end += DAY_MS;
    }
    if end - now_ms > QUICK_LARGE_MAX_MS {
        return Err(format!("{} is more than 12 hours from now (it is {} on the PC).", until.unwrap_or(""), hhmm(now_ms, offset_min)));
    }
    Ok(end)
}

/// Shows or changes the end of the daytime allowance for large local quick-answer models.
///
/// `large_until` is the live setting; `save` runs after a change. `action` is "status", "on" or "off" (anything else shows
/// the status). Returns whether it worked and the text.
pub fn change_quick_large(
    now_ms: i64,
    offset_min: i32,
    large_until: &mut Option<i64>,
    save: &mut dyn FnMut(),
    action: &str,
    until: Option<&str>,
    hours: Option<f64>,
) -> (bool, String) {
    let on = large_until.unwrap_or(0) > now_ms;
    if action == "off" {
        *large_until = None;
        save();
        let text = if on {
            "Turned off: large local models answer only 23:00-08:00 again."
        } else {
            "It was already off (large local models answer only 23:00-08:00)."
        };
        return (true, text.to_string());
    }
    if action == "on" {
        let end = match quick_large_end(now_ms, offset_min, until, hours) {
            Ok(end) => end,
            Err(error) => return (false, error),
        };
        *large_until = Some(end);
        save();
        return (true, format!("On: a large local model may answer in the daytime until {} (PC time), then it turns itself off. Never while a game plays.", hhmm(end, offset_min)));
    }
    if on {
        let end = large_until.unwrap_or(0);
        return (true, format!("On until {} (PC time); it turns itself off then. Never while a game plays.", hhmm(end, offset_min)));
    }
    (true, "Off: large local models answer only 23:00-08:00 (small ones any time).".to_string())
}
