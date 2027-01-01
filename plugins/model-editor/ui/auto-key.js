// Per-channel auto-key for the 3D pose timeline, as pure logic (no three.js, no DOM). Where animation.js `autoKey` keys the
// whole pose, this keys only what the user changed: a moved bone gets its position channels keyed and keeps the
// rotation and scale the clip already gives at that time. Keys have the shape of animation.js: { t, p, r, s, e }.
// Library only: nothing calls it yet.

import { CHANNELS, channelValue, roundTime, sampleKeys, setKey } from "./animation.js";

/** Two channel values closer than this count as equal (degrees, units). */
const EPS = 1e-6;

/** Channel names ("px".."sz") whose value differs between poses `a` and `b`. */
export function changedChannels(a, b) {
  return CHANNELS.filter((ch) => Math.abs(channelValue(a, ch) - channelValue(b, ch)) > EPS);
}

/** A copy of pose `base` with the named channels taken from `pose`. */
function withChannels(base, pose, channels) {
  const out = { p: [...base.p], r: [...base.r], s: [...base.s] };
  for (const ch of channels) out[ch[0]][("xyz").indexOf(ch[1])] = channelValue(pose, ch);
  return out;
}

/**
 * The keys after a bone or object transform changed at time `t` with auto-key on. Only the changed channels are written:
 * a key already at `t` is merged (its other channels stay), a new key takes the other channels from what the clip gives at `t`.
 * Nothing changes (the same list comes back) when auto-key is off, or when every changed channel already equals the value
 * the clip gives at `t`.
 * @param {object[]} keys the part's keys (cleaned, sorted)
 * @param {number} t the playhead, seconds
 * @param {{p:number[],r:number[],s:number[]}} pose the transform now (rotation in degrees)
 * @param {{p:number[],r:number[],s:number[]}} [before] the transform before the change; without it every channel is compared with the clip
 * @param {boolean} [enabled] auto-key switch, true by default
 * @returns {{keys:object[], channels:string[]}} the new keys and the channels that were keyed
 */
export function autoKeyChannels(keys, t, pose, before, enabled = true) {
  if (!enabled || !pose) return { keys, channels: [] };
  const time = roundTime(t);
  const curve = keys.length ? sampleKeys(keys, time) : before;
  if (!curve) return { keys, channels: [] };
  const touched = before ? changedChannels(before, pose) : CHANNELS;
  const channels = touched.filter((ch) => Math.abs(channelValue(curve, ch) - channelValue(pose, ch)) > EPS);
  if (!channels.length) return { keys, channels: [] };
  const next = setKey(keys, time, withChannels(curve, pose, channels));
  return next === keys ? { keys, channels: [] } : { keys: next, channels };
}
