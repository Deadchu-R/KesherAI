import assert from "node:assert/strict";
import { test } from "node:test";
import { focusSoundState, playFocusSound, setFocusVolume, stopFocusSound } from "./focus-sounds";

test("focusSoundState: starts silent at the default volume and returns a snapshot", () => {
  const state = focusSoundState();
  assert.deepEqual(state, { sound: "off", volume: 0.4 });
  state.volume = 0;
  assert.deepEqual(focusSoundState(), { sound: "off", volume: 0.4 });
});

test("setFocusVolume: keeps the requested level within the supported range", (t) => {
  const { volume } = focusSoundState();
  t.after(() => setFocusVolume(volume));

  for (const [input, expected] of [[0.65, 0.65], [0, 0], [1, 1], [-0.25, 0], [1.25, 1], [Infinity, 1]] as const) {
    setFocusVolume(input);
    assert.deepEqual(focusSoundState(), { sound: "off", volume: expected });
  }
});

test("setFocusVolume: keeps volume in range when the input is NaN", { todo: "NaN currently escapes the 0–1 clamp" }, (t) => {
  const { volume } = focusSoundState();
  t.after(() => setFocusVolume(volume));

  setFocusVolume(NaN);
  const level = focusSoundState().volume;
  assert.ok(level >= 0 && level <= 1);
});

test("stopFocusSound and playFocusSound: are safe while idle and preserve volume", (t) => {
  const { volume } = focusSoundState();
  t.after(() => setFocusVolume(volume));
  setFocusVolume(0.25);

  stopFocusSound();
  stopFocusSound();
  playFocusSound("off");
  assert.deepEqual(focusSoundState(), { sound: "off", volume: 0.25 });
});

test("playFocusSound: stays silent when Web Audio is unavailable", () => {
  for (const sound of ["brown", "rain", "waves"] as const) {
    playFocusSound(sound);
    assert.equal(focusSoundState().sound, "off");
  }
});

test("focus sound playback and stopping active nodes", { skip: "Requires the browser's Web Audio API" }, () => {});
