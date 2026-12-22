import assert from "node:assert/strict";
import { test } from "node:test";
import { formatTrace, logsMergeHref } from "./OpidTraceCard";

const lines = [
  { source: "core", entry: { n: 1, t: 0, level: "info" as const, msg: "start" } },
  { source: "agent", entry: { n: 2, level: "error" as const, msg: "boom" } },
];

test("formatTrace writes one line per log line under a header", () => {
  const text = formatTrace("op-1", lines);
  assert.deepEqual(text.split("\n"), ["opid op-1 (2)", "1970-01-01T00:00:00.000Z [core] INFO start", "- [agent] ERROR boom"]);
});

test("logsMergeHref opens the logs page on the first source", () => {
  assert.equal(logsMergeHref(lines), "#/logs?source=core");
});
