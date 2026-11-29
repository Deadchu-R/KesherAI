/**
 * Processor temperature limits from the processor's own spec (Tjmax, the maker's highest operating temperature).
 * These limits only steer KesherAI's own background work (models, tasks), so they sit well under Tjmax.
 *
 * Sources: AMD product pages (amd.com, "Max. Operating Temperature": Ryzen 5000 90 °C, Ryzen 7000 X3D 89 °C, other Ryzen
 * 7000 and all Ryzen 9000 95 °C) and Intel ARK (TJUNCTION 100 °C for Core 12th-14th gen and Core Ultra desktop). Zen 5
 * boosts toward Tjmax, so 85-90 °C sustained under full load is normal there; that is why the stop point is 11 °C under it (Roee 29.11: never past 84 °C on his 9950X3D), which also leaves headroom for the user's own work.
 */

/** The limits the guard uses (°C). */
export interface CpuTempLimits {
  /** The maker's highest operating temperature; absent when the processor is not in the table. */
  tjmax?: number;
  /** New local work slows down (the CPU models use half their threads) from here. */
  slowAt: number;
  /** New local work waits from here. */
  stopAt: number;
  /** …and goes on once under this. */
  resumeAt: number;
  /** `table`: from the processor's spec; `default`: unknown processor or a laptop. */
  source: "table" | "default";
}

/** For an unknown processor, and for laptops (their Tjmax often differs): conservative values (slow 80, stop 85, resume 75). */
const FALLBACK: CpuTempLimits = { slowAt: 80, stopAt: 84, resumeAt: 75, source: "default" };

/** Laptop (mobile) model names: "Ryzen AI", Ryzen 4-digit numbers ending U/H/HS/HX/HX3D/C, Intel numbers ending U/H/HX/HK/HS/P/V/Y/G#. */
const MOBILE = /Ryzen\s+AI\b|Ryzen\s+[3579]\s+\d{4}(?:U|H|HS|HX|HX3D|C)\b|(?:i[3579]-\d{4,5}|Ultra\s+[3579]\s+\d{3})(?:U|H|HX|HK|HS|P|V|Y|G\d)\b/i;

/**
 * Tjmax of a desktop processor, by its name; undefined when unknown.
 *
 * @param name - The model string, e.g. "AMD Ryzen 9 9950X3D 16-Core Processor".
 */
function tjmaxOf(name: string): number | undefined {
  const ryzen = /Ryzen\s+[3579]\s+(\d)\d{3}(X3D)?/i.exec(name);
  if (ryzen) {
    const series = Number(ryzen[1]);
    if (series === 5) return 90; // Ryzen 5000
    if (series === 7) return ryzen[2] ? 89 : 95; // Ryzen 7000: the X3D chips are 89 °C
    if (series === 9) return 95; // Ryzen 9000 (X3D too)
    return undefined;
  }
  // Intel Core 12th-14th gen: i9-14900K, i7-12700; five digits, the first two are the generation.
  const core = /\bi[3579]-(\d{2})\d{3}/i.exec(name);
  if (core && Number(core[1]) >= 12 && Number(core[1]) <= 14) return 100;
  if (/Core(?:\(TM\))?\s+Ultra\s+[3579]\s+\d{3}/i.test(name)) return 100;
  return undefined;
}

/**
 * The temperature limits for a processor: from the table when it is a known desktop model (stop 11 °C under Tjmax,
 * slow 15 under, resume 20 under), else the safe default (slow 80, stop 84, resume 75).
 *
 * @param cpuName - `os.cpus()[0].model`.
 */
export function cpuTempLimits(cpuName: string): CpuTempLimits {
  const name = cpuName ?? "";
  if (MOBILE.test(name)) return FALLBACK;
  const tjmax = tjmaxOf(name);
  if (tjmax === undefined) return FALLBACK;
  return { tjmax, slowAt: tjmax - 15, stopAt: tjmax - 11, resumeAt: tjmax - 20, source: "table" };
}
