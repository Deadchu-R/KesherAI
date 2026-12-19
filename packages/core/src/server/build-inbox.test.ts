import { test } from "node:test";
import assert from "node:assert/strict";
import { keyFailures } from "./build-inbox.js";

test("keyFailures: only the relay's failed tasks whose note is a refused key", () => {
  const tasks = [
    { id: "a", status: "failed", runBy: "ghostcli", note: "POST https://ghostcli.cloud/v1/chat/completions → 401 Unauthorized: Missing Authorization" },
    { id: "b", status: "failed", runBy: "ghostcli", note: "GhostCLI refused the key (401: bad key). Check the key and address in Settings > Connections." },
    { id: "c", status: "failed", runBy: "ghostcli", note: "typecheck failed" },
    { id: "d", status: "waiting", runBy: "ghostcli", note: "401" },
    { id: "e", status: "failed", runBy: "opencode", note: "401 Unauthorized" },
  ];
  assert.deepEqual(keyFailures(tasks, "ghostcli"), ["a", "b"]);
});
