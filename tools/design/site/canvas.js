// The design document canvas: one zoomable, pannable canvas per category, like a design tool's artboard view.
// Mouse: wheel zooms toward the cursor (Shift+wheel pans), drag pans (left or middle button, Space+drag too).
// Touch: one finger pans, two fingers pinch-zoom. Keys: + − zoom, 0 fit all, 1 for 100%, arrows pan.
// Each category keeps its own view (for this tab, in sessionStorage). Pictures load only when their artboard is on
// screen and drawn large enough, so the zoomed-out canvas stays light: first a small WebP (data-thumb), and the
// full PNG only once the board is drawn larger than that and the zoom has rested (2026-12-07: it barely opened). A click on an artboard opens its picture
// (the toolbar's ⧉ turns that off); a double click zooms to the board. No frameworks, no external files.
/* global devicePixelRatio, document, window, sessionStorage, localStorage, requestAnimationFrame, setTimeout, clearTimeout, matchMedia, location, history */
import { clampPan, columnsFor, fitRect, fitWidth, pictureFor, pinchView, stepScale, wheelScale, zoomAt } from "./canvas-math.js";

document.documentElement.classList.add("js");

const stage = /** @type {HTMLElement} */ (document.getElementById("stage"));
const worlds = /** @type {HTMLElement[]} */ ([...document.querySelectorAll(".world")]);
const tabs = /** @type {HTMLAnchorElement[]} */ ([...document.querySelectorAll(".tab")]);
const pct = /** @type {HTMLOutputElement} */ (document.getElementById("pct"));
const pdf = /** @type {HTMLAnchorElement} */ (document.getElementById("pdf"));
const q = /** @type {HTMLInputElement} */ (document.getElementById("q"));
const onlyNew = /** @type {HTMLInputElement} */ (document.getElementById("only-new"));
const empty = /** @type {HTMLElement} */ (document.querySelector(".empty"));
const lb = /** @type {HTMLDialogElement} */ (document.getElementById("lb"));
const lbImg = /** @type {HTMLImageElement} */ (lb.querySelector("img"));
const lbBtn = /** @type {HTMLButtonElement} */ (document.querySelector('[data-act="lb"]'));
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

/** @type {Map<string, {x:number,y:number,s:number}>} Each category's view. */
const views = new Map(Object.entries(readJson(sessionStorage, "kd-views") ?? {}));
let lightbox = localStorage.getItem("kd-lightbox") !== "0";
/** @type {HTMLElement | undefined} */
let world;
let view = { x: 0, y: 0, s: 1 };
let size = { w: 1, h: 1 };
/** @type {Array<{img: HTMLImageElement, r: {x:number,y:number,w:number,h:number}}>} Artboards of the shown world. */
let boards = [];

/** Reads JSON from storage, or undefined. */
function readJson(store, key) {
  try { return JSON.parse(store.getItem(key) ?? "null") ?? undefined; } catch { return undefined; }
}
/** The viewport size. */
function stageSize() {
  return { w: stage.clientWidth || 1, h: stage.clientHeight || 1 };
}

/** Lays out the shown world (column count from the screen width) and measures its artboards in world pixels. */
function measure() {
  if (!world) return;
  const flow = /** @type {HTMLElement} */ (world.querySelector(".flow"));
  const cols = columnsFor(stage.clientWidth);
  // The width of `cols` plain boards (1280 desktop + 80 gap + 390 phone) with the 200 px gaps between them.
  flow.style.width = `${cols * 1750 + (cols - 1) * 200}px`;
  size = { w: world.offsetWidth, h: world.offsetHeight };
  boards = [...world.querySelectorAll(".unit:not([hidden]) .ab img")].map((img) => {
    const ab = /** @type {HTMLElement} */ (img.parentElement);
    let x = 0, y = 0;
    for (let el = ab; el && el !== world; el = /** @type {HTMLElement} */ (el.offsetParent)) { x += el.offsetLeft; y += el.offsetTop; }
    return { img: /** @type {HTMLImageElement} */ (img), r: { x, y, w: ab.offsetWidth, h: ab.offsetHeight } };
  });
}

let frame = 0;
/** Applies the view to the shown world (and the dot grid), then loads the pictures now in sight. */
function apply(animate = false) {
  if (!world) return;
  view = clampPan(view, size, stageSize());
  world.classList.toggle("anim", animate && !reduced.matches);
  world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.s})`;
  world.style.setProperty("--inv", String(1 / view.s));
  const dot = 24 * view.s >= 8 ? 24 * view.s : 24 * view.s * Math.ceil(8 / (24 * view.s));
  stage.style.setProperty("--dot", `${dot}px`);
  stage.style.setProperty("--dx", `${view.x % dot}px`);
  stage.style.setProperty("--dy", `${view.y % dot}px`);
  pct.value = `${Math.round(view.s * 100)}%`;
  if (!frame) frame = requestAnimationFrame(() => { frame = 0; loadVisible(false); });
  clearTimeout(fullTimer);
  fullTimer = setTimeout(() => loadVisible(true), SETTLE_MS);
  saveSoon();
}

/** How long the zoom must rest before full pictures load (a pinch or wheel does not start dozens of downloads). */
const SETTLE_MS = 220;
let fullTimer = 0;
/**
 * Starts loading the pictures in sight at the current zoom: small ones at once, full ones only when `full` (the zoom
 * has rested). A picture only moves up (none, then thumb, then full), never back.
 * @param {boolean} full Whether full pictures may load now.
 */
function loadVisible(full) {
  const st = stageSize();
  const dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
  for (const b of boards) {
    const d = b.img.dataset;
    if (d.level === "full") continue;
    const want = pictureFor(b.r, view, st, dpr, !!d.thumb);
    if (want === "thumb" && !d.level) { b.img.src = /** @type {string} */ (d.thumb); d.level = "thumb"; }
    else if (want === "full" && (full || !d.thumb)) { b.img.src = /** @type {string} */ (d.src); d.level = "full"; }
    else if (want === "full" && !d.level) { b.img.src = /** @type {string} */ (d.thumb); d.level = "thumb"; }
  }
}

let saveTimer = 0;
/** Keeps the category's view for this browser tab (debounced). */
function saveSoon() {
  if (!world) return;
  views.set(/** @type {string} */ (world.dataset.cat), view);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => sessionStorage.setItem("kd-views", JSON.stringify(Object.fromEntries(views))), 300);
}

/** Shows one category's canvas with its kept view (the first time: its width fits the screen). */
function show(cat) {
  const next = worlds.find((w) => w.dataset.cat === cat) ?? worlds[0];
  if (!next) return;
  if (world) views.set(/** @type {string} */ (world.dataset.cat), view);
  for (const w of worlds) w.hidden = w !== next;
  world = next;
  for (const t of tabs) {
    const on = t.dataset.cat === next.dataset.cat;
    t.classList.toggle("on", on);
    if (on) { t.setAttribute("aria-current", "page"); t.scrollIntoView({ block: "nearest", inline: "nearest" }); } else t.removeAttribute("aria-current");
  }
  pdf.hidden = !next.dataset.pdf;
  if (next.dataset.pdf) pdf.href = next.dataset.pdf;
  measure();
  view = views.get(/** @type {string} */ (next.dataset.cat)) ?? fitWidth(size, stageSize(), 24, 0.5);
  apply();
  updateEmpty();
}

/** Zooms to fit one board (and switches to its category). */
function focusBoard(id) {
  const el = document.getElementById(`b-${id}`);
  const w = el?.closest(".world");
  if (!el || !w) return;
  if (w !== world) show(/** @type {string} */ (/** @type {HTMLElement} */ (w).dataset.cat));
  let x = 0, y = 0;
  for (let n = /** @type {HTMLElement} */ (el); n && n !== world; n = /** @type {HTMLElement} */ (n.offsetParent)) { x += n.offsetLeft; y += n.offsetTop; }
  const label = 140 / Math.max(0.05, view.s); // room for the label above the board
  view = fitRect({ x, y: y - label * 0.4, w: el.offsetWidth, h: el.offsetHeight + label * 0.4 }, stageSize(), 32, 1);
  apply(true);
}

/** Opens the place a link points to: #c-<category> or #b-<board>. */
function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h.startsWith("b-")) focusBoard(h.slice(2));
  else show(h.startsWith("c-") ? h.slice(2) : world?.dataset.cat ?? worlds[0]?.dataset.cat ?? "");
}

// ---- Search and the "only newest" filter (across every category; the tabs show their match counts) ----
let filterTimer = 0;
/** Hides the boards that do not match, updates the tab counts, then re-measures and fits the shown canvas. */
function filter() {
  const words = q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const fresh = onlyNew.checked;
  for (const w of worlds) {
    let n = 0;
    for (const u of /** @type {NodeListOf<HTMLElement>} */ (w.querySelectorAll(".unit"))) {
      const s = u.dataset.s ?? "";
      const ok = (!fresh || u.dataset.fresh === "1") && words.every((x) => s.includes(x));
      u.hidden = !ok;
      if (ok) n++;
    }
    const tab = tabs.find((t) => t.dataset.cat === w.dataset.cat);
    if (tab) { /** @type {HTMLElement} */ (tab.querySelector(".n")).textContent = String(n); tab.classList.toggle("none", n === 0); }
  }
  measure();
  view = fitWidth(size, stageSize(), 24, 0.5);
  apply(true);
  updateEmpty();
}
/** Shows "No boards match" when the shown canvas is empty. */
function updateEmpty() {
  empty.hidden = !world || !!world.querySelector(".unit:not([hidden])");
}
q.addEventListener("input", () => { clearTimeout(filterTimer); filterTimer = setTimeout(filter, 250); });
onlyNew.addEventListener("change", filter);

// ---- Pointer: drag to pan, two fingers to pinch, a click opens the picture ----
/** @type {Map<number, {x:number,y:number}>} */
const pointers = new Map();
let moved = 0;
let space = false;
/** A pointer's position inside the stage. */
function at(e) {
  const r = stage.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
stage.addEventListener("pointerdown", (e) => {
  if (/** @type {HTMLElement} */ (e.target).closest(".tools")) return;
  if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 1) return;
  if (e.button === 1) e.preventDefault(); // no autoscroll
  stage.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, at(e));
  if (pointers.size === 1) moved = 0;
  stage.classList.add("panning");
});
stage.addEventListener("pointermove", (e) => {
  const prev = pointers.get(e.pointerId);
  if (!prev) return;
  const now = at(e);
  if (pointers.size >= 2) {
    const [aId, bId] = [...pointers.keys()];
    const other = /** @type {{x:number,y:number}} */ (pointers.get(e.pointerId === aId ? bId : aId));
    view = e.pointerId === aId ? pinchView(view, prev, other, now, other) : pinchView(view, other, prev, other, now);
    moved += 10;
  } else {
    view = { x: view.x + now.x - prev.x, y: view.y + now.y - prev.y, s: view.s };
    moved += Math.abs(now.x - prev.x) + Math.abs(now.y - prev.y);
  }
  pointers.set(e.pointerId, now);
  apply();
});
/** Ends a pointer; a short tap on an artboard opens its picture when the lightbox is on. */
function up(e) {
  if (!pointers.delete(e.pointerId)) return;
  if (!pointers.size) stage.classList.remove("panning");
  if (e.type === "pointerup" && moved < 6 && !pointers.size && !space && e.button === 0) {
    const ab = /** @type {HTMLAnchorElement | null} */ (/** @type {HTMLElement} */ (e.target).closest?.(".ab") ?? document.elementFromPoint(e.clientX, e.clientY)?.closest(".ab") ?? null);
    if (ab && lightbox) openPicture(ab.getAttribute("href") ?? "");
  }
}
stage.addEventListener("pointerup", up);
stage.addEventListener("pointercancel", up);
// Links on the canvas never navigate by mouse or touch (a drag would follow them); Enter on a focused board still works.
stage.addEventListener("click", (e) => {
  const ab = /** @type {HTMLElement} */ (e.target).closest(".ab");
  if (!ab) return;
  e.preventDefault();
  if (e.detail === 0 && lightbox) openPicture(ab.getAttribute("href") ?? "");
});
stage.addEventListener("dblclick", (e) => {
  const u = /** @type {HTMLElement} */ (e.target).closest(".unit");
  if (u) focusBoard(u.id.slice(2));
});
stage.addEventListener("wheel", (e) => {
  e.preventDefault();
  const p = at(e);
  if (e.shiftKey && !e.ctrlKey) view = { x: view.x - (e.deltaY || e.deltaX), y: view.y, s: view.s };
  else view = zoomAt(view, p.x, p.y, wheelScale(view.s, e.deltaY, e.deltaMode, e.ctrlKey));
  apply();
}, { passive: false });
// Safari's trackpad pinch comes as gesture events: keep the page itself from zooming.
for (const t of ["gesturestart", "gesturechange"]) document.addEventListener(t, (e) => e.preventDefault());

// ---- Toolbar and keys ----
/** Zooms one step in or out around the middle of the canvas. */
function step(dir) {
  const st = stageSize();
  view = zoomAt(view, st.w / 2, st.h / 2, stepScale(view.s, dir));
  apply(true);
}
/** Zooms to 100% around the middle. */
function actual() {
  const st = stageSize();
  view = zoomAt(view, st.w / 2, st.h / 2, 1);
  apply(true);
}
/** Shows the whole canvas. */
function fitAll() {
  view = fitRect({ x: 0, y: 0, w: size.w, h: size.h }, stageSize(), 24, 1);
  apply(true);
}
/** Turns "a click opens the picture" on or off (kept in this browser). */
function setLightbox(on) {
  lightbox = on;
  lbBtn.setAttribute("aria-pressed", String(on));
  localStorage.setItem("kd-lightbox", on ? "1" : "0");
}
setLightbox(lightbox);
document.querySelector(".tools")?.addEventListener("click", (e) => {
  const act = /** @type {HTMLElement} */ (e.target).closest("button")?.dataset.act;
  if (act === "in") step(1);
  else if (act === "out") step(-1);
  else if (act === "fit") fitAll();
  else if (act === "one") actual();
  else if (act === "lb") setLightbox(!lightbox);
});
document.addEventListener("keydown", (e) => {
  const t = /** @type {HTMLElement} */ (e.target);
  if (t.closest("input, textarea, select, dialog") || e.ctrlKey || e.metaKey || e.altKey) return;
  const d = e.shiftKey ? 300 : 60;
  const keys = {
    "+": () => step(1), "=": () => step(1), "-": () => step(-1), "_": () => step(-1), "0": fitAll, "1": actual,
    ArrowLeft: () => { view = { ...view, x: view.x + d }; apply(true); }, ArrowRight: () => { view = { ...view, x: view.x - d }; apply(true); },
    ArrowUp: () => { view = { ...view, y: view.y + d }; apply(true); }, ArrowDown: () => { view = { ...view, y: view.y - d }; apply(true); },
  };
  if (e.key === " " && !t.closest("button, a")) { space = true; stage.classList.add("panning"); e.preventDefault(); return; }
  const fn = keys[e.key];
  if (fn) { e.preventDefault(); fn(); }
});
document.addEventListener("keyup", (e) => { if (e.key === " ") { space = false; if (!pointers.size) stage.classList.remove("panning"); } });

// ---- Lightbox ----
/** Opens a picture full width (a tap on it switches to its real size). */
function openPicture(src) {
  if (!src) return;
  lbImg.classList.remove("natural");
  lbImg.src = src;
  lb.showModal();
  lb.scrollTop = 0;
}
lb.addEventListener("click", (e) => {
  if (e.target === lbImg) lbImg.classList.toggle("natural");
  else lb.close();
});

// ---- Start ----
for (const t of tabs) t.addEventListener("click", (e) => {
  e.preventDefault();
  history.replaceState(null, "", t.getAttribute("href"));
  show(/** @type {string} */ (t.dataset.cat));
});
window.addEventListener("hashchange", route);
let resizeTimer = 0;
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { measure(); apply(); }, 150); });
route();
