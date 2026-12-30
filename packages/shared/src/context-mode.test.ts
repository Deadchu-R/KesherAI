import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  CONTEXT_MODE_AGENTS,
  CONTEXT_MODE_PINNED_VERSION,
  CONTEXT_MODE_TASKS,
  contextModeInstallSteps,
  contextModeOpencodeConfig,
  contextModeReport,
  contextModeSaving,
  contextModeTotals,
  type ContextModeMeasurement,
} from "./context-mode.js";

const measurement: ContextModeMeasurement = {
  agent: "claude-code",
  task: "Fix a typo in one docs file.",
  withTokens: 800,
  withoutTokens: 1000,
};

describe("context-mode install steps", () => {
  test("the three required agents are listed, Gemini CLI optional", () => {
    assert.deepEqual([...CONTEXT_MODE_AGENTS], ["claude-code", "codex", "opencode"]);
  });

  test("Claude Code installs from the marketplace, pinned", () => {
    const steps = contextModeInstallSteps("claude-code");
    assert.equal(steps[0], "/plugin marketplace add mksglu/context-mode");
    assert.match(steps[1] ?? "", new RegExp(`context-mode@context-mode@${CONTEXT_MODE_PINNED_VERSION.replace(".", "\\.")}`));
  });

  test("Codex installs from the marketplace, pinned", () => {
    assert.deepEqual(contextModeInstallSteps("codex"), [
      `codex plugin marketplace add mksglu/context-mode@${CONTEXT_MODE_PINNED_VERSION}`,
    ]);
  });

  test("OpenCode adds the plugin line to opencode.json", () => {
    assert.equal(contextModeOpencodeConfig(), '"plugin": ["context-mode"]');
    assert.match(contextModeInstallSteps("opencode")[0] ?? "", /opencode\.json/);
  });

  test("Gemini CLI is optional", () => {
    assert.match(contextModeInstallSteps("gemini-cli")[0] ?? "", /Optional/);
  });
});

describe("context-mode token measurement", () => {
  test("saving is without minus with, as a percent of without", () => {
    assert.deepEqual(contextModeSaving(measurement), { saved: 200, percent: 20 });
  });

  test("a run that uses more shows a negative saving", () => {
    assert.deepEqual(contextModeSaving({ ...measurement, withTokens: 1200 }), { saved: -200, percent: -20 });
  });

  test("no tokens without means no percent", () => {
    assert.deepEqual(contextModeSaving({ ...measurement, withTokens: 0, withoutTokens: 0 }), { saved: 0, percent: 0 });
  });

  test("totals sum the pairs", () => {
    const t = contextModeTotals([measurement, { ...measurement, agent: "codex", withTokens: 400, withoutTokens: 500 }]);
    assert.deepEqual(t, { withTokens: 1200, withoutTokens: 1500, saved: 300, percent: 20 });
  });

  test("the report is a table with a total row", () => {
    const report = contextModeReport([measurement]);
    assert.match(report, /^\| Agent \| Task \| With \| Without \| Saved \| Saving \|$/m);
    assert.match(report, /\| claude-code \| Fix a typo in one docs file\. \| 800 \| 1000 \| 200 \| 20% \|/);
    assert.match(report, /\| \*\*Total\*\* \| {2}\| \*\*800\*\* \| \*\*1000\*\* \| \*\*200\*\* \| \*\*20%\*\* \|/);
  });

  test("the report is empty with no measurements", () => {
    assert.equal(contextModeReport([]), "");
  });

  test("the measurement tasks are small and real", () => {
    assert.ok(CONTEXT_MODE_TASKS.length >= 2 && CONTEXT_MODE_TASKS.length <= 3);
  });
});
