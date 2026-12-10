package dev.kesherai.wear

import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.rotary.onRotaryScrollEvent
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.foundation.lazy.rememberScalingLazyListState
import androidx.wear.compose.material.Button
import androidx.wear.compose.material.ButtonDefaults
import androidx.wear.compose.material.Chip
import androidx.wear.compose.material.ChipDefaults
import androidx.wear.compose.material.Icon
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Text
import kotlinx.coroutines.launch

/**
 * The three main screens of the KesherAI Wear OS app: Queue/Approvals (the existing ApprovalScreen),
 * Quick Voice (a placeholder for voice dictation), and Pinned Actions (quick shortcuts).
 * Navigation is via horizontal swipe or rotary crown; AOD uses <=15% on-pixel ratio.
 */
@Composable
fun WearApp(locked: () -> Boolean, secure: () -> Boolean, send: (Card, Button) -> Unit, openOnPhone: (Card) -> Unit) {
    var currentScreen by remember { mutableIntStateOf(0) }
    val screens = listOf("Queue", "Voice", "Pinned")

    MaterialTheme {
        Box(modifier = Modifier.fillMaxSize().background(Color.Black)) {
            when (currentScreen) {
                0 -> QueueScreen(locked = locked, secure = secure, send = send, openOnPhone = openOnPhone)
                1 -> QuickVoiceScreen()
                2 -> PinnedActionsScreen()
            }
            // Screen indicator dots at bottom (AOD-friendly: only 3 small dots)
            Row(
                modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                screens.forEachIndexed { index, _ ->
                    Box(
                        modifier = Modifier
                            .size(if (index == currentScreen) 6.dp else 4.dp)
                            .background(if (index == currentScreen) Color(0xFF9BE3A1) else Color(0xFF404040))
                    )
                }
            }
        }
    }
}

/**
 * Queue/Approvals screen: wraps the existing ApprovalScreen content with rotary input support.
 */
@Composable
private fun QueueScreen(locked: () -> Boolean, secure: () -> Boolean, send: (Card, Button) -> Unit, openOnPhone: (Card) -> Unit) {
    val listState = rememberScalingLazyListState()
    val focusRequester = remember { FocusRequester() }
    val scope = rememberCoroutineScope()

    LaunchedEffect(Unit) { focusRequester.requestFocus() }

    ScalingLazyColumn(
        state = listState,
        modifier = Modifier
            .fillMaxSize()
            .onRotaryScrollEvent { event ->
                scope.launch { listState.scrollBy(event.verticalScrollPixels) }
                true
            }
            .focusRequester(focusRequester)
            .focusable(),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        item { Spacer(Modifier.height(40.dp)) }
        item {
            Text(
                text = stringResource(R.string.screen_queue),
                style = MaterialTheme.typography.title3,
                color = MaterialTheme.colors.primary,
                textAlign = TextAlign.Center
            )
        }
        item { Spacer(Modifier.height(8.dp)) }
        ApprovalContentItems(locked = locked, secure = secure, send = send, openOnPhone = openOnPhone)
        item { Spacer(Modifier.height(40.dp)) }
    }
}

/**
 * The approval cards as ScalingLazyColumn items, extracted so QueueScreen can wrap them with its own header
 * and rotary handler while reusing the same card logic as the original ApprovalScreen.
 */
@Composable
private fun ApprovalContentItems(locked: () -> Boolean, secure: () -> Boolean, send: (Card, Button) -> Unit, openOnPhone: (Card) -> Unit) {
    val cards by CardStore.cards.collectAsState()
    val note by CardStore.note.collectAsState()
    var now by remember { androidx.compose.runtime.mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { kotlinx.coroutines.delay(1000); now = System.currentTimeMillis() } }
    LaunchedEffect(note) { if (note != null) { kotlinx.coroutines.delay(3000); CardStore.note.value = null } }

    note?.let { item { Text(stringResource(it), color = Color(0xFF9BE3A1), textAlign = TextAlign.Center) } }
    if (cards.isEmpty()) item { Text(stringResource(R.string.none), textAlign = TextAlign.Center) }
    for (c in cards) {
        item(key = "t-${c.id}") { Text(c.title, textAlign = TextAlign.Center, color = MaterialTheme.colors.primary) }
        c.question?.let { q -> item(key = "q-${c.id}") { Text(q, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 8.dp)) } }
        if (c.high) item(key = "h-${c.id}") { Text(stringResource(R.string.high_risk), color = Color(0xFFFF6B6B), textAlign = TextAlign.Center) }
        if (c.expired(now)) item(key = "x-${c.id}") { Text(stringResource(R.string.expired), textAlign = TextAlign.Center) }
        else c.secondsLeft(now)?.let { s -> item(key = "s-${c.id}") { Text(stringResource(R.string.time_left, s / 60, s % 60), color = Color(0xFFB0B0B0), textAlign = TextAlign.Center) } }
        val approveBlocked = locked() || !secure()
        for (b in c.buttons) item(key = "b-${c.id}-${b.path}") {
            val ok = c.usable(b, now, if (b.isApprove) approveBlocked else false)
            if (b.isApprove) HoldButton(label = b.label.ifEmpty { stringResource(R.string.approve) }, holdMs = c.holdMs(), high = c.high, enabled = ok) { send(c, b) }
            else Button(onClick = { send(c, b) }, enabled = ok, modifier = Modifier.fillMaxWidth().height(44.dp)) { Text(b.label.ifEmpty { stringResource(R.string.deny) }) }
        }
        if (c.phoneOnly) {
            item(key = "p-${c.id}") {
                Button(onClick = { openOnPhone(c) }, enabled = !c.expired(now), colors = ButtonDefaults.secondaryButtonColors(), modifier = Modifier.fillMaxWidth().height(44.dp)) { Text(stringResource(R.string.open_on_phone)) }
            }
            item(key = "pn-${c.id}") { Text(stringResource(R.string.phone_only), color = Color(0xFFB0B0B0), textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 8.dp)) }
        }
        if (c.buttons.any { it.isApprove } && approveBlocked) item(key = "l-${c.id}") { Text(stringResource(if (locked()) R.string.locked else R.string.no_lock), textAlign = TextAlign.Center) }
    }
}

/**
 * Quick Voice screen: a single button to start voice dictation (placeholder for MVP).
 * Uses minimal pixels for AOD compliance.
 */
@Composable
private fun QuickVoiceScreen() {
    val listState = rememberScalingLazyListState()
    val focusRequester = remember { FocusRequester() }
    val scope = rememberCoroutineScope()

    LaunchedEffect(Unit) { focusRequester.requestFocus() }

    ScalingLazyColumn(
        state = listState,
        modifier = Modifier
            .fillMaxSize()
            .onRotaryScrollEvent { event ->
                scope.launch { listState.scrollBy(event.verticalScrollPixels) }
                true
            }
            .focusRequester(focusRequester)
            .focusable(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        item { Spacer(Modifier.height(40.dp)) }
        item {
            Text(
                text = stringResource(R.string.screen_voice),
                style = MaterialTheme.typography.title3,
                color = MaterialTheme.colors.primary,
                textAlign = TextAlign.Center
            )
        }
        item { Spacer(Modifier.height(16.dp)) }
        item {
            Button(
                onClick = { /* TODO: launch voice recognition */ },
                modifier = Modifier.size(ButtonDefaults.LargeButtonSize),
                colors = ButtonDefaults.primaryButtonColors()
            ) {
                Text("🎤", textAlign = TextAlign.Center)
            }
        }
        item { Spacer(Modifier.height(8.dp)) }
        item {
            Text(
                text = stringResource(R.string.voice_hint),
                style = MaterialTheme.typography.body2,
                color = Color(0xFFB0B0B0),
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(horizontal = 16.dp)
            )
        }
        item { Spacer(Modifier.height(40.dp)) }
    }
}

/**
 * Pinned Actions screen: quick shortcuts to common tasks (e.g., stop all, check status).
 * Each action is a chip with rotary focus support.
 */
@Composable
private fun PinnedActionsScreen() {
    val listState = rememberScalingLazyListState()
    val focusRequester = remember { FocusRequester() }
    val scope = rememberCoroutineScope()

    LaunchedEffect(Unit) { focusRequester.requestFocus() }

    ScalingLazyColumn(
        state = listState,
        modifier = Modifier
            .fillMaxSize()
            .onRotaryScrollEvent { event ->
                scope.launch { listState.scrollBy(event.verticalScrollPixels) }
                true
            }
            .focusRequester(focusRequester)
            .focusable(),
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        item { Spacer(Modifier.height(40.dp)) }
        item {
            Text(
                text = stringResource(R.string.screen_pinned),
                style = MaterialTheme.typography.title3,
                color = MaterialTheme.colors.primary,
                textAlign = TextAlign.Center
            )
        }
        item { Spacer(Modifier.height(12.dp)) }
        item {
            Chip(
                onClick = { /* TODO: stop all tasks */ },
                label = { Text(stringResource(R.string.action_stop_all)) },
                colors = ChipDefaults.secondaryChipColors(),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp)
            )
        }
        item { Spacer(Modifier.height(4.dp)) }
        item {
            Chip(
                onClick = { /* TODO: refresh status */ },
                label = { Text(stringResource(R.string.action_refresh)) },
                colors = ChipDefaults.secondaryChipColors(),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp)
            )
        }
        item { Spacer(Modifier.height(4.dp)) }
        item {
            Chip(
                onClick = { /* TODO: open inbox on phone */ },
                label = { Text(stringResource(R.string.action_open_inbox)) },
                colors = ChipDefaults.secondaryChipColors(),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp)
            )
        }
        item { Spacer(Modifier.height(40.dp)) }
    }
}