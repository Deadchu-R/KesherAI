//! Frame timing and bandwidth over a sliding window: what decides whether the native path ships
//! (docs/REMOTE_CAPTURE.md, "What is measured"). The same numbers come from the JPEG path's meter in the core
//! (packages/core/src/capture-meter.ts), so the two can be compared on the same PC.

use std::collections::VecDeque;

/// One frame: when it was sent (ms), how long capture + encode took (ms), its size (bytes).
#[derive(Clone, Copy, Debug)]
struct Frame {
    at: f64,
    ms: f64,
    bytes: usize,
}

/// A window of the last `window_ms` of frames.
#[derive(Debug)]
pub struct Meter {
    window_ms: f64,
    frames: VecDeque<Frame>,
}

/// A summary of the window.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Summary {
    pub fps: f64,
    pub p50_ms: f64,
    pub p95_ms: f64,
    pub kbps: f64,
}

impl Meter {
    /// A meter over the last `window_ms` milliseconds.
    pub fn new(window_ms: f64) -> Self {
        Meter { window_ms, frames: VecDeque::new() }
    }

    /// Records one frame sent at `at` (ms, any clock that only goes forward).
    pub fn record(&mut self, at: f64, ms: f64, bytes: usize) {
        self.frames.push_back(Frame { at, ms, bytes });
        while self.frames.front().is_some_and(|f| at - f.at > self.window_ms) {
            self.frames.pop_front();
        }
    }

    /// The window's frames per second, median and 95th-percentile frame time, and bandwidth.
    pub fn summary(&self) -> Summary {
        let n = self.frames.len();
        if n == 0 {
            return Summary { fps: 0.0, p50_ms: 0.0, p95_ms: 0.0, kbps: 0.0 };
        }
        let mut ms: Vec<f64> = self.frames.iter().map(|f| f.ms).collect();
        ms.sort_by(|a, b| a.total_cmp(b));
        let pick = |q: f64| ms[((q * (n - 1) as f64).round() as usize).min(n - 1)];
        let span = (self.frames.back().unwrap().at - self.frames.front().unwrap().at).max(1.0);
        if n == 1 {
            return Summary { fps: 0.0, p50_ms: pick(0.5), p95_ms: pick(0.95), kbps: 0.0 };
        }
        // Rates over the span between the first and last frame: the first frame's bytes were sent before it.
        let bytes: usize = self.frames.iter().skip(1).map(|f| f.bytes).sum();
        Summary { fps: (n - 1) as f64 * 1000.0 / span, p50_ms: pick(0.5), p95_ms: pick(0.95), kbps: bytes as f64 * 8.0 / span }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_and_percentiles() {
        let mut m = Meter::new(1000.0);
        for i in 0..=30 {
            m.record(i as f64 * 33.3, if i == 30 { 40.0 } else { 8.0 }, 10_000);
        }
        let s = m.summary();
        assert!((s.fps - 30.0).abs() < 0.5, "{s:?}");
        assert_eq!(s.p50_ms, 8.0);
        assert_eq!(s.p95_ms, 8.0, "one slow frame of 31 is not the 95th percentile");
        assert!((s.kbps - 2402.0).abs() < 5.0, "{s:?}");
        m.record(5000.0, 9.0, 1);
        assert_eq!(m.summary().fps, 0.0, "old frames left the window");
    }

    #[test]
    fn empty() {
        assert_eq!(Meter::new(1000.0).summary().kbps, 0.0);
    }
}
