import { test } from "node:test";
import assert from "node:assert/strict";
import { figmaComments, figmaPostComment } from "./figma.js";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("Figma comments: read oldest first, replies and pins kept, bad rows dropped, token in a header only", async () => {
  let seen: { url: string; token: string | null } | undefined;
  const f = (async (url: string | URL, init?: RequestInit) => {
    seen = { url: String(url), token: new Headers(init?.headers).get("x-figma-token") };
    return json({
      comments: [
        { id: "2", message: "reply", user: { handle: "dana" }, created_at: "2026-12-02T10:00:00Z", parent_id: "1", resolved_at: null },
        { id: "1", message: "pin", user: { handle: "lee" }, created_at: "2026-12-01T10:00:00Z", resolved_at: "2026-12-03T00:00:00Z", client_meta: { node_id: "4:5" } },
        { id: 3, message: "bad id" },
      ],
    });
  }) as unknown as typeof fetch;
  const r = await figmaComments("tok", "abcdefghij", f);
  assert.equal(seen?.url, "https://api.figma.com/v1/files/abcdefghij/comments");
  assert.equal(seen?.token, "tok");
  assert.deepEqual(r.map((c) => c.id), ["1", "2"]);
  assert.equal(r[0]?.resolved, true);
  assert.equal(r[0]?.node, "4:5");
  assert.equal(r[1]?.replyTo, "1");
  assert.equal(r[1]?.resolved, false);
});

test("Figma comments: a token without the scope gets a clear error", async () => {
  const f = (async () => json({ err: "Forbidden" }, 403)) as unknown as typeof fetch;
  await assert.rejects(figmaComments("tok", "abcdefghij", f), /comments/);
  await assert.rejects(figmaPostComment("tok", "abcdefghij", "hi", undefined, f), /write/);
});

test("Figma comments: posting sends trimmed text and the reply target; empty text is refused before any request", async () => {
  let body = "";
  const f = (async (_url: string | URL, init?: RequestInit) => {
    body = String(init?.body);
    return json({ id: "77" });
  }) as unknown as typeof fetch;
  assert.equal(await figmaPostComment("tok", "abcdefghij", "  hello  ", "12", f), "77");
  assert.deepEqual(JSON.parse(body), { message: "hello", comment_id: "12" });
  await assert.rejects(figmaPostComment("tok", "abcdefghij", "   ", undefined, (async () => { throw new Error("called"); }) as unknown as typeof fetch), /Write the comment/);
});
