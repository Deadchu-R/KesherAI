package dev.kesherai.tv

import android.os.Bundle
import android.view.KeyEvent
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

/** AI Canvas cards on the TV: a horizontal row of cards, D-pad navigable. */
class CanvasActivity : AppCompatActivity() {
    private var focus = 0
    private val cards = listOf(
        CanvasCard("1", "Kesher TV", "AI Canvas cards render here.", "open"),
        CanvasCard("2", "Player", "Media3 ExoPlayer, 4K / AV1 / HEVC.", "play"),
        CanvasCard("3", "Web pane", "DPR-normalized WebView.", "web"),
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val view = TextView(this).apply {
            textSize = 20f
            setPadding(48, 48, 48, 48)
            text = render()
        }
        setContentView(view)
    }

    private fun render(): String {
        val sb = StringBuilder("Kesher TV — AI Canvas\n\n")
        cards.forEachIndexed { i, c ->
            sb.append(if (i == focus) "▶ " else "  ").append(c.title).append(" — ").append(c.body).append('\n')
        }
        return sb.toString()
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        val next = DpadNav.move(focus, 1, cards.size, keyCode)
        if (next != null) {
            focus = next
            (findViewById<TextView>(android.R.id.content) as? TextView)?.text = render()
            return true
        }
        if (keyCode == KeyEvent.KEYCODE_DPAD_CENTER || keyCode == KeyEvent.KEYCODE_ENTER) {
            CanvasCards.actionFor(CanvasCards.at(cards, focus))?.let { startActivity(intentFor(it)) }
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    private fun intentFor(action: String) = when (action) {
        "play" -> android.content.Intent(this, PlayerActivity::class.java)
        "web" -> android.content.Intent(this, WebPaneActivity::class.java)
        else -> android.content.Intent(this, PlayerActivity::class.java)
    }
}
