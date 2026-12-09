import { test } from "node:test";
import assert from "node:assert/strict";
import { optionalImport, setOptionalLoader } from "./optional.js";

test("optional packages load through the host's loader, with the feature names for its message", async () => {
  const asked: string[][] = [];
  setOptionalLoader(async (pkg, feature, featureHe) => {
    asked.push([pkg, feature, featureHe ?? ""]);
    return { name: pkg };
  });
  try {
    assert.deepEqual(await optionalImport("mammoth", "Word preview", "תצוגת Word"), { name: "mammoth" });
    assert.deepEqual(asked, [["mammoth", "Word preview", "תצוגת Word"]]);
  } finally {
    setOptionalLoader((pkg) => import(pkg)); // flake-scan-ok: bare package name
  }
});
