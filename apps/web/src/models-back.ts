/**
 * "The models are back" after the full game mode (core heavy-app.ts `LightStatus.back`): the words of the line and
 * whether it shows. Plain functions (no React), shared by the chat line and Settings › Computer.
 */

/** The status field: when the models came back, and the GPU models loaded back (empty: only CPU models and local work). */
export interface ModelsBack {
  at: number;
  models: string[];
}

/**
 * The line's words.
 *
 * @param back - The status field.
 * @param he - Hebrew (else English).
 * @returns One short line.
 */
export function modelsBackLine(back: ModelsBack, he: boolean): string {
  const names = back.models.slice(0, 2).join(", ");
  if (he) return names ? `✓ המשחק נסגר — המודלים חזרו (${names}), והעבודה המקומית ממשיכה` : "✓ המשחק נסגר — המודלים על המעבד והעבודה המקומית חזרו";
  return names ? `✓ The game closed: the models are back (${names}) and local work goes on` : "✓ The game closed: the CPU models and local work are back";
}

/**
 * Whether the chat shows the line: there is one, and the user has not closed this one (closing is kept by its time).
 *
 * @param back - The status field, if any.
 * @param closedAt - The `at` of the line the user closed last, if any.
 */
export function showModelsBack(back: ModelsBack | undefined, closedAt: number | undefined): back is ModelsBack {
  return !!back && back.at !== closedAt;
}

/** The shared "a game is running" signal from /api/light-profile (core game-signal.ts), while it is on. */
export interface GameNow {
  active: boolean;
  apps: string[];
  since?: number;
  blocksLocal: boolean;
  message: { he: string; en: string };
}

/**
 * The chat's line while a game runs: the server's own short message (the same one a refused local start shows).
 *
 * @param game - The status field.
 * @param he - Hebrew (else English).
 * @returns One short line.
 */
export function gameNowLine(game: GameNow, he: boolean): string {
  return he ? game.message.he : game.message.en;
}

/** Why one program counts as a game (core heavy-app.ts `HeavyReason`, as /api/light-profile sends it). */
export interface WhyGame {
  app: string;
  kind: "game" | "list" | "fullscreen" | "gpu" | "cpu" | "ram";
  value?: number;
  limit?: number;
  vramMb?: number;
  seconds?: number;
}

/**
 * The "why is this a game" line: the program and the number that tripped the rule. Shared by Settings, the phone and the
 * chat line. At most two programs are named.
 *
 * @param why - The reasons from the status.
 * @param he - Hebrew (else English).
 * @returns One short line, or an empty string when there is no reason.
 */
export function whyGameLine(why: readonly WhyGame[] | undefined, he: boolean): string {
  const one = (r: WhyGame): string => {
    switch (r.kind) {
      case "game":
        return he ? `${r.app}: ברשימת המשחקים` : `${r.app}: on the games list`;
      case "list":
        return he ? `${r.app}: מסומן אצלך "תמיד קל"` : `${r.app}: set to "Always light" by you`;
      case "fullscreen":
        return he ? `${r.app}: ממלא את כל המסך` : `${r.app}: fills the whole screen`;
      case "gpu": {
        const mem = r.vramMb ? (he ? `, זיכרון וידאו ${r.vramMb} MB` : `, video memory ${r.vramMb} MB`) : he ? ", זיכרון הווידאו לא מדווח" : ", video memory not reported";
        return he ? `${r.app}: כרטיס מסך ${r.value}% (סף ${r.limit}%)${mem}` : `${r.app}: graphics card ${r.value}% (limit ${r.limit}%)${mem}`;
      }
      case "cpu":
        return he ? `${r.app}: מעבד ${r.value}% (סף ${r.limit}%) כבר ${r.seconds} שנ'` : `${r.app}: processor ${r.value}% (limit ${r.limit}%) for ${r.seconds} s`;
      case "ram":
        return he ? `${r.app}: זיכרון ${r.value} GB (סף ${r.limit} GB)` : `${r.app}: memory ${r.value} GB (limit ${r.limit} GB)`;
    }
  };
  return (why ?? []).slice(0, 2).map(one).join(he ? " · " : " · ");
}
