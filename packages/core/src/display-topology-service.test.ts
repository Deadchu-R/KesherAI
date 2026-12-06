import assert from "node:assert/strict";
import { test } from "node:test";
import { DisplayTopologyService, type DisplayChangeEvent, type DisplayTopologyDisplay, type DisplayTopologyScreen } from "./display-topology-service.js";
import type { DisplayInfo } from "./displays.js";

const left: DisplayTopologyDisplay = { id: 22, label: "Dell <U2415>", bounds: { x: -1920, y: 240, width: 1920, height: 1200 }, size: { width: 1920, height: 1200 }, scaleFactor: 1 };
const main: DisplayTopologyDisplay = { id: 11, label: "", bounds: { x: 0, y: 0, width: 1707, height: 960 }, size: { width: 1707, height: 960 }, scaleFactor: 1.5 };

/** A screen whose monitor list the test changes and whose events the test fires. */
function fakeScreen(start: DisplayTopologyDisplay[]) {
  const list = [...start];
  const listeners = new Map<string, Set<() => void>>();
  const screen: DisplayTopologyScreen = {
    getAllDisplays: () => [...list],
    getPrimaryDisplay: () => start[0]!,
    on: (event: DisplayChangeEvent, fn: () => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
      return screen;
    },
    off: (event: DisplayChangeEvent, fn: () => void) => {
      listeners.get(event)?.delete(fn);
      return screen;
    },
  };
  return {
    screen,
    list,
    fire: (event: DisplayChangeEvent) => {
      for (const fn of [...(listeners.get(event) ?? [])]) fn();
    },
    listening: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
  };
}

/** A channel that records what it was sent. */
function fakeChannel(readyState = "open") {
  return { readyState, sent: [] as string[], send(data: string) { this.sent.push(data); } };
}

const maps = (ch: { sent: string[] }): Record<string, unknown>[] => ch.sent.map((s) => JSON.parse(s) as Record<string, unknown>);

test("start: the first map goes over the channel with bounds, DPI scale and the primary monitor", () => {
  const { screen } = fakeScreen([main, left]);
  const svc = new DisplayTopologyService(screen, "linux");
  const ch = fakeChannel();
  svc.start();
  svc.attach(ch);

  assert.equal(ch.sent.length, 1, "one message on start, no repeat on the second start");
  svc.start();
  assert.equal(ch.sent.length, 1);
  const map = maps(ch)[0]!;
  assert.equal(map.type, "display-map");
  assert.equal(map.primary, "11");
  assert.equal(typeof map.key, "string");
  assert.deepEqual(
    (map.displays as DisplayInfo[]).map((d) => [d.id, d.bounds, d.scaleFactor, d.primary]),
    [
      ["22", { x: -1920, y: 240, width: 1920, height: 1200 }, 1, false],
      ["11", { x: 0, y: 0, width: 1707, height: 960 }, 1.5, true],
    ],
  );
  assert.deepEqual(svc.snapshot().displays.map((d) => d.index), [1, 2], "numbered left to right");
  svc.stop();
});

test("a screen event sends the map again only when the monitors really changed", () => {
  const { screen, fire } = fakeScreen([main, left]);
  const svc = new DisplayTopologyService(screen, "linux");
  const ch = fakeChannel();
  svc.start();
  svc.attach(ch);
  const first = maps(ch)[0]!;

  fire("display-metrics-changed");
  assert.equal(ch.sent.length, 1, "the same numbers again: nothing to tell the phone");

  left.bounds = { x: -2560, y: 0, width: 2560, height: 1440 };
  fire("display-metrics-changed");
  assert.equal(ch.sent.length, 2, "a moved monitor is a change");
  const second = maps(ch)[1]!;
  assert.notEqual(second.key, first.key, "the key changes when the topology changes");
  assert.deepEqual((second.displays as DisplayInfo[])[0]!.bounds, { x: -2560, y: 0, width: 2560, height: 1440 });

  fire("display-removed");
  assert.equal(ch.sent.length, 2, "an event with no list change sends nothing");
  svc.stop();
});

test("a monitor plugged in and unplugged changes the map over the channel", () => {
  const { screen, list, fire } = fakeScreen([main]);
  const svc = new DisplayTopologyService(screen, "linux");
  const ch = fakeChannel();
  svc.start();
  svc.attach(ch);

  list.push(left);
  fire("display-added");
  assert.equal(maps(ch).at(-1)!.displays.length, 2, "the second monitor appears");
  assert.equal(maps(ch).at(-1)!.primary, "11");

  list.pop();
  fire("display-removed");
  const last = maps(ch).at(-1)!;
  assert.equal(last.displays.length, 1, "unplugged: only the main one left");
  assert.equal(last.key, maps(ch)[0]!.key, "and the map is back to the one it started with");
  svc.stop();
});

test("channels: a late one gets the map, a closed one is dropped, stop() stops the updates", () => {
  const { screen, list, fire, listening } = fakeScreen([main, left]);
  const svc = new DisplayTopologyService(screen, "linux");
  svc.start();
  const late = fakeChannel();
  svc.attach(late);
  assert.equal(late.sent.length, 1, "a channel attached after start gets the current map");

  const closed = fakeChannel("closed");
  svc.attach(closed);
  assert.equal(closed.sent.length, 0, "a closed channel is sent nothing");

  const connecting = fakeChannel("connecting");
  svc.attach(connecting);
  assert.equal(connecting.sent.length, 0, "a channel still connecting waits for publish()");
  connecting.readyState = "open";
  svc.publish();
  assert.equal(connecting.sent.length, 1, "publish when it is open gets the map there");

  svc.stop();
  assert.equal(listening(), 0, "every screen listener is removed");
  list.pop();
  fire("display-removed");
  assert.equal(late.sent.length, 2, "after stop no screen event sends anything");

  svc.start();
  assert.equal(late.sent.length, 3, "start again publishes the current map");
  list.push(left);
  fire("display-added");
  assert.equal(late.sent.length, 4, "start again: live updates are back");
  svc.detach(late);
  list.pop();
  fire("display-removed");
  assert.equal(late.sent.length, 4, "a detached channel is not written to");
  svc.stop();
});
