import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { higherSeq, idDay, maxIdOfDay, nextTaskId, raiseSeq, readSeqFile, seqFileFor, writeSeqFile } from "./inbox-ids.js";

const NOW = Date.UTC(2026, 11, 3, 12);

test("ids: the day's highest number counts, other days and shapes do not", () => {
  assert.equal(idDay(NOW), "20261203");
  assert.equal(maxIdOfDay("20261203", ["r-20261203-07", "o-20261203-11", "r-20261202-40", "x", "r-20261203-ab"]), 11);
  assert.equal(maxIdOfDay("20261203", []), 0);
});

test("ids: the counter never goes down and starts over only on a new day", () => {
  assert.deepEqual(raiseSeq({ day: "20261203", n: 9 }, "20261203", ["r-20261203-02"]), { day: "20261203", n: 9 });
  assert.deepEqual(raiseSeq({ day: "20261203", n: 9 }, "20261203", ["r-20261203-12"]), { day: "20261203", n: 12 });
  assert.deepEqual(raiseSeq({ day: "20261202", n: 30 }, "20261203", []), { day: "20261203", n: 0 });
});

test("ids: create, remove some, create more: no id is ever handed out twice", () => {
  let seq = undefined as Parameters<typeof nextTaskId>[0];
  let list: string[] = [];
  const given = new Set<string>();
  const make = (known: string[]) => {
    const r = nextTaskId(seq, NOW, known);
    seq = r.seq;
    assert.ok(!given.has(r.id), `${r.id} was given twice`);
    given.add(r.id);
    list.push(r.id);
    return r.id;
  };
  for (let i = 0; i < 9; i++) make(list);
  assert.equal(list[0], "r-20261203-01");
  // Finished and cleaned up (or skipped and dropped): gone from the list and the ledger alike.
  list = list.slice(5);
  for (let i = 0; i < 5; i++) make(list);
  list = [];
  assert.equal(make(list), "r-20261203-15");
  // Saved state from before the counter: the ledger and the branch still keep numbers taken.
  assert.equal(nextTaskId(undefined, NOW, ["r-20261203-41"]).id, "r-20261203-42");
});

test("ids: the counter file survives a restart and the higher counter wins", () => {
  const dir = mkdtempSync(join(tmpdir(), "kesher-idseq-"));
  try {
    const file = seqFileFor(join(dir, "inbox.json"));
    assert.equal(readSeqFile(file), undefined);
    writeSeqFile(file, { day: "20261203", n: 9 });
    assert.deepEqual(readSeqFile(file), { day: "20261203", n: 9 });
    writeFileSync(file, "not json");
    assert.equal(readSeqFile(file), undefined);
    assert.deepEqual(higherSeq({ day: "20261203", n: 3 }, { day: "20261203", n: 9 }, "20261203"), { day: "20261203", n: 9 });
    assert.deepEqual(higherSeq({ day: "20261202", n: 30 }, { day: "20261203", n: 2 }, "20261203"), { day: "20261203", n: 2 });
    assert.equal(higherSeq(undefined, { day: "20261202", n: 2 }, "20261203"), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
