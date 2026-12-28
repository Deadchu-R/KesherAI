package dev.kesherai.tv

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import dev.kesherai.tv.core.Qr

/** The TV screen: the QR code while no phone is paired, what Android allows, and the buttons. */
class MainActivity : Activity() {
    private val handler = Handler(Looper.getMainLooper())
    private val tv by lazy { AndroidTv(applicationContext) }
    private lateinit var title: TextView
    private lateinit var address: TextView
    private lateinit var code: TextView
    private lateinit var qr: QrView
    private lateinit var status: TextView
    private lateinit var allowChannels: Button
    private lateinit var allowOverlay: Button
    private lateinit var allowOpener: Button
    private lateinit var newCode: Button
    private lateinit var disconnect: Button
    private var shown = ""

    private val refresh = object : Runnable {
        override fun run() {
            show()
            handler.postDelayed(this, 1000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(layout())
    }

    override fun onStart() {
        super.onStart()
        AndroidTv.onScreen = true
        startForegroundService(Intent(this, ServerService::class.java))
        shown = ""
        handler.post(refresh)
    }

    override fun onStop() {
        AndroidTv.onScreen = false
        handler.removeCallbacks(refresh)
        super.onStop()
    }

    private fun show() {
        val pairing = ServerService.pairing(applicationContext)
        val host = ServerService.addresses().firstOrNull()
        val port = ServerService.port
        val url = if (host != null && port != 0) "http://$host:$port/" else null
        val current = pairing.currentCode()
        val channels = tv.mayReadChannels()
        // While this screen is up opening always works; what matters to the person is what happens after leaving.
        val later = tv.mayOpenFromBackground()
        val state = "$url $current $channels $later"
        if (state == shown) return
        shown = state

        title.setText(
            when {
                url == null -> R.string.no_network
                current != null -> R.string.scan
                else -> R.string.paired
            },
        )
        val pairingNow = url != null && current != null
        address.text = when {
            url == null -> ""
            current != null -> getString(R.string.or_open) + "\n" + ltr(url)
            else -> getString(R.string.paired_hint, ltr(url))
        }
        code.visibility = if (pairingNow) View.VISIBLE else View.GONE
        code.text = current?.let { it.substring(0, 4) + " " + it.substring(4) }.orEmpty()
        qr.visibility = if (pairingNow) View.VISIBLE else View.GONE
        // The code travels after "#", which a browser never sends in a request.
        if (pairingNow) qr.show(Qr.encode("$url#$current"))
        status.text = getString(if (channels) R.string.channels_on else R.string.channels_off) + "\n" +
            getString(if (later) R.string.background_on else R.string.background_off)
        allowChannels.visibility = if (channels) View.GONE else View.VISIBLE
        allowOverlay.visibility = if (later) View.GONE else View.VISIBLE
        allowOpener.visibility = if (later) View.GONE else View.VISIBLE
        newCode.visibility = if (pairingNow) View.VISIBLE else View.GONE
        disconnect.visibility = if (pairing.paired) View.VISIBLE else View.GONE
        if (currentFocus == null) {
            listOf(newCode, disconnect, allowChannels).firstOrNull { it.visibility == View.VISIBLE }?.requestFocus()
        }
    }

    private fun ltr(text: String) = "\u2066$text\u2069"

    private fun layout(): View {
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(48), dp(27), dp(48), dp(27))
        }
        val top = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        val words = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        words.addView(text(28f, "#98a3ff").apply { text = "Kesher TV" })
        title = text(24f, "#ededee").also(words::addView)
        address = text(16f, "#c6c6cb").also(words::addView)
        code = text(40f, "#ededee").apply { textDirection = View.TEXT_DIRECTION_LTR }.also(words::addView)
        top.addView(words, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        qr = QrView(this).apply { contentDescription = getString(R.string.qr) }
        top.addView(qr, LinearLayout.LayoutParams(dp(230), dp(230)))
        column.addView(top)
        status = text(15f, "#c6c6cb").apply { setPadding(0, dp(12), 0, dp(4)) }.also(column::addView)

        newCode = button(column, R.string.new_code) { ServerService.pairing(applicationContext).newCode() }
        disconnect = button(column, R.string.disconnect) { ServerService.pairing(applicationContext).unpair() }
        allowChannels = button(column, R.string.allow_channels) {
            requestPermissions(arrayOf(AndroidTv.CHANNELS_PERMISSION), 1)
        }
        allowOverlay = button(column, R.string.allow_overlay) {
            settings(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
        }
        allowOpener = button(column, R.string.allow_opener) { settings(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
        button(column, R.string.stop) {
            stopService(Intent(this, ServerService::class.java))
            finishAndRemoveTask()
        }
        return ScrollView(this).apply {
            setBackgroundColor(Color.parseColor("#121213"))
            addView(column)
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, grantResults: IntArray) {
        if (grantResults.firstOrNull() != PackageManager.PERMISSION_GRANTED) {
            Toast.makeText(this, R.string.denied, Toast.LENGTH_LONG).show()
        }
        shown = ""
    }

    private fun settings(intent: Intent) {
        try {
            startActivity(intent)
        } catch (e: ActivityNotFoundException) {
            Toast.makeText(this, R.string.no_screen, Toast.LENGTH_LONG).show()
        }
    }

    private fun text(size: Float, color: String) = TextView(this).apply {
        textSize = size
        setTextColor(Color.parseColor(color))
        textAlignment = View.TEXT_ALIGNMENT_VIEW_START
    }

    private fun button(parent: LinearLayout, label: Int, action: () -> Unit): Button {
        val button = Button(this).apply {
            setText(label)
            isAllCaps = false
            setTextColor(Color.parseColor("#ededee"))
            setBackgroundResource(R.drawable.button)
            setPadding(dp(20), dp(6), dp(20), dp(6))
            setOnClickListener {
                action()
                shown = ""
                show()
            }
        }
        val size = LinearLayout.LayoutParams(dp(360), LinearLayout.LayoutParams.WRAP_CONTENT)
        size.topMargin = dp(8)
        parent.addView(button, size)
        return button
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
}

/** Draws a QR code black on white with its quiet zone. */
private class QrView(context: Context) : View(context) {
    private var grid: Array<BooleanArray> = emptyArray()
    private val paint = Paint()

    fun show(modules: Array<BooleanArray>) {
        grid = modules
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        if (grid.isEmpty()) return
        canvas.drawColor(Color.WHITE)
        val cell = minOf(width, height) / (grid.size + 8)
        val left = (width - cell * grid.size) / 2
        val top = (height - cell * grid.size) / 2
        paint.color = Color.BLACK
        for (r in grid.indices) for (c in grid.indices) {
            if (!grid[r][c]) continue
            val x = (left + c * cell).toFloat()
            val y = (top + r * cell).toFloat()
            canvas.drawRect(x, y, x + cell, y + cell, paint)
        }
    }
}
