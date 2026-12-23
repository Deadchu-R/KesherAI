//! Several models on one question: debate.ts (planner, worker, critic), fanout.ts (small read-only questions and a
//! synthesis) and role-report.ts (the workers' structured report). The fan-out asks one worker at a time.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use super::api::{AgentMessage, JsonSchema, ModelReply, ModelRequest, ModelTurn, Role};
use super::js::{found, head, len, one_space, pattern, trim};
use crate::json::Value;

fn message(role: Role, content: &str) -> AgentMessage {
    AgentMessage { role, content: content.to_string(), tool_calls: None, tool_call_id: None, tool_name: None, images: None, original: None }
}

fn request(system: &str, user: &str, max_tokens: f64, json_schema: Option<JsonSchema>) -> ModelRequest {
    ModelRequest { messages: vec![message(Role::System, system), message(Role::User, user)], tools: vec![], max_tokens: Some(max_tokens), json_schema, thinking_budget: None, temperature: None }
}

// ---------------------------------------------------------------------------------------------------------------------
// debate.ts

const FAMILIES: &str = "qwen llama gemma mistral mixtral deepseek phi glm gpt claude gemini dicta hebatron granite command olmo smollm minimax kimi";

/// The family of a model, from its id.
pub fn model_family(id: &str) -> String {
    let lower = id.to_lowercase();
    let name = lower.rsplit(['/', '\\']).next().unwrap_or_default();
    FAMILIES.split(' ').find(|f| name.contains(f)).map_or_else(|| name.chars().take_while(char::is_ascii_lowercase).collect(), str::to_string)
}

/// The first candidate of another family than the worker.
pub fn pick_critic_model<'a>(worker: &str, candidates: &[&'a str]) -> Option<&'a str> {
    let mine = model_family(worker);
    candidates.iter().copied().find(|c| *c != worker && model_family(c) != mine)
}

/// Quoted passages of the answer (20 to 300 characters) that no source holds.
pub fn quote_evidence(answer: &str, sources: &[String]) -> String {
    let norm = |t: &str| trim(&one_space(t)).to_lowercase();
    let haystack: Vec<String> = sources.iter().map(|s| norm(s)).collect();
    if haystack.is_empty() {
        return String::new();
    }
    let mut missing: Vec<&str> = Vec::new();
    let mut at = 0;
    while at < answer.len() {
        let rest = &answer[at..];
        let open = rest.chars().next().unwrap_or_default();
        let close = match open {
            '"' => Some('"'),
            '«' => Some('»'),
            '“' => Some('”'),
            _ => None,
        };
        let quoted = close.and_then(|close| {
            let body = &rest[open.len_utf8()..];
            let end = body.find([close, '\n']).filter(|i| body[*i..].starts_with(close))?;
            (20..=300).contains(&len(&body[..end])).then(|| (&body[..end], open.len_utf8() + end + close.len_utf8()))
        });
        match quoted {
            Some((q, n)) => {
                let wanted = norm(q);
                if !haystack.iter().any(|h| h.contains(&wanted)) && !missing.contains(&q) {
                    missing.push(q);
                }
                at += n;
            }
            None => at += open.len_utf8(),
        }
    }
    missing.iter().take(5).map(|q| format!("Quote not found in the sources: \"{}\"", head(q, 120))).collect::<Vec<_>>().join("\n")
}

/// The answer says the checks pass, but the chat's latest run output shows they failed.
pub fn run_evidence(answer: &str, sources: &[String]) -> String {
    static CLAIM: OnceLock<RegexMatcher> = OnceLock::new();
    static FAIL: OnceLock<RegexMatcher> = OnceLock::new();
    static RUN: OnceLock<RegexMatcher> = OnceLock::new();
    let claim = CLAIM.get_or_init(|| pattern(r"{B}(all )?(the )?(tests?|checks?|lint|typecheck|build){B}[^.\n]{0,40}{B}(pass(ed|es|ing)?|green|clean|succe(ed|eded|ssful)){B}|{B}no (errors|failures){B}|(הבדיקות|הטסטים|הבנייה)[^.\n]{0,30}(עברו|עוברים|הצליחה)", true));
    // Matched line by line, as with JavaScript's `m` flag.
    let fail = FAIL.get_or_init(|| pattern(r"^# fail [1-9]|{B}FAIL{B}|{B}[1-9][0-9]* (tests? )?failed{B}|✖ [1-9][0-9]* problems?|{B}error TS[0-9]+", false));
    let run = RUN.get_or_init(|| pattern(r"^# (tests|pass|fail) [0-9]+|{B}error TS[0-9]+|[0-9]+ (problems?|passed|failed)|✖ [0-9]+ problems?|{B}FAIL{B}", false));
    if !found(claim, answer) {
        return String::new();
    }
    let Some(latest) = sources.iter().find(|s| s.split('\n').any(|l| found(run, l))) else { return String::new() };
    match latest.split('\n').find(|l| found(fail, l)) {
        Some(line) => format!("The answer says the checks pass, but the latest test/lint run in this chat failed: {}", head(trim(line), 160)),
        None => String::new(),
    }
}

/// The tool outputs of the chat, newest first, up to `max_chars` together.
pub fn tool_output_sources(messages: &[AgentMessage], max_chars: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut left = max_chars;
    for m in messages.iter().rev().filter(|m| m.role == Role::Tool) {
        if left == 0 {
            break;
        }
        let text = head(m.original.as_deref().unwrap_or(&m.content), left);
        if !text.is_empty() {
            left = left.saturating_sub(len(text));
            out.push(text.to_string());
        }
    }
    out
}

/// The critic's verdict: `None` when the answer is good, else what to fix.
pub fn parse_verdict(text: &str) -> Option<String> {
    let t = trim(text);
    let lower = t.to_ascii_lowercase();
    let ok = lower.strip_prefix("ok").is_some_and(|r| r.chars().all(|c| super::js::js_space(c) || c == '.' || c == '!'));
    if t.is_empty() || ok {
        return None;
    }
    let rest = if lower.starts_with("fix") { t[3..].strip_prefix(':').unwrap_or(&t[3..]) } else { t };
    Some(trim(rest).to_string()).filter(|f| !f.is_empty())
}

const PLANNER_SYSTEM: &str = "You are the planner. Read the user's request and write a plan of at most 5 short numbered lines for answering it well: what to check, what to include, what to avoid. Write in the user's language. No answer, no preamble.";
const CRITIC_SYSTEM: &str = "You are the critic. Check the answer against the request: mistakes, missing parts, wrong language, things made up. Reply with exactly `OK` when it is good. Otherwise reply `FIX:` and then at most 5 short lines saying what to change. Do not rewrite the answer.";

/// The models and limits of a debate.
pub struct Debate<'a> {
    /// Writes the plan.
    pub planner: &'a mut dyn ModelTurn,
    /// Checks the answer.
    pub critic: &'a mut dyn ModelTurn,
    /// Answers.
    pub worker: &'a mut dyn ModelTurn,
    /// Tokens for the planner and critic (1500 in the TypeScript).
    pub token_budget: f64,
    /// Rounds of correction (1).
    pub max_revisions: usize,
    /// Facts found without a model, given the answer and the messages.
    pub evidence: &'a dyn Fn(&str, &[AgentMessage]) -> String,
}

/// One turn with a plan and a check. Returns the reply, and whether it was checked and revised (`None`: not checked).
pub fn debate_turn(d: &mut Debate, ask: &ModelRequest, enabled: bool, stop: &AtomicBool, on_text: &mut dyn FnMut(&str)) -> Result<(ModelReply, Option<bool>), String> {
    let Some(last) = ask.messages.last().filter(|m| enabled && m.role == Role::User) else {
        return d.worker.turn(ask, stop, on_text).map(|r| (r, None));
    };
    let mut budget = d.token_budget;
    let spent = |reply: &ModelReply| reply.usage.as_ref().and_then(|u| u.output_tokens).unwrap_or_else(|| (len(&reply.text) as f64 / 4.0).ceil());
    let side = |model: &mut dyn ModelTurn, system: &str, user: &str, budget: &mut f64| -> Result<String, String> {
        let reply = model.turn(&request(system, user, budget.clamp(64.0, 400.0), None), stop, &mut |_| {})?;
        *budget -= spent(&reply);
        Ok(trim(&reply.text).to_string())
    };
    let question = last.content.clone();
    let mut given = ask.clone();
    if !question.is_empty() && budget > 100.0 {
        let plan = side(d.planner, PLANNER_SYSTEM, &question, &mut budget).unwrap_or_default();
        if !plan.is_empty() {
            if let Some(m) = given.messages.last_mut() {
                m.content = format!("{question}\n\n[Plan for this answer; follow it, do not mention it]\n{plan}");
            }
        }
    }
    let (mut checked, mut revised) = (false, false);
    let mut out = d.worker.turn(&given, stop, &mut |_| {})?;
    for _ in 0..d.max_revisions {
        if budget <= 100.0 || !out.tool_calls.is_empty() || trim(&out.text).is_empty() {
            break;
        }
        let facts = (d.evidence)(&out.text, &given.messages);
        let facts = trim(&facts);
        let evidence = if facts.is_empty() { String::new() } else { format!("\n\nEvidence found without a model (trust it over the answer):\n{}", head(facts, 1500)) };
        let said = side(d.critic, CRITIC_SYSTEM, &format!("Request:\n{question}\n\nAnswer:\n{}{evidence}", out.text), &mut budget).unwrap_or_else(|_| "OK".to_string());
        checked = true;
        let Some(fixes) = parse_verdict(&said) else { break };
        let mut again = given.clone();
        again.messages.push(message(Role::Assistant, &out.text));
        again.messages.push(message(Role::User, &format!("A reviewer found these problems. Write the corrected answer only.\n{fixes}")));
        let better = d.worker.turn(&again, stop, &mut |_| {})?;
        budget -= spent(&better);
        if trim(&better.text).is_empty() {
            break;
        }
        out.text = better.text;
        out.tool_calls = better.tool_calls;
        out.usage = better.usage.or(out.usage);
        revised = true;
    }
    if !out.text.is_empty() {
        on_text(&out.text);
    }
    Ok((out, checked.then_some(revised)))
}

// ---------------------------------------------------------------------------------------------------------------------
// role-report.ts

/// A worker's structured answer.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct RoleReport {
    /// What it found.
    pub findings: Vec<String>,
    /// Files it points at, relative to the project.
    pub file_refs: Vec<String>,
    /// 0 to 1.
    pub confidence: f64,
    /// What it could not settle.
    pub open_questions: Vec<String>,
}

/// The JSON Schema a worker's reply is held to.
pub const ROLE_REPORT_SCHEMA: &str = r#"{"type":"object","properties":{"findings":{"type":"array","items":{"type":"string"}},"file_refs":{"type":"array","items":{"type":"string"}},"confidence":{"type":"number"},"open_questions":{"type":"array","items":{"type":"string"}}},"required":["findings","confidence"]}"#;

const ROLE_REPORT_INSTRUCTION: &str = "Answer with only one JSON object: {\"findings\": [short sentences], \"file_refs\": [\"path/relative/to/project.ts:12\"], \"confidence\": 0.0-1.0, \"open_questions\": [what you could not settle]}. No text outside the JSON.";

/// The first `{…}` of the text that is a JSON object.
fn first_object(text: &str) -> Option<Value> {
    for (start, _) in text.match_indices('{') {
        let (mut depth, mut in_string, mut escaped) = (0i32, false, false);
        for (i, b) in text.bytes().enumerate().skip(start) {
            if in_string {
                if escaped {
                    escaped = false;
                } else if b == b'\\' {
                    escaped = true;
                } else if b == b'"' {
                    in_string = false;
                }
            } else if b == b'"' {
                in_string = true;
            } else if b == b'{' {
                depth += 1;
            } else if b == b'}' {
                depth -= 1;
                if depth == 0 {
                    if let Some(v) = Value::parse(&text[start..=i]) {
                        return Some(v);
                    }
                    break;
                }
            }
        }
    }
    None
}

/// Whether a file reference stays inside the project.
pub fn safe_file_ref(reference: &str) -> bool {
    let b = reference.as_bytes();
    !reference.is_empty()
        && !reference.chars().any(|c| c < ' ' || c == '\u{7f}')
        && !reference.starts_with(['/', '\\', '~'])
        && !(b.len() > 1 && b[0].is_ascii_alphabetic() && b[1] == b':')
        && !reference.split(['/', '\\']).any(|p| p == "..")
}

fn strings(value: Option<&Value>, max: usize, chars: usize) -> Vec<String> {
    let cut = |s: &str| head(trim(s), chars).to_string();
    match value {
        Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).map(cut).filter(|s| !s.is_empty()).take(max).collect(),
        Some(Value::Str(s)) if !trim(s).is_empty() => vec![cut(s)],
        _ => Vec::new(),
    }
}

/// The report in a reply, when it holds one with findings.
pub fn parse_role_report(text: &str) -> Option<RoleReport> {
    let o = first_object(text)?;
    let findings = strings(o.get("findings"), 12, 500);
    if findings.is_empty() {
        return None;
    }
    let raw = match o.get("confidence") {
        Some(Value::Str(s)) if trim(s).is_empty() => Some(0.0),
        Some(Value::Str(s)) => trim(s).parse::<f64>().ok(),
        other => other.and_then(Value::as_f64),
    };
    let confidence = raw.filter(|c| c.is_finite()).map_or(0.5, |c| if c > 1.0 { c / 100.0 } else { c });
    let either = |a: &str, b: &str| o.get(a).filter(|v| **v != Value::Null).or_else(|| o.get(b));
    Some(RoleReport {
        findings,
        file_refs: strings(either("file_refs", "fileRefs"), 40, 300).into_iter().filter(|r| safe_file_ref(r)).take(20).collect(),
        confidence: (confidence.clamp(0.0, 1.0) * 100.0).round() / 100.0,
        open_questions: strings(either("open_questions", "openQuestions"), 6, 300),
    })
}

/// The report, or the reply's text as one finding of low confidence.
pub fn role_report_or_text(text: &str) -> RoleReport {
    parse_role_report(text).unwrap_or_else(|| {
        let t = head(trim(text), 500);
        if t.is_empty() {
            RoleReport::default()
        } else {
            RoleReport { findings: vec![t.to_string()], confidence: 0.3, ..RoleReport::default() }
        }
    })
}

/// The report as the synthesizer reads it.
pub fn format_role_report(r: &RoleReport) -> String {
    let mut lines: Vec<String> = r.findings.iter().map(|f| format!("- {f}")).collect();
    if !r.file_refs.is_empty() {
        lines.push(format!("Files: {}", r.file_refs.join(", ")));
    }
    lines.push(format!("Confidence: {}", Value::number(r.confidence).write()));
    if !r.open_questions.is_empty() {
        lines.push("Open:".to_string());
        lines.extend(r.open_questions.iter().map(|q| format!("- {q}")));
    }
    lines.join("\n")
}

// ---------------------------------------------------------------------------------------------------------------------
// fanout.ts

/// One step of a fan-out.
#[derive(Debug, Clone, PartialEq)]
pub struct Hop {
    /// `planner`, `worker` or `synthesizer`.
    pub role: &'static str,
    /// The worker's question and its number.
    pub subtask: Option<(usize, String)>,
    /// What the model said.
    pub text: String,
    /// Whether its turn failed.
    pub failed: bool,
}

/// The planner's questions: its JSON list, else its lines.
pub fn parse_subtasks(text: &str, max: usize) -> Vec<String> {
    let mut items: Vec<String> = Vec::new();
    let mut listed = false;
    if let (Some(open), Some(close)) = (text.find('{'), text.rfind('}')) {
        if let Some(Value::Arr(a)) = text.get(open..=close).and_then(Value::parse).as_ref().and_then(|v| v.get("subtasks")) {
            listed = !a.is_empty();
            items = a.iter().filter_map(Value::as_str).map(str::to_string).collect();
        }
    }
    if !listed {
        let marker = |line: &str| {
            let l = line.trim_start_matches(super::js::js_space);
            let digits = l.bytes().take_while(u8::is_ascii_digit).count();
            let rest = l.strip_prefix(['-', '*', '•']).or_else(|| l[digits..].strip_prefix(['.', ')']).filter(|_| digits > 0));
            rest.map_or_else(|| line.to_string(), |r| r.trim_start_matches(super::js::js_space).to_string())
        };
        items = text.split('\n').map(marker).collect();
    }
    let mut clean: Vec<String> = Vec::new();
    for item in items {
        let item = head(trim(&item), 300).to_string();
        if !item.is_empty() && !clean.contains(&item) {
            clean.push(item);
        }
    }
    clean.truncate(max);
    clean
}

/// What a fan-out gave.
#[derive(Debug, Default)]
pub struct Fanout {
    /// The synthesis; empty when no worker reported.
    pub answer: String,
    /// The steps, in order.
    pub hops: Vec<Hop>,
    /// The reports that had findings.
    pub reports: Vec<RoleReport>,
}

/// Splits the question into `workers` (3 to 6) read-only questions, answers each and writes one answer.
pub fn fanout_synthesize(question: &str, planner: &mut dyn ModelTurn, worker: &mut dyn ModelTurn, synthesizer: &mut dyn ModelTurn, workers: usize, worker_tokens: f64, stop: &AtomicBool) -> Fanout {
    let n = workers.clamp(3, 6);
    let mut out = Fanout::default();
    let ask = |model: &mut dyn ModelTurn, system: &str, user: &str, max: f64, schema: Option<JsonSchema>| {
        model.turn(&request(system, user, max, schema), stop, &mut |_| {}).map(|r| trim(&r.text).to_string())
    };
    let hop = |role, subtask, said: &Result<String, String>| Hop { role, subtask, text: said.clone().unwrap_or_default(), failed: said.is_err() };
    let plan = ask(planner, &format!("You are the planner. Split the request into {n} small independent read-only questions that together cover it. Reply with only JSON: {{\"subtasks\": [\"...\", \"...\"]}}. Write in the user's language."), question, 300.0, None);
    let mut subtasks = plan.as_ref().map_or_else(|_| Vec::new(), |p| parse_subtasks(p, n));
    out.hops.push(hop("planner", None, &plan));
    if subtasks.is_empty() {
        subtasks = vec![head(question, 300).to_string()];
    }
    let mut used: Vec<(String, RoleReport)> = Vec::new();
    for (i, subtask) in subtasks.iter().enumerate() {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        let schema = JsonSchema { name: "report".to_string(), schema: Value::parse(ROLE_REPORT_SCHEMA).unwrap_or(Value::Null) };
        let system = format!("You are a researcher answering one small question for a larger request. You see only this question and the request. {ROLE_REPORT_INSTRUCTION}");
        let said = ask(worker, &system, &format!("Request:\n{question}\n\nYour question:\n{subtask}"), worker_tokens, Some(schema));
        if let Ok(text) = &said {
            let report = role_report_or_text(text);
            if !report.findings.is_empty() {
                used.push((subtask.clone(), report));
            }
        }
        out.hops.push(hop("worker", Some((i, subtask.clone())), &said));
    }
    if !used.is_empty() && !stop.load(Ordering::Relaxed) {
        let body: Vec<String> = used.iter().enumerate().map(|(i, (subtask, r))| format!("Report {} (on: {subtask}):\n{}", i + 1, format_role_report(r))).collect();
        let said = ask(synthesizer, "You are the synthesizer. Write one clear answer to the request from the reports below. Trust findings with higher confidence, mention open questions only when they matter, do not mention the reports or the process. Answer in the user's language.", &format!("Request:\n{question}\n\n{}", body.join("\n\n")), 1200.0, None);
        out.answer = said.clone().unwrap_or_default();
        out.hops.push(hop("synthesizer", None, &said));
    }
    out.reports = used.into_iter().map(|u| u.1).collect();
    out
}
