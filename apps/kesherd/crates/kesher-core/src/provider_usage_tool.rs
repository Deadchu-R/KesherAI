//! The chat's `provider_usage` tool, as packages/core/src/provider-usage-tool.ts does: change them together. A library
//! nothing calls yet. `quotasText` (packages/shared) is not ported: the caller hands in its text. The tool's `risk` and
//! spec are data; `tests/provider_usage_tool.rs` replays what the TypeScript writes.

/// The one line the model gets when the tool is offered.
pub const USAGE_NOTE: &str = "Provider usage: provider_usage shows what each provider KesherAI's agents use has left per window, when it fills again, and its recent failures (provider limit, our own guard, the model). The page refreshes by itself; it only reads.";

/// The tool's name.
pub const TOOL_NAME: &str = "provider_usage";

/// The tool's description.
pub const TOOL_DESCRIPTION: &str = "Shows each provider KesherAI's agents use (Antigravity, OpenCode Go, GhostCLI, Gemini, Claude, the local model, free cloud helpers): what is left per window, when it fills again, and its failures of the last 7 days by side (provider limit, our own guard, the model). Read only.";

/// The failure counts by side that the line shows.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Sides {
    pub provider: f64,
    pub ours: f64,
    pub model: f64,
}

/// One agent's failures.
#[derive(Clone, Debug, PartialEq)]
pub struct ExecutorCount {
    pub executor: String,
    pub total: f64,
    pub by_side: Sides,
}

/// The part of `FailureSummary` the line reads.
#[derive(Clone, Debug, PartialEq)]
pub struct FailureSummary {
    pub days: f64,
    pub total: f64,
    pub by_side: Sides,
    pub by_executor: Vec<ExecutorCount>,
}

/// A number as JavaScript prints it in a template (whole numbers only matter here).
fn num(x: f64) -> String {
    if x.is_finite() && x.fract() == 0.0 && x.abs() < 1e21 {
        format!("{}", x as i64)
    } else {
        format!("{x}")
    }
}

/// The failures in one line for the model (`failuresLine`).
pub fn failures_line(f: &FailureSummary) -> String {
    // JS `!f.total`: 0 and NaN are falsy.
    if f.total == 0.0 || f.total.is_nan() {
        return format!("No failures in the last {} days.", num(f.days));
    }
    let per: Vec<String> = f
        .by_executor
        .iter()
        .take(8)
        .map(|e| {
            format!(
                "{} {} (provider {}, ours {}, model {})",
                e.executor,
                num(e.total),
                num(e.by_side.provider),
                num(e.by_side.ours),
                num(e.by_side.model)
            )
        })
        .collect();
    format!(
        "Failures ({} days): {} — provider {}, ours {}, model {}; per agent: {}.",
        num(f.days),
        num(f.total),
        num(f.by_side.provider),
        num(f.by_side.ours),
        num(f.by_side.model),
        per.join("; ")
    )
}

/// The output text of the tool's run: the quotas text (or "No provider is known yet." when it is empty), then the
/// failures line when the failures are known.
pub fn usage_text(quotas_text: &str, failures: Option<&FailureSummary>) -> String {
    let first = if quotas_text.is_empty() { "No provider is known yet." } else { quotas_text };
    match failures {
        Some(f) => format!("{first}\n{}", failures_line(f)),
        None => first.to_string(),
    }
}
