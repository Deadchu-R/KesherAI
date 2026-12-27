/** The hub page's look comes from the app's stylesheet (tools/gen-hub-style.mjs). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const css = readFileSync(join(import.meta.dirname, "../public/app.css"), "utf8");

test("app.css holds the app's current tokens, buttons and cards (pnpm --filter @kesher/hub build:page)", async () => {
  const gen = (await import(pathToFileURL(join(import.meta.dirname, "../../../tools/gen-hub-style.mjs")).href)) as { expected(): string };
  assert.equal(css, gen.expected(), "run: node tools/gen-hub-style.mjs");
});

test("the hub's own rules use tokens, not colours of their own, and every token they use exists", () => {
  const own = css.slice(css.indexOf("/* app-style:end */")).replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(own, /#[0-9a-fA-F]{3,8}\b/);
  for (const [, name] of css.matchAll(/var\((--[\w-]+)\)/g)) assert.ok(css.includes(`${name}:`), `${name} is not defined`);
});
