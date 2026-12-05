//! The adaptive bitrate, the same rule as the FFmpeg path's `stepBitrate` (packages/core/src/remote-video.ts), so both
//! paths behave alike on the phone: down at once when the link got slow, up one step only after three good samples.
//! The native path also steps down when the phone reports dropped frames (it fell behind decoding).

/// The bitrate steps in kbit/s (same as `BITRATE_STEPS`).
pub const STEPS: [u32; 4] = [800, 1500, 3000, 6000];

/// Round-trip time (ms) below which each step is allowed (same as `RTT_FOR`).
const RTT_FOR: [f64; 4] = [f64::INFINITY, 260.0, 140.0, 70.0];

/// The controller's memory.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rate {
    /// Index into [`STEPS`].
    pub level: usize,
    /// Samples in a row that allowed a higher step.
    pub up: u8,
}

impl Default for Rate {
    fn default() -> Self {
        Rate { level: 2, up: 0 }
    }
}

impl Rate {
    /// The bitrate now, in kbit/s.
    pub fn kbps(&self) -> u32 {
        STEPS[self.level.min(STEPS.len() - 1)]
    }

    /// The next state from a round-trip sample and the frames the phone dropped since the last sample.
    pub fn step(self, rtt_ms: f64, dropped: u32) -> Rate {
        let mut allowed = RTT_FOR.iter().enumerate().filter(|(_, &limit)| rtt_ms < limit).map(|(i, _)| i).max().unwrap_or(0);
        if dropped > 0 {
            allowed = allowed.min(self.level.saturating_sub(1));
        }
        if allowed < self.level {
            return Rate { level: allowed, up: 0 };
        }
        if allowed > self.level {
            return if self.up + 1 >= 3 { Rate { level: self.level + 1, up: 0 } } else { Rate { level: self.level, up: self.up + 1 } };
        }
        Rate { level: self.level, up: 0 }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_rule_as_the_ffmpeg_path() {
        let r = Rate::default();
        assert_eq!(r.kbps(), 3000);
        assert_eq!(r.step(300.0, 0), Rate { level: 0, up: 0 }, "slow link: down at once");
        let mut r = Rate { level: 0, up: 0 };
        r = r.step(50.0, 0);
        r = r.step(50.0, 0);
        assert_eq!(r.level, 0, "two good samples are not enough");
        r = r.step(50.0, 0);
        assert_eq!(r, Rate { level: 1, up: 0 });
    }

    #[test]
    fn dropped_frames_step_down() {
        assert_eq!(Rate { level: 3, up: 0 }.step(20.0, 4), Rate { level: 2, up: 0 });
        assert_eq!(Rate { level: 0, up: 0 }.step(20.0, 4), Rate { level: 0, up: 0 });
    }
}
