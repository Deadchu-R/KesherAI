package dev.kesherai.tv

import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView

/** Media3 ExoPlayer on the TV: 4K / AV1 / HEVC, Ambient Mode dimming, AudioFocus speech ducking. */
class PlayerActivity : AppCompatActivity() {
    private var player: ExoPlayer? = null
    private var focusRequest: AudioFocusRequest? = null
    private var speechActive = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val view = PlayerView(this).apply {
            setControllerVisibilityListener { _, visibility -> /* keep controller for D-pad */ }
        }
        setContentView(view)
        player = ExoPlayer.Builder(this).build().also { view.player = it }
        requestAudioFocus()
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        when (DpadNav.playerAction(keyCode)) {
            "toggle" -> player?.let { if (it.isPlaying) it.pause() else it.play() }
            "play" -> player?.play()
            "pause" -> player?.pause()
            "stop" -> player?.stop()
            "next" -> player?.seekToNext()
            "previous" -> player?.seekToPrevious()
            else -> return super.onKeyDown(keyCode, event)
        }
        return true
    }

    /** Phone-remote command entry point (from the phone app over the local link). */
    fun onPhoneCommand(command: String) {
        when (DpadNav.fromPhoneCommand(command)) {
            "toggle" -> player?.let { if (it.isPlaying) it.pause() else it.play() }
            "play" -> player?.play()
            "pause" -> player?.pause()
            "stop" -> player?.stop()
            "next" -> player?.seekToNext()
            "previous" -> player?.seekToPrevious()
        }
    }

    /** Speech started: duck the music volume via AudioFocus transient loss. */
    fun onSpeechStarted() {
        speechActive = true
        player?.volume = PlayerConfig.duckLevel(true)
    }

    fun onSpeechEnded() {
        speechActive = false
        player?.volume = PlayerConfig.duckLevel(false)
    }

    private fun requestAudioFocus() {
        val am = getSystemService(AUDIO_SERVICE) as AudioManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build())
                .setOnAudioFocusChangeListener { change ->
                    when (change) {
                        AudioManager.AUDIOFOCUS_LOSS_TRANSIENT, AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                            speechActive = true; player?.volume = PlayerConfig.duckLevel(true)
                        }
                        AudioManager.AUDIOFOCUS_GAIN -> {
                            speechActive = false; player?.volume = PlayerConfig.duckLevel(false)
                        }
                    }
                }
                .build()
            am.requestAudioFocus(focusRequest!!)
        } else {
            @Suppress("DEPRECATION")
            am.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
        }
    }

    override fun onDestroy() {
        player?.release()
        player = null
        super.onDestroy()
    }
}
