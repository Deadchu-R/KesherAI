/**
 * The file types and tool names the chat's surface index (surfaces.ts) needs at once, kept apart from the surfaces'
 * logic modules (`*-surface.ts`) so that the index every chat page loads pulls none of that logic in. The logic modules
 * re-export these, so their own imports and tests are unchanged.
 */
import type { SceneEngine } from "@kesher/shared";

/** Source and text files the code panel opens. */
export const CODE_FILES = /\.(tsx?|jsx?|mjs|cjs|mts|py|cs|cpp|cc|cxx|c|h|hpp|inl|java|go|rs|rb|php|kt|swift|lua|gd|sh|ps1|bat|sql|css|scss|less|html?|json|ya?ml|toml|xml|shader|hlsl|glsl|verse)$/i;

/** Scene bundle manifests the live-scene viewer opens (a picture plus its depth; see live-scene.ts). */
export const SCENE_BUNDLE_FILES = /\.scene\.json$/i;

/** Picture files the picture panel opens. */
export const IMAGE_FILES = /\.(png|jpe?g|webp|gif)$/i;

/** 3D model files the model viewer opens. */
export const MODEL_FILES = /\.(glb|gltf|fbx|obj)$/i;

/** The video files and the sound files the media surfaces open. */
export const VIDEO_FILES = /\.(mp4|mov|webm|mkv)$/i;
export const SOUND_FILES = /\.(mp3|wav|ogg|flac|m4a)$/i;

/** The agent tools whose results open the visual-scripts surface. */
export const BLUEPRINT_TOOLS: readonly string[] = ["unreal_change_graph", "unity_change_graph"];

/** The scene tools whose results open the scenes surface, with their engine (a tool of another engine never does). */
export const SCENE_TOOLS: Record<string, SceneEngine> = {
  unity_scene: "unity", unity_modify_scene: "unity", unity_create_gameobject: "unity", unity_add_component: "unity", unity_inspect_object: "unity", unity_blockout: "unity", unity_probuilder: "unity", unity_vfx: "unity",
  godot_scene: "godot", godot_tree: "godot", godot_get: "godot", godot_edit: "godot",
  unreal_inspect_level: "unreal", unreal_apply_material: "unreal", unreal_blockout: "unreal", unreal_vfx: "unreal", level_move: "unreal", level_arrange: "unreal", level_describe: "unreal", level_check: "unreal",
};

/** The surface data kind `travel_best_option` sets (core travel/tools.ts `BEST_DATA_KIND`). */
export const BEST_DATA_KIND = "travel-best";

/** The surface data kind `travel_compare` sets. */
export const COMPARE_DATA_KIND = "travel-compare";
