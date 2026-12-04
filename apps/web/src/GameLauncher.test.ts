import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { IOS_HEAP_LIMIT_MB, readHeapMB } from "./GameLauncher.js";

/**
 * GE-22 unit checks for the mobile player shell. The hooks need a DOM so we only cover the pure helpers here; the
 * panel's visual behaviour is verified manually on the 390 px board and a real phone (see docs/WORK_LIST.md).
 */

describe("GameLauncher", () => {
  it("exposes the iOS heap limit constant", () => {
    assert.equal(IOS_HEAP_LIMIT_MB, 512);
  });

  it("returns undefined when performance.memory is absent", () => {
    const original = (performance as Performance & { memory?: unknown }).memory;
    delete (performance as Performance & { memory?: unknown }).memory;
    try {
      assert.equal(readHeapMB(), undefined);
    } finally {
      if (original !== undefined) (performance as Performance & { memory?: unknown }).memory = original;
    }
  });

  it("converts usedJSHeapSize to megabytes when present", () => {
    const original = (performance as Performance & { memory?: unknown }).memory;
    (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory = { usedJSHeapSize: 256 * 1024 * 1024 };
    try {
      assert.equal(readHeapMB(), 256);
    } finally {
      if (original === undefined) delete (performance as Performance & { memory?: unknown }).memory;
      else (performance as Performance & { memory?: unknown }).memory = original;
    }
  });
});