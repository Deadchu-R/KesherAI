import { machineHandedOver } from "../kesherd-computer.js";
import type { RustGroupSlot } from "./slot.js";

/**
 * Computer control (kesherd-computer.ts): the switch is `kesherd.owners.machine`. The app reads it at every call of the
 * computer's host channel and kesherd at every request, so off applies at once; the app opens the channel when it starts,
 * so on applies at the next start.
 *
 * Not ready: the card only turns it off. With it on, the app does everything as before: it forwards no route here
 * (rust-forward.ts) and nothing in kesherd builds a computer over the host calls. Still needed (RUST_SPLIT.md, MC):
 * the `turns` and `tools` groups; kesherd's computer wired to the app's Stop, Pause and switch, to the chat and to the
 * planners and image reading; the computer, control task and live view routes; the terminal (a WebSocket through the
 * app with its checks) and the editor's file read and save; the browser's real pane and socket; remote desktop; the
 * gates and the review in docs/security/rust-machine-mc14-mc42.md; a PC check.
 */
export const machine: RustGroupSlot = {
  id: "machine",
  he: "שליטה במחשב",
  en: "Computer control",
  ready: false,
  dependsOn: ["turns", "tools"],
  // The same reading as the server's own (server.ts), so the card shows on whenever the channel opens.
  on: machineHandedOver,
};
