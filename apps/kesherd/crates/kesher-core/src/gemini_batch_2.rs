//! Gemini batch, part 2 (MD-26): the saved limits and which published batches live on, as
//! `packages/core/src/gemini-batch.ts` (with `cleanBatchLimits` of packages/shared) has them: change them together.
//! Not ported: `GeminiBatches`. Library only, nothing calls it yet.

use kesher_base::json::Value;

use crate::gemini_batch::MAX_PUBLISHED;
use crate::sessions_usage::iso_ms;

const TTL_HOURS: f64 = 24.0;
const OLD_PER_COPY: u32 = 4;
const DEFAULTS: Limits = Limits { max_in_flight: 10, per_copy: 10, copy_chars: 7000 };

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub max_in_flight: u32,
    pub per_copy: u32,
    pub copy_chars: u32,
}

/// Saved limits, each kept inside its range; a copy size of the old default becomes the new one.
pub fn saved_limits(limits: &Value, limits_version: Option<f64>) -> Limits {
    let pick = |key: &str, min: f64, max: f64, or: u32| match limits.get(key).and_then(Value::as_f64) {
        Some(v) if v.is_finite() => v.floor().clamp(min, max) as u32,
        _ => or,
    };
    let mut l = Limits {
        max_in_flight: pick("maxInFlight", 1.0, 100.0, DEFAULTS.max_in_flight),
        per_copy: pick("perCopy", 1.0, 12.0, DEFAULTS.per_copy),
        copy_chars: pick("copyChars", 2000.0, 60000.0, DEFAULTS.copy_chars),
    };
    if limits_version.unwrap_or(1.0) < 2.0 && l.per_copy == OLD_PER_COPY {
        l.per_copy = DEFAULTS.per_copy;
    }
    l
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(v @ Value::Num(_)) => v.as_f64().is_some_and(|n| n != 0.0),
        Some(_) => true,
    }
}

/// The published batches still young and with an item not done, newest first, at most [`MAX_PUBLISHED`].
/// `published` is the saved object of batches; `marks` the saved marks by item key; `now` is in milliseconds.
pub fn live_published(published: &Value, marks: &Value, now: f64) -> Value {
    let Value::Obj(all) = published else { return Value::Obj(Vec::new()) };
    let mut live: Vec<(f64, &(String, Value))> = all
        .iter()
        .filter_map(|entry| {
            let at = iso_ms(entry.1.get("at")?.as_str()?.as_bytes())?;
            let Some(Value::Arr(ids)) = entry.1.get("ids") else { return None };
            let open = ids.iter().filter_map(Value::as_str).any(|k| !truthy(marks.get(k).and_then(|m| m.get("done"))));
            (now - at < TTL_HOURS * 3_600_000.0 && open).then_some((at, entry))
        })
        .collect();
    live.sort_by(|a, b| b.0.total_cmp(&a.0));
    Value::Obj(live.into_iter().take(MAX_PUBLISHED).map(|(_, entry)| entry.clone()).collect())
}
