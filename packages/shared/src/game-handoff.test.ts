import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { emptyGameHandoff, parseGameHandoff, renderGameHandoffText, type GameHandoffSummary } from "./game-handoff.js";

describe("game-handoff", () => {
  test("emptyGameHandoff returns a valid summary with the three required sections", () => {
    const s = emptyGameHandoff("Arena");
    assert.equal(s.project, "Arena");
    assert.ok(Array.isArray(s.verified));
    assert.ok(Array.isArray(s.open));
    assert.ok(Array.isArray(s.humanPlay));
    assert.equal(s.verified.length, 0);
    assert.equal(s.open.length, 0);
    assert.equal(s.humanPlay.length, 0);
  });

  test("parseGameHandoff normalises a full payload and drops invalid entries", () => {
    const raw = {
      project: "  Arena  ",
      at: "2026-12-10T15:00:00Z",
      verified: [
        { name: "scene loads", ok: true },
        { name: "navmesh builds", ok: false, note: "agent too far" },
        { bad: "entry" },
      ],
      open: [
        { title: "fix door trigger", owner: "engine", priority: "high" },
        { title: "review palette", owner: "ui-ux" },
        { title: "missing field" },
      ],
      humanPlay: [
        { prompt: "run through the arena", success: "no stuck spots" },
        { prompt: "  ", success: "x" },
      ],
      notes: "build 42",
    };
    const s = parseGameHandoff(raw);
    assert.ok(s);
    assert.equal(s.project, "Arena");
    assert.equal(s.at, "2026-12-10T15:00:00Z");
    assert.equal(s.verified.length, 2);
    assert.equal(s.verified[0]!.name, "scene loads");
    assert.equal(s.verified[1]!.ok, false);
    assert.equal(s.verified[1]!.note, "agent too far");
    assert.equal(s.open.length, 2);
    assert.equal(s.open[0]!.owner, "engine");
    assert.equal(s.open[0]!.priority, "high");
    assert.equal(s.open[1]!.owner, "ui-ux");
    assert.equal(s.open[1]!.priority, undefined);
    assert.equal(s.humanPlay.length, 1);
    assert.equal(s.humanPlay[0]!.prompt, "run through the arena");
    assert.equal(s.notes, "build 42");
  });

  test("parseGameHandoff returns undefined for non-object input", () => {
    assert.equal(parseGameHandoff(null), undefined);
    assert.equal(parseGameHandoff("text"), undefined);
    assert.equal(parseGameHandoff(42), undefined);
  });

  test("renderGameHandoffText lists verified checks, open items and unverified human-play items", () => {
    const s: GameHandoffSummary = {
      project: "Arena",
      at: "2026-12-10T15:00:00Z",
      verified: [
        { name: "scene loads", ok: true },
        { name: "navmesh builds", ok: false, note: "agent too far" },
      ],
      open: [
        { title: "fix door trigger", owner: "engine", priority: "high" },
        { title: "review palette", owner: "ui-ux" },
      ],
      humanPlay: [{ prompt: "run through the arena", success: "no stuck spots" }],
      notes: "build 42",
    };
    const text = renderGameHandoffText(s);
    assert.match(text, /^# Handoff: Arena$/m);
    assert.match(text, /^## Verified checks$/m);
    assert.match(text, /✓ scene loads/);
    assert.match(text, /✗ navmesh builds — agent too far/);
    assert.match(text, /^## Open items$/m);
    assert.match(text, /\[engine\] fix door trigger \(high\)/);
    assert.match(text, /\[ui-ux\] review palette/);
    assert.match(text, /^## Unverified human-play items$/m);
    assert.match(text, /run through the arena → success: no stuck spots/);
    assert.match(text, /^## Notes$/m);
    assert.match(text, /build 42/);
  });

  test("renderGameHandoffText shows (none) when a section is empty", () => {
    const s = emptyGameHandoff("Empty");
    const text = renderGameHandoffText(s);
    assert.match(text, /^## Verified checks\n- \(none\)$/m);
    assert.match(text, /^## Open items\n- \(none\)$/m);
    assert.match(text, /^## Unverified human-play items\n- \(none\)$/m);
    assert.doesNotMatch(text, /## Notes/);
  });
});