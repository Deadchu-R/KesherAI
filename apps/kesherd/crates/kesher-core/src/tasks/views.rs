//! What is shown of a task that stopped (K105): the diff read into files, the failure hints and the summary of why
//! tasks fail, and the handoff chain's words, as packages/shared/src/task-review.ts, task-failure.ts and
//! task-handoff.ts have them: change them together. `tests/task_views.rs` replays what the TypeScript writes.

use crate::agent_rules::js_space;

/// Each cause's usual side and its hint: code, side, Hebrew, English.
pub const HINTS: [(&str, &str, &str, &str); 18] = [
    ("path-not-allowed", "ours", "המשימה ניסתה לכתוב מחוץ לנתיבים המותרים שלה. הוסיפו את הנתיב ל-allowedPaths ותנו לה לרוץ שוב.", "The task tried to write outside its allowed paths. Add the path to allowedPaths and run it again."),
    ("privacy-scan", "ours", "סריקת הפרטיות עצרה את השליחה. בדקו איזה כלל נתפס (בפרטים); אם זה התראת שווא, תקנו את הכלל או את נוסח המשימה.", "The privacy scan stopped the send. Check which rule matched (in the detail); if it is a false positive, fix the rule or the task's wording."),
    ("guard-refused", "ours", "אחד הכללים של KesherAI עצר את המשימה (נתיב אסור, סוד או פקודה לא מותרת). בדקו מה נחסם.", "One of KesherAI's own rules stopped the task (a forbidden path, a secret or a command that is not allowed). Check what was blocked."),
    ("needs-owner", "ours", "המשימה צריכה התקנה או רשת, ולמשימה אוטומטית אסור. עשו את הצעד בעצמכם או בצ'אט במחשב, והריצו שוב.", "The task needs an install or the network, which a task run may not do. Do that step yourself or in a chat on the PC, then run it again."),
    ("stale-state", "ours", "המצב השמור לא תאם את התהליך (אחרי הפעלה מחדש או עצירה). הריצו שוב.", "The saved state did not match the process (after a restart or a stop). Run it again."),
    ("stopped-by-user", "user", "עצרתם את המשימה. העבודה נשמרה בענף חלקי אם הייתה.", "You stopped the task. Any work so far is kept on a partial branch."),
    ("provider-error", "provider", "שגיאה אצל הספק (שרת או מודל לא זמין). נסו שוב מאוחר יותר או העבירו לספק אחר.", "An error on the provider's side (a server or model that is not available). Try again later or move it to another provider."),
    ("rate-limit", "provider", "הספק הגביל את קצב הבקשות. המשימה תחכה ותנסה שוב; אפשר גם להעביר לספק אחר.", "The provider limited the request rate. The task waits and tries again; you can also move it to another provider."),
    ("quota", "provider", "המכסה אצל הספק נגמרה. חכו לאיפוס או העבירו לספק אחר.", "The provider's quota ran out. Wait for the reset or move it to another provider."),
    ("auth", "provider", "הספק דחה את ההתחברות (מפתח חסר או לא תקף). בדקו את המפתח בהגדרות > חיבורים.", "The provider refused the sign-in (a missing or invalid key). Check the key in Settings > Connections."),
    ("timeout", "model", "הריצה חרגה מהזמן המותר. פצלו את המשימה לחלקים קטנים או הגדילו את המגבלה.", "The run went past its time limit. Split the task into smaller parts or raise the limit."),
    ("network", "unknown", "בעיית רשת בזמן הריצה (חיבור נותק או לא נמצא). בדקו את החיבור ונסו שוב.", "A network problem during the run (a connection dropped or was not found). Check the connection and try again."),
    ("stalled", "model", "המודל לא התקדם (תקוע או חוזר על אותו צעד). נסחו את המשימה מחדש או נסו מודל אחר.", "The model made no progress (stuck, or repeating the same step). Reword the task or try another model."),
    ("step-budget", "model", "המודל ניצל את תקציב הבקשות בלי לסיים. פצלו את המשימה.", "The model used its request budget without finishing. Split the task."),
    ("no-output", "model", "הריצה הסתיימה בלי שינוי ובלי ענף. המודל לא כתב כלום; נסחו את המשימה ברור יותר או נסו מודל אחר.", "The run ended with no change and no branch. The model wrote nothing; make the task clearer or try another model."),
    ("tests-failed", "model", "הבדיקות נכשלו אחרי העבודה. פתחו את הבדיקה במשימה לראות מה נשבר.", "The tests failed after the work. Open the check on the task to see what broke."),
    ("build-failed", "model", "הבנייה או בדיקת הטיפוסים נכשלו אחרי העבודה. פתחו את הבדיקה במשימה.", "The build or the type check failed after the work. Open the check on the task."),
    ("unknown", "unknown", "לא זוהתה סיבה. פתחו את ההערה והצעדים של המשימה.", "No cause was recognised. Open the task's note and steps."),
];

/// The executors' names.
const NAMES: [(&str, &str); 10] = [
    ("antigravity", "Antigravity"),
    ("ghostcli", "GhostCLI"),
    ("opencode", "OpenCode Go"),
    ("gemini", "Gemini"),
    ("gemini-code", "Gemini code"),
    ("gemini-chat", "Gemini chat"),
    ("local", "Local model"),
    ("claude", "Claude Code"),
    ("codex", "Codex"),
    ("opus", "Claude Opus"),
];

/// The hint of a cause, as `(side, Hebrew, English)`.
pub fn hint(code: &str) -> Option<(&'static str, &'static str, &'static str)> {
    HINTS.iter().find(|h| h.0 == code).map(|h| (h.1, h.2, h.3))
}

/// At most `max` UTF-16 units, never half a character.
fn cut(s: &str, max: usize) -> &str {
    let mut units = 0;
    for (at, c) in s.char_indices() {
        units += c.len_utf16();
        if units > max {
            return &s[..at];
        }
    }
    s
}

/// The caps of a diff read for the review.
#[derive(Debug, Clone, Copy)]
pub struct DiffLimits {
    /// Files listed.
    pub files: usize,
    /// Characters of one patch.
    pub patch_chars: usize,
    /// Characters of all patches.
    pub total_chars: usize,
}

/// The app's caps.
pub const REVIEW_LIMITS: DiffLimits = DiffLimits { files: 80, patch_chars: 20_000, total_chars: 120_000 };

/// One file of a diff.
#[derive(Debug, Clone, PartialEq)]
pub struct DiffFile {
    /// Its path.
    pub path: String,
    /// The path before a rename.
    pub old_path: Option<String>,
    /// `added`, `modified`, `deleted` or `renamed`.
    pub status: &'static str,
    /// Lines added.
    pub added: usize,
    /// Lines removed.
    pub removed: usize,
    /// A binary file.
    pub binary: bool,
    /// The hunks.
    pub patch: Option<String>,
    /// The patch was cut.
    pub truncated: bool,
}

/// A diff read into files.
#[derive(Debug, Clone, Default)]
pub struct Diff {
    /// The files listed.
    pub files: Vec<DiffFile>,
    /// All files, listed or not.
    pub total_files: usize,
    /// Something was left out.
    pub truncated: bool,
}

fn clean_path(s: &str) -> String {
    let t = s.trim_matches(js_space);
    let t = t.strip_prefix('"').and_then(|u| u.strip_suffix('"')).unwrap_or(t);
    let t = t.strip_prefix("a/").or_else(|| t.strip_prefix("b/")).unwrap_or(t);
    let plain: String = t.chars().filter(|c| !c.is_control()).collect();
    cut(&plain, 300).to_string()
}

/// Reads a plain `git diff` into files with a patch each, within the caps.
pub fn parse_unified_diff(text: &str, limits: &DiffLimits) -> Diff {
    let mut out = Diff::default();
    let mut used = 0;
    let mark = "diff --git ";
    let starts: Vec<usize> = text.match_indices(mark).map(|(at, _)| at).filter(|&at| at == 0 || text[..at].ends_with(['\n', '\r', '\u{2028}', '\u{2029}'])).collect();
    for (n, &start) in starts.iter().enumerate() {
        let block = &text[start + mark.len()..starts.get(n + 1).copied().unwrap_or(text.len())];
        out.total_files += 1;
        if out.files.len() >= limits.files {
            out.truncated = true;
            continue;
        }
        let mut lines: Vec<&str> = block.split('\n').collect();
        let last = lines.len() - 1;
        for line in &mut lines[..last] {
            *line = line.strip_suffix('\r').unwrap_or(line);
        }
        let head = lines[0].strip_prefix("a/").and_then(|r| r.rsplit_once(" b/")).filter(|(a, b)| !a.is_empty() && !b.is_empty());
        let mut path = clean_path(head.map_or("", |(_, b)| b));
        let mut file = DiffFile { path: String::new(), old_path: None, status: "modified", added: 0, removed: 0, binary: false, patch: None, truncated: false };
        let mut old_path = None;
        let mut hunk_at = None;
        for (i, l) in lines.iter().enumerate().skip(1) {
            if hunk_at.is_some() {
                file.added += usize::from(l.starts_with('+'));
                file.removed += usize::from(l.starts_with('-'));
            } else if l.starts_with("@@") {
                hunk_at = Some(i);
            } else if l.starts_with("new file mode") {
                file.status = "added";
            } else if l.starts_with("deleted file mode") {
                file.status = "deleted";
            } else if let Some(from) = l.strip_prefix("rename from ") {
                file.status = "renamed";
                old_path = Some(clean_path(from));
            } else if let Some(to) = l.strip_prefix("rename to ") {
                path = clean_path(to);
            } else if l.starts_with("Binary files ") || l.starts_with("GIT binary patch") {
                file.binary = true;
            } else if let Some(to) = l.strip_prefix("+++ ").filter(|to| *to != "/dev/null") {
                let named = clean_path(to);
                if !named.is_empty() {
                    path = named;
                }
            }
        }
        if path.is_empty() {
            path = "(unnamed)".to_string();
        }
        file.old_path = old_path.filter(|o| !o.is_empty() && *o != path);
        file.path = path;
        if let Some(at) = hunk_at.filter(|_| !file.binary) {
            let joined = lines[at..].join("\n");
            let mut patch = joined.trim_end_matches('\n');
            if used >= limits.total_chars {
                out.truncated = true;
                file.truncated = true;
                patch = "";
            } else {
                let room = limits.patch_chars.min(limits.total_chars - used);
                let units = |s: &str| s.encode_utf16().count();
                if units(patch) > room {
                    let head = cut(patch, room);
                    // The last line break at or before the room.
                    let at_room = patch[head.len()..].starts_with('\n') && units(head) == room;
                    let end = if at_room { head.len() } else { head.rfind('\n').filter(|&n| n > 0).unwrap_or(head.len()) };
                    patch = &patch[..end];
                    out.truncated = true;
                    file.truncated = true;
                    if room < limits.patch_chars {
                        used = limits.total_chars - units(patch);
                    }
                }
                used += units(patch);
                file.patch = Some(patch.to_string());
            }
        }
        out.files.push(file);
    }
    out
}

/// The sides, in the summary's order.
pub const SIDES: [&str; 5] = ["ours", "provider", "model", "user", "unknown"];

/// A task's recorded failure.
#[derive(Debug, Clone)]
pub struct FailureRow {
    /// The task.
    pub id: String,
    /// Its title.
    pub title: String,
    /// The executor.
    pub run_by: String,
    /// One of [`SIDES`].
    pub side: String,
    /// The cause.
    pub code: String,
    /// The short detail.
    pub detail: Option<String>,
    /// When, ms.
    pub at: f64,
}

/// One cause's line.
#[derive(Debug, Clone)]
pub struct CodeCount {
    /// The cause.
    pub code: String,
    /// The side first seen.
    pub side: String,
    /// How many.
    pub count: usize,
    /// The newest: id, title, executor, detail.
    pub example: (String, String, String, Option<String>),
    at: f64,
}

/// One executor's line.
#[derive(Debug, Clone)]
pub struct ExecutorCount {
    /// Its name.
    pub executor: String,
    /// Its failures.
    pub total: usize,
    /// By side, in [`SIDES`]' order.
    pub by_side: [usize; 5],
    /// Its most common cause.
    pub top_code: String,
    codes: Vec<(String, usize)>,
}

/// Why tasks fail.
#[derive(Debug, Clone, Default)]
pub struct Summary {
    /// All failures.
    pub total: usize,
    /// By side.
    pub by_side: [usize; 5],
    /// Causes, most first; the panel shows the first five on top.
    pub by_code: Vec<CodeCount>,
    /// Executors, most first.
    pub by_executor: Vec<ExecutorCount>,
}

/// Counts the failures of the last `days` days.
pub fn summarize_failures(rows: &[FailureRow], days: f64, now: f64) -> Summary {
    let since = now - days * 86_400_000.0;
    let mut out = Summary::default();
    for t in rows.iter().filter(|t| t.at >= since) {
        let side = SIDES.iter().position(|s| *s == t.side).unwrap_or(4);
        out.total += 1;
        out.by_side[side] += 1;
        let c = match out.by_code.iter().position(|c| c.code == t.code) {
            Some(i) => &mut out.by_code[i],
            None => {
                out.by_code.push(CodeCount { code: t.code.clone(), side: t.side.clone(), count: 0, example: Default::default(), at: 0.0 });
                out.by_code.last_mut().expect("just pushed")
            }
        };
        c.count += 1;
        if t.at >= c.at {
            c.at = t.at;
            c.example = (t.id.clone(), cut(&t.title, 120).to_string(), t.run_by.clone(), t.detail.clone().filter(|d| !d.is_empty()));
        }
        let e = match out.by_executor.iter().position(|e| e.executor == t.run_by) {
            Some(i) => &mut out.by_executor[i],
            None => {
                out.by_executor.push(ExecutorCount { executor: t.run_by.clone(), total: 0, by_side: [0; 5], top_code: String::new(), codes: Vec::new() });
                out.by_executor.last_mut().expect("just pushed")
            }
        };
        e.total += 1;
        e.by_side[side] += 1;
        match e.codes.iter_mut().find(|(code, _)| *code == t.code) {
            Some(found) => found.1 += 1,
            None => e.codes.push((t.code.clone(), 1)),
        }
    }
    out.by_code.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.code.cmp(&b.code)));
    for e in &mut out.by_executor {
        // The first of the most common.
        let top = e.codes.iter().rev().max_by_key(|(_, n)| *n);
        e.top_code = top.map(|(code, _)| code.clone()).unwrap_or_default();
    }
    out.by_executor.sort_by(|a, b| b.total.cmp(&a.total).then_with(|| a.executor.cmp(&b.executor)));
    out
}

/// What a continuing agent is told first.
pub fn handoff_prompt_head(note: &str, branch: Option<&str>) -> String {
    let pushed = branch.filter(|b| !b.is_empty()).map_or_else(|| "nothing of it was pushed".to_string(), |b| format!("its commits are already in this branch (from {b})"));
    format!("Continue this task. Another agent started it and stopped; {pushed}. Do not redo the done parts: check them quickly, then do what is left.\n<handoff>\n{note}\n</handoff>\n")
}

/// One run of the chain as shown.
#[derive(Debug, Clone)]
pub struct ShownStep<'a> {
    /// The executor.
    pub by: &'a str,
    /// Its status.
    pub status: &'a str,
    /// A free model.
    pub free: bool,
    /// Files it changed.
    pub files: usize,
}

/// The chain for the task page; empty under two runs.
pub fn handoff_chain_text(chain: &[ShownStep], he: bool) -> String {
    if chain.len() < 2 {
        return String::new();
    }
    let shown: Vec<String> = chain
        .iter()
        .map(|c| {
            let name = NAMES.iter().find(|n| n.0 == c.by).map_or(c.by, |n| n.1);
            let free = if !c.free { "" } else if he { " חינמי" } else { " free" };
            let word = match c.status {
                "done" => ("הסתיים", "finished"),
                "partial" => ("חלקי", "partial"),
                "failed" => ("נכשל", "failed"),
                "running" => ("רץ", "running"),
                "waiting" => ("ממתין", "waiting"),
                "queued" => ("בתור", "queued"),
                "deferred-quota" => ("ממתין למכסה", "waiting for quota"),
                "waiting-batch" => ("ממתין ל-Batch", "waiting for batch"),
                other => (other, other),
            };
            let files = match (c.status != "done" && c.files > 0, he, c.files) {
                (false, _, _) => String::new(),
                (true, true, 1) => ": קובץ אחד".to_string(),
                (true, true, n) => format!(": {n} קבצים"),
                (true, false, 1) => ": 1 file".to_string(),
                (true, false, n) => format!(": {n} files"),
            };
            format!("{name}{free} ({}{files})", if he { word.0 } else { word.1 })
        })
        .collect();
    shown.join(if he { " ← " } else { " → " })
}
