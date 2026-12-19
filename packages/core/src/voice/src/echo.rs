//! The echo-cancellation seam and the render-reference bookkeeping.
//!
//! Every tick the engine hands the canceller the frame the speaker plays ([`EchoCanceller::render`])
//! and then the mic frame to clean ([`EchoCanceller::capture`]). That is WebRTC AEC3's own shape
//! (`AnalyzeRenderStream` then `ProcessCaptureStream`, both on 10 ms frames), so the AEC3 binding
//! is a thin adapter over this trait. Three implement it:
//! - an AEC3 adapter, in the platform backend (Windows/Linux);
//! - [`HardwareEcho`]: on Apple, CoreAudio's `VoiceProcessingIO` unit has already subtracted the
//!   render path inside the OS, so the engine must not subtract it again;
//! - [`NlmsEcho`]: a pure-Rust normalized-LMS adaptive filter with a Geigel double-talk detector,
//!   used when neither is available and in tests. It learns the speaker-to-mic path (delay and
//!   gain within its tap length) and subtracts the predicted echo sample by sample.

use crate::chunk::{Chunk, TICK_SAMPLES};

/// The echo-cancellation contract: reference first, then the capture to clean, once per tick.
pub trait EchoCanceller {
    /// The frame the speaker plays this tick (after the barge-in duck), at the engine rate.
    fn render(&mut self, frame: &Chunk);
    /// Subtract the echo of past render frames from this mic frame, in place.
    fn capture(&mut self, frame: &mut Chunk);
    /// Whether the OS does the subtraction (VoiceProcessingIO); the engine reports it.
    fn is_hardware(&self) -> bool {
        false
    }
    /// The double-talk verdict for the last capture: does the mic hold more than the agent's own
    /// echo? The engine only lets VAD speech barge in when this is true, so residual echo while
    /// the filter is still converging never ducks the agent. Cancellers that do not detect
    /// double talk (AEC3 and VoiceProcessingIO already suppress residual echo) say true.
    fn near_end(&self) -> bool {
        true
    }
}

/// The OS already cancelled the echo (CoreAudio VoiceProcessingIO): pass the capture through.
#[derive(Default)]
pub struct HardwareEcho;

impl EchoCanceller for HardwareEcho {
    fn render(&mut self, _frame: &Chunk) {}
    fn capture(&mut self, _frame: &mut Chunk) {}
    fn is_hardware(&self) -> bool {
        true
    }
}

/// Most ticks the render-peak history covers (enough for 2400 taps, 150 ms at 16 kHz).
const PEAK_TICKS: usize = 16;

/// Normalized LMS echo canceller with a Geigel double-talk detector.
pub struct NlmsEcho {
    taps: usize,
    weights: Vec<f32>,
    /// Render history, twice the tap length so the window is always one contiguous slice.
    history: Vec<f32>,
    pos: usize,
    energy: f32,
    pending: Chunk,
    peaks: [f32; PEAK_TICKS],
    peak_at: usize,
    step: f32,
    geigel: f32,
    near_end: bool,
}

impl NlmsEcho {
    /// A canceller covering `taps` samples of echo path (512 = 32 ms at 16 kHz). Allocates here
    /// only; `render` and `capture` never allocate.
    pub fn new(taps: usize) -> NlmsEcho {
        let taps = taps.clamp(16, (PEAK_TICKS - 1) * TICK_SAMPLES);
        NlmsEcho {
            taps,
            weights: vec![0.0; taps],
            history: vec![0.0; 2 * taps],
            pos: 0,
            energy: 0.0,
            pending: [0.0; TICK_SAMPLES],
            peaks: [0.0; PEAK_TICKS],
            peak_at: 0,
            step: 0.5,
            geigel: 0.5,
            near_end: true,
        }
    }

    /// The loudest render sample over the filter's span (the Geigel reference).
    fn render_peak(&self) -> f32 {
        let ticks = self.taps.div_ceil(TICK_SAMPLES) + 1;
        (0..ticks).map(|k| self.peaks[(self.peak_at + PEAK_TICKS - k) % PEAK_TICKS]).fold(0.0, f32::max)
    }
}

impl EchoCanceller for NlmsEcho {
    fn render(&mut self, frame: &Chunk) {
        self.pending = *frame;
        self.peak_at = (self.peak_at + 1) % PEAK_TICKS;
        self.peaks[self.peak_at] = frame.iter().fold(0.0f32, |m, s| m.max(s.abs()));
    }

    fn capture(&mut self, frame: &mut Chunk) {
        // Geigel: a mic peak above half the render peak means the user is talking too; freeze the
        // filter for this tick so their voice is not learned as echo (it is still subtracted).
        let mic_peak = frame.iter().fold(0.0f32, |m, s| m.max(s.abs()));
        // With no render at all, everything the mic hears is near-end.
        let adapt = mic_peak < self.geigel * self.render_peak();
        self.near_end = !adapt;
        let taps = self.taps;
        for (d, &x_new) in frame.iter_mut().zip(self.pending.iter()) {
            // Newest sample first: write at pos and pos + taps, the window is history[pos..pos+taps].
            self.pos = if self.pos == 0 { taps - 1 } else { self.pos - 1 };
            let x_old = self.history[self.pos + taps];
            self.history[self.pos] = x_new;
            self.history[self.pos + taps] = x_new;
            self.energy = (self.energy + x_new * x_new - x_old * x_old).max(0.0);
            let window = &self.history[self.pos..self.pos + taps];
            let predicted: f32 = self.weights.iter().zip(window).map(|(w, x)| w * x).sum();
            let error = *d - predicted;
            if adapt {
                let g = self.step * error / (self.energy + 1e-3);
                for (w, x) in self.weights.iter_mut().zip(window) {
                    *w += g * x;
                }
            }
            *d = error;
        }
        // Resync the running energy once a tick so float drift never builds up.
        self.energy = self.history[self.pos..self.pos + taps].iter().map(|x| x * x).sum();
    }

    fn near_end(&self) -> bool {
        self.near_end
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chunk::silence;

    /// Deterministic white-ish noise in -0.5..0.5 (TTS stand-in with a flat spectrum).
    pub(crate) struct Noise(u32);
    impl Noise {
        pub(crate) fn new(seed: u32) -> Noise {
            Noise(seed)
        }
        pub(crate) fn chunk(&mut self, amp: f32) -> Chunk {
            let mut c = silence();
            for s in c.iter_mut() {
                self.0 = self.0.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                *s = amp * ((self.0 >> 8) as f32 / (1u32 << 24) as f32 - 0.5);
            }
            c
        }
    }

    fn power(c: &Chunk) -> f32 {
        c.iter().map(|s| s * s).sum::<f32>() / TICK_SAMPLES as f32
    }

    #[test]
    fn nlms_learns_a_delayed_echo_and_subtracts_it() {
        let mut aec = NlmsEcho::new(128);
        let mut noise = Noise::new(7);
        let delay = 40;
        let gain = 0.4;
        let mut line = vec![0.0f32; delay];
        let mut erle_db = 0.0;
        for tick in 0..300 {
            let render = noise.chunk(0.8);
            aec.render(&render);
            let mut mic = silence();
            for (i, &r) in render.iter().enumerate() {
                line.push(r);
                mic[i] = gain * line[line.len() - 1 - delay];
            }
            line.drain(..TICK_SAMPLES);
            let before = power(&mic);
            aec.capture(&mut mic);
            assert!(!aec.near_end(), "echo alone is never double talk (tick {tick})");
            if tick == 299 {
                erle_db = 10.0 * (before / (power(&mic) + 1e-12)).log10();
            }
        }
        assert!(erle_db > 25.0, "echo return loss enhancement {erle_db:.1} dB");
    }

    #[test]
    fn near_end_speech_is_not_learned_as_echo() {
        let mut aec = NlmsEcho::new(64);
        let mut noise = Noise::new(3);
        // No render at all, a loud talker: nothing to subtract, nothing learned.
        for _ in 0..50 {
            aec.render(&silence());
            let mut mic = noise.chunk(0.5);
            let before = mic;
            aec.capture(&mut mic);
            assert_eq!(mic, before, "speech passes untouched");
            assert!(aec.near_end());
        }
        assert!(aec.weights.iter().all(|&w| w == 0.0));
    }

    #[test]
    fn hardware_echo_passes_through() {
        let mut aec = HardwareEcho;
        let mut c = [0.25; TICK_SAMPLES];
        aec.render(&[1.0; TICK_SAMPLES]);
        aec.capture(&mut c);
        assert!(aec.is_hardware());
        assert_eq!(c, [0.25; TICK_SAMPLES]);
    }
}
