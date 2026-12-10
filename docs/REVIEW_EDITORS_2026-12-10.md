# Editor Code Review: 9-10 December 2026

Review of editor tools merged on 9-10 Dec: image-liquify, image-export, sound-align, sound-effect, sound-master, model-unwrap, model-solidify. Video editor tools were not present in `packages/core/src` at time of review (only test file exists).

## Findings

### image-liquify-tools.ts

- **Line 45**: `nums` array validation uses `Number()` coercion which accepts strings like `"123"` but also converts `null` to `0`. A stroke with `x: null` would pass `Number.isFinite(0)` and be treated as valid coordinate 0. Low risk since schema requires number type, but defensive check could reject non-number types explicitly.
- **Line 47**: Radius bounds check `Number(o.radius) < 1` allows radius exactly 1, which is correct per schema "1-200". No bug.
- **Line 66**: Returns "Nothing changed" when `api.liquifyStrokes` returns 0 used strokes. This is correct behavior, not a bug.
- **Design decision**: MAX_TEXTURE_PIXELS limit (~4096x4096) is enforced twice (lines 58 and 64). The second check after decode is redundant if imageSize always matches decoded dimensions, but serves as defense-in-depth. Keep.

### image-export-tools.ts

- **Line 44**: `sharp(bytes).extract(...).resize(...)` chain does not validate that `plan.sx + plan.sw <= source width` or `plan.sy + plan.sh <= source height`. If `planExport` computes an invalid crop region, sharp throws at runtime. The error is caught at line 85 and returned as "Not exported: ...", so no crash, but the user sees a generic message rather than "preset produced invalid crop for this image size".
- **Line 67**: When `asked` is empty and `customs` is empty, lists available presets. Correct.
- **Line 80**: `api.presetById(id)!` uses non-null assertion. Safe because `ids` came from `cleanPresetIds` which filters to known ids, but fragile if `cleanPresetIds` ever changes contract.
- **Design decision**: JPEG background defaults to white (#ffffff). Reasonable for social media exports. Not a bug.

### sound-align-tool.ts

- **Line 45**: Rejects `ms === 0` with "Nothing to do". Correct; aligning by 0 ms is a no-op.
- **Line 54**: `Math.round((ms / 1000) * pcm.rate)` converts ms to samples. For negative ms, this produces negative sample offset which `moveSound` should handle by trimming the start. Correct.
- **Line 55**: Checks `channels[0]?.length` after move. If move truncates entire sound, returns error. Correct edge case handling.
- **Line 58**: Target path validation rejects existing files (`stat(target).then(() => true, () => false)`). This prevents overwriting but also prevents writing to a path where a directory exists with same name. Acceptable trade-off.
- **Potential issue**: Line 54 passes `pcm.rate` as third argument to `moveSound` but the `AlignApi` interface (line 16) declares `moveSound(channels, samples, rate)`. The parameter name `samples` suggests it expects sample count, not rate. However the implementation likely uses rate internally. Without reading the plugin's overdub.js, cannot confirm. Flag for verification.

### sound-effect-tool.ts

- **Line 47**: Deduplicates effect names with `new Set()`. This means requesting `["compress", "compress"]` applies compress once. Documented behavior ("a repeated name once" in EffectResult comment). Design decision, not bug.
- **Line 52**: `sec(input.end, len / pcm.rate)` defaults end to sound length when not provided. Correct.
- **Line 52**: `Math.min(len, Math.round(...))` clamps to valid range. Prevents out-of-bounds access. Correct.
- **Line 59**: Skips "widen" on mono sounds with note. Correct.
- **Line 62**: Filters applied list to exclude skipped widen. Correct.

### sound-master-tool.ts

- **Line 58**: Width validation checks `pcm.channels.length !== 2` before mixing. Correct.
- **Line 63**: `widthPct / 100` converts percent to fraction. If user passes 200 (twice as wide), becomes 2.0. Matches description "200 = twice". Correct.
- **Line 141-142**: Loads mixer.js and automation.js via dynamic import, then reads globals `KMixer` and `KAuto`. Fragile pattern: relies on side effects of imports populating globalThis. If either module fails to load or changes export structure, tool breaks silently. The `load` function does not validate that `g.KMixer` and `g.KAuto` exist before returning. Should add null checks.
- **Design decision**: Fixed values (`ceilingDb`, `widthPct`, `chorusPct`) override automation lanes. Not documented which takes precedence if both provided. Current code uses fixed value when defined, ignores lane. Acceptable but could surprise users.

### model-unwrap-tool.ts

- **Line 85**: Default angle logic: `o.points?.length ? 0 : 66`. When seamPoints provided without explicit angle, disables angle-based seams. Documented ("0 = only the seamPoints"). Correct.
- **Line 100**: Relax op skips meshes where `r.improved` is false. Returns "already even" note. Correct.
- **Line 107**: Iterates `o.points ?? []` but each pair `[a, b]` is validated with `if (!a || !b) continue`. Does not validate that a and b are arrays of length 3 with finite numbers. The tool's run function (lines 207-209) validates this before calling unwrapGlb, so safe. Defense in depth.
- **Line 135**: After unwrap, optionally relaxes with `o.iterations`. Uses result only if `x.improved`. Correct.
- **Line 148**: Packs seams using new corner count `n` and index length. Correct remapping.
- **Line 160**: Computes weighted average stretch. Division by `weight` guarded by ternary. Correct.
- **Line 211**: Default iterations for relax is 40 when not specified. Matches description. Correct.

### model-solidify-tool.ts

- **Line 33**: Validates thickness > 0 and finite. Correct.
- **Line 45**: Skips skinned or animated meshes. Checks both `n.skin !== undefined` and `animated.has(i)`. Correct.
- **Line 52**: Triangle limit check uses `api.LIMITS.tris`. Divides vertex/index count by 3 to get triangle count. Correct for indexed geometry; for non-indexed, `src.positions.length / 3 / 3` gives triangles. Correct.
- **Line 56**: Applies solidified primitives back with `w.setPrim`. Accumulates stats. Correct.
- **Line 98**: Passes `Number(input.thickness)` without re-validation. The schema requires number type, and solidifyGlb validates again at line 33. Safe.
- **Design decision**: Outward flag defaults to false (skin inside). Matches Blender's default. Not a bug.

## Bugs to Fix

### sound-master-tool.ts: Missing null check on global loads (line 141-142)

The `load` function assumes `globalThis.KMixer` and `globalThis.KAuto` exist after importing the plugin modules. If the modules fail to populate globals (version mismatch, load error), the tool returns an object with undefined methods, causing runtime errors later. Add validation:

```typescript
const g = globalThis as unknown as { KMixer?: { mixTracks: ... }; KAuto?: Pick<MasterApi, "fromUser"> };
if (!g.KMixer?.mixTracks || !g.KAuto?.fromUser) throw new Error("Sound editor mixer or automation module did not load");
```

**Status**: Clear bug. Fix with test.

## Design Decisions (No Change Needed)

1. **image-export-tools.ts line 44**: Sharp extract/resize may throw on invalid crop; caught generically. Could provide better error message but not broken.
2. **sound-effect-tool.ts line 47**: Duplicate effect names deduplicated. Documented behavior.
3. **sound-master-tool.ts**: Fixed values vs automation lane precedence undocumented. Current behavior (fixed wins) is reasonable.
4. **model-unwrap-tool.ts line 85**: Angle defaults to 0 when seamPoints provided. Documented.
5. **model-solidify-tool.ts**: Outward defaults to false. Matches industry convention.

## Not Reviewed

- `video-edit-tools.ts`: File not found in `packages/core/src`. Only `video-edit-tools.test.ts` exists. Video editor tools may be implemented elsewhere or pending merge.
- Plugin UI files (`plugins/*/ui/*.js`): Browser-side code not reviewed in this pass. Tool-layer bugs prioritized.

## Next Steps

1. Fix sound-master-tool.ts null check with test.
2. Run typecheck and eslint on changed files.
3. Investigate video-edit-tools location if needed.