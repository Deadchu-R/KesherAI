//! Frame sizes and the sample-rate constants every other module agrees on.
//!
//! The loop ticks every 10 ms. At 16 kHz that is 160 samples, which is also what the VAD and the
//! streaming STT want; TTS renders at 24 kHz or 48 kHz and is resampled down for the echo
//! reference, so the render side keeps its own frame size and converts through [`Chunk`].

/// Samples per millisecond at the VAD/STT rate (16 kHz).
pub const TICK_MS: u32 = 10;

/// Samples in one tick at 16 kHz: 16 samples/ms * 10 ms.
pub const TICK_SAMPLES: usize = 160;

/// The engine's internal rate, the rate the VAD and the STT run at.
pub const RATE_HZ: u32 = 16_000;

/// The higher rate TTS may render at; one render frame is this many samples per tick.
pub const HIGH_RATE_HZ: u32 = 24_000;

/// Samples per tick at the high rate (24 samples/ms * 10 ms).
pub const HIGH_TICK_SAMPLES: usize = 240;

/// One tick of mono 16-bit PCM: the unit every buffer in the engine moves.
pub type Chunk = [f32; TICK_SAMPLES];

/// An empty tick, used to clear a buffer without allocating.
pub const fn silence() -> Chunk {
    [0.0; TICK_SAMPLES]
}

/// Resample a high-rate render frame down to the engine rate by whole-sample decimation.
///
/// TTS renders at 24 kHz (or 48 kHz); the echo reference must be at 16 kHz to line up with the
/// capture. This takes every `HIGH_RATE_HZ / RATE_HZ`-th sample, which is enough for echo
/// cancellation (the reference only has to be time-aligned, not band-perfect) and costs nothing.
pub fn decimate_to_tick(samples: &[f32]) -> Chunk {
    let step = (HIGH_RATE_HZ / RATE_HZ) as usize; // 3 for 24 kHz -> 16 kHz
    let mut out = silence();
    for (i, slot) in out.iter_mut().enumerate() {
        let src = (i + 1) * step - 1;
        *slot = samples.get(src).copied().unwrap_or(0.0);
    }
    out
}

/// Scale a tick's samples by a linear gain (the barge-in duck).
pub fn apply_gain(chunk: &mut Chunk, gain: f32) {
    for s in chunk.iter_mut() {
        *s *= gain;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tick_is_ten_ms_at_sixteen_khz() {
        assert_eq!(TICK_SAMPLES, 160, "10 ms at 16 kHz");
        assert_eq!(HIGH_TICK_SAMPLES, 240, "10 ms at 24 kHz");
    }

    #[test]
    fn decimate_takes_every_third_sample() {
        let high: Vec<f32> = (0..HIGH_TICK_SAMPLES).map(|i| i as f32).collect();
        let tick = decimate_to_tick(&high);
        assert_eq!(tick[0], 2.0);
        assert_eq!(tick[1], 5.0);
        assert_eq!(tick[TICK_SAMPLES - 1], (TICK_SAMPLES * 3 - 1) as f32);
    }

    #[test]
    fn gain_scales_every_sample() {
        let mut c = Chunk::from([1.0; TICK_SAMPLES]);
        apply_gain(&mut c, 0.5);
        assert!(c.iter().all(|&s| (s - 0.5).abs() < 1e-6));
    }
}