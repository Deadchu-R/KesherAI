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
 * Active Jobs screen: shows running tasks from the status line. Uses Wear Compose Material 3 Expressive for
 * consistent typography that scales correctly on 192dp and 227dp round displays.
 *
 * @param onBack - Navigate back to the Control Hub.
 */
@Composable
fun ActiveJobsScreen(onBack: () -> Unit) {
    val status by StatusStore.status.collectAsState()
    val now = System.currentTimeMillis()

    MaterialTheme {
        ScalingLazyColumn(
            modifier = Modifier.fillMaxSize(),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            item {
                Text(
                    text = stringResource(R.string.nav_active_jobs),
                    style = MaterialTheme.typography.titleMedium,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(vertical = androidx.wear.compose.material3.ButtonDefaults.Height / 2),
                )
            }

            status?.takeIf { it.fresh(now) }?.let { s ->
                item {
                    Text(
                        text = stringResource(R.string.tasks_running, s.tasks),
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurface,
                        textAlign = TextAlign.Center,
                    )
                }
                item {
                    Text(
                        text = s.line(Status.isHebrew(java.util.Locale.getDefault().language)),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.padding(horizontal = androidx.wear.compose.material3.ButtonDefaults.Height / 4),
                    )
                }
            } ?: run {
                item {
                    Text(
                        text = stringResource(R.string.no_status),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                    )
                }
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