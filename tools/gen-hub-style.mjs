/* global process, console */
/**
 * Writes the app's look into the hub page's stylesheet, so the two share one source: the `:root` tokens, the button
 * rules and the card rule of apps/web/src/styles.css go between the markers in apps/hub/public/app.css. Only the
 * tokens the page uses are copied, and it stays one file with no extra request. `pnpm --filter @kesher/hub
 * build:page` runs it; page-style.test.ts fails when app.css is out of date.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(root, "apps/hub/public/app.css");
export const START = "/* app-style:start (from apps/web/src/styles.css by tools/gen-hub-style.mjs; do not edit) */";
export const END = "/* app-style:end */";

/** The app's selector, the hub's name for it, and the declarations the hub does not take. */
const RULES = [
  ["button, .btn", ".btn", ["height"], "min-height"],
  ["button:hover", ".btn:hover", []],
  ["button.primary", ".btn.pri", []],
  ["button.primary:hover", ".btn.pri:hover", []],
  [".card", ".card", ["padding"]],
];

/** The declarations of the first rule that starts a line with exactly this selector. */
function declarations(css, selector) {
  const at = `\n${css}`.indexOf(`\n${selector} {`);
  if (at < 0) throw new Error(`styles.css has no rule "${selector}"`);
  const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
  return body.replace(/\/\*[\s\S]*?\*\//g, "").split(";").map((d) => d.trim()).filter(Boolean).map((d) => {
    const colon = d.indexOf(":");
    return [d.slice(0, colon).trim(), d.slice(colon + 1).trim()];
  });
}

/**
 * The hub stylesheet with its generated block refreshed.
 *
 * @param {string} app - apps/web/src/styles.css.
 * @param {string} hub - apps/hub/public/app.css.
 * @returns {string} The new app.css.
 */
export function generate(app, hub) {
  const from = hub.indexOf(START);
  const to = hub.indexOf(END);
  if (from < 0 || to < from) throw new Error("app.css has no app-style markers");
  const head = hub.slice(0, from);
  const rest = hub.slice(to + END.length);
  const rules = RULES.map(([selector, name, skip, rename]) => {
    const decls = declarations(app, selector).map(([k, v]) => (rename && skip.includes(k) ? [rename, v] : [k, v])).filter(([k]) => rename || !skip.includes(k));
    return `${name} { ${decls.map(([k, v]) => `${k}: ${v};`).join(" ")} }`;
  });
  const tokens = new Map([...app.slice(app.indexOf(":root {"), app.indexOf("\n}", app.indexOf(":root {"))).matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  const used = new Set();
  const use = (css) => {
    for (const m of css.matchAll(/var\((--[\w-]+)/g)) {
      if (used.has(m[1]) || !tokens.has(m[1])) continue;
      used.add(m[1]);
      use(`${tokens.get(m[1])}`);
    }
  };
  use([head, rest, ...rules].join("\n"));
  const vars = [...tokens].filter(([k]) => used.has(k)).map(([k, v]) => `${k}: ${v};`).join(" ");
  return `${head}${[START, `:root { ${vars} }`, ...rules, END].join("\n")}${rest}`;
}

/** @returns {string} The up-to-date text of app.css. */
export function expected() {
  return generate(readFileSync(join(root, "apps/web/src/styles.css"), "utf8"), readFileSync(OUT, "utf8"));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(OUT, expected());
  console.log(`wrote ${OUT}`);
}
