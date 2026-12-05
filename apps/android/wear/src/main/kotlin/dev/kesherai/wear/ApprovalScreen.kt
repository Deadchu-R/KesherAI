package dev.kesherai.wear

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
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
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.material.Button as WearButton
import androidx.wear.compose.material.ButtonDefaults
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Text
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The approval cards, one list: per card its title, the question, "High risk" when it is, then Deny (first, the default,
 * one tap) and Approve (press and hold; a progress bar fills while held, 1.5 s, 2.5 s for a high-risk ask; letting go
 * early sends nothing). Nothing can be sent after a card expired; Approve is refused on a locked watch.
 *
 * @param locked - Whether the watch is locked (off the wrist), read when a button is used.
 * @param send - Sends the answer to the phone.
 */
@Composable
fun ApprovalScreen(locked: () -> Boolean, send: (Card, Button) -> Unit) {
    val cards by CardStore.cards.collectAsState()
    val note by CardStore.note.collectAsState()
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
                  else c.expiresAt?.let { exp ->
                      val left = ((exp - now) / 1000).coerceAtLeast(0)
                      item(key = "cd-${c.id}") { Text("${left}s", color = Color(0xFFAAAAAA), textAlign = TextAlign.Center) }
                  }
                for (b in c.buttons) item(key = "b-${c.id}-${b.path}") {
                    val ok = c.usable(b, now, if (b.isApprove) locked() else false)
                    if (b.isApprove) HoldButton(label = b.label.ifEmpty { stringResource(R.string.approve) }, holdMs = c.holdMs(), high = c.high, enabled = ok) { send(c, b) }
                    else WearButton(onClick = { send(c, b) }, enabled = ok, modifier = Modifier.fillMaxWidth().height(44.dp)) { Text(b.label.ifEmpty { stringResource(R.string.deny) }) }
                }
                if (locked() && c.buttons.any { it.isApprove }) item(key = "l-${c.id}") { Text(stringResource(R.string.locked), textAlign = TextAlign.Center) }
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
