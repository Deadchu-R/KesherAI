//! The work loop's own work (`loopWork`, `importResearch`, `feedFromResearch`, `offerWaiting`, `loopSummary` and
//! `gcIdleOnce` of packages/core/src/inbox-runner.ts, and work-loop.ts): change them together. Not built here: the
//! standing "what to research next" task, the savings pass, the design tasks, and filling OpenCode Go's free models.
//! The work folder sweep is [`TaskEngine::tick`]'s.

use super::runs::{number, object};
use super::{locked, set, word, yes, TaskEngine};
use crate::json::Value;
use crate::research_tasks::{goal_for, next_for_executor, parse_research_tasks, same_task, title_key, ResearchTask, Who};
use crate::tasks::api::{QueueExecutor, TaskLines};
use crate::tasks::schedule::hhmm_utc;
use crate::tasks::state::{day, Day, Refusal, State};

/// `LINE_TARGET`: the loop keeps a line at most this long.
const LINE_TARGET: usize = 3;
/// The local hour of the daily summary.
const SUMMARY_HOUR: i64 = 21;
/// A look for new research waits this long after the last.
const RESEARCH_EVERY_MS: f64 = 30.0 * 60_000.0;
/// The most of one report that is read.
const REPORT_BYTES: usize = 512 * 1024;
const FEEDER_MODEL: &str = "Claude Opus 4.6 (Thinking)";

/// The object member `key` of the queue file, made when missing.
fn member<'a>(st: &'a mut State, key: &str) -> &'a mut Value {
    let members = st.parts().0;
    if !members.iter().any(|(k, v)| k == key && matches!(v, Value::Obj(_))) {
        members.retain(|(k, _)| k != key);
        members.push((key.to_string(), Value::Obj(Vec::new())));
    }
    let at = members.iter().position(|(k, _)| k == key).unwrap_or_default();
    &mut members[at].1
}

fn list(v: Option<&Value>) -> Vec<Value> {
    match v {
        Some(Value::Arr(a)) => a.clone(),
        _ => Vec::new(),
    }
}

fn research_task(v: &Value) -> ResearchTask {
    let who = match word(v, "who") {
        "local" => Who::Local,
        "antigravity" => Who::Antigravity,
        _ => Who::Lead,
    };
    let text = |k| word(v, k).to_string();
    ResearchTask { key: text("key"), title: text("title"), body: text("body"), size: text("size"), who, status: text("status"), source: text("source") }
}

fn research_value(t: &ResearchTask) -> Value {
    object(vec![
        ("key", Value::text(&t.key)),
        ("title", Value::text(&t.title)),
        ("body", Value::text(&t.body)),
        ("size", Value::text(&t.size)),
        ("who", Value::text(t.who.name())),
        ("status", Value::text(&t.status)),
        ("source", Value::text(&t.source)),
    ])
}

fn backlog(st: &State) -> Vec<ResearchTask> {
    list(st.member("research").and_then(|r| r.get("backlog"))).iter().map(research_task).collect()
}

impl TaskEngine {
    pub(super) fn loop_work(&self) -> Result<(), Refusal> {
        let settings = self.host.settings();
        if !yes(&settings, "enabled") || matches!(settings.get("loop"), Some(Value::Bool(false))) {
            return Ok(());
        }
        // Each part gets its turn: a research fetch that fails does not stop the summary.
        let mut first = self.import_research();
        self.gc_once();
        first = first.and(self.feed_from_research());
        first = first.and(self.offer_waiting());
        first.and(self.loop_summary())
    }

    /// Reads the research reports on `main` that changed; their new tasks join the backlog.
    fn import_research(&self) -> Result<(), Refusal> {
        let now = self.host.now();
        let due = self.change(|st| {
            let at = st.member("research").and_then(|r| number(r, "at"));
            if at.is_some_and(|at| now - at < RESEARCH_EVERY_MS) {
                return Ok(false);
            }
            let research = member(st, "research");
            for (key, empty) in [("seen", Value::Obj(Vec::new())), ("backlog", Value::Arr(Vec::new())), ("made", Value::Arr(Vec::new()))] {
                if research.get(key).is_none() {
                    set(research, key, empty);
                }
            }
            set(research, "at", Value::number(now));
            Ok(true)
        })?;
        if !due {
            return Ok(());
        }
        let (repo, _) = Self::project(&self.host.settings())?;
        let remote = "refs/remotes/origin/main";
        self.git.git(&repo, &["fetch", "--no-auto-maintenance", "--quiet", "--no-tags", "origin", &format!("+refs/heads/main:{remote}")]);
        let Ok(ls) = self.git.out(&repo, &["ls-tree", remote, "docs/research/"]) else { return Ok(()) };
        let report = |line: &str| {
            let (head, path) = line.trim().split_once('\t')?;
            let mut head = head.split(' ');
            let blob = head.nth(2).filter(|b| (7..=64).contains(&b.len()) && b.bytes().all(|c| c.is_ascii_hexdigit()))?;
            let name = path.strip_prefix("docs/research/")?;
            let plain = name.ends_with(".md") && name != "INDEX.md" && name.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c));
            plain.then(|| (blob.to_string(), path.to_string(), name.to_string()))
        };
        for (blob, path, name) in ls.lines().filter_map(report) {
            let seen = self.change(|st| Ok(st.member("research").and_then(|r| r.get("seen")).map(|s| word(s, &path).to_string())))?;
            if seen.as_deref() == Some(blob.as_str()) {
                continue;
            }
            let Some(body) = self.git.out(&repo, &["cat-file", "blob", &blob]).ok().filter(|b| b.len() <= REPORT_BYTES) else { continue };
            let found = parse_research_tasks(&body, &name);
            self.change(|st| {
                let titles: Vec<String> = st.tasks().iter().map(|t| word(t, "title").to_string()).collect();
                let research = member(st, "research");
                let mut seen = research.get("seen").cloned().unwrap_or(Value::Obj(Vec::new()));
                set(&mut seen, &path, Value::text(&blob));
                set(research, "seen", seen);
                let made = list(research.get("made"));
                let mut rows = list(research.get("backlog"));
                for t in &found {
                    let known = made.iter().any(|m| m.as_str() == Some(t.key.as_str()))
                        || rows.iter().any(|b| word(b, "key") == t.key || same_task(word(b, "title"), &t.title))
                        || titles.iter().any(|x| same_task(x, &t.title) || title_key(x) == title_key(&t.title));
                    if t.status != "done" && !known {
                        rows.push(research_value(t));
                    }
                }
                set(research, "backlog", Value::Arr(rows));
                Ok(())
            })?;
        }
        Ok(())
    }

    /// Antigravity cannot take a task: its quota, every model family's, or today's cap.
    fn antigravity_is_out(&self) -> Result<bool, Refusal> {
        let settings = crate::tasks::schedule::Settings::from_value(&self.host.settings());
        let now = self.host.now();
        let scheduler = locked(&self.scheduler);
        self.change(|st| Ok(scheduler.antigravity_out(st, &settings, now)))
    }

    /// OpenCode Go can take a task: on, connected and under its cap.
    fn opencode_takes(&self) -> Result<bool, Refusal> {
        let settings = self.host.settings();
        let opencode = settings.get("opencode");
        if matches!(opencode.and_then(|o| o.get("enabled")), Some(Value::Bool(false))) || !self.host.coder().is_some_and(|c| c.ready()) {
            return Ok(false);
        }
        let cap = opencode.and_then(|o| number(o, "dailyCap")).unwrap_or(100.0);
        let now = self.host.now();
        self.change(|st| Ok(st.used(Day::Opencode, now) < cap))
    }

    /// Keeps the lines fed from the backlog.
    fn feed_from_research(&self) -> Result<(), Refusal> {
        if self.change(|st| Ok(backlog(st).is_empty()))? {
            return Ok(());
        }
        for (who, executor) in [(Who::Antigravity, "antigravity"), (Who::Local, "local")] {
            let gap = who == Who::Antigravity && self.antigravity_is_out()?;
            if (gap && !self.opencode_takes()?) || (who == Who::Local && self.host.self_work_down()) {
                continue;
            }
            for _ in 0..LINE_TARGET {
                let line = locked(&self.scheduler).lines.line(QueueExecutor::Local).len();
                let next = self.change(|st| {
                    let waiting = |by: &str| st.tasks().iter().filter(|t| word(t, "runBy") == by && word(t, "status") == "waiting" && !(by == "antigravity" && yes(t, "standing"))).count();
                    let waiting = match () {
                        () if gap => waiting("opencode"),
                        () if who == Who::Antigravity => waiting("antigravity"),
                        () => line,
                    };
                    let rows = backlog(st);
                    let next = next_for_executor(&rows, who).filter(|_| waiting < LINE_TARGET).cloned();
                    if let Some(next) = &next {
                        let research = member(st, "research");
                        let left = list(research.get("backlog")).into_iter().filter(|b| word(b, "key") != next.key).collect();
                        set(research, "backlog", Value::Arr(left));
                        let mut made = list(research.get("made"));
                        made.push(Value::text(&next.key));
                        set(research, "made", Value::Arr(made));
                    }
                    Ok(next)
                })?;
                let Some(next) = next else { break };
                // A task that cannot be made or queued stays made (no retry storm); the backlog moves on.
                if let Err(e) = self.feed_one(&next, if gap { "opencode" } else { executor }, gap) {
                    eprintln!("[tasks] the research task {} was not added: {}", next.key, e.error);
                }
            }
        }
        Ok(())
    }

    fn feed_one(&self, next: &ResearchTask, executor: &str, gap: bool) -> Result<(), Refusal> {
        let fields: Vec<(String, String)> = [
            ("title", next.title.clone()),
            ("goal", goal_for(next)),
            ("source", next.source.clone()),
            ("executor", executor.to_string()),
            ("risk", if next.size == "S" { "low" } else { "medium" }.to_string()),
            ("check", "pnpm -s typecheck && pnpm -s lint".to_string()),
            ("size", next.size.clone()),
            ("quiet", "true".to_string()),
        ]
        .map(|(k, v)| (k.to_string(), v))
        .into();
        let task = self.add(&fields)?;
        let id = word(&task, "id").to_string();
        if gap {
            return Ok(());
        }
        if executor == "local" {
            return self.scheduled(|scheduler, st, s, f| scheduler.queue_add(st, s, f, &id, "research loop").map_or(Ok(()), Err));
        }
        self.change(|st| {
            st.set_model(&id, Some(FEEDER_MODEL))?;
            let looped = member(st, "loop");
            let mut offer = list(looped.get("offer"));
            offer.push(Value::text(&id));
            offer.drain(..offer.len().saturating_sub(50));
            set(looped, "offer", Value::Arr(offer));
            Ok(())
        })
    }

    /// The first waiting Antigravity task the loop made gets its Run ask: one ask at a time, each task once.
    fn offer_waiting(&self) -> Result<(), Refusal> {
        if self.antigravity_is_out()? {
            return Ok(());
        }
        self.scheduled(|scheduler, st, s, f| {
            let tasks = st.tasks();
            if tasks.iter().any(|t| word(t, "runBy") == "antigravity" && (t.get("runAsk").is_some() || matches!(word(t, "status"), "running" | "needs-approval"))) {
                return Ok(());
            }
            loop {
                let mut offer = list(st.member("loop").and_then(|l| l.get("offer")));
                let Some(id) = offer.first().and_then(Value::as_str).map(str::to_string) else { return Ok(()) };
                let waits = st.task(&id).is_some_and(|t| word(t, "status") == "waiting" && word(t, "runBy") == "antigravity");
                if waits && !scheduler.starts_by_itself(st, &id, f) && !scheduler.make_ask(st, s, f, &id, None, false) {
                    return Ok(());
                }
                offer.remove(0);
                set(member(st, "loop"), "offer", Value::Arr(offer));
                if st.task(&id).is_some_and(|t| word(t, "status") == "waiting" && t.get("runAsk").is_some()) {
                    return Ok(());
                }
            }
        })
    }

    /// The day's one `git gc --auto`, with no task running.
    fn gc_once(&self) {
        let now = self.host.now();
        let today = day(now + self.host.zone() * 60_000.0);
        let mut last = locked(&self.gc_day);
        if *last == today || !locked(&self.stops).is_empty() {
            return;
        }
        if let Ok((repo, _)) = Self::project(&self.host.settings()) {
            self.git.git(&repo, &["-c", "gc.auto=6700", "-c", "gc.autoDetach=false", "gc", "--auto", "--quiet"]);
            *last = today;
        }
    }

    /// The 21:00 summary on the phone, once a day.
    fn loop_summary(&self) -> Result<(), Refusal> {
        let now = self.host.now();
        let zone = self.host.zone();
        let local = now + zone * 60_000.0;
        let today = day(local);
        if ((local / 3_600_000.0).floor() as i64).rem_euclid(24) < SUMMARY_HOUR {
            return Ok(());
        }
        let settings = crate::tasks::schedule::Settings::from_value(&self.host.settings());
        let lines: Vec<String> = {
            let scheduler = locked(&self.scheduler);
            [QueueExecutor::Antigravity, QueueExecutor::Local].iter().flat_map(|e| scheduler.lines.line(*e)).collect()
        };
        let scheduler = locked(&self.scheduler);
        let said = self.change(|st| {
            if st.member("loop").map(|l| word(l, "summaryDay")) == Some(today.as_str()) {
                return Ok(None);
            }
            let since = st.member("loop").and_then(|l| number(l, "summaryAt")).unwrap_or(now - 24.0 * 3_600_000.0);
            let looped = member(st, "loop");
            set(looped, "summaryDay", Value::text(&today));
            set(looped, "summaryAt", Value::number(now));
            // Until when the loop is paused, if it is: the latest of the reasons.
            let ahead = |v: Option<&Value>| v.and_then(Value::as_f64).filter(|u| *u > now);
            let quota = ahead(st.member("quota").and_then(|q| q.get("until")));
            let ends: Vec<f64> = ["opus", "sonnet", "flash"].iter().filter_map(|k| ahead(st.member("familyUntil").and_then(|u| u.get(k)))).collect();
            let families = (ends.len() == 3).then(|| ends.iter().copied().fold(f64::INFINITY, f64::min));
            let cap = (st.used(Day::Today, now) >= settings.daily_cap).then(|| ((local / 86_400_000.0).floor() + 1.0) * 86_400_000.0 - zone * 60_000.0);
            let paused = [quota, families, cap].into_iter().flatten().reduce(f64::max).filter(|_| !scheduler_off(&settings));
            let tasks = st.tasks();
            let ended = |t: &&Value| number(t, "endedAt").unwrap_or(0.0) >= since;
            let finished = |t: &Value| matches!(word(t, "status"), "done" | "partial");
            let done = tasks.iter().filter(ended).filter(|t| finished(t)).count();
            let failed = tasks.iter().filter(ended).filter(|t| word(t, "status") == "failed").count();
            let review = tasks.iter().filter(|t| yes(t, "pushed") && !yes(t, "merged") && number(t, "endedAt").unwrap_or(0.0) >= since - 6.0 * 86_400_000.0 && finished(t)).count();
            let title = |id: &String| tasks.iter().find(|t| word(t, "id") == id).map(|t| word(t, "title").to_string());
            let rows = backlog(st);
            let next: Vec<String> = lines
                .iter()
                .filter_map(title)
                .chain([Who::Antigravity, Who::Local].iter().filter_map(|w| next_for_executor(&rows, *w).map(|t| t.title.clone())))
                .take(3)
                .map(|s| if s.chars().count() > 60 { format!("{}…", s.chars().take(59).collect::<String>().trim_end()) } else { s })
                .collect();
            Ok(Some((done, failed, review, paused, next)))
        })?;
        drop(scheduler);
        let Some((done, failed, review, paused, next)) = said else { return Ok(()) };
        let clock = paused.map(|u| hhmm_utc(u + zone * 60_000.0));
        let until_en = clock.as_ref().map(|c| format!(" · paused until {c}")).unwrap_or_default();
        let until_he = clock.as_ref().map(|c| format!(" · מושהית עד {c}")).unwrap_or_default();
        let (english, hebrew) = (self.host.english(), self.host.hebrew());
        let title = if english {
            format!("📋 Daily summary: {done} done · {failed} failed · {review} branches to review{until_en}")
        } else {
            format!("📋 סיכום יומי: {done} הושלמו · {failed} נכשלו · {review} ענפים לבדיקה{until_he}")
        };
        let counted = if hebrew {
            format!("היום: {done} הושלמו, {failed} נכשלו, {review} ענפים לבדיקה{until_he}.")
        } else {
            format!("Today: {done} done, {failed} failed, {review} branches to review{until_en}.")
        };
        let both = |he: &str, en: &str| if hebrew { he.to_string() } else if english { en.to_string() } else { format!("{he} / {en}") };
        let then = if next.is_empty() { both("אין עוד משימות בתור.", "Nothing in line.") } else { format!("{}: {}", both("הבא בתור", "Next"), next.join(" · ")) };
        self.host.note(&object(vec![("notify", Value::Str(title)), ("body", Value::Str(format!("{counted}\n{then}"))), ("path", Value::text("#/task-inbox"))]));
        Ok(())
    }
}

/// The loop is not running at all, so it is not "paused".
fn scheduler_off(s: &crate::tasks::schedule::Settings) -> bool {
    !s.enabled || s.paused
}
