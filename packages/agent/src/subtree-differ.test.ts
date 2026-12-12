import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  budgetSnapshot,
  buildHashMap,
  hashSubtree,
  parseSnapshot,
  type SnapshotNode,
} from "./subtree-differ.js";

describe("hashSubtree", () => {
  it("returns the same hash for identical nodes", () => {
    const a: SnapshotNode = { role: "button", name: "Save", uid: "e1" };
    const b: SnapshotNode = { role: "button", name: "Save", uid: "e1" };
    assert.equal(hashSubtree(a), hashSubtree(b));
  });

  it("returns different hashes when attrs differ", () => {
    const a: SnapshotNode = { role: "checkbox", name: "Dark", attrs: { checked: true } };
    const b: SnapshotNode = { role: "checkbox", name: "Dark", attrs: { checked: false } };
    assert.notEqual(hashSubtree(a), hashSubtree(b));
  });

  it("includes child structure in the hash", () => {
    const a: SnapshotNode = { role: "nav", children: [{ role: "link", name: "A" }] };
    const b: SnapshotNode = { role: "nav", children: [{ role: "link", name: "B" }] };
    assert.notEqual(hashSubtree(a), hashSubtree(b));
  });
});

describe("buildHashMap", () => {
  it("indexes every node that has a uid", () => {
    const root: SnapshotNode = {
      role: "root",
      children: [
        { role: "nav", uid: "e0", children: [{ role: "link", uid: "e1", name: "Home" }] },
        { role: "main", uid: "e2" },
      ],
    };
    const m = buildHashMap(root);
    assert.equal(m.size, 3);
    assert.ok(m.has("e0"));
    assert.ok(m.has("e1"));
    assert.ok(m.has("e2"));
  });
});

describe("parseSnapshot", () => {
  it("parses indented lines into a tree", () => {
    const text = `- nav "Main"
  - link "Profile" [uid=e1]
  - button "Billing" [uid=e2, expanded=false]
- main
  - textbox "API Endpoint" [uid=e3, value="http://127.0.0.1:8080"]`;
    const root = parseSnapshot(text);
    assert.equal(root.children?.length, 2);
    assert.equal(root.children![0].role, "nav");
    assert.equal(root.children![0].children?.length, 2);
    assert.equal(root.children![0].children![1].attrs?.expanded, "false");
    assert.equal(root.children![1].children![0].attrs?.value, '"http://127.0.0.1:8080"');
  });

  it("handles boolean attrs without values", () => {
    const root = parseSnapshot(`- button "Save" [uid=e5, primary]`);
    assert.equal(root.children![0].attrs?.primary, true);
  });
});

describe("budgetSnapshot", () => {
  it("collapses unchanged subtrees", () => {
    const prev: SnapshotNode = {
      role: "root",
      children: [
        { role: "nav", uid: "e0", name: "Main", children: [{ role: "link", uid: "e1", name: "Home" }] },
        { role: "main", uid: "e2", name: "Content" },
      ],
    };
    const prevHashes = buildHashMap(prev);
    const next: SnapshotNode = {
      role: "root",
      children: [
        { role: "nav", uid: "e0", name: "Main", children: [{ role: "link", uid: "e1", name: "Home" }] },
        { role: "main", uid: "e2", name: "Updated content" },
      ],
    };
    const result = budgetSnapshot(next, { maxTokens: 5000, prevHashes });
    assert.ok(result.collapsedCount >= 1, `expected at least 1 collapsed, got ${result.collapsedCount}`);
    assert.ok(result.text.includes("unchanged"), "output should contain unchanged marker");
    assert.ok(!result.text.includes('"Updated content"') === false, "changed node must appear");
  });

  it("stays within the token ceiling", () => {
    const big: SnapshotNode = {
      role: "root",
      children: Array.from({ length: 200 }, (_, i) => ({
        role: "listitem",
        name: `Item number ${i} with a long description to burn tokens`,
        uid: `e${i}`,
        inViewport: i < 5,
      })),
    };
    const result = budgetSnapshot(big, { maxTokens: 200 });
    assert.ok(result.tokensUsed <= 200 + 50, `tokens ${result.tokensUsed} exceeded ceiling 200 (with margin)`);
    assert.ok(result.summarizedCount > 0, "offscreen items should be summarized");
  });

  it("keeps viewport interactive nodes even when over budget", () => {
    const root: SnapshotNode = {
      role: "root",
      children: [
        { role: "button", name: "Critical", uid: "e0", inViewport: true },
        ...Array.from({ length: 100 }, (_, i) => ({
          role: "paragraph",
          name: `Filler paragraph ${i} with lots of text to consume budget quickly`,
          uid: `f${i}`,
          inViewport: false,
        })),
      ],
    };
    const result = budgetSnapshot(root, { maxTokens: 100 });
    assert.ok(result.text.includes("Critical"), "viewport interactive node must survive");
  });

  it("returns updated hashes for the next turn", () => {
    const root: SnapshotNode = { role: "root", children: [{ role: "div", uid: "e0" }] };
    const r = budgetSnapshot(root, { maxTokens: 1000 });
    assert.ok(r.hashes.has("e0"));
  });
});