/**
 * A ratchet on hand-made copies of the shared components (`ui/`): per file, raw `<button>`, card boxes, dialog boxes,
 * checkboxes and `<select>` may only go down. The committed counts are in hand-made-copies-baseline.json; a file that
 * is not there starts at zero. Regenerate it (from the repo root) with:
 *
 *   UPDATE_HAND_MADE=1 node --import tsx --test apps/web/src/hand-made-copies.test.ts
 *
 * The source is parsed, not searched, so comments and strings are never counted. Only plain (lower-case) elements
 * count; `ui/` and test files are skipped.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import ts from "typescript";

const UPDATE = "UPDATE_HAND_MADE=1 node --import tsx --test apps/web/src/hand-made-copies.test.ts";
const USE = {
  button: "raw <button>: use Button (ui/Button) or IconButton (ui/IconButton)",
  card: "hand-made card box: use Card (ui/Look)",
  dialog: "hand-made role=dialog/alertdialog box: use Dialog (ui/Dialog)",
  checkbox: "raw checkbox: use Switch (ui/Switch) for a setting (a choice in a list may stay: regenerate the baseline)",
  select: "raw <select>: use Select (ui/Select)",
};
type Kind = keyof typeof USE;
type Counts = Record<string, Partial<Record<Kind, number>>>;

const BOXES = new Set(["div", "section", "article", "aside", "li", "form", "details"]);

/** Every string written inside an attribute's value: `"a"`, `{x ? "a" : "b"}`, the text parts of a template. */
function strings(node: ts.Node | undefined, out: string[] = []): string[] {
  if (!node) return out;
  if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) out.push(node.text);
  ts.forEachChild(node, (child) => void strings(child, out));
  return out;
}

function count(path: string, source: string): Partial<Record<Kind, number>> {
  const found: Partial<Record<Kind, number>> = {};
  const add = (kind: Kind) => (found[kind] = (found[kind] ?? 0) + 1);
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const walk = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(file);
      const attr = (name: string) => strings(node.attributes.properties.find(
        (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(file) === name)?.initializer);
      if (tag === "button") add("button");
      if (tag === "select") add("select");
      if (tag === "input" && attr("type").includes("checkbox")) add("checkbox");
      if (/^[a-z]/.test(tag) && attr("role").some((r) => r === "dialog" || r === "alertdialog")) add("dialog");
      // "card", "hm-card", "gpu-card"; not "cards" or "card-head".
      if (BOXES.has(tag) && attr("className").some((s) => s.split(/\s+/).some((c) => /(^|-)card$/.test(c)))) add("card");
    }
    ts.forEachChild(node, walk);
  };
  walk(file);
  return found;
}

test("the counter sees each kind and skips comments, strings and shared components", () => {
  const source = `// <button>
    const s = "<select>";
    const a = <div className={\`card \${x}\`} role={y ? "alertdialog" : "dialog"}>{/* <button /> */}
      <button /><select /><input type="checkbox" /><input type="text" />
      <section className="gpu-card" /><div className="card-head cards" /><Card className="card" /><Button /></div>;`;
  assert.deepEqual(count("a.tsx", source), { card: 2, dialog: 1, button: 1, select: 1, checkbox: 1 });
});

test("no file has more hand-made copies than the baseline", (t) => {
  const root = new URL(".", import.meta.url);
  const baselineUrl = new URL("./hand-made-copies-baseline.json", root);
  const now: Counts = {};
  const files = readdirSync(root, { recursive: true, encoding: "utf8" })
    .map((name) => name.replaceAll("\\", "/"))
    .filter((name) => name.endsWith(".tsx") && !name.endsWith(".test.tsx") && !name.startsWith("ui/"))
    .sort();
  for (const name of files) {
    const found = count(name, readFileSync(new URL(name, root), "utf8"));
    if (Object.keys(found).length) now[name] = found;
  }
  if (process.env.UPDATE_HAND_MADE) {
    // One file per line, so two branches rarely conflict.
    const lines = Object.entries(now).map(([name, found]) => `${JSON.stringify(name)}: ${JSON.stringify(found)}`);
    writeFileSync(baselineUrl, `{\n${lines.join(",\n")}\n}\n`);
  }
  const baseline = JSON.parse(readFileSync(baselineUrl, "utf8")) as Counts;
  const up: string[] = [];
  let down = 0;
  for (const name of new Set([...Object.keys(now), ...Object.keys(baseline)])) {
    for (const kind of Object.keys(USE) as Kind[]) {
      const have = now[name]?.[kind] ?? 0;
      const allowed = baseline[name]?.[kind] ?? 0;
      if (have > allowed) up.push(`${name}: ${have}, was ${allowed}. ${USE[kind]}`);
      down += Math.max(0, allowed - have);
    }
  }
  const how = `When a count goes down (or a file is renamed), update the baseline: ${UPDATE}`;
  if (down) t.diagnostic(`${down} fewer than the baseline. ${how}`);
  assert.ok(up.length === 0, `New hand-made copies of shared components:\n${up.join("\n")}\n${how}`);
});
