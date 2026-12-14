import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  type KesherPageSnapshot,
  type SnapshotMeta,
  serializeSnapshot,
  makeEmptySnapshot,
  registerSnapshotEntry,
  resolveSnapshotUid,
  findUidByLocator,
} from "./page-snapshot.js";

const META: SnapshotMeta = {
  url: "https://example.com/settings",
  viewportWidth: 1280,
  viewportHeight: 800,
  scrollX: 0,
  scrollY: 120,
  scrollHeight: 2400,
};

function sampleSnapshot(): KesherPageSnapshot {
  const snap = makeEmptySnapshot(META);
  snap.roots = [
    {
      role: "nav",
      name: "Main",
      uid: "e0",
      children: [
        { role: "link", name: "Profile", uid: "e1" },
        { role: "button", name: "Billing", uid: "e2", attrs: { expanded: false } },
      ],
    },
    {
      role: "main",
      name: "",
      uid: "e3",
      children: [
        { role: "textbox", name: "API Endpoint", uid: "e4", attrs: { value: "http://127.0.0.1:8080" } },
        { role: "checkbox", name: "Local Mode", uid: "e5", attrs: { checked: true } },
        { role: "button", name: "Save", uid: "e6", attrs: { primary: true } },
      ],
    },
  ];
  registerSnapshotEntry(snap, "e1", {
    locator: { css: "#profile-link", backendId: "101" },
    bbox: { x: 16, y: 24, width: 64, height: 24 },
  });
  registerSnapshotEntry(snap, "e6", {
    locator: { css: "button.save", frameId: "main" },
    bbox: { x: 600, y: 720, width: 96, height: 32 },
  });
  return snap;
}

describe("KesherPageSnapshot", () => {
  it("serializes to compact indented text with header and nested nodes", () => {
    const text = serializeSnapshot(sampleSnapshot());
    const lines = text.split("\n");
    assert.equal(lines[0], "[url] https://example.com/settings | [viewport] 1280x800 | [scroll] 120/2400");
    assert.equal(lines[1], "- nav \"Main\" [uid=e0]");
    assert.equal(lines[2], "  - link \"Profile\" [uid=e1]");
    assert.equal(lines[3], "  - button \"Billing\" [uid=e2, expanded=false]");
    assert.equal(lines[4], "- main [uid=e3]");
    assert.ok(lines.some((l) => l.includes("checkbox \"Local Mode\" [uid=e5, checked]")));
    assert.ok(lines.some((l) => l.includes("button \"Save\" [uid=e6, primary]")));
  });

  it("omits empty names and skips false/undefined attributes", () => {
    const snap = makeEmptySnapshot(META);
    snap.roots = [{ role: "separator", name: "", uid: "e9", attrs: { disabled: false, title: undefined } }];
    const text = serializeSnapshot(snap);
    assert.equal(text.split("\n")[1], "- separator [uid=e9, disabled=false]");
  });

  it("resolves a registered uid back to its locator and bbox", () => {
    const snap = sampleSnapshot();
    const entry = resolveSnapshotUid(snap, "e6");
    assert.ok(entry);
    assert.equal(entry.locator.css, "button.save");
    assert.equal(entry.locator.frameId, "main");
    assert.deepEqual(entry.bbox, { x: 600, y: 720, width: 96, height: 32 });
  });

  it("returns undefined for unknown uids", () => {
    assert.equal(resolveSnapshotUid(sampleSnapshot(), "e999"), undefined);
  });

  it("finds a uid by css+frame reverse lookup", () => {
    const snap = sampleSnapshot();
    assert.equal(findUidByLocator(snap, "button.save", "main"), "e6");
    assert.equal(findUidByLocator(snap, "#profile-link"), "e1");
    assert.equal(findUidByLocator(snap, "#profile-link", "other"), undefined);
    assert.equal(findUidByLocator(snap, "missing"), undefined);
  });
});