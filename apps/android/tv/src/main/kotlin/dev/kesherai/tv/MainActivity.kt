package dev.kesherai.tv

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp

/** The KesherAI TV companion: a light home screen for the TV, drawn with Compose for TV (no Leanback). */
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { TvHome() }
    }
}

/**
 * The TV home screen. The 5% overscan padding keeps the content inside the safe area on TVs that cut the edges.
 */
@Composable
fun TvHome() {
    val configuration = LocalConfiguration.current
    val overscan = (configuration.screenWidthDp * 0.05).dp
    Box(
        modifier = Modifier.fillMaxSize().padding(horizontal = overscan, vertical = overscan),
        contentAlignment = Alignment.Center,
    ) {
        Text("KesherAI TV")
    }
}
