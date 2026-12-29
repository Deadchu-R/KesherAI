//! The model-free parts of the lead chat, ported from `packages/shared/src/lead-chat.ts` with `findExisting`,
//! `existingText` and `leadEstimate` of `lead-feed.ts`, `shortTitle`, `designTaskGoal` and the "a task sentence" check
//! of `parseIntent` (library only, nothing calls it yet). Boards and inputs are JSON values.

use crate::json::Value;
use crate::lead_inbox::{plain_short, truthy};
use crate::port::work_list_rows;
use crate::tasks::sensitivity::{touches_security, Task};
use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js::{head, len, one_space, trim};

const CONTEXT_CHARS: usize = 3600;
const SLICE_CHARS: usize = 1500;
/// Claude Code stops for the lead chat at this share of the weekly window (percent).
pub const CLAUDE_WEEK_STOP_PCT: f64 = 95.0;
const DESIGN_TITLE_CHARS: usize = 160;

/// A lazily compiled pattern; `i` for any letter case.
macro_rules! re {
    ($source:expr) => {{
        static RE: std::sync::LazyLock<grep_regex::RegexMatcher> = std::sync::LazyLock::new(|| kesher_base::js::pattern($source, false));
        &*RE
    }};
    ($source:expr, i) => {{
        static RE: std::sync::LazyLock<grep_regex::RegexMatcher> = std::sync::LazyLock::new(|| kesher_base::js::pattern($source, true));
        &*RE
    }};
}
pub(crate) use re;

pub(crate) fn found(re: &RegexMatcher, text: &str) -> bool {
    re.is_match(text.as_bytes()).unwrap_or(false)
}

/// The first match's span.
fn first(re: &RegexMatcher, text: &str) -> Option<(usize, usize)> {
    re.find(text.as_bytes()).ok().flatten().map(|m| (m.start(), m.end()))
}

/// Capture groups of the first match.
pub(crate) fn groups<'a>(re: &RegexMatcher, text: &'a str) -> Option<Vec<&'a str>> {
    let mut caps = re.new_captures().ok()?;
    re.captures(text.as_bytes(), &mut caps).ok()?.then(|| (0..caps.len()).map(|i| caps.get(i).map_or("", |m| &text[m.start()..m.end()])).collect())
}

/// Every match replaced by `with`.
pub(crate) fn replace(re: &RegexMatcher, text: &str, with: &str) -> String {
    let (mut out, mut end) = (String::new(), 0);
    let _ = re.find_iter(text.as_bytes(), |m| {
        out.push_str(&text[end..m.start()]);
        out.push_str(with);
        end = m.end();
        true
    });
    out.push_str(&text[end..]);
    out
}

/// The text without what a `^` pattern matched at its start.
pub(crate) fn without_start<'a>(re: &RegexMatcher, text: &'a str) -> &'a str {
    first(re, text).map_or(text, |(_, end)| &text[end..])
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

/// `shortTitle`: one line, cut at a word, with "…" when cut.
pub fn short_title(s: &str, max: usize) -> String {
    let plain: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let t = head(trim(&one_space(&plain)), 10_000).to_string();
    if len(&t) <= max {
        return t;
    }
    let cut = head(&t, max.saturating_sub(1));
    let cut = cut.rfind(' ').filter(|at| len(&cut[..*at]) >= max / 3).map_or(cut, |at| &cut[..at]);
    format!("{}…", cut.trim_end_matches(|c| kesher_base::js::js_space(c) || ",.;:-–—([".contains(c)))
}

/// Whether a text has Hebrew letters.
pub fn has_hebrew_letters(s: &str) -> bool {
    s.chars().any(|c| ('\u{0590}'..='\u{05FF}').contains(&c))
}

/// Whether the task chat's instant rules read this sentence (`parseIntent` on an empty board).
fn is_board_sentence(text: &str) -> bool {
    let trimmed = trim(text).trim_end_matches(['?', '!', '.']);
    let t = one_space(trimmed);
    if t.is_empty() {
        return false;
    }
    let t = t.as_str();
    found(re!(r"^(?:בטל|תבטל|ביטול|undo)(?:{S}+(?:אחרון|את האחרון|last))?$", i), t)
        || found(re!(r"^(?:היסטוריה|יומן שינויים|מה שיניתי|log|history|action log)$", i), t)
        || found(re!(r"^(?:מה המצב|סיכום(?: להיום)?|סטטוס|מה היום|status|summary|today|what'?s the status|daily summary)$", i), t)
        || (found(re!(r"מכס(?:ה|ות)|quotas?{B}", i), t) && found(re!(r"^(?:מה|כמה|איזה|show|what|how)", i), t))
        || found(re!(r"מחכ(?:ה|ות){S}+(?:לי|ממני)|wait(?:s|ing)?{S}+for{S}+me", i), t)
        || found(re!(r"^(?:תוסיף|תוסיפי|הוסיפי|הוסף|תיצור|צור|add|create){S}+(?:לי{S}+|a{S}+|new{S}+)*(?:משימה|task){S}*(?:חדשה{S}*)?[:\-–]?{S}*(?:ל{S}*)?(.+)$", i), t)
        || found(re!(r"תקוע|stuck", i), t)
        || found(re!(r"(?:close|clear|סגור|תסגור).*(?:בוצע|בוצעו|הסתיים|already{S}+done|done|finished)", i), t)
        || found(re!(r"כפיל|duplicat|dupes?{B}", i), t)
        || found(re!(r"(?:move|put|bring|העבר|הזז|תעביר|תזיז|קדם|תקדם){S}+(.+?){S}+(?:to the top|to top|first|up|לראש|למעלה|להתחלה|קדימה)$", i), t)
        || found(re!(r"^(?:prioritize|תעדיף|העדף){S}+(.+)$", i), t)
        || found(re!(r"(?:change|set|שנה|תשנה|העבר|תעביר){S}+(?:the{S}+)?(?:category|קטגוריה|הקטגוריה){S}+(?:of{S}+|של{S}+)?(.+?){S}+(?:to{S}+|ל[-־]?{S}*)([^\s\x{FEFF}].*)$", i), t)
        || groups(re!(r"^(?:give|assign|send|hand|תן|תני|תעביר|העבר|שייך|תשייך|שלח){S}+(.+?){S}+(?:to{S}+|ל[-־]?{S}*)(.+)$", i), t).is_some_and(|g| {
            found(re!(r"gemini|ג['׳]?מיני|antigravity|אנטי{S}*-?גרביטי|open{S}*code|אופן{S}*קוד|ghost{S}*-?cli|גוסט|codex|קודקס|claude|opus|קלוד|אופוס|local|מקומי", i), g[2])
        })
}

/// `classifyLead`: which kind of request a message is (first match wins).
pub fn classify_lead(text: &str) -> &'static str {
    let t = one_space(trim(text));
    let t = t.as_str();
    let task_words = || found(re!(r"משימ|{B}tasks?{B}", i), t);
    if t.is_empty() {
        return "tasks";
    }
    if found(re!(r"(?:^|{S})(?:פתח|תפתח|הפעל|תפעיל|עדכן|תעדכן|תקן|תתקן|סגור|תסגור|open|start|launch|update|repair|fix|restart|stop|close){S}+(?:את{S}+|the{S}+)?(?:kesher{S}*ai|kesher|קשר{S}*אי|קשר|ה?קומפניון|companion)(?:{S}|$|[?!.])", i), &format!(" {t} ")) {
        "companion"
    } else if found(re!(r"^(?:תחקור|חקור|מחקר|תעשה מחקר|הוסף מחקר|תוסיף מחקר|research|investigate|look into|find out how)(?:[^\p{L}\p{N}]|$)", i), t) {
        "research"
    } else if found(re!(r"^(?:עצב|תעצב|עיצוב|תכנן מסך|design|mock-?up|redesign)(?:[^\p{L}\p{N}]|$)|(?:^|[^\p{L}\p{N}])(?:mock-?up|design board)(?:[^\p{L}\p{N}]|$)|מוקאפ|לוח עיצוב", i), t) && !task_words() {
        "design"
    } else if (found(re!(r"קטגור|categor", i), t) && found(re!(r"סטטוס|מצב|status|איפה|where|התקדמות|progress|עומד|how far", i), t))
        || (found(re!(r"מה (?:הבא|הלאה|הדבר הבא|בתור)|הבא בתור|what'?s next|what next|next up|next in line", i), t) && !task_words())
    {
        "next"
    } else if found(re!(r"^(?:מה המצב|איפה אנחנו|סטטוס|סיכום|מה קורה|status|where are we|what'?s the state|project status)(?:[^\p{L}\p{N}]|$)", i), t) {
        "status"
    } else if is_board_sentence(t)
        || found(re!(r"(?:פצל|split|מיין|sort|דלג|skip|assign|תן את|give){B}", i), t)
        || found(re!(r"משימ|{B}tasks?{B}|{B}board{B}|לוח|תור|{B}queue{B}|מכס|quota|תקוע|stuck|כפיל|duplicate|קטגור|categor|undo|בטל|היסטוריה", i), t)
    {
        "tasks"
    } else if found(re!(r"^(?:תקן|תתקן|בנה|תבנה|תממש|מימוש|תוסיף|הוסף|שפר|תשפר|פתור|כתוב|implement|build|fix|add|refactor|rewrite|migrate|improve|make|change|update the|write)(?:[^\p{L}\p{N}]|$)|(?:^|[^\p{L}\p{N}])(?:באג|bug|פיצ'?ר|feature|refactor|endpoint|component|קומפוננט)(?:[^\p{L}\p{N}]|$)", i), t) {
        "code"
    } else if found(re!(r"\?{S}*$|^(?:מה|מי|מתי|איפה|למה|כמה|איזה|האם|איך|what|who|when|where|why|how|which|is|are|does|do)(?:[^\p{L}\p{N}]|$)", i), t) {
        "ask"
    } else {
        "tasks"
    }
}

/// `companionCommandOf`.
pub fn companion_command_of(text: &str) -> Option<&'static str> {
    [
        ("update", re!(r"עדכן|תעדכן|{B}update{B}", i)),
        ("repair", re!(r"תקן|תתקן|{B}repair{B}|{B}fix{B}", i)),
        ("restart", re!(r"הפעל מחדש|תפעיל מחדש|{B}restart{B}", i)),
        ("stop", re!(r"סגור|תסגור|{B}stop{B}|{B}close{B}", i)),
        ("open", re!(r"פתח|תפתח|הפעל|תפעיל|{B}open{B}|{B}start{B}|{B}launch{B}", i)),
    ]
    .into_iter()
    .find(|(_, re)| found(re, text))
    .map(|(command, _)| command)
}

fn secure(text: &str) -> bool {
    touches_security(&Task { title: text.to_string(), ..Task::default() })
}

/// `sizeOfRequest`: S, M or L from the words and the length.
pub fn size_of_request(text: &str) -> &'static str {
    let big = re!(r"{B}architect[A-Za-z0-9_]*|ארכיטקטור|{B}redesign the (?:core|engine|server){B}|{B}migrat[A-Za-z0-9_]+|{B}rewrite{B}|מיגרציה|כתיבה מחדש|{B}across (?:the )?(?:whole )?(?:repo|app|packages){B}|בכל הפרויקט|בכל הקוד", i);
    let small = re!(r"{B}typo{B}|{B}rename{B}|{B}colou?r{B}|{B}text{B}|{B}label{B}|{B}tooltip{B}|שגיאת כתיב|צבע|טקסט|כפתור|תווית", i);
    if found(big, text) || secure(text) {
        "L"
    } else if found(small, text) && len(text) < 140 {
        "S"
    } else if len(text) > 400 {
        "L"
    } else {
        "M"
    }
}

/// Who a code request goes to.
pub struct CodePick {
    pub executor: &'static str,
    pub size: &'static str,
    pub claude: bool,
    pub why: &'static str,
}

/// `pickCodeExecutor`.
pub fn pick_code_executor(text: &str) -> CodePick {
    let size = size_of_request(text);
    let secure = secure(text);
    let named = [
        ("opencode", re!(r"{B}opencode{B}", i)),
        ("gemini-code", re!(r"gemini[\s\x{FEFF}-]*code|ג'?מיני קוד", i)),
        ("local", re!(r"{B}local{B}|מקומי", i)),
        ("claude", re!(r"claude|קלוד", i)),
    ]
    .into_iter()
    .find(|(_, re)| found(re, text))
    .map(|(name, _)| name);
    let pick = |executor, size, claude, why| CodePick { executor, size, claude, why };
    if secure || size == "L" || named == Some("claude") {
        let why = if secure { "security work stays with Claude Code" } else { "big or architectural work" };
        return pick("claude", if secure { "L" } else { size }, true, why);
    }
    match named {
        Some(named) => pick(named, size, false, "named by you"),
        None if size == "S" => pick("local", size, false, "small, nothing private"),
        None => pick("gemini-code", size, false, "ordinary code task, nothing private"),
    }
}

/// `claudeGuard`: the used percent of the window that blocks Claude Code now, if one does.
pub fn claude_guard(quota: Option<&Value>, now: f64) -> Option<f64> {
    let q = quota?;
    [("sevenDay", CLAUDE_WEEK_STOP_PCT), ("fiveHour", 100.0)].into_iter().find_map(|(key, max)| {
        let w = q.get(key)?;
        let number = |key| w.get(key).and_then(Value::as_f64);
        let used = number("usedPercentage")?;
        (number("resetsAt")? > now && used >= max).then_some(used)
    })
}

/// The body of the first section whose heading matches, on one line.
fn section(md: &str, heading: &RegexMatcher) -> String {
    let text = md.replace("\r\n", "\n").replace('\r', "\n");
    let title = re!(r"^#{1,6}{S}");
    let mut lines = text.split('\n').skip_while(|l| !(found(title, l) && found(heading, l)));
    if lines.next().is_none() {
        return String::new();
    }
    let out: Vec<&str> = lines.take_while(|l| !found(title, l)).map(trim).filter(|l| !l.is_empty()).collect();
    out.join(" ").replace(['`', '*', '_'], "")
}

fn standing_rules(handoff: &str) -> String {
    let re = re!(r"(?m)^#{1,6}{S}+(Standing rule[^\n]*)\n+([^\n]+)", i);
    let mut out = Vec::new();
    let mut at = 0;
    while out.len() < 5 {
        let Some(mut caps) = re.new_captures().ok() else { break };
        if !re.captures_at(handoff.as_bytes(), at, &mut caps).unwrap_or(false) {
            break;
        }
        let group = |i| caps.get(i).map_or("", |m: grep_matcher::Match| &handoff[m.start()..m.end()]);
        let name = without_start(re!(r"^Standing rule{S}*", i), group(1)).replace(['(', ')'], "");
        out.push(format!("{}: {}", short_title(&name, 50), short_title(&group(2).replace(['`', '*', '_'], ""), 110)));
        at = caps.get(0).map_or(handoff.len(), |m| m.end());
    }
    out.join("\n")
}

fn last_releases(handoff: &str) -> String {
    groups(re!(r"Released{S}+([^\n]{10,260})", i), handoff).map_or_else(String::new, |g| short_title(&g[1].replace(['`', '*', '_'], ""), 200))
}

/// The work list as one line per category, the most open first, at most eight.
fn work_line(md: &str) -> String {
    let mut by: Vec<(String, usize, usize, Option<String>)> = Vec::new();
    for (section, status, title) in work_list_rows(md) {
        let at = by.iter().position(|c| c.0 == section).unwrap_or_else(|| {
            by.push((section, 0, 0, None));
            by.len() - 1
        });
        let c = &mut by[at];
        if status == "done" {
            c.1 += 1;
        } else {
            c.2 += 1;
            if c.3.is_none() && (status == "next" || status == "doing") {
                c.3 = Some(title);
            }
        }
    }
    by.retain(|c| c.2 > 0);
    by.sort_by_key(|c| std::cmp::Reverse(c.2));
    by.iter()
        .take(8)
        .map(|(name, done, open, next)| {
            let next = next.as_ref().map_or_else(String::new, |n| format!(" → {}", short_title(n, 56)));
            format!("{} ✅{done} ⬜{open}{next}", short_title(name, 36))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn board_line(tasks: &[Value]) -> String {
    let n = |state: &str| tasks.iter().filter(|t| str_of(t, "state") == state).count();
    let running: Vec<String> = tasks.iter().filter(|t| str_of(t, "state") == "running").take(3).map(|t| short_title(str_of(t, "title"), 40)).collect();
    let names = if running.is_empty() { String::new() } else { format!("; running: {}", running.join(" | ")) };
    let wait = n("needs-approval") + n("failed") + n("partial");
    format!("waiting {}, queued {}, running {}, needs you {wait}, done {}{names}", n("waiting"), n("queued"), n("running"), n("done"))
}

/// The context pack.
#[derive(Debug, Clone, Default)]
pub struct LeadContext {
    pub text: String,
    pub state: String,
    pub rules: String,
    pub work: String,
    pub board: String,
    pub research: String,
    pub quotas: String,
    pub releases: String,
}

impl LeadContext {
    /// The pack as the TypeScript's object.
    pub fn to_json(&self) -> Value {
        let object = |members: &[(&str, Value)]| Value::Obj(members.iter().map(|(k, v)| (k.to_string(), v.clone())).collect());
        let parts = [("state", &self.state), ("rules", &self.rules), ("work", &self.work), ("board", &self.board), ("research", &self.research), ("quotas", &self.quotas), ("releases", &self.releases)];
        let parts = object(&parts.map(|(k, v)| (k, Value::text(v.as_str()))));
        object(&[("text", Value::text(self.text.as_str())), ("parts", parts)])
    }
}

/// Cut to `max` UTF-16 units, "…" at the end.
fn cap(text: String, max: usize) -> String {
    if len(&text) > max {
        format!("{}…", head(&text, max - 1))
    } else {
        text
    }
}

/// `buildLeadContext`: `input` is `{handoff?, workList?, tasks, research?, quotas?}`.
pub fn build_lead_context(input: &Value) -> LeadContext {
    let handoff = str_of(input, "handoff");
    let mut state = section(handoff, re!(r"^#{1,6}{S}+(?:State|[0-9]{2}\.[0-9]{2}{B})", i));
    if state.is_empty() {
        state = section(handoff, re!("TOP PRIORITY", i));
    }
    let research = list(input, "research");
    let more = if research.len() > 5 { format!(" (+{})", research.len() - 5) } else { String::new() };
    let quotas = list(input, "quotas").iter().map(|q| {
        let left = q.get("left").and_then(Value::as_f64).map_or_else(String::new, |left| format!(" {}%", (left * 100.0 + 0.5).floor()));
        format!("{} {}{left}", short_title(str_of(q, "name"), 24), str_of(q, "state"))
    });
    let mut c = LeadContext {
        text: String::new(),
        state: short_title(&state, 700),
        rules: standing_rules(handoff),
        work: Some(str_of(input, "workList")).filter(|w| !w.is_empty()).map_or_else(String::new, work_line),
        board: board_line(list(input, "tasks")),
        research: research.iter().take(5).map(|r| short_title(r.as_str().unwrap_or(""), 70)).collect::<Vec<_>>().join(" | ") + &more,
        quotas: quotas.collect::<Vec<_>>().join(", "),
        releases: last_releases(handoff),
    };
    let part = |label: &str, value: &str| (!value.is_empty()).then(|| format!("{label}{value}"));
    let text: Vec<String> = [
        part("STATE: ", &c.state),
        Some(format!("BOARD: {}", c.board)),
        part("WORK LIST (category ✅done ⬜open → next):\n", &c.work),
        part("RESEARCH QUEUE: ", &c.research),
        part("QUOTAS: ", &c.quotas),
        part("RELEASES: ", &c.releases),
        part("STANDING RULES:\n", &c.rules),
    ]
    .into_iter()
    .flatten()
    .collect();
    c.text = cap(text.join("\n\n"), CONTEXT_CHARS);
    c
}

/// `sliceFor`: the part of the pack a route passes to its worker.
pub fn slice_for(c: &LeadContext, route: &str) -> String {
    let (state, board, rules, work) = (("STATE", &c.state), ("BOARD", &c.board), ("STANDING RULES", &c.rules), ("WORK LIST", &c.work));
    let (research, quotas, releases) = (("RESEARCH QUEUE", &c.research), ("QUOTAS", &c.quotas), ("RELEASES", &c.releases));
    let pick = match route {
        "status" => vec![state, board, quotas, releases],
        "next" => vec![work, board],
        "research" => vec![research, state],
        "design" => vec![state, rules],
        "code" => vec![state, rules, board],
        "tasks" => vec![board],
        "companion" => vec![state],
        _ => vec![state, board, work, research, quotas, releases, rules],
    };
    let out: Vec<String> = pick.into_iter().filter(|(_, v)| !v.is_empty()).map(|(k, v)| format!("{k}: {v}")).collect();
    cap(out.join("\n"), SLICE_CHARS)
}

/// `leadDesignTitle`.
pub fn lead_design_title(text: &str) -> String {
    let what = trim(without_start(re!(r"^(?:עצב|תעצב|עיצוב|design|redesign){S}*", i), text));
    short_title(&format!("עיצוב: {}", if what.is_empty() { trim(text) } else { what }), DESIGN_TITLE_CHARS)
}

/// `designTaskGoal` with no reference boards.
pub fn design_task_goal(screen: &str, change: &str) -> String {
    let screen = one_space(screen).replace('"', "'");
    [
        format!("Design the screen \"{}\" as a design-doc board (a scenario under tools/design/scenarios/), in the style of the other boards.", head(trim(&screen), 120)),
        format!("What to change: {}", trim(change)),
        "Hebrew and English, 390 px phone and the in-chat view; every board title is at most 160 characters. Style: like Gemini's approved boards (read docs/DESIGN_RULES.md and copy docs/design-prompts/ boards; use tokens only). Claude only reviews and publishes.".to_string(),
    ]
    .join("\n")
}

const RESEARCH_STOP: [&str; 12] = ["gemini", "research", "מחקר", "לחקור", "תחקור", "design", "board", "לוח", "עיצוב", "antigravity", "what", "how"];
const STOP: [&str; 21] = ["the", "and", "for", "with", "add", "make", "build", "fix", "של", "את", "עם", "על", "תוסיף", "הוסף", "תבנה", "בנה", "תקן", "תתקן", "משימה", "task", ""];

fn words(s: &str) -> Vec<String> {
    let lower = s.to_lowercase();
    let mut out: Vec<String> = Vec::new();
    let _ = re!(r"[\p{L}\p{N}]{3,}").find_iter(lower.as_bytes(), |m| {
        let w = &lower[m.start()..m.end()];
        if !STOP.contains(&w) && !out.iter().any(|x| x == w) {
            out.push(w.to_string());
        }
        true
    });
    out
}

fn shared(a: &[String], b: &[String]) -> usize {
    a.iter().filter(|w| b.contains(w)).count()
}

fn similar(a: &[String], b: &[String]) -> bool {
    if a.is_empty() || b.is_empty() {
        return false;
    }
    let n = shared(a, b);
    n >= 2.min(a.len()).min(b.len()) && n as f64 / a.len().min(b.len()) as f64 >= 0.6
}

/// What a request already is.
pub enum Existing {
    Task { done: bool, title: String, state: String },
    Work { done: bool, line: String },
    Research { title: String },
    ResearchDone { id: String, title: String, file: String },
}

/// `findExisting`: `have` is the context input (`tasks`, `workList`, `research`, `researchIndex`).
pub fn find_existing(text: &str, have: &Value) -> Option<Existing> {
    let w = words(text);
    if let Some(t) = list(have, "tasks").iter().find(|t| similar(&w, &words(str_of(t, "title")))) {
        let state = str_of(t, "state");
        return Some(Existing::Task { done: ["done", "skipped", "declined"].contains(&state), title: plain_short(str_of(t, "title"), 80), state: state.to_string() });
    }
    let marked = re!(r"^{S}*(?:[-*]{S}*)?(?:✅|⬜|\[[ x]\])", i);
    let marked = |l: &str| found(marked, l) && !l.contains("[X]");
    if let Some(line) = str_of(have, "workList").split('\n').find(|l| marked(l) && similar(&w, &words(l))) {
        let done = line.contains('✅') || line.contains("[x]");
        let rest = without_start(re!(r"^{S}*(?:[-*]{S}*)?(?:✅|⬜|\[[ x]\]){S}*"), line);
        return Some(Existing::Work { done, line: plain_short(rest, 90) });
    }
    if let Some(r) = list(have, "research").iter().filter_map(Value::as_str).find(|x| similar(&w, &words(x))) {
        return Some(Existing::Research { title: plain_short(r, 80) });
    }
    let topic = |w: Vec<String>| w.into_iter().filter(|x| !RESEARCH_STOP.contains(&x.as_str())).collect::<Vec<_>>();
    let rw = topic(w);
    list(have, "researchIndex").iter().find(|x| similar(&rw, &topic(words(str_of(x, "title"))))).map(|x| {
        let id = str_of(x, "id").to_string();
        let file = Some(str_of(x, "file")).filter(|_| truthy(x.get("file"))).map_or_else(|| format!("{id}.md"), str::to_string);
        Existing::ResearchDone { title: plain_short(str_of(x, "title"), 80), id, file }
    })
}

/// `existingText`.
pub fn existing_text(x: &Existing, he: bool) -> String {
    let say = |he_text: String, en: String| if he { he_text } else { en };
    match x {
        Existing::Task { done: false, title, state } => say(format!("כבר קיים: \"{title}\" ({state}). לא הוספתי כפילות."), format!("Already exists: \"{title}\" ({state}). I did not add a duplicate.")),
        Existing::Task { title, state, .. } => say(format!("כבר עשינו: \"{title}\" ({state})."), format!("Already done: \"{title}\" ({state}).")),
        Existing::Work { done: true, line } => say(format!("כבר עשינו ברשימת העבודה: {line}"), format!("Already done in the work list: {line}")),
        Existing::Work { line, .. } => say(format!("כבר קיים ברשימת העבודה: {line}"), format!("Already on the work list: {line}")),
        Existing::Research { title } => say(format!("כבר קיים מחקר בתור: \"{title}\"."), format!("A research prompt is already queued: \"{title}\".")),
        Existing::ResearchDone { id, title, file } => say(format!("כבר נחקר: {id} · \"{title}\" (docs/research/{file})."), format!("Already researched: {id} · \"{title}\" (docs/research/{file}).")),
    }
}

/// `leadEstimate`: `{size, priority, why}`.
pub fn lead_estimate(text: &str, kind: &str, tasks: &[Value], work_list: &str) -> Value {
    let raw = size_of_request(text);
    let size = if kind == "code" || raw != "M" { raw } else { "M" };
    let defect = re!(r"{B}(?:bug|crash[A-Za-z0-9_]*|broken|breaks?|fails?|failing|regression|error|hang[A-Za-z0-9_]*){B}|שבור|קורס|קריסה|תקלה|באג|נכשל|לא עובד", i);
    let w = words(text);
    let shares = |title: &str| {
        let b = words(title);
        !w.is_empty() && !b.is_empty() && shared(&w, &b) >= 2.min(w.len()).min(b.len())
    };
    let stuck = |t: &Value| ["failed", "partial", "deferred-quota", "needs-approval"].contains(&str_of(t, "state")) && shares(str_of(t, "title"));
    let open = || work_list.split('\n').any(|l| found(re!(r"^{S}*(?:[-*]{S}*)?(?:⬜|\[ \])"), l) && shares(l));
    let (priority, why) = if secure(text) {
        ("important", "security")
    } else if found(defect, text) {
        ("important", "defect")
    } else if size == "L" {
        ("important", "big")
    } else if tasks.iter().any(stuck) {
        ("important", "board")
    } else if open() {
        ("important", "work-list")
    } else {
        ("noise", if size == "S" { "small" } else { "new" })
    };
    Value::Obj([("size", size), ("priority", priority), ("why", why)].iter().map(|(k, v)| (k.to_string(), Value::text(*v))).collect())
}
