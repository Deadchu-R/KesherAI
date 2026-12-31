//! Text and limits for background commands. The caller supplies the records and log text.

use kesher_base::{js, json::Value};

use crate::chat_schedule::js_string;

pub const OUTPUT_CAP: usize = 5 * 1024 * 1024;
pub const RUNNING_PER_CHAT: usize = 4;
pub const RUNNING_TOTAL: usize = 12;
pub const FINISHED_KEPT: usize = 20;
pub const WAKE_TAIL_LINES: usize = 30;
pub const MEMORY_POLL_MS: u64 = 5000;
pub const LOW_MEMORY_SHARE: f64 = 0.05;
pub const LOW_MEMORY_FLOOR: f64 = 1.5 * (1u64 << 30) as f64;
pub const LOW_MEMORY_NOTE: &str = "stopped: the computer was low on memory";
pub const MAX_TAIL_LINES: usize = 200;

pub fn is_low_memory(free: f64, total: f64) -> bool {
    !total.is_nan() && free < (total * LOW_MEMORY_SHARE).max(LOW_MEMORY_FLOOR)
}

pub fn duration(ms: f64) -> String {
    if !ms.is_finite() && ms != f64::NEG_INFINITY {
        return if ms.is_nan() { "NaNh NaNm" } else { "Infinityh NaNm" }.into();
    }
    let seconds = (ms.max(0.0) / 1000.0).round();
    if seconds < 60.0 {
        format!("{seconds}s")
    } else if seconds < 3600.0 {
        format!("{}m {}s", (seconds / 60.0).floor(), seconds % 60.0)
    } else {
        let hours = number_text((seconds / 3600.0).floor());
        let minutes = ((seconds % 3600.0) / 60.0).floor() as u32;
        format!("{hours}h {minutes:02}m")
    }
}

fn number_text(number: f64) -> String {
    if number.is_finite() {
        Value::number(number).write()
    } else if number.is_nan() {
        "NaN".into()
    } else if number.is_sign_negative() {
        "-Infinity".into()
    } else {
        "Infinity".into()
    }
}

/// The last lines of the output, optionally filtered by literal, case-insensitive text.
pub fn tail_lines(text: &str, count: f64, grep: Option<&str>) -> Vec<String> {
    let count = count.floor();
    let count = if count == 0.0 || count.is_nan() {
        WAKE_TAIL_LINES
    } else {
        count.clamp(1.0, MAX_TAIL_LINES as f64) as usize
    };
    let grep = grep.map(js::trim).filter(|s| !s.is_empty()).map(str::to_lowercase);
    // Match the newline and final-empty-line handling of port/background_output.rs.
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<_> = text
        .split_terminator('\n')
        .rev()
        .filter(|line| grep.as_ref().is_none_or(|grep| line.to_lowercase().contains(grep)))
        .take(count)
        .collect();
    lines.into_iter().rev().map(short_line).collect()
}

fn short_line(line: &str) -> String {
    const MAX_LINE: usize = 500;
    if js::len(line) > MAX_LINE {
        format!("{}…", prefix(line, MAX_LINE))
    } else {
        line.to_owned()
    }
}

/// Rust strings follow `kesher_base::json` in representing a lone surrogate as U+FFFD.
fn prefix(text: &str, units: usize) -> String {
    let head = js::head(text, units);
    let mut result = head.to_owned();
    if head.len() < text.len() && js::len(head) < units {
        result.push('\u{fffd}');
    }
    result
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum State {
    Running,
    Exited,
    Stopped,
    Ended,
}

/// The fields needed to format a command's list entry, output, and wake message.
pub struct Command<'a> {
    pub id: &'a str,
    pub chat: &'a str,
    pub command: &'a str,
    pub state: State,
    pub exit: Option<f64>,
    pub started_at: f64,
    pub ended_at: Option<f64>,
}

impl Command<'_> {
    fn elapsed(&self) -> String {
        duration(self.ended_at.unwrap_or(self.started_at) - self.started_at)
    }

    fn exit_text(&self) -> String {
        self.exit.map_or_else(|| "?".into(), number_text)
    }

    fn state_text(&self, now: f64) -> String {
        match self.state {
            State::Running => format!("running {}", duration(now - self.started_at)),
            State::Exited => format!("exit {}, {}", self.exit_text(), self.elapsed()),
            State::Stopped => "stopped".into(),
            State::Ended => "ended with KesherAI".into(),
        }
    }
}

/// Lists the chat's commands newest first, preserving the order of ties.
pub fn list_text(commands: &[Command<'_>], chat: &str, now: f64) -> String {
    let mut commands: Vec<_> = commands.iter().filter(|c| chat.is_empty() || c.chat == chat).collect();
    commands.sort_by(|a, b| b.started_at.partial_cmp(&a.started_at).unwrap_or(std::cmp::Ordering::Equal));
    if commands.is_empty() {
        return "No background commands in this chat.".into();
    }
    commands.iter()
        .map(|c| format!("{}  {}  {}", c.id, c.state_text(now), prefix(c.command, 100)))
        .collect::<Vec<_>>()
        .join("\n")
}

/// A caller supplies the contents of a log, or an empty string when it could not be read.
pub trait CommandOutput {
    fn read_output(&self, command: &Command<'_>) -> String;
}

/// Formats the command_output tool response, or its missing-command error.
pub fn output_text(
    commands: &[Command<'_>], chat: &str, input: &Value, now: f64, logs: &dyn CommandOutput,
) -> Result<String, String> {
    let id = js_string(input.get("id"));
    let command = commands.iter().find(|c| c.id == id && c.chat == chat)
        .ok_or_else(|| format!("No background command \"{id}\" in this chat. Use commands to list them."))?;
    let count = match input.get("tail_lines") {
        None | Some(Value::Null) => WAKE_TAIL_LINES as f64,
        Some(Value::Bool(value)) => f64::from(u8::from(*value)),
        Some(Value::Num(value)) => value.parse().unwrap_or(f64::NAN),
        value => parse_count(&js_string(value)),
    };
    let grep = input.get("grep").and_then(Value::as_str);
    let output = tail_lines(&logs.read_output(command), count, grep).join("\n");
    let output = if output.is_empty() { "(no matching output)" } else { &output };
    Ok(format!("{} ({})\n{output}", prefix(command.command, 120), command.state_text(now)))
}

fn parse_count(text: &str) -> f64 {
    let text = js::trim(text);
    if let Some((radix, digits)) = [(16, "0x"), (8, "0o"), (2, "0b")].iter().find_map(|(radix, prefix)| {
        text.get(..2).filter(|start| start.eq_ignore_ascii_case(prefix)).map(|_| (*radix, &text[2..]))
    }) {
        if digits.is_empty() {
            return f64::NAN;
        }
        return digits.chars()
            .try_fold(0.0, |n, digit| digit.to_digit(radix).map(|digit| n * f64::from(radix) + f64::from(digit)))
            .unwrap_or(f64::NAN);
    }
    match text {
        "" => 0.0,
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ if text.bytes().any(|b| !matches!(b, b'0'..=b'9' | b'+' | b'-' | b'.' | b'e' | b'E')) => f64::NAN,
        _ => text.parse().unwrap_or(f64::NAN),
    }
}

/// Formats the wake message for a command whose process has exited.
pub fn wake_text(command: &Command<'_>, logs: &dyn CommandOutput) -> String {
    let output = tail_lines(&logs.read_output(command), WAKE_TAIL_LINES as f64, None).join("\n");
    let output = if output.is_empty() { "(no output)" } else { &output };
    format!("[KesherAI] Background command finished: {} (exit {}, {})\n\nLast {WAKE_TAIL_LINES} lines (id {}, more with command_output):\n{output}",
        prefix(command.command, 200), command.exit_text(), command.elapsed(), command.id)
}

/// Formats the wake message sent when a command is stopped for low memory.
pub fn low_memory_wake_text(command: &Command<'_>, free: f64) -> String {
    let mb = free / (1024.0 * 1024.0);
    let rounded = if mb.fract() == -0.5 { mb.ceil() } else { mb.round() };
    let rounded = number_text(rounded);
    format!("[KesherAI] Background command {} was {LOW_MEMORY_NOTE} ({rounded} MB free): {}. Its output so far is in command_output. Run it again when memory is free, or run it with less memory.",
        command.id, prefix(command.command, 200))
}
