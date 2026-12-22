import assert from "node:assert/strict";
import { test } from "node:test";
import { CLAUDE_DEFAULTS, CLAUDE_SMALL_MODEL, pickClaudeModel } from "./claude-code.js";

const s = { model: "opus", cheapSmall: true };
const t = (title: string, allowedPaths: string[], maxFiles = 6) => ({ title, allowedPaths, maxFiles });

test("docs-only paths get the small model at low effort", () => {
  const r = pickClaudeModel(t("Update plan", ["docs/VISION.md", "docs\\research/x.md"]), s);
  assert.deepEqual(r, { model: CLAUDE_SMALL_MODEL, effort: "low", small: true });
});

test("one file or maxFiles 1 is small", () => {
  assert.equal(pickClaudeModel(t("Fix bug", ["packages/core/src/a.ts"]), s).small, true);
  assert.equal(pickClaudeModel(t("Fix bug", ["packages/core/src", "apps/web"], 1), s).small, true);
});

test("style wording with few files is small", () => {
  assert.equal(pickClaudeModel(t("Fix typo in labels", ["apps/web/src", "apps/desktop"], 2), s).small, true);
  assert.equal(pickClaudeModel(t("Fix typo in labels", ["apps/web/src", "apps/desktop"], 5), s).small, false);
});

test("multi-file work keeps the configured model", () => {
  assert.deepEqual(pickClaudeModel(t("Refactor", ["packages/core/src/", "packages/shared/src/"]), s), { model: "opus", small: false });
  assert.equal(pickClaudeModel(t("Refactor", ["packages/core/src/*.ts"], 4), s).small, false);
});

test("the switch off, and the default on", () => {
  assert.equal(pickClaudeModel(t("Docs", ["docs/a.md"]), { model: "opus", cheapSmall: false }).small, false);
  assert.equal(CLAUDE_DEFAULTS.cheapSmall, true);
});

test("a big task gets the configured model and effort; empty effort passes none", () => {
  const big = t("Fix bug", ["packages/core/src", "apps/web"]);
  assert.deepEqual(pickClaudeModel(big, CLAUDE_DEFAULTS), { model: "sonnet", effort: "medium", small: false });
  assert.deepEqual(pickClaudeModel(big, { model: "", effort: "", cheapSmall: true }), { model: "", small: false });
});
