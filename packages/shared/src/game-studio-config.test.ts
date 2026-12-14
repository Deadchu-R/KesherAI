import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { GameStudioConfig } from "./game-studio-config.js";
import {
  checkAgentArtifacts,
  checkPathRules,
  extractLargeDocSections,
  gateRequirements,
  isStudioRigor,
} from "./game-studio-config.js";

const baseCfg = (rigor: "minimal" | "standard" | "full"): GameStudioConfig => ({
  engine: "unity",
  rigor,
  pathRules: [
    { path: "Assets/", minRigor: "standard", message: "no Assets writes at this rigor" },
    { path: "Content/", minRigor: "full", message: "Content locked below full" },
  ],
  expectedArtifacts: [
    { pattern: ".cs", label: "script file", requiredAtMinimal: true },
    { pattern: ".meta", label: "meta sidecar" },
  ],
  largeDocLineThreshold: 5,
});

describe("GameStudioConfig gate requirements", () => {
  test("minimal enforces only requiredAtMinimal artifacts and skips standard/full path rules", () => {
    const gate = gateRequirements(baseCfg("minimal"));
    assert.equal(gate.enforcedPathRules.length, 0);
    assert.equal(gate.requiredArtifacts.length, 1);
    assert.equal(gate.requiredArtifacts[0].label, "script file");
    assert.equal(gate.optionalArtifacts.length, 1);
    assert.equal(gate.optionalArtifacts[0].label, "meta sidecar");
  });

  test("full enforces every path rule and every expected artifact", () => {
    const gate = gateRequirements(baseCfg("full"));
    assert.equal(gate.enforcedPathRules.length, 2);
    assert.equal(gate.requiredArtifacts.length, 2);
    assert.equal(gate.optionalArtifacts.length, 0);
  });

  test("isStudioRigor accepts only the three levels", () => {
    assert.equal(isStudioRigor("minimal"), true);
    assert.equal(isStudioRigor("standard"), true);
    assert.equal(isStudioRigor("full"), true);
    assert.equal(isStudioRigor("extreme"), false);
    assert.equal(isStudioRigor(undefined), false);
  });
});

describe("checkAgentArtifacts flags missing outputs", () => {
  test("missing required artifact is reported even at minimal rigor", () => {
    const result = checkAgentArtifacts(baseCfg("minimal"), []);
    assert.equal(result.missingRequired.length, 1);
    assert.equal(result.missingRequired[0].label, "script file");
  });

  test("optional artifact missing at minimal is not required", () => {
    const result = checkAgentArtifacts(baseCfg("minimal"), ["Player.cs"]);
    assert.equal(result.missingRequired.length, 0);
    assert.equal(result.missingOptional.length, 1);
    assert.equal(result.missingOptional[0].label, "meta sidecar");
  });

  test("full rigor fails when any expected artifact is absent", () => {
    const result = checkAgentArtifacts(baseCfg("full"), ["Player.cs"]);
    assert.equal(result.missingRequired.length, 1);
    assert.equal(result.missingRequired[0].label, "meta sidecar");
  });

  test("all artifacts present yields no missing entries", () => {
    const result = checkAgentArtifacts(baseCfg("full"), ["Player.cs", "Player.cs.meta"]);
    assert.equal(result.missingRequired.length, 0);
    assert.equal(result.missingOptional.length, 0);
  });
});

describe("checkPathRules respects rigor thresholds", () => {
  test("standard rigor flags Assets but not Content", () => {
    const violations = checkPathRules(baseCfg("standard"), ["Assets/Player.cs", "Docs/readme.md"]);
    assert.equal(violations.length, 1);
    assert.equal(violations[0].path, "Assets/");
  });

  test("full rigor flags both Assets and Content touches", () => {
    const violations = checkPathRules(baseCfg("full"), ["Content/Map.umap", "Assets/X.cs"]);
    assert.equal(violations.length, 2);
  });

  test("minimal rigor does not flag any path rule", () => {
    const violations = checkPathRules(baseCfg("minimal"), ["Assets/X.cs", "Content/Y.umap"]);
    assert.equal(violations.length, 0);
  });
});

describe("extractLargeDocSections reads headings up to the threshold", () => {
  const doc = ["# Intro", "text", "## Setup", "more", "### Detail", "line", "## Later", "past"].join("\n");

  test("headings are extracted with line numbers and levels", () => {
    const sections = extractLargeDocSections({ ...baseCfg("full"), largeDocLineThreshold: 100 }, doc);
    assert.equal(sections.length, 4);
    assert.deepEqual(sections[0], { title: "Intro", line: 1, level: 1 });
    assert.deepEqual(sections[1], { title: "Setup", line: 3, level: 2 });
    assert.deepEqual(sections[2], { title: "Detail", line: 5, level: 3 });
    assert.deepEqual(sections[3], { title: "Later", line: 7, level: 2 });
  });

  test("threshold stops scanning beyond the configured line count", () => {
    const cfg = baseCfg("full");
    cfg.largeDocLineThreshold = 4;
    const sections = extractLargeDocSections(cfg, doc);
    assert.equal(sections.length, 2);
    assert.equal(sections[1].title, "Setup");
  });

  test("empty document yields no sections", () => {
    assert.equal(extractLargeDocSections(baseCfg("full"), "").length, 0);
  });
});