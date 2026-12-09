package dev.kesherai.wear

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Bundle
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.core.content.ContextCompat
import com.google.android.gms.wearable.Wearable
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Hybrid voice input from the watch to the computer's local STT (whisper on the PC):
 * the mic is read as 16 kHz mono 16-bit PCM and streamed in small chunks to the phone over the
 * Wearable MessageClient (path [WearPaths.VOICE_AUDIO]); the phone buffers, saves a WAV and the
 * computer transcribes it. When the phone reports back ({text} on [WearPaths.VOICE_RESULT]) the
 * caller shows the transcript; before the stream starts the user can instead answer with the
 * keyboard or the quick-reply chips, which stay visible the whole time (voice is never forced).
 *
 * Fallback: when streaming is not possible (no mic permission, no phone node), [recognize]
 * runs the on-watch [SpeechRecognizer] (RecognizerIntent) and sends its transcript directly.
 *
 * The phone side (WearBridge.VOICE_RESULT handling in WearAnswerService.java) answers on the
 * same node the audio came from, so this class only needs to remember the last source node.
 */
object VoiceInput {
    private const val SAMPLE_RATE = 16_000
    /** Bytes per streamed chunk: 100 ms of 16-bit mono PCM. */
    private const val CHUNK_BYTES = SAMPLE_RATE * 2 / 10

    /** Whether the mic permission is granted (the caller asks for it first when missing). */
    fun micAllowed(activity: Activity): Boolean =
        ContextCompat.checkSelfPermission(activity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    /** The permission request the activity shows when the mic is not allowed yet. */
    fun micPermissionRequest(): String = Manifest.permission.RECORD_AUDIO

    /**
     * Streams mic audio to the phone until [stop] is called, then tells the phone the stream is over
     * (a final empty chunk marks it). Returns immediately; errors are reported on [WearPaths.VOICE_RESULT]
     * as {err}, which the phone passes on untouched.
     */
    fun startStreaming(activity: Activity): Job {
        val scope = CoroutineScope(Dispatchers.IO)
        return scope.launch {
            val err = stream(activity) { chunk ->
                send(activity, WearPaths.VOICE_AUDIO, chunk)
            }
            if (err != null) send(activity, WearPaths.VOICE_RESULT, "{\"err\":\"$err\"}".toByteArray())
        }
    }

    /** Reads the mic and streams it; returns the error text, or null when it ended cleanly. */
    private fun stream(activity: Activity, send: (ByteArray) -> Unit): String? {
        val min = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (min <= 0) return "no-mic"
        val record = try {
            AudioRecord(MediaRecorder.AudioSource.MIC, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min * 2, CHUNK_BYTES * 4))
        } catch (e: SecurityException) {
            return "no-mic"
        }
        if (record.state != AudioRecord.STATE_INITIALIZED) {
            record.release()
            return "no-mic"
        }
        record.startRecording()
        val buf = ByteArray(CHUNK_BYTES)
        try {
            while (isActive && record.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                val n = record.read(buf, 0, buf.size)
                if (n <= 0) break
                send(if (n == buf.size) buf else buf.copyOf(n))
            }
        } finally {
            record.stop()
            record.release()
        }
        send(ByteArray(0)) // end of stream
        return null
    }

    /** The recognizer fallback: the on-watch SpeechRecognizer, its transcript sent as {text}. */
    fun recognize(activity: Activity) {
        if (!SpeechRecognizer.isRecognitionAvailable(activity)) {
            send(activity, WearPaths.VOICE_RESULT, "{\"err\":\"no-recognizer\"}".toByteArray())
            return
        }
        val rec = SpeechRecognizer.createSpeechRecognizer(activity)
        rec.setRecognitionListener(object : android.speech.RecognitionListener {
            override fun onResults(results: Bundle) {
                val text = results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull() ?: ""
                send(activity, WearPaths.VOICE_RESULT, "{\"text\":\"${text.replace("\\", "\\\\").replace("\"", "\\\"")}"}".toByteArray())
                rec.destroy()
            }
            override fun onError(error: Int) {
                send(activity, WearPaths.VOICE_RESULT, "{\"err\":\"recognizer-$error\"}".toByteArray())
                rec.destroy()
            }
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onPartialResults(partialResults: Bundle?) {}
            override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        rec.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM))
    }

    /** Sends one message to the phone node that has the KesherAI capability (else every connected node). */
    private fun send(activity: Activity, path: String, data: ByteArray) {
        Wearable.getCapabilityClient(activity).getCapability(CardService.CAPABILITY_PHONE, com.google.android.gms.wearable.CapabilityClient.FILTER_REACHABLE)
            .addOnSuccessListener { info ->
                val messages = Wearable.getMessageClient(activity)
                val ids = info.nodes.map { it.id }
                if (ids.isNotEmpty()) ids.forEach { messages.sendMessage(it, path, data) }
                else Wearable.getNodeClient(activity).connectedNodes.addOnSuccessListener { ns -> ns.forEach { messages.sendMessage(it.id, path, data) } }
            }
    }
}
