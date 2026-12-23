import { test } from "node:test";
import assert from "node:assert/strict";
import { COOLDOWN_MS, MAX_TAKE_SECONDS, micChoices, micConstraints, PluginMic, type MicPhase } from "./plugin-mic.js";

/** A microphone by hand: `push` gives it a block; `closed` says whether it was let go. */
function fake(rate = 10) {
  const mic = { opened: 0, closed: 0, push: (_: number[]) => {}, phases: [] as (MicPhase | null)[], time: 0 };
  const session = new PluginMic(
    async (onBlock) => {
      mic.opened++;
      // A block is delivered when it is full, so its own length of time has passed.
      mic.push = (n) => {
        mic.time += (n.length / rate) * 1000;
        onBlock(Float32Array.from(n));
      };
      return { sampleRate: rate, close: () => void mic.closed++ };
    },
    (p) => mic.phases.push(p),
    () => mic.time,
  );
  return { mic, session };
}

test("without the declaration or a fresh click nothing is shown and nothing opens", async () => {
  const { mic, session } = fake();
  await assert.rejects(session.open(false, true), /microphone/);
  await assert.rejects(session.open(true, false), /click/);
  await session.allow();
  assert.equal(mic.opened, 0);
  assert.deepEqual(mic.phases, []);
});

test("asking only shows the bar; the take is handed over whole, with only what came after record", async () => {
  const { mic, session } = fake();
  const opened = session.open(true, true);
  assert.equal(mic.opened, 0);
  await assert.rejects(session.record(() => {}), /not open/);
  await session.allow();
  assert.deepEqual(await opened, { sampleRate: 10 });
  mic.push([9, 9]); // the count-in: not kept
  let started = false;
  const take = session.record(() => (started = true));
  assert.ok(started);
  mic.push([1, 2]);
  mic.push([3]);
  session.stop();
  assert.deepEqual([...new Float32Array((await take).samples)], [1, 2, 3]);
  assert.equal(mic.closed, 1);
  assert.deepEqual(mic.phases, ["asking", "armed", "recording", null]);
});

test("Discard gives the plugin nothing, and it cannot ask again at once", async () => {
  const { mic, session } = fake();
  const opened = session.open(true, true);
  await session.allow();
  await opened;
  const take = session.record(() => {});
  mic.push([1]);
  session.discard();
  await assert.rejects(take, /cancelled/);
  assert.equal(mic.closed, 1);
  await assert.rejects(session.open(true, true), /cancelled/);
  mic.time += COOLDOWN_MS;
  const again = session.open(true, true);
  session.end();
  await assert.rejects(again);
});

test("one recording at a time; Cancel and the plugin's stop before the take open nothing or close it", async () => {
  const a = fake();
  const b = fake();
  const first = a.session.open(true, true);
  await assert.rejects(b.session.open(true, true), /already/);
  a.session.stop();
  await assert.rejects(first, /cancelled/);
  assert.equal(a.mic.opened, 0);
  const second = b.session.open(true, true);
  await b.session.allow();
  await second;
  b.session.stop();
  assert.equal(b.mic.closed, 1);
});

test("a microphone that opens after the request ended is closed at once", async () => {
  let release = () => {};
  let closed = 0;
  const session = new PluginMic(async () => {
    await new Promise<void>((r) => (release = r));
    return { sampleRate: 10, close: () => void closed++ };
  }, () => {});
  const opened = session.open(true, true);
  const allowing = session.allow();
  session.end();
  release();
  await allowing;
  await assert.rejects(opened);
  assert.equal(closed, 1);
});

test("a take stops at the longest length", async () => {
  const { mic, session } = fake(1);
  const opened = session.open(true, true);
  await session.allow();
  await opened;
  const take = session.record(() => {});
  mic.push(new Array(MAX_TAKE_SECONDS + 5).fill(1));
  assert.equal(new Float32Array((await take).samples).length, MAX_TAKE_SECONDS);
});

test("the first block is cut to what came after record", async () => {
  const blocks: ((b: Float32Array) => void)[] = [];
  let time = 0;
  const session = new PluginMic(async (onBlock) => (blocks.push(onBlock), { sampleRate: 1000, close: () => {} }), () => {}, () => time);
  const opened = session.open(true, true);
  await session.allow();
  await opened;
  const take = session.record(() => {});
  time += 2;
  blocks[0]!(Float32Array.of(9, 9, 1, 2));
  blocks[0]!(Float32Array.of(3));
  session.stop();
  assert.deepEqual([...new Float32Array((await take).samples)], [1, 2, 3]);
});

test("the microphones offered: the system's choice first, ids only when the browser gives them", () => {
  const words = { system: "System", numbered: (n: number) => `Mic ${n}` };
  const devices = [{ kind: "audioinput", deviceId: "default", label: "Default" }, { kind: "audioinput", deviceId: "a", label: "USB" }, { kind: "videoinput", deviceId: "c", label: "Cam" }, { kind: "audioinput", deviceId: "b", label: "" }];
  assert.deepEqual(micChoices(devices, words), [{ id: "", label: "System" }, { id: "a", label: "USB" }, { id: "b", label: "Mic 2" }]);
  assert.equal(micChoices([{ kind: "audioinput", deviceId: "", label: "" }], words).length, 1);
  assert.equal("deviceId" in micConstraints(""), false);
  assert.deepEqual(micConstraints("a").deviceId, { exact: "a" });
});

test("a cancelled request whose microphone never answers does not leave the next Start dead", async () => {
  let time = 1000;
  let opens = 0;
  const session = new PluginMic(
    () => (++opens === 1 ? new Promise(() => {}) : Promise.resolve({ sampleRate: 1000, close: () => {} })),
    () => {},
    () => time,
  );
  const first = session.open(true, true);
  void session.allow();
  session.discard();
  await assert.rejects(first);
  time += COOLDOWN_MS;
  const second = session.open(true, true);
  await session.allow();
  assert.equal(opens, 2, "Start opens the microphone again");
  assert.deepEqual(await second, { sampleRate: 1000 });
  session.end();
});
