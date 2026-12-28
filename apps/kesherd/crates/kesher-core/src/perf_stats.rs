//! Cheap load signals for main.log (SH3.2): the TypeScript's `perf-monitor.ts` (loop lag and slow requests) and
//! `spawn-stats.ts` (which programs were started). The timers, the delay histogram and the wrapping of Node's spawn
//! functions stay in the app. Library only: nothing calls it yet.

use std::sync::OnceLock;

use grep_regex::RegexMatcher;
use kesher_base::js;
use kesher_base::json::Value;

/// The loop delay worth a line (ms).
pub const LOOP_LAG_MS: f64 = 200.0;
/// A request slower than this gets a line (ms).
pub const SLOW_ROUTE_MS: f64 = 1000.0;
/// A lag this long also goes into the faults list.
pub const LAG_FAULT_MS: f64 = 1000.0;
/// The faults list gets at most one loop-lag entry in this time (ms).
pub const LAG_FAULT_EVERY_MS: f64 = 5.0 * 60_000.0;
/// A git run this long or longer gets its own line (ms).
pub const SLOW_GIT_MS: f64 = 300.0;
/// The most slow-git lines in a minute.
pub const SLOW_GIT_LINES_PER_MIN: u32 = 20;

/// `Math.round`: halves go up.
fn round(x: f64) -> f64 {
    let low = x.floor();
    if x - low >= 0.5 {
        low + 1.0
    } else {
        low
    }
}

/// A rounded number as JavaScript puts it into a text.
fn shown(x: f64) -> String {
    match round(x) {
        x if x.is_nan() => "NaN".into(),
        f64::INFINITY => "Infinity".into(),
        f64::NEG_INFINITY => "-Infinity".into(),
        x => Value::number(x).write(),
    }
}

/// What the loop-lag watch saw lately: numbers only.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct LoopLag {
    /// The worst delay in the last window (ms).
    pub last_max_ms: f64,
    /// The worst delay since the start (ms).
    pub peak_ms: f64,
    /// When the last window over the threshold ended (epoch ms), or 0.
    pub last_over_at: f64,
    /// How many windows passed the threshold.
    pub over_count: u64,
}

impl LoopLag {
    /// Records one window; says whether it passed `limit_ms`.
    pub fn note(&mut self, max_ms: f64, at: f64, limit_ms: f64) -> bool {
        self.last_max_ms = round(max_ms);
        self.peak_ms = if self.last_max_ms.is_nan() { f64::NAN } else { self.peak_ms.max(self.last_max_ms) };
        // Not `<=`: a delay that is not a number is not over.
        let over = max_ms > limit_ms;
        if over {
            self.last_over_at = at;
            self.over_count += 1;
        }
        over
    }
}

/// The loop-lag line for one window, or `None` when the loop kept up.
pub fn loop_lag_line(max_ms: f64, p99_ms: f64, limit_ms: f64) -> Option<String> {
    (max_ms > limit_ms).then(|| format!("[perf] loop-lag ms={} p99={}", shown(max_ms), shown(p99_ms)))
}

/// The slow-route line for one request, or `None` when it was quick or is a live stream. `route` is the route's
/// pattern, or the path without its query.
pub fn slow_route_line(method: &str, route: &str, ms: f64, status: u16, limit_ms: f64) -> Option<String> {
    static STREAM: OnceLock<RegexMatcher> = OnceLock::new();
    // Event streams and long polls stay open by design.
    let stream = STREAM.get_or_init(|| js::pattern("/(events|stream|live|sse){B}", false));
    (ms > limit_ms && !js::found(stream, route)).then(|| format!("[perf] slow route={method} {} ms={} status={status}", js::head(route, 120), shown(ms)))
}

/// The first word of a command line: a quoted path, or the text up to the first space.
fn first_word(line: &str) -> &str {
    if let Some(end) = line.strip_prefix('"').and_then(|rest| rest.find('"')) {
        return &line[..end + 2];
    }
    line.split(js::js_space).next().unwrap_or_default()
}

/// The kind of a program start: `git:<command>`, `powershell`, or the program's own name. With no `args`, `command` is
/// a whole command line.
pub fn spawn_category(command: &str, args: &[&str]) -> String {
    let line = js::trim(command);
    // With an argument list the command is the program alone (its path may hold spaces).
    let first = if args.is_empty() { first_word(line) } else { line };
    let first = first.strip_prefix('"').unwrap_or(first);
    let first = first.strip_suffix('"').unwrap_or(first);
    let name = first.rsplit(['\\', '/']).next().unwrap_or_default().to_lowercase();
    let prog = [".exe", ".cmd", ".bat"].iter().find_map(|end| name.strip_suffix(end)).unwrap_or(&name);
    match prog {
        "powershell" | "pwsh" => return "powershell".into(),
        "git" => {}
        "" => return "other".into(),
        other => return other.into(),
    }
    let rest: Vec<&str> = if args.is_empty() {
        // As `split(/\s+/)`: one empty word when nothing follows.
        let after = js::trim(&line[first_word(line).len()..]);
        if after.is_empty() {
            vec![""]
        } else {
            after.split(js::js_space).filter(|w| !w.is_empty()).collect()
        }
    } else {
        args.to_vec()
    };
    // Git's own options (`-c name=value`, `-C dir`) come before the command.
    let mut words = rest.iter();
    while let Some(word) = words.next() {
        if *word == "-c" || *word == "-C" {
            words.next();
        } else if !word.starts_with('-') {
            return format!("git:{word}");
        }
    }
    "git".into()
}

fn is_git(category: &str) -> bool {
    category == "git" || category.starts_with("git:")
}

/// Whether a program of this kind starts at below-normal priority: git and the background programs.
pub fn low_priority_category(category: &str) -> bool {
    is_git(category) || ["agy", "opencode", "claude", "gemini", "pnpm", "npm", "yarn", "powershell"].contains(&category)
}

/// The line for one slow git run; `sync` when it blocked the server's thread.
pub fn slow_git_line(category: &str, ms: f64, sync: bool) -> Option<String> {
    if ms < SLOW_GIT_MS || !is_git(category) {
        return None;
    }
    let op = category.get(4..).filter(|op| !op.is_empty()).unwrap_or("git");
    Some(format!("[perf] git op={op} ms={}{}", shown(ms), if sync { " sync=1" } else { "" }))
}

/// Counts by category over one minute, in the order first seen.
#[derive(Debug, Default)]
pub struct SpawnStats {
    counts: Vec<(String, u64)>,
}

impl SpawnStats {
    /// Counts one program start.
    pub fn note(&mut self, category: &str) {
        match self.counts.iter_mut().find(|c| c.0 == category) {
            Some(count) => count.1 += 1,
            None => self.counts.push((category.to_string(), 1)),
        }
    }

    /// The line for the minute that ended with its `top` biggest categories (usually 8), and a fresh count; `None`
    /// when nothing started.
    pub fn flush(&mut self, top: usize) -> Option<String> {
        let mut rows = std::mem::take(&mut self.counts);
        rows.sort_by_key(|r| std::cmp::Reverse(r.1));
        let total: u64 = rows.iter().map(|r| r.1).sum();
        let shown: Vec<String> = rows.iter().take(top).map(|(k, v)| format!("{k}={v}")).collect();
        rows.first().map(|first| format!("[perf] spawns/min={total} top={} {}", first.0, shown.join(" ")))
    }
}
