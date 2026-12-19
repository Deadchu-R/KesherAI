//! The voice-activity seam, the Silero framing around it, and the energy fallback.
//!
//! A [`Vad`] turns one 10 ms tick into a speech probability. Two implement it here:
//! - [`SileroVad`]: Silero VAD v5's frame contract (512 new samples plus 64 samples of context
//!   at 16 kHz, a 2x1x128 recurrent state carried between calls). The ONNX run itself is the
//!   [`SileroModel`] seam, so the `ort` session drops in from a backend crate and this framing is
//!   tested with a fake. The model runs once every 3.2 ticks; the ticks between reuse the last
//!   probability, so the per-chunk cost stays well under the 0.5 ms budget.
//! - [`EnergyVad`]: an adaptive-noise-floor energy detector, used when no model is loaded (and as
//!   the timing baseline in tests). It is cheap and good enough to drive barge-in ducking.
//!
//! [`VadGate`] turns the probability stream into a speaking/not-speaking decision with Silero's
//! own hysteresis rule (on at 0.5, off below 0.35 after a 100 ms hangover).

use crate::chunk::{Chunk, TICK_SAMPLES};

/// One tick in, a speech probability in 0..=1 out. Must not allocate or block.
pub trait Vad {
    /// The probability that this tick holds speech.
    fn process(&mut self, chunk: &Chunk) -> f32;
    /// Forget all state (a new utterance or a device change).
    fn reset(&mut self);
}

/// Samples of new audio per Silero v5 call at 16 kHz.
pub const SILERO_WINDOW: usize = 512;
/// Samples of the previous window prepended as context (v5 at 16 kHz).
pub const SILERO_CONTEXT: usize = 64;
/// The recurrent state the model carries between calls (2 x 1 x 128).
pub const SILERO_STATE: usize = 256;

/// The ONNX seam: one Silero v5 inference. `input` is context + window; `state` is read and
/// replaced in place. Returns the speech probability. A backend wraps an `ort` session here.
pub trait SileroModel {
    /// Run the model once.
    fn infer(&mut self, input: &[f32; SILERO_CONTEXT + SILERO_WINDOW], state: &mut [f32; SILERO_STATE]) -> f32;
}

/// Silero VAD framing over the 10 ms tick: buffers ticks into 512-sample windows, keeps the
/// 64-sample context and the recurrent state, and reports the latest probability every tick.
pub struct SileroVad<M: SileroModel> {
    model: M,
    input: [f32; SILERO_CONTEXT + SILERO_WINDOW],
    fill: usize,
    state: [f32; SILERO_STATE],
    last: f32,
}

impl<M: SileroModel> SileroVad<M> {
    /// Wrap a loaded model.
    pub fn new(model: M) -> SileroVad<M> {
        SileroVad { model, input: [0.0; SILERO_CONTEXT + SILERO_WINDOW], fill: 0, state: [0.0; SILERO_STATE], last: 0.0 }
    }
}

impl<M: SileroModel> Vad for SileroVad<M> {
    fn process(&mut self, chunk: &Chunk) -> f32 {
        for &s in chunk.iter() {
            self.input[SILERO_CONTEXT + self.fill] = s;
            self.fill += 1;
            if self.fill == SILERO_WINDOW {
                self.last = self.model.infer(&self.input, &mut self.state).clamp(0.0, 1.0);
                // The window's tail becomes the next call's context.
                self.input.copy_within(SILERO_WINDOW..SILERO_WINDOW + SILERO_CONTEXT, 0);
                self.fill = 0;
            }
        }
        self.last
    }

    fn reset(&mut self) {
        self.input = [0.0; SILERO_CONTEXT + SILERO_WINDOW];
        self.state = [0.0; SILERO_STATE];
        self.fill = 0;
        self.last = 0.0;
    }
}

/// The fallback detector: tick energy against a noise floor that follows the room.
pub struct EnergyVad {
    floor_db: f32,
}

/// Where the noise floor starts, in dBFS.
const START_FLOOR_DB: f32 = -60.0;
/// The lowest the floor goes: below a real mic's own noise, so digital silence (a muted device,
/// a perfectly cancelled echo) does not make every faint sound "speech".
const MIN_FLOOR_DB: f32 = -70.0;
/// How far above the floor speech sits at probability 0.5, in dB.
const SPEECH_MARGIN_DB: f32 = 12.0;

impl EnergyVad {
    /// A detector with a quiet-room floor.
    pub fn new() -> EnergyVad {
        EnergyVad { floor_db: START_FLOOR_DB }
    }
}

impl Default for EnergyVad {
    fn default() -> Self {
        EnergyVad::new()
    }
}

impl Vad for EnergyVad {
    fn process(&mut self, chunk: &Chunk) -> f32 {
        let power = chunk.iter().map(|s| s * s).sum::<f32>() / TICK_SAMPLES as f32;
        let db = 10.0 * (power + 1e-10).log10();
        let prob = 1.0 / (1.0 + (-(db - self.floor_db - SPEECH_MARGIN_DB) / 3.0).exp());
        // The floor drops at once to a quieter tick and rises slowly through non-speech ones,
        // so a fan that starts up is learned but a long sentence is not.
        if db < self.floor_db {
            self.floor_db = db.max(MIN_FLOOR_DB);
        } else if prob < 0.5 {
            self.floor_db += 0.02 * (db - self.floor_db);
        }
        prob
    }

    fn reset(&mut self) {
        self.floor_db = START_FLOOR_DB;
    }
}

/// Speaking/not-speaking from the probability stream, with Silero's hysteresis.
pub struct VadGate {
    on: f32,
    off: f32,
    hang_ticks: u32,
    quiet: u32,
    speaking: bool,
}

impl VadGate {
    /// Silero's defaults: on at 0.5, off below 0.35, 100 ms (10 ticks) of quiet to end speech.
    pub fn new() -> VadGate {
        VadGate { on: 0.5, off: 0.35, hang_ticks: 10, quiet: 0, speaking: false }
    }

    /// Feed one tick's probability; returns whether the user is speaking now.
    pub fn step(&mut self, prob: f32) -> bool {
        if !self.speaking {
            if prob >= self.on {
                self.speaking = true;
                self.quiet = 0;
            }
        } else if prob < self.off {
            self.quiet += 1;
            if self.quiet >= self.hang_ticks {
                self.speaking = false;
            }
        } else {
            self.quiet = 0;
        }
        self.speaking
    }
}

impl Default for VadGate {
    fn default() -> Self {
        VadGate::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chunk::silence;

    /// A tone at `amp`, standing in for voiced speech.
    pub(crate) fn tone(amp: f32, phase: usize) -> Chunk {
        let mut c = silence();
        for (i, s) in c.iter_mut().enumerate() {
            *s = amp * (((phase * TICK_SAMPLES + i) as f32) * 0.12).sin();
        }
        c
    }

    #[test]
    fn energy_vad_hears_speech_over_a_quiet_room() {
        let mut v = EnergyVad::new();
        for i in 0..20 {
            assert!(v.process(&tone(0.0005, i)) < 0.5, "room noise is not speech");
        }
        assert!(v.process(&tone(0.2, 20)) > 0.9, "a loud voice is speech");
    }

    #[test]
    fn gate_has_hangover() {
        let mut g = VadGate::new();
        assert!(!g.step(0.4));
        assert!(g.step(0.8));
        for _ in 0..9 {
            assert!(g.step(0.1), "short pause keeps speech on");
        }
        assert!(!g.step(0.1), "100 ms of quiet ends it");
    }

    struct CountingModel {
        calls: usize,
        first_context_sample: f32,
    }

    impl SileroModel for CountingModel {
        fn infer(&mut self, input: &[f32; SILERO_CONTEXT + SILERO_WINDOW], state: &mut [f32; SILERO_STATE]) -> f32 {
            self.calls += 1;
            self.first_context_sample = input[0];
            state[0] += 1.0;
            0.9
        }
    }

    #[test]
    fn silero_runs_once_per_512_samples_and_carries_context() {
        let mut v = SileroVad::new(CountingModel { calls: 0, first_context_sample: 0.0 });
        let mut c = silence();
        for (i, s) in c.iter_mut().enumerate() {
            *s = i as f32;
        }
        assert_eq!(v.process(&c), 0.0);
        assert_eq!(v.process(&c), 0.0);
        assert_eq!(v.process(&c), 0.0, "480 samples: not yet");
        assert_eq!(v.process(&c), 0.9, "512 reached on the fourth tick");
        assert_eq!(v.model.calls, 1);
        assert_eq!(v.state[0], 1.0, "state is carried");
        // 20 ticks in all = 3200 samples: 6 windows, and 128 samples stay buffered.
        for _ in 0..16 {
            v.process(&c);
        }
        assert_eq!(v.model.calls, 6);
        assert_eq!(v.fill, (20 * TICK_SAMPLES) % SILERO_WINDOW);
        // The context of a call is the previous window's last 64 samples, not zeros.
        assert!(v.model.first_context_sample > 0.0);
        v.reset();
        assert_eq!(v.fill, 0);
    }
}
