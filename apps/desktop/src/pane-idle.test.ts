import assert from "node:assert/strict";
import { test } from "node:test";
import { idleTabs, PANE_IDLE_MS, type IdleTab } from "./pane-idle.js";

const tab = (id: number, more: Partial<IdleTab> = {}): IdleTab => ({ id, owner: "user", private: false, parked: false, reader: false, audible: false, loading: false, lastUsed: 0, ...more });
const now = 100 * PANE_IDLE_MS;
const away = { now, hiddenSince: now - PANE_IDLE_MS, phoneDriving: false, chatsRunning: false };

test("tabs unused while the window was hidden the whole idle time are closed", () => {
  assert.deepEqual(idleTabs([tab(1), tab(2, { owner: "agent" })], away), [1, 2]);
  assert.deepEqual(idleTabs([tab(1)], { ...away, hiddenSince: undefined }), [], "the window is on screen");
  assert.deepEqual(idleTabs([tab(1)], { ...away, hiddenSince: now - PANE_IDLE_MS + 1 }), []);
});

test("never a tab in use: the phone, sound, loading, the reader, a private sign-in, recent use", () => {
  const tabs = [
    tab(1, { parked: true }),
    tab(2, { audible: true }),
    tab(3, { loading: true }),
    tab(4, { reader: true }),
    tab(5, { private: true }),
    tab(6, { lastUsed: now - 1000 }),
    tab(7),
  ];
  assert.deepEqual(idleTabs(tabs, away), [7]);
  assert.deepEqual(idleTabs(tabs, { ...away, phoneDriving: true }), []);
});

test("the model's tabs stay while a chat runs or waits", () => {
  assert.deepEqual(idleTabs([tab(1), tab(2, { owner: "agent" })], { ...away, chatsRunning: true }), [1]);
});
