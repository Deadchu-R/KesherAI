import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { applyAppearance, saveAppearance } from "./appearance.js";

test("a theme save cannot repaint a more recent glass preview", async (t) => {
  const colors = new Map<string, string>();
  const style = {
    [Symbol.iterator]: () => colors.keys(),
    setProperty: (key: string, value: string) => colors.set(key, value),
    removeProperty: (key: string) => colors.delete(key),
  };
  const root = { dataset: { preset: "", glass: "" }, style };
  const cached = new Map<string, string>();
  const stub = (key: string, value: unknown) => {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  };
  stub("localStorage", {
    getItem: (key: string) => cached.get(key) ?? null,
    setItem: (key: string, value: string) => cached.set(key, value),
  });
  stub("CSS", { supports: () => true });
  stub("document", {
    documentElement: root,
    body: { style: {} },
    head: { appendChild: () => undefined },
    getElementById: () => null,
    createElement: () => ({}),
    querySelector: () => null,
  });
  const replies: Array<(response: Response) => void> = [];
  t.mock.method(globalThis, "fetch", () => new Promise<Response>((resolve) => { replies.push(resolve); }));

  const first = saveAppearance({ preset: "kesher-light" });
  assert.equal(root.dataset.preset, "kesher-light");
  await Promise.resolve();

  const preview = { preset: "liquid-glass", glass: "tinted" } as const;
  applyAppearance(preview);
  const second = saveAppearance(preview);
  assert.equal(root.dataset.glass, "tinted");
  assert.match(colors.get("--bg") ?? "", /^oklch\(/);
  assert.equal(replies.length, 1);

  replies[0]!(Response.json({ appearance: { preset: "kesher-light" }, canUndo: true }));
  await first;
  assert.equal(root.dataset.preset, "liquid-glass");
  assert.equal(root.dataset.glass, "tinted");
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(replies.length, 2);

  replies[1]!(Response.json({ appearance: preview, canUndo: true }));
  await second;
  assert.deepEqual(JSON.parse(cached.get("kesher.look") ?? "{}"), preview);

  const bootVars = new Map<string, string>();
  const bootGuard = readFileSync(new URL("../public/boot-guard.js", import.meta.url), "utf8");
  runInNewContext(bootGuard, {
    localStorage: { getItem: (key: string) => cached.get(key) },
    document: {
      documentElement: { style: { setProperty: (key: string, value: string) => bootVars.set(key, value) } },
      querySelector: () => null,
    },
    window: { addEventListener: () => undefined },
    setTimeout: () => undefined,
  });
  assert.match(bootVars.get("--boot-background") ?? "", /^linear-gradient\(/);
});
