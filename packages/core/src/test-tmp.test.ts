import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const preload = pathToFileURL(join(process.cwd(), "tools", "test-tmp.mjs")).href;

/** Runs a script with the preload and returns the temp folder the script saw (the script prints it, then maybe fails). */
function run(code: string) {
  const r = spawnSync(process.execPath, ["--import", preload, "-e", code], { encoding: "utf8" });
  return { ...r, dir: r.stdout.trim() };
}

test("test-tmp preload: the process's temp folder (and what a test leaves in it) is deleted at exit", () => {
  const r = run(`const fs=require("fs"),os=require("os"),p=require("path");const d=os.tmpdir();fs.mkdirSync(p.join(d,"worker-AmIstX"));fs.writeFileSync(p.join(d,"worker-AmIstX","a"),"x");console.log(d)`);
  assert.equal(r.status, 0);
  assert.match(r.dir, /kesher-test-\d+-/);
  assert.equal(existsSync(r.dir), false);
});

test("test-tmp preload: also deleted when the test process crashes", () => {
  const r = run(`const os=require("os");console.log(os.tmpdir());throw new Error("boom")`);
  assert.notEqual(r.status, 0);
  assert.match(r.dir, /kesher-test-\d+-/);
  assert.equal(existsSync(r.dir), false);
});

test("test-tmp preload: a test's helper process does not call the test's own folders leaks", () => {
  // This process's temp folder is its kesher-test-* one; the helper makes a folder beside its own, as the test would
  // while the helper runs.
  const r = run(`const fs=require("fs"),os=require("os"),p=require("path");const up=p.dirname(os.tmpdir());fs.mkdtempSync(p.join(up,"kesher-core-"));console.log(os.tmpdir())`);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /TEMP LEAK/);
});
