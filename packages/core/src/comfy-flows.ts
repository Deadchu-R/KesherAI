import { existsSync } from "node:fs";
import { join } from "node:path";
import { listHubFiles, type DownloadManager } from "@kesher/downloads";

/**
 * Ready-made ComfyUI flows the Nodes page loads with one tap: music with
 * ACE-Step and 3D objects with Hunyuan3D 2 — both built into ComfyUI, no
 * custom nodes. Each flow lists the model files it needs; they download
 * into KesherAI's models folder, which ComfyUI reads too (`music/`, `3d/`).
 *
 * The flows follow ComfyUI's own examples (github.com/Comfy-Org/example_workflows),
 * in ComfyUI's API format. A checkpoint name is filled in when the flow
 * loads, from what ComfyUI lists, because ComfyUI writes sub-folders with
 * the computer's own separator ("music\\…" on Windows).
 */

/** A model file a flow needs. */
export interface FlowFile {
  label: string;
  /** Hugging Face repo and file (size and checksum come from the Hub). */
  repo: string;
  path: string;
  /** Path inside the models folder, with "/". */
  rel: string;
  /** Approximate size, GB. */
  gb: number;
}

/** A node in ComfyUI's API format. */
export interface ApiNode {
  class_type: string;
  inputs: Record<string, unknown>;
  _meta?: { title: string };
}

/** One ready-made flow. */
export interface ReadyFlow {
  id: string;
  icon: string;
  title: { en: string; he: string };
  description: { en: string; he: string };
  /** The model's licence, shown before downloading. */
  license: { name: string; url: string };
  files: FlowFile[];
  /** Node ids whose `ckpt_name` is set to the file with this name. */
  checkpoints: Record<string, string>;
  /** Other loaders' inputs (a diffusion model, text encoders, a VAE): set to the name ComfyUI lists in that folder. */
  names?: Array<{ node: string; input: string; folder: "diffusion_models" | "text_encoders" | "vae" | "clip_vision" | "background_removal"; file: string }>;
  flow: Record<string, ApiNode>;
}

const seed = () => Math.floor(Math.random() * 2 ** 48);

/** The flows. */
export function readyFlows(): ReadyFlow[] {
  return [
    {
      // ACE-Step 1.5 (January 2026), as in ComfyUI's own template (audio_ace_step_1_5_checkpoint): the turbo model in
      // one file, 8 steps; 10 seconds to 10 minutes; lyrics in 50+ languages in their own letters, Hebrew among them.
      id: "music-ace-step-15",
      icon: "🎵",
      title: { en: "Music from words (ACE-Step 1.5)", he: "מוזיקה ממילים (ACE-Step 1.5)" },
      description: {
        en: "Write the style and the lyrics, in any of 50+ languages (Hebrew too); ACE-Step 1.5 makes a song of up to 10 minutes, in seconds to a minute on a gaming graphics card.",
        he: "כותבים סגנון ומילים, באחת מ-50+ שפות (גם בעברית), ו-ACE-Step 1.5 יוצר שיר של עד 10 דקות, תוך שניות עד דקה בכרטיס גרפי של גיימינג.",
      },
      license: { name: "MIT", url: "https://github.com/ace-step/ACE-Step-1.5/blob/main/LICENSE" },
      files: [
        {
          label: "ACE-Step 1.5 turbo (all in one)",
          repo: "Comfy-Org/ace_step_1.5_ComfyUI_files",
          path: "checkpoints/ace_step_1.5_turbo_aio.safetensors",
          rel: "music/ace_step_1.5_turbo_aio.safetensors",
          gb: 10,
        },
      ],
      checkpoints: { "1": "ace_step_1.5_turbo_aio.safetensors" },
      flow: {
        "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "ace_step_1.5_turbo_aio.safetensors" }, _meta: { title: "ACE-Step 1.5" } },
        "2": {
          class_type: "TextEncodeAceStepAudio1.5",
          inputs: {
            clip: ["1", 1],
            tags: "pop, upbeat, female vocals, piano, guitar, drums, catchy, bright",
            lyrics: "[Verse]\nMorning light on the window\nCoffee warm in my hands\nEvery road that I follow\nLeads me back where I stand\n\n[Chorus]\nSing it loud, sing it free\nThis is where I want to be\n",
            seed: seed(),
            bpm: 120,
            duration: 60,
            timesignature: "4",
            language: "en",
            keyscale: "C major",
            generate_audio_codes: true,
            cfg_scale: 2,
            temperature: 0.85,
            top_p: 0.9,
            top_k: 0,
            min_p: 0,
          },
          _meta: { title: "Style and lyrics" },
        },
        "3": { class_type: "ConditioningZeroOut", inputs: { conditioning: ["2", 0] } },
        "4": { class_type: "EmptyAceStep1.5LatentAudio", inputs: { seconds: 60, batch_size: 1 }, _meta: { title: "Length (seconds)" } },
        "5": { class_type: "ModelSamplingAuraFlow", inputs: { model: ["1", 0], shift: 3 } },
        "8": { class_type: "KSampler", inputs: { model: ["5", 0], positive: ["2", 0], negative: ["3", 0], latent_image: ["4", 0], seed: seed(), steps: 8, cfg: 1, sampler_name: "euler", scheduler: "simple", denoise: 1 } },
        "9": { class_type: "VAEDecodeAudio", inputs: { samples: ["8", 0], vae: ["1", 2] } },
        "10": { class_type: "SaveAudioMP3", inputs: { audio: ["9", 0], filename_prefix: "audio/KesherAI", quality: "V0" } },
      },
    },
    {
      // ACE-Step 1.5 XL with the 4B planner, as in ComfyUI's template audio_ace_step1_5_xl_turbo: a bigger music model
      // and a bigger language model that plans the song before it is sung; better in languages it saw less, slower.
      id: "music-ace-step-15-xl",
      icon: "🎼",
      title: { en: "Music from words, higher quality (ACE-Step 1.5 XL)", he: "מוזיקה ממילים, איכות גבוהה (ACE-Step 1.5 XL)" },
      description: {
        en: "The bigger ACE-Step 1.5: an XL music model and a 4B planner. Better songs, especially in languages like Hebrew; slower, and a bigger download.",
        he: "ACE-Step 1.5 הגדול: מודל מוזיקה XL ומתכנן 4B. שירים טובים יותר, במיוחד בשפות כמו עברית; איטי יותר, והורדה גדולה יותר.",
      },
      license: { name: "MIT", url: "https://github.com/ace-step/ACE-Step-1.5/blob/main/LICENSE" },
      files: [
        { label: "ACE-Step 1.5 XL turbo", repo: "Comfy-Org/ace_step_1.5_ComfyUI_files", path: "split_files/diffusion_models/acestep_v1.5_xl_turbo_bf16.safetensors", rel: "video/music/acestep_v1.5_xl_turbo_bf16.safetensors", gb: 10 },
        { label: "ACE-Step 1.5 planner (Qwen 4B)", repo: "Comfy-Org/ace_step_1.5_ComfyUI_files", path: "split_files/text_encoders/qwen_4b_ace15.safetensors", rel: "text_encoders/qwen_4b_ace15.safetensors", gb: 8 },
        { label: "ACE-Step 1.5 text encoder (Qwen 0.6B)", repo: "Comfy-Org/ace_step_1.5_ComfyUI_files", path: "split_files/text_encoders/qwen_0.6b_ace15.safetensors", rel: "text_encoders/qwen_0.6b_ace15.safetensors", gb: 1.2 },
        { label: "ACE-Step 1.5 VAE", repo: "Comfy-Org/ace_step_1.5_ComfyUI_files", path: "split_files/vae/ace_1.5_vae.safetensors", rel: "vae/ace_1.5_vae.safetensors", gb: 0.3 },
      ],
      checkpoints: {},
      names: [
        { node: "1", input: "unet_name", folder: "diffusion_models", file: "acestep_v1.5_xl_turbo_bf16.safetensors" },
        { node: "11", input: "clip_name1", folder: "text_encoders", file: "qwen_0.6b_ace15.safetensors" },
        { node: "11", input: "clip_name2", folder: "text_encoders", file: "qwen_4b_ace15.safetensors" },
        { node: "12", input: "vae_name", folder: "vae", file: "ace_1.5_vae.safetensors" },
      ],
      flow: {
        "1": { class_type: "UNETLoader", inputs: { unet_name: "acestep_v1.5_xl_turbo_bf16.safetensors", weight_dtype: "default" }, _meta: { title: "ACE-Step 1.5 XL" } },
        "11": { class_type: "DualCLIPLoader", inputs: { clip_name1: "qwen_0.6b_ace15.safetensors", clip_name2: "qwen_4b_ace15.safetensors", type: "ace", device: "default" }, _meta: { title: "Text encoder and planner" } },
        "12": { class_type: "VAELoader", inputs: { vae_name: "ace_1.5_vae.safetensors" } },
        "2": {
          class_type: "TextEncodeAceStepAudio1.5",
          inputs: {
            clip: ["11", 0],
            tags: "pop, upbeat, female vocals, piano, guitar, drums, catchy, bright",
            lyrics: "[Verse]\nMorning light on the window\nCoffee warm in my hands\n\n[Chorus]\nSing it loud, sing it free\nThis is where I want to be\n",
            seed: seed(),
            bpm: 120,
            duration: 60,
            timesignature: "4",
            language: "en",
            keyscale: "C major",
            generate_audio_codes: true,
            cfg_scale: 2,
            temperature: 0.85,
            top_p: 0.9,
            top_k: 0,
            min_p: 0,
          },
          _meta: { title: "Style and lyrics" },
        },
        "3": { class_type: "ConditioningZeroOut", inputs: { conditioning: ["2", 0] } },
        "4": { class_type: "EmptyAceStep1.5LatentAudio", inputs: { seconds: 60, batch_size: 1 }, _meta: { title: "Length (seconds)" } },
        "5": { class_type: "ModelSamplingAuraFlow", inputs: { model: ["1", 0], shift: 3 } },
        "8": { class_type: "KSampler", inputs: { model: ["5", 0], positive: ["2", 0], negative: ["3", 0], latent_image: ["4", 0], seed: seed(), steps: 8, cfg: 1, sampler_name: "euler", scheduler: "simple", denoise: 1 } },
        "9": { class_type: "VAEDecodeAudio", inputs: { samples: ["8", 0], vae: ["12", 0] } },
        "10": { class_type: "SaveAudioMP3", inputs: { audio: ["9", 0], filename_prefix: "audio/KesherAI", quality: "V0" } },
      },
    },
    {
      id: "music-ace-step",
      icon: "🎵",
      title: { en: "Music from words (ACE-Step v1, older)", he: "מוזיקה ממילים (ACE-Step v1, הישן)" },
      description: {
        en: "The first ACE-Step (2025): a song up to 4 minutes, lyrics in English letters. ACE-Step 1.5 above is better and faster; this stays for those who already downloaded it.",
        he: "ACE-Step הראשון (2025): שיר של עד 4 דקות, מילים באותיות אנגליות. ACE-Step 1.5 שלמעלה טוב ומהיר יותר; זה נשאר למי שכבר הוריד אותו.",
      },
      license: { name: "Apache-2.0", url: "https://github.com/ace-step/ACE-Step/blob/main/LICENSE" },
      files: [
        {
          label: "ACE-Step v1 3.5B",
          repo: "Comfy-Org/ACE-Step_ComfyUI_repackaged",
          path: "all_in_one/ace_step_v1_3.5b.safetensors",
          rel: "music/ace_step_v1_3.5b.safetensors",
          gb: 7.7,
        },
      ],
      checkpoints: { "1": "ace_step_v1_3.5b.safetensors" },
      flow: {
        "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "ace_step_v1_3.5b.safetensors" }, _meta: { title: "ACE-Step" } },
        "2": {
          class_type: "TextEncodeAceStepAudio",
          inputs: {
            clip: ["1", 1],
            tags: "pop, upbeat, female vocals, piano, guitar, drums, catchy, bright",
            lyrics: "[verse]\nMorning light on the window\nCoffee warm in my hands\nEvery road that I follow\nLeads me back where I stand\n\n[chorus]\nSing it loud, sing it free\nThis is where I want to be\n",
            lyrics_strength: 0.99,
          },
          _meta: { title: "Style and lyrics" },
        },
        "3": { class_type: "ConditioningZeroOut", inputs: { conditioning: ["2", 0] } },
        "4": { class_type: "EmptyAceStepLatentAudio", inputs: { seconds: 60, batch_size: 1 }, _meta: { title: "Length (seconds)" } },
        "5": { class_type: "ModelSamplingSD3", inputs: { model: ["1", 0], shift: 5 } },
        "6": { class_type: "LatentOperationTonemapReinhard", inputs: { multiplier: 1 }, _meta: { title: "Vocals (higher = louder)" } },
        "7": { class_type: "LatentApplyOperationCFG", inputs: { model: ["5", 0], operation: ["6", 0] } },
        "8": { class_type: "KSampler", inputs: { model: ["7", 0], positive: ["2", 0], negative: ["3", 0], latent_image: ["4", 0], seed: seed(), steps: 50, cfg: 5, sampler_name: "euler", scheduler: "simple", denoise: 1 } },
        "9": { class_type: "VAEDecodeAudio", inputs: { samples: ["8", 0], vae: ["1", 2] } },
        "10": { class_type: "SaveAudioMP3", inputs: { audio: ["9", 0], filename_prefix: "audio/KesherAI", quality: "V0" } },
      },
    },
    {
      // Stable Audio 3.0 Small-SFX (Stability AI, May 2026), as ComfyUI's Stable Audio 3.0 templates load it (ComfyUI
      // 0.22+): the distilled model, 8 steps, cfg 1, lcm; a 459M model for sound effects and short ambiance, up to two
      // minutes, light enough for a processor without a graphics card. Premiere's "generate sound effects" in a range.
      id: "sfx-stable-audio-3-small",
      icon: "🔊",
      title: { en: "Sound effects from words (Stable Audio 3 Small-SFX)", he: "אפקטים קוליים ממילים (Stable Audio 3 Small-SFX)" },
      description: {
        en: "Describe a sound (rain on a tin roof, a door creaking open, footsteps on gravel); a small model made for sound effects and ambiance makes it, up to two minutes. Runs even without a graphics card. Needs ComfyUI 0.22 or newer.",
        he: "מתארים צליל (גשם על גג פח, דלת חורקת, צעדים על חצץ) ומודל קטן שנבנה לאפקטים ולאווירה יוצר אותו, עד שתי דקות. רץ גם בלי כרטיס גרפי. צריך ComfyUI 0.22 ומעלה.",
      },
      license: { name: "Stability AI Community License (free under $1M a year in revenue)", url: "https://stability.ai/license" },
      files: [
        { label: "Stable Audio 3 Small-SFX", repo: "Comfy-Org/stable-audio-3", path: "checkpoints/stable_audio_3_small_sfx.safetensors", rel: "music/stable_audio_3_small_sfx.safetensors", gb: 2.3 },
        { label: "Stable Audio 3 text encoder (T5Gemma)", repo: "Comfy-Org/stable-audio-3", path: "text_encoders/t5gemma_b_b_ul2.safetensors", rel: "text_encoders/t5gemma_b_b_ul2.safetensors", gb: 1.2 },
      ],
      checkpoints: { "1": "stable_audio_3_small_sfx.safetensors" },
      names: [{ node: "2", input: "clip_name", folder: "text_encoders", file: "t5gemma_b_b_ul2.safetensors" }],
      flow: {
        "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "stable_audio_3_small_sfx.safetensors" }, _meta: { title: "Stable Audio 3 Small-SFX" } },
        "2": { class_type: "CLIPLoader", inputs: { clip_name: "t5gemma_b_b_ul2.safetensors", type: "stable_audio", device: "default" }, _meta: { title: "Text encoder" } },
        "3": { class_type: "CLIPTextEncode", inputs: { clip: ["2", 0], text: "heavy rain on a tin roof, distant thunder" }, _meta: { title: "The sound" } },
        "4": { class_type: "CLIPTextEncode", inputs: { clip: ["2", 0], text: "" } },
        "5": { class_type: "EmptyLatentAudio", inputs: { seconds: 10, batch_size: 1 }, _meta: { title: "Length (seconds)" } },
        "6": { class_type: "KSampler", inputs: { model: ["1", 0], positive: ["3", 0], negative: ["4", 0], latent_image: ["5", 0], seed: seed(), steps: 8, cfg: 1, sampler_name: "lcm", scheduler: "simple", denoise: 1 } },
        "7": { class_type: "VAEDecodeAudio", inputs: { samples: ["6", 0], vae: ["1", 2] } },
        "8": { class_type: "SaveAudioMP3", inputs: { audio: ["7", 0], filename_prefix: "audio/KesherAI-sfx", quality: "V0" } },
      },
    },
    {
      id: "3d-hunyuan3d",
      icon: "🧊",
      title: { en: "3D object from a picture (Hunyuan3D 2)", he: "אובייקט תלת-ממד מתמונה (Hunyuan3D 2)" },
      description: {
        en: "Load a picture of one object on a plain background; Hunyuan3D 2 makes a 3D model (GLB, without colors) you can open in Blender, Unreal or Unity.",
        he: "טוענים תמונה של אובייקט אחד על רקע חלק, ו-Hunyuan3D 2 יוצר מודל תלת-ממד (GLB, בלי צבעים) שאפשר לפתוח ב-Blender, Unreal או Unity.",
      },
      license: { name: "Tencent Hunyuan 3D 2.0 Community License (not for use in the EU, UK or South Korea)", url: "https://huggingface.co/tencent/Hunyuan3D-2/blob/main/LICENSE" },
      files: [
        {
          label: "Hunyuan3D 2 (shape)",
          repo: "tencent/Hunyuan3D-2",
          path: "hunyuan3d-dit-v2-0/model.fp16.safetensors",
          rel: "3d/hunyuan3d-dit-v2.safetensors",
          gb: 4.9,
        },
      ],
      checkpoints: { "1": "hunyuan3d-dit-v2.safetensors" },
      flow: {
        "1": { class_type: "ImageOnlyCheckpointLoader", inputs: { ckpt_name: "hunyuan3d-dit-v2.safetensors" }, _meta: { title: "Hunyuan3D 2" } },
        "2": { class_type: "LoadImage", inputs: { image: "example.png" }, _meta: { title: "Picture of the object" } },
        "3": { class_type: "CLIPVisionEncode", inputs: { clip_vision: ["1", 1], image: ["2", 0], crop: "none" } },
        "4": { class_type: "Hunyuan3Dv2Conditioning", inputs: { clip_vision_output: ["3", 0] } },
        "5": { class_type: "EmptyLatentHunyuan3Dv2", inputs: { resolution: 3072, batch_size: 1 } },
        "6": { class_type: "ModelSamplingAuraFlow", inputs: { model: ["1", 0], shift: 1 } },
        "7": { class_type: "KSampler", inputs: { model: ["6", 0], positive: ["4", 0], negative: ["4", 1], latent_image: ["5", 0], seed: seed(), steps: 20, cfg: 1, sampler_name: "euler", scheduler: "normal", denoise: 1 } },
        "8": { class_type: "VAEDecodeHunyuan3D", inputs: { samples: ["7", 0], vae: ["1", 2], num_chunks: 8000, octree_resolution: 256 } },
        "9": { class_type: "VoxelToMeshBasic", inputs: { voxel: ["8", 0], threshold: 0.6 } },
        "10": { class_type: "SaveGLB", inputs: { mesh: ["9", 0], filename_prefix: "mesh/KesherAI" } },
      },
    },
    {
      // TRELLIS.2 (Microsoft, MIT), native in ComfyUI since 2026-08-22 (0.34+): a picture of one object becomes a model
      // with its colours: a GLB with PBR textures (base colour, roughness, metallic, baked normal and occlusion maps).
      // The graph is ComfyUI's own template 3d_pixal3d_trellis2_image_to_model with its switch set to TRELLIS.2 and
      // only what the saved model needs; it passed a real ComfyUI 0.46's prompt validation (RESEARCH_LOG).
      id: "3d-trellis2",
      icon: "🎨",
      title: { en: "3D model with colours from a picture (TRELLIS.2)", he: "מודל תלת-ממד עם צבעים מתמונה (TRELLIS.2)" },
      description: {
        en: "Load a picture of one object; TRELLIS.2 builds the shape and paints it: a GLB with its colours and materials (PBR), ready for Unity, Unreal or Blender. Needs ComfyUI 0.34 or newer and a graphics card; minutes.",
        he: "טוענים תמונה של חפץ אחד, ו-TRELLIS.2 בונה את הצורה וצובע אותה: GLB עם הצבעים והחומרים (PBR), מוכן ל-Unity, Unreal או Blender. צריך ComfyUI 0.34 ומעלה וכרטיס גרפי; כמה דקות.",
      },
      license: { name: "MIT (TRELLIS.2)", url: "https://github.com/microsoft/TRELLIS.2/blob/main/LICENSE" },
      // Sizes are approximate (shown before downloading; the real size is read from the Hub when it starts).
      files: [
        { label: "TRELLIS.2 (int8)", repo: "Comfy-Org/TRELLIS.2", path: "diffusion_models/trellis_2_int8_convrot.safetensors", rel: "video/trellis_2_int8_convrot.safetensors", gb: 4.5 },
        { label: "TRELLIS.2 shape VAE", repo: "Comfy-Org/Pixal3D", path: "vae/trellis_2_shape_vae_bf16.safetensors", rel: "vae/trellis_2_shape_vae_bf16.safetensors", gb: 0.5 },
        { label: "TRELLIS.2 texture VAE", repo: "Comfy-Org/Pixal3D", path: "vae/trellis_2_texture_vae_bf16.safetensors", rel: "vae/trellis_2_texture_vae_bf16.safetensors", gb: 0.5 },
        { label: "DINOv3 (picture encoder)", repo: "Comfy-Org/Pixal3D", path: "clip_vision/dino_v3_L_naf_fp32.safetensors", rel: "clip_vision/dino_v3_L_naf_fp32.safetensors", gb: 1.3 },
        { label: "BiRefNet (background removal)", repo: "Comfy-Org/BiRefNet", path: "background_removal/birefnet.safetensors", rel: "background_removal/birefnet.safetensors", gb: 0.9 },
      ],
      checkpoints: {},
      names: [
        { node: "40", input: "unet_name", folder: "diffusion_models", file: "trellis_2_int8_convrot.safetensors" },
        { node: "117", input: "vae_name", folder: "vae", file: "trellis_2_shape_vae_bf16.safetensors" },
        { node: "118", input: "vae_name", folder: "vae", file: "trellis_2_texture_vae_bf16.safetensors" },
        { node: "15", input: "clip_name", folder: "clip_vision", file: "dino_v3_L_naf_fp32.safetensors" },
        { node: "193", input: "bg_removal_name", folder: "background_removal", file: "birefnet.safetensors" },
      ],
      flow: {
        "3": { class_type: "KSampler", inputs: {"model": ["108", 0], "seed": 56, "steps": 12, "cfg": 7.5, "sampler_name": "euler", "scheduler": "normal", "positive": ["299", 0], "negative": ["299", 1], "latent_image": ["87", 0], "denoise": 1} },
        "12": { class_type: "KSampler", inputs: {"model": ["40", 0], "seed": 43, "steps": 12, "cfg": 1, "sampler_name": "euler", "scheduler": "normal", "positive": ["98", 0], "negative": ["98", 1], "latent_image": ["98", 2], "denoise": 1} },
        "15": { class_type: "CLIPVisionLoader", inputs: {"clip_name": "dino_v3_L_naf_fp32.safetensors"} },
        "18": { class_type: "KSampler", inputs: {"model": ["126", 0], "seed": 42, "steps": 20, "cfg": 7.5, "sampler_name": "euler", "scheduler": "normal", "positive": ["91", 0], "negative": ["91", 1], "latent_image": ["91", 2], "denoise": 1} },
        "23": { class_type: "KSampler", inputs: {"model": ["126", 0], "seed": 42, "steps": 12, "cfg": 7.5, "sampler_name": "euler", "scheduler": "simple", "positive": ["94", 0], "negative": ["94", 1], "latent_image": ["94", 2], "denoise": 1} },
        "40": { class_type: "UNETLoader", inputs: {"unet_name": "trellis_2_int8_convrot.safetensors", "weight_dtype": "default"} },
        "87": { class_type: "EmptyTrellis2LatentStructure", inputs: {"batch_size": 1} },
        "91": { class_type: "Trellis2ShapeStage", inputs: {"positive": ["299", 0], "negative": ["299", 1], "voxel": ["119", 0]} },
        "92": { class_type: "VaeDecodeShapeTrellis", inputs: {"samples": ["23", 0], "vae": ["117", 0]} },
        "93": { class_type: "VaeDecodeTextureTrellis", inputs: {"samples": ["12", 0], "vae": ["118", 0], "shape_subdivides": ["92", 1]} },
        "94": { class_type: "Trellis2UpsampleStage", inputs: {"positive": ["91", 0], "negative": ["91", 1], "shape_latent": ["18", 0], "vae": ["117", 0], "target_resolution": 1536} },
        "98": { class_type: "Trellis2TextureStage", inputs: {"positive": ["94", 0], "negative": ["94", 1], "shape_latent": ["23", 0]} },
        "108": { class_type: "ModelSamplingSD3", inputs: {"model": ["125", 0], "shift": 5} },
        "117": { class_type: "VAELoader", inputs: {"vae_name": "trellis_2_shape_vae_bf16.safetensors"} },
        "118": { class_type: "VAELoader", inputs: {"vae_name": "trellis_2_texture_vae_bf16.safetensors"} },
        "119": { class_type: "VaeDecodeStructureTrellis2", inputs: {"samples": ["3", 0], "vae": ["117", 0], "resolution": "32"} },
        "122": { class_type: "LoadImage", inputs: {"image": "example.png"} },
        "125": { class_type: "RescaleCFG", inputs: {"model": ["199", 0], "multiplier": 0.7} },
        "126": { class_type: "RescaleCFG", inputs: {"model": ["279", 0], "multiplier": 0.5} },
        "147": { class_type: "BakeTextureFromVoxel", inputs: {"mesh": ["196", 0], "voxel_colors": ["93", 0], "texture_size": ["288", 0], "reference_mesh": ["92", 0]} },
        "164": { class_type: "PreviewImage", inputs: {"images": ["147", 0]} },
        "186": { class_type: "DecimateMesh", inputs: {"mesh": ["241", 0], "target_face_count": 700000, "placement_mode": "midpoint"} },
        "192": { class_type: "RemoveBackground", inputs: {"bg_removal_model": ["193", 0], "image": ["122", 0]} },
        "193": { class_type: "LoadBackgroundRemovalModel", inputs: {"bg_removal_name": "birefnet.safetensors"} },
        "196": { class_type: "UnwrapMesh", inputs: {"mesh": ["238", 0], "segmenter": "pec", "resolution": ["288", 0], "padding": 1, "weld_distance": 0.0002} },
        "199": { class_type: "CFGOverride", inputs: {"model": ["40", 0], "cfg": 1, "start_percent": 0.667, "end_percent": 1} },
        "202": { class_type: "GetMeshInfo", inputs: {"mesh": ["92", 0]} },
        "207": { class_type: "PreviewImage", inputs: {"images": ["147", 1]} },
        "208": { class_type: "PreviewImage", inputs: {"images": ["147", 2]} },
        "210": { class_type: "ApplyTextureToMesh", inputs: {"mesh": ["196", 0], "base_color": ["164", 0], "metallic": ["207", 0], "roughness": ["208", 0], "occlusion": ["235", 0], "normal_map": ["226", 0]} },
        "224": { class_type: "BakeNormalMapFromMesh", inputs: {"low_poly": ["196", 0], "high_poly": ["241", 0], "resolution": 2048, "cage_distance": 0.05, "ignore_backfaces": true} },
        "226": { class_type: "PreviewImage", inputs: {"images": ["224", 0]} },
        "233": { class_type: "BakeAmbientOcclusion", inputs: {"low_poly": ["196", 0], "high_poly": ["241", 0], "resolution": 1024, "samples": 64, "max_distance": 0.71, "strength": 1, "bias": 0.01} },
        "235": { class_type: "PreviewImage", inputs: {"images": ["233", 0]} },
        "238": { class_type: "MeshSmoothNormals", inputs: {"mesh": ["186", 0], "crease_angle": 180} },
        "241": { class_type: "RemeshMesh", inputs: {"mesh": ["202", 0], "resolution": 768, "sign_mode": "solid", "sign_mode.fill": 20, "sign_mode.qef": false, "band": 1, "project_back": 0, "fix_poles": false, "smooth_iters": 20, "drop_small_components": 0.01, "precluster_max_verts": 20000000} },
        "260": { class_type: "MeshSmoothNormals", inputs: {"mesh": ["210", 0], "crease_angle": 180} },
        "279": { class_type: "CFGOverride", inputs: {"model": ["40", 0], "cfg": 1, "start_percent": 0.769, "end_percent": 1} },
        "285": { class_type: "MeshToFile3D", inputs: {"mesh": ["260", 0]} },
        "288": { class_type: "PrimitiveInt", inputs: {"value": 4096} },
        "299": { class_type: "Trellis2Conditioning", inputs: {"clip_vision_model": ["15", 0], "image": ["302", 0]} },
        "302": { class_type: "PreviewImage", inputs: {"images": ["312", 0]} },
        "303": { class_type: "MaskPreview", inputs: {"mask": ["192", 0]} },
        "312": { class_type: "ImageCropToMask", inputs: {"images": ["122", 0], "masks": ["303", 0], "width": 1024, "height": 1024, "pad_factor": 1.1, "grow_mask": 0, "background": "#000000"} },
        "322": { class_type: "Save3DAdvanced", inputs: {"model_3d": ["285", 0], "filename_prefix": "3d/KesherAI", "viewport_state": "", "width": 1024, "height": 1024} },
      },
    },
    {
      // Paint a model that is already made (StableProjectorz's projection painting, natively in ComfyUI 0.46+): the
      // model is unwrapped, seen from four sides around it (their depth), each side drawn by Stable Diffusion 1.5 with
      // ControlNet depth, and the four drawings baked back onto it as its colour texture (BakeTextureFromViews).
      // Its loading, unwrapping, cameras, depth views and baking ran in a real ComfyUI in the workspace (RESEARCH_LOG).
      id: "3d-paint-views",
      icon: "🖌",
      title: { en: "Paint a 3D model from words (four views, baked)", he: "צביעת מודל תלת-ממד ממילים (ארבעה צדדים, נאפה עליו)" },
      description: {
        en: "Load a model (GLB) and describe its look (old oak with brass, worn red velvet…); it is seen from four sides, each drawn to its shape with Stable Diffusion 1.5 and ControlNet depth, and the drawings are baked onto it as a texture. Needs ComfyUI 0.46 or newer.",
        he: "טוענים מודל (GLB) ומתארים איך הוא צריך להיראות (עץ אלון ישן עם פליז, קטיפה אדומה שחוקה…); רואים אותו מארבעה צדדים, כל צד מצויר לפי הצורה שלו עם Stable Diffusion 1.5 ו-ControlNet עומק, והציורים נאפים עליו כטקסטורה. צריך ComfyUI 0.46 ומעלה.",
      },
      license: { name: "CreativeML Open RAIL-M (Stable Diffusion 1.5); ControlNet 1.1: OpenRAIL", url: "https://huggingface.co/spaces/CompVis/stable-diffusion-license" },
      files: [
        { label: "Stable Diffusion 1.5 (fp16)", repo: "Comfy-Org/stable-diffusion-v1-5-archive", path: "v1-5-pruned-emaonly-fp16.safetensors", rel: "image/v1-5-pruned-emaonly-fp16.safetensors", gb: 2.1 },
        { label: "ControlNet 1.1 depth (fp16)", repo: "comfyanonymous/ControlNet-v1-1_fp16_safetensors", path: "control_v11f1p_sd15_depth_fp16.safetensors", rel: "controlnet/control_v11f1p_sd15_depth_fp16.safetensors", gb: 0.7 },
      ],
      checkpoints: { "7": "v1-5-pruned-emaonly-fp16.safetensors" },
      flow: {
        "1": { class_type: "Load3DAdvanced", inputs: {"model_file": "3d/example.glb", "viewport_state": "", "width": 768, "height": 768}, _meta: { title: "The model (a GLB)" } },
        "2": { class_type: "Get3DComponents", inputs: {"model_3d": ["1", 0]} },
        "3": { class_type: "UnwrapMesh", inputs: {"mesh": ["2", 0], "segmenter": "pec", "resolution": 2048, "padding": 2, "weld_distance": 0.0002} },
        "4": { class_type: "CreateCameraInfo", inputs: {"mode": "orbit", "mode.yaw": 0, "mode.pitch": 15, "mode.distance": 2, "target_x": 0, "target_y": 0, "target_z": 0, "roll": 0, "fov": 35, "zoom": 1, "camera_type": "perspective", "mesh": ["3", 0]} },
        "5": { class_type: "CreateCameraOrbit", inputs: {"camera_info": ["4", 0], "count": 4, "yaw": 360, "pitch": 0, "poles": "none"}, _meta: { title: "Four views around it" } },
        "6": { class_type: "RenderMesh", inputs: {"mesh": ["3", 0], "mode": "depth", "width": 768, "height": 768, "background": "#000000", "camera_info": ["5", 0]} },
        "7": { class_type: "CheckpointLoaderSimple", inputs: {"ckpt_name": "v1-5-pruned-emaonly-fp16.safetensors"} },
        "8": { class_type: "ControlNetLoader", inputs: {"control_net_name": "control_v11f1p_sd15_depth_fp16.safetensors"} },
        "9": { class_type: "CLIPTextEncode", inputs: {"clip": ["7", 1], "text": "an old wooden chair with worn red velvet, the whole object, evenly lit, flat studio light, no shadows, detailed texture"}, _meta: { title: "How it should look" } },
        "10": { class_type: "CLIPTextEncode", inputs: {"clip": ["7", 1], "text": "shadows, dark lighting, background, text, watermark, blurry, low quality"}, _meta: { title: "What to avoid" } },
        "11": { class_type: "ControlNetApplyAdvanced", inputs: {"positive": ["9", 0], "negative": ["10", 0], "control_net": ["8", 0], "image": ["6", 0], "strength": 1, "start_percent": 0, "end_percent": 1, "vae": ["7", 2]} },
        "12": { class_type: "EmptyLatentImage", inputs: {"width": 768, "height": 768, "batch_size": 4} },
        "13": { class_type: "KSampler", inputs: {"model": ["7", 0], "positive": ["11", 0], "negative": ["11", 1], "latent_image": ["12", 0], "seed": seed(), "steps": 25, "cfg": 7, "sampler_name": "dpmpp_2m", "scheduler": "karras", "denoise": 1} },
        "14": { class_type: "VAEDecode", inputs: {"samples": ["13", 0], "vae": ["7", 2]} },
        "15": { class_type: "BakeTextureFromViews", inputs: {"mesh": ["3", 0], "images": ["14", 0], "resolution": 2048, "blend_exponent": 4, "fill_unseen": true, "camera_info": ["5", 0], "mask": ["6", 1]}, _meta: { title: "Bake the views onto the model" } },
        "16": { class_type: "ApplyTextureToMesh", inputs: {"mesh": ["3", 0], "base_color": ["15", 0]} },
        "17": { class_type: "MeshToFile3D", inputs: {"mesh": ["16", 0]} },
        "18": { class_type: "Save3DAdvanced", inputs: {"model_3d": ["17", 0], "filename_prefix": "3d/KesherAI-painted", "viewport_state": "", "width": 1024, "height": 1024} },
      },
    },
    {
      // Wan 2.2 TI2V 5B (Alibaba, Apache-2.0), as in ComfyUI's own template (video_wan2_2_5B_ti2v): one model for
      // picture-to-video and text-to-video, 24 fps, fits a 24 GB card at 1280x704 (smaller is faster).
      id: "video-wan22-ti2v",
      icon: "🎬",
      title: { en: "Video from a picture (Wan 2.2 5B)", he: "וידאו מתמונה (Wan 2.2 5B)" },
      description: {
        en: "Load a picture and describe the motion (\"the camera slowly moves in, leaves blow in the wind\"); Wan 2.2 makes a 5-second video at 24 frames a second. Without a picture it makes the video from the description alone.",
        he: "טוענים תמונה ומתארים את התנועה (\"המצלמה מתקרבת לאט, עלים נעים ברוח\"), ו-Wan 2.2 יוצר סרטון של 5 שניות ב-24 פריימים לשנייה. בלי תמונה הוא יוצר וידאו מהתיאור בלבד.",
      },
      license: { name: "Apache-2.0 (Wan 2.2)", url: "https://huggingface.co/Wan-AI/Wan2.2-TI2V-5B" },
      files: [
        { label: "Wan 2.2 TI2V 5B", repo: "Comfy-Org/Wan_2.2_ComfyUI_Repackaged", path: "split_files/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors", rel: "video/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/split_files/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors", gb: 10 },
        { label: "Wan 2.2 VAE", repo: "Comfy-Org/Wan_2.2_ComfyUI_Repackaged", path: "split_files/vae/wan2.2_vae.safetensors", rel: "vae/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/split_files/vae/wan2.2_vae.safetensors", gb: 1.4 },
        { label: "Wan text encoder (umt5 xxl)", repo: "Comfy-Org/Wan_2.1_ComfyUI_repackaged", path: "split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors", rel: "text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors", gb: 6.7 },
      ],
      checkpoints: {},
      names: [
        { node: "1", input: "unet_name", folder: "diffusion_models", file: "wan2.2_ti2v_5B_fp16.safetensors" },
        { node: "2", input: "clip_name", folder: "text_encoders", file: "umt5_xxl_fp8_e4m3fn_scaled.safetensors" },
        { node: "3", input: "vae_name", folder: "vae", file: "wan2.2_vae.safetensors" },
      ],
      flow: {
        "1": { class_type: "UNETLoader", inputs: { unet_name: "wan2.2_ti2v_5B_fp16.safetensors", weight_dtype: "default" }, _meta: { title: "Wan 2.2 TI2V 5B" } },
        "2": { class_type: "CLIPLoader", inputs: { clip_name: "umt5_xxl_fp8_e4m3fn_scaled.safetensors", type: "wan", device: "default" } },
        "3": { class_type: "VAELoader", inputs: { vae_name: "wan2.2_vae.safetensors" } },
        "4": { class_type: "LoadImage", inputs: { image: "example.png" }, _meta: { title: "Start picture" } },
        "5": { class_type: "CLIPTextEncode", inputs: { clip: ["2", 0], text: "the camera slowly moves in, gentle natural motion, cinematic, detailed" }, _meta: { title: "The motion you want" } },
        "6": { class_type: "CLIPTextEncode", inputs: { clip: ["2", 0], text: "blurry, low quality, static, distorted, text, watermark, extra limbs" }, _meta: { title: "What to avoid" } },
        "7": { class_type: "Wan22ImageToVideoLatent", inputs: { vae: ["3", 0], start_image: ["4", 0], width: 1280, height: 704, length: 121, batch_size: 1 }, _meta: { title: "Size and length (121 frames = 5 s)" } },
        "8": { class_type: "ModelSamplingSD3", inputs: { model: ["1", 0], shift: 8 } },
        "9": { class_type: "KSampler", inputs: { model: ["8", 0], positive: ["5", 0], negative: ["6", 0], latent_image: ["7", 0], seed: seed(), steps: 20, cfg: 5, sampler_name: "uni_pc", scheduler: "simple", denoise: 1 } },
        "10": { class_type: "VAEDecode", inputs: { samples: ["9", 0], vae: ["3", 0] } },
        "11": { class_type: "CreateVideo", inputs: { images: ["10", 0], fps: 24 } },
        "12": { class_type: "SaveVideo", inputs: { video: ["11", 0], filename_prefix: "video/KesherAI", format: "auto", codec: "auto" } },
      },
    },
    {
            // Wan 2.2 TI2V 5B in-betweening: first and last frame anchor a generated transition (c-32 §4.2).
            // Frames obey 4n+1 at 24 fps; the editor trims 1/FPS off the head to remove the duplicate anchor frame.
            id: "video-wan22-between",
            icon: "🎬",
            title: { en: "Video between two pictures (Wan 2.2 5B)", he: "וידאו בין שתי תמונות (Wan 2.2 5B)" },
            description: {
              en: "Load a first and a last picture and describe the motion between them; Wan 2.2 generates a 1–5 second transition at 24 fps. The first frame is the start, the last frame guides the end.",
              he: "טוענים תמונה ראשונה ואחרונה ומתארים את התנועה ביניהן; Wan 2.2 יוצר מעבר של 1–5 שניות ב-24 פריימים לשנייה. הפריים הראשון הוא ההתחלה, והאחרון מנחה את הסוף.",
            },
            license: { name: "Apache-2.0 (Wan 2.2)", url: "https://huggingface.co/Wan-AI/Wan2.2-TI2V-5B" },
            files: [
              { label: "Wan 2.2 TI2V 5B", repo: "Comfy-Org/Wan_2.2_ComfyUI_Repackaged", path: "split_files/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors", rel: "video/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/split_files/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors", gb: 10 },
              { label: "Wan 2.2 VAE", repo: "Comfy-Org/Wan_2.2_ComfyUI_Repackaged", path: "split_files/vae/wan2.2_vae.safetensors", rel: "vae/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/split_files/vae/wan2.2_vae.safetensors", gb: 1.4 },
              { label: "Wan text encoder (umt5 xxl)", repo: "Comfy-Org/Wan_2.1_ComfyUI_repackaged", path: "split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors", rel: "text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors", gb: 6.7 },
            ],
            checkpoints: {},
            names: [
              { node: "1", input: "unet_name", folder: "diffusion_models", file: "wan2.2_ti2v_5B_fp16.safetensors" },
              { node: "2", input: "clip_name", folder: "text_encoders", file: "umt5_xxl_fp8_e4m3fn_scaled.safetensors" },
              { node: "3", input: "vae_name", folder: "vae", file: "wan2.2_vae.safetensors" },
            ],
            flow: {
              "1": { class_type: "UNETLoader", inputs: { unet_name: "wan2.2_ti2v_5B_fp16.safetensors", weight_dtype: "default" }, _meta: { title: "Wan 2.2 TI2V 5B" } },
              "2": { class_type: "CLIPLoader", inputs: { clip_name: "umt5_xxl_fp8_e4m3fn_scaled.safetensors", type: "wan", device: "default" } },
              "3": { class_type: "VAELoader", inputs: { vae_name: "wan2.2_vae.safetensors" } },
              "4": { class_type: "LoadImage", inputs: { image: "example.png" }, _meta: { title: "First picture (start)" } },
              "13": { class_type: "LoadImage", inputs: { image: "example.png" }, _meta: { title: "Last picture (end)" } },
              "5": { class_type: "CLIPTextEncode", inputs: { clip: ["2", 0], text: "smooth transition between two shots, continuous natural motion, cinematic" }, _meta: { title: "The motion between them" } },
              "6": { class_type: "CLIPTextEncode", inputs: { clip: ["2", 0], text: "blurry, low quality, static, distorted, text, watermark, extra limbs, jump cut" }, _meta: { title: "What to avoid" } },
              "7": { class_type: "Wan22ImageToVideoLatent", inputs: { vae: ["3", 0], start_image: ["4", 0], width: 1280, height: 704, length: 121, batch_size: 1 }, _meta: { title: "Size and length (121 frames = 5 s)" } },
              "8": { class_type: "ModelSamplingSD3", inputs: { model: ["1", 0], shift: 8 } },
              "9": { class_type: "KSampler", inputs: { model: ["8", 0], positive: ["5", 0], negative: ["6", 0], latent_image: ["7", 0], seed: seed(), steps: 20, cfg: 5, sampler_name: "uni_pc", scheduler: "simple", denoise: 1 } },
              "10": { class_type: "VAEDecode", inputs: { samples: ["9", 0], vae: ["3", 0] } },
              "11": { class_type: "CreateVideo", inputs: { images: ["10", 0], fps: 24 } },
              "12": { class_type: "SaveVideo", inputs: { video: ["11", 0], filename_prefix: "video/KesherAI-between", format: "auto", codec: "auto" } },
            },
          },
          {
            id: "styled-frame",
      icon: "🎞️",
      title: { en: "A styled game frame (keeps the scene's shapes)", he: "פריים מעוצב מהמשחק (שומר על הצורות של הסצנה)" },
      description: {
        en: "Load a screenshot of your game (Unity's Game view or Unreal's viewport) and describe the look (\"watercolor, warm sunset\", \"anime cel shading\"). The edges of the scene guide a ControlNet, so the layout stays and only the style changes. Use it for concept art, key art or a look test before you build it in the engine.",
        he: "טוענים צילום מסך מהמשחק (Game view ב-Unity או ה-viewport ב-Unreal) ומתארים את המראה (\"צבעי מים, שקיעה חמה\", \"אנימה cel shading\"). הקווים של הסצנה מנחים ControlNet, כך שהקומפוזיציה נשמרת ורק הסגנון משתנה. טוב לקונספט, לתמונת שער או לבדיקת מראה לפני שבונים אותו במנוע.",
      },
      license: { name: "CreativeML Open RAIL-M (Stable Diffusion 1.5); ControlNet 1.1: OpenRAIL", url: "https://huggingface.co/spaces/CompVis/stable-diffusion-license" },
      files: [
        { label: "Stable Diffusion 1.5 (fp16)", repo: "Comfy-Org/stable-diffusion-v1-5-archive", path: "v1-5-pruned-emaonly-fp16.safetensors", rel: "image/v1-5-pruned-emaonly-fp16.safetensors", gb: 2.1 },
        { label: "ControlNet 1.1 canny (fp16)", repo: "comfyanonymous/ControlNet-v1-1_fp16_safetensors", path: "control_v11p_sd15_canny_fp16.safetensors", rel: "controlnet/control_v11p_sd15_canny_fp16.safetensors", gb: 0.7 },
      ],
      checkpoints: { "1": "v1-5-pruned-emaonly-fp16.safetensors" },
      flow: {
        "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "v1-5-pruned-emaonly-fp16.safetensors" }, _meta: { title: "Stable Diffusion 1.5" } },
        "2": { class_type: "LoadImage", inputs: { image: "example.png" }, _meta: { title: "Screenshot of the game" } },
        "3": { class_type: "ImageScale", inputs: { image: ["2", 0], upscale_method: "lanczos", width: 768, height: 432, crop: "center" }, _meta: { title: "Size (16:9)" } },
        "4": { class_type: "Canny", inputs: { image: ["3", 0], low_threshold: 0.3, high_threshold: 0.6 }, _meta: { title: "The scene's edges" } },
        "5": { class_type: "ControlNetLoader", inputs: { control_net_name: "control_v11p_sd15_canny_fp16.safetensors" } },
        "6": { class_type: "CLIPTextEncode", inputs: { clip: ["1", 1], text: "watercolor painting of a game scene, soft warm sunset light, painterly, detailed" }, _meta: { title: "The look you want" } },
        "7": { class_type: "CLIPTextEncode", inputs: { clip: ["1", 1], text: "blurry, low quality, text, watermark, distorted" }, _meta: { title: "What to avoid" } },
        "8": { class_type: "ControlNetApplyAdvanced", inputs: { positive: ["6", 0], negative: ["7", 0], control_net: ["5", 0], image: ["4", 0], strength: 0.9, start_percent: 0, end_percent: 1, vae: ["1", 2] }, _meta: { title: "Keep the shapes (strength)" } },
        "9": { class_type: "VAEEncode", inputs: { pixels: ["3", 0], vae: ["1", 2] } },
        "10": { class_type: "KSampler", inputs: { model: ["1", 0], positive: ["8", 0], negative: ["8", 1], latent_image: ["9", 0], seed: seed(), steps: 25, cfg: 7, sampler_name: "dpmpp_2m", scheduler: "karras", denoise: 0.75 }, _meta: { title: "How much to change (denoise)" } },
        "11": { class_type: "VAEDecode", inputs: { samples: ["10", 0], vae: ["1", 2] } },
        "12": { class_type: "SaveImage", inputs: { images: ["11", 0], filename_prefix: "styled/KesherAI" } },
      },
    },
    {
      id: "styled-frame-depth",
      icon: "🧊",
      title: { en: "A styled frame from the engine's depth and normals", he: "פריים מעוצב מהעומק והנורמלים של המנוע" },
      description: {
        en: "Like Unreal's Canvas: export the scene's depth (and, if you like, its normals) from the engine and describe the look. Depth keeps where things are, normals keep their surfaces, and the model paints the rest. Unreal: viewport → View Mode → Buffer Visualization → Scene Depth / World Normal, then a high resolution screenshot of each. Unity: a depth or normals render (URP Rendering Debugger). Near should be light: invert the depth when near is dark.",
        he: "כמו ה-Canvas של Unreal: מייצאים מהמנוע את העומק של הסצנה (ואם רוצים גם את הנורמלים) ומתארים את המראה. העומק שומר איפה כל דבר נמצא, הנורמלים שומרים על המשטחים, והמודל מצייר את השאר. ב-Unreal: ‏viewport ← View Mode ← Buffer Visualization ← Scene Depth / World Normal, וצילום מסך ברזולוציה גבוהה של כל אחד. ב-Unity: רינדור עומק או נורמלים (URP Rendering Debugger). קרוב צריך להיות בהיר: אם קרוב כהה, הופכים את העומק.",
      },
      license: { name: "CreativeML Open RAIL-M (Stable Diffusion 1.5); ControlNet 1.1: OpenRAIL", url: "https://huggingface.co/spaces/CompVis/stable-diffusion-license" },
      files: [
        { label: "Stable Diffusion 1.5 (fp16)", repo: "Comfy-Org/stable-diffusion-v1-5-archive", path: "v1-5-pruned-emaonly-fp16.safetensors", rel: "image/v1-5-pruned-emaonly-fp16.safetensors", gb: 2.1 },
        { label: "ControlNet 1.1 depth (fp16)", repo: "comfyanonymous/ControlNet-v1-1_fp16_safetensors", path: "control_v11f1p_sd15_depth_fp16.safetensors", rel: "controlnet/control_v11f1p_sd15_depth_fp16.safetensors", gb: 0.7 },
        { label: "ControlNet 1.1 normals (fp16)", repo: "comfyanonymous/ControlNet-v1-1_fp16_safetensors", path: "control_v11p_sd15_normalbae_fp16.safetensors", rel: "controlnet/control_v11p_sd15_normalbae_fp16.safetensors", gb: 0.7 },
      ],
      checkpoints: { "1": "v1-5-pruned-emaonly-fp16.safetensors" },
      flow: {
        "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "v1-5-pruned-emaonly-fp16.safetensors" }, _meta: { title: "Stable Diffusion 1.5" } },
        "2": { class_type: "LoadImage", inputs: { image: "example.png" }, _meta: { title: "The scene's depth (near is light)" } },
        "3": { class_type: "ImageScale", inputs: { image: ["2", 0], upscale_method: "lanczos", width: 768, height: 432, crop: "center" }, _meta: { title: "Size (16:9)" } },
        "4": { class_type: "LoadImage", inputs: { image: "example.png" }, _meta: { title: "The scene's normals (or the depth again)" } },
        "5": { class_type: "ImageScale", inputs: { image: ["4", 0], upscale_method: "lanczos", width: 768, height: 432, crop: "center" } },
        "6": { class_type: "ControlNetLoader", inputs: { control_net_name: "control_v11f1p_sd15_depth_fp16.safetensors" } },
        "7": { class_type: "ControlNetLoader", inputs: { control_net_name: "control_v11p_sd15_normalbae_fp16.safetensors" } },
        "8": { class_type: "CLIPTextEncode", inputs: { clip: ["1", 1], text: "stylized game key art, painterly, warm sunset light, detailed" }, _meta: { title: "The look you want" } },
        "9": { class_type: "CLIPTextEncode", inputs: { clip: ["1", 1], text: "blurry, low quality, text, watermark, distorted" }, _meta: { title: "What to avoid" } },
        "10": { class_type: "ControlNetApplyAdvanced", inputs: { positive: ["8", 0], negative: ["9", 0], control_net: ["6", 0], image: ["3", 0], strength: 1, start_percent: 0, end_percent: 1, vae: ["1", 2] }, _meta: { title: "Keep where things are (depth strength)" } },
        "11": { class_type: "ControlNetApplyAdvanced", inputs: { positive: ["10", 0], negative: ["10", 1], control_net: ["7", 0], image: ["5", 0], strength: 0.5, start_percent: 0, end_percent: 0.8, vae: ["1", 2] }, _meta: { title: "Keep the surfaces (normals strength; 0 without normals)" } },
        "12": { class_type: "EmptyLatentImage", inputs: { width: 768, height: 432, batch_size: 1 } },
        "13": { class_type: "KSampler", inputs: { model: ["1", 0], positive: ["11", 0], negative: ["11", 1], latent_image: ["12", 0], seed: seed(), steps: 25, cfg: 7, sampler_name: "dpmpp_2m", scheduler: "karras", denoise: 1 } },
        "14": { class_type: "VAEDecode", inputs: { samples: ["13", 0], vae: ["1", 2] } },
        "15": { class_type: "SaveImage", inputs: { images: ["14", 0], filename_prefix: "styled/KesherAI-depth" } },
      },
    },
  ];
}

/**
 * @param flow - A ready-made flow.
 * @param modelsDir - KesherAI's models folder.
 * @param downloads - To see what is downloading.
 * @returns Whether its files are there, downloading, and how much is missing.
 */
export function flowState(flow: ReadyFlow, modelsDir: string, downloads: DownloadManager): { ready: boolean; downloading: boolean; missingGb: number } {
  const missing = flow.files.filter((f) => !existsSync(join(modelsDir, ...f.rel.split("/"))));
  const downloading = missing.some((f) => downloads.list().some((j) => j.dest === join(modelsDir, ...f.rel.split("/")) && !["failed", "cancelled", "done"].includes(j.status)));
  return { ready: !missing.length, downloading, missingGb: Math.round(missing.reduce((n, f) => n + f.gb, 0) * 10) / 10 };
}

/**
 * Starts downloading a flow's missing files (follow them in the downloads circle).
 *
 * @param flow - The flow.
 * @param modelsDir - KesherAI's models folder.
 * @param downloads - The download manager.
 * @returns How many downloads started.
 * @throws Error when the Hub no longer has a file.
 */
export async function setupFlow(flow: ReadyFlow, modelsDir: string, downloads: DownloadManager): Promise<number> {
  let n = 0;
  for (const f of flow.files) {
    const dest = join(modelsDir, ...f.rel.split("/"));
    if (existsSync(dest) || downloads.list().some((j) => j.dest === dest && !["failed", "cancelled", "done"].includes(j.status))) continue;
    const hub = (await listHubFiles(f.repo)).find((x) => x.path === f.path);
    if (!hub) throw new Error(`${f.repo} no longer has ${f.path}.`);
    downloads.enqueue({ url: hub.url, dest, size: hub.size, ...(hub.sha256 ? { sha256: hub.sha256 } : {}), label: `${flow.icon} ${f.label}` });
    n++;
  }
  return n;
}

/**
 * Puts the real checkpoint names (as ComfyUI lists them) into a flow.
 *
 * @param flow - The flow.
 * @param available - Checkpoint names ComfyUI offers, e.g. `music\\ace_step_v1_3.5b.safetensors`.
 * @returns A copy with `ckpt_name` filled in; names not found stay as they were.
 */
export function withCheckpoints(flow: ReadyFlow, available: readonly string[], inFolder: Partial<Record<string, readonly string[]>> = {}): Record<string, ApiNode> {
  const out = structuredClone(flow.flow);
  const named = (list: readonly string[], file: string) => list.find((a) => a.split(/[\\/]/).pop() === file);
  for (const [id, file] of Object.entries(flow.checkpoints)) {
    const found = named(available, file);
    if (found && out[id]) out[id].inputs.ckpt_name = found;
  }
  for (const n of flow.names ?? []) {
    const found = named(inFolder[n.folder] ?? [], n.file);
    const node = out[n.node];
    if (found && node) node.inputs[n.input] = found;
  }
  return out;
}

/**
 * The names ComfyUI lists in each folder a flow's loaders read (its /models/<folder>), for withCheckpoints.
 *
 * @param flow - The flow.
 * @param list - Lists one folder (ComfyUI's /models/<folder>; empty when it fails).
 * @returns The names by folder.
 */
export async function folderNames(flow: ReadyFlow, list: (folder: string) => Promise<string[]>): Promise<Record<string, string[]>> {
  const folders = [...new Set((flow.names ?? []).map((n) => n.folder))];
  return Object.fromEntries(await Promise.all(folders.map(async (f) => [f, await list(f).catch(() => [])] as const)));
}
