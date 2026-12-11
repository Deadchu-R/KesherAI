package dev.kesherai.wear

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.Text

/**
 * Glanceable Chat screen: shows the most recent chat summary at a glance for quick status checks without full
 * interaction. Uses Wear Compose Material 3 Expressive for consistent typography that scales correctly on 192dp
 * and 227dp round displays.
 *
 * @param onBack - Navigate back to the Control Hub.
 */
@Composable
fun GlanceableChatScreen(onBack: () -> Unit) {
    MaterialTheme {
        ScalingLazyColumn(
            modifier = Modifier.fillMaxSize(),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            item {
                Text(
                    text = stringResource(R.string.nav_glanceable_chat),
                    style = MaterialTheme.typography.titleMedium,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(vertical = androidx.wear.compose.material3.ButtonDefaults.Height / 2),
                )
            }

            item {
                Text(
                    text = stringResource(R.string.chat_placeholder),
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(horizontal = androidx.wear.compose.material3.ButtonDefaults.Height / 4),
                )
            }

            item {
                Button(
                    onClick = onBack,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = androidx.wear.compose.material3.ButtonDefaults.Height / 4),
                ) {
                    Text(stringResource(R.string.back))
                }
            }
        }
    }
}