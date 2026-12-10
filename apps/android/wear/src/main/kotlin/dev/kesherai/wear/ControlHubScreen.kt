package dev.kesherai.wear

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.wear.compose.foundation.lazy.ScalingLazyColumn
import androidx.wear.compose.material3.Button
import androidx.wear.compose.material3.MaterialTheme
import androidx.wear.compose.material3.Text

/**
 * The Control Hub: the main navigation screen of the watch app. Offers quick access to Approval Cards, Active Jobs,
 * and Glanceable Chat. Uses Wear Compose Material 3 Expressive for consistent typography and spacing that scales
 * correctly on 192dp and 227dp round displays.
 *
 * @param onApprovals - Navigate to the approval cards screen.
 * @param onActiveJobs - Navigate to the active jobs screen.
 * @param onGlanceableChat - Navigate to the glanceable chat screen.
 */
@Composable
fun ControlHubScreen(
    onApprovals: () -> Unit,
    onActiveJobs: () -> Unit,
    onGlanceableChat: () -> Unit,
) {
    val status by StatusStore.status.collectAsState()
    val cards by CardStore.cards.collectAsState()
    val now = System.currentTimeMillis()

    MaterialTheme {
        ScalingLazyColumn(
            modifier = Modifier.fillMaxSize(),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            item {
                Text(
                    text = stringResource(R.string.app_name),
                    style = MaterialTheme.typography.titleMedium,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(vertical = androidx.wear.compose.material3.ButtonDefaults.Height / 2),
                )
            }

            // Status summary line (from phone, if fresh)
            status?.takeIf { it.fresh(now) }?.let { s ->
                item {
                    Text(
                        text = s.line(Status.isHebrew(java.util.Locale.getDefault().language)),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.padding(horizontal = androidx.wear.compose.material3.ButtonDefaults.Height / 4),
                    )
                }
            }

            // Pending approvals count badge
            val pendingCount = Pending.count(cards, now)
            if (pendingCount > 0) {
                item {
                    Text(
                        text = stringResource(R.string.pending_count, pendingCount),
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.primary,
                        textAlign = TextAlign.Center,
                    )
                }
            }

            item {
                Button(
                    onClick = onApprovals,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = androidx.wear.compose.material3.ButtonDefaults.Height / 4),
                ) {
                    Text(stringResource(R.string.nav_approvals))
                }
            }

            item {
                Button(
                    onClick = onActiveJobs,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = androidx.wear.compose.material3.ButtonDefaults.Height / 4),
                ) {
                    Text(stringResource(R.string.nav_active_jobs))
                }
            }

            item {
                Button(
                    onClick = onGlanceableChat,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = androidx.wear.compose.material3.ButtonDefaults.Height / 4),
                ) {
                    Text(stringResource(R.string.nav_glanceable_chat))
                }
            }
        }
    }
}