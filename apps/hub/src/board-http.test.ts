import { test } from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { generateHubKeys, sealMessage, type HubKeyPair, type SealedBody, type SealedEnvelope } from "../../../packages/shared/src/hub.js";
import { Hub, isHubError, type DeviceSockets } from "./hub.js";
import { MemoryStore } from "./store.js";

type BoardPage = {
  loadBoard(d: { hubUrl: string; token: string; privateKey: unknown; fetch: (url: string, init: { headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }> }): Promise<{ running: Array<{ title: string }>; waiting: Array<{ title: string }>; name: string; error?: string }>;
};

const sockets: DeviceSockets = { send: () => true, isOnline: () => true, close: () => undefined, closeAll: () => undefined };

async function setup() {
  const hub = new Hub({ store: new MemoryStore(), sockets, config: { allowedEmail: "owner@example.com" }, verifyIdToken: async () => Promise.reject(new Error("unused")), fireClaude: async () => ({ ok: true as const }), now: () => 5_000_000 });
  const pair = async (kind: "pc" | "phone"): Promise<{ id: string; token: string; keys: HubKeyPair }> => {
    const keys = await generateHubKeys(true);
    const start = await hub.pairStart("ip", { publicKey: keys.publicKey, kind, name: kind });
    assert.ok(!isHubError(start));
    assert.ok(!isHubError(await hub.pairApprove(start.code, kind)));
    const done = await hub.pairPoll("ip", start.pollSecret);
    assert.ok(!isHubError(done) && done.status === "paired");
    return { id: done.deviceId, token: done.token, keys };
  };
  return { hub, pair };
}

const item = (id: string, title: string, status: "open" | "claimed" | "blocked" | "done", priority: number) => ({ id, title, status, size: "small" as const, priority, updatedAt: 1 });

test("/api/board: sealed boards pass through unread; phone page lists running and waiting", async () => {
  const { hub, pair } = await setup();
  const pc = await pair("pc");
  const phone = await pair("phone");
  const body = { type: "board", rev: 1, doneTotal: 1, at: 10, items: [item("t1", "Secret running title", "claimed", 1), item("t2", "Secret waiting title", "open", 2), item("t3", "Old", "done", 3)] } as unknown as SealedBody;
  const env = await sealMessage({ from: pc.id, to: phone.id, kind: "board" }, body, pc.keys.privateKey, phone.keys.publicKey);
  await hub.onFrame(pc.id, JSON.stringify({ t: "send", env }));

  assert.ok(isHubError(await hub.boardByHttp("kh_wrong")), "a device token is needed");
  assert.ok(isHubError(await hub.boardByHttp(pc.token)), "a PC does not read it");
  const answer = await hub.boardByHttp(phone.token);
  assert.ok(!isHubError(answer));
  assert.equal(answer.envs.length, 1);
  assert.ok(!JSON.stringify(answer).includes("Secret"), "the hub's answer holds no plain title");
  assert.equal(answer.pcs[0]?.id, pc.id);

  const page = (await import(pathToFileURL(resolve(import.meta.dirname, "../../android/www/hub-board.js")).href)) as BoardPage;
  const fake = async (url: string, init: { headers: Record<string, string> }) => {
    assert.equal(url, "https://hub.test/api/board");
    const r = await hub.boardByHttp(init.headers.authorization?.replace(/^Bearer /, ""));
    return { ok: !isHubError(r), status: 200, json: async () => r };
  };
  const got = await page.loadBoard({ hubUrl: "https://hub.test", token: phone.token, privateKey: phone.keys.privateKey, fetch: fake });
  assert.deepEqual(got.running.map((i) => i.title), ["Secret running title"]);
  assert.deepEqual(got.waiting.map((i) => i.title), ["Secret waiting title"]);
  assert.equal(got.name, "pc");

  const bad = await page.loadBoard({ hubUrl: "https://hub.test", token: "kh_wrong", privateKey: phone.keys.privateKey, fetch: async () => ({ ok: false, status: 401, json: async () => ({}) }) });
  assert.equal(bad.error, "hub 401");
  const kept: SealedEnvelope[] = answer.envs;
  assert.equal(kept[0]?.ct, env.ct, "relayed as it was sealed");
});
