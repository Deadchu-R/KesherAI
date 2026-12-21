/**
 * Which cloud model ids are text (chat / code) models.
 *
 * Providers list every model a key can reach: speech (TTS), audio and live/realtime ones, picture and video makers
 * (Imagen, Veo, Flux), embeddings, rerankers, transcription, moderation and OCR. Base (pre-trained, not
 * instruction-tuned) models such as `starcoder2-15b` or `*-base` only continue text, so they are refused too. None of them can run an agent loop,
 * but their names often look like a chat model's (`gemini-2.5-flash-preview-tts` matches "flash"). Every picker that
 * takes a model from a provider's list for chat or code filters with {@link isTextModelId} first.
 */

/**
 * A name part that marks a model as not a text model. Matched as a whole part of the id (parts are split by `/ . _ :
 * @ -`, and a version number may follow), so `deliver` or `imagine` never match `live` or `image`.
 */
const NOT_TEXT_PART =
  /(?:^|[/._:@-])(?:\w*tts|audio|native-audio|live|realtime|speech|transcribe|transcription|whisper|image|images|imagen|image-generation|veo|lyria|dall-e|flux|sdxl|stable-diffusion|embed\w*|rerank\w*|moderation|guard|ocr|aqa|orpheus|kokoro|base|pt|starcoder\d*|santacoder|codegen)(?=$|[/._:@-]|\d)/i;

/**
 * Whether a model id (`<connection>/<model>` or a bare provider id) is a text model that can chat or write code: not a
 * speech, audio, live, picture, video, embedding, rerank, transcription, moderation or OCR model.
 *
 * @param id - The model id, e.g. `gemini/models/gemini-2.5-flash`.
 * @returns False for ids such as `gemini/models/gemini-2.5-flash-preview-tts` or `mistral/mistral-embed`.
 */
export function isTextModelId(id: string): boolean {
  return !!id && !NOT_TEXT_PART.test(id);
}

/**
 * Keeps only the text models of a list, in their order.
 *
 * @param ids - Model ids as a connection lists them.
 */
export function textModelsOnly(ids: readonly string[]): string[] {
  return ids.filter(isTextModelId);
}
