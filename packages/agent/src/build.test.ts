import assert from "node:assert/strict";
import { test } from "node:test";
import { pathArg } from "./build.js";

test("build tool passes paths as written: sh", () => {
  assert.equal(pathArg("/w/a $(echo marker).py", "/w", "linux"), "'/w/a $(echo marker).py'");
  assert.equal(pathArg("/w/d 'one'.py", "/w", "darwin"), "'/w/d '\\''one'\\''.py'");
});

test("build tool passes paths as written: Windows", () => {
  assert.equal(pathArg("C:\\w\\marker & one.py", "C:\\w", "win32"), '"C:\\w\\marker & one.py"');
  for (const name of ["%MARKER%.py", 'say "marker".py', "marker\n.py"]) {
    assert.throws(() => pathArg(`C:\\w\\${name}`, "C:\\w", "win32"), /cannot pass as written/);
  }
});

test("build tool passes paths as written: a WSL project uses bash", () => {
  const cwd = "\\\\wsl.localhost\\Ubuntu\\home\\me";
  assert.equal(pathArg(`${cwd}\\$MARKER.py`, cwd, "win32"), `'${cwd}\\$MARKER.py'`);
});
