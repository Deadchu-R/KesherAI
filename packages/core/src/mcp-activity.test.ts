import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildConnectorStatus,
  connectorState,
  connectorStateLabel,
  sortConnectorStatus,
  summarizeConnectors,
  type McpServerInfo,
} from "./mcp-activity.ts";

const NOW = 1_700_000_000_000;

function server(overrides: Partial<McpServerInfo> = {}): McpServerInfo {
  return { id: "srv-1", name: "Files", transport: "stdio", enabled: true, status: "connected", ...overrides };
}

describe("connectorState", () => {
  it("maps connected statuses", () => {
    assert.equal(connectorState(server({ status: "connected" })), "connected");
    assert.equal(connectorState(server({ status: "OK" })), "connected");
    assert.equal(connectorState(server({ status: "ready" })), "connected");
  });

  it("maps connecting statuses", () => {
    assert.equal(connectorState(server({ status: "connecting" })), "connecting");
    assert.equal(connectorState(server({ status: "starting" })), "connecting");
  });

  it("maps error statuses and error messages", () => {
    assert.equal(connectorState(server({ status: "error" })), "error");
    assert.equal(connectorState(server({ status: "failed" })), "error");
    assert.equal(connectorState(server({ status: "weird", error: "boom" })), "error");
  });

  it("prefers disabled over any status", () => {
    assert.equal(connectorState(server({ enabled: false, status: "connected" })), "disabled");
  });

  it("falls back to unknown", () => {
    assert.equal(connectorState(server({ status: undefined })), "unknown");
    assert.equal(connectorState(server({ status: "mystery" })), "unknown");
  });
});

describe("buildConnectorStatus", () => {
  it("builds rows in input order with ages from now", () => {
    const rows = buildConnectorStatus([
      server({ id: "a", name: "A", lastActivityAt: NOW - 5_000 }),
      server({ id: "b", name: "B", lastActivityAt: NOW + 1_000 }),
      server({ id: "c", name: "C" }),
    ], NOW);
    assert.deepEqual(rows.map((r) => r.id), ["a", "b", "c"]);
    assert.equal(rows[0].lastActivityAgeMs, 5_000);
    assert.equal(rows[1].lastActivityAgeMs, 0);
    assert.equal(rows[2].lastActivityAgeMs, null);
    assert.equal(rows[0].state, "connected");
    assert.equal(rows[0].enabled, true);
  });

  it("keeps the error message only for error rows", () => {
    const [withError] = buildConnectorStatus([server({ status: "error", error: "nope" })], NOW);
    assert.equal(withError.error, "nope");
    const [ok] = buildConnectorStatus([server({ status: "connected", error: "stale" })], NOW);
    assert.equal("error" in ok, false);
  });

  it("defaults transport and enabled", () => {
    const [row] = buildConnectorStatus([{ id: "x", name: "X" }], NOW);
    assert.equal(row.transport, "unknown");
    assert.equal(row.enabled, true);
    assert.equal(row.state, "unknown");
  });
});

describe("summarizeConnectors", () => {
  it("counts states and flags", () => {
    const rows = buildConnectorStatus([
      server({ id: "1", status: "connected" }),
      server({ id: "2", status: "connecting" }),
      server({ id: "3", status: "error", error: "x" }),
      server({ id: "4", enabled: false }),
      server({ id: "5", status: undefined }),
    ], NOW);
    const summary = summarizeConnectors(rows);
    assert.deepEqual(summary, {
      total: 5, connected: 1, connecting: 1, error: 1, disabled: 1, unknown: 1,
      anyConnected: true, anyError: true,
    });
  });

  it("handles an empty list", () => {
    assert.deepEqual(summarizeConnectors([]), {
      total: 0, connected: 0, connecting: 0, error: 0, disabled: 0, unknown: 0,
      anyConnected: false, anyError: false,
    });
  });
});

describe("sortConnectorStatus", () => {
  it("orders errors first, then connecting, connected, disabled, unknown", () => {
    const rows = buildConnectorStatus([
      server({ id: "ok", status: "connected" }),
      server({ id: "off", enabled: false }),
      server({ id: "err", status: "error", error: "x" }),
      server({ id: "wait", status: "connecting" }),
      server({ id: "?", status: undefined }),
    ], NOW);
    assert.deepEqual(sortConnectorStatus(rows).map((r) => r.id), ["err", "wait", "ok", "off", "?"]);
  });

  it("puts recent activity first within a state and does not mutate input", () => {
    const rows = buildConnectorStatus([
      server({ id: "old", name: "Old", status: "connected", lastActivityAt: NOW - 60_000 }),
      server({ id: "new", name: "New", status: "connected", lastActivityAt: NOW - 1_000 }),
    ], NOW);
    const sorted = sortConnectorStatus(rows);
    assert.deepEqual(sorted.map((r) => r.id), ["new", "old"]);
    assert.deepEqual(rows.map((r) => r.id), ["old", "new"]);
  });
});

describe("connectorStateLabel", () => {
  it("returns Hebrew and English labels", () => {
    assert.equal(connectorStateLabel("connected", "he"), "מחובר");
    assert.equal(connectorStateLabel("connected", "en"), "Connected");
    assert.equal(connectorStateLabel("error", "he"), "שגיאה");
    assert.equal(connectorStateLabel("disabled"), "Disabled");
  });
});
