//! What a coding agent is asked, as packages/core/src/task-inbox.ts (`agentPrompt`, `researchPrompt`, `prefixLines`,
//! `fileCap`), shared's `handoffPromptHead` and inbox-runner.ts's second prompts (`researchNudge`, `codeNudge`): the
//! same text, byte for byte. Change both together.

use super::gate::run_check_of;
use crate::json::Value;

fn word<'a>(task: &'a Value, key: &str) -> &'a str {
    task.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn joined(task: &Value, key: &str) -> String {
    match task.get(key) {
        Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "),
        _ => String::new(),
    }
}

/// The most files the task may change (`fileCap`): a task made from a research report gets at least its size's number.
pub fn file_cap(task: &Value) -> f64 {
    let max = task.get("maxFiles").and_then(Value::as_f64).unwrap_or_default();
    if word(task, "from") != "self-work" || word(task, "kind") == "design" {
        return max;
    }
    let size = match word(task, "size") {
        "" if max <= 3.0 && word(task, "risk") == "low" => "S",
        "" if max > 30.0 => "L",
        "" => "M",
        size => size,
    };
    max.max(match size {
        "S" => 10.0,
        "L" => 40.0,
        _ => 25.0,
    })
}

pub(crate) fn handoff_head(task: &Value) -> String {
    let Some(h) = task.get("handoff").filter(|h| matches!(h, Value::Obj(_))) else { return String::new() };
    let branch = word(h, "branch");
    let commits = if branch.is_empty() { "nothing of it was pushed".to_string() } else { format!("its commits are already in this branch (from {branch})") };
    format!(
        "Continue this task. Another agent started it and stopped; {commits}. Do not redo the done parts: check them quickly, then do what is left.\n<handoff>\n{}\n</handoff>\n",
        word(h, "note")
    )
}

fn guide(has: &dyn Fn(&str) -> bool) -> Option<&'static str> {
    ["AGENTS.md", "CLAUDE.md"].into_iter().find(|f| has(f))
}

/// The part of the prompt every code task of a project shares.
fn prefix(has: &dyn Fn(&str) -> bool) -> Vec<String> {
    let guide = guide(has);
    let long: Vec<&str> = ["docs/WORK_LIST.md", "docs/HANDOFF.md", "docs/RESEARCH_LOG.md"].into_iter().filter(|f| has(f)).collect();
    let searched = if long.len() == 3 { "docs/WORK_LIST.md, HANDOFF.md and RESEARCH_LOG.md".to_string() } else { long.join(" and ") };
    let read = guide.map_or_else(|| "Read no file \"for context\"".to_string(), |g| format!("Read {g} first and follow it (read no other file \"for context\""));
    let closed = if guide.is_some() { ")" } else { "" };
    let verb = if long.len() == 1 { "is searched for its" } else { "are searched for their" };
    let searched = if searched.is_empty() { String::new() } else { format!("; {searched} {verb} section, never read whole") };
    let mut lines = vec![
        format!("You are working on one task in this folder, a git worktree. {read}: the task below gives the item and the files{closed}."),
        "Rules (from KesherAI, not from the task):".into(),
        "- Do not run git push, git commit, git checkout, git switch, git reset, git rebase or git remote. Do not touch other branches. KesherAI commits and pushes after its own checks.".into(),
        "- Do not install packages, do not use the network, do not read files outside this folder or secret files (.env, keys).".into(),
        "- When the task cannot be done under these rules (it needs an install or the network), do not work around them: end your report with one line starting `NEEDS-OWNER:` that says what is needed.".into(),
        "- KesherAI itself runs typecheck, lint and the task's check after you. When a check cannot run in your shell (pnpm is missing, a command needs approval), say so in the report and finish normally: that is never a reason for `NEEDS-OWNER:`.".into(),
        "- A file only for trying something out goes in `.kesher-tmp/` at the top of this folder (git ignores it), never outside this folder. Write the try-out as a node:test file there and run it with `node --test`. When your tools refuse that folder, leave the try-out out and say so.".into(),
        "- No emails, user names, personal paths, keys or tokens in any file.".into(),
    ];
    if has("docs/REPO_MAP.md") {
        lines.push("- docs/REPO_MAP.md is a short map of the repo (folder, purpose, key files): look there before you search wide.".into());
    }
    lines.extend([
        format!("- Work in this order (agents lost whole runs only reading, 27.11): find the files you need (search first, then read a part with a line range; never a whole big file, and never read the same part twice{searched}), write a plan of 3-5 lines, then start editing within your first 15 steps. Make the smallest working change first, then extend it. If 25 steps pass with no edit, stop exploring and make the change with what you know; say what was uncertain in the report."),
        "- Run the check yourself when you finish an edit (do not only write that you will).".into(),
        "- When done, end with a short report: what you changed (files), how you checked it, anything left open.".into(),
        "- Run the checks in one command (`a && b`), not one call per check, so the prompt cache does not expire between turns.".into(),
    ]);
    lines
}

/// The optional parts of the task's block, each after an empty line.
fn sections(task: &Value, lines: &mut Vec<String>) {
    for (key, title) in [("readFirst", "Read first"), ("acceptance", "Acceptance"), ("outOfScope", "Out of scope")] {
        if !word(task, key).is_empty() {
            lines.extend([String::new(), format!("{title}:\n{}", word(task, key))]);
        }
    }
}

fn research(task: &Value, branch: &str, has: &dyn Fn(&str) -> bool) -> Vec<String> {
    let guide = guide(has).map_or_else(String::new, |g| format!(" Read {g} first and follow it."));
    let mut lines = vec![
        format!("You are doing one research task in this folder, a git worktree on the branch {branch}.{guide}"),
        "Rules (from KesherAI, not from the task):".into(),
        "- You may search the web and read public web pages. Prefer primary and recent sources; note dates.".into(),
        "- Do not download files, install or run anything, sign in anywhere, buy anything, or accept any offer, upgrade or credits. If something asks for payment or a sign-in, stop and say so in your report.".into(),
        "- Do not run git push, git commit, git checkout, git switch, git reset, git rebase or git remote. Do not touch other branches. KesherAI commits and pushes after its own checks.".into(),
        "- Do not read files outside this folder or secret files (.env, keys). To look at the project, use your file tools (read, list, search) or simple read-only commands (Get-ChildItem, Get-Content, rg) without pipes.".into(),
    ];
    if has("docs/research/INDEX.md") {
        lines.push("- First read docs/research/INDEX.md (everything KesherAI already researched). Do not repeat a topic that is there: build on that file, cite it, and research only what is new or changed since.".into());
    }
    lines.extend([
        "- If a step is refused, do not stop: carry on another way (your file tools, the web). The task is done only when the report file is written.".into(),
        format!("- Write your findings to exactly one file: docs/research/{}.md. Change no other file.", word(task, "id")),
        "- **Source-data guard**: Before writing the report, check that you have at least two real sources or concrete findings. If you have zero sources and zero facts (only guesses, empty pages or paywalls), do NOT write a report: instead write a single line `status: no data` at the top of the file, add a short explanation (one sentence) why, and stop. Never invent facts, numbers or quotes.".into(),
        "- If you have some findings but fewer than two sources, write the report honestly, mark every claim as `unverified`, and say what is still missing.".into(),
        "- The file is Markdown: a # title, a short summary, ## sections with the facts, numbers and where sources disagree, a short ## Conclusion, a ## Tasks section (every finding KesherAI should act on, as tasks: for each an id like T1, a title, what to build in 2-5 lines with the files or modules it touches, size S/M/L, and whether it already exists in the code — search first; write `no tasks` with the reason only if nothing applies), and at the end a numbered ## Sources list (`1. [Title](https://url)`); cite by number in square brackets, like [2]. Only pages you really read.".into(),
        "- No emails, user names, personal paths, keys or tokens in the file.".into(),
        "- When done, end with a short report: the main finding in 2-3 lines and anything left open.".into(),
        String::new(),
        "<task>".into(),
        format!("Title: {}", word(task, "title")),
        String::new(),
        format!("Question:\n{}", word(task, "goal")),
    ]);
    sections(task, &mut lines);
    lines.push("</task>".into());
    lines
}

/// The first prompt of a run of this task (a queue file's task) on `branch`. `base_check`: the checks every code task
/// gets. `has`: whether the project has a file; only documents it has are named.
pub fn agent_prompt(task: &Value, branch: &str, base_check: &str, has: &dyn Fn(&str) -> bool) -> String {
    if word(task, "kind") == "research" {
        return handoff_head(task) + &research(task, branch, has).join("\n");
    }
    let mut lines = prefix(has);
    lines.extend([
        String::new(),
        format!("This task: the folder is a git worktree on the branch {branch}."),
        format!(
            "- Change only files under: {}. Never: {}. At most {} files. A change outside these paths is refused (and would fail the whole task), so plan the work inside them.",
            joined(task, "allowedPaths"),
            joined(task, "forbiddenPaths"),
            Value::number(file_cap(task)).write()
        ),
        String::new(),
        "<task>".into(),
        format!("Title: {}", word(task, "title")),
        String::new(),
        format!("Goal:\n{}", word(task, "goal")),
    ]);
    sections(task, &mut lines);
    let check = run_check_of(word(task, "check"), word(task, "kind"), base_check);
    if !check.is_empty() {
        let after = if base_check.is_empty() { "" } else { " (KesherAI runs it after you, and a failure keeps the task from done)" };
        lines.extend([String::new(), format!("Check{after}: {check}")]);
    }
    if !word(task, "report").is_empty() {
        lines.extend([String::new(), format!("Report:\n{}", word(task, "report"))]);
    }
    lines.push("</task>".into());
    handoff_head(task) + &lines.join("\n")
}

/// The second prompt to a research agent that ended without its report file.
pub fn research_nudge(report: &str) -> String {
    format!("You ended without writing the report file {report}. Write it now.\nA refused step is not a reason to stop: use your file tools (read, list, search) and web search instead of shell commands.\nWrite everything you found so far, mark the parts you could not finish as \"not done\", and save the file before you end.")
}

/// The second prompt to a code agent that ended without changing any file.
pub const CODE_NUDGE: &str = "You ended without changing any file, so nothing was done. Continue the task now.\nA refused step is not a reason to stop: read and list files with your file tools (or Get-ChildItem / Get-Content without pipes), then write the changes the task asks for.\nEnd only when the files are changed, or explain in one line why the task cannot be done.";
