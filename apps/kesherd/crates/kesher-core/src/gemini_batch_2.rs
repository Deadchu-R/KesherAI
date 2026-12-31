//! Gemini batch, part 2 (MD-26): the saved limits and which published batches live on, as
//! `packages/core/src/gemini-batch.ts` (with `cleanBatchLimits` of packages/shared) has them: change them together.
//! Of `GeminiBatches`, `claim`,
//! `finish`, `setOrder`, `limits`, `setLimits`, `setMode`, `get`, `gem` and `setGem` are ported (over [`BatchStore`]). Library only.

use kesher_base::js;
use kesher_base::json::Value;

use crate::gemini_batch::{clean_batch_order, MAX_PUBLISHED};
use crate::research_adopt::DEEP_STEP2_RULE;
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

/// `cleanBatchLimits`: a given finite number is floored and kept inside its range, else the base value stays.
pub fn clean_limits(x: &Value, base: Limits) -> Limits {
    let pick = |key: &str, min: f64, max: f64, or: u32| match x.get(key).and_then(Value::as_f64) {
        Some(v) if v.is_finite() => v.floor().clamp(min, max) as u32,
        _ => or,
    };
    Limits {
        max_in_flight: pick("maxInFlight", 1.0, 100.0, base.max_in_flight),
        per_copy: pick("perCopy", 1.0, 12.0, base.per_copy),
        copy_chars: pick("copyChars", 2000.0, 60000.0, base.copy_chars),
    }
}

/// Saved limits, each kept inside its range; a copy size of the old default becomes the new one.
pub fn saved_limits(limits: &Value, limits_version: Option<f64>) -> Limits {
    let mut l = clean_limits(limits, DEFAULTS);
    if limits_version.unwrap_or(1.0) < 2.0 && l.per_copy == OLD_PER_COPY {
        l.per_copy = DEFAULTS.per_copy;
    }
    l
}

impl Limits {
    /// The saved and sent form, with the TypeScript key order.
    pub fn to_value(self) -> Value {
        let pairs = [("maxInFlight", self.max_in_flight), ("perCopy", self.per_copy), ("copyChars", self.copy_chars)];
        Value::Obj(pairs.into_iter().map(|(k, v)| (k.to_owned(), Value::Num(v.to_string()))).collect())
    }
}

fn limits_of(state: &Value) -> Limits {
    saved_limits(state.get("limits").unwrap_or(&Value::Null), state.get("limitsVersion").and_then(Value::as_f64))
}

/// `GeminiBatches.limits`.
pub fn limits(store: &mut dyn BatchStore) -> Limits {
    limits_of(&store.load())
}

/// Changes the limits (only the given fields) and returns the new ones.
pub fn set_limits(store: &mut dyn BatchStore, patch: &Value) -> Limits {
    let mut state = store.load();
    let next = clean_limits(patch, limits_of(&state));
    put(&mut state, "limits", next.to_value());
    put(&mut state, "limitsVersion", Value::Num("2".into()));
    store.save(state);
    next
}

/// Saves the copy mode; `None` (nothing saved) when it is not one of `BATCH_MODES`.
pub fn set_mode(store: &mut dyn BatchStore, mode: &Value) -> Option<&'static str> {
    let found = ["connector", "link", "text"].into_iter().find(|m| mode.as_str() == Some(*m))?;
    let mut state = store.load();
    put(&mut state, "mode", Value::text(found));
    store.save(state);
    Some(found)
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

/// `BATCH_DEFAULT_PROVIDER`: who claimed when the caller does not say.
const DEFAULT_PROVIDER: &str = "gemini";

/// The saved state (`GeminiBatchSaved`). Every change takes `&mut`, so one read-change-write ends before the next.
pub trait BatchStore {
    fn load(&mut self) -> Value;
    fn save(&mut self, state: Value);
}

/// A claim or "delivered" call: the item keys and who calls.
#[derive(Debug, Clone, Default)]
pub struct ClaimArgs {
    pub ids: Vec<String>,
    pub copy: Option<String>,
    pub by: Option<String>,
    pub plan: Option<String>,
}

/// An object's member set as a JavaScript spread does it: in its old place, else at the end.
fn put(object: &mut Value, key: &str, value: Value) {
    if let Value::Obj(members) = object {
        match members.iter_mut().find(|(k, _)| k == key) {
            Some(member) => member.1 = value,
            None => members.push((key.to_owned(), value)),
        }
    }
}

fn unique(keys: &[String]) -> Vec<&String> {
    let mut seen = std::collections::HashSet::new();
    keys.iter().filter(|k| seen.insert(*k)).collect()
}

fn lists(names: &[&str], lists: Vec<Vec<Value>>) -> Value {
    Value::Obj(names.iter().zip(lists).map(|(n, l)| ((*n).to_owned(), Value::Arr(l))).collect())
}

/// Gemini's claim: the copied items it takes become in progress; an item claimed by another copy is refused.
pub fn claim(store: &mut dyn BatchStore, args: &ClaimArgs, now: f64) -> Value {
    let mut state = store.load();
    let mut marks = state.get("marks").cloned().unwrap_or(Value::Obj(Vec::new()));
    let given = |v: &Option<String>| v.clone().filter(|s| !s.is_empty());
    let (copy, plan) = (given(&args.copy), given(&args.plan));
    let (mut accepted, mut taken, mut unknown) = (Vec::new(), Vec::new(), Vec::new());
    for key in unique(&args.ids) {
        let name = Value::text(key.as_str());
        let Some(mark) = marks.get(key).filter(|m| !truthy(m.get("done"))).cloned() else {
            unknown.push(name);
            continue;
        };
        if truthy(mark.get("claimedAt")) {
            let same = copy.as_deref().is_some_and(|c| mark.get("copy").and_then(Value::as_str) == Some(c));
            if same { &mut accepted } else { &mut taken }.push(name);
            continue;
        }
        let mut next = mark;
        if let Value::Obj(members) = &mut next {
            members.retain(|(k, _)| k != "copied");
        }
        put(&mut next, "claimedAt", Value::text(kesher_base::date::iso(now)));
        put(&mut next, "by", Value::text(args.by.as_deref().unwrap_or(DEFAULT_PROVIDER)));
        if let Some(copy) = &copy {
            put(&mut next, "copy", Value::text(copy.as_str()));
        }
        if let Some(plan) = &plan {
            put(&mut next, "plan", Value::text(plan.as_str()));
        }
        put(&mut marks, key, next);
        accepted.push(name);
    }
    // TypeScript saves whenever something was accepted, a repeated claim too.
    if !accepted.is_empty() {
        put(&mut state, "marks", marks);
        store.save(state);
    }
    lists(&["accepted", "taken", "unknown"], vec![accepted, taken, unknown])
}

/// Gemini's "delivered": the claimer's items are marked done.
pub fn finish(store: &mut dyn BatchStore, args: &ClaimArgs) -> Value {
    let mut state = store.load();
    let mut marks = state.get("marks").cloned().unwrap_or(Value::Obj(Vec::new()));
    let (mut matched, mut already, mut unmatched, mut mismatched) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for key in unique(&args.ids) {
        let name = Value::text(key.as_str());
        let Some(mut mark) = marks.get(key).cloned() else {
            unmatched.push(name);
            continue;
        };
        let other = || {
            let copy = mark.get("copy").and_then(Value::as_str).filter(|c| !c.is_empty());
            let by = mark.get("by").and_then(Value::as_str).unwrap_or(DEFAULT_PROVIDER);
            copy.is_some_and(|c| args.copy.as_deref() != Some(c)) || by != args.by.as_deref().unwrap_or(DEFAULT_PROVIDER)
        };
        if truthy(mark.get("done")) {
            already.push(name);
        } else if truthy(mark.get("claimedAt")) && other() {
            mismatched.push(name);
        } else {
            put(&mut mark, "done", Value::Bool(true));
            put(&mut marks, key, mark);
            matched.push(name);
        }
    }
    if !matched.is_empty() {
        put(&mut state, "marks", marks);
        store.save(state);
    }
    lists(&["matched", "already", "unmatched", "mismatched"], vec![matched, already, unmatched, mismatched])
}

/// Saves the owner's order of the automatic list; `None` when it is not a list of item keys.
pub fn set_order(store: &mut dyn BatchStore, order: &Value) -> Option<Vec<String>> {
    let clean = clean_batch_order(order)?;
    let mut state = store.load();
    put(&mut state, "order", Value::Arr(clean.iter().map(|k| Value::text(k.as_str())).collect()));
    store.save(state);
    Some(clean)
}

const PART_BYTES: usize = 8_000;

/// `docParts`: whole lines packed into parts of at most 8,000 bytes; a longer line is cut between characters.
pub fn doc_parts(text: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut cur = String::new();
    for line in text.split_inclusive('\n') {
        if cur.len() + line.len() <= PART_BYTES {
            cur.push_str(line);
            continue;
        }
        if !cur.is_empty() {
            parts.push(std::mem::take(&mut cur));
        }
        for ch in line.chars() {
            if cur.len() + ch.len_utf8() > PART_BYTES {
                parts.push(std::mem::take(&mut cur));
            }
            cur.push(ch);
        }
    }
    if !cur.is_empty() || parts.is_empty() {
        parts.push(cur);
    }
    parts
}

/// `GeminiBatches.get`: one part (from 1) of a published copy, by link id or else by copy id. `leaks` is the
/// privacy scan, run again at every read.
pub fn get(
    store: &mut dyn BatchStore,
    copy: Option<&str>,
    link: Option<&str>,
    part: usize,
    now: f64,
    leaks: &dyn Fn(&str) -> bool,
) -> Value {
    let error = |text: String| Value::Obj(vec![("error".to_owned(), Value::text(text))]);
    let state = store.load();
    let none = Value::Obj(Vec::new());
    let live = live_published(state.get("published").unwrap_or(&none), state.get("marks").unwrap_or(&none), now);
    let copy = copy.filter(|c| !c.is_empty());
    let link = link.filter(|l| !l.is_empty());
    let hit = match (link, &live) {
        (Some(l), Value::Obj(all)) => {
            all.iter().map(|(_, p)| p).find(|p| p.get("link").and_then(Value::as_str) == Some(l))
        }
        _ => copy.and_then(|c| live.get(c)),
    };
    let Some(text) = hit.and_then(|p| p.get("text")).and_then(Value::as_str) else {
        return error(match link {
            Some(_) => "This link has expired or its tasks are done.".to_owned(),
            None => format!(
                "Copy {} is not offered any more (done, older than {TTL_HOURS} hours, or never made on this PC).",
                copy.unwrap_or("")
            ),
        });
    };
    if leaks(text) {
        return error("This copy now holds something private, so it is not served.".to_owned());
    }
    let parts = doc_parts(text);
    let Some(doc) = part.checked_sub(1).and_then(|i| parts.get(i)) else {
        return error(format!("This copy has {} part(s).", parts.len()));
    };
    Value::Obj(vec![
        ("doc".to_owned(), Value::text(doc.clone())),
        ("part".to_owned(), Value::Num(part.to_string())),
        ("parts".to_owned(), Value::Num(parts.len().to_string())),
    ])
}

/// The kinds' shared rules, from their owners: the design and code rules, and the reader's research context and
/// output rule (`None` without a reader).
pub struct KindRules<'a> {
    pub design: &'a str,
    pub research: Option<(&'a str, &'a str)>,
    pub code: &'a str,
}

/// `geminiGemInstructions` over `kindTexts`: every kind's rules as one text for a Gem, or "" without any.
pub fn gem_instructions(rules: &KindRules) -> String {
    let research = rules.research.map_or_else(String::new, |(c, r)| format!("Context: {c}\nOutput rule: {r}"));
    let mut parts = Vec::new();
    for (kind, text) in [("design", rules.design), ("research", research.as_str()), ("deep", DEEP_STEP2_RULE), ("code", rules.code)]
    {
        let text = js::trim(text);
        if !text.is_empty() {
            parts.push(format!("## Rules for the KesherAI {kind} tasks\n{text}\n"));
        }
    }
    if parts.is_empty() {
        return String::new();
    }
    let head = "You do tasks for KesherAI, sent in batches. Each batch message (or uploaded .txt file) names its tasks; do every task fully and separately, and follow the rules of its kind below. Each batch's own steps (claim, delivery) win over these when they differ.";
    js::trim(&format!("{head}\n\n{}", parts.join("\n"))).to_owned()
}

fn base36(mut n: u64) -> String {
    let mut out = Vec::new();
    loop {
        out.push(char::from(b"0123456789abcdefghijklmnopqrstuvwxyz"[(n % 36) as usize]));
        n /= 36;
        if n == 0 {
            break;
        }
    }
    out.iter().rev().collect()
}

/// `textFingerprint`: FNV-1a over the UTF-16 units, and the length, in base 36. Not a security hash.
pub fn text_fingerprint(text: &str) -> String {
    let mut h: u32 = 0x811c_9dc5;
    let mut length = 0u64;
    for unit in text.encode_utf16() {
        h = (h ^ u32::from(unit)).wrapping_mul(0x0100_0193);
        length += 1;
    }
    format!("{}-{}", base36(u64::from(h)), base36(length))
}

/// `GeminiBatches.gem`: the instructions and whether the owner set them up. Refused when they hold something private.
pub fn gem(store: &mut dyn BatchStore, rules: &KindRules, leaks: &dyn Fn(&str) -> bool) -> Result<Value, &'static str> {
    let state = store.load();
    let text = gem_instructions(rules);
    if !text.is_empty() && leaks(&text) {
        return Err("The rules hold something private, so the Gem instructions cannot be shown.");
    }
    let print = if text.is_empty() { String::new() } else { text_fingerprint(&text) };
    let saved = state.get("gem").and_then(Value::as_str).filter(|s| !s.is_empty());
    Ok(Value::Obj(vec![
        ("chars".to_owned(), Value::Num(text.encode_utf16().count().to_string())),
        ("setUp".to_owned(), Value::Bool(saved.is_some_and(|s| s == print))),
        ("stale".to_owned(), Value::Bool(saved.is_some_and(|s| s != print))),
        ("text".to_owned(), Value::text(text)),
    ]))
}

/// `GeminiBatches.setGem`: marks the current instructions as pasted into a Gem, or clears the mark.
pub fn set_gem(
    store: &mut dyn BatchStore,
    on: bool,
    rules: &KindRules,
    leaks: &dyn Fn(&str) -> bool,
) -> Result<Value, &'static str> {
    let mut current = gem(store, rules, leaks)?;
    let text = current.get("text").and_then(Value::as_str).unwrap_or("").to_owned();
    let on = on && !text.is_empty();
    let mut state = store.load();
    if let Value::Obj(members) = &mut state {
        members.retain(|(k, _)| k != "gem");
        if on {
            members.push(("gem".to_owned(), Value::text(text_fingerprint(&text))));
        }
    }
    store.save(state);
    put(&mut current, "setUp", Value::Bool(on));
    put(&mut current, "stale", Value::Bool(false));
    Ok(current)
}
