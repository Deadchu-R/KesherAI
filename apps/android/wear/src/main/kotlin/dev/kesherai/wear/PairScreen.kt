package dev.kesherai.wear

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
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
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.material.Button as WearButton
import androidx.wear.compose.material.ButtonDefaults
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Text
import kotlinx.coroutines.launch

/**
 * Direct pairing with the computer (CONTRACT.md "Direct watch keys"): the 8-digit code from the computer's
 * Settings → Phone → Watches is typed here and traded for this watch's key ([WatchKey.pair]). Paired: the computer's
 * name, how many approvals wait there, and "Forget". A revoked or expired key (401) is forgotten at once and the
 * screen says to pair again. The computer's address comes from the phone; nothing secret is shown.
 *
 * @param askPhone - Asks the phone for the computer's address (it answers on `/kesher/pc/address`).
 * @param onBack - Goes back to the approval cards.
 */
@Composable
fun PairScreen(askPhone: () -> Unit, onBack: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val saved by WatchKey.state.collectAsState()
    var code by remember { mutableStateOf("") }
    var note by remember { mutableStateOf<Int?>(null) }
    var busy by remember { mutableStateOf(false) }
    var waiting by remember { mutableStateOf<Int?>(null) }
    LaunchedEffect(Unit) {
        val s = WatchKey.load(ctx)
        if (s.base == null) askPhone()
        if (s.paired) {
            val (o, list) = WatchKey.approvals(ctx)
            if (o == WatchPairing.Outcome.OK) waiting = list.size else note = WatchPairing.message(o)
        }
    }
    MaterialTheme {
        ScalingLazyColumn(modifier = Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            item { Text(stringResource(R.string.pair_title), color = MaterialTheme.colors.primary, textAlign = TextAlign.Center) }
            note?.let { n -> item { Text(stringResource(n), color = Color(0xFF9BE3A1), textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 8.dp)) } }
            if (saved.paired) {
                item { Text(stringResource(R.string.paired_with, saved.computer ?: ""), textAlign = TextAlign.Center) }
                waiting?.let { w -> item { Text(stringResource(R.string.pair_waiting, w), color = Color(0xFFB0B0B0), textAlign = TextAlign.Center) } }
                item {
                    WearButton(onClick = { scope.launch { WatchKey.forget(ctx); waiting = null; note = null } }, colors = ButtonDefaults.secondaryButtonColors(), modifier = Modifier.fillMaxWidth().height(44.dp)) {
                        Text(stringResource(R.string.pair_forget))
                    }
                }
            } else {
                if (saved.base == null) item { Text(stringResource(R.string.pair_no_computer), textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 8.dp)) }
                item { Text(stringResource(R.string.pair_hint), color = Color(0xFFB0B0B0), textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 8.dp)) }
                item {
                    BasicTextField(
                        value = code,
                        onValueChange = { v -> code = v.filter { it.isDigit() }.take(8) },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
                        textStyle = TextStyle(color = Color.White, fontSize = 20.sp, textAlign = TextAlign.Center),
                        modifier = Modifier.fillMaxWidth().background(Color(0xFF303030), RoundedCornerShape(12.dp)).padding(8.dp),
                    )
                }
                item {
                    val ready = saved.base != null && WatchPairing.cleanCode(code) != null && !busy
                    WearButton(
                        onClick = {
                            scope.launch {
                                busy = true
                                val o = WatchKey.pair(ctx, code)
                                busy = false
                                note = WatchPairing.message(o) ?: R.string.pair_done
                                if (o == WatchPairing.Outcome.OK) code = ""
                            }
                        },
                        enabled = ready,
                        modifier = Modifier.fillMaxWidth().height(44.dp),
                    ) { Text(stringResource(R.string.pair_button)) }
                }
            }
            item {
                WearButton(onClick = onBack, colors = ButtonDefaults.secondaryButtonColors(), modifier = Modifier.fillMaxWidth().height(40.dp)) { Text(stringResource(R.string.pair_back)) }
            }
        }
    }
}
