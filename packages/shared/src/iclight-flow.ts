/**
 * IC-Light relight flow builder: turns a relight request (texture file name, light direction, prompt, seed, steps,
 * size) into a ComfyUI API-format workflow graph (an object of numbered nodes) and the list of model files it needs.
 * Pure functions, no dependencies, nothing is run or downloaded here; a later tool checks the model names first.
 */

/** A link to an output of another node: `[nodeId, outputIndex]`. */
export type ComfyLink = [string, number];

/** One node of a ComfyUI API-format graph. */
export interface ComfyNode {
  /** The ComfyUI node class. */
  class_type: string;
  /** Literal values and links to other nodes. */
  inputs: Record<string, string | number | boolean | ComfyLink>;
}

/** A ComfyUI API-format workflow: node id (a number as text) to node. */
export type ComfyGraph = Record<string, ComfyNode>;

/** Where the light comes from: a side of the picture, or the name of a background image that carries the lighting. */
export type LightDirection = "left" | "right" | "top" | "bottom" | { background: string };

/** A relight request. */
export interface IcLightRequest {
  /** File name of the source texture in the ComfyUI input folder. */
  texture: string;
  /** Where the light comes from. */
  direction: LightDirection;
  /** What the lit picture should look like. */
  prompt: string;
  /** Sampler seed (non-negative integer). */
  seed: number;
  /** Sampler steps (positive integer). */
  steps: number;
  /** Output width in pixels (positive multiple of 8). */
  width: number;
  /** Output height in pixels (positive multiple of 8). */
  height: number;
}

/** The built flow. */
export interface IcLightFlow {
  /** The workflow graph. */
  graph: ComfyGraph;
  /** Model file names the graph needs (names only, sorted, stable). */
  models: string[];
  /** Id of the node that saves the result. */
  outputNode: string;
}

/** Base checkpoint (Stable Diffusion 1.5 family) IC-Light is built on. */
export const ICLIGHT_CHECKPOINT = "realisticVisionV51_v51VAE.safetensors";
/** The IC-Light model that lights a foreground from text only (fc). */
export const ICLIGHT_UNET = "iclight_sd15_fc.safetensors";

/** Light directions that use the generated light-source node. */
export const SIDE_DIRECTIONS = ["left", "right", "top", "bottom"] as const;

const LIGHT_POSITION: Record<(typeof SIDE_DIRECTIONS)[number], string> = {
  left: "Left Light",
  right: "Right Light",
  top: "Top Light",
  bottom: "Bottom Light",
};

const NEGATIVE_PROMPT = "bad quality, blurry, deformed, text, watermark";

function fail(message: string): never {
  throw new Error(`IC-Light flow: ${message}`);
}

function checkSize(name: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) fail(`${name} must be a positive whole number, got ${String(value)}`);
  if (value % 8 !== 0) fail(`${name} must be a multiple of 8, got ${value}`);
}

/** Checks a request; throws an Error with a clear message on the first problem. */
export function validateIcLightRequest(req: IcLightRequest): void {
  if (typeof req.texture !== "string" || req.texture.trim() === "") fail("texture file name is empty");
  const d = req.direction as unknown;
  if (typeof d === "string") {
    if (!(SIDE_DIRECTIONS as readonly string[]).includes(d)) {
      fail(`unknown light direction "${d}" (use ${SIDE_DIRECTIONS.join(", ")} or { background })`);
    }
  } else if (d && typeof d === "object" && "background" in d) {
    const bg = (d as { background: unknown }).background;
    if (typeof bg !== "string" || bg.trim() === "") fail("background image name is empty");
  } else {
    fail("unknown light direction");
  }
  if (typeof req.prompt !== "string" || req.prompt.trim() === "") fail("prompt is empty");
  if (!Number.isInteger(req.seed) || req.seed < 0) fail(`seed must be a non-negative whole number, got ${String(req.seed)}`);
  if (!Number.isInteger(req.steps) || req.steps <= 0) fail(`steps must be a positive whole number, got ${String(req.steps)}`);
  checkSize("width", req.width);
  checkSize("height", req.height);
}

/**
 * Builds the relight workflow.
 *
 * @param req - The relight request.
 * @returns The graph, the model files it needs and the id of its save node.
 * @throws Error when the request is invalid (unknown direction, size not a multiple of 8, empty texture name, ...).
 */
export function buildIcLightFlow(req: IcLightRequest): IcLightFlow {
  validateIcLightRequest(req);
  const g: ComfyGraph = {
    "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: ICLIGHT_CHECKPOINT } },
    "2": { class_type: "LoadAndApplyICLightUNet", inputs: { model: ["1", 0], model_path: ICLIGHT_UNET } },
    "3": { class_type: "CLIPTextEncode", inputs: { text: req.prompt, clip: ["1", 1] } },
    "4": { class_type: "CLIPTextEncode", inputs: { text: NEGATIVE_PROMPT, clip: ["1", 1] } },
    "5": { class_type: "LoadImage", inputs: { image: req.texture } },
    "6": {
      class_type: "ImageScale",
      inputs: { image: ["5", 0], upscale_method: "bilinear", width: req.width, height: req.height, crop: "center" },
    },
    "7": { class_type: "VAEEncode", inputs: { pixels: ["6", 0], vae: ["1", 2] } },
  };
  let lightImage: ComfyLink;
  if (typeof req.direction === "string") {
    g["8"] = {
      class_type: "LightSource",
      inputs: {
        light_position: LIGHT_POSITION[req.direction],
        multiplier: 1,
        start_color: "#FFFFFF",
        end_color: "#000000",
        width: req.width,
        height: req.height,
      },
    };
    lightImage = ["8", 0];
  } else {
    g["8"] = { class_type: "LoadImage", inputs: { image: req.direction.background } };
    g["9"] = {
      class_type: "ImageScale",
      inputs: { image: ["8", 0], upscale_method: "bilinear", width: req.width, height: req.height, crop: "center" },
    };
    lightImage = ["9", 0];
  }
  g["10"] = { class_type: "VAEEncode", inputs: { pixels: lightImage, vae: ["1", 2] } };
  g["11"] = {
    class_type: "ICLightConditioning",
    inputs: {
      positive: ["3", 0],
      negative: ["4", 0],
      vae: ["1", 2],
      foreground: ["7", 0],
      opt_background: ["10", 0],
      multiplier: 0.182215,
    },
  };
  g["12"] = {
    class_type: "KSampler",
    inputs: {
      model: ["2", 0],
      positive: ["11", 0],
      negative: ["11", 1],
      latent_image: ["11", 2],
      seed: req.seed,
      steps: req.steps,
      cfg: 2,
      sampler_name: "dpmpp_2m",
      scheduler: "karras",
      denoise: 1,
    },
  };
  g["13"] = { class_type: "VAEDecode", inputs: { samples: ["12", 0], vae: ["1", 2] } };
  g["14"] = { class_type: "SaveImage", inputs: { images: ["13", 0], filename_prefix: "iclight" } };
  return { graph: g, models: [ICLIGHT_CHECKPOINT, ICLIGHT_UNET].sort(), outputNode: "14" };
}
