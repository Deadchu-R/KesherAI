package dev.kesherai.llm

import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Content
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.Conversation
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.Message
import com.google.ai.edge.litertlm.MessageCallback
import com.google.ai.edge.litertlm.SamplerConfig

/**
 * Google's newer on-device runtime (LiteRT-LM) for `.litertlm` models such as
 * Gemma 4. It applies each model's own chat format, so the plugin passes
 * plain messages. A small Java-friendly wrapper around the Kotlin API.
 */
class LiteRtLm(private val cacheDir: String, private val nativeLibDir: String = "") {
    companion object {
        @Volatile private var one: LiteRtLm? = null

        /**
         * The one runtime of the app process: the chat page (KesherLlmPlugin) and Mode A's foreground service
         * (ControlService) share it, so a Gemma 4 model is loaded into memory once.
         */
        @JvmStatic
        fun shared(cacheDir: String, nativeLibDir: String): LiteRtLm =
            one ?: synchronized(this) { one ?: LiteRtLm(cacheDir, nativeLibDir).also { one = it } }
    }

    /** Receives the answer as it streams. */
    interface Sink {
        fun token(text: String)
        fun done(error: Throwable?)
    }

    private var engine: Engine? = null
    private var path = ""
    private var onGpu = false
    private var conversation: Conversation? = null
    @Volatile private var stopped = false

    /** Whether the loaded model was set up to see images. */
    var seesImages = false
        private set

    /**
     * The NPU backend when this LiteRT-LM build has one (`Backend.NPU`, made by reflection so an older library still
     * compiles and simply skips it); null when it does not.
     */
    private fun npu(): Backend? = try {
        val k = Class.forName("com.google.ai.edge.litertlm.Backend\$NPU")
        val withDir = k.constructors.firstOrNull { it.parameterTypes.size == 1 && it.parameterTypes[0] == String::class.java }
        (withDir?.newInstance(nativeLibDir) ?: k.getConstructor().newInstance()) as Backend
    } catch (_: Throwable) {
        null
    }

    /** Whether this build of the runtime has an NPU backend at all (the phone may still refuse it on load). */
    fun hasNpu(): Boolean = nativeLibDir.isNotEmpty() && npu() != null

    private fun backendOf(name: String): Backend = when (name) {
        "npu" -> npu() ?: throw IllegalStateException("No NPU backend in this runtime.")
        "gpu" -> Backend.GPU()
        else -> Backend.CPU()
    }

    private fun start(path: String, backend: String, vision: Boolean): Engine {
        val main = backendOf(backend)
        val cfg = if (vision) EngineConfig(modelPath = path, backend = main, visionBackend = Backend.GPU(), cacheDir = cacheDir)
        else EngineConfig(modelPath = path, backend = main, cacheDir = cacheDir)
        val e = Engine(cfg)
        try {
            e.initialize()
        } catch (t: Throwable) {
            try { e.close() } catch (_: Throwable) { }
            throw t
        }
        return e
    }

    /** Loads a model (with image understanding when it has it); returns "gpu" or "cpu". */
    fun load(path: String, gpu: Boolean): String = load(path, if (gpu) listOf("gpu", "cpu") else listOf("cpu"), true)

    /** The backend the loaded model runs on ("npu", "gpu", "cpu"), or "" when none is loaded. */
    var backend = ""
        private set

    /** The loaded model's path ("" when none). */
    val loadedPath: String get() = if (engine != null) path else ""

    /**
     * Loads a model trying the backends in [order] ("npu", "gpu", "cpu"; shared/phone-control.ts `backendOrder`),
     * each with images first when [vision], and returns the one that worked. The same model already loaded is kept
     * (the singleton's warm engine).
     */
    @Synchronized
    fun load(path: String, order: List<String>, vision: Boolean): String {
        if (engine != null && this.path == path && backend.isNotEmpty()) return backend
        close()
        var last: Throwable? = null
        for (b in order) for (v in if (vision) listOf(true, false) else listOf(false)) {
            try {
                engine = start(path, b, v)
                seesImages = v
                this.path = path
                onGpu = b == "gpu"
                backend = b
                return b
            } catch (t: Throwable) {
                last = t
            }
        }
        throw last ?: IllegalStateException("Could not load the model.")
    }

    /**
     * Warms the loaded model up with one tiny answer, so Mode A's first real step does not pay for kernel compilation
     * and cache fill. Returns the milliseconds it took.
     */
    fun warmUp(): Long {
        val t0 = System.currentTimeMillis()
        ask("", "Hi", 120)
        return System.currentTimeMillis() - t0
    }

    /** One whole answer, waited for (Mode A's loop runs on its own thread); greedy, so the JSON action is stable. */
    fun ask(system: String, text: String, timeoutSec: Long): String {
        val out = StringBuilder()
        val end = java.util.concurrent.CountDownLatch(1)
        var err: Throwable? = null
        generate(system, emptyList(), emptyList(), text, emptyList(), 1, 1.0, 0.0, object : Sink {
            override fun token(text: String) { synchronized(out) { out.append(text) } }
            override fun done(error: Throwable?) { err = error; end.countDown() }
        })
        if (!end.await(timeoutSec, java.util.concurrent.TimeUnit.SECONDS)) {
            stop()
            throw IllegalStateException("The model took too long.")
        }
        err?.let { throw it }
        return synchronized(out) { out.toString() }
    }

    /**
     * Answers [text], given the system instruction and earlier turns
     * (roles "user" / "assistant", alternating).
     */
    fun generate(system: String, roles: List<String>, texts: List<String>, text: String, images: List<String>, topK: Int, topP: Double, temperature: Double, sink: Sink) {
        val e = engine ?: throw IllegalStateException("No model is loaded.")
        try { conversation?.close() } catch (_: Throwable) { }
        val history = roles.indices.map { i -> if (roles[i] == "assistant") Message.model(texts[i]) else Message.user(texts[i]) }
        val config = ConversationConfig(
            systemInstruction = Contents.of(system),
            initialMessages = history,
            samplerConfig = SamplerConfig(topK = topK, topP = topP, temperature = temperature),
        )
        val c = try {
            e.createConversation(config)
        } catch (t: Throwable) {
            // Some builds have no image part (e.g. "tf_lite_vision_encoder not found"): reload for text only.
            if (!seesImages || !(t.message ?: "").contains("vision", ignoreCase = true)) throw t
            try { e.close() } catch (_: Throwable) { }
            val textOnly = start(path, backend.ifEmpty { if (onGpu) "gpu" else "cpu" }, false)
            engine = textOnly
            seesImages = false
            textOnly.createConversation(config)
        }
        conversation = c
        stopped = false
        val callback = object : MessageCallback {
            override fun onMessage(message: Message) {
                if (!stopped) sink.token(message.toString())
            }
            override fun onDone() = sink.done(null)
            override fun onError(throwable: Throwable) = sink.done(if (stopped) null else throwable)
        }
        if (images.isNotEmpty() && seesImages) {
            val parts = images.map { Content.ImageFile(it) } + Content.Text(text)
            c.sendMessageAsync(Contents.of(*parts.toTypedArray()), callback)
        } else {
            c.sendMessageAsync(text, callback)
        }
    }

    /** Stops the answer: asks the runtime to cancel when it can, and drops the rest. */
    fun stop() {
        stopped = true
        val c = conversation ?: return
        for (name in listOf("cancelProcess", "cancel")) {
            try {
                c.javaClass.getMethod(name).invoke(c)
                return
            } catch (_: Throwable) { }
        }
    }

    fun close() {
        try { conversation?.close() } catch (_: Throwable) { }
        conversation = null
        try { engine?.close() } catch (_: Throwable) { }
        engine = null
        backend = ""
    }
}
