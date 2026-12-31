//! "My day"'s write-ups: `summarize` and `finishMeeting` of `journal.ts`, behind a trait for the model and for the
//! parts other ports own (meeting files, entities). Nothing calls it yet.

use crate::journal_parse::{meeting_transcript, parse_insights, parse_meeting};
use crate::json::Value;
use kesher_base::js;
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};

const MEETING_PROMPT: &str = r#"You get the transcript of a meeting recorded on the user's computer (their microphone and the call's audio, transcribed in pieces, so words may be cut or misheard; "Me:" is the user; "Others:" or "Speaker N:" are the people on the call). Answer with JSON only:
{"summary":"3-6 plain sentences: what the meeting was about and what was agreed","decisions":["each decision, one line"],"actions":[{"text":"a concrete follow-up, in the imperative","who":"who owns it, if said"}]}
Never invent names, numbers or decisions that are not in the transcript. Write in the language most of the meeting was in."#;
const SUMMARY_PROMPT: &str = r#"You read a log of what was on a person's computer screen (app, window title, and the text on screen) and write their private journal. Answer with JSON only:
{"observations":[{"from":"HH:MM","to":"HH:MM","kind":"meeting|focus|communication|research|break|other","text":"one or two plain sentences about what they did"}],
 "actions":[{"text":"a concrete to-do the person was asked to do or promised, in the imperative","who":"who asked or who it is for"}],
 "entities":[{"name":"exact name","kind":"person|project|company|concept","note":"what this stretch says about it"}]}
Rules: 2-6 observations, merged by activity, in time order. Actions only when the screen clearly shows a request or promise (an email, chat or ticket); never invent. Entities: real names that appear, not apps. Never copy passwords, codes, card or account numbers. Write in the language most of the screen text is in."#;

/// The chat model chosen for the journal.
pub struct JournalModel {
    /// Its id.
    pub id: String,
    /// Whether it runs on this computer.
    pub local: bool,
}

/// What the write-ups need: the journal's files, the model, the clock.
pub trait SummaryHost {
    /// A day's captures, in order (none for a bad day).
    fn captures(&self, day: &str) -> Vec<Value>;
    /// The text of a day's `insights.json`, when it can be read.
    fn read_insights(&self, day: &str) -> Option<String>;
    /// Writes a day's `insights.json`, making its folder.
    ///
    /// # Errors
    /// When it cannot be written.
    fn write_insights(&self, day: &str, text: &str) -> Result<(), String>;
    /// One meeting (`meeting`): none for a bad day or id, or a file that cannot be read.
    fn meeting(&self, day: &str, id: &str) -> Option<Value>;
    /// `saveMeeting`.
    ///
    /// # Errors
    /// When it cannot be written.
    fn save_meeting(&self, day: &str, meeting: &Value) -> Result<(), String>;
    /// `addEntities`: the names the model found, seen at `t`.
    ///
    /// # Errors
    /// When they cannot be saved.
    fn add_entities(&self, day: &str, found: &[Value], t: f64) -> Result<(), String>;
    /// The journal's model, when one is chosen.
    fn model(&self) -> Option<JournalModel>;
    /// One turn of that model without tools: its text.
    ///
    /// # Errors
    /// The model's error text, also after `timeout_ms`.
    fn turn(&self, system: &str, user: &str, timeout_ms: u64) -> Result<String, String>;
    /// `randomUUID()`.
    fn new_id(&self) -> String;
    /// The time now, in ms since 1970.
    fn now_ms(&self) -> f64;
    /// Minutes ahead of UTC at the time `t`.
    fn offset(&self, t: f64) -> i32;
}

/// The journal's write-ups.
pub struct Summarizer<'a, H: SummaryHost> {
    /// Files, model and clock.
    pub host: &'a H,
    /// The `allowCloud` setting.
    pub allow_cloud: bool,
    /// Set while a day is being summarized.
    pub busy: &'a AtomicBool,
}

fn set(object: &mut Value, key: &str, value: Value) {
    crate::idea_store::set(object, key, value);
}

fn drop_key(object: &mut Value, key: &str) {
    if let Value::Obj(members) = object {
        members.retain(|(k, _)| k != key);
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn list<'v>(v: &'v Value, key: &str) -> &'v [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn text<'v>(v: &'v Value, key: &str) -> &'v str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn number(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN)
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(n @ Value::Num(_)) => n.as_f64() != Some(0.0),
        Some(_) => true,
    }
}

/// An action item from what the model wrote.
fn action(a: &Value, id: String, t: Value) -> Value {
    let mut out = vec![("id", Value::Str(id)), ("t", t), ("text", Value::text(js::head(text(a, "text"), 300)))];
    if !text(a, "who").is_empty() {
        out.push(("who", Value::text(js::head(text(a, "who"), 80))));
    }
    out.push(("state", Value::text("open")));
    object(out)
}

/// `JSON.stringify(value, null, 2)`.
fn indented(value: &Value, depth: usize, out: &mut String) {
    let (open, close, items): (char, char, Vec<(Option<&String>, &Value)>) = match value {
        Value::Arr(items) if !items.is_empty() => ('[', ']', items.iter().map(|v| (None, v)).collect()),
        Value::Obj(members) if !members.is_empty() => ('{', '}', members.iter().map(|(k, v)| (Some(k), v)).collect()),
        other => return out.push_str(&other.write()),
    };
    out.push(open);
    for (i, (key, item)) in items.into_iter().enumerate() {
        out.push_str(if i > 0 { ",\n" } else { "\n" });
        out.push_str(&"  ".repeat(depth + 1));
        if let Some(key) = key {
            out.push_str(&Value::text(key.as_str()).write());
            out.push_str(": ");
        }
        indented(item, depth + 1, out);
    }
    out.push('\n');
    out.push_str(&"  ".repeat(depth));
    out.push(close);
}

/// `HH:MM` at the start of the model's time, on the day of `fallback`; else `fallback`.
fn at(hhmm: &str, fallback: f64, offset: &dyn Fn(f64) -> i32) -> f64 {
    let digits = |s: &str| s.bytes().take_while(u8::is_ascii_digit).count();
    let hours = digits(hhmm);
    let minutes = hhmm.get(hours + 1..).and_then(|rest| rest.get(..2)).filter(|m| digits(m) == 2);
    let (Some(h), Some(m), true) = (
        hhmm.get(..hours).and_then(|h| h.parse::<u8>().ok()),
        minutes.and_then(|m| m.parse::<u8>().ok()),
        (1..=2).contains(&hours) && hhmm[hours..].starts_with(':'),
    ) else {
        return fallback;
    };
    let local = fallback + f64::from(offset(fallback)) * 60_000.0;
    let target = (local / 86_400_000.0).floor() * 86_400_000.0 + f64::from(h) * 3_600_000.0 + f64::from(m) * 60_000.0;
    let guess = target - f64::from(offset(fallback)) * 60_000.0;
    target - f64::from(offset(guess)) * 60_000.0
}

impl<H: SummaryHost> Summarizer<'_, H> {
    /// A day's model output (`insights`).
    pub fn insights(&self, day: &str) -> Value {
        self.host.read_insights(day).and_then(|t| Value::parse(&t)).unwrap_or_else(|| {
            object(vec![("observations", Value::Arr(vec![])), ("actions", Value::Arr(vec![])), ("summarizedTo", Value::number(0.0))])
        })
    }

    fn save_insights(&self, day: &str, v: &Value) -> Result<(), String> {
        let mut out = String::new();
        indented(v, 0, &mut out);
        self.host.write_insights(day, &out)
    }

    /// Writes observations, actions and entities for the part of a day not summarized yet; `force` redoes the day.
    ///
    /// # Errors
    /// When the insights or entities cannot be written.
    pub fn summarize(&self, day: &str, force: bool) -> Result<Value, String> {
        if self.busy.swap(true, Ordering::SeqCst) {
            return Ok(self.insights(day));
        }
        let done = self.summarize_now(day, force);
        self.busy.store(false, Ordering::SeqCst);
        done
    }

    fn summarize_now(&self, day: &str, force: bool) -> Result<Value, String> {
        let mut prev = self.insights(day);
        if force {
            let actions = prev.get("actions").cloned().unwrap_or(Value::Arr(vec![]));
            prev = object(vec![("observations", Value::Arr(vec![])), ("actions", actions), ("summarizedTo", Value::number(0.0))]);
        }
        let since = number(&prev, "summarizedTo");
        let mut caps = self.host.captures(day);
        caps.retain(|c| number(c, "t") > since && !truthy(c.get("idle")) && !truthy(c.get("skipped")));
        if caps.len() < 3 {
            return Ok(prev);
        }
        let failed = |mut prev: Value, error: String| {
            set(&mut prev, "error", Value::Str(error));
            prev
        };
        let Some(model) = self.host.model() else {
            return Ok(failed(prev, "Choose a chat model so the journal can write observations.".into()));
        };
        if !model.local && !self.allow_cloud {
            let why = format!("{} runs in the cloud. Choose a model on this computer, or allow cloud models for the journal.", model.id);
            return Ok(failed(prev, why));
        }
        // A compact log: one line per change of window, with new screen text only.
        let offset = |t: f64| self.host.offset(t);
        let mut lines: Vec<String> = Vec::new();
        let mut last = String::new();
        let mut seen: HashSet<&str> = HashSet::new();
        for c in &caps {
            let local = number(c, "t") + f64::from(offset(number(c, "t"))) * 60_000.0;
            let minute = (local / 60_000.0).floor().rem_euclid(1440.0) as u32;
            let head = format!("{} — {}", text(c, "app"), text(c, "title"));
            let fresh: Vec<&str> =
                text(c, "text").split('\n').map(js::trim).filter(|l| js::len(l) > 3 && seen.insert(l)).collect();
            let fresh = fresh.join(" | ");
            let fresh = js::head(&fresh, 500);
            if head == last && fresh.is_empty() {
                continue;
            }
            let more = if fresh.is_empty() { String::new() } else { format!("\n  {fresh}") };
            lines.push(format!("{:02}:{:02} {head}{more}", minute / 60, minute % 60));
            last = head;
        }
        let log = lines.join("\n");
        let answer = match self.host.turn(SUMMARY_PROMPT, js::tail(&log, 24_000), 300_000) {
            Ok(answer) => answer,
            Err(error) => {
                let v = failed(prev, error);
                self.save_insights(day, &v)?;
                return Ok(v);
            }
        };
        let found = parse_insights(&answer);
        let (t0, t1) = (number(&caps[0], "t"), number(&caps[caps.len() - 1], "t"));
        let open: HashSet<String> = list(&prev, "actions").iter().map(|a| text(a, "text").to_lowercase()).collect();
        let mut observations = list(&prev, "observations").to_vec();
        for o in list(&found, "observations") {
            let mut out = vec![
                ("id", Value::Str(self.host.new_id())),
                ("t0", Value::number(at(text(o, "from"), t0, &offset))),
                ("t1", Value::number(at(text(o, "to"), t1, &offset))),
                ("text", Value::text(js::head(text(o, "text"), 600))),
            ];
            if let Some(kind) = o.get("kind").filter(|k| truthy(Some(k))) {
                out.push(("kind", kind.clone()));
            }
            observations.push(object(out));
        }
        let mut actions = list(&prev, "actions").to_vec();
        for a in list(&found, "actions").iter().filter(|a| !open.contains(&text(a, "text").to_lowercase())) {
            actions.push(action(a, self.host.new_id(), Value::number(t1)));
        }
        let next = object(vec![("observations", Value::Arr(observations)), ("actions", Value::Arr(actions)), ("summarizedTo", Value::number(t1))]);
        self.save_insights(day, &next)?;
        self.host.add_entities(day, list(&found, "entities"), t1)?;
        Ok(next)
    }

    /// Ends a meeting and writes it up: summary, decisions, and action items (added to the day's actions).
    ///
    /// # Errors
    /// `No such meeting.`, or when the meeting cannot be written.
    pub fn finish_meeting(&self, day: &str, id: &str) -> Result<Value, String> {
        let mut m = self.host.meeting(day, id).ok_or("No such meeting.")?;
        if matches!(m.get("t1"), None | Some(Value::Null)) {
            set(&mut m, "t1", Value::number(self.host.now_ms()));
        }
        drop_key(&mut m, "error");
        let offset = |t: f64| self.host.offset(t);
        let transcript = meeting_transcript(list(&m, "segments"), &offset);
        if js::len(&transcript) < 40 {
            set(&mut m, "error", Value::text("Too little was said to write it up."));
            self.host.save_meeting(day, &m)?;
            return Ok(m);
        }
        match self.host.model() {
            None => set(&mut m, "error", Value::text("Choose a chat model so the meeting can be written up.")),
            Some(model) if !model.local && !self.allow_cloud => {
                let why = format!("{} runs in the cloud. Choose a model on this computer, or allow cloud models in My day's settings.", model.id);
                set(&mut m, "error", Value::Str(why));
            }
            Some(_) => {
                if let Err(error) = self.write_up(day, &mut m, &transcript) {
                    set(&mut m, "error", Value::Str(error));
                }
            }
        }
        self.host.save_meeting(day, &m)?;
        Ok(m)
    }

    fn write_up(&self, day: &str, m: &mut Value, transcript: &str) -> Result<(), String> {
        let user = format!("Meeting: {}\n\n{}", text(m, "title"), js::tail(transcript, 60_000));
        let found = parse_meeting(&self.host.turn(MEETING_PROMPT, &user, 600_000)?);
        set(m, "summary", Value::text(text(&found, "summary")));
        set(m, "decisions", Value::Arr(list(&found, "decisions").to_vec()));
        if list(&found, "actions").is_empty() {
            return Ok(());
        }
        let mut ins = self.insights(day);
        let t1 = m.get("t1").cloned().unwrap_or(Value::Null);
        let added: Vec<Value> = list(&found, "actions").iter().map(|a| action(a, self.host.new_id(), t1.clone())).collect();
        let line = format!("{}: {}", text(m, "title"), text(&found, "summary"));
        let observation = object(vec![
            ("id", Value::Str(self.host.new_id())),
            ("t0", m.get("t0").cloned().unwrap_or(Value::Null)),
            ("t1", t1),
            ("kind", Value::text("meeting")),
            ("text", Value::text(js::head(&line, 600))),
        ]);
        let mut actions = list(&ins, "actions").to_vec();
        actions.extend(added.clone());
        set(&mut ins, "actions", Value::Arr(actions));
        let mut observations = list(&ins, "observations").to_vec();
        observations.push(observation);
        set(&mut ins, "observations", Value::Arr(observations));
        self.save_insights(day, &ins)?;
        set(m, "actionIds", Value::Arr(added.iter().map(|a| Value::text(text(a, "id"))).collect()));
        Ok(())
    }
}
