package dev.kesherai.wear

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.wear.remote.interactions.RemoteActivityHelper
import com.google.android.gms.wearable.CapabilityClient
import com.google.android.gms.wearable.Wearable

/** The one screen: the open approval cards (ApprovalScreen). Answers go to the phone over the Data Layer. */
class MainActivity : ComponentActivity() {
    private lateinit var handler: ApprovalHandler

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        CardStore.attach(this)
        handler = ApprovalHandler(
            context = this,
            onAnswerResult = { status ->
                CardStore.note.value = when (status) {
                    in 200..299 -> R.string.sent
                    410 -> R.string.already
                    else -> R.string.failed
                }
            }
        )
        setContent {
            ApprovalScreen(
                locked = { handler.isApproveBlocked() && handler.isDeviceLocked() },
                secure = { handler.isDeviceSecure() },
                send = { card, button -> handler.sendAnswer(card, button) },
                openOnPhone = { card -> openOnPhone(card) },
            )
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
}
