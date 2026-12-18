# Pixel kit (optional KesherAI plugin)

Pixel-art tools for KesherAI's game agents: **sprite stacking** ("fake 3D": a pile of flat slices drawn turned and
lifted, so an object can turn freely with no 3D engine) and **pixel effects**. It is a side tool: nothing in the core
loads it, and a game copies the two small files it needs into its own project.

- `ui/stack.js`: `sliceSheet` (cut a slice strip, e.g. a MagicaVoxel slice export, into layers), `voxelLayers` (build
  layers from a voxel function), `renderStack(layers, angle, spacing, tilt)` (one turned frame), `stackSize`, and the
  demo model `cottage()`.
- `ui/fx.js`: `outline` (one-pixel outline), `palette` (nearest palette colour with a 4×4 ordered Bayer dither),
  `flash` (hit flash), `blank`, and an 8-colour `PALETTE`.
- `ui/demo.html` + `ui/demo.js`: the demo scene: one stacked cottage (16×16, 14 layers) turning, with the three effects
  switched on and off; drag to turn it, tap for a hit flash. The page shows the effects' cost per frame.

All functions are pure, on `{ width, height, data }` RGBA buffers (the shape of a canvas `ImageData`), so they run in a
page, a worker, a Godot/web export's JS side or a node test the same way. The agent instructions are the skill
`docs/skills/pixel-kit/SKILL.md`.

## Performance

- **Turning a stack costs about (width × height of the frame) × layers × spacing pixel look-ups.** The cottage is
  ~25×33 px × 14 layers ≈ 12k look-ups: well under a millisecond on a desktop CPU and a few ms on a slow phone.
  A 32×32×32 model with spacing 2 is ~45×64×64 ≈ 185k look-ups: fine for a few on screen, not for hundreds.
- **Cache the turned frames.** An object seen from 32–64 angles is the usual budget (the demo caches 64); after
  that a frame costs one copy. Pre-render the angles at load (or in a worker) for many objects.
- **Effects are one pass each over the frame** (outline reads 4 neighbours; palette compares with each palette
  colour, so 8 colours ≈ 8 distance checks a pixel). On sprite-sized frames that is far under 1 ms; do not run them on
  a full 1080p screen per frame in JS: draw at the low game resolution (e.g. 320×180) and let CSS scale up with
  `image-rendering: pixelated`, or move the full-screen pass to a shader.
- **Order matters for looks and cost:** palette first, then outline (so the outline colour stays exact), flash last
  and only while it lasts (~100–160 ms).
- **Many objects:** depth-sort by the screen y of their feet, draw back to front. For hundreds of stacks, use the
  engine's own GPU path (Godot: one `Sprite2D` per layer with an offset, or a shader) and keep this kit for making
  and previewing the assets.

Not measured on hardware yet: the numbers above are counted look-ups, not timings; the demo prints the real
effects time per frame.

## Licence and notices

All the code here is written for KesherAI (the repository's licence); no third-party code is copied in. If a
third-party pixel library (for example the MIT-licensed pixelfx) is added later: put it under `ui/vendor/<name>/`
with its `LICENSE` file kept as is, pin the exact version (and commit) in a line here, and keep it optional.
