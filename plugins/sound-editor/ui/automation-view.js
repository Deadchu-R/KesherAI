/* global document, ResizeObserver, getComputedStyle */
// The automation lane's picture and fingers (design SoundAutomation): under a track's bar, a short canvas on the same
// time scale as the wave that draws the track's volume or balance curve; a tap on empty space puts a point, a drag
// moves it, a tap on the chosen point takes it away, "Smooth" turns the stretch after the chosen point into an S.
// The maths (cleaning, moving, hit tests, the curve itself) is automation.js and mixer.js; this file only turns pointer
// events and buttons into it. Every size is in CSS pixels and the canvas never grows wider than its box, so it fits 390 px.

const POINT_R = 6;
const HEIGHT = 84;

/**
 * Builds the lane's panel into `host`: a row of buttons (Volume / Balance, Smooth, Delete point, Clear, a readout) and the
 * canvas. The panel owns no data: `h.track()` is the track (its `auto`, `at`, `samples`), and every edit is written back
 * through `h.set(auto)` (a cleaned `auto` or undefined), then `h.changed()` lets the page refresh the meters.
 *
 * @param {HTMLElement} host  An empty element to fill.
 * The same panel serves the master bus: `h.kinds` lists the curves to choose from (default Volume and Pan; the master panel
 * passes its own), `h.length()` is the stretch the curves run over in samples (default the track's own length) and
 * `h.clean(auto, len)` cleans after an edit (default `KAuto.cleanAuto`; the master panel passes `KAuto.cleanBus`).
 * @param {{track: () => {auto?: object, at: number, samples: Float32Array[], autoKind?: string, autoSel?: number}, view: () => {start: number, perPx: number}, set: (auto: object | undefined) => void, changed: () => void, rate: () => number, he: boolean, L: (he: string, en: string) => string, kinds?: {id: string, he: string, en: string, titleHe: string, titleEn: string}[], length?: () => number, clean?: (auto: object, len: number) => object | undefined}} h
 * @returns {{draw: () => void}} `draw` repaints (call it when the view scrolls or zooms).
 */
export function mountAutomation(host, h) {
  const A = globalThis.KAuto, L = h.L;
  host.className = "auto-panel";
  const row = document.createElement("div");
  row.className = "row auto-row";
  const mk = (txt, title, fn) => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = txt; b.title = title; b.setAttribute("aria-label", title); b.onclick = fn;
    row.appendChild(b);
    return b;
  };
  const KINDS = h.kinds ?? [
    { id: "vol", he: "עוצמה", en: "Volume", titleHe: "עקומת עוצמה", titleEn: "Volume curve" },
    { id: "pan", he: "מיקום", en: "Pan", titleHe: "עקומת מיקום בין שמאל לימין", titleEn: "Pan curve, left to right" },
  ];
  const kindBtns = {};
  for (const K of KINDS) kindBtns[K.id] = mk(L(K.he, K.en), L(K.titleHe, K.titleEn), () => pick(K.id));
  const cleaner = h.clean ?? ((auto, n) => A.cleanAuto(auto, n));
  const smooth = mk(L("חלק", "Smooth"), L("הקטע אחרי הנקודה הנבחרת: קו ישר או עקומה חלקה", "The stretch after the chosen point: straight or smooth"), () => {
    const t = h.track(), k = kind(), sel = t.autoSel ?? -1;
    if (sel < 0) return;
    commit(k, A.toggleEase(pts(k), sel));
  });
  const del = mk(L("מחק נקודה", "Delete point"), L("מחק את הנקודה הנבחרת", "Delete the chosen point"), () => removeSel());
  const clear = mk(L("נקה", "Clear"), L("מחק את כל הנקודות של העקומה הזו", "Remove every point of this curve"), () => { h.track().autoSel = -1; commit(kind(), []); });
  const info = document.createElement("span");
  info.className = "grow muted small"; info.setAttribute("role", "status");
  row.appendChild(info);
  const wrap = document.createElement("div");
  wrap.className = "auto-canvas";
  const cv = document.createElement("canvas");
  cv.setAttribute("aria-label", L("עקומת אוטומציה: הקש להוספת נקודה, גרור להזזה", "Automation curve: tap to add a point, drag to move it"));
  cv.tabIndex = 0;
  wrap.appendChild(cv);
  host.append(row, wrap);

  const kind = () => (KINDS.some((K) => K.id === h.track().autoKind) ? h.track().autoKind : KINDS[0].id);
  const len = () => (h.length ? h.length() : h.track().samples[0]?.length ?? 0);
  const pts = (k = kind()) => h.track().auto?.[k] ?? [];
  /** The track's box on the lane, in CSS pixels: where it starts (can be left of the screen) and how wide it is. */
  const geom = () => {
    const t = h.track(), v = h.view();
    return { left: (t.at - v.start) / v.perPx, box: { w: Math.max(1, len() / v.perPx), h: HEIGHT } };
  };
  function pick(k) { const t = h.track(); t.autoKind = k; t.autoSel = -1; draw(); }
  /** Stores a new list of points for curve `k` (cleaned) and repaints. */
  function commit(k, list) {
    const t = h.track(), next = { ...(t.auto ?? {}), [k]: list };
    h.set(cleaner(next, len()));
    h.changed();
    draw();
  }
  function removeSel() {
    const t = h.track(), k = kind(), sel = t.autoSel ?? -1;
    if (sel < 0) return;
    t.autoSel = -1;
    commit(k, A.removePoint(pts(k), sel));
  }

  function draw() {
    const t = h.track(), k = kind(), list = pts(k), { left, box } = geom(), w = Math.max(40, wrap.clientWidth || 300);
    const dpr = globalThis.devicePixelRatio || 1;
    cv.width = Math.round(w * dpr); cv.height = Math.round(HEIGHT * dpr); cv.style.width = `${w}px`; cv.style.height = `${HEIGHT}px`;
    const g = cv.getContext("2d"), css = getComputedStyle(document.documentElement), v = (n, d) => css.getPropertyValue(n).trim() || d;
    const accent = v("--accent", "#8fa2ff"), line = v("--line", "#3a3c42"), ink = v("--muted", "#9b9fa8");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, HEIGHT);
    // The track's own stretch, and the guide for "unchanged" (100 % or the middle).
    g.fillStyle = "rgba(185,166,255,0.10)";
    g.fillRect(Math.max(0, left), 0, Math.max(0, Math.min(w, left + box.w) - Math.max(0, left)), HEIGHT);
    const flatY = A.toXY({ t: 0, v: A.KINDS[k].flat }, k, len(), box).y;
    g.strokeStyle = line; g.setLineDash([4, 4]); g.beginPath(); g.moveTo(0, flatY + 0.5); g.lineTo(w, flatY + 0.5); g.stroke(); g.setLineDash([]);
    // The curve over the visible part of the track.
    const poly = A.polyline(list.length ? list : null, k, len(), box, -left, w - left);
    g.strokeStyle = accent; g.lineWidth = 2; g.beginPath();
    for (let i = 0; i < poly.length; i += 2) (i ? g.lineTo : g.moveTo).call(g, left + poly[i], poly[i + 1]);
    g.stroke();
    // The points; the chosen one is filled and ringed.
    list.forEach((p, i) => {
      const q = A.toXY(p, k, len(), box), x = left + q.x;
      if (x < -POINT_R || x > w + POINT_R) return;
      g.beginPath(); g.arc(x, q.y, POINT_R, 0, Math.PI * 2);
      g.fillStyle = i === (t.autoSel ?? -1) ? accent : v("--bg", "#18181b"); g.fill();
      g.lineWidth = 2; g.strokeStyle = i === (t.autoSel ?? -1) ? ink : accent; g.stroke();
    });
    g.fillStyle = ink; g.font = "10px system-ui, sans-serif"; g.textBaseline = "top";
    const K = KINDS.find((x) => x.id === k);
    g.fillText(L(K.he, K.en), 4, 3);
    for (const [name, b] of Object.entries(kindBtns)) b.setAttribute("aria-pressed", String(name === k));
    const sel = t.autoSel ?? -1;
    smooth.hidden = del.hidden = sel < 0;
    smooth.textContent = list[sel]?.e === "ease" ? L("ישר", "Straight") : L("חלק", "Smooth");
    clear.hidden = !list.length;
    info.textContent = sel >= 0 && list[sel]
      ? `${(list[sel].t / h.rate()).toFixed(2)}s · ${A.describe(k, list[sel].v, h.he)}`
      : list.length ? L(`${list.length} נקודות`, `${list.length} points`) : L("הקש להוספת נקודה", "Tap to add a point");
  }

  // Pointer: a tap on empty space adds a point and the finger can drag it at once; a tap on a point chooses it (a second
  // tap on the chosen one removes it); a drag moves it. The canvas takes the touch (touch-action none), so it never scrolls.
  let drag = null;
  const local = (e) => { const r = cv.getBoundingClientRect(); const { left } = geom(); return { x: e.clientX - r.left - left, y: e.clientY - r.top }; };
  cv.addEventListener("pointerdown", (e) => {
    if (e.button > 0) return;
    cv.focus({ preventScroll: true });
    const t = h.track(), k = kind(), { box } = geom(), p = local(e), hit = A.hitPoint(pts(k), p.x, p.y, k, len(), box, 16);
    if (hit >= 0) { drag = { id: e.pointerId, index: hit, was: (t.autoSel ?? -1) === hit, moved: false, x: e.clientX, y: e.clientY }; t.autoSel = hit; }
    else {
      const at = A.fromXY(p.x, p.y, k, len(), box);
      if (at.t <= 0 && p.x < 0) return; // outside the track on the left
      const list = A.addPoint(pts(k), at.t, at.v, len(), k);
      t.autoSel = list.findIndex((q) => q.t === at.t);
      drag = { id: e.pointerId, index: t.autoSel, was: false, moved: true, x: e.clientX, y: e.clientY };
      commit(k, list);
    }
    cv.setPointerCapture?.(e.pointerId);
    draw();
  });
  cv.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
    drag.moved = true;
    const t = h.track(), k = kind(), { box } = geom(), p = local(e), at = A.fromXY(p.x, p.y, k, len(), box);
    const r = A.movePoint(pts(k), drag.index, at.t, at.v, len(), k);
    const next = { ...(t.auto ?? {}), [k]: r.points };
    h.set(next); // not cleaned here: the order is kept by movePoint, and the index must stay valid until the finger lifts
    h.changed();
    draw();
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag, t = h.track();
    drag = null;
    if (!d.moved && d.was) { removeSel(); return; }
    t.autoSel = Math.min(t.autoSel ?? -1, pts().length - 1);
    h.set(cleaner(t.auto, len()));
    draw();
  };
  cv.addEventListener("pointerup", end);
  cv.addEventListener("pointercancel", end);
  cv.addEventListener("keydown", (e) => {
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); removeSel(); }
  });
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => draw()).observe(wrap);
  draw();
  return { draw };
}
