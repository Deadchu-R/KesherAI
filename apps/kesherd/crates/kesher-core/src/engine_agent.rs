//! The logic of `packages/core/src/engine-agent.ts` (library only, nothing calls it yet): the artifacts of a change, the
//! engine's error lines, the verifier, the verified run with one retry, and the note a failed check sends back.
//!
//! Not ported here: `loadEngineAgents` and `engineAgentTools` build on the shared agent definitions and the delegate
//! runs, which have no Rust side yet; `recordingTools` wraps live tools, so only its choice of tools ([`records`]) and
//! the check for an MCP tool set ([`has_toolsets`]) are here. Tools are a trait, so the verifier is tested with fakes.

use std::collections::HashSet;

use grep_matcher::Matcher;
use kesher_base::js::{head, one_space, pattern, trim};

/// One engine change an agent's tool made (or tried); the scene diff is not kept here.
#[derive(Debug, Clone, PartialEq)]
pub struct Change {
    pub tool: String,
    pub ok: bool,
    /// The tool's answer or error, short.
    pub output: String,
}

/// One verifier check.
#[derive(Debug, Clone, PartialEq)]
pub struct Check {
    pub step: String,
    pub ok: bool,
    /// `None` when the key is left out (as the TypeScript does for a check that was not skipped by design).
    pub skipped: Option<bool>,
    pub detail: String,
}

/// The parts of an agent's definition the verifier reads.
#[derive(Debug, Clone, Default)]
pub struct Def {
    pub verify: Vec<String>,
    pub readback: Vec<String>,
    pub compile: Vec<String>,
    pub screenshot: Vec<String>,
}

/// What a tool run gives back.
#[derive(Debug, Clone, Default)]
pub struct ToolRun {
    pub output: String,
    pub images: Vec<String>,
}

/// A tool the verifier may call (with no input).
pub trait ReadTool {
    fn name(&self) -> &str;
    /// Its input schema lists required members (the verifier cannot call it).
    fn needs_input(&self) -> bool;
    fn run(&self) -> Result<ToolRun, String>;
}

/// An event of the step card that this module sends.
#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Verify(Vec<Check>),
    Retry,
    End(String),
}

/// What [`verify_changes`] gives back.
#[derive(Debug, Clone, Default)]
pub struct Verified {
    pub checks: Vec<Check>,
    pub images: Vec<String>,
}

/// What [`run_verified`] gives back.
#[derive(Debug, Clone, PartialEq)]
pub struct VerifiedRun {
    pub report: String,
    pub checks: Vec<Check>,
    pub retried: bool,
}

/// What [`run_verified`] drives.
pub trait Job {
    fn run(&mut self) -> String;
    fn retry(&mut self, failure: &str) -> String;
    fn verify(&mut self) -> Vec<Check>;
    fn emit(&mut self, e: Event);
    fn can_retry(&mut self) -> bool {
        true
    }
}

/// `tools.some((t) => /(^|_)list_toolsets$/.test(t.spec.name))`.
pub fn has_toolsets(names: &[&str]) -> bool {
    names.iter().any(|n| *n == "list_toolsets" || n.ends_with("_list_toolsets"))
}

/// `/(^|_)call_tool$/.test(name)`: the engine's generic call tool.
pub fn is_call_tool(name: &str) -> bool {
    name == "call_tool" || name.ends_with("_call_tool")
}

/// Whether `recordingTools` wraps a tool: its name is one of the agent's own (`own`) or a call tool.
pub fn records(name: &str, own: bool) -> bool {
    own || is_call_tool(name)
}

/// `artifactsOf`: the asset paths a change names, else its first line.
pub fn artifacts_of(output: &str) -> Vec<String> {
    let asset = pattern(r#"(?:Assets/|/Game/|res://)[^{S}"'`,;)\]]+"#, false);
    let mut found: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    let _ = asset.find_iter(output.as_bytes(), |m| {
        let s = output[m.start()..m.end()].to_string();
        if seen.insert(s.clone()) {
            found.push(s);
        }
        true
    });
    if !found.is_empty() {
        found.truncate(8);
        return found;
    }
    let first = head(output.split('\n').next().unwrap_or(""), 160);
    if first.is_empty() { Vec::new() } else { vec![first.to_string()] }
}

/// `errorLines`: up to three error lines of a console's text.
pub fn error_lines(text: &str) -> Vec<String> {
    let error = pattern(r"{B}error{B}|exception{B}|failed to compile|compile failed|compilation failed", true);
    let none = pattern(r"{B}0 errors?{B}|{B}no errors?{B}", true);
    let is = |m: &grep_regex::RegexMatcher, l: &str| m.is_match(l.as_bytes()).unwrap_or(false);
    text.split('\n').map(trim).filter(|l| is(&error, l) && !is(&none, l)).take(3).map(str::to_string).collect()
}

fn error_ids(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for l in error_lines(text) {
        let id = trim(&one_space(&l)).to_string();
        if !out.contains(&id) {
            out.push(id);
        }
    }
    out
}

fn read_tool<'a>(names: &[String], tools: &'a [Box<dyn ReadTool>]) -> Option<&'a dyn ReadTool> {
    for n in names {
        if let Some(t) = tools.iter().find(|t| t.name() == n) {
            if !t.needs_input() {
                return Some(t.as_ref());
            }
        }
    }
    None
}

fn check(step: &str, ok: bool, skipped: Option<bool>, detail: String) -> Check {
    Check { step: step.to_string(), ok, skipped, detail }
}

/// `verifyChanges`: checks what the agent changed with the engine's read tools.
pub fn verify_changes(def: &Def, log: &[Change], tools: &[Box<dyn ReadTool>], screenshot: bool, baseline: &[String]) -> Verified {
    let mut checks = Vec::new();
    let mut images = Vec::new();
    let has = |s: &str| def.verify.iter().any(|v| v == s);
    if has("readback") {
        let failed: Vec<&Change> = log.iter().filter(|c| !c.ok).collect();
        let done = log.iter().filter(|c| c.ok).count();
        if !failed.is_empty() {
            let list = failed.iter().map(|c| format!("{}: {}", c.tool, c.output.split('\n').next().unwrap_or(""))).collect::<Vec<_>>().join("; ");
            checks.push(check("readback", false, None, format!("{} change(s) failed: {}", failed.len(), head(&list, 400))));
        } else if done == 0 {
            checks.push(check("readback", false, None, "No change was made: no engine tool call succeeded.".to_string()));
        } else {
            let t = read_tool(&def.readback, tools);
            let back = match t {
                Some(t) => match t.run() {
                    Ok(r) => r.output,
                    Err(e) => format!("(read-back failed: {e})"),
                },
                None => String::new(),
            };
            let tail = match t {
                Some(t) => format!("; {}: {}", t.name(), head(&one_space(&back), 240)),
                None => " (no read-back tool here)".to_string(),
            };
            checks.push(check("readback", !back.starts_with("(read-back failed"), None, format!("{done} change(s) reported by the tools{tail}")));
        }
    }
    if has("compile") {
        match read_tool(&def.compile, tools) {
            None => checks.push(check("compile", true, Some(true), "No compile or log tool here.".to_string())),
            Some(t) => {
                let text = t.run().map(|r| r.output).unwrap_or_else(|e| format!("error: {e}"));
                let after = error_ids(&text);
                let mut before: Vec<String> = Vec::new();
                for b in baseline {
                    for id in error_ids(b) {
                        if !before.contains(&id) {
                            before.push(id);
                        }
                    }
                }
                let new: Vec<&String> = after.iter().filter(|id| !before.contains(id)).collect();
                let older = after.len() - new.len();
                let note = if older > 0 { format!(" ({older} older error(s) already there)") } else { String::new() };
                let fail = new.iter().take(3).map(|s| s.as_str()).collect::<Vec<_>>().join(" | ");
                let detail = if new.is_empty() { format!("{}: no new errors{note}", t.name()) } else { format!("{}: {}{note}", t.name(), head(&fail, 400)) };
                checks.push(check("compile", new.is_empty(), None, detail));
            }
        }
    }
    if has("screenshot") {
        let t = if screenshot { read_tool(&def.screenshot, tools) } else { None };
        match t {
            None => {
                let d = if screenshot { "No screenshot tool here." } else { "Experimental: off in the game project settings." };
                checks.push(check("screenshot", true, Some(true), d.to_string()));
            }
            Some(t) => {
                let r = t.run().unwrap_or_else(|e| ToolRun { output: format!("failed: {e}"), images: Vec::new() });
                images.extend(r.images.iter().take(1).cloned());
                let detail = if images.is_empty() { format!("No picture: {}", head(&r.output, 120)) } else { "Picture taken (experimental: look at it before you say it looks right).".to_string() };
                checks.push(check("screenshot", true, Some(images.is_empty()), detail));
            }
        }
    }
    Verified { checks, images }
}

/// `verifyPassed` (shared): every check that ran passed, and at least one ran.
pub fn verify_passed(checks: &[Check]) -> bool {
    let ran: Vec<&Check> = checks.iter().filter(|c| c.skipped != Some(true)).collect();
    !ran.is_empty() && ran.iter().all(|c| c.ok)
}

/// `failureNote`: what the agent reads when its work failed the checks.
pub fn failure_note(checks: &[Check]) -> String {
    let bad: Vec<String> = checks.iter().filter(|c| !c.ok && c.skipped != Some(true)).map(|c| format!("- {}: {}", c.step, c.detail)).collect();
    let list = if bad.is_empty() { "- nothing was checked: no change succeeded".to_string() } else { bad.join("\n") };
    format!("The verifier checked your changes and found problems:\n{list}\nFix only these with your tools (read first), then write your report and checklist again. If it cannot be fixed with your tools, say so plainly.")
}

/// `runVerified`: a failed verification goes back to the same agent once, then the result is reported as it is.
pub fn run_verified(p: &mut dyn Job) -> VerifiedRun {
    let mut report = p.run();
    let mut checks = p.verify();
    p.emit(Event::Verify(checks.clone()));
    let mut retried = false;
    if !verify_passed(&checks) && p.can_retry() {
        retried = true;
        p.emit(Event::Retry);
        report = p.retry(&failure_note(&checks));
        checks = p.verify();
        p.emit(Event::Verify(checks.clone()));
    }
    p.emit(Event::End(report.clone()));
    VerifiedRun { report, checks, retried }
}
