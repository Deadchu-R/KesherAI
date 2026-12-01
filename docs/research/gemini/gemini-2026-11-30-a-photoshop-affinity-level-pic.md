# A Photoshop/Affinity-level picture…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-11-30.

# Building a Photoshop / Affinity-Level Non-Destructive Picture Editor with Local AI Tools in KesherAI

## Executive Summary

Embedding a professional, Photoshop- or Affinity-caliber picture editor inside **KesherAI**—an open-source, local-first AI application for desktop and phone—requires unifying two distinct engineering disciplines:
1. **Non-Destructive GPU Compositing:** Real-time, 60–120 fps rendering of hierarchical raster layers, alpha/luminance masks, live adjustment layers (Curves, Levels, HSL, Exposure, Color Balance), blend modes, and smart selections on 4K+ canvases without baking edits destructively.
2. **Layer-Aware Local AI Pipelines:** Connecting selections and masks directly to local generative and restoration models—**inpainting / generative fill** (Flux.1 Fill, SDXL Inpaint, BrushNet), **fast object removal** (LaMa), **super-resolution upscaling** (Real-ESRGAN, SwinIR, SUPIR), **relighting** (IC-Light), and **zero-shot segmentation** (SAM 2 / RMBG-2.0)—so every AI operation outputs a non-destructive masked raster layer rather than overwriting pixels.

Studying **Krita AI Diffusion**, **Photopea**, and **Affinity Photo** reveals how to achieve desktop-grade compositing speed and deep ComfyUI/local-model integration inside a lightweight cross-platform architecture.

---

## 1. How Leading Competitors Do It

### 1.1 Krita + Krita AI Diffusion (`Acly/krita-ai-diffusion`)
- **Compositing & Layer Engine:**
  - **Krita** uses a C++ sparse **tiled pixel engine** (`KisPaintDevice` / `KisTileDataStore`) with copy-on-write tile versioning, OpenGL/ANGLE hardware canvas acceleration, hierarchical group layers, transparency/filter/transform masks, and non-destructive adjustment layers (Krita Architecture Documentation, https://docs.krita.org/en/general_concepts/colors/color_managed_workflow.html; Krita GitHub Mirror, https://github.com/KDE/krita).
- **Local AI Architecture (`krita-ai-diffusion`):**
  - **Krita AI Diffusion** connects Krita's active layer stack and selection mask directly to a local or remote **ComfyUI** backend over WebSocket/HTTP (Krita AI Diffusion GitHub Repository, https://github.com/Acly/krita-ai-diffusion; Official Docs, https://docs.interstice.cloud/).
  - **Selection-Scoped Cropping & Feathering:** When a user selects a region and triggers *Generate*, *Fill*, *Expand (Outpaint)*, or *Remove*, the plugin automatically computes a padded bounding box around the selection (snapped to model multiples like 64 px), sends only the cropped context + feathered mask to ComfyUI (ControlNet Inpaint / Fooocus Inpaint / Flux Fill), and inserts the result back as a **new masked layer** aligned to exact canvas coordinates.
  - **Live Painting & ControlNet Layers:** Users can designate any Krita layer as a ControlNet guide (Lineart, Depth, Scribble, Pose, IP-Adapter Reference) and stream real-time latent previews as they paint.
  - **Upscaling:** Dedicated *Upscale* workspace running tile-based **ESRGAN / SwinIR / Ultimate SD Upscale** workflows.
- **Source Links:**
  - Krita AI Diffusion GitHub Repository: https://github.com/Acly/krita-ai-diffusion
  - Krita AI Diffusion User & Architecture Docs: https://docs.interstice.cloud/
  - Krita Official Documentation: https://docs.krita.org/

### 1.2 Photopea (`photopea.com`)
- **Compositing & Layer Engine:**
  - **Photopea** demonstrates that full Photoshop-level editing—layered `.PSD`, `.XCF`, `.Sketch`, `.XD`, `.RAW`, vector paths, smart objects, layer styles (drop shadow, stroke, bevel), adjustment layers, healing brush, and Magic Wand / Lasso / Pen selections—can run at native 60 fps inside a browser/Electron runtime using **WebGL shaders + JavaScript/WASM** (Photopea Official Website, https://www.photopea.com/; Photopea Blog & Technical Architecture Notes, https://blog.photopea.com/).
- **Key Architectural Lessons:**
  - **GPU Fragment Shaders for Live Adjustments & Blend Modes:** Instead of iterating over millions of RGBA pixels on the CPU when dragging a Curves or Hue/Saturation slider, Photopea evaluates adjustment curves (uploaded as 1D/3D lookup textures) and blend modes directly inside WebGL fragment shaders.
  - **Compact Footprint:** The entire editor core loads in a few megabytes with zero server-side rendering, keeping all document state in client memory.
- **AI Tools:**
  - Integrates cloud-hosted *Magic Replace* (inpainting/generative fill) and *Remove BG* triggered from active lasso/marquee selections, outputting masked raster layers (Photopea AI Features Overview, https://www.photopea.com/learn/).
- **Source Links:**
  - Photopea Official Editor: https://www.photopea.com/
  - Photopea Technical Blog: https://blog.photopea.com/
  - Photopea Learning & Tool Reference: https://www.photopea.com/learn/

### 1.3 Affinity Photo (Serif / Canva)
- **Compositing & Layer Engine:**
  - **Affinity Photo** is renowned for real-time, 60–120 fps non-destructive editing on multi-hundred-megapixel images via a custom **mipmap + tile-based GPU compositor** (Metal on macOS/iPadOS, Direct3D/Compute on Windows) (Affinity Photo Technical Specifications & Features, https://affinity.serif.com/en-us/photo/; Affinity Help Documentation, https://affinity.help/photo2/).
- **Standout Non-Destructive Workflows:**
  - **Live Filter & Adjustment Layers:** Blur, Sharpen, Displace, Levels, Curves, HSL, and LUTs exist as child or stackable layers with built-in grayscale masks—editable at any time without flattening.
  - **Selection Refinement (`Refine Selection`):** Matting algorithm around hair/fur edges that computes foreground/background decontamination and outputs directly to a *New Layer with Mask*.
  - **Cross-Device Desktop + Tablet Parity:** Shares an identical document engine and file format (`.afphoto`) between desktop and mobile/tablet touch interfaces.
- **AI Tools:**
  - Added on-device ML selection tools (*Object Selection* / *Subject Selection* via quantized segmentation models running locally on Neural Engine / GPU without cloud uploads) (Affinity Photo Features, https://affinity.serif.com/en-us/photo/).
- **Source Links:**
  - Affinity Photo Official Product & Tech Overview: https://affinity.serif.com/en-us/photo/
  - Affinity Photo 2 Official Documentation: https://affinity.help/photo2/

---

## 2. Comparative Summary Matrix

| Feature / Dimension | Krita AI Diffusion | Photopea | Affinity Photo |
| :--- | :--- | :--- | :--- |
| **Runtime & Graphics** | C++ / Qt + OpenGL tiled engine | WebGL + JS/WASM in browser | C++ Metal / Direct3D mipmap engine |
| **Non-Destructive Stack** | Layers, masks, filter layers, vector | PSD-compatible layers, styles, smart objects | Live filters, adjustment layers, masks |
| **AI Backend** | Local/remote ComfyUI (Flux, SDXL, ControlNet) | Cloud API Magic Replace / Remove BG | On-device ML segmentation models |
| **AI Output Behavior** | Inserts new masked layer aligned to crop | Inserts masked raster layer | Creates selection / layer mask |
| **Mobile / Phone Support** | Android tablet port (desktop UI) | Responsive web browser | iPadOS native touch UI |

---

## 3. What to Take and What to Leave for KesherAI

KesherAI already has **desktop (Electron) + mobile phone clients**, local model execution, and chat/agent workflows. Its picture editor should feel like **Photopea + Affinity Photo for instant GPU compositing**, wired to a **Krita AI Diffusion-style ComfyUI / local-model backend**—plus conversational/agentic editing ("select the jacket and relight it warm sunset").

### What to Take
1. **GPU Shader Compositor with Non-Destructive Layer Tree (from Photopea & Affinity Photo):**
   - Represent every document as an immutable/versioned JSON scene graph (`Document -> Layer[]`) where each node is a `RasterLayer`, `AdjustmentLayer`, `VectorShapeLayer`, or `GroupLayer`, each with an optional `LayerMask` and `BlendMode`. Evaluate blend modes and adjustment layers in **WebGL2 / WebGPU shaders** so sliders run at 60–120 fps on both Electron desktop and mobile WebView.
2. **Copy-on-Write 256×256 Sparse Tile Pyramid (from Krita):**
   - Store raster pixel data in 256×256 RGBA16F/RGBA8 tiles with reference-counted copy-on-write snapshots. Brush strokes and inpaint results only allocate dirty tiles, making 50-step Undo/Redo instantaneous and memory-light.
3. **Selection-Cropped, Feathered Layer Output for All AI Tools (from Krita AI Diffusion):**
   - Never send a full 4K canvas to an inpainting model when the user only selected a 300×300 px region. Crop a context-padded square/rectangle around the selection mask, run the local model, feather the mask alpha boundary, and insert the output as a **new non-destructive layer** (`AI Fill #1`) above the target layer.
4. **Best-in-Class Specialized Local Models per AI Task:**
   - **Zero-Shot Selection (`Click / Brush to Select`):** **SAM 2** (`sam2.1_hiera_small` / `tiny`) or **RMBG-2.0** (BRIA) for sub-200 ms object/background masking.
   - **Fast Object / Blemish Removal (`Remove`):** **LaMa** (Large Mask Inpainting, ~200 MB, runs in <150 ms on GPU/CPU without diffusion hallucinations).
   - **Generative Fill / Expand (`Generative Fill / Outpaint`):** **Flux.1 Fill [dev]** (quantized FP8/GGUF) or **SDXL + BrushNet / Fooocus Inpaint**.
   - **Upscale (`2x / 4x Super-Resolution`):** **Real-ESRGAN (`RealESRGAN_x4plus`)** or **SwinIR** / **SUPIR** (tiled inference to prevent VRAM OOM).
   - **Relight (`Relight Layer / Subject`):** **IC-Light** (`iclight_sd15_fc` / Flux relighting) using foreground alpha mask + directional light map / prompt.
5. **Dual Desktop + Phone Adaptive UI:**
   - On desktop: full dockable panels (Layers, Adjustments, Properties, Brush/Selection toolbar). On phone: collapsible bottom sheet for Layers/Adjustments + touch-friendly lasso/brush selection and one-tap AI tools (`Select Subject`, `Remove`, `Fill`, `Upscale`, `Relight`).

### What to Leave
1. **CPU-Bound Pixel Loops for Live Adjustments:** Never run `for (i = 0; i < pixels.length; i += 4)` on the main JS thread for Curves, Levels, or Blend Modes—it freezes UI on 4K images.
2. **Destructive "Bake-In-Place" AI Edits:** Never overwrite the user's base photo layer when running Generative Fill, Remove, or Relight; always emit a new masked layer so users can toggle visibility, lower opacity, or paint on the mask to refine edges.
3. **Rebuilding a Node-Graph Workflow Engine from Scratch:** Do not reinvent ComfyUI's graph scheduler; embed or connect to a headless **ComfyUI** worker (or lightweight ONNX/GGUF runner for SAM 2 / LaMa / Real-ESRGAN) via clean JSON workflow templates.

---

## 4. Concrete Implementation Plan for KesherAI

1. **Step 1: Non-Destructive Document Model & Sparse Tile Store (`@kesherai/image-core`)**
   - Define the serializable `.kesherimg` project format (ZIP container with `document.json` layer tree + LZ4-compressed 256×256 tile chunks + thumbnail preview).
   - Implement copy-on-write tile buffers and a command-pattern History Stack (`Undo` / `Redo`) supporting `RasterLayer`, `GroupLayer`, `AdjustmentLayer` (`curves`, `levels`, `hsl`, `exposure`, `color_balance`, `lut`), and `Mask`.

2. **Step 2: WebGL2 / WebGPU Multi-Pass Layer & Adjustment Compositor**
   - Build a GPU renderer that traverses the layer tree bottom-to-top using ping-pong framebuffers (`RGBA16F` to avoid 8-bit banding during stacked Curves/Exposure edits):
     - Evaluate 1D/3D LUT textures for Curves/Levels and analytical GLSL/WGSL shaders for HSL, Exposure, and 16 standard Photoshop blend modes (`Normal`, `Multiply`, `Screen`, `Overlay`, `Soft Light`, `Hard Light`, `Color Dodge`, `Color Burn`, `Difference`, `Hue`, `Saturation`, `Color`, `Luminosity`).
     - Render marching-ants selection outlines and brush/mask overlays in a separate UI overlay pass at 120 Hz.

3. **Step 3: Selection Engine & Local Segmentation (`SAM 2` + Classic Tools)**
   - Implement classic selection tools: Rectangular/Elliptical Marquee, Freehand/Polygonal Lasso, Magic Wand (flood-fill in Lab color space), Feather/Expand/Contract morphological ops, and soft brush mask painting.
   - Integrate **SAM 2 (`sam2.1_hiera_small`)** and **RMBG-2.0** via ONNX Runtime / ComfyUI so clicking or boxing an object generates a smooth anti-aliased selection mask in <200 ms locally.

4. **Step 4: Local AI Tool Pipelines (Fill, Remove, Upscale, Relight)**
   - Build an `AiImageToolRunner` service that takes `{ documentSnapshot, activeLayerId, selectionMask, tool, params }`:
     - **Remove (`LaMa`):** Crops selection + 64 px context, runs LaMa ONNX/ComfyUI, inserts masked patch layer.
     - **Generative Fill / Outpaint (`Flux.1 Fill` / `SDXL Inpaint`):** Crops selection + 128 px context (or expands canvas bounds for Outpaint), sends prompt + feathered mask + optional ControlNet guide, streams step previews onto the canvas, and commits the final masked raster layer.
     - **Upscale (`Real-ESRGAN` / `SUPIR`):** Runs 512×512 overlapping tile upscaling (`2x` or `4x`) and creates an upscaled document/layer without VRAM spikes.
     - **Relight (`IC-Light`):** Extracts foreground via RMBG-2.0/mask, synthesizes directional light map from user's on-canvas light-direction widget or text prompt, and outputs a relit foreground layer with blend mode controls.

5. **Step 5: Cross-Device Editor UI & Agent Tool Bridge**
   - Build the responsive React canvas workspace (Electron desktop + mobile phone touch gestures: two-finger pan/zoom/rotate, Apple Pencil / stylus pressure sensitivity via Pointer Events `pressure` & `tiltX/Y`).
   - Expose editor actions as KesherAI Agent tools (`editor.select_subject`, `editor.generative_fill`, `editor.remove_object`, `editor.add_adjustment_layer`, `editor.relight`) so users can also edit via natural language in chat.

---

## 5. Recommended Languages & Runtimes by Component

- **GPU Compositor & Adjustment Shaders:** **TypeScript + WebGL2 / WebGPU (GLSL / WGSL)** running directly inside Electron's Chromium GPU process and mobile WebView/Capacitor. Achieves native GPU frame rates with zero cross-process texture readback overhead and 100% shared code between desktop and phone.
- **Tiled Pixel Engine, Selection Morphology & `.kesherimg` Codec:** **Rust compiled to WebAssembly (`wasm-pack`) + `SharedArrayBuffer`** (or native `napi-rs` on desktop) for fast flood-fill Magic Wand, Gaussian mask feathering, Marching Ants contour extraction, and LZ4 tile compression (~25 MB RSS).
- **Local AI Model Execution (`SAM 2`, `LaMa`, `Real-ESRGAN`, `Flux Fill`, `IC-Light`):** **Python headless ComfyUI worker** (for full diffusion/ControlNet/Flux/IC-Light ecosystem compatibility, matching Krita AI Diffusion) paired with **ONNX Runtime (`onnxruntime-node` / `onnxruntime-web`)** for instant <200 ms local `SAM 2` segmentation and `LaMa` object removal without starting a full diffusion pipeline.

---

## 6. Sources

1. **Krita AI Diffusion GitHub Repository (`Acly/krita-ai-diffusion`):** https://github.com/Acly/krita-ai-diffusion
2. **Krita AI Diffusion Official Documentation (`docs.interstice.cloud`):** https://docs.interstice.cloud/
3. **Krita Official Documentation — Color Management, Layers & Masks:** https://docs.krita.org/en/general_concepts/colors/color_managed_workflow.html
4. **Krita Source Code Mirror (`KDE/krita` — Tiled Pixel Engine):** https://github.com/KDE/krita
5. **Photopea Official Web Application:** https://www.photopea.com/
6. **Photopea Technical Blog & WebGL Architecture Notes:** https://blog.photopea.com/
7. **Photopea Learning & Tool Documentation:** https://www.photopea.com/learn/
8. **Affinity Photo Official Product & Technical Overview:** https://affinity.serif.com/en-us/photo/
9. **Affinity Photo 2 Official Documentation (Live Filters, Adjustment Layers & Selection Refinement):** https://affinity.help/photo2/
10. **ComfyUI Official GitHub Repository (`comfyanonymous/ComfyUI`):** https://github.com/comfyanonymous/ComfyUI
11. **Meta Segment Anything 2 (`facebookresearch/sam2`):** https://github.com/facebookresearch/sam2
12. **BRIA RMBG-2.0 Background Removal Model (`briaai/RMBG-2.0`):** https://huggingface.co/briaai/RMBG-2.0
13. **LaMa: Resolution-robust Large Mask Inpainting (`advimman/lama`):** https://github.com/advimman/lama
14. **Black Forest Labs — Flux.1 Fill Inpainting/Outpainting (`black-forest-labs/FLUX.1-Fill-dev`):** https://huggingface.co/black-forest-labs/FLUX.1-Fill-dev
15. **IC-Light: Imposing Consistent Light for Image Relighting (`lllyasviel/IC-Light`):** https://github.com/lllyasviel/IC-Light
16. **Real-ESRGAN Practical Image Restoration & Upscaling (`xinntao/Real-ESRGAN`):** https://github.com/xinntao/Real-ESRGAN

Tasks:
- [L] Build `@kesherai/image-core` sparse 256×256 copy-on-write tile store, `.kesherimg` project format, and WebGL2/WebGPU RGBA16F compositor supporting raster layers, masks, 16 blend modes, and live adjustment layers (Curves, Levels, HSL, Exposure).
- [M] Implement selection tools (Marquee, Lasso, Lab Magic Wand, mask brush, Gaussian feathering) and integrate local `SAM 2` / `RMBG-2.0` ONNX inference for one-click subject/object masking.
- [M] Implement `LaMa` fast local object removal and `Real-ESRGAN` tiled 2x/4x upscaling outputting non-destructive masked layers.
- [L] Wire local ComfyUI / `diffusers` pipelines for selection-cropped `Flux.1 Fill` / `SDXL` generative fill/outpaint and `IC-Light` directional subject relighting with progressive canvas preview streaming.
- [M] Build the responsive desktop + mobile touch/stylus editor UI and expose `editor.*` tools to KesherAI's chat/coding agents.

## Sources

- [Krita AI Diffusion GitHub Repository](https://github.com/Acly/krita-ai-diffusion)
- [Krita AI Diffusion Documentation](https://docs.interstice.cloud/)
- [Krita Official Documentation — Color Management & Layers](https://docs.krita.org/en/general_concepts/colors/color_managed_workflow.html)
- [Krita Source Code Mirror (KDE/krita)](https://github.com/KDE/krita)
- [Photopea Official Web Application](https://www.photopea.com/)
- [Photopea Technical Blog](https://blog.photopea.com/)
- [Photopea Learning & Tool Reference](https://www.photopea.com/learn/)
- [Affinity Photo Official Overview](https://affinity.serif.com/en-us/photo/)
- [Affinity Photo 2 Official Documentation](https://affinity.help/photo2/)
- [ComfyUI GitHub Repository](https://github.com/comfyanonymous/ComfyUI)
- [Meta Segment Anything 2 (SAM 2) GitHub Repository](https://github.com/facebookresearch/sam2)
- [BRIA RMBG-2.0 Model Card (Hugging Face)](https://huggingface.co/briaai/RMBG-2.0)
- [LaMa Large Mask Inpainting GitHub Repository](https://github.com/advimman/lama)
- [Black Forest Labs FLUX.1-Fill-dev (Hugging Face)](https://huggingface.co/black-forest-labs/FLUX.1-Fill-dev)
- [IC-Light Image Relighting GitHub Repository](https://github.com/lllyasviel/IC-Light)
- [Real-ESRGAN GitHub Repository](https://github.com/xinntao/Real-ESRGAN)

## Tasks

- L: Build `@kesherai/image-core` sparse 256×256 copy-on-write tile store, `.kesherimg` project format, and WebGL2/WebGPU RGBA16F compositor supporting raster layers, masks, 16 blend modes, and live adjustment layers (Curves, Levels, HSL, Exposure). (done when: Editor renders a 4K 10-layer document with active masks, blend modes, and live Curves/HSL adjustment layers at >=60 fps with working Undo/Redo and `.kesherimg` save/load.)
- M: Implement selection tools (Marquee, Lasso, Lab Magic Wand, mask brush, Gaussian feathering) and integrate local `SAM 2` / `RMBG-2.0` ONNX inference for one-click subject/object masking. (done when: Marquee, Lasso, Magic Wand, mask brush, and one-click `SAM 2` / `RMBG-2.0` subject selection produce smooth feathered layer masks locally in under 300 ms.)
- M: Implement `LaMa` fast local object removal and `Real-ESRGAN` tiled 2x/4x upscaling outputting non-destructive masked layers. (done when: Selecting an object and running Remove (`LaMa`) or Upscale (`Real-ESRGAN`) inserts a clean non-destructive layer without modifying base pixels or exceeding VRAM limits.)
- L: Wire local ComfyUI / `diffusers` pipelines for selection-cropped `Flux.1 Fill` / `SDXL` generative fill/outpaint and `IC-Light` directional subject relighting with progressive canvas preview streaming. (done when: Generative Fill, Outpaint (`Flux.1 Fill` / `SDXL`), and Relight (`IC-Light`) crop around the active selection, stream step previews, and commit an aligned masked layer.)
- M: Build the responsive desktop + mobile touch/stylus editor UI and expose `editor.*` tools to KesherAI's chat/coding agents. (done when: Editor UI adapts cleanly to desktop mouse/pen and phone touch gestures, and chat agents can invoke `editor.*` tools to modify layers and masks.)

## Language and weight

- **GPU Layer Compositor & Adjustment Shader Engine (TypeScript + WebGL2 / WebGPU or Rust `wgpu`):** WebGL2/WebGPU fragment shaders execute non-destructive blend modes (Normal, Multiply, Screen, Overlay, Soft Light, Color Dodge, Luminosity), alpha/vector masks, and real-time adjustment layers (Levels, Curves, HSL, Exposure, Color Balance, LUTs) at 60–120 fps on 4K–8K canvases in both Electron (desktop) and mobile WebView/Capacitor without duplicating pixel buffers. Memory footprint: ~80–180 MB GPU VRAM for a 4K 8-layer RGBA16F document; <4 ms per frame render. Measure frame time at 4K with 10 active adjustment/mask layers first.
- **Tiled Pixel Store & Non-Destructive History Stack (Rust + WASM or TypeScript + `SharedArrayBuffer`):** Sparse 256×256 tile pyramid (inspired by Krita's tile engine and Affinity's mipmap blocks) keeps undo/redo snapshots near-zero-cost (copy-on-write dirty tiles only) and exports flattened/cropped regions to local AI pipelines in <30 ms. Measure undo memory growth over 50 brush/mask strokes first.
- **Local AI Inference Backend (Python ComfyUI / `diffusers` subprocess or C++ `stable-diffusion.cpp` / ONNX Runtime):** Runs Flux.1 Fill / SDXL Inpainting (generative fill), LaMa / MiGan (object removal), Real-ESRGAN / SwinIR / SUPIR (upscale), and IC-Light (relighting) on local GPU/NPU via HTTP/WebSocket RPC, streaming progressive preview tiles back to the canvas layer stack. Measure cold model load time and peak VRAM usage first.
