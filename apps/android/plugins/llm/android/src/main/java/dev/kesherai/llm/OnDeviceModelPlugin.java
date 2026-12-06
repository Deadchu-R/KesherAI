package dev.kesherai.llm;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The phone's built-in model (Gemini Nano, Android AICore) for the page: a thin wrap of {@link GeminiNano}.
 * Nothing leaves the phone. Used by the phone's own chat when the computer cannot be reached, the Tasks chat on the
 * phone and the measuring screen (packages/shared/src/phone-model.ts holds the page-side rules).
 *
 * window.Capacitor.Plugins.OnDeviceModel:
 * .status() → { status: "ready" | "downloadable" | "downloading" | "unsupported" },
 * .download() (event "progress" { received, total }) → {},
 * .generate({ prompt }) (event "token" { text }) → { text, chunks, ms, firstMs },
 * .stop(), .close().
 */
@CapacitorPlugin(name = "OnDeviceModel")
public class OnDeviceModelPlugin extends Plugin {
    /** Created on first use: a phone that never opens the phone model never loads ML Kit. */
    private GeminiNano nano;

    private GeminiNano nano() {
        if (nano == null) nano = new GeminiNano();
        return nano;
    }

    private static String why(Throwable t) {
        return t.getMessage() == null ? t.toString() : t.getMessage();
    }

    @PluginMethod
    public void status(PluginCall call) {
        try {
            nano().status(s -> {
                JSObject r = new JSObject();
                r.put("status", s);
                call.resolve(r);
            });
        } catch (Throwable t) {
            // ML Kit missing or this Android too old for it: the same answer as a phone without Gemini Nano.
            JSObject r = new JSObject();
            r.put("status", "unsupported");
            call.resolve(r);
        }
    }

    @PluginMethod
    public void download(PluginCall call) {
        try {
            nano().download(new GeminiNano.DownloadSink() {
                @Override
                public void progress(long received, long total) {
                    JSObject e = new JSObject();
                    e.put("received", received);
                    e.put("total", total);
                    notifyListeners("progress", e);
                }

                @Override
                public void done(Throwable error) {
                    if (error == null) call.resolve();
                    else call.reject(why(error));
                }
            });
        } catch (Throwable t) {
            call.reject(why(t));
        }
    }

    /** Most characters that reach the model: its window is under 4,000 tokens (same as PHONE_MODEL_PROMPT_CHARS in phone-model.ts). */
    static final int MAX_PROMPT_CHARS = 9000;
    /** How much of the start (the instruction) is kept when a prompt is cut; the rest of the room goes to the newest end. */
    private static final int KEEP_HEAD_CHARS = 1500;

    /**
     * Caps a prompt before it reaches the model, whatever the page sent: the start (the instruction) and the end (the
     * newest turn) are kept, the middle is cut out. A short prompt is returned as it is.
     *
     * @param prompt the text the page sent
     * @return the prompt, at most {@link #MAX_PROMPT_CHARS} characters, never cutting a character in half
     */
    static String capPrompt(String prompt) {
        if (prompt.length() <= MAX_PROMPT_CHARS) return prompt;
        int head = KEEP_HEAD_CHARS;
        if (Character.isHighSurrogate(prompt.charAt(head - 1))) head--;
        int tail = MAX_PROMPT_CHARS - head - 1;
        int from = prompt.length() - tail;
        if (Character.isLowSurrogate(prompt.charAt(from))) from++;
        return prompt.substring(0, head) + "\n" + prompt.substring(from);
    }

    @PluginMethod
    public void generate(PluginCall call) {
        String prompt = call.getString("prompt", "");
        if (prompt == null || prompt.isEmpty()) { call.reject("Nothing to answer."); return; }
        prompt = capPrompt(prompt);
        final String capped = prompt;
        final long started = System.currentTimeMillis();
        final long[] first = { 0 };
        final StringBuilder all = new StringBuilder();
        final int[] chunks = { 0 };
        try {
            nano().generate(capped, new GeminiNano.Sink() {
                @Override
                public void token(String text) {
                    if (first[0] == 0) first[0] = System.currentTimeMillis() - started;
                    all.append(text);
                    chunks[0]++;
                    JSObject e = new JSObject();
                    e.put("text", text);
                    notifyListeners("token", e);
                }

                @Override
                public void done(Throwable error) {
                    if (error != null && all.length() == 0) { call.reject(why(error)); return; }
                    JSObject r = new JSObject();
                    r.put("text", all.toString());
                    r.put("chunks", chunks[0]);
                    r.put("ms", System.currentTimeMillis() - started);
                    r.put("firstMs", first[0]);
                    call.resolve(r);
                }
            });
        } catch (Throwable t) {
            call.reject(why(t));
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        if (nano != null) nano.stop();
        call.resolve();
    }

    @PluginMethod
    public void close(PluginCall call) {
        if (nano != null) nano.close();
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        if (nano != null) nano.destroy();
        nano = null;
        super.handleOnDestroy();
    }
}
