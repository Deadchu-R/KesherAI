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
 * A take kept as a track of its own (Reaper's record onto an armed track) instead of mixed into the sound: the mixer's
 * layer, starting where the recording started, numbered after the takes already there.
 *
 * @param layers - The tracks now (not changed).
 * @param id - The new track's id.
 * @param word - The word for a take, as shown ("Take").
 * @param aligned - The take's channels, already lined up ({@link alignTake}).
 * @param at - Where it starts, in samples.
 * @returns The new track.
 */
export function takeTrack(layers, id, word, aligned, at) {
  const taken = layers.map((l) => (l.name?.startsWith(`${word} `) ? Number(l.name.slice(word.length + 1)) || 0 : 0));
  return { id, name: `${word} ${Math.max(0, ...taken) + 1}`, samples: aligned, src: aligned, fx: [], at, muted: false };
}

/**
 * Where a test click lands in a microphone take: the first sample that reaches half of the take's loudest point after
 * `from`. Null when nothing there stands out (the microphone did not hear the speakers).
 *
 * @param take - The take, mono.
 * @param from - Where the listening starts, in samples (the moment the click was sent).
 * @param span - How many samples to listen for.
 * @returns The click's start in samples, or null.
 */
export function findClick(take, from, span) {
  const a = Math.max(0, Math.round(from)), b = Math.min(take.length, a + Math.round(span));
  let peak = 0, sum = 0;
  for (let i = a; i < b; i++) { const v = Math.abs(take[i]); peak = Math.max(peak, v); sum += v; }
  // A click is a short burst: much louder than the average of the stretch, and not just hiss.
  if (peak < 0.02 || peak < (6 * sum) / Math.max(1, b - a)) return null;
  for (let i = a; i < b; i++) if (Math.abs(take[i]) >= peak / 2) return i;
  return null;
}

/**
 * The hand-set delay that lines takes up, from test clicks: the middle of the measured round trips less what the browser
 * reports itself ({@link latencySamples} adds that back). Needs more than half of the clicks heard.
 *
 * @param take - The take, mono.
 * @param sent - When each click was sent, in samples of the take.
 * @param rate - The take's sample rate.
 * @param reported - `baseLatency + outputLatency` in seconds.
 * @returns Whole milliseconds from -200 to 500, or null when too few clicks were heard.
 */
export function measuredExtraMs(take, sent, rate, reported = 0) {
  const late = sent.map((at) => { const hit = findClick(take, at, 0.45 * rate); return hit === null ? null : (hit - at) / rate; }).filter((v) => v !== null).sort((x, y) => x - y);
  if (late.length * 2 <= sent.length) return null;
  const mid = late[Math.floor((late.length - 1) / 2)];
  return Math.max(-200, Math.min(500, Math.round((mid - (Number.isFinite(reported) ? reported : 0)) * 1000)));
}
