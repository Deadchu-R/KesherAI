/** Golden cases for displays.rs (MC3.3): displays.ts and overlay-state.ts. Made-up data only. */
import { displayAt, MONITOR_ID, monitorOfWindow, pictureToDesktop, placeWindow, resolveDefaultMonitor, topologyKey, type DisplayInfo, type Rect } from "../../../packages/core/src/displays.js";
import { OVERLAY_INITIAL, overlayCaption, overlayFromStep, overlayReducer, overlayTick, type OverlayEvent, type OverlayState } from "../../../packages/core/src/overlay-state.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const rect = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const mon = (id: string, input: Rect, primary = false, scaleFactor = 1, bounds = input): DisplayInfo => ({ id, index: 1, label: "made up", bounds, input, scaleFactor, primary });
const lists: DisplayInfo[][] = [
  [],
  [mon("one", rect(0, 0, 1920, 1080), true)],
  [mon("2528732444", rect(-2560, -200, 2560, 1440), false, 1.5, rect(-1706.6666666666667, -133.33333333333334, 1706.6666666666667, 960)), mon("main", rect(0, 0, 1920, 1080), true, 1.25, rect(0, 0, 1536, 864)), mon("מסך", rect(1920, 0.5, 1080, 1920), false, 1e-7, rect(1e21, -0, 0.1 + 0.2, 1))],
  [mon("a", rect(0, 0, 100, 100)), mon("b", rect(200, 0, 100, 100))],
];
for (const list of lists) add("key", list, topologyKey(list));

const rects = [rect(0, 0, 1920, 1080), rect(-2560, -200, 2560, 1440), rect(5, 5, 0, 1), rect(0.5, -0.5, 3, 3)];
for (const r of rects)
  for (const [picW, picH] of [[960, 540], [0, -1], [7, 3]] as const)
    for (const [x, y] of [[0, 0], [-5, 9999], [picW, picH], [480, 270], [1, 1], [3.5, 1.5]] as const) add("point", { r, picW, picH, x, y }, pictureToDesktop(r, picW, picH, x, y));

const wins = [rect(10, 10, 50, 50), rect(-100, 0, 90, 90), rect(90, 0, 100, 100), rect(150, 0, 100, 100), rect(100, 0, 100, 100), rect(1900, 1000, 400, 300), rect(-3000, -500, 9000, 3000), rect(-1.5, -1.5, 2, 2), rect(5000, 5000, 1, 1), rect(75, 20, 151, 11)];
for (const [i, list] of lists.entries()) {
  for (const win of wins) add("window", { list: i, win }, monitorOfWindow(list, win)?.id);
  for (const [x, y] of [[0, 0], [99, 99], [100, 0], [-1, 0], [-2560, -200], [1920, 0], [1920, 0.5]] as const) add("at", { list: i, x, y }, displayAt(list, x, y)?.id);
  for (const setting of [undefined, "", "all", "primary", "main", "b", "gone", "מסך"]) add("default", { list: i, ...(setting === undefined ? {} : { setting }) }, resolveDefaultMonitor(list, setting));
}
for (const win of wins) for (const target of rects) for (const maximized of [false, true]) add("place", { win, target, maximized }, placeWindow(win, target, maximized));
for (const id of ["", "a", "A.b-c_9", "a b", "x".repeat(40), "x".repeat(41), "מסך", "a\n"]) add("id", id, MONITOR_ID.test(id));

const long = "press Button 'Library' ".repeat(4);
const events: OverlayEvent[] = [
  { type: "takeover_on" }, { type: "step_start", caption: "open" }, { type: "cursor_move", x: 100, y: -50 }, { type: "bubble_show", text: "Open?", x: 1, y: 2 }, { type: "step_start", caption: long },
  { type: "cursor_move", x: 300.5, y: 70 }, { type: "bubble_show", text: "שלום", x: -1, y: 0 }, { type: "bubble_hide" }, { type: "takeover_off" }, { type: "takeover_on" }, { type: "step_end" },
  { type: "cursor_move", x: 3, y: 4 }, { type: "hide" }, { type: "step_end" }, { type: "bubble_show", text: "?", x: 0, y: 0 },
];
let state: OverlayState = OVERLAY_INITIAL;
const trail: unknown[] = [];
for (const event of events) {
  state = overlayReducer(state, event);
  trail.push([state, overlayCaption(state)]);
  if (event.type === "cursor_move") {
    const ticks = [-10, 150, 300, 0, 16, 16, 16];
    let moving = state;
    for (const dt of ticks) trail.push([(moving = overlayTick(moving, dt))]);
  }
}
add("overlay", events, trail);
let near: OverlayState = { ...overlayFromStep("x", 10, 10), targetCursor: { x: 90, y: 10.5 } };
add("near", null, Array.from({ length: 40 }, () => (near = overlayTick(near, 16))));
for (const caption of ["", "a".repeat(60), "a".repeat(61), "ש".repeat(70), `${"a".repeat(57)}😀bc`])
  for (const [x, y] of [[undefined, undefined], [1, undefined], [undefined, 2], [0, 0]]) {
    const s = overlayFromStep(caption, x, y);
    add("step", { caption, ...(x === undefined ? {} : { x }), ...(y === undefined ? {} : { y }) }, [s, overlayCaption(s), overlayTick(s, 16)]);
  }
writeGolden("displays", cases);
