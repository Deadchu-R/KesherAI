//! The 10 ms loop that ties capture, echo, VAD and barge-in together.
//!
//! Three rings meet here, all lock-free SPSC ([`crate::ring`]):
//! - `capture`: mic frames from the device callback (device produces, engine consumes);
//! - `tts`: the agent's voice at 16 kHz from the synthesizer (TTS produces, engine consumes);
//! - `speaker`: what the device plays (engine produces, device consumes).
//!
//! One [`Engine::tick`]: take the next TTS frame, apply the barge-in gain, send it to the speaker
//! and to the echo canceller as the render reference; take the next mic frame and subtract the
//! echo; run the VAD on the clean frame; step the barge-in machine; time every stage into
//! [`Metrics`]. Nothing in a tick allocates, locks or waits.

use crate::bargein::{BargeEvent, BargeIn};
use crate::chunk::{Chunk, apply_gain, silence};
use crate::clock::Clock;
use crate::echo::EchoCanceller;
use crate::metrics::Metrics;
use crate::ring::{Consumer, Producer};
use crate::vad::{Vad, VadGate};

/// What one tick produced, for the STT and the turn logic.
#[derive(Clone, Copy, Debug)]
pub struct Tick {
    /// The mic frame with the agent's echo removed: what the STT should hear.
    pub clean: Chunk,
    /// The VAD's speech probability for this frame.
    pub speech_prob: f32,
    /// The gated decision: is the user speaking.
    pub user_speaking: bool,
    /// The gain the agent's voice was played at this tick.
    pub agent_gain: f32,
    /// A barge-in event, if one happened.
    pub event: Option<BargeEvent>,
}

/// The three ring ends the engine owns.
pub struct Rings<'a> {
    /// Mic frames from the device.
    pub capture: Consumer<'a, Chunk>,
    /// The agent's voice from the TTS.
    pub tts: Consumer<'a, Chunk>,
    /// Frames for the device to play.
    pub speaker: Producer<'a, Chunk>,
}

/// The full-duplex engine. Generic over the canceller, the VAD and the clock so the platform
/// backends (AEC3, VoiceProcessingIO, Silero) drop in without touching the loop.
pub struct Engine<'a, E: EchoCanceller, V: Vad, C: Clock> {
    rings: Rings<'a>,
    echo: E,
    vad: V,
    gate: VadGate,
    barge: BargeIn,
    clock: C,
    reply_open: bool,
    metrics: Metrics,
}

impl<'a, E: EchoCanceller, V: Vad, C: Clock> Engine<'a, E, V, C> {
    /// Build the engine around its rings and stages.
    pub fn new(rings: Rings<'a>, echo: E, vad: V, clock: C) -> Self {
        Engine { rings, echo, vad, gate: VadGate::new(), barge: BargeIn::new(), clock, reply_open: false, metrics: Metrics::default() }
    }

    /// Put `ticks` frames of silence on the speaker ring before starting, so the device always has
    /// something to play while the engine thread is scheduled (the output jitter buffer).
    pub fn prime(&mut self, ticks: usize) {
        for _ in 0..ticks {
            if !self.rings.speaker.push(&silence()) {
                break;
            }
        }
    }

    /// The TTS opened (true) or finished (false) a reply. While open, a tick with no voice frame
    /// ready is a TTS underrun (a gap the user hears).
    pub fn set_reply_open(&mut self, open: bool) {
        self.reply_open = open;
    }

    /// The counters so far.
    pub fn metrics(&self) -> Metrics {
        self.metrics
    }

    /// Whether the echo is cancelled in the OS (VoiceProcessingIO) rather than here.
    pub fn hardware_aec(&self) -> bool {
        self.echo.is_hardware()
    }

    /// Run one tick only when its mic frame has arrived (the capture-driven loop the engine thread
    /// runs: the device clock paces it, so it never counts an underrun of its own making).
    pub fn tick_when_ready(&mut self) -> Option<Tick> {
        if self.rings.capture.is_empty() { None } else { Some(self.tick()) }
    }

    /// Run one 10 ms tick now. A missing mic frame is an underrun: the tick runs on silence.
    pub fn tick(&mut self) -> Tick {
        let start = self.clock.now_ns();

        let mut voice = silence();
        let has_voice = self.rings.tts.pop(&mut voice);
        if self.reply_open && !has_voice {
            self.metrics.tts_underruns += 1;
        }
        let agent_gain = self.barge.gain();
        apply_gain(&mut voice, agent_gain);
        if !self.rings.speaker.push(&voice) {
            self.metrics.render_overruns += 1;
        }

        let mut mic = silence();
        if !self.rings.capture.pop(&mut mic) {
            self.metrics.capture_underruns += 1;
        }

        let echo_start = self.clock.now_ns();
        self.echo.render(&voice);
        self.echo.capture(&mut mic);
        let vad_start = self.clock.now_ns();
        let speech_prob = self.vad.process(&mic);
        let vad_end = self.clock.now_ns();

        // Speech only counts when the double-talk detector agrees the mic holds more than the
        // agent's own echo (residual echo during convergence must not barge in).
        let user_speaking = self.gate.step(speech_prob) && self.echo.near_end();
        let event = self.barge.step(has_voice, user_speaking);
        if event == Some(BargeEvent::Cancel) {
            // The user took the turn: drop the rest of the reply now, not 300 ms of it later.
            self.reply_open = false;
            let mut skipped = silence();
            while self.rings.tts.pop(&mut skipped) {}
        }

        let end = self.clock.now_ns();
        self.metrics.record_tick(vad_start - echo_start, vad_end - vad_start, end - start);
        Tick { clean: mic, speech_prob, user_speaking, agent_gain, event }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::{AudioDevice, FakeRoom};
    use crate::chunk::TICK_SAMPLES;
    use crate::clock::MonotonicClock;
    use crate::echo::{HardwareEcho, NlmsEcho};
    use crate::ring::Ring;
    use crate::vad::EnergyVad;

    /// Deterministic noise in -amp/2..amp/2: the TTS voice stand-in (flat spectrum, so the
    /// canceller has to learn the whole path).
    fn noise(seed: &mut u32, amp: f32) -> Chunk {
        let mut c = silence();
        for s in c.iter_mut() {
            *seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            *s = amp * ((*seed >> 8) as f32 / (1u32 << 24) as f32 - 0.5);
        }
        c
    }

    fn talker(tick: u64, from: u64, to: u64) -> Chunk {
        let mut c = silence();
        if (from..to).contains(&tick) {
            for (i, s) in c.iter_mut().enumerate() {
                *s = 0.3 * (((tick as usize * TICK_SAMPLES + i) as f32) * 0.12).sin();
            }
        }
        c
    }

    /// The acceptance run: the agent talks for 3 s, the room echoes it back into the mic, the
    /// engine subtracts it, the VAD stays quiet on the echo, and nothing ever runs dry.
    #[test]
    fn agent_echo_is_removed_and_the_vad_stays_under_budget() {
        let mut cap: Ring<Chunk> = Ring::new(8);
        let mut tts: Ring<Chunk> = Ring::new(512);
        let mut spk: Ring<Chunk> = Ring::new(8);
        let (mut cap_in, cap_out) = cap.split();
        let (mut tts_in, tts_out) = tts.split();
        let (spk_in, mut spk_out) = spk.split();
        let mut room = FakeRoom::new(|_| silence(), 48, 0.4);
        let rings = Rings { capture: cap_out, tts: tts_out, speaker: spk_in };
        // One primed tick (160 samples) plus the room's 48: the filter must span over 208.
        let mut engine = Engine::new(rings, NlmsEcho::new(256), EnergyVad::new(), MonotonicClock::new());
        engine.prime(1);
        let mut seed = 11u32;
        for _ in 0..300 {
            assert!(tts_in.push(&noise(&mut seed, 0.8)));
        }
        engine.set_reply_open(true);
        let mut late_residual = 0.0f32;
        let mut cancelled = false;
        for t in 0..300 {
            room.tick(&mut cap_in, &mut spk_out);
            let tick = engine.tick();
            cancelled |= tick.event == Some(BargeEvent::Cancel);
            if t >= 200 {
                late_residual = late_residual.max(tick.clean.iter().fold(0.0f32, |m, s| m.max(s.abs())));
            }
        }
        engine.set_reply_open(false);
        let m = engine.metrics();
        assert!(!cancelled, "the agent's own echo must never barge in");
        assert!(late_residual < 0.02, "echo left after convergence: {late_residual}");
        assert_eq!(m.underruns(), 0, "{m:?}");
        assert_eq!(room.speaker_underruns, 0);
        assert!(m.vad_ns_max < crate::metrics::VAD_BUDGET_NS, "VAD max {} ns", m.vad_ns_max);
        assert!(m.meets_acceptance(), "{m:?}");
    }

    /// A real interruption over the agent's voice: ducked within 30 ms, cancelled at 300 ms.
    #[test]
    fn user_speech_over_the_agent_ducks_then_cancels() {
        let mut cap: Ring<Chunk> = Ring::new(8);
        let mut tts: Ring<Chunk> = Ring::new(1024);
        let mut spk: Ring<Chunk> = Ring::new(8);
        let (mut cap_in, cap_out) = cap.split();
        let (mut tts_in, tts_out) = tts.split();
        let (spk_in, mut spk_out) = spk.split();
        let mut room = FakeRoom::new(|t| talker(t, 250, 400), 48, 0.4);
        let rings = Rings { capture: cap_out, tts: tts_out, speaker: spk_in };
        let mut engine = Engine::new(rings, NlmsEcho::new(256), EnergyVad::new(), MonotonicClock::new());
        engine.prime(1);
        let mut seed = 5u32;
        for _ in 0..600 {
            assert!(tts_in.push(&noise(&mut seed, 0.8)));
        }
        engine.set_reply_open(true);
        let mut events = vec![];
        for t in 0..400u64 {
            room.tick(&mut cap_in, &mut spk_out);
            if let Some(e) = engine.tick().event {
                events.push((t, e));
            }
        }
        assert_eq!(events.first().map(|e| e.1), Some(BargeEvent::Duck), "{events:?}");
        let (duck_at, _) = events[0];
        assert!((250..256).contains(&duck_at), "ducked at tick {duck_at}");
        let cancel = events.iter().find(|e| e.1 == BargeEvent::Cancel).expect("cancelled");
        assert!(cancel.0 - duck_at < 32, "{events:?}");
        assert!(tts_in.is_empty(), "the rest of the reply was dropped");
        assert_eq!(engine.metrics().capture_underruns, 0);
    }

    #[test]
    fn missing_mic_frame_counts_an_underrun_and_wait_mode_does_not() {
        let mut cap: Ring<Chunk> = Ring::new(4);
        let mut tts: Ring<Chunk> = Ring::new(4);
        let mut spk: Ring<Chunk> = Ring::new(4);
        let (_cap_in, cap_out) = cap.split();
        let (_tts_in, tts_out) = tts.split();
        let (spk_in, _spk_out) = spk.split();
        let rings = Rings { capture: cap_out, tts: tts_out, speaker: spk_in };
        let mut engine = Engine::new(rings, HardwareEcho, EnergyVad::new(), MonotonicClock::new());
        assert!(engine.hardware_aec());
        assert!(engine.tick_when_ready().is_none());
        assert_eq!(engine.metrics().capture_underruns, 0);
        engine.tick();
        assert_eq!(engine.metrics().capture_underruns, 1);
    }

    /// The real thread shape: the device thread ticks on a 10 ms clock, the engine thread runs
    /// whenever a mic frame lands. Half a second, zero underruns on either side.
    #[test]
    fn device_and_engine_threads_keep_the_ten_ms_clock() {
        let mut cap: Ring<Chunk> = Ring::new(8);
        let mut tts: Ring<Chunk> = Ring::new(64);
        let mut spk: Ring<Chunk> = Ring::new(8);
        let (mut cap_in, cap_out) = cap.split();
        let (mut tts_in, tts_out) = tts.split();
        let (spk_in, mut spk_out) = spk.split();
        let rings = Rings { capture: cap_out, tts: tts_out, speaker: spk_in };
        let mut engine = Engine::new(rings, NlmsEcho::new(512), EnergyVad::new(), MonotonicClock::new());
        engine.prime(2);
        let mut seed = 9u32;
        for _ in 0..50 {
            tts_in.push(&noise(&mut seed, 0.5));
        }
        engine.set_reply_open(true);
        const TICKS: u32 = 50;
        let speaker_underruns = std::thread::scope(|scope| {
            let device = scope.spawn(move || {
                let mut room = FakeRoom::new(|_| silence(), 32, 0.3);
                let start = std::time::Instant::now();
                for t in 1..=TICKS {
                    room.tick(&mut cap_in, &mut spk_out);
                    let next = start + std::time::Duration::from_millis(10 * t as u64);
                    std::thread::sleep(next.saturating_duration_since(std::time::Instant::now()));
                }
                room.speaker_underruns
            });
            let mut done = 0;
            while done < TICKS {
                if engine.tick_when_ready().is_some() {
                    done += 1;
                } else {
                    std::thread::sleep(std::time::Duration::from_micros(200));
                }
            }
            device.join().unwrap()
        });
        let m = engine.metrics();
        assert_eq!(m.ticks, u64::from(TICKS));
        assert_eq!(m.underruns(), 0, "{m:?}");
        assert_eq!(speaker_underruns, 0);
        assert!(m.tick_ns_max < crate::metrics::TICK_BUDGET_NS, "{m:?}");
    }
}
