package dev.kesherai.llm

import com.google.mlkit.genai.common.DownloadStatus
import com.google.mlkit.genai.common.FeatureStatus
import com.google.mlkit.genai.prompt.Generation
import com.google.mlkit.genai.prompt.GenerativeModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * The phone's built-in model (Gemini Nano through Android AICore), with ML Kit's GenAI Prompt API: on the phone,
 * offline, no cost per answer. A small Java-friendly wrapper around the Kotlin coroutine API (like [LiteRtLm]);
 * every call answers through a callback on a background thread. Phones without AICore or Gemini Nano answer
 * "unsupported" (also when the library itself fails to load on an older Android).
 */
class GeminiNano {
    /** Receives a status ("ready", "downloadable", "downloading", "unsupported"). */
    interface StatusSink {
        fun status(status: String)
    }

    /** Receives download progress (bytes so far; total is 0 when unknown) and the end. */
    interface DownloadSink {
        fun progress(received: Long, total: Long)
        fun done(error: Throwable?)
    }

    /** Receives the answer as it streams. */
    interface Sink {
        fun token(text: String)
        fun done(error: Throwable?)
    }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var model: GenerativeModel? = null
    @Volatile private var answer: Job? = null

    private fun client(): GenerativeModel = model ?: Generation.getClient().also { model = it }

    /** Whether Gemini Nano can answer here, can be downloaded, is downloading, or is not on this phone. */
    fun status(sink: StatusSink) {
        scope.launch {
            val s = try {
                when (client().checkStatus()) {
                    FeatureStatus.AVAILABLE -> "ready"
                    FeatureStatus.DOWNLOADABLE -> "downloadable"
                    FeatureStatus.DOWNLOADING -> "downloading"
                    else -> "unsupported"
                }
            } catch (_: Throwable) {
                "unsupported"
            }
            sink.status(s)
        }
    }

    /** Asks AICore to download the model (it may already be downloading for another app). */
    fun download(sink: DownloadSink) {
        scope.launch {
            try {
                // Only the fields ML Kit's guide names (totalBytesDownloaded, e); the size is not promised, so total is 0.
                client().download().collect { s ->
                    when (s) {
                        is DownloadStatus.DownloadStarted -> sink.progress(0, 0)
                        is DownloadStatus.DownloadProgress -> sink.progress(s.totalBytesDownloaded, 0)
                        is DownloadStatus.DownloadFailed -> throw s.e
                        else -> { }
                    }
                }
                sink.done(null)
            } catch (t: Throwable) {
                sink.done(t)
            }
        }
    }

    /** Answers [prompt], streaming each new piece of text; a running answer is stopped first. */
    fun generate(prompt: String, sink: Sink) {
        stop()
        answer = scope.launch {
            try {
                client().generateContentStream(prompt).collect { chunk ->
                    val text = chunk.candidates.firstOrNull()?.text ?: ""
                    if (text.isNotEmpty()) sink.token(text)
                }
                sink.done(null)
            } catch (_: kotlinx.coroutines.CancellationException) {
                sink.done(null)
            } catch (t: Throwable) {
                sink.done(t)
            }
        }
    }

    /** Stops the answer (the text so far is kept by the caller). */
    fun stop() {
        answer?.cancel()
        answer = null
    }

    /** Frees the model (the app is closing, or the person turned the phone model off). */
    fun close() {
        stop()
        try { model?.close() } catch (_: Throwable) { }
        model = null
    }

    /** Ends the wrapper for good (the plugin is destroyed). */
    fun destroy() {
        close()
        scope.cancel()
    }
}
