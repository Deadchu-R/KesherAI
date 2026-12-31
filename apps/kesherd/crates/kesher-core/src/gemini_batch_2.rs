//! Gemini batch, part 2 (MD-26): the saved limits and which published batches live on, as
//! `packages/core/src/gemini-batch.ts` (with `cleanBatchLimits` of packages/shared) has them: change them together.
//! Of `GeminiBatches`, `claim`,
//! `finish`, `setOrder`, `limits`, `setLimits`, `setMode`, `get`, `gem`, `setGem`, `list`, `setState` and `build` are ported (over [`BatchStore`]). Library only.

use kesher_base::js;
use kesher_base::json::Value;

use crate::gemini_batch::{clean_batch_order, MAX_PUBLISHED};
use crate::gemini_batch_build::*;
use crate::research_adopt::{submit_ending, DEEP_STEP2_RULE};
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

const IN_FLIGHT_HOURS: f64 = 48.0;
const UNCONFIRMED_MINUTES: f64 = 30.0;
const FINISHED: [&str; 5] = ["done", "partial", "failed", "declined", "skipped"];
const REVISION_PREFIX: &str = "rev-";

/// One item the sources offer now, as `GeminiBatches.entries` collects them (designs, research, deep research, code).
pub struct Entry {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub prompt: String,
    pub category: String,
    /// When the source itself knows it was sent, as an ISO time.
    pub sent_at: Option<String>,
}

impl Entry {
    fn key(&self) -> String {
        format!("{}:{}", self.kind, self.id)
    }
}

/// What the list and the state changes read from their sources.
#[derive(Default)]
pub struct Offered {
    pub entries: Vec<Entry>,
    /// Task id and status.
    pub tasks: Vec<(String, String)>,
    /// Proposal id, state and task id.
    pub proposals: Vec<(String, String, Option<String>)>,
}

/// `batchClaimPhase`.
fn claim_phase(mark: &Value, now: f64) -> &'static str {
    if truthy(mark.get("claimedAt")) || !truthy(mark.get("copied")) {
        return "claimed";
    }
    let at = mark.get("at").and_then(Value::as_str).and_then(|a| iso_ms(a.as_bytes()));
    if at.is_some_and(|at| now - at > UNCONFIRMED_MINUTES * 60_000.0) {
        "stale"
    } else {
        "unconfirmed"
    }
}

fn shown_claim(phase: &str) -> Value {
    Value::text(if phase == "claimed" { "claimed" } else { "unconfirmed" })
}

/// `batchLabel`: the title without its `KesherAI…#<id>` prefix, on one line.
pub fn batch_label(title: &str) -> String {
    let one_line = |s: &str| {
        let clean: String = s
            .chars()
            .filter(|c| !matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}'))
            .collect();
        js::trim(&js::one_space(&clean)).to_owned()
    };
    let rest = title.strip_prefix("KesherAI").and_then(|rest| {
        let tag = rest.strip_prefix('-').and_then(|r| r.strip_prefix(|c: char| c.is_ascii_uppercase()));
        let id = tag.unwrap_or(rest).strip_prefix('#')?;
        let end = id.find(|c: char| js::trim(c.encode_utf8(&mut [0; 4])).is_empty()).unwrap_or(id.len());
        (end > 0).then(|| &id[end..])
    });
    let label = one_line(rest.unwrap_or(title));
    if label.is_empty() {
        one_line(title)
    } else {
        label
    }
}

/// `GeminiBatches.away`: the marks whose item left its source, as rows still in flight and as settled keys.
fn away(
    offered: &Offered,
    marks: &Value,
    now: f64,
    research_done: &dyn Fn(&[i64]) -> Vec<i64>,
) -> (Vec<Value>, std::collections::HashSet<String>) {
    let mut rows = Vec::new();
    let mut settled = std::collections::HashSet::new();
    let Value::Obj(all) = marks else { return (rows, settled) };
    let live: std::collections::HashSet<String> = offered.entries.iter().map(Entry::key).collect();
    let gone: Vec<&(String, Value)> = all.iter().filter(|(k, _)| !live.contains(k)).collect();
    let asked: Vec<i64> = gone
        .iter()
        .filter(|(k, _)| k.starts_with("research:") || k.starts_with("deep:"))
        .filter_map(|(k, _)| research_id(k))
        .collect();
    let done_research = if asked.is_empty() { Vec::new() } else { research_done(&asked) };
    let status = |id: &str| offered.tasks.iter().rev().find(|(t, _)| t == id).map(|(_, s)| s.as_str());
    let finished = |id: &str| status(id).is_none_or(|s| FINISHED.contains(&s));
    for (key, mark) in gone {
        let mut split = key.split(':');
        let (kind, id) = (split.next().unwrap_or(""), split.next().unwrap_or(""));
        let text = |name: &str| mark.get(name).and_then(Value::as_str);
        let at = text("at").and_then(|a| iso_ms(a.as_bytes()));
        let mut done = at.is_some_and(|at| now - at > IN_FLIGHT_HOURS * 3_600_000.0);
        done |= match kind {
            "design" => match id.strip_prefix(REVISION_PREFIX) {
                Some(p) => {
                    offered.proposals.iter().rev().find(|(i, ..)| i == p).is_none_or(|(_, s, _)| s != "changes")
                }
                None => offered.proposals.iter().any(|(.., t)| t.as_deref() == Some(id)) || finished(id),
            },
            "code" => finished(id.strip_suffix("-r2").unwrap_or(id)),
            _ => research_id(key).is_some_and(|n| done_research.contains(&n)),
        };
        if done {
            settled.insert(key.clone());
        }
        if done || truthy(mark.get("done")) {
            continue;
        }
        let phase = claim_phase(mark, now);
        if phase == "stale" {
            continue;
        }
        let mut row = vec![
            ("key", Value::text(key.as_str())),
            ("kind", Value::text(kind)),
            ("id", Value::text(id)),
            ("title", Value::text(text("title").map_or_else(|| format!("#{id}"), str::to_owned))),
            ("category", Value::text(text("category").unwrap_or(""))),
            ("state", Value::text("sent")),
        ];
        if let Some(at) = text("at") {
            row.push(("sentAt", Value::text(at)));
        }
        row.push(("chars", Value::Num("0".into())));
        row.push(("claim", shown_claim(phase)));
        rows.push(Value::Obj(row.into_iter().map(|(k, v)| (k.to_owned(), v)).collect()));
    }
    (rows, settled)
}

/// `Number` of the id in a key, when it is a whole number.
fn research_id(key: &str) -> Option<i64> {
    let id = key.split(':').nth(1).unwrap_or("");
    if id.is_empty() {
        Some(0)
    } else {
        id.parse().ok()
    }
}

/// `GeminiBatches.rowOf`: nothing when the owner marked it done.
fn row_of(entry: &Entry, marks: &Value, now: f64, leaks: &dyn Fn(&str) -> bool) -> Option<Value> {
    let key = entry.key();
    let mark = marks.get(&key);
    if truthy(mark.and_then(|m| m.get("done"))) {
        return None;
    }
    let phase = mark.map(|m| claim_phase(m, now));
    let marked = mark.and_then(|m| m.get("at")).and_then(Value::as_str);
    let sent_at = if phase == Some("stale") { None } else { marked.or(entry.sent_at.as_deref()) };
    let sent_at = sent_at.filter(|s| !s.is_empty());
    let mut row = vec![
        ("key", Value::text(key.as_str())),
        ("kind", Value::text(entry.kind.as_str())),
        ("id", Value::text(entry.id.as_str())),
        ("title", Value::text(js::head(&batch_label(&entry.title), 120))),
        ("category", Value::text(entry.category.as_str())),
        ("state", Value::text(if sent_at.is_some() { "sent" } else { "waiting" })),
    ];
    if let Some(at) = sent_at {
        row.push(("sentAt", Value::text(at)));
    }
    if let Some(phase) = phase {
        row.push(("claim", shown_claim(phase)));
    }
    if leaks(&format!("{}\n{}", entry.title, entry.prompt)) {
        row.push(("held", Value::Bool(true)));
    }
    row.push(("chars", Value::Num(entry.prompt.encode_utf16().count().to_string())));
    Some(Value::Obj(row.into_iter().map(|(k, v)| (k.to_owned(), v)).collect()))
}

/// `GeminiBatches.list`. `remote` says whether a paired hub makes the connector and link modes possible.
pub fn list(
    store: &mut dyn BatchStore,
    offered: &Offered,
    remote: bool,
    now: f64,
    leaks: &dyn Fn(&str) -> bool,
    research_done: &dyn Fn(&[i64]) -> Vec<i64>,
) -> Value {
    let state = store.load();
    let none = Value::Obj(Vec::new());
    let marks = state.get("marks").unwrap_or(&none);
    let mut rows: Vec<Value> = offered.entries.iter().filter_map(|e| row_of(e, marks, now, leaks)).collect();
    rows.extend(away(offered, marks, now, research_done).0);
    let mut categories: Vec<(String, u32)> = Vec::new();
    let mut kinds: Vec<(String, u32)> = Vec::new();
    let count = |tally: &mut Vec<(String, u32)>, name: &str| match tally.iter_mut().find(|(n, _)| n == name) {
        Some(found) => found.1 += 1,
        None => tally.push((name.to_owned(), 1)),
    };
    let mut waiting = std::collections::HashSet::new();
    let mut used = 0u32;
    for row in &rows {
        let text = |name: &str| row.get(name).and_then(Value::as_str).unwrap_or("");
        if text("state") != "waiting" {
            used += 1;
            continue;
        }
        count(&mut categories, text("category"));
        count(&mut kinds, text("kind"));
        waiting.insert(text("key").to_owned());
    }
    let order: Vec<Value> = match state.get("order") {
        Some(Value::Arr(keys)) => {
            keys.iter().filter(|k| k.as_str().is_some_and(|k| waiting.contains(k))).cloned().collect()
        }
        _ => Vec::new(),
    };
    let number = |n: u32| Value::Num(n.to_string());
    let categories = categories
        .into_iter()
        .map(|(id, n)| Value::Obj(vec![("id".to_owned(), Value::text(id)), ("count".to_owned(), number(n))]))
        .collect();
    let mode = state.get("mode").filter(|m| **m != Value::Null).cloned().unwrap_or_else(|| Value::text("connector"));
    let fields = [
        ("rows", Value::Arr(rows)),
        ("categories", Value::Arr(categories)),
        ("kinds", Value::Obj(kinds.into_iter().map(|(k, n)| (k, number(n))).collect())),
        ("limits", limits_of(&state).to_value()),
        ("used", number(used)),
        ("order", Value::Arr(order)),
        ("mode", mode),
        ("remote", Value::Bool(remote)),
    ];
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
}

/// `BATCH_KEY`.
fn batch_key_ok(key: &str) -> bool {
    key.split_once(':').is_some_and(|(kind, rest)| {
        let id = rest.split(':').next().unwrap_or("");
        ["design", "research", "deep", "code"].contains(&kind)
            && (1..=64).contains(&id.len())
            && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    })
}

/// `GeminiBatches.setState`: `action` is "sent", "waiting" or "done"; returns how many items changed. `research` is
/// told (`true` to mark, `false` to clear) before the marks are saved, so the reader agrees.
#[allow(clippy::too_many_arguments)]
pub fn set_state(
    store: &mut dyn BatchStore,
    offered: &Offered,
    keys: &[String],
    action: &str,
    now: f64,
    research_done: &dyn Fn(&[i64]) -> Vec<i64>,
    research: &mut dyn FnMut(bool, &[i64]),
) -> usize {
    let mut state = store.load();
    let none = Value::Obj(Vec::new());
    let saved = state.get("marks").cloned().unwrap_or(none);
    let settled = away(offered, &saved, now, research_done).1;
    let mut marks = match saved {
        Value::Obj(all) => all,
        _ => Vec::new(),
    };
    marks.retain(|(k, _)| !settled.contains(k));
    let at = Value::text(kesher_base::date::iso(now));
    let mine: Vec<&String> = unique(keys)
        .into_iter()
        .filter(|k| batch_key_ok(k))
        .filter(|k| offered.entries.iter().any(|e| &e.key() == *k) || marks.iter().any(|(m, _)| m == *k))
        .collect();
    let ids: Vec<i64> = mine
        .iter()
        .filter(|k| k.starts_with("research:") || k.starts_with("deep:"))
        .filter_map(|k| research_id(k))
        .collect();
    for key in &mine {
        let found = marks.iter().position(|(k, _)| k == *key);
        if action == "waiting" {
            if let Some(i) = found {
                marks.remove(i);
            }
            continue;
        }
        let prev = found.map(|i| marks[i].1.clone()).unwrap_or(Value::Obj(Vec::new()));
        let next = if action == "done" {
            let mut next = prev.clone();
            put(&mut next, "at", prev.get("at").filter(|a| **a != Value::Null).cloned().unwrap_or_else(|| at.clone()));
            put(&mut next, "done", Value::Bool(true));
            next
        } else {
            let mut next = Value::Obj(vec![("at".to_owned(), at.clone())]);
            let keep = |next: &mut Value, name: &str| {
                if let Some(v) = prev.get(name).filter(|v| truthy(Some(v))) {
                    put(next, name, v.clone());
                }
            };
            if truthy(prev.get("claimedAt")) {
                ["claimedAt", "by", "copy", "plan"].into_iter().for_each(|n| keep(&mut next, n));
            } else {
                put(&mut next, "copied", Value::Bool(true));
            }
            match offered.entries.iter().rev().find(|e| &e.key() == *key) {
                Some(e) => {
                    put(&mut next, "title", Value::text(js::head(&batch_label(&e.title), 120)));
                    put(&mut next, "category", Value::text(e.category.as_str()));
                }
                None => ["title", "category"].into_iter().for_each(|n| keep(&mut next, n)),
            }
            next
        };
        match found {
            Some(i) => marks[i].1 = next,
            None => marks.push(((*key).clone(), next)),
        }
    }
    if !ids.is_empty() {
        research(action != "waiting", &ids);
    }
    put_or_add(&mut state, "marks", Value::Obj(marks));
    let changed = mine.len();
    store.save(state);
    changed
}

fn put_or_add(state: &mut Value, key: &str, value: Value) {
    if !matches!(state, Value::Obj(_)) {
        *state = Value::Obj(Vec::new());
    }
    put(state, key, value);
}

/// What a build asks for (`BatchSelection` and the optional limits).
#[derive(Default)]
pub struct Selection {
    pub ids: Vec<String>,
    pub kinds: Vec<String>,
    /// "category", "waiting" or "all".
    pub scope: String,
    pub category: Option<String>,
    pub max_chars: Option<usize>,
    pub max_items: Option<usize>,
    pub mode: Option<String>,
}

/// What a build takes from the PC besides the saved state.
pub struct BuildHost<'a> {
    pub rules: KindRules<'a>,
    /// The paired hub's address, when there is one.
    pub hub: Option<&'a str>,
    pub leaks: &'a dyn Fn(&str) -> bool,
    pub research_done: &'a dyn Fn(&[i64]) -> Vec<i64>,
    /// A new link id: 16 random bytes in base64url.
    pub link_id: &'a mut dyn FnMut() -> String,
}

/// `kindTexts` of the service: the rules as given, and each kind's ending.
struct Texts<'a, 'b>(&'a KindRules<'b>);

impl KindTexts for Texts<'_, '_> {
    fn rules(&self, kind: &str) -> String {
        match kind {
            "design" => self.0.design.to_owned(),
            "research" => self.0.research.map_or_else(String::new, |(c, r)| format!("Context: {c}\nOutput rule: {r}")),
            "deep" => DEEP_STEP2_RULE.to_owned(),
            _ => self.0.code.to_owned(),
        }
    }

    fn ending(&self, kind: &str, items: &[&Item]) -> String {
        let many = items.len() > 1;
        let pick = |a: &'static str, b: &'static str| if many { a } else { b };
        let sent: Vec<String> = items.iter().take(2).map(|i| format!("KesherAI#{}", i.id)).collect();
        let closing = format!(
            "- Finish with one line: \"Sent: <the tags that went, e.g. {}>. Not sent: <the tags that did not, or none>.\"",
            sent.join(" ")
        );
        match kind {
            "design" => [
                "Delivery of the design tasks:".to_owned(),
                format!("- Send {} with the KesherAI connector's kesher_submit_design tool, once per variant{}. Its title must be exactly the \"Title\" line given under {} heading and its task_id exactly the \"task_id\" given there.", pick("each design", "the design"), pick(", separate calls per design (never merge two designs)", ""), pick("its", "the")),
                format!("- If a call fails, try it once more. If you have no tool access, write {} in this chat instead: the Title line, then the line \"KESHER-DESIGN-ID: <task_id>\", then 3-6 lines of notes, then one complete ```html block per variant (inline CSS only).", pick("each design", "the design")),
                closing,
            ]
            .join("\n"),
            "code" => [
                "Delivery of the code tasks:".to_owned(),
                format!("- For {} write ONE unified diff in git format (nothing else around it) and send it with the KesherAI connector's kesher_submit_code tool: task_id exactly the \"task_id\" given under {} heading, diff = the whole diff{}.", pick("each task", "the task"), pick("its", "the"), pick(". One call per task; never merge two tasks into one diff", "")),
                "- If the tool answers with a reason, fix exactly that and send once more.".to_owned(),
                closing,
            ]
            .join("\n"),
            "research" => {
                let ids: Vec<i64> = items.iter().filter_map(|i| i.id.parse().ok()).collect();
                submit_ending(&ids)
            }
            _ => String::new(),
        }
    }
}

/// `GeminiBatches.build`: the batch prompt for a selection, in copies. A fetched or linked copy is kept in
/// `published`; nothing is marked.
pub fn build(
    store: &mut dyn BatchStore,
    offered: &Offered,
    sel: &Selection,
    host: &mut BuildHost,
    now: f64,
) -> Result<Value, String> {
    let state = store.load();
    let none = Value::Obj(Vec::new());
    let marks = state.get("marks").unwrap_or(&none);
    let limits = limits_of(&state);
    let leaks = host.leaks;
    let rows: Vec<Value> = offered.entries.iter().filter_map(|e| row_of(e, marks, now, leaks)).collect();
    fn field<'v>(row: &'v Value, name: &str) -> &'v str {
        row.get(name).and_then(Value::as_str).unwrap_or("")
    }
    // `selectBatchRows`, over rows that are not held back here: the splitter holds private items itself.
    let picked: std::collections::HashSet<&str> = rows
        .iter()
        .filter(|r| {
            if !sel.ids.is_empty() {
                return sel.ids.iter().any(|k| k == field(r, "key"));
            }
            (sel.kinds.is_empty() || sel.kinds.iter().any(|k| k == field(r, "kind")))
                && field(r, "state") == "waiting"
                && (sel.scope != "category" || field(r, "category") == sel.category.as_deref().unwrap_or(""))
        })
        .map(|r| field(r, "key"))
        .collect();
    if picked.is_empty() {
        return Err("Nothing matches. Add a task, or pick another group or kind.".to_owned());
    }
    let away = away(offered, marks, now, host.research_done).0;
    let sent = |r: &&Value| field(r, "state") == "sent";
    let fresh = picked.len() - rows.iter().filter(sent).filter(|r| picked.contains(field(r, "key"))).count();
    let free = (limits.max_in_flight as usize).saturating_sub(rows.iter().filter(sent).count() + away.len());
    if fresh > free {
        return Err(format!("Only {free} of {} slots at Gemini are free, and {fresh} were picked. Pick fewer, mark some as done, or raise the limit.", limits.max_in_flight));
    }
    let asked = |key: &str| sel.ids.iter().rposition(|k| k == key).unwrap_or(usize::MAX);
    let mut items: Vec<Item> = offered
        .entries
        .iter()
        .filter(|e| picked.contains(e.key().as_str()))
        .map(|e| Item { kind: e.kind.clone(), id: e.id.clone(), title: e.title.clone(), prompt: e.prompt.clone() })
        .collect();
    items.sort_by_key(|i| asked(&i.key()));
    let instructions = gem_instructions(&host.rules);
    let gem = !instructions.is_empty()
        && state.get("gem").and_then(Value::as_str) == Some(text_fingerprint(&instructions).as_str());
    let per_copy = sel.max_items.unwrap_or(limits.per_copy as usize);
    let max_chars = sel.max_chars.unwrap_or(limits.copy_chars as usize);
    let stamp = base36(now as u64);
    let want = sel.mode.as_deref().or_else(|| state.get("mode").and_then(Value::as_str)).unwrap_or("connector");
    let hub = if want == "text" { None } else { host.hub.filter(|h| !h.is_empty()) };
    let mode = if hub.is_some() { want } else { "text" };
    let (remote, pasted): (Vec<Item>, Vec<Item>) = items
        .iter()
        .cloned()
        .partition(|i| mode != "text" && i.kind != "deep" && !(mode == "link" && is_security_item(i)));
    let texts = Texts(&host.rules);
    let split = |items: &[Item], stamp: &str, max_chars: usize, gem: bool| {
        if items.is_empty() {
            return Ok((Vec::new(), Vec::new()));
        }
        build_batches(items, &texts, &Options { max_items: per_copy, max_chars, stamp, gem }, leaks)
    };
    let far = split(&remote, &stamp, 60_000, false)?;
    let near_stamp = if remote.is_empty() { stamp.clone() } else { format!("{stamp}t") };
    let near = split(&pasted, &near_stamp, max_chars, gem)?;
    let number = |n: usize| Value::Num(n.to_string());
    let strings = |all: &[String]| Value::Arr(all.iter().map(|s| Value::text(s.as_str())).collect());
    let object = |m: Vec<(&str, Value)>| Value::Obj(m.into_iter().map(|(k, v)| (k.to_owned(), v)).collect());
    let at = kesher_base::date::iso(now);
    let mut published = Vec::new();
    let total = far.0.len() + near.0.len();
    let mut copies = Vec::new();
    let mut texts_out = Vec::new();
    let mut count: Vec<(String, usize)> = Vec::new();
    let fetched = far.0.iter().map(|c| (c, true));
    for (n, (copy, is_far)) in fetched.chain(near.0.iter().map(|c| (c, false))).enumerate() {
        let mut shown = copy.text.clone();
        let mut extra = Vec::new();
        if is_far {
            let parts = doc_parts(&copy.text).len();
            let link = (mode == "link").then(|| (host.link_id)());
            let mut saved = vec![("at", Value::text(at.as_str())), ("ids", strings(&copy.ids)), ("text", Value::text(copy.text.as_str()))];
            shown = match &link {
                Some(link) => {
                    saved.push(("link", Value::text(link.as_str())));
                    link_prompt(&format!("{}/gb/{link}", hub.unwrap_or("")), &copy.copy_id, &copy.ids)
                }
                None => connector_prompt(&copy.copy_id, &copy.ids, parts),
            };
            published.push((copy.copy_id.clone(), object(saved)));
            extra = vec![("via", Value::text(mode)), ("fullChars", number(units(&copy.text))), ("parts", number(parts))];
        }
        let mut out = vec![
            ("index", number(n + 1)),
            ("total", number(total)),
            ("text", Value::text(shown.as_str())),
            ("ids", strings(&copy.ids)),
            ("chars", number(units(&shown))),
            ("copyId", Value::text(copy.copy_id.as_str())),
        ];
        if copy.over && !is_far {
            out.push(("over", Value::Bool(true)));
        }
        out.extend(extra);
        for key in &copy.ids {
            let kind = key.split(':').next().unwrap_or("");
            match count.iter_mut().find(|(k, _)| k == kind) {
                Some(found) => found.1 += 1,
                None => count.push((kind.to_owned(), 1)),
            }
        }
        copies.push(object(out));
        texts_out.push(shown);
    }
    if texts_out.iter().any(|t| leaks(t)) {
        return Err(COPY_PRIVATE.to_owned());
    }
    if !published.is_empty() {
        let mut current = store.load();
        let mut all = match current.get("published") {
            Some(v @ Value::Obj(_)) => v.clone(),
            _ => Value::Obj(Vec::new()),
        };
        for (id, batch) in published {
            put(&mut all, &id, batch);
        }
        let kept = live_published(&all, current.get("marks").unwrap_or(&none), now);
        put_or_add(&mut current, "published", kept);
        store.save(current);
    }
    if copies.is_empty() {
        return Err("Every matching item holds something private, so none was copied.".to_owned());
    }
    let mut held = far.1;
    held.extend(near.1);
    let mut out = vec![
        ("copies", Value::Arr(copies)),
        ("held", strings(&held)),
        ("matched", number(items.len())),
        ("kinds", Value::Obj(count.into_iter().map(|(k, n)| (k, number(n))).collect())),
        ("perCopy", number(per_copy)),
        ("maxChars", number(max_chars)),
        ("gem", Value::Bool(gem)),
        ("mode", Value::text(mode)),
    ];
    if want != mode {
        out.push(("fallback", Value::text("No paired Kesher Cloud hub, so the copies are pasted text.")));
    }
    let as_text: Vec<String> = if mode == "text" { Vec::new() } else { pasted.iter().map(Item::key).collect() };
    out.push(("pasted", strings(&as_text)));
    Ok(object(out))
}
