import assert from "node:assert/strict";
import { test } from "node:test";
import { agoWords, formBody, gcodeFromResult, gcodeLine, openLink, EMPTY_FORM } from "./gemini-code-page";

const PR = { taskId: "t-1", url: "https://github.com/o/r/pull/7" };

test("openLink: the task's PR, else its branch on the same repository, else nothing", () => {
  assert.equal(openLink("gem/t-1-x", "t-1", [PR]), "https://github.com/o/r/pull/7");
  assert.equal(openLink("gem/t-2-x", "t-2", [PR]), "https://github.com/o/r/tree/gem/t-2-x");
  assert.equal(openLink("gem/t-2-x", "t-2", []), undefined);
  assert.equal(openLink("gem/../x", "t-2", [PR]), undefined);
  assert.equal(openLink("gem/t-2-x", "t-2", [{ taskId: "z", url: "javascript:alert(1)" }]), undefined);
});

test("formBody splits the paths, dedupes and keeps the file count in range", () => {
  const b = formBody({ ...EMPTY_FORM, title: " T ", paths: "a.ts\nb.ts, a.ts  c/**", maxFiles: "0" });
  assert.deepEqual(b.paths, ["a.ts", "b.ts", "c/**"]);
  assert.equal(b.title, "T");
  assert.equal(b.maxFiles, 1);
  assert.equal(formBody({ ...EMPTY_FORM, maxFiles: "x" }).maxFiles, 1);
});

test("agoWords and the card line", () => {
  assert.equal(agoWords(1000, 1000 + 5 * 60_000).en, "5m ago");
  assert.equal(agoWords(1000, 1000 + 3 * 3_600_000).he, "לפני 3 ש׳");
  const v = { on: true, used: 0, dailyCap: 60, agents: [], tasks: [{ id: "a", title: "a", state: "waiting" as const, tries: 0 }, { id: "b", title: "b", state: "pushed" as const, tries: 0 }], more: 0, at: 1 };
  assert.equal(gcodeLine(v).en, "1 waiting · 0 in progress · 1 pushed");
  assert.match(gcodeLine({ ...v, on: false }).en, /Off/);
});

test("gcodeFromResult takes only the tool's own good result", () => {
  const data = { on: true, used: 0, dailyCap: 60, agents: [], tasks: [], more: 0, at: 9 };
  const r = gcodeFromResult("gemini_code_status", true, { surface: { kind: "gemini-code", data } });
  assert.equal(r?.id, "gcode-9");
  assert.equal(gcodeFromResult("provider_usage", true, { surface: { kind: "gemini-code", data } }), undefined);
  assert.equal(gcodeFromResult("gemini_code_status", false, { surface: { kind: "gemini-code", data } }), undefined);
  assert.equal(gcodeFromResult("gemini_code_status", true, { surface: { kind: "gemini-code", data: { x: 1 } } }), undefined);
});
