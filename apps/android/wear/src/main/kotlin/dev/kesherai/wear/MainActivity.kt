package dev.kesherai.wear

import android.Manifest
import android.app.KeyguardManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.wear.remote.interactions.RemoteActivityHelper
import com.google.android.gms.wearable.CapabilityClient
import com.google.android.gms.wearable.Wearable

/** Navigation destinations in the watch app. */
private enum class Screen { HUB, APPROVALS, JOBS, CHAT }

/** The one activity: hosts the Control Hub and its sub-screens. Answers go to the phone over the Data Layer. */
class MainActivity : ComponentActivity() {
    /** Wear OS 4+ shows no notification of an app that was never allowed to: ask once, then tell the phone the answer. */
    private val notifPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { Notices.report(this, it) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        CardStore.attach(this)
        StatusStore.attach(this)
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        else Notices.report(this, Notices.allowed(this, "approvals"))
        val keyguard = getSystemService(KeyguardManager::class.java)
        setContent {
            var screen by mutableStateOf(Screen.HUB)
            when (screen) {
                Screen.HUB -> ControlHubScreen(
                    onApprovals = { screen = Screen.APPROVALS },
                    onActiveJobs = { screen = Screen.JOBS },
                    onGlanceableChat = { screen = Screen.CHAT },
                )
                Screen.APPROVALS -> ApprovalScreen(
                    locked = { keyguard.isDeviceLocked },
                    secure = { keyguard.isDeviceSecure },
                    send = { card, button -> send(card, button) },
                    openOnPhone = { card -> openOnPhone(card) },
                )
                Screen.JOBS -> ActiveJobsScreen(onBack = { screen = Screen.HUB })
                Screen.CHAT -> GlanceableChatScreen(onBack = { screen = Screen.HUB })
            }
        }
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