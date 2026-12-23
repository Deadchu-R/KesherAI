import { z } from "zod";

/**
 * Version of the plugin API this SDK implements. The core server loads a
 * plugin only if its manifest's `kesher.apiVersion` has the same major
 * number.
 */
export const PLUGIN_API_VERSION = 1;

/**
 * What a plugin may do. The user sees this list before enabling a plugin.
 *
 * - `network`: make outbound HTTP requests.
 * - `filesystem`: read and write outside its own data folder.
 * - `shell`: run programs on the user's computer.
 */
export const PluginPermissionSchema = z.enum(["network", "filesystem", "shell"]);

/**
 * The local models a plugin's pages may use through `window.kesher`
 * (shown to the user before installing; the app refuses the others):
 * - `chat`: the chat model (always allowed, as in API version 1).
 * - `image`: make and edit pictures (with a mask), and enlarge them.
 * - `speech`: speech to text and reading text aloud.
 * - `video`: open a chat's video ("Edit in the video editor") and export a cut of it back to that chat.
 * - `sound`: open a chat's sound or recording ("Edit in the sound editor"), read what is said in it, and send it back.
 * - `microphone`: ask to record from the microphone. The app records, only after the user presses Start in the app's
 *   own bar, and hands the page the finished take.
 * - `model`: open a chat's 3D model (.glb, .gltf) in the page ("Edit in the 3D editor") and send it back.
 */
export const PluginUseSchema = z.enum(["chat", "image", "speech", "video", "sound", "model", "microphone"]);

/** One permission; see {@link PluginPermissionSchema}. */
export type PluginPermission = z.infer<typeof PluginPermissionSchema>;

/**
 * Schema of `kesher-plugin.json`, the file that marks a folder as a plugin.
 *
 * @example
 * ```json
 * {
 *   "id": "example-hello",
 *   "name": "Hello example",
 *   "version": "0.1.0",
 *   "description": "Adds an echo provider and a reverse_text tool.",
 *   "main": "dist/index.js",
 *   "kesher": { "apiVersion": 1 },
 *   "permissions": []
 * }
 * ```
 */
/** Relative path inside the plugin folder (no `..`, not absolute). */
const RelPath = z.string().regex(/^(?!\/)(?![a-zA-Z]:)(?!.*\.\.)[^\0]+$/, "a path inside the plugin folder");

/**
 * What a plugin adds to the interface. All of it is declarative: pages and
 * panels are HTML files the app shows in a sandboxed frame and talks to
 * through `window.kesher` (see docs/PLUGINS.md → Interface), so a mod
 * needs no build step.
 */
export const PluginUiSchema = z.object({
  /** Full pages, listed in the sidebar; shown at `#/p/<plugin>/<page>`. */
  pages: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9-]+$/),
        title: z.string(),
        icon: z.string().max(4).optional(),
        file: RelPath,
        /** `app`: the page fills the window (an app of its own, like an image editor); `page` (default): a page with margins. */
        layout: z.enum(["page", "app"]).default("page"),
      }),
    )
    .default([]),
  /** Panels a conversation can open next to the chat (a button in its top bar). */
  panels: z.array(z.object({ id: z.string().regex(/^[a-z0-9-]+$/), title: z.string(), file: RelPath })).default([]),
  /**
   * Views of the plugin's items that open inside the chat like the built-in ones: a card in the message, the side
   * panel, full screen (apps/web/src/surfaces.ts). Shown in the same sandboxed frame as pages and panels. An item
   * opens when a tool step says `The user sees it at #/s/<plugin>/<surface>/<item>` (or `open_in_chat` is given that
   * address), or when the user opens a chat file whose type is in `fileTypes`.
   */
  surfaces: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9-]+$/),
        title: z.object({ he: z.string().min(1).max(60), en: z.string().min(1).max(60) }),
        /** Item kinds it opens ("note", "board"...). */
        kinds: z.array(z.string().regex(/^[a-z0-9-]{1,30}$/)).min(1).max(8),
        /** File extensions (no dot) whose chat files it opens. */
        fileTypes: z.array(z.string().regex(/^[a-z0-9]{1,8}$/)).max(16).default([]),
        /** A small HTML card shown in the message (about 90 px tall); omit for the chat's plain card. */
        card: RelPath.optional(),
        /** The HTML entry shown in the side panel and full screen. */
        panel: RelPath,
        /** `edit`: works on the phone; `view+ask`: viewing and asking there; `open-on-pc`: the phone shows "Open on the PC". */
        phone: z.enum(["edit", "view+ask", "open-on-pc"]).default("view+ask"),
      }),
    )
    .default([]),
  /** Stylesheets added to the whole app: themes and visual mods. They can use and override the app's CSS variables. */
  styles: z.array(RelPath).default([]),
  /** Buttons in the composer that put a ready prompt into the message box. */
  composerActions: z.array(z.object({ id: z.string(), label: z.string(), prompt: z.string() })).default([]),
});

/**
 * A program on the user's computer the plugin lets models start (a game
 * engine, Blender, a converter). Each becomes a tool that always asks the
 * user before running; it needs the `shell` permission.
 */
export const PluginProgramSchema = z.object({
  id: z.string().regex(/^[a-z0-9_]+$/),
  name: z.string(),
  description: z.string(),
  /** The program: a name on PATH or a full path. */
  command: z.string(),
  /** Fixed arguments before the model's own. */
  args: z.array(z.string()).default([]),
  /** Whether the model may add arguments (default: yes). */
  extraArgs: z.boolean().default(true),
  /** Stop it after this many seconds; 0 = start it and do not wait (an app with a window). */
  timeoutSeconds: z.number().int().min(0).max(3600).default(120),
});

export const PluginManifestSchema = z.object({
  /** Unique id, lower-case, letters, digits and `-`. Also the plugin's settings key. */
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "lower-case letters, digits and '-'"),
  /** Display name. */
  name: z.string(),
  /** Semver version of the plugin itself. */
  version: z.string(),
  description: z.string().optional(),
  author: z.string().optional(),
  homepage: z.string().url().optional(),
  /** Entry module, relative to the plugin folder. Must default-export {@link definePlugin}'s result. Omit for a UI-only mod. */
  main: z.string().optional(),
  kesher: z.object({
    /** Plugin API major version the plugin was written for. */
    apiVersion: z.number().int(),
  }),
  permissions: z.array(PluginPermissionSchema).default([]),
  /** The local models its pages use; see {@link PluginUseSchema}. */
  uses: z.array(PluginUseSchema).default([]),
  /** Interface additions (pages, panels, styles, composer buttons). Optional. */
  ui: PluginUiSchema.optional(),
  /** Programs models may start, with the user's approval. Requires the `shell` permission. */
  programs: z.array(PluginProgramSchema).default([]),
}).refine((m) => m.programs.length === 0 || m.permissions.includes("shell"), { message: "programs need the \"shell\" permission", path: ["permissions"] });

/** Parsed `kesher-plugin.json`; see {@link PluginManifestSchema}. */
export type PluginManifest = z.infer<typeof PluginManifestSchema>;

/** Parsed `ui` section; see {@link PluginUiSchema}. */
export type PluginUi = z.infer<typeof PluginUiSchema>;
/** One program a plugin can start; see {@link PluginProgramSchema}. */
export type PluginProgram = z.infer<typeof PluginProgramSchema>;
