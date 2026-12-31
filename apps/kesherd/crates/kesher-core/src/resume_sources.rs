//! The areas of the "Continue what was running" card, ported from `packages/core/src/resume-sources.ts` (library only,
//! nothing calls it yet). Each area is built from a small trait of the few things it needs.

use crate::json::Value;
use crate::resume_board::{chat_kind_for_tool, set, str_of, ResumeSource};
use kesher_base::date::iso;
use kesher_base::js::head;

fn item(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// A chat turn a close stopped.
pub struct Interrupted {
    pub id: String,
    pub at: String,
    /// "Stop what is stuck" stopped it.
    pub stuck: bool,
    pub minutes: Option<f64>,
}

/// What the chat area needs.
pub trait ChatDeps {
    /// Chats working right now.
    fn working(&mut self) -> Vec<String>;
    /// The tool a working chat is in.
    fn running_tool(&mut self, id: &str) -> Option<String>;
    /// Chats a close stopped.
    fn interrupted(&mut self) -> Result<Vec<Interrupted>, String>;
    /// Continues one, or only takes it off the list; false when it no longer waits.
    fn resume(&mut self, id: &str, dismiss: bool) -> Result<bool, String>;
    fn title(&mut self, id: &str) -> Option<String>;
    /// A chat another area brings back by itself.
    fn skip(&mut self) -> Option<String>;
}

/// Chat turns cut off in the middle.
pub struct ChatSource<D>(pub D);

impl<D: ChatDeps> ChatSource<D> {
    fn make(&mut self, id: &str, at: &str, tool: Option<&str>) -> Value {
        let tool = tool.filter(|t| !t.is_empty());
        let title = self.0.title(id).filter(|t| !t.is_empty()).unwrap_or_else(|| id.to_string());
        let mut members = vec![
            ("id", Value::text(format!("chat:{id}"))),
            ("source", Value::text("chat")),
            ("kind", Value::text(chat_kind_for_tool(tool))),
            ("title", Value::text(head(&title, 200))),
        ];
        if let Some(tool) = tool {
            members.push(("detail", Value::text(head(tool, 100))));
        }
        members.extend([("at", Value::text(at)), ("auto", Value::Bool(false)), ("link", Value::text(format!("#/c/{id}"))), ("ref", Value::text(id))]);
        item(members)
    }
}

impl<D: ChatDeps> ResumeSource for ChatSource<D> {
    fn snapshot(&mut self, _: &str, now: f64) -> Result<Vec<Value>, String> {
        let mut out = Vec::new();
        for id in self.0.working() {
            if self.0.skip().as_deref() != Some(id.as_str()) {
                let tool = self.0.running_tool(&id);
                out.push(self.make(&id, &iso(now), tool.as_deref()));
            }
        }
        Ok(out)
    }

    fn found(&mut self, _: &[Value], _: f64) -> Result<Vec<Value>, String> {
        let mut out = Vec::new();
        for x in self.0.interrupted()? {
            if self.0.skip().as_deref() == Some(x.id.as_str()) {
                continue;
            }
            let mut made = self.make(&x.id, &x.at, None);
            if x.stuck {
                let minutes = x.minutes.filter(|m| *m != 0.0 && !m.is_nan()).unwrap_or(15.0);
                set(&mut made, "detail", Value::text(format!("Stopped: no progress for {} min", Value::number(minutes).write())));
            }
            out.push(made);
        }
        Ok(out)
    }

    fn alive(&mut self, i: &Value) -> Result<bool, String> {
        Ok(self.0.interrupted()?.iter().any(|x| x.id == str_of(i, "ref")))
    }

    fn resume(&mut self, i: &Value, _: bool) -> Result<(), String> {
        if self.0.resume(str_of(i, "ref"), false)? {
            Ok(())
        } else {
            Err("This chat is no longer waiting to continue.".to_string())
        }
    }

    fn discard(&mut self, i: &Value) -> Result<(), String> {
        self.0.resume(str_of(i, "ref"), true).map(|_| ())
    }
}

/// What the helper area needs.
pub trait HelperDeps {
    /// The runs that went on by themselves after the start: (id, chat id, title).
    fn resumed(&mut self) -> Vec<(String, String, String)>;
    /// A run's state now.
    fn state(&mut self, id: &str) -> Option<String>;
    fn stop(&mut self, id: &str);
}

/// Background helpers a close stopped: they already continue by themselves.
pub struct HelperSource<D>(pub D);

impl<D: HelperDeps> HelperSource<D> {
    fn going(&mut self, id: &str) -> bool {
        matches!(self.0.state(id).as_deref(), Some("waiting" | "asking" | "running"))
    }
}

impl<D: HelperDeps> ResumeSource for HelperSource<D> {
    fn found(&mut self, _: &[Value], now: f64) -> Result<Vec<Value>, String> {
        let mut out = Vec::new();
        for (id, chat, title) in self.0.resumed() {
            if self.going(&id) {
                out.push(item(vec![
                    ("id", Value::text(format!("helper:{id}"))),
                    ("source", Value::text("helper")),
                    ("kind", Value::text("helper")),
                    ("title", Value::text(head(&title, 200))),
                    ("at", Value::text(iso(now))),
                    ("auto", Value::Bool(true)),
                    ("link", Value::text(format!("#/c/{chat}"))),
                    ("ref", Value::text(id)),
                ]));
            }
        }
        Ok(out)
    }

    fn alive(&mut self, i: &Value) -> Result<bool, String> {
        Ok(self.going(str_of(i, "ref")))
    }

    fn resume(&mut self, _: &Value, _: bool) -> Result<(), String> {
        Ok(())
    }

    fn discard(&mut self, i: &Value) -> Result<(), String> {
        self.0.stop(str_of(i, "ref"));
        Ok(())
    }
}

/// What the task inbox area needs.
pub trait InboxDeps {
    /// The running task: (id, title).
    fn running(&mut self) -> Option<(String, String)>;
    /// A task's status now (`None`: gone).
    fn status(&mut self, id: &str) -> Result<Option<String>, String>;
    /// Runs it on this computer (the user's Run).
    fn run_here(&mut self, id: &str) -> Result<(), String>;
    /// Asks the user on the phone.
    fn ask(&mut self, id: &str) -> Result<(), String>;
}

/// The task inbox run a close cut off.
pub struct InboxSource<D>(pub D);

impl<D: InboxDeps> ResumeSource for InboxSource<D> {
    fn snapshot(&mut self, _: &str, now: f64) -> Result<Vec<Value>, String> {
        Ok(self
            .0
            .running()
            // An empty id: the engine could not be asked, so there is no task to offer.
            .filter(|(id, _)| !id.is_empty())
            .map(|(id, title)| {
                item(vec![
                    ("id", Value::text(format!("inbox:{id}"))),
                    ("source", Value::text("inbox")),
                    ("kind", Value::text("inbox")),
                    ("title", Value::text(head(&title, 200))),
                    ("at", Value::text(iso(now))),
                    ("auto", Value::Bool(false)),
                    ("link", Value::text("#/task-inbox")),
                    ("ref", Value::text(id)),
                ])
            })
            .into_iter()
            .collect())
    }

    fn alive(&mut self, i: &Value) -> Result<bool, String> {
        let status = self.0.status(str_of(i, "ref")).ok().flatten();
        Ok(matches!(status.as_deref(), Some("failed" | "partial" | "waiting" | "deferred-quota")))
    }

    fn resume(&mut self, i: &Value, local: bool) -> Result<(), String> {
        let id = str_of(i, "ref");
        if local {
            self.0.run_here(id)
        } else {
            self.0.ask(id)
        }
    }

    fn discard(&mut self, _: &Value) -> Result<(), String> {
        Ok(())
    }
}

/// What the self-work area needs.
pub trait SelfWorkDeps {
    /// The run now: (status, goal).
    fn current(&mut self) -> Option<(String, String)>;
    fn resume(&mut self) -> Result<(), String>;
    fn stop(&mut self) -> Result<(), String>;
}

/// Self-work a close cut off.
pub struct SelfWorkSource<D>(pub D);

impl<D: SelfWorkDeps> SelfWorkSource<D> {
    fn going(&mut self) -> bool {
        self.0.current().is_some_and(|(status, _)| status == "running" || status == "waiting")
    }
}

impl<D: SelfWorkDeps> ResumeSource for SelfWorkSource<D> {
    fn snapshot(&mut self, _: &str, now: f64) -> Result<Vec<Value>, String> {
        let Some((_, goal)) = self.0.current() else { return Ok(Vec::new()) };
        if !self.going() {
            return Ok(Vec::new());
        }
        let title = Some(head(goal.split('\n').next().unwrap_or(""), 200)).filter(|t| !t.is_empty()).unwrap_or("Self-work");
        Ok(vec![item(vec![
            ("id", Value::text("self-work:run")),
            ("source", Value::text("self-work")),
            ("kind", Value::text("self-work")),
            ("title", Value::text(title)),
            ("at", Value::text(iso(now))),
            ("auto", Value::Bool(false)),
            ("link", Value::text("#/self-work")),
            ("ref", Value::text("run")),
        ])])
    }

    fn found(&mut self, saved: &[Value], _: f64) -> Result<Vec<Value>, String> {
        let mut out = saved.to_vec();
        for i in &mut out {
            let auto = self.going();
            set(i, "auto", Value::Bool(auto));
        }
        Ok(out)
    }

    fn alive(&mut self, i: &Value) -> Result<bool, String> {
        Ok(if i.get("auto") == Some(&Value::Bool(true)) { self.going() } else { self.0.current().is_some() && !self.going() })
    }

    fn resume(&mut self, i: &Value, _: bool) -> Result<(), String> {
        if i.get("auto") == Some(&Value::Bool(true)) {
            Ok(())
        } else {
            self.0.resume()
        }
    }

    fn discard(&mut self, i: &Value) -> Result<(), String> {
        if i.get("auto") == Some(&Value::Bool(true)) && self.going() {
            self.0.stop()
        } else {
            Ok(())
        }
    }
}

/// What the engine sync area needs.
pub trait EngineSyncDeps {
    /// Syncs running now: (engine, project).
    fn running(&mut self) -> Result<Vec<(String, String)>, String>;
    /// Changes still waiting for that project.
    fn waiting(&mut self, engine: &str, project: &str) -> Result<usize, String>;
    /// Starts a sync and does not wait for it.
    fn sync(&mut self, engine: &str, project: &str);
}

/// Engine syncs a close cut off; the queued changes are never thrown away from here.
pub struct EngineSyncSource<D>(pub D);

fn split(i: &Value) -> (&str, &str) {
    let r = str_of(i, "ref");
    r.split_once(':').unwrap_or_else(|| {
        // `indexOf` gives -1: the engine loses its last character and the project is the whole reference.
        let cut = r.char_indices().next_back().map_or(0, |(at, _)| at);
        (&r[..cut], r)
    })
}

impl<D: EngineSyncDeps> ResumeSource for EngineSyncSource<D> {
    fn snapshot(&mut self, _: &str, now: f64) -> Result<Vec<Value>, String> {
        Ok(self
            .0
            .running()?
            .into_iter()
            .map(|(engine, project)| {
                let name = project.split(['\\', '/']).rfind(|p| !p.is_empty()).unwrap_or(&project);
                item(vec![
                    ("id", Value::text(format!("engine-sync:{engine}:{project}"))),
                    ("source", Value::text("engine-sync")),
                    ("kind", Value::text("engine-sync")),
                    ("title", Value::text(head(name, 200))),
                    ("detail", Value::text(if engine == "unreal" { "Unreal" } else { "Unity" })),
                    ("at", Value::text(iso(now))),
                    ("auto", Value::Bool(false)),
                    ("link", Value::text("#/games")),
                    ("ref", Value::text(format!("{engine}:{project}"))),
                ])
            })
            .collect())
    }

    fn alive(&mut self, i: &Value) -> Result<bool, String> {
        let (engine, project) = split(i);
        Ok(self.0.waiting(engine, project).unwrap_or(0) > 0)
    }

    fn resume(&mut self, i: &Value, _: bool) -> Result<(), String> {
        let (engine, project) = split(i);
        self.0.sync(engine, project);
        Ok(())
    }

    fn discard(&mut self, _: &Value) -> Result<(), String> {
        Ok(())
    }
}
