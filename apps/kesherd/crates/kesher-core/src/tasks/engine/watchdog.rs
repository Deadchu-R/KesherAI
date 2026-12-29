//! The watchdog's look at a Claude Code run, for the reviewer's "off task" note (`watchdogPrompt`, `parseWatchVerdict`,
//! `stepLine` and the `look` of `RunGuard.tick` of packages/core/src/agent-watch.ts): change them together. It stops
//! nothing. Not built: the rescue hint and the usage flags.

use std::sync::mpsc::{channel, Receiver, TryRecvError};
use std::sync::Arc;

use super::Helpers;
use crate::json::Value;
use crate::tasks::claude_run::{collapse, head};

/// How often the watchdog looks.
const LOOK_EVERY_MS: f64 = 3.0 * 60_000.0;
/// The step lines kept for one look.
const KEEP_LINES: usize = 40;
const SYSTEM: &str = r#"You watch a coding agent. Answer ONLY with JSON: {"state":"ok"|"stuck"|"off-task","why":"<one short sentence>"}. "stuck": it repeats itself, loops on errors, wastes requests (see the flags) or does nothing useful. "off-task": it works on files or things unrelated to the goal. Otherwise "ok". In "why" say what is wasteful, e.g. "re-reading the same large file each step"."#;

/// What a look said when it was not `ok`.
pub(super) struct Verdict {
    pub(super) off_task: bool,
    pub(super) why: String,
}

impl Verdict {
    /// The line of the task's history.
    pub(super) fn line(&self) -> String {
        let state = if self.off_task { "off-task" } else { "stuck" };
        if self.why.is_empty() { format!("Watchdog: {state}") } else { format!("Watchdog: {state} — {}", self.why) }
    }
}

/// The small model's answer; anything else counts as `ok`.
fn parse(text: &str) -> Option<Verdict> {
    let v = Value::parse(&text[text.find('{')?..=text.rfind('}')?])?;
    let off_task = match v.get("state").and_then(Value::as_str)? {
        "off-task" => true,
        "stuck" => false,
        _ => return None,
    };
    let why = v.get("why").and_then(Value::as_str).unwrap_or_default();
    Some(Verdict { off_task, why: head(&collapse(why), 200).to_string() })
}

/// The looks of one run. A model is slow, so it is asked on its own thread and its answer taken at a later poll.
pub(super) struct Looks {
    goal: String,
    paths: String,
    unseen: Vec<String>,
    looked: f64,
    waiting: Option<Receiver<Option<String>>>,
}

impl Looks {
    pub(super) fn new(task: &Value, now: f64) -> Looks {
        let word = |k: &str| task.get(k).and_then(Value::as_str).unwrap_or_default();
        let paths: Vec<&str> = match task.get("allowedPaths") {
            Some(Value::Arr(a)) => a.iter().take(12).filter_map(Value::as_str).collect(),
            _ => Vec::new(),
        };
        let goal = head(&format!("{}\n{}", word("title"), word("goal")), 600).to_string();
        Looks { goal, paths: paths.join(", "), unseen: Vec::new(), looked: now, waiting: None }
    }

    /// One step the agent took.
    pub(super) fn step(&mut self, tool: &str, args: &Value) {
        let args = match args {
            Value::Null => String::new(),
            Value::Str(s) => s.clone(),
            other => other.write(),
        };
        let short = head(&collapse(head(&args, 4000)), 120).to_string();
        self.unseen.push(if short.is_empty() { tool.to_string() } else { format!("{tool} {short}") });
        self.unseen.drain(..self.unseen.len().saturating_sub(KEEP_LINES));
    }

    /// The answer of the last look, once it came.
    pub(super) fn answer(&mut self) -> Option<Verdict> {
        match self.waiting.as_ref()?.try_recv() {
            Err(TryRecvError::Empty) => None,
            got => {
                self.waiting = None;
                got.ok().flatten().and_then(|text| parse(&text))
            }
        }
    }

    /// Whether it is time to look again.
    pub(super) fn due(&mut self, now: f64) -> bool {
        if self.waiting.is_some() || now - self.looked < LOOK_EVERY_MS {
            return false;
        }
        self.looked = now;
        !self.unseen.is_empty()
    }

    /// Asks about the steps since the last look. `files`: the changed paths now.
    pub(super) fn look(&mut self, helpers: Arc<dyn Helpers>, files: &[String]) {
        let steps = std::mem::take(&mut self.unseen);
        let changed: Vec<&str> = files.iter().take(20).map(String::as_str).collect();
        let mut lines = vec![
            format!("Goal: {}", self.goal),
            format!("Allowed paths: {}", if self.paths.is_empty() { "any" } else { &self.paths }),
            format!("Files changed now: {}", if changed.is_empty() { "none".to_string() } else { changed.join(", ") }),
            "Steps since the last look:".to_string(),
        ];
        lines.extend(steps[steps.len().saturating_sub(25)..].iter().map(|l| format!("- {l}")));
        let prompt = lines.join("\n");
        let (send, receive) = channel();
        self.waiting = Some(receive);
        std::thread::spawn(move || {
            // The run may be over by now: nobody waits then.
            let _ = send.send(helpers.look(SYSTEM, &prompt));
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[derive(Default)]
    struct Small(Mutex<Vec<String>>);

    impl Helpers for Small {
        fn ask(&self, _: &str, _: &str, _: bool) -> Result<(String, String), String> {
            Err("not asked".into())
        }

        fn look(&self, _: &str, prompt: &str) -> Option<String> {
            self.0.lock().unwrap().push(prompt.to_string());
            Some("Well: {\"state\":\"off-task\",\"why\":\"edits  the docs\"}".into())
        }
    }

    #[test]
    fn a_look_is_asked_every_three_minutes_with_the_new_steps_and_only_a_worry_is_answered() {
        let task = Value::parse(r#"{"title":"Fix it","goal":"The bug.","allowedPaths":["apps/**"]}"#).unwrap();
        let small = Arc::new(Small::default());
        let mut looks = Looks::new(&task, 0.0);
        assert!(!looks.due(LOOK_EVERY_MS), "no steps, nothing to look at");
        looks.step("Read", &Value::parse(r#"{"file_path":"docs/a.md"}"#).unwrap());
        assert!(!looks.due(LOOK_EVERY_MS + 1.0), "not yet again");
        assert!(looks.due(2.0 * LOOK_EVERY_MS));
        looks.look(small.clone(), &["docs/a.md".to_string()]);
        let verdict = loop {
            if let Some(v) = looks.answer() {
                break v;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        };
        assert!(verdict.off_task);
        assert_eq!(verdict.line(), "Watchdog: off-task — edits the docs");
        let asked = small.0.lock().unwrap().remove(0);
        assert_eq!(asked, "Goal: Fix it\nThe bug.\nAllowed paths: apps/**\nFiles changed now: docs/a.md\nSteps since the last look:\n- Read {\"file_path\":\"docs/a.md\"}");
        assert!(parse(r#"{"state":"ok","why":""}"#).is_none() && parse("rambling").is_none());
    }
}
