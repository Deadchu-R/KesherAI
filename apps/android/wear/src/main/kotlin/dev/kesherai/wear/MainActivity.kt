package dev.kesherai.wear

import android.app.KeyguardManager
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import com.google.android.gms.wearable.Wearable

/** The one screen: the open approval cards (ApprovalScreen). Answers go to the phone over the Data Layer. */
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val keyguard = getSystemService(KeyguardManager::class.java)
        setContent {
            ApprovalScreen(locked = { keyguard.isDeviceLocked }, send = { card, button -> send(card, button) })
        }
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
