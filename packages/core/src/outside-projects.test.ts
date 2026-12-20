import assert from "node:assert/strict";
import { test } from "node:test";
import { join, resolve } from "node:path";
import { parseConnectorQuery } from "@kesher/shared";
import { checkProject, kesherFileTouched, PROJECT_STOP, projectFolder, projectsText } from "./outside-projects.js";

const kesher = resolve("/work/kesher");
const other = resolve("/work/other-project");
const isRepo = (f: string): boolean => f === other;

test("an outside project's task runs in its registered folder", () => {
  const r = projectFolder("Other", { Other: other }, kesher, isRepo);
  assert.deepEqual(r, { ok: true, folder: other });
});

test("no folder, an unknown name or a missing folder stops the task, never falling back to KesherAI", () => {
  for (const reg of [{}, { Other: resolve("/work/gone") }]) {
    const r = projectFolder("Other", reg, kesher, isRepo);
    assert.equal(r.ok, false);
    if (!r.ok) assert.ok(r.why.startsWith(PROJECT_STOP));
  }
  // A name like "constructor" is not an entry.
  assert.equal(projectFolder("constructor", {}, kesher, isRepo).ok, false);
});

test("a project pointing into KesherAI's repository is refused, in the registry and at run time", () => {
  assert.equal(checkProject("Bad", join(kesher, "packages"), kesher).ok, false);
  assert.equal(checkProject("Bad", kesher, kesher).ok, false);
  assert.equal(checkProject("Bad", resolve("/work"), kesher).ok, false);
  assert.equal(projectFolder("Bad", { Bad: kesher }, kesher, () => true).ok, false);
  assert.equal(checkProject("Good", other, kesher).ok, true);
  assert.equal(checkProject("Good", "relative/path", kesher).ok, false);
});

test("KesherAI's files are recognised from a project's folder", () => {
  assert.equal(kesherFileTouched(join(kesher, "src", "services.ts"), other, kesher), true);
  assert.equal(kesherFileTouched("../kesher/src/services.ts", other, kesher), true);
  assert.equal(kesherFileTouched("src/app.ts", other, kesher), false);
});

test("the connector query carries the project and lists or adds projects", () => {
  const add = parseConnectorQuery({ queryId: "q1", op: "add", title: "T", goal: "G", project: "VI Launcher" });
  assert.equal(add?.project, "VI Launcher");
  assert.equal(parseConnectorQuery({ queryId: "q1", op: "add", title: "T", goal: "G", project: "../x" }), null);
  const list = parseConnectorQuery({ queryId: "q2", op: "projects" });
  assert.equal(list?.op, "projects");
  assert.equal(parseConnectorQuery({ queryId: "q3", op: "projects", project: "A", folder: other })?.folder, other);
});

test("the project list text", () => {
  assert.match(projectsText({}), /No outside projects/);
  assert.match(projectsText({ A: other }), /^A {2}/);
});
