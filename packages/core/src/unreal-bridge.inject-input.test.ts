import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { UnrealBridge } from "./unreal-bridge.js";
import type WebSocket from "ws";

/** A fake WebSocket that records what is sent and lets us reply. */
class FakeSocket {
  readyState = 1;
  sent: string[] = [];
  onMessage?: (data: string) => void;
  send(data: string): void { this.sent.push(data); }
  close(): void { this.readyState = 3; }
  on(_event: string, _fn: unknown): void {}
  /** Simulate a reply from the editor. */
  reply(msg: Record<string, unknown>): void { this.onMessage?.(JSON.stringify(msg)); }
}

describe("UnrealBridge.injectInput", () => {
  it("sends inject_input with the action path and value", async () => {
    const bridge = new UnrealBridge();
    const socket = new FakeSocket() as unknown as WebSocket;
    // Wire up the message handler the real attach() would set.
    (bridge as unknown as { onMessage: (s: WebSocket, t: string) => Promise<void> }).onMessage(socket, JSON.stringify({ event: "hello", project: "Test", engine: "5.8", bridge: "0.1.34", pid: 123 }));
    await new Promise((r) => setTimeout(r, 0));
    (bridge as unknown as { socket: WebSocket }).socket = socket;
    (bridge as unknown as { info: unknown }).info = { project: "Test", engine: "5.8", bridge: "0.1.34", pid: 123 };

    const promise = bridge.injectInput("/Game/Input/Actions/IA_Jump.IA_Jump", true);
    assert.equal(socket.sent.length, 1);
    const msg = JSON.parse(socket.sent[0]!) as { cmd: string; action: string; value: boolean; id: string };
    assert.equal(msg.cmd, "inject_input");
    assert.equal(msg.action, "/Game/Input/Actions/IA_Jump.IA_Jump");
    assert.equal(msg.value, true);
    socket.reply({ id: msg.id, ok: true, result: { injected: "IA_Jump" } });
    const r = await promise;
    assert.equal(r.injected, "IA_Jump");
  });

  it("rejects when no editor is connected", async () => {
    const bridge = new UnrealBridge();
    await assert.rejects(() => bridge.injectInput("/Game/X.X"), /not connected/i);
  });

  it("rejects an empty action path", async () => {
    const bridge = new UnrealBridge();
    await assert.rejects(() => bridge.injectInput(""), /Missing.*action/i);
  });

  it("passes a vector value through", async () => {
    const bridge = new UnrealBridge();
    const socket = new FakeSocket() as unknown as WebSocket;
    (bridge as unknown as { onMessage: (s: WebSocket, t: string) => Promise<void> }).onMessage(socket, JSON.stringify({ event: "hello", project: "Test", engine: "5.8", bridge: "0.1.34", pid: 123 }));
    await new Promise((r) => setTimeout(r, 0));
    (bridge as unknown as { socket: WebSocket }).socket = socket;
    (bridge as unknown as { info: unknown }).info = { project: "Test", engine: "5.8", bridge: "0.1.34", pid: 123 };

    const promise = bridge.injectInput("/Game/Input/Actions/IA_Move.IA_Move", [0.5, -1]);
    const msg = JSON.parse(socket.sent[0]!) as { cmd: string; value: number[]; id: string };
    assert.deepEqual(msg.value, [0.5, -1]);
    socket.reply({ id: msg.id, ok: true, result: { injected: "IA_Move" } });
    const r = await promise;
    assert.equal(r.injected, "IA_Move");
  });
});