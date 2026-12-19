import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { GameCheckpoints } from "./game-checkpoints.js";
import { replaceFile, uniqueTmp } from "./replace-file.js";
import type { UnityMove } from "./unity-scene.js";

/** What one headless apply did to a scene's text. */
export interface SceneApply {
  /** The new scene text (the same text when nothing changed). */
  text: string;
  /** How many moves were written. */
  done: number;
  /** Names of objects that also moved in Unity since (Unity's place is kept, as the package does). */
  clashes: string[];
  /** Moves this cannot write (a placed prefab's object, or an object not in the file): they stay waiting for Unity. */
  left: UnityMove[];
}

const NUM = "-?[\\d.]+(?:[eE][-+]?\\d+)?";

/** One "{x: …, y: …}" field of a Transform document, or undefined. */
function readVec(body: string, key: string, axes: string[]): number[] | undefined {
  const m = new RegExp(`^(\\s*)${key}:\\s*\\{([^}\\n]*)\\}`, "m").exec(body);
  if (!m) return undefined;
  const out = axes.map((a) => Number(new RegExp(`(?:^|,)\\s*${a}:\\s*(${NUM})`).exec(m[2]!)?.[1]));
  return out.every(Number.isFinite) ? out : undefined;
}

/** Replaces one "{x: …}" field, keeping its indentation. */
function writeVec(body: string, key: string, axes: string[], v: number[]): string {
  const value = `{${axes.map((a, i) => `${a}: ${Object.is(v[i], -0) ? 0 : v[i]}`).join(", ")}}`;
  return body.replace(new RegExp(`^(\\s*)${key}:\\s*\\{[^}\\n]*\\}`, "m"), (_, ind: string) => `${ind}${key}: ${value}`);
}

const XYZ = ["x", "y", "z"];
const XYZW = ["x", "y", "z", "w"];

/**
 * Writes moves into a Unity scene saved as text, with the same rules as the Unity package (KesherMoves.cs): an object
 * whose place in the file is no longer the move's "from" moved in Unity too, so it is left as it is. Only a scene's own
 * Transform / RectTransform is written; a placed prefab's object needs a prefab override, so it stays waiting.
 *
 * @param text - The .unity file.
 * @param moves - The scene's waiting moves.
 * @returns The new text and what happened.
 */
export function applyMovesToScene(text: string, moves: readonly UnityMove[]): SceneApply {
  const parts = text.split(/(?=^--- !u!)/m);
  const at = new Map<string, number>();
  parts.forEach((p, i) => {
    const h = /^--- !u!(4|224) &(-?\d+)(.*)$/m.exec(p);
    if (h && !/stripped/.test(h[3]!)) at.set(h[2]!, i);
  });
  let done = 0;
  const clashes: string[] = [];
  const left: UnityMove[] = [];
  for (const m of moves) {
    const i = String(m.id).includes(":") ? undefined : at.get(String(m.id));
    if (i === undefined) {
      left.push(m);
      continue;
    }
    let body = parts[i]!;
    const pos = readVec(body, "m_LocalPosition", XYZ);
    const rot = readVec(body, "m_LocalRotation", XYZW);
    if (!pos || !rot) {
      left.push(m);
      continue;
    }
    const far = Math.hypot(...pos.map((v, k) => v - (m.from.position[k] ?? 0))) > 1e-3;
    const dot = Math.min(1, Math.abs(rot.reduce((s, v, k) => s + v * (m.from.rotation[k] ?? 0), 0)));
    if (far || (2 * Math.acos(dot) * 180) / Math.PI > 0.05) {
      clashes.push(m.name || m.id);
      continue;
    }
    body = writeVec(body, "m_LocalPosition", XYZ, m.to.position);
    body = writeVec(body, "m_LocalRotation", XYZW, m.to.rotation);
    body = writeVec(body, "m_LocalScale", XYZ, m.to.scale);
    parts[i] = body;
    done++;
  }
  return { text: done ? parts.join("") : text, done, clashes, left };
}

/** What a headless apply did, with a line for the person in English and Hebrew. */
export interface ApplyResult {
  /** "editor": Unity is open with the project, so its package applies them (one undo step); "applied": written here. */
  mode: "editor" | "applied" | "nothing";
  done: number;
  clashes: string[];
  waiting: number;
  checkpoint?: string;
  message: { en: string; he: string };
}

/** What applying needs from outside (the tests pass their own). */
export interface ApplyDeps {
  checkpoints?: GameCheckpoints;
  /** Whether Unity is open with the project. */
  editorOpen: (project: string) => Promise<boolean>;
}

/**
 * Applies a scene's waiting moves (KesherAI/pending-moves.json) while Unity is closed: the scene and the waiting moves
 * are kept in a game checkpoint first (restoring it puts both back), then the scene file is written and only the moves
 * that could not be written stay waiting. When Unity is open with the project nothing is written here: the package
 * applies the moves itself as one undo step.
 *
 * @param dir - The project folder (already checked).
 * @param rel - The scene, "Assets/….unity" (already checked).
 * @param deps - The checkpoint store and the open-editor test.
 */
export async function applyPendingMoves(dir: string, rel: string, deps: ApplyDeps): Promise<ApplyResult> {
  const file = join(dir, "KesherAI", "pending-moves.json");
  const all = existsSync(file) ? (JSON.parse(await readFile(file, "utf8")) as Record<string, UnityMove[]>) : {};
  const moves = Array.isArray(all[rel]) ? all[rel]! : [];
  if (!moves.length) return { mode: "nothing", done: 0, clashes: [], waiting: 0, message: { en: "No moves are waiting for this scene.", he: "אין הזזות שמחכות לסצנה הזו." } };
  if (await deps.editorOpen(dir)) {
    return { mode: "editor", done: 0, clashes: [], waiting: moves.length, message: { en: "Unity is open: the KesherAI package applies the moves there (Ctrl+Z takes them back).", he: "Unity פתוח: החבילה של KesherAI מחילה שם את ההזזות (Ctrl+Z מבטל)." } };
  }
  const scene = join(dir, rel);
  const before = await readFile(scene, "utf8");
  if (!/^%YAML/.test(before)) throw new Error("This is not a Unity scene saved as text (Edit → Project Settings → Editor → Asset Serialization: Force Text).");
  const got = applyMovesToScene(before, moves);
  let checkpoint: string | undefined;
  if (got.done || got.clashes.length) {
    // Always kept first: restoring puts back the scene and the moves that were waiting.
    const cp = await deps.checkpoints?.beforeSave("unity", dir, "stand-in", `Apply moves: ${rel}`, [scene, file]);
    checkpoint = cp?.id;
    if (got.done) {
      const tmp = uniqueTmp(scene);
      await writeFile(tmp, got.text);
      await replaceFile(tmp, scene);
    }
    const next = { ...all, [rel]: got.left };
    const tmp = uniqueTmp(file);
    await writeFile(tmp, JSON.stringify(next, null, 1));
    await replaceFile(tmp, file);
  }
  const clash = got.clashes.length ? ` Moved in Unity too, so kept as they are: ${got.clashes.join(", ")}.` : "";
  const clashHe = got.clashes.length ? ` זזו גם ב-Unity ולכן נשארו כמו שהם: ${got.clashes.join(", ")}.` : "";
  const wait = got.left.length ? ` ${got.left.length} wait for Unity to open.` : "";
  const waitHe = got.left.length ? ` ${got.left.length} מחכות שUnity ייפתח.` : "";
  return {
    mode: "applied",
    done: got.done,
    clashes: got.clashes,
    waiting: got.left.length,
    ...(checkpoint ? { checkpoint } : {}),
    message: { en: `${got.done} moves are in the scene (a checkpoint can take them back).${clash}${wait}`, he: `${got.done} הזזות נכנסו לסצנה (אפשר לבטל מנקודת שמירה).${clashHe}${waitHe}` },
  };
}
