//! The duck-then-cancel barge-in state machine (two-stage, backchannel-aware).
//!
//! While the agent speaks, user speech does not cut it off at once: a short "mm-hm" or a cough
//! would stop every sentence. Instead:
//! 1. speech for [`BargeIn::duck_ticks`] (30 ms) ducks the agent's voice to [`DUCK_GAIN`];
//! 2. speech that keeps going to [`BargeIn::cancel_ticks`] (300 ms in all) cancels the turn: the
//!    voice goes silent and [`BargeEvent::Cancel`] tells the caller to stop the TTS and the LLM;
//! 3. speech that stops first was a backchannel: after [`BargeIn::release_ticks`] of quiet the
//!    voice comes back to full ([`BargeEvent::Release`]).

/// The agent's voice level while ducked (about -10 dB).
pub const DUCK_GAIN: f32 = 0.3;

/// Where the machine is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BargeState {
    /// The agent is not speaking; user speech is just a user turn.
    Idle,
    /// The agent is speaking at full level; `heard` ticks of user speech so far.
    Speaking { heard: u32 },
    /// The agent is ducked; `heard` ticks of speech so far, `quiet` ticks of quiet since.
    Ducked { heard: u32, quiet: u32 },
    /// The user took the turn; silent until the agent's stream ends.
    Cancelled,
}

/// What changed this tick, for the caller.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BargeEvent {
    /// The agent's voice was ducked.
    Duck,
    /// It was a backchannel: back to full level.
    Release,
    /// The user barged in: stop the TTS stream and the reply.
    Cancel,
}

/// The barge-in machine. Plain integers; stepped once per tick.
pub struct BargeIn {
    state: BargeState,
    /// Ticks of speech before ducking.
    pub duck_ticks: u32,
    /// Ticks of speech (from the first) before cancelling.
    pub cancel_ticks: u32,
    /// Ticks of quiet in the ducked state before releasing.
    pub release_ticks: u32,
}

impl BargeIn {
    /// 30 ms to duck, 300 ms to cancel, 150 ms of quiet to release.
    pub fn new() -> BargeIn {
        BargeIn { state: BargeState::Idle, duck_ticks: 3, cancel_ticks: 30, release_ticks: 15 }
    }

    /// The current state.
    pub fn state(&self) -> BargeState {
        self.state
    }

    /// The gain to apply to the agent's voice now.
    pub fn gain(&self) -> f32 {
        match self.state {
            BargeState::Idle | BargeState::Speaking { .. } => 1.0,
            BargeState::Ducked { .. } => DUCK_GAIN,
            BargeState::Cancelled => 0.0,
        }
    }

    /// One tick: whether the agent has voice to play, and whether the user is speaking.
    pub fn step(&mut self, agent_speaking: bool, user_speaking: bool) -> Option<BargeEvent> {
        use BargeState::*;
        let (next, event) = match (self.state, agent_speaking) {
            (_, false) => (Idle, None),
            (Idle, true) => (Speaking { heard: u32::from(user_speaking) }, None),
            (Speaking { heard }, true) => {
                let heard = if user_speaking { heard + 1 } else { 0 };
                if heard >= self.duck_ticks {
                    (Ducked { heard, quiet: 0 }, Some(BargeEvent::Duck))
                } else {
                    (Speaking { heard }, None)
                }
            }
            (Ducked { heard, quiet }, true) => {
                if user_speaking {
                    let heard = heard + 1;
                    if heard >= self.cancel_ticks {
                        (Cancelled, Some(BargeEvent::Cancel))
                    } else {
                        (Ducked { heard, quiet: 0 }, None)
                    }
                } else if quiet + 1 >= self.release_ticks {
                    (Speaking { heard: 0 }, Some(BargeEvent::Release))
                } else {
                    (Ducked { heard, quiet: quiet + 1 }, None)
                }
            }
            (Cancelled, true) => (Cancelled, None),
        };
        self.state = next;
        event
    }
}

impl Default for BargeIn {
    fn default() -> Self {
        BargeIn::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_speech_ducks_then_cancels() {
        let mut b = BargeIn::new();
        assert_eq!(b.step(true, false), None);
        assert_eq!(b.step(true, true), None);
        assert_eq!(b.step(true, true), None);
        assert_eq!(b.step(true, true), Some(BargeEvent::Duck));
        assert_eq!(b.gain(), DUCK_GAIN);
        let mut events = vec![];
        for _ in 0..30 {
            if let Some(e) = b.step(true, true) {
                events.push(e);
            }
        }
        assert_eq!(events, vec![BargeEvent::Cancel]);
        assert_eq!(b.gain(), 0.0);
        assert_eq!(b.step(false, false), None);
        assert_eq!(b.state(), BargeState::Idle, "a new reply starts fresh");
    }

    #[test]
    fn a_backchannel_ducks_then_releases() {
        let mut b = BargeIn::new();
        b.step(true, false);
        for _ in 0..5 {
            b.step(true, true); // "mm-hm", 50 ms
        }
        assert_eq!(b.gain(), DUCK_GAIN);
        let mut release = None;
        for _ in 0..15 {
            release = release.or(b.step(true, false));
        }
        assert_eq!(release, Some(BargeEvent::Release));
        assert_eq!(b.gain(), 1.0, "the agent keeps talking");
    }

    #[test]
    fn a_single_click_does_not_duck() {
        let mut b = BargeIn::new();
        b.step(true, false);
        b.step(true, true);
        b.step(true, true);
        b.step(true, false);
        assert_eq!(b.state(), BargeState::Speaking { heard: 0 });
        assert_eq!(b.gain(), 1.0);
    }
}
