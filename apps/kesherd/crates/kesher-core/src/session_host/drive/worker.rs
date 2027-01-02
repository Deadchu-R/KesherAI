//! One chat's runs, one after the other, on a thread: what the app's session does for a hosted chat (checkpoint, the
//! user's message, the loop, then the queue and the goal).

use std::cell::RefCell;
use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use crate::agent::api::{AgentMessage, Event, ToolCall};
use crate::approval_grants::target_of;
use crate::approval_rules::{any_allows, Call, Rule};
use crate::json::{Value, Wire};
use crate::session_host::chat::{read_messages, GUEST};
use crate::store::owner::{Clock, SystemClock};
use crate::turns::chat_pass;
use crate::turns::chat_run::{run_chat, RunPort, RunStart, RunTools};

use super::{goal, guest, lists, locked, object, text, Inner, STOPPED};

fn now() -> String {
    SystemClock.now_iso()
}

fn list(value: &Value, key: &str) -> Vec<Value> {
    match value.get(key) {
        Some(Value::Arr(items)) => items.clone(),
        _ => Vec::new(),
    }
}

fn event(kind: &str, members: Vec<(&str, Value)>) -> Value {
    let mut all = vec![("type".to_string(), Value::text(kind))];
    all.extend(members.into_iter().map(|(k, v)| (k.to_string(), v)));
    Value::Obj(all)
}

impl Inner {
    /// Plays `run` and what follows from it until the chat rests.
    pub(super) fn work(self: &Arc<Self>, id: &str, run: Value) {
        // A port that panics must not leave the chat busy for good.
        let played = catch_unwind(AssertUnwindSafe(|| {
            let mut next = Some(run);
            while let Some(run) = next {
                next = self.play(id, &run).or_else(|| self.check_goal(id));
            }
        }));
        if played.is_err() {
            self.append(id, vec![event("status", vec![("status", Value::text("error")), ("message", Value::text("The run stopped unexpectedly."))])], Vec::new());
            {
                let mut live = locked(&self.live);
                let live = live.entry(id.to_string()).or_default();
                (live.status, live.checking, live.asks) = ("error".to_string(), false, HashMap::new());
            }
            self.issue(id, &object(vec![("cmd", Value::text("queue.clear"))]));
            self.issue(id, &object(vec![("cmd", Value::text("done"))]));
            let _ = self.host.save(id);
        }
        if let Some(live) = locked(&self.live).get_mut(id) {
            live.workers -= 1;
        }
        self.changed.notify_all();
    }

    /// Adds events and messages to the chat and writes it.
    fn append(&self, id: &str, events: Vec<Value>, messages: Vec<Value>) -> Option<Value> {
        let command = object(vec![("cmd", Value::text("append")), ("events", Value::Arr(events)), ("messages", Value::Arr(messages))]);
        let (_, run) = self.issue(id, &command);
        let _ = self.host.save(id);
        run
    }

    /// One run; the next one, when a queued message waits.
    fn play(self: &Arc<Self>, id: &str, run: &Value) -> Option<Value> {
        let (_, opened) = self.host.open(id);
        let record = opened.get("record")?;
        let folder = record.get("workspace").and_then(Value::as_str);
        if let Some(said) = run.get("text").and_then(Value::as_str) {
            let mut events = Vec::new();
            if let Some(folder) = folder.filter(|_| text(record, "kind") == "code") {
                if let Some((checkpoint, files)) = self.ports.checkpoints.snapshot(id, folder, said) {
                    events.push(event("checkpoint", vec![("id", Value::Str(checkpoint)), ("files", Value::number(files as f64))]));
                }
            }
            events.push(event("user", vec![("text", Value::text(said))]));
            // A guest attaches nothing. A queued message whose files are gone by now goes as its words.
            let added = if said.starts_with(GUEST) { None } else { self.ports.attachments.read(said, folder) }.unwrap_or_default();
            let content = match &added.context {
                Some(context) => format!("{said}\n\n---\n{context}"),
                None => said.to_string(),
            };
            let mut message = vec![("role", Value::text("user")), ("content", Value::Str(content))];
            if !added.images.is_empty() {
                // Pictures are big: only the newest stay in the conversation.
                self.drop_pictures(id, record);
                message.push(("images", Value::Arr(added.images.iter().map(Wire::to_value).collect())));
            }
            self.append(id, events, vec![object(message)]);
        }
        let (_, opened) = self.host.open(id);
        let record = opened.get("record")?;
        let messages = read_messages(&list(record, "messages"))?;
        let events = list(record, "events").iter().map(Event::from_value).collect::<Option<Vec<_>>>()?;
        let (stop, turns, taint) = {
            let mut live = locked(&self.live);
            let live = live.entry(id.to_string()).or_default();
            (live.stop.clone(), live.turns, live.taint)
        };
        lists::working(self.ports.lists.as_ref(), id, Some(&now()));
        // A guest's message: no tools, and only the thread as it was shown.
        let guest = guest::asked_by_guest(&events) || text(record, "source") == "guest";
        let full = messages;
        let messages = if guest { guest::thread(&events) } else { full.clone() };
        let had = messages.clone();
        let start = RunStart { mode: text(record, "mode").to_string(), messages, events, turns, now, workspace: folder.map(PathBuf::from), taint };
        let tools: Box<dyn RunTools> = if guest { Box::new(guest::NoTools) } else { self.ports.tools.tools(id, folder) };
        // Saved rules count only in the owner's own turns, from here or the desktop's chats.
        let ruled = !guest && text(record, "source") != "telegram";
        let port = Port { inner: self, id, ids: RefCell::default(), model: ruled.then(|| text(record, "modelId").to_string()) };
        let chosen = self.ports.model.for_chat(record);
        let model = self.briefed(id, chosen.as_deref().unwrap_or(self.ports.model.as_ref()));
        let end = run_chat(start, &model, tools, &port, &stop);
        locked(&self.live).entry(id.to_string()).or_default().writing.clear();
        if !guest {
            self.keep_messages(id, &had, &end.messages);
        } else if let Some(added) = end.messages.strip_prefix(had.as_slice()).filter(|added| !added.is_empty()) {
            // The thread the guest saw is not the chat's history: only what the turn added joins it.
            self.keep_messages(id, &full, &[full.as_slice(), added].concat());
        }
        {
            let mut live = locked(&self.live);
            let live = live.entry(id.to_string()).or_default();
            (live.turns, live.taint, live.asks) = (end.turns, end.taint, HashMap::new());
            if live.status != "error" {
                live.status = "idle".to_string();
            }
        }
        // While closing, the chat stays on the working list, to be offered again.
        if !self.closing.load(Ordering::Relaxed) {
            lists::working(self.ports.lists.as_ref(), id, None);
        }
        let (_, next) = self.issue(id, &object(vec![("cmd", Value::text("done"))]));
        let _ = self.host.save(id);
        next.filter(|_| !self.closing.load(Ordering::Relaxed))
    }

    /// Takes the pictures out of the messages the chat holds.
    fn drop_pictures(&self, id: &str, record: &Value) {
        let held = list(record, "messages");
        let bare: Vec<Value> = held.iter().map(|message| match message {
            Value::Obj(members) => Value::Obj(members.iter().filter(|(k, _)| k != "images").cloned().collect()),
            other => other.clone(),
        }).collect();
        if bare != held {
            self.issue(id, &object(vec![("cmd", Value::text("replace")), ("messages", Value::Arr(bare))]));
        }
    }

    /// Only the new messages are added; the whole list is replaced when the loop rewrote an old one.
    fn keep_messages(&self, id: &str, had: &[AgentMessage], now: &[AgentMessage]) {
        let values = |messages: &[AgentMessage]| messages.iter().map(Wire::to_value).collect::<Vec<_>>();
        if now.starts_with(had) {
            if now.len() > had.len() {
                self.append(id, Vec::new(), values(&now[had.len()..]));
            }
        } else {
            self.issue(id, &object(vec![("cmd", Value::text("replace")), ("messages", Value::Arr(values(now)))]));
        }
    }

    /// After a run that ended well, with nothing waiting: judges the goal; the next run, when it is sent back.
    fn check_goal(self: &Arc<Self>, id: &str) -> Option<Value> {
        if self.closing.load(Ordering::Relaxed) || locked(&self.live).get(id).is_some_and(|l| l.status != "idle") {
            return None;
        }
        let (goal, rounds) = locked(&self.goals).0.get(id).cloned()?;
        let (_, opened) = self.host.open(id);
        if !list(opened.get("queue")?, "list").is_empty() || opened.get("busy") == Some(&Value::Bool(true)) {
            return None;
        }
        let events = list(opened.get("record")?, "events").iter().map(Event::from_value).collect::<Option<Vec<_>>>()?;
        // One check of a chat at a time.
        if std::mem::replace(&mut locked(&self.live).entry(id.to_string()).or_default().checking, true) {
            return None;
        }
        // A helper's short answer: the chat's model without its thinking level.
        let record = opened.get("record").map(|record| match record {
            Value::Obj(members) => Value::Obj(members.iter().filter(|(k, _)| k != "thinking").cloned().collect()),
            other => other.clone(),
        });
        let chosen = record.and_then(|record| self.ports.model.for_chat(&record));
        let model = chosen.as_deref().unwrap_or(self.ports.model.as_ref());
        let verdict = goal::check(model, &goal, rounds, &events, &self.closing);
        if let Some(live) = locked(&self.live).get_mut(id) {
            live.checking = false;
        }
        // A check cut off because the sessions close keeps the goal for the next start.
        if self.closing.load(Ordering::Relaxed) {
            return None;
        }
        // Taken off or changed while the model judged it: nothing is sent.
        if locked(&self.goals).0.get(id) != Some(&(goal.clone(), rounds)) {
            return None;
        }
        let (note, kept, send) = match verdict {
            Ok(goal::Next::Ended(note)) => (note, None, None),
            Ok(goal::Next::Again(note, round, send)) => (note, Some(round), Some(send)),
            Err(e) => (format!("The goal check failed ({e}); stopped the goal."), None, None),
        };
        match kept {
            Some(round) => locked(&self.goals).0.insert(id.to_string(), (goal, round)),
            None => locked(&self.goals).0.remove(id),
        };
        self.append(id, vec![event("note", vec![("text", Value::Str(note))])], Vec::new());
        self.save_goal(id);
        self.send(id, &object(vec![("text", Value::Str(send?))])).1
    }
}

/// The chat as one run sees it. The ids of its cards are made anew, so no old answer fits a new card.
struct Port<'a> {
    inner: &'a Arc<Inner>,
    id: &'a str,
    /// The loop's card ids and the chat's.
    ids: RefCell<HashMap<String, String>>,
    /// The chat's model; `None` when no saved rule applies to this run.
    model: Option<String>,
}

impl Port<'_> {
    /// Waits for the card's answer. Stop, or closing, answers `denied`.
    fn wait(&self, asked: &str, denied: (&str, &str)) -> (String, String) {
        let card = self.ids.borrow().get(asked).cloned().unwrap_or_default();
        let mut live = locked(&self.inner.live);
        loop {
            let chat = live.entry(self.id.to_string()).or_default();
            if chat.stop.load(Ordering::Relaxed) || self.inner.closing.load(Ordering::Relaxed) {
                return (denied.0.to_string(), denied.1.to_string());
            }
            if let Some(answer) = chat.asks.get_mut(&card).and_then(Option::take) {
                chat.status = "running".to_string();
                return answer;
            }
            live = self.inner.changed.wait(live).unwrap_or_else(std::sync::PoisonError::into_inner);
        }
    }
}

impl RunPort for Port<'_> {
    fn event(&self, event: Event, persist: bool) {
        let Value::Obj(mut members) = event.to_value() else { return };
        if event.kind() == "status" {
            if let Some(status) = event.get("status").and_then(Value::as_str) {
                let mut live = locked(&self.inner.live);
                let live = live.entry(self.id.to_string()).or_default();
                live.status = status.to_string();
                live.shown = (status.to_string(), now());
            }
        }
        locked(&self.inner.live).entry(self.id.to_string()).or_default().writing.take(&event);
        if !persist {
            self.inner.host.tell(self.id, &event);
            return;
        }
        for (key, value) in &mut members {
            if key != "requestId" && key != "questionId" {
                continue;
            }
            let asked = value.as_str().unwrap_or_default().to_string();
            let opens = matches!(event.kind(), "approval_request" | "question");
            let mut ids = self.ids.borrow_mut();
            if opens {
                let card = (self.inner.new_id)();
                // Before the card can be seen, so its answer has somewhere to go.
                locked(&self.inner.live).entry(self.id.to_string()).or_default().asks.insert(card.clone(), None);
                ids.insert(asked.clone(), card);
            }
            if let Some(card) = ids.get(&asked) {
                *value = Value::text(card);
            }
        }
        self.inner.append(self.id, vec![Value::Obj(members)], Vec::new());
    }

    fn approval(&self, request: &str) -> (String, String) {
        self.wait(request, ("deny", STOPPED))
    }

    fn answer(&self, question: &str) -> String {
        self.wait(question, ("(The user pressed Stop without answering.)", "")).0
    }

    fn allowed(&self, call: &ToolCall, scope: Option<&str>) -> bool {
        let Some(model_id) = &self.model else { return false };
        // `grantAllows`: this tool, chat or model, and the folder, site or app it acts on.
        let asked = Call {
            tool: call.name.clone(),
            model_id: model_id.clone(),
            conversation_id: self.id.to_string(),
            command: call.arguments.get("command").and_then(Value::as_str).map(str::to_string),
            target: target_of(&call.name, Some(&call.arguments), scope),
        };
        let now = SystemClock.now_iso();
        let now = crate::sessions_usage::iso_ms(now.as_bytes()).unwrap_or(f64::MAX);
        let rules: Vec<Rule> = self.inner.ports.rules.list().iter().filter_map(Rule::read).collect();
        any_allows(&rules, &asked, scope, now)
    }

    fn cleared(&self, _call: &ToolCall) -> bool {
        let stop = locked(&self.inner.live).get(self.id).map(|l| l.stop.clone()).unwrap_or_default();
        chat_pass::wait(self.id, (self.inner.new_id)(), &|| stop.load(Ordering::Relaxed) || self.inner.closing.load(Ordering::Relaxed))
    }

    fn mode(&self) -> Option<String> {
        let (_, opened) = self.inner.host.open(self.id);
        opened.get("record")?.get("mode").and_then(Value::as_str).map(str::to_string)
    }

    fn steers(&self) -> Vec<String> {
        let command = object(vec![("cmd", Value::text("steer.take"))]);
        let (answer, _) = self.inner.issue(self.id, &command);
        list(&answer.1, "messages").iter().map(|m| text(m, "text").to_string()).collect()
    }
}
