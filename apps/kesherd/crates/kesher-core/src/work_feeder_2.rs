//! The rest of the work feeder (UA2): the lanes, the "split the list" task and the feeder itself, as
//! packages/core/src/work-feeder.ts (`splitGoal`, `lanesOf`, `READY_FILE`, `feederOn`, `feedAddInput`, `WorkFeeder`):
//! change them together. The decisions are in [`crate::work_feeder`]. Library only, nothing calls it yet, and nothing
//! here starts a timer: the caller calls [`WorkFeeder::tick`] every [`EVERY_MS`].

use std::collections::HashSet;
use std::path::PathBuf;

use kesher_base::js;

use crate::json::Value;
use crate::store::chats::write_atomic;
use crate::work_feeder::{
    plan_feed, BoardTask, Draft, FeedExecutor, FeedInput, FeedLane, FeedPick, FeedPlan, FeedSkip, OpenItem, WorkLine, WorkSize, SPLIT_ID,
};

pub const EVERY_MS: f64 = 300_000.0;
pub const SPARE: f64 = 1.0;
pub const PER_PASS: f64 = 4.0;
pub const DAILY_CAP: f64 = 200.0;
pub const BRAKE: usize = 4;
pub const SPLIT_MS: f64 = 4.0 * 3_600_000.0;
pub const IDLE_MS: f64 = 10.0 * 60_000.0;
pub const READY_FILE: &str = "docs/READY_TASKS.md";
const SPLIT_MARK: &str = "Feeder: split the work list";
const HOLDS: [&str; 5] = ["waiting", "queued", "running", "needs-approval", "deferred-quota"];

/// The task that turns the next items into small ready tasks.
pub fn split_goal(items: &[String], last_id: f64, ready: bool, kesherd: bool) -> String {
    let next = Value::number(last_id + 1.0).write();
    let format = if ready {
        format!("its head says the format; ids go on from RT-{next}")
    } else {
        format!("create it with a `## Tasks` heading; each task is `### RT-n: Title`, then a line `Size S · Who ANY · Paths src/**`, an optional `Check: <command>` line, then what to build; ids go on from RT-{next}")
    };
    let rows = if kesherd { ", and for a K row in docs/KESHERD.md" } else { "" };
    let mut lines = vec![
        format!("{SPLIT_MARK}. The coding agents are free and nothing in the lists is ready for them. Write 6 to 12 small tasks at the end of docs/READY_TASKS.md ({format}). Change only that file."),
        format!("Take them from these open items (search for each one in docs/WORK_LIST.md{rows}):"),
    ];
    lines.extend(items.iter().map(|x| format!("- {x}")));
    let claude = if ready { " A part that the head of that file gives to Claude says Who CLAUDE." } else { "" };
    lines.push(format!("Each task: one place in the code and its test, at most a few hours, no decision of the owner, no device, no install, and nothing that another task in the list must finish first. Name the exact files and how to check it. Search the code first and leave out what is already built.{claude}"));
    lines.push("Leave out anything that needs an install or a download.".to_string());
    lines.push("If an item cannot be split without a decision, leave it out and name the decision in your report.".to_string());
    lines.join("\n")
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(Value::Num(n)) => n.parse::<f64>().is_ok_and(|x| x != 0.0),
        Some(_) => true,
    }
}

fn number(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64)
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn strings(v: &Value, key: &str) -> Vec<String> {
    list(v, key).iter().filter_map(|x| x.as_str().map(String::from)).collect()
}

fn holds(t: &Value) -> bool {
    HOLDS.contains(&text(t, "status"))
}

/// `codexSettingsOf`, the three parts a lane reads: on, at once, and a day.
fn codex_lane_settings(x: Option<&Value>) -> (bool, f64, f64) {
    let at = |key| x.and_then(|x| x.get(key));
    let round = |n: f64| (n + 0.5).floor();
    let cap = number(at("dailyCap")).map_or(500.0, |n| if n == 1e9 { n } else { round(n).clamp(0.0, 1000.0) });
    let parallel = number(at("parallel")).map_or(3.0, |n| round(n).clamp(1.0, 12.0));
    (at("enabled") == Some(&Value::Bool(true)), parallel, cap)
}

/// Each executor's room now, from the inbox's own state (`TaskInbox.state`, as JSON).
pub fn lanes_of(s: &Value, now: f64) -> Vec<FeedLane> {
    let settings = s.get("settings");
    let tasks = list(s, "tasks");
    let lane = |executor: FeedExecutor, open: bool, parallel: f64, left: f64| {
        let held = tasks.iter().filter(|t| text(t, "runBy") == executor.as_str() && holds(t)).count() as f64;
        let room = if open { (parallel + SPARE - held).min(left).max(0.0) } else { 0.0 };
        FeedLane { executor, open, room: room as usize }
    };
    let part = |name: &str, key: &str| settings.and_then(|x| x.get(name)).and_then(|x| x.get(key));
    // The spread of the defaults and what was saved.
    let on = |name: &str, key: &str, default: bool| part(name, key).map_or(default, |v| truthy(Some(v)));
    let of = |name: &str, key: &str, default: f64| part(name, key).map_or(default, |v| v.as_f64().unwrap_or(0.0));
    let left = |cap: f64, used: Option<f64>| (cap - used.unwrap_or(0.0)).max(0.0);
    let state = |name: &str| s.get(name).filter(|v| truthy(Some(v)));
    let (cx_on, cx_parallel, cx_cap) = codex_lane_settings(settings.and_then(|x| x.get("codex")));
    let codex = state("codex");
    let ghost = state("ghostcli");
    let claude = state("claude");
    let has = |v: Option<&Value>, key| truthy(v.and_then(|v| v.get(key)));
    vec![
        lane(FeedExecutor::Codex, cx_on && codex.is_some() && !has(codex, "blocked"), cx_parallel, left(cx_cap, number(codex.and_then(|c| c.get("used"))))),
        lane(
            FeedExecutor::Ghostcli,
            on("ghostcli", "enabled", true)
                && has(ghost, "ready")
                && ghost.and_then(|g| g.get("answering")) != Some(&Value::Bool(false))
                && !(number(ghost.and_then(|g| g.get("until"))).unwrap_or(0.0) > now),
            of("ghostcli", "parallel", 3.0),
            left(of("ghostcli", "dailyCap", 300.0), number(ghost.and_then(|g| g.get("used")))),
        ),
        // With "Run tap per task" on, a Claude Code task waits for the owner: the feeder adds none.
        lane(FeedExecutor::Claude, on("claude", "enabled", true) && !on("claude", "askRun", true) && claude.is_some() && !has(claude, "blocked"), 1.0, f64::INFINITY),
    ]
}

/// Whether the feeder may look now (`taskInbox` settings as JSON).
pub fn feeder_on(s: &Value) -> bool {
    truthy(s.get("enabled"))
        && !truthy(s.get("paused"))
        && s.get("loop") != Some(&Value::Bool(false))
        && s.get("feeder") == Some(&Value::Bool(true))
        && truthy(s.get("repo"))
}

/// A pick as the inbox's "add task". Always risk "medium": fed work never moves by itself to a local or free agent.
pub fn feed_add_input(p: &FeedPick) -> Value {
    let source = if p.item_id.starts_with("RT-") { READY_FILE } else { "docs/WORK_LIST.md" };
    let mut out: Vec<(String, Value)> = [
        ("title", p.title.as_str()),
        ("goal", &p.goal),
        ("executor", p.executor.as_str()),
        ("size", p.size.as_str()),
        ("category", &p.category),
        ("kind", "code"),
        ("risk", "medium"),
        ("source", source),
    ]
    .iter()
    .map(|(k, v)| (k.to_string(), Value::text(*v)))
    .collect();
    if let Some(paths) = &p.paths {
        out.push(("paths".into(), Value::Arr(paths.iter().map(Value::text).collect())));
    }
    if let Some(check) = p.check.as_ref().filter(|c| !c.is_empty()) {
        out.push(("check".into(), Value::text(check)));
    }
    Value::Obj(out)
}

/// The lists, from `main`.
#[derive(Debug, Default)]
pub struct Docs {
    pub work_list: Option<String>,
    pub kesherd: Option<String>,
    pub ready: Option<String>,
}

/// The work list as `@kesher/shared` reads it (`workListLines`, `openWorkItems`, `heldDrafts`): not ported here.
#[derive(Debug, Default)]
pub struct Lists {
    pub lines: Vec<WorkLine>,
    pub items: Vec<OpenItem>,
    pub drafts: Vec<Draft>,
}

/// Why an add failed: the inbox refused the item (400: its text, its paths), or something else broke.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AddError {
    Refused,
    Fault,
}

/// What the feeder needs from the app.
pub trait Deps {
    /// The state file (`None`: memory only).
    fn file(&self) -> Option<PathBuf>;
    fn now_ms(&self) -> f64;
    /// The local day of a time, `YYYY-MM-DD`.
    fn local_day(&self, ms: f64) -> String;
    /// [`feeder_on`].
    fn enabled(&self) -> bool;
    fn project_there(&self) -> bool {
        true
    }
    fn holds_private(&self, _text: &str) -> bool {
        false
    }
    /// `TaskInbox.state` as JSON.
    fn state(&self) -> Result<Value, String>;
    fn docs(&self) -> Result<Docs, String>;
    fn lists(&self, work_list: &str, tasks: &[Value]) -> Lists;
    fn category_of_title(&self, title: &str) -> Option<String>;
    fn add(&self, pick: &FeedPick) -> Result<String, AddError>;
    /// Titles of the lead's running cloud agents.
    fn busy_titles(&self) -> Vec<String> {
        Vec::new()
    }
    /// Tells the owner (and the lead).
    fn notify(&self, title: &str, body: &str);
}

/// What the feeder remembers between starts, as the object written to its file.
struct Saved(Vec<(String, Value)>);

impl Saved {
    fn new() -> Self {
        Saved(vec![("day".into(), Value::text("")), ("count".into(), Value::number(0.0)), ("made".into(), Value::Obj(Vec::new()))])
    }

    fn get(&self, key: &str) -> Option<&Value> {
        self.0.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    fn set(&mut self, key: &str, value: Value) {
        match self.0.iter_mut().find(|(k, _)| k == key) {
            Some((_, v)) => *v = value,
            None => self.0.push((key.to_string(), value)),
        }
    }

    fn num(&self, key: &str) -> f64 {
        number(self.get(key)).unwrap_or(0.0)
    }

    fn is(&self, key: &str, day: &str) -> bool {
        self.get(key).and_then(Value::as_str) == Some(day)
    }

    fn made(&mut self) -> &mut Vec<(String, Value)> {
        if !matches!(self.get("made"), Some(Value::Obj(_))) {
            self.set("made", Value::Obj(Vec::new()));
        }
        match self.0.iter_mut().find(|(k, _)| k == "made") {
            Some((_, Value::Obj(made))) => made,
            _ => unreachable!("made was just set to an object"),
        }
    }
}

fn put(object: &mut Vec<(String, Value)>, key: &str, value: &str) {
    match object.iter_mut().find(|(k, _)| k == key) {
        Some((_, v)) => *v = Value::text(value),
        None => object.push((key.to_string(), Value::text(value))),
    }
}

fn skip_he(why: FeedSkip) -> &'static str {
    match why {
        FeedSkip::Owner => "ממתינות לך או למכשיר",
        FeedSkip::Building => "כבר נבנות",
        FeedSkip::Built => "כבר נבנו",
        FeedSkip::After => "מחכות למשימה אחרת",
        FeedSkip::Runtime => "חלק ממעבר גדול שצריך לפצל",
        FeedSkip::Unclear => "עוד לא מנוסחות כמשימה",
        FeedSkip::Tried => "כבר נוסו",
        FeedSkip::Large => "גדולות מדי לסוכן אחד",
        FeedSkip::Paths => "דורשות קבצים שמחוץ למותר",
        FeedSkip::ClaudeOnly => "רק ל־Claude Code, שסגור עכשיו",
    }
}

/// `^###\s+RT-(\d{1,5})\b`, the largest number of the file (0 when there is none).
fn last_ready_id(md: &str) -> f64 {
    md.split(['\n', '\r', '\u{2028}', '\u{2029}'])
        .filter_map(|line| {
            let rest = line.strip_prefix("###")?;
            let after = rest.trim_start_matches(js::js_space);
            if after.len() == rest.len() {
                return None;
            }
            let after = after.strip_prefix("RT-")?;
            let digits = after.bytes().take_while(u8::is_ascii_digit).count();
            let ends = !after[digits..].starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_');
            ((1..=5).contains(&digits) && ends).then(|| after[..digits].parse().ok()).flatten()
        })
        .fold(0.0, f64::max)
}

/// The feeder. The caller never runs two looks at once: [`WorkFeeder::tick`] takes `&mut self`.
pub struct WorkFeeder<D: Deps> {
    deps: D,
    saved: Saved,
    loaded: bool,
    /// The lead's cloud agents seen running at the last look (their end is told once).
    cloud: usize,
    /// Since when agents stand idle with nothing ready, and whether that was told.
    idle: Option<(f64, bool)>,
}

impl<D: Deps> WorkFeeder<D> {
    pub fn new(deps: D) -> Self {
        WorkFeeder { deps, saved: Saved::new(), loaded: false, cloud: 0, idle: None }
    }

    pub fn deps(&self) -> &D {
        &self.deps
    }

    fn load(&mut self) {
        if std::mem::replace(&mut self.loaded, true) {
            return;
        }
        let Some(file) = self.deps.file() else { return };
        // No file yet, or a broken one: it starts empty (items with a task on the board are skipped anyway).
        let Some(Value::Obj(found)) = std::fs::read(file).ok().and_then(|b| Value::parse(&String::from_utf8_lossy(&b))) else { return };
        for (key, value) in found {
            self.saved.set(&key, value);
        }
        if !matches!(self.saved.get("made"), Some(Value::Obj(_))) {
            self.saved.set("made", Value::Obj(Vec::new()));
        }
        let count = match self.saved.get("count") {
            Some(Value::Str(s)) => js::trim(s).parse().unwrap_or(0.0),
            Some(Value::Bool(true)) => 1.0,
            v => number(v).unwrap_or(0.0),
        };
        self.saved.set("count", Value::number(count));
    }

    fn save(&mut self) {
        let Some(file) = self.deps.file() else { return };
        // Old items fall off: 2,000 is more than the list ever held open.
        let made = self.saved.made();
        made.drain(..made.len().saturating_sub(2000));
        // Whole or not at all. A write that fails is tried again at the next save.
        let _ = write_atomic(&file, Value::Obj(self.saved.0.clone()).write().as_bytes());
    }

    /// Whether the project's drive is connected; when it is not, the owner is told once.
    fn project_connected(&mut self) -> bool {
        let there = self.deps.project_there();
        // `there !== !goneTold`, where no `goneTold` yet reads as not told.
        if there == truthy(self.saved.get("goneTold")) {
            self.saved.set("goneTold", Value::Bool(!there));
            self.save();
            if !there {
                self.deps.notify("⚠ הכונן של הפרויקט לא מחובר / The project's drive is not connected", "לא נוספות משימות עד שהוא חוזר.\nNo tasks are added until it is back.");
            }
        }
        there
    }

    /// Whether the last [`BRAKE`] tasks it made that ended all failed.
    fn failing(&mut self, tasks: &[Value]) -> bool {
        let made = self.saved.made();
        let mut ended: Vec<&Value> = made
            .iter()
            .filter_map(|(_, id)| tasks.iter().rev().find(|t| t.get("id") == Some(id)))
            .filter(|t| ["done", "partial", "failed"].contains(&text(t, "status")))
            .collect();
        let at = |t: &Value| number(t.get("endedAt")).unwrap_or(0.0);
        ended.sort_by(|a, b| at(a).total_cmp(&at(b)));
        let last = &ended[ended.len().saturating_sub(BRAKE)..];
        last.len() == BRAKE && last.iter().all(|t| text(t, "status") == "failed") && at(last[BRAKE - 1]) > self.deps.now_ms() - 24.0 * 3_600_000.0
    }

    /// One look. Returns how many tasks it made.
    pub fn tick(&mut self) -> Result<usize, String> {
        if !self.deps.enabled() {
            self.idle = None;
            return Ok(0);
        }
        self.load();
        if !self.project_connected() {
            return Ok(0);
        }
        let busy = self.deps.busy_titles();
        if self.cloud > 0 && busy.is_empty() {
            self.deps.notify("☁ כל סוכני הענן סיימו / All cloud agents ended", &format!("{} עבדו בבדיקה הקודמת, ועכשיו אף אחד.\nThe lead Claude session has no running agent.", self.cloud));
        }
        self.cloud = busy.len();
        let now = self.deps.now_ms();
        let day = self.deps.local_day(now);
        if !self.saved.is("day", &day) {
            self.saved.set("day", Value::text(&day));
            self.saved.set("count", Value::number(0.0));
        }
        let s = self.deps.state()?;
        let lanes = lanes_of(&s, now);
        if !lanes.iter().any(|l| l.room > 0) || self.saved.is("brakeDay", &day) || self.saved.num("count") >= DAILY_CAP {
            self.idle = None;
            return Ok(0);
        }
        let tasks = list(&s, "tasks");
        if self.failing(tasks) {
            self.saved.set("brakeDay", Value::text(&day));
            self.save();
            self.deps.notify("⏸ הוספת משימות נעצרה להיום / Feeding stopped for today", &format!("{BRAKE} משימות ברצף מרשימת העבודה נכשלו. צריך לבדוק למה לפני שממשיכים.\n{BRAKE} tasks in a row from the work list failed."));
            return Ok(0);
        }
        let docs = self.deps.docs()?;
        let Some(work_list) = docs.work_list.as_deref().filter(|w| !w.is_empty()) else {
            // Never silent.
            if !self.saved.is("unreadDay", &day) {
                self.saved.set("unreadDay", Value::text(&day));
                self.save();
                self.deps.notify("⚠ רשימת העבודה לא נקראת / The work list cannot be read", "הסוכנים לא מקבלים משימות חדשות עד שזה יתוקן.\nNo new tasks for the agents until this is fixed (docs/WORK_LIST.md on main).");
            }
            return Ok(0);
        };
        let ready = docs.ready.as_deref().unwrap_or_default();
        let kesherd = docs.kesherd.as_deref().unwrap_or_default();
        let lists = self.deps.lists(work_list, tasks);
        let board: Vec<BoardTask> = tasks.iter().map(|t| BoardTask { goal: text(t, "goal").into(), note: text(t, "note").into() }).collect();
        let made: HashSet<String> = self.saved.made().iter().map(|(k, _)| k.clone()).collect();
        let settings = s.get("settings").cloned().unwrap_or(Value::Null);
        let deps = &self.deps;
        let private = |text: &str| deps.holds_private(text);
        let category = |title: &str| deps.category_of_title(title);
        let mut plan: FeedPlan = plan_feed(&FeedInput {
            work_list_lines: &lists.lines,
            items: &lists.items,
            drafts: &lists.drafts,
            ready,
            kesherd,
            tasks: &board,
            made: &made,
            lanes: &lanes,
            busy_titles: &busy,
            allowed_paths: &strings(&settings, "allowedPaths"),
            commands: &strings(&settings, "commands"),
            limit: PER_PASS.min(DAILY_CAP - self.saved.num("count")).max(0.0) as usize,
            holds_private: Some(&private),
            category_of_title: &category,
        });
        // Nothing ready and an agent free: one task writes the next small tasks.
        let free: Vec<FeedExecutor> = lanes
            .iter()
            .filter(|l| l.room > 0 && !tasks.iter().any(|t| text(t, "runBy") == l.executor.as_str() && holds(t)))
            .map(|l| l.executor)
            .collect();
        let split_open = tasks.iter().any(|t| holds(t) && text(t, "goal").contains(SPLIT_MARK));
        if plan.picks.is_empty() && plan.ready == 0 && !plan.split.is_empty() && !free.is_empty() && !split_open && now - self.saved.num("splitAt") >= SPLIT_MS {
            self.saved.set("splitAt", Value::number(now));
            let last_id = self.saved.num("splitLast").max(last_ready_id(ready));
            self.saved.set("splitLast", Value::number(last_id + 12.0));
            let to = [FeedExecutor::Claude, FeedExecutor::Codex, FeedExecutor::Ghostcli].into_iter().find(|e| free.contains(e));
            if let Some(executor) = to {
                plan.picks.push(FeedPick {
                    item_id: SPLIT_ID.into(),
                    executor,
                    title: "0a – אוטונומיה: לפצל את רשימת העבודה למשימות מוכנות".into(),
                    goal: split_goal(&plan.split, last_id, !ready.is_empty(), !kesherd.is_empty()),
                    category: "0a".into(),
                    size: WorkSize::S,
                    paths: Some(vec![READY_FILE.into()]),
                    check: None,
                });
            }
        }
        let mut n = 0;
        for p in &plan.picks {
            if !self.project_connected() {
                break;
            }
            // Each split task is kept under its own key, so failed ones count for the stop; its items are not split again.
            let is_split = p.item_id == SPLIT_ID;
            let key = if is_split { format!("{SPLIT_ID}@{}", Value::number(now).write()) } else { p.item_id.clone() };
            // Written down before the add: a crash or a refused add never makes the same item twice.
            let mut marks = vec![key.clone()];
            if is_split {
                marks.extend(plan.split.iter().map(|x| format!("{SPLIT_ID}:{}", x.split(':').next().unwrap_or_default())));
            }
            for m in &marks {
                put(self.saved.made(), m, "");
            }
            let count = self.saved.num("count");
            self.saved.set("count", Value::number(count + 1.0));
            self.save();
            match self.deps.add(p) {
                Ok(id) => {
                    put(self.saved.made(), &key, &id);
                    n += 1;
                }
                // Refused: it stays "tried" and the next item is used at the next look.
                Err(AddError::Refused) => continue,
                // Anything else is not the item's fault: forget it and stop.
                Err(AddError::Fault) => {
                    self.saved.made().retain(|(k, _)| !marks.contains(k));
                    let count = self.saved.num("count");
                    self.saved.set("count", Value::number(count - 1.0));
                    break;
                }
            }
        }
        self.save();
        self.tell_idle(tasks, &lanes, &plan, n, now);
        Ok(n)
    }

    /// Tells the owner once when an open executor has nothing at all to do and no item is ready for it.
    fn tell_idle(&mut self, tasks: &[Value], lanes: &[FeedLane], plan: &FeedPlan, made: usize, now: f64) {
        let empty: Vec<&str> = lanes
            .iter()
            .filter(|l| l.open && !tasks.iter().any(|t| text(t, "runBy") == l.executor.as_str() && holds(t)))
            .map(|l| match l.executor {
                FeedExecutor::Codex => "Codex",
                FeedExecutor::Ghostcli => "GhostCLI",
                FeedExecutor::Claude => "Claude Code",
            })
            .collect();
        if made > 0 || empty.is_empty() {
            self.idle = None;
            return;
        }
        let (since, told) = *self.idle.get_or_insert((now, false));
        if told || now - since < IDLE_MS {
            return;
        }
        self.idle = Some((since, true));
        let mut why: Vec<(FeedSkip, usize)> = plan.skipped.iter().copied().filter(|(k, _)| *k != FeedSkip::Built).collect();
        why.sort_by_key(|(_, v)| std::cmp::Reverse(*v));
        let why: Vec<String> = why.iter().take(4).map(|(k, v)| format!("{v} {}", skip_he(*k))).collect();
        let he = if why.is_empty() { "אין משימות פתוחות ברשימת העבודה.".to_string() } else { format!("ברשימת העבודה: {}.", why.join(" · ")) };
        self.deps.notify(&format!("💤 {}: אין משימות מוכנות / no work is ready", empty.join(", ")), &format!("{he}\nThe work list has nothing an agent can start now."));
    }
}
