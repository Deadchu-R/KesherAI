//! The agent's command parsing and permission rules (K17), as a library: the same rules as
//! packages/agent/src/command-parse.ts, permissions.ts and desktop-risk.ts, which stay the ones in use: change both
//! together. `tests/agent_rules.rs` replays a fixture that the TypeScript writes and checks.
//!
//! Where a regular expression's idea of a letter or a space differs from JavaScript's, the difference here only makes a
//! rule match more (it asks more often). Not ported: `ApprovalNonces` (it needs a random source kesherd does not have).

use std::sync::OnceLock;

use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use grep_searcher::sinks::Bytes;
use grep_searcher::SearcherBuilder;

/// How deep nested shells are followed before the rest is kept as one command.
const MAX_DEPTH: usize = 4;

/// JavaScript's white space (`\s` and `trim`).
pub(crate) fn js_space(c: char) -> bool {
    matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// What JavaScript's `.` does not match.
fn line_break(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

fn word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Whether the expression matches anywhere in the text (the whole text at once, not line by line).
pub(crate) fn found(matcher: &RegexMatcher, text: &str) -> bool {
    let mut hit = false;
    let sink = Bytes(|_, _| {
        hit = true;
        Ok(false)
    });
    let searched = SearcherBuilder::new().multi_line(true).bom_sniffing(false).build().search_slice(matcher, text.as_bytes(), sink);
    // A search that fails counts as a match: every caller asks more when it matches.
    searched.is_err() || hit
}

/// A pattern written for this file: `{S}` is one white space, `{D}` one character of a line, `{B}` a word edge.
pub(crate) fn pattern(source: &str, any_case: bool) -> RegexMatcher {
    let source = source
        .replace("{S}", r"[\s\x{FEFF}]")
        .replace("{D}", r"[^\n\r\x{2028}\x{2029}]")
        .replace("{B}", r"(?-u:\b)");
    RegexMatcherBuilder::new().case_insensitive(any_case).build(&source).expect("a fixed pattern compiles")
}

// ---------------------------------------------------------------------------------------------------------------------
// command-parse.ts

/// The index of the `)` closing the `(` at `open`, counting nested parens.
fn closing_paren(line: &[char], open: usize) -> Option<usize> {
    let mut depth = 0i64;
    for (i, c) in line.iter().enumerate().skip(open) {
        if *c == '(' {
            depth += 1;
        } else if *c == ')' {
            depth -= 1;
            if depth == 0 {
                return Some(i);
            }
        }
    }
    None
}

/// Splits one line on the chain operators outside quotes; also returns the texts of `$(…)` and backticks.
fn split_top(line: &str) -> (Vec<String>, Vec<String>) {
    let line: Vec<char> = line.chars().collect();
    let (mut parts, mut subshells) = (Vec::new(), Vec::new());
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut i = 0;
    while i < line.len() {
        let ch = line[i];
        let next = line.get(i + 1).copied();
        // A quote that closes is kept like any other character.
        if quote == Some(ch) {
            quote = None;
            cur.push(ch);
            i += 1;
            continue;
        }
        if quote == Some('"') && ch == '\\' {
            if let Some(n) = next {
                cur.push(ch);
                cur.push(n);
                i += 2;
                continue;
            }
        }
        // `$(…)` and backticks still run inside double quotes.
        if quote != Some('\'') && (ch == '`' || (ch == '$' && next == Some('('))) {
            let end = if ch == '`' {
                line.iter().enumerate().skip(i + 1).find(|(_, c)| **c == '`').map(|(at, _)| at)
            } else {
                closing_paren(&line, i + 1)
            };
            if let Some(end) = end.filter(|end| *end > i) {
                let from = (i + if ch == '`' { 1 } else { 2 }).min(end);
                subshells.push(line[from..end].iter().collect());
                cur.extend(&line[i..=end]);
                i = end + 1;
                continue;
            }
        }
        if quote.is_some() {
            cur.push(ch);
            i += 1;
            continue;
        }
        if ch == '\'' || ch == '"' {
            quote = Some(ch);
            cur.push(ch);
            i += 1;
            continue;
        }
        if (ch == '&' && next == Some('&')) || (ch == '|' && next == Some('|')) {
            parts.push(std::mem::take(&mut cur));
            i += 2;
            continue;
        }
        let background = ch == '&' && (i == 0 || line[i - 1] != '>') && next != Some('>');
        if matches!(ch, ';' | '|' | '\n' | '\r' | '(' | ')') || background {
            parts.push(std::mem::take(&mut cur));
        } else {
            cur.push(ch);
        }
        i += 1;
    }
    parts.push(cur);
    let parts = parts.iter().map(|p| p.trim_matches(js_space).to_string()).filter(|p| !p.is_empty()).collect();
    (parts, subshells)
}

/// The end of a double-quoted word starting at `start`: `"(?:\\.|[^"])*"`, with the backtracking to an escaped quote.
fn double_quoted_end(s: &[char], start: usize) -> Option<usize> {
    let mut i = start + 1;
    let mut escaped_quote = None;
    while i < s.len() {
        if s[i] == '\\' && s.get(i + 1).is_some_and(|c| !line_break(*c)) {
            if s[i + 1] == '"' {
                escaped_quote = Some(i + 1);
            }
            i += 2;
        } else if s[i] == '"' {
            return Some(i);
        } else {
            i += 1;
        }
    }
    escaped_quote
}

/// Splits a command into its words, removing one level of quotes.
pub fn command_words(command: &str) -> Vec<String> {
    let s: Vec<char> = command.chars().collect();
    let mut words = Vec::new();
    let mut i = 0;
    while i < s.len() {
        if js_space(s[i]) {
            i += 1;
            continue;
        }
        let quoted = match s[i] {
            '"' => double_quoted_end(&s, i),
            '\'' => s.iter().enumerate().skip(i + 1).find(|(_, c)| **c == '\'').map(|(at, _)| at),
            _ => None,
        };
        let end = match quoted {
            Some(at) => at + 1,
            None => (i..s.len()).find(|at| js_space(s[*at])).unwrap_or(s.len()),
        };
        let word = &s[i..end];
        let stripped = word.len() >= 2 && (word[0] == '"' || word[0] == '\'') && word[word.len() - 1] == word[0];
        words.push(if stripped { word[1..word.len() - 1].iter().collect() } else { word.iter().collect() });
        i = end;
    }
    words
}

/// `word.replace(/^.*[\\/]/, "")`: without the folders (only the first line's, as `.` stops there).
fn base_name(word: &str) -> &str {
    let first_line = &word[..word.find(line_break).unwrap_or(word.len())];
    first_line.rfind(['/', '\\']).map_or(word, |at| &word[at + 1..])
}

fn one_of(word: &str, list: &str) -> bool {
    list.split(' ').any(|w| w.eq_ignore_ascii_case(word))
}

/// Every simple command a command line runs: chain parts, `$(…)` and backticks, and nested shells' command lines.
pub fn split_compound(command: &str) -> Vec<String> {
    split_at_depth(command, 0)
}

fn split_at_depth(command: &str, depth: usize) -> Vec<String> {
    const SHELLS: &str = "bash sh zsh dash cmd cmd.exe powershell powershell.exe pwsh pwsh.exe";
    let (parts, subshells) = split_top(command);
    let mut out = Vec::new();
    for part in parts {
        out.push(part.clone());
        if depth >= MAX_DEPTH {
            continue;
        }
        let words = command_words(&part);
        let Some(shell) = words.iter().position(|w| one_of(base_name(w), SHELLS)) else { continue };
        // cmd and PowerShell read their flags in any case (`cmd /C`); sh and friends do not (`-C` is another option).
        let any_case = one_of(base_name(&words[shell]), "cmd cmd.exe powershell powershell.exe pwsh pwsh.exe");
        let flag = (shell + 1..words.len()).find(|i| {
            let w = words[*i].as_str();
            matches!(w, "-c" | "/c" | "/k" | "-Command" | "-command" | "-EncodedCommand") || (any_case && one_of(w, "-c /c /k -command -encodedcommand"))
        });
        if let Some(flag) = flag.filter(|f| f + 1 < words.len() && !words[*f].eq_ignore_ascii_case("-EncodedCommand")) {
            out.extend(split_at_depth(&words[flag + 1..].join(" "), depth + 1));
        }
    }
    if depth < MAX_DEPTH {
        for sub in subshells {
            out.extend(split_at_depth(&sub, depth + 1));
        }
    }
    out
}

/// Whether a path is one of KesherAI's own policy files (their change switches the agent's checks off).
pub fn is_policy_path(path: &str) -> bool {
    static PATHS: OnceLock<RegexMatcher> = OnceLock::new();
    let paths = PATHS.get_or_init(|| {
        pattern(
            concat!(
                r"(\A|[\\/])(",
                r"\.kesher[\\/]",
                r"|\.claude[\\/](settings(\.local)?\.json|approvals\.ya?ml|classifiers[\\/])",
                r"|AGENTS\.md\z",
                r"|CLAUDE\.md\z",
                r"|packages[\\/]agent[\\/]src[\\/](permissions|command-parse|desktop-risk)\.ts\z",
                r"|(policy|permissions|approvals)\.(json|ya?ml|toml)\z",
                ")"
            ),
            true,
        )
    });
    let p = path.trim_matches(js_space);
    let p = p.strip_prefix(['"', '\'']).unwrap_or(p);
    let p = p.strip_suffix(['"', '\'']).unwrap_or(p);
    found(paths, p)
}

/// The targets of the redirects in one command: `\d?>>?\s*("[^"]+"|'[^']+'|[^\s;|&]+)`, each with its quotes.
fn redirect_targets(part: &str) -> Vec<String> {
    let s: Vec<char> = part.chars().collect();
    let target_end = |from: usize| -> Option<usize> {
        let mut at = from;
        while s.get(at).is_some_and(|c| js_space(*c)) {
            at += 1;
        }
        let first = *s.get(at)?;
        if first == '"' || first == '\'' {
            if let Some(close) = (at + 1..s.len()).find(|i| s[*i] == first).filter(|close| *close > at + 1) {
                return Some(close + 1);
            }
        }
        let end = (at..s.len()).find(|i| js_space(s[*i]) || matches!(s[*i], ';' | '|' | '&')).unwrap_or(s.len());
        (end > at).then_some(end)
    };
    let mut out = Vec::new();
    let mut i = 0;
    while i < s.len() {
        if s[i] != '>' {
            i += 1;
            continue;
        }
        // `>>` first; if nothing follows it, the second `>` is the target of the first.
        let after = if s.get(i + 1) == Some(&'>') { target_end(i + 2).map(|end| (i + 2, end)) } else { None };
        match after.or_else(|| target_end(i + 1).map(|end| (i + 1, end))) {
            Some((from, end)) => {
                out.push(s[from..end].iter().collect::<String>().trim_start_matches(js_space).to_string());
                i = end;
            }
            None => i += 1,
        }
    }
    out
}

/// The policy file a command line would change (a write verb or a redirect that names one); reading is fine.
pub fn policy_write_target(command: &str) -> Option<String> {
    const WRITE_VERBS: &str = "rm rmdir unlink shred del erase rd mv move cp copy tee truncate chmod chown icacls attrib ln touch remove-item ri move-item copy-item rename-item set-content add-content out-file tee-object new-item ni";
    for part in split_compound(command) {
        for target in redirect_targets(&part) {
            if is_policy_path(&target) {
                let t = target.strip_prefix(['"', '\'']).unwrap_or(&target);
                return Some(t.strip_suffix(['"', '\'']).unwrap_or(t).to_string());
            }
        }
        let words = command_words(&part);
        let verb = words.first().map_or("", |w| base_name(w));
        // `sed -i`, `perl -pi`: an option of letters that holds an `i`.
        let in_place = |w: &String| {
            w.strip_prefix('-').is_some_and(|flags| flags.chars().take_while(char::is_ascii_alphabetic).any(|c| c.eq_ignore_ascii_case(&'i')))
        };
        if !(one_of(verb, WRITE_VERBS) || (one_of(verb, "sed perl") && words.iter().any(in_place))) {
            continue;
        }
        if let Some(hit) = words.iter().skip(1).find(|w| !w.starts_with('-') && is_policy_path(w)) {
            return Some(hit.clone());
        }
    }
    None
}

// ---------------------------------------------------------------------------------------------------------------------
// permissions.ts

/// Why changing a policy file always asks.
pub const POLICY_REASON: &str = "changes KesherAI's own safety rules";

const FORMAT_REASON: &str = "can erase a disk";

/// The always-ask list, in the TypeScript's order. An empty pattern stands for [`formats_disk`].
const DANGEROUS: [(&str, &str, bool); 23] = [
    (r"{B}rm{S}+(-[a-z]*[rf][a-z]*{S}+)+", "deletes files recursively or forcefully", true),
    (r"{B}(rmdir|rd){S}+/s{B}", "deletes a folder tree", true),
    (r"{B}del{S}+{D}*/[sq]{B}", "deletes files in bulk", true),
    (r"{B}Remove-Item{B}{D}*-Recurse", "deletes a folder tree", true),
    ("", FORMAT_REASON, true),
    (r"{B}git{S}+(push|reset{S}+--hard|clean{S}+-[a-z]*f|checkout{S}+--{S}|rebase|filter-branch){B}", "rewrites or publishes git history", true),
    (r"{B}(npm|pnpm|yarn){S}+publish{B}", "publishes a package", true),
    (r"{B}(curl|wget|iwr|Invoke-WebRequest){B}{D}*\|{S}*(sh|bash|zsh|iex|powershell|pwsh){B}", "runs code downloaded from the internet", true),
    (r"{B}(sudo|runas|su){B}", "runs with administrator rights", true),
    (r"{B}(shutdown|reboot|halt){B}", "shuts the computer down", true),
    (r"{B}(reg{S}+(add|delete)|Set-ItemProperty{S}+{D}*HK(LM|CU)){B}", "changes the Windows registry", true),
    (r"{B}chmod{S}+(-R{S}+)?777{B}", "opens file permissions to everyone", true),
    (r">{S}*/dev/sd[a-z]", "writes directly to a disk", true),
    (r"{B}(winget|choco|scoop){S}+(install|upgrade|uninstall|remove){B}", "installs or removes programs on the computer", true),
    (
        r"{B}(msiexec|vs_installer|vs_community|vs_buildtools|setup)(\.exe)?{S}+{D}*(/i{B}|/x{B}|install|modify|--add|/quiet|/passive)",
        "installs or changes programs on the computer",
        true,
    ),
    (r"{B}(apt(-get)?|dnf|yum|pacman|brew){S}+(install|remove|upgrade){B}", "installs or removes programs on the computer", true),
    (r"{B}Add-AppxPackage|Install-Package|Install-Module{B}", "installs programs or modules on the computer", true),
    (
        concat!(
            r"{B}Set-MpPreference{B}{D}*-Disable|{B}Add-MpPreference{B}{D}*-Exclusion",
            r"|{B}netsh{S}+(advfirewall|firewall){S}+set{B}{D}*{B}(off|disable){B}",
            r"|{B}Set-NetFirewallProfile{B}{D}*-Enabled{S}+(\$?false|0){B}",
            r"|{B}Set-ExecutionPolicy{S}+(-ExecutionPolicy{S}+)?(Unrestricted|Bypass){B}",
            r"|{B}bcdedit{B}|{B}ufw{S}+disable{B}|{B}setenforce{S}+0{B}",
            r"|{B}(sc(\.exe)?{S}+(stop|config)|Stop-Service|Set-Service){B}{D}*{B}(WinDefend|mpssvc|wscsvc|SecurityHealthService){B}"
        ),
        "turns off a security protection",
        true,
    ),
    (
        concat!(
            r"{B}Send-MailMessage{B}|{B}(sendmail|mailx?){S}+-",
            r"|{B}gh{S}+(pr{S}+(create|merge|close|comment|review)|issue{S}+(create|close|comment)|release{S}+(create|delete|upload)",
            r"|repo{S}+(create|delete|edit)|gist{S}+create){B}"
        ),
        "sends or publishes something in your name",
        true,
    ),
    (
        r"{B}git{S}+(restore{S}+(--[^\s\x{FEFF}]+{S}+)*\.({S}|\z)|checkout{S}+\.({S}|\z)|stash{S}+(drop|clear){B}|reflog{S}+expire{B}|gc{S}+--prune)",
        "throws away work that git cannot bring back",
        true,
    ),
    // Case matters: `-d` deletes only a merged branch, `-D` any branch.
    (r"{B}git{S}+branch{S}+(-D|--delete{S}+--force|-f{S}+-d){B}", "throws away work that git cannot bring back", false),
    // Not in the TypeScript (stricter): the same commands named with their `.exe` on Windows.
    (r"{B}git\.exe{S}+(push|reset{S}+--hard|clean{S}+-[a-z]*f|rebase|filter-branch){B}", "rewrites or publishes git history", true),
    (r"{B}reg\.exe{S}+(add|delete){B}", "changes the Windows registry", true),
];

/// `format C:` and `Format-Volume`, not `Format-Table` or `/format:list` (the TypeScript uses lookarounds here).
fn formats_disk(command: &str) -> bool {
    static OTHERS: OnceLock<RegexMatcher> = OnceLock::new();
    if found(OTHERS.get_or_init(|| pattern(r"{B}(mkfs|diskpart|fdisk){B}", true)), command) {
        return true;
    }
    let lower = command.to_ascii_lowercase();
    let b = lower.as_bytes();
    lower.match_indices("format").any(|(at, word)| {
        let end = at + word.len();
        let before = at.checked_sub(1).map(|i| b[i]);
        if before.is_some_and(|c| word_byte(c) || c == b'/' || c == b'-') || b.get(end).is_some_and(|c| word_byte(*c) || *c == b':') {
            return false;
        }
        let layout = ["list", "table", "wide", "custom", "hex", "number"];
        !(b.get(end) == Some(&b'-') && layout.iter().any(|l| lower[end + 1..].starts_with(l)))
    })
}

/// A path in one comparable form: forward slashes, `.`/`..` folded, no trailing slash, lower case on Windows.
fn norm_path(p: &str, windows: bool) -> String {
    let mut parts: Vec<&str> = Vec::new();
    let slashed = p.replace('\\', "/");
    for seg in slashed.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(seg),
        }
    }
    let joined = format!("{}{}", if p.starts_with(['\\', '/']) { "/" } else { "" }, parts.join("/"));
    if windows {
        joined.to_lowercase()
    } else {
        joined
    }
}

fn drive(p: &str) -> bool {
    let b = p.as_bytes();
    b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':'
}

/// Whether a delete target lies outside the project folder.
fn outside_workspace(target: &str, workspace: Option<&str>) -> bool {
    let lower = target.to_ascii_lowercase();
    let variable = lower.strip_prefix('%').and_then(|rest| {
        let name = rest.bytes().take_while(|c| c.is_ascii_alphabetic() || *c == b'_').count();
        (name > 0 && rest.as_bytes().get(name) == Some(&b'%')).then_some(())
    });
    if lower.starts_with('~') || lower.starts_with("$home") || lower.starts_with("$env:") || variable.is_some() {
        return true;
    }
    let absolute = drive(target) || target.starts_with(['\\', '/']);
    if !absolute && !target.split(['\\', '/']).any(|seg| seg == "..") {
        return false;
    }
    let Some(workspace) = workspace.filter(|w| !w.is_empty()) else { return true };
    let windows = drive(workspace) || workspace.contains('\\');
    let root = norm_path(workspace, windows);
    let full = norm_path(&if absolute { target.to_string() } else { format!("{workspace}/{target}") }, windows);
    full != root && !full.starts_with(&format!("{root}/"))
}

/// The first target of a delete in the command that is outside the project folder.
pub fn delete_outside(command: &str, workspace: Option<&str>) -> Option<String> {
    const DELETE_VERBS: &str = "rm rmdir unlink shred del erase rd remove-item ri";
    const RUNNERS: &str = "sudo cmd cmd.exe /c powershell powershell.exe pwsh pwsh.exe -command -c";
    for words in split_compound(command).iter().map(|c| command_words(c)).filter(|w| !w.is_empty()) {
        let Some(verb) = words.iter().position(|w| one_of(w, DELETE_VERBS)) else { continue };
        if !words[..verb].iter().all(|w| one_of(w, RUNNERS)) {
            continue;
        }
        for arg in &words[verb + 1..] {
            let cmd_flag = arg.len() == 2 && arg.starts_with('/') && arg.as_bytes()[1].is_ascii_alphabetic();
            if !arg.starts_with('-') && !cmd_flag && outside_workspace(arg, workspace) {
                return Some(arg.clone());
            }
        }
    }
    None
}

/// Why a shell command always needs approval, or `None` if it is not on the list.
pub fn danger_reason(command: &str, workspace: Option<&str>) -> Option<&'static str> {
    static FIXED: OnceLock<Vec<(Option<RegexMatcher>, &'static str)>> = OnceLock::new();
    if policy_write_target(command).is_some() {
        return Some(POLICY_REASON);
    }
    let fixed = FIXED.get_or_init(|| DANGEROUS.iter().map(|(re, why, any_case)| ((!re.is_empty()).then(|| pattern(re, *any_case)), *why)).collect());
    let hit = fixed.iter().find(|(re, _)| re.as_ref().map_or_else(|| formats_disk(command), |re| found(re, command)));
    if let Some((_, why)) = hit {
        return Some(why);
    }
    delete_outside(command, workspace).map(|_| "deletes files outside the project folder")
}

/// A tool's risk (`ToolRisk` in packages/shared).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Risk {
    Safe,
    Read,
    Write,
    Exec,
}

/// A session's permission mode (`PermissionMode` in packages/shared).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Plan,
    Ask,
    AutoEdit,
    Auto,
}

/// What to do with a tool call before running it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    Allow,
    Ask(String),
    Deny(String),
}

/// The question to ask before a file tool changes a policy file. `path` is the tool call's `path` as given; a caller
/// that resolved it asks with the real file too, as the TypeScript does ([`crate::agent_files::policy_file_ask_resolved`]).
pub fn policy_file_ask(risk: Risk, path: Option<&str>) -> Option<String> {
    let path = path.filter(|p| risk == Risk::Write && is_policy_path(p))?;
    Some(format!("This step {POLICY_REASON} ({path}), so it always needs your approval at the computer."))
}

/// Whether a tool call may run now, needs approval or is refused.
pub fn decide(mode: Mode, risk: Risk, always_allowed: bool, command: Option<&str>, workspace: Option<&str>) -> Verdict {
    if matches!(risk, Risk::Safe | Risk::Read) {
        return Verdict::Allow;
    }
    if mode == Mode::Plan {
        return Verdict::Deny("Plan mode: you may only read and look around. Put this step in your plan and finish with present_plan.".into());
    }
    if let Some(danger) = command.filter(|c| !c.is_empty()).and_then(|c| danger_reason(c, workspace)) {
        return Verdict::Ask(format!("This command {danger}, so it always needs your approval."));
    }
    if always_allowed {
        return Verdict::Allow;
    }
    match (risk, mode) {
        (Risk::Write, Mode::Ask) => Verdict::Ask("The agent wants to change a file.".into()),
        (Risk::Write, _) | (_, Mode::Auto) => Verdict::Allow,
        _ => Verdict::Ask("The agent wants to run a command on your computer.".into()),
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// desktop-risk.ts

/// How risky a step is. LOW may run, MEDIUM may be approved from a watch, HIGH only at the desktop.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RiskLevel {
    Low,
    Medium,
    High,
}

impl RiskLevel {
    /// The TypeScript's name.
    pub fn name(self) -> &'static str {
        match self {
            RiskLevel::Low => "LOW",
            RiskLevel::Medium => "MEDIUM",
            RiskLevel::High => "HIGH",
        }
    }
}

/// The classifier's answer for one step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RiskVerdict {
    pub level: RiskLevel,
    /// The step must not run at all from a remote approval.
    pub blocked: bool,
    pub reason: String,
    /// The simple commands found.
    pub parts: Vec<String>,
}

fn verdict(level: RiskLevel, blocked: bool, reason: impl Into<String>, parts: Vec<String>) -> RiskVerdict {
    RiskVerdict { level, blocked, reason: reason.into(), parts }
}

/// The length of a harmless redirect at `at`: into another stream (`2>&1`) or into nothing (`2>/dev/null`, `>NUL`).
fn harmless_redirect(s: &[char], at: usize) -> Option<usize> {
    let prefixed = s[at].is_ascii_digit() || s[at] == '*' || s[at] == '&';
    let gt = at + usize::from(prefixed);
    if s.get(gt) != Some(&'>') {
        return None;
    }
    if s.get(gt + 1) == Some(&'&') && s.get(gt + 2).is_some_and(char::is_ascii_digit) {
        return Some(gt + 3 - at);
    }
    let mut from = gt + 1 + usize::from(s.get(gt + 1) == Some(&'>'));
    while s.get(from).is_some_and(|c| js_space(*c)) {
        from += 1;
    }
    ["/dev/null", "$null", "nul"].iter().find_map(|sink| {
        let end = from + sink.len();
        let same = end <= s.len() && s[from..end].iter().zip(sink.chars()).all(|(a, b)| a.eq_ignore_ascii_case(&b));
        (same && s.get(end).is_none_or(|c| js_space(*c))).then_some(end - at)
    })
}

/// Without quoted texts (`"[^"]*"|'[^']*'`); a quote with no partner stays.
fn without_quoted(s: &str) -> Vec<char> {
    let s: Vec<char> = s.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < s.len() {
        let close = matches!(s[i], '"' | '\'').then(|| (i + 1..s.len()).find(|at| s[*at] == s[i])).flatten();
        match close {
            Some(close) => i = close + 1,
            None => {
                out.push(s[i]);
                i += 1;
            }
        }
    }
    out
}

/// Whether a simple command writes a file by a redirect; read with and without escaped quotes, either one counts.
fn redirects_to_file(part: &str) -> bool {
    let unescaped = part.replace("\\\"", "").replace("\\'", "");
    [part, &unescaped].iter().any(|p| {
        let s = without_quoted(p);
        let mut i = 0;
        while i < s.len() {
            if let Some(len) = harmless_redirect(&s, i) {
                i += len;
            } else if s[i] == '>' {
                return true;
            } else {
                i += 1;
            }
        }
        false
    })
}

/// Classifies a shell command: the riskiest part of a chain wins.
pub fn classify_command(command: &str, workspace: Option<&str>) -> RiskVerdict {
    // Commands that only look. ASCII case only: a wider match here would call more things safe.
    const READ_ONLY: &str = "ls dir cat type head tail less more grep rg findstr pwd cd echo printf wc uniq diff which where whoami date get-childitem gci get-content gc get-item get-location select-string test-path true false";
    static READ_ONLY_GIT: OnceLock<RegexMatcher> = OnceLock::new();
    let git = READ_ONLY_GIT.get_or_init(|| {
        pattern(
            r"(?-u)\A(git[\t-\r ]+(status|log|diff|show|rev-parse|ls-files|blame|remote[\t-\r ]+-v)\b|git[\t-\r ]+branch([\t-\r ]+(-a|-r|-v|-vv|--all|--remotes|--list|--show-current|--verbose))*[\t-\r ]*\z)",
            true,
        )
    });
    let parts = split_compound(command);
    if let Some(policy) = policy_write_target(command) {
        return verdict(RiskLevel::High, true, format!("{POLICY_REASON} ({policy})"), parts);
    }
    if let Some(danger) = danger_reason(command, workspace) {
        return verdict(RiskLevel::High, false, danger, parts);
    }
    let read_only = !parts.is_empty()
        && parts.iter().all(|p| {
            let program = base_name(p.split(js_space).next().unwrap_or(""));
            !redirects_to_file(p) && (found(git, p) || one_of(program, READ_ONLY))
        });
    if read_only {
        verdict(RiskLevel::Low, false, "only reads", parts)
    } else {
        verdict(RiskLevel::Medium, false, "changes files or runs a program", parts)
    }
}

/// Classifies a file change by an agent tool.
pub fn classify_file_change(path: &str) -> RiskVerdict {
    if is_policy_path(path) {
        verdict(RiskLevel::High, true, format!("{POLICY_REASON} ({path})"), Vec::new())
    } else {
        verdict(RiskLevel::Medium, false, "changes a file", Vec::new())
    }
}

/// A form field the agent wants to fill.
#[derive(Debug, Default, Clone)]
pub struct FormField {
    pub name: String,
    pub id: String,
    pub kind: String,
    pub autocomplete: String,
    pub label: String,
    pub placeholder: String,
}

/// `"password"` or `"payment"` for a field the agent never fills.
pub fn sensitive_field(field: &FormField) -> Option<&'static str> {
    static WORDS: OnceLock<(RegexMatcher, RegexMatcher)> = OnceLock::new();
    let (password, payment) = WORDS.get_or_init(|| {
        (
            pattern(r"pass(word|wd|code|phrase)?{B}|{B}pwd{B}|{B}pin{B}|{B}otp{B}|one.?time|2fa|mfa|secret|סיסמ|קוד אימות", true),
            pattern(
                r"card.?(number|no|num)|{B}cc.?(num|number|exp|csc|cvv)|{B}cvc{B}|{B}cvv2?{B}|{B}csc{B}|security.?code|expir|{B}iban{B}|routing|account.?number|{B}swift{B}|כרטיס.?אשראי|תוקף|מספר.?חשבון",
                true,
            ),
        )
    });
    let kind = field.kind.to_lowercase();
    let auto = field.autocomplete.to_lowercase();
    if kind == "password" || ["current-password", "new-password", "one-time-code"].iter().any(|w| auto.contains(w)) {
        return Some("password");
    }
    if auto.starts_with("cc-") || auto.contains("transaction-amount") {
        return Some("payment");
    }
    let text = [&field.name, &field.id, &field.label, &field.placeholder].into_iter().filter(|t| !t.is_empty()).cloned().collect::<Vec<_>>().join(" ");
    if found(payment, &text) {
        return Some("payment");
    }
    found(password, &text).then_some("password")
}

/// Classifies filling a form field.
pub fn classify_field(field: &FormField) -> RiskVerdict {
    match sensitive_field(field) {
        Some("password") => verdict(RiskLevel::High, true, "a password field: type it yourself", Vec::new()),
        Some(_) => verdict(RiskLevel::High, true, "a payment field: type it yourself", Vec::new()),
        None => verdict(RiskLevel::Medium, false, "fills a form field", Vec::new()),
    }
}

/// The longest line a watch shows for an approval.
pub const SUMMARY_MAX: usize = 80;

/// The one line a watch or phone shows for an approval, at most [`SUMMARY_MAX`] code points.
pub fn approval_summary(level: RiskLevel, blocked: bool, what: &str) -> String {
    let what = what.split(js_space).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    let line = format!("{}{}: {what}", level.name(), if blocked { " (desktop only)" } else { "" });
    if line.chars().count() <= SUMMARY_MAX {
        line
    } else {
        line.chars().take(SUMMARY_MAX - 1).chain(['…']).collect()
    }
}
