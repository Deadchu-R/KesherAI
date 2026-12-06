package dev.kesherai.wear

import android.app.KeyguardManager
import android.content.Context
import com.google.android.gms.wearable.CapabilityClient
import com.google.android.gms.wearable.MessageEvent
import com.google.android.gms.wearable.Wearable
import org.json.JSONObject

/**
 * Handles incoming approval messages from the phone over the Wearable Data Layer.
 * It listens for `/kesher/approval`, `/kesher/approval/clear`, and `/kesher/answered` paths,
 * updates the [CardStore], and sends acknowledgements or answers back to the phone.
 */
class ApprovalHandler(
    private val context: Context,
    private val onCardReceived: (Card) -> Unit = {},
    private val onCardCleared: (String) -> Unit = {},
    private val onAnswerResult: (Int) -> Unit = {},
) {
    private val keyguard = context.getSystemService(KeyguardManager::class.java)

    /** Processes a message event from [CardService]. */
    fun onMessage(event: MessageEvent) {
        val text = String(event.data, Charsets.UTF_8)
        when (event.path) {
            CardService.PATH_CARD -> {
                Card.parse(text)?.let { card ->
                    CardStore.put(context, card)
                    acknowledge(event.sourceNodeId, card.id)
                    onCardReceived(card)
                }
            }
            CardService.PATH_CLEAR -> {
                JSONObject(text).optString("id").takeIf { it.isNotEmpty() }?.let { id ->
                    CardStore.remove(context, id)
                    onCardCleared(id)
                }
            }
            CardService.PATH_ANSWERED -> {
                val o = JSONObject(text)
                val status = o.optInt("status", -1)
                if (status in 200..299 || status == 410) {
                    CardStore.remove(context, o.optString("id"))
                }
                onAnswerResult(status)
            }
        }
    }

    /** Sends an answer to the phone node(s) with the KesherAI capability. */
    fun sendAnswer(card: Card, button: Button) {
        val data = Card.answer(card.id, button.path).toByteArray(Charsets.UTF_8)
        val messages = Wearable.getMessageClient(context)
        Wearable.getCapabilityClient(context)
            .getCapability(CardService.CAPABILITY_PHONE, CapabilityClient.FILTER_REACHABLE)
            .addOnSuccessListener { info ->
                val ids = info.nodes.map { it.id }
                if (ids.isNotEmpty()) ids.forEach { messages.sendMessage(it, CardService.PATH_ANSWER, data) }
                else Wearable.getNodeClient(context).connectedNodes.addOnSuccessListener { ns ->
                    ns.forEach { messages.sendMessage(it.id, CardService.PATH_ANSWER, data) }
                }
            }
    }

    /** Checks if the watch is locked (off wrist). */
     fun isDeviceLocked(): Boolean = keyguard.isDeviceLocked

     /** Checks if the watch has a secure screen lock. */
     fun isDeviceSecure(): Boolean = keyguard.isDeviceSecure

     /** Checks if approving is blocked (locked or no secure lock). */
     fun isApproveBlocked(): Boolean = isDeviceLocked() || !isDeviceSecure()

     /** Acknowledges to the phone that a card was shown. */
     private fun acknowledge(node: String, id: String) {
     Wearable.getMessageClient(context).sendMessage(
     node,
     CardService.PATH_SEEN,
     JSONObject().put("id", id).toString().toByteArray(Charsets.UTF_8)
     )
     }
    }