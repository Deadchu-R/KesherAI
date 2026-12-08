// Spectrum view for the sound editor: how loud each pitch is in the selection (or the stretch at the playhead), as
// bars on a log-frequency axis in dB. Pure maths (no DOM) so it is tested in node; editor.js only draws the result.
//
// spectrum(samples, a, b, rate, bars) -> { db: Float32Array(bars), freqs: Float32Array(bars) } (dB below full scale)

/** In-place radix-2 FFT on separate real and imaginary arrays (length a power of two). */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, step = (-2 * Math.PI) / size;
    for (let i = 0; i < n; i += size) for (let k = 0; k < half; k++) {
      const c = Math.cos(step * k), s = Math.sin(step * k), p = i + k, q = p + half;
      const tr = re[q] * c - im[q] * s, ti = re[q] * s + im[q] * c;
      re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti;
    }
  }
}

/**
 * Averages the Hann-windowed FFT frames of the stretch [a, b) and keeps each bar's loudest bin, in log-spaced bars from 40 Hz to just under Nyquist.
 *
 * @param samples - One channel (Float32Array).
 * @param a - First sample.
 * @param b - End sample (not included).
 * @param rate - Samples per second.
 * @param bars - Number of bars (default 48, 4 to 256).
 * @param size - FFT size, a power of two (default 2048).
 * @returns Per-bar level in dB (0 = full scale sine, floor -100) and the bar's centre frequency; null when empty.
 */
export function spectrum(samples, a, b, rate, bars = 48, size = 2048) {
  a = Math.max(0, Math.floor(a)); b = Math.min(samples.length, Math.floor(b));
  bars = Math.max(4, Math.min(256, Math.floor(bars)));
  if (!(b > a) || !(rate > 0) || (size & (size - 1)) || size < 64) return null;
  const hop = size >> 1, bins = size >> 1, power = new Float64Array(bins);
  const re = new Float64Array(size), im = new Float64Array(size);
  let frames = 0;
  // At least one frame, even for a stretch shorter than the window (the rest is zeros).
  for (let at = a; at === a || at + size <= b; at += hop) {
    for (let i = 0; i < size; i++) re[i] = at + i < b ? samples[at + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size)) : 0;
    im.fill(0); fft(re, im);
    for (let k = 0; k < bins; k++) power[k] += re[k] * re[k] + im[k] * im[k];
    frames++;
  }
  const lo = 40, hi = Math.min(rate / 2, 20000), db = new Float32Array(bars), freqs = new Float32Array(bars);
  const hz = (k) => (k * rate) / size;
  for (let i = 0; i < bars; i++) {
    const f0 = lo * Math.pow(hi / lo, i / bars), f1 = lo * Math.pow(hi / lo, (i + 1) / bars);
    freqs[i] = Math.sqrt(f0 * f1);
    let peak = 0, cnt = 0;
    for (let k = 1; k < bins; k++) if (hz(k) >= f0 && hz(k) < f1) { peak = Math.max(peak, power[k]); cnt++; }
    if (!cnt) { const k = Math.min(bins - 1, Math.max(1, Math.round(freqs[i] / hz(1)))); peak = power[k]; }
    // A full-scale sine under a Hann window peaks at amplitude size/4 in its bin, so power (size/4)^2 maps to 0 dB.
    const level = peak / frames / ((size / 4) * (size / 4));
    db[i] = Math.max(-100, 10 * Math.log10(level + 1e-12));
  }
  return { db, freqs };
}

/**
 * Smooths a live spectrum between frames like a meter: a bar jumps up at once and falls back slowly, so the picture
 * does not flicker while the sound plays.
 *
 * @param prev - The dB bars drawn last (null or another length restarts from the new frame).
 * @param next - The dB bars of this frame.
 * @param fall - Most dB a bar may drop in one frame (default 4).
 * @returns The bars to draw (a new Float32Array).
 */
export function smoothBars(prev, next, fall = 4) {
  const out = new Float32Array(next.length);
  for (let i = 0; i < next.length; i++) out[i] = prev && prev.length === next.length ? Math.max(next[i], prev[i] - Math.max(0, fall)) : next[i];
  return out;
}

/**
 * The spectrum of the short stretch that is sounding right now (one window ending at the playhead), for the live view.
 *
 * @param samples - One channel of what is playing.
 * @param head - Playhead sample.
 * @param rate - Samples per second.
 * @param bars - Number of bars.
 * @param size - Window size, a power of two (default 2048).
 * @returns Same as spectrum(), or null when there is nothing there.
 */
export function frameSpectrum(samples, head, rate, bars = 48, size = 2048) {
  const end = Math.min(samples.length, Math.max(0, Math.floor(head)));
  return spectrum(samples, Math.max(0, end - size), end, rate, bars, size);
}
