import { test } from "node:test";
import assert from "node:assert/strict";
import { currentBusy, JobQueue, withBusy } from "./busy.js";

const note = { en: "Reading the level", he: "קורא את השלב" };

test("withBusy exposes the note while a job runs and clears it after success", async () => {
  const job = withBusy(note, () => Promise.resolve("level read"));
  const noteWhileRunning = currentBusy();

  assert.equal(await job, "level read");
  assert.deepEqual(noteWhileRunning, note);
  assert.equal(currentBusy(), undefined);
});

test("withBusy clears the note when a job throws", async () => {
  const error = new Error("level read failed");
  const job = withBusy(note, async () => {
    assert.deepEqual(currentBusy(), note);
    throw error;
  });

  await assert.rejects(job, (reason: unknown) => reason === error);
  assert.equal(currentBusy(), undefined);
});

test("JobQueue runs jobs in order and continues after a job fails", async () => {
  const queue = new JobQueue(1);
  let finishFirst!: (value: string) => void;
  const firstResult = new Promise<string>((resolve) => {
    finishFirst = resolve;
  });
  const started: string[] = [];
  const error = new Error("second job failed");

  const first = queue.run("first", () => {
    started.push("first");
    return firstResult;
  });
  const second = queue.run("second", async () => {
    started.push("second");
    throw error;
  });
  const third = queue.run("third", async () => {
    started.push("third");
    return "third result";
  });
  const rejected = assert.rejects(second, (reason: unknown) => reason === error);

  await Promise.resolve();
  const startedWhileFirstWasPending = [...started];
  finishFirst("first result");

  const [firstValue, thirdValue] = await Promise.all([first, third, rejected]);
  assert.deepEqual(startedWhileFirstWasPending, ["first"]);
  assert.deepEqual(started, ["first", "second", "third"]);
  assert.equal(firstValue, "first result");
  assert.equal(thirdValue, "third result");
});
