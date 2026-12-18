import { useEffect, useState } from "react";
import type { ConversationSummary, Project } from "@kesher/shared";
import { ApiError, api } from "./api";
import { startPolling } from "./poll";
import { pickModel } from "./ModelPicker";
import { padRumble, rumbleFor } from "./pad-rumble";

/**
 * The sidebar's data: projects and conversation summaries, shared by every
 * screen. Call {@link refreshLibrary} after creating, renaming or deleting
 * something and every subscriber updates.
 */
let state: { projects: Project[]; conversations: ConversationSummary[] } = { projects: [], conversations: [] };
const listeners = new Set<() => void>();

/** Reloads projects and conversations from the server. */
export async function refreshLibrary(): Promise<void> {
  const [projects, conversations] = await Promise.all([
    api<Project[]>("/api/projects"),
    api<ConversationSummary[]>("/api/conversations"),
  ]);
  state = { projects, conversations };
  listeners.forEach((l) => l());
}

/** @returns The current projects and conversations; re-renders when they change. */
export function useLibrary() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const l = () => setTick((n) => n + 1);
    listeners.add(l);
    if (state.projects.length === 0 && state.conversations.length === 0) void refreshLibrary().catch(() => undefined);
    return () => {
      listeners.delete(l);
    };
  }, []);
  return state;
}

/** Desktop-only helpers the Electron preload script exposes. */
interface DesktopBridge {
  pickFolder(): Promise<string | null>;
  /** Missing in desktop apps older than 0.3.2. */
  restart?(): Promise<void>;
  /** Opens a folder in Explorer / Finder. Missing before 0.3.3. */
  openPath?(path: string): Promise<void>;
  /** Runs a program the agent built (the user clicked Run). Missing before 0.4.1. */
  runFile?(path: string): Promise<void>;
  /** Picks one or more files. Missing before 0.3.3. */
  pickFiles?(): Promise<string[]>;
  /** The path of a file dropped on the window. Missing before 0.3.3. */
  pathOf?(file: File): string;
  /** Start with the computer in the background (no window). Missing before 0.4.28. */
  startup?(on?: boolean): Promise<boolean>;
  /** Saves a chat as a PDF; null when cancelled. Missing before 0.4.63. */
  saveChatPdf?(id: string): Promise<string | null>;
  /** Other computers this app connects to. Missing before 0.5.19. */
  computers?(): Promise<Array<{ name: string; origin: string }>>;
  connectComputer?(link: string): Promise<{ name?: string; error?: string }>;
  openComputer?(origin: string): Promise<{ error?: string }>;
  forgetComputer?(origin: string): Promise<void>;
  /** Opens kesher-code (the Coding Agent side app) for a conversation in its own window. */
  openCodeApp?(convId: string): Promise<{ error?: string }>;
  /** KesherAI's own browser pane (desktop app 0.6.136 and newer). */
  browser?: { call(cmd: string, arg?: unknown): Promise<unknown>; onState(fn: (s: unknown) => void): () => void; /** Private tabs (`call("private", url)`), T7. */ privateTabs?: boolean };
  /** Opens one of "My devices" (same Google account). Missing before 0.5.22. */
  openDevice?(id: string): Promise<{ name?: string; error?: string }>;
  /** The Text Helper's "Replace" (only in its own window). Missing before 0.6.199. */
  textPaste?(text: string): Promise<{ pasted?: boolean; error?: string }>;
  /** The screen lens window (Ctrl+Alt+L): close it, or open a chat in the main window. Missing before 0.6.337. */
  lens?(cmd: "close" | "open", hash?: string): Promise<{ ok?: boolean; error?: string }>;
  /** The dictation bar (Ctrl+Alt+D). Missing before 0.6.205. */
  dictateDone?(text: string): Promise<{ pasted?: boolean; error?: string }>;
  onDictateStop?(fn: () => void): () => void;
  onDictateStart?(fn: () => void): () => void;
  /** Gives the keyboard back to the page after a system dialog. Missing before 0.6.366. */
  refocus?(soft?: boolean): void;
  /** Global keys: their state, or registered again after Settings → Keyboard changed. Missing before 0.6.209. */
  keys?(reload?: boolean): Promise<Record<string, "ok" | "taken" | "off">>;
}

/** @returns The desktop bridge when running in the desktop app, else `undefined`. */
export function desktop(): DesktopBridge | undefined {
  return (window as unknown as { kesherDesktop?: DesktopBridge }).kesherDesktop;
}

/**
 * Creates a conversation and opens it.
 *
 * @param body - Kind, project, folder, model.
 * @returns The new conversation's id.
 */
export async function createConversation(body: {
  kind: "chat" | "code";
  projectId?: string | null;
  workspace?: string;
  modelId?: string;
  personaId?: string;
  /** A code session in its own git worktree and branch. */
  worktree?: boolean;
  /** No memory read or filed, left out of search. */
  incognito?: boolean;
  /** A named environment's id, or "none" (code sessions). */
  environment?: string;
  /** How the agent may act ("plan": it changes nothing). */
  mode?: "plan" | "ask" | "auto-edit" | "auto";
}, opts: { open?: boolean } = {}): Promise<string> {
  let c: { id: string };
  try {
    c = await api<{ id: string }>("/api/conversations", { method: "POST", body });
  } catch (e) {
    // No chat model yet: let the user choose one instead of showing an error.
    if (!(e instanceof ApiError) || e.code !== "no-model") throw e;
    const modelId = await pickModel(e.category ?? "chat");
    if (!modelId) return "";
    c = await api<{ id: string }>("/api/conversations", { method: "POST", body: { ...body, modelId } });
  }
  await refreshLibrary();
  // A chat made for an attachment on the start screen opens only when the message is sent.
  if (opts.open !== false) location.hash = `#/c/${c.id}`;
  return c.id;
}

const toastListeners = new Set<(msg: string) => void>();

/**
 * Shows a short message at the bottom of the screen (errors that have no
 * better place, like a failed "New chat").
 *
 * @param message - Text to show.
 */
export function toast(message: string): void {
  toastListeners.forEach((l) => l(message));
}

/** @returns The current toast message, cleared after a few seconds. */
export function useToast(): string {
  const [msg, setMsg] = useState("");
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const l = (m: string) => {
      setMsg(m);
      clearTimeout(timer);
      timer = setTimeout(() => setMsg(""), 6000);
    };
    toastListeners.add(l);
    return () => {
      toastListeners.delete(l);
      clearTimeout(timer);
    };
  }, []);
  return msg;
}

let activity: Record<string, "running" | "waiting"> = {};
const activityListeners = new Set<() => void>();
let activityStop: (() => void) | undefined;
async function pollActivity(): Promise<void> {
  const next = await api<Record<string, "running" | "waiting">>("/api/conversations/activity").catch(() => activity);
  if (JSON.stringify(next) !== JSON.stringify(activity)) {
    const felt = rumbleFor(activity, next);
    if (felt) padRumble(felt);
    activity = next;
    activityListeners.forEach((l) => l());
  }
}

/**
 * @returns Which conversations are working or waiting for you right now
 * (several can run at once, each with its own model); polled every 2 s.
 */
export function useActivity(): Record<string, "running" | "waiting"> {
  const [, setTick] = useState(0);
  useEffect(() => {
    const l = () => setTick((n) => n + 1);
    activityListeners.add(l);
    // Every 2 s while the tab is open, every 10 s while it is hidden (poll.ts).
    activityStop ??= startPolling(pollActivity, 2000);
    return () => {
      activityListeners.delete(l);
      if (activityListeners.size === 0) {
        activityStop?.();
        activityStop = undefined;
      }
    };
  }, []);
  return activity;
}
