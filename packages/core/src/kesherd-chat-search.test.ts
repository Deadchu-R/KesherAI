import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConversationSearch, guestSnippet } from "./conversation-search.js";
import { askKesherdChatSearch, type KesherdChatSearchOptions } from "./kesherd-chat-search.js";
import { Library } from "./library.js";

const TOKEN = "test-token-0123456789";
const target = { url: "http://127.0.0.1:7429", token: TOKEN };
const ask = { dir: "/d/library", query: "rome & co", ids: ["new", "old"], skip: ["hidden"], limit: 1 };
const hit = (id: string, score: number) => ({ id, seq: 3, role: "assistant", score, text: "about rome", guest: "" });

/** A fake fetch that records the calls and answers with `reply`. */
function fakeFetch(reply: () => Response | Promise<Response>) {
  const calls: Array<{ url: URL; auth?: string }> = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: new URL(String(url)), auth: (init?.headers as Record<string, string> | undefined)?.authorization });
    return reply();
  }) as typeof fetch;
  return { f, calls };
}

test("on: kesherd's hits, equal scores in list order, at most the limit", async () => {
  const { f, calls } = fakeFetch(() => Response.json({ chats: 2, hits: [hit("old", 2), hit("new", 2)] }));
  assert.deepEqual(await askKesherdChatSearch(ask, { enabled: true, target, fetch: f }), [hit("new", 2)]);
  assert.equal(calls[0]!.auth, `Bearer ${TOKEN}`);
  assert.equal(calls[0]!.url.pathname, "/v1/chat-search");
  assert.deepEqual(Object.fromEntries(calls[0]!.url.searchParams), { dir: "/d/library", q: "rome & co", limit: "1", skip: "hidden" });
});

test("off, down, refusing, odd, other chats or elsewhere: no answer", async () => {
  const good = () => Response.json({ chats: 2, hits: [] });
  const { f, calls } = fakeFetch(good);
  const link = { target: () => assert.fail("kesherd must not be started") };
  assert.equal(await askKesherdChatSearch(ask, { enabled: false, target, link, fetch: f }), undefined);
  assert.equal(await askKesherdChatSearch(ask, { enabled: true, target: { url: "http://192.168.1.4:7429", token: TOKEN }, fetch: f }), undefined);
  assert.equal(await askKesherdChatSearch({ ...ask, skip: ["x".repeat(7000)] }, { enabled: true, target, fetch: f }), undefined);
  assert.equal(calls.length, 0);
  const replies: Array<() => Response | Promise<Response>> = [
    () => Promise.reject(new TypeError("fetch failed")),
    () => new Response("{}", { status: 404 }),
    () => new Response("{}", { status: 503 }),
    () => new Response("not json"),
    () => Response.json({ chats: 3, hits: [] }),
    () => Response.json({ chats: 2, hits: [hit("gone", 1)] }),
    () => Response.json({ chats: 2, hits: [{ ...hit("new", 1), score: "1" }] }),
  ];
  for (const reply of replies) assert.equal(await askKesherdChatSearch(ask, { enabled: true, target, fetch: fakeFetch(reply).f }), undefined);
});

test("the search: kesherd's passages become the same results, else the chats are ranked here", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-kchat-"));
  const library = new Library(dir, () => undefined);
  await library.load();
  const now = new Date().toISOString();
  const chat = await library.saveConversation({ id: "a1", title: "Trip", kind: "chat", createdAt: now, updatedAt: now, messages: [], events: [{ seq: 1, at: now, type: "user", text: "We fly to Rome in May" }] } as never);
  const own = await new ConversationSearch(library).search("rome");
  assert.equal(own.length, 1);
  let reply = () => Response.json({ chats: 1, hits: [{ id: chat.id, seq: 1, role: "user", score: own[0]!.score, text: "We fly to Rome in May", guest: "" }] });
  const { f, calls } = fakeFetch(() => reply());
  const options = (): KesherdChatSearchOptions => ({ enabled: true, target, fetch: f });
  const search = new ConversationSearch(library, { dir, options });
  assert.deepEqual(await search.search("rome"), own);
  assert.equal(calls[0]!.url.searchParams.get("dir"), dir);
  reply = () => Response.json({ chats: 1, hits: [{ id: chat.id, seq: 1, role: "user", score: 1, text: "rome", guest: "Dana #3f9a" }] });
  const [guest] = await search.search("rome", 20, { forModel: true });
  assert.equal(guest!.snippet, guestSnippet("Dana #3f9a", "rome"));
  assert.equal(guest!.guest, "Dana #3f9a");
  reply = () => new Response("{}", { status: 503 });
  assert.deepEqual(await search.search("rome"), own);
});
