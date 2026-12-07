import { test } from "node:test";
import assert from "node:assert/strict";
import { flowRunKind, LocalRuns } from "./local-runs.js";

test("LocalRuns: a run is active while it runs, also when it fails", async () => {
  const runs = new LocalRuns(() => 5);
  let seen: ReturnType<LocalRuns["active"]> = [];
  await runs.track("music", "music-ace-step-15", async () => void (seen = runs.active()));
  assert.deepEqual(seen, [{ kind: "music", source: "music-ace-step-15", since: 5 }]);
  assert.deepEqual(runs.active(), []);
  await assert.rejects(runs.track("video", "comfyui", async () => {
    assert.equal(runs.active().length, 1);
    throw new Error("stopped");
  }));
  assert.deepEqual(runs.active(), []);
});

test("flowRunKind: music and sound, video, 3D, else a picture", () => {
  assert.equal(flowRunKind("music-ace-step-15-xl"), "music");
  assert.equal(flowRunKind("sfx-stable-audio-3-small"), "music");
  assert.equal(flowRunKind("video-wan22-ti2v"), "video");
  assert.equal(flowRunKind("3d-trellis2"), "3d");
  assert.equal(flowRunKind("styled-frame"), "image");
  assert.equal(flowRunKind(undefined), "image");
});
