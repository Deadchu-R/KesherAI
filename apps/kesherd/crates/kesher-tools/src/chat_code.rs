//! File selection, prompts, and diff checks for Gemini chat code tasks.

/// Returns the daily room left after accounting for diffs already taken in.
pub fn gemini_chat_room(cap: f64, used: f64) -> f64 {
    if cap.is_nan() || used.is_nan() {
        return f64::NAN;
    }
    let room = cap.floor() - used.floor().max(0.0);
    if room.is_nan() { room } else { room.max(0.0) }
}
