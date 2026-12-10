package dev.kesherai.wear

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.material.Button as WearButton
import androidx.wear.compose.material.ButtonDefaults
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Text
import java.util.Locale
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The approval cards, one list: per card its title, the question, "High risk" when it is, the time left, then Deny
 * (first, the default, one tap) and Approve (press and hold 1.5 s; a progress bar fills while held; letting go early
 * sends nothing). A high-risk ask has no Approve here: "Open on phone" shows it in the phone app, where the number
 * match and the phone's unlock guard it. Nothing can be sent after a card expired; Approve is refused on a locked
 * watch (off the wrist) and on a watch with no screen lock (nothing would lock it when taken off).
 *
 * "Read aloud" (one tap) says the card in the watch's own voice, and a card is also read by itself only while a
 * headset is the watch's audio output — without headphones the card stays silent text plus the notification's
 * haptic, so nothing is ever spoken in a room on its own.
 *
 * @param locked - Whether the watch is locked (off the wrist), read when a button is used.
 * @param secure - Whether the watch has a screen lock (PIN, pattern), so wrist-off locks it.
 * @param send - Sends the answer to the phone.
 * @param openOnPhone - Opens the card's page in the phone app.
 */
@Composable
fun ApprovalScreen(locked: () -> Boolean, secure: () -> Boolean, send: (Card, Button) -> Unit, openOnPhone: (Card) -> Unit) {
    val cards by CardStore.cards.collectAsState()
    val note by CardStore.note.collectAsState()
    val ctx = LocalContext.current
    // The screen's one speech engine: it reads onto a headset, and the "Read aloud" button says a card on demand.
    val spoken = remember { Spoken(ctx) }
    DisposableEffect(spoken) { onDispose { spoken.close() } }
    val newest = cards.lastOrNull()
    // A new card is read aloud only while a headset is the watch's audio output. Without headphones nothing is spoken
    // by itself — the card stays text and its notification already gives the haptic — so an ask is never read out
    // loud in a room on its own.
    LaunchedEffect(newest?.id) {
        val c = newest ?: return@LaunchedEffect
        if (spoken.headphones) spoken.say(c.spokenText())
    }
    // A second ticks the clock so an expired card turns off by itself.
    var now by remember { androidx.compose.runtime.mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(1000); now = System.currentTimeMillis() } }
    LaunchedEffect(note) { if (note != null) { delay(3000); CardStore.note.value = null } }
    MaterialTheme {
        ScalingLazyColumn(modifier = Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            note?.let { item { Text(stringResource(it), color = Color(0xFF9BE3A1), textAlign = TextAlign.Center) } }
            if (cards.isEmpty()) item { Text(stringResource(R.string.none), textAlign = TextAlign.Center) }
            for (c in cards) {
                item(key = "t-${c.id}") { Text(c.title, textAlign = TextAlign.Center, color = MaterialTheme.colors.primary) }
                c.question?.let { q -> item(key = "q-${c.id}") { Text(q, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 8.dp)) } }
                if (c.high) item(key = "h-${c.id}") { Text(stringResource(R.string.high_risk), color = Color(0xFFFF6B6B), textAlign = TextAlign.Center) }
                if (c.expired(now)) item(key = "x-${c.id}") { Text(stringResource(R.string.expired), textAlign = TextAlign.Center) }
                else c.secondsLeft(now)?.let { s -> item(key = "s-${c.id}") { Text(stringResource(R.string.time_left, s / 60, s % 60), color = Color(0xFFB0B0B0), textAlign = TextAlign.Center) } }
                // One tap says this card aloud — the override for the silent default; while it goes, the tap stops it.
                item(key = "a-${c.id}") {
                    WearButton(
                        onClick = { spoken.toggle(c.spokenText()) },
                        enabled = spoken.available,
                        colors = ButtonDefaults.secondaryButtonColors(),
                        modifier = Modifier.fillMaxWidth().height(36.dp),
                    ) { Text(stringResource(if (spoken.speaking) R.string.stop_speaking else R.string.read_aloud), fontSize = 13.sp) }
                }
                // Approve needs the watch on the wrist and a screen lock that wrist-off would turn on.
                val approveBlocked = locked() || !secure()
                for (b in c.buttons) item(key = "b-${c.id}-${b.path}") {
                    val ok = c.usable(b, now, if (b.isApprove) approveBlocked else false)
                    if (b.isApprove) HoldButton(label = b.label.ifEmpty { stringResource(R.string.approve) }, holdMs = c.holdMs(), high = c.high, enabled = ok) { send(c, b) }
                    else WearButton(onClick = { send(c, b) }, enabled = ok, modifier = Modifier.fillMaxWidth().height(44.dp)) { Text(b.label.ifEmpty { stringResource(R.string.deny) }) }
                }
                if (c.phoneOnly) {
                    item(key = "p-${c.id}") {
                        WearButton(onClick = { openOnPhone(c) }, enabled = !c.expired(now), colors = ButtonDefaults.secondaryButtonColors(), modifier = Modifier.fillMaxWidth().height(44.dp)) { Text(stringResource(R.string.open_on_phone)) }
                    }
                    item(key = "pn-${c.id}") { Text(stringResource(R.string.phone_only), color = Color(0xFFB0B0B0), textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 8.dp)) }
                }
                if (c.buttons.any { it.isApprove } && approveBlocked) item(key = "l-${c.id}") { Text(stringResource(if (locked()) R.string.locked else R.string.no_lock), textAlign = TextAlign.Center) }
            }
        }
    }
}

/**
 * A button that sends only when held for `holdMs` without letting go; a bar fills while held. A tap does nothing but
 * shows the hint. Disabled: greyed, no hold starts.
 */
@Composable
private fun HoldButton(label: String, holdMs: Long, high: Boolean, enabled: Boolean, onConfirmed: () -> Unit) {
    val progress = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    val colour = if (high) Color(0xFFB3261E) else Color(0xFF2E7D32)
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(44.dp)
            .clip(RoundedCornerShape(22.dp))
            .background(if (enabled) colour.copy(alpha = 0.35f) else Color.DarkGray)
            .pointerInput(enabled, holdMs) {
                if (!enabled) return@pointerInput
                detectTapGestures(onPress = {
                    val job = scope.launch {
                        progress.snapTo(0f)
                        progress.animateTo(1f, androidx.compose.animation.core.tween(holdMs.toInt(), easing = androidx.compose.animation.core.LinearEasing))
                        // Held the whole time: send once, with a short buzz.
                        ctx.getSystemService(android.os.Vibrator::class.java)?.vibrate(android.os.VibrationEffect.createOneShot(60, android.os.VibrationEffect.DEFAULT_AMPLITUDE))
                        onConfirmed()
                    }
                    tryAwaitRelease()
                    // Let go before the end: cancel (a full bar has already sent).
                    if (progress.value < 1f) job.cancel()
                    scope.launch { progress.snapTo(0f) }
                })
            },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.fillMaxWidth(progress.value).height(44.dp).background(colour).align(Alignment.CenterStart))
        Text(if (progress.value > 0f) label else "$label · ${stringResource(R.string.hold_hint)}", textAlign = TextAlign.Center, color = Color.White, modifier = Modifier.padding(horizontal = 10.dp))
    }
}

/** What the watch says about a card: its title, then its ask. */
private fun ApprovalCard.spokenText(): String =
    listOfNotNull(title.takeIf { it.isNotBlank() }, question?.takeIf { it.isNotBlank() }).joinToString(". ")

/**
 * Speaking an approval aloud, safely. The watch's own TTS reads a card on its own only while a headset (Bluetooth or
 * wired) is the audio output, and the screen's "Read aloud" button says it on demand either way. Without headphones
 * nothing is spoken by itself — the default stays text plus the notification's haptic — so an ask is never read out
 * loud in a room on its own.
*/
private class Spoken(context: Context) : TextToSpeech.OnInitListener, AudioManager.AudioDeviceCallback() {
    /** The TTS engine is there and ready: without it the "Read aloud" button stays disabled. */
    var available by mutableStateOf(false)
        private set
    /** Words are going out now, so the button reads "Stop" and another tap ends them. */
    var speaking by mutableStateOf(false)
        private set
    /** A headset is where the sound would go — the only case where a card is read without being asked. */
    var headphones by mutableStateOf(false)
        private set

    private val ctx = context.applicationContext
    private val audio = ctx.getSystemService(AudioManager::class.java)
    private var tts: TextToSpeech? = null
    private var waiting: String? = null

    init {
        tts = TextToSpeech(ctx, this)
        audio?.registerAudioDeviceCallback(this, Handler(Looper.getMainLooper()))
        headphones = hasHeadphones()
    }

    /** Reads [text] aloud, or stops it when that is what is being read. */
    fun toggle(text: String) {
        if (speaking) stop() else say(text)
    }

    /** Starts reading [text]; a new card replaces the words still going out. */
    fun say(text: String) {
        val engine = tts ?: return
        if (!available) {
            waiting = text
            return
        }
        speaking = true
        // Typed as CharSequence so the (CharSequence, Bundle) overload wins over the deprecated HashMap one.
        val words: CharSequence = text
        engine.speak(words, TextToSpeech.QUEUE_FLUSH, null, UTTERANCE)
    }

    /** Stops the words, and the button's "Stop". */
    fun stop() {
        tts?.stop()
        speaking = false
    }

    /** Releases the engine and the audio callback when the screen goes away. */
    fun close() {
        stop()
        tts?.shutdown()
        tts = null
        audio?.unregisterAudioDeviceCallback(this)
    }

    override fun onInit(status: Int) {
        val engine = tts ?: return
        if (status != TextToSpeech.SUCCESS) {
            tts = null
            return
        }
        engine.setLanguage(Locale.getDefault())
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) = Unit
            override fun onDone(utteranceId: String?) {
                speaking = false
            }

            override fun onError(utteranceId: String?) {
                speaking = false
            }
        })
        available = true
        val first = waiting
        waiting = null
        if (first != null) say(first)
    }

    override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
        headphones = hasHeadphones()
    }

    override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
        headphones = hasHeadphones()
    }

    /** True when the sound would leave through something worn or held by one person: never a room. */
    private fun hasHeadphones(): Boolean =
        audio?.getDevices(AudioManager.GET_DEVICES_OUTPUTS)?.any { it.type in HEADSETS } == true

    private companion object {
        /** Wired, Bluetooth and USB audio: the outputs where reading a card aloud stays private. `TYPE_BLE_HEADSET`
         * (API 31) is written as its own number so an API 30 watch never reads a field it does not have. */
        val HEADSETS = setOf(
            AudioDeviceInfo.TYPE_WIRED_HEADSET,
            AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
            AudioDeviceInfo.TYPE_USB_DEVICE,
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
            AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
            TYPE_BLE_HEADSET,
        )

        /** `android.media.AudioDeviceInfo.TYPE_BLE_HEADSET`, a Bluetooth LE headset (API 31). */
        const val TYPE_BLE_HEADSET = 21

        const val UTTERANCE = "kesher-card"
    }
}
