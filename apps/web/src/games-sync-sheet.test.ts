/**
 * The Games page's sync and conflicts sheet (GE-11, c-39 §5 Phase 1): the three choices a clash needs (mine / the
 * engine's / skip), both sides shown, Escape closing it like the ✕, and the layout the 390 px phone gets.
 * Source-level checks, the same as page-surface.test.ts's: the sheet is a phone surface with no test runner of its own.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (name: string): string => readFileSync(new URL(name, import.meta.url), "utf8");
const page = read("./pages/GamesPage.tsx");
const css = read("./styles.css");

/** The SyncSheet function's own source, from its declaration to the next top-level `function`. */
function sheetSource(): string {
  const at = page.indexOf("function SyncSheet(");
  assert.ok(at > 0, "SyncSheet is on the Games page");
  const rest = page.slice(at + 1);
  const end = rest.indexOf("\nfunction ");
  return end < 0 ? rest : rest.slice(0, end);
}

test("a clash is decided three ways: mine, the engine's, or skipped for now", () => {
  const sheet = sheetSource();
  for (const choice of ["mine", "engine", "skip"] as const) {
    assert.match(sheet, new RegExp(`choose\\(c, "${choice}"\\)`), `the "${choice}" choice is offered`);
  }
  // A skipped one stays listed, so its chip says so rather than offering "skip" again.
  assert.match(sheet, /c\.decision === "skip"/, "a skipped clash keeps its chip");
});

test("both sides of a clash are shown: my operations, and the engine's saved version", () => {
  const sheet = sheetSource();
  assert.match(sheet, /className="games-sides"/, "the two sides sit side by side (one column on a phone)");
  assert.match(sheet, /c\.mine/, "my queued operations");
  assert.match(sheet, /c\.diff/, "the engine's node diff");
  assert.match(sheet, /Open \$\{app\(c\.engine\)\} to see here what changed/, "and why it may be empty: the engine has to read the file");
});

test("Escape closes the sheet, and not while a choice is being applied", () => {
  const sheet = sheetSource();
  assert.match(sheet, /e\.key === "Escape" && !busy/, "Escape closes, held while busy");
  assert.match(sheet, /window\.addEventListener\("keydown", esc\)/, "the key is listened for on the window");
  assert.match(sheet, /window\.removeEventListener\("keydown", esc\)/, "and stopped on unmount, so it does not pile up");
});

test("a 390 px phone: the two sides stack, and the sheet takes the whole width", () => {
  assert.match(css, /@media \(max-width: 520px\)/, "the phone rules are in a max-width block");
  assert.match(css, /\.games-sides \{ grid-template-columns: 1fr; \}/, "the sides stack, one under the other, on a phone");
  assert.match(css, /\.hsheet \{ width: 100%; max-width: 560px;/, "the sheet is the phone's width and stops at 560 px");
  // Every choice is a tap target a thumb reaches (a11y-rules.test.ts checks 44 px; the sheets use 40 px buttons).
  assert.match(css, /\.games-choices button \{ min-height: 40px; \}/, "the choices are tall enough to tap");
});