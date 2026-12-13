import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createToolCapabilityRegistry } from "./tool-capability-registry.js";

describe("tool-capability-registry", () => {
  test("classifies default read-only tools", () => {
    const reg = createToolCapabilityRegistry();
    assert.equal(reg.getToolCapability("read_file"), "readOnly");
    assert.equal(reg.getToolCapability("web_search"), "readOnly");
    assert.equal(reg.getToolCapability("computer_screenshot"), "readOnly");
  });

  test("classifies default approval-required tools", () => {
    const reg = createToolCapabilityRegistry();
    assert.equal(reg.getToolCapability("run_command"), "approvalRequired");
    assert.equal(reg.getToolCapability("write_file"), "approvalRequired");
    assert.equal(reg.getToolCapability("browser_click"), "approvalRequired");
  });

  test("returns undefined for unknown tools", () => {
    const reg = createToolCapabilityRegistry();
    assert.equal(reg.getToolCapability("nonexistent_tool"), undefined);
  });

  test("respects custom readOnly and approvalRequired sets", () => {
    const reg = createToolCapabilityRegistry({
      readOnly: ["custom_read"],
      approvalRequired: ["custom_exec"],
    });
    assert.equal(reg.getToolCapability("custom_read"), "readOnly");
    assert.equal(reg.getToolCapability("custom_exec"), "approvalRequired");
    // Defaults are replaced, not merged.
    assert.equal(reg.getToolCapability("read_file"), undefined);
  });

  test("exposes readOnly and approvalRequired as iterable sets", () => {
    const reg = createToolCapabilityRegistry();
    assert.ok(reg.readOnly.has("read_file"));
    assert.ok(reg.approvalRequired.has("run_command"));
    // ReadonlySet is a TS-only contract; at runtime it is still a Set.
    // Verify the sets are iterable and contain expected entries.
    assert.equal([...reg.readOnly].length > 0, true);
    assert.equal([...reg.approvalRequired].length > 0, true);
  });

  test("returns undefined when cancellationToken is already aborted", () => {
    const reg = createToolCapabilityRegistry();
    const ctl = new AbortController();
    ctl.abort();
    assert.equal(reg.getToolCapability("read_file", ctl.signal), undefined);
    assert.equal(reg.getToolCapability("run_command", ctl.signal), undefined);
  });

  test("returns capability when cancellationToken is not aborted", () => {
    const reg = createToolCapabilityRegistry();
    const ctl = new AbortController();
    assert.equal(reg.getToolCapability("read_file", ctl.signal), "readOnly");
    assert.equal(reg.getToolCapability("run_command", ctl.signal), "approvalRequired");
  });
});