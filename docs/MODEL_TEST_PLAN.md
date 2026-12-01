# Local model test plan (DeepSeek V4-Flash, Qwen 3.6/3.8-27B)

From the Gemini report of 1.12 ("testing DeepSeek V4-Flash and Qwen 3.6-27B") in `docs/research/gemini/`. Nothing is
downloaded until the user says so; the harness is `packages/core/src/model-harness.ts` (pure, tested with a fake model).

## Candidates (RTX 3090 24 GB, 94 GB RAM)
| Model | File to try | Expected here | Role in the test |
|---|---|---|---|
| Qwen 3.6-27B | `UD-Q4_K_XL` (~16.8 GB) + mmproj | 100% in video memory, ~45-55 tok/s | the default flagship candidate |
| Qwen 3.8-27B | `Q4_K_M` (~17 GB) | same | newer rival of the above |
| DeepSeek V4-Flash | `IQ2_XXS`/`IQ3_XXS` (86-105 GB), experts on RAM (`-ot ".ffn_.*_exps.=CPU"`) | ~6-14 tok/s | background/batch only, 96 GB+ RAM only |

## What is measured (the five controls)
1. Video memory stays at or under ~22.8 GB (no Windows spill into RAM).
2. Prompt processing and generation timed apart at 512 / 8192 / 32768 tokens, cache reuse off, temperature 0.2, seed 42.
3. Time to the first visible token and total wall time (thinking counts), not only tokens/s.
4. A JSON tool-call suite per quant (starts with 3 checks, grows to ~20) - low-bit quants break JSON first.
5. A Hebrew suite on four axes: instruction without English fallback, mixed technical text, RTL code comments, summary.

## How it runs (after the download, through KesherAI itself)
Load the candidate in the engine, run `runHarness(name, chat)` with `chat` bound to the loaded model, store the
`HarnessResult`, compare against the model already in use. Decision rule: Qwen replaces the default only when JSON
passes are not lower and Hebrew passes are not lower than the current model's, at equal or better time to the first
visible token. DeepSeek V4-Flash is offered only as an opt-in batch model.
