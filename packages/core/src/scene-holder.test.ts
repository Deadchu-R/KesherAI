import assert from "node:assert/strict";
import { test } from "node:test";
import { SceneHolder } from "./scene-holder.js";

const ROOM = "0123456789abcdef0123456789abcdef";

test("once kesherd does not answer, the app holds the rooms and goes on from its revisions", async () => {
  const sent: string[] = [];
  let up = true;
  const fake = (async (_url: unknown, init?: { body?: unknown }) => {
    const { op } = JSON.parse(String(init?.body)) as { op: string };
    sent.push(op);
    if (!up) throw new Error("timed out");
    return new Response(JSON.stringify({ others: [], joined: true, drags: [], edits: [], rev: 41 }), { status: 200 });
  }) as typeof fetch;
  const holder = new SceneHolder("/nowhere", () => ({ enabled: true, target: { url: "http://127.0.0.1:1", token: "t" }, fetch: fake }));
  const beat = () => holder.beat({ room: ROOM, member: "pc:1", name: "PC", data: {}, since: 0 });
  await beat();
  up = false;
  await beat();
  up = true;
  const written = await holder.edit(ROOM, "pc:1", { ops: [{ object: "A", property: "x", value: 1 }], drag: false });
  assert.equal(written.body.rev, 42);
  await holder.leave(ROOM, "pc:1");
  assert.deepEqual(sent, ["beat", "beat"], "kesherd is not asked again");
});
