import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseWorkListItems, summarize, slugify, makeTitle } from "./worklist-items.mjs";

const DOC = [
  "# Work list",
  "## Now (plan)",
  "- ✅ 08.12 cat 0a – אוטונומיה Weekly schedule done. More text after.",
  "- ⬜ 14.12 cat 12 – מודלים Code-model picks skip base models: extend the list.",
  "- 🟨 no marker here, partial.",
  "- 👤 not an item",
  "## Backlog 2 – Like Claude: Chat and UI",
  "- ⬜ Dark mode for the chat.",
  "- ⬜ Dark mode for the chat.",
  "- ✅",
  "",
].join("\n");

test("parses status, category, Hebrew name, date and title", () => {
  const items = parseWorkListItems(DOC);
  assert.equal(items.length, 6);
  assert.equal(items[0].category, "0a");
  assert.equal(items[0].categoryName, "אוטונומיה");
  assert.equal(items[0].status, "done");
  assert.equal(items[0].date, "08.12");
  assert.equal(items[0].title, "Weekly schedule done.");
  assert.equal(items[0].line, 3);
  assert.equal(items[1].category, "12");
  assert.equal(items[1].categoryName, "מודלים");
  assert.equal(items[2].category, "unassigned");
  assert.equal(items[2].status, "partial");
});

test("backlog sections map to their category; ids are unique and stable", () => {
  const items = parseWorkListItems(DOC);
  assert.equal(items[3].category, "2");
  assert.notEqual(items[3].id, items[4].id);
  assert.equal(items[3].id, parseWorkListItems(DOC)[3].id);
  assert.ok(items[3].id.startsWith("2/backlog-2-like-claude"));
});

test("tolerates odd input and long titles", () => {
  assert.deepEqual(parseWorkListItems(undefined), []);
  assert.deepEqual(parseWorkListItems(null), []);
  assert.equal(parseWorkListItems("- ⬜").length, 1);
  assert.ok(makeTitle("x".repeat(300)).length <= 120);
  assert.equal(slugify("שלום עולם!"), "שלום-עולם");
});

test("summary counts", () => {
  const s = summarize(parseWorkListItems(DOC));
  assert.equal(s.total, 6);
  assert.equal(s.unassigned, 1);
  assert.equal(s.byCategory["0a"].done, 1);
});

test("live WORK_LIST.md returns items; ratchet exit codes", () => {
  const script = fileURLToPath(new URL("./worklist-items.mjs", import.meta.url));
  const r = spawnSync(process.execPath, [script, "--json"], { encoding: "utf8", maxBuffer: 1 << 26 });
  assert.equal(r.status, 0);
  assert.ok(JSON.parse(r.stdout).length > 0);
  assert.equal(spawnSync(process.execPath, [script, "--check-unassigned", "0"]).status, 1);
  assert.equal(spawnSync(process.execPath, [script, "--check-unassigned", "100000"]).status, 0);
});
