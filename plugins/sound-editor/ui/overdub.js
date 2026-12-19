// Record while the sound plays (Audacity's overdub, Reaper's record-arm on a playing project): the microphone take is lined up
// with what was heard and mixed over the sound at the playhead. A take always arrives a little late, by the time the sound took to
// reach the speakers and the voice took to come back from the microphone, so the first part of it is dropped to put it back on the
// beat. Pure logic on plain Float32Arrays (no DOM, no audio), so it is tested without a browser, and the `sound_align` chat tool
// runs the very same code. Loaded the first time it is used.

/** The longest move of a take or a sound, in milliseconds (a larger one is a mistake, not a latency). */
export const MAX_SHIFT_MS = 1000;
/** The longest take (seconds): the memory a phone can spare for one recording. */
export const MAX_TAKE_SECONDS = 600;

/**
 * How many samples a take is late by: the browser's own output delay and base delay, plus a hand-set extra for the microphone's
 * side (a browser cannot tell the input delay), as samples at `rate`.
 *
 * @param baseLatency - `AudioContext.baseLatency` in seconds (missing is 0).
 * @param outputLatency - `AudioContext.outputLatency` in seconds (missing is 0).
 * @param rate - The sample rate the take is in.
 * @param extraMs - The hand-set extra, milliseconds (default 0).
 * @returns A whole number of samples from 0 to {@link MAX_SHIFT_MS} worth.
 */
export function latencySamples(baseLatency, outputLatency, rate, extraMs = 0) {
  const sec = (Number.isFinite(baseLatency) ? baseLatency : 0) + (Number.isFinite(outputLatency) ? outputLatency : 0) + (Number.isFinite(extraMs) ? extraMs : 0) / 1000;
  const n = Math.round(Math.max(0, sec) * (Number(rate) > 0 ? Number(rate) : 0));
  return Math.min(n, Math.round((MAX_SHIFT_MS / 1000) * (Number(rate) > 0 ? Number(rate) : 0)));
}

/**
 * Moves a sound in time without changing what it holds: later (silence in front) or earlier (the start is dropped).
 *
 * @param channels - One Float32Array per channel (not changed).
 * @param samples - How far, a whole number of samples; positive = later, negative = earlier. Moves over {@link MAX_SHIFT_MS} at
 *   `rate` are refused.
 * @param rate - The sample rate (only to check the limit).
 * @returns New channels (later: longer by `samples`; earlier: shorter, nothing left becomes one empty channel each).
 * @throws RangeError when the move is not a finite number or is too big.
 */
export function moveSound(channels, samples, rate) {
  const n = Math.round(Number(samples));
  if (!Number.isFinite(n)) throw new RangeError("The move is not a number.");
  if (Math.abs(n) > Math.round((MAX_SHIFT_MS / 1000) * rate)) throw new RangeError(`The move is over ${MAX_SHIFT_MS} ms.`);
  return channels.map((c) => {
    if (n >= 0) { const o = new Float32Array(c.length + n); o.set(c, n); return o; }
    return c.slice(Math.min(c.length, -n));
  });
}

/**
 * Lines a microphone take up with what was heard: the part that arrived late is dropped from its start.
 *
 * @param take - The take, one Float32Array per channel.
 * @param late - How many samples late it is ({@link latencySamples}).
 * @param rate - The sample rate.
 * @returns The aligned take (a take shorter than the delay comes back empty).
 */
export function alignTake(take, late, rate) {
  return moveSound(take, -Math.max(0, Math.round(late)), rate);
}

/**
 * Where an overdub starts: at the playhead, or at the beginning when the playhead is at the very end (as Play does).
 *
 * @param head - The playhead, in samples.
 * @param length - The sound's length, in samples.
 * @returns The start in samples (0 .. length).
 */
export function overdubStart(head, length) {
  const h = Math.max(0, Math.round(Number(head) || 0)), n = Math.max(0, Math.round(Number(length) || 0));
  return h >= n - 10 ? 0 : h;
}

/**
 * Whether one more block fits in a take (the take is stopped when it does not, so a forgotten recording cannot fill the memory).
 *
 * @param samplesSoFar - Samples recorded so far.
 * @param block - The next block's size.
 * @param rate - The sample rate.
 * @returns True when the block still fits under {@link MAX_TAKE_SECONDS}.
 */
export function takeFits(samplesSoFar, block, rate) {
  return samplesSoFar + block <= MAX_TAKE_SECONDS * rate;
}

/**
 * Where each test click came back in a recording (the "Measure the delay" check: clicks played through the speakers
 * while the microphone listens): for each click, the first sample in the half second after it was played that is
 * clearly louder than the room (at least 40% of that stretch's peak, at least 0.02, and at least 6 times the level of
 * the recording's first 50 ms). Null for a click that was not heard.
 *
 * @param mono - The recording (one channel).
 * @param rate - Its sample rate.
 * @param playedAt - When each click was played, seconds from the recording's start.
 * @returns Seconds from the recording's start per click, or null.
 */
export function findClicks(mono, rate, playedAt) {
  if (!(mono instanceof Float32Array) || !(rate > 0) || !Array.isArray(playedAt)) return [];
  let floor = 0;
  for (let i = 0, e = Math.min(mono.length, Math.round(rate * 0.05)); i < e; i++) floor = Math.max(floor, Math.abs(mono[i]));
  return playedAt.map((t) => {
    const a = Math.max(0, Math.round(t * rate)), b = Math.min(mono.length, a + Math.round(rate * 0.5));
    let peak = 0;
    for (let i = a; i < b; i++) peak = Math.max(peak, Math.abs(mono[i]));
    const th = Math.max(0.4 * peak, 0.02, floor * 6);
    if (peak < th) return null;
    for (let i = a; i < b; i++) if (Math.abs(mono[i]) >= th) return i / rate;
    return null;
  });
}

/**
 * The extra delay to keep for overdubs from a measure: the middle of the clicks' round trips (heard minus played), less
 * what the browser already reports (`baseLatency + outputLatency`, which overdubs always take off), in whole ms within
 * the setting's range (-200 to 500). Null when fewer than two clicks were heard or they disagree by more than 15 ms
 * (a noisy room, or the speakers too quiet).
 *
 * @param played - When each click was played (s).  @param heard - {@link findClicks}' answer.
 * @param baseLatency - `AudioContext.baseLatency` (s).  @param outputLatency - `AudioContext.outputLatency` (s).
 * @returns Milliseconds, or null.
 */
export function measuredExtraMs(played, heard, baseLatency, outputLatency) {
  const trips = heard.map((h, i) => (h === null || !Number.isFinite(played[i]) ? null : (h - played[i]) * 1000)).filter((x) => x !== null).sort((x, y) => x - y);
  if (trips.length < 2 || trips[trips.length - 1] - trips[0] > 15) return null;
  const mid = trips[Math.floor(trips.length / 2)];
  const known = ((Number.isFinite(baseLatency) ? baseLatency : 0) + (Number.isFinite(outputLatency) ? outputLatency : 0)) * 1000;
  return Math.max(-200, Math.min(500, Math.round(mid - known)));
}
