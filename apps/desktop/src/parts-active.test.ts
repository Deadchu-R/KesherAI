import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { confirmParts, startParts } from "./parts-active.js";

const sha = (c: string) => c.repeat(64);
const set = (version: string, c: string) => ({ format: 1, version, minShell: "1.0.0", parts: { core: { dir: `core-${c.repeat(12)}`, sha256: sha(c) }, ui: { dir: `ui-${c.repeat(12)}`, sha256: sha(c) } } });

/** A data folder with complete part folders for the given hex letters. */
function data(...letters: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "kesher-parts-active-"));
  for (const c of letters) for (const n of ["core", "ui"]) {
    mkdirSync(join(dir, "parts", `${n}-${c.repeat(12)}`), { recursive: true });
    writeFileSync(join(dir, "parts", `${n}-${c.repeat(12)}`, ".complete"), "");
  }
  return dir;
}
const pointer = (dir: string) => JSON.parse(readFileSync(join(dir, "parts", "active.json"), "utf8")) as { version: string; trial?: { tries: number }; previous: unknown };
const write = (dir: string, p: unknown) => writeFileSync(join(dir, "parts", "active.json"), JSON.stringify(p));

test("parts: a newer set is used, its trial counted and ended once healthy", () => {
  const dir = data("a");
  try {
    write(dir, { ...set("1.2.0", "a"), previous: null, trial: { tries: 0, at: "" } });
    const a = startParts(dir, "1.1.0");
    assert.equal(a?.version, "1.2.0");
    assert.equal(a?.coreRoot, join(dir, "parts", "core-aaaaaaaaaaaa"));
    assert.equal(a?.uiDir, join(dir, "parts", "ui-aaaaaaaaaaaa"));
    assert.equal(pointer(dir).trial?.tries, 1);
    confirmParts(dir, "1.2.0");
    assert.equal(pointer(dir).trial, undefined);
    // Healthy before: a later start is not on trial and not rolled back.
    assert.equal(startParts(dir, "1.1.0")?.version, "1.2.0");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parts: a set whose start failed rolls back to the previous set, or to the installed code", () => {
  const dir = data("a", "b");
  try {
    write(dir, { ...set("1.3.0", "b"), previous: set("1.2.0", "a"), trial: { tries: 1, at: "" } });
    const lines: string[] = [];
    assert.equal(startParts(dir, "1.1.0", (l) => lines.push(l))?.version, "1.2.0");
    assert.equal(pointer(dir).version, "1.2.0");
    assert.match(lines[0]!, /rolling back/);

    write(dir, { ...set("1.3.0", "b"), previous: null, trial: { tries: 1, at: "" } });
    assert.equal(startParts(dir, "1.1.0"), undefined);
    assert.equal(existsSync(join(dir, "parts", "active.json")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parts: not newer than the shell, a too-old shell, a missing folder or a path in the pointer mean the installed code", () => {
  const dir = data("a");
  try {
    write(dir, { ...set("1.2.0", "a"), previous: null });
    assert.equal(startParts(dir, "1.2.0"), undefined);
    write(dir, { ...set("1.2.0", "a"), minShell: "1.1.5", previous: null });
    assert.equal(startParts(dir, "1.1.0"), undefined);
    write(dir, { ...set("1.2.0", "c"), previous: null });
    assert.equal(startParts(dir, "1.1.0"), undefined);
    const bad = set("1.2.0", "a");
    bad.parts.core.dir = join("..", "..", "evil");
    write(dir, { ...bad, previous: null });
    assert.equal(startParts(dir, "1.1.0"), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
