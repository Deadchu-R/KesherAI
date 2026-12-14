package dev.kesherai.wear

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.material.Button as WearButton
import androidx.wear.compose.material.ButtonDefaults
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Text
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.launch

/**
 * The approval cards, one list: per card its title, the question, "High risk" when it is, the time left, then Deny
 * (first, the default, one tap) and the risky answers (Approve, Stop task) behind a swipe-to-reveal row. Swiping it
 * (or tapping it, or a Double-Pinch) opens a confirmation: press and hold 1.5 s (a progress bar fills; letting go
 * early sends nothing) or Double-Pinch again; Cancel or a Wrist-Turn closes it. A Wrist-Turn on the list denies the
 * top card. A high-risk ask has no Approve here: "Open on phone" shows it in the phone app, where the number match
 * and the phone's unlock guard it. Nothing can be sent after a card expired; a risky answer is refused off the wrist,
 * on a locked watch and on a watch with no screen lock (see [Gate]); the gate is read again when it is sent.
 *
 * @param gate - The security gate now (off-body sensor, keyguard), read when a button or gesture is used.
 * @param gestures - The one-handed gestures (Double-Pinch, Wrist-Turn) from the activity's key events.
 * @param send - Sends the answer to the phone.
 * @param openOnPhone - Opens the card's page in the phone app.
 * @param pair - Opens direct pairing with the computer ([PairScreen]); null hides the button.
 * @param chats - Opens the chats through the phone ([ChatsScreen]); null hides the button.
 */
@Composable
fun ApprovalScreen(gate: () -> Gate?, gestures: Flow<Gesture>, send: (Card, Button) -> Unit, openOnPhone: (Card) -> Unit, pair: (() -> Unit)? = null, chats: (() -> Unit)? = null) {
    val cards by CardStore.cards.collectAsState()
    val note by CardStore.note.collectAsState()
    // A second ticks the clock so an expired card turns off by itself.
    var now by remember { androidx.compose.runtime.mutableLongStateOf(System.currentTimeMillis()) }
    var ask by remember { mutableStateOf<Step.Ask?>(null) }
    LaunchedEffect(Unit) { while (true) { delay(1000); now = System.currentTimeMillis() } }
    LaunchedEffect(note) { if (note != null) { delay(3000); CardStore.note.value = null } }
    val run = fun(step: Step) {
        when (step) {
            is Step.Ask -> ask = step
            is Step.Cancel -> ask = null
            is Step.Send -> { ask = null; send(step.card, step.button) }
            is Step.None -> {}
        }
    }
    val latestCards by rememberUpdatedState(cards)
    val latestAsk by rememberUpdatedState(ask)
    LaunchedEffect(gestures) {
        gestures.collect { g -> run(Confirm.gesture(g, latestAsk, latestCards, System.currentTimeMillis(), gate())) }
    }
    // A confirmation whose card was answered elsewhere (or removed) closes by itself.
    LaunchedEffect(cards, ask) { ask?.let { a -> if (cards.none { it.id == a.card.id }) ask = null } }
    MaterialTheme {
        val open = ask
        if (open != null) {
            ConfirmView(open, gate(), now, onConfirm = { run(Confirm.confirm(open, System.currentTimeMillis(), gate())) }, onCancel = { run(Step.Cancel) })
            return@MaterialTheme
        }
        ScalingLazyColumn(modifier = Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            note?.let { item { Text(stringResource(it), color = Color(0xFF9BE3A1), textAlign = TextAlign.Center) } }
            if (cards.isEmpty()) item { Text(stringResource(R.string.none), textAlign = TextAlign.Center) }
            for (c in cards) {
                item(key = "t-${c.id}") { Text(c.title, textAlign = TextAlign.Center, color = MaterialTheme.colors.primary) }
                c.question?.let { q -> item(key = "q-${c.id}") { Text(q, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 8.dp)) } }
                if (c.high) item(key = "h-${c.id}") { Text(stringResource(R.string.high_risk), color = Color(0xFFFF6B6B), textAlign = TextAlign.Center) }
                if (c.expired(now)) item(key = "x-${c.id}") { Text(stringResource(R.string.expired), textAlign = TextAlign.Center) }
                else c.secondsLeft(now)?.let { s -> item(key = "s-${c.id}") { Text(stringResource(R.string.time_left, s / 60, s % 60), color = Color(0xFFB0B0B0), textAlign = TextAlign.Center) } }
                // A risky answer needs the watch on the wrist, unlocked, with a screen lock that wrist-off turns on.
                val blocked = gate()
                for (b in c.buttons) item(key = "b-${c.id}-${b.path}") {
                    val ok = c.usable(b, now, if (b.isApprove) blocked != null else false)
                    if (b.isApprove) SwipeToReveal(label = b.label.ifEmpty { stringResource(R.string.approve) }, high = c.high, enabled = ok) { run(Confirm.tap(c, b, System.currentTimeMillis(), gate())) }
                    else WearButton(onClick = { run(Confirm.tap(c, b, System.currentTimeMillis(), gate())) }, enabled = ok, modifier = Modifier.fillMaxWidth().height(44.dp)) { Text(b.label.ifEmpty { stringResource(R.string.deny) }) }
                }
                if (c.phoneOnly) {
                    item(key = "p-${c.id}") {
                        WearButton(onClick = { openOnPhone(c) }, enabled = !c.expired(now), colors = ButtonDefaults.secondaryButtonColors(), modifier = Modifier.fillMaxWidth().height(44.dp)) { Text(stringResource(R.string.open_on_phone)) }
                    }
                    item(key = "pn-${c.id}") { Text(stringResource(R.string.phone_only), color = Color(0xFFB0B0B0), textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 8.dp)) }
                }
                if (c.buttons.any { it.isApprove } && blocked != null) item(key = "l-${c.id}") { Text(stringResource(gateText(blocked)), textAlign = TextAlign.Center) }
            }
            chats?.let { open -> item(key = "chats") { WearButton(onClick = open, colors = ButtonDefaults.secondaryButtonColors(), modifier = Modifier.fillMaxWidth().height(40.dp)) { Text(stringResource(R.string.chats_entry)) } } }
            pair?.let { open -> item(key = "pair") { WearButton(onClick = open, colors = ButtonDefaults.secondaryButtonColors(), modifier = Modifier.fillMaxWidth().height(40.dp)) { Text(stringResource(R.string.pair_entry)) } } }
        }
    }
}

/** The line that says why a risky answer is refused. */
private fun gateText(gate: Gate): Int = when (gate) {
    Gate.OFF_WRIST -> R.string.off_wrist
    Gate.LOCKED -> R.string.locked
    Gate.NO_LOCK -> R.string.no_lock
}

/**
 * The confirmation of one risky answer: the answer, the card's title, a hold-to-confirm button and Cancel, with the
 * gesture hint. The hold button is off while the gate is closed or the card expired.
 */
@Composable
private fun ConfirmView(ask: Step.Ask, gate: Gate?, now: Long, onConfirm: () -> Unit, onCancel: () -> Unit) {
    val label = ask.button.label.ifEmpty { stringResource(R.string.approve) }
    val ok = ask.card.usable(ask.button, now, gate != null)
    ScalingLazyColumn(modifier = Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        item { Text(stringResource(R.string.confirm_title, label), textAlign = TextAlign.Center, color = MaterialTheme.colors.primary) }
        item { Text(ask.card.title, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 8.dp)) }
        item { HoldButton(label = label, holdMs = ask.card.holdMs(), high = ask.card.high, enabled = ok, onConfirmed = onConfirm) }
        item { WearButton(onClick = onCancel, colors = ButtonDefaults.secondaryButtonColors(), modifier = Modifier.fillMaxWidth().height(44.dp)) { Text(stringResource(R.string.cancel)) } }
        if (gate != null) item { Text(stringResource(gateText(gate)), textAlign = TextAlign.Center) }
        else item { Text(stringResource(R.string.gesture_hint), color = Color(0xFFB0B0B0), textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 8.dp)) }
    }
}

/**
 * A row that hides a risky answer: drag its cover sideways past half its width (either way, so it works right-to-left
 * too) to reveal it, which opens the confirmation; a tap opens it as well (screen readers). Let go early: the cover
 * slides back. Disabled: greyed, no drag.
 */
@Composable
private fun SwipeToReveal(label: String, high: Boolean, enabled: Boolean, onRevealed: () -> Unit) {
    val offset = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()
    var width by remember { mutableStateOf(1) }
    val colour = if (high) Color(0xFFB3261E) else Color(0xFF2E7D32)
    val text = stringResource(R.string.swipe_hint, label)
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .height(44.dp)
            .clip(RoundedCornerShape(22.dp))
            .background(if (enabled) colour else Color.DarkGray)
            .onSizeChanged { width = maxOf(1, it.width) }
            .pointerInput(enabled) {
                if (!enabled) return@pointerInput
                detectHorizontalDragGestures(
                    onDragEnd = {
                        val revealed = abs(offset.value) > width / 2f
                        scope.launch { offset.animateTo(0f) }
                        if (revealed) onRevealed()
                    },
                    onDragCancel = { scope.launch { offset.animateTo(0f) } },
                ) { change, amount ->
                    change.consume()
                    scope.launch { offset.snapTo((offset.value + amount).coerceIn(-width.toFloat(), width.toFloat())) }
                }
            }
            .pointerInput(enabled) { if (enabled) detectTapGestures(onTap = { onRevealed() }) },
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = Color.White, textAlign = TextAlign.Center)
        Box(
            Modifier.offset { IntOffset(offset.value.roundToInt(), 0) }.fillMaxWidth().height(44.dp)
                .background(if (enabled) Color(0xFF303030) else Color.DarkGray),
            contentAlignment = Alignment.Center,
        ) { Text(text, color = Color.White, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 10.dp)) }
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
