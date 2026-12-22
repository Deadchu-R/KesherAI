/**
 * Read-only GPU / VRAM / driver-mode telemetry probe.
 *
 * Pure parsers and classifiers only: no driver state is ever changed.
 * The probe reads `nvidia-smi` output (and, on Windows, the driver
 * signature / test-signing state) and reports free VRAM headroom plus
 * whether the driver is WHQL-signed or test-signed, so the UI can show
 * a non-blocking warning instead of silently running out of memory.
 */

export interface GpuTelemetry {
  /** GPU name as reported by the driver, e.g. "NVIDIA GeForce RTX 5090". */
  name: string;
  /** Total VRAM in bytes, when the driver reports it. */
  vramTotalBytes?: number;
  /** Free VRAM in bytes, when the driver reports it. */
  vramFreeBytes?: number;
  /** Free VRAM as a fraction of total (0..1), when both are known. */
  headroom?: number;
  /** Driver version string, when reported. */
  driverVersion?: string;
  /** "whql" | "test-signed" | "unknown" — see classifyDriverMode. */
  driverMode: "whql" | "test-signed" | "unknown";
  /** True when the probe could not read any GPU data at all. */
  unavailable: boolean;
}

export interface GpuTelemetryWarning {
  /** Stable key for the banner, e.g. "low-headroom" or "test-signed". */
  kind: "low-headroom" | "test-signed" | "unavailable";
  /** Short, human-readable message (no secrets, no paths). */
  message: string;
  /** Severity for styling: "info" for test-signed, "warn" for low headroom. */
  severity: "info" | "warn";
}

/** Below this free-VRAM fraction the banner warns (default 10%). */
export const DEFAULT_LOW_HEADROOM_FRACTION = 0.1;

/**
 * Parse `nvidia-smi --query-gpu=name,memory.total,memory.free,driver_version
 * --format=csv,noheader,nounits` output (one line per GPU, comma-separated,
 * memory in MiB). Returns one entry per line; unparseable lines are skipped.
 * Pure: no process is spawned here.
 */
export function parseNvidiaSmiCsv(output: string): GpuTelemetry[] {
  const gpus: GpuTelemetry[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(",").map((p) => p.trim());
    if (parts.length < 1 || !parts[0]) continue;
    const name = parts[0];
    const toBytes = (v: string | undefined): number | undefined => {
      if (v === undefined || v === "" || v === "[N/A]") return undefined;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? Math.round(n * 1024 * 1024) : undefined;
    };
    const vramTotalBytes = toBytes(parts[1]);
    const vramFreeBytes = toBytes(parts[2]);
    const driverVersion = parts[3] && parts[3] !== "[N/A]" ? parts[3] : undefined;
    const headroom =
      vramTotalBytes && vramTotalBytes > 0 && vramFreeBytes !== undefined
        ? vramFreeBytes / vramTotalBytes
        : undefined;
    gpus.push({
      name,
      vramTotalBytes,
      vramFreeBytes,
      headroom,
      driverVersion,
      driverMode: "unknown",
      unavailable: false,
    });
  }
  return gpus;
}

/**
 * Classify a driver from its signature state. `testSigned` is true when
 * Windows test-signing mode is on (e.g. `bcdedit /enum` shows
 * `testsigning Yes`) or the driver is reported as test-signed; `whql`
 * when a WHQL-signed package is present. Anything else is "unknown".
 * Pure and side-effect free.
 */
export function classifyDriverMode(opts: {
  testSigned?: boolean;
  whqlSigned?: boolean;
}): GpuTelemetry["driverMode"] {
  if (opts.testSigned) return "test-signed";
  if (opts.whqlSigned) return "whql";
  return "unknown";
}

/**
 * Build the non-blocking warnings for a set of GPUs. Low headroom is
 * only reported when the free fraction is known and below the threshold;
 * a test-signed driver is informational (it does not block anything).
 * Pure: returns data only, never touches the UI or driver state.
 */
export function gpuTelemetryWarnings(
  gpus: GpuTelemetry[],
  opts: { lowHeadroomFraction?: number } = {},
): GpuTelemetryWarning[] {
  const threshold = opts.lowHeadroomFraction ?? DEFAULT_LOW_HEADROOM_FRACTION;
  const warnings: GpuTelemetryWarning[] = [];
  if (gpus.length === 0) {
    return [
      {
        kind: "unavailable",
        message: "No GPU telemetry available — VRAM headroom is unknown.",
        severity: "info",
      },
    ];
  }
  for (const gpu of gpus) {
    if (gpu.driverMode === "test-signed") {
      warnings.push({
        kind: "test-signed",
        message: `GPU driver is test-signed (${gpu.name}) — WHQL signing is off.`,
        severity: "info",
      });
    }
    if (
      gpu.headroom !== undefined &&
      gpu.vramTotalBytes !== undefined &&
      gpu.vramTotalBytes > 0 &&
      gpu.headroom < threshold
    ) {
      warnings.push({
        kind: "low-headroom",
        message: `Low VRAM headroom on ${gpu.name}: ${Math.round(gpu.headroom * 100)}% free.`,
        severity: "warn",
      });
    }
  }
  return warnings;
}

/**
 * Merge parsed `nvidia-smi` rows with driver-mode info (from the OS).
 * Pure: the caller supplies both halves; nothing is read or changed here.
 */
export function buildGpuTelemetry(
  parsed: GpuTelemetry[],
  driver: { testSigned?: boolean; whqlSigned?: boolean },
): GpuTelemetry[] {
  const mode = classifyDriverMode(driver);
  return parsed.map((gpu) => ({ ...gpu, driverMode: mode }));
}
