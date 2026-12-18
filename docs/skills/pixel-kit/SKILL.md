---
name: pixel-kit
description: "For KesherAI's game agents: make pixel-art game assets with sprite stacking (fake 3D from slices) and pixel effects (outline, palette + dither, hit flash) using plugins/pixel-kit; use when a game needs pixel sprites that turn, or pixel-style effects."
---

# Pixel kit for game agents

The code is in `plugins/pixel-kit/ui/` (`stack.js`, `fx.js`); the demo is `ui/demo.html`; the performance note is
in `plugins/pixel-kit/README.md`. It is optional: copy the two files into the game, do not make the core depend on it.

## When to use it
- A top-down or 3/4 pixel game where objects (cars, houses, ships, props) must turn to any angle: sprite stacking.
- Pixel-style feedback: a crisp outline, a fixed palette (a retro look, or to unify mixed assets), a hit flash.
- Not for: smooth hi-res art, or hundreds of turning objects per frame in JS (use the engine's GPU path, see below).

## Making a stacked sprite
1. Get layers, bottom first, all the same size (16×16 or 32×32 is the usual size):
   - from a slice strip (slices side by side, bottom on the left): `sliceSheet(sheetImageData, 16)`;
   - or from code: `voxelLayers(16, 12, (x, y, z) => z < 4 ? [200, 160, 90] : null)` (see `cottage()`).
2. One frame: `renderStack(layers, angle, spacing = 1, tilt = 0.7)` returns an RGBA image; its feet are the bottom
   centre (`stackSize` gives the size before drawing).
3. Cache frames per angle step (32–64 steps) instead of rendering every frame.

## Effects
- `palette(img, PALETTE, 32)`: nearest palette colour with an ordered (Bayer) dither; ordered so moving sprites do not
  shimmer. Pass the game's own palette (4–16 colours).
- `outline(img, [r, g, b])`: one-pixel outline around the silhouette (run after `palette`).
- `flash(img, amount)`: hit flash; fade `amount` from 1 to 0 over ~100–160 ms, white for a hit, red for damage.
- All return a new image and never change their input.

## Drawing at pixel scale
- Draw the game at a low resolution (e.g. 320×180) into a canvas; scale it with CSS `image-rendering: pixelated`
  and whole-number factors. Round positions to whole pixels.
- Many objects: sort by the screen y of the feet, draw back to front.

## In Godot
- Export the turned frames (or the layers) as PNG from the kit and import them with filter off (Nearest).
- Live turning in Godot: one `Sprite2D` per layer under a `Node2D`, each `offset.y = -k * spacing`, all with the same
  `rotation`; the outline/flash can be a small CanvasItem shader instead of `fx.js`.

## Rules
- Keep the kit optional and the files small; no new dependencies without asking Roee.
- A third-party pixel library goes under `plugins/pixel-kit/ui/vendor/<name>/` with its LICENSE kept and its version
  pinned in the README (MIT notices stay).
- Check the look in the demo (`ui/demo.html`) before using a new effect order or palette in a game.
