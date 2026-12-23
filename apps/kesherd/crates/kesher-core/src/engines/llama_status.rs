//! What llama-server's log says (K125), as `slotFromLog` and `promptSpeed` of packages/core/src/llamacpp.ts read it:
//! change them together. `tests/engine_llama.rs` replays what the TypeScript writes. Health, status and the load
//! errors are not ported.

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
