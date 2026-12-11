import { makeModelId, type ModelInfo, type ModelLocation } from "@kesher/shared";
import type { Provider, ProviderCapabilities, ProviderConfig, ProviderFactory, ProviderVideoRequest, GeneratedFile } from "./provider.js";

/**
 * Vidu S3 variant. Each maps to a different checkpoint / LoRA stack on the
 * DiffSynth or vLLM-Omni server. The hosted API uses the same names.
 */
export type ViduS3Variant = "avatar-mini" | "avatar-pro" | "editing-mini" | "editing-pro";

/** Per-variant metadata shown in the UI and used by the scheduler. */
export interface ViduS3VariantMeta {
  /** Human label. */
  label: string;
  /** Minimum VRAM in GiB to load the variant without swapping. */
  minVramGiB: number;
  /** Whether this variant needs a commercial license (hosted API always does). */
  needsLicense: boolean;
}

export const VIDU_S3_VARIANTS: Record<ViduS3Variant, ViduS3VariantMeta> = {
  "avatar-mini": { label: "Avatar Mini", minVramGiB: 16, needsLicense: false },
  "avatar-pro": { label: "Avatar Pro", minVramGiB: 24, needsLicense: true },
  "editing-mini": { label: "Editing Mini", minVramGiB: 16, needsLicense: false },
  "editing-pro": { label: "Editing Pro", minVramGiB: 24, needsLicense: true },
};

/** Options stored inside {@link ProviderConfig.options} for vidu-s3 providers. */
export interface ViduS3Options {
  /** Which Vidu S3 variant this instance serves. Defaults to `avatar-mini`. */
  variant?: ViduS3Variant;
  /** GPU VRAM reported by the host, in GiB. Used only for warnings. */
  vramGiB?: number;
  /** License key for pro variants on a self-hosted server. Hosted API uses `apiKey` instead. */
  licenseKey?: string;
}

/** Warning emitted when a 24 GB RTX 3090-class card tries to load a pro variant. */
export const VIDU_S3_RTX3090_WARNING =
  "RTX 3090 (24 GB) detected: Vidu S3 pro variants may exceed VRAM during peak diffusion steps. Use avatar-mini/editing-mini or enable CPU offload.";

/**
 * Returns a warning string when the configured card is an RTX 3090-class
 * 24 GB GPU and the chosen variant needs the full 24 GiB. Empty otherwise.
 */
export function viduS3VramWarning(variant: ViduS3Variant, vramGiB: number | undefined): string {
  if (vramGiB == null) return "";
  const meta = VIDU_S3_VARIANTS[variant];
  if (!meta) return "";
  // Treat 23–25 GiB as "RTX 3090 class".
  const isRtx3090Class = vramGiB >= 23 && vramGiB <= 25;
  if (isRtx3090Class && meta.minVramGiB >= 24) return VIDU_S3_RTX3090_WARNING;
  return "";
}

/** Normalises the variant from raw options, falling back to avatar-mini. */
export function resolveViduVariant(options: Record<string, unknown> | undefined): ViduS3Variant {
  const raw = options?.variant;
  if (typeof raw === "string" && raw in VIDU_S3_VARIANTS) return raw as ViduS3Variant;
  return "avatar-mini";
}

/**
 * Optional provider for a Vidu S3 server (DiffSynth / vLLM-Omni on the LAN,
 * or the hosted Shengshu API). Video-only; chat and image requests are refused.
 *
 * When `baseUrl` is unset the provider still registers so the UI can show
 * the variant / license metadata, but {@link checkHealth} returns false and
 * {@link generateVideo} throws — callers should fall back to another video
 * provider.
 */
export class ViduS3Provider implements Provider {
  readonly id: string;
  readonly name: string;
  readonly location: ModelLocation;
  readonly capabilities: ProviderCapabilities = { video: true };
  readonly variant: ViduS3Variant;
  readonly vramGiB?: number;
  readonly hasEndpoint: boolean;
  /** Configured local/LAN base URL (DiffSynth / vLLM-Omni), or "" when unset. */
  readonly baseUrl: string;

  /**
   * Builds the schema-only provider from its saved config: variant, reported VRAM
   * and the optional local/LAN endpoint URL.
   * @param config - The provider instance settings from the user's config file.
   */
  constructor(config: ProviderConfig) {
    this.id = config.id;
    this.name = config.name ?? "Vidu S3";
    this.location = config.location ?? "local";
    this.variant = resolveViduVariant(config.options);
    const opts = (config.options ?? {}) as ViduS3Options;
    this.vramGiB = typeof opts.vramGiB === "number" ? opts.vramGiB : undefined;
    this.hasEndpoint = Boolean(config.baseUrl && config.baseUrl.trim().length > 0);
    this.baseUrl = config.baseUrl ?? "";
  }

  /**
   * Pings the configured endpoint's `/health`; without an endpoint URL it never
   * fetches and reports unhealthy.
   * @param signal - Optional cancellation for the health request.
   * @returns Whether the local/LAN server answered OK.
   */
  async checkHealth(signal?: AbortSignal): Promise<boolean> {
    if (!this.hasEndpoint) return false;
    try {
      const res = await fetch(`${this.endpoint()}/health`, { signal: signal ?? AbortSignal.timeout(2000) });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Lists the one model this instance exposes: its configured variant as a video model.
   * @returns The variant's model info for the registry.
   */
  async listModels(): Promise<ModelInfo[]> {
    const meta = VIDU_S3_VARIANTS[this.variant];
    const modelId = makeModelId(this.id, this.variant);
    return [
      {
        id: modelId,
        providerId: this.id,
        providerModelId: this.variant,
        name: `${this.name} · ${meta.label}`,
        category: "video",
        location: this.location,
      },
    ];
  }

  /**
   * Not wired yet: without an endpoint URL it falls back with a clear error naming the
   * provider; with one it reports that generation is not implemented.
   * @param _req - The video request (prompt, variant, model id).
   * @param _signal - Optional cancellation; unused until generation is wired.
   * @throws When no endpoint is configured, or always while still schema-only.
   */
  async generateVideo(_req: ProviderVideoRequest, _signal?: AbortSignal): Promise<GeneratedFile[]> {
    if (!this.hasEndpoint) {
      throw new Error(`vidu-s3 provider "${this.id}" has no baseUrl configured; use another video provider.`);
    }
    throw new Error("vidu-s3 generateVideo is not wired yet; schema-only provider.");
  }

  private endpoint(): string {
    // Local/LAN DiffSynth or vLLM-Omni base URL; empty means "not configured".
    return this.baseUrl.trim().replace(/\/+$/, "");
  }
}

export const viduS3Factory: ProviderFactory = {
  type: "vidu-s3",
  displayName: "Vidu S3",
  categories: ["video"],
  create: (config) => new ViduS3Provider(config),
};