//! What llama-server's log says (K125), as `slotFromLog` and `promptSpeed` of packages/core/src/llamacpp.ts read it:
//! change them together. `tests/engine_llama.rs` replays what the TypeScript writes. The install's status and the
//! errors of the download and install are not ported; the health and `/props` requests are the caller's.

/// The number right after `prefix`, the first time one follows it.
fn number_after(line: &str, prefix: &str) -> Option<(usize, u64)> {
    line.match_indices(prefix).find_map(|(at, _)| {
        let digits: String = line[at + prefix.len()..].chars().take_while(char::is_ascii_digit).collect();
        (!digits.is_empty()).then(|| (at, digits.parse().unwrap_or(u64::MAX)))
    })
}

/// The context of a slot in a log line, and whether the line is the slot's own (it wins over `n_ctx_seq`).
pub fn slot_from_log(line: &str) -> Option<(u64, bool)> {
    let own = ["n_ctx_slot = ", "new slot, n_ctx = ", "new slot n_ctx = "].iter().filter_map(|p| number_after(line, p)).min_by_key(|(at, _)| *at);
    if let Some((_, tokens)) = own {
        return Some((tokens, true));
    }
    line.match_indices("n_ctx_seq").find_map(|(at, word)| {
        let rest = line[at + word.len()..].trim_start().strip_prefix('=')?.trim_start();
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        digits.parse().ok().map(|tokens| (tokens, false))
    })
}

/// The prompt-reading speed of a log line, tokens a second to one decimal.
pub fn prompt_speed(line: &str) -> Option<f64> {
    let lower = line.to_ascii_lowercase();
    let start = ["prompt processing", "prompt eval time"].iter().filter_map(|w| lower.find(w).map(|at| at + w.len())).min()?;
    let rest = &lower[start..];
    let speed = rest.match_indices(" tokens per second").find_map(|(end, _)| {
        let from = rest[..end].rfind(|c: char| !(c.is_ascii_digit() || c == '.')).map_or(0, |i| i + rest[i..].chars().next().map_or(1, char::len_utf8));
        (from < end).then(|| &rest[from..end])
    })?;
    speed.parse::<f64>().ok().map(|n| (n * 10.0 + 0.5).floor() / 10.0)
}

/// The log lines kept.
pub const LOG_LINES: usize = 300;

/// llama-server's output as it arrives: whole lines, the context of a slot and the prompt-reading speed.
#[derive(Debug, Default)]
pub struct ServerLog {
    /// The last lines.
    pub lines: Vec<String>,
    /// The context each chat gets.
    pub slot_tokens: Option<u64>,
    /// The last prompt-reading speed, tokens a second.
    pub prompt_tps: Option<f64>,
    from_slot_line: bool,
    carry: [String; 2],
}

impl ServerLog {
    /// Takes a piece of standard output (`err` false) or error. A line cut in two waits for its end (per stream).
    pub fn push(&mut self, err: bool, piece: &str) {
        let carry = &mut self.carry[usize::from(err)];
        let text = std::mem::take(carry) + piece;
        let mut parts: Vec<&str> = text.split('\n').collect();
        let rest = parts.pop().unwrap_or_default();
        // The unfinished end keeps at most its last 4000 characters.
        let cut = rest.char_indices().rev().nth(3999).map_or(0, |(at, _)| at);
        *carry = rest[cut..].to_string();
        for line in parts.into_iter().map(|l| l.strip_suffix('\r').unwrap_or(l)).filter(|l| !l.is_empty()) {
            self.prompt_tps = prompt_speed(line).or(self.prompt_tps);
            if let Some((tokens, own)) = slot_from_log(line) {
                if own || (!self.from_slot_line && self.slot_tokens.is_none()) {
                    self.slot_tokens = Some(tokens);
                    self.from_slot_line |= own;
                }
            }
            self.lines.push(line.to_string());
        }
        let over = self.lines.len().saturating_sub(LOG_LINES);
        self.lines.drain(..over);
    }

    /// Whether the slot's own line said the context (else `/props` is asked).
    pub fn has_slot_line(&self) -> bool {
        self.from_slot_line
    }

    fn last(&self, n: usize) -> impl Iterator<Item = &str> {
        self.lines[self.lines.len().saturating_sub(n)..].iter().map(String::as_str)
    }

    /// Whether the last lines blame a speed feature: the server is then started again without them.
    pub fn speed_refused(&self) -> bool {
        let tail = self.last(8).collect::<Vec<_>>().join("\n").to_ascii_lowercase();
        ["cache-reuse", "cache-ram", "cache-idle", "spec-type", "spec-draft", "ngram", "invalid argument", "unknown argument"].iter().any(|w| tail.contains(w))
    }

    /// The error when the server stops while loading.
    pub fn stopped_error(&self, code: i32) -> String {
        format!("llama-server stopped (code {code}): {}", self.last(4).collect::<Vec<_>>().join(" | "))
    }

    /// The error when the server does not become ready in time.
    pub fn not_ready_error(&self, timeout_ms: u64) -> String {
        let minutes = (timeout_ms as f64 / 60_000.0 + 0.5).floor();
        let last = self.last(2).collect::<Vec<_>>().join(" | ");
        let said = if last.is_empty() { last } else { format!("; it last said: {last}") };
        format!("llama-server did not become ready in {minutes} minutes{said}")
    }
}

/// The log's line when the server ends: why KesherAI stopped it (a signal), or its exit code.
pub fn ended_line(code: Option<i32>, signal: Option<&str>, stop_reason: Option<&str>) -> String {
    let why = match (signal, code) {
        (Some(signal), _) => format!("stopped: {}", stop_reason.unwrap_or(signal)),
        (None, code) => format!("exit code {}", code.map_or_else(|| "null".to_string(), |c| c.to_string())),
    };
    format!("KesherAI: llama-server ended ({why}).")
}
