//! The policy decisions of the task inbox (K12), as packages/core/src/inbox-policy.ts has them: change both together.
//! `tests/task_decisions.rs` replays what the TypeScript writes. Pure: nothing is run or written here.
//!
//! Where this differs from the TypeScript it only refuses or asks more: a fetch address with a host that is not plain
//! ASCII is not public (JavaScript would map it first), and a step input too deeply nested to read is asked.

use std::path::Path;
use std::sync::OnceLock;

use grep_regex::RegexMatcher;
use ignore::gitignore::GitignoreBuilder;

use super::api::{PolicyContext, PolicyVerdict, ScanFinding, Verdict};
use crate::agent_rules::{found, js_space, pattern};
use crate::automerge_policy::{allows, holds};
use crate::json::Value;

/// The longest key of a remembered step kind (packages/shared, `STEP_RULE_KEY_MAX`).
pub const STEP_RULE_KEY_MAX: usize = 120;
/// Commands a research task may also run.
pub const RESEARCH_READ_COMMANDS: [&str; 12] = ["Get-ChildItem", "Get-Content", "Select-String", "ls", "dir", "cat", "type", "rg", "grep", "git log", "git show", "git status"];
/// What may follow a research read command after `|`.
pub const RESEARCH_PIPE_FILTERS: [&str; 10] = ["Select-Object", "Sort-Object", "Measure-Object", "Format-Table", "Format-List", "Out-String", "Select-String", "head", "sort", "wc"];

/// The parts of a permission request the policy reads (`AcpPermission`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Permission {
    /// The step's title.
    pub title: String,
    /// `read`, `edit`, `execute` and so on.
    pub tool_kind: Option<String>,
    /// The paths of the changes it asks to make.
    pub diff_paths: Vec<String>,
    /// The agent's input, JSON text.
    pub raw_input: Option<String>,
}

/// A step kind the owner decided about.
#[derive(Debug, Clone, PartialEq)]
pub struct StepRule {
    /// The key of [`step_rule_key`].
    pub key: String,
    /// `true` for "always allow", `false` for "blocked".
    pub always: bool,
}

/// Whether the fixed pattern `source` matches `text`; each pattern is compiled once.
fn is(cell: &'static OnceLock<RegexMatcher>, source: &str, any_case: bool, text: &str) -> bool {
    found(cell.get_or_init(|| pattern(source, any_case)), text)
}

macro_rules! re {
    ($text:expr, $source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        is(&CELL, $source, false, $text)
    }};
    (i $text:expr, $source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        is(&CELL, $source, true, $text)
    }};
}

fn payment(t: &str) -> bool {
    re!(i t, r"{B}(buy|purchas(?-u:\w)*|top{D}?up|get|add){S}+(more{S}+)?(ai{S}+)?credits?{B}|{B}ai credits?{B}|{B}upgrade{S}+(your{S}+|to{S}+|the{S}+)?(a{S}+)?(plan|subscription|pro|ultra|tier){B}|{B}billing{B}|{B}payments?{B}|{B}check{D}?out{B}|{B}subscri(be|ption){B}")
}

fn denied_command(p: &str) -> bool {
    re!(p, r"\Agit{S}+(push|checkout|switch|reset|rebase|remote|config|tag|branch|merge|pull|fetch|clone|cherry-pick|filter-branch|update-ref|worktree|commit|add|stash|clean|gc|reflog){B}")
        || re!(p, r"\A(sudo|su|doas|runas|chmod|chown|icacls|takeown|reg|setx|netsh|schtasks|crontab|systemctl|launchctl){B}")
        || re!(i p, r"\A(curl|wget|ssh|scp|sftp|ftp|nc|ncat|telnet|rsync|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer){B}")
        || re!(p, r"\A(pnpm|npm|yarn|bun){S}+(add|install|i|ci|remove|rm|uninstall|update|up|upgrade|publish|link|dlx|exec|x){B}")
        || re!(p, r"\A(npx|pnpx|bunx){B}")
        || re!(p, r"\A(pip|pip3|uv|cargo|go|gem|brew|apt|apt-get|winget|choco|scoop){S}+(install|add|get){B}")
        || re!(i p, r"\A(rm|del|rmdir|rd|remove-item){B}{D}*({S}|\A)(-rf?|/s|-recurse){B}")
        || re!(i p, r"\A(powershell|pwsh|cmd|bash|sh|zsh){B}")
        || re!(p, r"\A(gh|agy|claude|codex){B}")
}

fn deny_rule(part: &str) -> &'static str {
    if re!(part, r"\Agit{S}+(push|commit|add){B}") {
        "only KesherAI commits and pushes"
    } else if re!(part, r"\Agit{S}") {
        "git history and branches are KesherAI's"
    } else if re!(part, r"install|add|ci{B}|npx|pnpx|bunx") {
        "no installs"
    } else if re!(i part, r"curl|wget|ssh|iwr|irm|web|scp|ftp|nc{B}") {
        "no network"
    } else {
        "not allowed in a task"
    }
}

/// Files no step may read or change.
fn secret_file(p: &str) -> bool {
    re!(i p, r"(\A|[\\/])(\.env(\.[0-9A-Za-z_.-]*)?|\.npmrc|\.netrc|\.git-credentials|id_(rsa|ed25519|ecdsa)(\.pub)?|[^\\/]+\.(pem|key|p12|pfx)|credentials(\.json)?|secrets?\.(json|ya?ml))\z")
}

fn trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

fn words(s: &str) -> Vec<&str> {
    s.split(js_space).filter(|w| !w.is_empty()).collect()
}

/// An object's entries as `Object.entries` gives them: integer keys first, a repeated key once with its last value.
fn entries(members: &[(String, Value)]) -> Vec<(&str, &Value)> {
    let mut out: Vec<(&str, &Value)> = Vec::new();
    for (k, v) in members {
        match out.iter_mut().find(|(seen, _)| seen == k) {
            Some(slot) => slot.1 = v,
            None => out.push((k, v)),
        }
    }
    let index = |k: &str| k.parse::<u32>().ok().filter(|n| n.to_string() == k && *n != u32::MAX);
    out.sort_by_key(|(k, _)| index(k).map_or((1, 0), |n| (0, n)));
    out
}

#[derive(Default)]
struct Fields {
    command: Option<String>,
    paths: Vec<String>,
}

fn walk_fields(x: &Value, key: &str, depth: usize, out: &mut Fields) {
    if depth > 4 {
        return;
    }
    match x {
        Value::Str(s) => {
            if re!(i key, r"\A(command|cmd|commandline|command_line|script)\z") {
                out.command.get_or_insert_with(|| s.clone());
            } else if re!(i key, r"(\A|_)(path|file|filepath|file_path|abs_path|absolute_path|target|source|destination|dir|directory|cwd)\z") {
                out.paths.push(s.clone());
            }
        }
        Value::Arr(items) => {
            if re!(i key, r"\A(command|cmd|args|argv)\z") && items.iter().all(|y| y.as_str().is_some()) {
                out.command.get_or_insert_with(|| items.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "));
            } else {
                items.iter().take(30).for_each(|y| walk_fields(y, key, depth + 1, out));
            }
        }
        Value::Obj(members) => entries(members).into_iter().take(40).for_each(|(k, y)| walk_fields(y, k, depth + 1, out)),
        _ => {}
    }
}

fn fields_of(raw: Option<&str>) -> Fields {
    let mut out = Fields::default();
    if let Some(v) = raw.and_then(Value::parse) {
        walk_fields(&v, "", 0, &mut out);
    }
    out.command = out.command.filter(|c| !c.is_empty()).map(|c| trim(&c).to_string());
    out
}

/// Whether the input was refused by the reader only for being nested too deeply.
fn too_deep(raw: Option<&str>) -> bool {
    let Some(raw) = raw.filter(|r| Value::parse(r).is_none()) else { return false };
    let mut depth = 0i64;
    raw.bytes().any(|b| {
        depth += match b {
            b'{' | b'[' => 1,
            b'}' | b']' => -1,
            _ => 0,
        };
        depth > 32
    })
}

/// Node's `path.resolve(root, p)` for an absolute `root`; `None` for a path of another drive or a device.
fn resolve(root: &str, p: &str, windows: bool) -> Option<String> {
    let sep = |c: char| c == '/' || (windows && c == '\\');
    let drive = |s: &str| windows && s.len() >= 2 && s.as_bytes()[0].is_ascii_alphabetic() && s.as_bytes()[1] == b':';
    let unc = |s: &str| windows && s.chars().take(2).filter(|c| sep(*c)).count() == 2;
    let (mut prefix, mut parts): (String, Vec<&str>) = if drive(root) { (root[..2].to_string(), vec![]) } else { (String::new(), vec![]) };
    if unc(root) {
        prefix = "\\".to_string();
    }
    parts.extend(root[if drive(root) { 2 } else { 0 }..].split(sep));
    let rest = if drive(p) {
        if !p[..2].eq_ignore_ascii_case(&prefix) {
            return None;
        }
        if p[2..].starts_with(sep) {
            prefix = p[..2].to_string();
            parts.clear();
        }
        &p[2..]
    } else if unc(p) {
        prefix = "\\".to_string();
        parts.clear();
        p
    } else {
        if p.starts_with(sep) {
            parts.clear();
        }
        p
    };
    parts.extend(rest.split(sep));
    let mut out: Vec<&str> = Vec::new();
    for part in parts {
        match part {
            "" | "." => {}
            ".." => {
                out.pop();
            }
            part => out.push(part),
        }
    }
    let s = if windows { "\\" } else { "/" };
    Some(format!("{prefix}{s}{}", out.join(s)))
}

/// A path relative to the worktree with `/`, or `None` when it is outside it.
pub fn inside_worktree(worktree: &str, p: &str) -> Option<String> {
    let windows = cfg!(windows);
    let cwd = std::env::current_dir().ok()?.to_string_lossy().into_owned();
    let root = resolve(&cwd, worktree, windows)?;
    let full = resolve(&root, p, windows)?;
    if full == root {
        return Some(String::new());
    }
    let sep = if windows { '\\' } else { '/' };
    let rest = full.strip_prefix(&root)?.strip_prefix(sep)?;
    Some(rest.replace(sep, "/"))
}

/// Whether a project path matches a list of `.gitignore` globs (letter case ignored, as the npm `ignore` package does).
pub fn matches_any(path: &str, globs: &[String]) -> bool {
    if path.is_empty() || globs.is_empty() {
        return false;
    }
    let mut builder = GitignoreBuilder::new(Path::new(""));
    if builder.case_insensitive(true).is_err() {
        return false;
    }
    for glob in globs {
        // Braces are plain characters to the TypeScript's matcher. A line that is not a glob matches nothing.
        let _ = builder.add_line(None, &glob.replace('{', "\\{").replace('}', "\\}"));
    }
    let Ok(rules) = builder.build() else { return false };
    let mut end = 0;
    // A matched parent folder settles it: nothing below it can be taken back.
    while let Some(at) = path[end..].find('/') {
        end += at + 1;
        if rules.matched(&path[..end - 1], true).is_ignore() {
            return true;
        }
    }
    rules.matched(path, false).is_ignore()
}

/// Whether a changed path is inside the allowed paths, outside the forbidden ones and not a secret file.
pub fn path_allowed(path: &str, allowed: &[String], forbidden: &[String]) -> bool {
    allows(path, allowed) && !holds(path, forbidden) && !secret_file(path)
}

/// The write guard of a task: the refusal of a change, or `None`.
pub fn write_refusal(path: &str, allowed: &[String], forbidden: &[String]) -> Option<String> {
    if !path.is_empty() && path_allowed(path, allowed, forbidden) {
        return None;
    }
    let what = if path.is_empty() { "a path outside the project folder" } else { path };
    let never = if forbidden.is_empty() { String::new() } else { format!(" (never: {})", forbidden.join(", ")) };
    Some(format!(
        "Refused: this task may not change {what}. It may change only files under: {}{never}. Do the work inside those paths, or leave this part out and say so in your report.",
        allowed.join(", ")
    ))
}

fn has_scheme(s: &str) -> bool {
    re!(i s, r"\A[a-z][a-z0-9+.-]*:")
}

/// The host of a special URL as `new URL` reads it, or `None` when it is refused.
fn http_host(address: &str) -> Option<String> {
    let cleaned: String = address.trim_matches(|c: char| c <= ' ').chars().filter(|c| !matches!(c, '\t' | '\n' | '\r')).collect();
    let (scheme, rest) = cleaned.split_once(':')?;
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return None;
    }
    let rest = rest.trim_start_matches(['/', '\\']);
    let authority = &rest[..rest.find(['/', '\\', '?', '#']).unwrap_or(rest.len())];
    let host_port = authority.rsplit('@').next()?;
    // An IPv6 address is written without a dot, so it is never a public site here.
    if host_port.starts_with('[') {
        return None;
    }
    let (host, port) = host_port.split_once(':').unwrap_or((host_port, ""));
    if !port.bytes().all(|b| b.is_ascii_digit()) || (!port.is_empty() && port.parse::<u16>().is_err()) {
        return None;
    }
    let bytes = host.as_bytes();
    let (mut out, mut i) = (Vec::new(), 0);
    while i < bytes.len() {
        let hex = |at: usize| bytes.get(at).and_then(|b| char::from(*b).to_digit(16));
        match (bytes[i], hex(i + 1), hex(i + 2)) {
            (b'%', Some(a), Some(b)) => {
                out.push((a * 16 + b) as u8);
                i += 3;
            }
            (b, ..) => {
                out.push(b);
                i += 1;
            }
        }
    }
    if out.is_empty() || !out.iter().all(|b| b.is_ascii_graphic() && !b"#%/:<>?@[\\]^|".contains(b)) {
        return None;
    }
    let host = String::from_utf8(out).ok()?.to_ascii_lowercase();
    ipv4_or_name(host)
}

/// A host whose last label is a number is an IPv4 address in any of its spellings.
fn ipv4_or_name(host: String) -> Option<String> {
    let mut labels: Vec<&str> = host.split('.').collect();
    if labels.len() > 1 && labels.last() == Some(&"") {
        labels.pop();
    }
    let number = |s: &str| -> Option<u64> {
        let (digits, radix) = match s.strip_prefix("0x") {
            Some(hex) => (hex, 16),
            None if s.len() > 1 && s.starts_with('0') => (&s[1..], 8),
            None => (s, 10),
        };
        if s.is_empty() || !digits.chars().all(|c| c.is_digit(radix)) {
            return None;
        }
        Some(if digits.is_empty() { 0 } else { u64::from_str_radix(digits, radix).unwrap_or(u64::MAX) })
    };
    let last = labels.last()?;
    if !(last.bytes().all(|b| b.is_ascii_digit()) && !last.is_empty()) && !(last.starts_with("0x") && number(last).is_some()) {
        return Some(host);
    }
    let values: Vec<u64> = labels.iter().map(|l| number(l)).collect::<Option<_>>()?;
    let (end, heads) = values.split_last()?;
    if heads.len() > 3 || heads.iter().any(|v| *v > 255) || *end >= 1u64 << (8 * (4 - heads.len())) {
        return None;
    }
    let address = heads.iter().enumerate().fold(*end, |a, (i, v)| a + (v << (8 * (3 - i))));
    Some(std::net::Ipv4Addr::from(u32::try_from(address).ok()?).to_string())
}

fn public_address(address: &str) -> bool {
    let Some(host) = http_host(address) else { return false };
    let private = re!(i host.as_str(), r"\A(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)") || re!(&host, r"\A172\.(1[6-9]|2[0-9]|3[01])\.");
    !private && host.contains('.') && !re!(i host.as_str(), r"\.(local|internal|lan|home|intranet|corp|localhost)\.?\z")
}

/// The `scheme://…` addresses written in a title.
fn addresses_in(title: &str) -> Vec<&str> {
    let b = title.as_bytes();
    let scheme_byte = |c: u8| c.is_ascii_alphanumeric() || b"+.-".contains(&c);
    let (mut out, mut from) = (Vec::new(), 0);
    while let Some(at) = title[from..].find("://").map(|i| i + from) {
        let mut start = at;
        while start > from && scheme_byte(b[start - 1]) {
            start -= 1;
        }
        // The first letter at a word edge begins the scheme.
        let begin = (start..at).find(|&i| b[i].is_ascii_alphabetic() && (i == 0 || !(b[i - 1].is_ascii_alphanumeric() || b[i - 1] == b'_')));
        let tail = &title[at + 3..];
        let len = tail.find(|c: char| js_space(c) || "\"'<>".contains(c)).unwrap_or(tail.len());
        match begin {
            Some(begin) if len > 0 => {
                out.push(&title[begin..at + 3 + len]);
                from = at + 3 + len;
            }
            _ => from = at + 3,
        }
    }
    out
}

fn walk_addresses(x: &Value, key: &str, depth: usize, out: &mut Vec<String>) {
    if depth > 4 {
        return;
    }
    match x {
        Value::Str(s) => {
            if re!(i key, r"\A(url|uri|href|link|address)s?\z") || has_scheme(trim(s)) {
                out.push(trim(s).to_string());
            }
        }
        Value::Arr(items) => items.iter().take(30).for_each(|y| walk_addresses(y, key, depth + 1, out)),
        Value::Obj(members) => entries(members).into_iter().take(40).for_each(|(k, y)| walk_addresses(y, k, depth + 1, out)),
        _ => {}
    }
}

/// Whether every address a fetch step names is a public http(s) page (a search with no address passes).
pub fn fetch_targets_public(p: &Permission) -> bool {
    let mut all = Vec::new();
    if let Some(v) = p.raw_input.as_deref().and_then(Value::parse) {
        walk_addresses(&v, "", 0, &mut all);
    }
    all.extend(addresses_in(&p.title).into_iter().map(str::to_string));
    all.iter().all(|raw| {
        if has_scheme(raw) && !re!(raw, r"\A[0-9A-Za-z_.-]+:[0-9]") {
            public_address(raw)
        } else {
            public_address(&format!("https://{raw}"))
        }
    })
}

/// One line of at most 200 UTF-16 units.
fn label(s: &str) -> String {
    let one = words(s).join(" ");
    let mut units = 0;
    one.chars().take_while(|c| {
        units += c.len_utf16();
        units <= 200
    })
    .collect()
}

/// Whether every part of `a && b` starts with an allowed command and has no other shell syntax.
fn command_allowed(command: &str, allowed: &[&str], filters: &[&str]) -> bool {
    let c: Vec<char> = command.chars().collect();
    let single_pipe = (0..c.len()).any(|i| c[i] == '|' && (i == 0 || c[i - 1] != '|') && c.get(i + 1) != Some(&'|'));
    if !filters.is_empty() && single_pipe && !command.contains("&&") {
        let stages: Vec<&str> = command.split('|').map(trim).collect();
        if stages.iter().any(|p| p.is_empty()) {
            return false;
        }
        return command_allowed(stages[0], allowed, &[]) && stages[1..].iter().all(|p| command_allowed(p, filters, &[]));
    }
    let parts: Vec<&str> = command.split("&&").map(trim).filter(|p| !p.is_empty()).collect();
    if parts.is_empty() || command.replace("&&", " ").contains([';', '|', '<', '>', '`', '$', '\r', '\n', '&', '(', ')', '{', '}', '%']) {
        return false;
    }
    parts.iter().all(|p| {
        let argv = words(p);
        let leaves = argv.iter().any(|w| {
            re!(i w, r"\A(~|/|\\|\.\.([\\/]|\z))|[a-z]:[\\/]") || re!(w, r"[\\/]\.\.([\\/]|\z)") || re!(i w, r"\A--(pr|ou|ext|textc|exec)")
        });
        !leaves
            && allowed.iter().any(|a| {
                let want = words(a);
                !want.is_empty() && want.iter().enumerate().all(|(i, w)| argv.get(i) == Some(w))
            })
    })
}

fn verdict(verdict: Verdict, rule: &str, what: String) -> PolicyVerdict {
    PolicyVerdict { verdict, rule: rule.to_string(), what }
}

fn kind_of(p: &Permission) -> String {
    p.tool_kind.as_deref().unwrap_or_default().to_lowercase()
}

fn unique(all: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for x in all {
        if !out.contains(&x) {
            out.push(x);
        }
    }
    out
}

/// Decides one permission request of an agent working on an inbox task.
pub fn decide_step(p: &Permission, ctx: &PolicyContext) -> PolicyVerdict {
    use Verdict::{Allow, Ask, Deny};
    let f = fields_of(p.raw_input.as_deref());
    let kind = kind_of(p);
    let paths = unique(f.paths.iter().chain(&p.diff_paths).cloned());
    let or = |a: &str, b: &str| label(if a.is_empty() { b } else { a });
    let writes = matches!(kind.as_str(), "edit" | "delete" | "move");

    let pays = if writes { p.title.clone() } else { format!("{}\n{}", p.title, p.raw_input.as_deref().unwrap_or_default()) };
    if payment(&pays) {
        return verdict(Deny, "no-payment", or(&p.title, "a step about credits, a plan or payment"));
    }
    if too_deep(p.raw_input.as_deref()) {
        return verdict(Ask, "the step could not be read", or(&p.title, "a step"));
    }

    if f.command.as_ref().is_some_and(|c| !c.is_empty()) || kind == "execute" {
        let command = f.command.as_deref().unwrap_or(&p.title);
        let what = or(command, "a command");
        let marked = command.replace("&&", "\u{0}").replace("||", "\u{0}");
        for part in marked.split(['\u{0}', ';', '|']).map(trim).filter(|x| !x.is_empty()) {
            if denied_command(part) {
                return verdict(Deny, deny_rule(part), what);
            }
        }
        if words(command).iter().any(|w| secret_file(w)) {
            return verdict(Deny, "secret files", what);
        }
        // The worktree itself answers "", which is false in JavaScript: a path naming it counts as outside.
        if f.paths.iter().any(|x| inside_worktree(&ctx.worktree, x).is_none_or(|r| r.is_empty())) {
            return verdict(Deny, "outside the worktree", what);
        }
        let local = relative_to_worktree(command, &ctx.worktree);
        let allowed: Vec<&str> = ctx.commands.iter().map(String::as_str).chain(RESEARCH_READ_COMMANDS).collect();
        let filters: &[&str] = if ctx.research == Some(true) { &RESEARCH_PIPE_FILTERS } else { &[] };
        return if command_allowed(&local, &allowed, filters) { verdict(Allow, "on the command list", what) } else { verdict(Ask, "not on the command list", what) };
    }

    if kind == "fetch" {
        let what = or(&p.title, "fetch");
        if ctx.research != Some(true) {
            return verdict(Deny, "no network", what);
        }
        return if fetch_targets_public(p) { verdict(Allow, "research: reading a public page", what) } else { verdict(Deny, "not a public web page", what) };
    }

    // An empty relative path is the worktree itself: `??` keeps it, so it is shown empty.
    let rel: Vec<Option<String>> = paths.iter().map(|x| inside_worktree(&ctx.worktree, x)).collect();
    let listed = rel.iter().zip(&paths).map(|(r, x)| r.as_deref().unwrap_or(x)).collect::<Vec<_>>().join(", ");
    let shown = label(&format!("{} {}", if kind.is_empty() { "step" } else { &kind }, if listed.is_empty() { &p.title } else { &listed }));
    let Some(rel) = rel.into_iter().collect::<Option<Vec<String>>>() else { return verdict(Deny, "outside the worktree", shown) };
    if rel.iter().any(|r| secret_file(r)) {
        return verdict(Deny, "secret files", shown);
    }
    if matches!(kind.as_str(), "read" | "search" | "think") {
        return verdict(Allow, "reading inside the project", shown);
    }
    if writes {
        if rel.is_empty() {
            return verdict(Ask, "the step does not say which file", shown);
        }
        if rel.iter().any(|r| holds(r, &ctx.forbidden_paths)) {
            return verdict(Deny, "a forbidden path", shown);
        }
        if rel.iter().all(|r| allows(r, &ctx.allowed_paths)) {
            return verdict(Allow, "inside the allowed paths", shown);
        }
        return verdict(Ask, "outside the allowed paths", shown);
    }
    verdict(Ask, "an unknown kind of step", shown)
}

/// The kind of a step for "Always allow this kind" and "Block this kind", or `None` when it cannot be remembered.
pub fn step_rule_key(p: &Permission, worktree: &str) -> Option<String> {
    let f = fields_of(p.raw_input.as_deref());
    let kind = kind_of(p);
    let key = if f.command.as_ref().is_some_and(|c| !c.is_empty()) || kind == "execute" {
        let command = trim(f.command.as_deref().unwrap_or(&p.title));
        if command.is_empty() || command.contains(['&', '|', ';', '<', '>', '`', '$', '(', ')', '\n', '\r', '{', '}']) {
            return None;
        }
        let w = words(command);
        let head = w.first()?.to_lowercase();
        if !re!(&head, r"\A[0-9A-Za-z_./\\:-]{1,60}\z") {
            return None;
        }
        match w.get(1) {
            Some(sub) if !re!(sub, r"\A[0-9A-Za-z_.:/-]{1,60}\z") || sub.starts_with('-') || sub.contains("..") => return None,
            Some(sub) => format!("cmd:{head} {sub}"),
            None => format!("cmd:{head}"),
        }
    } else if kind == "edit" {
        let all = unique(f.paths.iter().chain(&p.diff_paths).cloned());
        let rel: Vec<String> = all.iter().map(|x| inside_worktree(worktree, x)).collect::<Option<_>>()?;
        let dirs = unique(rel.iter().map(|r| r.rfind('/').map_or("./".to_string(), |i| r[..=i].to_string())));
        let [dir] = dirs.as_slice() else { return None };
        format!("edit:{dir}")
    } else {
        return None;
    };
    (key.encode_utf16().count() <= STEP_RULE_KEY_MAX).then_some(key)
}

/// Applies the owner's remembered tiers; only an `ask` can change.
pub fn apply_step_rules(v: PolicyVerdict, key: Option<&str>, rules: &[StepRule]) -> PolicyVerdict {
    if v.verdict != Verdict::Ask {
        return v;
    }
    match rules.iter().find(|r| Some(r.key.as_str()) == key) {
        Some(r) if r.always => verdict(Verdict::Allow, "your rule: always allow this kind", v.what),
        Some(_) => verdict(Verdict::Deny, "your rule: blocked this kind", v.what),
        None => v,
    }
}

/// The command a step runs, when it is a command step.
pub fn step_command_of(p: &Permission) -> Option<String> {
    let f = fields_of(p.raw_input.as_deref());
    let command = f.command.or_else(|| (kind_of(p) == "execute").then(|| p.title.clone()))?;
    Some(trim(&command).to_string()).filter(|c| !c.is_empty())
}

/// Checks the owner's edited command as the agent's own step would be checked.
pub fn check_step_edit(command: &str, ctx: &PolicyContext, rules: &[StepRule]) -> PolicyVerdict {
    let raw = Value::Obj(vec![("command".to_string(), Value::text(command))]).write();
    let p = Permission { title: command.to_string(), tool_kind: Some("execute".to_string()), diff_paths: vec![], raw_input: Some(raw) };
    let base = decide_step(&p, ctx);
    let key = if base.verdict == Verdict::Ask { step_rule_key(&p, &ctx.worktree) } else { None };
    apply_step_rules(base, key.as_deref(), rules)
}

/// Whether a step is the command the owner put in with Edit (spaces collapsed).
pub fn is_edited_step(p: &Permission, edited: &str) -> bool {
    step_command_of(p).is_some_and(|c| words(&c) == words(edited))
}

// ---------------------------------------------------------------------------------------------------------------------
// The scan of a diff before a commit.

/// Where each user-folder path starts and ends, and the name in it, as (start, end, name). `windows` finds
/// `c:\users\name` (any case); otherwise `/home/name` and `/Users/name`, with an optional `/mnt/c` when `mnt`.
fn user_paths(s: &str, windows: bool, mnt: bool, angle: bool) -> Vec<(usize, usize, &str)> {
    let b = s.as_bytes();
    let slash = |i: usize| b.get(i).is_some_and(|c| *c == b'/' || *c == b'\\');
    let word = |i: usize| b.get(i).is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_');
    let name_end = |from: usize| {
        s[from..].find(|c: char| js_space(c) || "\\/\"'`".contains(c) || (angle && (c == '<' || c == '>'))).map_or(s.len(), |i| from + i)
    };
    let (mut out, mut i) = (Vec::new(), 0);
    while i < b.len() {
        let after = if windows {
            let edge = !angle || i == 0 || !word(i - 1);
            (edge && b[i].is_ascii_alphabetic() && b.get(i + 1) == Some(&b':') && slash(i + 2))
                .then(|| {
                    let mut j = i + 2;
                    while slash(j) {
                        j += 1;
                    }
                    if !b.get(j..j + 5).is_some_and(|w| w.eq_ignore_ascii_case(b"users")) || !slash(j + 5) {
                        return None;
                    }
                    let mut k = j + 5;
                    while slash(k) {
                        k += 1;
                    }
                    Some(k)
                })
                .flatten()
        } else {
            let rest = &b[i..];
            let skip = if mnt && rest.len() > 6 && rest.starts_with(b"/mnt/") && rest[5].is_ascii_lowercase() { 6 } else { 0 };
            let rest = &rest[skip..];
            (rest.starts_with(b"/home/") || rest.starts_with(b"/Users/")).then(|| i + skip + if rest[1] == b'h' { 6 } else { 7 })
        };
        match after {
            Some(k) if name_end(k) > k => {
                let end = name_end(k);
                out.push((i, end, &s[k..end]));
                i = end;
            }
            _ => i += 1,
        }
    }
    out
}

fn ok_user(name: &str) -> bool {
    re!(i name, r"\A(public|default|default user|all users|user|username|you|me|name|runner|runneradmin|root|claude|node|app|ubuntu|vscode|codespace|\$\{?(?-u:\w)+\}?|%(?-u:\w)+%|<[^>]+>|\.\.\.|x+)\z")
}

/// Whether the text has an email address that is not an example or a no-reply one.
fn has_email(s: &str) -> bool {
    let b = s.as_bytes();
    let word = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let local = |c: u8| word(c) || b".+-".contains(&c);
    let label_end = |mut i: usize| {
        while b.get(i).is_some_and(|c| word(*c) || *c == b'-') {
            i += 1;
        }
        i
    };
    let mut i = 0;
    while i < b.len() {
        if !local(b[i]) {
            i += 1;
            continue;
        }
        let mut at = i;
        while b.get(at).is_some_and(|c| local(*c)) {
            at += 1;
        }
        i = at;
        if b.get(at) != Some(&b'@') {
            continue;
        }
        let (domain, mut end, mut dots) = (at + 1, label_end(at + 1), 0);
        if end == domain {
            continue;
        }
        while b.get(end) == Some(&b'.') && label_end(end + 1) > end + 1 {
            end = label_end(end + 1);
            dots += 1;
        }
        if dots == 0 {
            continue;
        }
        i = end;
        let host = s[domain..end].to_ascii_lowercase();
        let fine = ["example.com", "example.org", "example.net", "users.noreply.github.com", "anthropic.com", "noreply.invalid", "kesher.invalid", "localhost", "test"].contains(&host.as_str());
        let last = host.rsplit('.').next().unwrap_or_default();
        if !fine && !b[domain].is_ascii_digit() && last.len() >= 2 && last.bytes().all(|c| c.is_ascii_alphabetic()) {
            return true;
        }
    }
    false
}

/// The places `[\\/]name` is written, as (slash, end of the name), letter case ignored.
fn name_in_paths(s: &str, name: &str) -> Vec<(usize, usize)> {
    let lower = |c: char| c.to_lowercase().next().unwrap_or(c);
    s.char_indices()
        .filter(|(_, c)| *c == '/' || *c == '\\')
        .filter_map(|(i, _)| {
            let mut rest = s[i + 1..].chars();
            name.chars().all(|n| rest.next().is_some_and(|c| lower(c) == lower(n))).then(|| (i, s.len() - rest.as_str().len()))
        })
        .collect()
}

/// Scans the lines a change adds for keys, tokens, email addresses, the user's name and personal paths.
pub fn scan_diff(diff: &str, username: Option<&str>, home: Option<&str>) -> Vec<ScanFinding> {
    let mut out: Vec<ScanFinding> = Vec::new();
    let mut file = String::new();
    let home = home.filter(|h| h.len() > 3).map(|h| h.to_lowercase().replace('\\', "/"));
    let user = username.filter(|u| u.encode_utf16().count() >= 2);
    for line in diff.split('\n') {
        if let Some(name) = line.strip_prefix("+++ ") {
            file = trim(name.strip_prefix("b/").unwrap_or(name)).to_string();
            continue;
        }
        let Some(add) = line.strip_prefix('+').filter(|_| !line.starts_with("+++")) else { continue };
        let mut hit = |kind: &str| {
            let finding = ScanFinding { file: file.clone(), kind: kind.to_string() };
            if !out.contains(&finding) {
                out.push(finding);
            }
        };
        if re!(add, r"-----BEGIN [A-Z ]*PRIVATE KEY-----") {
            hit("private key");
        }
        if re!(add, r"{B}AKIA[0-9A-Z]{16}{B}") {
            hit("AWS key");
        }
        if re!(add, r"{B}(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}{B}|{B}github_pat_[A-Za-z0-9_]{40,}{B}") {
            hit("GitHub token");
        }
        if re!(add, r"{B}sk-(ant-|proj-)?[A-Za-z0-9_-]{24,}{B}") {
            hit("API key");
        }
        if re!(add, r"{B}AIza[0-9A-Za-z_-]{35}{B}") {
            hit("Google key");
        }
        if re!(add, r"{B}xox[abprs]-[A-Za-z0-9-]{10,}{B}") {
            hit("Slack token");
        }
        if re!(add, r"{B}hf_[A-Za-z0-9]{30,}{B}") {
            hit("Hugging Face token");
        }
        if has_email(add) {
            hit("email address");
        }
        if user_paths(add, true, false, false).iter().chain(&user_paths(add, false, false, false)).any(|(.., name)| !ok_user(name)) {
            hit("personal path");
        }
        if home.as_ref().is_some_and(|h| add.to_lowercase().replace('\\', "/").contains(h)) {
            hit("personal path");
        }
        if user.is_some_and(|u| name_in_paths(add, u).iter().any(|(_, end)| add[*end..].is_empty() || add[*end..].starts_with(['/', '\\']))) {
            hit("user name");
        }
    }
    out
}

/// Whether a changed path is an agent's research report (`docs/research/*.md`).
pub fn is_research_report(path: &str) -> bool {
    re!(path, r"\Adocs/research/[0-9A-Za-z_.-]+\.md\z") && !path.contains("..")
}

/// Whether what follows a match would make it part of a longer name.
fn name_goes_on(rest: &str) -> bool {
    rest.starts_with(|c: char| c.is_ascii_alphanumeric() || "_.-".contains(c))
}

/// The home folder written at `at` in either slash form, as the end of the match.
fn home_at(s: &str, at: usize, rooted: bool, parts: &[&str]) -> Option<usize> {
    let lower = |c: char| c.to_lowercase().next().unwrap_or(c);
    let mut rest = s[at..].chars().peekable();
    let slashes = |rest: &mut std::iter::Peekable<std::str::Chars<'_>>| {
        let mut n = 0;
        while rest.next_if(|c| *c == '/' || *c == '\\').is_some() {
            n += 1;
        }
        n > 0
    };
    if rooted && !slashes(&mut rest) {
        return None;
    }
    for (i, part) in parts.iter().enumerate() {
        if i > 0 && !slashes(&mut rest) {
            return None;
        }
        if !part.chars().all(|p| rest.next().is_some_and(|c| lower(c) == lower(p))) {
            return None;
        }
    }
    let end = s.len() - rest.map(char::len_utf8).sum::<usize>();
    (!name_goes_on(&s[end..])).then_some(end)
}

/// `text` with each span (in order, not overlapping) replaced.
fn replace_spans(text: &str, spans: &[(usize, usize, String)]) -> String {
    let (mut out, mut at) = (String::new(), 0);
    for (start, end, with) in spans {
        out.push_str(&text[at..*start]);
        out.push_str(with);
        at = *end;
    }
    out.push_str(&text[at..]);
    out
}

/// Takes personal paths out of a research report; answers the text and how many places changed.
pub fn redact_report(text: &str, username: Option<&str>, home: Option<&str>) -> (String, usize) {
    let mut text = text.to_string();
    let mut count = 0;
    let mut apply = |text: &mut String, spans: Vec<(usize, usize, String)>| {
        count += spans.len();
        *text = replace_spans(text, &spans);
    };
    if let Some(home) = home.filter(|h| h.len() > 3) {
        let parts: Vec<&str> = home.split(['/', '\\']).filter(|p| !p.is_empty()).collect();
        if !parts.is_empty() {
            let rooted = home.starts_with(['/', '\\']);
            let mut spans: Vec<(usize, usize, String)> = Vec::new();
            for (at, _) in text.char_indices() {
                if spans.last().is_some_and(|s| at < s.1) {
                    continue;
                }
                if let Some(end) = home_at(&text, at, rooted, &parts) {
                    spans.push((at, end, "~".to_string()));
                }
            }
            apply(&mut text, spans);
        }
    }
    for windows in [true, false] {
        let spans = user_paths(&text, windows, true, true).into_iter().filter(|(.., name)| !ok_user(name)).map(|(a, b, _)| (a, b, "~".to_string())).collect();
        apply(&mut text, spans);
    }
    if let Some(user) = username.filter(|u| u.encode_utf16().count() >= 2) {
        let mut spans: Vec<(usize, usize, String)> = Vec::new();
        for (slash, end) in name_in_paths(&text, user) {
            if spans.last().is_none_or(|s| slash >= s.1) && !name_goes_on(&text[end..]) {
                spans.push((slash, end, format!("{}<user>", &text[slash..slash + 1])));
            }
        }
        apply(&mut text, spans);
    }
    (text, count)
}

/// The changed paths outside the limits, and whether there are too many files.
pub fn check_paths(files: &[String], allowed: &[String], forbidden: &[String], max_files: usize) -> (Vec<String>, bool) {
    (files.iter().filter(|f| !path_allowed(f, allowed, forbidden)).cloned().collect(), files.len() > max_files)
}

/// At most this many harmless extra files are left out of a commit; more means the run went off the task.
pub const MAX_LEFT_OUT: usize = 3;

/// Whether a file outside the allowed paths is harmless enough to leave out of the commit (`harmlessExtra`): not
/// forbidden, not a security file, not a config, manifest or lockfile, dot file or agent instructions.
pub fn harmless_extra(path: &str, forbidden: &[String]) -> bool {
    let lower = path.to_ascii_lowercase();
    let file = lower.rsplit('/').next().unwrap_or_default();
    let config = [".json", ".jsonc", ".yaml", ".yml", ".toml", ".lock"].iter().any(|e| file.ends_with(e));
    let named = config || file == "agents.md" || file == "claude.md" || lower.split('/').any(|p| p.starts_with('.'));
    !named && !crate::tasks::sensitivity::is_security_file(path) && check_paths(&[path.to_string()], &["**".to_string()], forbidden, 1).0.is_empty()
}

/// Whether a diff changes a `"version"` field in a package.json.
pub fn changes_version(diff: &str) -> bool {
    let mut pkg = false;
    for line in diff.split('\n') {
        if let Some(name) = line.strip_prefix("+++ ") {
            pkg = re!(trim(name), r"(\A|/)package\.json\z");
        } else if pkg && re!(line, r#"\A[+-]{S}*"version"{S}*:"#) {
            return true;
        }
    }
    false
}

/// A command with the worktree's own path (either slash, any letter case, quoted or not) written as `.`.
pub fn relative_to_worktree(command: &str, worktree: &str) -> String {
    let root: Vec<char> = worktree.trim_end_matches(['/', '\\']).chars().collect();
    if worktree.is_empty() {
        return command.to_string();
    }
    let c: Vec<char> = command.chars().collect();
    let slash = |c: char| c == '/' || c == '\\';
    let lower = |c: char| c.to_lowercase().next().unwrap_or(c);
    let root_at = |i: usize| c.get(i..i + root.len()).is_some_and(|s| s.iter().zip(&root).all(|(a, r)| if slash(*r) { slash(*a) } else { lower(*a) == lower(*r) }));
    let mut out = String::new();
    let mut i = 0;
    while i < c.len() {
        if c[i] == '"' && root_at(i + 1) {
            let end = i + 1 + root.len();
            if c.get(end) == Some(&'"') {
                out.push('.');
                i = end + 1;
                continue;
            }
            if c.get(end).is_some_and(|x| slash(*x)) {
                if let Some(close) = c[end..].iter().position(|x| *x == '"').map(|n| end + n) {
                    out.push('.');
                    out.extend(&c[end..close]);
                    i = close + 1;
                    continue;
                }
            }
        }
        let end = i + root.len();
        if root_at(i) && c.get(end).is_none_or(|x| slash(*x) || js_space(*x)) && (end > i || i == 0) {
            out.push('.');
            if end > i {
                i = end;
                continue;
            }
        }
        out.push(c[i]);
        i += 1;
    }
    out
}
