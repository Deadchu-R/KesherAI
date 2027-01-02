//! The second model over a run's guard (`RunGuard` with its rescue and watchdog, `stepLine`, `rescuePrompt`,
//! `watchdogPrompt` and `parseWatchVerdict` of packages/core/src/agent-watch.ts, and `startGuard` of inbox-runner.ts):
//! change them together. The hard rules stay in [`Guard`]; here a stall or a repeat may first be answered by one hint
//! (Claude Code, which takes a message while it runs), and every few minutes a small model looks at the latest steps.
//! The models are the app's, asked on their own thread so that Stop and the other limits do not wait for them. Without
//! them the guard stops as before.

use std::path::Path;
use std::sync::mpsc::{channel, Receiver, TryRecvError};
use std::sync::Arc;

use super::review::Helpers;
use super::runs::number;
use super::{locked, set, word, TaskEngine};
use crate::json::Value;
use crate::tasks::claude_run::{collapse, head};
use crate::tasks::watch::{Guard, StopReason, Stopped};
use crate::tasks::worktree::Git;

/// The watchdog looks this often (`LOOK_EVERY_MS`).
const LOOK_EVERY_MS: f64 = 3.0 * 60_000.0;
/// A run this many times over the usual is flagged (`OVER_BASELINE`).
pub(super) const OVER_BASELINE: f64 = 2.0;
/// The step lines kept (`KEEP_LINES`).
const KEEP_LINES: usize = 40;
/// A step with more input than this is told to the watchdog (`HEAVY_STEP_CHARS`).
const HEAVY_STEP_CHARS: usize = 20_000;

fn push_kept(list: &mut Vec<String>, line: String, keep: usize) {
    list.push(line);
    let over = list.len().saturating_sub(keep);
    list.drain(..over);
}

fn args_text(args: &Value) -> String {
    args.as_str().map_or_else(|| args.write(), str::to_string)
}

/// A step as one short line for a model to read (`stepLine`).
fn step_line(tool: &str, args: &Value) -> String {
    let text = args_text(args);
    if text.is_empty() {
        return tool.to_string();
    }
    format!("{tool} {}", head(&collapse(head(&text, 2000)), 120))
}

fn rescue_prompt(goal: &str, reason: &str, steps: &[String]) -> (String, String) {
    let system = "A coding agent seems stuck. Give ONE concrete hint (at most 3 sentences) that would get it moving: a specific next action, file or fix. No preface.";
    let mut lines = vec![format!("Goal: {}", head(goal, 800)), format!("Why it looks stuck: {reason}"), "Its last steps:".to_string()];
    lines.extend(steps[steps.len().saturating_sub(10)..].iter().map(|l| format!("- {l}")));
    (system.to_string(), lines.join("\n"))
}

fn watchdog_prompt(goal: &str, allowed: &[String], steps: &[String], files: &[String], flags: &[String]) -> (String, String) {
    let system = r#"You watch a coding agent. Answer ONLY with JSON: {"state":"ok"|"stuck"|"off-task","why":"<one short sentence>"}. "stuck": it repeats itself, loops on errors, wastes requests (see the flags) or does nothing useful. "off-task": it works on files or things unrelated to the goal. Otherwise "ok". In "why" say what is wasteful, e.g. "re-reading the same large file each step"."#;
    let listed = |list: &[String], n: usize, none: &str| if list.is_empty() { none.to_string() } else { list.iter().take(n).cloned().collect::<Vec<_>>().join(", ") };
    let mut lines = vec![format!("Goal: {}", head(goal, 600)), format!("Allowed paths: {}", listed(allowed, 12, "any")), format!("Files changed now: {}", listed(files, 20, "none"))];
    if !flags.is_empty() {
        lines.push(format!("Usage flags: {}", flags.join("; ")));
    }
    lines.push("Steps since the last look:".to_string());
    lines.extend(steps[steps.len().saturating_sub(25)..].iter().map(|l| format!("- {l}")));
    (system.to_string(), lines.join("\n"))
}

/// The watchdog's `{state, why}`, possibly inside other text; anything else counts as `ok` (`parseWatchVerdict`).
fn parse_verdict(text: &str) -> Option<(&'static str, String)> {
    let json = &text[text.find('{')?..=text.rfind('}')?];
    let v = Value::parse(json)?;
    let state = v.get("state").and_then(Value::as_str)?;
    let state = ["ok", "stuck", "off-task"].into_iter().find(|s| *s == state)?;
    Some((state, head(&collapse(v.get("why").and_then(Value::as_str).unwrap_or_default()), 200).to_string()))
}

/// The files changed in a work folder, as the watchdog is told them.
pub(super) fn changed_files(git: &dyn Git, dir: &Path) -> Vec<String> {
    let status = git.out(dir, &["status", "--porcelain"]).unwrap_or_default();
    status.lines().filter(|l| !l.trim().is_empty()).map(|l| l.get(3..).unwrap_or_default().trim().to_string()).take(40).collect()
}

/// What the second model is asked with, for one run.
pub(super) struct Second {
    pub helpers: Arc<dyn Helpers>,
    /// The task's title and goal.
    pub goal: String,
    pub allowed: Vec<String>,
    /// A hint may be sent into the run (Claude Code).
    pub hints: bool,
    /// The task's text may go to a service that may train.
    pub can_train: bool,
    /// The usual count of requests for this executor and size, when the usage log has enough runs.
    pub usual: Option<f64>,
}

/// What an answer of the second model asks for.
#[derive(Debug, PartialEq)]
pub(super) enum Answer {
    /// A line for the task's watch log.
    Log(String),
    /// The watchdog saw it work on something else (the reviewer is told).
    OffTask(String),
    /// Send this into the run, then call [`Overseer::sent`]; a run that takes no message any more stops for `limit`.
    Hint { text: String, model: String, limit: Option<StopReason> },
    /// Stop the run.
    Stop(StopReason),
}

type Reply = Option<(String, String)>;

/// The guard of one run and what may answer it before it stops the run.
pub(super) struct Overseer {
    pub guard: Guard,
    second: Option<Second>,
    lines: Vec<String>,
    unseen: Vec<String>,
    flags: Vec<String>,
    looked: f64,
    look: Option<Receiver<Option<String>>>,
    /// The hint being asked for, and the limit that waits for it (`None`: the watchdog's worry).
    rescue: Option<(Option<StopReason>, Receiver<Reply>)>,
    rescued: bool,
    steps: f64,
    /// Said once, when the run is far over the usual.
    over: Option<String>,
    told_over: bool,
}

impl Overseer {
    pub(super) fn new(guard: Guard, second: Option<Second>, now: f64) -> Self {
        Overseer { guard, second, lines: Vec::new(), unseen: Vec::new(), flags: Vec::new(), looked: now, look: None, rescue: None, rescued: false, steps: 0.0, over: None, told_over: false }
    }

    /// Records one step; what comes back stops the run.
    pub(super) fn step(&mut self, tool: &str, args: &Value, now: f64) -> Option<Stopped> {
        if self.second.is_some() {
            self.steps += 1.0;
            let usual = self.second.as_ref().and_then(|s| s.usual).filter(|u| !self.told_over && *u > 0.0 && self.steps > u * OVER_BASELINE);
            if let Some(usual) = usual {
                self.told_over = true;
                let said = format!("Over the usual: {} requests, over {OVER_BASELINE}x the usual {usual} for this size", self.steps);
                push_kept(&mut self.flags, said.clone(), 5);
                self.over = Some(said);
            }
            let size = args_text(args).encode_utf16().count();
            if size > HEAVY_STEP_CHARS {
                push_kept(&mut self.flags, format!("Heavy step: {tool} ({size} characters of input)"), 5);
            }
            let line = step_line(tool, args);
            push_kept(&mut self.lines, line.clone(), KEEP_LINES);
            push_kept(&mut self.unseen, line, KEEP_LINES);
        }
        let stopped = self.guard.step(tool, args, now)?;
        self.reached(stopped)
    }

    /// Looks at the clock and the work folder, and asks the watchdog when it is due. `quiet`: no model may be asked now.
    pub(super) fn tick(&mut self, now: f64, quiet: bool, fingerprint: &mut dyn FnMut() -> String, files: &mut dyn FnMut() -> Vec<String>) -> Option<Stopped> {
        if let Some(stopped) = self.guard.tick(now, false, fingerprint) {
            return self.reached(stopped);
        }
        let second = self.second.as_ref()?;
        if self.rescue.is_none() && self.look.is_none() && now - self.looked >= LOOK_EVERY_MS {
            self.looked = now;
            let flags = std::mem::take(&mut self.flags);
            let steps = std::mem::take(&mut self.unseen);
            if !quiet && !steps.is_empty() {
                let (system, prompt) = watchdog_prompt(&second.goal, &second.allowed, &steps, &files(), &flags);
                let (helpers, (send, receive)) = (Arc::clone(&second.helpers), channel());
                std::thread::spawn(move || {
                    let _ = send.send(helpers.look(&system, &prompt));
                });
                self.look = Some(receive);
            }
        }
        None
    }

    /// A limit was reached: a stall or a repeat may first be answered by a hint; the others stop at once.
    fn reached(&mut self, stopped: Stopped) -> Option<Stopped> {
        let worry = match stopped.reason {
            StopReason::Stall => "stall",
            StopReason::Repeat => "repeat",
            _ => return Some(stopped),
        };
        if self.rescue.is_none() && !self.ask_hint(Some(stopped.reason), worry) {
            return Some(stopped);
        }
        // Watched on while the hint is asked for.
        self.guard.carry_on(stopped.reason);
        None
    }

    /// Asks for the run's one hint; false when this run may not have one.
    fn ask_hint(&mut self, limit: Option<StopReason>, reason: &str) -> bool {
        let Some(second) = self.second.as_ref().filter(|s| s.hints && !self.rescued) else { return false };
        let (system, prompt) = rescue_prompt(&second.goal, reason, &self.lines);
        let (helpers, can_train) = (Arc::clone(&second.helpers), second.can_train);
        let (send, receive) = channel();
        std::thread::spawn(move || {
            let answer = helpers.ask(&system, &prompt, can_train).ok();
            let hint = answer.map(|(text, model)| (head(text.trim(), 800).to_string(), model)).filter(|(text, _)| !text.is_empty());
            let _ = send.send(hint);
        });
        self.rescue = Some((limit, receive));
        true
    }

    /// What the models have answered since the last call.
    pub(super) fn answers(&mut self) -> Vec<Answer> {
        let mut out = Vec::new();
        out.extend(self.over.take().map(Answer::Log));
        if let Some(look) = &self.look {
            match look.try_recv() {
                Err(TryRecvError::Empty) => {}
                answer => {
                    self.look = None;
                    let verdict = answer.ok().flatten().and_then(|text| parse_verdict(&text));
                    if let Some((state, why)) = verdict.filter(|v| v.0 != "ok") {
                        let said = if why.is_empty() { String::new() } else { format!(" — {why}") };
                        out.push(Answer::Log(format!("Watchdog: {state}{said}")));
                        if state == "off-task" {
                            out.push(Answer::OffTask(if why.is_empty() { "worked on something unrelated".to_string() } else { why }));
                        }
                        // A worry is no limit: without a hint the run just goes on.
                        if self.rescue.is_none() {
                            self.ask_hint(None, state);
                        }
                    }
                }
            }
        }
        if let Some((limit, receive)) = &self.rescue {
            let limit = *limit;
            match receive.try_recv() {
                Err(TryRecvError::Empty) => {}
                answer => {
                    self.rescue = None;
                    match answer.ok().flatten() {
                        Some((text, model)) => out.push(Answer::Hint { text, model, limit }),
                        None => out.extend(limit.map(Answer::Stop)),
                    }
                }
            }
        }
        out
    }

    /// The hint went into the run: one more stall window. The line for the watch log.
    pub(super) fn sent(&mut self, text: &str, model: &str, now: f64) -> String {
        self.rescued = true;
        self.guard.rescue(now);
        let first = text.split(['\r', '\n']).next().unwrap_or_default();
        format!("Rescued by {model}: {}", head(first, 160))
    }

    /// Whether a model is still being asked.
    #[cfg(test)]
    fn asking(&self) -> bool {
        self.look.is_some() || self.rescue.is_some()
    }
}

impl TaskEngine {
    /// The second model of a run of this task; `None` with no app to ask.
    pub(super) fn second_for(&self, task: &Value, hints: bool, can_train: bool) -> Option<Second> {
        let allowed = match task.get("allowedPaths") {
            Some(Value::Arr(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
            _ => Vec::new(),
        };
        let size = match task {
            Value::Obj(members) => crate::tasks::sensitivity::task_size(&crate::tasks::task_file::view(members)),
            _ => String::new(),
        };
        let usual = self.usual_requests(word(task, "runBy"), &size);
        Some(Second { helpers: self.host.helpers()?, goal: format!("{}\n{}", word(task, "title"), word(task, "goal")), allowed, hints, can_train, usual })
    }

    /// A line of the guard on the running task (`watchLog`, the last 30).
    pub(super) fn watch_log(&self, id: &str, line: &str) {
        let entry = Value::Obj(vec![("at".into(), Value::number(self.host.now())), ("text".into(), Value::text(line))]);
        let written = self.queue.change(id, |t| {
            if word(t, "status") != "running" {
                return false;
            }
            let mut log = match t.get("watchLog") {
                Some(Value::Arr(a)) => a.clone(),
                _ => Vec::new(),
            };
            log.push(entry);
            set(t, "watchLog", Value::Arr(log.split_off(log.len().saturating_sub(30))));
            true
        });
        // A log line that cannot be saved does not end or hold the run.
        if let Err(e) = written {
            eprintln!("[tasks] {id}: the watch log was not saved: {e}");
        }
        let (event, level) = if line.starts_with("Rescued") { ("rescue", "info") } else { ("anomaly", "warning") };
        self.log_run(id, event, level, Vec::new(), line);
    }

    /// Acts on what the models answered: the lines are kept; the hint to send and the stop to make come back.
    pub(super) fn heed(&self, id: &str, over: &mut Overseer, takes_hint: bool) -> (Option<String>, Option<Stopped>) {
        let (mut hint, mut stop) = (None, None);
        for answer in over.answers() {
            match answer {
                Answer::Log(line) => self.watch_log(id, &line),
                Answer::OffTask(why) => {
                    if let Ok(started) = self.task(id).map(|t| number(&t, "startedAt").unwrap_or(0.0)) {
                        locked(&self.off_task).insert(id.to_string(), (started, why));
                    }
                }
                Answer::Hint { text, model, .. } if takes_hint => {
                    let line = over.sent(&text, &model, self.host.now());
                    self.watch_log(id, &line);
                    hint = Some(text);
                }
                Answer::Hint { limit, .. } => stop = stop.or(limit.map(|reason| Stopped { reason, log: None })),
                Answer::Stop(reason) => stop = stop.or(Some(Stopped { reason, log: None })),
            }
        }
        (hint, stop)
    }

    /// What the watchdog said of this run when it saw it work on something else.
    pub(super) fn off_task_of(&self, id: &str, task: &Value) -> Option<String> {
        let started = number(task, "startedAt").unwrap_or(0.0);
        locked(&self.off_task).get(id).filter(|(at, _)| *at == started).map(|(_, why)| why.clone())
    }
}

/// Replays `tools/identity/fixtures/task-watchdog.ts`: what `RunGuard` asks and does.
#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;
    use crate::tasks::watch::limits_for;

    #[derive(Default)]
    struct Scripted {
        rescue: Mutex<Vec<Value>>,
        look: Mutex<Vec<Value>>,
        asks: Mutex<Vec<(String, String)>>,
    }

    fn next(list: &Mutex<Vec<Value>>) -> Option<String> {
        let mut list = list.lock().unwrap();
        (!list.is_empty()).then(|| list.remove(0)).and_then(|v| v.as_str().map(str::to_string))
    }

    impl Helpers for Scripted {
        fn ask(&self, system: &str, prompt: &str, _: bool) -> Result<(String, String), String> {
            self.asks.lock().unwrap().push((system.into(), prompt.into()));
            next(&self.rescue).map(|text| (text, "helper".to_string())).ok_or_else(|| "none".into())
        }
        fn look(&self, system: &str, prompt: &str) -> Option<String> {
            self.asks.lock().unwrap().push((system.into(), prompt.into()));
            next(&self.look)
        }
    }

    fn items(v: Option<&Value>) -> Vec<Value> {
        match v {
            Some(Value::Arr(a)) => a.clone(),
            _ => Vec::new(),
        }
    }

    fn entry(key: &str, text: &str) -> Value {
        Value::Obj(vec![(key.into(), Value::text(text))])
    }

    fn stop(out: &mut Vec<Value>, stopped: Stopped) {
        out.extend(stopped.log.iter().map(|l| entry("log", l)));
        let reason = match stopped.reason {
            StopReason::Stall => "stall",
            StopReason::Repeat => "repeat",
            StopReason::Budget => "budget",
            StopReason::Ceiling => "ceiling",
            StopReason::Danger => "danger",
        };
        out.push(entry("stop", reason));
    }

    #[test]
    fn the_recorded_guard_runs_replay() {
        let recorded = include_str!("../../../tests/fixtures/task-watchdog.jsonl");
        for line in recorded.lines() {
            let case = Value::parse(line).unwrap();
            let name = case.get("name").and_then(Value::as_str).unwrap();
            let yes = |key: &str| matches!(case.get(key), Some(Value::Bool(true)));
            let models = Arc::new(Scripted { rescue: Mutex::new(items(case.get("rescue"))), look: Mutex::new(items(case.get("look"))), ..Scripted::default() });
            let second = Second { helpers: models.clone(), goal: "Add a clear button\nAdd a \"Clear all\" button.".into(), allowed: vec!["apps/**".into(), "docs/**".into()], hints: yes("hints"), can_train: false, usual: None };
            let most = case.get("settings").and_then(|s| s.get("maxRequests")).and_then(Value::as_f64);
            let mut over = Overseer::new(Guard::new(limits_for(0.0, None, None, most), "/w", false, 0.0), Some(second), 0.0);
            let (mut now, mut out, mut off, mut stopped) = (0.0, Vec::new(), Value::Null, false);
            for op in items(case.get("ops")) {
                let op = items(Some(&op));
                let first = match op[0].as_str().unwrap() {
                    "advance" => {
                        now += op[1].as_f64().unwrap();
                        None
                    }
                    _ if stopped => None,
                    "step" => over.step(op[1].as_str().unwrap(), &op[2], now),
                    _ => over.tick(now, false, &mut || "same".into(), &mut || vec!["apps/a.ts".into()]),
                };
                if let Some(s) = first {
                    stopped = true;
                    stop(&mut out, s);
                }
                while !stopped {
                    let waiting = over.asking();
                    for answer in over.answers() {
                        match answer {
                            Answer::Log(line) => out.push(entry("log", &line)),
                            Answer::OffTask(why) => off = Value::Str(why),
                            Answer::Hint { text, model, limit } => {
                                if yes("closed") {
                                    if let Some(reason) = limit {
                                        stopped = true;
                                        stop(&mut out, Stopped { reason, log: None });
                                    }
                                } else {
                                    out.push(entry("hint", &text));
                                    let line = over.sent(&text, &model, now);
                                    out.push(entry("log", &line));
                                }
                            }
                            Answer::Stop(reason) => {
                                stopped = true;
                                stop(&mut out, Stopped { reason, log: None });
                            }
                        }
                    }
                    if !waiting {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(1));
                }
            }
            let asks = models.asks.lock().unwrap().iter().map(|(s, p)| Value::Obj(vec![("system".into(), Value::text(s)), ("prompt".into(), Value::text(p))])).collect();
            assert_eq!(Value::Arr(out).write(), case.get("out").unwrap().write(), "{name}: what it did");
            assert_eq!(Value::Arr(asks).write(), case.get("asks").unwrap().write(), "{name}: what it asked");
            assert_eq!(off.write(), case.get("offTask").unwrap().write(), "{name}: off task");
        }
    }

    #[test]
    fn a_look_is_asked_every_three_minutes_with_the_new_steps_and_only_a_worry_is_answered() {
        let worry = Value::text("Well: {\"state\":\"off-task\",\"why\":\"edits  the docs\"}");
        let models = Arc::new(Scripted { look: Mutex::new(vec![worry]), ..Scripted::default() });
        let second = Second { helpers: models.clone(), goal: "Fix it\nThe bug.".into(), allowed: vec!["apps/**".into()], hints: false, can_train: false, usual: None };
        let mut over = Overseer::new(Guard::new(limits_for(0.0, None, None, None), "/w", false, 0.0), Some(second), 0.0);
        let look = |over: &mut Overseer, now: f64| assert!(over.tick(now, false, &mut || "same".into(), &mut || vec!["docs/a.md".into()]).is_none());
        look(&mut over, LOOK_EVERY_MS);
        assert!(!over.asking(), "no steps, nothing to look at");
        assert!(over.step("Read", &Value::parse(r#"{"file_path":"docs/a.md"}"#).unwrap(), LOOK_EVERY_MS).is_none());
        look(&mut over, LOOK_EVERY_MS + 1.0);
        assert!(!over.asking(), "not yet again");
        look(&mut over, 2.0 * LOOK_EVERY_MS);
        assert!(over.asking());
        let mut said = Vec::new();
        while over.asking() {
            said.extend(over.answers());
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert_eq!(said, [Answer::Log("Watchdog: off-task — edits the docs".into()), Answer::OffTask("edits the docs".into())]);
        let asked = models.asks.lock().unwrap().remove(0).1;
        assert_eq!(asked, "Goal: Fix it\nThe bug.\nAllowed paths: apps/**\nFiles changed now: docs/a.md\nSteps since the last look:\n- Read {\"file_path\":\"docs/a.md\"}");
        assert!(parse_verdict(r#"{"state":"ok","why":""}"#).is_some_and(|v| v.0 == "ok") && parse_verdict("rambling").is_none());
    }
}
