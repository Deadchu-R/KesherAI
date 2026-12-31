import assert from "node:assert/strict";
import { test } from "node:test";
import { identityPaths } from "./test-identity-paths.js";

test("a Windows temporary folder reads as /R at every depth of JSON escaping", () => {
  const paths = identityPaths("C:\\Temp\\run-1");
  assert.equal(paths.real('{"dir":"/R/proj"}'), '{"dir":"C:/Temp/run-1/proj"}');
  const joined = "C:\\Temp\\run-1\\proj\\a.md";
  assert.equal(paths.plain(`${joined}\nnext`), "/R/proj/a.md\nnext");
  const once = JSON.stringify({ file: joined, text: `${joined}\nnext` });
  assert.equal(paths.plain(once), '{"file":"/R/proj/a.md","text":"/R/proj/a.md\\nnext"}');
  assert.equal(paths.plain(JSON.stringify([once])), JSON.stringify(['{"file":"/R/proj/a.md","text":"/R/proj/a.md\\nnext"}']));
  assert.equal(paths.plain('"C:/Temp/run-1/proj"'), '"/R/proj"');
});

test("a POSIX temporary folder is only renamed", () => {
  const paths = identityPaths("/tmp/run-1");
  assert.equal(paths.plain('"/tmp/run-1/a\\nb"'), '"/R/a\\nb"');
});
