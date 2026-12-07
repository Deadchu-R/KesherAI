import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePids, pickAppPids } from "./platform.js";

const EXE = "/Applications/KesherAI.app/Contents/MacOS/KesherAI";

test("pickAppPids keeps only KesherAI's own main processes from ps", () => {
  const out = [
    `  101 ${EXE}`,
    `  102 ${EXE} --headless`,
    `  103 ${EXE} --type=renderer --lang=he`,
    `  104 ${EXE} /Applications/KesherAI.app/Contents/Resources/companion/main.js`,
    `  105 ${EXE}Helper`,
    "  106 /Applications/Other.app/Contents/MacOS/Other",
    `  107 /usr/bin/grep ${EXE}`,
    `  999 ${EXE}`,
    "garbage line",
    "",
  ].join("\n");
  assert.deepEqual(pickAppPids(out, EXE, 999), [101, 102]);
});

test("pickAppPids works with a Linux path and nothing to find", () => {
  assert.deepEqual(pickAppPids("  7 /opt/KesherAI/kesherai --no-sandbox\n", "/opt/KesherAI/kesherai", 1), [7]);
  assert.deepEqual(pickAppPids("", "/opt/KesherAI/kesherai", 1), []);
});

test("parsePids reads one id per line and drops the rest", () => {
  assert.deepEqual(parsePids("12\r\n 0\nx\n34\n"), [12, 34]);
});
