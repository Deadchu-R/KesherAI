import { test } from "node:test";
import assert from "node:assert/strict";
import { BackgroundHost, EMPTY_LIMIT, IDLE_MS, type HostMode, type HostSize, type HostWindow } from "./background-host.js";

/** A fake window: records its size, mode and whether it was destroyed (no Electron). */
class FakeWin implements HostWindow {
  destroyed = false;
  constructor(public size: HostSize, public mode: HostMode) {}
  isDestroyed(): boolean {
    return this.destroyed;
  }
  destroy(): void {
    this.destroyed = true;
  }
  resize(size: HostSize): void {
    this.size = size;
  }
}

function setup(viewing = () => false) {
  let now = 0;
  const made: FakeWin[] = [];
  const logs: string[] = [];
  let closed = 0;
  const host = new BackgroundHost<FakeWin>({
    create: (size, mode) => (made.push(new FakeWin(size, mode)), made[made.length - 1]!),
    viewing,
    log: (l) => logs.push(l),
    closed: () => void closed++,
    now: () => now,
  });
  return { host, made, logs, closedCount: () => closed, tick: (ms: number) => (now += ms) };
}

test("background host: made once when first needed, resized, reused; nothing made before", () => {
  const { host, made, logs } = setup();
  assert.equal(host.current, undefined);
  const w = host.get({ width: 1280, height: 800 });
  assert.equal(host.get({ width: 1280, height: 800 }), w);
  host.get({ width: 1000, height: 700 }, "model");
  assert.equal(made.length, 1);
  assert.deepEqual(w.size, { width: 1000, height: 700 });
  assert.equal(w.mode, "offscreen");
  assert.match(logs[0]!, /background window created \(1280x800, offscreen, for the phone\)/);
  host.dispose();
  assert.equal(w.destroyed, true);
});

test("background host: closes after the idle time with no phone and no model use, never while the phone looks", () => {
  let viewing = true;
  const { host, made, logs, closedCount, tick } = setup(() => viewing);
  host.get({ width: 1280, height: 800 });
  tick(IDLE_MS + 1);
  assert.equal(host.sweep(), false, "the phone looks: stays");
  viewing = false;
  tick(IDLE_MS - 1000);
  host.use(); // the model used the browser
  tick(IDLE_MS - 1000);
  assert.equal(host.sweep(), false, "used recently: stays");
  tick(2000);
  assert.equal(host.sweep(), true);
  assert.equal(made[0]!.destroyed, true);
  assert.equal(host.current, undefined);
  assert.equal(closedCount(), 1);
  assert.match(logs.at(-1)!, /background window closed \(idle 10 min/);
  // Needed again: a new window.
  host.get({ width: 1280, height: 800 });
  assert.equal(made.length, 2);
  host.dispose();
});

test("background host: pictures that stay empty switch the painting way once; a picture keeps the way", () => {
  const { host, made, logs } = setup();
  host.get({ width: 1280, height: 800 });
  for (let i = 1; i < EMPTY_LIMIT; i++) assert.equal(host.noPicture(), false);
  assert.equal(host.noPicture(), true);
  assert.equal(made[0]!.destroyed, true);
  assert.equal(host.mode, "hidden");
  assert.match(logs.at(-1)!, /no picture in offscreen mode, trying hidden/);
  const w2 = host.get({ width: 1280, height: 800 });
  assert.equal(w2.mode, "hidden");
  host.gotPicture();
  assert.match(logs.at(-1)!, /background window paints \(hidden\)/);
  for (let i = 0; i < EMPTY_LIMIT * 2; i++) assert.equal(host.noPicture(), false, "a proven way is kept");
  assert.equal(made.length, 2);
  host.dispose();
});
