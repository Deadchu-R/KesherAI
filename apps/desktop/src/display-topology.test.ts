import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDisplayMap, DisplayTopologyService, type TopologyChannel, type TopologyScreenApi } from "./display-topology.js";
import type { ElectronDisplay } from "./displays.js";

const left: ElectronDisplay = { id: 22, label: "Dell", bounds: { x: -1920, y: 240, width: 1920, height: 1200 }, size: { width: 1920, height: 1200 }, scaleFactor: 1 };
const main: ElectronDisplay = { id: 11, bounds: { x: 0, y: 0, width: 1707, height: 960 }, size: { width: 1707, height: 960 }, scaleFactor: 1.5 };

function fakeScreen(displays: ElectronDisplay[], primary: ElectronDisplay): TopologyScreenApi & { fire(event: string): void } {
  const listeners = new Map<string, Array<() => void>>();
  return {
    getAllDisplays: () => displays,
    getPrimaryDisplay: () => primary,
    on: (event, listener) => void (listeners.get(event) ?? listeners.set(event, []).get(event)!.push(listener)),
    off: (event, listener) => {
      const list = listeners.get(event) ?? [];
      const i = list.indexOf(listener);
      if (i >= 0) list.splice(i, 1);
    },
    fire: (event) => {
      for (const l of listeners.get(event) ?? []) l();
    },
  };
}

function fakeChannel(state = "open"): TopologyChannel & { sent: string[] } {
  const sent: string[] = [];
  return { readyState: state, send: (data) => void sent.push(data), sent };
}

test("buildDisplayMap carries bounds, scaleFactor and primary", () => {
  const map = buildDisplayMap(fakeScreen([main, left], main), "win32", 1000);
  assert.equal(map.type, "display-map");
  assert.equal(map.at, 1000);
  assert.equal(map.displays.length, 2);
  const primary = map.displays.find((d) => d.primary);
  assert.equal(primary?.id, "11");
  assert.deepEqual(primary?.bounds, { x: 0, y: 0, width: 1707, height: 960 });
  assert.equal(primary?.scaleFactor, 1.5);
  const other = map.displays.find((d) => d.id === "22");
  assert.equal(other?.primary, false);
  assert.deepEqual(other?.bounds, { x: -1920, y: 240, width: 1920, height: 1200 });
  assert.match(map.key, /^[0-9a-f]+$/);
});

test("start sends the map to attached channels and each display change re-sends it", () => {
  const screen = fakeScreen([main], main);
  const service = new DisplayTopologyService(screen, "win32");
  const channel = fakeChannel();
  service.attach(channel);
  service.start();
  assert.equal(channel.sent.length, 2); // attach + start
  const first = JSON.parse(channel.sent[0]) as { key: string; displays: unknown[] };
  assert.equal(first.displays.length, 1);
  screen.fire("display-metrics-changed");
  screen.fire("display-added");
  screen.fire("display-removed");
  assert.equal(channel.sent.length, 5);
  // a monitor moved/rescaled: the key changes
  const moved = { ...main, bounds: { x: 0, y: 0, width: 2560, height: 1440 } };
  const screen2 = fakeScreen([moved], moved);
  const service2 = new DisplayTopologyService(screen2, "win32");
  const ch2 = fakeChannel();
  service2.attach(ch2);
  const second = JSON.parse(ch2.sent[0]) as { key: string };
  assert.notEqual(first.key, second.key);
});

test("a channel that is not open is skipped; stop unsubscribes the events", () => {
  const screen = fakeScreen([main], main);
  const service = new DisplayTopologyService(screen, "linux");
  const connecting = fakeChannel("connecting");
  service.attach(connecting);
  service.start();
  assert.equal(connecting.sent.length, 0);
  const open = fakeChannel();
  service.attach(open);
  assert.equal(open.sent.length, 1); // attach sends the current map once open
  service.stop();
  screen.fire("display-added");
  assert.equal(open.sent.length, 1);
  service.detach(open);
});
