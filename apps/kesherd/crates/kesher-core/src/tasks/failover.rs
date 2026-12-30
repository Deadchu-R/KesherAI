//! The choice of the next executor (K105): the quota failover's order and safety rules, and who gets a handed-on
//! task. As packages/shared/src/quota-failover.ts and `pickHandoff` of task-handoff.ts: change them together.
//! `tests/task_handoff.rs` replays what the TypeScript writes.

use crate::json::Value;
use super::outcome::{stopped_executors, stops_in_row, ChainStep};

/// A task is handed on at most this many times.
pub const HANDOFF_MAX: usize = 4;
/// After this many different executors ended a task unfinished it goes to the lead chat.
pub const HANDOFF_EXECUTORS: usize = 2;
/// How many of a provider's last counted runs must all have failed for it to count as failing.
pub const FAILING_RUNS: usize = 3;
/// The most times a task moves without having started anywhere in between.
pub const MAX_QUOTA_MOVES: u32 = 3;
/// Default hours an Antigravity task waits for the Run tap before it moves.
pub const STALE_RUN_DEFAULT_HOURS: f64 = 12.0;
/// The note of a waiting task when only Antigravity is left.
pub const NO_AUTO_ANTIGRAVITY: &str = "Waits: nothing moves to Antigravity by itself; it goes to another executor when one has room, or ask the lead chat.";

/// Who may take code tasks, in the default order.
pub const CODE_TARGETS: [&str; 5] = ["ghostcli", "opencode", "gemini-code", "antigravity", "local"];
/// Who may take research tasks, in the default order.
pub const RESEARCH_TARGETS: [&str; 3] = ["gemini", "ghostcli", "antigravity"];

/// The task as the decision sees it.
#[derive(Debug, Clone, Default)]
pub struct Task {
    /// `code`, `research` or `design`.
    pub kind: Option<String>,
    /// `S`, `M` or `L`.
    pub size: String,
    /// `low`, `medium` or `high`.
    pub risk: String,
    /// The task's status.
    pub status: String,
    /// What the task asked for.
    pub executor: String,
    /// Where it is now.
    pub run_by: String,
    /// It may go to a relay.
    pub relay_ok: bool,
    /// It may go to a service that may train.
    pub train_ok: bool,
    /// It touches security.
    pub sensitive: bool,
    /// "Only this executor".
    pub only_this: bool,
    /// Moves since it last started.
    pub moves: u32,
    /// Executors it left (`from` and the earlier `via`).
    pub left: Vec<String>,
}

/// What one executor can do right now.
#[derive(Debug, Clone, Default)]
pub struct Room {
    /// It can take a task now.
    pub open: bool,
    /// When it is expected back (ms).
    pub until: Option<f64>,
    /// It starts only on the user's Run tap.
    pub needs_tap: bool,
    /// A flat-rate relay.
    pub relay: bool,
    /// A service that may train on prompts.
    pub training: bool,
    /// The largest task it takes (`S` or `M`).
    pub max_size: Option<String>,
    /// Using it would cost extra money.
    pub extra_cost: bool,
    /// How much of today's allowance is left, 0 to 1.
    pub left: Option<f64>,
    /// Its recent runs keep failing.
    pub failing: bool,
}

/// The kind's executors in their default order.
fn targets(kind: &str) -> &'static [&'static str] {
    if kind == "research" { &RESEARCH_TARGETS } else { &CODE_TARGETS }
}

/// A saved order, cleaned: only the kind's executors, each once, the missing ones at the end.
pub fn clean_order(kind: &str, saved: &[String]) -> Vec<&'static str> {
    let allowed = targets(kind);
    let mut out: Vec<&'static str> = Vec::new();
    let given = saved.iter().filter_map(|x| allowed.iter().find(|a| **a == x.as_str()));
    for x in given.chain(allowed) {
        if !out.contains(x) {
            out.push(x);
        }
    }
    out
}

/// The model the user set for a task (`pinnedModel`): while it is set nothing switches it. `@effort` alone is Codex's
/// effort, not a model.
pub fn pinned_model(t: &Value) -> Option<&str> {
    t.get("model").and_then(Value::as_str).filter(|m| !m.is_empty() && !m.starts_with('@') && *m != "ghostcli/*")
}

/// Why a task with a set model stopped or waits, in Hebrew and English (`pinnedReason`).
pub fn pinned_reason(model: &str, he: &str, en: &str) -> String {
    format!("המודל {model} נקבע ידנית למשימה, ולכן היא לא עוברת למודל אחר: {he}. / The model {model} was set by hand for this task, so it is not switched: {en}.")
}

/// Whether Claude Code's `--model` takes this name (`isClaudeModelId`).
pub fn is_claude_model_id(m: &str) -> bool {
    let low = m.to_ascii_lowercase();
    matches!(low.as_str(), "opus" | "sonnet" | "haiku") || low.strip_prefix("claude-").is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c)))
}

/// Whether an automatic move may never target this executor.
pub fn no_auto_move_to(to: &str) -> bool {
    to == "antigravity"
}

/// Why a task may not go to an executor, or `None` when it may.
pub fn block(t: &Task, to: &str, room: Option<&Room>) -> Option<String> {
    let kind = if t.kind.as_deref() == Some("research") { "research" } else { "code" };
    if !targets(kind).contains(&to) {
        return Some(format!("{to} does not take {kind} tasks"));
    }
    let Some(room) = room else { return Some(format!("{to} is not set up")) };
    let max = room.max_size.as_deref().filter(|m| !m.is_empty());
    Some(if room.extra_cost {
        format!("{to} would cost extra money")
    } else if t.sensitive && to != "antigravity" {
        "a security-sensitive task goes only to Antigravity".into()
    } else if room.relay && !t.relay_ok {
        "not safe for a relay".into()
    } else if room.training && !t.train_ok {
        "not safe for a service that may train".into()
    } else if max.is_some_and(|m| t.size == "L" || (m == "S" && t.size != "S")) {
        format!("{to} takes only {} tasks", if max == Some("S") { "small" } else { "small and medium" })
    } else if to == "local" && (t.size != "S" || t.risk != "low") {
        "the local model takes only small low-risk tasks".into()
    } else if to == "gemini-code" && t.risk != "low" {
        "Gemini code takes only low-risk tasks".into()
    } else if to == "opencode" && t.size == "L" {
        "L tasks stay off OpenCode Go".into()
    } else if !room.open {
        format!("{to} has no quota now")
    } else if room.failing {
        format!("{to} keeps failing")
    } else {
        return None;
    })
}

/// One run of a provider's log.
#[derive(Debug, Clone)]
pub struct Run {
    /// When (ms).
    pub at: f64,
    /// How it ended.
    pub status: String,
    /// Why it was stopped, if it was.
    pub why: Option<String>,
}

/// Whether a provider's last counted runs of the past day all failed.
pub fn keeps_failing(runs: &[Run], now: f64) -> bool {
    let counted: Vec<&Run> = runs
        .iter()
        .filter(|r| now - r.at < 86_400_000.0 && r.why.as_deref().is_none_or(|w| w.is_empty() || w == "server") && ["done", "partial", "failed"].contains(&r.status.as_str()))
        .collect();
    counted.len() >= FAILING_RUNS && counted[counted.len() - FAILING_RUNS..].iter().all(|r| r.status == "failed")
}

/// The stale-run hours setting: absent is the default, 0 or a bad value is off, at most a week.
pub fn stale_run_hours(saved: Option<f64>) -> f64 {
    match saved {
        None => STALE_RUN_DEFAULT_HOURS,
        Some(n) if n.is_finite() && n > 0.0 => n.min(168.0),
        Some(_) => 0.0,
    }
}

/// The steps a stale-Run backup chain may hold, in the settings' order.
const STALE_STEPS: [&str; 6] = ["ghostcli", "opencode", "gemini-code", "local", "auto", "claude"];

/// The chain to use (`staleChainOf`): a saved list is cleaned (`auto` and `claude` always there); an older single
/// backup agent, or none saved, becomes the default chain behind it (none saved: the code order's first that starts
/// by itself).
pub fn stale_chain_of(saved: Option<&[&str]>, one: Option<&str>, code: &[String]) -> Vec<&'static str> {
    let defaults = ["ghostcli", "auto", "claude"];
    let backup = clean_order("code", code).into_iter().find(|x| *x != "antigravity");
    let given: Vec<&str> = match saved {
        Some(list) => list.to_vec(),
        None => one.or(backup).filter(|x| !x.is_empty()).into_iter().chain(defaults).collect(),
    };
    let mut out: Vec<&'static str> = Vec::new();
    for step in given.iter().filter_map(|x| STALE_STEPS.iter().find(|s| *s == x)) {
        if !out.contains(step) {
            out.push(step);
        }
    }
    if out.is_empty() {
        return defaults.to_vec();
    }
    for step in ["auto", "claude"] {
        if !out.contains(&step) {
            out.push(step);
        }
    }
    out
}

/// The line of a stale-Run move (`staleMoveLine`); `name`: the new executor's, or "Claude (lead)".
pub fn stale_move_line(hours: f64, name: &str) -> String {
    format!("moved after {hours} h without Run → {name}")
}

/// What a stale-Run pass does with a task.
#[derive(Debug, Clone, PartialEq)]
pub enum Stale {
    /// It stays.
    Stay,
    /// It moves to an executor.
    Move(&'static str),
    /// It goes to Claude's lead channel.
    Lead,
}

/// Whether an Antigravity task that waits for Run has waited too long and where it goes (`pickStaleMove`). Never to a
/// target that itself needs a tap; a private or security-restricted task can only reach Claude's lead channel.
/// `lead_sent`: that step is done for this wait.
#[allow(clippy::too_many_arguments)]
pub fn pick_stale_move<'a>(t: &Task, room: impl Fn(&str) -> Option<&'a Room>, s: &Settings, waited_ms: f64, hours: f64, chain: &[&str], lead_sent: bool) -> Stale {
    if hours <= 0.0 || t.run_by != "antigravity" || t.status != "waiting" || waited_ms < hours * 3_600_000.0 || t.only_this || t.moves >= MAX_QUOTA_MOVES {
        return Stale::Stay;
    }
    let restricted = t.sensitive || !t.relay_ok || !t.train_ok;
    let order = order(t, s);
    let fits = |to: &str| !restricted && order.contains(&to) && to != "antigravity" && !room(to).is_some_and(|r| r.needs_tap) && !t.left.iter().any(|x| x == to) && block(t, to, room(to)).is_none();
    for step in chain {
        match *step {
            "claude" if !lead_sent => return Stale::Lead,
            "claude" => {}
            "auto" => {
                let mut ok: Vec<&'static str> = order.iter().copied().filter(|to| fits(to)).collect();
                let left = |to: &str| room(to).and_then(|r| r.left).unwrap_or(0.5);
                ok.sort_by(|a, b| left(b).total_cmp(&left(a)));
                if let Some(to) = ok.first() {
                    return Stale::Move(to);
                }
            }
            step => {
                if let Some(to) = STALE_STEPS.iter().find(|x| **x == step).filter(|to| fits(to)) {
                    return Stale::Move(to);
                }
            }
        }
    }
    Stale::Stay
}

/// The failover settings the decision uses.
#[derive(Debug, Clone, Default)]
pub struct Settings {
    /// The failover is on.
    pub enabled: bool,
    /// Hand-picked tasks move too.
    pub move_manual: bool,
    /// The saved order of code tasks.
    pub code: Vec<String>,
    /// The saved order of research tasks.
    pub research: Vec<String>,
}

/// The order to try: the task's own preference, then the settings' order for its kind.
pub fn order(t: &Task, s: &Settings) -> Vec<&'static str> {
    let kind = if t.kind.as_deref() == Some("research") { "research" } else { "code" };
    let rest = clean_order(kind, if kind == "research" { &s.research } else { &s.code });
    let own = targets(kind).iter().find(|x| **x == t.executor).copied();
    own.into_iter().chain(rest.into_iter().filter(|x| Some(*x) != own)).collect()
}

/// What to do with a waiting task.
#[derive(Debug, Clone, PartialEq)]
pub enum Decision {
    /// It stays, and why.
    Stay(&'static str),
    /// It moves (`to`, when its own executor is back).
    Move(&'static str, Option<f64>),
    /// The owner is asked first.
    Ask(&'static str, Option<f64>),
}

/// Whether a waiting task moves because its executor has no quota now, and where.
pub fn pick_failover<'a>(t: &Task, room: impl Fn(&str) -> Option<&'a Room>, s: &Settings) -> Decision {
    use Decision::Stay;
    if !s.enabled {
        return Stay("the failover is off");
    }
    if !["waiting", "queued", "deferred-quota"].contains(&t.status.as_str()) {
        return Stay("it is not waiting");
    }
    if t.only_this {
        return Stay("only this executor");
    }
    if t.moves >= MAX_QUOTA_MOVES {
        return Stay("it already moved too many times without starting");
    }
    if t.run_by == "opus" {
        return Stay("Claude's own agent");
    }
    let Some(here) = room(&t.run_by).filter(|r| !r.open) else { return Stay("its executor has quota") };
    let back = here.until.filter(|u| *u != 0.0);
    let order = order(t, s);
    let rank = |to: &str| room(to).map_or(0.5, |r| if r.needs_tap { -1.0 } else { 0.0 } + r.left.unwrap_or(0.5));
    let mut ok: Vec<&'static str> = order.iter().copied().filter(|to| !no_auto_move_to(to) && *to != t.run_by && !t.left.iter().any(|x| x == to) && block(t, to, room(to)).is_none()).collect();
    ok.sort_by(|a, b| rank(b).total_cmp(&rank(a)));
    match ok.first() {
        Some(to) if t.executor != "auto" && !s.move_manual => Decision::Ask(to, back),
        Some(to) => Decision::Move(to, back),
        None if room("antigravity").is_some_and(|r| r.open) && order.contains(&"antigravity") => Stay(NO_AUTO_ANTIGRAVITY),
        None => Stay("no other executor has quota and may take it"),
    }
}

/// The next executor for a handed-on task and why, or `None` when nobody may take it now.
pub fn pick_handoff<'a>(t: &Task, room: impl Fn(&str) -> Option<&'a Room>, s: &Settings, chain: &[ChainStep]) -> Option<(&'static str, &'static str)> {
    if chain.iter().filter(|c| c.status != "done").count() > HANDOFF_MAX || stopped_executors(chain).len() >= HANDOFF_EXECUTORS {
        return None;
    }
    let kind = if t.kind.as_deref() == Some("research") { "research" } else { "code" };
    let stopped = t.run_by.as_str();
    let gated = |to: &str| no_auto_move_to(to) || room(to).is_some_and(|r| r.needs_tap);
    let prefer: &[&str] = if t.size == "S" { &["local", "opencode"] } else { &["ghostcli"] };
    let order = clean_order(kind, if kind == "research" { &s.research } else { &s.code });
    let ranked: Vec<&'static str> = order.iter().copied().filter(|x| prefer.contains(x)).chain(order.iter().copied().filter(|x| !prefer.contains(x))).collect();
    let own = order.iter().copied().find(|x| *x == stopped);
    if t.only_this {
        return own.filter(|own| !gated(own) && block(t, own, room(own)).is_none()).map(|own| (own, "only this executor"));
    }
    if kind == "code" && t.sensitive {
        return (stopped != "opus").then_some(("opus", "security-sensitive"));
    }
    let twice = stops_in_row(chain, stopped) >= 2;
    let tries = ranked.iter().copied().filter(|x| *x != stopped).chain(own.filter(|_| !twice));
    for to in tries {
        if !gated(to) && block(t, to, room(to)).is_none() {
            return Some((to, if to == stopped { "nobody else may take it now" } else if t.size == "S" { "a small leftover" } else { "a bigger leftover" }));
        }
    }
    (kind == "code" && t.size == "L" && stopped != "opus").then_some(("opus", "an L leftover"))
}
