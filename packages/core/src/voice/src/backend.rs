//! The traits a platform backend implements, and the simulated room used in tests.
//!
//! A backend owns the sound card. Every 10 ms its audio callback takes one frame from the speaker
//! ring to play and puts one mic frame on the capture ring ([`AudioDevice::tick`]); the engine
//! thread does the rest. The real backends live outside this crate so it stays dependency-free:
//! - `cpal` (WASAPI on Windows, ALSA/Pulse on Linux) with WebRTC AEC3 as the [`crate::echo`]
//!   canceller;
//! - CoreAudio `VoiceProcessingIO` on macOS/iOS, which cancels echo in the OS, paired with
//!   [`crate::echo::HardwareEcho`] ([`AudioDevice::hardware_aec`] returns true).
//!
//! [`FakeRoom`] stands in for both: the mic hears a scripted near-end talker plus the speaker's
//! own output, delayed and attenuated, exactly the echo the canceller has to remove.

use crate::chunk::{Chunk, TICK_SAMPLES, silence};
use crate::ring::{Consumer, Producer};

/// One sound card, driven once per 10 ms tick from its audio callback.
pub trait AudioDevice {
    /// A short name for logs ("cpal-wasapi", "coreaudio-vpio", "fake-room").
    fn name(&self) -> &'static str;
    /// Whether the OS cancels the echo itself (VoiceProcessingIO).
    fn hardware_aec(&self) -> bool;
    /// Play one frame from `speaker` and record one frame into `capture`. Must not block.
    fn tick(&mut self, capture: &mut Producer<'_, Chunk>, speaker: &mut Consumer<'_, Chunk>);
}

/// A simulated room: near-end voice from a script, plus the speaker's echo.
pub struct FakeRoom<F: FnMut(u64) -> Chunk> {
    near_end: F,
    echo_gain: f32,
    /// Speaker samples waiting to reach the mic; `delay` of them are in flight.
    line: Vec<f32>,
    head: usize,
    ticks: u64,
    /// Ticks where the speaker ring was empty (the engine fell behind): the room played silence.
    pub speaker_underruns: u64,
    /// Ticks where the capture ring was full (the engine stopped reading).
    pub capture_overruns: u64,
}

impl<F: FnMut(u64) -> Chunk> FakeRoom<F> {
    /// A room whose speaker reaches the mic `delay` samples later at `echo_gain`, and where
    /// `near_end(tick)` is what the user says on each tick.
    pub fn new(near_end: F, delay: usize, echo_gain: f32) -> FakeRoom<F> {
        FakeRoom {
            near_end,
            echo_gain,
            line: vec![0.0; delay + 1],
            head: 0,
            ticks: 0,
            speaker_underruns: 0,
            capture_overruns: 0,
        }
    }
}

impl<F: FnMut(u64) -> Chunk> AudioDevice for FakeRoom<F> {
    fn name(&self) -> &'static str {
        "fake-room"
    }

    fn hardware_aec(&self) -> bool {
        false
    }

    fn tick(&mut self, capture: &mut Producer<'_, Chunk>, speaker: &mut Consumer<'_, Chunk>) {
        let mut played = silence();
        if !speaker.pop(&mut played) {
            self.speaker_underruns += 1;
        }
        let mut mic = (self.near_end)(self.ticks);
        let len = self.line.len();
        for i in 0..TICK_SAMPLES {
            // The slot at `head` holds the sample played `len - 1` samples ago.
            self.line[self.head] = played[i];
            let echoed = self.line[(self.head + 1) % len];
            self.head = (self.head + 1) % len;
            mic[i] += self.echo_gain * echoed;
        }
        if !capture.push(&mic) {
            self.capture_overruns += 1;
        }
        self.ticks += 1;
    }
}
