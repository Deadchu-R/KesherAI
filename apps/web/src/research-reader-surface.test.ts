import assert from "node:assert/strict";
import { test } from "node:test";
import { parseReader, readerFromResult, statusText } from "./research-reader-surface";

const RAW = { settings: { on: true, intervalHours: 3, prefix: "KesherAI research:", planOn: true, planPrefix: "KesherAI plan:", targetDir: "" }, status: "sign-in-needed", results: [{ reqId: 2, title: "Sync", at: 5, file: "docs/research/x.md", tasks: 3 }, { bad: true }], running: false, pane: true, targetName: "kesherai" };

test("research reader: the state is checked before anything shows it", () => {
  const d = parseReader(RAW)!;
  assert.equal(d.status, "sign-in-needed");
  assert.deepEqual(d.results, [{ reqId: 2, title: "Sync", at: 5, file: "docs/research/x.md", tasks: 3 }]);
  assert.equal(parseReader({ ...RAW, status: "weird" }), undefined);
  assert.equal(parseReader(null), undefined);
});

test("research reader: the status words, in both languages, and the chat item", () => {
  const d = parseReader(RAW)!;
  assert.equal(statusText(d).en, "Sign-in needed");
  assert.match(statusText(d).he, /להתחבר/);
  assert.equal(statusText({ ...d, pane: false }).en, "Needs the desktop app's browser");
  assert.equal(statusText({ ...d, running: true }).en, "Reading now…");
  assert.equal(statusText({ ...d, status: "signed-in" }).en, "Signed in, reading on schedule");
  const it = readerFromResult("research_reader_status", true, { surface: { kind: "research-reader", data: RAW } });
  assert.equal(it?.kind, "research-reader");
  assert.equal(readerFromResult("other", true, { surface: { kind: "research-reader", data: RAW } }), undefined);
  assert.equal(readerFromResult("research_reader_status", true, { surface: { kind: "tours", data: RAW } }), undefined);
});
