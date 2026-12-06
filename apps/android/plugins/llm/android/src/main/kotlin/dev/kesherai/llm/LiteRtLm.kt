package dev.kesherai.llm

import android.util.Log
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
import java.lang.reflect.Modifier

/**
 * Google's newer on-device runtime (LiteRT-LM) for `.litertlm` models such as
 * Gemma 4. It applies each model's own chat format, so the plugin passes
 * plain messages. A small Java-friendly wrapper around the Kotlin API.
 */
class LiteRtLm(private val cacheDir: String) {
    /** Receives the answer as it streams. */
    interface Sink {
        fun token(text: String)
        fun done(error: Throwable?)
    }

    private var engine: Engine? = null
    private var path = ""
    private var startedKind = "cpu"
    private var socProfile: SoCProfileDetector.Profile? = null
    private var conversation: Conversation? = null
    @Volatile private var stopped = false
    private val tag = "LiteRtLm"

    /** Whether the loaded model was set up to see images. */
    var seesImages = false
        private set

    /** Starts an engine on one backend: "npu" (the phone's Hexagon HTP), "gpu" or "cpu". */
    private fun start(path: String, kind: String, vision: Boolean): Engine {
        val main = when (kind) {
            "cpu" -> Backend.CPU()
            "npu" -> npuBackend(socProfile?.htp) ?: throw IllegalStateException("No NPU backend in this LiteRT-LM build.")
            else -> Backend.GPU()
        }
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

    /**
     * Loads a model (with image understanding when it has it) and returns the
     * backend kind it runs on: "npu" (the Hexagon HTP of a known SoC, after
     * [SoCProfileDetector.bind] bound its isolated dispatch directory), "gpu"
     * or "cpu". Each kind first with images, then text-only.
     */
    fun load(path: String, gpu: Boolean): String {
        close()
        if (gpu) bindSocProfileIfPresent()
        val kinds: List<String> = when {
            !gpu -> listOf("cpu")
            socProfile != null -> listOf("npu", "gpu", "cpu")
            else -> listOf("gpu", "cpu")
        }
        var last: Throwable? = null
        for (kind in kinds) {
            for (vision in listOf(true, false)) {
                try {
                    engine = start(path, kind, vision)
                    seesImages = vision
                    this.path = path
                    startedKind = kind
                    if (kind == "npu") socProfile?.let {
                        Log.i(tag, "Backend.NPU initialized: soc=${it.soc} htp=${it.htp}")
                        SoCProfileDetector.reportMapped(it)
                    }
                    return kind
                } catch (t: Throwable) {
                    if (kind == "npu") Log.i(tag, "Backend.NPU did not start (${t.message}); the graphics chip or the processor takes over")
                    last = t
                }
            }
        }
        throw last ?: IllegalStateException("Could not load the model.")
    }

    /** Binds the isolated HTP dispatch directory for this phone's SoC, once. */
    private fun bindSocProfileIfPresent() {
        if (socProfile == null) socProfile = SoCProfileDetector.bind(cacheDir)
    }

    /**
     * LiteRT-LM's `Backend.NPU` for [htp] (such as `V79`) when this build offers it:
     * a static `NPU()` factory, a companion `NPU()`, a nested `NPU` class or object,
     * or an `NPU` field. Null when the build has no NPU backend.
     */
    private fun npuBackend(htp: String?): Backend? {
        val cls = Backend::class.java
        try {
            for (m in cls.methods.filter { it.name == "NPU" && Modifier.isStatic(it.modifier) }) {
                try {
                    val r = if (m.parameterCount == 0) m.invoke(null) else if (m.parameterCount == 1) m.invoke(null, htp) else null
                    (r as? Backend)?.let { return it }
                } catch (_: Throwable) { }
            }
        } catch (_: Throwable) { }
        try {
            val comp = cls.fields.firstOrNull { it.name == "Companion" }?.get(null)
            if (comp != null) {
                for (m in comp.javaClass.methods.filter { it.name == "NPU" }) {
                    try {
                        val r = if (m.parameterCount == 0) m.invoke(comp) else if (m.parameterCount == 1) m.invoke(comp, htp) else null
                        (r as? Backend)?.let { return it }
                    } catch (_: Throwable) { }
                }
            }
        } catch (_: Throwable) { }
        try {
            val k = cls.classes.firstOrNull { it.simpleName == "NPU" }
            if (k != null) {
                (k.fields.firstOrNull { it.name == "INSTANCE" }?.get(null) as? Backend)?.let { return it }
                (k.getDeclaredConstructor().newInstance() as? Backend)?.let { return it }
            }
        } catch (_: Throwable) { }
        try {
            (cls.fields.firstOrNull { it.name == "NPU" }?.get(null) as? Backend)?.let { return it }
        } catch (_: Throwable) { }
        return null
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
            val textOnly = start(path, startedKind, false)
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
    }
}
