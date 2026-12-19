---
name: blueprint-plan-to-3d
description: "Turn a sketch or floor plan into a 3D building in Blender (a plan-to-3D archviz pipeline) and export it to Unreal and Unity, with every part a named, stage-tagged object. Use for plan/sketch/floor-plan → 3D house/building, archviz stills, or a build-up film. Shares one Blender / Forma pipeline with AnyMachine (r-128) and Forma (r-132). No core change; no mandatory dependency (Blender + ffmpeg are optional, on E: for this tool only)."
---

# Blueprint: plan / sketch → 3D building in Blender

Roee approved 15.12 23:05. Source: github.com/Nyxera0x/blueprint (MIT code, CC0 Poly Haven materials). The research is
in docs/RESEARCH_LOG.md (2026-12-19, Game engines 11). One Blender / Forma pipeline shared with r-20261215-128 (AnyMachine)
and r-20261215-132 (Forma). The runner is a thin client of the PC's Blender, so it works from the phone over remote.

## What this skill is and is not

- It is a **how-to for the agent** (Claude, Codex, GhostCLI, a helper): the model writes one Blender script, a runner
  executes it headless, and the agent checks the result against the references. There is no dedicated core tool; the
  agent uses the shell (run_command) for Blender/ffmpeg and the engine tools for the import check. No core change.
- **No mandatory dependency.** Blender and ffmpeg are optional and live on E: for this tool only. If Blender is missing,
  the skill produces the script and the JSON and tells Roee to install them (offer_install); it does not install itself.

## Before you build: check the tools (one line, then act)

1. Blender: `where blender` on Windows, `command -v blender` elsewhere, else look on E: (`E:\Program Files\Blender Foundation\...`).
   If none: `offer_install` Blender, then stop and wait for Roee. Do not run pip, do not install torch.
2. ffmpeg: `where ffmpeg` / `command -v ffmpeg`. Same rule.
3. The CC0 materials cache lives on E: (e.g. `E:\KesherAI\blueprint\materials`); download Poly Haven CC0 textures once
   and cache them there. Nothing else leaves the PC except what Roee allows.

## The pipeline (numbers first, then geometry)

1. **Numbers before geometry.** From the sketch / floor plan / up to 3 references, write down a JSON first: rooms
   (name, width, depth, height), walls (thickness, height, which rooms they bound), openings (doors, windows: width,
   height, sill, which wall), and the scale (metres). This is more reliable than any CV wall-detection model on a messy
   hand scan (research: numbers-first, leave a trained detector). The model edits this one JSON; there is no live
   parametric editor.
2. **One Blender script, every part a separate object.** The script (`bpy`, Blender's own interpreter, no pip) builds
   each part as its own object named `BP_<stage>_<part>` and sets a custom property `obj["stage"]`. The stages are:
   `massing | walls | openings | roof | interior | site | props`. Every dimension comes from the JSON, never hard-coded.
3. **Run it headless.** `blender -b -P build.py -- --plan plan.json --out out.blend` (the runner passes `--` args).
4. **Stills vs the references, fix loop.** Render a few stills (EEVEE for the fast passes, a short Cycles pass for the
   hero shot), lay them next to the references, fix the numbers in the JSON, re-run. Target: one 1920×1080 EEVEE still
   on an 8 GB GPU in under 10 s.
5. **Build-up film.** Reveal the stage-tagged objects in order (massing → walls → roof → interior → props) and render a
   short film (24 fps, ~6 s) with a voiceover; ffmpeg stitches the frames and mixes the sound. Target: under 60 s to render.

## The stage tag (the contract the engines read)

The stage tag is the one discipline we take from parametric tools and keep through export, so Unreal/Unity can group by
stage (same idea as "every part is a named object with parameters", no live editor):

- **Object name:** `BP_<stage>_<part>`, e.g. `BP_walls_livingroom-north`, `BP_roof_main`.
- **Custom property:** `obj["stage"] = "<stage>"` (one of the seven above). Set it in the script with
  `obj["stage"] = "walls"` so it is written into the file, not just the name.
- Keep the seven stage names exact; the engine importer and the build-up film both key on them.

## Export: GLB / FBX with parts and stage tags kept

- Export from Blender with the parts as separate objects and the `stage` custom property carried through:
  - **GLB:** `bpy.ops.export_scene.gltf(filepath=..., export_format='GLB', export_apply=True, export_extras=True)`.
    The `stage` custom property is saved as the glTF `extras`, so the importer can read it back per node.
  - **FBX:** `bpy.ops.export_scene.fbx(filepath=..., object_types={'MESH','EMPTY'}, use_mesh_modifiers=True,
    add_leaf_bones=False)`. FBX has no free custom-property field, so the stage travels in the object **name**
    (`BP_<stage>_<part>`); the importer parses the name.
- After export, **check the tags survived** before you call it done: read the exported file (GLB: the `nodes[].extras.stage`
  / `nodes[].name`; FBX: the node names) and confirm every part carries its stage and every stage in the JSON is present.
- Then the **engine import check** (task 3): import the GLB (Unreal and Unity) and confirm the parts and stages come in.
  Unity: `unity_script_eval` to load the GLB and list the object names / custom properties. Unreal: `unreal_python` to
  import the GLB/FBX and list the imported actors. Close the editor when done. This check waits for Blender + the engine
  editors to be available on the PC.

## Shared pipeline with AnyMachine (r-128) and Forma (r-132)

The same three pieces — the numbers JSON, the tagged-object Blender script, and the GLB/FBX export — are the shared core
of the side app. AnyMachine and Forma reuse them; do not fork the naming or the stage list, or the engines and the film
break. The side app is a phone-over-remote client of this pipeline on the PC (no core change, no mandatory dependency).

## Check before you finish

- The JSON and the script are written and the script runs headless (`blender -b -P` exits 0).
- A still and a build-up film exist, and the stills match the references (say what differs).
- The exported GLB/FBX carries the stage tags (verified by reading the file, not assumed).
- List every file you created (JSON, script, .blend, GLB/FBX, stills, film) at the end. If a tool is missing, say so
  plainly and name it — never claim a render or an export that did not happen.