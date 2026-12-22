/* global document */
// The master bus panel (design SoundMasterBus), opened by the "∿" button on the Mix row: four sliders for the bus effects
// (limiter ceiling and release, stereo width, chorus) and, under them, the same automation canvas as a track's lane (automation-view.js)
// for the master volume and those three, over the whole mix. The maths is mixer.js (`makeBus`) and automation.js
// (`cleanBus`); this file only builds the controls. Plain buttons and sliders that wrap and never grow past their box, so it
// fits 390 px; loaded the first time the panel is opened.

/** The lanes of the master panel, in order: id (a KAuto kind), the names for the button and its tooltip. */
export const BUS_LANES = [
  { id: "master", he: "עוצמה", en: "Volume", titleHe: "עקומת העוצמה הראשית של כל המיקס", titleEn: "Master volume curve of the whole mix" },
  { id: "ceiling", he: "תקרה", en: "Ceiling", titleHe: "עקומת התקרה של המגביל (dB)", titleEn: "Limiter ceiling curve (dB)" },
  { id: "width", he: "רוחב", en: "Width", titleHe: "עקומת רוחב הסטריאו", titleEn: "Stereo width curve" },
  { id: "chorus", he: "מקהלה", en: "Chorus", titleHe: "עקומת כמות המקהלה", titleEn: "Chorus amount curve" },
];

/** The sliders: the setting's key, its range and step, how its value reads, and the words. */
const SLIDERS = [
  { key: "ceilingDb", min: -24, max: 0, step: 0.5, he: "תקרת המגביל", en: "Limiter ceiling", say: (v) => `${v.toFixed(1)} dB` },
  { key: "releaseMs", min: 10, max: 500, step: 10, he: "שחרור המגביל", en: "Limiter release", say: (v) => `${Math.round(v)} ms` },
  { key: "width", min: 0, max: 200, step: 5, he: "רוחב סטריאו", en: "Stereo width", say: (v) => `${Math.round(v)}%`, scale: 100 },
  { key: "chorus", min: 0, max: 100, step: 5, he: "מקהלה", en: "Chorus", say: (v) => `${Math.round(v)}%`, scale: 100 },
];

/**
 * Builds the panel into `host`. The panel owns no data: `h.get()` gives the settings `{ ceilingDb, releaseMs, width, chorus }`,
 * `h.set(patch)` stores a change (the page turns the limiter on when the ceiling or the release moves), `h.lane` is what the automation
 * canvas works on (a track-like object with `auto`, `autoKind`, `autoSel`), `h.setAuto` stores a cleaned `auto`.
 *
 * @param {HTMLElement} host  An empty element.
 * @param {{get: () => {ceilingDb: number, releaseMs: number, width: number, chorus: number}, set: (patch: object) => void, lane: object, setAuto: (a: object | undefined) => void, length: () => number, view: () => {start: number, perPx: number}, rate: () => number, changed: () => void, mountAutomation: Function, he: boolean, L: (he: string, en: string) => string}} h
 * @returns {{draw: () => void, sync: () => void}} `draw` repaints the canvas; `sync` re-reads the sliders from `h.get()`.
 */
export function mountBusPanel(host, h) {
  const L = h.L;
  host.className = "bus-panel";
  const rows = document.createElement("div");
  rows.className = "bus-sliders";
  const inputs = SLIDERS.map((S) => {
    const wrap = document.createElement("label");
    wrap.className = "bus-slider";
    const name = document.createElement("span");
    name.textContent = L(S.he, S.en);
    const input = document.createElement("input");
    input.type = "range"; input.min = String(S.min); input.max = String(S.max); input.step = String(S.step);
    input.setAttribute("aria-label", L(S.he, S.en));
    const val = document.createElement("span");
    val.className = "mono small"; val.setAttribute("dir", "ltr");
    input.oninput = () => {
      const v = +input.value;
      val.textContent = S.say(v);
      h.set({ [S.key]: S.scale ? v / S.scale : v });
    };
    wrap.append(name, input, val);
    rows.appendChild(wrap);
    return { S, input, val };
  });
  const lane = document.createElement("div");
  host.append(rows, lane);
  const view = h.mountAutomation(lane, {
    track: () => h.lane, view: h.view, set: h.setAuto, changed: h.changed, rate: h.rate, he: h.he, L,
    kinds: BUS_LANES, length: h.length, clean: (a, n) => globalThis.KAuto.cleanBus(a, n),
  });
  /** Puts the settings' values on the sliders. */
  function sync() {
    const s = h.get();
    for (const { S, input, val } of inputs) {
      const v = S.scale ? s[S.key] * S.scale : s[S.key];
      input.value = String(v); val.textContent = S.say(+input.value);
    }
  }
  sync();
  return { draw: view.draw, sync };
}
