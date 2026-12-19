/**
 * Whiteboard tutor (Study, cat 14): the model teaches by streaming board steps, one JSON object per line, and a player
 * draws them as handwriting with optional narration. Idea from whiteboard-ai-tutor (MIT); this is KesherAI's own,
 * provider-neutral version: any chat model that can write JSON Lines (Gemini, Codex, a local Qwen) works, and nothing
 * here calls a model. When the student interrupts, {@link boardStateForModel} turns what is on the board into short
 * text that goes back to the model with the question, so the next steps continue from the same board.
 */

/** The board is a fixed logical page; the player scales it to the screen (phone 390 px or a wide PC window). */
export const BOARD_W = 1000;
export const BOARD_H = 700;
/** Most steps one lesson keeps; a runaway model stops here. */
export const BOARD_MAX_STEPS = 400;
/** Longest text or narration in one step, in characters. */
export const BOARD_TEXT_MAX = 400;

/** What a `draw` step draws; a circle's two points are its center and a point on its edge. */
export type BoardShape = "line" | "arrow" | "rect" | "circle" | "path";

/** One step of a lesson. `id` names a board item so a later `erase` can remove it. */
export type BoardStep =
  | { op: "write"; id: string; x: number; y: number; text: string; size?: number; color?: string; dir: "rtl" | "ltr" }
  | { op: "math"; id: string; x: number; y: number; tex: string; size?: number; color?: string }
  | { op: "draw"; id: string; shape: BoardShape; points: Array<[number, number]>; color?: string }
  | { op: "erase"; id: string }
  | { op: "say"; text: string }
  | { op: "pause"; ms: number };

/** Items now on the board (by id, in the order drawn) and everything narrated so far. */
export interface BoardState {
  items: Map<string, Exclude<BoardStep, { op: "erase" | "say" | "pause" }>>;
  said: string[];
  steps: number;
}

/** The instructions any provider gets before the lesson topic; the same text for every model so results compare. */
export const BOARD_LESSON_PROMPT = [
  "You teach on a whiteboard. Answer ONLY with JSON Lines: one JSON object per line, no prose, no code fences.",
  `The board is ${BOARD_W} wide and ${BOARD_H} high; x grows to the right, y grows down.`,
  'Steps: {"op":"write","id":"t1","x":900,"y":60,"text":"..."} writes text (Hebrew is placed right to left from x);',
  '{"op":"math","id":"m1","x":500,"y":200,"tex":"a^2+b^2=c^2"} writes a formula in LaTeX;',
  '{"op":"draw","id":"d1","shape":"line|arrow|rect|circle|path","points":[[x,y],[x,y]]} draws (circle: center and a point on the edge);',
  '{"op":"erase","id":"t1"} removes an item; {"op":"say","text":"..."} is what the teacher says aloud; {"op":"pause","ms":800} waits.',
  "Teach in the student's language, in short steps: say, then write or draw, then say again. Keep items inside the board and do not overlap them.",
].join("\n");

const SHAPES: readonly BoardShape[] = ["line", "arrow", "rect", "circle", "path"];
const HEBREW = /[֐-׿؀-ۿ]/u;
const LATIN = /[A-Za-z]/;

const clampX = (n: number): number => Math.min(BOARD_W, Math.max(0, Math.round(n)));
const clampY = (n: number): number => Math.min(BOARD_H, Math.max(0, Math.round(n)));
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown, max = BOARD_TEXT_MAX): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const color = (v: unknown): string | undefined => (typeof v === "string" && /^#[0-9a-f]{3,8}$|^[a-z]{3,20}$/i.test(v) ? v : undefined);
const size = (v: unknown): number | undefined => { const n = num(v); return n === null ? undefined : Math.min(120, Math.max(10, Math.round(n))); };

/** Right to left when the first strong letter is Hebrew or Arabic (the same rule as `dir="auto"`). */
export function boardTextDir(text: string): "rtl" | "ltr" {
  for (const ch of text) {
    if (HEBREW.test(ch)) return "rtl";
    if (LATIN.test(ch)) return "ltr";
  }
  return "ltr";
}

/** One line from the model as a checked step, or null for anything that is not a usable step (prose, fences, bad JSON). */
export function parseBoardLine(line: string): BoardStep | null {
  const t = line.trim().replace(/,$/, "");
  if (!t.startsWith("{") || !t.endsWith("}")) return null;
  let o: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(t);
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    o = v as Record<string, unknown>;
  } catch {
    return null;
  }
  const id = str(o.id, 40);
  switch (o.op) {
    case "write": {
      const text = str(o.text), x = num(o.x), y = num(o.y);
      if (!id || !text || x === null || y === null) return null;
      return { op: "write", id, x: clampX(x), y: clampY(y), text, size: size(o.size), color: color(o.color), dir: boardTextDir(text) };
    }
    case "math": {
      const tex = str(o.tex), x = num(o.x), y = num(o.y);
      if (!id || !tex || x === null || y === null) return null;
      return { op: "math", id, x: clampX(x), y: clampY(y), tex, size: size(o.size), color: color(o.color) };
    }
    case "draw": {
      const shape = o.shape as BoardShape;
      if (!id || !SHAPES.includes(shape) || !Array.isArray(o.points)) return null;
      const points = (o.points as unknown[])
        .filter((p): p is [number, number] => Array.isArray(p) && num(p[0]) !== null && num(p[1]) !== null)
        .slice(0, 200)
        .map(([x, y]) => [clampX(x), clampY(y)] as [number, number]);
      if (points.length < 2) return null;
      return { op: "draw", id, shape, points, color: color(o.color) };
    }
    case "erase":
      return id ? { op: "erase", id } : null;
    case "say": {
      const text = str(o.text);
      return text ? { op: "say", text } : null;
    }
    case "pause": {
      const ms = num(o.ms);
      return ms === null ? null : { op: "pause", ms: Math.min(5000, Math.max(0, Math.round(ms))) };
    }
    default:
      return null;
  }
}

/**
 * Feeds one streamed chunk: returns the steps of every complete line and the unfinished tail to pass back with the next
 * chunk. Call once more with `final` to flush the last line. `skipped` counts non-empty lines that were not steps,
 * the "format errors" number of the provider trial.
 */
export function feedBoardChunk(rest: string, chunk: string, final = false): { steps: BoardStep[]; rest: string; skipped: number } {
  const lines = (rest + chunk).split(/\r?\n/);
  const tail = final ? "" : (lines.pop() ?? "");
  const steps: BoardStep[] = [];
  let skipped = 0;
  for (const l of lines) {
    if (!l.trim() || /^```/.test(l.trim())) continue;
    const s = parseBoardLine(l);
    if (s) steps.push(s); else skipped++;
  }
  return { steps, rest: tail, skipped };
}

/** An empty board. */
export function emptyBoard(): BoardState {
  return { items: new Map(), said: [], steps: 0 };
}

/** Applies one step in place (the player keeps one state per lesson); false once the lesson reached its step limit. */
export function applyBoardStep(state: BoardState, step: BoardStep): boolean {
  if (state.steps >= BOARD_MAX_STEPS) return false;
  state.steps++;
  if (step.op === "erase") state.items.delete(step.id);
  else if (step.op === "say") state.said.push(step.text);
  else if (step.op !== "pause") {
    state.items.delete(step.id); // a reused id redraws the item on top
    state.items.set(step.id, step);
  }
  return true;
}

/**
 * The board as short text for the model when the student interrupts: every item with its id and place, then the last
 * things said, cut to `max` characters (newest narration kept). Text only, so it works with models that cannot see images.
 */
export function boardStateForModel(state: BoardState, max = 3000): string {
  const items = [...state.items.values()].map((s) => {
    if (s.op === "write") return `${s.id}: text "${s.text}" at (${s.x},${s.y})`;
    if (s.op === "math") return `${s.id}: formula ${s.tex} at (${s.x},${s.y})`;
    return `${s.id}: ${s.shape} ${s.points.map((p) => `(${p[0]},${p[1]})`).join(" ")}`;
  });
  const head = `Board now (${BOARD_W}x${BOARD_H}), ${items.length} items:\n${items.join("\n") || "(empty)"}`;
  const said: string[] = [];
  let room = max - head.length - "\nSaid so far:\n".length;
  for (let i = state.said.length - 1; i >= 0 && room > 0; i--) {
    const line = `- ${state.said[i]}`;
    if (line.length > room) break;
    said.unshift(line);
    room -= line.length + 1;
  }
  const out = said.length ? `${head}\nSaid so far:\n${said.join("\n")}` : head;
  return out.length > max ? out.slice(0, max) : out;
}
