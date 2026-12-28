/** Golden cases for engine_small.rs (MD2.5): lmstudio-context.ts, slot-park.ts. Made-up data only. */
import { ensureLmStudioContext, lmStudioRoot } from "../../../packages/core/src/lmstudio-context.js";
import { COMFY_FREE_GIB, parkChatFor, vramShort } from "../../../packages/core/src/slot-park.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const url of ["http://localhost:1234/v1", "http://localhost:1234/v1///", "http://localhost:1234", "http://h/v1/x", "http://h/V1"]) add("root", url, lmStudioRoot(url));

// An answer is [status, body], or null for no answer.
type Answer = [number, string] | null;
const list = (models: unknown): Answer => [200, JSON.stringify({ models })];
const model = (extra: object = {}) => ({ key: "made-up-7b", max_context_length: 32768, ...extra });
const small = { loaded_instances: [{ id: "one", config: { context_length: 4096 } }, { id: "two", config: {} }] };
const scripts: Array<{ model?: string; want?: number; key?: string; answers: Answer[] }> = [
  { answers: [null] },
  { answers: [[404, "no"]] },
  { answers: [[200, "not json"]] },
  { answers: [[200, "{}"]] },
  { answers: [list([model({ key: "other" })])] },
  { answers: [list([model({ loaded_instances: [{ id: "one", config: { context_length: 20000 } }] })])] },
  { want: 100000, answers: [list([model({ loaded_instances: [{ id: "one", config: { context_length: 32768 } }] })])] },
  { model: "two", key: "k-made-up", answers: [list([model(small)]), [200, ""], null, [200, JSON.stringify({ load_config: { context_length: 16000 } })]] },
  { answers: [list([model()]), [200, "not json"]] },
  { key: "", want: 50000, answers: [list([model({ max_context_length: null })]), [200, "{}"]] },
  { want: 50000, answers: [list([model({ max_context_length: 0, loaded_instances: [{ id: "one" }] })]), [500, ""], [500, "bad"]] },
  { answers: [list([model()]), null] },
];
for (const s of scripts) {
  const sent: unknown[] = [];
  let at = 0;
  const realTimeout = AbortSignal.timeout;
  let timeout = 0;
  AbortSignal.timeout = (ms: number) => ((timeout = ms), realTimeout.call(AbortSignal, ms));
  const fake = (async (url: string, init: any) => {
    sent.push([init.method ?? "GET", url, Object.entries(init.headers), init.body ?? null, timeout]);
    const a = s.answers[at++];
    if (!a) throw new Error("no answer");
    return new Response(a[1], { status: a[0] });
  }) as unknown as typeof fetch;
  const input = { model: s.model ?? "made-up-7b", want: s.want ?? 16000, key: s.key ?? null, answers: s.answers };
  const out = await ensureLmStudioContext("http://localhost:1234/v1", input.model, input.want, s.key, fake).then(
    (result) => ({ result: result ?? null }),
    // Only the module's own words are compared; the others are the JavaScript engine's.
    (e: Error) => ({ error: e.message.startsWith("LM Studio") ? e.message : null }),
  );
  AbortSignal.timeout = realTimeout;
  add("ensure", input, { sent, ...out });
}

const GiB = 1024 ** 3;
const cards: Array<Array<[number, number]>> = [[], [[0, 0]], [[14 * GiB, 24 * GiB]], [[14 * GiB + 1, 24 * GiB]], [[20 * GiB, 24 * GiB], [1 * GiB, 8 * GiB]], [[20 * GiB, 24 * GiB], [0, 0]]];
for (const c of cards) for (const min of [null, 4]) add("short", { cards: c, min }, vramShort(c.map(([memUsed, memTotal]) => ({ memUsed, memTotal })), min ?? COMFY_FREE_GIB));

for (let bits = 0; bits < 32; bits++) {
  const [running, busy, short, parkFails, stopFails] = [0, 1, 2, 3, 4].map((i) => !!(bits & (1 << i)));
  const calls: string[] = [];
  const out = await parkChatFor({
    running: () => running!,
    busy: () => busy!,
    short: () => short!,
    park: async () => {
      calls.push("park");
      if (parkFails) throw new Error("disk full");
      return true;
    },
    stop: async (reason) => {
      calls.push(reason);
      if (stopFails) throw new Error("still running");
    },
  }).then((stopped) => ({ stopped }), (e: Error) => ({ error: e.message }));
  add("park", [running, busy, short, parkFails, stopFails], { calls, ...out });
}

writeGolden("engine-small", cases);
