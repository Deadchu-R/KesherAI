import assert from "node:assert/strict";
import { test } from "node:test";
import type { MiniAppStore } from "./mini-app-store.js";
import { miniAppTools } from "./mini-app-tools.js";

const store = (list: unknown[], closed: string[]) => async () => ({ list: () => list, close: () => closed.push("closed") }) as unknown as MiniAppStore;

test("mini_apps_list: read only, names the apps and the page the chat opens, and closes the store", async () => {
  const closed: string[] = [];
  const app = { id: "timer", currentVersion: 2, manifest: { name: "Timer", permission: "sandboxed", pages: [{ id: "main", title: "Main" }] } };
  const [tool] = miniAppTools({ root: "unused", open: store([app], closed) });
  assert.equal(tool!.risk, "read");
  const { output } = await tool!.run({}, {} as never);
  assert.match(output, /Timer \(version 2, sandboxed\): Main/);
  assert.match(output, /The user sees it at #\/mini-apps$/);
  assert.deepEqual(closed, ["closed"]);
});

test("mini_apps_list: no apps still opens the page", async () => {
  const [tool] = miniAppTools({ root: "unused", open: store([], []) });
  assert.match((await tool!.run({}, {} as never)).output, /^No mini-apps are installed\.\nThe user sees it at #\/mini-apps$/);
});
