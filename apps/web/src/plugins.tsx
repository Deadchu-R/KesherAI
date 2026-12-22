import { useEffect, useRef, useState } from "react";
import { refreshParts } from "./parts";
import type { GodotSceneInput, PageInput, UnitySceneInput, UnrealLevelInput } from "./page-input";
import { api, withToken } from "./api";
import { projectAssetCall, type OpenedProject } from "./project-assets-host";
import { createConversation, toast } from "./library";
import { getLocale } from "./i18n";
import { pluginAskMessage, surfaceFrameEvent, type PluginSurfaceDecl, type SurfaceFrameEvent } from "./plugin-surfaces";
import { requestInstall } from "./InstallWindow";
import { backHref, checkRequest, isEditor, openHref, runHandoff, ticketOf, image3dAvailable, type Capabilities, type EditorId, type HandoffDeps, type OpenRequest } from "./editor-handoff";

/** A file as a `data:` URL, the form plugin pages get pictures and sound in. */
/**
 * A file a plugin page handed over: only a `data:` URL is read, never an address, which would be fetched with this
 * app's rights (security review, scan 145).
 */
/** How many Unreal mesh shapes are asked for at once (a level has hundreds; the computer reads them four at a time). */
const MESH_AT_ONCE = 4;
let meshActive = 0;
const meshWaiting: Array<() => void> = [];

/**
 * Runs one mesh request when one of the four places is free, so a big level does not send hundreds at once.
 *
 * @param job - The request.
 * @returns Its answer.
 */
async function meshSlot<T>(job: () => Promise<T>): Promise<T> {
  if (meshActive >= MESH_AT_ONCE) await new Promise<void>((go) => meshWaiting.push(go));
  else meshActive++;
  try {
    return await job();
  } finally {
    const next = meshWaiting.shift();
    if (next) next();
    else meshActive--;
  }
}

function fromDataUrl(given: unknown): Promise<Response> {
  const url = String(given ?? "");
  const m = /^data:([^,;]*)((?:;[^,;]*)*?)(;base64)?,/.exec(url);
  if (!m) return Promise.reject(new Error("Send the file as a data: URL."));
  // Read here, not with fetch: the app's own CSP (connect-src 'self') does not let it fetch data: addresses, which
  // is what made "Send to the chat" do nothing in the desktop app (found on the PC, 0.6.375).
  const body = url.slice(m[0].length);
  let bytes: Uint8Array<ArrayBuffer>;
  if (m[3]) {
    const bin = atob(body);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else bytes = new Uint8Array(new TextEncoder().encode(decodeURIComponent(body)));
  return Promise.resolve(new Response(new Blob([bytes], { type: m[1] || "application/octet-stream" })));
}

/**
 * Each editor is a part of its own (asked 2026-11-18): when one editor needs another (the video editor's sound into the
 * sound editor), the other may be off. This shows the Install window (what it is, its size and where it is saved),
 * installs it on the computer (from the phone too) and waits for the plugin to load, so the caller can go on with the
 * same action.
 *
 * @param part - The part's id (packages/shared/src/parts.ts; an editor's id is its plugin id).
 * @param why - What she was doing, for the window.
 * @returns Whether it is on now.
 */
export async function offerPart(part: string, why: string): Promise<boolean> {
  const parts = await refreshParts();
  const it = parts.find((x) => x.id === part);
  if (!it) return false;
  if (it.on) return true;
  if (!(await requestInstall(part, why))) return false;
  await refreshParts();
  for (let i = 0; i < 20; i++) {
    await refreshPluginUi();
    if (!it.plugin || cache.pages.some((pg) => pg.pluginId === it.plugin)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** The hand-off's hooks in the app: parts, the Install window, and the address bar (editor-handoff.ts). */
const handoffDeps: HandoffDeps = {
  installed: async (id) => (await refreshParts()).some((x) => x.id === id && x.on),
  offerInstall: (id, why) => offerPart(id, why),
  go: (href) => {
    location.hash = href;
  },
};

/**
 * Saves a file a page handed over (a `data:` URL) in a chat's folder, for the editors' hand-off.
 *
 * @param chat - The chat's id.
 * @param data - The file as a `data:` URL.
 * @param name - Its name (at most 120 characters; the server makes it unique).
 * @returns Its path in the chat (`shared/<name>`).
 * @throws Error when it is empty, over 300 MB, or the server refuses it.
 */
async function saveInChat(chat: string, data: unknown, name: string): Promise<string> {
  const bytes = await fromDataUrl(data).then((x) => x.blob());
  if (!bytes.size || bytes.size > 300 * 1024 * 1024) throw new Error("The file is empty or larger than 300 MB.");
  const up = await fetch(withToken(`/api/conversations/${encodeURIComponent(chat)}/files?name=${encodeURIComponent(name.slice(0, 120))}`), { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes });
  if (!up.ok) throw new Error(((await up.json().catch(() => ({}))) as { error?: string }).error ?? String(up.status));
  return `shared/${((await up.json()) as { name: string }).name}`;
}

/**
 * Which optional tools the "Edit in…" menus can use. In remote the same question goes to the PC.
 *
 * @param conversationId - The chat the editor was opened from: when its computer choice sends 3D work to another
 *   computer, "Make 3D" is offered even if this one has no ComfyUI flow.
 * @returns `image3d`: a picture-to-3D flow is ready here (listed, installed, allowed by business mode) or runs elsewhere.
 */
export async function editorCapabilities(conversationId?: string): Promise<Capabilities> {
  const flows = await api<Array<{ id: string; installed?: boolean; allowed?: boolean }>>("/api/comfy-ui/flows").catch(() => []);
  const where = conversationId ? await api<{ target?: string }>(`/api/devices/target?kind=3d&conversation=${encodeURIComponent(conversationId)}`).catch(() => undefined) : undefined;
  return { image3d: image3dAvailable(flows, where?.target) };
}

/** The item a plugin surface's frame shows (what its page gets from `surface.item`). */
export interface SurfaceFrameItem {
  id: string;
  title?: string;
  /** The surface's name, for the ask message. */
  surfaceTitle: string;
  /** What the phone does with it (`edit`, `view+ask`, `open-on-pc`). */
  phone: string;
  /** Hears the page's `surface.selection` and `surface.saved` (the panel's ask bar and "Saved" mark). */
  onEvent?: (e: SurfaceFrameEvent) => void;
}

/** What active plugins add to the interface (from `/api/plugins/ui`). */
export interface PluginUi {
  pages: Array<{ pluginId: string; id: string; title: string; icon?: string; file: string; layout?: "page" | "app"; uses?: string[] }>;
  panels: Array<{ pluginId: string; id: string; title: string; file: string; uses?: string[] }>;
  /** The plugins' `ui.surfaces` (plugin-surfaces.ts). */
  surfaces: PluginSurfaceDecl[];
  styles: Array<{ pluginId: string; file: string }>;
  composerActions: Array<{ pluginId: string; id: string; label: string; prompt: string }>;
  /** The key in plugin pages' addresses: it opens only plugins' files (never the app's token). */
  filesKey?: string;
}

const EMPTY: PluginUi = { pages: [], panels: [], surfaces: [], styles: [], composerActions: [] };
let cache: PluginUi = EMPTY;
const listeners = new Set<() => void>();

/** Reloads what plugins add (after installing, enabling or removing one). */
export async function refreshPluginUi(): Promise<void> {
  cache = await api<PluginUi>("/api/plugins/ui").catch(() => EMPTY);
  listeners.forEach((l) => l());
}
let loaded = false;

/** @returns What active plugins add to the interface; re-renders when it changes. */
export function usePluginUi(): PluginUi {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    if (!loaded) {
      loaded = true;
      void refreshPluginUi();
    }
    return () => {
      listeners.delete(l);
    };
  }, []);
  return cache;
}

/**
 * URL of a plugin's file. The token is a path segment so the page's own
 * relative links (scripts, styles, images) keep it inside a sandboxed frame.
 *
 * @param pluginId - Plugin.
 * @param file - Path inside the plugin folder.
 * @returns The URL.
 */
export function pluginFileUrl(pluginId: string, file: string, filesKey?: string): string {
  const token = filesKey || cache.filesKey || "local";
  return `/api/plugin-files/${encodeURIComponent(token)}/${pluginId}/${file.split("/").map(encodeURIComponent).join("/")}`;
}

/** Adds every plugin stylesheet (themes, visual mods) to the page. */
export function PluginStyles() {
  const { styles } = usePluginUi();
  return (
    <>
      {styles.map((st) => (
        <link key={`${st.pluginId}/${st.file}`} rel="stylesheet" href={pluginFileUrl(st.pluginId, st.file)} data-plugin={st.pluginId} />
      ))}
    </>
  );
}

type Call = { kesher: 1; id: number; method: string; params?: Record<string, unknown> };

/**
 * A guest of a shared project in a scene (GuestApp's Scenes tab): the engine project by its path inside the shared
 * folder, the scene, the guest's role, and the plugin files key (a guest cannot read /api/plugins/ui).
 */
export interface GuestSceneInput {
  engine: "godot" | "unity";
  project: string;
  scene: string;
  role: "read" | "edit";
  filesKey: string;
}

/**
 * What a plugin page may ask for when a guest opened it: the scene (read only), the models it shows, the room's beats,
 * its own files and a toast; nothing else (everything else is the owner's and would only be refused by the server).
 *
 * @param g - The guest's scene.
 * @param pluginId - The page's plugin.
 * @param uses - Its declared models.
 * @param method - What the page asked.
 * @param p - The page's parameters.
 * @returns The answer.
 */
async function guestCall(g: GuestSceneInput, pluginId: string, uses: string[], method: string, p: Record<string, unknown>): Promise<unknown> {
  const where = { engine: g.engine, project: g.project, scene: g.scene };
  const q = new URLSearchParams(where).toString();
  switch (method) {
    case "info":
      return { pluginId, locale: getLocale(), conversationId: null, uses, apiVersion: 3, guest: g.role };
    case "editor.input": {
      const r = await api<{ nodes?: unknown[]; objects?: unknown[]; view?: string; bounds?: unknown; canvas?: unknown }>(`/api/guest/scene?${q}`);
      const name = g.scene.split("/").pop();
      return { ...(g.engine === "godot" ? { godot: { scene: g.scene, nodes: r.nodes ?? [] } } : { unity: { scene: g.scene, objects: r.objects ?? [], view: r.view, bounds: r.bounds, canvas: r.canvas } }), name, guest: { role: g.role } };
    }
    case "standin.asset": {
      const res = await fetch(withToken(`/api/guest/scene/asset?${q}&path=${encodeURIComponent(String(p.path ?? ""))}`));
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? String(res.status));
      return res.arrayBuffer();
    }
    // The room: "waiting" while nobody of the owner's has the scene open, "full" past six guests; a beat over the
    // limit (429) throws, so the page keeps what it shows.
    case "room.beat": {
      const res = await fetch(withToken("/api/guest/rooms/beat"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...where, tab: String(p.tab ?? ""), camera: p.camera, selection: p.selection }) });
      const j = (await res.json().catch(() => ({}))) as { others?: unknown[]; code?: string; error?: string };
      if (res.status === 409) return { others: [], waiting: j.code === "not-open", full: j.code === "full" };
      if (!res.ok) throw new Error(j.error ?? String(res.status));
      return j;
    }
    case "room.leave":
      return api("/api/guest/rooms/leave", { method: "POST", body: { ...where, tab: String(p.tab ?? "") } });
    case "own.file": {
      const path = String(p.path ?? "");
      if (!/^[\w-]+(\/[\w.-]+)*$/.test(path) || path.split("/").includes("..")) throw new Error("Give a path inside the plugin's folder.");
      const res = await fetch(pluginFileUrl(pluginId, path, g.filesKey));
      if (!res.ok) throw new Error(`${path}: ${res.status}`);
      return res.arrayBuffer();
    }
    case "toast":
      toast(String(p.text ?? ""));
      return true;
    default:
      throw new Error(getLocale() === "he" ? "זה לא פתוח לאורחים." : "This is not open to guests.");
  }
}

/**
 * A plugin page or panel in a sandboxed frame (scripts run, but it cannot
 * read the app, its token or its storage). It talks to the app through
 * `postMessage`; the plugin's page can use the tiny client in
 * docs/PLUGINS.md (`kesher.call("chat", …)`).
 *
 * @param props.pluginId - Plugin.
 * @param props.file - Its HTML file.
 * @param props.title - Accessible title.
 * @param props.conversationId - For panels: the open conversation.
 * @param props.onInsertPrompt - For panels: puts text into the composer.
 * @param props.input - For pages: a file of a chat it was opened with ("Edit" on a chat's picture), which the page
 *   reads with `editor.input` and may send back to that chat only, with `chat.sendFile`.
 * @param props.surfaceItem - For a plugin surface (ui.surfaces) in the chat: the item it shows; the page reads it with
 *   `surface.item` and asks the chat about it with `surface.ask`.
 * @param props.guest - For a guest of a shared project: the scene they opened; the page then reaches only guestCall.
 */
export function PluginFrame({ pluginId, file, title, conversationId, onInsertPrompt, uses = [], input, godot, unity, unreal, guest, surfaceItem }: { pluginId: string; file: string; title: string; conversationId?: string; onInsertPrompt?: (text: string) => void; uses?: string[]; input?: PageInput; godot?: GodotSceneInput; unity?: UnitySceneInput; unreal?: UnrealLevelInput; guest?: GuestSceneInput; surfaceItem?: SurfaceFrameItem }) {
  const ref = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    const reply = (id: number, body: { result?: unknown; error?: string; partial?: string }) => frame.contentWindow?.postMessage({ kesher: 1, id, ...body }, "*");
    // A plugin uses only the local models it declared in its manifest ("uses"), which the user saw before installing it.
    const need = (use: string) => {
      if (!uses.includes(use)) throw new Error(`This plugin did not ask to use the ${use} models (add "${use}" to "uses" in kesher-plugin.json).`);
    };
    const imageModel = async (given: unknown) => {
      if (typeof given === "string") return given;
      const s = await api<{ activeModels?: Record<string, string> }>("/api/settings");
      const id = s.activeModels?.image;
      if (!id) throw new Error("No picture model is chosen yet (Models → Pictures).");
      return id;
    };
    // "Open from project": the game project this page opened last (a prefab's meshes are read from it).
    const opened: OpenedProject = {};
    const handle = async (msg: Call): Promise<unknown> => {
      const p = msg.params ?? {};
      if (guest) return guestCall(guest, pluginId, uses, msg.method, p);
      if (msg.method.startsWith("project.")) return projectAssetCall(pluginId, msg.method, p, opened);
      switch (msg.method) {
        case "info":
          return { pluginId, locale: getLocale(), conversationId: conversationId ?? input?.conversationId ?? null, uses, apiVersion: 3 };
        // The file the page was opened with (a picture of a chat), as a data URL.
        case "editor.input": {
          // A Godot scene without Godot: its nodes (the 3D editor builds a stand-in of them).
          if (godot && !input) {
            need("model");
            const r = await api<{ nodes: unknown[]; mtime: number }>(`/api/godot/scene?project=${encodeURIComponent(godot.project)}&scene=${encodeURIComponent(godot.scene)}`);
            return { godot: { scene: godot.scene, nodes: r.nodes }, name: godot.scene.split("/").pop() };
          }
          // A Unity scene without Unity: its objects (from the scene's YAML).
          if (unity && !input) {
            need("model");
            // view / bounds: where to look first (2D on a UI-only scene, framed on what is visible).
            const r = await api<{ objects: unknown[]; view?: string; bounds?: unknown; canvas?: unknown }>(`/api/unity/scene?project=${encodeURIComponent(unity.project)}&scene=${encodeURIComponent(unity.scene)}`);
            return { unity: { scene: unity.scene, objects: r.objects, view: r.view, bounds: r.bounds, canvas: r.canvas }, name: unity.scene.split("/").pop() };
          }
          // An Unreal level without Unreal: its actors, through the Bridge plugin (kept, so it opens with Unreal closed).
          if (unreal && !input) {
            need("model");
            const r = await api<{ actors: unknown[]; cached?: boolean; partitioned?: boolean }>(`/api/unreal/level?path=${encodeURIComponent(unreal.level)}${unreal.project ? `&project=${encodeURIComponent(unreal.project)}` : ""}`);
            return { unreal: { level: unreal.level, actors: r.actors, cached: !!r.cached, partitioned: !!r.partitioned }, name: unreal.level.split("/").pop() };
          }
          if (!input) return null;
          const blob = await fetch(withToken(`/api/conversations/${encodeURIComponent(input.conversationId)}/files/download?path=${encodeURIComponent(input.path)}`)).then((x) => {
            if (!x.ok) throw new Error(`The file could not be read (${x.status}).`);
            return x.blob();
          });
          const name = input.path.split(/[\\/]/).pop() ?? "";
          const fileOf = async (path: string) => {
            const x = await fetch(withToken(`/api/conversations/${encodeURIComponent(input.conversationId)}/files/download?path=${encodeURIComponent(path)}`));
            return x.ok ? x.blob() : undefined;
          };
          // The hand-off: where to go back (the page shows "Back to …"), what came back, and a guide layer.
          const extra = {
            ...(input.returnTo ? { returnTo: { plugin: input.returnTo.plugin, slot: input.returnTo.slot } } : {}),
            ...(input.back ? { back: { slot: input.back.slot, name: input.back.path.split("/").pop(), data: await fileOf(input.back.path).then((b) => (b ? dataUrl(b) : undefined)) } } : {}),
            ...(input.guide ? { guide: await fileOf(input.guide).then((b) => (b ? dataUrl(b) : undefined)) } : {}),
          };
          // A video goes over as its bytes (the page makes its own blob: address for the player); a picture as a data URL.
          if (blob.size > 2 * 1024 ** 3) throw new Error("This file is over 2 GB, too big to open here.");
          if (/\.(mp4|webm|mov|m4v|mkv|mp3|wav|m4a|ogg|flac|aac|opus|glb|gltf)$/i.test(name)) return { conversationId: input.conversationId, path: input.path, name, type: blob.type || "video/mp4", bytes: await blob.arrayBuffer(), ...extra, ...(input.sound ? { sound: input.sound, soundBytes: await fetch(withToken(`/api/conversations/${encodeURIComponent(input.conversationId)}/files/download?path=${encodeURIComponent(input.sound)}`)).then((x) => (x.ok ? x.arrayBuffer() : undefined)) } : {}), ...(input.returnVideo ? { returnVideo: input.returnVideo } : {}) };
          return { conversationId: input.conversationId, path: input.path, name, data: await dataUrl(blob), ...extra };
        }
        // The video editor's export: the kept stretches of the video the page was opened with, as a new file in that
        // chat's folder (cut by FFmpeg on the computer); with `send`, attached to the chat with an optional message.
        case "video.cut": {
          need("video");
          if (!input) throw new Error("This page was not opened from a chat.");
          const { path, captions } = await api<{ path: string; captions?: string }>(`/api/conversations/${encodeURIComponent(input.conversationId)}/files/cut`, { method: "POST", body: { path: input.path, ...(input.sound ? { sound: input.sound } : {}), segments: p.segments, ...(Array.isArray(p.chapters) && p.chapters.length ? { chapters: p.chapters.slice(0, 200) } : {}), ...(typeof p.name === "string" ? { name: p.name } : {}), ...(Array.isArray(p.captions) ? { captions: p.captions, burn: p.burn === true } : {}), ...(typeof p.shape === "string" ? { shape: p.shape } : {}), ...(p.music && typeof p.music === "object" ? { music: p.music } : {}), ...(Array.isArray(p.clips) ? { clips: p.clips } : {}), ...(typeof p.fade === "number" ? { fade: p.fade } : {}), ...(Array.isArray(p.texts) ? { texts: p.texts } : {}), ...(typeof p.size === "number" ? { size: p.size } : {}), ...(typeof p.quality === "string" ? { quality: p.quality } : {}), ...(p.transition && typeof p.transition === "object" ? { transition: p.transition } : {}) } });
          if (p.send) {
            const text = typeof p.text === "string" ? p.text.slice(0, 4000) : "";
            await api(`/api/conversations/${encodeURIComponent(input.conversationId)}/messages`, { method: "POST", body: { text: `${text}${text ? "\n\n" : ""}[Attached: ${path}]${captions ? `\n[Attached: ${captions}]` : ""}` } });
            location.hash = `#/c/${input.conversationId}`;
          }
          return { path, captions };
        }
        // "A game is running" (the shared game signal behind the light profile): the sound editor's note model must not
        // load while it is true, on this computer or from the phone.
        case "sound.busy": {
          need("sound");
          const lp = await api<{ game?: { message?: string } }>("/api/light-profile").catch(() => ({}) as { game?: { message?: string } });
          return lp.game ? { busy: true, message: String(lp.game.message ?? "") } : { busy: false };
        }
        // Voices on this computer for the sound editor's "In another voice": the cloned ones (any language, Hebrew too)
        // and Kokoro's (English).
        case "sound.voices": {
          need("sound");
          const [clone, kokoro] = await Promise.all([
            api<{ voices?: string[]; installed?: boolean }>("/api/voice-clone").catch(() => ({ voices: [] as string[] })),
            api<{ ready?: boolean; voices?: Array<{ id: number; name: string }> }>("/api/speech/tts/local").catch(() => ({ ready: false, voices: [] })),
          ]);
          return [
            ...(clone.voices ?? []).map((v) => ({ id: `clone:${v}`, name: v, kind: "clone" })),
            ...(kokoro.ready ? (kokoro.voices ?? []).map((v) => ({ id: `kokoro:${v.id}`, name: v.name, kind: "kokoro" })) : []),
          ];
        }
        // Text said by one of those voices, as WAV bytes.
        case "sound.say": {
          need("sound");
          const voice = String(p.voice ?? "");
          const text = String(p.text ?? "").slice(0, 2000);
          if (!text.trim()) throw new Error("Write what to say.");
          const res = voice.startsWith("clone:")
            ? await fetch(withToken("/api/voice-clone/say"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ voice: voice.slice(6), text, lang: typeof p.lang === "string" ? p.lang : getLocale() === "he" ? "he" : "en" }) })
            : await fetch(withToken("/api/speech/tts"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, provider: "local", voice: Number(voice.replace("kokoro:", "")) || 3 }) });
          if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? String(res.status));
          return res.arrayBuffer();
        }
        // A hand-off to another editor (each editor its own part; they work together through files): saves the file,
        // and a guide when there is one, in the chat's folder, and opens the other editor with the way back (`ret` = the
        // file this page will reopen, `slot` = where the result goes in it).
        case "editor.handoff": {
          if (!input) throw new Error("This page was not opened from a chat.");
          if (!isEditor(pluginId)) throw new Error("Only an editor hands off.");
          const to = String(p.to ?? "");
          const slot = String(p.slot ?? "");
          const c = input.conversationId;
          const save = (data: unknown, name: string) => saveInChat(c, data, name);
          // This page's own state goes along as a working copy, so coming back finds it as it was left.
          const ret = typeof p.working === "string" ? await save(p.working, String(p.workingName ?? input.path.split("/").pop())) : input.path;
          const file = await save(p.data, String(p.name ?? "file"));
          const guide = typeof p.guide === "string" ? await save(p.guide, String(p.guideName ?? "guide.png")) : undefined;
          const req: OpenRequest = { from: pluginId, to: to as EditorId, chat: c, file, ret, slot, ...(guide ? { guide } : {}) };
          const bad = checkRequest(req);
          if (bad) throw new Error(bad);
          return (await runHandoff(handoffDeps, req.to, openHref(req), getLocale() === "he" ? "כדי לערוך את זה" : "Editing this")) === "opened";
        }
        // Back from a hand-off: the result into the chat's folder, and the editor it came from opened again with it.
        case "editor.handBack": {
          const ticket = ticketOf(input);
          if (!input || !ticket) throw new Error("This page was not opened from another editor.");
          const path = await saveInChat(input.conversationId, p.data, String(p.name ?? "edited.png"));
          return (await runHandoff(handoffDeps, ticket.plugin, backHref(input.conversationId, ticket, path), getLocale() === "he" ? "כדי לחזור" : "Going back")) === "opened";
        }
        // Which "Edit in…" entries exist on this computer: the picture-to-3D one only when a 3D tool is here (hidden otherwise).
        case "editor.capabilities":
          return editorCapabilities(input?.conversationId);
        // "Make a 3D model from this" (the picture editor): the picture into the chat's folder, the model made from it
        // (the chat's make_3d; the first time its download is asked first), the 3D editor opened on it with the way back.
        case "editor.make3d": {
          need("image");
          if (!input) throw new Error("This page was not opened from a chat.");
          if (!(await editorCapabilities(input.conversationId)).image3d) throw new Error("No picture-to-3D tool is set up on this computer or the one this chat uses (the Nodes page).");
          const he = getLocale() === "he";
          const picture = await saveInChat(input.conversationId, p.data, String(p.name ?? "picture.png"));
          const post = (download: boolean) => fetch(withToken(`/api/conversations/${encodeURIComponent(input.conversationId)}/files/model3d`), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ image: picture, download, colours: p.colours !== false }) });
          let res = await post(false);
          let body = (await res.json().catch(() => ({}))) as { path?: string; error?: string; needGb?: number; downloading?: boolean };
          if (res.status === 409 && body.needGb) {
            if (!confirm(he ? `מודל התלת ממד עדיין לא במחשב. להוריד עכשיו? (${body.needGb} GB)` : `The 3D model is not on this computer yet. Download it now? (${body.needGb} GB)`)) return { cancelled: true };
            res = await post(true);
            body = (await res.json().catch(() => ({}))) as typeof body;
          }
          if (body.downloading || res.status === 202) return { downloading: true };
          if (!res.ok || !body.path) throw new Error(body.error ?? String(res.status));
          const req: OpenRequest = { from: "image-editor", to: "model-editor", chat: input.conversationId, file: body.path, ret: picture, slot: "make3d" };
          const bad = checkRequest(req);
          if (bad) throw new Error(bad);
          const out = await runHandoff(handoffDeps, "model-editor", openHref(req), he ? "כדי לפתוח את המודל" : "Opening the model");
          return { path: body.path, opened: out === "opened" };
        }
        // The parts engine (P3-SAM) for the 3D editor: its state; setting it up (asks first: a few GB); splitting a mesh.
        case "model.parts.status":
          need("model");
          return api("/api/part-seg");
        case "model.parts.cancel":
          need("model");
          return api("/api/part-seg/cancel", { method: "POST" });
        case "model.parts.setup": {
          need("model");
          const he = getLocale() === "he";
          if (!confirm(he ? "לחלוקה לפי משמעות KesherAI יוריד את P3-SAM של Tencent (Hunyuan3D-Part): Python עם PyTorch, הקוד והמשקלים, כמה GB פעם אחת. זה רץ במחשב שלך. להוריד?" : "To split by meaning, KesherAI downloads Tencent's P3-SAM (Hunyuan3D-Part): Python with PyTorch, its code and weights, a few GB once. It runs on your computer. Download?")) return false;
          await api("/api/part-seg/install", { method: "POST" });
          return true;
        }
        case "model.parts.segment": {
          need("model");
          const bytes = await fromDataUrl(p.data).then((x) => x.blob());
          const res = await fetch(withToken("/api/part-seg/segment"), { method: "POST", headers: { "content-type": "model/gltf-binary" }, body: bytes });
          const j = (await res.json()) as { faces?: Array<[number, number, number, number]>; error?: string };
          if (!res.ok) throw Object.assign(new Error(j.error ?? String(res.status)), { code: res.status });
          return j.faces ?? [];
        }
        // The background remover (rembg + BiRefNet) for the image editor: its state; setting it up (asks first: about
        // 1 GB); a picture (data URL) in, the cut-out PNG (data URL) out.
        case "image.bg.status":
          need("image");
          return api("/api/bg-remove");
        case "image.bg.setup": {
          need("image");
          const he = getLocale() === "he";
          if (!confirm(he ? "להסרת רקע ולבחירה בהקשה KesherAI יוריד את rembg עם BiRefNet (רישיון MIT): Python, onnxruntime והמודל, כ-1 GB פעם אחת, ו-Segment Anything (כ-400 MB) בבחירה הראשונה בהקשה. זה רץ במחשב שלך. להוריד?" : "To remove backgrounds and select by tapping, KesherAI downloads rembg with BiRefNet (MIT licence): Python, onnxruntime and the model, about 1 GB once, and Segment Anything (about 400 MB) on the first tap selection. It runs on your computer. Download?")) return false;
          await api("/api/bg-remove/install", { method: "POST" });
          return true;
        }
        case "image.bg.remove": {
          need("image");
          const bytes = await fromDataUrl(p.data).then((x) => x.blob());
          const model = typeof p.model === "string" ? p.model : "";
          const q = new URLSearchParams();
          if (model) q.set("model", model);
          if (Array.isArray(p.point) && p.point.length === 2) { q.set("x", String(Math.round(Number(p.point[0])))); q.set("y", String(Math.round(Number(p.point[1])))); }
          if (p.mask === true) q.set("mask", "1");
          const res = await fetch(withToken(`/api/bg-remove/remove${q.size ? `?${q}` : ""}`), { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes });
          if (!res.ok) throw Object.assign(new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? String(res.status)), { code: res.status });
          const png = new Uint8Array(await res.arrayBuffer());
          let bin = "";
          for (let i = 0; i < png.length; i += 0x8000) bin += String.fromCharCode(...png.subarray(i, i + 0x8000));
          return `data:image/png;base64,${btoa(bin)}`;
        }
        // The 3D editor's moves back into the Godot scene it was opened with (only that one): 409 when it moved in Godot too.
        case "godot.saveScene": {
          need("model");
          if (!godot) throw new Error("This page was not opened with a Godot scene.");
          const res = await fetch(withToken("/api/godot/scene"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project: godot.project, scene: godot.scene, changes: p.changes, ...(p.keep === "mine" ? { keep: "mine" } : {}) }) });
          const j = (await res.json()) as { written?: number; missing?: string[]; error?: string; code?: string; conflicts?: string[] };
          // A clash or an open Godot comes back as data, so the page can ask what to keep.
          if (!res.ok && res.status !== 409) throw new Error(j.error ?? String(res.status));
          return { ok: res.ok, ...j };
        }
        // A model file the stand-in's scene uses (res://….glb), as bytes, so it shows the scene's real shapes.
        case "standin.asset": {
          need("model");
          // An Unreal mesh's shape: its triangles as JSON (corners in cm, base64 float32).
          if (unreal) return meshSlot(() => api(`/api/unreal/level/mesh?path=${encodeURIComponent(String(p.path ?? ""))}${unreal.project ? `&project=${encodeURIComponent(unreal.project)}` : ""}`));
          // A prefab opened from a Unity project ("Open from project"): its meshes come from that project.
          const fromProject = !godot && !unity && opened.engine === "unity" ? opened.project : undefined;
          if (!godot && !unity && !fromProject) throw new Error("This page was not opened with a game scene.");
          const res = await fetch(withToken(`/api/${godot ? "godot" : "unity"}/asset?project=${encodeURIComponent((godot ?? unity)?.project ?? fromProject!)}&path=${encodeURIComponent(String(p.path ?? ""))}`));
          if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? String(res.status));
          return res.arrayBuffer();
        }
        // The 3D editor's moves for the Unity scene it was opened with: queued for the KesherAI package in Unity.
        // The 3D editor's moves for the Unreal level it was opened with: into the open editor, or saved headless.
        case "unreal.saveLevel": {
          need("model");
          if (!unreal) throw new Error("This page was not opened with an Unreal level.");
          return api("/api/unreal/level", { method: "POST", body: { path: unreal.level, moves: p.moves, ...(unreal.project ? { project: unreal.project } : {}) } });
        }
        case "unity.saveScene": {
          need("model");
          if (!unity) throw new Error("This page was not opened with a Unity scene.");
          return api<{ queued: number; waiting: number }>("/api/unity/scene", { method: "POST", body: { project: unity.project, scene: unity.scene, moves: p.moves } });
        }
        // A file of the plugin's own folder as bytes (its page may not fetch; the sound editor's instrument samples).
        case "own.file": {
          const path = String(p.path ?? "");
          if (!/^[\w-]+(\/[\w.-]+)*$/.test(path) || path.split("/").includes("..")) throw new Error("Give a path inside the plugin's folder.");
          const res = await fetch(pluginFileUrl(pluginId, path));
          if (!res.ok) throw new Error(`${path}: ${res.status}`);
          return res.arrayBuffer();
        }
        // The video's sound into the sound editor (double-click the sound track): a WAV of it in the chat's folder,
        // opened there with the way back to this video.
        case "video.openSound": {
          need("video");
          if (!input) throw new Error("This page was not opened from a chat.");
          const c = encodeURIComponent(input.conversationId);
          const { path } = await api<{ path: string }>(`/api/conversations/${c}/files/sound`, { method: "POST", body: { path: input.path } });
          // The sound editor knows the video only by `ret` (no `retp`): its "Back to the video" is sound.backToVideo.
          const href = `#/p/sound-editor/editor?c=${c}&f=${encodeURIComponent(path)}&ret=${encodeURIComponent(input.path)}`;
          // Installs the sound editor first when it is missing (the Install window), then opens it there.
          if ((await runHandoff(handoffDeps, "sound-editor", href, getLocale() === "he" ? "כדי לשנות את הסאונד" : "Changing the sound")) !== "opened") return { offered: false };
          return { path };
        }
        // Back from the sound editor to the video it came from, with the new sound (a WAV data URL) for it.
        case "sound.backToVideo": {
          need("sound");
          const ticket = ticketOf(input);
          if (!input || !ticket || ticket.plugin !== "video-editor") throw new Error("This sound did not come from a video.");
          const path = await saveInChat(input.conversationId, p.data, String(p.name ?? "sound-edited.wav"));
          return (await runHandoff(handoffDeps, "video-editor", backHref(input.conversationId, ticket, path), getLocale() === "he" ? "כדי לחזור לווידאו" : "Going back to the video")) === "opened";
        }
        // What is said in the video the page was opened with, in pieces with their times (whisper on the computer).
        case "video.transcript":
        case "sound.transcript": {
          need(msg.method === "video.transcript" ? "video" : "sound");
          if (!input) throw new Error("This page was not opened from a chat.");
          const res = await fetch(withToken(`/api/conversations/${encodeURIComponent(input.conversationId)}/files/transcript`), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: input.path, words: msg.method === "video.transcript" }) });
          const j = (await res.json()) as { parts?: Array<{ start: number; end: number; text: string; words?: Array<{ start: number; end: number; text: string }> }>; error?: string };
          if (!res.ok) throw new Error(j.error === "needs-setup" ? "Speech to text is not set up yet (Settings → Speech)." : j.error ?? String(res.status));
          return j.parts ?? [];
        }
        // The music track: the chat's sound files to choose from, one file's bytes to hear it, and a file from the
        // device put into the chat (so the cut can use it).
        case "video.sounds": {
          need("video");
          if (!input) throw new Error("This page was not opened from a chat.");
          const r = await api<{ files: Array<{ path: string; size: number }> }>(`/api/conversations/${encodeURIComponent(input.conversationId)}/files`);
          return r.files.filter((f) => /\.(mp3|wav|m4a|flac|ogg)$/i.test(f.path)).slice(0, 200).map((f) => f.path);
        }
        case "video.soundBytes": {
          need("video");
          if (!input) throw new Error("This page was not opened from a chat.");
          const res = await fetch(withToken(`/api/conversations/${encodeURIComponent(input.conversationId)}/files/download?path=${encodeURIComponent(String(p.path ?? ""))}`));
          if (!res.ok) throw new Error(`The sound could not be read (${res.status}).`);
          return res.arrayBuffer();
        }
        case "video.addSound": {
          need("video");
          if (!input) throw new Error("This page was not opened from a chat.");
          const bytes = p.bytes as ArrayBuffer;
          if (!(bytes instanceof ArrayBuffer) || bytes.byteLength > 200 * 1024 * 1024) throw new Error("A sound file up to 200 MB.");
          const name = String(p.name ?? "music.mp3").slice(0, 120);
          if (!/\.(mp3|wav|m4a|flac|ogg)$/i.test(name)) throw new Error("An MP3, WAV, M4A, FLAC or OGG file.");
          const res = await fetch(withToken(`/api/conversations/${encodeURIComponent(input.conversationId)}/files?name=${encodeURIComponent(name)}`), { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes });
          const j = (await res.json()) as { name?: string; error?: string };
          if (!res.ok) throw new Error(j.error ?? String(res.status));
          return { path: `shared/${j.name}` };
        }
        // The editors' "Add" (RESEARCH_LOG "Adding files and objects to the editors"): what can be added from this chat
        // or from the bank of everything made, one item's bytes, taking a bank item into this chat, and a file from the
        // device put into the chat. Ids: `chat:<path>` for this chat's files, the bank's own ids otherwise.
        // A picture of one object (in this chat) turned into a 3D model (Hunyuan3D 2 in ComfyUI), saved under 3d/. The
        // first time the model needs a download: the answer says how big, and the page asks the person before
        // calling again with download: true.
        case "model.fromPicture": {
          need("model");
          if (!input) throw new Error("This page was not opened from a chat.");
          const res = await fetch(withToken(`/api/conversations/${encodeURIComponent(input.conversationId)}/files/model3d`), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ image: String(p.image ?? ""), download: p.download === true, colours: p.colours === true }) });
          const body = (await res.json().catch(() => ({}))) as { path?: string; error?: string; needGb?: number; downloading?: boolean };
          if (res.ok || res.status === 202 || (res.status === 409 && (body.needGb || body.downloading))) return body;
          throw new Error(body.error ?? String(res.status));
        }
        // A model of this chat painted by words (four views drawn and baked onto it); as model.fromPicture, the first
        // time it answers with the download's size and the page asks before calling again with download: true.
        case "model.paint": {
          need("model");
          if (!input) throw new Error("This page was not opened from a chat.");
          const res = await fetch(withToken(`/api/conversations/${encodeURIComponent(input.conversationId)}/files/paint3d`), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: String(p.model ?? ""), look: String(p.look ?? "").slice(0, 600), download: p.download === true }) });
          const body = (await res.json().catch(() => ({}))) as { path?: string; error?: string; needGb?: number; downloading?: boolean };
          if (res.ok || res.status === 202 || (res.status === 409 && (body.needGb || body.downloading))) return body;
          throw new Error(body.error ?? String(res.status));
        }
        // Who else has this scene open (routes/rooms.ts): the room is named here from the engine, project and scene this
        // page was opened with, never by the page; the page sends its camera and selection and hears the others.
        // room.edit: live co-editing (COLLAB_PLAN.md GE-10): `ops` [{object, property, value}] (last writer wins per
        // property), `drag: true` holds a soft lock while dragging, `grab` takes it on pointer-down, `release` ends it.
        case "room.beat":
        case "room.edit":
        case "room.leave": {
          need("model");
          const room = godot ? `godot|${godot.project}|${godot.scene}` : unity ? `unity|${unity.project}|${unity.scene}` : unreal ? `unreal|${unreal.project ?? ""}|${unreal.level}` : "";
          if (!room) return msg.method === "room.edit" ? { accepted: [], clashes: [], rejected: 0, rev: 0, drags: [] } : { others: [] };
          if (msg.method === "room.leave") return api("/api/rooms/leave", { method: "POST", body: { room, tab: String(p.tab ?? "") } });
          if (msg.method === "room.edit") return api("/api/rooms/edit", { method: "POST", body: { room, tab: String(p.tab ?? ""), ops: p.ops, drag: p.drag === true, grab: typeof p.grab === "string" ? p.grab : undefined, release: p.release } });
          return api("/api/rooms/beat", { method: "POST", body: { room, tab: String(p.tab ?? ""), camera: p.camera, selection: p.selection, ...(typeof p.since === "number" ? { since: p.since } : {}) } });
        }
        case "media.list": {
          if (!["video", "sound", "model", "image"].some((u) => uses.includes(u))) need("video");
          const kind = ["image", "video", "audio", "model"].includes(String(p.kind)) ? String(p.kind) : "";
          if (p.from === "bank") {
            const r = await api<{ items: Array<{ id: string; kind: string; name: string; size: number; createdAt: string; chat?: { id: string; title: string }; prompt?: string }> }>(`/api/bank${kind ? `?kind=${kind}` : ""}`);
            return r.items.filter((i) => !input || i.chat?.id !== input.conversationId).slice(0, 500);
          }
          if (!input) return [];
          const KIND: Record<string, RegExp> = { image: /\.(png|jpe?g|webp|gif|bmp)$/i, video: /\.(mp4|webm|mov|m4v|mkv)$/i, audio: /\.(mp3|wav|m4a|flac|ogg|opus|aac)$/i, model: /\.(glb|gltf|fbx|obj|stl|ply)$/i };
          const r = await api<{ files: Array<{ path: string; size: number; modifiedAt: string }> }>(`/api/conversations/${encodeURIComponent(input.conversationId)}/files`);
          return r.files
            .map((f) => ({ id: `chat:${f.path}`, name: f.path.split("/").pop() ?? f.path, path: f.path, size: f.size, createdAt: f.modifiedAt, kind: Object.keys(KIND).find((k) => KIND[k]!.test(f.path)) }))
            .filter((f) => f.kind && (!kind || f.kind === kind))
            .slice(0, 500);
        }
        case "media.bytes": {
          if (!["video", "sound", "model", "image"].some((u) => uses.includes(u))) need("video");
          const id = String(p.id ?? "");
          if (id.startsWith("chat:") && !input) throw new Error("This page was not opened from a chat.");
          const url = id.startsWith("chat:") && input ? `/api/conversations/${encodeURIComponent(input.conversationId)}/files/download?path=${encodeURIComponent(id.slice(5))}` : `/api/bank/file?id=${encodeURIComponent(id)}`;
          const res = await fetch(withToken(url));
          if (!res.ok) throw new Error(`The file could not be read (${res.status}).`);
          if (Number(res.headers.get("content-length") ?? 0) > 2 * 1024 ** 3) throw new Error("This file is over 2 GB, too big to open here.");
          return res.arrayBuffer();
        }
        case "media.take": {
          if (!["video", "sound", "model", "image"].some((u) => uses.includes(u))) need("video");
          if (!input) throw new Error("This page was not opened from a chat.");
          const id = String(p.id ?? "");
          if (id.startsWith("chat:")) return { path: id.slice(5) };
          const r = await api<{ paths: string[] }>("/api/bank/copy", { method: "POST", body: { ids: [id], conversationId: input.conversationId } });
          if (!r.paths[0]) throw new Error("This file is not in the bank any more.");
          return { path: r.paths[0] };
        }
        case "media.upload": {
          if (!["video", "sound", "model", "image"].some((u) => uses.includes(u))) need("video");
          if (!input) throw new Error("This page was not opened from a chat.");
          const bytes = p.bytes as ArrayBuffer;
          if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength || bytes.byteLength > 300 * 1024 ** 2) throw new Error("A file up to 300 MB.");
          const name = String(p.name ?? "file").replace(/[\\/]/g, "-").slice(0, 120);
          if (!/\.(png|jpe?g|webp|gif|bmp|mp4|webm|mov|m4v|mkv|mp3|wav|m4a|flac|ogg|opus|aac|glb|gltf|fbx|obj|stl|ply|mtl|bin)$/i.test(name)) throw new Error("A picture, video, sound or 3D model file.");
          const res = await fetch(withToken(`/api/conversations/${encodeURIComponent(input.conversationId)}/files?name=${encodeURIComponent(name)}`), { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes });
          const j = (await res.json()) as { name?: string; error?: string };
          if (!res.ok) throw new Error(j.error ?? String(res.status));
          return { path: `shared/${j.name}` };
        }
        // A big file from the computer or the phone, one piece at a time (editor-upload.ts checks type and size).
        case "media.uploadPiece": {
          if (!["video", "sound", "model", "image"].some((u) => uses.includes(u))) need("video");
          if (!input) throw new Error("This page was not opened from a chat.");
          const bytes = p.bytes as ArrayBuffer;
          if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength || bytes.byteLength > 16 * 1024 ** 2) throw new Error("A piece up to 16 MB.");
          const q = new URLSearchParams({ name: String(p.name ?? "file").slice(0, 200), upload: String(p.upload ?? ""), index: String(Number(p.index)), total: String(Number(p.total)), size: String(Number(p.size)) });
          const res = await fetch(withToken(`/api/conversations/${encodeURIComponent(input.conversationId)}/files/piece?${q}`), { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes });
          const j = (await res.json()) as { done?: boolean; name?: string; error?: string };
          if (!res.ok) throw new Error(j.error ?? String(res.status));
          return j.done ? { done: true, path: `shared/${j.name}` } : { done: false };
        }
        // Where the video the page was opened with changes shot, in seconds (FFmpeg's scene score, on the computer).
        case "video.scenes": {
          need("video");
          if (!input) throw new Error("This page was not opened from a chat.");
          const res = await fetch(withToken(`/api/conversations/${encodeURIComponent(input.conversationId)}/files/scenes`), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: input.path, threshold: Number(p.threshold) || 0.3 }) });
          const j = (await res.json()) as { times?: number[]; error?: string };
          if (!res.ok) throw new Error(j.error ?? String(res.status));
          return j.times ?? [];
        }
        // The quiet stretches of the video's sound, [start, end] in seconds (FFmpeg's silencedetect, on the computer).
        case "video.silences": {
          need("video");
          if (!input) throw new Error("This page was not opened from a chat.");
          const res = await fetch(withToken(`/api/conversations/${encodeURIComponent(input.conversationId)}/files/silences`), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: input.path, noiseDb: Number(p.noiseDb) || -30, minSec: Number(p.minSec) || 1 }) });
          const j = (await res.json()) as { ranges?: Array<[number, number]>; error?: string };
          if (!res.ok) throw new Error(j.error ?? String(res.status));
          return j.ranges ?? [];
        }
        // Asks the chat the page was opened from to do something with its tools (the 3D editor's "a model from words").
        // The user sees the words and agrees first: a page cannot run the chat's tools on its own.
        case "chat.ask": {
          if (!input) throw new Error("This page was not opened from a chat.");
          const text = String(p.text ?? "").slice(0, 2000).trim();
          if (!text) throw new Error("Nothing to ask.");
          if (!confirm(`${getLocale() === "he" ? "העורך רוצה לשלוח לצ׳אט:" : "The editor wants to send the chat:"}\n\n${text}`)) throw new Error(getLocale() === "he" ? "בוטל" : "Cancelled");
          await api(`/api/conversations/${encodeURIComponent(input.conversationId)}/messages`, { method: "POST", body: { text } });
          return { sent: true };
        }
        // Sends a file (a data URL) to the chat the page was opened from, as an attachment with an optional message.
        case "chat.sendFile": {
          if (!input) throw new Error("This page was not opened from a chat.");
          const bytes = await fromDataUrl(p.data).then((x) => x.blob());
          if (!bytes.size || bytes.size > 50 * 1024 * 1024) throw new Error("The file is empty or larger than 50 MB.");
          const name = String(p.name ?? "edited.png").slice(0, 120);
          const up = await fetch(withToken(`/api/conversations/${encodeURIComponent(input.conversationId)}/files?name=${encodeURIComponent(name)}`), { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes });
          if (!up.ok) throw new Error(((await up.json().catch(() => ({}))) as { error?: string }).error ?? String(up.status));
          const { path } = (await up.json()) as { path: string };
          const text = typeof p.text === "string" ? p.text.slice(0, 4000) : "";
          await api(`/api/conversations/${encodeURIComponent(input.conversationId)}/messages`, { method: "POST", body: { text: `${text}${text ? "\n\n" : ""}[Attached: ${path}]` } });
          location.hash = `#/c/${input.conversationId}`;
          return { path };
        }
        case "image.generate":
                  case "image.edit": {
                    need("image");
                    const body = {
                      modelId: await imageModel(p.model),
                      prompt: String(p.prompt ?? ""),
                      ...(typeof p.negativePrompt === "string" ? { negativePrompt: p.negativePrompt } : {}),
                      ...(typeof p.width === "number" ? { width: p.width } : {}),
                      ...(typeof p.height === "number" ? { height: p.height } : {}),
                      ...(typeof p.steps === "number" ? { steps: p.steps } : {}),
                      ...(typeof p.seed === "number" ? { seed: p.seed } : {}),
                      ...(typeof p.image === "string" ? { initImage: p.image } : {}),
                      ...(typeof p.mask === "string" ? { mask: p.mask } : {}),
                      ...(typeof p.strength === "number" ? { strength: p.strength } : {}),
                      // Stream step previews back to the editor so Generative Fill / Outpaint / Relight can show
                                    // progressive updates while sampling. The editor passes an onPartial callback that receives
                                    // JobProgress-shaped messages (phase, step/steps, preview data URL). The Call type does not
                                    // declare onPartial, but the runtime bridge attaches it when the plugin asked for streaming.
                                    stream: typeof (msg as unknown as { onPartial?: unknown }).onPartial === "function",
                    };
                    const r = await api<{ assets: Array<{ id: string }> }>("/api/images", { method: "POST", body });
                    return Promise.all(r.assets.map(async (a) => dataUrl(await fetch(withToken(`/api/assets/${a.id}`)).then((x) => x.blob()))));
                  }
        case "image.upscale": {
          need("image");
          const png = await fromDataUrl(p.image).then((x) => x.blob());
          const res = await fetch(withToken("/api/images/upscale"), { method: "POST", headers: { "content-type": "image/png" }, body: png });
          if (res.status === 409) {
            await api("/api/images/upscale/setup", { method: "POST" });
            throw new Error("The enlarger is downloading (follow it in the downloads circle). Try again when it is done.");
          }
          if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? String(res.status));
          return dataUrl(await res.blob());
        }
        case "speech.transcribe": {
          need("speech");
          const wav = await fromDataUrl(p.audio).then((x) => x.blob());
          const res = await fetch(withToken(`/api/speech/transcribe?app=${getLocale()}${typeof p.language === "string" ? `&lang=${encodeURIComponent(p.language)}` : ""}`), { method: "POST", headers: { "content-type": "audio/wav" }, body: wav });
          const j = (await res.json()) as { text?: string; error?: string };
          if (!res.ok) throw new Error(j.error === "needs-setup" ? "Speech to text is not set up yet (Models → Speech to text)." : j.error ?? String(res.status));
          return j.text ?? "";
        }
        case "speech.speak": {
          need("speech");
          const res = await fetch(withToken("/api/speech/tts"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: String(p.text ?? ""), provider: "local", ...(p.voice !== undefined ? { voice: p.voice } : {}) }) });
          if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? String(res.status));
          return dataUrl(await res.blob());
        }
        case "models":
          return (await api<{ models: Array<{ id: string; name: string; category: string; location: string }> }>("/api/models")).models.map(({ id, name, category, location }) => ({ id, name, category, location }));
        case "chat": {
          const model = typeof p.model === "string" ? p.model : (await api<{ activeModels?: Record<string, string> }>("/api/settings").catch(() => ({ activeModels: {} as Record<string, string> }))).activeModels?.chat;
          if (!model) throw new Error("No chat model is chosen.");
          if (p.stream) {
            // Streams: each new piece goes to the page as { partial }, then the whole answer.
            const res = await fetch(withToken("/v1/chat/completions"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, messages: p.messages ?? [], stream: true, ...(typeof p.temperature === "number" ? { temperature: p.temperature } : {}) }) });
            if (!res.ok || !res.body) throw new Error(`The chat model answered ${res.status}`);
            const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
            let buf = "";
            let all = "";
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              buf += value;
              const lines = buf.split("\n");
              buf = lines.pop() ?? "";
              for (const line of lines) {
                const data = line.replace(/^data:\s*/, "");
                if (!line.startsWith("data:") || data === "[DONE]") continue;
                const piece = (JSON.parse(data) as { choices?: Array<{ delta?: { content?: string } }> }).choices?.[0]?.delta?.content ?? "";
                if (piece) {
                  all += piece;
                  reply(msg.id, { partial: piece });
                }
              }
            }
            return all;
          }
          const r = await api<{ choices: Array<{ message: { content: string } }> }>("/v1/chat/completions", { method: "POST", body: { model, messages: p.messages ?? [], ...(typeof p.temperature === "number" ? { temperature: p.temperature } : {}) } });
          return r.choices[0]?.message.content ?? "";
        }
        case "runTool":
          return (await api<{ result: unknown }>(`/api/tools/${encodeURIComponent(String(p.name))}`, { method: "POST", body: (p.input as Record<string, unknown>) ?? {} })).result;
        case "storage.get":
          return (await api<{ value: unknown }>(`/api/plugins/${pluginId}/storage/${encodeURIComponent(String(p.key))}`)).value;
        case "storage.set":
          await api(`/api/plugins/${pluginId}/storage/${encodeURIComponent(String(p.key))}`, { method: "PUT", body: { value: p.value } });
          return true;
        case "newChat": {
          const cid = await createConversation({ kind: "chat" });
          if (cid && typeof p.prompt === "string" && p.prompt) await api(`/api/conversations/${cid}/messages`, { method: "POST", body: { text: p.prompt } });
          if (cid) location.hash = `#/c/${cid}`;
          return cid ?? null;
        }
        case "conversation": {
          if (!conversationId) return null;
          const c = await api<{ title: string; events: Array<{ type: string; text?: string }> }>(`/api/conversations/${conversationId}`);
          return { title: c.title, messages: c.events.flatMap((e) => (e.type === "user" || e.type === "assistant" ? [{ role: e.type, content: e.text ?? "" }] : [])) };
        }
        // A plugin surface in the chat: the item it was opened with, and "ask the chat about it" (a message in that chat only).
        case "surface.item":
          if (!surfaceItem) throw new Error("This page was not opened as a chat surface.");
          return { ...surfaceItem, conversationId: conversationId ?? null };
        case "surface.ask": {
          if (!surfaceItem || !conversationId) throw new Error("This page was not opened from a chat.");
          const instruction = String(p.instruction ?? "").slice(0, 2000);
          if (!instruction.trim()) throw new Error("Write what to ask.");
          await api(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, { method: "POST", body: { text: pluginAskMessage({ surface: surfaceItem.surfaceTitle, ...(surfaceItem.title ? { title: surfaceItem.title } : {}), id: surfaceItem.id, selection: String(p.selection ?? ""), instruction, he: getLocale() === "he" }) } });
          return true;
        }
        // The page tells the chat its selection (the panel shows an ask bar for it) or that it saved (a mark in the bar).
        case "surface.selection":
        case "surface.saved": {
          if (!surfaceItem) throw new Error("This page was not opened as a chat surface.");
          const e = surfaceFrameEvent(msg.method, p);
          if (e) surfaceItem.onEvent?.(e);
          return true;
        }
        case "insertPrompt":
          if (!onInsertPrompt) throw new Error("Only panels can do this.");
          onInsertPrompt(String(p.text ?? ""));
          return true;
        // Files shared with other apps on the computer (needs the "filesystem" permission).
        case "files.write":
          return api<{ path: string; mtime: number }>(`/api/plugins/${pluginId}/files/${encodeURIComponent(String(p.name))}`, { method: "PUT", body: { data: p.data } });
        case "files.read":
          return api<{ mtime: number; data: string }>(`/api/plugins/${pluginId}/files/${encodeURIComponent(String(p.name))}`);
        case "files.stat":
          return api<{ mtime: number; size: number }>(`/api/plugins/${pluginId}/files/${encodeURIComponent(String(p.name))}?stat=1`).catch(() => null);
        case "files.openInAffinity":
          return api<{ app: string }>(`/api/plugins/${pluginId}/files/${encodeURIComponent(String(p.name))}/open`, { method: "POST" });
        case "files.openInBlender":
          return api<{ app: string }>(`/api/plugins/${pluginId}/files/${encodeURIComponent(String(p.name))}/open?app=blender`, { method: "POST" });
        case "apps.blender":
          return api<{ installed: boolean; platform: string }>("/api/apps/blender");
        case "apps.affinity":
          return api<{ installed: boolean; platform: string }>("/api/apps/affinity");
        case "toast":
          toast(String(p.text ?? ""));
          return true;
        default:
          throw new Error(`Unknown method ${msg.method}`);
      }
    };
    const on = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow) return;
      const msg = e.data as Call;
      if (!msg || msg.kesher !== 1 || typeof msg.id !== "number") return;
      handle(msg).then(
        (result) => reply(msg.id, { result }),
        (err: Error) => reply(msg.id, { error: err.message }),
      );
    };
    addEventListener("message", on);
    return () => removeEventListener("message", on);
  }, [pluginId, conversationId, onInsertPrompt, uses.join(","), godot?.project, godot?.scene, unity?.project, unity?.scene, unreal?.level, unreal?.project, input?.conversationId, input?.path, input?.sound, input?.returnVideo, input?.returnTo?.path, input?.back?.path, input?.guide, guest?.engine, guest?.project, guest?.scene, guest?.role, guest?.filesKey, surfaceItem?.id, conversationId]);
  return <iframe ref={ref} className="plugin-frame" title={title} src={pluginFileUrl(pluginId, file, guest?.filesKey)} sandbox="allow-scripts allow-forms allow-popups allow-downloads allow-modals" {...(uses.includes("sound") ? { allow: "microphone" } : {})} />;
}
