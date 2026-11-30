/**
 * The words of the CPU-models benchmark (core cpu-bench.ts, POST /api/cpu-pool/bench) for the CPU models card: one
 * line per model ("Translator: 18 → 11 tok/s together"), the GPU model's slow-down and the memory. Plain functions.
 */

/** One role in the result. */
export interface BenchRoleView {
  role: string;
  label: string;
  firstMs?: number;
  alone?: number;
  together?: number;
  error?: string;
}

/** The result as the route sends it. */
export interface BenchView {
  at: number;
  roles: BenchRoleView[];
  gpu?: { alone?: number; together?: number; error?: string };
  ram: { freeBeforeMb: number; freeLowestMb: number; usedMb: number; poolMb?: number };
  ms: number;
}

/** The role names in the card. */
const NAMES: Record<string, [string, string]> = {
  conductor: ["המנצח (שער הצ'אט)", "Conductor (chat gate)"],
  translator: ["המתרגם", "Translator"],
  "task-watch": ["שומר המשימות / המתזמן", "Task watch / dispatcher"],
};

/** "4.2 GB" or "800 MB". */
function size(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

/**
 * The lines to show for a result.
 *
 * @param r - The result.
 * @param he - Hebrew (else English).
 * @returns One line per model, then the GPU line (when there was a GPU model) and the memory line.
 */
export function benchLines(r: BenchView, he: boolean): string[] {
  const out = r.roles.map((x) => {
    const name = NAMES[x.label]?.[he ? 0 : 1] ?? x.label;
    if (x.error) return `${name}: ${he ? "לא ענה" : "no answer"} (${x.error})`;
    const load = x.firstMs !== undefined && x.firstMs > 1500 ? (he ? ` · טעינה ${(x.firstMs / 1000).toFixed(1)} שנ'` : ` · load ${(x.firstMs / 1000).toFixed(1)} s`) : "";
    return he ? `${name}: לבד ${x.alone ?? "?"} → ביחד ${x.together ?? "?"} tok/s${load}` : `${name}: alone ${x.alone ?? "?"} → together ${x.together ?? "?"} tok/s${load}`;
  });
  if (r.gpu) {
    const g = r.gpu;
    const drop = g.alone && g.together !== undefined ? Math.round((1 - g.together / g.alone) * 100) : undefined;
    out.push(g.error ? (he ? `מודל כרטיס המסך: ${g.error}` : `GPU model: ${g.error}`) : he ? `מודל כרטיס המסך: ${g.alone ?? "?"} → ${g.together ?? "?"} tok/s${drop !== undefined ? ` (${drop > 0 ? `איטי ב-${drop}%` : "בלי האטה"})` : ""}` : `GPU model: ${g.alone ?? "?"} → ${g.together ?? "?"} tok/s${drop !== undefined ? ` (${drop > 0 ? `${drop}% slower` : "no slow-down"})` : ""}`);
  }
  const pool = r.ram.poolMb !== undefined ? (he ? ` · המאגר: ${size(r.ram.poolMb)}` : ` · pool: ${size(r.ram.poolMb)}`) : "";
  out.push(he ? `זיכרון: ${size(r.ram.usedMb)} נלקחו בזמן המדידה${pool}` : `Memory: ${size(r.ram.usedMb)} taken during the run${pool}`);
  return out;
}
