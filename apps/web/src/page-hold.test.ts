import assert from "node:assert/strict";
import { test } from "node:test";
import { installPageHold, safeToRebuild } from "./page-hold";

function fakePage(hash = "#/") {
  const found: Record<string, unknown[]> = { boxes: [], open: [] };
  let onInput: ((e: { target: unknown }) => void) | undefined;
  let release!: () => void;
  const track = { readyState: "live" };
  const win = {
    location: { hash },
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } },
    fetch: (_url: string, _init?: { method?: string }) => new Promise<void>((r) => (release = r)),
    document: {
      addEventListener: (_e: string, fn: (e: { target: unknown }) => void) => (onInput = fn),
      querySelectorAll: (sel: string) => (sel.startsWith("textarea") ? found.boxes! : found.open!),
    },
  };
  installPageHold(win as never);
  const hold = () => (win as unknown as { kesherHold(): string }).kesherHold();
  return { win, hold, found, track, type: (target: unknown) => onInput!({ target }), release: () => release() };
}

test("only pages that a reload rebuilds are safe", () => {
  for (const h of ["", "#/", "#/c/ab-1", "#/tasks", "#/task-inbox?research", "#/runs/x", "#/archived"]) assert.equal(safeToRebuild(h), true, h);
  for (const h of ["#/remote", "#/settings", "#/code", "#/canvas/1", "#/dictate", "#/study", "#/docs/1"]) assert.equal(safeToRebuild(h), false, h);
});

test("an untouched chat page holds nothing", () => {
  assert.equal(fakePage("#/c/abc").hold(), "");
  assert.equal(fakePage("#/code").hold(), "page");
});

test("a live microphone, camera or screen holds until its tracks end", async () => {
  const p = fakePage();
  await p.win.navigator.mediaDevices.getUserMedia();
  assert.equal(p.hold(), "media");
  p.track.readyState = "ended";
  assert.equal(p.hold(), "");
});

test("a request that writes holds until it ends; reading does not", async () => {
  const p = fakePage();
  void p.win.fetch("/api/x");
  assert.equal(p.hold(), "");
  const sent = p.win.fetch("/api/upload", { method: "POST" });
  assert.equal(p.hold(), "saving");
  p.release();
  await sent;
  await new Promise((r) => setImmediate(r));
  assert.equal(p.hold(), "");
});

test("text in a box, or typed into a field that is still there, holds", () => {
  const p = fakePage();
  p.found.boxes!.push({ value: "  " });
  assert.equal(p.hold(), "");
  p.found.boxes!.push({ value: "a draft" });
  assert.equal(p.hold(), "typed");
  p.found.boxes!.length = 0;
  p.found.boxes!.push({ textContent: "in an editor" });
  assert.equal(p.hold(), "typed");
  p.found.boxes!.length = 0;
  const field = { type: "text", value: "half a name", isConnected: true };
  p.type(field);
  assert.equal(p.hold(), "typed");
  field.isConnected = false;
  assert.equal(p.hold(), "");
});

test("a dialog, an embedded page or a picked answer holds", () => {
  const p = fakePage();
  p.found.open!.push({});
  assert.equal(p.hold(), "open");
});
