import { test } from "node:test";
import assert from "node:assert/strict";
import { MainThreadDispatcher } from "./main-thread-dispatcher.js";
import type { UnityLink } from "./unity-link.js";

interface SendCall {
  readonly project: string;
  readonly cmd: string;
  readonly args: Record<string, unknown>;
  readonly timeoutMs: number | undefined;
}

/** A fake UnityLink that only records send() calls and answers with the given function. */
function fakeLink(answer: (call: SendCall) => Promise<unknown>): { link: UnityLink; calls: SendCall[] } {
  const calls: SendCall[] = [];
  const link = {
    send(project: string, cmd: string, args: Record<string, unknown>, timeoutMs?: number) {
      const call: SendCall = { project, cmd, args, timeoutMs };
      calls.push(call);
      return answer(call);
    },
  };
  return { link: link as unknown as UnityLink, calls };
}

/** A promise that resolves after a short delay, so ordering is observable. */
function delayed<T>(value: T, ms: number): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms));
}

test("dispatch passes project, cmd and args and returns send's result", async () => {
  const { link, calls } = fakeLink(() => Promise.resolve({ ok: true }));
  const dispatcher = new MainThreadDispatcher(link);

  const result = await dispatcher.dispatch("P1", { cmd: "ping", args: { x: 1 } });

  assert.deepEqual(result, { ok: true });
  assert.deepEqual(calls, [{ project: "P1", cmd: "ping", args: { x: 1 }, timeoutMs: undefined }]);
});

test("dispatch defaults args to an empty object", async () => {
  const { link, calls } = fakeLink(() => Promise.resolve(null));
  const dispatcher = new MainThreadDispatcher(link);

  await dispatcher.dispatch("P1", { cmd: "ping" });

  assert.deepEqual(calls[0]?.args, {});
});

test("dispatch uses the task timeout over the default, and the default when the task has none", async () => {
  const { link, calls } = fakeLink(() => Promise.resolve(null));
  const dispatcher = new MainThreadDispatcher(link, { defaultTimeoutMs: 5000 });

  await dispatcher.dispatch("P1", { cmd: "a", timeoutMs: 100 });
  await dispatcher.dispatch("P1", { cmd: "b" });

  assert.equal(calls[0]?.timeoutMs, 100);
  assert.equal(calls[1]?.timeoutMs, 5000);
});

test("dispatch sends undefined timeout when neither task nor options set one", async () => {
  const { link, calls } = fakeLink(() => Promise.resolve(null));
  const dispatcher = new MainThreadDispatcher(link);

  await dispatcher.dispatch("P1", { cmd: "a" });

  assert.equal(calls[0]?.timeoutMs, undefined);
});

test("dispatchAll sends in order, waits for each result, and returns results in order", async () => {
  const log: string[] = [];
  const delays: Record<string, number> = { first: 30, second: 5, third: 0 };
  const { link } = fakeLink(async (call) => {
    log.push(`start ${call.cmd}`);
    const value = await delayed(`${call.cmd}-result`, delays[call.cmd] ?? 0);
    log.push(`end ${call.cmd}`);
    return value;
  });
  const dispatcher = new MainThreadDispatcher(link);

  const results = await dispatcher.dispatchAll("P1", [
    { cmd: "first" },
    { cmd: "second" },
    { cmd: "third" },
  ]);

  assert.deepEqual(results, ["first-result", "second-result", "third-result"]);
  assert.deepEqual(log, [
    "start first",
    "end first",
    "start second",
    "end second",
    "start third",
    "end third",
  ]);
});

test("dispatchAll rejects when a send fails and does not send later tasks", async () => {
  const { link, calls } = fakeLink(async (call) => {
    if (call.cmd === "bad") throw new Error("boom");
    return call.cmd;
  });
  const dispatcher = new MainThreadDispatcher(link);

  await assert.rejects(
    dispatcher.dispatchAll("P1", [{ cmd: "ok" }, { cmd: "bad" }, { cmd: "never" }]),
    /boom/,
  );

  assert.deepEqual(
    calls.map((c) => c.cmd),
    ["ok", "bad"],
  );
});
