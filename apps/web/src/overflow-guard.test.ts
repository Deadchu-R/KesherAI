import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fixtures, violations, visits, widths } from "../scripts/overflow";
import { APP_PAGES, SETTINGS_SECTIONS } from "./page-surface";

/**
 * Source-level guard against text leaving its box at 390 px and 1280 px (no browser needed): the model ⚙ dialog and the
 * Runs list must keep the rules that stop it. A rendered check is `pnpm test:e2e`-style work on the PC; this fails CI
 * the moment someone removes one of the rules.
 */
const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), "utf8");
const styles = read("./styles.css");
const runsCss = read("./runs-page.css");
const runsTsx = read("./pages/RunsPage.tsx");
const loadTsx = read("./ModelLoadSettings.tsx");

test("overflow audit covers literal routes and chat panels at both widths without starting Playwright", () => {
  const screens = visits(read("./App.tsx"));
  assert.deepEqual(widths, [390, 1280]);
  assert.equal(fixtures.length, 4);
  assert.ok(screens.some(screen => screen.hash === "#/images" && !screen.embed));
  for (const path of [...Object.keys(APP_PAGES), ...SETTINGS_SECTIONS.map(section => "settings/" + section)]) {
    assert.deepEqual(screens.filter(screen => screen.hash === "#/" + path).map(screen => screen.embed), [false, true], path);
  }
});

test("scroll containers and deliberate ellipses only exempt their own overflow", () => {
  const box = { scroll: 180, client: 90, scrolling: false, truncated: false, left: -4, right: 86, parentLeft: 0, parentRight: 100, parentScrolls: false };
  assert.deepEqual(violations(box), ["text", "parent"]);
  assert.deepEqual(violations({ ...box, scrolling: true }), ["parent"]);
  assert.deepEqual(violations({ ...box, truncated: true }), ["parent"]);
  assert.deepEqual(violations({ ...box, parentScrolls: true }), ["text"]);
  assert.deepEqual(violations({ ...box, scroll: 90, left: 0, right: 103 }), ["parent"]);
});

test("flight chips can shrink and wrap long words", () => {
  const chip = read("./flights.css").match(/(?:^|\n)\.fl-chip\s*\{[^}]*\}/g)?.join(" ") ?? "";
  assert.match(chip, /min-width:\s*0/);
  assert.match(chip, /overflow-wrap:\s*anywhere/);
});

test("new nowrap rules must provide a shrink, truncation or scrolling strategy", () => {
  const baseline = new Set(read("./nowrap-baseline.txt").trim().split(/\r?\n/));
  const added = [];
  for (const file of readdirSync(new URL(".", import.meta.url)).filter(name => name.endsWith(".css"))) {
    const css = read("./" + file).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/white-space:\s*nowrap/.test(body!) || /(?:min-width:\s*0|text-overflow:|overflow(?:-x)?:\s*(?:auto|scroll))/.test(body!)) continue;
      const name = file + " " + selector!.trim().replace(/\s+/g, " ");
      if (!baseline.has(name)) added.push(name);
    }
  }
  assert.deepEqual(added, []);
});

/** The body of the first rule whose selector list contains `selector` exactly (comma-split), or "". */
function ruleBody(css: string, selector: string): string {
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}@]+)\{([^{}]*)\}/g)) if (m[1]!.split(",").some((s) => s.trim() === selector)) return m[2]!;
  return "";
}

test("model ⚙ dialog: never wider than a 390 px phone, one column there, cells and fields may shrink, words wrap", () => {
  assert.match(ruleBody(styles, ".load-settings"), /width:\s*min\(\s*\d+px,\s*calc\(100vw - \d+px\)\s*\)/);
  assert.match(styles, /@media \(max-width: 600px\) \{ \.load-settings-grid \{ grid-template-columns: 1fr; \} \}/);
  assert.match(ruleBody(styles, ".load-settings-grid > *"), /min-width:\s*0/);
  assert.match(ruleBody(styles, ".load-settings input"), /max-width:\s*100%/);
  assert.match(ruleBody(styles, ".load-settings p"), /overflow-wrap:\s*anywhere/);
});

test("model ⚙ dialog: the model name, hints and the arguments field are isolated for both directions", () => {
  assert.match(loadTsx, /<span dir="ltr">\{short\}<\/span>/);
  assert.match(loadTsx, /<input dir="ltr" className="mono"/);
  assert.match(loadTsx, /data-testid="gpu-preset"[\s\S]*?<span className="muted small" dir="auto">/);
});

test("Runs list: rows and attempts can shrink, long names and models are cut, the attempts indent stays small", () => {
  assert.match(ruleBody(runsCss, ".runs-item"), /min-width:\s*0/);
  assert.match(ruleBody(runsCss, ".runs-attempts"), /min-width:\s*0/);
  const indent = Number(/margin-inline-start:\s*(\d+)px/.exec(ruleBody(runsCss, ".runs-attempts"))?.[1]);
  assert.ok(indent > 0 && indent <= 16, `indent ${indent}`);
  assert.match(ruleBody(runsCss, ".runs-row"), /width:\s*100%/);
  assert.match(ruleBody(runsCss, ".runs-who"), /text-overflow:\s*ellipsis/);
  assert.match(ruleBody(runsCss, ".runs-row-top b"), /text-overflow:\s*ellipsis/);
  assert.match(ruleBody(runsCss, ".runs-time"), /flex:\s*none/);
  assert.match(ruleBody(runsCss, ".runs-attempts-toggle"), /min-height:\s*44px/);
  assert.match(ruleBody(runsCss, ".runs-attempt"), /min-height:\s*44px/);
});

test("Runs list: every user-facing name in a row has dir=auto or dir=ltr", () => {
  assert.match(runsTsx, /<b className="grow" dir="auto">\{r\.title\}<\/b>/);
  assert.equal((runsTsx.match(/className="small[^"]*runs-who" dir="ltr"/g) ?? []).length, 2);
});
