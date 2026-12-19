/**
 * Which cloud model ids are text (chat / code) models.
 *
 * Providers list every model a key can reach: speech (TTS), audio and live/realtime ones, picture and video makers
 * (Imagen, Veo, Flux), embeddings, rerankers, transcription, moderation and OCR. None of them can run an agent loop,
 * but their names often look like a chat model's (`gemini-2.5-flash-preview-tts` matches "flash"). Every picker that
 * takes a model from a provider's list for chat or code filters with {@link isTextModelId} first.
 */

/**
 * A name part that marks a model as not a text model. Matched as a whole part of the id (parts are split by `/ . _ :
 * @ -`, and a version number may follow), so `deliver` or `imagine` never match `live` or `image`.
 */
const NOT_TEXT_PART =
  /(?:^|[/._:@-])(?:\w*tts|audio|native-audio|live|realtime|speech|transcribe|transcription|whisper|image|images|imagen|image-generation|veo|lyria|dall-e|flux|sdxl|stable-diffusion|embed\w*|rerank\w*|moderation|guard|ocr|aqa|orpheus|kokoro)(?=$|[/._:@-]|\d)/i;

/**
 * Base (pre-trained, not instruction-tuned) models: they continue text but do not follow a chat or call tools, so an
 * agent loop on one goes nowhere (OpenCode ran a code task on NVIDIA's `bigcode/starcoder2-15b` on 11.12). A `base`
 * name part, the code models that only ship as base (StarCoder, SantaCoder, CodeGen, StableCode, CodeGemma without
 * `-it`), and the old completion-only families (GPT-2, Pythia, babbage / davinci-002).
 */
const BASE_PART = /(?:^|[/._:@-])(?:base|starcoder\d*(?:base)?|starcoderbase|santacoder|codegen\d*|stablecode|codegemma|gpt-?2|pythia|babbage|davinci)(?=$|[/._:@-]|\d)/i;

/** A name part that marks an instruction- or chat-tuned build of a family that also ships as base. */
const TUNED_PART = /(?:^|[/._:@-])(?:instruct\w*|chat|it|starchat|sft|dpo|rlhf)(?=$|[/._:@-]|\d)/i;

/**
 * Whether a model id names a base (not instruction-tuned) model, which cannot hold a chat or run an agent: `-base`
 * builds and the base-only families, unless the id also says it is an instruct / chat / `-it` build.
 *
 * @param id - The model id, e.g. `nvidia/bigcode/starcoder2-15b`.
 * @returns True for `bigcode/starcoder2-15b` or `deepseek-coder-6.7b-base`; false for `starcoder2-15b-instruct-v0.1`.
 */
export function isBaseModelId(id: string): boolean {
  return BASE_PART.test(id) && !TUNED_PART.test(id);
}

/**
 * Whether a model id (`<connection>/<model>` or a bare provider id) is a text model that can chat or write code: not a
 * speech, audio, live, picture, video, embedding, rerank, transcription, moderation or OCR model, and not a base
 * model that was never tuned to follow instructions ({@link isBaseModelId}).
 *
 * @param id - The model id, e.g. `gemini/models/gemini-2.5-flash`.
 * @returns False for ids such as `gemini/models/gemini-2.5-flash-preview-tts`, `mistral/mistral-embed` or `bigcode/starcoder2-15b`.
 */
export function isTextModelId(id: string): boolean {
  return !!id && !NOT_TEXT_PART.test(id) && !isBaseModelId(id);
}

/**
 * Keeps only the text models of a list, in their order.
 *
 * @param ids - Model ids as a connection lists them.
 */
export function textModelsOnly(ids: readonly string[]): string[] {
  return ids.filter(isTextModelId);
}
