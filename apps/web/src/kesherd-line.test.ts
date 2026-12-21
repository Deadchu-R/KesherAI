import assert from "node:assert/strict";
import { test } from "node:test";
import { kesherdLineText } from "./kesherd-line.js";

const en = (_he: string, e: string) => e;
const he = (h: string) => h;

test("kesherd line: who started it, in both languages; other lines unchanged", () => {
  assert.equal(kesherdLineText({ enabled: true, line: "kesherd: v0.1 (started by the app)", startedBy: "app" }, en), "kesherd: v0.1 (started by the app)");
  assert.equal(kesherdLineText({ enabled: true, line: "kesherd: v0.1 (started by hand)", startedBy: "hand" }, he), "kesherd: v0.1 (הופעל ידנית)");
  assert.equal(kesherdLineText({ enabled: true, line: "kesherd: v0.1 (started by the app)", startedBy: "app" }, he), "kesherd: v0.1 (הופעל על ידי האפליקציה)");
  assert.equal(kesherdLineText({ enabled: true, line: "kesherd: not running" }, he), "kesherd: not running");
});
