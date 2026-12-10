# Review: Editor Code Merged 9–10 Dec 2026

Reviewed: `packages/core/src/video-edit-tools.ts`, `sound-effect-tool.ts`, `sound-master-tool.ts`, `sound-align-tool.ts`, `model-unwrap-tool.ts`, `model-solidify-tool.ts`, `image-liquify-tools.ts`, `image-export-tools.ts`.

## Bugs Found

### video-edit-tools.ts

- **L40, L75–81**: Module-level `cutting` flag is shared across all chats and never reset on process reuse. A second concurrent chat that calls any video tool while another is cutting gets `"Another video is being cut"` even though they are unrelated workspaces. Should be per-workspace or removed (FFmpeg itself serialises safely).
- **L59**: `seconds > 0.2` rejects very short but valid clips (e.g. a 0.15 s GIF-like clip). The threshold should match `MIN_SOURCE` used elsewhere (line 422) or be documented as intentional.
- **L105, L107**: Rounding `a` and `b` to ms with `Math.round(x * 1000) / 1000` can produce a segment whose `from === to` when `a` or `seconds - b` is just under 0.05 s but above the 0.1 s guard. Downstream `cutVideo` may receive a zero-length segment. Add `if (to > from)` before pushing.
- **L317**: `deg % 90 !== 0` fails for negative turns like `-90` because `-90 % 90 === 0` is true in JS, but the spec says "-90 also works". The check is actually fine; however `cleanOrient` receives the raw `deg` and must normalise — verify `video-orient.ts` handles negatives (not checked here; listed as open).
- **L357**: When all four side trims sum to ≥ 1 (e.g. left=60, right=60), `rect.w` or `rect.h` becomes ≤ 0 and is passed to `cleanCrop`. If `cleanCrop` does not reject it, FFmpeg receives an invalid crop. Add a guard: `if (rect.w <= 0 || rect.h <= 0) return { output: "The trim values remove the whole picture." };`.

### sound-align-tool.ts

- **L54**: `Math.round((ms / 1000) * pcm.rate)` converts ms to samples. For `ms = 1` and `rate = 48000` this gives 48 samples, correct. But for `ms = -1` it gives -48, and `moveSound` receives a negative sample count. The API contract of `moveSound` is not validated here; if it expects unsigned, this is a bug. At minimum, document that `moveSound` must handle negative shifts.
- **L55**: `channels[0]?.length` check after `moveSound` — if `moveSound` returns an empty array (no channels), `channels[0]` is undefined and the optional chain returns undefined, which is falsy, so the error fires. Correct behaviour, but the message "Nothing would be left" is misleading when the real cause is an API failure. Distinguish the two cases.

### sound-effect-tool.ts

- **L52**: `sec(input.end, len / pcm.rate)` — when `input.end` is exactly `len / pcm.rate`, `b` equals `len`. When `input.end` is slightly larger due to float rounding, `b` is clamped to `len` by `Math.min`. This is correct. However, when `input.start` equals `input.end` after rounding, `b <= a` fires and the user gets "the stretch is empty". A 1-sample stretch at high sample rates could round to the same sample. Consider `b < a` instead of `b <= a` to allow single-sample stretches, or document the minimum.
- **L59**: `widen` is skipped on mono with a note, but the effect is still listed in `applied` filter at line 62. The filter correctly excludes it. No bug, but the note is appended to the output even when other effects succeeded, which may confuse the model. Design decision; listed below.

### sound-master-tool.ts

- **L58**: Width check `(auto.width || widthPct !== undefined) && pcm.channels.length !== 2` — if `auto.width` is an empty array (truthy? no, `[]` is truthy in JS), this would incorrectly reject mono. But `fromUser` returns `[]` for empty input, and `[]` is truthy. **Bug**: `!!auto.width` should be `auto.width.length > 0`. Same pattern may exist in other lanes but only width has the stereo constraint.
- **L63**: `widthPct / 100` — if `widthPct` is 0 (mono), this passes `width: 0` to `mix`. Confirm `mix` treats 0 as mono and not as "no change". Listed as open.

### model-unwrap-tool.ts

- **L85**: Default angle logic `o.angle === undefined ? (o.points?.length ? 0 : 66) : o.angle` — when the user passes `angle: 0` explicitly with no points, the condition is false and 0 is used. Correct. But when `angle: 0` with points, 0 is also used, meaning only point-based seams. This matches the spec. No bug.
- **L107**: `for (const [a, b] of o.points ?? [])` — destructuring assumes each pair has exactly 2 elements. The tool input validation at line 208 checks `pair.length === 2`, so this is safe. No bug.
- **L133**: `api.unwrapBySeams(mesh, [...seams], ...)` — if `seams` is empty and `autoCut` is not set, the API may fail or return no islands. The result's `islands` and `cut` would be 0, and the output says "0 edges cut open by itself", which is confusing. Add a guard: if no seams and op is unwrap, suggest using `angle` or `seamPoints`.

### model-solidify-tool.ts

- **L52**: Triangle limit check `(src.index?.length ?? src.positions.length / 3) / 3 > api.LIMITS.tris` — for indexed meshes, `index.length / 3` is correct. For non-indexed, `positions.length / 3` gives vertex count, not triangle count. Non-indexed triangle meshes have `positions.length / 3 / 3` triangles. **Bug**: should be `(src.index?.length ?? src.positions.length / 3) / 3` only when indexed; for non-indexed: `src.positions.length / 9`. Fix:
  ```ts
  const tris = src.index ? src.index.length / 3 : src.positions.length / 9;
  if (tris > api.LIMITS.tris) { ... }
  ```
- **L56**: `prims.forEach((p, i) => { w.setPrim(p, made[i]!) })` — if `made.length < prims.length` (because an earlier prim failed and `fine = false` broke the loop), `made[i]` is undefined and `!` asserts. The `!fine || !made.length` guard at line 55 prevents this. No bug, but the assertion is fragile.

### image-liquify-tools.ts

- **L47**: Radius validation `Number(o.radius) < 1 || Number(o.radius) > api.MAX_RADIUS` — re-reads `o.radius` as Number instead of using the already-parsed `nums[2]`. If `o.radius` was a string like "1.5", `Number(o.radius)` is 1.5, which is fine. But if it was already parsed into `nums`, this is redundant. Not a bug, just inconsistent. Use `nums[2]` for clarity.
- **L51**: `repeat` is passed through without validation. The schema says 1–20, but the code does not clamp or reject out-of-range values. Add: `if (o.repeat !== undefined) { const r = Number(o.repeat); if (!Number.isFinite(r) || r < 1 || r > 20) return { output: "repeat is 1-20." }; }`.

### image-export-tools.ts

- **L80**: `api.presetById(id)!` — the `!` asserts the preset exists. Since `ids` came from `cleanPresetIds` which filters to known presets, this is safe. No bug.
- **L85**: `render` failure returns immediately with the error, abandoning any already-exported sizes. If the first preset succeeds and the second fails, the user gets no output and no partial results. Consider collecting successes and reporting failures at the end. Design decision; listed below.

## Edge Cases Not Handled

- **video-edit-tools.ts L69**: `newOutput` loops with `existsSync` to find a free name. Under concurrent calls, two tools could get the same name between the check and the write. The `cutting` flag mitigates this for video tools, but `newOutput` is also used by chapters which bypasses `runCut`. Race condition on chapters.
- **sound-align-tool.ts L58**: Target path check `await stat(target).then(() => true, () => false)` rejects if the file exists. This prevents overwriting, but also prevents writing to a path where a directory of the same name exists. Acceptable.
- **model-unwrap-tool.ts L70**: `json.buffers ??= [{ byteLength: 0 }]` — if the GLB has no buffer at all (valid? unlikely), this creates one. Subsequent writes assume buffer 0 exists. Safe.
- **image-liquify-tools.ts L58**: Size check uses `MAX_TEXTURE_PIXELS` (about 4096²) but the decoded pixel buffer at line 64 checks again. Double-check is fine.

## Design Decisions (Not Changed)

- Video tools use a module-level mutex (`cutting`). Intentional to match the editor's single-export behaviour, but should be documented or scoped.
- Sound effects append notes about skipped effects to the success message. Keeps the model informed but makes parsing harder.
- Export image aborts on first render failure rather than returning partial results. Simpler error handling but loses work.
- Liquify `repeat` parameter is unvalidated in code (schema-only). Relies on model compliance.
- Model unwrap default angle depends on presence of `seamPoints`. Documented in description but not in error messages.

## Open Items

- Verify `video-orient.ts` normalises negative `turn` values.
- Verify `mix` in sound-master treats `width: 0` as mono.
- Check `moveSound` API contract for negative sample counts.
- Race condition in `newOutput` for concurrent chapter exports.

## Files Reviewed

- `packages/core/src/video-edit-tools.ts` (449 lines)
- `packages/core/src/sound-effect-tool.ts` (128 lines)
- `packages/core/src/sound-master-tool.ts` (146 lines)
- `packages/core/src/sound-align-tool.ts` (80 lines)
- `packages/core/src/model-unwrap-tool.ts` (226 lines)
- `packages/core/src/model-solidify-tool.ts` (106 lines)
- `packages/core/src/image-liquify-tools.ts` (110 lines)
- `packages/core/src/image-export-tools.ts` (131 lines)