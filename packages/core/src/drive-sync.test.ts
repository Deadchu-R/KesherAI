import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DriveSync, type CloudStore, type SyncStatus } from "./drive-sync.js";
import { Library } from "./library.js";

test("a delete the cloud did not take is tried again, also after a restart, and the item does not come back", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "drive-sync-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const library = new Library(dir, () => undefined);
  await library.load();
  const chat = { id: "c-1", title: "one", projectId: null, createdAt: "2000-01-01T00:00:00Z", updatedAt: "2000-01-01T00:00:00Z", messages: [] };
  await library.applyRemote("conversations", chat as never);
  const files = new Set(["c-1"]);
  let down = true;
  const cloud: CloudStore = {
    connected: true,
    list: async () => [...files].map((id) => ({ fileId: id, kind: "conversations", id, updatedAt: chat.updatedAt })),
    download: async () => chat,
    upload: async () => undefined,
    remove: async (_kind, id) => {
      if (down) throw new Error("offline");
      files.delete(id);
    },
  };
  // A cloud that synced before.
  const config: SyncStatus = { lastSync: "2026-12-01T00:00:00.000Z" };
  const save = async () => undefined;
  const first = new DriveSync(cloud, library, config, save);
  await library.deleteConversation("c-1");
  assert.deepEqual(config.pendingDeletes, ["conversations/c-1"]);
  assert.deepEqual(await first.syncNow(), { downloaded: 0, uploaded: 0 });
  assert.equal(config.lastError, "offline");
  assert.deepEqual(library.items(), []);
  // A new run has only what was saved.
  down = false;
  const second = new DriveSync(cloud, library, config, save);
  assert.deepEqual(await second.syncNow(), { downloaded: 0, uploaded: 0 });
  assert.equal(files.size, 0);
  assert.equal(config.pendingDeletes, undefined);
  assert.equal(config.lastError, undefined);
  assert.deepEqual(library.items(), []);
});
