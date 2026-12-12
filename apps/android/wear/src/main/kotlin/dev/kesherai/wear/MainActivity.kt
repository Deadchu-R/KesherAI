package dev.kesherai.wear

import android.Manifest
import android.app.KeyguardManager
import android.content.Intent
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.wear.remote.interactions.RemoteActivityHelper
import com.google.android.gms.wearable.CapabilityClient
import com.google.android.gms.wearable.Wearable
import kotlinx.coroutines.flow.MutableSharedFlow

/** The open approval cards (ApprovalScreen; answers go to the phone over the Data Layer), the chats (ChatsScreen) and direct pairing (PairScreen). */
class MainActivity : ComponentActivity() {
    /** Wear OS 4+ shows no notification of an app that was never allowed to: ask once, then tell the phone the answer. */
    private val notifPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { Notices.report(this, it) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        CardStore.attach(this)
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        else Notices.report(this, Notices.allowed(this, "approvals"))
        val keyguard = getSystemService(KeyguardManager::class.java)
        setContent {
            // The cards, or direct pairing with the computer (opened from the button under the cards).
            var pairing by remember { mutableStateOf(false) }
            var chats by remember { mutableStateOf(false) }
            if (pairing) PairScreen(askPhone = { askPhone() }, onBack = { pairing = false })
            else if (chats) ChatsScreen(onBack = { chats = false })
            else ApprovalScreen(
                gate = { Gate.check(offBody, keyguard.isDeviceLocked, keyguard.isDeviceSecure) },
                gestures = gestures,
                send = { card, button -> send(card, button) },
                openOnPhone = { card -> openOnPhone(card) },
                pair = { pairing = true },
                chats = { chats = true },
            )
        }
    }

    /** The one-handed gestures (Double-Pinch, Wrist-Turn) the screen acts on. */
    private val gestures = MutableSharedFlow<Gesture>(extraBufferCapacity = 4)

    /** The off-body sensor's last reading: true while the watch is off the wrist (stays false without the sensor). */
    @Volatile private var offBody = false

    private val offBodyListener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent) { offBody = event.values.firstOrNull() == 0f }
        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}
    }

    override fun onResume() {
        super.onResume()
        // Wrist detection: the low-latency off-body sensor (0 = off the wrist, 1 = on it), where the watch has one.
        val sensors = getSystemService(SensorManager::class.java)
        sensors?.getDefaultSensor(Sensor.TYPE_LOW_LATENCY_OFFBODY_DETECT)?.let { sensors.registerListener(offBodyListener, it, SensorManager.SENSOR_DELAY_NORMAL) }
    }

    override fun onPause() {
        getSystemService(SensorManager::class.java)?.unregisterListener(offBodyListener)
        super.onPause()
    }

    /** Double-Pinch and Wrist-Turn come as key events (see [Gesture.fromKeyCode]); other keys keep their use. */
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        val g = Gesture.fromKeyCode(keyCode) ?: return super.onKeyDown(keyCode, event)
        if (event.repeatCount == 0) gestures.tryEmit(g)
        return true
    }

    /**
     * Opens the card's page in the phone app (kesherai://open?path=…, the app's own link filter), on the phone node
     * that has the KesherAI app; the watch shows "Opened on the phone". Wear OS's RemoteActivityHelper starts it, so
     * the phone's background-start limits do not apply.
     */
    private fun openOnPhone(card: Card) {
        val intent = Intent(Intent.ACTION_VIEW)
            .addCategory(Intent.CATEGORY_BROWSABLE)
            .setData(Uri.parse(Card.openUrl(card.open ?: "#/inbox")))
        val helper = RemoteActivityHelper(this)
        Wearable.getCapabilityClient(this).getCapability(CardService.CAPABILITY_PHONE, CapabilityClient.FILTER_REACHABLE)
            .addOnSuccessListener { info ->
                val node = info.nodes.firstOrNull()?.id
                helper.startRemoteActivity(intent, node)
                CardStore.note.value = R.string.opened
            }
            .addOnFailureListener { CardStore.note.value = R.string.failed }
    }

    /** Asks the phone which computer to pair with; it answers on `/kesher/pc/address` (CardService keeps it). */
    private fun askPhone() {
        val messages = Wearable.getMessageClient(this)
        Wearable.getCapabilityClient(this).getCapability(CardService.CAPABILITY_PHONE, CapabilityClient.FILTER_REACHABLE)
            .addOnSuccessListener { info -> info.nodes.forEach { messages.sendMessage(it.id, WatchPairing.PC_ASK, ByteArray(0)) } }
    }

    /** Sends the answer to the phone (the node with the phone capability, else every connected node). */
    private fun send(card: Card, button: Button) {
        val data = Card.answer(card.id, button.path).toByteArray(Charsets.UTF_8)
        val messages = Wearable.getMessageClient(this)
        Wearable.getCapabilityClient(this).getCapability(CardService.CAPABILITY_PHONE, com.google.android.gms.wearable.CapabilityClient.FILTER_REACHABLE)
            .addOnSuccessListener { info ->
                val ids = info.nodes.map { it.id }
                if (ids.isNotEmpty()) ids.forEach { messages.sendMessage(it, CardService.PATH_ANSWER, data) }
                else Wearable.getNodeClient(this).connectedNodes.addOnSuccessListener { ns -> ns.forEach { messages.sendMessage(it.id, CardService.PATH_ANSWER, data) } }
            }
            .addOnFailureListener { CardStore.note.value = R.string.failed }
    }
}
