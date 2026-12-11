/**
 * Vidu S3 optional video models (Avatar and Editing): definitions, preflight warnings for disk and VRAM,
 * license/terms notice, and multi-GPU / remote-node target support. Opt-in/disabled by default.
 */

/** A Vidu S3 variant's resource needs and terms. */
export interface ViduS3Variant {
  id: string;
  name: string;
  /** Disk space needed for weights and caches (GB, approximate). */
  diskGb: number;
  /** Graphics memory needed at runtime (MB). */
  vramMb: number;
  /** License or terms the user must accept before launch. */
  license: string;
  /** Whether this variant supports multi-GPU and remote-node targets. */
  multiGpu: boolean;
}

/** Vidu S3 variants KesherAI knows about. */
export const VIDU_S3_VARIANTS: readonly ViduS3Variant[] = [
  {
    id: "vidu-s3-avatar",
    name: "Vidu S3 Avatar",
    diskGb: 70,
    vramMb: 24_000,
    license: "Vidu S3 Avatar is provided under the Vidu Open Model License; review the terms before enabling.",
    multiGpu: true,
  },
  {
    id: "vidu-s3-editing",
    name: "Vidu S3 Editing",
    diskGb: 150,
    vramMb: 32_000,
    license: "Vidu S3 Editing is provided under the Vidu Open Model License; review the terms before enabling.",
    multiGpu: true,
  },
];

/** Default state for Vidu S3 variants: opt-in/disabled until the user enables one. */
export const VIDU_S3_DEFAULT_ENABLED = false;

/** Preflight warning thresholds for Vidu S3 launches. */
export const VIDU_S3_PREFLIGHT = {
  /** Minimum free disk (GB) below which a warning is surfaced. */
  minDiskGb: 70,
  /** Maximum recommended disk (GB); above this the warning notes the upper bound. */
  maxDiskGb: 150,
  /** Minimum free VRAM (MB) below which a warning is surfaced. */
  minVramMb: 24_000,
} as const;

/** A preflight warning for a Vidu S3 variant. */
export interface ViduS3Warning {
  kind: "disk" | "vram" | "license";
  message: string;
}

/**
 * Checks a Vidu S3 variant against the current resources and returns any warnings that should be shown before launch.
 *
 * @param variant - The variant to check.
 * @param freeDiskGb - Free disk space in GB, or undefined when unknown.
 * @param freeVramMb - Free graphics memory in MB, or undefined when unknown.
 * @param licenseAccepted - Whether the user has accepted the variant's license/terms.
 * @returns Warnings to surface; empty when none apply.
 */
export function viduS3PreflightWarnings(
  variant: ViduS3Variant,
  freeDiskGb: number | undefined,
  freeVramMb: number | undefined,
  licenseAccepted: boolean,
): ViduS3Warning[] {
  const out: ViduS3Warning[] = [];
  if (!licenseAccepted) {
    out.push({ kind: "license", message: variant.license });
  }
  if (freeDiskGb !== undefined && freeDiskGb < variant.diskGb) {
    out.push({
      kind: "disk",
      message: `Vidu S3 needs about ${variant.diskGb} GB free; only ${freeDiskGb.toFixed(1)} GB is available.`,
    });
  } else if (freeDiskGb !== undefined && variant.diskGb >= VIDU_S3_PREFLIGHT.minDiskGb && variant.diskGb <= VIDU_S3_PREFLIGHT.maxDiskGb) {
    out.push({
      kind: "disk",
      message: `Vidu S3 will use about ${variant.diskGb} GB of disk space (range ${VIDU_S3_PREFLIGHT.minDiskGb}–${VIDU_S3_PREFLIGHT.maxDiskGb} GB).`,
    });
  }
  if (freeVramMb !== undefined && freeVramMb < variant.vramMb) {
    out.push({
      kind: "vram",
      message: `Vidu S3 needs about ${(variant.vramMb / 1024).toFixed(1)} GB of graphics memory; only ${(freeVramMb / 1024).toFixed(1)} GB is free.`,
    });
  }
  return out;
}

/**
 * Finds a Vidu S3 variant by id.
 *
 * @param id - The variant id.
 * @returns The variant, or undefined when not found.
 */
export function findViduS3Variant(id: string): ViduS3Variant | undefined {
  return VIDU_S3_VARIANTS.find((v) => v.id === id);
}