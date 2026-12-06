import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/**
 * Source-level guard against text leaving its box at 390 px and 1280 px (no browser needed): the model ⚙ dialog and the
 * Runs list must keep the rules that stop it. A rendered check is `pnpm test:e2e`-style work on the PC; this fails CI
 * the moment someone removes one of the rules.
 */
const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), "utf8");
const styles = read("./styles.css");
const runsCss = read("./runs-page.css");
const containerCss = read("./container.css");
const runsTsx = read("./pages/RunsPage.tsx");
const loadTsx = read("./ModelLoadSettings.tsx");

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

test("chat cards: container queries keep embedded cards inside narrow panes and 390 px screens (container.css)", () => {
  // The chat column is a query container, and embedded cards can never be wider than it.
  assert.match(ruleBody(containerCss, ".chat"), /container-type:\s*inline-size/);
  assert.match(containerCss, /\.chat \.card, \.chat \.item-card[^{]*\{[^}]*max-width:\s*100%/);
  assert.match(containerCss, /\.chat \.card, \.chat \.item-card[^{]*\{[^}]*overflow:\s*hidden/);
  // The narrow-container rules and the 390 px viewport fallback both exist.
  assert.match(containerCss, /@container chat \(max-width: 760px\)/);
  assert.match(containerCss, /@container chat \(max-width: 430px\)/);
  assert.match(containerCss, /@media \(max-width: 390px\)/);
  assert.match(containerCss, /@supports not \(container-type: inline-size\)/);
  // Buttons in a card's row keep a tap target and wrap instead of clipping.
  assert.match(containerCss, /min-height:\s*44px/);
});
