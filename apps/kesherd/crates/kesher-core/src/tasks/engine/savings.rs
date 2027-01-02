//! The savings finder (`savingsPass` of packages/core/src/inbox-runner.ts, `findSavings` of savings.ts, `savingsLines`
//! of work-loop.ts and `UsageLog` of usage-log.ts): change them together. It reads the last week of the usage log,
//! appends `suggestion` entries (never twice the same) and gives the daily summary its line. Nothing is applied.

use std::collections::HashSet;
use std::io::Write as _;

use super::runs::{number, object};
use super::{locked, word, TaskEngine};
use crate::json::Value;
use crate::store_files::{list_folder, read_text};
use crate::tasks::state::{day, Refusal};

const DAY_MS: f64 = 86_400_000.0;
/// The days the log is kept (`KEEP_DAYS`).
const KEEP_DAYS: f64 = 14.0;
/// The most of one day's file that is read.
const FILE_BYTES: u64 = 64 * 1024 * 1024;
const SAME_FAILURE: usize = 3;
const HEAVY_REPEATS: usize = 3;
const TINY_REQUESTS: f64 = 5.0;
const TINY_REPEATS: usize = 3;
const MIN_TOPIC: usize = 12;
const WORDING: &str = "Write ONE plain sentence (max 30 words) telling a user how to save quota, from this evidence. No preface.";

/// The day of `usage-YYYY-MM-DD.jsonl`.
/// The runs a baseline is the median of (`BASELINE_RUNS`).
const BASELINE_RUNS: usize = 20;

fn day_named(name: &str) -> Option<&str> {
    let d = name.strip_prefix("usage-")?.strip_suffix(".jsonl")?;
    (d.len() == 10 && d.bytes().zip(b"0000-00-00").all(|(b, p)| if *p == b'0' { b.is_ascii_digit() } else { b == *p })).then_some(d)
}

fn at(e: &Value) -> f64 {
    number(e, "at").unwrap_or(0.0)
}

fn amount(e: &Value, key: &str) -> Option<f64> {
    e.get("numbers").and_then(|n| number(n, key))
}

fn cut(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

fn one_line(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn median(mut xs: Vec<f64>) -> f64 {
    if xs.is_empty() {
        return 0.0;
    }
    xs.sort_by(f64::total_cmp);
    let m = xs.len() / 2;
    if xs.len() % 2 == 1 { xs[m] } else { (xs[m - 1] + xs[m]) / 2.0 }
}

/// Whether `word` stands in `text` as a word of its own (`\bword\b`).
fn whole(text: &str, word: &str) -> bool {
    let inside = |c: char| c.is_ascii_alphanumeric() || c == '_';
    text.match_indices(word).any(|(i, _)| !text[..i].chars().next_back().is_some_and(inside) && !text[i + word.len()..].chars().next().is_some_and(inside))
}

/// `isBigModel`.
fn is_big(model: &str) -> bool {
    let m = model.to_lowercase();
    let small = ["mini", "nano", "flash", "lite", "haiku", "small", "tiny"];
    if small.iter().any(|w| m.match_indices(w).any(|(i, _)| !m[..i].chars().next_back().is_some_and(|c| c.is_ascii_lowercase()))) {
        return false;
    }
    let after = |i: usize| !m[i..].chars().next().is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
    if m.contains("opus") || m.contains("ultra") || m.contains("gpt-5") || whole(&m, "pro") || ["o1", "o3", "o4"].iter().any(|w| whole(&m, w)) {
        return true;
    }
    // The first "<number>b" that ends a word.
    let size = m.match_indices('b').filter(|(i, _)| after(i + 1)).find_map(|(i, _)| {
        let head = &m[..i];
        let from = head.rfind(|c: char| !(c.is_ascii_digit() || c == '.')).map_or(0, |p| p + head[p..].chars().next().map_or(1, char::len_utf8));
        head[from..].trim_start_matches('.').parse::<f64>().ok()
    });
    size.is_some_and(|n| n >= 27.0)
}

/// `topicPart`: no size prefix, no "done when" tail.
fn topic_part(title: &str) -> String {
    let mut t = title.trim();
    if t.starts_with(['S', 'M', 'L', 's', 'm', 'l']) {
        if let Some(rest) = t[1..].trim_start().strip_prefix(':') {
            t = rest.trim_start();
        }
    }
    let lower = t.to_ascii_lowercase();
    let tail = lower.match_indices("done when").find(|(i, w)| lower[i + w.len()..].trim_start().starts_with(':'));
    if let Some((i, _)) = tail {
        let head = t[..i].trim_end();
        t = head.strip_suffix('(').unwrap_or(head);
    }
    t.trim().to_string()
}

/// `researchKey`.
fn research_key(title: &str) -> String {
    let mut t = topic_part(title).to_lowercase();
    let start = t.trim_start();
    if let Some(rest) = start.strip_prefix("kesherai#") {
        let after = rest.trim_start_matches(|c: char| c.is_ascii_digit());
        if after.len() < rest.len() {
            let after = after.trim_start();
            t = after.strip_prefix([':', '-', '–']).unwrap_or(after).to_string();
        }
    }
    t.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

/// Items by key, in the order the keys first came.
fn grouped<'a>(items: impl Iterator<Item = (String, &'a Value)>) -> Vec<Vec<&'a Value>> {
    let mut groups: Vec<(String, Vec<&Value>)> = Vec::new();
    for (key, item) in items {
        match groups.iter_mut().find(|(k, _)| *k == key) {
            Some((_, g)) => g.push(item),
            None => groups.push((key, vec![item])),
        }
    }
    groups.into_iter().map(|(_, g)| g).collect()
}

/// A suggestion's fields, in the app's order; `tags` is model, task and size.
fn suggestion(executor: &str, tags: [(&str, &str); 3], numbers: Vec<(&str, f64)>, why: &str) -> Value {
    let mut fields = vec![("level", Value::text("suggestion")), ("executor", Value::text(executor))];
    fields.extend(tags.into_iter().filter(|(_, v)| !v.is_empty()).map(|(k, v)| (k, Value::text(v))));
    fields.push(("event", Value::text("saving")));
    fields.push(("numbers", object(numbers.into_iter().map(|(k, n)| (k, Value::number(n))).collect())));
    fields.push(("why", Value::Str(one_line(why))));
    object(fields)
}

/// `findSavings`: the detectors over the window's entries and the research queued in it.
fn find(entries: &[Value], research: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    let ends: Vec<&Value> = entries.iter().filter(|e| word(e, "event") == "run-end" && amount(e, "requests").is_some()).collect();
    let used = |e: &Value| amount(e, "requests").unwrap_or(0.0);

    let mut sizes: Vec<&str> = Vec::new();
    for e in &ends {
        let s = word(e, "size");
        if !s.is_empty() && !sizes.contains(&s) {
            sizes.push(s);
        }
    }
    for size in sizes {
        let ran = |paid: f64| ends.iter().copied().filter(|e| word(e, "size") == size && amount(e, "ok") == Some(1.0) && amount(e, "paid") == Some(paid)).collect::<Vec<_>>();
        let (free, paid) = (ran(0.0), ran(1.0));
        if free.len() >= 2 && paid.len() >= 2 {
            let f = median(free.iter().map(|e| used(e)).collect());
            let p = median(paid.iter().map(|e| used(e)).collect());
            if p > f {
                let why = format!("Size {size} tasks ended well on free or local models ({} runs, about {f} requests); {} paid runs used about {p}. Route this kind to a free model first.", free.len(), paid.len());
                let numbers = vec![("saved", ((p - f) * paid.len() as f64).round()), ("free", free.len() as f64), ("paid", paid.len() as f64)];
                out.push(suggestion(word(paid[0], "executor"), [("model", ""), ("task", ""), ("size", size)], numbers, &why));
            }
        }
    }

    let failed = ends.iter().copied().filter(|e| amount(e, "ok") == Some(0.0) && !word(e, "task").is_empty() && !word(e, "why").is_empty());
    for runs in grouped(failed.map(|e| (format!("{}|{}", word(e, "task"), cut(word(e, "why"), 60)), e))) {
        if runs.len() >= SAME_FAILURE {
            let why = format!("{} attempts failed the same way (\"{}\"). Stop retrying until the cause is fixed.", runs.len(), cut(word(runs[0], "why"), 80));
            let numbers = vec![("saved", runs[1..].iter().map(|r| used(r)).sum()), ("attempts", runs.len() as f64)];
            out.push(suggestion(word(runs[0], "executor"), [("model", ""), ("task", word(runs[0], "task")), ("size", "")], numbers, &why));
        }
    }

    for r in entries.iter().filter(|e| word(e, "event") == "review" && word(e, "why").starts_with("reject")) {
        let end = ends.iter().find(|e| word(e, "task") == word(r, "task") && at(e) <= at(r) + 60_000.0 && at(e) >= at(r) - 60_000.0);
        let n = end.map_or(0.0, |e| used(e));
        if n >= 40.0 {
            let why = format!("The reviewer rejected a run after {n} requests. A smaller task or a clearer spec would save most of them.");
            out.push(suggestion(word(r, "executor"), [("model", ""), ("task", word(r, "task")), ("size", "")], vec![("saved", (n / 2.0).round())], &why));
        }
    }

    let heavy: Vec<&Value> = entries.iter().filter(|e| word(e, "event") == "anomaly" && word(e, "why").starts_with("Heavy step")).collect();
    if heavy.len() >= HEAVY_REPEATS {
        let why = format!("{} requests sent very large input (a whole file or log). Read only the part that is needed, or send a summary.", heavy.len());
        out.push(suggestion(word(heavy[0], "executor"), [("model", ""), ("task", ""), ("size", "")], vec![("saved", heavy.len() as f64)], &why));
    }

    let tiny = ends.iter().copied().filter(|e| word(e, "size") == "S" && amount(e, "ok") == Some(1.0) && used(e) <= TINY_REQUESTS && is_big(word(e, "model")));
    for runs in grouped(tiny.map(|e| (word(e, "model").to_string(), e))) {
        if runs.len() >= TINY_REPEATS {
            let model = word(runs[0], "model");
            let why = format!("{model} finished {} small tasks in {TINY_REQUESTS} requests or fewer. A smaller, faster model would do steps this size.", runs.len());
            let numbers = vec![("saved", runs.iter().map(|r| used(r)).sum()), ("runs", runs.len() as f64)];
            out.push(suggestion(word(runs[0], "executor"), [("model", model), ("task", ""), ("size", "S")], numbers, &why));
        }
    }

    let asked = research.iter().map(|r| (research_key(word(r, "title")), r)).filter(|(k, _)| k.encode_utf16().count() >= MIN_TOPIC);
    for mut group in grouped(asked) {
        if group.len() < 2 {
            continue;
        }
        let added = |r: &Value| number(r, "addedAt").unwrap_or(0.0);
        group.sort_by(|a, b| added(a).total_cmp(&added(b)).then_with(|| word(a, "id").cmp(word(b, "id"))));
        let again = &group[1..];
        let n: f64 = again.iter().map(|r| ends.iter().find(|e| word(e, "task") == word(r, "id")).and_then(|e| amount(e, "requests")).unwrap_or(1.0)).sum();
        let executor = ends.iter().find(|e| group.iter().any(|r| word(r, "id") == word(e, "task") && !word(e, "task").is_empty())).map_or("research", |e| word(e, "executor"));
        let ids = group.iter().map(|r| word(r, "id")).collect::<Vec<_>>().join(", ");
        let why = format!("The research \"{}\" was asked {} times this week ({ids}). Read the first report before asking again.", cut(&topic_part(word(group[0], "title")), 80), group.len());
        let last = again.last().map_or("", |r| word(r, "id"));
        out.push(suggestion(executor, [("model", ""), ("task", last), ("size", "")], vec![("saved", n), ("asks", group.len() as f64)], &why));
    }
    out
}

/// What makes two suggestions the same one.
fn same(s: &Value) -> String {
    format!("{}|{}|{}|{}", word(s, "executor"), word(s, "task"), word(s, "size"), amount(s, "saved").unwrap_or(0.0))
}

impl TaskEngine {
    /// The log's entries from `since` on, oldest first, the newest `limit` of them. A line that is not JSON is passed
    /// over.
    fn usage_since(&self, since: f64, limit: usize) -> Vec<Value> {
        let dir = self.data.join("usage-log");
        let first = day(since.max(0.0));
        let mut names: Vec<String> = list_folder(&dir).map(|l| l.into_iter().map(|(n, _)| n).filter(|n| day_named(n).is_some_and(|d| d >= first.as_str())).collect()).unwrap_or_default();
        names.sort();
        let mut out: Vec<Value> = Vec::new();
        for name in names {
            let Some(text) = read_text(&dir.join(&name), FILE_BYTES) else { continue };
            out.extend(text.split('\n').filter_map(Value::parse).filter(|e| at(e) >= since));
            out.drain(..out.len().saturating_sub(limit));
        }
        out
    }

    /// The median requests of the last finished runs of this executor and size in 14 days (`baselineOf`); `None`
    /// with fewer than three.
    pub(super) fn usual_requests(&self, executor: &str, size: &str) -> Option<f64> {
        let all = self.usage_since(self.host.now() - 14.0 * 86_400_000.0, 5000);
        let is = |e: &Value, key: &str, want: &str| e.get(key).and_then(Value::as_str) == Some(want);
        let runs: Vec<f64> = all.iter().filter(|e| is(e, "event", "run-end") && is(e, "executor", executor) && is(e, "size", size)).filter_map(|e| amount(e, "requests")).collect();
        let last = runs[runs.len().saturating_sub(BASELINE_RUNS)..].to_vec();
        (last.len() >= 3).then(|| median(last))
    }

    /// Appends one entry at `now` and drops the files older than the log keeps. Best effort: a log stops nothing.
    pub(super) fn usage_append(&self, mut entry: Value, now: f64) {
        let dir = self.data.join("usage-log");
        super::set(&mut entry, "at", Value::number(now));
        let written = std::fs::create_dir_all(&dir).and_then(|()| {
            let mut file = std::fs::OpenOptions::new().create(true).append(true).open(dir.join(format!("usage-{}.jsonl", day(now))))?;
            file.write_all(format!("{}\n", entry.write()).as_bytes())
        });
        if let Err(e) = written {
            eprintln!("[tasks] the usage log was not written: {e}");
            return;
        }
        let oldest = day(now - KEEP_DAYS * DAY_MS);
        for (name, _) in list_folder(&dir).unwrap_or_default() {
            if day_named(&name).is_some_and(|d| d < oldest.as_str()) {
                let _ = std::fs::remove_file(dir.join(&name));
            }
        }
    }

    /// `savingsPass`: the new suggestions of the last week's log, written to it. The wording model, when the app has
    /// one for this (its small local watchdog), words each in one sentence.
    pub(super) fn savings_pass(&self) -> Result<Vec<String>, Refusal> {
        let now = self.host.now();
        let since = now - 7.0 * DAY_MS;
        let week = self.usage_since(since, 5000);
        let known: HashSet<String> = week.iter().filter(|e| word(e, "level") == "suggestion").map(same).collect();
        let research: Vec<Value> = self.tasks()?.into_iter().filter(|t| word(t, "kind") == "research" && number(t, "addedAt").unwrap_or(0.0) >= since).collect();
        let mut out = Vec::new();
        for mut s in find(&week, &research).into_iter().filter(|s| !known.contains(&same(s))) {
            let mut why = word(&s, "why").to_string();
            let said = self.host.helpers().and_then(|h| h.look(WORDING, &why));
            if let Some(line) = said.as_deref().map(str::trim).and_then(|t| t.lines().next()).filter(|l| !l.is_empty()) {
                why = format!("{} ({why})", cut(line, 200));
            }
            super::set(&mut s, "why", Value::Str(cut(&one_line(&why), 300)));
            self.usage_append(s, now);
            out.push(why);
        }
        Ok(out)
    }

    /// The loop's one pass a day.
    pub(super) fn savings_today(&self) -> Result<(), Refusal> {
        let now = self.host.now();
        let today = day(now + self.host.zone() * 60_000.0);
        {
            let mut last = locked(&self.savings_day);
            if *last == today {
                return Ok(());
            }
            *last = today;
        }
        self.savings_pass().map(drop)
    }

    /// The daily summary's line about the suggestions since `since` (`savingsLines`).
    pub(super) fn savings_line(&self, since: f64) -> Option<String> {
        let list: Vec<Value> = self.usage_since(since, 5000).into_iter().filter(|e| word(e, "level") == "suggestion").collect();
        let list = &list[list.len().saturating_sub(200)..];
        let saved = |s: &Value| amount(s, "saved").unwrap_or(0.0).max(0.0);
        let total: f64 = list.iter().map(saved).sum();
        // The first of the biggest, as a stable sort gives.
        let top = list.iter().reduce(|a, b| if saved(b) > saved(a) { b } else { a })?;
        let why = one_line(word(top, "why"));
        let why = if why.chars().count() > 100 { format!("{}…", cut(&why, 99).trim_end()) } else { why };
        let (english, hebrew) = (self.host.english(), self.host.hebrew());
        let title = if hebrew { "חיסכון" } else if english { "Savings" } else { "חיסכון / Savings" };
        let one = list.len() == 1;
        let noun = match (hebrew, one) {
            (true, true) => "הצעה",
            (true, false) => "הצעות",
            (false, true) => "suggestion",
            (false, false) => "suggestions",
        };
        let about = if total > 0.0 { format!(" (~{total} requests)") } else { String::new() };
        let why = if why.is_empty() { why } else { format!(": {why}") };
        Some(format!("💡 {title}: {} {noun}{about}{why}", list.len()))
    }
}

#[cfg(test)]
mod tests {
    use super::{is_big, research_key, topic_part};

    #[test]
    fn model_sizes_and_research_topics_read_as_the_app_reads_them() {
        for big in ["anthropic/claude-opus-5", "gemini/gemini-4-pro", "openai/gpt-5", "x/o3", "llama.cpp/qwen-32b", "a/glm-27b-q4"] {
            assert!(is_big(big), "{big}");
        }
        for small in ["openai/gpt-5-mini", "gemini/gemini-4-flash", "llama.cpp/qwen-14b", "x/protein", "x/kimi"] {
            assert!(!is_big(small), "{small}");
        }
        assert_eq!(topic_part("S: Voice input (done when: a report)"), "Voice input");
        assert_eq!(research_key("m: KesherAI#12 - Voice,  input!  Done when : x"), "voice input");
    }
}
