/**
 * The names of the desktop bridge's IPC channels, in one place for main.ts.
 *
 * preload.cts keeps its own copy of this map: a sandboxed preload can only `require` Electron's own modules, never a
 * file next to it, so it cannot import this one. ipc-channels.test.ts checks that both maps are the same and that no
 * channel name is written anywhere else in either file.
 */

/** Every `kesher:*` channel between the web UI (preload.cts) and the main process, by name. */
export const IPC_CHANNELS = {
  chatPdf: "kesher:chat-pdf",
  textPaste: "kesher:text-paste",
  dictateDone: "kesher:dictate-done",
  dictateStop: "kesher:dictate-stop",
  dictateStart: "kesher:dictate-start",
  lens: "kesher:lens",
  keys: "kesher:keys",
  refocus: "kesher:refocus",
  pickFolder: "kesher:pick-folder",
  startup: "kesher:startup",
  restart: "kesher:restart",
  openPath: "kesher:open-path",
  runFile: "kesher:run-file",
  pickFiles: "kesher:pick-files",
  computers: "kesher:computers",
  computerConnect: "kesher:computer-connect",
  computerOpen: "kesher:computer-open",
  openDevice: "kesher:open-device",
  computerForget: "kesher:computer-forget",
  browser: "kesher:browser",
  browserState: "kesher:browser-state",
  codeApp: "kesher:code-app",
} as const;

/** One of the desktop bridge's channel names. */
export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];
