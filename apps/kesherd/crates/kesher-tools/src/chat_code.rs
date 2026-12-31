//! Gemini chat code tasks (`packages/core/src/chat-code.ts`): which inbox tasks a Gemini chat agent may take, the prompt
//! it gets and the checks on the diff it sends back, with the diff shape check and the shared texts of
//! `shared/code-agents.ts`. Pure: the caller gives the tasks and reads the files. Nothing calls it yet.

use std::collections::HashSet;
use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::{js, json::Value};
use kesher_core::tasks::policy::{changes_version, matches_any, path_allowed, scan_diff};
use kesher_core::tasks::schedule::dispatch_rank;
use kesher_core::tasks::sensitivity::{Task, is_security_file, safe_for_training, task_size};

const DIFF_CHARS: usize = 60_000;
pub(crate) const MAX_FILES: usize = 4;
const FILE_CHARS: usize = 16_000;
const FILES_CHARS: usize = 36_000;
const OUTBOX_ITEMS: usize = 3;
const TITLE_CHARS: usize = 200;
/// Task sizes Gemini takes.
const SIZES: [&str; 2] = ["S", "M"];

/// One file a diff changes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiffFile {
    /// The path after the change (the one before, for a deletion).
    pub path: String,
    /// `modify`, `add` or `delete`.
    pub status: &'static str,
    /// The added lines, without the leading `+`.
    pub added: Vec<String>,
}

/// A diff that passed the checks, with its files; or the reason in words.
pub type Checked = Result<(String, Vec<DiffFile>), String>;

fn text<'a>(t: &'a Value, key: &str) -> &'a str {
    t.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn words(t: &Value, key: &str) -> Vec<String> {
    match t.get(key) {
        Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

fn number(t: &Value, key: &str) -> f64 {
    t.get(key).and_then(Value::as_f64).unwrap_or(f64::NAN)
}

fn shown(n: f64) -> String {
    if n.is_nan() { "NaN".into() } else { Value::number(n).write() }
}

fn found(cell: &'static OnceLock<RegexMatcher>, source: &str, text: &str) -> bool {
    cell.get_or_init(|| js::pattern(source, true)).is_match(text.as_bytes()).unwrap_or(true)
}

/// Whether a task may go to a chat agent; the error says why not.
pub fn chat_code_eligible(t: &Value) -> Result<(), String> {
    static PATHS: OnceLock<RegexMatcher> = OnceLock::new();
    static WORDS: OnceLock<RegexMatcher> = OnceLock::new();
    if !matches!(text(t, "kind"), "" | "code") {
        return Err("only code tasks go to a chat agent".into());
    }
    if !matches!(text(t, "status"), "waiting" | "queued") {
        return Err("the task is not waiting".into());
    }
    if text(t, "risk") != "low" {
        return Err("only low-risk tasks go to a chat agent".into());
    }
    let max_files = number(t, "maxFiles");
    if max_files > MAX_FILES as f64 {
        return Err(format!("more than {MAX_FILES} files"));
    }
    let allowed = words(t, "allowedPaths");
    let mut task = Task {
        kind: text(t, "kind").into(),
        risk: text(t, "risk").into(),
        allowed_paths: allowed.clone(),
        title: text(t, "title").into(),
        goal: text(t, "goal").into(),
        read_first: text(t, "readFirst").into(),
        acceptance: text(t, "acceptance").into(),
        out_of_scope: text(t, "outOfScope").into(),
        size: String::new(),
        max_files: Some(max_files),
        sensitivity: None,
    };
    task.size = t.get("size").and_then(Value::as_str).map_or_else(|| task_size(&task), str::to_string);
    safe_for_training(&task, &SIZES)?;
    let private = r"(^|[/._@-])(apps/hub|hub|connector|oauth|mcp|seal|cipher|privacy|private|leak|redact|personal|pii)([/._@-]|$)";
    if let Some(bad) = allowed.iter().find(|g| found(&PATHS, private, g)) {
        return Err(format!("its paths touch the hub, a connector or private data ({bad})"));
    }
    let own: Vec<&str> = ["title", "goal", "acceptance", "outOfScope", "readFirst"].iter().map(|k| text(t, k)).filter(|s| !s.is_empty()).collect();
    let about = r#"{B}(private|privacy|personal|e-?mail|connector|oauth|hub|seal(ed|ing)?|ciphers?|leaks?|redact[A-Za-z0-9_]*|pii){B}|פרטי|פרטיות|מייל|דוא"ל|אימייל"#;
    if found(&WORDS, about, &own.join("\n")) {
        return Err("its text is about private data, the connector or the hub".into());
    }
    if t.get("chat").map_or(0.0, |c| number(c, "tries")) >= 2.0 {
        return Err("a chat agent already tried twice".into());
    }
    Ok(())
}

/// The files a task may touch that exist on main, as `(path, text)`, sorted; `None` when the agent could not see what it
/// may change (too many, too long, not text). `tree` is every file on main, `read` one file's text there.
pub fn chat_code_files(t: &Value, tree: &[String], mut read: impl FnMut(&str) -> Option<String>) -> Option<Vec<(String, String)>> {
    let (allowed, forbidden) = (words(t, "allowedPaths"), words(t, "forbiddenPaths"));
    let mut paths: Vec<&String> = tree.iter().filter(|p| path_allowed(p, &allowed, &forbidden)).collect();
    paths.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    if paths.len() > 12 {
        return None;
    }
    let mut existing = Vec::new();
    let mut total = 0;
    for path in paths {
        let content = read(path)?;
        let length = js::len(&content);
        total += length;
        if length > FILE_CHARS || content.contains('\0') || total > FILES_CHARS {
            return None;
        }
        existing.push((path.clone(), content));
    }
    Some(existing)
}

/// The task's own part of the prompt. `sha` is the short commit of main the files are from.
pub fn chat_code_prompt(t: &Value, files: &[(String, String)], sha: &str) -> String {
    let allowed = words(t, "allowedPaths");
    let shown_files: Vec<String> = files
        .iter()
        .map(|(path, body)| {
            let end = if body.ends_with('\n') { "" } else { "\n" };
            format!("----- FILE: {path} -----\n{}{end}----- END FILE -----", body.replace("\r\n", "\n"))
        })
        .collect();
    let new_ok: Vec<&str> = allowed.iter().filter(|g| !g.contains(['*', '?', '['])).filter(|p| !files.iter().any(|(f, _)| f == *p)).map(String::as_str).collect();
    let part = |key: &str, n: usize| {
        let s = js::trim(text(t, key));
        (!s.is_empty()).then(|| js::head(s, n))
    };
    let mut out = vec![format!("KesherAI code task {}: {}", text(t, "id"), text(t, "title")), format!("Goal:\n{}", js::head(js::trim(text(t, "goal")), 4000))];
    out.extend(part("acceptance", 2000).map(|s| format!("Done when:\n{s}")));
    out.extend(part("outOfScope", 1000).map(|s| format!("Out of scope:\n{s}")));
    out.push(format!("Allowed paths (the diff may change only these): {}", allowed.join(", ")));
    let may_add = if new_ok.is_empty() { String::new() } else { format!(" New files you may add: {}.", new_ok.join(", ")) };
    out.push(format!("At most {} files.{may_add}", shown(number(t, "maxFiles").min(MAX_FILES as f64))));
    out.extend(part("check", 300).map(|s| format!("After applying your diff KesherAI runs: {s}")));
    let reason = t.get("chat").map(|c| text(c, "reason")).filter(|r| !r.is_empty());
    out.extend(reason.map(|r| format!("Your last diff for this task was refused by KesherAI: {r}\nThis is the last try: send a corrected diff that fixes exactly that.")));
    out.push(format!("The current files on main ({sha}); your diff must apply to exactly this text:"));
    out.push(if shown_files.is_empty() { "(no file exists yet inside the allowed paths: the diff adds the files it needs)".into() } else { shown_files.join("\n") });
    out.join("\n\n")
}

/// The daily room left after the diffs already taken in.
pub fn gemini_chat_room(cap: f64, used: f64) -> f64 {
    if cap.is_nan() || used.is_nan() {
        return f64::NAN;
    }
    (cap.floor() - used.floor().max(0.0)).max(0.0)
}

/// The rules every code item of an outbox shares.
pub fn code_rules() -> String {
    [
        "KesherAI code rules (a small, low-risk change; follow them exactly):",
        "- Answer with ONE unified diff in git format (what `git diff` prints: \"diff --git a/<path> b/<path>\", \"--- a/<path>\", \"+++ b/<path>\", \"@@\" hunks with 3 lines of context) and nothing else: no explanation, no Markdown around it.",
        "- Change only the allowed paths above, at most the number of files named in the task (never more than 4). A new file is \"new file mode 100644\" with \"--- /dev/null\".",
        "- The files shown are the current ones on main: the diff must apply to exactly that text (keep every context line as shown, with its spaces and tabs).",
        "- No binary files, no renames, no deleting files you were not told to change, no executable or symlink files.",
        "- Never write secrets, keys, tokens, e-mail addresses or personal paths (a user folder of any computer); no new dependencies; do not change package versions.",
        "- Match the code around the change: its indentation, quotes and naming. Every public function gets a TSDoc comment. Text a user sees is Hebrew and English (L(he, en)), and works on a 390 px phone.",
        "- Keep it small: only what the goal and the done-when line need. Do not reformat or rename anything else.",
    ]
    .join("\n")
}

/// The title a code task carries.
pub fn code_title(id: &str, title: &str) -> String {
    let whole = format!("KesherAI-C#{id} {}", js::trim(&js::one_space(title)));
    js::head(&whole, TITLE_CHARS).to_string()
}

/// What the code queue is built from.
pub struct QueueInput<'a> {
    pub tasks: &'a [Value],
    /// Why nothing is offered now.
    pub blocked: Option<&'a str>,
    pub sha: &'a str,
    /// Item ids already taken in.
    pub done: &'a [String],
    /// How many more diffs today's cap allows.
    pub room: Option<f64>,
}

/// The code items for the outbox (`{id, title, prompt}`) and the shared rules (empty when nothing is offered). `files`
/// reads a task's files; `leaks` is the outbox privacy scan.
pub fn build_chat_code_queue(input: &QueueInput, mut files: impl FnMut(&Value) -> Option<Vec<(String, String)>>, leaks: impl Fn(&str) -> bool) -> (Vec<Value>, String) {
    let mut codes = Vec::new();
    if input.blocked.is_some_and(|b| !b.is_empty()) || input.room == Some(0.0) {
        return (codes, String::new());
    }
    let done: HashSet<&str> = input.done.iter().map(String::as_str).collect();
    // Tasks already leased to an agent go first, so a lease is never dropped.
    let mut order: Vec<(bool, usize, &Value)> = input
        .tasks
        .iter()
        .filter(|t| chat_code_eligible(t).is_ok())
        .map(|t| (t.get("chat").map_or("", |c| text(c, "agent")).is_empty(), dispatch_rank(t), t))
        .collect();
    order.sort_by_key(|&(waiting, rank, _)| (waiting, rank));
    let most = input.room.map_or(OUTBOX_ITEMS as f64, |room| room.min(OUTBOX_ITEMS as f64));
    for (_, _, t) in order {
        if codes.len() as f64 >= most {
            break;
        }
        let retry = if t.get("chat").map_or("", |c| text(c, "reason")).is_empty() { "" } else { "-r2" };
        let id = format!("{}{retry}", text(t, "id"));
        if done.contains(id.as_str()) {
            continue;
        }
        let Some(seen) = files(t) else { continue };
        let prompt = chat_code_prompt(t, &seen, input.sha);
        if leaks(&prompt) {
            continue;
        }
        let title = code_title(&id, text(t, "title"));
        codes.push(Value::Obj(vec![("id".into(), Value::Str(id)), ("title".into(), Value::Str(title)), ("prompt".into(), Value::Str(prompt))]));
    }
    let ending = if codes.is_empty() { String::new() } else { code_rules() };
    (codes, ending)
}

/// A path inside the repository that is safe to name in a diff.
fn safe_diff_path(p: &str) -> bool {
    let plain = |b: u8| b.is_ascii_alphanumeric() || b"_@+.".contains(&b);
    let bytes = p.as_bytes();
    (1..=200).contains(&bytes.len())
        && plain(bytes[0])
        && bytes.iter().all(|&b| plain(b) || b"/-".contains(&b))
        && !p.split('/').any(|s| matches!(s, ".." | "." | "") || s.eq_ignore_ascii_case(".git"))
}

/// A Markdown code fence around the whole answer is taken off.
fn unfence(raw: &str) -> &str {
    let inner = || {
        let rest = js::trim(raw).strip_prefix("```")?;
        let (language, body) = rest.split_once('\n')?;
        let language = language.strip_suffix('\r').unwrap_or(language);
        if !language.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
            return None;
        }
        let body = body.strip_suffix("```")?.strip_suffix('\n')?;
        Some(body.strip_suffix('\r').unwrap_or(body))
    };
    inner().unwrap_or(raw)
}

/// `checkCodeDiff`: size, git format, at most `max_files` files, safe paths, no binary patch, rename, copy, symlink,
/// executable file or mode change.
pub fn check_code_diff(raw: &str, max_files: f64) -> Checked {
    if js::trim(raw).is_empty() {
        return Err("The diff is empty. Send one unified diff in git format (as `git diff` prints it).".into());
    }
    let mut diff = unfence(raw).replace("\r\n", "\n");
    let lead = diff.len() - diff.trim_start_matches(js::js_space).len();
    if let Some(end) = diff[..lead].rfind('\n') {
        diff.drain(..=end);
    }
    if !diff.ends_with('\n') {
        diff.push('\n');
    }
    let length = js::len(&diff);
    if length > DIFF_CHARS {
        return Err(format!("The diff is {length} characters; the most is {DIFF_CHARS}. Change less, or only what the goal needs."));
    }
    if !diff.starts_with("diff --git ") {
        return Err("The diff must start with a \"diff --git a/<path> b/<path>\" line (git format); send the diff only, with no words before it.".into());
    }
    let binary = |l: &str| l == "GIT binary patch" || (l.starts_with("Binary files ") && l.ends_with(" differ") && l.len() >= 20);
    if diff.split(['\n', '\r', '\u{2028}', '\u{2029}']).any(binary) {
        return Err("A binary file in the diff is not accepted; send text changes only.".into());
    }
    let mut files: Vec<DiffFile> = Vec::new();
    let mut in_hunk = false;
    for line in diff.split('\n') {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            let word = |s: &&str| !s.is_empty() && !s.contains(js::js_space);
            let pair = rest.strip_prefix("a/").and_then(|r| r.split_once(' ')).and_then(|(a, b)| Some((a, b.strip_prefix("b/")?)));
            let Some((a, b)) = pair.filter(|(a, b)| word(a) && word(b)) else {
                return Err(format!("This header is not accepted (paths with spaces or quotes): {}", js::head(line, 120)));
            };
            if a != b {
                return Err(format!("A rename or copy ({a} to {b}) is not accepted; change files in place, or delete and add them."));
            }
            if !safe_diff_path(b) {
                return Err(format!("The path \"{}\" is not accepted (a plain path inside the repository only).", js::head(b, 120)));
            }
            files.push(DiffFile { path: b.to_string(), status: "modify", added: Vec::new() });
            in_hunk = false;
            continue;
        }
        let Some(current) = files.last_mut() else { continue };
        if in_hunk {
            if let Some(added) = line.strip_prefix('+') {
                current.added.push(added.to_string());
            }
        } else if line.starts_with("@@") {
            in_hunk = true;
        } else if ["rename ", "copy ", "similarity ", "dissimilarity "].iter().any(|p| line.starts_with(p)) {
            return Err(format!("A rename or copy in {} is not accepted.", current.path));
        } else if let Some(mode) = line.strip_prefix("new file mode ") {
            if mode != "100644" {
                return Err(format!("The new file {} must be a plain file (mode 100644), not \"{}\".", current.path, js::head(mode, 26)));
            }
            current.status = "add";
        } else if line.starts_with("deleted file mode ") {
            current.status = "delete";
        } else if line.starts_with("old mode ") || line.starts_with("new mode ") {
            return Err(format!("A file mode change in {} is not accepted.", current.path));
        }
    }
    if files.is_empty() {
        return Err("The diff changes no file.".into());
    }
    if files.len() as f64 > max_files {
        return Err(format!("The diff changes {} files; this task allows at most {}.", files.len(), shown(max_files)));
    }
    let mut seen = HashSet::new();
    if let Some(twice) = files.iter().find(|f| !seen.insert(f.path.as_str())) {
        return Err(format!("The file {} appears twice in the diff; send one section per file.", twice.path));
    }
    Ok((diff, files))
}

/// KesherAI's checks of a diff before it touches anything. `username` and `home` are this computer's, which must never
/// appear in an added line.
pub fn check_chat_diff(raw: &str, t: &Value, username: Option<&str>, home: Option<&str>) -> Checked {
    let (diff, files) = check_code_diff(raw, number(t, "maxFiles").min(MAX_FILES as f64))?;
    let (allowed, forbidden) = (words(t, "allowedPaths"), words(t, "forbiddenPaths"));
    let outside: Vec<&str> = files.iter().filter(|f| !path_allowed(&f.path, &allowed, &forbidden)).map(|f| f.path.as_str()).take(5).collect();
    if !outside.is_empty() {
        return Err(format!("Outside the allowed paths ({}): {}. Change only the allowed paths.", allowed.join(", "), outside.join(", ")));
    }
    if let Some(deleted) = files.iter().find(|f| f.status == "delete" && !matches_any(&f.path, &allowed)) {
        return Err(format!("Deleting {} is not allowed.", deleted.path));
    }
    if let Some(security) = files.iter().find(|f| is_security_file(&f.path)) {
        return Err(format!("A security file may not be changed by a chat agent: {}.", security.path));
    }
    if changes_version(&diff) {
        return Err("A package.json version changed; releases are not part of a task. Leave the version alone.".into());
    }
    let hits = scan_diff(&diff, username, home);
    if let Some(first) = hits.first() {
        let mut kinds: Vec<&str> = Vec::new();
        for hit in &hits {
            if !kinds.contains(&hit.kind.as_str()) {
                kinds.push(&hit.kind);
            }
        }
        kinds.truncate(4);
        return Err(format!("The added lines hold something that must never be in git ({}) in {}. Remove it and send the diff again.", kinds.join(", "), first.file));
    }
    Ok((diff, files))
}
