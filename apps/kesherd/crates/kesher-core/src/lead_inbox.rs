//! The lead chat's channel to Claude and the morning pass over the board, ported from `packages/core/src/lead-inbox.ts`
//! and `lead-morning.ts` with `packages/shared/src/lead-morning.ts` and `plainShort` (library only, nothing calls it
//! yet). Items are kept as JSON values, so a file keeps its members; the files, the board and the ids are the caller's.

use crate::agent_files::name_order;
use crate::json::Value;
use crate::lead_session::Broken;
use crate::local_time::{local, Zone};
use crate::tasks::task_file::classify_category;
use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js::{head, len, one_space, pattern, trim};
use std::path::Path;
use std::sync::LazyLock;

fn str_of<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

/// JavaScript's truthiness.
pub(crate) fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Num(n)) => n.parse::<f64>().is_ok_and(|n| n != 0.0),
        Some(Value::Str(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

fn set(v: &mut Value, key: &str, value: Value) {
    if let Value::Obj(members) = v {
        match members.iter_mut().find(|(k, _)| k == key) {
            Some(m) => m.1 = value,
            None => members.push((key.to_string(), value)),
        }
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn last(mut list: Vec<Value>, n: usize) -> Vec<Value> {
    list.drain(..list.len().saturating_sub(n));
    list
}

/// One short plain line: tags and entities removed, spaces collapsed, cut at `max` UTF-16 units.
pub fn plain_short(text: &str, max: usize) -> String {
    let mut s = text.to_string();
    static TAGS: LazyLock<[RegexMatcher; 3]> =
        LazyLock::new(|| [pattern(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>", true), pattern(r"<[^>]*>", false), pattern(r"&(?:nbsp|amp|lt|gt|quot|#39);", true)]);
    for re in TAGS.iter() {
        let (mut out, mut end) = (String::new(), 0);
        re.find_iter(s.as_bytes(), |m| {
            out.push_str(&s[end..m.start()]);
            out.push(' ');
            end = m.end();
            true
        })
        .expect("fixed regex search");
        out.push_str(&s[end..]);
        s = out;
    }
    let s = one_space(&s);
    let s = trim(&s);
    if len(s) > max { format!("{}…", head(s, max.saturating_sub(1).max(1)).trim_end_matches(kesher_base::js::js_space)) } else { s.to_string() }
}

/// Why the lead chat writes to Claude.
pub const LEAD_FOR_CLAUDE_KINDS: [&str; 9] = ["question", "decision", "task-too-big", "failed-on-most-providers", "failure-summary", "waited-too-long", "stuck-stop", "partial-on-two", "move-ask"];
/// The most items kept in the channel.
pub const INBOX_MAX: usize = 100;

/// The channel's store. Each change answers the item; the caller writes [`LeadInbox::file_text`] and tells watchers.
#[derive(Debug, Default)]
pub struct LeadInbox {
    items: Vec<Value>,
}

impl LeadInbox {
    /// Reads the file's text (`None`: no file); broken JSON is an error.
    pub fn load(&mut self, text: Option<&str>) -> Result<(), Broken> {
        let Some(text) = text else {
            self.items.clear();
            return Ok(());
        };
        if let Value::Arr(all) = Value::parse(text).ok_or(Broken)? {
            self.items = last(all.into_iter().filter(|m| str_of(m, "id").is_some() && str_of(m, "text").is_some()).collect(), INBOX_MAX);
        }
        Ok(())
    }

    /// What the file holds now.
    pub fn file_text(&self) -> String {
        Value::Arr(self.items.clone()).write()
    }

    fn push(&mut self, item: Value) -> Value {
        self.items.push(item.clone());
        self.items = last(std::mem::take(&mut self.items), INBOX_MAX);
        item
    }

    /// The lead chat puts a request for Claude; `id` is eight random characters.
    pub fn send(&mut self, id: &str, at: f64, kind: &str, text: &str) -> Value {
        let kind = if LEAD_FOR_CLAUDE_KINDS.contains(&kind) { kind } else { "question" };
        self.push(object(vec![
            ("id", Value::text(id)),
            ("at", Value::number(at)),
            ("from", Value::text("lead")),
            ("kind", Value::text(kind)),
            ("text", Value::text(plain_short(text, 600))),
            ("read", Value::Bool(false)),
        ]))
    }

    /// What is pending for Claude, marked read unless `keep`; true when the file changed.
    pub fn pending(&mut self, keep: bool) -> (Vec<Value>, bool) {
        let mine = |m: &Value| str_of(m, "from") == Some("lead") && !truthy(m.get("read"));
        let mut out = Vec::new();
        for m in self.items.iter_mut().filter(|m| mine(m)) {
            if !keep {
                set(m, "read", Value::Bool(true));
            }
            out.push(m.clone());
        }
        let changed = !keep && !out.is_empty();
        (out, changed)
    }

    /// Claude's answer, shown in the lead chat.
    pub fn reply(&mut self, id: &str, at: f64, text: &str, reply_to: Option<&str>) -> Value {
        let mut members = vec![("id", Value::text(id)), ("at", Value::number(at)), ("from", Value::text("claude")), ("text", Value::text(plain_short(text, 800)))];
        if let Some(to) = reply_to.filter(|t| pattern(r"\A[0-9A-Za-z_-]{1,16}\z", false).is_match(t.as_bytes()).unwrap_or(false)) {
            members.push(("replyTo", Value::text(to)));
        }
        self.push(object(members))
    }

    /// Everything, oldest first.
    pub fn list(&self) -> &[Value] {
        &self.items
    }
}

/// The categories in order, with their names in Hebrew and English.
const CATEGORIES: [(&str, &str, &str); 20] = [
    ("0a", "אוטונומיה", "autonomy"),
    ("0b", "שליטה מרחוק", "remote control"),
    ("redesign", "עיצוב מחדש", "redesign"),
    ("0c", "אישורים מהשעון", "watch approvals"),
    ("1", "בדיקת מה שיצא", "check shipped"),
    ("2", "כמו Claude", "like Claude"),
    ("3", "כלים בצ'אט", "tools in chat"),
    ("4", "תצוגת סצנה חיה", "live scene view"),
    ("5", "מתזמן על המעבד", "CPU dispatcher"),
    ("6", "מודל בטלפון", "phone model"),
    ("7", "נסיעות", "travel"),
    ("8", "מחברים", "connectors"),
    ("9", "טלפון ורכז", "phone & hub"),
    ("10", "ביצועים", "performance"),
    ("engines", "מנועי משחק", "engines"),
    ("models", "מודלים", "models"),
    ("editors", "עורכים", "editors"),
    ("study", "לימוד", "study"),
    ("platform", "פלטפורמה", "platform"),
    ("future", "עתיד", "future"),
];

fn category_of(t: &Value) -> String {
    match t.get("category") {
        Some(Value::Str(c)) => c.clone(),
        _ => classify_category(str_of(t, "title").unwrap_or(""), "", str_of(t, "goal").unwrap_or("")).to_string(),
    }
}

fn rank(category: &str) -> usize {
    CATEGORIES.iter().position(|c| c.0 == category).unwrap_or(CATEGORIES.len())
}

fn names(category: &str) -> (&str, &str) {
    CATEGORIES.iter().find(|c| c.0 == category).map_or((category, category), |c| (c.1, c.2))
}

fn clock_time(s: &str) -> bool {
    pattern(r"\A([01][0-9]|2[0-3]):[0-5][0-9]\z", false).is_match(s.as_bytes()).unwrap_or(false)
}

/// The settings with defaults: (on, `HH:MM`).
pub fn lead_morning_settings(raw: Option<&Value>) -> (bool, String) {
    let on = raw.and_then(|r| r.get("on")) == Some(&Value::Bool(true));
    let time = raw.and_then(|r| str_of(r, "time")).filter(|t| clock_time(t)).unwrap_or("07:30");
    (on, time.to_string())
}

/// The local calendar day of a time, `YYYY-MM-DD`.
pub fn morning_day_key(zone: &dyn Zone, ms: f64) -> String {
    let d = local(zone, ms);
    format!("{}-{:02}-{:02}", d.year, d.month, d.day)
}

/// Whether the pass is due: on, today's time has come, and not yet run today.
pub fn morning_due(zone: &dyn Zone, on: bool, time: &str, now: f64, last_day: Option<&str>) -> bool {
    if !on || last_day == Some(morning_day_key(zone, now).as_str()) {
        return false;
    }
    let mut parts = time.split(':').map(|p| p.parse::<i64>().unwrap_or(i64::MAX / 100));
    let (h, m) = (parts.next().unwrap_or(0), parts.next().unwrap_or(0));
    let d = local(zone, now);
    let minute = ((now + zone.offset_minutes(now) * 60_000.0) / 60_000.0).floor().rem_euclid(60.0) as i64;
    d.hour * 60 + minute >= h * 60 + m
}

fn words(title: &str) -> Vec<String> {
    let lower = title.to_lowercase();
    static WORD: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"[\p{L}\p{N}]+", false));
    let mut out = Vec::new();
    WORD.find_iter(lower.as_bytes(), |m| {
        let w = &lower[m.start()..m.end()];
        if len(w) > 1 {
            out.push(w.to_string());
        }
        true
    })
    .expect("fixed regex search");
    out
}

/// The share of words two titles have in common (of the larger set), 0 to 1.
pub fn title_similarity(a: &str, b: &str) -> f64 {
    let set_of = |t: &str| words(t).into_iter().collect::<std::collections::HashSet<_>>();
    let (x, y) = (set_of(a), set_of(b));
    if x.is_empty() || y.is_empty() {
        return 0.0;
    }
    x.intersection(&y).count() as f64 / x.len().max(y.len()) as f64
}

const STALE_MS: f64 = 45.0 * 24.0 * 3_600_000.0;
const OPEN: [&str; 3] = ["waiting", "queued", "deferred-quota"];
const PER_KIND: usize = 4;
const TOTAL: usize = 10;

fn proposal(kind: &str, id: String, action: Value, t: &Value, he: String, en: String, now: f64) -> Value {
    let mut task = Vec::new();
    if let Some(v) = t.get("id") {
        task.push(("id", v.clone()));
    }
    task.push(("title", Value::text(head(str_of(t, "title").unwrap_or(""), 90))));
    object(vec![
        ("id", Value::text(id)),
        ("kind", Value::text(kind)),
        ("action", action),
        ("task", object(task)),
        ("reason", object(vec![("he", Value::text(he)), ("en", Value::text(en))])),
        ("at", Value::number(now)),
    ])
}

/// The proposals of one morning pass: closes first, then re-orders, then splits.
pub fn morning_proposals(tasks: &[Value], now: f64, decided: &dyn Fn(&str) -> bool) -> Vec<Value> {
    let id_of = |t: &Value| str_of(t, "id").unwrap_or("").to_string();
    let title = |t: &Value| str_of(t, "title").unwrap_or("").to_string();
    let added = |t: &Value| num(t, "addedAt");
    let open: Vec<&Value> = tasks.iter().filter(|t| str_of(t, "status").is_some_and(|s| OPEN.contains(&s)) && !truthy(t.get("standing"))).collect();
    let mut closes = Vec::new();
    let mut closed: Vec<String> = Vec::new();
    let mut by_age = open.clone();
    by_age.sort_by(|a, b| added(a).unwrap_or(0.0).total_cmp(&added(b).unwrap_or(0.0)).then_with(|| name_order(&id_of(a), &id_of(b))));
    let kind_of = |t: &Value| str_of(t, "kind").unwrap_or("code").to_string();
    for (i, older) in by_age.iter().enumerate() {
        for newer in &by_age[i + 1..] {
            let new_id = id_of(newer);
            if closed.contains(&new_id) || kind_of(older) != kind_of(newer) {
                continue;
            }
            if words(&title(older)).len().min(words(&title(newer)).len()) < 3 || title_similarity(&title(older), &title(newer)) < 0.8 {
                continue;
            }
            closed.push(new_id.clone());
            let old_id = id_of(older);
            let old_title = title(older);
            let old = head(&old_title, 60);
            let action = object(vec![("type", Value::text("close")), ("id", Value::text(new_id.clone())), ("duplicateOf", Value::text(old_id.clone()))]);
            closes.push(proposal("close", format!("close:{new_id}:dup:{old_id}"), action, newer, format!("כפילות של משימה קיימת: \"{old}\""), format!("Duplicate of an existing task: \"{old}\""), now));
        }
    }
    for t in &open {
        let id = id_of(t);
        let Some(at) = added(t) else { continue };
        if closed.contains(&id) || str_of(t, "status") == Some("queued") || now - at < STALE_MS {
            continue;
        }
        let days = ((now - at) / 86_400_000.0).floor();
        closed.push(id.clone());
        let action = object(vec![("type", Value::text("close")), ("id", Value::text(id.clone()))]);
        closes.push(proposal("close", format!("close:{id}:stale"), action, t, format!("מחכה {days} ימים בלי להתחיל"), format!("Has waited {days} days without starting"), now));
    }
    let mut lines: Vec<(String, Vec<&Value>)> = Vec::new();
    for t in open.iter().filter(|t| !closed.contains(&id_of(t))) {
        let by = str_of(t, "runBy").unwrap_or("").to_string();
        match lines.iter_mut().find(|l| l.0 == by) {
            Some(l) => l.1.push(t),
            None => lines.push((by, vec![t])),
        }
    }
    let mut reorders = Vec::new();
    for (_, line) in &lines {
        let ranked: Vec<(String, &Value)> = line.iter().map(|t| (category_of(t), *t)).collect();
        let (top, top_category) = ranked.iter().map(|(c, _)| (rank(c), c.as_str())).min_by_key(|r| r.0).expect("a line has a task");
        let (top_he, top_en) = names(top_category);
        for (category, t) in &ranked {
            let (he, en) = names(category);
            let priority = str_of(t, "priority");
            let reason = if priority == Some("high") && rank(category) > top {
                (format!("סומנה \"גבוהה\" אבל \"{he}\" אחרי \"{top_he}\" בסדר הקטגוריות"), format!("Marked \"high\" but \"{en}\" comes after \"{top_en}\" in the category order"))
            } else if priority == Some("low") && rank(category) == top {
                (format!("סומנה \"נמוכה\" אבל \"{he}\" היא הקטגוריה החשובה בתור"), format!("Marked \"low\" but \"{en}\" is the most important category in the line"))
            } else {
                continue;
            };
            let id = id_of(t);
            let action = object(vec![("type", Value::text("priority")), ("id", Value::text(id.clone())), ("to", Value::text("normal"))]);
            reorders.push(proposal("reorder", format!("reorder:{id}:normal"), action, t, reason.0, reason.1, now));
        }
    }
    let mut splits = Vec::new();
    for t in &open {
        let id = id_of(t);
        if closed.contains(&id) || str_of(t, "kind") == Some("research") {
            continue;
        }
        let size = str_of(t, "size").filter(|s| !s.is_empty());
        if size == Some("L") || (size.is_none() && str_of(t, "goal").map_or(0, len) > 2500) {
            let action = object(vec![("type", Value::text("split")), ("id", Value::text(id.clone()))]);
            splits.push(proposal("split", format!("split:{id}"), action, t, "גדולה מדי להרצה אחת: לפצל לחלקים קטנים".to_string(), "Too big for one run: split into smaller parts".to_string(), now));
        }
    }
    let cut = |list: Vec<Value>| list.into_iter().filter(|p| !decided(str_of(p, "id").unwrap_or(""))).take(PER_KIND).collect::<Vec<_>>();
    let mut out = cut(closes);
    out.extend(cut(reorders));
    out.extend(cut(splits));
    out.truncate(TOTAL);
    out
}

const MEMORY_MAX: usize = 200;

fn live(e: &Value, now: f64) -> bool {
    let ttl = match str_of(e, "decision") {
        Some("approve") => 30.0 * 24.0 * 3_600_000.0,
        Some("reject") => 90.0 * 24.0 * 3_600_000.0,
        Some("later") => 20.0 * 3_600_000.0,
        _ => return false,
    };
    num(e, "at").is_some_and(|at| now - at < ttl)
}

/// Whether a proposal was answered and the answer still holds.
pub fn is_decided(memory: &[Value], key: &str, now: f64) -> bool {
    memory.iter().any(|e| str_of(e, "key") == Some(key) && live(e, now))
}

/// The list with this answer: older answers to it and expired ones dropped, the newest 200 kept.
pub fn remember(memory: &[Value], key: &str, decision: &str, now: f64) -> Vec<Value> {
    let mut out: Vec<Value> = memory.iter().filter(|e| str_of(e, "key") != Some(key) && live(e, now)).cloned().collect();
    out.push(object(vec![("key", Value::text(key)), ("decision", Value::text(decision)), ("at", Value::number(now))]));
    last(out, MEMORY_MAX)
}

/// A list read from a file: only well-formed live entries.
pub fn clean_memory(raw: Option<&Value>, now: f64) -> Vec<Value> {
    let Some(Value::Arr(all)) = raw else { return Vec::new() };
    last(all.iter().filter(|e| str_of(e, "key").is_some_and(|k| len(k) <= 120) && live(e, now)).cloned().collect(), MEMORY_MAX)
}

/// What the morning pass asks of its host: the board, the lead channel and the phone note.
pub trait MorningHost {
    /// The board's tasks.
    fn tasks(&mut self) -> Result<Vec<Value>, String>;
    /// Sets a task's priority; the board's refusal as an error.
    fn set_priority(&mut self, id: &str, priority: &str) -> Result<(), String>;
    /// Skips a task with a note.
    fn skip(&mut self, id: &str, note: &str) -> Result<(), String>;
    /// Puts a request in the lead channel.
    fn for_claude(&mut self, kind: &str, text: &str);
    /// Tells the owner how many proposals wait.
    fn notify(&mut self, count: usize);
    /// Writes the file (absent file: nothing).
    fn write(&mut self, file: &Path, text: &str);
}

/// Does what an approved proposal says.
pub fn apply_proposal(p: &Value, host: &mut impl MorningHost) -> Result<(), String> {
    let null = Value::Null;
    let act = p.get("action").unwrap_or(&null);
    let id = str_of(act, "id").unwrap_or("");
    match str_of(act, "type") {
        Some("priority") => host.set_priority(id, str_of(act, "to").unwrap_or("")),
        Some("close") => match str_of(act, "duplicateOf").filter(|d| !d.is_empty()) {
            Some(d) => host.skip(id, &format!("Closed on your approval (the morning pass): duplicate of {d}.")),
            None => host.skip(id, "Closed on your approval (the morning pass): it waited for weeks."),
        },
        _ => {
            let title = p.get("task").and_then(|t| str_of(t, "title")).unwrap_or("");
            host.for_claude("decision", &format!("Split this task into smaller ones that each fit one run (approved in the morning pass): {id} \"{title}\""));
            Ok(())
        }
    }
}

/// The morning pass: the pending proposals and the decision memory. The caller keeps the timer.
#[derive(Debug, Default)]
pub struct LeadMorning {
    pending: Vec<Value>,
    memory: Vec<Value>,
    last_day: Option<String>,
}

impl LeadMorning {
    /// Reads the file's text (`None`: no file); broken JSON is an error.
    pub fn load(&mut self, text: Option<&str>, now: f64) -> Result<(), Broken> {
        let raw = Value::parse(text.unwrap_or("{}")).filter(|r| *r != Value::Null).ok_or(Broken)?;
        self.last_day = str_of(&raw, "lastDay").map(str::to_string);
        self.memory = clean_memory(raw.get("memory"), now);
        if let Some(Value::Arr(all)) = raw.get("pending") {
            self.pending = all.iter().filter(|p| str_of(p, "id").is_some() && ["action", "task", "reason"].iter().all(|k| truthy(p.get(k)))).take(20).cloned().collect();
        }
        Ok(())
    }

    fn save(&self, file: &Path, host: &mut impl MorningHost) {
        let mut members = Vec::new();
        if let Some(day) = &self.last_day {
            members.push(("lastDay", Value::text(day.clone())));
        }
        members.push(("pending", Value::Arr(self.pending.clone())));
        members.push(("memory", Value::Arr(self.memory.clone())));
        host.write(file, &object(members).write());
    }

    /// One check: runs the pass when it is due.
    pub fn tick(&mut self, settings: Option<&Value>, zone: &dyn Zone, now: f64, file: &Path, host: &mut impl MorningHost) -> Result<(), String> {
        let (on, time) = lead_morning_settings(settings);
        if morning_due(zone, on, &time, now, self.last_day.as_deref()) {
            self.run(zone, now, file, host)?;
        }
        Ok(())
    }

    /// Looks at the board now and replaces the pending proposals (it proposes, never acts).
    pub fn run(&mut self, zone: &dyn Zone, now: f64, file: &Path, host: &mut impl MorningHost) -> Result<Vec<Value>, String> {
        self.memory.retain(|e| num(e, "at").is_some_and(|at| now - at < 90.0 * 24.0 * 3_600_000.0));
        let tasks = host.tasks()?;
        let memory = &self.memory;
        self.pending = morning_proposals(&tasks, now, &|id| is_decided(memory, id, now));
        self.last_day = Some(morning_day_key(zone, now));
        self.save(file, host);
        if !self.pending.is_empty() {
            host.notify(self.pending.len());
        }
        Ok(self.list(now))
    }

    /// The proposals waiting for an answer.
    pub fn list(&self, now: f64) -> Vec<Value> {
        self.pending.iter().filter(|p| !is_decided(&self.memory, str_of(p, "id").unwrap_or(""), now)).cloned().collect()
    }

    /// The remembered answers' count.
    pub fn memory_size(&self) -> usize {
        self.memory.len()
    }

    /// The owner's answer to one proposal; `approve` acts first, and a refusal leaves the proposal. False: no such one.
    pub fn decide(&mut self, id: &str, decision: &str, now: f64, file: &Path, host: &mut impl MorningHost) -> Result<bool, String> {
        let Some(p) = self.pending.iter().find(|p| str_of(p, "id") == Some(id)).cloned() else { return Ok(false) };
        if decision == "approve" {
            apply_proposal(&p, host)?;
        }
        self.memory = remember(&self.memory, id, decision, now);
        if decision != "later" {
            self.pending.retain(|x| str_of(x, "id") != Some(id));
        }
        self.save(file, host);
        Ok(true)
    }
}
