//! The dispatcher's run results and decision log, ported from `packages/core/src/dispatch-runs.ts` with `taskClassOf`
//! and `summarizeRuns` of `packages/shared/src/dispatch-score.ts` (library only, nothing calls it yet).
//!
//! Rows are kept as JSON values, so a line keeps its key order. The files are behind [`RunsIo`].

use crate::agent_files::name_order;
use crate::json::Value;
use crate::leak_guard::{redact, Context};
use crate::tasks::policy::redact_report;
use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js::{head, len, one_space, pattern, trim};
use std::path::Path;
use std::sync::LazyLock;

/// The most run rows kept.
pub const RUNS_CAP: usize = 2000;
/// The most decision-log rows kept.
pub const LOG_CAP: usize = 1000;
/// The longest failure reason kept, in UTF-16 units.
const WHY_MAX: usize = 160;
/// The statuses that end a run and get a row.
pub const DISPATCH_RUN_ENDS: [&str; 5] = ["done", "partial", "failed", "declined", "deferred-quota"];

/// Replaces every match of `re`; `keep` puts the first group back in front.
fn replace(re: &RegexMatcher, text: &str, with: &str, keep: bool) -> String {
    let (mut out, mut end) = (String::new(), 0);
    let mut caps = re.new_captures().expect("captures");
    re.captures_iter(text.as_bytes(), &mut caps, |c| {
        let m = c.get(0).expect("a match");
        out.push_str(&text[end..m.start()]);
        if keep {
            if let Some(g) = c.get(1) {
                out.push_str(&text[g.start()..g.end()]);
            }
        }
        out.push_str(with);
        end = m.end();
        true
    })
    .expect("fixed regex search");
    out.push_str(&text[end..]);
    out
}

/// A failure reason as the store keeps it: one short line with keys, tokens, emails and absolute paths hidden.
///
/// `None` when there is no note, or when the leak guard could not check it (nothing unchecked is stored).
pub fn clean_fail_reason(note: Option<&str>, username: Option<&str>, home: Option<&str>) -> Option<String> {
    let note = note.filter(|n| !trim(n).is_empty())?;
    let (text, _) = redact(note, &Context::default()).ok()?;
    let (text, _) = redact_report(&text, username, home);
    static HIDDEN: LazyLock<[(RegexMatcher, &str, bool); 3]> = LazyLock::new(|| {
        [
            (pattern(r"[0-9A-Za-z_.+-]{1,254}@[0-9A-Za-z_-]+(\.[0-9A-Za-z_-]+)+", false), "<email>", false),
            (pattern(r#"{B}[a-z]:[\\/][^\s\x{FEFF}"'`<>]*"#, true), "<path>", false),
            (pattern(r#"(^|[\s\x{FEFF}("'`=])~?(?:/(?:home|Users|mnt|tmp|var|etc|opt|root|private|usr|srv|Volumes){B}|~[\\/])[^\s\x{FEFF}"'`<>]*"#, false), "<path>", true),
        ]
    });
    let text = HIDDEN.iter().fold(text, |text, (re, with, keep)| replace(re, &text, with, *keep));
    let text = one_space(&text);
    let text = trim(&text);
    Some(if len(text) > WHY_MAX { format!("{}…", head(text, WHY_MAX - 1)) } else { text.to_string() })
}

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn hit(re: &RegexMatcher, text: &str) -> bool {
    re.is_match(text.as_bytes()).unwrap_or(false)
}

static CLASS_WORDS: LazyLock<[(&str, RegexMatcher); 4]> = LazyLock::new(|| {
    [
        ("review", pattern(r"{B}(review|audit|scan|inspect)|סקיר|ביקורת|סריק", true)),
        ("test", pattern(r"{B}(tests?|testing|spec|coverage){B}|בדיק|טסט", true)),
        ("docs", pattern(r"{B}(docs?|documentation|readme|work[^\n\r\x{2028}\x{2029}]?list|research[^\n\r\x{2028}\x{2029}]?log|tsdoc|changelog){B}|תיעוד|מסמך", true)),
        ("fix", pattern(r"{B}(fix|bug|broken|crash|error|regression|fails?)|תיקון|תקן|באג|שגיא", true)),
    ]
});

static DOC_PATH: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"\Adocs/|\.md\z", true));

/// The class of a task, from its kind, title, goal and allowed paths.
pub fn task_class_of(t: &Value) -> &'static str {
    if str_of(t, "kind") == Some("research") {
        return "research";
    }
    for text in [str_of(t, "title").unwrap_or(""), str_of(t, "goal").unwrap_or("")] {
        if let Some((class, _)) = CLASS_WORDS.iter().find(|(_, re)| hit(re, text)) {
            return class;
        }
    }
    if let Some(Value::Arr(paths)) = t.get("allowedPaths") {
        if !paths.is_empty() && paths.iter().all(|p| p.as_str().is_some_and(|p| hit(&DOC_PATH, p))) {
            return "docs";
        }
    }
    "code"
}

/// The row for a task whose run just ended; `None` when its status is not a run's end or it never started.
pub fn run_row_of(t: &Value, now: f64, username: Option<&str>, home: Option<&str>) -> Option<Value> {
    let status = str_of(t, "status").filter(|s| DISPATCH_RUN_ENDS.contains(s))?;
    let started = t.get("startedAt").and_then(Value::as_f64)?;
    let at = t.get("endedAt").and_then(Value::as_f64).unwrap_or(now);
    let ok = status == "done";
    let why = if ok { None } else { clean_fail_reason(str_of(t, "note"), username, home) };
    let model = str_of(t, "modelUsed").or_else(|| str_of(t, "model")).unwrap_or("");
    let mut row: Vec<(String, Value)> = Vec::new();
    let mut put = |k: &str, v: Value| row.push((k.to_string(), v));
    put("at", Value::number(at));
    if let Some(id) = t.get("id") {
        put("id", id.clone());
    }
    if let Some(run_by) = t.get("runBy") {
        put("executor", run_by.clone());
    }
    put("model", Value::text(head(model, 80)));
    put("kind", t.get("kind").filter(|k| !matches!(k, Value::Null)).cloned().unwrap_or_else(|| Value::text("code")));
    put("cls", Value::text(task_class_of(t)));
    if let Some(risk) = t.get("risk") {
        put("risk", risk.clone());
    }
    if let Some(size) = str_of(t, "size").filter(|s| !s.is_empty()) {
        put("size", Value::text(size));
    }
    put("ok", Value::Bool(ok));
    put("status", Value::text(status));
    put("minutes", Value::number(((at - started) / 6_000.0 + 0.5).floor().max(0.0) / 10.0));
    if let Some(why) = why.filter(|w| !w.is_empty()) {
        put("why", Value::text(why));
    }
    if !ok {
        if let Some(failure @ Value::Obj(_)) = t.get("failure") {
            for key in ["side", "code"] {
                if let Some(v) = failure.get(key) {
                    put(key, v.clone());
                }
            }
        }
    }
    Some(Value::Obj(row))
}

/// A run row read back, checked (`None` for a damaged line).
pub fn parse_run_row(line: &str) -> Option<Value> {
    let r = Value::parse(line)?;
    let fine = r.get("at").and_then(Value::as_f64).is_some()
        && str_of(&r, "executor").is_some()
        && str_of(&r, "cls").is_some()
        && matches!(r.get("ok"), Some(Value::Bool(_)));
    fine.then_some(r)
}

/// A decision-log row read back, checked.
pub fn parse_log_row(line: &str) -> Option<Value> {
    let r = Value::parse(line)?;
    let fine = r.get("at").and_then(Value::as_f64).is_some()
        && str_of(&r, "id").is_some()
        && str_of(&r, "executor").is_some()
        && matches!(str_of(&r, "what"), Some("assign" | "order"));
    fine.then_some(r)
}

/// The file work of a capped JSONL file.
pub trait RunsIo {
    /// The file's text; `None` when it cannot be read.
    fn read(&mut self, file: &Path) -> Option<String>;
    /// Makes the folder and adds `line` at the end; false when it failed.
    fn append(&mut self, file: &Path, line: &str) -> bool;
    /// Writes a new file and renames it over `file`; false when it failed.
    fn replace(&mut self, file: &Path, text: &str) -> bool;
}

/// A capped JSONL file: appended one row at a time, rewritten once it holds a quarter more than the cap.
pub struct CappedJsonl {
    file: std::path::PathBuf,
    cap: usize,
    parse: fn(&str) -> Option<Value>,
    cache: Option<Vec<Value>>,
}

impl CappedJsonl {
    /// The run-results store (`DispatchRuns`).
    pub fn runs(file: impl Into<std::path::PathBuf>, cap: usize) -> Self {
        CappedJsonl { file: file.into(), cap, parse: parse_run_row, cache: None }
    }

    /// The decision log (`DispatchLog`).
    pub fn log(file: impl Into<std::path::PathBuf>, cap: usize) -> Self {
        CappedJsonl { file: file.into(), cap, parse: parse_log_row, cache: None }
    }

    fn last(rows: &[Value], n: usize) -> &[Value] {
        // `slice(-0)` is the whole array.
        if n == 0 { rows } else { &rows[rows.len().saturating_sub(n)..] }
    }

    fn load(&mut self, io: &mut impl RunsIo) -> &mut Vec<Value> {
        let (file, cap, parse) = (&self.file, self.cap, self.parse);
        self.cache.get_or_insert_with(|| {
            let text = io.read(file).unwrap_or_default();
            let rows: Vec<Value> = text.split('\n').filter(|l| !trim(l).is_empty()).filter_map(parse).collect();
            Self::last(&rows, cap).to_vec()
        })
    }

    /// Adds one row; a failed write leaves the rows as they were.
    pub fn append(&mut self, row: Value, io: &mut impl RunsIo) {
        self.load(io);
        if !io.append(&self.file, &format!("{}\n", row.write())) {
            return;
        }
        let rows = self.cache.as_mut().expect("loaded");
        rows.push(row);
        if rows.len() as f64 > self.cap as f64 * 1.25 {
            let keep = Self::last(rows, self.cap).to_vec();
            let text = keep.iter().map(Value::write).collect::<Vec<_>>().join("\n") + "\n";
            if io.replace(&self.file, &text) {
                self.cache = Some(keep);
            }
        }
    }

    /// Every row kept (at most the cap), oldest first.
    pub fn rows(&mut self, io: &mut impl RunsIo) -> Vec<Value> {
        let cap = self.cap;
        Self::last(self.load(io), cap).to_vec()
    }

    /// The newest rows, newest first (`limit`: 1 to [`LOG_CAP`]; `None` or not finite: 100).
    pub fn newest(&mut self, limit: Option<f64>, io: &mut impl RunsIo) -> Vec<Value> {
        let n = limit.filter(|l| l.is_finite()).unwrap_or(100.0).floor().clamp(1.0, LOG_CAP as f64) as usize;
        let mut rows = self.rows(io);
        rows.drain(..rows.len().saturating_sub(n));
        rows.reverse();
        rows
    }
}

struct Stat {
    executor: String,
    model: String,
    cls: String,
    runs: u32,
    ok: u32,
    total: f64,
    last: Option<(f64, Option<String>)>,
}

/// One summary per (executor, model, class), sorted by executor, class, then model.
pub fn summarize_runs(rows: &[Value]) -> Vec<Value> {
    let mut stats: Vec<Stat> = Vec::new();
    for r in rows {
        let text = |k: &str| str_of(r, k).unwrap_or("").to_string();
        let (executor, model, cls) = (text("executor"), text("model"), text("cls"));
        let at = stats.iter().position(|s| s.executor == executor && s.model == model && s.cls == cls).unwrap_or_else(|| {
            stats.push(Stat { executor, model, cls, runs: 0, ok: 0, total: 0.0, last: None });
            stats.len() - 1
        });
        let s = &mut stats[at];
        let ok = r.get("ok") == Some(&Value::Bool(true));
        if str_of(r, "status") != Some("deferred-quota") {
            s.runs += 1;
            s.total += r.get("minutes").and_then(Value::as_f64).unwrap_or(f64::NAN);
            s.ok += u32::from(ok);
        }
        let ended = r.get("at").and_then(Value::as_f64).unwrap_or(f64::NAN);
        if !ok && s.last.as_ref().is_none_or(|(last, _)| ended >= *last) {
            s.last = Some((ended, str_of(r, "why").filter(|w| !w.is_empty()).map(str::to_string)));
        }
    }
    stats.sort_by(|a, b| name_order(&a.executor, &b.executor).then_with(|| name_order(&a.cls, &b.cls)).then_with(|| name_order(&a.model, &b.model)));
    stats
        .into_iter()
        .map(|s| {
            let mean = if s.runs == 0 { 0.0 } else { ((s.total / f64::from(s.runs)) * 10.0 + 0.5).floor() / 10.0 };
            let mut v = vec![
                ("executor".to_string(), Value::text(s.executor)),
                ("model".to_string(), Value::text(s.model)),
                ("cls".to_string(), Value::text(s.cls)),
                ("runs".to_string(), Value::number(f64::from(s.runs))),
                ("ok".to_string(), Value::number(f64::from(s.ok))),
                ("meanMinutes".to_string(), Value::number(mean)),
            ];
            if let Some((at, why)) = s.last {
                v.push(("lastFailAt".to_string(), Value::number(at)));
                if let Some(why) = why {
                    v.push(("lastFailWhy".to_string(), Value::text(why)));
                }
            }
            Value::Obj(v)
        })
        .collect()
}
