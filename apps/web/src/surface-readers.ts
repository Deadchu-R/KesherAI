/**
 * What each built-in chat surface reads from a tool step (`fromResult`: which item it made or opened) and the message
 * it sends for a selection (`selection`). This is the heavier half of the surfaces (the result parsers and message
 * builders of every `*-surface.ts`), so it is not in the index every chat page loads (surfaces.ts): the index loads it
 * with `import()` the first time a chat needs it ({@link loadSurfaceReaders} in surfaces.ts). Keyed by surface id; a
 * surface that is missing here reads nothing (the editor plugins' surfaces).
 */
import { itemFromResult as docFromResult, selectionMessage, type ItemKind } from "./doc-items";
import { askMessage, codeFileFromResult } from "./code-surface";
import { blueprintFromResult, graphFileFromResult } from "./blueprint-surface";
import { imageFromResult, parseRegionSelection, regionMessage } from "./image-surface";
import { modelFromResult, partAskMessage } from "./model-surface";
import { wordFromResult } from "./word-file";
import { ENGINE_TITLE, objectAskMessage, sceneFromResult } from "./scene-surface";
import { fromAssets } from "./media-surface";
import { controlFromResult } from "./control-surface";
import { remoteFromResult } from "./remote-surface";
import { pageFromResult } from "./page-surface";
import { flightsFromResult } from "./flights-surface";
import { staysFromResult } from "./stays-surface";
import { compareFromResult } from "./travel-compare-surface";
import { bestFromResult } from "./travel-best-surface";
import { toursFromResult } from "./tours-surface";
import { readerFromResult } from "./research-reader-surface";
import { usageFromResult } from "./provider-usage";
import { reviewFromResult } from "./review-view";
import { gcodeFromResult } from "./gemini-code-page";
import { companionFromResult } from "./companion-surface";
import { sandboxFromResult } from "./plugin-sandbox-view";
import { compatFromResult } from "./connector-compat-view";
import { updatesFromResult } from "./plugin-updates-view";
import { categoriesFromResult } from "./notify-categories-view";
import { watchTestFromResult } from "./watch-notify-test-view";
import { connectorToolsFromResult } from "./connector-tools-view";
import { statusFromResult } from "./status-surfaces-view";
import { leadFromResult } from "./lead-surface";
import { designPublishFromResult } from "./design-publish-surface";
import { designCanvasFromResult } from "./design-canvas-surface";
import { geminiBatchFromResult } from "./gemini-batch-surface";
import { workspaceFromResult } from "./engine/workspace-surface";
import { engineAgentFromResult } from "./engine-agent-surface";
import { fanoutFromResult } from "./fanout-surface";
import type { SurfaceReader } from "./surfaces";

/** A document, sheet or deck: its own tool's results and `open_in_chat` on its page; the selection asks or changes through that tool. */
function docReader(kind: ItemKind): SurfaceReader {
  return {
    fromResult: (tool, ok, output) => {
      const it = docFromResult(tool, ok, output);
      return it?.kind === kind ? it : undefined;
    },
    selection: (p) => selectionMessage({ kind, id: p.item.id, title: p.title, selection: p.selection, instruction: p.instruction, change: p.change, he: p.he }),
  };
}

/** The readers of the built-in surfaces, by surface id. */
export const READERS: Readonly<Record<string, SurfaceReader>> = {
  doc: docReader("doc"),
  sheet: docReader("sheet"),
  deck: docReader("deck"),
  code: {
    fromResult: (tool, ok, output) => {
      const path = codeFileFromResult(tool, ok, output);
      return path ? { kind: "code", id: path, path, title: path.split("/").pop() ?? path } : undefined;
    },
    selection: (p) => askMessage({ path: p.item.path ?? p.item.id, selection: p.selection, from: 1, to: 1, instruction: p.instruction, change: p.change, he: p.he }),
  },
  image: {
    fromResult: (tool, ok, output, extra) => {
      const id = imageFromResult(tool, ok, output, extra?.assetIds);
      return id ? { kind: "image", id } : undefined;
    },
    selection: (p) => {
      const r = parseRegionSelection(p.selection);
      return r ? regionMessage({ id: p.item.id, title: p.title, size: r.size, region: r.region, instruction: p.instruction, change: p.change, he: p.he }) : p.instruction;
    },
  },
  blueprint: { fromResult: (tool, ok, output) => blueprintFromResult(tool, ok, output) ?? graphFileFromResult(tool, ok, output) },
  model: {
    fromResult: (tool, ok, output) => {
      const path = modelFromResult(tool, ok, output);
      return path ? { kind: "model", id: path, path, title: path.split("/").pop() ?? path } : undefined;
    },
    selection: (p) => partAskMessage({ path: p.item.path ?? p.item.id, part: p.selection, instruction: p.instruction, he: p.he }),
  },
  scenes: {
    fromResult: (tool, ok, output) => {
      const engine = sceneFromResult(tool, ok, output);
      return engine ? { kind: "scene", id: engine, title: ENGINE_TITLE[engine].en } : undefined;
    },
    selection: (p) => objectAskMessage({ engine: p.item.id === "godot" || p.item.id === "unreal" ? p.item.id : "unity", object: p.selection, instruction: p.instruction, he: p.he }),
  },
  video: { fromResult: fromAssets("video", /^(generate_video|animate_picture)$/) },
  sound: { fromResult: fromAssets("audio", /^(make_music|make_sound|speak_text)$/) },
  control: { fromResult: (tool, ok) => controlFromResult(tool, ok) },
  "remote-control": { fromResult: (tool, ok, _output, extra) => remoteFromResult(tool, ok, extra) },
  word: { fromResult: (tool, ok, output) => wordFromResult(tool, ok, output) },
  page: { fromResult: (tool, ok, output) => pageFromResult(tool, ok, output) },
  flights: { fromResult: (tool, ok, _output, extra) => flightsFromResult(tool, ok, extra) },
  stays: { fromResult: (tool, ok, _output, extra) => staysFromResult(tool, ok, extra) },
  "travel-compare": { fromResult: (tool, ok, _output, extra) => compareFromResult(tool, ok, extra) },
  "travel-best": { fromResult: (tool, ok, _output, extra) => bestFromResult(tool, ok, extra) },
  tours: { fromResult: (tool, ok, _output, extra) => toursFromResult(tool, ok, extra) },
  "research-reader": { fromResult: (tool, ok, _output, extra) => readerFromResult(tool, ok, extra) },
  "engine-agent": { fromResult: (tool, ok, _output, extra) => engineAgentFromResult(tool, ok, extra) },
  "fanout-trace": { fromResult: (tool, ok, _output, extra) => fanoutFromResult(tool, ok, extra) },
  "engine-workspace": { fromResult: (tool, ok, _output, extra) => workspaceFromResult(tool, ok, extra) },
  "game-dev-team": {
    fromResult: (tool, ok, _output, extra) => ok && tool === "game_dev_team_settings" && extra?.surface?.kind === "game-dev-team"
      ? { kind: "game-dev-team", id: "game-dev-team" }
      : undefined,
  },
  "gemini-code": { fromResult: (tool, ok, _output, extra) => gcodeFromResult(tool, ok, extra) },
  "provider-usage": { fromResult: (tool, ok, _output, extra) => usageFromResult(tool, ok, extra) },
  "lead-status": { fromResult: (tool, ok, _output, extra) => leadFromResult(tool, ok, extra) },
  companion: { fromResult: (tool, ok, _output, extra) => companionFromResult(tool, ok, extra) },
  "plugin-sandbox": { fromResult: (tool, ok, _output, extra) => sandboxFromResult(tool, ok, extra) },
  "connector-compat": { fromResult: (tool, ok, _output, extra) => compatFromResult(tool, ok, extra) },
  "plugin-updates": { fromResult: (tool, ok, _output, extra) => updatesFromResult(tool, ok, extra) },
  "notify-categories": { fromResult: (tool, ok, _output, extra) => categoriesFromResult(tool, ok, extra) },
  "connector-tools": { fromResult: (tool, ok, _output, extra) => connectorToolsFromResult(tool, ok, extra) },
  "watch-notify-test": { fromResult: (tool, ok, _output, extra) => watchTestFromResult(tool, ok, extra) },
  "my-screen": { fromResult: (tool, ok, _output, extra) => statusFromResult("my-screen", tool, ok, extra) },
  "app-updates": { fromResult: (tool, ok, _output, extra) => statusFromResult("app-updates", tool, ok, extra) },
  "autonomy-budget": { fromResult: (tool, ok, _output, extra) => statusFromResult("autonomy-budget", tool, ok, extra) },
  "light-jobs": { fromResult: (tool, ok, _output, extra) => statusFromResult("light-jobs", tool, ok, extra) },
  "figma-comments": {
    fromResult: (tool, ok, _output, extra) => {
      if (tool !== "figma_comments" || !ok || extra?.surface?.kind !== "figma-comments") return undefined;
      const d = extra.surface.data as { at?: unknown; link?: unknown };
      return { kind: "figma-comments", id: `figma-comments-${Number(d.at) || 0}`, title: "Figma comments", data: typeof d.link === "string" ? d.link : "" };
    },
  },
  "moe-models": { fromResult: (tool, ok, _output, extra) => (tool === "moe_models_status" && ok && extra?.surface?.kind === "moe-models" ? { kind: "moe-models", id: `moe-models-${Number((extra.surface.data as { at?: unknown }).at) || 0}`, title: "Big MoE models" } : undefined) },
  "who-waits": { fromResult: (tool, ok, _output, extra) => (tool === "who_waits" && ok && extra?.surface?.kind === "who-waits" ? { kind: "who-waits", id: `who-waits-${Number((extra.surface.data as { at?: unknown }).at) || 0}`, title: "Who waits on whom" } : undefined) },
  sites: { fromResult: (tool, ok, _output, extra) => statusFromResult("sites", tool, ok, extra) },
  "step-permissions": { fromResult: (tool, ok, _output, extra) => statusFromResult("step-permissions", tool, ok, extra) },
  "task-sensitivity": { fromResult: (tool, ok, _output, extra) => statusFromResult("task-sensitivity", tool, ok, extra) },
  "stuck-stop": { fromResult: (tool, ok, _output, extra) => statusFromResult("stuck-stop", tool, ok, extra) },
  autonomy: { fromResult: (tool, ok, _output, extra) => statusFromResult("autonomy", tool, ok, extra) },
  "stale-move": { fromResult: (tool, ok, _output, extra) => statusFromResult("stale-move", tool, ok, extra) },
  "limit-fallback": { fromResult: (tool, ok, _output, extra) => statusFromResult("limit-fallback", tool, ok, extra) },
  dispatcher: { fromResult: (tool, ok, _output, extra) => statusFromResult("dispatcher", tool, ok, extra) },
  "agent-board": { fromResult: (tool, ok, _output, extra) => statusFromResult("agent-board", tool, ok, extra) },
  "task-review": { fromResult: (tool, ok, _output, extra) => reviewFromResult(tool, ok, extra) },
  logs: { fromResult: (tool, ok, _output, extra) => statusFromResult("logs", tool, ok, extra) },
  "own-network": { fromResult: (tool, ok, _output, extra) => statusFromResult("own-network", tool, ok, extra) },
  processor: { fromResult: (tool, ok, _output, extra) => statusFromResult("processor", tool, ok, extra) },
  "device-target": { fromResult: (tool, ok, _output, extra) => statusFromResult("device-target", tool, ok, extra) },
  schedule: { fromResult: (tool, ok, _output, extra) => statusFromResult("schedule", tool, ok, extra) },
  "computer-help": { fromResult: (tool, ok, _output, extra) => statusFromResult("computer-help", tool, ok, extra) },
  "question-box": { fromResult: (tool, ok, _output, extra) => statusFromResult("question-box", tool, ok, extra) },
  "design-publish": { fromResult: (tool, ok, _output, extra) => designPublishFromResult(tool, ok, extra) },
  "design-canvas": { fromResult: (tool, ok, _output, extra) => designCanvasFromResult(tool, ok, extra) },
  "gemini-batch": { fromResult: (tool, ok, _output, extra) => geminiBatchFromResult(tool, ok, extra) },
};
