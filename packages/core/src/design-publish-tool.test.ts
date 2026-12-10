import assert from "node:assert/strict";
import { test } from "node:test";
import { designPublishText, driveText, designPublishTools } from "./design-publish-tool.js";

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

test("design_drive_retry: the Drive line names what is left; the tool sends the rest and is a write tool", async () => {
  const view = { uploaded: 2, total: 4, link: "https://drive.google.com/drive/folders/top", designs: [{ folder: "A", link: "https://drive.google.com/drive/folders/fa" }], pending: [{ file: "A/meta.json", error: "Google answered 500" }, { file: "B/board.html" }] };
  assert.match(driveText(view), /2 of 4 files, folder https:\/\/drive\.google\.com\/drive\/folders\/top, 1 design folders; 2 not up yet \(A\/meta\.json: Google answered 500, B\/board\.html\), design_drive_retry/);
  assert.match(designPublishText({ ...status, lastDrive: view }), /Last batch in Google Drive: 2 of 4/);
  const tools = designPublishTools({ now: () => 7, store: () => ({ retryDrive: async () => ({ run: { uploaded: 2, failed: [] }, view: { ...view, uploaded: 4, pending: [] } }) }) as never });
  const retry = tools.find((t) => t.spec.name === "design_drive_retry")!;
  assert.equal(retry.risk, "write");
  const r = (await retry.run({}, {} as never)) as { output: string; surface: unknown };
  assert.match(r.output, /^2 file\(s\) uploaded now, 0 failed\. Last batch in Google Drive: 4 of 4/);
  assert.deepEqual(r.surface, { kind: "design-publish", data: { at: 7 } });
  const refused = designPublishTools({ store: () => ({ retryDrive: async () => { throw new Error("Sign in to Google first (Settings › Google)."); } }) as never }).find((t) => t.spec.name === "design_drive_retry")!;
  const e = (await refused.run({}, {} as never)) as { output: string; isError?: boolean };
  assert.deepEqual([e.isError, /Sign in to Google/.test(e.output)], [true, true]);
});
