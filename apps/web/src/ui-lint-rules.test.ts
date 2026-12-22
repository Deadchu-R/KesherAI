/**
 * CI for the four UI rules from the text-overflow + RTL research (2026-12-05): ESLint (its own
 * Linter, with the rules from ui-lint-rules.ts) must fail on a raw leaf margin, on flex
 * row-reverse / column-reverse, on a physical left/right class and on a truncation wrapper that
 * encloses a link, button or input — and every interface file must stay free of them, so a
 * violation in the code fails `pnpm test`.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Linter } from "eslint";
import tseslint from "typescript-eslint";
import { uiLintRules } from "./ui-lint-rules";

const RULES = {
  "kesher-ui/no-raw-leaf-margin": "error",
  "kesher-ui/no-reverse-flex": "error",
  "kesher-ui/no-physical-direction-classes": "error",
  "kesher-ui/no-truncation-around-focusables": "error",
} as const;

const linter = new Linter({ configType: "flat" });

const config = {
  // Flat config lints only .js/.mjs/.cjs unless a `files` pattern says otherwise — without this,
  // every .tsx file comes back "No matching configuration found" and no rule ever runs.
  files: ["**/*.ts", "**/*.tsx"],
  // This config knows only the four rules, so a file's legitimate `eslint-disable-next-line
  // no-restricted-syntax` (a rule of the root config) would look unused and fail the scan for no reason.
  linterOptions: { reportUnusedDisableDirectives: "off" },
  plugins: { "kesher-ui": { rules: uiLintRules } },
  rules: RULES,
  languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true }, sourceType: "module" } },
} as unknown as Linter.Config;

// Run ESLint with the four rules over one snippet; these messages are what CI has to produce.
const lint = (code: string, name = "Fixture.tsx"): Linter.LintMessage[] => linter.verify(code, config, name);

test("ESLint fails on each of the four patterns", () => {
  const messages = lint(`
export const Bad = () => (
  <div>
    <span style={{ marginTop: 8 }}>leaf margin</span>
    <div className="flex-row-reverse">reversed</div>
    <div className="ml-4">physical side</div>
    <div className="truncate"><a href="#x">link</a></div>
  </div>
);
`);
  const ids = messages.map((m) => m.ruleId);
  for (const id of Object.keys(RULES)) assert.ok(ids.includes(id), `${id} must fail, got: ${ids.filter(Boolean).join(", ") || "no errors"}`);
});

test("compliant markup stays clean", () => {
  const messages = lint(`
export const Good = () => (
  <div className="stack">
    <p className="muted" style={{ margin: 0 }}>a zero reset is not spacing</p>
    <span style={{ marginInlineStart: "auto" }}>a logical margin is fine</span>
    <div className="pl-main cc-left">words that only look physical</div>
    <button type="button" className="truncate">the focusable itself may truncate</button>
    <div className="row"><span className="ell">plain text only</span></div>
  </div>
);
`);
  assert.deepEqual(messages.map((m) => `${m.line}: ${m.ruleId} ${m.message}`), []);
});

test("every interface file is free of the four patterns", () => {
  const dir = fileURLToPath(new URL(".", import.meta.url));
  const files: string[] = [];
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".tsx")) files.push(full);
    }
  };
  walk(dir);
  // The walk must really find the interface (a silent empty list would pass anything).
  assert.ok(files.length > 300, `found ${files.length} .tsx files under ${dir}`);
  const violations: string[] = [];
  for (const file of files) {
    for (const m of lint(readFileSync(file, "utf8"), file)) violations.push(`${file.slice(dir.length)}:${m.line} ${m.ruleId}: ${m.message}`);
  }
  assert.deepEqual(violations, []);
});
