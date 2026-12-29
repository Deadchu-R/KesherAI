/**
 * MD-04: what the Rust replay of `llama-routes.jsonl` is given beside the recording: the model catalogs of
 * packages/shared and packages/core (the routes of `kc/port/engine_llama.rs` take them as data) and the default
 * settings the recording starts from. `packages/core/src/llama-catalogs.identity.test.ts` holds it to the TypeScript.
 *
 * Writes `llama-catalogs.jsonl`, one line. Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/llama-catalogs.ts`.
 */
import { BENCH_SET, BENCH_SYSTEM } from "../../../packages/core/src/bench-set.js";
import { KesherConfigSchema } from "../../../packages/core/src/config.js";
import { RECOMMENDED_IMAGE_MODELS } from "../../../packages/core/src/sdcpp.js";
import { RECOMMENDED_VIDEO_MODEL } from "../../../packages/core/src/video-setup.js";
import { LOAD_FLAGS } from "../../../packages/shared/src/model-args.js";
import { PICK_MODELS } from "../../../packages/shared/src/model-recommend.js";
import { PICK_REPOS } from "../../../packages/shared/src/pick-source.js";
import { RECOMMENDED_MODELS, ROUTER_MODEL } from "../../../packages/shared/src/recommended.js";
import { writeGolden } from "../golden.mjs";

writeGolden("llama-catalogs", [
  {
    recommended: RECOMMENDED_MODELS,
    router: ROUTER_MODEL,
    pickModels: PICK_MODELS,
    pickRepos: PICK_REPOS,
    loadFlags: LOAD_FLAGS,
    benchSystem: BENCH_SYSTEM,
    benchSet: BENCH_SET.map((q) => ({ q: q.q, a: q.a.source })),
    video: { name: RECOMMENDED_VIDEO_MODEL.name },
    imageModels: RECOMMENDED_IMAGE_MODELS.map((m) => ({ id: m.id, name: m.name, sizeGb: m.sizeGb })),
    config: KesherConfigSchema.parse({}),
  },
]);
