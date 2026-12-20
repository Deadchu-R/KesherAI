import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { band, CHECKS, cssRules, detect, formatReport, type SourceFile } from "../scripts/unslop";

/**
 * The unslop score (scripts/unslop.ts) of the real sources must not fall below the floor recorded in
 * docs/RESEARCH_LOG.md ("unslop-anything report"); raise the floor when a fix lands, never lower it.
 */
const FLOOR = 11;

function sources(): SourceFile[] {
  const root = fileURLToPath(new URL(".", import.meta.url));
  const out: SourceFile[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(css|tsx?)$/.test(entry.name)) {
        out.push({ path: relative(root, full).split("\\").join("/"), text: readFileSync(full, "utf8") });
      }
    }
  };
  walk(root);
  return out;
}

test("eight checks of 0-3 make a score out of 24", () => {
  assert.equal(CHECKS.length, 8);
  assert.equal(band("gradients", 0), 3);
  assert.equal(band("gradients", 1), 2);
  assert.equal(band("gradients", 11), 0);
  const clean = detect([{ path: "a.css", text: ".x { color: var(--fg); }" }]);
  assert.equal(clean.total, 24);
});

test("each check finds its pattern and skips the allowed ones", () => {
  const report = detect([
    { path: "a.css", text: [
      ".hero { background: linear-gradient(90deg, red, blue); }",
      ".skeleton { background: linear-gradient(90deg, #eee, #ddd); }",
      ".item-card .inner-card { border: 1px solid; }",
      "button.tiny { height: 20px; }",
      ".panel { width: 720px; }",
      ".t { font-size: 13px; border-radius: 6px; }",
    ].join("\n") },
    { path: "B.tsx", text: [
      "const a = <span>✨ Magic</span>;",
      "const s = \"10x faster than before\";",
      "load().catch(() => {});",
      "// ✨ in a comment is fine",
    ].join("\n") },
    { path: "B.test.tsx", text: "const a = '✨';" },
  ]);
  const count = (id: string) => report.findings.filter(f => f.check === id).length;
  assert.equal(count("gradients"), 1);
  assert.equal(count("nested-cards"), 1);
  assert.equal(count("touch-targets"), 1);
  assert.equal(count("website-on-phone"), 1);
  assert.equal(count("raw-values"), 2);
  assert.equal(count("sparkles"), 1);
  assert.equal(count("invented-stats"), 1);
  assert.equal(count("silent-states"), 1);
  assert.match(formatReport(report), /^Score: \d+\/24/);
});

test("css rules keep their line numbers and flatten @media", () => {
  const rules = cssRules("/* c */\n.a { x: 1 }\n@media (max-width: 600px) {\n  .b { y: 2 }\n}\n");
  assert.deepEqual(rules.map(r => [r.selector, r.line]), [[".a", 2], [".b", 4]]);
});

test(`the web app scores at least ${FLOOR}/24`, () => {
  const report = detect(sources());
  if (process.env.UNSLOP_REPORT) console.log(formatReport(report, 8));
  assert.ok(report.total >= FLOOR, formatReport(report));
});
