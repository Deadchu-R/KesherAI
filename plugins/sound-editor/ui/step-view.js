/* global document, Option, setTimeout, requestAnimationFrame */
// The drum step sequencer's picture and fingers (design SoundDrumSteps), shared by the editor's roll panel (editor.js) and
// the chat surface (roll.html). Rows of big square cells, one per sixteenth, a level slider per row; it edits the same
// notes as the piano roll through the maths in stepseq.js. Built from plain buttons and sliders (not a canvas) so a
// finger or a screen reader gets a real control for every step, the grid scrolls sideways inside its own box instead of
// pushing the page wider, and nothing can leave its box at 390 px.
import { STEP_COUNTS, VEL, cycleStep, gridOf, nudgeOf, nudgeStep, NUDGE_MAX, paintMode, paintSteps, offGrid, rowVelocity, rowsFor, setRowVelocity, clearRow, stepsFor, stepAtTime } from "./stepseq.js";
import { drumLabel } from "./drums.js";

/**
 * Builds the sequencer into `host`.
 *
 * @param {HTMLElement} host  An empty element to fill.
 * @param {{notes: () => object[], set: (notes: object[], final?: boolean) => void, changed?: () => void}} h
 *   `notes` the pattern now; `set` receives each edit (clean and sorted; `final` is true: save it); `changed` after any edit.
 * @param {(he: string, en: string) => string} L  Picks the Hebrew or English text.
 * @returns {{refresh: () => void, follow: (ctx: AudioContext, bpm: number, alive: () => boolean) => void}} `refresh`
 *   redraws from `h.notes()` (call it when the notes changed from outside or the view opens); `follow`, called as a
 *   preview starts, lights the step being heard until `alive` answers false.
 */
export function mountSteps(host, h, L) {
  host.className = "stepBox";
  const levels = new Map(); // a row's level chosen with the slider while it has no hit yet (so the next tap uses it)
  let steps = STEP_COUNTS[0], hand = false; // `hand`: the user picked the length, so it is not widened on its own
  const bar = document.createElement("div");
  bar.className = "row stepBar";
  const count = document.createElement("select");
  count.setAttribute("aria-label", L("מספר צעדים", "Number of steps"));
  for (const n of STEP_COUNTS) count.append(new Option(L(`${n} צעדים`, `${n} steps`), String(n)));
  count.onchange = () => { steps = +count.value; hand = true; refresh(); };
  const info = document.createElement("span");
  info.className = "grow muted small"; info.setAttribute("role", "status");
  // Touch: a sideways drag normally scrolls the grid, so painting with a finger is a switch; a mouse or pen always paints.
  const paint = document.createElement("button");
  paint.type = "button"; paint.className = "stepPaint"; paint.setAttribute("aria-pressed", "false");
  paint.textContent = L("✏ צביעה", "✏ Paint");
  paint.title = L("גרור על הצעדים כדי להדליק או לכבות כמה בבת אחת", "Drag across the steps to switch several on or off at once");
  paint.onclick = () => { const on = paint.getAttribute("aria-pressed") !== "true"; paint.setAttribute("aria-pressed", String(on)); host.classList.toggle("painting", on); };
  // Nudge: while it is on, a tap on a lit cell chooses it (instead of cycling it) and the row under the bar pushes that hit
  // early or late by a share of a step (swing, push, lay back) without leaving its cell.
  let nudging = false, pick = null; // pick = { note, step } of the chosen hit
  const nudge = document.createElement("button");
  nudge.type = "button"; nudge.className = "stepNudgeBtn"; nudge.setAttribute("aria-pressed", "false");
  nudge.textContent = L("↔ הסטה", "↔ Nudge");
  nudge.title = L("בחר צעד דולק והזז אותו מעט מוקדם או מאוחר", "Choose a lit step and push it a little early or late");
  nudge.onclick = () => {
    nudging = !nudging; pick = null;
    nudge.setAttribute("aria-pressed", String(nudging)); host.classList.toggle("nudging", nudging);
    if (nudging) { paint.setAttribute("aria-pressed", "false"); host.classList.remove("painting"); }
    refresh();
  };
  const nbar = document.createElement("div");
  nbar.className = "row stepNudge"; nbar.hidden = true;
  const nName = document.createElement("span");
  nName.className = "stepNudgeName muted small"; nName.setAttribute("role", "status");
  const nSlide = document.createElement("input");
  nSlide.type = "range"; nSlide.min = String(-NUDGE_MAX * 100); nSlide.max = String(NUDGE_MAX * 100); nSlide.step = "5"; nSlide.value = "0";
  nSlide.setAttribute("aria-label", L("הסטת הצעד הנבחר (אחוז מצעד)", "Nudge of the chosen step (percent of a step)"));
  const mkN = (txt, title, fn) => { const b = document.createElement("button"); b.type = "button"; b.textContent = txt; b.title = b.ariaLabel = title; b.onclick = fn; return b; };
  /** Sets the chosen hit's nudge to `pct` percent of a step (one edit, saved). */
  const setNudge = (pct) => { if (pick) put(nudgeStep(h.notes(), pick.note, pick.step, pct / 100)); };
  const nBy = (d) => () => { if (pick) setNudge(Math.round(nudgeOf(h.notes(), pick.note, pick.step) * 100) + d); };
  nSlide.onchange = () => setNudge(+nSlide.value);
  nSlide.oninput = () => { nName.textContent = nudgeText(+nSlide.value); };
  nbar.append(nName, mkN("◀", L("מוקדם יותר", "Earlier"), nBy(-5)), nSlide, mkN("▶", L("מאוחר יותר", "Later"), nBy(5)), mkN(L("איפוס", "Reset"), L("בחזרה לצעד", "Back on the step"), () => setNudge(0)));
  /** "Kick, step 5: 20% late" for the chosen hit. */
  const nudgeText = (pct) => `${pick ? `${drumLabel(pick.note) || pick.note}, ${L("צעד", "step")} ${pick.step + 1}: ` : ""}${pct === 0 ? L("על הצעד", "on the step") : pct < 0 ? L(`${-pct}% מוקדם`, `${-pct}% early`) : L(`${pct}% מאוחר`, `${pct}% late`)}`;
  bar.append(count, paint, nudge, info);
  const grid = document.createElement("div");
  grid.className = "stepGrid";
  grid.setAttribute("role", "grid");
  host.append(bar, nbar, grid);

  /** Applies one change of the notes, then repaints. */
  const put = (notes) => { h.set(notes, true); h.changed?.(); refresh(); };

  let painted = false; // a drag just changed several cells (see the cell click)

  /**
   * Paint by dragging on one row's cells: the first cell decides (empty = paint, lit = erase), every cell between it and
   * the finger follows, shown at once on the buttons and saved as one edit when the finger lifts. A press that never
   * leaves its cell stays a plain tap (the click cycles the cell).
   */
  function drag(strip, note, r, rows, rowVel) {
    let st = null;
    const cellAt = (e) => document.elementFromPoint(e.clientX, e.clientY)?.closest?.(".stepCell");
    const show = (notes) => {
      const row = gridOf(notes, steps, rows)[r];
      strip.querySelectorAll(".stepCell").forEach((b, s) => {
        b.classList.toggle("on", row[s] > 0); b.classList.toggle("accent", row[s] >= VEL.accent - 0.01);
        b.style.setProperty("--v", String(row[s])); b.setAttribute("aria-pressed", String(row[s] > 0));
      });
    };
    strip.onpointerdown = (e) => {
      const b = e.target.closest?.(".stepCell");
      if (!b || nudging || e.button > 0 || (e.pointerType === "touch" && !host.classList.contains("painting"))) return;
      const base = h.notes(), s = +b.dataset.step;
      st = { base, from: s, mode: paintMode(gridOf(base, steps, rows)[r][s]), last: s, moved: false, notes: base };
    }; // no pointer capture yet: it would turn the click of a plain tap into a click on the strip, not the cell
    strip.onpointermove = (e) => {
      if (!st) return;
      const b = cellAt(e);
      if (!b || !strip.contains(b) || +b.dataset.step === st.last) return;
      if (!st.moved) strip.setPointerCapture?.(e.pointerId); // from the first move on, the finger may leave the strip
      st.last = +b.dataset.step; st.moved = true;
      st.notes = paintSteps(st.base, note, st.from, st.last, st.mode, rowVel(), steps);
      show(st.notes);
    };
    const end = (e) => {
      const d = st; st = null;
      strip.releasePointerCapture?.(e.pointerId);
      if (!d?.moved) return;
      painted = true; setTimeout(() => { painted = false; }, 0); // the click that follows this release is not a tap
      put(d.notes);
    };
    strip.onpointerup = end;
    strip.onpointercancel = (e) => { if (st) { show(st.base); st = null; strip.releasePointerCapture?.(e.pointerId); } };
  }

  function refresh() {
    const notes = h.notes(), need = stepsFor(notes);
    if (need > steps || (!hand && need < steps)) steps = need; // never hide a hit; shrink only while the user has not chosen
    count.value = String(steps);
    const rows = rowsFor(notes), cells = gridOf(notes, steps, rows);
    grid.style.setProperty("--steps", String(steps));
    grid.replaceChildren(...rows.map((note, r) => {
      const row = document.createElement("div");
      row.className = "stepRow";
      row.setAttribute("role", "row");
      const name = document.createElement("span");
      name.className = "stepName"; name.textContent = drumLabel(note) || String(note); name.title = `${drumLabel(note)} (${note})`;
      const vel = document.createElement("input");
      vel.type = "range"; vel.min = "5"; vel.max = "100"; vel.step = "5"; vel.className = "stepVel";
      vel.value = String(Math.round((notes.some((n) => n.note === note) ? rowVelocity(notes, note) : levels.get(note) ?? VEL.normal) * 100));
      const velText = L("עוצמת השורה", "Row level");
      vel.setAttribute("aria-label", `${name.textContent}: ${velText}`); vel.title = `${velText} ${vel.value}%`;
      // The slider changes every hit of the row; a row with no hits keeps the level for its next tap (`levels`).
      vel.onchange = () => { levels.set(note, +vel.value / 100); put(setRowVelocity(h.notes(), note, +vel.value / 100)); };
      vel.oninput = () => { vel.title = `${velText} ${vel.value}%`; };
      const strip = document.createElement("div");
      strip.className = "stepCells";
      cells[r].forEach((v, s) => {
        const b = document.createElement("button");
        const nu = v > 0 ? nudgeOf(notes, note, s) : 0, chosen = !!pick && pick.note === note && pick.step === s;
        b.type = "button"; b.className = `stepCell${s % 4 === 0 ? " beat" : ""}${v > 0 ? " on" : ""}${v >= VEL.accent - 0.01 ? " accent" : ""}${nu ? " nudged" : ""}${chosen ? " sel" : ""}`;
        b.style.setProperty("--v", String(v));
        b.setAttribute("role", "gridcell");
        b.setAttribute("aria-pressed", String(v > 0));
        b.setAttribute("aria-label", `${name.textContent} ${s + 1}${v > 0 ? ` (${Math.round(v * 100)}%${nu ? `, ${nudgeText(Math.round(nu * 100)).replace(/^.*: /, "")}` : ""})` : ""}`);
        b.dataset.step = String(s);
        // A drag that painted more than one cell ends in a click on the last cell: `painted` swallows that one click.
        b.onclick = () => {
          if (painted) { painted = false; return; }
          if (nudging) { pick = v > 0 ? { note, step: s } : null; refresh(); return; } // choose the hit to push, change nothing
          put(cycleStep(h.notes(), note, s, +vel.value / 100, steps, rows));
        };
        strip.append(b);
      });
      drag(strip, note, r, rows, () => +vel.value / 100);
      const del = document.createElement("button");
      del.type = "button"; del.className = "stepClear"; del.textContent = "✕";
      del.title = del.ariaLabel = `${L("נקה שורה", "Clear row")}: ${name.textContent}`;
      del.hidden = !cells[r].some((v) => v > 0) && !notes.some((n) => n.note === note);
      del.onclick = () => put(clearRow(h.notes(), note));
      const head = document.createElement("div");
      head.className = "stepHead";
      head.append(name, vel, del);
      row.append(head, strip);
      return row;
    }));
    // The nudge row: shown while the switch is on; its slider follows the chosen hit.
    if (pick && !(cells[rows.indexOf(pick.note)]?.[pick.step] > 0)) pick = null;
    const pct = pick ? Math.round(nudgeOf(notes, pick.note, pick.step) * 100) : 0;
    nbar.hidden = !nudging;
    nSlide.value = String(pct);
    nbar.querySelectorAll("input, button").forEach((x) => { x.disabled = !pick; });
    nName.textContent = pick ? nudgeText(pct) : L("בחר צעד דולק", "Choose a lit step");
    const off = offGrid(notes);
    info.textContent = off ? L(`${off} תווים מחוץ לרשת נשמרים כמו שהם`, `${off} off-grid notes are kept as they are`) : notes.length ? L(`${notes.length} תווים`, `${notes.length} hits`) : L("הקש על ריבוע כדי להוסיף צליל; הקשה שנייה מחזקת, שלישית מוחקת", "Tap a square to add a hit; a second tap makes it an accent, a third removes it");
  }
  refresh();
  /** Marks the column of step `at` (-1: none). Run every frame, so a redraw during play is marked again. */
  const playAt = (at) => grid.querySelectorAll(".stepCell").forEach((c) => c.classList.toggle("now", c.dataset.step === String(at)));
  const follow = (ctx, bpm, alive) => {
    const from = ctx.currentTime;
    const tick = () => {
      if (!alive()) return playAt(-1);
      playAt(stepAtTime(ctx.currentTime - from, bpm, steps));
      requestAnimationFrame(tick);
    };
    tick();
  };
  return { refresh, follow };
}
