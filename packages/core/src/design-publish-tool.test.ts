import assert from "node:assert/strict";
import { test } from "node:test";
import { designPublishText, designPublishTools } from "./design-publish-tool.js";

const status = { dir: "~/.kesher/design-publish", isDefault: true, check: { exists: true, writable: true, reason: "", looksLikeDrive: false }, approved: 2, drive: { available: true, on: false } };

test("design_publish_status: counts, folder and last batch as text; opens the design-publish surface; read only", async () => {
  const text = designPublishText({ ...status, lastBatch: { batchId: "b-1", at: "2026-12-04T10:00:00.000Z", dir: status.dir, written: 3, failed: [{ id: "x", error: "no page" }] } });
  assert.match(text, /Publish folder: ~\/\.kesher\/design-publish \(default\); writable\./);
  assert.match(text, /waiting to be published: 2\./);
  assert.match(text, /Google Drive upload: off\./);
  assert.match(text, /3 written, 1 failed \(no page\)/);
  assert.match(designPublishText({ ...status, check: { exists: false, writable: false, reason: "The disk is full.", looksLikeDrive: true } }), /NOT writable: The disk is full\.; looks like a Google Drive folder/);
  const [tool] = designPublishTools({ now: () => 5, store: () => ({ publishStatus: async () => status }) as never });
  assert.deepEqual([tool!.spec.name, tool!.risk], ["design_publish_status", "read"]);
  const r = (await tool!.run({}, {} as never)) as { surface: unknown };
  assert.deepEqual(r.surface, { kind: "design-publish", data: { at: 5 } });
  const [none] = designPublishTools({ store: () => undefined });
  assert.match(((await none!.run({}, {} as never)) as { output: string }).output, /not ready/);
});
