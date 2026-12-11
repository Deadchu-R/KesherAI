import { test } from "node:test";
import assert from "node:assert/strict";
import { checkKeptSound, checkKeptVideo, dropKept, KEEP_DAYS, KEEP_MAX, keepEdit, mayResend, readKept, type KeepStore } from "./media-edit-keep";

/** A Storage stand-in. */
function memStore(): KeepStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    key: (i) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  };
}

const edit = { v: 1, video: [{ src: 0, from: 0, to: 5 }], lanes: [] };
const DAY = 86_400_000;

test("an edit is kept, read back and dropped", () => {
  const s = memStore();
  keepEdit(s, "p1", { edit, extras: [] }, 1000);
  const back = readKept(s, "p1", (v) => checkKeptVideo(v, 10), 2000);
  assert.deepEqual(back?.edit.video, edit.video);
  dropKept(s, "p1");
  assert.equal(readKept(s, "p1", (v) => checkKeptVideo(v, 10), 2000), undefined);
});

test("an old edit is forgotten, and only the newest few are kept", () => {
  const s = memStore();
  keepEdit(s, "old", { edit, extras: [] }, 0);
  assert.equal(readKept(s, "old", (v) => checkKeptVideo(v, 10), (KEEP_DAYS + 1) * DAY), undefined);
  for (let i = 0; i < KEEP_MAX + 3; i++) keepEdit(s, `f${i}`, { edit, extras: [] }, 1000 + i);
  assert.equal(s.map.size, KEEP_MAX);
  assert.equal(readKept(s, "f0", (v) => checkKeptVideo(v, 10), 5000), undefined);
  assert.ok(readKept(s, `f${KEEP_MAX + 2}`, (v) => checkKeptVideo(v, 10), 5000));
});

test("a stored video edit is refused when invalid, past the file's end, or a song is not a plain finished prep", () => {
  assert.equal(checkKeptVideo({ edit, extras: [] }, 3), undefined);
  assert.equal(checkKeptVideo({ edit: { v: 1, video: [{ src: 1, from: 0, to: 2 }], lanes: [] }, extras: [] }, 10), undefined);
  assert.equal(checkKeptVideo({ edit, extras: [{ id: "../x", state: "done" }] }, 10), undefined);
  assert.equal(checkKeptVideo({ edit, extras: [{ id: "a1", state: "running" }] }, 10), undefined);
  assert.ok(checkKeptVideo({ edit, extras: [{ id: "a1", state: "done", ready: { proxy: true, sprite: true, peaks: true } }] }, 10));
  assert.equal(checkKeptVideo(null, 10), undefined);
});

test("a stored sound edit must be a list that builds a valid edit", () => {
  assert.deepEqual(checkKeptSound([]), []);
  assert.equal(checkKeptSound("cut"), undefined);
  assert.equal(checkKeptSound(new Array(501).fill({})), undefined);
});

test("broken storage never throws", () => {
  const bad: KeepStore = { getItem: () => "{not json", setItem: () => { throw new Error("full"); }, removeItem: () => undefined, key: () => null, length: 0 };
  keepEdit(bad, "p", { edit, extras: [] });
  assert.equal(readKept(bad, "p", (v) => checkKeptVideo(v, 10)), undefined);
  keepEdit(undefined, "p", 1);
});

test("only a request that never reached the PC is sent again, a few times", () => {
  assert.equal(mayResend("offline", 0), true);
  assert.equal(mayResend("offline", 20), false);
  assert.equal(mayResend("timeout", 0), false);
  assert.equal(mayResend(undefined, 0), false);
});
