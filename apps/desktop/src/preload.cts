/**
 * Preload script: the only bridge between the web UI and Electron.
 * It exposes a tiny, explicit API on `window.kesherDesktop`; the page gets
 * no other access to Node or Electron (contextIsolation + sandbox).
 *
 * Written as CommonJS (.cts) because sandboxed preload scripts cannot be
 * ES modules.
 */
import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";

/**
 * The bridge's channel names: a copy of IPC_CHANNELS in ipc-channels.ts (a sandboxed preload cannot import a file next
 * to it). ipc-channels.test.ts fails when the two differ.
 */
const CH = {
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

contextBridge.exposeInMainWorld("kesherDesktop", {
  /** The page's zoom (the handheld look enlarges everything, as Ctrl+= would); 0.5 to 2. */
  setZoom: (factor: number): void => webFrame.setZoomFactor(Math.min(2, Math.max(0.5, Number(factor) || 1))),
  /** Saves a chat as a PDF (asks where). Resolves with the file, or null if cancelled. */
  saveChatPdf: (id: string): Promise<string | null> => ipcRenderer.invoke(CH.chatPdf, id),
  /** The Text Helper's "Replace": puts the answer in place of the text selected in the app behind it. */
  textPaste: (text: string): Promise<{ pasted?: boolean; error?: string }> => ipcRenderer.invoke(CH.textPaste, text),
  /** The dictation bar: its words, typed where the cursor is (empty: just closes the bar). */
  dictateDone: (text: string): Promise<{ pasted?: boolean; error?: string }> => ipcRenderer.invoke(CH.dictateDone, text),
  /** The dictation key was pressed again: stop and type. Returns a function that stops listening. */
  onDictateStop: (fn: () => void): (() => void) => {
    const on = () => fn();
    ipcRenderer.on(CH.dictateStop, on);
    return () => ipcRenderer.removeListener(CH.dictateStop, on);
  },
  /** The global keys' state ("ok", "taken" by another program, "off"); `true` registers them again after a change. */
  /** The screen lens window: "close", or "open" a chat (#/c/<id>) in the main window. */
  lens: (cmd: "close" | "open", hash?: string): Promise<{ ok?: boolean; error?: string }> => ipcRenderer.invoke(CH.lens, cmd, hash),
  keys: (reload?: boolean): Promise<Record<string, "ok" | "taken" | "off">> => ipcRenderer.invoke(CH.keys, reload === true),
  /** The dictation key was pressed again with the bar hidden: listen again (the bar stays loaded). */
  onDictateStart: (fn: () => void): (() => void) => {
    const on = () => fn();
    ipcRenderer.on(CH.dictateStart, on);
    return () => ipcRenderer.removeListener(CH.dictateStart, on);
  },
  /**
   * Gives the keyboard back to the page after a system dialog (confirm, alert): on Windows Electron leaves the page
   * without keyboard focus once one closes, so nothing could be typed (found by Roee's brother: delete a chat, then
   * New chat).
   */
  refocus: (soft?: boolean): void => ipcRenderer.send(CH.refocus, soft === true),
  /** Opens the system folder picker. Resolves with the path, or null if cancelled. */
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke(CH.pickFolder),
  /** Start with the computer in the background; pass nothing to read it. */
  startup: (on?: boolean): Promise<boolean> => ipcRenderer.invoke(CH.startup, on),
  /** Closes and reopens the app, e.g. after an update. */
  restart: (): Promise<void> => ipcRenderer.invoke(CH.restart),
  /** Opens a folder in Explorer / Finder. */
  openPath: (path: string): Promise<void> => ipcRenderer.invoke(CH.openPath, path),
  /** Runs a program the agent built, when the user clicks Run on its card. */
  runFile: (path: string): Promise<void> => ipcRenderer.invoke(CH.runFile, path),
  /** Opens the system file picker (several files allowed). */
  pickFiles: (): Promise<string[]> => ipcRenderer.invoke(CH.pickFiles),
  /** The full path of a file dropped on the window. */
  pathOf: (file: File): string => webUtils.getPathForFile(file),
  /** Other computers this app connects to (names and addresses; keys never leave the main process). */
  computers: (): Promise<Array<{ name: string; origin: string }>> => ipcRenderer.invoke(CH.computers),
  /** Connects to another computer from its link and opens it in its own window. */
  connectComputer: (link: string): Promise<{ name?: string; error?: string }> => ipcRenderer.invoke(CH.computerConnect, link),
  /** Opens a saved computer in its own window. */
  openComputer: (origin: string): Promise<{ error?: string }> => ipcRenderer.invoke(CH.computerOpen, origin),
  /** Opens one of "My devices" (same Google account) in its own window. */
  openDevice: (id: string): Promise<{ name?: string; error?: string }> => ipcRenderer.invoke(CH.openDevice, id),
  /** Forgets a saved computer (its key and its window's storage). */
  forgetComputer: (origin: string): Promise<void> => ipcRenderer.invoke(CH.computerForget, origin),
  /** Opens kesher-code (the Coding Agent side app) for a conversation in its own window. */
  openCodeApp: (convId: string): Promise<{ error?: string }> => ipcRenderer.invoke(CH.codeApp, convId),
  /** KesherAI's own browser pane: the page is drawn by the app over the area the page reports with bounds. */
  browser: {
    call: (cmd: string, arg?: unknown): Promise<unknown> => ipcRenderer.invoke(CH.browser, cmd, arg),
    /** The pane can open private tabs (`call("private", url)`): in-memory sessions, cleared on close. */
    privateTabs: true,
    onState: (fn: (s: unknown) => void): (() => void) => {
      const on = (_e: unknown, s: unknown) => fn(s);
      ipcRenderer.on(CH.browserState, on);
      return () => ipcRenderer.removeListener(CH.browserState, on);
    },
  },
});
