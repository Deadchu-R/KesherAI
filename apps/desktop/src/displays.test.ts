import assert from "node:assert/strict";
import { test } from "node:test";
import { displaySource, inputRect, listDisplays, matchSources, type ElectronDisplay, type ScreenApi } from "./displays.js";

const left: ElectronDisplay = { id: 22, label: "Dell <U2415>", bounds: { x: -1920, y: 240, width: 1920, height: 1200 }, size: { width: 1920, height: 1200 }, scaleFactor: 1 };
const main: ElectronDisplay = { id: 11, label: "", bounds: { x: 0, y: 0, width: 1707, height: 960 }, size: { width: 1707, height: 960 }, scaleFactor: 1.5 };
const screen: ScreenApi = { getAllDisplays: () => [main, left], getPrimaryDisplay: () => main };

test("listDisplays: numbered left to right, primary marked, names cleaned, input in the input code's units", () => {
  const list = listDisplays(screen, "linux");
  assert.deepEqual(list.map((d) => [d.id, d.index, d.primary]), [["22", 1, false], ["11", 2, true]]);
  assert.equal(list[0]!.label, "Dell U2415");
  assert.equal(list[1]!.label, "2561×1440", "no name: its physical size");
  assert.deepEqual(list[1]!.input, { x: 0, y: 0, width: 2561, height: 1440 });
});

test("inputRect: points on macOS, Windows' own converter, else DIP × scale", () => {
  const b = { x: -100, y: 0, width: 200, height: 100 };
  assert.deepEqual(inputRect("darwin", b, 2), b);
  assert.deepEqual(inputRect("win32", b, 2, () => ({ x: -150, y: 0, width: 400, height: 200 })), { x: -150, y: 0, width: 400, height: 200 });
  assert.deepEqual(inputRect("win32", b, 2, () => { throw new Error("x"); }), { x: -200, y: 0, width: 400, height: 200 });
  assert.deepEqual(inputRect("linux", b, 0), b);
});

test("matchSources: by display id, or by order when the system gives none", () => {
  assert.deepEqual([...matchSources([{ display_id: "22" }, { display_id: "11" }], [main, left]).keys()], ["22", "11"]);
  assert.deepEqual([...matchSources([{ display_id: "" }, { display_id: "" }], [main, left]).keys()], ["11", "22"]);
});

test("displaySource.capture: only the chosen monitor, never wider than it", async () => {
  let asked: { width: number; height: number } | undefined;
  const img = (w: number, h: number) => ({ isEmpty: () => false, getSize: () => ({ width: w, height: h }), toJPEG: () => Buffer.from("j") });
  const src = displaySource(screen, async (o) => {
    asked = o.thumbnailSize;
    return [{ display_id: "11", thumbnail: img(1280, 720) }, { display_id: "22", thumbnail: img(1280, 800) }];
  }, "win32");
  const shots = await src.capture(4000, ["22"]);
  assert.deepEqual(shots.map((s) => [s.id, s.type, s.width]), [["22", "image/jpeg", 1280]]);
  assert.equal(asked!.width, 1920);
  assert.deepEqual(await src.capture(800, ["nope"]), []);
});

test("displaySource: a black monitor is marked dark, each picture reports the viewer", async () => {
  let views = 0;
  const img = (v: number) => ({
    isEmpty: () => false,
    getSize: () => ({ width: 1280, height: 720 }),
    toJPEG: () => Buffer.from("j"),
    resize: () => ({ getSize: () => ({ width: 32, height: 18 }), toBitmap: () => Buffer.alloc(32 * 18 * 4, v) }),
  });
  const src = displaySource(screen, async () => [{ display_id: "11", thumbnail: img(0) }, { display_id: "22", thumbnail: img(90) }], "win32", () => void views++);
  const shots = await src.capture(800);
  assert.deepEqual(shots.map((s) => [s.id, !!s.dark]), [["11", true], ["22", false]]);
  src.viewing?.();
  assert.equal(views, 1);
});
