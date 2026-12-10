package dev.kesherai.wear

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import androidx.core.app.ActivityCompat
import com.google.android.gms.wearable.PutDataRequest
import com.google.android.gms.wearable.Wearable
import java.io.ByteArrayOutputStream
import java.util.UUID

/**
 * One-tap offline voice capture: records compressed audio on the watch and queues it via DataClient
 * (transferFile) to the phone. Works without connectivity; the Data Layer syncs when available.
 */
object VoiceRecorder {
    private const val SAMPLE_RATE = 16000
    private const val CHANNEL_CONFIG = AudioFormat.CHANNEL_IN_MONO
    private const val AUDIO_FORMAT = AudioFormat.ENCODING_PCM_16BIT

    /** Records up to maxSeconds of audio and returns the raw PCM bytes, or null on failure. */
    fun record(context: Context, maxSeconds: Int = 30): ByteArray? {
        if (ActivityCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return null
        val bufferSize = AudioRecord.getMinBufferSize(SAMPLE_RATE, CHANNEL_CONFIG, AUDIO_FORMAT).coerceAtLeast(4096)
        val recorder = try {
            AudioRecord(MediaRecorder.AudioSource.MIC, SAMPLE_RATE, CHANNEL_CONFIG, AUDIO_FORMAT, bufferSize)
        } catch (_: SecurityException) { return null }
        if (recorder.state != AudioRecord.STATE_INITIALIZED) { recorder.release(); return null }
        val out = ByteArrayOutputStream()
        val buf = ByteArray(bufferSize)
        val maxSamples = SAMPLE_RATE * maxSeconds
        var samples = 0
        recorder.startRecording()
        while (samples < maxSamples) {
            val n = recorder.read(buf, 0, buf.size)
            if (n <= 0) break
            out.write(buf, 0, n)
            samples += n / 2 // 16-bit mono
        }
        recorder.stop()
        recorder.release()
        return out.toByteArray().takeIf { it.isNotEmpty() }
    }

    /** Queues a recorded clip to the phone via DataClient; works offline and syncs when connected. */
    fun queueToPhone(context: Context, data: ByteArray, onDone: (Boolean) -> Unit = {}) {
        val id = UUID.randomUUID().toString()
        val path = "/wear-voice/${id}.pcm"
        val req = PutDataRequest.create(path)
            .setData(data)
            .putAsset("audio", com.google.android.gms.wearable.Asset.createFromBytes(data))
            .setUrgent()
        Wearable.getDataClient(context).putDataItem(req)
            .addOnSuccessListener { onDone(true) }
            .addOnFailureListener { onDone(false) }
    }
}