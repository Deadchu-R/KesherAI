//! The host of the "Continue what was running" card ([`crate::resume_board`], UA-22) with its areas
//! ([`crate::resume_sources`], UA-21) and the lead's resume note. The record (`resume.json`) is kesherd's; chats,
//! helpers, the inbox's runs, self-work and engine syncs are the app's and are asked of it. No timer: the switch serves
//! the `/api/resume` routes with it and calls [`ResumeRunner::save`] before a close.

#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use crate::json::Value;
use crate::resume_board::{ResumeBoard, ResumeIo, ResumeSource};
use crate::resume_sources::{ChatDeps, ChatSource, EngineSyncDeps, EngineSyncSource, HelperDeps, HelperSource, InboxDeps, InboxSource, Interrupted, SelfWorkDeps, SelfWorkSource};
use crate::settings_store::write_safe;

use super::app_calls::{object, why, AppCalls};
use super::lead::LeadRunner;
use super::lead_calls::SOON;

struct Record(PathBuf);

impl ResumeIo for Record {
    fn read(&mut self) -> Option<String> {
        std::fs::read_to_string(&self.0).ok()
    }

    fn write(&mut self, text: &str) {
        let _ = write_safe(&self.0, text.as_bytes());
    }
}

/// The app's side of the areas. `failed` notes a question without an answer.
#[derive(Clone)]
struct Areas {
    app: Arc<dyn AppCalls>,
    failed: Arc<AtomicBool>,
}

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

impl Areas {
    fn question(&self, name: &str, op: &str, mut args: Vec<(&str, Value)>) -> Result<Value, String> {
        args.insert(0, ("op", Value::text(op)));
        self.app.ask(name, object(args), SOON).map_err(|e| {
            self.failed.store(true, Ordering::Relaxed);
            why(e)
        })
    }

    fn list(&self, name: &str, op: &str) -> Result<Vec<Value>, String> {
        match self.question(name, op, Vec::new())? {
            Value::Arr(all) => Ok(all),
            _ => Err("KesherAI's answer could not be read.".into()),
        }
    }

    fn word(&self, name: &str, op: &str, id: &str) -> Option<String> {
        self.question(name, op, vec![("id", Value::text(id))]).ok()?.as_str().map(str::to_string)
    }

    fn done(&self, name: &str, op: &str, args: Vec<(&str, Value)>) -> Result<(), String> {
        self.question(name, op, args).map(drop)
    }
}

impl ChatDeps for Areas {
    fn working(&mut self) -> Vec<String> {
        self.list("resume.chat", "working").unwrap_or_default().iter().filter_map(Value::as_str).map(str::to_string).collect()
    }

    fn running_tool(&mut self, id: &str) -> Option<String> {
        self.word("resume.chat", "tool", id)
    }

    fn interrupted(&mut self) -> Result<Vec<Interrupted>, String> {
        let all = self.list("resume.chat", "interrupted")?;
        Ok(all.iter().map(|c| Interrupted { id: text(c, "id"), at: text(c, "at"), stuck: c.get("stuck") == Some(&Value::Bool(true)), minutes: c.get("minutes").and_then(Value::as_f64) }).collect())
    }

    fn resume(&mut self, id: &str, dismiss: bool) -> Result<bool, String> {
        Ok(self.question("resume.chat", "resume", vec![("id", Value::text(id)), ("dismiss", Value::Bool(dismiss))])? == Value::Bool(true))
    }

    fn title(&mut self, id: &str) -> Option<String> {
        self.word("resume.chat", "title", id)
    }

    fn skip(&mut self) -> Option<String> {
        self.question("resume.chat", "skip", Vec::new()).ok()?.as_str().map(str::to_string)
    }
}

impl HelperDeps for Areas {
    fn resumed(&mut self) -> Vec<(String, String, String)> {
        self.list("resume.helper", "resumed").unwrap_or_default().iter().map(|r| (text(r, "id"), text(r, "chatId"), text(r, "title"))).collect()
    }

    fn state(&mut self, id: &str) -> Option<String> {
        self.word("resume.helper", "state", id)
    }

    fn stop(&mut self, id: &str) {
        let _ = self.done("resume.helper", "stop", vec![("id", Value::text(id))]);
    }
}

impl InboxDeps for Areas {
    fn running(&mut self) -> Option<(String, String)> {
        let task = self.question("resume.inbox", "running", Vec::new()).ok()?;
        Some((text(&task, "id"), text(&task, "title"))).filter(|t| !t.0.is_empty())
    }

    fn status(&mut self, id: &str) -> Result<Option<String>, String> {
        Ok(self.question("resume.inbox", "status", vec![("id", Value::text(id))])?.as_str().map(str::to_string))
    }

    fn run_here(&mut self, id: &str) -> Result<(), String> {
        self.done("resume.inbox", "runHere", vec![("id", Value::text(id))])
    }

    fn ask(&mut self, id: &str) -> Result<(), String> {
        self.done("resume.inbox", "ask", vec![("id", Value::text(id))])
    }
}

impl SelfWorkDeps for Areas {
    fn current(&mut self) -> Option<(String, String)> {
        let run = self.question("resume.selfWork", "current", Vec::new()).ok()?;
        Some((text(&run, "status"), text(&run, "goal"))).filter(|r| !r.0.is_empty())
    }

    fn resume(&mut self) -> Result<(), String> {
        self.done("resume.selfWork", "resume", Vec::new())
    }

    fn stop(&mut self) -> Result<(), String> {
        self.done("resume.selfWork", "stop", Vec::new())
    }
}

impl EngineSyncDeps for Areas {
    fn running(&mut self) -> Result<Vec<(String, String)>, String> {
        Ok(self.list("resume.engine", "running")?.iter().map(|s| (text(s, "engine"), text(s, "project"))).collect())
    }

    fn waiting(&mut self, engine: &str, project: &str) -> Result<usize, String> {
        let n = self.question("resume.engine", "waiting", vec![("engine", Value::text(engine)), ("project", Value::text(project))])?;
        n.as_f64().map(|n| n.max(0.0) as usize).ok_or_else(|| "KesherAI's answer could not be read.".into())
    }

    fn sync(&mut self, engine: &str, project: &str) {
        let _ = self.done("resume.engine", "sync", vec![("engine", Value::text(engine)), ("project", Value::text(project))]);
    }
}

/// An area whose item stays on the card when the app did not answer, instead of counting as gone.
struct Steady<S> {
    source: S,
    failed: Arc<AtomicBool>,
}

impl<S: ResumeSource> ResumeSource for Steady<S> {
    fn snapshot(&mut self, reason: &str, now: f64) -> Result<Vec<Value>, String> {
        self.source.snapshot(reason, now)
    }

    fn found(&mut self, saved: &[Value], now: f64) -> Result<Vec<Value>, String> {
        self.source.found(saved, now)
    }

    fn alive(&mut self, item: &Value) -> Result<bool, String> {
        self.failed.store(false, Ordering::Relaxed);
        let alive = self.source.alive(item);
        if self.failed.load(Ordering::Relaxed) { Ok(true) } else { alive }
    }

    fn resume(&mut self, item: &Value, local: bool) -> Result<(), String> {
        self.source.resume(item, local)
    }

    fn discard(&mut self, item: &Value) -> Result<(), String> {
        self.source.discard(item)
    }
}

/// No card item: the lead writes its own note before a close.
struct LeadNote(Arc<Mutex<LeadRunner>>);

impl ResumeSource for LeadNote {
    fn snapshot(&mut self, reason: &str, now: f64) -> Result<Vec<Value>, String> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).before_restart(reason, now);
        Ok(Vec::new())
    }

    fn resume(&mut self, _: &Value, _: bool) -> Result<(), String> {
        Ok(())
    }

    fn discard(&mut self, _: &Value) -> Result<(), String> {
        Ok(())
    }
}

/// The card with its areas.
pub(crate) struct ResumeRunner {
    board: ResumeBoard<dyn ResumeSource + Send>,
    io: Record,
    app: Arc<dyn AppCalls>,
}

impl ResumeRunner {
    /// Of a data folder; `lead` is the lead session when kesherd runs it too.
    pub(crate) fn new(data: &Path, app: Arc<dyn AppCalls>, lead: Option<Arc<Mutex<LeadRunner>>>) -> ResumeRunner {
        let areas = Areas { app: app.clone(), failed: Arc::new(AtomicBool::new(false)) };
        let mut board: ResumeBoard<dyn ResumeSource + Send> = ResumeBoard::empty();
        macro_rules! area {
            ($name:literal, $source:expr) => {
                board.add($name, Box::new(Steady { source: $source, failed: areas.failed.clone() }))
            };
        }
        area!("chat", ChatSource(areas.clone()));
        area!("helper", HelperSource(areas.clone()));
        area!("inbox", InboxSource(areas.clone()));
        area!("self-work", SelfWorkSource(areas.clone()));
        area!("engine-sync", EngineSyncSource(areas.clone()));
        if let Some(lead) = lead {
            board.add("lead", Box::new(LeadNote(lead)));
        }
        ResumeRunner { board, io: Record(data.join("resume.json")), app }
    }

    fn ready(&self) -> Result<(), String> {
        if self.app.connected() { Ok(()) } else { Err("KesherAI is closed.".into()) }
    }

    /// Writes the record before a close (`shutdown`, `update` or `restart`), while the app still answers.
    ///
    /// # Errors
    /// No app.
    pub(crate) fn save(&mut self, reason: &str, now: f64) -> Result<usize, String> {
        self.ready()?;
        Ok(self.board.save(reason, now, &mut self.io))
    }

    /// What the card shows. Without an app nothing is judged gone.
    ///
    /// # Errors
    /// No app.
    pub(crate) fn list(&mut self, now: f64) -> Result<Value, String> {
        self.ready()?;
        Ok(self.board.list(now, &mut self.io))
    }

    /// `continue` or `drop` of one item; `local` is the route's finding that this computer asks. `false`: no such item.
    ///
    /// # Errors
    /// A bad action, no app, or why the area cannot.
    pub(crate) fn act(&mut self, id: &str, action: &str, local: bool, now: f64) -> Result<bool, String> {
        if !["continue", "drop"].contains(&action) {
            return Err("Continue or drop.".into());
        }
        self.ready()?;
        self.board.act(id, action == "continue", local, now, &mut self.io)
    }

    /// Drops every item that waits; the number dropped.
    ///
    /// # Errors
    /// No app.
    pub(crate) fn drop_waiting(&mut self, now: f64) -> Result<usize, String> {
        self.ready()?;
        Ok(self.board.drop_waiting(now, &mut self.io))
    }
}
