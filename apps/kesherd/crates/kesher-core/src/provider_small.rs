//! Three small readers of the providers' part, with no network or program of their own: the measured Claude quota cost
//! (`claude-quota-cost.ts` on `shared/quota-cost.ts`), the "running now" status file (`claude-status.ts` on
//! `shared/claude-status.ts`) and OpenRouter's free count (`openrouter-free.ts`). The caller runs git and sends the
//! request. Nothing calls it yet (KS3.3).

use std::path::PathBuf;

use crate::config_keep::parse_as_javascript;
use crate::json::Value;
use kesher_base::js;

const HOUR: f64 = 3_600_000.0;
const MAX_GAP_MS: f64 = 2.0 * HOUR;
const SAME_RESET_MS: f64 = 5.0 * 60_000.0;
const KEEP_SAMPLES: usize = 3000;
const MIN_AGENT_HOURS: f64 = 1.0;
const MIN_FIVE_HOUR_PCT: f64 = 5.0;
const MIN_WEEK_PCT: f64 = 2.0;

/// The branch and path of the status file.
pub const CLAUDE_STATUS_REF: &str = "origin/claude-status";
/// The status file's path on that branch.
pub const CLAUDE_STATUS_FILE: &str = "claude/agents.json";
const STATUS_MAX: usize = 30;

/// The most time the free-count request may take.
pub const FREE_USAGE_TIMEOUT_MS: u64 = 5000;
/// OpenRouter's API root.
pub const OPENROUTER_BASE: &str = "https://openrouter.ai/api/v1";

fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::Num(n)) => n.parse::<f64>().is_ok_and(|x| x != 0.0),
        Some(Value::Str(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

fn items<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

// ---------------------------------------------------------------------------------------------------------------------
// The quota cost

/// The readings (kept as the objects they came as) and the runs, each `(startedAt, endedAt)` object.
struct History {
    samples: Vec<Value>,
    runs: Vec<Value>,
}

fn load(file: &std::path::Path) -> History {
    let json = std::fs::read(file).ok().and_then(|b| parse_as_javascript(&String::from_utf8_lossy(&b)));
    let kept = |key: &str, keys: &[&str]| -> Vec<Value> {
        let all = json.as_ref().map_or(&[][..], |j| items(j, key));
        all.iter().filter(|v| keys.iter().all(|k| number(v, k).is_some())).cloned().collect()
    };
    History { samples: kept("samples", &["at"]), runs: kept("runs", &["startedAt", "endedAt"]) }
}

fn run_value((start, end): (f64, f64)) -> Value {
    object(vec![("startedAt", Value::number(start)), ("endedAt", Value::number(end))])
}

fn run_of(v: &Value) -> (f64, f64) {
    (number(v, "startedAt").unwrap_or(f64::NAN), number(v, "endedAt").unwrap_or(f64::NAN))
}

/// The Claude runs in the task records: finished attempts, and the running ones up to `now`.
fn claude_runs_of(tasks: &[Value], now: f64) -> Vec<(f64, f64)> {
    let mut out = Vec::new();
    for t in tasks {
        for c in items(t, "codingRuns") {
            if let (Some("claude"), Some(at), Some(ms)) = (c.get("agent").and_then(Value::as_str), number(c, "at"), number(c, "ms")) {
                if ms > 0.0 {
                    out.push((at - ms, at));
                }
            }
        }
        let by_claude = matches!(t.get("runBy").and_then(Value::as_str), Some("claude" | "opus"));
        if let Some(start) = number(t, "startedAt").filter(|s| by_claude && *s != 0.0) {
            let running = t.get("status").and_then(Value::as_str) == Some("running");
            let end = if running { Some(now) } else { number(t, "endedAt") };
            if let Some(end) = end.filter(|e| *e != 0.0 && *e > start) {
                out.push((start, end));
            }
        }
    }
    out
}

/// Runs of the same start are one run (the longest end), in the order of their starts.
fn merge_runs(runs: impl Iterator<Item = (f64, f64)>) -> Vec<(f64, f64)> {
    let mut merged: Vec<(f64, f64)> = Vec::new();
    for (start, end) in runs {
        match merged.iter_mut().find(|r| r.0 == start) {
            Some(r) => r.1 = end.max(r.1),
            None => merged.push((start, end.max(0.0))),
        }
    }
    merged.sort_by(|a, b| a.0.total_cmp(&b.0));
    merged
}

/// Adds a new reading and the runs seen now; true when the history differs.
fn add_sample(h: &mut History, quota: Option<&Value>, runs: Vec<(f64, f64)>) -> bool {
    let at = |q: &Value| number(q, "at").unwrap_or(f64::NAN);
    let quota = quota.filter(|q| truthy(Some(q)));
    let fresh = quota.filter(|q| h.samples.last().is_none_or(|last| at(q) > at(last)));
    if let Some(q) = fresh {
        h.samples.push(q.clone());
        let over = h.samples.len().saturating_sub(KEEP_SAMPLES);
        h.samples.drain(..over);
    }
    // Runs that ended before the first reading can never be compared.
    let kept: Vec<Value> = match h.samples.first() {
        None => Vec::new(),
        Some(first) => {
            let first = at(first);
            merge_runs(h.runs.iter().map(run_of).chain(runs)).into_iter().filter(|r| r.1 > first).map(run_value).collect()
        }
    };
    let changed = fresh.is_some() || Value::Arr(kept.clone()).write() != Value::Arr(h.runs.clone()).write();
    h.runs = kept;
    changed
}

fn measure(h: &History, key: &str, need: f64) -> Value {
    let (mut agent_ms, mut pct) = (0.0, 0.0);
    let mut prev: Option<(f64, f64, f64)> = None;
    for q in &h.samples {
        let Some(w) = q.get(key).filter(|w| truthy(Some(w))) else { continue };
        let field = |k: &str| number(w, k).unwrap_or(f64::NAN);
        let now = (number(q, "at").unwrap_or(f64::NAN), field("resetsAt"), field("usedPercentage"));
        let Some(a) = prev.replace(now) else { continue };
        let (at, resets, used) = now;
        // Across a reset (or a gap) the two percents say nothing about each other.
        if at <= a.0 || at - a.0 > MAX_GAP_MS || (resets - a.1).abs() > SAME_RESET_MS || a.1 <= at || used < a.2 {
            continue;
        }
        let ms = h.runs.iter().map(run_of).fold(0.0, |sum, r| sum + (at.min(r.1) - a.0.max(r.0)).max(0.0));
        // With no agent running, the rise is someone else's use.
        if ms <= 0.0 {
            continue;
        }
        agent_ms += ms;
        pct += used - a.2;
    }
    let hours = agent_ms / HOUR;
    let mut out = Vec::new();
    if hours >= MIN_AGENT_HOURS && pct >= need {
        out.push(("pctPerAgentHour", Value::number(pct / hours)));
    }
    out.extend([("agentHours", Value::number(hours)), ("pct", Value::number(pct)), ("needPct", Value::number(need))]);
    object(out)
}

/// Records the readings and the task records' Claude runs in a file, and gives the measurement so far
/// (`quotaCostRecorder`).
pub struct QuotaCostRecorder {
    file: PathBuf,
    history: Option<History>,
}

impl QuotaCostRecorder {
    /// Over a history file, read at the first record.
    pub fn new(file: PathBuf) -> Self {
        QuotaCostRecorder { file, history: None }
    }

    /// One reading (`ClaudeQuota`, or none) and the inbox's task records; the answer is `ClaudeCostMeasure`.
    pub fn record(&mut self, quota: Option<&Value>, tasks: &[Value], now: f64) -> Value {
        let file = &self.file;
        let history = self.history.get_or_insert_with(|| load(file));
        if add_sample(history, quota, claude_runs_of(tasks, now)) {
            let text = object(vec![("samples", Value::Arr(history.samples.clone())), ("runs", Value::Arr(history.runs.clone()))]);
            // Not saved now: the next change tries again, and the measurement still works in memory.
            let _ = save(file, &text.write());
        }
        object(vec![("fiveHour", measure(history, "fiveHour", MIN_FIVE_HOUR_PCT)), ("week", measure(history, "sevenDay", MIN_WEEK_PCT))])
    }
}

fn save(file: &std::path::Path, text: &str) -> std::io::Result<()> {
    if let Some(folder) = file.parent() {
        std::fs::create_dir_all(folder)?;
    }
    let mut tmp = file.as_os_str().to_owned();
    tmp.push(".tmp");
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, file)
}

// ---------------------------------------------------------------------------------------------------------------------
// The status file

fn one_line(v: Option<&Value>, max: usize) -> String {
    let text = v.and_then(Value::as_str).unwrap_or("");
    js::head(js::trim(&js::one_space(text)), max).to_string()
}

fn time(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64).filter(|x| x.is_finite() && *x > 0.0).map(f64::floor)
}

fn good_id(id: &str) -> bool {
    (1..=40).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// The checked file (`parseClaudeStatus`): `{updatedAt, agents}`, or `None` when it is not usable.
pub fn parse_claude_status(text: &str) -> Option<Value> {
    let raw = parse_as_javascript(text)?;
    let Some(Value::Arr(all)) = raw.get("agents") else { return None };
    let mut agents = Vec::new();
    for a in all.iter().take(STATUS_MAX) {
        let id = a.get("id").and_then(Value::as_str).filter(|id| good_id(id));
        let state = a.get("state").and_then(Value::as_str).filter(|s| ["running", "done", "failed"].contains(s));
        let started = time(a.get("startedAt")).filter(|s| *s != 0.0);
        let (Some(id), Some(state), Some(started)) = (id, state, started) else { continue };
        let title = one_line(a.get("title"), 120);
        let mut agent = vec![
            ("id", Value::text(id)),
            ("title", Value::text(if title.is_empty() { id.to_string() } else { title })),
            ("model", Value::text(one_line(a.get("model"), 40))),
            ("startedAt", Value::number(started)),
            ("state", Value::text(state)),
        ];
        if let Some(updated) = time(a.get("updatedAt")).filter(|u| *u != 0.0) {
            agent.push(("updatedAt", Value::number(updated)));
        }
        let note = one_line(a.get("lastNote"), 200);
        if !note.is_empty() {
            agent.push(("lastNote", Value::text(note)));
        }
        agents.push(object(agent));
    }
    Some(object(vec![("updatedAt", Value::number(time(raw.get("updatedAt")).unwrap_or(0.0))), ("agents", Value::Arr(agents))]))
}

/// Runs git in the project; `None` when it fails.
pub type Git<'a> = dyn FnMut(&[&str]) -> Option<String> + 'a;

/// Reads and caches the status file for one project (`ClaudeStatusReader`).
#[derive(Default)]
pub struct ClaudeStatusReader {
    cache: Option<(String, Value)>,
}

impl ClaudeStatusReader {
    /// `{agents, updatedAt}`. `git` runs git in the project (`None` when it fails), and is `None` with no project.
    pub fn read(&mut self, git: Option<&mut Git<'_>>) -> Value {
        let empty = object(vec![("agents", Value::Arr(Vec::new())), ("updatedAt", Value::number(0.0))]);
        let Some(git) = git else { return empty };
        let at = format!("{CLAUDE_STATUS_REF}:{CLAUDE_STATUS_FILE}");
        let Some(out) = git(&["rev-parse", "--verify", "--quiet", &at]) else { return empty };
        let sha = js::trim(&out);
        if !(7..=64).contains(&sha.len()) || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
            return empty;
        }
        if let Some((known, value)) = &self.cache {
            if known == sha {
                return value.clone();
            }
        }
        let Some(text) = git(&["show", &at]) else { return empty };
        let value = match parse_claude_status(&text) {
            Some(file) => {
                let member = |k: &str| file.get(k).cloned().unwrap_or(Value::Null);
                object(vec![("agents", member("agents")), ("updatedAt", member("updatedAt"))])
            }
            None => empty,
        };
        self.cache = Some((sha.to_string(), value.clone()));
        value
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// OpenRouter's free tier

/// The first UTC midnight after `now` (ms).
pub fn next_utc_midnight(now: f64) -> f64 {
    const DAY: f64 = 86_400_000.0;
    (now.trunc() / DAY).floor() * DAY + DAY
}

/// Today's free-model request count: `{used, limit, remaining}`. `get` sends one GET with the given `authorization`
/// header within [`FREE_USAGE_TIMEOUT_MS`] and answers the status and body; it must not send the header to another host.
pub fn fetch_free_usage(api_key: &str, base_url: &str, get: impl FnOnce(&str, &str) -> Option<(u16, String)>) -> Option<Value> {
    let (status, body) = get(&format!("{base_url}/key"), &format!("Bearer {api_key}"))?;
    if !(200..300).contains(&status) {
        return None;
    }
    let json = Value::parse(&body)?;
    let found = json.get("data").and_then(|d| d.get("free_model_daily_requests")).filter(|f| **f != Value::Null);
    let f = found.or_else(|| json.get("free_model_daily_requests"))?;
    let finite = |key: &str| number(f, key).filter(|x| x.is_finite());
    let used = finite("used")?.max(0.0);
    let limit = finite("limit")?.max(0.0);
    let remaining = finite("remaining").map_or((limit - used).max(0.0), |r| r.max(0.0));
    Some(object(vec![("used", Value::number(used)), ("limit", Value::number(limit)), ("remaining", Value::number(remaining))]))
}
