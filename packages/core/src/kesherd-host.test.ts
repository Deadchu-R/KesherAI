import assert from "node:assert/strict";
import test from "node:test";

import { KesherdHostChannel } from "./kesherd-host.js";

const TOKEN = "made-up-token-0123456789";

test("a second group's calls are served over its own path, with the token", async () => {
  const sent: { url: string; auth: string | null; body: Record<string, unknown> }[] = [];
  let queue: unknown[] = [
    { id: 1, name: "file.pick", args: { kind: "any" } },
    { id: 2, name: "said", args: {} },
  ];
  let answered!: () => void;
  const both = new Promise<void>((resolve) => (answered = resolve));
  const channel = new KesherdHostChannel(
    {
      name: "The test group",
      target: { url: "http://127.0.0.1:4127", token: TOKEN },
      dataDir: "/made/up/data",
      fetch: (async (url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sent.push({ url, auth: new Headers(init?.headers).get("authorization"), body });
        if (body.done) answered();
        const calls = queue;
        queue = [];
        return Response.json({ calls });
      }) as typeof fetch,
    },
    {
      path: "/v1/made-up-group",
      run: async (name, args) => {
        if (name === "said") throw new Error("not now");
        return { name, kind: args.kind };
      },
      kept: new Set(["said"]),
      noAck: new Set(["cancel"]),
      retryMaxMs: 10,
    },
  );
  channel.start();
  await both;
  await channel.close();
  assert.ok(sent.every((r) => r.url === "http://127.0.0.1:4127/v1/made-up-group" && r.auth === `Bearer ${TOKEN}`));
  assert.deepEqual(sent[0]!.body, { hello: true, wait: 0 });
  // The kept note that failed is not acknowledged: kesherd gives it to the next app again.
  assert.deepEqual(sent.flatMap((r) => (r.body.done as unknown[] | undefined) ?? []), [{ id: 1, result: { name: "file.pick", kind: "any" } }]);
});

test("a channel to another computer sends nothing", async () => {
  let asked = 0;
  const channel = new KesherdHostChannel(
    { name: "The test group", target: { url: "http://192.0.2.1:4127", token: TOKEN }, dataDir: "/made/up/data", fetch: (async () => (asked++, Response.json({ calls: [] }))) as typeof fetch },
    { path: "/v1/made-up-group", run: async () => null, kept: new Set(), noAck: new Set(), retryMaxMs: 10 },
  );
  channel.start();
  await new Promise((resolve) => setTimeout(resolve, 30));
  await channel.close();
  assert.equal(asked, 0);
  assert.equal(channel.connected, false);
});
