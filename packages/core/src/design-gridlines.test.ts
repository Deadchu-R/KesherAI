import { test } from "node:test";
import assert from "node:assert/strict";
import { ALIGN_PROBE_JS, analyzeAlignment, clusterLines, formatAlignment, type ProbeRow } from "./design-gridlines.js";

const row = (item: string, o: Partial<ProbeRow>): ProbeRow => ({ group: "nav.sidebar#0", item, ...o });

test("clusterLines: values within the tolerance are one line, most used first", () => {
  assert.deepEqual(clusterLines([12, 12.4, 13, 40, 12]), [
    { at: 12.5, n: 4 },
    { at: 40, n: 1 },
  ]);
});

test("analyzeAlignment: rows on their lines have no misses", () => {
  const rows = [row("a", { leading: 12, icon: 20, label: 36, vcenter: 0 }), row("b", { leading: 12.5, icon: 20, label: 36, vcenter: -0.5 }), row("c", { leading: 12, icon: 20.5, label: 35.5, vcenter: 1 })];
  const r = analyzeAlignment("Home.dc.html", "desktop", rows);
  assert.equal(r.misses.length, 0);
  assert.deepEqual(r.groups[0]!.guides, { leading: [12], icon: [20], label: [36] });
});

test("analyzeAlignment: a label 3 px off is a miss, an indented level is its own line", () => {
  const rows = [row("a", { leading: 12, label: 36 }), row("b", { leading: 12, label: 36 }), row("off", { leading: 12, label: 39 }), row("nested", { leading: 32, label: 56 })];
  const r = analyzeAlignment("Home.dc.html", "desktop", rows);
  assert.deepEqual(
    r.misses.map((m) => [m.item, m.kind, m.delta]),
    [["off", "label", 3]],
  );
  assert.deepEqual(r.groups[0]!.guides.leading, [12, 32]);
  assert.match(formatAlignment(r), /1 miss in 1 group\n {2}nav\.sidebar#0 \| off \| label \+3px/);
});

test("analyzeAlignment: off-centre content misses the vertical centre; a group of one row is skipped", () => {
  const rows = [row("a", { vcenter: 0 }), row("low", { vcenter: 2 }), { group: "header#1", item: "solo", leading: 99 }];
  const r = analyzeAlignment("Home.dc.html", "phone", rows);
  assert.deepEqual(
    r.misses.map((m) => [m.item, m.kind]),
    [["low", "vcenter"]],
  );
  assert.equal(r.groups.length, 1);
});

test("ALIGN_PROBE_JS is one expression the page can evaluate", () => {
  assert.doesNotThrow(() => new Function(`return ${ALIGN_PROBE_JS.replace(/\)\(\)$/, ")")}`));
});
