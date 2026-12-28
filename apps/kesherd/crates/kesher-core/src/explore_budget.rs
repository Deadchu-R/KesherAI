//! "Plan, then edit early" for self-work's board items: `core/explore-budget.ts`. Library only: nothing calls it.

use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;

use kesher_base::js;

/// Read/search steps an item may take before its first write.
pub const EXPLORE_STEPS: u32 = 12;

/// The tools that only look around the code.
pub const EXPLORE_TOOLS: [&str; 6] = ["read_file", "search", "list_files", "code_map", "find_symbol", "find_assets"];

/// What a read/search answers once the item's exploration budget is used.
pub const EXPLORE_NOTE: &str = "Exploration budget used: write the change now (or say BLOCKED: <why>).";

/// The heading the current item's plan sits under in .kesher-self/plan.md.
pub const ITEM_PLAN_HEADING: &str = "## Current item plan";

/// One tool call as the gate sees it.
pub struct GateCall<'a> {
    pub name: &'a str,
    /// The tool's risk class (`read`, `write`, `exec`, `safe`).
    pub risk: &'a str,
    /// The file path the call names, if any.
    pub path: Option<&'a str>,
}

/// Counts one item's exploration steps and refuses reads past the budget until the first write.
pub struct ExploreBudget {
    limit: u32,
    free: fn(&str) -> bool,
    reads: u32,
    wrote: bool,
}

impl Default for ExploreBudget {
    fn default() -> Self {
        Self::new(EXPLORE_STEPS, is_run_note)
    }
}

impl ExploreBudget {
    /// `free`: paths whose reads are not counted and whose writes do not count as a change.
    pub fn new(limit: u32, free: fn(&str) -> bool) -> Self {
        Self { limit, free, reads: 0, wrote: false }
    }

    /// A new item: the count starts again.
    pub fn reset(&mut self) {
        self.reads = 0;
        self.wrote = false;
    }

    /// Read/search steps taken in this item so far.
    pub fn used(&self) -> u32 {
        self.reads
    }

    /// Looks at a call before it runs: [`EXPLORE_NOTE`] when it is refused, else the call is counted and runs.
    pub fn gate(&mut self, call: &GateCall) -> Option<&'static str> {
        let free = call.path.is_some_and(self.free);
        if call.risk == "write" {
            self.wrote |= !free;
            return None;
        }
        if self.wrote || free || !EXPLORE_TOOLS.contains(&call.name) {
            return None;
        }
        if self.reads >= self.limit {
            return Some(EXPLORE_NOTE);
        }
        self.reads += 1;
        None
    }
}

/// `isRunNote`: one of the run's own notes (`.kesher-self/…`).
pub fn is_run_note(path: &str) -> bool {
    let parts: Vec<&str> = path.split(['\\', '/']).collect();
    parts.contains(&".kesher-self")
}

/// What a match leaves of the text after it, when the pattern matches at the start.
fn after<'a>(matcher: &RegexMatcher, text: &'a str) -> Option<&'a str> {
    matcher.find(text.as_bytes()).ok().flatten().map(|m| &text[m.end()..])
}

/// `planFrom`: the plan's lines after a `PLAN:` heading, up to 6, when at least one of them names a file.
pub fn plan_from(text: &str) -> Option<Vec<String>> {
    static HEADING: OnceLock<RegexMatcher> = OnceLock::new();
    static END: OnceLock<RegexMatcher> = OnceLock::new();
    static BULLET: OnceLock<RegexMatcher> = OnceLock::new();
    static FILE: OnceLock<RegexMatcher> = OnceLock::new();
    // `\b` of a pattern without the `u` flag: ASCII, as `{B}`.
    let heading = HEADING.get_or_init(|| {
        js::pattern(r"^[\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}#*_>]*(?i-u:PLAN){B}[*_]*{S}*:?[*_]*{S}*", false)
    });
    let end = END.get_or_init(|| js::pattern(r"^(?i-u:ITEM DONE|ALL DONE|BLOCKED){B}", false));
    let bullet = BULLET.get_or_init(|| js::pattern(r"^(?:[-*+]|[0-9]+[.)]){S}+", false));
    let file = FILE.get_or_init(|| js::pattern(r"(?i-u:[A-Za-z0-9_-]+\.[a-z0-9]{1,6}{B}|[A-Za-z0-9_]/[A-Za-z0-9_])", false));
    let mut lines = text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l));
    let same = lines.by_ref().find_map(|l| after(heading, l))?;
    let mut out = Vec::new();
    if !js::trim(same).is_empty() {
        out.push(js::trim(same).to_string());
    }
    for line in lines {
        let t = js::trim(line);
        if t.is_empty() {
            if out.is_empty() {
                continue;
            }
            break;
        }
        if js::found(end, t.trim_start_matches(['*', '_', '`'])) {
            break;
        }
        out.push(after(bullet, t).unwrap_or(t).to_string());
        if out.len() >= 6 {
            break;
        }
    }
    (!out.is_empty() && out.iter().any(|l| js::found(file, l))).then_some(out)
}

/// `withItemPlan`: plan.md with the current item's plan in place of the last one.
pub fn with_item_plan(plan: &str, item: &str, lines: &[String]) -> String {
    let mut section = vec![ITEM_PLAN_HEADING.to_string()];
    if !item.is_empty() {
        section.push(format!("Item: {}", js::head(item, 200)));
    }
    section.extend(lines.iter().map(|l| format!("- {l}")));
    let section = section.join("\n");
    let Some(start) = plan.find(ITEM_PLAN_HEADING) else {
        let gap = if js::trim(plan).is_empty() { "" } else { "\n\n" };
        return format!("{}{gap}{section}\n", plan.trim_end_matches(js::js_space));
    };
    let tail = &plan[start + ITEM_PLAN_HEADING.len()..];
    let rest = tail.find("\n## ").map_or("", |at| &tail[at + 1..]);
    let rest = if rest.is_empty() { String::new() } else { format!("\n{rest}") };
    format!("{}{section}\n{rest}", &plan[..start])
}
