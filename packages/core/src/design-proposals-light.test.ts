import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { canvasIndexItem, listRev, summaryProposal, SUMMARY_NOTES_CHARS, SUMMARY_NOTE_CHARS } from "./design-proposals-light.js";
import { designProposalRoutes } from "./routes/design-proposals.js";
import type { DesignProposal, DesignProposals } from "./design-proposals.js";

/** A proposal with long texts, as the biggest real ones. */
const fat = (i: number): DesignProposal => ({
  id: `d-20261207-${String(i).padStart(6, "0")}`, group: "g", title: `Design ${i}`, screen: "inbox", kind: "new", notes: "n".repeat(4000),
  receivedAt: `2026-12-07T10:${String(i % 60).padStart(2, "0")}:00Z`, state: "pending" as DesignProposal["state"], note: "x".repeat(2000), render: "failed", renderError: "e".repeat(3000),
});

test("summaryProposal cuts the long texts and keeps the rest", () => {
  const s = summaryProposal(fat(1));
  assert.equal(s.notes.length, SUMMARY_NOTES_CHARS);
  assert.equal(s.note?.length, SUMMARY_NOTE_CHARS);
  assert.equal(s.renderError?.length, SUMMARY_NOTE_CHARS);
  assert.equal(s.title, "Design 1");
  assert.equal(s.lite, "summary");
});

test("GET /api/design-proposals?fields=summary: smaller, paged, a rev and 304 when unchanged", async () => {
  const items = Array.from({ length: 80 }, (_, i) => fat(i));
  const store = { list: async () => items, candidatesDir: "c" } as unknown as DesignProposals;
  const app = Fastify();
  await designProposalRoutes(app, store);
  const full = await app.inject({ method: "GET", url: "/api/design-proposals" });
  const sum = await app.inject({ method: "GET", url: "/api/design-proposals?fields=summary" });
  // The measurement the task asks for: printed with the test run.
  console.log(`design-proposals payload: full ${full.body.length} B, summary ${sum.body.length} B, page of 20 ${(await app.inject({ method: "GET", url: "/api/design-proposals?fields=summary&limit=20" })).body.length} B`);
  assert.ok(sum.body.length * 3 < full.body.length, "the summary is at least 3 times smaller");
  const etag = String(sum.headers.etag);
  const again = await app.inject({ method: "GET", url: "/api/design-proposals?fields=summary", headers: { "if-none-match": etag } });
  assert.equal(again.statusCode, 304);
  const page = (await app.inject({ method: "GET", url: "/api/design-proposals?fields=summary&limit=10&offset=5" })).json() as { items: unknown[]; total: number; offset: number; rev: string };
  assert.equal(page.items.length, 10);
  assert.equal(page.total, 80);
  assert.equal(page.offset, 5);
  assert.equal(page.rev, listRev(JSON.stringify(page.items)));
  assert.equal((full.json() as { rev?: string }).rev, undefined, "the plain list is as before");
});

/** A realistic approved design (2026-12-07 measure: 180 of them, as Roee's PC has 176+ approved). */
const real = (i: number): DesignProposal => ({
  id: `d-20261207-${String(i).padStart(6, "0")}`, group: "g", title: `Settings › Parts ${i}`, screen: "settings/parts", kind: "change", notes: "n".repeat(900),
  receivedAt: `2026-12-07T10:${String(i % 60).padStart(2, "0")}:00Z`, state: "accepted", decidedAt: "2026-12-07T11:00:00Z", render: "done", renderedAt: "2026-12-07T10:30:00Z",
  sizes: { desktop: { w: 1280, h: 3200 }, phone: { w: 390, h: 5200 } }, taskId: `t${i}`, task: `t${i}b`, note: "ok",
});

test("GET /api/design-proposals?fields=canvas: the small canvas index with the pictures' version", async () => {
  const items = Array.from({ length: 180 }, (_, i) => real(i));
  const store = { list: async () => items, candidatesDir: "c", queueAhead: () => undefined, heldByGame: () => false } as unknown as DesignProposals;
  const app = Fastify();
  await designProposalRoutes(app, store);
  const sum = await app.inject({ method: "GET", url: "/api/design-proposals?fields=summary" });
  const idx = await app.inject({ method: "GET", url: "/api/design-proposals?fields=canvas" });
  console.log(`design canvas list, 180 designs: summary ${sum.body.length} B, canvas index ${idx.body.length} B`);
  assert.ok(idx.body.length * 3 < sum.body.length, "the index is at least 3 times smaller than the summary");
  const first = (idx.json() as { items: Array<Record<string, unknown>> }).items[0]!;
  assert.deepEqual(Object.keys(first).sort(), ["id", "receivedAt", "render", "screen", "state", "title", "v"]);
  assert.equal(first.v, "2026-12-07T10:30:00Z");
  assert.notEqual(String(idx.headers.etag), String(sum.headers.etag), "its own ETag");
  const again = await app.inject({ method: "GET", url: "/api/design-proposals?fields=canvas", headers: { "if-none-match": String(idx.headers.etag) } });
  assert.equal(again.statusCode, 304);
  assert.equal(canvasIndexItem({ ...real(1), renderedAt: undefined, updateOf: "d-x" } as DesignProposal).v, real(1).receivedAt);
  // A waiting design says how many render before it; a rendered one never carries the count.
  assert.equal(canvasIndexItem({ ...real(1), render: "waiting" } as DesignProposal, 3).ahead, 3);
  assert.equal(canvasIndexItem(real(1), 3).ahead, undefined);
});

test("GET shot ?size=thumb: the WebP, kept a year with ?v=; the PNG when there is no thumbnail", async () => {
  const store = {
    shot: async () => Buffer.from("PNG"),
    thumb: async (id: string) => (id === "d-20261207-000001" ? Buffer.from("WEBP") : undefined),
  } as unknown as DesignProposals;
  const app = Fastify();
  await designProposalRoutes(app, store);
  const t = await app.inject({ url: "/api/design-proposals/d-20261207-000001/shot/phone?size=thumb&v=2026" });
  assert.equal(t.headers["content-type"], "image/webp");
  assert.equal(t.body, "WEBP");
  assert.match(String(t.headers["cache-control"]), /immutable/);
  const none = await app.inject({ url: "/api/design-proposals/d-20261207-000002/shot/phone?size=thumb" });
  assert.equal(none.headers["content-type"], "image/png");
  assert.equal(none.headers["cache-control"], "private, max-age=3600");
});
