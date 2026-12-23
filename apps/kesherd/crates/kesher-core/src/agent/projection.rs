//! The provider projection (projection.ts): the copy of the conversation that reaches the model. Deduplication,
//! masking, pruning of older tasks' tool steps and compaction, all cache-stable; the stored history is not changed.
//! Change both sides together.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::OnceLock;

use grep_regex::RegexMatcher;

use super::api::{AgentMessage, Role, ToolCall};
use super::budget::{is_turn_start, pinned_before, PRUNED_MARK, SUPERSEDED_MARK, TOOL_OUTPUT_TOOL};
use super::js::{found, pattern, trim};
use super::shape::cut_point;
use super::usage::size_of;
use crate::json::{Value, Wire};

/// How many of the newest tool observations are sent in full.
pub const OBSERVATION_MASK_M: usize = 10;
/// Haiku 5.5's working budget.
pub const HAIKU_5_5_TOKENS: usize = 90_000;
/// The start of a masked observation's line.
pub const MASKED_MARK: &str = "[observation masked";
/// The start of a deduplicated result's line.
pub const DEDUPED_MARK: &str = "[deduplicated tool call";
/// The assistant line that stands for a pruned task whose steps said nothing.
pub const PRUNED_TASK_LINE: &str = "[earlier task's tool steps pruned at the task boundary]";

/// Whether a model id is Haiku 5.5.
pub fn is_haiku_55(model_id: &str) -> bool {
    static HAIKU: OnceLock<RegexMatcher> = OnceLock::new();
    found(HAIKU.get_or_init(|| pattern(r"haiku[-_. ]?5[-_. ]?5", true)), model_id)
}

/// Estimated tokens of a projection.
pub fn projection_tokens(messages: &[AgentMessage]) -> usize {
    size_of(messages).div_ceil(4)
}

/// Results always sent as they are: refusals, anything like a secret, and output asked for in full.
pub fn must_keep(content: &str, call: Option<&ToolCall>) -> bool {
    static KEEP: OnceLock<RegexMatcher> = OnceLock::new();
    let keep = KEEP.get_or_init(|| {
        pattern(r"permission denied|access denied|not allowed|forbidden|unauthori[sz]ed|blocked by|security|sandbox|api[_-]?key|secret|(?:access|auth|bearer|api|refresh)[ _-]?token|{B}token(?:{S}|\x{1})*[:=]|password|credential|private key|-----BEGIN", true)
    });
    call.is_some_and(|c| c.name == TOOL_OUTPUT_TOOL || c.arguments.get("full") == Some(&Value::Bool(true)))
        // The matcher reads line by line: line breaks are swapped out first.
        || found(keep, &content.replace(['\n', '\r'], "\u{1}"))
}

fn calls_by_id(messages: &[AgentMessage]) -> HashMap<&str, &ToolCall> {
    messages.iter().filter_map(|m| m.tool_calls.as_ref()).flatten().map(|c| (c.id.as_str(), c)).collect()
}

fn is_marked(content: &str) -> bool {
    [PRUNED_MARK, SUPERSEDED_MARK, MASKED_MARK, DEDUPED_MARK].iter().any(|m| content.starts_with(m))
}

fn last_turn_start(messages: &[AgentMessage]) -> usize {
    messages.iter().rposition(is_turn_start).unwrap_or(0)
}

/// A tool result's id.
fn result_id(m: &AgentMessage) -> Option<&str> {
    m.tool_call_id.as_deref().filter(|id| m.role == Role::Tool && !id.is_empty())
}

/// The same call with the same result is sent in full once; a changed result folds the older one only at the
/// task boundary. Returns the copy and the ids folded.
pub fn dedupe_tool_calls(messages: &[AgentMessage], pinned: &BTreeSet<String>, boundary: Option<usize>) -> (Vec<AgentMessage>, Vec<String>) {
    let boundary = boundary.unwrap_or_else(|| last_turn_start(messages));
    let calls = calls_by_id(messages);
    let key = |c: &ToolCall| format!("{}\u{0}{}", c.name, c.arguments.to_value().write());
    let can_fold = |m: &AgentMessage, id: &str, call: &ToolCall| !pinned.contains(id) && !is_marked(&m.content) && !must_keep(&m.content, Some(call));
    let mut dupes: HashMap<&str, &str> = HashMap::new();
    let mut first: HashMap<String, &str> = HashMap::new();
    for m in messages {
        let Some(id) = result_id(m) else { continue };
        let Some(call) = calls.get(id) else { continue };
        let kept = *first.entry(format!("{}\u{0}{}", key(call), m.content)).or_insert(id);
        if kept != id && can_fold(m, id, call) {
            dupes.insert(id, kept);
        }
    }
    let targets: HashSet<&str> = dupes.values().copied().collect();
    let mut newest: BTreeMap<String, &str> = BTreeMap::new();
    for m in messages.iter().take(boundary).rev() {
        let Some(id) = result_id(m).filter(|id| !dupes.contains_key(id) && !targets.contains(id)) else { continue };
        let Some(call) = calls.get(id) else { continue };
        let kept = *newest.entry(key(call)).or_insert(id);
        if kept != id && can_fold(m, id, call) {
            dupes.insert(id, kept);
        }
    }
    let mut ids = Vec::new();
    let out = messages
        .iter()
        .map(|m| {
            let mut copy = m.clone();
            if let Some((id, kept)) = result_id(m).and_then(|id| dupes.get(id).map(|kept| (id, kept))) {
                let name = calls.get(id).map_or("tool", |c| c.name.as_str());
                ids.push(id.to_string());
                copy.content = format!("{DEDUPED_MARK} \"{name}\": the same call's result is kept as id \"{kept}\" (id \"{id}\")]");
            }
            copy
        })
        .collect();
    (out, ids)
}

/// How many of the oldest observations are masked: moves at a task boundary or once every `step`.
pub fn mask_line(n: usize, before: usize, m: usize, step: usize) -> usize {
    let step = step.max(1);
    before.saturating_sub(m).max(n.saturating_sub(m) / step * step)
}

/// The oldest observations outside the newest `m` as one marker line each. Returns the copy and the ids.
pub fn mask_observations(messages: &[AgentMessage], m: Option<usize>, step: Option<usize>, pinned: &BTreeSet<String>, boundary: Option<usize>) -> (Vec<AgentMessage>, Vec<String>) {
    let m = m.unwrap_or(OBSERVATION_MASK_M).max(1);
    let step = step.unwrap_or(m).max(1);
    let boundary = boundary.unwrap_or_else(|| last_turn_start(messages));
    let calls = calls_by_id(messages);
    let observations: Vec<usize> = (0..messages.len()).filter(|i| messages[*i].role == Role::Tool).collect();
    let before = observations.iter().filter(|i| **i < boundary).count();
    let masked: HashSet<usize> = observations.iter().copied().take(mask_line(observations.len(), before, m, step)).collect();
    let mut ids = Vec::new();
    let out = messages
        .iter()
        .enumerate()
        .map(|(i, x)| {
            let mut copy = x.clone();
            let Some(id) = result_id(x).filter(|id| masked.contains(&i) && !pinned.contains(*id)) else { return copy };
            if is_marked(&x.content) || must_keep(&x.content, calls.get(id).copied()) {
                return copy;
            }
            ids.push(id.to_string());
            copy.content = format!("{MASKED_MARK} (id \"{id}\"): older than the last {m} observations; open it with {TOOL_OUTPUT_TOOL}]");
            copy
        })
        .collect();
    (out, ids)
}

/// Tasks before the newest `keep_tasks + 1` lose their tool calls and results, in pairs. Returns the copy and the
/// call ids dropped.
pub fn prune_task_boundary(messages: &[AgentMessage], keep_tasks: usize, pinned: &BTreeSet<String>) -> (Vec<AgentMessage>, Vec<String>) {
    let starts: Vec<usize> = (0..messages.len()).filter(|i| is_turn_start(&messages[*i])).collect();
    let line = if starts.len() > keep_tasks { starts[starts.len() - 1 - keep_tasks] } else { 0 };
    if line == 0 {
        return (messages.to_vec(), vec![]);
    }
    let calls = calls_by_id(messages);
    let results: HashMap<&str, &str> = messages.iter().filter_map(|m| result_id(m).map(|id| (id, m.content.as_str()))).collect();
    let (mut drop, mut ids) = (HashSet::new(), Vec::new());
    for c in messages.iter().take(line).filter_map(|m| m.tool_calls.as_ref()).flatten() {
        if pinned.contains(&c.id) || must_keep(results.get(c.id.as_str()).copied().unwrap_or_default(), calls.get(c.id.as_str()).copied()) {
            continue;
        }
        if drop.insert(c.id.as_str()) {
            ids.push(c.id.clone());
        }
    }
    if drop.is_empty() {
        return (messages.to_vec(), vec![]);
    }
    let mut out: Vec<AgentMessage> = Vec::new();
    // Two user turns never stand side by side.
    let push = |out: &mut Vec<AgentMessage>, m: AgentMessage| {
        if m.role == Role::User && out.last().is_some_and(|l| l.role == Role::User) {
            out.push(AgentMessage { role: Role::Assistant, content: PRUNED_TASK_LINE.to_string(), tool_calls: None, tool_call_id: None, tool_name: None, images: None, original: None });
        }
        out.push(m);
    };
    for (i, m) in messages.iter().enumerate() {
        if i >= line {
            if i == line {
                push(&mut out, m.clone());
            } else {
                out.push(m.clone());
            }
            continue;
        }
        if result_id(m).is_some_and(|id| drop.contains(id)) {
            continue;
        }
        let Some(made) = m.tool_calls.as_ref().filter(|c| !c.is_empty()) else {
            push(&mut out, m.clone());
            continue;
        };
        let kept: Vec<ToolCall> = made.iter().filter(|c| !drop.contains(c.id.as_str())).cloned().collect();
        let mut copy = m.clone();
        if kept.len() == made.len() {
            out.push(copy);
        } else if !kept.is_empty() {
            copy.tool_calls = Some(kept);
            out.push(copy);
        } else if !trim(&m.content).is_empty() || m.images.as_ref().is_some_and(|i| !i.is_empty()) {
            copy.tool_calls = None;
            out.push(copy);
        }
    }
    (out, ids)
}

/// What compaction gave.
#[derive(Debug, Clone)]
pub struct Compaction {
    /// The copy to send.
    pub messages: Vec<AgentMessage>,
    /// Its estimated tokens.
    pub tokens: usize,
    /// Where the summary starts (0: nothing was compacted).
    pub up_to: usize,
    /// The view as it was before.
    pub before: Vec<AgentMessage>,
    /// The summary that stands in.
    pub summary: String,
}

/// The older part as a summary when the copy is over its budget (`tokens`, else 90K on Haiku 5.5).
pub fn compact_projection(messages: &[AgentMessage], pinned: &BTreeSet<String>, model_id: &str, tokens: Option<usize>, summary: Option<&str>) -> Compaction {
    let before = messages.to_vec();
    let budget = tokens.or_else(|| is_haiku_55(model_id).then_some(HAIKU_5_5_TOKENS));
    let size = projection_tokens(&before);
    let Some(budget) = budget.filter(|b| size > *b) else {
        return Compaction { messages: before.clone(), tokens: size, up_to: 0, before, summary: String::new() };
    };
    let note = summary.map_or_else(|| format!("The earlier part of this conversation was compacted to fit this model's context: {} messages, about {size} tokens.", before.len()), str::to_string);
    let block = |cut: usize| {
        let pins = if pinned.is_empty() { String::new() } else { pinned_before(&before[..cut], pinned, 24_000) };
        [note.as_str(), pins.as_str()].iter().filter(|p| !p.is_empty()).copied().collect::<Vec<_>>().join("\n\n")
    };
    let head = usize::from(before.first().is_some_and(|m| m.role == Role::System));
    let merge = |cut: usize| {
        let mut system = if head == 1 {
            let mut s = before[0].clone();
            s.content = format!("{}\n\n{}", s.content, block(cut));
            s
        } else {
            AgentMessage { role: Role::System, content: block(cut), tool_calls: None, tool_call_id: None, tool_name: None, images: None, original: None }
        };
        system.original = None;
        let mut out = vec![system];
        out.extend_from_slice(&before[cut..]);
        out
    };
    let mut cut = cut_point(&before, budget * 4 * 3 / 5).max(head);
    if cut >= before.len() {
        cut = before.len().saturating_sub(1).max(head);
    }
    // The kept part may not start on a tool result.
    let safe = |mut c: usize| {
        while c + 1 < before.len() && before[c].role == Role::Tool {
            c += 1;
        }
        c
    };
    cut = safe(cut);
    let mut out = merge(cut);
    while cut + 1 < before.len() && projection_tokens(&out) >= budget {
        cut = safe(cut + 1);
        out = merge(cut);
    }
    let summary = block(cut);
    Compaction { tokens: projection_tokens(&out), messages: out, up_to: cut, before, summary }
}

/// What [`project_provider_history`] takes.
#[derive(Debug, Clone, Default)]
pub struct ProjectionOptions<'a> {
    /// Call ids never left out.
    pub pinned: BTreeSet<String>,
    /// The model the request goes to.
    pub model_id: &'a str,
    /// Compaction budget in tokens.
    pub tokens: Option<usize>,
    /// The model's summary of the earlier part.
    pub summary: Option<&'a str>,
    /// The current task's first message.
    pub boundary: Option<usize>,
    /// Observations kept in full.
    pub m: Option<usize>,
    /// New observations that move the mask line once.
    pub step: Option<usize>,
    /// Earlier tasks whose tool steps stay (1).
    pub keep_tasks: Option<usize>,
}

/// What the projection gave.
#[derive(Debug, Clone)]
pub struct Projection {
    /// The copy to send and how it was compacted.
    pub view: Compaction,
    /// Ids left out by deduplication.
    pub deduped: Vec<String>,
    /// Ids left out by masking.
    pub masked: Vec<String>,
    /// Ids dropped at a task boundary.
    pub pruned: Vec<String>,
}

/// The four passes, cheapest first.
pub fn project_provider_history(messages: &[AgentMessage], o: &ProjectionOptions) -> Projection {
    let (out, deduped) = dedupe_tool_calls(messages, &o.pinned, o.boundary);
    let (out, masked) = mask_observations(&out, o.m, o.step, &o.pinned, o.boundary);
    let (out, pruned) = prune_task_boundary(&out, o.keep_tasks.unwrap_or(1), &o.pinned);
    Projection { view: compact_projection(&out, &o.pinned, o.model_id, o.tokens, o.summary), deduped, masked, pruned }
}
