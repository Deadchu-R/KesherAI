import { test } from "node:test";
import assert from "node:assert/strict";
import { countDownloadStates, filterDownloadGroups, DOWNLOAD_STATES } from "./download-filter.js";
import { categoryHue } from "./category-hue.js";

const g = { running: [1], queued: [2, 3], paused: [4], finished: [5, 6, 7], failed: [] as number[] };

test("download states: waiting counts queued and paused", () => {
  assert.deepEqual(countDownloadStates(g), { running: 1, waiting: 3, finished: 3, failed: 0 });
});

test("download filter: all keeps everything, one state empties the others, input untouched", () => {
  assert.equal(filterDownloadGroups(g, "all"), g);
  const w = filterDownloadGroups(g, "waiting");
  assert.deepEqual(w, { running: [], queued: [2, 3], paused: [4], finished: [], failed: [] });
  assert.deepEqual(filterDownloadGroups(g, "finished").finished, [5, 6, 7]);
  assert.deepEqual(g.running, [1]);
});

test("download states have hues apart from each other", () => {
  const hues = DOWNLOAD_STATES.map((s) => categoryHue(s));
  for (let i = 0; i < hues.length; i++) for (let j = i + 1; j < hues.length; j++) {
    const d = Math.abs(hues[i]! - hues[j]!);
    assert.ok(Math.min(d, 360 - d) >= 25, `${DOWNLOAD_STATES[i]} / ${DOWNLOAD_STATES[j]}`);
  }
});
