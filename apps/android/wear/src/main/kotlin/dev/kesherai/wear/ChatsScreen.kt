package dev.kesherai.wear

import android.app.Activity
import android.app.RemoteInput
import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.material.Button as WearButton
import androidx.wear.compose.material.ButtonDefaults
import androidx.wear.compose.material.Chip
import androidx.wear.compose.material.ChipDefaults
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Text
import kotlinx.coroutines.launch

/** The key of the spoken or typed reply in the system's input screen. */
private const val REPLY_KEY = "kesher_reply"

/** The system input screen (voice, keyboard, emoji) that Wear OS opens for a RemoteInput; no extra library needed. */
private const val ACTION_REMOTE_INPUT = "android.support.wearable.input.action.REMOTE_INPUT"
private const val EXTRA_REMOTE_INPUTS = "android.support.wearable.input.extra.REMOTE_INPUTS"

/**
 * The watch's chats, through the phone (Roee 12.12): the latest chats, then one chat's last messages with Reply
 * (voice or keyboard), a few quick replies, Stop while it works, and Refresh. Every call goes to the phone, which
 * relays it with its own key ([ChatRelay]); a watch never holds the phone's key.
 *
 * @param onBack - Goes back to the approval cards.
 */
@Composable
fun ChatsScreen(onBack: () -> Unit) {
    var open by remember { mutableStateOf<String?>(null) }
    val id = open
    if (id == null) ChatList(onOpen = { open = it }, onBack = onBack) else ChatView(id, onBack = { open = null })
}

@Composable
private fun ChatList(onOpen: (String) -> Unit, onBack: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var rows by remember { mutableStateOf<List<WatchChats.Row>?>(null) }
    var note by remember { mutableStateOf<Int?>(null) }
    val load: () -> Unit = {
        scope.launch {
            note = null
            val r = ChatRelay.call(ctx, "GET", WatchChats.listPath())
            if (r.ok) rows = WatchChats.parseList(r.body) else note = WatchChats.failure(r.status)
        }
    }
    LaunchedEffect(Unit) { load() }
    MaterialTheme {
        ScalingLazyColumn(modifier = Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            item { Text(stringResource(R.string.chats_title), color = MaterialTheme.colors.primary, textAlign = TextAlign.Center) }
            note?.let { n -> item { Text(stringResource(n), color = Color(0xFFFFB4A9), textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 8.dp)) } }
            val list = rows
            when {
                list == null && note == null -> item { Text(stringResource(R.string.chats_loading), color = Color(0xFFB0B0B0)) }
                list != null && list.isEmpty() -> item { Text(stringResource(R.string.chats_none), color = Color(0xFFB0B0B0), textAlign = TextAlign.Center) }
                list != null -> list.forEach { row ->
                    item(key = row.id) {
                        Chip(
                            onClick = { onOpen(row.id) },
                            label = { Text(row.title.ifEmpty { stringResource(R.string.chats_untitled) }, maxLines = 2, overflow = TextOverflow.Ellipsis) },
                            secondaryLabel = if (row.busy) ({ Text(stringResource(R.string.chats_working)) }) else null,
                            colors = ChipDefaults.secondaryChipColors(),
                            modifier = Modifier.fillMaxWidth(),
                        )
                    }
                }
            }
            item { WearButton(onClick = load, colors = ButtonDefaults.secondaryButtonColors(), modifier = Modifier.fillMaxWidth().height(40.dp)) { Text(stringResource(R.string.chats_refresh)) } }
            item { WearButton(onClick = onBack, colors = ButtonDefaults.secondaryButtonColors(), modifier = Modifier.fillMaxWidth().height(40.dp)) { Text(stringResource(R.string.pair_back)) } }
        }
    }
}

@Composable
private fun ChatView(id: String, onBack: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var view by remember { mutableStateOf<WatchChats.View?>(null) }
    var note by remember { mutableStateOf<Int?>(null) }
    var busy by remember { mutableStateOf(false) }
    val load: () -> Unit = {
        scope.launch {
            val path = WatchChats.viewPath(id) ?: return@launch
            val r = ChatRelay.call(ctx, "GET", path)
            if (r.ok) view = WatchChats.parseView(r.body) else note = WatchChats.failure(r.status)
        }
    }
    val post: (String?, String?) -> Unit = { path, text ->
        if (path != null && !busy) scope.launch {
            busy = true
            val r = ChatRelay.call(ctx, "POST", path, text)
            busy = false
            note = if (r.ok) R.string.sent else WatchChats.failure(r.status)
            if (r.ok) load()
        }
    }
    val send: (CharSequence?) -> Unit = { said -> WatchChats.cleanText(said)?.let { post(WatchChats.sendPath(id), it) } }
    val reply = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        if (res.resultCode == Activity.RESULT_OK) res.data?.let { data -> send(RemoteInput.getResultsFromIntent(data)?.getCharSequence(REPLY_KEY)) }
    }
    val replyLabel = stringResource(R.string.chats_reply)
    LaunchedEffect(id) { load() }
    MaterialTheme {
        ScalingLazyColumn(modifier = Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            val v = view
            item { Text(v?.title?.ifEmpty { null } ?: stringResource(R.string.chats_untitled), color = MaterialTheme.colors.primary, textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis) }
            note?.let { n -> item { Text(stringResource(n), color = if (n == R.string.sent) Color(0xFF9BE3A1) else Color(0xFFFFB4A9), textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 8.dp)) } }
            if (v == null && note == null) item { Text(stringResource(R.string.chats_loading), color = Color(0xFFB0B0B0)) }
            v?.messages?.forEachIndexed { i, m ->
                item(key = "m$i") {
                    Text(
                        m.text,
                        color = if (m.fromUser) Color(0xFF9CC8FF) else Color.White,
                        textAlign = if (m.fromUser) TextAlign.End else TextAlign.Start,
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 2.dp),
                    )
                }
            }
            if (v?.busy == true) {
                item { Text(stringResource(R.string.chats_working), color = Color(0xFFB0B0B0)) }
                item { WearButton(onClick = { post(WatchChats.stopPath(id), null) }, enabled = !busy, colors = ButtonDefaults.secondaryButtonColors(), modifier = Modifier.fillMaxWidth().height(44.dp)) { Text(stringResource(R.string.chats_stop)) } }
            }
            item {
                WearButton(
                    onClick = {
                        val input = RemoteInput.Builder(REPLY_KEY).setLabel(replyLabel).build()
                        val intent = Intent(ACTION_REMOTE_INPUT).putExtra(EXTRA_REMOTE_INPUTS, arrayOf(input))
                        try { reply.launch(intent) } catch (_: Exception) { note = R.string.failed }
                    },
                    enabled = !busy && v != null,
                    modifier = Modifier.fillMaxWidth().height(44.dp),
                ) { Text(replyLabel) }
            }
            for (q in listOf(R.string.chats_quick_continue, R.string.chats_quick_yes, R.string.chats_quick_no)) {
                item(key = "q$q") {
                    val text = stringResource(q)
                    Chip(onClick = { send(text) }, enabled = !busy && v != null, label = { Text(text) }, colors = ChipDefaults.secondaryChipColors(), modifier = Modifier.fillMaxWidth())
                }
            }
            item { WearButton(onClick = load, colors = ButtonDefaults.secondaryButtonColors(), modifier = Modifier.fillMaxWidth().height(40.dp)) { Text(stringResource(R.string.chats_refresh)) } }
            item { WearButton(onClick = onBack, colors = ButtonDefaults.secondaryButtonColors(), modifier = Modifier.fillMaxWidth().height(40.dp)) { Text(stringResource(R.string.pair_back)) } }
        }
    }
}
