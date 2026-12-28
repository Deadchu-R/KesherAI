package dev.kesherai.tv

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

/**
 * One AI Canvas card on the TV: title, body and an optional action.
 * D-pad focus is tracked here: the focused card gets a bright ring and a
 * slightly larger padding, so the person sees where the remote is pointing.
 */
@Composable
fun TvCard(
    card: CanvasCard,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    var focused by remember(card.id) { mutableStateOf(false) }
    Column(
        modifier = modifier
            .focusable()
            .onFocusChanged { focused = it.isFocused }
            .border(
                BorderStroke(if (focused) 3.dp else 1.dp, if (focused) Color(0xFF4FC3F7) else Color(0xFF555555)),
                RoundedCornerShape(12.dp),
            )
            .background(Color(0xFF1B1B1B), RoundedCornerShape(12.dp))
            .clickable(enabled = focused) { onClick() }
            .padding(if (focused) 20.dp else 16.dp),
    ) {
        Text(
            text = card.title,
            color = Color.White,
            fontWeight = FontWeight.Bold,
        )
        Text(
            text = card.body,
            color = Color(0xFFCCCCCC),
            modifier = Modifier.padding(top = 8.dp),
        )
        card.action?.takeIf { it.isNotBlank() }?.let { action ->
            Text(
                text = action,
                color = if (focused) Color(0xFF4FC3F7) else Color(0xFF888888),
                modifier = Modifier.padding(top = 12.dp),
            )
        }
    }
}
