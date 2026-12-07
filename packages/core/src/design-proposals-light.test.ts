import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import { listRev, summaryProposal, SUMMARY_NOTES_CHARS, SUMMARY_NOTE_CHARS } from "./design-proposals-light.js";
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
