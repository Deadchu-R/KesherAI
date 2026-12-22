import { execFile } from "node:child_process";

/** One graphics card as read from the driver (read-only). */
export interface GpuReading {
  name: string;
  /** Memory in use and in total, in MiB. */
  usedMiB: number;
  totalMiB: number;
  driverVersion?: string;
  /** Windows driver model: "WDDM" or "TCC"; absent elsewhere. */
  driverModel?: string;
}

/** How the installed display driver is signed (Windows only; absent when unknown). */
export interface DriverSigning {
  signed?: boolean;
  /** `true` when the signer is the Microsoft hardware publisher (a WHQL driver). */
  whql?: boolean;
  /** `true` when Windows is in test-signing mode. */
  testSigning?: boolean;
}

/** A warning for the banner; it never blocks anything. */
export interface GpuWarning {
  kind: "low-vram" | "not-whql" | "test-signed";
  message: string;
}

/** What GET /api/gpu-health answers. */
export interface GpuHealth {
  gpus: Array<GpuReading & { freeMiB: number; freePercent: number }>;
  signing: DriverSigning;
  warnings: GpuWarning[];
}

/** Free memory (percent) under which the banner warns. */
export const LOW_VRAM_PERCENT = 10;

/**
 * Parses `nvidia-smi --query-gpu=name,memory.used,memory.total,driver_version,driver_model.current --format=csv,noheader,nounits`.
 *
 * @param out - The command's output, one card per line.
 * @returns The cards; lines that do not parse are skipped.
 */
export function parseNvidiaSmi(out: string): GpuReading[] {
  const cards: GpuReading[] = [];
  for (const line of out.split(/\r?\n/)) {
    const p = line.split(",").map((x) => x.trim());
    if (p.length < 3) continue;
    const used = Number(p[1]);
    const total = Number(p[2]);
    if (!p[0] || !Number.isFinite(used) || !Number.isFinite(total) || total <= 0) continue;
    const model = p[4] && /^[A-Za-z]+$/.test(p[4]) ? p[4] : undefined;
    cards.push({ name: p[0], usedMiB: used, totalMiB: total, ...(p[3] ? { driverVersion: p[3] } : {}), ...(model ? { driverModel: model } : {}) });
  }
  return cards;
}

/**
 * Turns readings into the health view and its warnings (pure; no driver call).
 *
 * @param cards - From {@link parseNvidiaSmi}.
 * @param signing - From the signing check.
 * @returns The view with warnings for low headroom and for non-WHQL or test-signed drivers.
 */
export function assessGpu(cards: GpuReading[], signing: DriverSigning = {}): GpuHealth {
  const gpus = cards.map((c) => {
    const freeMiB = Math.max(0, c.totalMiB - c.usedMiB);
    return { ...c, freeMiB, freePercent: Math.round((freeMiB / c.totalMiB) * 100) };
  });
  const warnings: GpuWarning[] = [];
  for (const g of gpus) {
    if (g.freePercent < LOW_VRAM_PERCENT) warnings.push({ kind: "low-vram", message: `${g.name}: only ${g.freeMiB} MiB of graphics memory is free (${g.freePercent}%).` });
  }
  if (signing.testSigning === true) warnings.push({ kind: "test-signed", message: "Windows is in test-signing mode: drivers may be unsigned test drivers." });
  else if (signing.signed === false || signing.whql === false) warnings.push({ kind: "not-whql", message: "The graphics driver is not a Microsoft-certified (WHQL) driver." });
  return { gpus, signing, warnings };
}

const run = (cmd: string, args: string[]): Promise<string> =>
  new Promise((resolve) => execFile(cmd, args, { timeout: 5000, windowsHide: true }, (err, stdout) => resolve(err ? "" : String(stdout))));

/**
 * Reads the cards and the driver's signing. Only reads: nothing here changes a driver or a setting.
 *
 * @returns {@link assessGpu} of what could be read (empty without a supported card).
 */
export async function readGpuHealth(): Promise<GpuHealth> {
  const smi = await run("nvidia-smi", ["--query-gpu=name,memory.used,memory.total,driver_version,driver_model.current", "--format=csv,noheader,nounits"]);
  const signing: DriverSigning = {};
  if (process.platform === "win32") {
    const ps = await run("powershell.exe", [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_PnPSignedDriver -Filter \"DeviceClass='DISPLAY'\" | Select-Object -First 1 IsSigned,Signer | ConvertTo-Json -Compress",
    ]);
    try {
      const j = JSON.parse(ps) as { IsSigned?: boolean; Signer?: string };
      if (typeof j.IsSigned === "boolean") signing.signed = j.IsSigned;
      if (typeof j.Signer === "string" && j.Signer) signing.whql = /Microsoft Windows Hardware Compatibility/i.test(j.Signer);
    } catch {
      /* unknown: no warning */
    }
    // Needs administrator rights; without them it answers nothing and the flag stays unknown.
    const bcd = await run("bcdedit", ["/enum", "{current}"]);
    if (bcd) signing.testSigning = /testsigning\s+yes/i.test(bcd);
  }
  return assessGpu(parseNvidiaSmi(smi), signing);
}
