//! Read-only status surfaces and their text.

use std::sync::LazyLock;

use grep_matcher::Matcher;
use kesher_base::{date::iso, js, json::Value};
use kesher_core::tasks::failover;

trait Member {
    fn at(&self, key: &str) -> &Value;
}

impl Member for Value {
    fn at(&self, key: &str) -> &Value {
        self.get(key).unwrap_or(&Value::Null)
    }
}

fn list(value: &Value) -> &[Value] {
    match value {
        Value::Arr(items) => items,
        _ => &[],
    }
}

fn string(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

fn field(value: &Value, key: &str) -> String {
    value.get(key).map_or_else(
        || "undefined".into(),
        js_text,
    )
}

/// Render the board's counts, waits and overlaps.
pub fn agent_board_text(board: &Value) -> String {
    let c = board.at("counts");
    let mut lines = vec![format!(
        "Agents: {} working, {} waiting for you, {} queued, {} failed, {} done.",
        field(c, "working"), field(c, "needs-you"), field(c, "queued"),
        field(c, "failed"), field(c, "done"),
    )];
    for row in list(board.at("rows")).iter().filter(|r| string(r.at("state")) == "needs-you") {
        let reason = row.at("reasonText").at("en").as_str().map_or_else(|| field(row, "reason"), str::to_owned);
        lines.push(format!("- {} {}: waits for you ({reason})", field(row, "id"), field(row, "title")));
    }
    for overlap in list(board.at("overlaps")) {
        let paths = joined(overlap.at("where"), "; ", usize::MAX);
        lines.push(format!("- {} and {} may change the same files: {paths}", field(overlap, "a"), field(overlap, "b")));
    }
    lines.join("\n")
}

fn js_text(value: &Value) -> String {
    match value {
        Value::Str(s) => s.clone(),
        Value::Arr(_) => joined(value, ",", usize::MAX),
        Value::Obj(_) => "[object Object]".into(),
        _ => value.write(),
    }
}

fn joined(value: &Value, delimiter: &str, max: usize) -> String {
    list(value).iter().take(max).map(|v| {
        if *v == Value::Null { String::new() } else { js_text(v) }
    }).collect::<Vec<_>>().join(delimiter)
}

fn truth(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(false) => false,
        Value::Num(_) => value.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        Value::Str(s) => !s.is_empty(),
        _ => true,
    }
}

fn number(value: &Value) -> f64 {
    match value {
        Value::Null | Value::Bool(false) => 0.0,
        Value::Bool(true) => 1.0,
        Value::Num(_) => value.as_f64().unwrap_or(f64::NAN),
        Value::Str(_) | Value::Arr(_) => {
            let text = js_text(value);
            let text = js::trim(&text);
            if text.is_empty() {
                return 0.0;
            }
            for (lower, upper, radix) in [("0x", "0X", 16), ("0o", "0O", 8), ("0b", "0B", 2)] {
                if let Some(digits) = text.strip_prefix(lower).or_else(|| text.strip_prefix(upper)) {
                    return u64::from_str_radix(digits, radix).map_or(f64::NAN, |n| n as f64);
                }
            }
            text.parse().unwrap_or(f64::NAN)
        }
        Value::Obj(_) => f64::NAN,
    }
}

fn date_iso(ms: f64) -> String {
    const FOUR_CENTURIES: i64 = 146_097 * 86_400_000;
    let millis = ms.trunc() as i64;
    let cycles = millis.div_euclid(FOUR_CENTURIES);
    let shifted = iso(millis.rem_euclid(FOUR_CENTURIES) as f64);
    let year = shifted[..4].parse::<i64>().expect("ISO year") + cycles * 400;
    let year = if (0..=9999).contains(&year) {
        format!("{year:04}")
    } else {
        format!("{year:+07}")
    };
    format!("{year}{}", &shifted[4..])
}

/// Render the installed version and the recent rollback, if any.
pub fn updates_text(version: &Value, guard: &Value, now: f64) -> String {
    let commit = version.at("commit");
    let commit = if truth(commit) { format!(" ({})", js_text(commit)) } else { String::new() };
    let mut lines = vec![format!("Installed: KesherAI v{}{commit}.", field(version, "version"))];
    let rollback = guard.at("lastRollback");
    let at = rollback.get("at").map_or(f64::NAN, number);
    if now - at < 14.0 * 86_400_000.0 {
        lines.push(format!("Last rollback: {} → {} ({}): {}.", field(rollback, "from"), field(rollback, "to"), date_iso(at), field(rollback, "reason")));
    } else {
        lines.push("No rollback in the last 14 days.".into());
    }
    if !list(guard.at("bad")).is_empty() {
        lines.push(format!("Skipped versions: {}.", joined(guard.at("bad"), ", ", usize::MAX)));
    }
    lines.join("\n")
}

/// Render the autonomy loop's PRs, policy and self-release state.
pub fn autonomy_text(view: &Value) -> String {
    let prs = list(view.at("prs"));
    let ended = |p: &Value| matches!(string(p.at("stage")), "merged" | "closed");
    let open = prs.iter().filter(|p| !ended(p)).count();
    let ci = prs.iter().filter(|p| !ended(p) && string(p.at("ci")) == "pending").count();
    let merged = prs.iter().filter(|p| string(p.at("stage")) == "merged").count();
    let waiting = prs.iter().filter(|p| string(p.at("stage")) == "needs-roee").count();
    let stale = prs.iter().filter(|p| truth(p.at("stale"))).count();
    let no_review = prs.iter().filter(|p| {
        string(p.at("stage")) == "needs-roee"
            && matches!(list(p.at("why")), [reason] if string(reason) == "no review")
    }).count();
    let mut lines = Vec::new();
    if truth(view.at("blocked")) {
        lines.push(format!("Blocked: {}.", field(view, "blocked")));
    }
    lines.push(format!("PRs: {open} open, {ci} CI running, {merged} merged, {waiting} need Roee."));
    if no_review > 0 {
        lines.push(format!("{no_review} wait only for a reviewer's pass (asked again in the autonomous hours, up to 3 tries)."));
    }
    if stale > 0 {
        lines.push(format!("{stale} stale (open over 14 days, CI failed): \"Close all stale\" on the card closes them."));
    }
    let settings = view.at("settings");
    lines.push(if truth(settings.at("autoMerge")) {
        format!("Auto-merge: on for ≤{} files and ≤{} lines with CI green and review ok.", field(settings, "maxFiles"), field(settings, "maxLines"))
    } else {
        "Auto-merge: off.".into()
    });
    let policy = view.at("policy");
    if truth(policy) {
        let file = field(policy, "file");
        if truth(policy.at("error")) {
            lines.push(format!("{file} could not be read ({}): auto-merge stopped until it is fixed.", field(policy, "error")));
        } else {
            let mut line = format!("Repository policy {file}: ≤{} files, ≤{} lines", field(policy, "maxFiles"), field(policy, "maxLines"));
            for (key, prefix) in [("allowedPaths", ", only in "), ("forbiddenPaths", ", not in ")] {
                if !list(policy.at(key)).is_empty() {
                    line.push_str(prefix);
                    line.push_str(&joined(policy.at(key), ", ", 4));
                }
            }
            line.push_str(" (the stricter limit wins).");
            lines.push(line);
        }
    }
    let mut release = format!("Self-release: {}", field(settings, "release"));
    if truth(view.at("releaseHold")) {
        release.push_str(&format!(" (on hold: {})", field(view, "releaseHold")));
    }
    release.push_str(&format!("; {} merged since the last release.", field(view, "mergedSinceRelease")));
    let plan = view.at("plan");
    if truth(plan) {
        release.push_str(&format!(" Plan: {} → {} ({} PRs; \"Plan now\" on the card makes it again).", field(plan, "from"), field(plan, "version"), list(plan.at("prs")).len()));
    }
    lines.push(release);
    lines.join("\n")
}

fn code_order(settings: &Value) -> Vec<&'static str> {
    let saved = list(settings.at("failover").at("code")).iter().filter_map(Value::as_str).map(str::to_owned).collect::<Vec<_>>();
    failover::clean_order("code", &saved)
}

fn step_name(step: &str) -> &str {
    match step {
        "auto" => "Another available agent",
        "claude" => "Claude (lead)",
        "ghostcli" => "GhostCLI",
        "opencode" => "OpenCode Go",
        "gemini-code" => "Gemini code",
        "local" => "Local model",
        _ => unreachable!("cleaned stale chain"),
    }
}

/// Render the stale Run threshold, chain and example history.
pub fn stale_move_text(settings: &Value) -> String {
    let saved_hours = settings.at("moveStaleHours");
    let hours = failover::stale_run_hours((*saved_hours != Value::Null).then(|| number(saved_hours)));
    if hours <= 0.0 {
        return "Moving tasks that wait for Run too long is off.".into();
    }
    let saved = settings.at("staleChain");
    let defaults = ["ghostcli", "auto", "claude"];
    let mut chain = if let Value::Arr(items) = saved {
        items.iter().filter_map(Value::as_str).collect()
    } else {
        let first = saved.as_str().or_else(|| code_order(settings).into_iter().find(|&step| step != "antigravity"));
        first.into_iter().chain(defaults).collect::<Vec<_>>()
    };
    chain.retain(|step| matches!(*step, "ghostcli" | "opencode" | "gemini-code" | "local" | "auto" | "claude"));
    if chain.is_empty() {
        chain.extend(defaults);
    }
    let mut names = Vec::new();
    for name in chain.into_iter().chain(["auto", "claude"]).map(step_name) {
        if !names.contains(&name) {
            names.push(name);
        }
    }
    let hours = Value::number(hours).write();
    format!("Tasks waiting for Run over {hours} h go, in order, to: {}. Private and security tasks go only to Claude (lead). History line: \"moved after {hours} h without Run → {}\".", names.join(" → "), names[0])
}

/// Render the usage-limit switch, order and remembered reset times.
pub fn limit_fallback_text(settings: &Value, rows: &Value) -> String {
    if settings.at("failover").get("enabled").is_some_and(|v| !truth(v)) {
        return "Switching to the next provider when a limit is hit is off: a task waits for its provider's reset.".into();
    }
    let rows = list(rows);
    let waits = if rows.is_empty() {
        "none".into()
    } else {
        rows.iter().map(|r| format!("{} ({} limit, not before {}Z{})", field(r, "name"), field(r, "kind"),
            &date_iso(number(r.at("until")))[..16], if truth(r.at("estimated")) { ", estimated" } else { "" }
        )).collect::<Vec<_>>().join("; ")
    };
    format!("When a provider hits its limit, its task goes to the next of your own providers that may take it, in order: {}. Private and security tasks keep their restrictions; no account is rotated. Waiting for a reset: {waits}. Example line: \"GhostCLI hit its limit, switched to OpenCode Go\".", code_order(settings).join(" → "))
}

/// Render the dispatcher settings.
pub fn dispatcher_text(settings: &Value) -> String {
    static MODEL: LazyLock<grep_regex::RegexMatcher> = LazyLock::new(|| js::pattern(r"^(?-u:[\w.+-]){1,200}$", false));
    let dispatch = settings.at("dispatch");
    if dispatch.at("on") == &Value::Bool(false) {
        return "The task dispatcher is off: the queue keeps the order tasks came in, and \"auto\" tasks follow the routing table.".into();
    }
    let bounded = |key, default, min, max| dispatch.get(key).map(number).filter(|n| n.is_finite()).unwrap_or(default).clamp(min, max);
    let explore = (bounded("exploration", 0.3, 0.0, 1.0) * 100.0).round();
    let model = string(dispatch.at("model"));
    let model_line = if MODEL.is_match(model.as_bytes()).unwrap_or(false) {
        let threads = bounded("threads", 4.0, 1.0, 16.0).floor();
        format!("Small model on the processor: {model} ({threads} threads) for classifying, ties and the one-line reason.")
    } else {
        "No small model: the plain scorer decides and writes the reason.".into()
    };
    let game = if settings.at("notWhileGame") == &Value::Bool(false) { "It keeps going while a game runs." } else { "It pauses while a game runs." };
    format!("The task dispatcher is on: queue order = urgency × chance of success × quota left; \"auto\" tasks go to the scorer's top pick.\nExploration: {explore}%.\n{model_line}\n{game}")
}

/// Render the review summary and available decisions, omitting patch text.
pub fn review_text(review: &Value) -> String {
    let mut lines = vec![format!("Review of {} ({} against {}): {} files, +{} -{}{}.",
        field(review, "id"), field(review, "branch"), field(review, "base"), field(review, "totalFiles"),
        field(review, "added"), field(review, "removed"), if truth(review.at("truncated")) { ", the diff is cut" } else { "" })];
    let files = list(review.at("files"));
    for file in files.iter().take(30) {
        let counts = if truth(file.at("binary")) { "binary".into() } else { format!("+{} -{}", field(file, "added"), field(file, "removed")) };
        lines.push(format!("- {}: {counts} ({})", field(file, "path"), field(file, "status")));
    }
    if files.len() > 30 {
        lines.push(format!("- and {} more", files.len() - 30));
    }
    let decision = review.at("decision");
    if truth(decision) {
        lines.push(format!("The owner answered: {}.", field(decision, "decision")));
    } else {
        let actions = match review.at("actions") {
            Value::Obj(items) => items.iter().filter(|(_, on)| truth(on)).map(|(key, _)| key.as_str()).collect::<Vec<_>>().join(", "),
            _ => String::new(),
        };
        let actions = if actions.is_empty() { "none" } else { &actions };
        lines.push(format!("Answers open: {actions}. Only the owner answers, on the card or the Tasks page."));
    }
    lines.join("\n")
}

/// Render the chosen computer, its hardware and the chat's computer choice.
pub fn device_target_text(kind: &str, target: &Value, run_on: Option<&str>) -> String {
    let gb = |v: &Value| {
        let mb = number(v);
        if !truth(v) {
            "none".into()
        } else if mb < 10240.0 {
            let gb = (mb / 1024.0).abs();
            let integer = (gb * 10.0).floor();
            let units = integer + f64::from(gb.mul_add(10.0, -integer) >= 0.5);
            format!("{:.1} GB", (units / 10.0).copysign(mb))
        } else {
            format!("{:.0} GB", (mb / 1024.0).round())
        }
    };
    let why = match string(target.at("reason")) {
        "battery" => "this computer is on battery",
        "game" => "a game is running on this computer",
        "pinned" => "this chat is set to run heavy work there",
        "low-vram" => "this computer has too little graphics memory",
        _ => "",
    };
    let me = field(target, "me");
    let placement = match string(target.at("target")) {
        "here" => format!("runs here on {me}"),
        "peer" => format!("goes to {} because {why}", target.at("name").as_str().unwrap_or("the other computer")),
        _ => format!("has no computer that can run it now because {why}; no strong computer is online"),
    };
    let here = target.at("here");
    let power = match string(here.at("power")) {
        "battery" => "on battery",
        "ac" => "on the wall",
        _ => "power unknown",
    };
    let choice = if let Some(choice) = run_on.filter(|s| !s.is_empty()) {
        let place = if choice == "here" { "this computer" } else { "another computer" };
        let refusal = if truth(target.at("refused")) { format!(" but that was refused ({}), so the automatic pick applies", field(target, "refused")) } else { String::new() };
        format!("This chat is set to {place}{refusal}.")
    } else {
        "This chat is on auto.".into()
    };
    let weight = if truth(target.at("heavy")) { "heavy" } else { "light" };
    let chassis = if truth(here.at("battery")) { "laptop" } else { "desktop" };
    format!("A {weight} {kind} job {placement}. {choice} {me}: RAM {}, graphics memory {}, {chassis}, {power}.", gb(here.at("ramMb")), gb(here.at("vramMb")))
}

const DAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_MINUTES: i64 = 1440;

/// Convert between epoch milliseconds and minutes since the epoch by the PC's wall clock.
///
/// A host can supply its timezone rules. When clocks repeat, resolve to the earlier instant.
/// When a minute is skipped, advance it by the size of the gap, as JavaScript Date does.
pub trait LocalClock {
    /// Local wall-clock minute containing the given instant.
    fn local_minute(&self, epoch_ms: f64) -> i64;
    /// Epoch milliseconds for the given wall-clock minute.
    fn instant(&self, local_minute: i64) -> f64;
}

/// A clock with a fixed offset in minutes east of UTC.
pub struct FixedOffset(pub i32);

impl LocalClock for FixedOffset {
    fn local_minute(&self, epoch_ms: f64) -> i64 {
        (epoch_ms.trunc() / 60_000.0).floor() as i64 + i64::from(self.0)
    }

    fn instant(&self, local_minute: i64) -> f64 {
        (local_minute - i64::from(self.0)) as f64 * 60_000.0
    }
}

/// The four uses of a weekly schedule.
#[derive(Clone, Copy)]
pub enum ScheduleUse {
    /// Autonomous work hours.
    Autonomous,
    /// Update hours.
    Updates,
    /// Quiet hours.
    Quiet,
    /// Model unload hours.
    Unload,
}

impl ScheduleUse {
    fn words(self) -> (&'static str, &'static str, &'static str, &'static str) {
        match self {
            Self::Autonomous => ("Autonomous work hours", "models on this computer may start by themselves at any hour.", "models on this computer may work", "The hours are for models that run on this computer: cloud executors, the work feeder and the research loop start at any hour. PRs, merges and self-release follow the hours too. Tasks started by hand are always allowed."),
            Self::Updates => ("Update hours", "a waiting update installs by itself at any free moment.", "automatic install is allowed", "\"Stop everything and update now\" works at any hour, and a running game never changes this."),
            Self::Quiet => ("Quiet hours", "the phone and watch get every notification you enabled.", "the phone and watch are quiet (approvals still reach them)", "Notifications stay in the list on this computer."),
            Self::Unload => ("Unload hours", "idle models unload after their usual idle time.", "idle models unload after one minute without use (this never loads a model)", "Models stay closed until something needs them; the setting only shortens the idle time."),
        }
    }
}

struct ScheduleRow {
    enabled: bool,
    days: Vec<usize>,
    from: i64,
    to: i64,
}

fn minutes(value: &Value) -> Option<i64> {
    static TIME: LazyLock<grep_regex::RegexMatcher> = LazyLock::new(|| js::pattern(r"^(?-u:([01]\d|2[0-3]):([0-5]\d))$", false));
    let text = value.as_str()?;
    if !TIME.is_match(text.as_bytes()).unwrap_or(false) {
        return None;
    }
    let (hour, minute) = text.split_once(':')?;
    Some(hour.parse::<i64>().ok()? * 60 + minute.parse::<i64>().ok()?)
}

fn schedule_rows(stored: &Value) -> Vec<ScheduleRow> {
    let Value::Arr(rows) = stored.at("rows") else {
        return vec![ScheduleRow {
            enabled: true,
            days: (0..7).collect(),
            from: minutes(stored.at("from")).unwrap_or(23 * 60),
            to: minutes(stored.at("to")).unwrap_or(8 * 60),
        }];
    };
    rows.iter().take(20).filter_map(|row| {
        let Value::Arr(days) = row.at("days") else { return None };
        if days.len() > 7 {
            return None;
        }
        let mut days = days.iter().map(|day| {
            let n = day.as_f64()?;
            ((0.0..=6.0).contains(&n) && n.fract() == 0.0).then_some(n as usize)
        }).collect::<Option<Vec<_>>>()?;
        days.sort_unstable();
        days.dedup();
        Some(ScheduleRow {
            enabled: row.at("enabled") != &Value::Bool(false),
            days,
            from: minutes(row.at("from"))?,
            to: minutes(row.at("to"))?,
        })
    }).collect()
}

fn weekday(day: i64) -> usize {
    (day + 4).rem_euclid(7) as usize
}

fn clock_text(minute: i64) -> String {
    let at = minute.rem_euclid(DAY_MINUTES);
    format!("{:02}:{:02}", at / 60, at % 60)
}

fn active(rows: &[ScheduleRow], minute: i64) -> bool {
    let day = minute.div_euclid(DAY_MINUTES);
    let at = minute.rem_euclid(DAY_MINUTES);
    rows.iter().filter(|r| r.enabled).any(|r| {
        let today = r.days.contains(&weekday(day));
        match r.from.cmp(&r.to) {
            std::cmp::Ordering::Equal => today,
            std::cmp::Ordering::Less => today && at >= r.from && at < r.to,
            std::cmp::Ordering::Greater => (today && at >= r.from)
                || (r.days.contains(&weekday(day - 1)) && at < r.to),
        }
    })
}

fn schedule_change(rows: &[ScheduleRow], now: f64, clock: &dyn LocalClock) -> String {
    let start = clock.local_minute(now);
    let day = start.div_euclid(DAY_MINUTES);
    let state = active(rows, start);
    let edges = std::iter::once(0).chain(rows.iter().filter(|r| r.enabled).flat_map(|r| [r.from, r.to])).collect::<Vec<_>>();
    let mut candidates = (0..=9).flat_map(|off| {
        edges.iter().map(move |edge| clock.instant((day + off) * DAY_MINUTES + edge))
    }).filter(|&at| at > now).collect::<Vec<_>>();
    candidates.sort_by(f64::total_cmp);
    for at in candidates {
        let minute = clock.local_minute(at);
        if active(rows, minute) == state {
            continue;
        }
        let change_day = minute.div_euclid(DAY_MINUTES);
        let delta = ((clock.instant(change_day * DAY_MINUTES) - clock.instant(day * DAY_MINUTES)) / 86_400_000.0).round() as i64;
        let time = clock_text(minute);
        let name = DAYS[weekday(change_day)];
        return if state {
            match delta {
                0 => format!("Active now until {time}."),
                1 => format!("Active now until tomorrow {time}."),
                _ => format!("Active now until {name} {time}."),
            }
        } else {
            let when = match delta { 0 => "today", 1 => "tomorrow", _ => name };
            format!("Not active now; starts {when} at {time}.")
        };
    }
    if rows.iter().any(|r| r.enabled) { "Active always.".into() } else { "Never active.".into() }
}

/// Render a weekly or legacy schedule and its next change by the PC's clock.
pub fn schedule_text_of(stored: &Value, now: f64, usage: ScheduleUse, clock: &dyn LocalClock) -> String {
    let (name, off, on, note) = usage.words();
    if stored.at("enabled") != &Value::Bool(true) {
        return format!("{name} are off: {off}");
    }
    let rows = schedule_rows(stored);
    let when = schedule_change(&rows, now, clock);
    let rendered = rows.iter().map(|r| {
        let days = r.days.iter().map(|&d| DAYS[d]).collect::<Vec<_>>().join(",");
        format!("{}{} {}-{}{}", if r.enabled { "" } else { "(off) " }, if days.is_empty() { "no days" } else { &days },
            clock_text(r.from), clock_text(r.to), if r.from == r.to { " (all day)" } else { "" })
    }).collect::<Vec<_>>().join("; ");
    let rendered = if rendered.is_empty() { "none" } else { &rendered };
    format!("{name} are on, by the PC's clock; while active, {on}. Rows: {rendered}. {when} {note}")
}

/// Render the autonomous work schedule from the task inbox settings.
pub fn schedule_text(settings: &Value, now: f64, clock: &dyn LocalClock) -> String {
    schedule_text_of(settings.at("autonomousHours"), now, ScheduleUse::Autonomous, clock)
}

fn duration(minutes: f64) -> String {
    if minutes.is_nan() {
        return "NaN h NaN min".into();
    }
    let minutes = minutes.round().max(0.0) as u64;
    match (minutes / 60, minutes % 60) {
        (0, m) => format!("{m} min"),
        (h, 0) => format!("{h} h"),
        (h, m) => format!("{h} h {m} min"),
    }
}

fn parse_date(value: &Value) -> Option<f64> {
    kesher_core::sessions_usage::iso_ms(value.as_str()?.as_bytes())
}

fn since_clock(at: Option<f64>, now: f64, clock: &dyn LocalClock) -> String {
    let Some(at) = at else { return String::new() };
    let local = clock.local_minute(at);
    let time = clock_text(local);
    let day = local.div_euclid(DAY_MINUTES);
    if day == clock.local_minute(now).div_euclid(DAY_MINUTES) {
        return time;
    }
    // A Gregorian cycle keeps these date components valid for wall time just before 1970.
    let date = iso((day.rem_euclid(146_097) + 146_097) as f64 * 86_400_000.0);
    let month = date[5..7].trim_start_matches('0');
    let date = date[8..10].trim_start_matches('0');
    format!("{date}.{month} {time}")
}

/// Render the newest downtime record and the computer help text.
pub fn computer_help_text(recent: &Value, now: f64, clock: &dyn LocalClock) -> String {
    let Some(last) = list(recent).first() else { return "No downtime recorded lately.".into() };
    let from = parse_date(last.at("from"));
    let to = parse_date(last.at("to"));
    let len = duration((to.unwrap_or(f64::NAN) - from.unwrap_or(f64::NAN)) / 60_000.0);
    let why = match string(last.at("kind")) {
        "signin-wait" => {
            let boot = last.at("bootAt");
            let boot = if truth(boot) { format!(" at {}", since_clock(parse_date(boot), now, clock)) } else { String::new() };
            let wait = duration(number(last.at("waitedMin")));
            format!("Windows restarted{boot} and the PC waited at the sign-in screen (about {wait}) until someone signed in The owner can let Windows finish updates and sign in by itself: Windows Settings > Accounts > Sign-in options > 'Use my sign-in info to automatically finish setting up my device after an update' (on), or an auto sign-in as their own choice (less safe). KesherAI never stores or types a Windows password and never changes these settings.")
        }
        "restart" => "Windows restarted and came back by itself".into(),
        "closed" => "KesherAI was closed (by hand or for an update)".into(),
        _ => "unknown: the PC slept, lost power without saying so, or KesherAI crashed".into(),
    };
    format!("The PC was down {} – {} ({len}): {why}", since_clock(from, now, clock), since_clock(to, now, clock))
}

fn object<const N: usize>(members: [(&str, Value); N]) -> Value {
    Value::Obj(members.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn attention(task: &Value, now: f64) -> (usize, Option<&'static str>) {
    match string(task.at("status")) {
        "needs-approval" => (0, Some("asks you to approve a step")),
        "partial" => (0, Some("partial work to look at")),
        "deferred-quota" => (0, Some("quota ran out, run it again later")),
        "failed" | "declined" => (1, None),
        "running" => (2, None),
        "done" => (4, None),
        "skipped" => (5, None),
        _ if truth(task.at("runAsk")) && number(task.at("runAsk").at("until")) > now => (0, Some("waits for your go to run")),
        _ if number(task.at("stuckStops")) > 0.0 => (0, Some("stopped for no progress and put back")),
        _ => (3, None),
    }
}

struct Glob<'a> {
    text: &'a str,
    prefix: &'a str,
    whole: bool,
}

impl<'a> Glob<'a> {
    fn new(text: &'a str) -> Self {
        let wildcard = text.find(['*', '?', '[', '{']);
        let prefix = wildcard.map_or(text, |at| {
            let head = &text[..at];
            head.rfind('/').map_or("", |slash| &head[..slash])
        }).trim_end_matches('/');
        let whole = wildcard.is_none() || text.ends_with('/') || text.ends_with("/**");
        Self { text, prefix, whole }
    }

    fn covers(&self, other: &Self) -> bool {
        self.prefix.is_empty() || other.prefix == self.prefix
            || other.prefix.strip_prefix(self.prefix).is_some_and(|rest| rest.starts_with('/'))
    }
}

fn globs<'a>(task: &'a Value, key: &str) -> Vec<Glob<'a>> {
    list(task.at(key)).iter().filter_map(Value::as_str).map(js::trim)
        .map(|g| g.strip_prefix("./").unwrap_or(g)).filter(|g| !g.is_empty()).map(Glob::new).collect()
}

fn overlaps(tasks: &[Value]) -> Value {
    let active = tasks.iter().filter(|t| matches!(string(t.at("status")), "running" | "needs-approval" | "waiting" | "queued"))
        .map(|t| (t.at("id"), globs(t, "allowedPaths"), globs(t, "forbiddenPaths")))
        .filter(|(_, allow, _)| !allow.is_empty()).collect::<Vec<_>>();
    let mut out = Vec::new();
    for (i, (x, xa, xf)) in active.iter().enumerate() {
        for (y, ya, yf) in &active[i + 1..] {
            let mut places = Vec::new();
            'paths: for ga in xa {
                for gb in ya {
                    if !ga.covers(gb) && !gb.covers(ga) {
                        continue;
                    }
                    let deeper = if js::len(ga.prefix) >= js::len(gb.prefix) { ga } else { gb };
                    if !xf.iter().chain(yf).any(|f| f.whole && !f.prefix.is_empty() && f.covers(deeper)) {
                        places.push(Value::text(format!("{} ~ {}", ga.text, gb.text)));
                        if places.len() == 3 {
                            break 'paths;
                        }
                    }
                }
            }
            if !places.is_empty() {
                let (a, b) = if string(x).encode_utf16().lt(string(y).encode_utf16()) { (x, y) } else { (y, x) };
                out.push(object([("a", (*a).clone()), ("b", (*b).clone()), ("where", Value::Arr(places))]));
            }
        }
    }
    Value::Arr(out)
}

fn board_of(tasks: &[Value], now: f64) -> Value {
    const STATES: [&str; 6] = ["needs-you", "failed", "working", "queued", "done", "idle"];
    let mut counts = [0; 6];
    let mut rows = Vec::new();
    for task in tasks {
        let (state, reason) = attention(task, now);
        counts[state] += 1;
        if let Some(reason) = reason {
            rows.push(object([
                ("id", Value::text(field(task, "id"))),
                ("title", Value::text(field(task, "title"))),
                ("state", Value::text(STATES[state])),
                ("reasonText", object([("en", Value::text(reason))])),
            ]));
        }
    }
    rows.truncate(50);
    object([
        ("counts", Value::Obj(STATES.into_iter().zip(counts).map(|(state, n)| (state.into(), Value::number(f64::from(n)))).collect())),
        ("rows", Value::Arr(rows)),
        ("overlaps", overlaps(tasks)),
    ])
}

fn sensitivity(task: &Value) -> Option<(&str, &[Value])> {
    let label = task.at("sensitivity");
    let level = label.at("level").as_str()?;
    let Value::Arr(reasons) = label.at("reasons") else { return None };
    (matches!(level, "sensitive" | "clean") && reasons.iter().all(|r| r.as_str().is_some())).then_some((level, reasons))
}

fn sensitivity_text(tasks: &[Value], filter: &str) -> String {
    const CATEGORIES: [&str; 20] = ["0a", "0b", "redesign", "0c", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "engines", "models", "editors", "study", "platform", "future"];
    let tagged = tasks.iter().map(|task| (task, sensitivity(task))).collect::<Vec<_>>();
    let sensitive = tagged.iter().filter(|(_, label)| matches!(label, Some(("sensitive", _)))).count();
    let clean = tagged.len() - sensitive;
    let mut rows = tagged.into_iter().filter(|(task, label)| {
        (filter == "all" || label.map_or("clean", |(level, _)| level) == filter)
            && !matches!(string(task.at("status")), "done" | "failed" | "declined" | "skipped" | "partial")
    }).collect::<Vec<_>>();
    rows.sort_by_key(|(task, _)| CATEGORIES.iter().position(|&c| c == string(task.at("category"))).unwrap_or(CATEGORIES.len()));
    let lines = rows.into_iter().take(15).map(|(task, label)| {
        let reasons = label.map_or(&[][..], |(_, reasons)| reasons).iter().map(string)
            .map(|s| s.strip_prefix("word: ").unwrap_or(s)).collect::<Vec<_>>().join(", ");
        let fallback = |key, default: &str| {
            let value = task.at(key);
            if *value == Value::Null { default.into() } else { js_text(value) }
        };
        let title = fallback("title", "");
        let reason = if reasons.is_empty() { String::new() } else { format!(" ({reasons})") };
        format!("{} [{}] {}{reason}", fallback("id", "?"), fallback("category", "-"), js::head(&title, 80))
    }).collect::<Vec<_>>().join("\n");
    let filter = if filter == "all" { String::new() } else { format!("{filter} ") };
    let lines = if lines.is_empty() { "none" } else { &lines };
    format!("Tasks: {sensitive} sensitive, {clean} clean. Open {filter}tasks by category:\n{lines}")
}

/// Read-only inputs for the status tools. Optional stores may be absent.
pub trait StatusSurfaceDeps {
    /// Epoch milliseconds.
    fn now(&self) -> f64;
    /// The PC's local clock.
    fn clock(&self) -> &dyn LocalClock;
    /// The installed version and optional commit.
    fn version(&self) -> &Value;
    /// The update guard's view.
    fn guard(&self) -> &Value { &Value::Null }
    /// The autonomy loop's view.
    fn autonomy(&self) -> &Value { &Value::Null }
    /// The inbox settings.
    fn inbox(&self) -> &Value;
    /// The inbox's tasks.
    fn tasks(&self) -> &[Value] { &[] }
    /// The task review, or a lookup error. None means the inbox is unavailable.
    fn review(&self, _task_id: &str) -> Option<Result<&Value, &str>> { None }
    /// Providers waiting for their limit to reset.
    fn limits(&self) -> &Value { &Value::Null }
    /// Phone and watch quiet hours.
    fn quiet_hours(&self) -> &Value { &Value::Null }
    /// Model unload hours.
    fn unload_hours(&self) -> &Value { &Value::Null }
    /// The user's own tailnet name.
    fn own_tailnet(&self) -> &str { "" }
    /// The device router's placement for a job and the chat's choice.
    fn device_target(&self, _kind: &str, _run_on: Option<&str>) -> Option<&Value> { None }
    /// Recent downtime records, newest first.
    fn downtime(&self) -> &Value { &Value::Null }
}

/// A read-only status tool with its ordered wire descriptor.
pub struct StatusSurfaceTool {
    /// The ordered risk and spec fields.
    pub descriptor: Value,
}

const JOB_KINDS: [&str; 6] = ["chat", "code", "image", "video", "music", "3d"];

fn response(output: impl Into<String>, kind: &str, data: Value) -> Value {
    object([("output", Value::text(output)), ("surface", object([("kind", Value::text(kind)), ("data", data)]))])
}

fn error(output: impl Into<String>) -> Value {
    object([("output", Value::text(output)), ("isError", Value::Bool(true))])
}

fn review_status(input: &Value, deps: &dyn StatusSurfaceDeps) -> Value {
    static TASK_ID: LazyLock<grep_regex::RegexMatcher> = LazyLock::new(|| js::pattern(r"^(?-u:[\w-]){1,64}$", false));
    let id = string(input.at("task_id"));
    if !TASK_ID.is_match(id.as_bytes()).unwrap_or(false) {
        return error("Give the task id (for example c-20261209-01).");
    }
    match deps.review(id) {
        None => error("The task inbox is not running."),
        Some(Err(message)) => error(format!("No review for {id}: {}", js::head(message, 120))),
        Some(Ok(review)) => response(review_text(review), "task-review", object([("at", Value::number(deps.now())), ("taskId", Value::text(id))])),
    }
}

impl StatusSurfaceTool {
    /// Run a status query with the current inputs and the chat's stored computer choice.
    pub fn run(&self, input: &Value, run_on: &Value, deps: &dyn StatusSurfaceDeps) -> Value {
        static DEVICE_ID: LazyLock<grep_regex::RegexMatcher> = LazyLock::new(|| js::pattern(r"^device-(?-u:[\w-]){1,80}$", false));
        let name = string(self.descriptor.at("spec").at("name"));
        if name == "task_review_status" {
            return review_status(input, deps);
        }
        if name == "task_sensitivity_status" {
            let filter = match string(input.at("filter")) { f @ ("all" | "clean") => f, _ => "sensitive" };
            let output = sensitivity_text(deps.tasks(), filter);
            return response(output, "task-sensitivity", object([("at", Value::number(deps.now()))]));
        }
        let at = deps.now();
        let stamp = || object([("at", Value::number(at))]);
        let (output, kind) = match name {
            "my_screen" => ("The card with what waits for the user is open; they answer in it.".into(), "my-screen"),
            "app_update_status" => (updates_text(deps.version(), deps.guard(), at), "app-updates"),
            "autonomy_status" => {
                let view = deps.autonomy();
                let output = if truth(view) { autonomy_text(view) } else { "The autonomy loop is not running.".into() };
                (output, "autonomy")
            }
            "stale_move_status" => (stale_move_text(deps.inbox()), "stale-move"),
            "limit_fallback_status" => (limit_fallback_text(deps.inbox(), deps.limits()), "limit-fallback"),
            "dispatcher_status" => (dispatcher_text(deps.inbox()), "dispatcher"),
            "agent_board_status" => (agent_board_text(&board_of(deps.tasks(), at)), "agent-board"),
            "logs_status" => ("The logs card is open: ignored-but-surging patterns first, then the top patterns of the log.".into(), "logs"),
            "own_network_status" => {
                let tailnet = deps.own_tailnet();
                let output = if tailnet.is_empty() { "No Tailscale network set: every *.ts.net address counts as the cloud.".into() }
                    else { format!("My Tailscale network: {tailnet}. Machines in it count as the user's own network; other *.ts.net addresses are the cloud.") };
                (output, "own-network")
            }
            "processor_status" => ("The models-in-memory card is open: each llama-server with its memory and who loaded it; models load when a job needs them and unload after their idle minutes unless 'Keep models loaded' is on.".into(), "processor"),
            "device_target_status" => {
                let job = string(input.at("kind"));
                let job = if JOB_KINDS.contains(&job) { job } else { "image" };
                let run_on = run_on.as_str().filter(|s| *s == "here" || DEVICE_ID.is_match(s.as_bytes()).unwrap_or(false));
                let output = deps.device_target(job, run_on).map_or_else(|| "My devices is not running here.".into(), |t| device_target_text(job, t, run_on));
                return response(output, "device-target", object([("at", Value::number(at)), ("job", Value::text(job))]));
            }
            "schedule_status" => {
                let inbox = deps.inbox();
                let (usage, stored) = match string(input.at("which")) {
                    "updates" => (ScheduleUse::Updates, inbox.at("updateHours")),
                    "quiet" => (ScheduleUse::Quiet, deps.quiet_hours()),
                    "unload" => (ScheduleUse::Unload, deps.unload_hours()),
                    _ => (ScheduleUse::Autonomous, inbox.at("autonomousHours")),
                };
                let data = if matches!(usage, ScheduleUse::Autonomous) { stamp() }
                    else { object([("at", Value::number(at)), ("which", input.at("which").clone())]) };
                return response(schedule_text_of(stored, at, usage, deps.clock()), "schedule", data);
            }
            "computer_help_status" => (computer_help_text(deps.downtime(), at, deps.clock()), "computer-help"),
            "question_box" => ("The question box is open. Ask it about the task inbox: status questions are answered from the inbox data without a model.".into(), "question-box"),
            _ => return error("Unknown status tool."),
        };
        response(output, kind, stamp())
    }
}

/// The status tools in registration order.
pub fn status_surface_tools() -> Vec<StatusSurfaceTool> {
    SPECS.iter().map(|spec| StatusSurfaceTool {
        descriptor: object([("risk", Value::text("read")), ("spec", Value::parse(spec).expect("valid status tool spec"))]),
    }).collect()
}

// Tool specs preserve the wire member order, including each input schema.
const SPECS: [&str; 16] = [
    r#"{"name":"my_screen","description":"Opens the user's own screen in the chat: what waits for them (approvals, questions, reviews), answered right there, and today's schedule. Read only.","inputSchema":{"type":"object","properties":{}}}"#,
    r#"{"name":"app_update_status","description":"Shows KesherAI's installed version, whether an update waits for a free moment, and the last rollback. The card has Install when free / Stop waiting.","inputSchema":{"type":"object","properties":{}}}"#,
    r#"{"name":"autonomy_status","description":"Shows the code autonomy loop: open PRs, CI running, merged, needing Roee, the auto-merge rule and the self-release state. The card has Merge / Close and the switches.","inputSchema":{"type":"object","properties":{}}}"#,
    r#"{"name":"stale_move_status","description":"Shows after how many hours a task waiting for Run moves on, the backup chain (GhostCLI → another available agent → Claude by default), and the history line it writes. The card changes the hours and the chain order.","inputSchema":{"type":"object","properties":{}}}"#,
    r#"{"name":"limit_fallback_status","description":"Shows what happens when a provider hits its usage limit: the switch, the order tasks move in, and each provider waiting for its reset (never retried early). The card has the switch and the order.","inputSchema":{"type":"object","properties":{}}}"#,
    r#"{"name":"dispatcher_status","description":"Shows the task dispatcher: on or off, the waiting tasks in its order with the reason for each, and its settings. The card has the on/off switch and the chat with the dispatcher.","inputSchema":{"type":"object","properties":{}}}"#,
    r#"{"name":"agent_board_status","description":"Shows all agent tasks in one place: one status each (working, waiting for you, done, failed, queued), which ones wait for the person and why, and a warning when two active tasks may change the same files. The card opens a task; nothing is changed from it.","inputSchema":{"type":"object","properties":{}}}"#,
    r#"{"name":"task_sensitivity_status","description":"Shows which inbox tasks are sensitive (security words, high risk, a security path or private data) and which are clean, in the order of the work list's categories. Sensitive tasks go only to Claude or the local model; clean ones may go to the external pool. The card filters all / sensitive / clean and can check the labels again; nothing is moved from it.","inputSchema":{"type":"object","properties":{"filter":{"type":"string","enum":["all","sensitive","clean"],"description":"Which tasks to list (default sensitive)."}}}}"#,
    r#"{"name":"task_review_status","description":"Shows what an agent task changed (its branch against its base): the files and a diff per file, on a card with Approve / Reject / Ask for changes. Read only for you: only the owner answers.","inputSchema":{"type":"object","properties":{"task_id":{"type":"string","description":"The task id, e.g. c-20261209-01."}},"required":["task_id"]}}"#,
    r#"{"name":"logs_status","description":"Shows the Logs page: the ignored log patterns that are surging again and the most frequent patterns of a log. The card has Keep ignoring, Stop ignoring and Show lines.","inputSchema":{"type":"object","properties":{}}}"#,
    r#"{"name":"own_network_status","description":"Shows the user's own Tailscale network (tailnet) name: only *.ts.net machines in it count as their own network (a model there is a server, not the cloud). The card changes the name.","inputSchema":{"type":"object","properties":{}}}"#,
    r#"{"name":"processor_status","description":"Shows the models in memory: every llama-server running with its real memory, who loaded it, why and since when, a warning for one that is not KesherAI's, the 'Keep models loaded' switch (off by default) and each model's minutes until unload. The card changes them and stops a process that is not KesherAI's.","inputSchema":{"type":"object","properties":{}}}"#,
    r#"{"name":"device_target_status","description":"Shows which of the user's computers runs heavy work (pictures, video, music, 3D, chat models over 8B): this one, or the strong PC when this one is a laptop on battery or short of graphics memory, with each computer's memory, graphics memory and power. The card has Check again.","inputSchema":{"type":"object","properties":{"kind":{"type":"string","enum":["chat","code","image","video","music","3d"],"description":"The kind of job to route (default image)."}}}}"#,
    r#"{"name":"schedule_status","description":"Shows one of the weekly schedules (rows of days and hours, on/off per row): `which` = autonomous (default: when models on this computer may run by themselves), updates (when a waiting update may install by itself) quiet (when the phone and watch are quiet) or unload (when idle models are unloaded after a minute). Says whether it is active now and when it changes. The card edits the rows, the presets and the switch, without a model turn.","inputSchema":{"type":"object","properties":{"which":{"type":"string","enum":["autonomous","updates","quiet"],"description":"Which schedule (default autonomous)."}}}}"#,
    r#"{"name":"computer_help_status","description":"Shows whether this PC was down lately (for example after a Windows update restart that waited at the sign-in screen) and the owner's own options so Windows finishes an update and signs in by itself (the setting 'Use my sign-in info to automatically finish setting up my device after an update', or an auto sign-in as the owner's own choice). KesherAI never stores or types a Windows password and never changes those settings; the card only explains the steps.","inputSchema":{"type":"object","properties":{}}}"#,
    r#"{"name":"question_box","description":"Opens the question box: one box where the owner asks what runs, what finished, what is stuck, the quotas or a task id and gets the answer from the task inbox data with no model; other questions go to the cheapest model that is already available, and a code change or decision becomes an inbox task. Shows which route answered and why. Read only.","inputSchema":{"type":"object","properties":{}}}"#,
];
