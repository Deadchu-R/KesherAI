import { test } from "node:test";
import assert from "node:assert/strict";
import { onReach, reportReach, serverReach } from "./server-busy";

test("the strip's state: a failure shows it, a stop is ignored, any answer clears it", () => {
  const seen: string[] = [];
  const stop = onReach((s) => seen.push(s));
  reportReach("aborted", 1);
  assert.equal(serverReach().state, "ok");
  reportReach("timeout", 5);
  reportReach("timeout", 9);
  assert.deepEqual(serverReach(), { state: "timeout", since: 5 });
  reportReach("offline", 10);
  reportReach(undefined, 11);
  assert.deepEqual(serverReach(), { state: "ok", since: 0 });
  stop();
  reportReach("offline", 12);
  assert.deepEqual(seen, ["timeout", "offline", "ok"]);
  reportReach(undefined);
});
