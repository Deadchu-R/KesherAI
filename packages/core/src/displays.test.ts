import assert from "node:assert/strict";
import { test } from "node:test";
import { displayAt, resolveDefaultMonitor, monitorOfWindow, pictureToDesktop, placeWindow, topologyKey, type DisplayInfo } from "./displays.js";

test("pictureToDesktop: a share of the picture to the monitor, kept inside it", () => {
  const left = { x: -1920, y: 240, width: 1920, height: 1200 };
  assert.deepEqual(pictureToDesktop(left, 960, 600, 0, 0), [-1920, 240]);
  assert.deepEqual(pictureToDesktop(left, 960, 600, 480, 300), [-960, 840]);
  assert.deepEqual(pictureToDesktop(left, 960, 600, 960, 600), [-1, 1439]);
  assert.deepEqual(pictureToDesktop(left, 960, 600, -50, 5000), [-1920, 1439]);
  assert.deepEqual(pictureToDesktop(left, 0, 0, 10, 10), [-1920, 240], "no picture size: the corner, never NaN");
});

test("topologyKey: the same for the same monitors, new when one changes", () => {
  const d: DisplayInfo = { id: "1", index: 1, label: "a", bounds: { x: 0, y: 0, width: 100, height: 50 }, input: { x: 0, y: 0, width: 150, height: 75 }, scaleFactor: 1.5, primary: true };
  assert.equal(topologyKey([d]), topologyKey([{ ...d }]));
  assert.notEqual(topologyKey([d]), topologyKey([{ ...d, scaleFactor: 1 }]));
  assert.notEqual(topologyKey([d]), topologyKey([]));
});

const two: DisplayInfo[] = [
  { id: "2", index: 1, label: "left", bounds: { x: -1920, y: 240, width: 1920, height: 1200 }, input: { x: -1920, y: 240, width: 1920, height: 1200 }, scaleFactor: 1, primary: false },
  { id: "1", index: 2, label: "main", bounds: { x: 0, y: 0, width: 1707, height: 960 }, input: { x: 0, y: 0, width: 2560, height: 1440 }, scaleFactor: 1.5, primary: true },
];

test("displayAt: the monitor under a point (negative offsets, edges, between monitors)", () => {
  assert.equal(displayAt(two, -1, 500)?.id, "2");
  assert.equal(displayAt(two, 0, 500)?.id, "1");
  assert.equal(displayAt(two, 2559, 1439)?.id, "1");
  assert.equal(displayAt(two, 2560, 10), undefined, "past the right edge");
  assert.equal(displayAt(two, -100, 100), undefined, "above the left monitor, which starts lower");
});

test("monitorOfWindow: under the window's middle, else the biggest overlap, else none", () => {
  assert.equal(monitorOfWindow(two, { x: -1500, y: 400, width: 800, height: 600 })?.id, "2");
  assert.equal(monitorOfWindow(two, { x: 100, y: 100, width: 800, height: 600 })?.id, "1");
  assert.equal(monitorOfWindow(two, { x: -1000, y: 400, width: 1500, height: 600 })?.id, "2", "middle on the left one");
  assert.equal(monitorOfWindow(two, { x: -2500, y: 300, width: 800, height: 100 })?.id, "2", "middle off every monitor: the one it overlaps");
  assert.equal(monitorOfWindow(two, { x: 5000, y: 5000, width: 100, height: 100 }), undefined);
  assert.equal(monitorOfWindow([], { x: 0, y: 0, width: 10, height: 10 }), undefined);
});

test("placeWindow: centred on the monitor, never bigger than it, left alone when already there", () => {
  const main = two[1]!.input;
  assert.deepEqual(placeWindow({ x: -1500, y: 400, width: 800, height: 600 }, main), { x: 880, y: 420, width: 800, height: 600 });
  assert.deepEqual(placeWindow({ x: -3000, y: 0, width: 4000, height: 3000 }, main), { x: 0, y: 0, width: 2560, height: 1440 }, "too big: shrunk to the monitor");
  assert.equal(placeWindow({ x: 100, y: 100, width: 800, height: 600 }, main), undefined, "already on it");
  assert.equal(placeWindow({ x: -300, y: 100, width: 800, height: 600 }, main), undefined, "its middle is on it: leave it");
  assert.deepEqual(placeWindow({ x: -1920, y: 240, width: 1920, height: 1200 }, main, true), { ...main }, "maximized: the whole monitor");
});

test("resolveDefaultMonitor: the saved monitor, else the main one; a gone monitor falls back", () => {
  const mk = (id: string, primary: boolean): DisplayInfo => ({ id, index: 1, label: "", bounds: { x: 0, y: 0, width: 1, height: 1 }, input: { x: 0, y: 0, width: 1, height: 1 }, scaleFactor: 1, primary });
  const list = [mk("7", false), mk("9", true)];
  assert.equal(resolveDefaultMonitor(list, "primary"), "9");
  assert.equal(resolveDefaultMonitor(list, undefined), "9");
  assert.equal(resolveDefaultMonitor(list, "7"), "7");
  assert.equal(resolveDefaultMonitor(list, "gone"), "9");
  assert.equal(resolveDefaultMonitor(list, "all"), "all");
  assert.equal(resolveDefaultMonitor([mk("7", false)], "primary"), "7");
  assert.equal(resolveDefaultMonitor([], "primary"), "");
});
