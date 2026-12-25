import { test } from "node:test";
import assert from "node:assert/strict";
import { currentBusy, JobQueue, withBusy } from "./busy.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("withBusy exposes the note until the job succeeds", async () => {
  const note = { en: "Reading a level", he: "קורא שלב" };
  const finish = deferred();
  assert.equal(currentBusy(), undefined);

  const result = withBusy(note, async () => {
    await finish.promise;
    assert.deepEqual(currentBusy(), note);
    return "level";
  });
  assert.deepEqual(currentBusy(), note);

  finish.resolve();
  assert.equal(await result, "level");
  assert.equal(currentBusy(), undefined);
});

test("withBusy clears the note when the job throws", async () => {
  const note = { en: "Reading a level", he: "קורא שלב" };
  const error = new Error("Level read failed");

  await assert.rejects(withBusy(note, async () => {
    assert.deepEqual(currentBusy(), note);
    throw error;
  }), (reason) => reason === error);
  assert.equal(currentBusy(), undefined);
});

test("JobQueue with one slot runs jobs in submission order without overlap", async () => {
  const queue = new JobQueue(1);
  const events: string[] = [];
  const jobs = ["first", "second", "third"].map((name) => {
    const started = deferred();
    const finish = deferred();
    const result = queue.run(name, async () => {
      events.push(`${name} started`);
      started.resolve();
      await finish.promise;
      events.push(`${name} finished`);
      return name;
    });
    return { name, started, finish, result };
  });

  const expected: string[] = [];
  for (const { name, started, finish, result } of jobs) {
    await started.promise;
    expected.push(`${name} started`);
    assert.deepEqual(events, expected);
    finish.resolve();
    assert.equal(await result, name);
    expected.push(`${name} finished`);
  }
  assert.deepEqual(events, expected);
});
