# Writing a plugin

A plugin adds things to KesherAI without changing KesherAI's code: new kinds of model sources, new model categories, and tools that models can call. A working example lives in [`plugins/example-hello`](../plugins/example-hello).

## Five-minute version

```bash
pnpm create-plugin my-plugin      # copies the example to plugins/my-plugin
# edit plugins/my-plugin/src/index.ts
pnpm build:packages
pnpm dev                          # the core loads everything in plugins/
```

Open **Connections → Plugins** and your plugin is listed as `active`.

**With the installed app (no repo build):** make the folder anywhere (`pnpm create-plugin my-plugin --dir C:\dev\my-plugin`), then **Connections → Plugins → 🛠 Load a folder (development)**. KesherAI loads it from where it is and reloads it a moment after you save any file; a mistake in `kesher-plugin.json` shows in the list.

**Before publishing:** `pnpm plugin:check <folder>` checks the manifest, what it asks for, its size, and loads it once in a test core.

## Anatomy

```
my-plugin/
  kesher-plugin.json   the manifest (required)
  package.json
  tsconfig.json
  src/index.ts         entry point
  dist/index.js        built entry point (what KesherAI loads)
```

### The manifest: `kesher-plugin.json`

```json
{
  "id": "my-plugin",
  "name": "My plugin",
  "version": "0.1.0",
  "description": "What it does, in one sentence.",
  "main": "dist/index.js",
  "kesher": { "apiVersion": 1 },
  "permissions": ["network"]
}
```

| Field | Meaning |
| --- | --- |
| `id` | Unique, lower-case letters, digits and `-`. Also the key of the plugin's settings. |
| `main` | Entry module relative to the folder. Defaults to `dist/index.js`. |
| `kesher.apiVersion` | The plugin API major version you built against. KesherAI refuses plugins for another major version instead of crashing. Current: `1`. |
| `permissions` | `network`, `filesystem`, `shell`. Shown to the user before enabling. See [Security](#security). |

The full schema is `PluginManifestSchema` in `packages/plugin-sdk/src/manifest.ts`.

### The entry module

It default-exports an object with `activate` (required) and `deactivate` (optional):

```ts
import type { KesherPlugin } from "@kesher/plugin-sdk";

const plugin: KesherPlugin = {
  activate(ctx) {
    ctx.log.info("hello");
  },
};

export default plugin;
```

Using `import type` keeps the built file free of runtime dependencies, so it works when copied into `~/.kesher/plugins/`. If you need npm packages at runtime, bundle the plugin (esbuild or tsup) into one file.

## What `activate` receives: `PluginContext`

| Member | Use |
| --- | --- |
| `pluginId` | Your manifest id. |
| `dataDir` | A folder only your plugin writes to (`~/.kesher/plugin-data/<id>`). |
| `settings` | The user's settings for your plugin, from `config.json` → `plugins.<id>.settings`. |
| `log.info / warn / error` | Logging, prefixed with your id. |
| `registerProviderFactory(factory)` | Adds a new provider type to "Add connection". |
| `registerCategory(category)` | Adds a model category. |
| `registerTool(tool)` | Adds a tool models can call. |

Everything you register is removed automatically when the plugin is disabled.

## Extension points

### 1. A provider type

Lets users connect a new kind of model source. Implement the `Provider` interface (see [PROVIDERS.md](PROVIDERS.md)) and register a factory:

```ts
ctx.registerProviderFactory({
  type: "replicate",
  displayName: "Replicate",
  categories: ["image", "video"],
  create: (config) => new ReplicateProvider(config),
});
```

Users then add a connection with `"type": "replicate"` and their own id, URL and key — exactly like a built-in type.

### 2. A category

```ts
ctx.registerCategory({
  id: "upscale",
  label: { en: "Upscaling", he: "הגדלת תמונה" },
  toolName: "upscale_image",
  huggingFacePipelineTags: ["image-to-image"],
});
```

`label.en` is required; add any other locales. `huggingFacePipelineTags` lets the downloader file models into your category automatically.

### 3. A tool

```ts
ctx.registerTool({
  name: "word_count",
  description: "Counts the words in a text. Use when the user asks how long something is.",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
  },
  async run(input, signal) {
    return String(input.text).trim().split(/\s+/).length;
  },
});
```

Tools are listed at `GET /api/tools` and run with `POST /api/tools/<name>`. The code agent, chat tool-calling and Pipelines all use the same registry. Write the `description` for a model, not a human: say what the tool does and when to use it. Honour `signal` in long operations.

### 4. Interface: pages, panels, themes, composer buttons (mods)

A plugin can change the interface with **no code to build**: declare it in the manifest's `ui` section and ship plain HTML/CSS. A plugin that has only `ui` (and no `main`) is a *mod*. [`plugins/example-notes`](../plugins/example-notes) is a complete one to copy.

```json
"ui": {
  "pages":   [{ "id": "notes", "title": "Notes", "icon": "✎", "file": "ui/notes.html" }],
  "panels":  [{ "id": "summary", "title": "Summary", "file": "ui/summary.html" }],
  "styles":  ["ui/theme.css"],
  "composerActions": [{ "id": "shorter", "label": "Make it shorter", "prompt": "Rewrite your last answer in half the length." }]
}
```

- **pages** appear in the sidebar and open full size at `#/p/<plugin>/<page>`.
- **panels** get a button in every conversation's top bar and open above the chat.
- **styles** are added to the whole app. Override its CSS variables (`--bg`, `--panel`, `--accent`, `--text`, `--radius`, …) to make a theme, or restyle any part.
- **composerActions** are buttons that put a ready prompt into the message box.

Pages and panels run in a **sandboxed frame**: their scripts run, but they cannot read the app, its token or its storage, and they cannot fetch on their own. They ask the app through `postMessage`. Copy [`ui/kesher.js`](../plugins/example-notes/ui/kesher.js) (25 lines) and call:

| Method | Params | Returns |
|---|---|---|
| `info` | – | `{ pluginId, locale, conversationId }` |
| `models` | – | the connected models `[{ id, name, category, location }]` |
| `chat` | `{ messages, model?, temperature? }` | the answer text (default: the user's chat model) |
| `runTool` | `{ name, input }` | the result of any registered tool |
| `storage.get` / `storage.set` | `{ key }` / `{ key, value }` | your plugin's saved JSON (1 MB per key) |
| `newChat` | `{ prompt? }` | opens a new conversation and sends the prompt |
| `conversation` | – | panels only: `{ title, messages }` of the open conversation |
| `insertPrompt` | `{ text }` | panels only: puts text in the message box |
| `toast` | `{ text }` | shows a short message |
| `editor.input` | – | `uses: image` or `video`, pages only · the chat file the page was opened with ("Edit in the image/video editor" on a chat's picture or video, `#/p/<plugin>/<page>?c=<chat>&f=<file>`): a picture as `{ conversationId, path, name, data }` (a data URL), a video as `{ …, type, bytes }` (an ArrayBuffer), or `null` |
| `video.cut` | `{ segments: [{ from, to }], send?, text?, name? }` | `uses: video`, only after `editor.input` gave a video · keeps those stretches (seconds) in order, cut by FFmpeg on the computer into a new .mp4 in the chat's folder; with `send`, attaches it to the chat · `{ path }` |
| `video.transcript` | – | `uses: video`, after `editor.input` gave a video · what is said in it, `[{ start, end, text }]` in seconds (whisper on the computer) |
| `editor.handoff` | `{ to, data, name, slot, guide?, guideName?, working?, workingName? }` | a page opened from a chat · gives a file to another editor (`image-editor`, `video-editor`, `sound-editor`, `model-editor`; the Install window first if it is not installed, then the same action goes on; the opened editor shows a "Return to …" chip) with the way back; `working` is this page's state saved as the file it reopens |
| `editor.handBack` | `{ data, name }` | a page opened by `editor.handoff` · saves the result and opens the first editor again; it reads it from `editor.input` as `back: { slot, name, data }` |
| `editor.capabilities` | none | an editor · `{ image3d }`: whether a picture-to-3D tool exists here (the "Make a 3D model from this" entry is hidden without it) |
| `editor.make3d` | `{ data, name, colours? }` | the image editor (`uses: image`) · saves the picture, makes the model from it (the first time asks before a download), opens the 3D editor on it with "Return to the picture editor" |
| `chat.sendFile` | `{ name, data, text? }` | only after `editor.input` gave a picture · attaches the file (`data:` URL, up to 50 MB) to that same chat with an optional message, sends it and goes to the chat |
| `image.generate` | `{ prompt, width?, height?, steps?, seed?, model? }` | `uses: image` · the pictures, as `data:` URLs (default: the user's picture model) |
| `image.edit` | `{ prompt, image, mask?, strength? }` | `uses: image` · edits a picture (`data:` URLs); with a mask, only the white part changes |
| `image.upscale` | `{ image }` | `uses: image` · the picture four times larger |
| `speech.transcribe` | `{ audio, language? }` | `uses: speech` · the text of a WAV recording (`data:` URL) |
| `speech.speak` | `{ text, voice? }` | `uses: speech` · the text read aloud, as a WAV `data:` URL |

```js
const answer = await kesher.call("chat", { messages: [{ role: "user", content: "Hi" }] });
// Streaming: pieces arrive as they are written, then the whole answer.
await kesher.call("chat", { messages, stream: true }, (piece) => (out.textContent += piece));
```

### 4a. A plugin as an app

A plugin can be a whole app inside KesherAI, such as an image editor or a music sketchpad. It is a page that fills the window and uses the local models through the methods above. It does not need its own models or its own server:

```json
"uses": ["image", "chat"],
"ui": { "pages": [{ "id": "editor", "title": "Image editor", "icon": "🖌", "file": "ui/editor.html", "layout": "app" }] }
```

- `"layout": "app"` shows the page edge to edge, with no margins.
- `"uses"` lists the local models the app needs: `chat`, `image`, `speech` (and `microphone` to record, see below). The user sees them on the Plugins page before turning the plugin on. A call to a model kind the plugin did not declare is refused (`chat` is always allowed).
- The page stays in a sandbox, so it cannot read the app, its token or the user's files. It gets pictures and sound as `data:` URLs and saves its work with `storage.set`. It can also let the user download a file (`<a download>`) or pick one (`<input type="file">`).
- An app is installed like any plugin: from the catalog on the Plugins page, or from a Git address.

#### Recording

A plugin's page has no origin, so the browser refuses it the microphone. With `"microphone"` in `uses`, KesherAI records for it:

| Method | What it does |
| --- | --- |
| `mic.open` | Call it from a click or a key press. KesherAI shows its own bar with the plugin's name and a **Start recording** button. Resolves `{ sampleRate }` after the user presses it; fails on **Cancel**. |
| `mic.record` | Starts keeping the sound (after your count-in; close within 30 s of `mic.open`). The partial `"recording"` marks the start. Resolves `{ samples, sampleRate }` (mono Float32 in an `ArrayBuffer`) when the take ends: `mic.stop`, the bar's **Stop and use**, or 10 minutes. Fails when the user presses **Discard**. |
| `mic.stop` | Ends the take and keeps it; before `mic.record` it cancels. |

The user is asked for every take, and may pick the microphone in that bar (listed once the browser has named the inputs, after the first allowed take; the app keeps the choice and the plugin does not see it). The bar stays in KesherAI's page while the microphone is open; the plugin cannot press, cover or hide it, and it gets no sound before the take ends. A take is dropped when the plugin's page closes or loads again. Guests of a shared project cannot record. A plugin that got a take holds that sound: install only plugins you trust.

### 5. Programs the models can start

Declare programs (a game engine, Blender, a converter, your own script) and each becomes a tool the models can call. It **always asks the user first**, runs without a shell, and needs the `shell` permission:

```json
"permissions": ["shell"],
"programs": [{
  "id": "render", "name": "Blender", "description": "Render a .blend file to PNG frames.",
  "command": "blender", "args": ["--background"], "extraArgs": true, "timeoutSeconds": 600
}]
```

`timeoutSeconds: 0` starts an app with a window and does not wait for it. The tool is named `<plugin_id>_<program_id>` (dashes become `_`) and takes `{ args?: string[], cwd?: string }`.

### Planned extension points

These are on the roadmap; the API will be added without breaking existing plugins:

- `registerPipelineNode` — a node for the Pipelines editor.
- `registerMcpServer` / `registerSkill` — package MCP servers and skills with a plugin.

## Lifecycle

1. On start-up, the core scans `~/.kesher/plugins/*` and the folders passed with `--plugins`.
2. For each folder with a `kesher-plugin.json`, it validates the manifest and checks `apiVersion`.
3. If the plugin is enabled (`config.json` → `plugins.<id>.enabled`, default `true`), it imports `main` and calls `activate`.
4. A plugin that throws is marked `error` with its message, visible in **Plugins & mods**. Other plugins keep loading.
5. Turning a plugin on or off, installing or removing one reloads all plugins at once; no restart.
6. On quit, `deactivate` is called.

## Settings

Users configure a plugin in `config.json`:

```json
{ "plugins": { "my-plugin": { "enabled": true, "settings": { "apiKey": "…" } } } }
```

Read them from `ctx.settings`. Document every setting in your plugin's README.

## Security

A plugin's code runs **in its own process** (since 0.6.183), not inside KesherAI's server: a plugin that crashes or
hangs takes only itself down. What it can use comes from its `permissions`:

| Permission | Without it |
|---|---|
| `network` | `fetch`, WebSocket and Node's network modules (`net`, `http`, `https`, `tls`, `dgram`, `dns`…) throw. |
| `shell` | `child_process`, workers and `cluster` throw (and, with the file sandbox, Node refuses them too). |
| `filesystem` | With the file sandbox: it reads only its own folder and data folder, writes only its data folder. |

The file sandbox is Node's permission model (`--experimental-permission`); KesherAI turns it on when the computer's
Node supports it, and the Plugins page says per plugin whether it is on. Native code (addons) is refused with it.
Calls cross the processes as messages (tools, model providers with their streamed text, cancellation), so
`registerTool`, `registerCategory` and `registerProviderFactory` work as before.

This is not a full sandbox: a plugin with `network` can still send what it can read, and one with `filesystem` can read
your files. Only install plugins you trust, and as an author, ask only for what your plugin needs.

## Make a plugin

*בעברית: יוצרים תיקייה עם `kesher-plugin.json`, מפתחים אותה מהמקום שלה (נטענת מחדש בכל שמירה), ובודקים בטלפון ברוחב 390.*

1. **Start:** `pnpm create-plugin my-plugin --dir ~/dev/my-plugin` makes the folder with a manifest and an example page.
2. **Manifest:** see [The manifest](#the-manifest-kesher-pluginjson). `id` is lower-case letters, digits and `-`; `version` is `x.y.z`; `kesher.apiVersion` is `1`. A folder with only `ui` is a mod and needs no build.
3. **Bridge API:** pages and panels talk to the app only through the methods in the table under [Interface](#4-interface-pages-panels-themes-composer-buttons-mods) (`chat`, `storage`, `image.*`, `speech.*`, `editor.*`, …). Nothing else is reachable from the sandboxed frame. A method that needs a model kind needs it in `uses` (`image`, `speech`, `video`, `sound`, `model`).
4. **Permissions:** declare only what you need. The store shows them to the user in these words:

   | Manifest | Store shows | Meaning |
   |---|---|---|
   | `permissions: ["filesystem"]` | Files | reads and writes outside its own folder |
   | `permissions: ["network"]` | Internet | outbound requests |
   | `uses: [...]` other than `chat` | Models | the local image, speech, video, sound or 3D models |
   | `permissions: ["shell"]` / `programs` | Programs | starts programs on the computer, each time with approval |

5. **Local development:** Plugins page → *Make your own* → *Load a folder*. The folder loads from where it is and reloads after each save. Check it at 390 px wide, in Hebrew and English, and from the phone (remote): the page runs on the phone while its tools run on the computer, so never assume the page runs on the PC.
6. **Check:** `pnpm plugin:check <folder>` validates the manifest; write `node:test` tests for code you ship.

## Publish to the store

*בעברית: פותחים בקשת משיכה ל-`plugins/index.json` עם סכום הביקורת של קובץ ה-zip. החנות מתקינה רק מה שברשימה.*

The store lists what is in [`plugins/index.json`](../plugins/index.json). It is the allowlist: nothing outside it can be installed from the store.

1. Build your plugin and make a zip with `kesher-plugin.json` at its root (one wrapping folder is accepted). Include built `dist/`; leave out `node_modules` and `.git`.
2. Publish it as a GitHub release **`v<version>`** of your repository, with the zip as an asset named `<id>.zip` (or set `asset`).
3. Get its checksum: `sha256sum my-plugin.zip` (Windows: `certutil -hashfile my-plugin.zip SHA256`). Lower-case hex.
4. Open a pull request that adds an entry to `plugins/index.json`:

   ```json
   {
     "id": "my-plugin",
     "name": { "he": "התוסף שלי", "en": "My plugin" },
     "description": { "he": "מה הוא עושה, במשפט", "en": "What it does, in a sentence" },
     "version": "1.0.0",
     "author": "your-github-name",
     "repo": "your-github-name/my-plugin",
     "permissions": ["network"],
     "size": 48213,
     "sha256": "<64 hex digits>"
   }
   ```

   `permissions` is any of `files`, `network`, `models`, `engines`, and must cover what the manifest asks for: the app refuses a zip whose manifest asks for more than the entry lists, or whose `id` or `version` differ.
5. To release an update, upload the new zip, then change `version`, `size` and `sha256` in a pull request. Users see an update button; the permissions card is shown again.

What the app does for the user: downloads only from `github.com/<repo>/releases/download/v<version>/<asset>`, stops if the file is bigger than `size`, checks `sha256` before opening it, refuses unsafe paths in the zip, shows the permissions and waits for a press. The plugin installs turned off. From a phone the user can only *request* an install; the computer shows an approval card.

## Fork KesherAI

*בעברית: כל מה שמזהה את האפליקציה נמצא בקובץ מיתוג אחד; מוסיפים תוספים בתיקיית `plugins/` בלי לגעת בליבה.*

KesherAI is Apache-2.0; forks are welcome. [FORKING.md](FORKING.md) has the whole guide. In short:

- Rebrand in `packages/shared/src/branding.config.ts` (name, `appId`, colours, links, port), then the installer identity in `apps/desktop/package.json`.
- Ship your own plugins by adding folders under `plugins/` (they are bundled with the app) and your own store by pointing the index address in `packages/core/src/routes/plugins.ts` at your repository's `plugins/index.json` (or leave an `index.json` in `plugins/`, which the app reads when offline).
- Keep merging upstream: change branding and plugins, not core files.

## Publishing

- Put it on GitHub with `kesher-plugin.json` at the root (and a built `dist/` if it has code).
- **Add the topic `kesherai-plugin` to the repository.** It then appears in the app under **Community → From the community** (with a warning that community items are not checked). Add `kesherai-theme`, `kesherai-mod`, `kesherai-tool`, `kesherai-model`, `kesherai-integration` or `kesherai-program` to put it in a category.
- **Official** items are made and checked by the KesherAI project and listed in [`community/official.json`](../community/official.json).
- Users can also install any repository by its address (`owner/repo` or an `https://` Git URL) on that screen, or copy the folder into `~/.kesher/plugins/`.
- Choose an open-source licence for your plugin. KesherAI's Apache-2.0 licence does not require any particular licence for plugins.

## Testing

Use `node:test` like the rest of the repo. `packages/core/src/server.test.ts` shows how to start a real core server with your plugin folder and call its routes with `app.inject`, without opening a port.

### Files without "filesystem"

Where Node's own file sandbox cannot be used (the installed desktop app runs plugins with Electron's Node), the plugin
runner limits the file functions itself: a plugin that did not declare "filesystem" can read its own folder and read
and write its data folder (`ctx.dataDir`). Bundle the packages your plugin uses into its `dist/` (a bundler such as
esbuild), so nothing outside its folder has to be read.

## OS sandbox for Claude Code plugins' programs

The MCP servers and hooks a Claude Code plugin brings run inside the operating system's sandbox when the computer has
one: `bwrap` on Linux, `sandbox-exec` on macOS (setting "Run plugin programs in an OS sandbox", on by default). The
program reads its own folder, writes its own data folder and the folders its settings name, and has **no network**
until the user switches it on for that plugin. `~/.ssh`, `~/.claude`, other credential folders and KesherAI's data folder
are never reachable. On Windows there is no such tool in plain Node/PowerShell (a job object with a low-integrity
token needs native code), and a computer without a working tool is the same: the plugin card shows a visible
"Not sandboxed" badge with the reason, never silently. The planner is `packages/core/src/sandbox-plan.ts` (pure).
